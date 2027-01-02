// Zero-dependency Pure-JS PNG Gomoku Board Renderer (760x820, ~12ms, uses node:zlib only)
import zlib from 'node:zlib';
import { BOARD_SIZE, BLACK, WHITE, difficultyLabel, formatCoord } from './engine.mjs';

const W = 760;
const H = 820;
const HEADER_H = 68;
const BOARD_LEFT = 56;
const BOARD_TOP = HEADER_H + 46;
const CELL = 46;
const GRID_SPAN = CELL * (BOARD_SIZE - 1); // 644

// Crisp 5x7 pixel font for ASCII uppercase, digits, symbols
const FONT5X7 = {
  '0': [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
  '1': [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
  '2': [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
  '3': [0x0E, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0E],
  '4': [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
  '5': [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
  '6': [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
  '7': [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
  '9': [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
  'A': [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
  'B': [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
  'C': [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
  'D': [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
  'E': [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
  'F': [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
  'G': [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
  'H': [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
  'I': [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
  'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
  'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
  'M': [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'O': [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
  'P': [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
  'Q': [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
  'R': [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
  'S': [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
  'T': [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
  'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
  'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
  'X': [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
  'Y': [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
  'Z': [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
  ':': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
  '#': [0x0A, 0x0A, 0x1F, 0x0A, 0x1F, 0x0A, 0x0A],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function createCanvas(w, h) {
  return new Uint8Array(w * h * 4);
}

function blendPixel(buf, x, y, r, g, b, a) {
  if (x < 0 || x >= W || y < 0 || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  if (a >= 255) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
    return;
  }
  const fa = a / 255;
  const inv = 1 - fa;
  buf[i] = Math.round(r * fa + buf[i] * inv);
  buf[i + 1] = Math.round(g * fa + buf[i + 1] * inv);
  buf[i + 2] = Math.round(b * fa + buf[i + 2] * inv);
  buf[i + 3] = 255;
}

function fillRect(buf, x0, y0, rw, rh, r, g, b, a = 255) {
  const x1 = Math.max(0, Math.floor(x0));
  const y1 = Math.max(0, Math.floor(y0));
  const x2 = Math.min(W, Math.ceil(x0 + rw));
  const y2 = Math.min(H, Math.ceil(y0 + rh));
  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      blendPixel(buf, x, y, r, g, b, a);
    }
  }
}

function fillCircleAA(buf, cx, cy, radius, r, g, b, a = 255) {
  const x1 = Math.max(0, Math.floor(cx - radius - 1.5));
  const y1 = Math.max(0, Math.floor(cy - radius - 1.5));
  const x2 = Math.min(W - 1, Math.ceil(cx + radius + 1.5));
  const y2 = Math.min(H - 1, Math.ceil(cy + radius + 1.5));
  for (let y = y1; y <= y2; y++) {
    const dy = y - cy;
    for (let x = x1; x <= x2; x++) {
      const dx = x - cx;
      const d = Math.hypot(dx, dy);
      if (d <= radius - 0.7) {
        blendPixel(buf, x, y, r, g, b, a);
      } else if (d < radius + 0.7) {
        const cov = (radius + 0.7 - d) / 1.4;
        blendPixel(buf, x, y, r, g, b, Math.round(a * cov));
      }
    }
  }
}

function drawRingAA(buf, cx, cy, radius, thickness, r, g, b, a = 255) {
  const outer = radius + thickness / 2;
  const inner = Math.max(0, radius - thickness / 2);
  const x1 = Math.max(0, Math.floor(cx - outer - 1.5));
  const y1 = Math.max(0, Math.floor(cy - outer - 1.5));
  const x2 = Math.min(W - 1, Math.ceil(cx + outer + 1.5));
  const y2 = Math.min(H - 1, Math.ceil(cy + outer + 1.5));
  for (let y = y1; y <= y2; y++) {
    const dy = y - cy;
    for (let x = x1; x <= x2; x++) {
      const dx = x - cx;
      const d = Math.hypot(dx, dy);
      if (d >= inner - 0.7 && d <= outer + 0.7) {
        let cov = 1;
        if (d < inner + 0.7) cov = Math.min(cov, (d - (inner - 0.7)) / 1.4);
        if (d > outer - 0.7) cov = Math.min(cov, (outer + 0.7 - d) / 1.4);
        if (cov > 0) blendPixel(buf, x, y, r, g, b, Math.round(a * cov));
      }
    }
  }
}

function drawThickLine(buf, x0, y0, x1, y1, thickness, r, g, b, a = 255) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) return;
  const steps = Math.ceil(len * 1.5);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    fillCircleAA(buf, x0 + dx * t, y0 + dy * t, thickness / 2, r, g, b, a);
  }
}

function drawTextCentered(buf, text, cx, cy, scale, r, g, b, a = 255) {
  const s = String(text).toUpperCase();
  const charW = 5 * scale;
  const gap = Math.max(1, scale);
  const totalW = s.length * charW + Math.max(0, s.length - 1) * gap;
  const totalH = 7 * scale;
  let startX = Math.round(cx - totalW / 2);
  const startY = Math.round(cy - totalH / 2);

  for (const ch of s) {
    const glyph = FONT5X7[ch] || FONT5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          fillRect(buf, startX + col * scale, startY + row * scale, scale, scale, r, g, b, a);
        }
      }
    }
    startX += charW + gap;
  }
}

function drawStone(buf, cx, cy, color, moveNum, isLast, isWin) {
  const rad = 19.2;
  // Soft drop shadow
  fillCircleAA(buf, cx + 2.5, cy + 3.2, rad, 32, 18, 8, 95);

  const x1 = Math.max(0, Math.floor(cx - rad - 1.5));
  const y1 = Math.max(0, Math.floor(cy - rad - 1.5));
  const x2 = Math.min(W - 1, Math.ceil(cx + rad + 1.5));
  const y2 = Math.min(H - 1, Math.ceil(cy + rad + 1.5));

  const hlx = cx - rad * 0.34;
  const hly = cy - rad * 0.34;

  for (let y = y1; y <= y2; y++) {
    const dy = y - cy;
    for (let x = x1; x <= x2; x++) {
      const dx = x - cx;
      const d = Math.hypot(dx, dy);
      if (d > rad + 0.7) continue;
      const cov = d <= rad - 0.7 ? 1 : (rad + 0.7 - d) / 1.4;
      const hd = Math.hypot(x - hlx, y - hly) / (rad * 1.65);
      const t = Math.min(1, Math.max(0, hd));

      let rr, gg, bb;
      if (color === BLACK) {
        // Glossy obsidian black stone
        const spec = Math.pow(Math.max(0, 1 - t * 1.5), 2.4);
        rr = Math.round(20 + 68 * spec + (1 - t) * 18);
        gg = Math.round(22 + 72 * spec + (1 - t) * 20);
        bb = Math.round(32 + 86 * spec + (1 - t) * 24);
      } else {
        // Warm porcelain white stone
        const shade = Math.pow(t, 1.45);
        rr = Math.round(255 - 48 * shade);
        gg = Math.round(253 - 52 * shade);
        bb = Math.round(248 - 44 * shade);
      }
      blendPixel(buf, x, y, rr, gg, bb, Math.round(255 * cov));
    }
  }

  // Rim stroke for white stone readability
  if (color === WHITE) {
    drawRingAA(buf, cx, cy, rad - 0.5, 1.2, 165, 148, 130, 150);
  }

  // Last move highlight ring
  if (isLast) {
    drawRingAA(buf, cx, cy, rad + 1.8, 3.0, 255, 86, 118, 245);
  } else if (isWin) {
    drawRingAA(buf, cx, cy, rad + 1.5, 3.0, 255, 208, 64, 245);
  }

  // Move number label
  if (moveNum > 0) {
    const scale = moveNum >= 100 ? 1 : 2;
    if (isLast) {
      drawTextCentered(buf, String(moveNum), cx, cy, scale, color === BLACK ? 255 : 220, color === BLACK ? 115 : 42, color === BLACK ? 140 : 72, 255);
    } else if (color === BLACK) {
      drawTextCentered(buf, String(moveNum), cx, cy, scale, 224, 228, 244, 215);
    } else {
      drawTextCentered(buf, String(moveNum), cx, cy, scale, 52, 46, 62, 220);
    }
  }
}

// ── Minimal PNG Encoder (RGBA 8-bit) ─────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function encodePng(rgba, width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    const srcOff = y * stride;
    raw.set(rgba.subarray(srcOff, srcOff + stride), y * (stride + 1) + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Render a 760x820 PNG Buffer of the current Gomoku board.
 */
export function renderBoardPng({
  board,
  moves = [],
  winLine = null,
  turn = BLACK,
  winner = 0,
  mode = 'ai',
  difficulty = 'normal',
} = {}) {
  const buf = createCanvas(W, H);

  // 1. Background: sleek deep night violet gradient
  for (let y = 0; y < H; y++) {
    const t = y / H;
    const rr = Math.round(22 + 16 * t);
    const gg = Math.round(18 + 14 * t);
    const bb = Math.round(42 + 24 * t);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      buf[i] = rr;
      buf[i + 1] = gg;
      buf[i + 2] = bb;
      buf[i + 3] = 255;
    }
  }

  // 2. Top header bar
  fillRect(buf, 0, 0, W, HEADER_H, 34, 26, 66, 255);
  fillRect(buf, 0, HEADER_H - 2, W, 2, 138, 108, 240, 180);

  // Header text (ASCII clean)
  drawTextCentered(buf, 'GEMINI CAT GOMOKU', 195, 34, 3, 246, 236, 255, 255);

  const modeTag = mode === 'pvp' ? '2P PVP' : `AI ${difficulty.toUpperCase()}`;
  const lastMove = moves.length ? moves[moves.length - 1] : null;
  const infoStr = winner
    ? (winner === BLACK ? 'BLACK WINS!' : winner === WHITE ? 'WHITE WINS!' : 'DRAW!')
    : `${modeTag}  #${moves.length}${lastMove ? ' ' + formatCoord(lastMove.r, lastMove.c) : ''}`;
  drawTextCentered(buf, infoStr, 545, 34, 2, winner ? 255 : 210, winner ? 214 : 204, winner ? 96 : 246, 255);

  // Turn stone indicator on far right
  if (!winner) {
    const tx = W - 36;
    const ty = 34;
    if (turn === BLACK) {
      fillCircleAA(buf, tx, ty, 13, 24, 26, 38, 255);
      drawRingAA(buf, tx, ty, 13, 2, 190, 175, 255, 220);
    } else {
      fillCircleAA(buf, tx, ty, 13, 248, 246, 240, 255);
      drawRingAA(buf, tx, ty, 13, 2, 190, 175, 255, 220);
    }
  }

  // 3. Wooden board slab with subtle wood grain
  const padX = 36;
  const padY = 32;
  const bx0 = BOARD_LEFT - padX;
  const by0 = BOARD_TOP - padY;
  const bw = GRID_SPAN + padX * 2;
  const bh = GRID_SPAN + padY * 2;

  // Outer board drop shadow
  fillRect(buf, bx0 + 5, by0 + 7, bw, bh, 8, 6, 18, 130);
  // Dark wood frame
  fillRect(buf, bx0 - 4, by0 - 4, bw + 8, bh + 8, 126, 84, 42, 255);

  // Warm kaya wood surface with subtle horizontal grain waves
  for (let y = by0; y < by0 + bh; y++) {
    for (let x = bx0; x < bx0 + bw; x++) {
      const wave = Math.sin(y * 0.14 + Math.sin(x * 0.018) * 2.2) * 5
        + Math.sin(y * 0.43 + x * 0.008) * 2.2;
      const rr = Math.min(255, Math.max(0, Math.round(224 + wave)));
      const gg = Math.min(255, Math.max(0, Math.round(182 + wave * 0.85)));
      const bb = Math.min(255, Math.max(0, Math.round(118 + wave * 0.65)));
      const i = (y * W + x) * 4;
      buf[i] = rr;
      buf[i + 1] = gg;
      buf[i + 2] = bb;
      buf[i + 3] = 255;
    }
  }

  // 4. Grid lines
  for (let i = 0; i < BOARD_SIZE; i++) {
    const x = BOARD_LEFT + i * CELL;
    const y = BOARD_TOP + i * CELL;
    const thick = (i === 0 || i === BOARD_SIZE - 1) ? 2 : 1;
    fillRect(buf, BOARD_LEFT, y, GRID_SPAN + 1, thick, 78, 52, 26, 225);
    fillRect(buf, x, BOARD_TOP, thick, GRID_SPAN + 1, 78, 52, 26, 225);
  }

  // 5. Star points (天元 + 4星)
  const stars = [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
  for (const [sr, sc] of stars) {
    fillCircleAA(buf, BOARD_LEFT + sc * CELL, BOARD_TOP + sr * CELL, 4.5, 68, 44, 20, 240);
  }

  // 6. Coordinates A..O (top & bottom) and 15..1 (left & right)
  const cols = 'ABCDEFGHIJKLMNO';
  for (let c = 0; c < BOARD_SIZE; c++) {
    const cx = BOARD_LEFT + c * CELL;
    drawTextCentered(buf, cols[c], cx, BOARD_TOP - 19, 2, 72, 46, 22, 235);
    drawTextCentered(buf, cols[c], cx, BOARD_TOP + GRID_SPAN + 19, 2, 72, 46, 22, 235);
  }
  for (let r = 0; r < BOARD_SIZE; r++) {
    const cy = BOARD_TOP + r * CELL;
    const num = String(BOARD_SIZE - r);
    const sc = num.length >= 2 ? 2 : 2;
    drawTextCentered(buf, num, BOARD_LEFT - 21, cy, sc, 72, 46, 22, 235);
    drawTextCentered(buf, num, BOARD_LEFT + GRID_SPAN + 21, cy, sc, 72, 46, 22, 235);
  }

  // 7. Build move number map + win set
  const moveNumMap = new Map();
  moves.forEach((m, idx) => {
    moveNumMap.set(`${m.r},${m.c}`, idx + 1);
  });
  const winSet = new Set((winLine || []).map((p) => `${p.r},${p.c}`));

  // Highlight winning line underneath stones
  if (winLine && winLine.length >= 2) {
    const a = winLine[0];
    const b = winLine[winLine.length - 1];
    drawThickLine(
      buf,
      BOARD_LEFT + a.c * CELL,
      BOARD_TOP + a.r * CELL,
      BOARD_LEFT + b.c * CELL,
      BOARD_TOP + b.r * CELL,
      9,
      255, 206, 56, 210
    );
  }

  // 8. Draw stones
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = board[r][c];
      if (!cell) continue;
      const key = `${r},${c}`;
      const isLast = Boolean(lastMove && lastMove.r === r && lastMove.c === c);
      const isWin = winSet.has(key);
      drawStone(buf, BOARD_LEFT + c * CELL, BOARD_TOP + r * CELL, cell, moveNumMap.get(key) || 0, isLast, isWin);
    }
  }

  // 9. Footer legend
  const footerY = H - 22;
  drawTextCentered(buf, 'SEND COORD E.G. H8  /  UNDO  /  SURRENDER', W / 2, footerY, 2, 178, 168, 220, 215);

  return encodePng(buf, W, H);
}
