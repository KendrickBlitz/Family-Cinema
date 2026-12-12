// Strict allowlist. Never serialize a diagnostic object, URL, stack, or server message.
export interface VideoSample {
  width: number; height: number; ready: number; total: number; dropped: number;
}
export function classifyFailure(message?: string | null) {
  if (!message) return '无';
  if (/401|403|登录|鉴权|cookie|授权/i.test(message)) return '访问或登录受限';
  if (/timeout|超时/i.test(message)) return '连接超时';
  if (/decode|codec|解码|编码/i.test(message)) return '编解码异常';
  if (/network|网络|连接|fetch/i.test(message)) return '网络异常';
  return '其他错误（已省略原文）';
}

const history: string[] = [];
const eventNames = { ready: '界面已启动', room: '进入房间', lobby: '返回大厅', error: '播放异常',
  crash: '界面异常', economy: '低负载开启', normal: '低负载关闭', online: '实时连接就绪', offline: '实时连接断开' };
export function recordEvent(event: keyof typeof eventNames, error?: string | null) {
  const label = eventNames[event] + (error ? ' · ' + classifyFailure(error) : '');
  if (history.at(-1)?.endsWith(label)) return;
  history.push(new Date().toISOString().slice(11, 19) + '  ' + label);
  if (history.length > 12) history.shift();
}
export function sessionLog() { return history.join('\n'); }
function number(n?: number) { return Number.isFinite(n) ? Math.round(n!) : '—'; }
export function playbackReport(data: {
  version?: string; source?: string; drift?: number; lowLoad: boolean; error?: string | null;
  videos: VideoSample[]; connected?: boolean;
}) {
  const source = data.source === 'webrtc_screenshare' ? '投屏' : data.source === 'direct_stream' ? '选流'
    : data.source === 'nas_movie' ? '影库' : '待机';
  const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(data.version || '') ? data.version : '未知';
  return [
    'SyncStage 3D  v' + version, '时间  ' + new Date().toISOString(),
    '画面  ' + source, '极端流畅模式  ' + (data.lowLoad ? '开启' : '关闭'),
    'LiveKit  ' + (data.connected === undefined ? '未进房' : data.connected ? '已连接' : '未连接'),
    '同步偏差  ' + number(data.drift) + ' ms', '问题分类  ' + classifyFailure(data.error),
    ...data.videos.slice(0, 3).map((v, i) =>
      ['主画面', '投屏', '副画面'][i] + '  ' + number(v.width) + '×' + number(v.height) +
      '  就绪度 ' + number(v.ready) + '  帧数 ' + number(v.total) + '  丢帧 ' + number(v.dropped)),
  ].join('\n');
}
