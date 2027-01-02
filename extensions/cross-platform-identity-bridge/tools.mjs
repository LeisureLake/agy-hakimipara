import {readFile,writeFile,lstat} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {spawnSync} from 'node:child_process';
import {developerPack,developerUnpack,developerDigest} from './developer-zip.mjs';
import {developerCheck,developerMarkdown} from './developer-check.mjs';
const action=process.argv[2];
const external=process.argv[3];
async function local(name,max=20*1024*1024) {
  const file=await lstat(name);
  if(!file.isFile()||file.size>max)throw Error('要求普通本地文件且未超限');
  return readFile(name);
}
async function source() {
  const ts=JSON.parse(await local('package.json')).language==='ts';
  const text=(await local(ts?'index.ts':'index.mjs')).toString('utf8');
  return ts ? stripTypeScriptTypes(text,{mode:'strip'}) : text;
}
async function prepare() {
  const files=new Map();
  for(const name of ['extension.json','README.md','LICENSE'])files.set(name,await local(name));
  const mf=JSON.parse(files.get('extension.json').toString('utf8'));
  const icon=typeof mf.icon==='string'?mf.icon.trim().replaceAll('\\','/'):'';
  if(icon && !/^(?:https?:|data:|\/|\.\.)/i.test(icon) && !icon.includes('..') && /\.(?:png|svg|webp|jpg|jpeg)$/i.test(icon)){
    const parts=icon.split('/');
    if(icon.includes(':')||parts.some(part=>!part||part==='.'))throw Error('要求相对图标路径');
    for(let i=1;i<parts.length;i++){
      if(!(await lstat(parts.slice(0,i).join('/'))).isDirectory())throw Error('图标目录不能使用链接');
    }
    files.set(icon,await local(icon,128*1024));
  }
  files.set('index.mjs',Buffer.from(await source()));
  return developerPack(files);
}
async function build(){
  const text=await source();
  if(JSON.parse(await local('package.json')).language==='ts')await writeFile('index.mjs',text);
}
function syntax(files,report){
  for(const [name,data] of files){
    if(!/\.[cm]?js$/i.test(name))continue;
    const check=spawnSync(process.execPath,['--check','--input-type='+(/\.cjs$/i.test(name)?'commonjs':'module')],
      {input:data,timeout:5000,env:{},windowsHide:true,maxBuffer:1024*1024});
    if(check.status!==0){
      report.blocked=true;
      report.findings.push({rule:'LOCAL02',severity:'block',file:'entry-'+Array.from(files.keys()).indexOf(name),
        line:Number(check.stderr?.toString().match(/\[stdin\]:(\d+)/)?.[1])||1,fix:'语法未通过或检查超时'});
    }
  }
}
async function audit() {
  const data=external?await local(external):await prepare();
  const files=await developerUnpack(data);
  const report={...developerCheck(files,true),sha256:await developerDigest(data)};
  syntax(files,report);
  await writeFile('report.json',JSON.stringify(report,null,2));
  await writeFile('report.md',developerMarkdown(report));
  console.log(developerMarkdown(report));
  if(report.blocked){ process.exitCode=1; return; }
  if(action==='pack'&&!external){
    const text=new TextDecoder().decode(files.get('index.mjs'));
    for(const k of ['id','version']){
      const literal=new RegExp('(?:^|[,{])\\s*'+k+'\\s*:\\s*["\\x27]([^"\\x27]+)["\\x27]').exec(text);
      const manifest=JSON.parse(new TextDecoder().decode(files.get('extension.json')));
      if(literal?.[1]!==manifest[k])throw Error('请使用与清单一致的入口字面量');
    }
    if(/(?:[a-z]:[\\/]|\/(?:Users|home)\/|sourceMappingURL=)/i.test(text))throw Error('删除本机路径和源码映射');
    await writeFile('plugin.zip',data);
  }
}
try {
  if(action==='build')await build();
  else if(action==='check'||action==='pack')await audit();
  else throw Error('未知命令');
} catch { console.error('静态检查或构建失败，请检查清单、路径和 ZIP 限制。'); process.exitCode=1; }
