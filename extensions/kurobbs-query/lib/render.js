// 纯 JS 图片渲染引擎（零依赖）
//
// ── 为什么不用 canvas / playwright / sharp（踩坑记录）────────────────────────
// 「把结果渲染成图片」最省事的写法是装 node-canvas 或起一个无头浏览器截图。
// 但本项目的运行环境是**打包好的 Electron 应用**（resources/app 里只有
// js-yaml / undici / ws 三个依赖），装不了原生模块，也不该为了发一张卡片
// 去拉起一个浏览器进程（启动几百毫秒 + 几百 MB 内存，还要用户装浏览器）。
//
// 所以这里自己实现了一条最小但完整的链路：
//   TrueType 字体解析 → 字形轮廓 → 二次贝塞尔扁平化 → 非零环绕规则扫描线填充
//   → RGBA 像素画布 → PNG 编码（zlib + CRC32）
// 全部只用 Node 内置模块（fs / zlib），没有任何第三方依赖，也不需要联网。
//
// ── 关键实现约定（别凭直觉改）──────────────────────────────────────────────
//   · 字形轮廓的 y 轴向上，像素坐标 y 轴向下，绘制时统一 y = baseline - y*scale
//   · 填充规则必须是**非零环绕（nonzero）**，不是奇偶（even-odd）：
//     汉字笔画互相重叠，用 even-odd 会在交叉处出现镂空白洞
//   · 抗锯齿用 3×3 子采样（垂直方向 + 水平方向各 3 个采样点），
//     比解析式覆盖率简单得多，20px 左右的中文字已经足够干净
//   · 复合字形（带组件的，如「〇」的某些写法、带声调的字母）要递归展开并应用
//     2×2 变换矩阵，否则会渲染成空白
//   · .ttc 字体集合要按 index 取子字体，不能直接把文件头当表目录

import fs from 'node:fs';
import zlib from 'node:zlib';

const u8 = (b, o) => b.readUInt8(o);
const u16 = (b, o) => b.readUInt16BE(o);
const i16 = (b, o) => b.readInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);

// ══════════════════════════════════════════════════════════════════════════
// TrueType 字体
// ══════════════════════════════════════════════════════════════════════════

export class Font {
  constructor(buffer, index = 0) {
    this.buf = buffer;
    this.tables = {};
    this._glyphCache = new Map();
    this._advCache = new Map();
    this._parseHeaders(index);
  }

