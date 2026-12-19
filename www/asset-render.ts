import { createEquipmentPreview, equipmentKinds } from "./assets/procedural/equipment-kit";
import type { ModuleKind } from "./bindings/ModuleKind";
import { createSalvagePreview } from "./assets/procedural/salvage-kit";
import type { LootKind } from "./bindings/LootKind";
import { Engine, Scene, ArcRotateCamera, Camera, Vector3, Color3, Color4, HemisphericLight, DirectionalLight, ShadowGenerator, LoadAssetContainerAsync, PBRMaterial } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import scout from "./assets/ships/scout.glb?url";
import dreadnaught from "./assets/ships/dreadnought.glb?url";
const assets = { scout, dreadnaught };
const canvas = document.querySelector<HTMLCanvasElement>("#asset")!;
const engine = new Engine(canvas,true,{preserveDrawingBuffer:true,alpha:true,premultipliedAlpha:false});
Object.assign(window,{renderAsset:async(id:keyof typeof assets|ModuleKind|LootKind|`${LootKind}_open`,size:number)=>{
 const scene=new Scene(engine);
 try {
  canvas.width=size;canvas.height=size;engine.setSize(size,size);
  scene.clearColor=new Color4(0,0,0,0);
  const camera=new ArcRotateCamera("camera",Math.PI/4,Math.PI/3,10,Vector3.Zero(),scene);
  camera.mode=Camera.ORTHOGRAPHIC_CAMERA;
  const fill=new HemisphericLight("fill",new Vector3(0,1,0),scene);fill.intensity=.45;
  const key=new DirectionalLight("key",new Vector3(-1,-2,-1),scene);key.intensity=2.6;
  const rim=new DirectionalLight("rim",new Vector3(1,-.5,1),scene);rim.intensity=.9;
  const bounce=new HemisphericLight("bounce",new Vector3(0,-1,0),scene);bounce.intensity=.18;
  if(equipmentKinds.some(kind=>kind===id)){key.intensity=1.8;fill.intensity=.35;createEquipmentPreview(scene,id as ModuleKind);}else if(id!=="scout"&&id!=="dreadnaught"){const open=id.endsWith("_open");createSalvagePreview(scene,(open?id.slice(0,-5):id) as LootKind,open);}else{
  const asset=await LoadAssetContainerAsync(assets[id],scene);asset.addAllToScene();
  for(const mat of asset.materials)if(mat instanceof PBRMaterial&&mat.name==="FactionAccent"){mat.albedoColor=new Color3(.45,.55,.65);mat.emissiveColor=Color3.Black();}
  }
  const meshes=scene.meshes.filter(m=>m.getTotalVertices()>0);
  if(!meshes.length)throw Error("Empty asset "+id);
  let min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);
  for(const mesh of meshes){mesh.computeWorldMatrix(true);const b=mesh.getBoundingInfo().boundingBox;min=Vector3.Minimize(min,b.minimumWorld);max=Vector3.Maximize(max,b.maximumWorld);}
  camera.setTarget(min.add(max).scale(.5));
  const radius=max.subtract(min).length()/2;
  camera.radius=radius*4;const extent=radius*1.12;
  camera.orthoLeft=-extent;camera.orthoRight=extent;camera.orthoTop=extent;camera.orthoBottom=-extent;
  key.position=camera.target.add(new Vector3(1,2,1).scale(radius*3));
  key.shadowMinZ=.01;key.shadowMaxZ=radius*10;
  const shadows=new ShadowGenerator(1024,key);shadows.usePercentageCloserFiltering=true;shadows.bias=.0005;shadows.normalBias=.02;
  for(const mesh of meshes){shadows.addShadowCaster(mesh,false);mesh.receiveShadows=true;}
  await scene.whenReadyAsync();scene.render();scene.render();
  const check=document.createElement("canvas");check.width=size;check.height=size;
  const ctx=check.getContext("2d")!;ctx.drawImage(canvas,0,0);
  const pixels=ctx.getImageData(0,0,size,size).data;
  let visible=0,transparent=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]>0)visible++;else transparent++;}
  if(visible<size*size*.01||transparent<size*size*.05)throw Error("Invalid alpha coverage "+id);
  return canvas.toDataURL("image/png");
 }finally{scene.dispose();}
}});
