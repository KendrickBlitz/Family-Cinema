import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const hooks=registerHooks({
  resolve(id,context,next){
    if(id==='./ScreenReceiver')return next(id+'.tsx',context);
    return next(['../hooks/usePanelTransition','../utils/seatLook','../utils/cinemaView','../utils/spatialAim','../utils/roomNetwork','../hooks/useNetworkProfile','../utils/roomInvite'].includes(id)?id+'.ts':id,context);
  },
  load(url,context,next){
    if(url.endsWith('.css'))return {shortCircuit:true,format:'module',source:''};
    if(!url.endsWith('.tsx'))return next(url,context);
    const source=ts.transpileModule(readFileSync(new URL(url),'utf8'),{
      compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}
    }).outputText;
    return {shortCircuit:true,format:'module',source};
  }
});
const {ReceiverCard,WatchChoices}=await import('../src/components/ScreenReceiver.tsx');
const {InviteMenu}=await import('../src/components/RoomShortcuts.tsx');
const {PlaybackRail,previewTime}=await import('../src/components/PlaybackRail.tsx');
const {AudienceCard}=await import('../src/components/AudienceCard.tsx');
const {ScreenShareEntry,PanelChoice}=await import('../src/components/RoomPanels.tsx');
const {DeckSelect,DeckTabs,DeckRange}=await import('../src/components/MediaDeck.tsx');
const {SourceShelf,rememberSource}=await import('../src/components/SourceShelf.tsx');
hooks.deregister();

test('viewer choices stay local, independent of publish permission and relay availability',()=>{
  for(const mode of ['video','audio','off'])for(const canRelay of [true,false]){
    const watch={active:true,mode,canRelay,volunteer:true};
    const card=renderToStaticMarkup(createElement(ReceiverCard,{receiver:{name:'<A>',watch}}));
    const rail=renderToStaticMarkup(createElement(WatchChoices,{watch,rail:true}));
    for(const html of [card,rail]){
      assert.equal(html.match(/data-watch=/g).length,3);
      assert.match(html,/data-aim-tools/);
      assert.match(html,new RegExp('data-watch="'+mode+'" aria-pressed="true"'));
      assert.equal(html.includes('恢复观看'),mode!=='video');
      assert.doesNotMatch(html,/data-cursor|停止投屏|开始投屏/);
    }
    assert.match(card,/&lt;A&gt;/);
    assert.equal(card.includes('协助转发'),canRelay);
  }
});

test('workspace selectors retain disabled options, units and numeric values without invoking native pickers',()=>{
  const html=renderToStaticMarkup(createElement(DeckSelect,{'aria-label':'编码',value:2,onValue(){}},
    createElement('option',{value:1,disabled:true},'禁用'),null,createElement('option',{value:2},'可用')));
  assert.match(html,/aria-pressed="true">可用/);
  assert.match(html,/disabled=""[^>]*>禁用/);
  assert.doesNotMatch(html,/data-cursor|<select/);
  const rail=renderToStaticMarkup(createElement(DeckRange,{min:3,max:25,value:8,unit:'s',label:'延时',onValue(){}}));
  assert.match(rail,/aria-valuetext="8s"/);
  const tabs=renderToStaticMarkup(createElement(DeckTabs,{label:'操作',items:[['a','画面'],['b','声音']],value:'b',disabled:true,change(){}}));
  assert.equal(tabs.match(/disabled=""/g)?.length,2);
});

test('host shelf bounds and deduplicates transient entries, never renders a stream URL',()=>{
  const entry=n=>({url:'https://example.invalid/'+n,title:'节目 '+n,pinned:false,mode:'live',direct:true,platform:''});
  let items=[{...entry(0),pinned:true}];
  for(let i=1;i<20;i++)items=rememberSource(items,entry(i));
  assert.equal(items.length,12);
  assert.equal(items[0].url,entry(0).url);
  items=rememberSource(items,entry(0));
  assert.equal(items.filter(item=>item.url===entry(0).url).length,1);
  assert.ok(items[0].pinned);
  const html=renderToStaticMarkup(createElement(SourceShelf,{items,change(){},choose(){}}));
  assert.doesNotMatch(html,/example\.invalid/);
  assert.match(html,/节目 19/);
});

