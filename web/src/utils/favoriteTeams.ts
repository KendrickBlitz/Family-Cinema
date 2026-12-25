import type { FanAvatar, FanAvatarPatch } from '../types';

export const teamGames={cs2:'CS2',val:'无畏契约',lol:'英雄联盟'} as const;
export type TeamGame=keyof typeof teamGames;

export interface FavoriteTeam {
  game: TeamGame;
  tag: string;
  aliases: string;
  id: string;
  name: string;
  jacketColor: string;
  accentColor: string;
  logoUrl: string;
}

// HLTV world ranking, 2026-12-07, followed by the two additional teams.
const kits: ReadonlyArray<readonly [id: string, name: string, jacket: string, accent: string]> = [
  ['furia', 'FURIA', '#252632', '#f2f3f5'],
  ['mouz', 'MOUZ', '#8b1525', '#ff1936'],
  ['spirit', 'Spirit', '#253846', '#eaf4ff'],
  ['vitality', 'Vitality', '#202139', '#ffeb20'],
  ['falcons', 'Falcons', '#123b31', '#00c978'],
  ['aurora', 'Aurora', '#153a48', '#17c8bd'],
  ['betboom', 'BETBOOM', '#47202b', '#ff4d5e'],
  ['navi', 'Natus Vincere', '#252530', '#ffe43a'],
  ['fut', 'FUT', '#343847', '#f5f5f5'],
  ['mongolz', 'The MongolZ', '#322d27', '#f3bf59'],
  ['nemiga', 'Nemiga', '#751d28', '#f1313a'],
  ['g2', 'G2', '#272932', '#f0f0f5'],
  ['1win', '1win', '#1c3353', '#f5f7ff'],
  ['parivision', 'PARIVISION', '#143b42', '#00ceb8'],
  ['legacy', 'Legacy', '#332d23', '#fbc224'],
  ['liquid', 'Liquid', '#172b4b', '#edf5ff'],
  ['nip', 'Ninjas in Pyjamas', '#29343b', '#d9fa0a'],
  ['mibr', 'MIBR', '#252f48', '#f2f4fa'],
  ['9z', '9z', '#412365', '#a96aff'],
  ['eternal-fire', 'Eternal Fire', '#36322c', '#baa273'],
  ['100-thieves', '100 Thieves', '#292a35', '#ff343f'],
  ['astralis', 'Astralis', '#6b2532', '#f45244'],
  ['faze', 'FaZe', '#38232f', '#ef1640'],
  ['big', 'BIG', '#292b34', '#f2f4f6'],
  ['b8', 'B8', '#35323e', '#f4f1f7'],
  ['tyloo', 'TYLOO', '#9e252d', '#f04136'],
  ['lynn-vision', 'Lynn Vision', '#453220', '#e1a942'],
];

// A division has its own stable room/profile ID. Existing CS2 IDs must not be prefixed.
const divisions: readonly (readonly [game:TeamGame,tag:string,name:string,aliases:string,jacket:string,accent:string])[]=[
  ['val','EDG','EDward Gaming','国电 骑士 CN','#272932','#ff434f'],
  ['val','BLG','Bilibili Gaming','哔哩哔哩 CN','#192b51','#fa7ba6'],
  ['val','PRX','Paper Rex','纸恐龙 纸霸王龙 新加坡 太平洋','#154765','#ff80bd'],
  ['val','T1','T1','SKT 韩国 太平洋','#353640','#ff4458'],
  ['val','SEN','Sentinels','哨兵 北美 美洲','#93203a','#ff4152'],
  ['val','FNC','Fnatic','橙黑 欧洲 EMEA','#332921','#ff762f'],
  ['val','G2','G2 Esports','武士 北美 美洲','#4d1c29','#f14848'],
  ['val','TL','Team Liquid','液体 水马 欧洲 EMEA','#173256','#82cdfa'],
  ['val','TYLOO','TYLOO Gaming','天禄 天鹿 CN TYL','#83263f','#f04368'],
  ['val','LEV','Leviatán Esports','Leviatan 利维坦 阿根廷 美洲','#162340','#61c6ff'],
  ['lol','BLG','Bilibili Gaming','哔哩哔哩 LPL','#416d99','#ff86ae'],
  ['lol','TES','Top Esports','滔搏 涛搏 LPL','#842634','#ff6437'],
  ['lol','JDG','JD Gaming','京东 北京 LPL','#3e2532','#fc4357'],
  ['lol','WBG','Weibo Gaming','微博 苏州 LPL','#974531','#ff8346'],
  ['lol','EDG','EDward Gaming','国电 骑士 LPL','#22394b','#91ceff'],
  ['lol','T1','T1','SKT 飞科 Faker 李相赫 韩国 LCK','#752237','#ffbe72'],
  ['lol','GEN','Gen.G','三星 GENG 韩国 LCK','#38312a','#e8c487'],
  ['lol','HLE','Hanwha Life Esports','韩华 韩华生命 韩国 LCK','#492c23','#ff842d'],
  ['lol','G2','G2 Esports','武士 欧洲 LEC','#1f3a34','#eb97ab'],
  ['lol','FNC','Fnatic','橙黑 欧洲 LEC','#422d29','#ff842d'],
];
const csAliases:Record<string,string>={
  navi:'NaVi 天生赢家',furia:'黑豹',spirit:'绿龙',vitality:'小蜜蜂 蜜蜂',mouz:'老鼠',
  liquid:'Team Liquid TL 液体 水马',tyloo:'天禄 天鹿',g2:'G2 Esports 武士','lynn-vision':'LVG LynnVision',
  nip:'NIP 睡衣忍者',falcons:'猎鹰',mongolz:'蒙古队',faze:'FaZe Clan',astralis:'A队',
};
export const favoriteTeams: readonly FavoriteTeam[] = [
  ...kits.map(([id,name,jacketColor,accentColor])=>({
    id,name,jacketColor,accentColor,game:'cs2' as const,tag:id.toUpperCase(),aliases:csAliases[id]??'',
    logoUrl:`./team-logos/${id}.png`,
  })),
  ...divisions.map(([game,tag,name,aliases,jacketColor,accentColor])=>{
    const id=game+'-'+tag.toLowerCase();
    return {id,game,name,tag,aliases,jacketColor,accentColor,logoUrl:`./team-logos/${id}.png`};
  }),
];

