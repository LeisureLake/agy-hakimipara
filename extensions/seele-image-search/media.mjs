import {lookup} from 'node:dns/promises'
import https from 'node:https'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {isIPv4} from 'node:net'

export class Hint extends Error {}
export const MiB=1048576
export function publicIP(ip){
  if(!isIPv4(ip))return false
  const [a,b,c]=ip.split('.').map(Number)
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<32||
    a===100&&b>=64&&b<=127||a===192&&(b===168||b===0||b===88)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)
}
export function link(s){
  try{
    const u=new URL(s)
    if(/^https?:$/.test(u.protocol)&&!u.port&&!u.username&&!u.password&&u.href.length<4096 &&
       !u.hostname.includes(':')&&(!isIPv4(u.hostname)||publicIP(u.hostname)))return u.href
  }catch{}
  return ''
}
// 固定本次解析的公网地址，跳转重新校验，带授权的请求不跟随跳转。
export async function request(url,{headers={},body,max=4*MiB,redirects=0,signal,timeout=9500}={}){
  if(!link(url))throw Error('地址不支持')
  const u=new URL(url)
  const abort=AbortSignal.any([AbortSignal.timeout(timeout),...(signal?[signal]:[])])
  const {address}=await Promise.race([lookup(u.hostname,{family:4}),new Promise((_,reject)=>
    abort.addEventListener('abort',()=>reject(Error('超时')),{once:true}))])
  if(!publicIP(address))throw Error('不可访问此地址')
  const res=await new Promise((resolve,reject)=>{
    const req=(u.protocol==='https:'?https:http).request(u,{
      agent:false,signal:abort,family:4,lookup:(_name,_opt,cb)=>cb(null,address,4),
      method:body?'POST':'GET',headers:{'user-agent':'SeeleImageSearch/1.0 (QQBot image client)',
        ...headers,...(body?{'content-length':Buffer.byteLength(body)}:{})}
    },resolve)
    req.on('error',reject)
    req.end(body)
  })
  if(res.statusCode>=300&&res.statusCode<400&&redirects>0&&!body&&res.headers.location){
    res.destroy()
    return request(new URL(res.headers.location,u).href,{max,redirects:redirects-1,signal:abort})
  }
  if(res.statusCode!==200||Number(res.headers['content-length'])>max){
    res.destroy()
    const err=Error('响应异常')
    err.status=res.statusCode
    throw err
  }
  const parts=[]
  let size=0
  for await(const part of res){
    if((size+=part.length)>max){res.destroy();throw Error('超出下载上限')}
    parts.push(part)
  }
  return Buffer.concat(parts)
}
export function imageType(b){
  if(!Buffer.isBuffer(b)||b.length<16||b.length>24*MiB)throw Error('图片大小无效')
  if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png'
  if(b[0]===255&&b[1]===216&&b[2]===255)return 'jpeg'
  if(/^GIF8[79]a/.test(b.toString('ascii',0,6)))return 'gif'
  if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp'
  throw Error('非受支持图片')
}
const browserImgHeaders={'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36','accept':'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8'}
const wikiImgHeaders={'user-agent':'SeeleImageSearch/1.0 (https://github.com/LeisureLake/agy-hakimipara; MIT)'}
export async function download(src,signal){
  const u=new URL(src)
  const headers=/(^|\.)pximg\.net$/i.test(u.hostname)?{...browserImgHeaders,referer:'https://www.pixiv.net/'}
    :/(^|\.)wikimedia\.org$/i.test(u.hostname)?wikiImgHeaders:browserImgHeaders
  const b=await request(src,{max:24*MiB,redirects:3,headers,signal})
  imageType(b)
  return b
}
function ff(args,input,signal){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.env.FFMPEG_PATH||'ffmpeg',args,{windowsHide:true,timeout:15000,signal,
      stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}})
    const pieces=[]
    let length=0
    child.once('error',reject)
    child.stdin.on('error',()=>{})
    child.stdout.on('data',b=>{
      if((length+=b.length)>20*MiB)child.kill()
      else pieces.push(b)
    })
    child.once('close',code=>code===0?resolve(Buffer.concat(pieces)):reject(Error('FFmpeg')))
    child.stdin.end(input)
  })
}
export const hasFF=signal=>ff(['-version'],undefined,signal).then(b=>b.toString().includes('ffmpeg version'),()=>false)
export async function dhash(b,signal){
  const codec={png:'png',jpeg:'mjpeg',gif:'gif',webp:'webp'}[imageType(b)]
  const raw=await ff(['-hide_banner','-loglevel','error','-max_alloc','268435456','-protocol_whitelist','pipe',
    '-f','image2pipe','-c:v',codec,'-max_pixels','64000000','-threads','2','-i','pipe:0',
    '-frames:v','1','-vf','scale=9:8:flags=area,format=gray','-f','rawvideo','pipe:1'],b,signal)
  if(raw.length<72)return ''
  let min=255,max=0
  for(let i=0;i<72;i++){if(raw[i]<min)min=raw[i];if(raw[i]>max)max=raw[i]}
  if(max-min<6)return ''
  let bits=0n
  for(let y=0;y<8;y++){
    for(let x=0;x<8;x++)bits=(bits<<1n)|(raw[y*9+x]>raw[y*9+x+1]?1n:0n)
  }
  return bits.toString(16).padStart(16,'0')
}
export function hamming(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==16||b.length!==16)return 64
  let x=BigInt('0x'+a)^BigInt('0x'+b),n=0
  while(x){x&=x-1n;n++}
  return n
}
export async function jpeg(b,side,quality,signal){
  const codec={png:'png',jpeg:'mjpeg',gif:'gif',webp:'webp'}[imageType(b)]
  return ff(['-hide_banner','-loglevel','error','-max_alloc','268435456','-protocol_whitelist','pipe',
    '-f','image2pipe','-c:v',codec,'-max_pixels','64000000','-threads','2','-i','pipe:0',
    '-frames:v','1','-map_metadata','-1','-vf','scale=w=min(iw\\,'+side+'):h=min(ih\\,'+side+'):force_original_aspect_ratio=decrease',
    '-q:v',String(quality),'-threads','2','-c:v','mjpeg','-f','image2pipe','pipe:1'],b,signal)
}

