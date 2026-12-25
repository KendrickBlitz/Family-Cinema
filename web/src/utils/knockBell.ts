// Reuse the existing local knock cue. Never route it into the voice graph.
export function knockBell(){
  let context:AudioContext|undefined;
  let current:OscillatorNode|undefined;
  return {
    play(){
      try{
        const ctx=context??=new AudioContext();
        if(ctx.state!=='running')return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(659.25, ctx.currentTime);
        osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.18, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.45);
        current=osc;
        osc.onended=()=>{
          osc.disconnect();
          gain.disconnect();
          if(current===osc)current=undefined;
        };
      }catch{/* A blocked output must not prevent the visual notice. */}
    },
    stop(){
      current?.disconnect();
      current=undefined;
    },
    close(){
      this.stop();
      void context?.close().catch(()=>{});
      context=undefined;
    }
  };
}
