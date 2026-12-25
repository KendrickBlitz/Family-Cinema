// Each hold owns its permission request, tracks and chunks. Releasing before
// the permission prompt completes never starts a recording.
export function voiceClip(
  recording:(value:boolean)=>void,
  deliver:(blob:Blob,current:()=>boolean)=>Promise<void>,
  failed:()=>void
){
  type Take={recorder?:MediaRecorder;timer?:number;ending?:boolean};
  let active:Take|undefined;
  function finish(send:boolean){
    const take=active;
    if(!take||send&&take.ending)return;
    clearTimeout(take.timer);
    const recorder=take.recorder;
    if(!send||!recorder)active=undefined;
    if(take.ending)return;
    take.ending=true;
    recording(false);
    if(!recorder)return;
    try{
      if(recorder.state!=='inactive')recorder.stop();
    }catch{
      if(active===take){active=undefined;failed()}
    }finally{
      recorder.stream.getTracks().forEach(track=>track.stop());
    }
  }
  async function start(){
    if(active)return;
    const take:Take={};
    active=take;
    const current=()=>active===take;
    let stream:MediaStream|undefined;
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(!current()){stream.getTracks().forEach(track=>track.stop());return}
      const recorder=take.recorder=new MediaRecorder(stream,{audioBitsPerSecond:32000});
      const chunks:Blob[]=[];
      recorder.ondataavailable=e=>{if(current()&&e.data.size)chunks.push(e.data)};
      recorder.onerror=()=>{if(current()){finish(false);failed()}};
      recorder.onstop=async()=>{
        if(!current())return;
        if(!take.ending){finish(false);failed();return}
        try{
          const blob=new Blob(chunks,{type:'audio/webm'});
          if(blob.size>=200)await deliver(blob,current);
        }catch{if(current())failed()}
        finally{if(current())active=undefined}
      };
      recorder.start();
      recording(true);
      take.timer=window.setTimeout(()=>finish(true),5000);
    }catch{
      if(!take.recorder)stream?.getTracks().forEach(track=>track.stop());
      if(current()){finish(false);failed()}
    }
  }
  return {start,finish};
}
