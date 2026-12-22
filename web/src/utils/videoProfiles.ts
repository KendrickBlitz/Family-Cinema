export type EfficientCodec='av1'|'h265';
export type DecodePath='web'|'software'|'none';
export type CodecCheck={registered:boolean|null;encode:boolean;backend?:'NVENC';native:boolean;independent?:boolean;web:DecodePath;precision:boolean};
export type CodecChecks=Record<EfficientCodec,CodecCheck>;
let routes:CodecChecks|undefined;
export function setRoutes(next?:CodecChecks){routes=next}
export function offerExtension(check:CodecCheck){
  return !check.independent&&!check.native&&check.web==='none'&&check.registered===false;
}
export function routeFor(codec:EfficientCodec){return routes?.[codec]}

// Bounded, fail-closed sequence-header inspection. Only inspect keyframes,
// never infer bit depth from the input surface or from an HDR display.
function reader(data:Uint8Array){
  let pos=0;
  function read(count:number){
    if(count>32||pos+count>data.length*8)throw Error('Short sequence header');
    let n=0;
    while(count--){n=n*2+((data[pos>>3]>>(7-(pos&7)))&1);pos++}
    return n;
  }
  function ue(){
    let bits=0;
    while(!read(1))if(++bits>30)throw Error('Invalid code');
    return 2**bits-1+read(bits);
  }
  return {read,ue};
}

function hevc(data:Uint8Array){
  for(let i=2;i+3<data.length;i++){
    if(data[i]!==1||data[i-1]||data[i-2]||((data[i+1]>>1)&63)!==33)continue;
    const rbsp=[];
    for(let j=i+3;j<data.length&&rbsp.length<256;j++){
      if(!data[j-1]&&!data[j-2]){
        if(data[j]<3)break;
        if(data[j]===3)continue;
      }
      rbsp.push(data[j]);
    }
    const {read,ue}=reader(Uint8Array.from(rbsp));
    read(4);const layers=read(3);read(1);
    read(32);read(32);read(32);
    const sub=Array.from({length:layers},()=>read(2));
    if(layers)read(16-2*layers);
    for(const flags of sub){
      if(flags&2){read(32);read(32);read(24)}
      if(flags&1)read(8);
    }
    ue();if(ue()===3)read(1);
    ue();ue();
    if(read(1)){ue();ue();ue();ue()}
    const depth=ue();
    return depth===ue()?depth+8:0;
  }
  return 0;
}

function av1(data:Uint8Array){
  for(let p=0;p<data.length;){
    const header=data[p++];
    if(header&129)return 0;
    if(header&4)p++;
    let size=data.length-p;
    if(header&2){
      size=0;
      for(let n=0;;n++){
        if(n>3||p>=data.length)return 0;
        const b=data[p++];
        size+=(b&127)*2**(7*n);
        if(!(b&128))break;
      }
    }
    if(((header>>3)&15)!==1){p+=size;continue}
    if(p+size>data.length)return 0;
    const {read,ue}=reader(data.subarray(p,p+size));
    if(read(3)!==0)return 0; // Main profile only
    read(1);const reduced=read(1);
    if(reduced)read(5);
    else{
      let delay=0;
      if(read(1)){
        read(32);read(32);if(read(1))ue();
        if(read(1)){delay=read(5)+1;read(32);read(10)}
      }
      const initial=read(1),count=read(5)+1;
      for(let i=0;i<count;i++){
        read(12);if(read(5)>7)read(1);
        if(delay&&read(1)){read(delay);read(delay);read(1)}
        if(initial&&read(1))read(4);
      }
    }
    const dimensions=read(4)+read(4)+2;
    read(dimensions);
    if(!reduced&&read(1))read(7);
    read(3);
    if(!reduced){
      read(4);
      const hint=read(1);if(hint)read(2);
      const screen=read(1)||read(1);
      if(screen&&!read(1))read(1);
      if(hint)read(3);
    }
    read(3);
    return read(1)?10:8;
  }
  return 0;
}
export function sequenceDepth(codec:EfficientCodec,bytes:Uint8Array){
  try{
    const data=bytes.subarray(0,4096);
    return codec==='h265'?hevc(data):av1(data);
  }catch{return 0}
}
export function profile(codec:EfficientCodec,w:number,h:number,ten:boolean){
  const large=w*h>1920*1080;
  if(codec==='av1')return 'av01.0.'+(large?'13':'09')+'M.'+(ten?'10':'08');
  return 'hvc1.'+(ten?'2.4':'1.6')+'.L'+(large?'153':'123')+(ten?'.B0':'.90');
}
