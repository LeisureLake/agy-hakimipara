const ORIGIN = 'https://www.xiaoheihe.cn';
const postLink = /^https:\/\/(?:www\.)?xiaoheihe\.cn\/app\/bbs\/link\/([0-9a-f]{12}|[0-9]{1,24})(?:[?#][^\s]*)?$/iu;
const reply = (text) => ({ handled: true, reply: text });

export default {
  id: 'heybox-community',
  name: '小黑盒社区 · 只读版',
  version: '1.1.1',
  module: 'daily',
  capsuleId: 'heybox-community',
  capsuleLabel: '小黑盒社区',
  commands: {
    '/heybox': async ({ args }) => {
      const input = String(args ?? '').trim();
      if (!input || /^home$/iu.test(input)) return reply('小黑盒官网：' + ORIGIN + '/\n搜索：/heybox search');
      if (/^search$/iu.test(input)) return reply('小黑盒搜索：' + ORIGIN + '/app/search\n请在小黑盒里输入关键词。');
      const candidate = /^post[ \t]+(\S+)$/iu.exec(input)?.[1];
      const id = candidate && postLink.exec(candidate)?.[1];
      if (id) return reply(ORIGIN + '/app/bbs/link/' + id);
      return reply('用法：/heybox home、/heybox search 或 /heybox post <小黑盒官方 HTTPS 帖子链接>');
    },
  },
};
