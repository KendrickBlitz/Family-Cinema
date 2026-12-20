// Run with Node 24+ from the repository root. Export actual render triangles,
// including all 21 chair instances, without starting a WebView or a room.
import { registerHooks } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Scene, Matrix4, Vector3 } from 'three';
import assert from 'node:assert/strict';
const hooks=registerHooks({resolve(id,ctx,next){
  return next(/^(\.\.\/types|\.\/(screenTransport|theater(Seats|Upholstery|Surfaces|Architecture|Materials|Probes)))$/.test(id)?id+'.ts':id,ctx);
}});
const {createTheaterInterior}=await import('../src/utils/theaterInterior.ts');
hooks.deregister();
const gradient={addColorStop(){}};
const ctx=new Proxy({
  createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),
  createLinearGradient:()=>gradient,createRadialGradient:()=>gradient,
},{get:(obj,key)=>obj[key]??(()=>{})});
globalThis.document={createElement:()=>({getContext:()=>ctx})};
const lamps=[], scene=new Scene(), hall=createTheaterInterior(scene,{bind(){}},false,lamps);
hall.updateLod(new Vector3(0,1,0),false);
scene.updateMatrixWorld();
const dir='data/hall-bake/nordic-arc';
mkdirSync(dir,{recursive:true});
const manifest=[], v=new Vector3();
// Check quantized GPU UVs. Use texel centres and consistently exclude
// shared edges on one side, so adjacent triangles can share a boundary.
const occupied=new Uint8Array(2048*2048);
function validate(data,name) {
  let receivers=0;
  for(let k=0;k<data.length;k+=15){
    const points=[k,k+5,k+10].map(i=>[data[i+3]*2048,data[i+4]*2048]);
    if(points.every(([u,v])=>u===0 && v===0))continue;
    assert(points.every(([u,v])=>u>=5.9 && v>=5.9 && u<=2042.1 && v<=2042.1),name+' invalid UV');
    const edge=([a,b],[c,d],x,y)=>(c-a)*(y-b)-(d-b)*(x-a);
    let [a,b,c]=points;
    const area=edge(a,b,...c);
    assert(area!==0,name+' collapsed UV '+k/15);
    if(area<0)[b,c]=[c,b];
    const inside=(a,b,x,y)=>{
      const d=edge(a,b,x,y);
      return d>0 || (d===0 && (a[1]<b[1] || a[1]===b[1] && a[0]<b[0]));
    };
    const x1=Math.max(a[0],b[0],c[0]),y1=Math.max(a[1],b[1],c[1]);
    for(let y=Math.floor(Math.min(a[1],b[1],c[1]))+.5;y<=y1;y++)
      for(let x=Math.floor(Math.min(a[0],b[0],c[0]))+.5;x<=x1;x++){
        if(!inside(a,b,x,y)||!inside(b,c,x,y)||!inside(c,a,x,y))continue;
        const index=Math.floor(y)*2048+Math.floor(x);
        if(occupied[index])throw Error(name+' overlapping UV '+x+','+y);
        occupied[index]=1;
      }
    receivers++;
  }
  return receivers;
}
scene.traverse(m=>{
  if(!m.isMesh || (!m.isInstancedMesh && !m.name && !m.userData.bakeMask))return;
  const {index,attributes:{position,hallUV}}=m.geometry;
  const count=index?.count??position.count;
  const n=m.isInstancedMesh?m.count:1;
  const data=new Float32Array(count*n*5);
  const transform=new Matrix4();
  for(let j=0;j<n;j++){
    if(m.isInstancedMesh)m.getMatrixAt(j,transform);
    transform.premultiply(m.matrixWorld);
    for(let i=0;i<count;i++){
      const k=index?index.getX(i):i;
      v.fromBufferAttribute(position,k).applyMatrix4(transform);
      const u=hallUV?.getX(k)??0, t=hallUV?.getY(k)??0;
      // Proper rotation from Three Y-up to Blender Z-up.
      data.set([v.x,-v.z,v.y,u,t],(j*count+i)*5);
    }
  }
  assert(data.every(Number.isFinite));
  const name=m.userData.bakeMask?'mask':m.name||'chair';
  const receivers=validate(data,name);
  // Each of the 14 treads has two charted triangles. Its rounded carpet
  // return is batched with it, but only occludes light like the other trim.
  const expected=name==='tread'?lamps.filter(l=>l.guide).length*2:
    ['mask','chair','steps','guides'].includes(name)?0:count*n/3;
  assert.equal(receivers,expected,name);
  const file=manifest.length+'-'+name+'.f32';
  writeFileSync(dir+'/'+file,data);
  manifest.push({name,file,triangles:count*n/3,receivers});
});
const rotate=([x,y,z])=>[x,-z,y];
const lights=lamps.map(({pos,target,axis,...lamp})=>({...lamp,pos:rotate(pos),target:rotate(target),axis:rotate(axis)}));
assert.equal(manifest.filter(m=>m.name==='mask').length,1);
writeFileSync(dir+'/scene.json',JSON.stringify({model:'nordic-arc',meshes:manifest,lights},null,2));
console.log(lights.length,'static lights, atlas coverage', (occupied.reduce((n,x)=>n+x,0)/occupied.length*100).toFixed(1)+'%');
console.table(manifest);
hall.dispose();
