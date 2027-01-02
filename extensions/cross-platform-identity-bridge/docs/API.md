# 事件与示例

SDK 的 sdk.d.ts 只声明模板会用到的子集，完整 API 1 字段见 AUTHORING.md。按签名返回对象或 Promise。默认沙箱命令与普通钩子单次预算 3 秒，动作默认 10 秒。超时或异常可能触发熔断，不能假设回调一定重试。回调应尊重 signal，及时释放资源。全部例子默认不申请额外系统能力。

```js
commands: {
  '/hello-kit': ({ rawText, config }) =>
    rawText === '/hello-kit' ? { handled: true, reply: String(config.note) } : {}
}
```

命令匹配时才进入 commands。对象写法接收 command、rawText、字符串 args、本插件 config 与会话上下文。返回空对象继续处理。用户消息到达时 onMessage({text,sessionKey,config}) 可返回 {block:true,reply:'收到'}。唤醒前 onBeforeWake({recentUserText,config}) 可按主题返回 {extraPrompt:'公开提示'}，无关时返回 {}。禁止在提示中携带私人资料。

```js
hooks: { onTick: ({minuteKey}) => ({
  deliveries: [{target:'owner_private',text:'提醒 '+minuteKey}]
}) }
```

定时只在获准时执行。nowMs、minuteKey、config 不含目标账号。无效投递会被过滤。新作者先用完整包 examples.mjs 试跑，面板、媒体及模型示例都不访问真实服务。


## 第一批宿主能力（可选，API 1 兼容）

在开发者中心下载完整 SDK，把 session-counter.mjs 单独放进数据目录的 extensions 文件夹。在扩展管理表格「能力」列授权会话存储，再在 QQ 中发送 /计数 或 /查数。设置页可开启每日提醒，另需在定时投递设置中把 session-counter 加入白名单。停止扩展会取消后续投递。停用和卸载默认保留计数。重新安装后需重新授权。

命令按需声明 hostAccess，返回一次 hostRequest 并标记 handled。普通 reply、设置、菜单和钩子仍按原协议工作。命令处理期不回传函数，动作由宿主检查后执行并仅答复触发命令的会话。调试试跑不会执行这些副作用。

```js
export default {
  id:'short-answer', name:'简单问答', version:'1.0.0', hostAccess:['model'],
  commands:{'/简答':({args})=>({handled:true,hostRequest:{kind:'model',prompt:args}})}
}
```

| 权限 | hostRequest | 边界 |
|---|---|---|
| storage | get、set、increment、remove，传 key，set 另传字符串 value | 每插件每会话独立，最多 64 键、16 KiB，值最长 1000 字符。键使用字母开头的 1–48 位字母、数字、点、下划线或短横线。 |
| model | model，传 prompt | 仅已启用的 OpenAI 兼容辅助模型，不带上下文、工具或主模型凭据。每插件 10 秒一次，总并发 3，超时 12 秒，请求最多 1000 字符、输出上限参数 256 Token。供应商必须回传 usage，按 plugin:插件ID 记账。 |
| media | face，传整数 id 0–399，或 image，传 base64 | 仅当前 QQ 会话。图片只接收原始 Base64 的 PNG/JPEG 静图，最大 192 KiB，每边最多 2048 像素。禁止本地路径和远端 URL。 |

宿主仅接受可解析的 QQ 和微信会话键。媒体只在 QQ 命令通路可用。模型服务不回传用量时无法准确记账，会拒绝返回生成文本，但服务商仍可能计费。不要向模型提交隐私信息。

旧版升级沿用相同 id 和设置键。get 或 increment 可给 previousKey，缺少新键时从同一插件、同一会话的旧键读取，首次递增时写入新键。旧键保留供回退，回退不会重放升级后的新增计数。入口、版本或权限声明改变后需重新核准授权。默认不启用试点插件。

### 会话计数器示例
如需单独安装，可将以下完整代码保存为 session-counter.mjs。
```js
// Optional first-party sample. Copy this single file into extensions/.
export default {
  id: 'session-counter',
  name: '会话计数器',
  version: '1.1.0',
  module: 'daily',
  description: '只记录当前会话的计数。可选每日给主人发送一条提醒。',
  hostAccess: ['storage'],
  capabilities: [],
  settings: [
    {key:'remind',type:'boolean',label:'每天本地时间 09:00 提醒主人（需另开定时白名单）',default:false},
  ],
  menuCommands: [
    {command:'/计数',description:'为当前会话加一'},
    {command:'/查数',description:'查看当前会话的计数'},
  ],
  commands: {
    '/计数':()=>({handled:true,hostRequest:{kind:'increment',key:'count',previousKey:'total'}}),
    '/查数':()=>({handled:true,hostRequest:{kind:'get',key:'count',previousKey:'total'}}),
  },
  hooks: {
    onTick:({config,nowMs})=>{
      const at=new Date(nowMs);
      return config.remind===true && at.getHours()===9 && at.getMinutes()===0
        ? {deliveries:[{target:'owner_private',text:'今天可以用 /计数 记录一次进度。'}]}
        : {deliveries:[]};
    },
  },
};
```
