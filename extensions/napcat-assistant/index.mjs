import { readFile, lstat } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const meta = JSON.parse(await readFile(new URL('extension.json', import.meta.url), 'utf8'));
const run = promisify(execFile);
const localOpts = { shell:false, windowsHide:true };
const states = new Set(['idle','starting','qr','scanned','connected','reconnecting','duplicate','mismatch','expired','error','busy','unavailable']);
const sessionId = /^[a-f0-9]{32}$/;
const unavailable = (detail='请按插件说明编译并校验本机 Windows 组件，再刷新面板。') =>
  ({ mode:'idle', stage:'unavailable', ready:false, canChoose:false, masked:'', minimized:false, session:'', detail });

// Only the default local data layout is supported. No executable paths from the panel or config.
async function verified(extensionDir) {
  if (process.platform !== 'win32' || !extensionDir || !path.isAbsolute(extensionDir)) return null;
  const profile = path.resolve(extensionDir, '../../../..');
  const expected = path.join(profile,'.gemini','agy-hakimipara','extensions',meta.id);
  if (path.relative(expected,extensionDir) !== '') return null;
  const dir=path.join(profile,'AppData','Local','HakimiNapCat','capsule');
  if ((await lstat(dir)).isSymbolicLink()) return null;
  // The native component follows its source, independently of store metadata.
  const sha=buffer=>createHash('sha256').update(buffer).digest('hex');
  const source=await readFile(new URL('native/NapCatPanel.cs',import.meta.url),'utf8');
  const sourceHash=sha(source.replace(/\r\n/g,'\n'));
  const exe=path.join(dir,'NapCatPanel-'+sourceHash.slice(0,16)+'.exe');
  const file = await lstat(exe);
  if (!file.isFile() || file.size>256*1024) return null;
  const record=await lstat(exe+'.build.json');
  if (!record.isFile() || record.size>4096) return null;
  const receipt=JSON.parse(await readFile(exe+'.build.json','utf8'));
  if(sourceHash!==receipt.source || sha(await readFile(exe))!==receipt.binary) return null;
  return exe;
}

// Only fixed verbs and a stop nonce are passed on the command line.
async function snapshot(exe, verb='status', session='') {
  const args = [verb];
  if (verb === 'stop') args.push(session);
  const { stdout } = await run(exe, args, { ...localOpts, cwd:path.dirname(exe), timeout:5000, maxBuffer:200*1024, encoding:'utf8' });
  const s=JSON.parse(stdout);
  if (!['idle','legacy','panel'].includes(s.mode) || !states.has(s.stage)) return unavailable();
  const result = { mode:s.mode, stage:s.stage, ready:s.ready===true, canChoose:s.canChoose!==false, minimized:s.minimized===true,
    session:s.mode==='panel' && sessionId.test(s.session) ? s.session : '',
    masked:/^•••• \d{4}$/.test(s.masked) ? s.masked : '',
    detail: typeof s.detail==='string' && s.detail.length<=120 ? s.detail : '' };
  if (verb==='scan' && s.mode==='panel' && s.stage==='qr' && result.session && typeof s.qr==='string' &&
      /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(s.qr)) result.qr=s.qr;
  return result;
}
let starting;
async function begin(exe, payload) {
  const before = await snapshot(exe);
  if (before.mode!=='idle' || before.stage!=='idle' || !before.canChoose) return before;
  const manual=Object.hasOwn(payload||{},'account');
  const account=manual ? payload.account : '';
  if (manual && (typeof account!=='string' || !/^[1-9][0-9]{4,11}$/.test(account))) {
    return { ...before, stage:'error', detail:'请填写首位非零的 5 至 12 位 QQ 号。' };
  }
  if (!manual && !before.ready) return { ...before, detail:'首次使用请先填写 QQ 号。' };
  // The explicit button starts one independent local worker. Reloading the console never launches QQ.
  const p=spawn(exe,['begin'],{...localOpts, cwd:path.dirname(exe), detached:true, stdio:['pipe','ignore','ignore']});
  p.stdin.on('error',()=>{});
  await new Promise((resolve,reject) => { p.once('spawn',resolve); p.once('error',reject); });
  p.stdin.end(account+'\n','ascii');
  p.unref();
  for(let i=0;i<12;i++) {
    await delay(220);
    const s=await snapshot(exe);
    if (s.mode!=='idle') return s;
  }
  return unavailable('连接助手未能完成启动，请刷新后检查状态。');
}
async function end(exe,payload) {
  if(payload?.confirm!==true || typeof payload.session!=='string' || !sessionId.test(payload.session))
    throw new Error('请在连接助手中确认停止。');
  const before=await snapshot(exe);
  if(before.mode!=='panel' || before.session!==payload.session) return before;
  await snapshot(exe,'stop',before.session);
  for(let i=0;i<16;i++) {
    await delay(260);
    const s=await snapshot(exe);
    if(s.mode!=='panel'||s.session!==before.session) return s;
  }
  return { ...before, detail:'正在关闭连接，稍后请刷新。' };
}
function action(label, fn) {
  return { label, hidden:true, timeoutMs:18000, run:async ({payload,extensionDir}={}) => {
    const exe=await verified(extensionDir).catch(()=>null);
    if (!exe) return unavailable();
    try {
      return await fn(exe,payload);
    } catch {
      // Do not forward process exceptions, file names, streams or QR data into host logs.
      return unavailable('本机助手未能完成操作，请刷新检查连接。');
    }
  }};
}
export default {
  ...meta,
  async setupGuide({extensionDir}={}) {
    const panel={title:'本机登录',panelAction:'panel',panelTitle:'NapCat连接助手',panelHeight:340};
    if (process.platform!=='win32') return {...panel,notice:'本版仅支持 Windows x64。'};
    if (await verified(extensionDir).catch(()=>null)) return panel;
    return {...panel,notice:'首次使用请按以下步骤配置。请勿同时用「协议端后台守护」启动同一实例。',
      steps:[
        {title:'准备运行环境',detail:'将 NapCat 4.18.42 独立 Node 版解压到 %LOCALAPPDATA%\\HakimiNapCat\\v4.18.42，确保该目录直接包含 node.exe、index.js 和 wrapper.node。'},
        {title:'配置机器人接入',detail:'使用本机反向 WebSocket 地址 ws://127.0.0.1:3120/onebot/v11/ws，设置非空访问令牌和主人 QQ。'},
        {title:'在本机编译组件',detail:'核对 MOD 内的 native 源码后，在 PowerShell 中运行下方命令，完成后点「刷新检测」。修改版本号无需重编译。',
         command:'& "$env:USERPROFILE\\.gemini\\agy-hakimipara\\extensions\\napcat-assistant\\native\\Build.ps1"'}
      ]};
  },
  actions:{
    panel:{label:'连接面板',hidden:true,run:async()=>({ok:true,html:await readFile(new URL('panel.html',import.meta.url),'utf8')})},
    status:action('读取状态',exe=>snapshot(exe)),
    scan:action('显示本次登录码',exe=>snapshot(exe,'scan')),
    start:action('启动并扫码',(exe,payload)=>starting??=(begin(exe,payload).finally(()=>{starting=undefined;}))),
    stop:action('确认停止',end),
    show:action('显示原窗口',exe=>snapshot(exe,'show')),
    minimize:action('最小化原窗口',exe=>snapshot(exe,'minimize'))
  }
};