  _parseHeaders(index) {
    const b = this.buf;
    let base = 0;
    if (b.toString('latin1', 0, 4) === 'ttcf') {
      const numFonts = u32(b, 8);
      if (index >= numFonts) throw new Error(`字体集合里只有 ${numFonts} 个字体，取不到第 ${index} 个`);
      base = u32(b, 12 + index * 4);
    }
    const numTables = u16(b, base + 4);
    for (let i = 0; i < numTables; i++) {
      const rec = base + 12 + i * 16;
      this.tables[b.toString('latin1', rec, rec + 4)] = {
        offset: u32(b, rec + 8),
        length: u32(b, rec + 12)
      };
    }
    for (const need of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'glyf', 'loca']) {
      if (!this.tables[need]) throw new Error(`字体缺少必需表：${need}`);
    }
    const head = this.tables.head.offset;
    this.unitsPerEm = u16(b, head + 18) || 1000;
    this.indexToLocFormat = i16(b, head + 50);
    const hhea = this.tables.hhea.offset;
    this.ascent = i16(b, hhea + 4);
    this.descent = i16(b, hhea + 6);
    this.lineGap = i16(b, hhea + 8);
    this.numOfLongHorMetrics = u16(b, hhea + 34);
    this.numGlyphs = u16(b, this.tables.maxp.offset + 4);
    this._parseLoca();
    this._parseCmap();
  }

  _parseLoca() {
    const { offset } = this.tables.loca;
    const n = this.numGlyphs + 1;
    this.loca = this.indexToLocFormat === 0
      ? Array.from({ length: n }, (_, i) => u16(this.buf, offset + i * 2) * 2)
      : Array.from({ length: n }, (_, i) => u32(this.buf, offset + i * 4));
  }

  _parseCmap() {
    const b = this.buf;
    const base = this.tables.cmap.offset;
    const numTables = u16(b, base + 2);
    let best = null;
    for (let i = 0; i < numTables; i++) {
      const rec = base + 4 + i * 8;
      const platformId = u16(b, rec);
      const encodingId = u16(b, rec + 2);
      const off = u32(b, rec + 4);
      const format = u16(b, base + off);
      let score = 0;
      // 优先级：Windows UCS-4 > Windows BMP > Unicode BMP。中文常用字都在 BMP，
      // 但 emoji / 扩展区汉字需要 format 12 才能查到。
      if (format === 12 && platformId === 3 && encodingId === 10) score = 4;
      else if (format === 4 && platformId === 3 && encodingId === 1) score = 3;
      else if (format === 4 && platformId === 0) score = 2;
      else if (format === 12) score = 1;
      else if (format === 4) score = 1;
      if (score && (!best || score > best.score)) best = { score, off, format };
    }
    if (!best) throw new Error('字体没有可用的 unicode cmap 子表');
    this.cmap = { base: base + best.off, format: best.format };
  }

  /** 码点 → glyphId（0 = .notdef，表示这个字没有字形） */
  gidFor(code) {
    const b = this.buf;
    const { base, format } = this.cmap;
    if (format === 4) {
      const segCountX2 = u16(b, base + 6);
      const segCount = segCountX2 / 2;
      const endO = base + 14;
      const startO = endO + segCountX2 + 2;
      const deltaO = startO + segCountX2;
      const rangeO = deltaO + segCountX2;
      for (let s = 0; s < segCount; s++) {
        if (code > u16(b, endO + s * 2)) continue;
        const start = u16(b, startO + s * 2);
        if (code < start) return 0;
        const delta = i16(b, deltaO + s * 2);
        const rangeOffset = u16(b, rangeO + s * 2);
        if (rangeOffset === 0) return (code + delta) & 0xffff;
        const gi = rangeO + s * 2 + rangeOffset + (code - start) * 2;
        if (gi + 1 >= b.length) return 0;
        const gid = u16(b, gi);
        return gid === 0 ? 0 : (gid + delta) & 0xffff;
      }
      return 0;
    }
    if (format === 12) {
      const nGroups = u32(b, base + 12);
      let lo = 0;
      let hi = nGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = base + 16 + mid * 12;
        const startChar = u32(b, g);
        const endChar = u32(b, g + 4);
        if (code < startChar) hi = mid - 1;
        else if (code > endChar) lo = mid + 1;
        else return u32(b, g + 8) + (code - startChar);
      }
      return 0;
    }
    if (format === 6) {
      const first = u16(b, base + 6);
      const count = u16(b, base + 8);
      if (code < first || code >= first + count) return 0;
      return u16(b, base + 10 + (code - first) * 2);
    }
    return 0;
  }

  /** 字形前进宽度（字体单位） */
  advance(gid) {
    if (this._advCache.has(gid)) return this._advCache.get(gid);
    const b = this.buf;
    const hmtx = this.tables.hmtx.offset;
    const n = this.numOfLongHorMetrics;
    // 等宽尾部：超过 numOfLongHorMetrics 的字形复用最后一个 advanceWidth
    const adv = gid < n ? u16(b, hmtx + gid * 4) : u16(b, hmtx + (n - 1) * 4);
    this._advCache.set(gid, adv);
    return adv;
  }

  /** 字形轮廓（字体单位，y 轴向上）；复合字形递归展开 */
  outline(gid, depth = 0) {
    if (this._glyphCache.has(gid)) return this._glyphCache.get(gid);
    const result = depth > 6 ? [] : this._outlineUncached(gid, depth);
    this._glyphCache.set(gid, result);
    return result;
  }

  _outlineUncached(gid, depth) {
    const b = this.buf;
    const start = this.loca[gid];
    const end = this.loca[gid + 1];
    if (start === undefined || end === undefined || end <= start) return [];
    const g = this.tables.glyf.offset + start;
    const numberOfContours = i16(b, g);
    return numberOfContours >= 0
      ? this._simpleGlyph(g, numberOfContours)
      : this._compositeGlyph(g + 10, depth);
  }

  _simpleGlyph(g, numberOfContours) {
    const b = this.buf;
    let p = g + 10;
    const endPts = [];
    for (let i = 0; i < numberOfContours; i++) { endPts.push(u16(b, p)); p += 2; }
    const numPoints = numberOfContours ? endPts[endPts.length - 1] + 1 : 0;
    if (!numPoints) return [];
    p += 2 + u16(b, p); // 跳过指令长度与指令

    const flags = new Uint8Array(numPoints);
    for (let i = 0; i < numPoints;) {
      const f = u8(b, p); p += 1;
      flags[i++] = f;
      if (f & 0x08) {          // REPEAT：同一个 flag 重复若干次
        let rep = u8(b, p); p += 1;
        while (rep-- > 0 && i < numPoints) flags[i++] = f;
      }
    }
    const xs = new Int32Array(numPoints);
    let x = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i];
      if (f & 0x02) {          // X_SHORT_VECTOR：1 字节增量，符号由 0x10 决定
        const d = u8(b, p); p += 1;
        x += (f & 0x10) ? d : -d;
      } else if (!(f & 0x10)) { // 非短向量且「同号位」为 0 → 2 字节增量
        x += i16(b, p); p += 2;
      }
      xs[i] = x;
    }
    const ys = new Int32Array(numPoints);
    let y = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i];
      if (f & 0x04) {
        const d = u8(b, p); p += 1;
        y += (f & 0x20) ? d : -d;
      } else if (!(f & 0x20)) {
        y += i16(b, p); p += 2;
      }
      ys[i] = y;
    }

    const contours = [];
    let first = 0;
    for (const last of endPts) {
      const pts = [];
      for (let i = first; i <= last; i++) {
        pts.push({ x: xs[i], y: ys[i], on: (flags[i] & 0x01) === 1 });
      }
      contours.push(pts);
      first = last + 1;
    }
    return contours;
  }

  _compositeGlyph(p, depth) {
    const b = this.buf;
    const acc = [];
    for (;;) {
      const flags = u16(b, p);
      const glyphIndex = u16(b, p + 2);
      p += 4;
      let dx;
      let dy;
      if (flags & 0x0001) { dx = i16(b, p); dy = i16(b, p + 2); p += 4; }
      else { dx = (u8(b, p) << 24) >> 24; dy = (u8(b, p + 1) << 24) >> 24; p += 2; }
      let a = 1;
      let bb = 0;
      let c = 0;
      let d = 1;
      if (flags & 0x0008) { a = d = f2dot14(b, p); p += 2; }
      else if (flags & 0x0040) { a = f2dot14(b, p); d = f2dot14(b, p + 2); p += 4; }
      else if (flags & 0x0080) {
        a = f2dot14(b, p); bb = f2dot14(b, p + 2);
        c = f2dot14(b, p + 4); d = f2dot14(b, p + 6);
        p += 8;
      }
      for (const contour of this.outline(glyphIndex, depth + 1)) {
        acc.push(contour.map((pt) => ({
          x: pt.x * a + pt.y * c + dx,
          y: pt.x * bb + pt.y * d + dy,
          on: pt.on
        })));
      }
      if (!(flags & 0x0020)) break;   // MORE_COMPONENTS
    }
    return acc;
  }
}

