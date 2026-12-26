import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatFarmExtension } from '../index.mjs';
import { createFarmStorage } from '../src/storage.mjs';
import { createFarmUiController } from '../src/web/ui-controller.mjs';
import { resolveEffectiveConfig } from '../src/commands/router.mjs';

test('autonomous shopping obeys actual reserve and stale panel cannot undo owner revocation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-auth-'));
  try {
    const now = Date.now();
    const storage = createFarmStorage({dataDir:dir});
    let farm = storage.loadOwnerFarm({nowMs:now}).state;
    farm.coins = 20;
    storage.saveOwnerFarm(farm);
    const cfg = {aiAutonomyMode:'full', aiReserveCoins:10, aiProactiveCooldownHours:1};
    const ext = createCatFarmExtension({storageDir:dir, nowFn:()=>now, fetchImpl:()=>{throw new Error('network disabled in test')}});
    const pre = await ext.hooks.onBeforeWake({sessionKey:'private:12345',reason:'proactiveCheck',config:cfg,isOwnerSession:true,recentUserText:''});
    assert.ok(pre.extraPrompt);
    const reply = await ext.hooks.onAfterReply({sessionKey:'private:12345',triggerIsOwner:true,config:cfg,text:'[农场操作:买 草莓x2x3]'});
    assert.equal(reply.changedCount,0,JSON.stringify(reply));
    assert.equal(storage.loadOwnerFarm({nowMs:now}).state.coins,20);

    const controller = createFarmUiController({storage,getConfig:()=>cfg,nowFn:()=>now});
    farm = storage.loadOwnerFarm({nowMs:now}).state;
    farm.autoCare.autonomyModeOverride='off';
    storage.saveOwnerFarm(farm);
    const stale = controller.runAction({type:'patrol_config',autonomyModeOverride:'full',expectedAutonomy:{aiAutonomyMode:'full'}});
    assert.equal(stale.ok,false);
    assert.equal(resolveEffectiveConfig(cfg,storage.loadOwnerFarm({nowMs:now}).state).aiAutonomyMode,'off');
    assert.equal(resolveEffectiveConfig({},null).aiAutonomyMode,'off');
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
