import {Vector3,Quaternion} from "@babylonjs/core";
// Called before the visual is attached to the ship's tactical pose.
export function weaponMountYaw(parent,yawDegrees,forwardYaw){
 const yaw=yawDegrees*Math.PI/180;
 const direction=new Vector3(Math.sin(yaw),0,Math.cos(yaw));
 const local=Vector3.TransformNormal(direction,parent.computeWorldMatrix(true).clone().invert());
 return Math.atan2(local.x,local.z)-forwardYaw;
}

 // +X barrel, +Y mounting normal; traverse remains local yaw.
export function weaponSurfaceRotation(parent,yawDegrees,normal){
 const yaw=yawDegrees*Math.PI/180;
 const up=Vector3.FromArray(normal).normalize();
 const direction=Vector3.TransformNormal(new Vector3(Math.sin(yaw),0,Math.cos(yaw)),parent.computeWorldMatrix(true).clone().invert());
 const forward=direction.subtract(up.scale(Vector3.Dot(direction,up))).normalize();
 return Quaternion.RotationQuaternionFromAxis(forward,up,Vector3.Cross(forward,up).normalize());
}
