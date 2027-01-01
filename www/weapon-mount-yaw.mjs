import { Vector3, Quaternion } from "@babylonjs/core/Maths/math.vector.js";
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
 import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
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


// Manifest positions without a component parent are in the imported chassis
// frame, not the corrected visual root (which omits glTF handedness).
export function authoredMountParent(meshes,prefix,point,visual){
 if(point.parent_component)return meshes.find(m=>m.name===prefix+point.parent_component);
 if(point.stock_component)return meshes.find(m=>m.name===prefix+point.stock_component)?.parent;
 return visual;
}
