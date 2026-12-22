import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountStore,accountState,accountLabels} from '../src/utils/platformAccounts.ts';

function receipt(verification) {
  return {verification,loggedIn:verification==='verified',updatedAt:verification==='none'?null:10};
}
const inventory = (verification='none') => ({bilibili:receipt(verification),douyu:receipt('saved')});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('account labels distinguish a locally saved login from verification and invalidation',()=>{
  assert.equal(accountLabels[accountState(undefined)],'未登录');
  assert.equal(accountLabels[accountState({loggedIn:true,updatedAt:5})],'已保存');
  assert.equal(accountLabels[accountState(receipt('verified'))],'已登录');
  assert.equal(accountLabels[accountState(receipt('unknown'))],'待验证');
  assert.equal(accountLabels[accountState(receipt('invalid'))],'需重新登录');
});

test('foreground refreshes coalesce, manual recheck bypasses the cache, network error keeps the last observation',async()=>{
  const checks=[];
  const store=createAccountStore(()=>({
    async getPlatformLoginStatus({force}) {
      checks.push(force);
      if(checks.length===3)throw Error('offline');
      return inventory(force?'unknown':'verified');
    }
  }));
  await Promise.all([store.refresh(),store.refresh()]);
  await store.refresh();
  assert.deepEqual(checks,[false]);
  assert.equal(store.snapshot().status.bilibili.verification,'verified');
  await store.refresh(true);
  await store.refresh(true);
  assert.deepEqual(checks,[false,true,true]);
  assert.equal(store.snapshot().status.bilibili.verification,'unknown');
  assert.equal(store.snapshot().failed,true);
});

test('a successful clear supersedes a slow login check and affects only the selected platform',async()=>{
  const deferred=Promise.withResolvers();
  let calls=0;
  const store=createAccountStore(()=>({
    getPlatformLoginStatus:()=>++calls===1?deferred.promise:Promise.resolve(inventory()),
    clearPlatformCookie:async platform=>({platform,ok:true,saved:false,loggedIn:false}),
  }));
  const events=[];
  const unsubscribe=store.onChange((...args)=>events.push(args));
  const stale=store.refresh();
  assert.equal(await store.run('bilibili','clear'),null);
  await tick();
  deferred.resolve(inventory('verified'));
  await stale;
  assert.equal(store.snapshot().status.bilibili.verification,'none');
  assert.equal(store.snapshot().status.douyu.verification,'saved');
  assert.deepEqual(events,[['bilibili','clear']]);
  unsubscribe();
  await store.run('douyu','clear');
  assert.equal(events.length,1);
});

test('login and import report success for saved-only platforms, duplicate actions stay blocked',async()=>{
  const deferred=Promise.withResolvers();
  const events=[];
  const store=createAccountStore(()=>({
    getPlatformLoginStatus:async()=>inventory(),
    openPlatformLogin:()=>deferred.promise,
    savePlatformCookie:async platform=>({platform,ok:true,saved:true,loggedIn:false,verification:'saved'}),
  }));
  store.onChange((...args)=>events.push(args));
  const first=store.run('douyu','login');
  assert.equal(store.snapshot().busy.platform,'douyu');
  assert.match(await store.run('bilibili','login'),/等待/);
  deferred.resolve({platform:'douyu',ok:true,saved:true,loggedIn:false,verification:'saved'});
  assert.equal(await first,null);
  assert.equal(await store.run('douyu','save','fixture-only'),null);
  assert.equal(store.snapshot().busy,undefined);
  assert.deepEqual(events,[['douyu','login'],['douyu','save']]);
  assert.ok(!JSON.stringify(store.snapshot()).includes('fixture-only'));
});

test('cancelled window, failed verification and rejected imports never notify playback or expose raw errors',async()=>{
  let actions=0;
  const store=createAccountStore(()=>({
    getPlatformLoginStatus:async()=>inventory('verified'),
    openPlatformLogin:async platform=>({platform,ok:true,loggedIn:false}),
    savePlatformCookie:async platform=>{throw Error(platform==='bilibili'?'暂时无法向 B 站验证登录，fixture-only':'fixture-only')},
  }));
  store.onChange(()=>actions++);
  await store.refresh();
  assert.match(await store.run('bilibili','login'),/未保存/);
  const network=await store.run('bilibili','save','test');
  assert.match(network,/保留原记录/);
  assert.doesNotMatch(network,/fixture-only/);
  assert.doesNotMatch(await store.run('douyu','save','test'),/fixture-only/);
  assert.equal(store.snapshot().status.bilibili.verification,'verified');
  assert.equal(actions,0);
});
