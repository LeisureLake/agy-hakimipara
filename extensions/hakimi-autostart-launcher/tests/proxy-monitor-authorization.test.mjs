import test from 'node:test';
import assert from 'node:assert/strict';
import { createProxyMonitor } from '../proxy-monitor.mjs';

test('manual check cannot send or advance automatic alarm state; in-flight detection is revoked', async () => {
  let store = {proxyMonitor:{enabled:false,failThreshold:1,targetQQ:'12345'}};
  let sent = 0;
  const opts = {loadStoreFn:()=>store,appendLogFn:()=>{},sendQqFn:async()=>{sent++;return {ok:true}},getOneBotInfoFn:()=>({}),notifyFn:()=>{}};
  const monitor = createProxyMonitor({...opts,checkFn:async()=>({ok:false})});
  assert.equal((await monitor.checkNow({manual:true})).reachable,false);
  assert.equal(sent,0);
  assert.equal(monitor.getStatus().consecutiveFailures,0);

  let release;
  const pendingMonitor = createProxyMonitor({...opts,checkFn:()=>new Promise(r=>release=r)});
  store.proxyMonitor.enabled=true;
  const pending=pendingMonitor.checkNow();
  store.proxyMonitor.enabled=false;
  pendingMonitor.refreshSchedule();
  release({ok:false});
  assert.equal((await pending).reason,'cancelled');
  assert.equal(sent,0);
  pendingMonitor.stop();
});
