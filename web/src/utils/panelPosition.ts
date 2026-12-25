// CSS pixels, anchored on the right so a conversation opens to the left.
export type PanelPosition = {right:number;top:number};
export type PanelBounds = {width:number;height:number;viewportWidth:number;viewportHeight:number};

export function panelPosition(bounds:PanelBounds, preferred?:PanelPosition, snap=false): PanelPosition {
  function place(value:number, space:number) {
    const margin=Math.max(0,Math.min(12,Math.floor(space/2)));
    const end=Math.max(margin,space-margin);
    const v=Math.max(margin,Math.min(value,end));
    if(!snap||Math.min(v-margin,end-v)>20)return v;
    return v-margin<=end-v?margin:end;
  }
  const {width,height,viewportWidth,viewportHeight}=bounds;
  return {
    right:place(preferred?.right??24,viewportWidth-width),
    top:place(preferred?.top??74,viewportHeight-height)
  };
}
