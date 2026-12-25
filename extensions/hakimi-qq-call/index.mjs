import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';

const here=import.meta.dirname;
const root=path.basename(path.dirname(here))==='.hakimi-cache'?path.resolve(here,'../..'):here;
const data=path.join(os.homedir(),'.hakimi-qq-call');
const python=path.join(data,'venv','Scripts','python.exe');
const waiting=path.join(data,'waiting.json');
const job=path.join(data,'request.json');
const phrases=new Set(['/打电话','给我打个电话','现在打给我']);
const stop={handled:true,block:true,recordToHistory:false};
const answer=reply=>({...stop,reply});
const ready=()=>fs.existsSync(python)&&fs.existsSync(path.join(data,'ready-020'));

async function dial(ctx){
  const text=String(ctx.command ? ctx.rawText : ctx.text).trim().replace(/[。！!]$/,'');
  if(!phrases.has(text)) return ctx.command?stop:{};
  const id=String(ctx.userId);
  if(ctx.isOwner!==true || ctx.kind!=='private'||ctx.sessionKey!=='qq:private:'+id ||
      !/^[1-9]\d{4,12}$/.test(id) || String(ctx.id)!==id) return stop;
  try {
    const state=JSON.parse(fs.readFileSync(waiting,'utf8'));
    if(state.id!==id) return stop;
    if(Math.abs(Date.now()-state.time)>7000) return answer('电话未待机，请在电脑上开启。');
    if(state.busy || fs.existsSync(job)) return answer('当前忙线，请稍后再试。');
    const tmp=job+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({id,time:Date.now(),session:state.session}),{mode:0o600});
    fs.renameSync(tmp,job);
    return answer('已请求回拨，请留意 QQ 来电。');
  }catch{return answer('请先在电脑上打开电话并开启待机。');}
}

async function launch(install){
  if(process.platform!=='win32')return {ok:false,message:'仅支持 Windows'};
  if(!install&&!ready())return {ok:false,message:'请先安装电话组件'};
  const args=install?['-3.13','-B',path.join(root,'setup_call.py'),data]:['-B',path.join(root,'panel.py'),data];
  try{
    if(install) await promisify(execFile)('py.exe',['-3.13','--version'],{windowsHide:true,timeout:5000});
    const child=spawn(install?'py.exe':python,args,{cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
    await new Promise((resolve,reject)=>child.once('spawn',resolve).once('error',reject));
    child.unref();
    return {ok:true,message:'请查看 Windows 桌面窗口。'};
  }catch{return {ok:false,message:'请先安装 Windows Python 3.13 x64（含 py 启动器与 Tk）。'};}
}

export default {
  id:'hakimi-qq-call',name:'哈基米·QQ 语音电话',version:'0.2.0',author:'seele',
  menuCommands:[{cmd:'/打电话',desc:'请求 QQ 语音回拨',scope:'private',ownerOnly:true}],
  commands:{'/打电话':dial},hooks:{onMessage:dial},
  actions:{
    install:{label:'安装电话组件',timeoutMs:8000,run:()=>launch(true)},
    open:{label:'打开电话',run:()=>launch(false)},
    check:{label:'检测线路',timeoutMs:12000,async run(){
      if(!ready())return {ok:true,message:'尚未安装电话组件'};
      const {stdout}=await promisify(execFile)(python,['-B',path.join(root,'panel.py'),data,'--check'],{windowsHide:true,timeout:10000});
      return {ok:true,message:/UI OK [1-9]/.test(stdout)?'检测到双向虚拟线路':'请安装 VB-CABLE 和 Hi-Fi Cable 并重启'};
    }},
  },
};
