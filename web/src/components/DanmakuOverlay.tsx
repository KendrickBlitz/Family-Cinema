import React, { useEffect, useState } from 'react';
import type { ChatMessageItem } from '../types';

interface DanmakuOverlayProps {
  latestMessage: ChatMessageItem | null;
  enabled: boolean;
  opacity: number; // 0.2..1
  maxRows: number; // 3..12
  pauseOnHover: boolean;
}

interface ActiveBullet {
  id: string;
  text: string;
  color: string;
  row: number;
  durationSec: number;
}

export const DanmakuOverlay: React.FC<DanmakuOverlayProps> = ({
  latestMessage,
  enabled,
  opacity,
  maxRows,
  pauseOnHover,
}) => {
  const [bullets, setBullets] = useState<ActiveBullet[]>([]);

  useEffect(() => {
    if (!latestMessage || !latestMessage.danmaku || !enabled) return;

    const row = Math.floor(Math.random() * Math.max(1, maxRows));
    const durationSec = Math.max(7, Math.min(12, 11 - latestMessage.text.length * 0.04));

    const item: ActiveBullet = {
      id: latestMessage.id,
      text: latestMessage.text,
      color: latestMessage.color || '#ffffff',
      row,
      durationSec,
    };

    setBullets((prev) => [...prev.slice(-45), item]);

    const timer = window.setTimeout(() => {
      setBullets((prev) => prev.filter((b) => b.id !== item.id));
    }, durationSec * 1000 + 300);

    return () => window.clearTimeout(timer);
  }, [latestMessage, enabled, maxRows]);

  if (!enabled) return null;

  return (
    <div
      style={{ opacity }}
      className={`pointer-events-none absolute inset-x-0 top-14 bottom-24 overflow-hidden z-20 ${
        pauseOnHover ? 'danmaku-paused' : ''
      }`}
    >
      {bullets.map((b) => (
        <div
          key={b.id}
          style={{
            top: `${b.row * 34 + 8}px`,
            color: b.color,
            animationDuration: `${b.durationSec}s`,
          }}
          className={`danmaku-item text-base md:text-lg font-bold tracking-wide px-2 ${
            pauseOnHover ? 'pointer-events-auto cursor-pointer' : ''
          }`}
        >
          {b.text}
        </div>
      ))}
    </div>
  );
};
