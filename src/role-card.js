// 人格卡（roles/<名称>.md）的解析与「按仿真模式取用」。
//
// 为什么要分模式：
//   一代仿真（reserved）用空格分条、用 [SILENT] 表示沉默；
//   二代仿真（reserved2）必须用工具发言（qq_send_message 的数组分条），没有 [SILENT]。
//   同一张人格卡被两种模式共用时，一代专属指令会与二代工具协议冲突。
// 以前靠 currentRoleHintV2() 对正文做「逐行猜测 + 正则过滤」，既容易误伤又说不清边界。
//
// 现在改为显式标记：在标题里写模式，桥接只取当前模式适用的小节。
//   ## 表情包体系 〔二代〕      → 只在 reserved2 注入
//   ## 分条方式 〔一代〕        → 只在 reserved/chat 注入
//   ## 你是谁                   → 两种模式都注入
// 标记会在注入前从标题里去掉，模型看到的始终是干净的小节标题。
export const ROLE_INJECT_MODES = ['v1', 'v2'];

// 模式标记：`〔二代〕` / `[v2]` / `（reserved2）` 等写法都认。
const MODE_TAGS = [
  { mode: 'v2', re: /[\[〔（(]\s*(?:二代|2\s*代|v2|reserved2)\s*[\]〕）)]/gi },
  { mode: 'v1', re: /[\[〔（(]\s*(?:一代|1\s*代|v1|reserved)\s*[\]〕）)]/gi },
];

function detectMode(heading) {
  for (const tag of MODE_TAGS) {
    tag.re.lastIndex = 0;
    if (tag.re.test(heading)) return tag.mode;
  }
  return 'all';
}

function stripModeTags(heading) {
  let out = String(heading);
  for (const tag of MODE_TAGS) {
    tag.re.lastIndex = 0;
    out = out.replace(tag.re, '');
  }
  return out.replace(/[ \t]+$/, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * 按标题把人格卡拆成小节。
 * @returns {{mode: 'all'|'v1'|'v2', heading: string|null, lines: string[]}[]}
 */
export function parseRoleSections(text) {
  const sections = [];
  let current = null;
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  for (const line of normalized.split('\n')) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!heading) {
      if (!current) {
        current = { mode: 'all', heading: null, lines: [] };
        sections.push(current);
      }
      current.lines.push(line);
      continue;
    }
    const title = stripModeTags(heading[2]);
    current = { mode: detectMode(heading[2]), heading: title, lines: [`${heading[1]} ${title}`] };
    sections.push(current);
  }
  return sections;
}

/**
 * 取出某次仿真真正要注入的人格文本（已去掉模式标记）。
 * @param {'v1'|'v2'} mode
 */
