import init from "../pkg/more_space.js";
import { ShipModels } from "./ship-models";
import { EquipmentAssets, authoredEquipmentFor } from "./assets/equipment-assets";
import { rareEquipmentPaint, equipmentPresentation } from "./assets/rarity-paint";
import { equipmentKinds } from "./assets/procedural/equipment-kit";
import type { ModuleKind } from "./bindings/ModuleKind";
import { createSalvagePreview } from "./assets/procedural/salvage-kit";
import type { LootKind } from "./bindings/LootKind";
import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import "@babylonjs/loaders/glTF";
import { authoredYaw } from "./ship-component-orientation";
import { componentGlb } from "./ship-component-glb.mjs";
import manifest from "./assets/ships/mesh-components.json";
import scout from "./assets/ships/scout.glb?url";
import dreadnaught from "./assets/ships/dreadnought.glb?url";
const assets = { scout, dreadnaught };
// Inventory presentation is independent of the tactical model orientation.
function orientAsset(scene: Scene, roots: readonly import("@babylonjs/core").Node[], hull: keyof typeof authoredYaw) {
 const visual = new TransformNode("authored-orientation", scene);
 for (const root of roots) root.parent = visual;
 visual.rotation.y = authoredYaw[hull];
}
const canvas = document.querySelector<HTMLCanvasElement>("#asset")!;
const engine = new Engine(canvas,true,{preserveDrawingBuffer:true,alpha:true,premultipliedAlpha:false});
Object.assign(window,{renderAsset:async(id:keyof typeof assets|"dreadnaught_loaded"|"dreadnaught_improved"|ModuleKind|LootKind|`${LootKind}_open`,size:number)=>{
 await init();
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
  const authored=authoredEquipmentFor(id);
  if(id==="dreadnaught_loaded"||id==="dreadnaught_improved"){
   const models=new ShipModels(scene);
   await models.load(false);
   const root=new TransformNode("loaded-dreadnaught",scene);
   const loadout=Object.fromEntries(manifest.ships.dreadnought.hardpoints.map(point=>[point.id,{kind:point.slot==="weapon"?(id==="dreadnaught_improved"?"improved_weapon":"stock_weapon"):"stock_engine"}]));
   if(!models.attach(root,"dreadnaught",true,undefined,loadout))throw Error("Unable to attach loaded dreadnaught");
   scene.onDisposeObservable.addOnce(()=>models.dispose());
  }else if(authored){
   const weapon=authored.hull==="scout";
   const ship=weapon?manifest.ships.scout:manifest.ships.dreadnought;
   const preference=authored;
   const point=ship.hardpoints.find(p=>p.id===preference.hardpoint&&p.stock_component);
   if(!point)throw Error("Missing stock component "+id);
   const response=await fetch(weapon?scout:dreadnaught);
   if(!response.ok)throw Error("Stock asset fetch failed "+id);
   const bytes=componentGlb(await response.arrayBuffer(),ship);
   const asset=await LoadAssetContainerAsync(bytes,scene,{pluginExtension:".glb"});
   asset.addAllToScene();
   orientAsset(scene, asset.rootNodes, weapon ? "scout" : "dreadnaught");
   const component=asset.meshes.find(m=>m.name===point.stock_component);
   if(!component)throw Error("Missing stock mesh "+id);
   if(equipmentPresentation(id).tint&&component.material instanceof PBRMaterial)component.material=rareEquipmentPaint(component.material);
   for(const mesh of asset.meshes)if(mesh!==component&&mesh.getTotalVertices()>0)mesh.setEnabled(false);
  }else if(equipmentKinds.some(kind=>kind===id)){key.intensity=1.8;fill.intensity=.35;new EquipmentAssets(scene).instantiate(id as ModuleKind);}else if(id!=="scout"&&id!=="dreadnaught"){const open=id.endsWith("_open");createSalvagePreview(scene,(open?id.slice(0,-5):id) as LootKind,open);}else{
  const asset=await LoadAssetContainerAsync(assets[id],scene);asset.addAllToScene();
  orientAsset(scene, asset.rootNodes, id);
  }
  const meshes=scene.meshes.filter(m=>m.isEnabled()&&m.getTotalVertices()>0);
  if(!meshes.length)throw Error("Empty asset "+id);
  let min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);
  for(const mesh of meshes){mesh.computeWorldMatrix(true);const b=mesh.getBoundingInfo().boundingBox;min=Vector3.Minimize(min,b.minimumWorld);max=Vector3.Maximize(max,b.maximumWorld);}
  camera.setTarget(min.add(max).scale(.5));
  // setTarget can rebuild the orbit angles; apply presentation afterwards.
  const view=authored??{alpha:Math.PI/4,beta:Math.PI/3};
  camera.alpha=view.alpha;
  camera.beta=view.beta;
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