const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[.\s_-]+/g,'');
const searchIndex=favoriteTeams.map(team=>({
  team,
  terms:[team.name,team.id,team.tag,teamGames[team.game],team.game==='val'?'VALORANT':team.game,
    team.game==='val'?'VCT':'',...team.aliases.split(' ')].map(normalize),
}));
export function searchTeams(query:string,game:TeamGame|'all'){
  const words=query.trim().split(/\s+/).map(normalize).filter(Boolean);
  return searchIndex.filter(({team,terms})=>
    (game==='all'||team.game===game)&&words.every(word=>terms.some(t=>t.includes(word)))
  ).map(row=>row.team);
}
export function teamLabel(team:FavoriteTeam){
  return team.name+' · '+teamGames[team.game];
}

const teamsById = new Map(favoriteTeams.map(team => [team.id, team]));
const favoriteTeamKey = 'syncstage_favorite_team';
const explicitParivisionKey = 'syncstage_parivision_chosen';

export function findFavoriteTeam(id: string | null | undefined): FavoriteTeam | undefined {
  return id ? teamsById.get(id) : undefined;
}

export function loadFavoriteTeam(): FavoriteTeam | undefined {
  try {
    const id = localStorage.getItem(favoriteTeamKey);
    // A legacy PARIVISION value may come from the branded lobby preview.
    if (id === 'parivision' && localStorage.getItem(explicitParivisionKey) !== '1') return undefined;
    return findFavoriteTeam(id);
  } catch {
    return undefined;
  }
}

export function rememberFavoriteTeam(team?: FavoriteTeam) {
  try {
    if (team?.id === 'parivision') localStorage.setItem(explicitParivisionKey, '1');
    else localStorage.removeItem(explicitParivisionKey);
    if (team) localStorage.setItem(favoriteTeamKey, team.id);
    else localStorage.removeItem(favoriteTeamKey);
  } catch {}
}

export function applyFavoriteTeam(avatar: FanAvatar, team?: FavoriteTeam): FanAvatar {
  if (!team) return avatar;
  return { ...avatar, teamId: team.id, jacketColor: team.jacketColor, glowstickColor: team.accentColor };
}

// Send the visible appearance as one update. Clearing an optional trait
// needs an explicit null on the wire. The nickname badge is managed separately.
export function roomAppearance(casual:FanAvatar,team?:FavoriteTeam):FanAvatarPatch{
  const a=applyFavoriteTeam(casual,team);
  return {
    teamId:a.teamId??null, jacketColor:a.jacketColor, glowstickColor:a.glowstickColor,
    accessory:a.accessory,hairStyle:a.hairStyle,
    faceShape:a.faceShape??null,skinTone:a.skinTone??null,hairColor:a.hairColor??null,
    eyes:a.eyes??null,brows:a.brows??null,mouth:a.mouth??null,
    irisColor:a.irisColor??null,beard:a.beard??null,eyeSize:a.eyeSize??null,
    mouthHeight:a.mouthHeight??null,glassesSize:a.glassesSize??null,
    eyeSpacing:a.eyeSpacing??null,eyeHeight:a.eyeHeight??null,
    faceWidth:a.faceWidth??null, faceLength:a.faceLength??null, chin:a.chin??null,
    cheek:a.cheek??null, eyeAspect:a.eyeAspect??null, eyeTilt:a.eyeTilt??null,
    irisSize:a.irisSize??null, irisShade:a.irisShade??null, shine:a.shine??null,
    upperLash:a.upperLash??null, lowerLash:a.lowerLash??null, lid:a.lid??null,
    lidOffset:a.lidOffset??null, eyeShadow:a.eyeShadow??null, browWidth:a.browWidth??null,
    browWeight:a.browWeight??null, browTilt:a.browTilt??null, browHeight:a.browHeight??null,
    browCurve:a.browCurve??null, nose:a.nose??null, noseSize:a.noseSize??null,
    mouthWidth:a.mouthWidth??null, lipColor:a.lipColor??null, blush:a.blush??null,
    freckles:a.freckles??null, beautyMark:a.beautyMark??null,
    headForm:a.headForm??null, faceCut:a.faceCut??null, art:a.art??null,
    eyeCut:a.eyeCut??null, doodle:a.doodle??null,
    eyewear:a.eyewear??null,headwear:a.headwear??null,
  };
}
