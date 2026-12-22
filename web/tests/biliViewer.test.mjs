import {test} from 'node:test';
import assert from 'node:assert/strict';
import {platformFromRoomUrl, roomFromUrl, streamIdentity} from '../src/utils/streamSelection.ts';

test('Bilibili viewers resolve real video links locally without treating a BV as a live room',()=>{
  for (const originalUrl of ['https://www.bilibili.com/video/BV1UCa76UE6q/?p=1',
    'https://m.bilibili.com/video/av1234','https://bilibili.com/video/BV1234567890']){
    assert.equal(platformFromRoomUrl(originalUrl),'bilibili');
    assert.equal(roomFromUrl(originalUrl),undefined);
    assert.equal(streamIdentity({originalUrl,isLive:false},{protocol:'mp4'}).platformKey,'bilibili');
  }
  assert.equal(roomFromUrl('https://live.bilibili.com/65').roomId,'65');
  for(const url of ['https://www.bilibili.com.evil.invalid/video/BV111','https://www.bilibili.com/account',
      'https://www.bilibili.com/video/evil','file://www.bilibili.com/video/BV1'])
    assert.equal(platformFromRoomUrl(url),undefined);
});