function fits(buf,limit){
  if(buf.length<32||buf.length>limit)return false
  const w=buf.readUInt32BE(16),h=buf.readUInt32BE(20)
  return w>0&&h>0&&w<=16384&&h<=16384&&w*h<=25000000
}
export async function chatImage(b,c,signal){
  const type=imageType(b)
  const limit=c.compress?Math.floor(c.limit*MiB):4*MiB
  if(type==='png'&&fits(b,limit))return b
  const codec={jpeg:'mjpeg',png:'png',webp:'webp',gif:'gif'}[type]
  for(const side of (c.compress?[0,2048,1440,1024,736,512,360,240]:[0])){
    if(signal?.aborted)break
    if(!side&&type==='png')continue
    const resize=side?['-vf','scale=w=min(iw\\,'+side+'):h=min(ih\\,'+side+'):force_original_aspect_ratio=decrease']:[]
    try{
      const png=await ff(['-loglevel','error','-max_alloc','268435456','-protocol_whitelist','pipe','-f','image2pipe',
        '-c:v',codec,'-max_pixels','64000000','-threads','2','-i','pipe:0','-frames:v','1','-map_metadata','-1',...resize,
        '-threads','2','-pix_fmt','rgba','-c:v','png','-compression_level','4','-f','image2pipe','pipe:1'],b,signal)
      if(imageType(png)==='png'&&fits(png,limit))return png
    }catch(e){
      if(e.code==='ENOENT')throw new Hint('未找到 FFmpeg，请确认控制台进程可从 PATH 调用。')
      if(!side&&c.compress)continue
      if(side)throw new Hint('FFmpeg 无法转换这张图片。')
    }
  }
  throw new Hint(c.compress?'图片无法转换到可发送的大小。':'关闭了大图压缩，原尺寸 PNG 无法通过控制台发送。')
}
