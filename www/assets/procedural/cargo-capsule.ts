import { Mesh, MeshBuilder, Material, Scene, StandardMaterial, Color3 } from "@babylonjs/core";

// Shared deterministic geometry; callers own the root and materials.
export function buildCargoCapsule(scene:Scene,root:Mesh,open:boolean,cargoHullMat:Material,cargoFrameMat:Material,mat:Material):void {
  const part=(m:Mesh,x:number,y:number,z:number,mat:Material)=>{m.parent=root;m.position.set(x,y,z);m.material=mat;m.isPickable=false;return m;};
  const cylinder=(name:string,length:number,diameter:number,x:number,mat:Material)=>{
   const m=part(MeshBuilder.CreateCylinder(name,{height:length,diameter,tessellation:12},scene),x,0,0,mat);m.rotation.z=Math.PI/2;return m;
  };
  cylinder("cargo-pressure-hull",1.34,.68,0,cargoHullMat);
  for(const x of [-.62,0,.62])cylinder("cargo-reinforcement",.065,.75,x,cargoFrameMat);
  for(const x of [-.76,.76]){
   cylinder("cargo-docking-collar",.19,.49,x,cargoFrameMat);
   cylinder("cargo-docking-port",.08,.32,x+Math.sign(x)*.11,mat);
  }
  for(const z of [-.32,.32]){
   part(MeshBuilder.CreateBox("cargo-longeron",{width:1.4,height:.09,depth:.09},scene),0,-.16,z,cargoFrameMat);
   const hatch=part(MeshBuilder.CreateBox("cargo-hatch",{width:.66,height:.055,depth:.30},scene),0,open?.39:.29,z*.48,open?cargoFrameMat:cargoHullMat);
   hatch.rotation.x=open?Math.sign(z)*.95:0;
   part(MeshBuilder.CreateBox("cargo-beacon",{width:.13,height:.065,depth:.07},scene),.43,.30,z*.65,mat);
  }
  if(open)part(MeshBuilder.CreateBox("cargo-open-bay",{width:.52,height:.07,depth:.30},scene),0,.32,0,cargoFrameMat);

}

export function createCargoPreview(scene:Scene,open:boolean):Mesh {
 const material=(name:string,color:Color3,emissive=Color3.Black())=>{
  const m=new StandardMaterial(name,scene);m.diffuseColor=color;m.emissiveColor=emissive;return m;
 };
 const root=new Mesh("cargo-capsule",scene);root.isPickable=false;
 buildCargoCapsule(scene,root,open,material("cargo-hull",new Color3(.76,.79,.81)),material("cargo-frame",new Color3(.19,.23,.27)),open?material("opened-salvage",new Color3(.24,.95,.85),new Color3(.05,.65,.53)):material("salvage",new Color3(.85,.63,.25),new Color3(.25,.13,.01)));
 return root;
}
