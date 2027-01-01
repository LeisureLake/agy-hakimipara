import {
  buildLiuyaoSummary,
  castLiuyao,
  computeBeijingDayGanZhi,
  formatLiuyaoChart,
  parseLiuyaoArgs,
} from './liuyao-core.mjs';

const TOPIC_RE = /(?:六爻|起卦|排盘|解卦|算一卦|测一卦|占一卦|摇一卦)/i;

function runCastCommand(rawArgs, config = {}) {
  const autoDayStem = config.autoDayStem !== false;
  const showNotes = config.showNotes !== false;
  const recordToHistory = config.recordToHistory !== false;
  const parsed = parseLiuyaoArgs(rawArgs, { autoDayStem });
  const result = castLiuyao(parsed);
  if (result.error) {
    return { handled: true, reply: result.error };
  }
  const reply = formatLiuyaoChart(result, { showNotes });
  return {
    handled: true,
    reply,
    ...(recordToHistory
      ? { recordToHistory: true, historySummary: buildLiuyaoSummary(result) }
      : {}),
  };
}

function buildPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
      background: transparent; color: #1f2937; font-size: 13px;
    }
    .card {
      background: rgba(255,255,255,0.88);
      border: 1px solid rgba(99,102,241,0.18);
      border-radius: 12px; padding: 14px;
    }
    h3 { margin: 0 0 8px; font-size: 15px; color: #312e81; }
    .hint { color: #6b7280; font-size: 12px; margin-bottom: 12px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    input, select {
      flex: 1; min-width: 120px; padding: 7px 10px;
      border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px;
      background: #fff; color: #111827;
    }
    button {
      padding: 7px 14px; border: none; border-radius: 8px; cursor: pointer;
      background: #4f46e5; color: #fff; font-weight: 600; font-size: 13px;
    }
    button.sec { background: #e5e7eb; color: #374151; }
    pre {
      margin: 10px 0 0; padding: 12px; border-radius: 10px;
      background: #f8fafc; border: 1px solid #e2e8f0;
      font-family: "Consolas", "Courier New", monospace;
      white-space: pre-wrap; line-height: 1.55; font-size: 12.5px;
      min-height: 180px; color: #0f172a;
    }
  </style>
</head>
<body>
  <div class="card">
    <h3>六爻起卦排盘（0-Token 真随机）</h3>
    <div class="hint">可留空爻值自动模拟三枚钱法，也可输入初爻到上爻 6 位数字（如 788976）。</div>
    <div class="row">
      <input id="q" placeholder="所问事项（可选），如：这周运势" />
    </div>
    <div class="row">
      <input id="lines" placeholder="实摇爻值（可选），如 788976 或 7,8,8,9,7,6" />
      <select id="stem" style="max-width:130px">
        <option value="">自动今日日干</option>
        <option value="甲">日干：甲</option><option value="乙">日干：乙</option>
        <option value="丙">日干：丙</option><option value="丁">日干：丁</option>
        <option value="戊">日干：戊</option><option value="己">日干：己</option>
        <option value="庚">日干：庚</option><option value="辛">日干：辛</option>
        <option value="壬">日干：壬</option><option value="癸">日干：癸</option>
      </select>
    </div>
    <div class="row">
      <button id="castBtn">起一卦 / 排盘</button>
      <button id="clearBtn" class="sec">清空输入</button>
    </div>
    <pre id="out">点击「起一卦 / 排盘」生成卦象...</pre>
  </div>
  <script>
    let seq = 0;
    const pending = new Map();
    window.addEventListener('message', (ev) => {
      const d = ev.data || {};
      if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
        pending.get(d.reqId)(d);
        pending.delete(d.reqId);
      }
    });
    function callAction(action, payload) {
      return new Promise((resolve) => {
        const reqId = 'ly_' + (++seq);
        pending.set(reqId, resolve);
        window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
      });
    }
    async function doCast() {
      const out = document.getElementById('out');
      out.textContent = '起卦中...';
      const payload = {
        question: document.getElementById('q').value.trim(),
        lines: document.getElementById('lines').value.trim(),
        dayStem: document.getElementById('stem').value.trim(),
      };
      const res = await callAction('cast', payload);
      if (res && res.ok && res.result && res.result.chartText) {
        out.textContent = res.result.chartText;
      } else {
        out.textContent = (res && (res.error || (res.result && res.result.error))) || '起卦失败';
      }
      window.parent.postMessage({ type: 'hakimi-ext-resize', height: 460 }, '*');
    }
    document.getElementById('castBtn').onclick = doCast;
    document.getElementById('clearBtn').onclick = () => {
      document.getElementById('q').value = '';
      document.getElementById('lines').value = '';
      document.getElementById('stem').value = '';
    };
  <\/script>
</body>
</html>`;
}

export default {
  id: 'liuyao-divination',
  name: '六爻起卦排盘',
  version: '1.0.0',
  description: '零 Token 真随机六爻起卦与排盘（本卦、动爻、之卦、互卦、八宫世应、纳甲、六亲、可选自动日干六神），支持实摇爻值与控制台沙箱面板。',
  module: 'daily',
  capabilities: [],
  menuGroup: '占卜与玄学',
  menuAliases: ['六爻', '起卦', '排盘', '算卦'],
  menuCommands: [
    { cmd: '/六爻', usage: '/六爻 [问题] [788976] [日干:甲]', desc: '模拟三枚钱起卦并排盘（0 Token）', scope: 'all' },
    { cmd: '/起卦', usage: '/起卦 [问题] [7,8,8,9,7,6]', desc: '同 /六爻，支持传入实摇爻值（初爻到上爻）', scope: 'all' },
    { cmd: '/liuyao', usage: '/liuyao [问题] [788976] [日干:癸]', desc: '英文别名，输出完整六爻卦盘', scope: 'all' },
  ],

  settings: [
    { key: 'autoDayStem', label: '自动按北京时间今日日干排六神', type: 'boolean', default: true },
    { key: 'recordToHistory', label: '起卦摘要写入近期聊天历史（便于后续解卦，本身仍 0 Token）', type: 'boolean', default: true },
    { key: 'showNotes', label: '排盘末尾显示爻值说明', type: 'boolean', default: true },
  ],

  commands: {
    '/六爻': async ({ args, config }) => runCastCommand(args, config),
    '/起卦': async ({ args, config }) => runCastCommand(args, config),
    '/liuyao': async ({ args, config }) => runCastCommand(args, config),
  },

  hooks: {
    onBeforeWake: async ({ recentUserText }) => {
      if (!TOPIC_RE.test(String(recentUserText || ''))) {
        return {};
      }
      return {
        extraPrompt: '[liuyao-divination] 若对方想要真随机起卦/排盘，可提示直接发 /六爻 或 /起卦（支持附问题、实摇爻值788976、日干:甲，0 Token 秒出盘）；若近期聊天历史里已有六爻卦盘且对方要求解卦，请直接结合该卦盘与人设口吻解读（勿编造未提供的月建/日辰/旬空）。',
      };
    },
  },

  setupGuide: async ({ config }) => {
    const info = computeBeijingDayGanZhi();
    return {
      title: '六爻起卦排盘已就绪',
      summary: '纯本地真随机排盘，无网络/文件/外部进程权限需求。',
      notice: `QQ 群或私聊直接发送 /六爻、/起卦 或 /liuyao 即可 0 Token 出盘；若启用「写入近期历史」，后续可直接让猫猫解卦。`,
      panelAction: 'renderPanel',
      panelTitle: '六爻交互试卦面板',
      panelHeight: 460,
      checks: [
        { id: 'ready', label: '排盘引擎', status: 'ok', detail: '已就绪（node:crypto 真随机）' },
        {
          id: 'daystem',
          label: '今日日干（北京时间）',
          status: config?.autoDayStem === false ? 'info' : 'ok',
          detail: `${info.dateLabel} ${info.dayGanZhi}日（${config?.autoDayStem === false ? '已关闭自动六神' : '自动排六神已开启'}）`,
        },
      ],
      steps: [
        { title: '群聊/私聊快速起卦', detail: '发送 /六爻 今天财运 或 /起卦 788976 面试，0 Token 秒回完整卦盘。' },
        { title: '让猫猫解卦', detail: '出盘后直接 @猫猫 说“帮我解一下刚才那卦”。' },
      ],
    };
  },

  actions: {
    cast: {
      label: '起一卦',
      description: '随机摇六爻或按传入爻值排盘',
      run: async ({ config, payload = {} }) => {
        const autoDayStem = config?.autoDayStem !== false;
        const showNotes = config?.showNotes !== false;
        const manualStem = String(payload.dayStem || '').trim();
        let dayStem = manualStem;
        let daySource = manualStem ? 'manual' : '';
        if (!dayStem && autoDayStem) {
          const info = computeBeijingDayGanZhi();
          dayStem = info.dayStem;
          daySource = `auto:${info.dateLabel}:${info.dayGanZhi}`;
        }
        const result = castLiuyao({
          lines: payload.lines || '',
          question: payload.question || '',
          dayStem,
          daySource,
        });
        if (result.error) return { ok: false, error: result.error };
        return {
          ok: true,
          chartText: formatLiuyaoChart(result, { showNotes }),
          summary: buildLiuyaoSummary(result),
          result,
        };
      },
    },
    renderPanel: {
      label: '渲染内嵌试卦面板',
      hidden: true,
      run: async () => ({ ok: true, html: buildPanelHtml() }),
    },
  },
};
