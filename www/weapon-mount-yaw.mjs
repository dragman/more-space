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
