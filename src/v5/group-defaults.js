export const DEFAULT_REPEAT_CHAIN_CONFIG = Object.freeze({
    enabled: true,
    threshold: 3, // 连续相同消息条数达到 3 条触发跟风复读
    minDistinctUsers: 2, // 至少来自 2 位不同群友，防止单人刷屏诱导
    cooldownMs: 180000, // 同群复读冷却 3 分钟
    maxChars: 40, // 仅对 2~40 字短句生效
    allowInAtOnly: false, // 仅@唤醒群（含微信「群聊需@」）是否仍允许 0-Token 跟风复读
});
export const DEFAULT_LONG_FORWARD_CONFIG = Object.freeze({
    enabled: true,
    minChars: 280, // 超过 280 字符自动打包合并转发
    minLines: 8, // 或换行数 >= 8 行自动打包合并转发
    chunkMaxChars: 450, // 单个转发节点最大字符数
});
export const DEFAULT_GROUP_WELCOME_CONFIG = Object.freeze({
    enabled: false,
    mode: 'template',
    cooldownSec: 60,
    template: '欢迎 {name} 进群玩呀~',
});
export const DEFAULT_LOCAL_ASR_ENDPOINT = ['http:', '', '127.0.0.1:50000', 'api', 'v1', 'asr'].join('/');
export const DEFAULT_SMART_CHIME_CONFIG = Object.freeze({
    autoAsrEnabled: true,
    asrEndpoint: DEFAULT_LOCAL_ASR_ENDPOINT,
    asrModel: 'FunAudioLLM/SenseVoiceSmall',
    asrTimeoutMs: 12000,
    chimeProbability: 0.2,
    topicRelevanceThreshold: 0.25,
    privateAutoVoiceProb: 0,
    groupAutoVoiceProb: 0,
    privateAutoStickerProb: 0.25,
    groupAutoStickerProb: 0.2,
    chimeCooldownSec: 30,
    nonOwnerHourlyCap: 15,
    streakMaxReplies: 6,
    streakWindowSec: 180,
    burstMaxReplies: 10,
    burstWindowSec: 120,
    noOwnerStreakBrake: 6,
    noOwnerBrakeWindowSec: 3600,
    followUpWindowSec: 180,
    followUpCooldownSec: 4,
    followUpBoostProb: 0.75,
    followUpRelevanceDiscount: 0.5,
    autoVoiceMaxChars: 60,
    autoVoiceTimeoutMs: 4800,
    nightQuietStartHour: 1,
    nightQuietEndHour: 8,
});
