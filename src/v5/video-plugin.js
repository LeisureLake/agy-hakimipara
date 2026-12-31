import { stripLeadingAtMentions } from '../idiom-analyzer.js';
import { truncateText } from '../md-to-plain.js';
import { parseDirectVideoExtractCommand } from './social-video-format.js';
// First-party policy only. Lookup, download, recall and delivery stay with the host.
export const videoPlugin = {
    enabled: (tools) => tools?.sendExtractedVideo !== false,
    reserves: (text) => Boolean(parseDirectVideoExtractCommand(text)),
    help: '🎬 外链视频提取用法：发送「.提取视频 <微博/小红书/抖音/B站/X链接>」，或引用一条带视频链接/卡片的消息回复「.提取视频」，即可免唤醒 0-Token 提取 MP4 视频直发群里。',
    match(plain, quotedText, local, text) {
        // Preserve a single candidate pool so recognized social URLs still outrank generic links.
        const quoted = [quotedText, local?.text, local?.plain, text].filter(Boolean).join('\n');
        return parseDirectVideoExtractCommand(stripLeadingAtMentions(plain), quoted);
    },
    describe({ platform, title }) {
        const captionLine = `🎬 ${platform}视频${title ? '：' + truncateText(title, 48) : ''}`;
        const safeTitle = String(title || platform || 'video')
            .replace(/[\\/:*?"<>|\r\n]+/g, '_')
            .trim()
            .slice(0, 48) || 'video';
        return { captionLine, fileName: `${safeTitle}.mp4` };
    },
    failure(error) {
        return `⚠️ 视频提取失败：${truncateText(String(error instanceof Error ? error.message : error), 120)}`;
    },
};
export async function videoDecision(policy, plain, url) {
    const command = stripLeadingAtMentions(plain).trim().match(/^[/.。#!！]\s*\S+/u)?.[0];
    // Never give a package the signed URL, quoted message, cookies or local path.
    const plan = await policy.call('plan', { command, urls: url ? ['candidate'] : [] });
    if (url)
        return plan?.kind === 'extract' && plan.index === 0 ? '' : null;
    if (plan?.kind !== 'help' || typeof plan.text !== 'string' || plan.text.length > 1500 || !plan.text.trim())
        return null;
    return plan.text;
}
export async function videoDescription(policy, { platform, title }) {
    const result = await policy.call('describe', { platform, title });
    const captionLine = result?.captionLine, fileName = result?.fileName;
    if (typeof captionLine !== 'string' || !captionLine.trim() || captionLine.length > 240)
        return null;
    if (typeof fileName !== 'string' || !/^([^\\/:*?"<>|\x00-\x1f]{1,96})\.mp4$/iu.test(fileName))
        return null;
    return { captionLine, fileName };
}
