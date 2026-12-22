import { SRGBColorSpace, UnsignedByteType, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';

// Three's SMAA expects gamma-encoded input and corrects it in the final
// blend. Both sRGB8 and linear FP16 return linear samples. Compute
// edge contrast in display space but keep the blend in linear light.
export function createSceneSmaa(){
  const pass=new SMAAPass(1,1);
  pass.edgesRT.texture.type=pass.weightsRT.texture.type=UnsignedByteType;
  // Restrict the extra pass to high contrast edges. Lower thresholds
  // softened the seat trim and made the aisle lights less consistent.
  pass.materialEdges.defines.SMAA_THRESHOLD='0.19';
  const edges=pass.materialEdges;
  edges.fragmentShader=`
    vec4 edgeColor(sampler2D src,vec2 uv){
      return sRGBTransferOETF(texture2D(src,uv));
    }
  `+edges.fragmentShader.replaceAll('texture2D( colorTex,','edgeColor( colorTex,');
  const blend=pass.materialBlend;
  // Preserve the premultiplied aperture, including partially covered pixels.
  blend.fragmentShader=blend.fragmentShader.replace(
    /C\.xyz = pow\(C\.xyz,[\s\S]*?return mixed;/,
    'if(min(C.a,Cop.a)<.999)return C; return mix(C,Cop,s);');
  if(!blend.fragmentShader.includes('min(C.a,Cop.a)') || !edges.fragmentShader.includes('edgeColor( colorTex,')){
    pass.dispose();
    throw new Error('Unsupported Three.js SMAA shader layout');
  }
  const out=new WebGLRenderTarget(1,1,{depthBuffer:false,colorSpace:SRGBColorSpace});
  return {
    ready:()=>pass.areaTexture.version>0 && pass.searchTexture.version>0,
    draw(renderer:WebGLRenderer,input:WebGLRenderTarget){
      if(out.width!==input.width || out.height!==input.height){
        pass.setSize(input.width,input.height);
        out.setSize(input.width,input.height);
      }
      // Match the source precision; 8-bit edge masks are only blend weights.
      // Reconfiguration of the room target also recreates this pass.
      out.texture.type=input.texture.type;
      out.texture.colorSpace=input.texture.colorSpace;
      pass.render(renderer,out,input,0,false);
      return out.texture;
    },
    dispose(){out.dispose();pass.dispose()}
  };
}