export function selectRoleText(text, mode) {
  const want = mode === 'v1' ? 'v1' : 'v2';
  return parseRoleSections(text)
    .filter((section) => section.mode === 'all' || section.mode === want)
    .map((section) => section.lines.join('\n'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 报告每个小节在当前模式下是否会被注入，供控制台预览。
 * @param {'v1'|'v2'} mode
 */
export function roleSectionReport(text, mode) {
  const want = mode === 'v1' ? 'v1' : 'v2';
  return parseRoleSections(text).map((section) => ({
    heading: section.heading ?? '(开头部分)',
    mode: section.mode,
    injected: section.mode === 'all' || section.mode === want,
    chars: section.lines.join('\n').trim().length,
  }));
}

/** 统计各模式的字符数，用于控制台提示「去掉另一模式的专属小节后还剩多少」。 */
export function roleCharStats(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const sections = parseRoleSections(source);
  const sum = (list) => list.reduce((total, section) => total + section.lines.join('\n').trim().length, 0);
  return {
    total: source.length,
    common: sum(sections.filter((section) => section.mode === 'all')),
    v1Only: sum(sections.filter((section) => section.mode === 'v1')),
    v2Only: sum(sections.filter((section) => section.mode === 'v2')),
    v1: selectRoleText(source, 'v1').length,
    v2: selectRoleText(source, 'v2').length,
  };
}

// 一代仿真遗留指令：未加模式标记时，这些行在二代下会被兜底过滤。
// 正确做法是给所在小节加上 〔一代〕 标记。
export const GEN1_ROLE_LINE_RE = /\[SILENT\]|空格分隔|按空格|用空格|空格分句|空格代表|自动转发|回复会自动|输出\s*\[SILENT\]/i;
const GEN1_ROLE_LINE_MATCH_RE = /\[SILENT\]|空格分隔|按空格|用空格|空格分句|空格代表|自动转发|回复会自动|输出\s*\[SILENT\]/gi;

/**
 * 逐行分析人格卡在二代仿真（v2）下哪些行会被跳过、兜底过滤或超上限截断。
 * 与 bridge.js 的 currentRoleHintV2() 保持完全同源规则，供控制台实时标红展示。
 * @param {string} text
 * @param {{ maxChars?: number }} [opts]
 */
export function inspectRoleV2Filter(text, { maxChars = Infinity } = {}) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Number(maxChars) : Infinity;

  let currentMode = 'all';
  let currentHeading = '(开头部分)';
  let inExampleSection = false;
  let keptChars = 0;

  const lines = [];
  const filteredLines = [];
  let gen1DirectiveCount = 0;
  let v1SectionLineCount = 0;
  let overLimitLineCount = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const lineNumber = i + 1;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      currentMode = detectMode(heading[2]);
      currentHeading = stripModeTags(heading[2]) || '(未命名小节)';
      if (currentMode === 'v1') {
        inExampleSection = false;
      } else if (/^##\s*.*回复示例/.test(`${heading[1]} ${currentHeading}`)) {
        inExampleSection = true;
      } else if (inExampleSection && /^#{1,2}\s/.test(line)) {
        inExampleSection = false;
      }
    }

    if (currentMode === 'v1') {
      const entry = {
        lineNumber,
        line,
        status: 'v1_section',
        reason: 'v1_section',
        matches: [],
        sectionHeading: currentHeading,
      };
      lines.push(entry);
      if (line.trim()) {
        v1SectionLineCount += 1;
        filteredLines.push(entry);
      }
      continue;
    }

    // 与 selectRoleText('v2') + roleHintForMode('v2') 同步：先累计会进入二代文本的字符预算
    const effectiveLine = heading ? `${heading[1]} ${currentHeading}` : line;
    const nextChars = keptChars + effectiveLine.length + (keptChars > 0 ? 1 : 0);
    if (keptChars >= limit) {
      const entry = {
        lineNumber,
        line,
        status: 'over_limit',
        reason: 'over_limit',
        matches: [],
        sectionHeading: currentHeading,
      };
      lines.push(entry);
      if (line.trim()) {
        overLimitLineCount += 1;
        filteredLines.push(entry);
      }
      continue;
    }

    const matches = !inExampleSection ? [...line.matchAll(GEN1_ROLE_LINE_MATCH_RE)].map((m) => m[0]) : [];
    if (matches.length > 0) {
      const entry = {
        lineNumber,
        line,
        status: 'gen1_directive',
        reason: 'gen1_directive',
        matches,
        sectionHeading: currentHeading,
      };
      lines.push(entry);
      gen1DirectiveCount += 1;
      filteredLines.push(entry);
      keptChars = nextChars;
      continue;
    }

    keptChars = nextChars;
    lines.push({
      lineNumber,
      line,
      status: 'keep',
      reason: null,
      matches: [],
      sectionHeading: currentHeading,
    });
  }

  return {
    lines,
    filteredLines,
    gen1DirectiveCount,
    v1SectionLineCount,
    overLimitLineCount,
    totalFilteredCount: filteredLines.length,
  };
}
