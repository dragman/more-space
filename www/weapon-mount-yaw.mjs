import {Vector3,Quaternion} from "@babylonjs/core";
// Called before the visual is attached to the ship's tactical pose.
export function weaponMountYaw(parent,yawDegrees,forwardYaw){
 const yaw=yawDegrees*Math.PI/180;
 const direction=new Vector3(Math.sin(yaw),0,Math.cos(yaw));
 const local=Vector3.TransformNormal(direction,parent.computeWorldMatrix(true).clone().invert());
 return Math.atan2(local.x,local.z)-forwardYaw;
}

// The authored scout pulse attaches on its -X face and fires along -Z.
// Rotate that attachment normal (+X) onto the destination surface normal.
export function pulseSurfaceRotation(parent,yawDegrees,normal){
 const yaw=yawDegrees*Math.PI/180;
 const x=Vector3.FromArray(normal).normalize();
 const direction=Vector3.TransformNormal(new Vector3(Math.sin(yaw),0,Math.cos(yaw)),parent.computeWorldMatrix(true).clone().invert());
 const z=direction.subtract(x.scale(Vector3.Dot(direction,x))).normalize().negate();
 const y=Vector3.Cross(z,x).normalize();
 return Quaternion.RotationQuaternionFromAxis(x,y,z);
}

 // A weapon's local normal and forward define its asset frame. All traverse
 // nodes use +Y normal and +Z forward, independent of asset geometry.
 import {TransformNode} from "@babylonjs/core";
 export function weaponFrame(normal,forward){
  const y=Vector3.FromArray(normal).normalize();
  const f=Vector3.FromArray(forward);
  const z=f.subtract(y.scale(Vector3.Dot(f,y))).normalize();
  if(y.lengthSquared()<.99||z.lengthSquared()<.99)throw new Error("Invalid weapon mounting frame");
  return Quaternion.RotationQuaternionFromAxis(Vector3.Cross(y,z).normalize(),y,z);
 }
 export function mountWeapon(parent,mesh,position,normal,yawDegrees,spec,hardpoint){
  const surface=new TransformNode(mesh.name+"-surface",mesh.getScene());
  surface.parent=parent;
  surface.position.copyFrom(position);
  const yaw=yawDegrees*Math.PI/180;
  const direction=Vector3.TransformNormal(new Vector3(Math.sin(yaw),0,Math.cos(yaw)),parent.computeWorldMatrix(true).clone().invert());
  const n=Vector3.FromArray(normal).normalize();
  let tangent=direction.subtract(n.scale(Vector3.Dot(direction,n)));
  if(tangent.lengthSquared()<1e-8)tangent=Vector3.FromArray(spec.fallbackForward);
  surface.rotationQuaternion=weaponFrame(normal,tangent.asArray());
  const traverse=new TransformNode(mesh.name+"-traverse",mesh.getScene());
  traverse.parent=surface;
  traverse.metadata={hardpointId:hardpoint,weaponNeutralYaw:0,weaponForwardYaw:0,weaponTraverse:spec.traverse};
  mesh.parent=traverse;
  mesh.rotation.setAll(0);
  mesh.rotationQuaternion=weaponFrame(spec.normal,spec.forward).conjugate();
  mesh.scaling.setAll(spec.scale);
  mesh.position.copyFrom(Vector3.FromArray(spec.socket).scale(spec.scale).rotateByQuaternionToRef(mesh.rotationQuaternion,new Vector3()).negate());
  return traverse;
 }

 // Offline clearance: proper segment/triangle crossings in both directions.
 // Ignore coplanar contact and endpoint touches; use actual mesh triangles,
 // never bounding-box overlap or an ambiguous inside test as a failure.
 const clearanceEpsilon=1e-5;
 function triangles(mesh){
  const vertices=mesh.getVerticesData("position"),indices=mesh.getIndices();
  if(!vertices||!indices)return [];
  const matrix=mesh.computeWorldMatrix(true);
  const points=[];
  for(let i=0;i<vertices.length;i+=3)points.push(Vector3.TransformCoordinates(Vector3.FromArray(vertices,i),matrix));
  const result=[];
  for(let i=0;i<indices.length;i+=3){
   const p=[points[indices[i]],points[indices[i+1]],points[indices[i+2]]];
   result.push({p,min:Vector3.Minimize(Vector3.Minimize(p[0],p[1]),p[2]),max:Vector3.Maximize(Vector3.Maximize(p[0],p[1]),p[2])});
  }
  return result;
 }
 function overlaps(a,b){
  const e=clearanceEpsilon;
  return a.min.x<=b.max.x+e&&a.max.x>=b.min.x-e&&a.min.y<=b.max.y+e&&a.max.y>=b.min.y-e&&a.min.z<=b.max.z+e&&a.max.z>=b.min.z-e;
 }
 function tree(items){
  const min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);
  for(const t of items){min.minimizeInPlace(t.min);max.maximizeInPlace(t.max);}
  if(items.length<=12)return {min,max,items};
  const size=max.subtract(min),axis=size.x>=size.y&&size.x>=size.z?"x":size.y>=size.z?"y":"z";
  items.sort((a,b)=>a.min[axis]+a.max[axis]-b.min[axis]-b.max[axis]);
  const mid=items.length>>1;
  return {min,max,left:tree(items.slice(0,mid)),right:tree(items.slice(mid))};
 }
 function crosses(a,b,t){
  const [v0,v1,v2]=t.p, d=b.subtract(a),e1=v1.subtract(v0),e2=v2.subtract(v0);
  const h=Vector3.Cross(d,e2),det=Vector3.Dot(e1,h);
  if(Math.abs(det)<1e-12)return false;
  const s=a.subtract(v0),u=Vector3.Dot(s,h)/det;
  const q=Vector3.Cross(s,e1),v=Vector3.Dot(d,q)/det,k=Vector3.Dot(e2,q)/det;
  const e=clearanceEpsilon;
  return u>e&&v>e&&u+v<1-e&&k>e&&k<1-e;
 }
 function intersects(a,b){
  if(!overlaps(a,b))return false;
  for(let i=0;i<3;i++)if(crosses(a.p[i],a.p[(i+1)%3],b)||crosses(b.p[i],b.p[(i+1)%3],a))return true;
  return false;
 }
 function hits(t,node){
  if(!overlaps(t,node))return false;
  return node.items?node.items.some(b=>intersects(t,b)):hits(t,node.left)||hits(t,node.right);
 }
 export function assertWeaponClearance(traverse,weaponMeshes,hullMeshes,recoil,travel=0){
  const initial=traverse.rotation.y,recoilInitial=recoil?.position.x??0;
  const limit=traverse.metadata.weaponTraverse;
  const hull=hullMeshes.map(mesh=>({name:mesh.name,tree:tree(triangles(mesh))}));
  try{
   const steps=Math.max(1,Math.ceil(2*limit/(Math.PI/36)));
   for(let i=0;i<=steps;i++){
    traverse.rotation.y=-limit+2*limit*i/steps;
    for(const kick of recoil?[0,travel/2,travel]:[0]){
     if(recoil)recoil.position.x=recoilInitial-kick;
     for(const mesh of weaponMeshes)for(const t of triangles(mesh))for(const body of hull)
      if(hits(t,body.tree))throw new Error("Weapon clearance: "+traverse.metadata.hardpointId+" intersects "+body.name+" at "+(traverse.rotation.y*180/Math.PI).toFixed(1)+" degrees");
    }
   }
  }finally{
   traverse.rotation.y=initial;
   if(recoil)recoil.position.x=recoilInitial;
  }
 }
