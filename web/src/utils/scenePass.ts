import { EnvironmentCache } from './environmentCache';
import { noiseSide, roomThresholds } from './sceneDither';
import * as THREE from 'three';

// Cut a depth-tested aperture into the opaque room. An actor or a curtain
// in front of the screen fills it normally, even across an MSAA edge.
// Only the environment is resampled. Video and text draw at display resolution.
export function createScenePass(renderer:THREE.WebGLRenderer){
  const gl=renderer.getContext() as WebGL2RenderingContext;
  const hole=new THREE.ShaderMaterial({
    blending:THREE.NoBlending,
    vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'void main(){gl_FragColor=vec4(0.);}'
  });
  const blend=new THREE.ShaderMaterial({
    depthWrite:false, depthTest:false, transparent:true, premultipliedAlpha:true,
    uniforms:{environment:{value:null as THREE.Texture|null}, stepUV:{value:new THREE.Vector2()},
      thresholdMap:{value:null as THREE.DataTexture|null}, smoothShadows:{value:false}},
    vertexShader:`
      varying vec2 vUv;
      void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}
    `,
    fragmentShader:`
      uniform sampler2D environment;
      uniform sampler2D thresholdMap;
      uniform bool smoothShadows;
      uniform vec2 stepUV;
      varying vec2 vUv;
      void main(){
        vec4 c;
        if(stepUV.x>0.){
          vec2 d=stepUV;
          c=.25*(texture2D(environment,vUv-d)+texture2D(environment,vUv+d)
            +texture2D(environment,vUv+vec2(d.x,-d.y))+texture2D(environment,vUv+vec2(-d.x,d.y)));
        }else c=texture2D(environment,vUv);
        gl_FragColor=vec4(c.rgb/max(c.a,.0001),c.a);
        // Render targets bypass Three's exposure. Apply it once here,
        // after AA and before sRGB, leaving the cached room reusable.
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        // Round in the final 8-bit sRGB domain, never on the linear cache.
        // Use a shared threshold to keep grays neutral. Preserve the aperture
        // and its MSAA coverage so neither video nor text receives noise.
        if(smoothShadows && c.a>=.999){
          ivec2 tile=ivec2(gl_FragCoord.xy) & ivec2(${noiseSide-1});
          float q=(texelFetch(thresholdMap,tile,0).r*255.+.5)/256.;
          gl_FragColor.rgb=floor(gl_FragColor.rgb*255.+q)/255.;
        }
        #include <premultiplied_alpha_fragment>
      }
    `
  });
  const overlay=new THREE.Mesh(new THREE.PlaneGeometry(2,2),blend);
  overlay.frustumCulled=false;
  let target:THREE.WebGLRenderTarget|undefined;
  let unsupported=false;
  let samples:number|undefined;
  let floatSamples:number|undefined;
  let floatAllowed:boolean|undefined;
  let lastUse=0;
  const cache=new EnvironmentCache();
  let smaa:ReturnType<typeof import('./sceneSmaa').createSceneSmaa>|undefined;
  let loading=false,requested=false,failed=false,filtered=false;
  let loadStarted=0;
  function requestSmaa(enable:boolean){
    requested=enable;
    if(!enable){
      smaa?.dispose();
      smaa=undefined;
      filtered=false;
    }else if(!smaa && !loading && !failed){
      loading=true;
      void import('./sceneSmaa').then(module=>{
        if(requested)smaa=module.createSceneSmaa();
      }).catch(()=>{failed=true}).finally(()=>{loading=false});
    }
  }
  function releaseTarget(){
    cache.invalidate();
    filtered=false;
    if(target){
      blend.uniforms.environment.value=null;
      target.dispose();
      target=undefined;
    }
  }
  function release(){
    requestSmaa(false);
    releaseTarget();
  }
  function prepare(width:number,height:number,scale:number,compensated:boolean){
    const w=Math.max(1,Math.round(width*scale)), h=Math.max(1,Math.round(height*scale));
    if(samples===undefined){
      const modes=gl.getInternalformatParameter(gl.RENDERBUFFER,gl.SRGB8_ALPHA8,gl.SAMPLES) as Int32Array;
      samples=Math.min(4,gl.getParameter(gl.SAMPLES),Math.max(0,...modes));
    }
    blend.uniforms.smoothShadows.value=compensated;
    if(compensated){
      if(!blend.uniforms.thresholdMap.value){
        const noise=new THREE.DataTexture(roomThresholds(),noiseSide,noiseSide,THREE.RedFormat);
        noise.needsUpdate=true;
        blend.uniforms.thresholdMap.value=noise;
      }
      if(floatAllowed===undefined){
        floatAllowed=!!gl.getExtension('EXT_color_buffer_float');
        if(floatAllowed){
          const counts=gl.getInternalformatParameter(gl.RENDERBUFFER,gl.RGBA16F,gl.SAMPLES) as Int32Array;
          floatSamples=Math.max(0,...counts.filter(s=>s<=samples!));
        }
      }
    }
    // Never turn off native AA to obtain an FP16 surface. Keep a bounded
    // allocation even on large desktops with a high device pixel ratio.
    let fp16=compensated && !!floatAllowed && w*h<=8_400_000 &&
      (scale<1 || !samples || !!floatSamples);
    for(;;){
      const ms=scale<1?0:fp16?floatSamples!:samples;
      if(scale>1 && !ms)return false;
      const type=fp16?THREE.HalfFloatType:THREE.UnsignedByteType;
      blend.uniforms.stepUV.value.set(scale>1 ? .25/width:0,scale>1 ? .25/height:0);
      if(target && target.width===w && target.height===h && target.samples===ms && target.texture.type===type)
        return true;
      releaseTarget();
      target=new THREE.WebGLRenderTarget(w,h,{
        samples:ms, type, colorSpace:fp16?THREE.LinearSRGBColorSpace:THREE.SRGBColorSpace, generateMipmaps:false,
        resolveDepthBuffer:false, resolveStencilBuffer:false
      });
      blend.uniforms.environment.value=target.texture;
      renderer.setRenderTarget(target);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE)return true;
      if(!fp16)return false;
      // Some devices report RGBA16F yet cannot allocate this AA combination.
      renderer.setRenderTarget(null);
      floatAllowed=fp16=false;
    }
  }
  return {
    render(scene:THREE.Scene,camera:THREE.PerspectiveCamera,screen:THREE.Mesh<THREE.PlaneGeometry,THREE.Material>,
      captions:THREE.Group,scale:number,now:number,revision?:number,lighting?:unknown,experiment=false){
      if(unsupported || (experiment && failed))return false;
      const prior=renderer.getRenderTarget(),clear=renderer.autoClear;
      const movie=screen.material,show=captions.visible;
      try{
        if(!prepare(renderer.domElement.width,renderer.domElement.height,scale,renderer.toneMappingExposure<1)){
          unsupported=true;
          return false;
        }
        lastUse=now;
        if(experiment!==requested){
          requestSmaa(experiment);
          loadStarted=now;
        }
        if(experiment && !smaa?.ready() && now-loadStarted>8000)failed=true;
        if(experiment && failed){
          release();
          return false;
        }
        const reuse=cache.reuse(camera,screen.scale,revision,lighting);
        if(!reuse){
          if(renderer.getRenderTarget()!==target)renderer.setRenderTarget(target!);
          screen.material=hole;
          captions.visible=false;
          renderer.render(scene,camera);
          screen.material=movie;
          captions.visible=show;
          filtered=false;
        }
        if(smaa?.ready() && !filtered){
          blend.uniforms.environment.value=smaa.draw(renderer,target!);
          filtered=true;
        }
        if(!filtered)blend.uniforms.environment.value=target!.texture;
        renderer.setRenderTarget(prior);
        renderer.autoClear=false;
        renderer.clear();
        renderer.render(screen,camera);
        if(show) renderer.render(captions,camera);
        renderer.render(overlay,camera);
        return true;
      }catch(error){
        console.warn('影院分辨率已退回原生',error);
        unsupported=true;
        return false;
      }finally{
        screen.material=movie;
        captions.visible=show;
        renderer.autoClear=clear;
        if(renderer.getRenderTarget()!==prior)renderer.setRenderTarget(prior);
        if(unsupported)release();
      }
    },
    get smaaState(){return filtered?'smaa':'loading'},
    get precision(){return target ? target.texture.type===THREE.HalfFloatType?'float16':'srgb8' : 'none'},
    idle(now:number){cache.invalidate();if(target && now-lastUse>2500)release()},
    release,
    dispose(){release();blend.uniforms.thresholdMap.value?.dispose();hole.dispose();overlay.geometry.dispose();blend.dispose()}
  };
}
