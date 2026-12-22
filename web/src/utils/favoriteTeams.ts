import type { FanAvatar, FanAvatarPatch } from '../types';

export interface FavoriteTeam {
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

export const favoriteTeams: readonly FavoriteTeam[] = kits.map(([id, name, jacketColor, accentColor]) => ({
  id, name, jacketColor, accentColor,
  logoUrl: `./team-logos/${id}.png`,
}));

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
  const glasses=avatar.eyewear?avatar.eyewear!=='none':avatar.accessory==='glasses';
  return { ...avatar, teamId: team.id, jacketColor: team.jacketColor, glowstickColor: team.accentColor,
    headwear:'cap',accessory:glasses?'glasses':'cap' };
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
    eyeSpacing:a.eyeSpacing??null,eyeHeight:a.eyeHeight??null,
    eyewear:a.eyewear??null,headwear:a.headwear??null,
  };
}
