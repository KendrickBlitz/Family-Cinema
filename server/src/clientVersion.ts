import type {Socket} from 'socket.io';

import policy from './clientPolicy.json' with {type:'json'};

const versionPattern=/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export const baselineClient=policy.minSupportedVersion;
export let minimumClient=baselineClient;
if(!versionPattern.test(minimumClient))throw new Error('无效的客户端最低版本');
let minimum=minimumClient.split('.').map(Number);
export let upgradeMessage='请先更新 SyncStage 至 '+minimumClient+' 或更高版本，再进入影院。';
export let upgradeReply={reason:'update',minSupportedVersion:minimumClient,error:upgradeMessage};
export function applyClientMinimum(version:string){
  if(!supportsBaseline(version))throw Error('floor');
  minimumClient=version;
  minimum=version.split('.').map(Number);
  upgradeMessage='请先更新 SyncStage 至 '+version+' 或更高版本，再进入影院。';
  upgradeReply={reason:'update',minSupportedVersion:version,error:upgradeMessage};
}
export function supportsBaseline(v:unknown){return supported(v,baselineClient.split('.').map(Number))}

// A compatibility check only. All identity, permission and admission checks still apply.
export function supportsClient(v:unknown){
  return supported(v,minimum);
}
function supported(v:unknown,minimum:number[]){
  if(typeof v!=='string'||!versionPattern.test(v))return false;
  const parts=v.split('.').map(Number);
  for(let i=0;i<3;i++)if(parts[i]!==minimum[i])return parts[i]>minimum[i];
  return true;
}

export function requireClient(socket:Socket,next:(error?:Error)=>void){
  if(!supportsClient(socket.handshake.auth?.clientVersion))return next(new Error(upgradeMessage));
  next();
}
