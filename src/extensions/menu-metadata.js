/**
 * 扩展声明式指令菜单元数据规范化工具 (src/extensions/menu-metadata.js)
 *
 * 零外部依赖，供主进程加载器 (loader-helpers.js) 与隔离沙箱子进程 (plugin-host-worker.mjs) 共用。
 * 允许任意扩展在 extension.json 或 export default 中声明结构化指令清单：
 *   - menuGroup:    可选分类名（如「娱乐互动」「群管工具」，<= 24 字）
 *   - menuAliases:  可选检索别名数组（如 ['人品', '运势']，最多 8 项）
 *   - menuCommands: 可选指令数组（最多 30 项）：
 *       { cmd, usage?, desc?, scope?: 'all' | 'group' | 'private', ownerOnly?: boolean }
 */

const VALID_MENU_SCOPES = new Set(['all', 'group', 'private']);
const MAX_MENU_COMMANDS = 30;
const MAX_MENU_ALIASES = 8;

function cleanInlineText(raw, maxLen) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeMenuGroup(raw) {
  return cleanInlineText(raw, 24);
}

export function normalizeMenuAliases(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = cleanInlineText(item, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_MENU_ALIASES) break;
  }
  return out;
}

export function normalizeMenuCommands(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const cmd = cleanInlineText(item.cmd ?? item.command ?? item.trigger, 64);
    if (!cmd) continue;
    const usage = cleanInlineText(item.usage, 120);
    const desc = cleanInlineText(item.desc ?? item.description, 160);
    const rawScope = String(item.scope || 'all').trim().toLowerCase();
    const scope = VALID_MENU_SCOPES.has(rawScope) ? rawScope : 'all';
    const ownerOnly = item.ownerOnly === true;
    out.push({
      cmd,
      ...(usage ? { usage } : {}),
      ...(desc ? { desc } : {}),
      scope,
      ...(ownerOnly ? { ownerOnly: true } : {}),
    });
    if (out.length >= MAX_MENU_COMMANDS) break;
  }
  return out;
}
