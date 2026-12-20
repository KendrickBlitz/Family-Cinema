// Run from the repository root with node web/tools/seat-study/preview.mjs <outDir>.
// Preview-only hooks. Production Vite builds do not import this module.
import {build} from 'vite';
import path from 'node:path';
const outDir=path.resolve(process.argv[2]||'data/seat-study-build/dist');
process.chdir('web');

function transform(code,id) {
  // All swatches now run on the production upholstery and LOD transition.
  if(id.endsWith('/theaterMaterials.ts')){
    const anchor='shader.uniforms.finishLight=shader.uniforms.houseMix;';
    if(!code.includes(anchor)) throw Error('Missing material hook');
    return "import {applyStudy} from '../../tools/seat-study/fabrics.mjs';\n"+
      code.replace(anchor,anchor+'applyStudy(shader);');
  }
  if(!id.endsWith('/Theater3DStage.tsx'))return;
  const src=code.replace(/const moving=settleCamera\(.*;/,orig=>orig+`
    const pose=window.__inspection;
    if(pose){
      camera.clearViewOffset();
      camera.position.set(...pose.eye);
      camera.lookAt(...pose.at);
      camera.fov=pose.fov;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    }
    if(window.__seatMode){
      window.__seatMode.value=window.__swatch||0;
      window.__frameStudy={eye:camera.position.toArray(),matrix:camera.matrixWorld.elements.slice(),
        projection:camera.projectionMatrix.elements.slice(),lightLevel,mode:window.__seatMode.value,
        ready:interior.materialRevision};
    }
  `).replace('let stable=!moving','let stable=false && !moving')
     .replace('const scale = sceneBudget.update(sceneMode,nowPerf,desired,moving,bypassScene);',
       'const scale = desired; if(window.__frameStudy)window.__frameStudy.scale=scale;');
  if(!src.includes('__inspection') || !src.includes('__frameStudy.scale'))throw Error('Missing camera hook');
  return src;
}
await build({build:{outDir},plugins:[{enforce:'pre',name:'fabric-proof',transform}]});
