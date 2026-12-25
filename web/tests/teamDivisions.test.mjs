import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {favoriteTeams,findFavoriteTeam,searchTeams,teamLabel,loadFavoriteTeam,rememberFavoriteTeam,roomAppearance} from '../src/utils/favoriteTeams.ts';

const ids=(query,game='all')=>searchTeams(query,game).map(team=>team.id).sort();
test('each division has a distinct room ID and an offline badge',()=>{
  const teams=new Set(favoriteTeams.map(t=>t.id));
  assert.equal(teams.size,47);
  assert.deepEqual(['cs2','val','lol'].map(game=>ids('',game).length),[27,10,10]);
  const sources=JSON.parse(readFileSync(new URL('../public/team-logos/riot-sources.json',import.meta.url),'utf8'));
  assert.deepEqual(sources.map(s=>s.id).sort(),[...ids('','val'),...ids('','lol')].sort());
  for(const team of favoriteTeams){
    assert.match(team.id,/^[a-z0-9_-]{1,40}$/);
    assert.equal(team.logoUrl,'./team-logos/'+team.id+'.png');
    const bytes=readFileSync(new URL('../public/'+team.logoUrl,import.meta.url));
    assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');
    if(team.game!=='cs2')assert.equal(bytes.readUInt32BE(16),256);
    assert.equal(findFavoriteTeam(team.id),team);
    assert.equal(roomAppearance({accessory:'none'},team).teamId,team.id);
  }
});

test('Steam app 730 uses the full 256px client icon offline',()=>{
  const icon=readFileSync(new URL('../public/team-logos/cs2-steam.png',import.meta.url));
  assert.equal(icon.toString('hex',0,8),'89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16),256);
  assert.equal(icon.readUInt32BE(20),256);
});

test('club aliases and project filters disambiguate shared rosters',()=>{
  assert.deepEqual(ids('Ｇ２'),['g2','lol-g2','val-g2']);
  assert.deepEqual(ids('T1'),['lol-t1','val-t1']);
  assert.deepEqual(ids('T1','cs2'),[]);
  assert.deepEqual(ids('VCT edg'),['val-edg']);
  assert.deepEqual(ids(' 哔哩哔哩   英雄联盟 '),['lol-blg']);
  assert.deepEqual(ids('LPL 滔搏'),['lol-tes']);
  assert.deepEqual(ids('Gen.G'),['lol-gen']);
  assert.deepEqual(ids('天禄'),['tyloo','val-tyloo']);
  assert.deepEqual(ids('VCT TYLOO'),['val-tyloo']);
  for(const alias of ['VCT LEV','Leviatan','Leviatán','利维坦'])assert.deepEqual(ids(alias),['val-lev']);
  assert.deepEqual(ids('LVG'),['lynn-vision']);
  assert.deepEqual(ids('天禄','cs2'),['tyloo']);
  assert.deepEqual(ids('NA VI','cs2'),['navi']);
  assert.notEqual(teamLabel(findFavoriteTeam('val-g2')),teamLabel(findFavoriteTeam('lol-g2')));
});

test('team preference round-trips per division without rewriting legacy IDs',t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const memory=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage});
  for(const id of ['g2','val-g2','lol-g2','parivision','val-prx','tyloo','val-tyloo','lynn-vision','val-lev']){
    rememberFavoriteTeam(findFavoriteTeam(id));
    assert.equal(loadFavoriteTeam()?.id,id);
  }
  rememberFavoriteTeam();
  assert.equal(loadFavoriteTeam(),undefined);
  memory.set('syncstage_favorite_team','parivision');
  assert.equal(loadFavoriteTeam(),undefined);
  assert.equal(findFavoriteTeam('unrecognized'),undefined);
});
