import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {ShareLifetime,AudioRoutes} from '../src/utils/shareLifetime.ts';
const loader=registerHooks({resolve(id,ctx,next){
  return next(['../types','./remoteAudioInput'].includes(id)?id+'.ts':id,ctx);
}});
const {CinemaAudioEngine}=await import('../src/utils/cinemaAudioEngine.ts');
loader.deregister();

test('cancel during setup releases each capture resource once, even after late arrival',()=>{
  const pending=new ShareLifetime(),released=[];
  pending.own(()=>released.push('wasapi'));
  pending.own(()=>released.push('context'));
  pending.own(()=>{throw new Error('unplugged')});
  pending.close();
  pending.own(()=>released.push('unsubscribe'));
  assert.throws(()=>pending.check());
  pending.close();
  assert.deepEqual(released,['context','wasapi','unsubscribe']);
  const next=new ShareLifetime();
  next.check();
  assert.equal(next.closed,false);
});

test('old direct and relay track callbacks never disconnect the replacement',()=>{
  const routes=new AudioRoutes();
  const peer='member',direct={},relay={},replacement={};
  routes.attach(peer,true,direct);
  routes.attach(peer,false,relay);
  assert.equal(routes.remove(peer),false);
  routes.attach(peer,false,replacement);
  assert.equal(routes.remove(peer,relay),false);
  assert.equal(routes.remove(peer,replacement),true);
  routes.attach(peer,true,direct);
  assert.equal(routes.remove(peer,replacement),false);
  assert.equal(routes.remove(peer),true);
  assert.equal(routes.remove(peer),false);
});

test('reconnect drops screen streams only, room exit disconnects the movie and closes the graph',()=>{
  const engine=new CinemaAudioEngine();
  let attached=0,detached=0,closed=0,stopped=0;
  const video={},audio={};
  engine.ctx={createMediaElementSource(){attached++;return {connect(){},disconnect(){detached++}}},
    close:async()=>{closed++}};
  engine.initGraph=()=>engine.ctx;
  engine.inputBus={};
  engine.attachMediaElement(video);
  engine.attachMediaElement(audio);
  engine.streamSources.set('screen_peer',{source:{disconnect(){}},gain:{disconnect(){}},input:{dispose(){stopped++}}});
  engine.detachAllMediaStreams();
  engine.attachMediaElement(video);
  engine.attachMediaElement(audio);
  assert.deepEqual([attached,detached,closed,stopped],[2,0,0,1]);
  engine.dispose();
  assert.deepEqual([attached,detached,closed,stopped],[2,2,1,1]);
  assert.equal(engine.mediaElementSources.size,0);
});
