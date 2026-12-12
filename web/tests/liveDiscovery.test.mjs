import test from 'node:test';
import assert from 'node:assert/strict';
import { eventChannels, rankResults, titleMatches } from '../src/utils/liveDiscovery.ts';

test('distinguishes a title matching both teams from another match in the same event', () => {
  const teams = ['G2 Esports','Natus Vincere'];
  assert(titleMatches(teams,'CS2 · NaVi vs G2 半决赛'));
  assert(!titleMatches(teams,'MOUZ vs Spirit PGL'));
  assert(!titleMatches(teams,'G2A NAVI'));
  assert(!titleMatches(['TBD','TBD'],'TBD vs TBD'));
});

test('live listings interleave providers before offline ones', () => {
  const rows = [['huya',1,true],['huya',0,true],['douyu',0,true],['bilibili',0,false]]
    .map(([platform,rank,live])=>({platform,rank,live}));
  assert.deepEqual(rankResults(rows), [rows[2], rows[1], rows[0], rows[3]]);
});

test('event links select room URLs only, ignoring query tracking, duplicate tabs and unrelated links', () => {
  const rows = eventChannels([
    'https://www.twitch.tv/PGL?ref=example', 'https://twitch.tv/pgl/',
    'https://www.youtube.com/@PGLEsports/streams', 'https://youtube.com/@PGLEsports/live',
    'https://www.youtube.com/watch?v=12345678901', 'https://www.huya.com/825801',
    'https://www.twitch.tv/videos/1234', 'https://www.huya.com.evil.example/825801',
    'http://user:pass@www.douyu.com/45', 'https://www.douyu.com:8000/45',
    'javascript:alert(1)', 'https://youtu.be/123', 'not a URL', null,
  ]);
  assert.deepEqual(rows.map(r=>r.url), [
    'https://www.huya.com/825801', 'https://www.twitch.tv/PGL', 'https://www.youtube.com/@PGLEsports/live',
  ]);
});

test('missing channel list allows a search fallback', () => {
  assert.deepEqual(eventChannels(null), []);
  assert.deepEqual(eventChannels(['http://live.bilibili.com/6','http://douyu.com/6657']).map(r=>r.url),
    ['https://www.douyu.com/6657','https://live.bilibili.com/6']);
});
