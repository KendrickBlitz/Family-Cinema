import type {DisplayInfo,HdrMode} from './hdrOutput';

export type HdrBlock='gray'|'unsupported'|'panel'|'output'|'metadata'|'';

// Support, transmitted HDR and a positive response from a monitor are
// independent. A panel in SDR before acquiring Windows HDR is expected.
export function hdrBlock(screen:DisplayInfo|null,gray:boolean):HdrBlock{
  if(gray)return 'gray';
  if(!screen)return '';
  if(screen.hdrSupported===false)return 'unsupported';
  if(screen.panelHdr===false&&(screen.windowsHdr||screen.active))return 'panel';
  return '';
}

export function requestFor(mode:HdrMode,blocked:HdrBlock,recognized:'native'|'sdr'|'unknown',enhance:boolean){
  if(mode!=='auto'||blocked)return false;
  return recognized==='native'||(recognized==='sdr'&&enhance);
}

// Give Windows, Chromium and DXGI time to settle after a mode change.
// A persistent mismatch is a reason to stop automatic switching for this session.
export class OutputWatch {
  private since?:number;
  reason:HdrBlock='';
  check(now:number,info:DisplayInfo|null,extended:boolean,outputHdr:boolean){
    if(this.reason)return this.reason;
    if(!info || (!info.active&&!info.windowsHdr) || outputHdr){
      this.since=undefined;
      return '';
    }
    this.since??=now;
    if(now-this.since>=4500)
      this.reason=(!extended||!info.active||info.windowsHdr===false)?'output':'metadata';
    return this.reason;
  }
  reset(){this.since=undefined;this.reason=''}
}
