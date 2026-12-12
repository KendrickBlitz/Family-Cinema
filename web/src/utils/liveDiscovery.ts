import type { PlatformKey } from '../types';

export type Channel = { platform: PlatformKey; url: string; name: string };
export type Match = { time: number; teams: string[]; event: string; page: string; direct: Channel[] };
export const providers = ['douyu', 'huya', 'bilibili', 'twitch', 'youtube'] as const;
export type Provider = typeof providers[number];
export type SearchRow = { id: string; name: string; title: string; live: boolean };
export type Result = SearchRow & { platform: Provider; rank: number };

// Many events have several simultaneous broadcasts. Keep actual title matches
// separate from the list of all channels for the event.
const aliases: Record<string, string[]> = {
  'natus vincere': ['navi'], 'the one': ['1w team', '1win'], 'lynn vision': ['lvg'],
  'mouz': ['mousesports'], 'ninjas in pyjamas': ['nip'], 'virtus.pro': ['virtus pro', 'vp'],
};
export function titleMatches(teams: string[], title: string) {
  const clean = (text: string) => ' ' + text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim() + ' ';
  const line = clean(title);
  return teams.length === 2 && teams.every(name => {
    const team = name.toLowerCase().replace(/^team | (esports|gaming)$/g, '').trim();
    if (!team || team === 'tbd') return false;
    return [team,...(aliases[team] || [])].some(t => clean(t).trim().length >= 2 && line.includes(clean(t)));
  });
}

export function rankResults(rows: Result[]) {
  return [...rows].sort((a,b) => Number(b.live) - Number(a.live) ||
    a.rank - b.rank || providers.indexOf(a.platform) - providers.indexOf(b.platform));
}

// Rebuild canonical URLs. Never pass a wiki redirect, tracking query or arbitrary host to the resolver.
export function eventChannels(links: unknown): Channel[] {
  const channels: Channel[] = [];
  function add(platform: PlatformKey, name: string, url: string) {
    if (!channels.some(c => c.url.toLowerCase() === url.toLowerCase())) channels.push({ platform, name, url });
  }
  if (!Array.isArray(links)) return channels;
  for (const raw of links) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) continue;
    let u: URL;
    try { u = new URL(raw); } catch { continue; }
    if (u.username || u.password || u.port) continue;
    const host = u.hostname.replace(/^www\./, '');
    const id = u.pathname.replace(/^\//, '').replace(/\/$/, '');
    if (host === 'twitch.tv' && /^[\w]{3,25}$/.test(id) && !/^(videos|directory|downloads|settings)$/i.test(id))
      add('twitch', id, 'https://www.twitch.tv/' + id);
    if (host === 'huya.com' && /^\d{1,15}$/.test(id)) add('huya', id, 'https://www.huya.com/' + id);
    if (host === 'douyu.com' && /^\d{1,15}$/.test(id)) add('douyu', id, 'https://www.douyu.com/' + id);
    if (host === 'live.bilibili.com' && /^\d{1,15}$/.test(id)) add('bilibili', id, 'https://live.bilibili.com/' + id);
    if (host === 'youtube.com') {
      const path = id.replace(/\/(streams|live|videos|featured)$/, '');
      if (/^(?:channel\/UC[\w-]{22}|(?:user\/|c\/|@)?[\w.-]{2,60})$/.test(path) &&
          !/^(watch|playlist|shorts|feed|results|live|\.{1,2})$/.test(path))
        add('youtube', path.split('/').pop()!, 'https://www.youtube.com/' + path + '/live');
    }
  }
  return channels.sort((a,b) => providers.indexOf(a.platform as Provider) - providers.indexOf(b.platform as Provider));
}

export function parseMatches(raw: unknown, now = Date.now()): Match[] {
  if (typeof raw !== 'string') throw Error('赛程响应无效');
  // A template keeps foreign markup inert. Only read text and relative paths, never mount its content.
  const template = document.createElement('template');
  template.innerHTML = raw;
  const matches: Match[] = [];
  const seen = new Set<string>();
  const cards = template.content.querySelectorAll('.match-ticker-card, .match-info');
  if (!cards.length) throw Error('暂时无法识别赛程');
  for (const card of cards) {
    const clock = card.querySelector<HTMLElement>('.timer-object');
    const time = Number(clock?.dataset.timestamp) * 1000;
    if (!Number.isFinite(time) || time < now - 8 * 3600_000 || clock?.dataset.finished === 'finished' ||
        card.querySelector('.match-info-header-winner, .match-ticker-card__opponent.winner')) continue;
    const teams = [...card.querySelectorAll('.match-ticker-card__opponent, .match-info-header-opponent')].map(t =>
      (t.querySelector('.team-name') ?? t.querySelector('.name') ?? t.querySelector('.block-team'))?.textContent?.trim() || '待定');
    const league = card.querySelector('.match-ticker-card-tournament-name, .match-info-tournament-name');
    const event = league?.textContent?.trim() || 'CS2';
    const href = league?.querySelector('a')?.getAttribute('href') || '';
    let page = '';
    if (href.startsWith('/counterstrike/')) {
      try { page = decodeURIComponent(href.split(/[?#]/)[0].slice('/counterstrike/'.length)); } catch { /* search fallback */ }
    }
    const key = [time, event, ...teams].join('|');
    if (teams.length !== 2 || seen.has(key)) continue;
    seen.add(key);
    const direct: Channel[] = [];
    for (const a of card.querySelectorAll('.match-info-links a')) {
      const id = a.getAttribute('href')?.match(/^\/counterstrike\/Special:Stream\/youtube\/[^/]+\/([\w-]{11})$/i)?.[1];
      if (id) direct.push({ platform: 'youtube', name: '本场直播', url: 'https://www.youtube.com/watch?v=' + id });
    }
    matches.push({ teams, time, event, page, direct });
  }
  return matches.sort((a,b) => a.time - b.time);
}