function f2dot14(b, o) { return i16(b, o) / 16384; }

// ══════════════════════════════════════════════════════════════════════════
// 轮廓 → 多边形
// ══════════════════════════════════════════════════════════════════════════

/**
 * TrueType 轮廓转折线。
 *
 * 二次曲线的「隐含中点」规则是这里的核心：轮廓里连续两个 off 点之间默认存在
 * 一个 on 点（取两点中点）；闭合处首尾都是 off 时同样要补一个中点。
 * 漏掉这条规则的表现是「字的某些笔画缺一块」——例如「口」的右上角是空的。
 */
export function flattenContours(contours) {
  const polys = [];
  for (const raw of contours) {
    const pts = dedupe(raw);
    if (pts.length < 2) continue;
    let startIdx = pts.findIndex((p) => p.on);
    let start;
    if (startIdx === -1) {
      start = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      startIdx = 0;
    } else {
      start = { x: pts[startIdx].x, y: pts[startIdx].y };
    }
    const seq = [];
    for (let i = 1; i <= pts.length; i++) seq.push(pts[(startIdx + i) % pts.length]);

    const poly = [{ x: start.x, y: start.y }];
    let cur = { x: start.x, y: start.y };
    let i = 0;
    while (i < seq.length) {
      const p = seq[i];
      if (p.on) {
        cur = { x: p.x, y: p.y };
        poly.push(cur);
        i += 1;
        continue;
      }
      const next = seq[i + 1];
      const end = next && next.on
        ? { x: next.x, y: next.y }
        : { x: (p.x + (next ? next.x : start.x)) / 2, y: (p.y + (next ? next.y : start.y)) / 2 };
      quadTo(poly, cur, { x: p.x, y: p.y }, end);
      cur = end;
      i += next && next.on ? 2 : 1;
    }
    polys.push(poly);
  }
  return polys;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y && last.on === p.on) continue;
    out.push(p);
  }
  return out;
}

