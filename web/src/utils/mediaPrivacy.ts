import type { Room } from 'livekit-client';

export const stopShareKey='Ctrl + Shift + F9';
export function isStopShareKey(event:Pick<KeyboardEvent,'code'|'ctrlKey'|'shiftKey'|'altKey'|'metaKey'>){
  return event.code==='F9' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
}

export function captureRisk(source?:string, audio?:string) {
  const picture=source==='screen'?'整个显示器会包含其他窗口和桌面通知。':
    source==='picked'?'请确认系统选择的画面范围，整屏会包含桌面通知。':'';
  const sound=audio==='system'||audio==='system_no_self'?'系统声音可能包含其他应用的通话。':'';
  return picture+sound;
}

// Optional rooms may use transport encryption only when the user supplied no key.
export function mediaPolicy(required:boolean, passphrase:string, supported:boolean) {
  if (!passphrase) return required ? 'missing' : 'transport';
  return supported ? 'encrypted' : 'unsupported';
}

// The participant flag is configuration. The room flag is the worker's acknowledgement.
export function localEncryptionReady(room:Pick<Room,'isE2EEEnabled'|'localParticipant'>) {
  if (!room.isE2EEEnabled || !room.localParticipant.isE2EEEnabled) return false;
  for (const publication of room.localParticipant.trackPublications.values()) {
    if (!publication.isEncrypted) return false;
  }
  return true;
}

export function applyScreenSound(track:MediaStreamTrack|null, gain:AudioParam, now:number,
    volume:number, muted:boolean, ready:boolean) {
  const audible = ready && !muted && volume > 0;
  if (track && !audible) track.enabled = false;
  gain.cancelScheduledValues(now);
  if (audible) gain.setTargetAtTime(volume, now, 0.02);
  else gain.setValueAtTime(0, now);
  if (track && audible) track.enabled = true;
}
