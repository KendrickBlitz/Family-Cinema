import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { FanAvatar } from '../types';
import type { FavoriteTeam } from '../utils/favoriteTeams';
import { UpdateButton, type UpdateButtonProps } from './UpdateModal';

const palettes = {
  jacketColor: ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'],
  glowstickColor: ['#22d3ee', '#a855f7', '#facc15', '#4ade80', '#fb7185'],
};
type AvatarColor = keyof typeof palettes;

export function savedAvatarColor(field: AvatarColor) {
  try {
    const value = localStorage.getItem(`syncstage_lobby_${field}`);
    if (value && palettes[field].includes(value)) return value;
  } catch {}
  return field === 'jacketColor' ? '#3b82f6' : '#22d3ee';
}

export function LobbySettings({ avatar, team, appVersion, update, onAvatar, onSelectTeam, onClose }: {
  avatar: FanAvatar;
  team?: FavoriteTeam;
  appVersion?: string;
  update?: UpdateButtonProps;
  onAvatar: (field: AvatarColor, color: string) => void;
  onSelectTeam: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => current?.close();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog ref={dialog} aria-labelledby="lobby-settings-title" className="lobby-settings"
      onCancel={event => { event.preventDefault(); close(); }}>
      <header className="flex items-center justify-between gap-3">
        <h2 id="lobby-settings-title" className="text-xl font-semibold">设置</h2>
        <button type="button" aria-label="关闭设置" className="lobby-icon-button" onClick={close}><X size={17} /></button>
      </header>
      <section className="lobby-settings__section">
        <h3 className="font-semibold">外观</h3>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="lobby-muted inline-flex items-center gap-2">
            {team && <img src={team.logoUrl} alt="" width={22} height={22} />}
            {team ? `${team.name} 队服` : '自定义队服'}
          </span>
          <button type="button" className="lobby-button" onClick={() => { close(); onSelectTeam(); }}>选择主队</button>
        </div>
        {!team && (['jacketColor', 'glowstickColor'] as const).map(field => (
          <fieldset key={field} className="min-w-0">
            <legend className="mb-2 text-sm">{field === 'jacketColor' ? '队服配色' : '应援棒颜色'}</legend>
            <div className="flex flex-wrap gap-2">
              {palettes[field].map(color => (
                <button key={color} type="button" aria-label={color} aria-pressed={avatar[field] === color}
                  onClick={() => onAvatar(field, color)} className="lobby-color" style={{ background: color }} />
              ))}
            </div>
          </fieldset>
        ))}
      </section>
      {(appVersion || update) && (
        <section className="lobby-settings__section">
          <h3 className="font-semibold">关于</h3>
          <div className="lobby-muted flex flex-wrap items-center justify-between gap-3">
            <span>SyncStage 3D {appVersion && <span className="ml-1 font-mono">v{appVersion}</span>}</span>
            {update && <UpdateButton {...update} />}
          </div>
        </section>
      )}
    </dialog>
  );
}