function quadTo(out, p0, c, p1) {
  // 按弦长自适应细分数：太少（<2）曲线发方，太多纯浪费时间
  const steps = Math.max(2, Math.min(12, Math.ceil(Math.hypot(p1.x - p0.x, p1.y - p0.y) / 3)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * c.x + t * t * p1.x,
      y: mt * mt * p0.y + 2 * mt * t * c.y + t * t * p1.y
    });
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 画布
// ══════════════════════════════════════════════════════════════════════════

export class Canvas {
  constructor(width, height, bg = [255, 255, 255, 255]) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.data = new Uint8ClampedArray(this.width * this.height * 4);
    if (bg) this.fillRect(0, 0, this.width, this.height, bg);
  }

  setPx(x, y, [r, g, b, a], coverage = 1) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const alpha = (a / 255) * coverage;
    if (alpha <= 0) return;
    const i = (y * this.width + x) * 4;
    const d = this.data;
    const inv = 1 - alpha;
    d[i] = r * alpha + d[i] * inv;
    d[i + 1] = g * alpha + d[i + 1] * inv;
    d[i + 2] = b * alpha + d[i + 2] * inv;
    d[i + 3] = Math.min(255, d[i + 3] + alpha * 255);
  }

  fillRect(x, y, w, h, color) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    const [r, g, b, a] = color;
    const alpha = a / 255;
    const d = this.data;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const i = (py * this.width + px) * 4;
        d[i] = r * alpha + d[i] * (1 - alpha);
        d[i + 1] = g * alpha + d[i + 1] * (1 - alpha);
        d[i + 2] = b * alpha + d[i + 2] * (1 - alpha);
        d[i + 3] = 255;
      }
    }
  }

  roundRect(x, y, w, h, radius, color) {
    const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const inX0 = Math.ceil(x + r);
    const inX1 = Math.floor(x + w - r);
    const inY0 = Math.ceil(y + r);
    const inY1 = Math.floor(y + h - r);
    const bodyX0 = Math.ceil(x);
    const bodyX1 = Math.floor(x + w);
    const bodyY0 = Math.ceil(y);
    const bodyY1 = Math.floor(y + h);
    const SS = 3;
    const invTotal = 1 / (SS * SS);
    for (let py = y0; py < y1; py++) {
      const yInBody = py >= bodyY0 && py < bodyY1;
      const yInMid = py >= inY0 && py < inY1;
      for (let px = x0; px < x1; px++) {
        // 实心内部快速通道：避开 4 个圆角之外的像素无需 3×3 超采样
        if ((yInBody && px >= inX0 && px < inX1) || (yInMid && px >= bodyX0 && px < bodyX1)) {
          this.setPx(px, py, color, 1);
          continue;
        }
        let hit = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx = 0; sx < SS; sx++) {
            if (insideRoundRect(px + (sx + 0.5) / SS, py + (sy + 0.5) / SS, x, y, w, h, r)) hit += 1;
          }
        }
        if (hit) this.setPx(px, py, color, hit * invTotal);
      }
    }
  }

  /** 水平渐变条（进度条填充） */
  gradientBar(x, y, w, h, c1, c2) {
    const x0 = Math.max(0, Math.round(x));
    const x1 = Math.min(this.width, Math.round(x + w));
    for (let px = x0; px < x1; px++) {
      const t = w <= 1 ? 0 : (px - x) / (w - 1);
      this.fillRect(px, y, 1, h, [
        c1[0] + (c2[0] - c1[0]) * t,
        c1[1] + (c2[1] - c1[1]) * t,
        c1[2] + (c2[2] - c1[2]) * t,
        c1[3] + (c2[3] - c1[3]) * t
      ]);
    }
  }

  /**
   * 圆角进度条：底槽 + 按比例填充。
   * 逐像素判定「在圆角内 且 在填充宽度内」，一次搞定，不额外开画布也不留方角。
   */
  progressBar(x, y, w, h, ratio, trackColor, c1, c2) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const r = Math.max(0, Math.min(h / 2, w / 2));
    const SS = 3;
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const fillW = w * clamped;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        let hit = 0;
        let filled = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx = 0; sx < SS; sx++) {
            const fx = px + (sx + 0.5) / SS;
            const fy = py + (sy + 0.5) / SS;
            if (!insideRoundRect(fx, fy, x, y, w, h, r)) continue;
            hit += 1;
            if (fx <= x + fillW) filled += 1;
          }
        }
        const total = SS * SS;
        if (!hit) continue;
        this.setPx(px, py, trackColor, hit / total);
        if (!filled) continue;
        // 渐变按整条槽的宽度取色，这样同一比例下颜色始终一致
        const t = w <= 1 ? 0 : Math.max(0, Math.min(1, (px - x) / (w - 1)));
        this.setPx(px, py, [
          c1[0] + (c2[0] - c1[0]) * t,
          c1[1] + (c2[1] - c1[1]) * t,
          c1[2] + (c2[2] - c1[2]) * t,
          c1[3] + (c2[3] - c1[3]) * t
        ], filled / total);
      }
    }
  }

  /** 环形进度（探索度用） */
  ring(cx, cy, radius, thickness, ratio, trackColor, color) {
    const SS = 3;
    const outer = radius;
    const inner = radius - thickness;
    const outerBound2 = (outer + 1.5) * (outer + 1.5);
    const innerBound = Math.max(0, inner - 1.5);
    const innerBound2 = innerBound * innerBound;
    const x0 = Math.max(0, Math.floor(cx - outer - 1));
    const x1 = Math.min(this.width, Math.ceil(cx + outer + 1));
    const y0 = Math.max(0, Math.floor(cy - outer - 1));
    const y1 = Math.min(this.height, Math.ceil(cy + outer + 1));
    const start = -Math.PI / 2;
    const end = start + Math.PI * 2 * Math.max(0, Math.min(1, Number(ratio) || 0));
    const invTotal = 1 / (SS * SS);
    for (let py = y0; py < y1; py++) {
      const dy = py + 0.5 - cy;
      const dy2 = dy * dy;
      for (let px = x0; px < x1; px++) {
        const dx = px + 0.5 - cx;
        const d2 = dx * dx + dy2;
        if (d2 > outerBound2 || d2 < innerBound2) continue;
        let hitTrack = 0;
        let hitFill = 0;
        for (let sy = 0; sy < SS; sy++) {
          for (let sx = 0; sx < SS; sx++) {
            const fx = px + (sx + 0.5) / SS - cx;
            const fy = py + (sy + 0.5) / SS - cy;
            const dist = Math.hypot(fx, fy);
            if (dist > outer || dist < inner) continue;
            hitTrack += 1;
            let ang = Math.atan2(fy, fx);
            if (ang < start) ang += Math.PI * 2;
            if (ang <= end) hitFill += 1;
          }
        }
        if (hitTrack) this.setPx(px, py, trackColor, hitTrack * invTotal);
        if (hitFill) this.setPx(px, py, color, hitFill * invTotal);
      }
    }
  }

  toPNG() {
    return encodePNG(this.data, this.width, this.height);
  }
}

