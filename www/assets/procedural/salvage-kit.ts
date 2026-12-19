import { Mesh, MeshBuilder, Material, Scene, StandardMaterial, Color3 } from "@babylonjs/core";
import type { LootKind } from "../../bindings/LootKind";
import { buildCargoCapsule } from "./cargo-capsule";

export function buildSalvage(scene:Scene,root:Mesh,kind:LootKind,open:boolean,hull:Material,frame:Material,accent:Material):void {
 if(kind==="sealed_container"){buildCargoCapsule(scene,root,open,hull,frame,accent);return;}
 const part=(mesh:Mesh,x:number,y:number,z:number,material:Material)=>{
  mesh.parent=root;mesh.position.set(x,y,z);mesh.material=material;mesh.isPickable=false;return mesh;
 };
 const box=(name:string,w:number,h:number,d:number,x:number,y:number,z:number,m:Material)=>part(MeshBuilder.CreateBox(name,{width:w,height:h,depth:d},scene),x,y,z,m);
 const tube=(name:string,length:number,diameter:number,x:number,y:number,z:number,m:Material)=>{
  const mesh=part(MeshBuilder.CreateCylinder(name,{height:length,diameter,tessellation:8},scene),x,y,z,m);mesh.rotation.z=Math.PI/2;return mesh;
 };
 if(kind==="floating_cargo"){
  for(const x of [-.36,.36]){
   box("cargo-crate",.65,.48,.58,x,0,0,hull);
   for(const z of [-.27,.27])box("crate-rail",.70,.54,.075,x,0,z,frame);
   box("crate-latch",.13,.08,.12,x,.27,0,accent);
   const lid=box("crate-lid",.62,.06,.52,x,open?.34:.26,open?-.23:0,frame);lid.rotation.x=open?-.9:0;
  }
 }else if(kind==="military_cache"){
  box("cache-core",1.22,.54,.68,0,0,0,frame);
  for(const x of [-.57,.57])box("armoured-end",.18,.68,.83,x,0,0,hull);
  for(const z of [-.36,.36]){
   box("side-armour",.88,.40,.13,0,0,z,hull);
   box("status-strip",.38,.065,.035,0,.12,z*1.2,accent);
  }
  for(const x of [-.29,.29]){
   const door=box("cache-door",.55,.12,.68,x,open?.44:.33,0,hull);door.rotation.z=open?Math.sign(x)*.85:0;
  }
 }else{
  const keel=box("broken-keel",1.34,.24,.34,0,0,0,frame);keel.rotation.y=.13;
  for(const x of [-.45,.05,.43]){
   const plate=box("fractured-armour",.38,.10,.64,x,.16,0,hull);plate.rotation.y=x*.9;plate.rotation.z=x*.7;
  }
  for(const z of [-.38,.38]){
   const engine=tube("damaged-engine",.58,.31,-.40,-.04,z,frame);engine.rotation.y=z*.65;
   tube("exposed-coupling",.10,.22,-.73,-.04,z,accent);
  }
  box("exposed-equipment",.28,.22,.28,.30,.20,.18,open?accent:frame);
 }
}

export function createSalvagePreview(scene:Scene,kind:LootKind,open:boolean):Mesh {
 const material=(name:string,color:Color3,emissive=Color3.Black())=>{
  const m=new StandardMaterial(name,scene);m.diffuseColor=color;m.emissiveColor=emissive;return m;
 };
 const root=new Mesh(kind,scene);root.isPickable=false;
 buildSalvage(scene,root,kind,open,material("cargo-hull",new Color3(.76,.79,.81)),material("cargo-frame",new Color3(.19,.23,.27)),open?material("opened-salvage",new Color3(.24,.95,.85),new Color3(.05,.65,.53)):material("salvage",new Color3(.85,.63,.25),new Color3(.25,.13,.01)));
 return root;
}
