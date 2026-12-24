import fs from 'node:fs'
import os from 'node:os'
import {createPlugin} from './plugin.mjs'

const read=file=>fs.readFileSync(new URL(file,import.meta.url),'utf8')
const art=name=>{
  try { return read(name+'.svg') }
  catch { return read('tram.svg') }
}
function story() {
  return read('story.html').replace(/<!-- (tram|cinema) -->/g,(_,name)=>
    art(name).replaceAll('id="','id="trial-').replaceAll('url(#','url(#trial-'))
}
function shell() {
  return read('panel.html').replace('/* panel.css */',()=>read('panel.css'))
}
// Independent read-only publication target, with no host bridge or editor.
export function demoHTML() {
  const head=shell().split('<!-- end of masthead -->')[0]
  return head+'<span id="state">虚构试阅</span></header>'+story()+
    '<script>'+read('story.js')+'\nstartStory()</script></body></html>'
}
const app=createPlugin(process.env.QQ_CAT_PLUGIN_SANDBOX==='1' ? os.homedir() : '')
app.actions.panel={
  label:'打开手账',
  hidden:true,
  run() {
    const html=shell()
      .replace('<!-- illustration -->',()=>['tram','window','cinema'].map(name=>
        '<div id="picture-'+name+'">'+art(name)+'</div>').join(''))
      .replace('<!-- trial -->',story)
      .replace('/* panel.js */',()=>read('story.js')+'\n'+read('panel.js'))
    return {ok:true,html}
  }
}
export default app