test('in-panel options keep an inline summary, real buttons and disabled state',()=>{
  const choice=disabled=>renderToStaticMarkup(createElement(PanelChoice,{
    label:'多屏布局',value:'split',disabled,change(){},
    options:[{value:'split',label:'左右分屏'},{value:'pip',label:'影院小窗'}]
  }));
  assert.match(choice(false),/<summary>多屏布局<span>左右分屏/);
  assert.match(choice(false),/aria-pressed="true">左右分屏/);
  assert.equal((choice(true).match(/disabled=""/g)||[]).length,2);
  assert.doesNotMatch(choice(false),/<select|data-cursor/);
});

function screenShare(tools,details=false){
  return renderToStaticMarkup(createElement(ScreenShareEntry,{tools,explain:details?undefined:()=>{}}));
}
test('screen sharing remains discoverable without releasing gaze for permission explanations',()=>{
  for(const noMedia of [true,false]){
    const tools={noMedia,sharing:false};
    const entry=screenShare(tools),info=screenShare(tools,true);
    assert.match(entry,/投屏/);
    assert.match(entry,noMedia?/本房未接入/:/需房主授权/);
    assert.match(info,noMedia?/未接入音视频服务/:/成员列表/);
    assert.doesNotMatch(entry+info,/data-cursor|打开投屏设置/);
  }
});
test('authorized sharing navigates without releasing gaze or rendering a redundant launcher',()=>{
  const tools={share(){},sharing:false,noMedia:false};
  const entry=screenShare(tools);
  assert.doesNotMatch(entry,/data-cursor/);
  assert.doesNotMatch(entry,/未接入|授权|投屏导播/);
  assert.match(screenShare({...tools,sharing:true}),/投屏导播/);
  assert.equal(screenShare(tools,true),'');
});

function rail(props){
  return renderToStaticMarkup(createElement(PlaybackRail,{
    label:'进度',pauseLabel:'暂停',paused:false,start:0,end:60,time:12,step:5,
    before:'00:12',after:'01:00',...props
  }));
}
test('a read-only transport exposes progress without seek buttons or tab stops',()=>{
  const html=rail();
  assert.match(html,/role="progressbar"/);
  assert.match(html,/width:20%/);
  assert.doesNotMatch(html,/<button|slider|tabindex/i);
});
test('seek is keyboard accessible only once the program or local replay window has duration',()=>{
  const toggle=()=>{};
  for(const end of [0,Infinity,NaN]){
    assert.doesNotMatch(rail({toggle,end}),/slider|快进|NaN|Infinity/);
  }
  assert.match(rail({toggle}),/快进 5 秒/);
  const live=rail({toggle,live:true,start:101,end:201,time:151,step:10});
  assert.match(live,/本机回看 10 秒/);
  assert.match(live,/role="slider"/);
  assert.match(live,/tabindex="0"/i);
  assert.match(live,/width:50%/);
});
test('the room menu offers invitations even when there is no numeric room code',()=>{
  const menu=room=>renderToStaticMarkup(createElement(InviteMenu,{room,notify(){},share(){}}));
  assert.match(menu(undefined),/邀请好友/);
  assert.doesNotMatch(menu(''),/房间 |undefined/);
  assert.match(menu('123456'),/房间 123 456/);
});
test('scrubbing uses movie time or distance behind live and keeps transport order',()=>{
  assert.equal(previewTime(3605,3800,false),'1:00:05');
  assert.equal(previewTime(190.2,201,true),'−00:10');
  assert.equal(previewTime(200.7,201,true),'实时');
  const html=rail({toggle(){},title:'电影'});
  assert.ok(html.indexOf('快退 5 秒')<html.indexOf('aria-label="暂停"'));
  assert.ok(html.indexOf('aria-label="暂停"')<html.indexOf('快进 5 秒'));
});
test('scene actions use room capabilities and never infer account identity',()=>{
  const person={userId:'room-only',role:'guest',nickname:'<同名>',seatId:4,canScreenShare:false};
  const render=(host,media)=>renderToStaticMarkup(createElement(AudienceCard,{
    person,actions:{host,media,volumes:{'room-only':0}}
  }));
  assert.doesNotMatch(render(false,true),/授权投屏|成员管理/);
  assert.doesNotMatch(render(true,false),/授权投屏|个人音量/);
  const host=render(true,true);
  assert.match(host,/&lt;同名&gt;/);
  assert.match(host,/恢复个人音量/);
  assert.match(host,/授权投屏/);
  assert.doesNotMatch(host,/room-only|私聊|好友|影院 ID/);
});
