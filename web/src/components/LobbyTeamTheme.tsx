import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { teamGames, type FavoriteTeam } from '../utils/favoriteTeams';
import './LobbyTeamTheme.css';

const PULL_DISTANCE = 26;

export function FavoriteTeamPullCord({ team, onOpen }: { team?: FavoriteTeam; onOpen: () => void }) {
  const drag = useRef<{ id: number; startY: number } | null>(null);
  const ignoreClick = useRef(false);
  const [pull, setPull] = useState<number | null>(null);

  function startPull(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    ignoreClick.current = false;
    drag.current = { id: event.pointerId, startY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPull(0);
  }

  function resetPull() {
    drag.current = null;
    setPull(null);
  }

  function finishPull(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id !== event.pointerId) return;
    const distance = event.clientY - drag.current.startY;
    ignoreClick.current = Math.abs(distance) > 8;
    resetPull();
    if (distance >= PULL_DISTANCE) onOpen();
  }

  return (
    <button type="button" aria-label="选择主队" aria-haspopup="dialog" title="下拉或点击选择主队"
      className="team-pull" data-dragging={pull !== null} data-ready={(pull ?? 0) >= PULL_DISTANCE}
      style={{ '--pull-distance': `${pull ?? 0}px`, '--cord-scale': 1 + (pull ?? 0) / 25 } as CSSProperties}
      onPointerDown={startPull}
      onPointerMove={event => {
        if (drag.current?.id === event.pointerId) setPull(Math.max(0, Math.min(50, event.clientY - drag.current.startY)));
      }}
      onPointerUp={finishPull} onPointerCancel={resetPull} onLostPointerCapture={resetPull}
      onClick={event => {
        if (event.detail === 0 || !ignoreClick.current) onOpen();
        ignoreClick.current = false;
      }}>
      <span className="team-pull__cord" aria-hidden="true" />
      <span className="team-pull__handle">
        {team && <img src={team.logoUrl} alt="" width={17} height={17} />}
        <span className="team-pull__name">{!team?'主队':team.game==='cs2'?team.name:team.tag+' · '+teamGames[team.game]}</span>
        <ChevronDown aria-hidden="true" size={14} className="shrink-0" />
      </span>
    </button>
  );
}

function logoToAscii(logo: HTMLImageElement): string {
  const columns = 64;
  // Account for the rectangular glyphs in the lobby's fixed-width font.
  const rows = Math.max(1, Math.round(columns * logo.naturalHeight / logo.naturalWidth * 0.69));
  const canvas = document.createElement('canvas');
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.drawImage(logo, 0, 0, columns, rows);
  const { data } = context.getImageData(0, 0, columns, rows);
  const glyphs = '.:+*=#%@';
  const lines = [];
  for (let row = 0; row < rows; row++) {
    let line = '';
    for (let column = 0; column < columns; column++) {
      const offset = (row * columns + column) * 4;
      const alpha = data[offset + 3] / 255;
      const luminance = (0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2]) / 255;
      line += alpha < 0.12 ? ' ' : glyphs[Math.round(alpha * (1 - 0.45 * luminance) * (glyphs.length - 1))];
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function AsciiEmblem({ logoUrl }: { logoUrl: string }) {
  const [art, setArt] = useState('');
  useEffect(() => {
    const logo = new Image();
    logo.onload = () => setArt(logoToAscii(logo));
    logo.src = logoUrl;
    return () => { logo.onload = null; };
  }, [logoUrl]);

  return art && (
    <div className="lobby-team-theme__emblems">
      <pre className="lobby-team-theme__emblem lobby-team-theme__emblem--left">{art}</pre>
      <pre className="lobby-team-theme__emblem lobby-team-theme__emblem--right">{art}</pre>
    </div>
  );
}

export function LobbyTeamBackdrop({ team }: { team?: FavoriteTeam }) {
  // The neutral kits use their tinted jacket colors as the palette base.
  const color = team ? Number.parseInt(team.accentColor.slice(1), 16) : 0;
  const channels = [color >> 16, (color >> 8) & 255, color & 255];
  const accent = team && (Math.max(...channels) - Math.min(...channels) < 32 ? team.jacketColor : team.accentColor);
  return (
    <div aria-hidden="true" className="lobby-team-theme" data-themed={Boolean(team)}
      style={accent ? { '--team-accent': accent } as CSSProperties : undefined}>
      {team && <AsciiEmblem key={team.id} logoUrl={team.logoUrl} />}
    </div>
  );
}
