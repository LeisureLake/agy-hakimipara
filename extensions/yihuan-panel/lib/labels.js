// 异环的枚举值 → 中文（工坊接口给的是英文 key，群里得说人话）

export const ATTRIBUTE_LABEL = {
  guang: '光',
  zhou: '咒',
  an: '暗',
  ling: '灵',
  hun: '魂',
  xiang: '相'
};

export const ARC_DISC_TYPE_LABEL = {
  solid_state: '固态',
  liquid_state: '液态',
  gaseous_state: '气态',
  plasma: '等离子态',
  aggregation: '聚合态'
};

export const COMBAT_ROLE_LABEL = {
  output: '输出',
  buff: '增益',
  survival: '生存'
};

export function attributeLabel(key) {
  const k = String(key ?? '').trim();
  return ATTRIBUTE_LABEL[k] || k;
}

export function arcDiscTypeLabel(key) {
  const k = String(key ?? '').trim();
  return ARC_DISC_TYPE_LABEL[k] || k;
}

export function combatRoleLabel(key) {
  const k = String(key ?? '').trim();
  return COMBAT_ROLE_LABEL[k] || k;
}

/** 一行角色简介：5 星 · 光 · 固态 · 增益 */
export function charTags(char) {
  const bits = [];
  if (char?.rarity) bits.push(`${char.rarity} 星`);
  if (char?.attribute) bits.push(attributeLabel(char.attribute));
  if (char?.arcDiscType) bits.push(arcDiscTypeLabel(char.arcDiscType));
  if (char?.combatRole) bits.push(combatRoleLabel(char.combatRole));
  return bits;
}
