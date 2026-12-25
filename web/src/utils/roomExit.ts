import type { Socket } from 'socket.io-client';

export const HOST_ENDED = '房主已结束放映，你已自动返回大厅。';

export function validRoster(members: unknown) {
  return Array.isArray(members) && members.every(m => m?.role === 'host' || m?.role === 'viewer');
}

// A lost connection can also mean a Wi-Fi handoff. Only a definitive event or
// an expired reconnect window should tear down the cinema and the media graph.
export function observeRoomExit(socket: Socket, viewer: boolean, exit: (message: string) => void) {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let missingHost = false;
  let disconnected = false;

  function finish(message: string) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    exit(message);
  }
  function recover() {
    if (!missingHost && !disconnected) {
      clearTimeout(timer);
      timer = undefined;
    } else if (viewer && !done && timer === undefined) {
      timer = setTimeout(() => finish(disconnected
        ? '与房间的连接长时间中断，已自动返回大厅。'
        : '房主离线后未能重新连接，已自动返回大厅。'), 65_000);
    }
  }
  const roster = (members: {role: string}[]) => {
    if (!viewer || !validRoster(members)) return;
    disconnected = false;
    missingHost = !members.some(m => m.role === 'host');
    recover();
  };
  const state = (snap?: {members?: {role: string}[]}) => {
    if (snap?.members) roster(snap.members);
  };
  const closed = () => finish(HOST_ENDED);
  const kicked = (data?: {reason?:string}) => finish(data?.reason || '你已被房主移出放映厅。');
  const lost = (reason: string) => {
    if (reason === 'io client disconnect') return;
    if (reason === 'io server disconnect') return finish('房间连接已关闭，已自动返回大厅。');
    disconnected = true;
    recover();
  };
  const error = (err: Error) => {
    if (err.message.startsWith('请先更新 SyncStage')) return finish(err.message);
    if (/SESSION_EXPIRED|UNAUTHORIZED|INVALID_TOKEN/.test(err.message)) {
      finish('房间已关闭或入场凭证已过期，请重新加入。');
    }
  };
  socket.on('room:state', state).on('room:members', roster)
    .on('room:closed', closed).on('room:kicked', kicked)
    .on('disconnect', lost).on('connect_error', error);
  return () => {
    done = true;
    clearTimeout(timer);
    socket.off('room:state', state).off('room:members', roster)
      .off('room:closed', closed).off('room:kicked', kicked)
      .off('disconnect', lost).off('connect_error', error);
  };
}
