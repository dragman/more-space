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

 // Offline verification: sample the actual weapon vertices and recoil poses
 // against hull triangles. A surface contact is permitted; penetration is not.
 // This is a sampled check, not a continuous swept-volume proof.
 import {Ray} from "@babylonjs/core";
 export function assertWeaponClearance(traverse,weaponMeshes,hullMeshes,recoil,travel=0){
  const initial=traverse.rotation.y;
  const recoilInitial=recoil?.position.x??0;
  const limit=traverse.metadata.weaponTraverse;
  const epsilon=1e-4;
  const hull=hullMeshes.map(mesh=>{
   mesh.computeWorldMatrix(true);
   return {mesh,bounds:mesh.getBoundingInfo().boundingBox};
  });
  const direction=new Vector3(1,.371,.193).normalize();
  try{
   const steps=Math.max(1,Math.ceil(2*limit/(Math.PI/36)));
   for(let i=0;i<=steps;i++){
    traverse.rotation.y=-limit+2*limit*i/steps;
    for(const kick of recoil?[0,travel/2,travel]:[0]){
     if(recoil)recoil.position.x=recoilInitial-kick;
     for(const mesh of weaponMeshes){
      const vertices=mesh.getVerticesData("position");
      if(!vertices)continue;
      const matrix=mesh.computeWorldMatrix(true);
      for(let j=0;j<vertices.length;j+=3){
       const point=Vector3.TransformCoordinates(Vector3.FromArray(vertices,j),matrix);
       for(const {mesh:body,bounds} of hull){
        if(point.x<=bounds.minimumWorld.x+epsilon||point.x>=bounds.maximumWorld.x-epsilon||
           point.y<=bounds.minimumWorld.y+epsilon||point.y>=bounds.maximumWorld.y-epsilon||
           point.z<=bounds.minimumWorld.z+epsilon||point.z>=bounds.maximumWorld.z-epsilon)continue;
        // Opposite rays must both encounter an outward-facing exit before
        // entering another surface. This avoids counting an open mesh as solid.
        const a=new Ray(point,direction).intersectsMesh(body,false);
        const b=new Ray(point,direction.negate()).intersectsMesh(body,false);
        if(!a.hit||!b.hit||a.distance<=epsilon||b.distance<=epsilon)continue;
        const an=a.getNormal(true,false),bn=b.getNormal(true,false);
        if(an&&bn&&Vector3.Dot(an,direction)>0&&Vector3.Dot(bn,direction)<0)
         throw new Error("Weapon clearance: "+traverse.metadata.hardpointId+" intersects "+body.name+" at "+(traverse.rotation.y*180/Math.PI).toFixed(1)+" degrees");
       }
      }
     }
    }
   }
  }finally{
   traverse.rotation.y=initial;
   if(recoil)recoil.position.x=recoilInitial;
  }
 }