function insideRoundRect(fx, fy, x, y, w, h, r) {
  if (fx < x || fy < y || fx > x + w || fy > y + h) return false;
  if (fx >= x + r && fx <= x + w - r) return true;
  if (fy >= y + r && fy <= y + h - r) return true;
  const cx = Math.min(Math.max(fx, x + r), x + w - r);
  const cy = Math.min(Math.max(fy, y + r), y + h - r);
  return Math.hypot(fx - cx, fy - cy) <= r;
}

// ══════════════════════════════════════════════════════════════════════════
// PNG 编码
// ══════════════════════════════════════════════════════════════════════════

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'latin1');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** RGBA → PNG（8 位色深、真彩+alpha、无滤波） */
export function encodePNG(rgba, width, height) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;            // filter type: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4)
      .copy(raw, y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 6;    // color type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// ══════════════════════════════════════════════════════════════════════════
// 文字
// ══════════════════════════════════════════════════════════════════════════

const SS = 3;   // 字形超采样：3（垂直）× 3（水平）

/** 单个字形栅格化到画布（penX = 起点 x，baselineY = 基线 y，size = 像素字号） */
export function drawGlyph(canvas, font, gid, penX, baselineY, size, color) {
  const contours = font.outline(gid);
  if (!contours.length) return;
  const scale = size / font.unitsPerEm;
  const polys = flattenContours(contours).map((poly) => poly.map((p) => ({
    x: penX + p.x * scale,
    y: baselineY - p.y * scale       // 字形 y 向上、像素 y 向下
  })));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(canvas.width - 1, Math.ceil(maxX));
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(canvas.height - 1, Math.ceil(maxY));
  if (x1 < x0 || y1 < y0) return;

  for (let py = y0; py <= y1; py++) {
    const row = new Float32Array(x1 - x0 + 1);
    for (let sy = 0; sy < SS; sy++) {
      const fy = py + (sy + 0.5) / SS;
      const crossings = [];
      for (const poly of polys) {
        const n = poly.length;
        for (let i = 0; i < n; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % n];
          if (a.y === b.y) continue;
          const ymin = Math.min(a.y, b.y);
          const ymax = Math.max(a.y, b.y);
          if (fy < ymin || fy >= ymax) continue;
          crossings.push({
            x: a.x + ((fy - a.y) / (b.y - a.y)) * (b.x - a.x),
            dir: a.y < b.y ? 1 : -1
          });
        }
      }
      if (crossings.length < 2) continue;
      crossings.sort((p, q) => p.x - q.x);
      let wind = 0;
      for (let i = 0; i < crossings.length - 1; i++) {
        wind += crossings[i].dir;
        if (wind === 0) continue;      // 非零环绕规则：绕数回到 0 才是外部
        const sx = crossings[i].x;
        const ex = crossings[i + 1].x;
        if (ex <= x0 || sx >= x1 + 1) continue;
        const pxStart = Math.max(x0, Math.floor(sx));
        const pxEnd = Math.min(x1, Math.ceil(ex) - 1);
        for (let px = pxStart; px <= pxEnd; px++) {
          let hits = 0;
          for (let k = 0; k < SS; k++) {
            const fx = px + (k + 0.5) / SS;
            if (fx >= sx && fx < ex) hits += 1;
          }
          if (hits) row[px - x0] += hits / SS;
        }
      }
    }
    for (let px = x0; px <= x1; px++) {
      const cov = row[px - x0] / SS;
      if (cov > 0.002) canvas.setPx(px, py, color, Math.min(1, cov));
    }
  }
}

