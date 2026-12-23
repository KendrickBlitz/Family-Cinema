import { version } from '../../package.json';

// A cached frontend must never claim a newer version than its desktop host.
export const clientVersion = globalThis.window?.syncstageDesktop?.appVersion || version;
