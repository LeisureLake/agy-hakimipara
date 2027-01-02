export const maxRuleLength = 600;

export function readModerationSettings(config = {}) {
  const groups = [...new Set(String(config.groups ?? '').trim().split(/[,，\s]+/u).filter(Boolean))];
  if (!groups.length || groups.length > 32 || groups.some(group => !/^[1-9]\d{4,12}$/u.test(group))) {
    return { error: '请输入有效的 QQ 群号，最多 32 个群。' };
  }

  const rules = String(config.rules ?? '').trim();
  if (!rules || rules.length > maxRuleLength) {
    return { error: '请填写违规规则，最多 600 个字符。' };
  }
  return { groups, rules, autoRecall: config.autoRecall === true };
}