/**
 * 画一段文本，返回结束时的 x。
 * 超出 maxWidth 时截断并补省略号（画卡片时几乎所有文本都该设 maxWidth，
 * 否则一个超长角色名会直接画出卡片外面）。
 */
export function drawText(canvas, font, text, x, baselineY, size, color, opts = {}) {
  const { maxWidth = Infinity, letterSpacing = 0 } = opts;
  const scale = size / font.unitsPerEm;
  const chars = [...String(text ?? '')];
  let pen = x;
  for (let i = 0; i < chars.length; i++) {
    const gid = font.gidFor(chars[i].codePointAt(0));
    const adv = font.advance(gid) * scale + letterSpacing;
    if (pen + adv > x + maxWidth) {
      const ell = '…';
      const egid = font.gidFor(ell.codePointAt(0));
      if (pen + font.advance(egid) * scale <= x + maxWidth) {
        drawGlyph(canvas, font, egid, pen, baselineY, size, color);
      }
      return pen;
    }
    drawGlyph(canvas, font, gid, pen, baselineY, size, color);
    pen += adv;
  }
  return pen;
}

export function measureText(font, text, size, letterSpacing = 0) {
  const scale = size / font.unitsPerEm;
  let w = 0;
  for (const ch of String(text ?? '')) {
    w += font.advance(font.gidFor(ch.codePointAt(0))) * scale + letterSpacing;
  }
  return w;
}

/** 按 maxWidth 折行，返回若干行文本 */
export function wrapText(font, text, size, maxWidth) {
  const lines = [];
  let line = '';
  for (const ch of [...String(text ?? '')]) {
    if (ch === '\n') { lines.push(line); line = ''; continue; }
    const next = line + ch;
    if (measureText(font, next, size) > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

let cachedFont = null;
let cachedFontPath = '';

/**
 * 加载并缓存字体。字体文件有 10MB 左右，解析一次约 15ms，
 * 但**每次工具调用都重新读盘是浪费**（发图是高频操作），所以进程内缓存。
 */
export function loadFont(filePath, index = 0) {
  if (cachedFont && cachedFontPath === filePath) return cachedFont;
  cachedFont = new Font(fs.readFileSync(filePath), index);
  cachedFontPath = filePath;
  return cachedFont;
}
