import fs from 'node:fs'
import os from 'node:os'
import {createPlugin} from './plugin.mjs'

const app=createPlugin(process.env.QQ_CAT_PLUGIN_SANDBOX==='1' ? os.homedir() : '')
app.actions.panel={
  label:'打开手账',
  hidden:true,
  run() {
    const read=file=>fs.readFileSync(new URL(file,import.meta.url),'utf8')
    const html=read('panel.html')
      .replace('/* panel.css */',()=>read('panel.css'))
      .replace('<!-- illustration -->',()=>read('tram.svg'))
      .replace('/* panel.js */',()=>read('panel.js'))
    return {ok:true,html}
  }
}
export default app
