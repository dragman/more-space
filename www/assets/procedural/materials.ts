import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Scene } from "@babylonjs/core/scene";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";

// Deterministic micro-surface variation; no external texture or random state.
export function createSalvageMaterials(scene: Scene) {
 const size=64, data=new Uint8Array(size*size*4);
 let seed=173;
 for(let i=0;i<size*size;i++){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const grain=(seed>>>24)/255;
  data[i*4]=255;data[i*4+1]=Math.round(145+grain*35);data[i*4+2]=255;data[i*4+3]=255;
 }
 const roughness=RawTexture.CreateRGBATexture(data,size,size,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
 roughness.gammaSpace=false;
 const surface=(name:string,color:Color3,metallic:number,rough:number)=>{
  const m=new PBRMaterial(name,scene);
  m.albedoColor=color;m.metallic=metallic;m.roughness=rough;
  m.metallicTexture=roughness;m.useRoughnessFromMetallicTextureGreen=true;
  m.useRoughnessFromMetallicTextureAlpha=false;m.useMetallnessFromMetallicTextureBlue=true;
  return m;
 };
 const indicator=(name:string,color:Color3,emissive:Color3)=>{
  const m=new PBRMaterial(name,scene);m.albedoColor=color;m.emissiveColor=emissive;m.metallic=0;m.roughness=.65;return m;
 };
 return {
  hull:surface("cargo-hull-pbr",new Color3(.76,.79,.81),.35,.9),
  frame:surface("cargo-frame-pbr",new Color3(.19,.23,.27),.65,.8),
  sealed:indicator("salvage-pbr",new Color3(.85,.63,.25),new Color3(.25,.13,.01)),
  open:indicator("opened-salvage-pbr",new Color3(.24,.95,.85),new Color3(.05,.65,.53))
 };
}
