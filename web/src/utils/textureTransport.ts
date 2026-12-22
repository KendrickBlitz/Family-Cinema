// WebView2 159 creates NV12 textures tagged with the limited-range BT.601
// matrix. Do not silently process HDR through that 8-bit SDR transport.
export function hdrSignal(transfer?:string|null) {
  // WebCodecs uses pq and hlg. Encoders and demuxers can use the standard names.
  return transfer==='pq' || transfer==='hlg' || transfer==='smpte2084' || transfer==='arib-std-b67';
}
export function compatibleTexture(frame:Pick<VideoFrame,'format'|'displayWidth'|'displayHeight'|'colorSpace'>,
                                  width:number,height:number){
  return frame.format==='NV12' && frame.displayWidth===width && frame.displayHeight===height &&
    frame.colorSpace.matrix==='smpte170m' && frame.colorSpace.fullRange===false &&
    !hdrSignal(frame.colorSpace.transfer);
}
export function textureSize(size:readonly [number,number],even:boolean){
  return even?[size[0]&~1,size[1]&~1] as const:size;
}
