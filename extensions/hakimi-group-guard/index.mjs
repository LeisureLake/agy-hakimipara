import { readModerationSettings } from './settings.mjs';

export default {
  id: 'hakimi-group-guard',
  name: '哈基米·QQ 群管家',
  version: '1.1.0-beta.2',
  author: 'seele',
  license: 'MIT',
  module: 'ops',
  settings: [
    {
      key: 'groups',
      label: '生效群号',
      type: 'text',
      placeholder: '多个群号用逗号隔开',
      default: '',
    },
    {
      key: 'rules',
      label: '哪些消息算违规',
      type: 'textarea',
      placeholder: '例如：发布拉人或返利广告算违规。正常分享官方公告、引用违规内容协助举报，允许。',
      default: '',
      description: '最多 600 个字符。',
    },
    {
      key: 'autoRecall',
      label: '开启 AI 审核与自动撤回',
      type: 'boolean',
      default: false,
    },
  ],
  actions: {
    check: {
      label: '检查规则',
      run({ config }) {
        const result = readModerationSettings(config);
        if (result.error) return { ok: false, message: result.error };
        return { ok: true, message: '群号和规则格式有效。自动撤回需要配套的控制台宿主。', data: { nativeModeration: true } };
      },
    },
  },
};
