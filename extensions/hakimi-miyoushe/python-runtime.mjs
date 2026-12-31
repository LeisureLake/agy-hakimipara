import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,lstat,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

export class RuntimePreparationError extends Error {
  constructor(message,code){super(message);this.name='RuntimePreparationError';this.code=code;}
}
const MESSAGES={
  platform:'此插件需要 Windows 64 位系统。',integrity:'插件文件完整性校验未通过，请重新导入完整插件。',missing:'插件缺少服务文件，请重新导入完整插件。',busy:'服务正在准备，请稍后重新打开面板。',file_in_use:'服务文件正在使用或目录不可写，请等待旧服务退出并检查文件权限。',prepare:'无法准备服务，请检查磁盘空间或重新导入完整插件。',startup_timeout:'服务启动超时，请稍后重试。',old_service:'旧服务正在退出，请稍后重试，账号数据会保留。',spawn:'无法启动服务，请检查 Python 和文件权限。',exit:'服务已退出，请稍后重试。',handshake:'服务版本不匹配，请重新导入完整插件。',stdin:'服务连接中断，请稍后重试。',
  python_missing:'未找到可用的 Python。请安装 Windows 64 位 CPython 3.11 或更新版本，并启用 Python Launcher 或加入 PATH；插件不会下载解释器。',requirements:'插件依赖清单无效，请重新导入完整插件。',python_environment:'Python 私有环境目录不可用，请检查沙箱文件权限。',python_timeout:'Python 依赖准备超过十分钟，请检查网络后重试。',venv:'无法创建 Python 私有环境，请确认已安装含 venv 的完整 Python，并检查沙箱写入权限。',dependencies:'Python 依赖准备未完成，请检查 Python 和 PyPI 网络访问后重试。',preparing:'正在准备 Python 依赖，请稍后重试。',
};
export const runtimePreparationMessage=error=>Object.hasOwn(MESSAGES,error?.code)?MESSAGES[error.code]:'服务暂时不可用，请检查 Python 或重新导入完整插件。';
const hash=value=>createHash('sha256').update(value).digest('hex');
const PROBE="import json,sys,struct,platform,venv; print(json.dumps({'implementation':platform.python_implementation(),'version':list(sys.version_info[:3]),'bits':struct.calcsize('P')*8,'executable':sys.executable,'build':sys.version,'base_prefix':sys.base_prefix,'venv':True}))";
const missingPython=()=>new RuntimePreparationError('未找到可用的 Python。请安装 Windows 64 位 CPython 3.11 或更新版本，并启用 Python Launcher 或加入 PATH；插件不会下载解释器。','python_missing');
export function pythonProcess(executable,args,{cwd,timeoutMs,env}={}){
  return new Promise((resolve,reject)=>{
    let child,output='',settled=false;
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(result);};
    const terminate=()=>{
      if(!child||child.exitCode!==null||child.killed)return;
      const systemRoot=env?.SystemRoot||env?.SYSTEMROOT||process.env.SystemRoot||process.env.SYSTEMROOT;
      if(process.platform==='win32'&&child.pid&&systemRoot){
        // venv/ensurepip 可能再开子进程；仅结束本次 spawn 已知 PID 的进程树。
        try{
          const stopper=spawn(path.join(systemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{env,windowsHide:true,stdio:'ignore',shell:false});
          stopper.once('error',()=>{if(child.exitCode===null)child.kill();});
          stopper.once('exit',code=>{if(code!==0&&child.exitCode===null)child.kill();});
        }catch{child.kill();}
      }else child.kill();
    };
    const timer=setTimeout(()=>{finish(new Error('process_timeout'));terminate();},timeoutMs);
    try{child=spawn(executable,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','ignore'],shell:false});}catch{finish(new Error('process_unavailable'));return;}
    child.once('error',()=>finish(new Error('process_unavailable')));
    child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.length>65536){finish(new Error('process_output'));terminate();}});
    child.once('close',code=>finish(null,{code,stdout:output}));
  });
}
function safeEnvironment(homeDir){
  const env={HOME:homeDir,USERPROFILE:homeDir,PYTHON_MANAGER_AUTOMATIC_INSTALL:'false'};
  for(const name of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP'])if(typeof process.env[name]==='string')env[name]=process.env[name];
  // 不传 PYLAUNCHER_ALLOW_INSTALL、Python/Pip 用户配置和任何 Bot 凭据。
  return env;
}
function accepted(value,min){
  return value?.implementation==='CPython'&&value.bits===64&&value.venv===true&&Array.isArray(value.version)&&value.version.length>=2&&value.version.every(Number.isInteger)&&(value.version[0]>min[0]||(value.version[0]===min[0]&&value.version[1]>=min[1]))&&typeof value.executable==='string'&&path.isAbsolute(value.executable)&&typeof value.build==='string'&&typeof value.base_prefix==='string';
}
export async function findPython({run=pythonProcess,homeDir,deadline,min=[3,11],env=safeEnvironment(homeDir)}){
  const probe=async(executable,prefix=[])=>{
    try{
      const remaining=deadline-Date.now();if(remaining<=0)return null;
      const result=await run(executable,[...prefix,'-I','-B','-c',PROBE],{timeoutMs:Math.min(3000,remaining),env});
      if(result.code!==0)return null;
      const value=JSON.parse(result.stdout);
      return accepted(value,min)?value:null;
    }catch{return null;}
  };
  const preferred=await probe('py',['-3']);if(preferred)return preferred;
  try{
    const remaining=deadline-Date.now();
    if(remaining>0){
      const result=await run('py',['--list-paths'],{timeoutMs:Math.min(3000,remaining),env});
      if(result.code===0)for(const line of result.stdout.split(/\r?\n/)){
        const match=/([A-Za-z]:[\\/].*?python(?:\d+(?:\.\d+)?)?\.exe)"?\s*$/i.exec(line);
        if(match){const found=await probe(match[1]);if(found)return found;}
      }
    }
  }catch{}
  for(const executable of ['python','python3']){const found=await probe(executable);if(found)return found;}
  if(Date.now()>=deadline)throw new RuntimePreparationError(runtimePreparationMessage({code:'python_timeout'}),'python_timeout');
  throw missingPython();
}
function lockedPackages(text){
  const packages=[];
  for(const line of text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'))){
    const match=/^([a-zA-Z0-9][a-zA-Z0-9._-]*)==([a-zA-Z0-9][a-zA-Z0-9.+!_-]*)$/.exec(line);
    if(!match)throw new RuntimePreparationError('插件依赖清单无效，请重新导入完整插件。','requirements');
    packages.push([match[1],match[2]]);
  }
  if(!packages.length||new Set(packages.map(([name])=>name.toLowerCase().replace(/[-_.]+/g,'-'))).size!==packages.length)throw new RuntimePreparationError('插件依赖清单无效，请重新导入完整插件。','requirements');
  return packages;
}
async function regularDirectory(target){
  await mkdir(target,{recursive:true});
  const info=await lstat(target);
  if(!info.isDirectory()||info.isSymbolicLink())throw new RuntimePreparationError('Python 私有环境目录不可用，请检查沙箱文件权限。','python_environment');
}
export async function preparePythonEnvironment({storageRoot,runtimeDir,requirements,min=[3,11],deadline,phase=()=>{},run=pythonProcess}){
  const env=safeEnvironment(path.dirname(storageRoot));
  const execute=async(executable,args,limit=600000)=>{
    const remaining=deadline-Date.now();
    if(remaining<=0)throw new RuntimePreparationError('Python 依赖准备超过十分钟，请检查网络后重试。','python_timeout');
    return run(executable,args,{cwd:runtimeDir,env,timeoutMs:Math.min(limit,remaining)});
  };
  phase('python');
  const interpreter=await findPython({run,homeDir:path.dirname(storageRoot),deadline,min,env});
  const requirementPath=path.join(runtimeDir,requirements),text=await readFile(requirementPath,'utf8'),packages=lockedPackages(text);
  const envHash=hash(JSON.stringify({interpreter,requirements:hash(text)})),envs=path.join(storageRoot,'envs');
  await regularDirectory(envs);
  const pointer=path.join(envs,envHash+'.ready.json');
  const verify=async(executable,envDir)=>{
    const script="import json,sys,importlib.metadata as m; expected="+JSON.stringify(packages)+"; bad=[n for n,v in expected if m.version(n)!=v]; import genshin,fastapi,uvicorn,qrcode,PIL; print(json.dumps({'ok':not bad,'prefix':sys.prefix}))";
    try{
      const info=await lstat(executable);if(!info.isFile()||info.isSymbolicLink())return false;
      const result=await execute(executable,['-I','-B','-c',script],15000),value=JSON.parse(result.stdout);
      return result.code===0&&value.ok===true&&typeof value.prefix==='string'&&path.resolve(value.prefix).toLowerCase()===path.resolve(envDir).toLowerCase();
    }catch{return false;}
  };
  phase('verifying');
  try{
    const pointerInfo=await lstat(pointer);if(!pointerInfo.isFile()||pointerInfo.isSymbolicLink())throw Error();
    const ready=JSON.parse(await readFile(pointer,'utf8'));
    if(ready.hash===envHash&&typeof ready.directory==='string'&&new RegExp('^p-'+envHash.slice(0,12)+'-[0-9a-f]{8}$').test(ready.directory)){
      const envDir=path.join(envs,ready.directory),info=await lstat(envDir);
      if(info.isDirectory()&&!info.isSymbolicLink()){
        const executable=path.join(envDir,'Scripts','python.exe');
        if(await verify(executable,envDir))return {executable,envDir,envHash};
      }
    }
  }catch{}
  // Windows 未开启长路径时，pip 自带的深层包目录会超过 MAX_PATH；完整身份仍由 ready 清单中的 hash 校验。
  const envDir=path.join(envs,'p-'+envHash.slice(0,12)+'-'+randomBytes(4).toString('hex')),executable=path.join(envDir,'Scripts','python.exe');
  await regularDirectory(envDir);
  let temporary;
  try{
    phase('venv');
    const created=await execute(interpreter.executable,['-I','-B','-m','venv',envDir],45000);
    if(created.code!==0)throw new RuntimePreparationError('无法创建 Python 私有环境，请确认已安装含 venv 的完整 Python，并检查沙箱写入权限。','venv');
    phase('dependencies');
    const installed=await execute(executable,['-I','-B','-m','pip','--isolated','--no-input','--disable-pip-version-check','install','--index-url','https://pypi.org/simple','--timeout','15','--retries','1','--no-cache-dir','--no-deps','--requirement',requirementPath]);
    if(installed.code!==0)throw new RuntimePreparationError('Python 依赖安装未完成，请检查能否访问 PyPI，稍后重新打开面板重试。','dependencies');
    phase('verifying');
    if(!await verify(executable,envDir))throw new RuntimePreparationError('Python 依赖校验未通过，请检查 Python 版本并重新准备。','dependencies');
    const checked=await execute(executable,['-I','-B','-m','pip','--isolated','--no-input','--disable-pip-version-check','check'],15000);
    if(checked.code!==0)throw new RuntimePreparationError('Python 依赖不完整，请重新准备私有环境。','dependencies');
    temporary=pointer+'.'+randomBytes(6).toString('hex')+'.tmp';
    await writeFile(temporary,JSON.stringify({hash:envHash,directory:path.basename(envDir)}));
    await rename(temporary,pointer);temporary=null;
    return {executable,envDir,envHash};
  }catch(error){
    if(error instanceof RuntimePreparationError)throw error;
    throw new RuntimePreparationError('Python 依赖准备未完成，请检查 Python 和网络后重试。','dependencies');
  }finally{if(temporary)try{await rm(temporary,{force:true});}catch{}}
}
