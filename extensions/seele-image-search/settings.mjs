export default [
  {
    "key": "sauceKey",
    "label": "SauceNAO API Key",
    "type": "password",
    "default": "",
    "secret": true
  },
  {
    "key": "obFallback",
    "type": "boolean",
    "default": true,
    "label": "兼容官方 4.9.10：启用本机 OneBot HTTP 回图通道",
    "description": "宿主已提供原生 replyToCommand 时优先走原生；官方 4.9.10 未提供时自动通过下方本机 127.0.0.1 OneBot HTTP 端口回图。"
  },
  {
    "key": "port",
    "type": "number",
    "default": 0,
    "label": "本机 OneBot HTTP 端口（官方 4.9.10 回图 & 识图取图，如 3002，0 关闭）"
  },
  {
    "key": "bot",
    "type": "text",
    "label": "识图绑定的机器人 QQ 号",
    "default": ""
  },
  {
    "key": "obKey",
    "type": "password",
    "secret": true,
    "label": "本机 OneBot HTTP 授权（按协议端设置）",
    "default": ""
  },
  {
    "key": "compress",
    "label": "自动压缩聊天大图",
    "type": "boolean",
    "default": true,
    "description": "开启时自动缩小超限图片。关闭时仍转 PNG，超出宿主限制仅发来源。"
  },
  {
    "key": "limit",
    "label": "压缩阈值（MiB）",
    "type": "number",
    "default": 4,
    "description": "0.25 至 4，按转 PNG 后的体积判断"
  },
  {
    "key": "count",
    "label": "默认返回图片数",
    "type": "number",
    "default": 3,
    "description": "1 至 3，预留一次出处回复"
  },
  {
    "key": "natural",
    "label": "识别明确的自然语言请求",
    "type": "boolean",
    "default": true
  },
  {
    "key": "sources",
    "label": "显示作品出处",
    "type": "boolean",
    "default": true
  },
  {
    "key": "access",
    "label": "使用范围",
    "type": "select",
    "default": "all",
    "options": [
      {
        "label": "工作台允许的会话",
        "value": "all"
      },
      {
        "label": "仅控制台主人",
        "value": "owner"
      },
      {
        "label": "主人和白名单用户",
        "value": "list"
      }
    ],
    "description": "仍遵循工作台过滤规则"
  },
  {
    "key": "allowed",
    "label": "用户白名单",
    "type": "text",
    "default": "",
    "description": "QQ 号以逗号分隔"
  },
  {
    "key": "blocked",
    "label": "用户黑名单",
    "type": "text",
    "default": "",
    "description": "QQ 号以逗号分隔，优先拦截"
  },
  {
    "key": "groups",
    "label": "限定群号",
    "type": "text",
    "default": "",
    "description": "留空跟随工作台"
  },
  {
    "key": "cooldown",
    "label": "冷却秒数",
    "type": "number",
    "default": 5
  },
  {
    "key": "daily",
    "label": "用户每日检索次数",
    "type": "number",
    "default": 30,
    "description": "0 不限"
  },
  {
    "key": "groupDaily",
    "label": "每群每日检索次数",
    "type": "number",
    "default": 100,
    "description": "0 不限"
  },
  {
    "key": "exempt",
    "label": "主人免插件内部频率限制",
    "type": "boolean",
    "default": true
  },
  {
    "key": "reverse",
    "label": "启用 SauceNAO 识图",
    "type": "boolean",
    "default": true
  },
  {
    "key": "high",
    "label": "自动取图相似度（%）",
    "type": "number",
    "default": 90
  },
  {
    "key": "low",
    "label": "候选相似度（%）",
    "type": "number",
    "default": 75
  },
  {
    "key": "wall",
    "label": "启用 Wallhaven",
    "type": "boolean",
    "default": true
  },
  {
    "key": "wallKey",
    "label": "Wallhaven 密钥",
    "type": "password",
    "default": "",
    "secret": true
  },
  {
    "key": "safe",
    "label": "启用 Safebooru",
    "type": "boolean",
    "default": true
  },
  {
    "key": "bing",
    "label": "启用 Bing 图片",
    "type": "boolean",
    "default": true
  },
  {
    "key": "ddg",
    "label": "启用 DuckDuckGo 图片",
    "type": "boolean",
    "default": true
  },
  {
    "key": "commons",
    "label": "启用维基共享资源",
    "type": "boolean",
    "default": true
  },
  {
    "key": "google",
    "label": "启用 Google 图片（消耗 SerpAPI 额度）",
    "type": "boolean",
    "default": false
  },
  {
    "key": "serpKey",
    "label": "SerpAPI 密钥",
    "type": "password",
    "default": "",
    "secret": true
  },
  {
    "key": "pixiv",
    "label": "启用 Pixiv",
    "type": "boolean",
    "default": true
  },
  {
    "key": "pixivToken",
    "label": "Pixiv Access Token",
    "type": "password",
    "default": "",
    "secret": true
  },
  {
    "key": "refresh",
    "label": "Pixiv Refresh Token",
    "type": "password",
    "default": "",
    "secret": true
  },
  {
    "key": "minWidth",
    "label": "最小宽度（已知尺寸时）",
    "type": "number",
    "default": 0
  },
  {
    "key": "minHeight",
    "label": "最小高度（已知尺寸时）",
    "type": "number",
    "default": 0
  },
  {
    "key": "candidates",
    "label": "每源候选数",
    "type": "number",
    "default": 20,
    "description": "5 至 40"
  },
  {
    "key": "smart",
    "label": "视觉模型选图（需单独配置，发送关键词和候选缩略图）",
    "type": "boolean",
    "default": false
  },
  {
    "key": "clientId",
    "label": "Pixiv OAuth 客户端 ID",
    "type": "password",
    "secret": true,
    "default": ""
  },
  {
    "key": "clientSecret",
    "label": "Pixiv OAuth 客户端密钥",
    "type": "password",
    "secret": true,
    "default": ""
  },
  {
    "key": "visionURL",
    "label": "视觉模型 HTTPS 完整接口地址",
    "type": "password",
    "secret": true,
    "default": ""
  },
  {
    "key": "visionModel",
    "label": "视觉模型名称",
    "type": "text",
    "secret": false,
    "default": ""
  },
  {
    "key": "visionKey",
    "label": "视觉模型密钥",
    "type": "password",
    "secret": true,
    "default": ""
  }
]
