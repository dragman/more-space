import { rareEquipmentColor, equipmentPresentation } from "../rarity-paint";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Material } from "@babylonjs/core/Materials/material";
import { chamferedBox, hollowTube } from "./geometry";
import type { ModuleKind } from "../../bindings/ModuleKind";
import { createSalvageMaterials } from "./materials";

export const equipmentKinds = ["improved_weapon","reinforced_armour","advanced_sensors","cargo_expansion","improved_propulsion"] as const satisfies readonly ModuleKind[];
export type EquipmentMaterials = ReturnType<typeof createSalvageMaterials>;

// Model units, +X forward, +Y up, +Z lateral. Origin is the mounting plane.
// Socket transforms are visual metadata, never simulation occupancy.
export function buildEquipment(scene:Scene,kind:ModuleKind,materials:EquipmentMaterials) {
 const root=new Mesh(kind,scene);root.isPickable=false;
 const {hull,frame,sealed,open}=materials;
 const rareHull=equipmentPresentation(kind).tint;
 if(rareHull)hull.albedoColor=rareEquipmentColor(hull.albedoColor);
 const part=(m:Mesh,x:number,y:number,z:number,mat:Material)=>{
  m.parent=root;m.position.set(x,y,z);m.material=mat;m.isPickable=false;return m;
 };
 const box=(n:string,w:number,h:number,d:number,x:number,y:number,z:number,m:Material)=>part(chamferedBox(n,scene,w,h,d),x,y,z,m);
 const tube=(n:string,l:number,a:number,b:number,x:number,y:number,z:number,m:Material)=>{
  const mesh=part(MeshBuilder.CreateCylinder(n,{height:l,diameterTop:a,diameterBottom:b,tessellation:32},scene),x,y,z,m);mesh.rotation.z=-Math.PI/2;return mesh;
 };
 const bore=(n:string,l:number,a:number,b:number,wall:number,x:number,y:number,z:number,m:Material)=>part(hollowTube(n,scene,l,a,b,wall),x,y,z,m);
 const socket=(name:string,x:number,y:number,z:number)=>{
  const node=new TransformNode(name,scene);node.parent=root;node.position.set(x,y,z);return node;
 };
 box("mounting-plate",.72,.08,.62,0,.04,0,frame);
 for(const x of [-.28,.28])for(const z of [-.24,.24])part(MeshBuilder.CreateCylinder("mount-fastener",{height:.045,diameter:.075,tessellation:6},scene),x,.10,z,hull);
 const mount=socket("mount",0,0,0);
 let functional:TransformNode|undefined;
 switch(kind){
 case "stock_weapon":
 case "improved_weapon":
  box("receiver",.65,.28,.42,-.16,.23,0,hull);
  for(const z of [-.24,.24]){
   box("capacitor",.38,.20,.12,-.23,.25,z,frame);
   box("charge-indicator",.16,.045,.025,-.23,.29,z*1.28,open);
   bore("barrel",.75,.105,.15,.018,.43,.25,z*.55,frame);
   bore("muzzle-collar",.12,.18,.18,.037,.79,.25,z*.55,hull);
  }
  functional=socket("muzzle",.85,.25,0);break;
 case "reinforced_armour":
  for(const z of [-.22,0,.22]){
   box("spaced-armour",.95,.12,.19,0,.16,z,frame);
   const plate=box("outer-armour",.86,.16,.19,0,.30,z,hull);plate.rotation.x=z*.65;
  }
  for(const x of [-.38,.38])box("retaining-strap",.09,.06,.66,x,.40,0,frame);
  break;
 case "advanced_sensors":
  box("electronics",.46,.22,.40,-.10,.19,0,frame);
  for(const z of [-.24,.24])box("array-support",.12,.34,.09,0,.32,z,hull);
  for(const z of [-.22,0,.22]){
   const panel=box("phased-array",.10,.40,.20,.15,.44,z,hull);panel.rotation.y=z*.7;
   box("sensor-face",.025,.30,.15,.22,.44,z,frame);
   for(const y of [.35,.44,.53])box("array-element",.028,.035,.12,.24,y,z,open);
  }
  functional=socket("sensor-origin",.26,.44,0);break;
 case "cargo_expansion":
  box("pressure-case",.86,.48,.58,0,.34,0,hull);
  for(const x of [-.35,0,.35]){
   box("top-strap",.065,.06,.65,x,.60,0,frame);
   for(const z of [-.30,.30])box("side-strap",.065,.48,.06,x,.34,z,frame);
  }
  for(const z of [-.18,.18])box("door",.06,.38,.32,.46,.34,z,frame);
  box("latch",.08,.10,.10,.51,.34,0,sealed);break;
 case "stock_engine":
 case "improved_propulsion":
  tube("drive-core",.66,.42,.42,.04,.33,0,hull);
  for(const x of [-.20,.20])tube("retaining-ring",.09,.48,.48,x,.33,0,frame);
  for(const z of [-.25,.25])tube("feed-line",.52,.075,.075,.03,.33,z,frame);
  bore("nozzle",.28,.28,.52,.035,-.42,.33,0,frame);
  bore("nozzle-rim",.07,.53,.53,.045,-.58,.33,0,hull);
  tube("recessed-throat",.025,.21,.21,-.30,.33,0,open);
  functional=socket("exhaust",-.64,.33,0);break;
 default: {const exhaustive:never=kind;throw new Error("Unknown equipment "+exhaustive);}
 }
 return {root,mount,functional};
}

export function createEquipmentPreview(scene:Scene,kind:ModuleKind){
 const materials=createSalvageMaterials(scene);
 // Equipment finishes use uniform roughness to avoid noisy small-scale detail.
 for(const surface of [materials.hull,materials.frame])surface.metallicTexture=null;
 return buildEquipment(scene,kind,materials).root;
}
