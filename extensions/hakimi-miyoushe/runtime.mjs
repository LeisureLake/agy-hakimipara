import {readFile,writeFile,mkdir,readdir,lstat,copyFile,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {RuntimePreparationError,runtimePreparationMessage,preparePythonEnvironment} from './python-runtime.mjs';
export {RuntimePreparationError,runtimePreparationMessage} from './python-runtime.mjs';

const ENTRY='bootstrap.py',PREPARE_TIMEOUT_MS=600000;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const invalid=()=>new RuntimePreparationError('内置服务完整性校验未通过，请重新导入完整插件。','integrity');
function safeRelative(name){
  if(typeof name!=='string'||! /^(?:bootstrap\.py$|requirements\.txt$|(?:service|licenses)\/)/.test(name))return false;
  return name.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/[\\:\x00-\x1f<>"|?*]/.test(part)&&!/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
async function directory(target){
  try{await mkdir(target);}catch(error){if(error.code!=='EEXIST')throw error;}
  const info=await lstat(target);
  if(!info.isDirectory()||info.isSymbolicLink())throw invalid();
}
async function listFiles(root,prefix=''){
  const info=await lstat(root);
  if(!info.isDirectory()||info.isSymbolicLink())throw invalid();
  const files=[];
  for(const name of await readdir(root)){
    const relative=prefix?prefix+'/'+name:name,absolute=path.join(root,name),entry=await lstat(absolute);
    if(entry.isSymbolicLink())throw invalid();
    if(entry.isDirectory())files.push(...await listFiles(absolute,relative));
    else if(entry.isFile())files.push(relative);
    else throw invalid();
  }
  return files;
}
async function readManifest(sourceDir,platform,arch){
  if(platform!=='win32'||arch!=='x64')throw new RuntimePreparationError('此内置服务需要 64 位 Windows。','platform');
  let raw;
  try{
    if(!(await lstat(path.join(sourceDir,'manifest.json'))).isFile())throw invalid();
    raw=await readFile(path.join(sourceDir,'manifest.json'));
  }catch(error){
    if(error.code==='ENOENT')throw new RuntimePreparationError('插件缺少内置服务，请重新导入包含运行时的完整插件。','missing');
    throw error;
  }
  let manifest;
  try{manifest=JSON.parse(raw.toString('utf8'));}catch{throw invalid();}
  if(manifest.schema!==2||manifest.api!==2||manifest.platform!==platform||manifest.arch!==arch||manifest.entry!==ENTRY||manifest.python?.requirements!=='requirements.txt'||!Array.isArray(manifest.python?.min)||manifest.python.min.length!==2||manifest.python.min[0]!==3||!Number.isInteger(manifest.python.min[1])||manifest.python.min[1]<11||typeof manifest.version!=='string'||!/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(manifest.version)||!Array.isArray(manifest.capabilities)||!['qq-tenants','png'].every(cap=>manifest.capabilities.includes(cap))||!Array.isArray(manifest.files)||!manifest.files.length)throw invalid();
  const names=new Set();
  for(const file of manifest.files){
    if(!file||!safeRelative(file.path)||!Number.isSafeInteger(file.size)||file.size<0||!/^[0-9a-f]{64}$/.test(file.sha256))throw invalid();
    const name=file.path.toLowerCase();
    if(names.has(name))throw invalid();
    names.add(name);
  }
  if(!names.has(ENTRY)||!names.has('requirements.txt')||!names.has('service/main.py')||!manifest.files.some(file=>file.path.startsWith('licenses/')))throw invalid();
  return {manifest,raw,digest:digest(raw)};
}
async function verify(root,bundle){
  try{
    const actual=await listFiles(root),expected=['manifest.json',...bundle.manifest.files.map(file=>file.path)];
    if(actual.length!==expected.length||actual.some(file=>!expected.includes(file))||digest(await readFile(path.join(root,'manifest.json')))!==bundle.digest)throw invalid();
    for(const file of bundle.manifest.files){
      const absolute=path.join(root,...file.path.split('/')),info=await lstat(absolute);
      if(!info.isFile()||info.isSymbolicLink()||info.size!==file.size||digest(await readFile(absolute))!==file.sha256)throw invalid();
    }
  }catch(error){if(error instanceof RuntimePreparationError)throw error;throw invalid();}
}
async function acquireLock(root,deadline){
  const lock=path.join(root,'prepare.lock'),id=randomBytes(12).toString('hex');
  for(;;){
    let acquired=false;
    try{
      await mkdir(lock);acquired=true;
      await writeFile(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,id}));
      return async()=>{
        try{if(JSON.parse(await readFile(path.join(lock,'owner.json'),'utf8')).id===id)await rm(lock,{recursive:true,force:true});}catch{}
      };
    }catch(error){
      if(acquired){try{await rm(lock,{recursive:true,force:true});}catch{}throw error;}
      if(error.code!=='EEXIST')throw error;
    }
    // 仅回收已确认退出的准备进程留下的锁；不结束任何进程，不动运行中程序。
    try{
      const owner=JSON.parse(await readFile(path.join(lock,'owner.json'),'utf8'));
      if(Number.isSafeInteger(owner.pid)&&owner.pid>0){
        try{process.kill(owner.pid,0);}catch(error){
          if(error.code==='ESRCH'){
            const stale=lock+'.stale-'+id;
            try{await rename(lock,stale);await rm(stale,{recursive:true,force:true});}catch{}
            continue;
          }
        }
      }
    }catch{}
    if(Date.now()>=deadline)throw new RuntimePreparationError('内置服务正在准备，请稍后重新打开面板。','busy');
    await sleep(100);
  }
}

// homeDir 默认只能来自宿主净室的 os.homedir()；不探测主用户目录或安装器路径。
export function createRuntimeInstaller({sourceDir,homeDir=os.homedir(),platform=process.platform,arch=process.arch,pythonRunner,prepareTimeoutMs=PREPARE_TIMEOUT_MS}){
  const storageRoot=path.join(homeDir,'.hakimi-miyoushe'),versions=path.join(storageRoot,'versions'),dataDir=path.join(storageRoot,'data');
  let preparing,progress={state:'idle',phase:'checking',error:null};
  async function install(){
    let release,staging;
    const deadline=Date.now()+prepareTimeoutMs;
    progress={state:'preparing',phase:'checking',error:null};
    try{
      const bundle=await readManifest(sourceDir,platform,arch);
      await verify(sourceDir,bundle);
      await mkdir(homeDir,{recursive:true});
      await directory(storageRoot);await directory(versions);await directory(dataDir);
      release=await acquireLock(storageRoot,deadline);
      const runtimeDir=path.join(versions,bundle.digest);
      let valid=false;
      try{await verify(runtimeDir,bundle);valid=true;}catch{}
      if(!valid){
        staging=path.join(versions,'.preparing-'+randomBytes(12).toString('hex'));
        await directory(staging);
        for(const file of bundle.manifest.files){
          const output=path.join(staging,...file.path.split('/'));
          await mkdir(path.dirname(output),{recursive:true});
          await copyFile(path.join(sourceDir,...file.path.split('/')),output);
        }
        await writeFile(path.join(staging,'manifest.json'),bundle.raw);
        await verify(staging,bundle);
        try{
          await lstat(runtimeDir);
          // 损坏副本移出有效版本路径；健康旧版本始终保留，避免 Windows 文件占用。
          await rename(runtimeDir,runtimeDir+'.corrupt-'+randomBytes(6).toString('hex'));
        }catch(error){if(error.code!=='ENOENT')throw error;}
        await rename(staging,runtimeDir);staging=null;
      }
      const python=await preparePythonEnvironment({storageRoot,runtimeDir,requirements:bundle.manifest.python.requirements,min:bundle.manifest.python.min,deadline,run:pythonRunner,phase:phase=>{progress={state:'preparing',phase,error:null};}});
      progress={state:'ready',phase:'ready',error:null};
      return {runtimeDir,executable:python.executable,args:['-I','-B',path.join(runtimeDir,ENTRY)],cwd:runtimeDir,dataDir,digest:digest(bundle.digest+python.envHash),sourceDigest:bundle.digest,environmentHash:python.envHash,envDir:python.envDir,version:bundle.manifest.version,api:bundle.manifest.api};
    }catch(error){
      const failure=error instanceof RuntimePreparationError?error:new RuntimePreparationError(runtimePreparationMessage({code:['EPERM','EBUSY','EACCES'].includes(error.code)?'file_in_use':'prepare'}),['EPERM','EBUSY','EACCES'].includes(error.code)?'file_in_use':'prepare');
      progress={state:'error',phase:progress.phase,error:runtimePreparationMessage(failure),code:failure.code};
      throw failure;
    }finally{
      if(staging)try{await rm(staging,{recursive:true,force:true});}catch{}
      if(release)await release();
    }
  }
  return {prepare(){if(!preparing)preparing=install().finally(()=>{preparing=null;});return preparing;},status:()=>({...progress})};
}

const serviceKey=Symbol.for('hakimi-miyoushe.runtime.v1');
const live=service=>service?.child?.exitCode===null&&!service.child.killed;
// 同一受信宿主 worker 的扩展快照共享内存句柄；令牌只留内存，不写入文件或设置。
export function createRuntimeService({prepare,status,spawnProcess=spawn,parentPid=process.pid,sharedState,timeoutMs=30000}){
  const shared=sharedState||(globalThis[serviceKey]??=new Map());
  let starting;
  async function stopOld(service,remaining){
    if(!live(service))return;
    await new Promise((resolve,reject)=>{
      const done=()=>{clearTimeout(timer);service.child.removeListener('exit',done);resolve();};
      const timer=setTimeout(()=>{service.child.removeListener('exit',done);reject(new RuntimePreparationError('旧服务正在退出，请稍后重试。账号数据将继续保留。','old_service'));},Math.min(10000,remaining));
      service.child.once('exit',done);
      // --watch-stdin 令服务收到 EOF 后正常关闭，而非覆盖或强杀正在使用的程序。
      service.child.stdin.end();
      if(!live(service))done();
    });
  }
  function launch(prepared,remaining,slot){
    return new Promise((resolve,reject)=>{
      const token=randomBytes(32).toString('hex');
      let child,settled=false,buffer='';
      const fail=error=>{
        if(settled)return;settled=true;clearTimeout(timer);
        if(child&&child.exitCode===null&&!child.killed)child.kill();
        reject(error);
      };
      const timer=setTimeout(()=>fail(new RuntimePreparationError('内置服务启动超时，请稍后重试。','startup_timeout')),remaining);
      try{child=spawnProcess(prepared.executable,[...(prepared.args||[]),'--parent',String(parentPid),'--data-dir',prepared.dataDir,'--watch-stdin'],{windowsHide:true,stdio:['pipe','pipe','ignore'],cwd:prepared.cwd||path.dirname(prepared.executable)});}catch{
        fail(new RuntimePreparationError('无法启动内置服务，请检查 Windows 文件权限或重新导入插件。','spawn'));return;
      }
      child.once('error',()=>fail(new RuntimePreparationError('无法启动内置服务，请检查 Windows 文件权限或重新导入插件。','spawn')));
      child.once('exit',()=>{
        if(slot.current?.child===child)slot.current=null;
        fail(new RuntimePreparationError('内置服务已退出，请稍后重试；若仍失败，请重新导入完整插件。','exit'));
      });
      child.stdout.on('data',chunk=>{
        if(settled)return;
        buffer+=chunk.toString();
        if(buffer.length>4096){fail(new RuntimePreparationError('内置服务响应异常，请重新导入完整插件。','handshake'));return;}
        if(!buffer.includes('\n'))return;
        try{
          const info=JSON.parse(buffer.split('\n')[0]);
          if(!Number.isInteger(info.port)||info.port<1||info.port>65535||info.version!==prepared.version||info.api!==2||!Array.isArray(info.capabilities)||!['qq-tenants','png'].every(cap=>info.capabilities.includes(cap)))throw Error();
          settled=true;clearTimeout(timer);
          const service={child,token,port:info.port,digest:prepared.digest,dataDir:prepared.dataDir,api:2};
          slot.current=service;resolve(service);
        }catch{fail(new RuntimePreparationError('内置服务版本不匹配，请重新导入完整插件。','handshake'));}
      });
      child.stdin.on('error',()=>fail(new RuntimePreparationError('内置服务连接中断，请稍后重试。','stdin')));
      child.stdin.write(token+'\n');
    });
  }
  async function start(){
    if(status){
      const current=status();
      if(current.state==='error')throw new RuntimePreparationError(runtimePreparationMessage({code:current.code}),current.code||'prepare');
      if(current.state!=='ready'){
        void prepare().catch(()=>{});
        throw new RuntimePreparationError(runtimePreparationMessage({code:'preparing'}),'preparing');
      }
    }
    const deadline=Date.now()+timeoutMs;
    let timer;
    const prepared=await Promise.race([prepare(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new RuntimePreparationError('内置服务准备超时，请稍后重试。','startup_timeout')),timeoutMs);})]).finally(()=>clearTimeout(timer));
    let slot=shared.get(prepared.dataDir);
    if(!slot){slot={current:null,transition:null};shared.set(prepared.dataDir,slot);}
    const job=(slot.transition||Promise.resolve()).catch(()=>{}).then(async()=>{
      if(live(slot.current)&&slot.current.digest===prepared.digest&&slot.current.dataDir===prepared.dataDir&&slot.current.api===2)return slot.current;
      const remaining=()=>{const ms=deadline-Date.now();if(ms<=0)throw new RuntimePreparationError('内置服务准备超时，请稍后重试。','startup_timeout');return ms;};
      await stopOld(slot.current,remaining());
      return launch(prepared,remaining(),slot);
    });
    slot.transition=job;
    try{return await job;}finally{if(slot.transition===job)slot.transition=null;}
  }
  return {start(){if(!starting)starting=start().finally(()=>{starting=null;});return starting;}};
}
