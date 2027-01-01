import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { tunnelCentre } from "./title-tunnel";

export function createTitleFlight(scene:Scene,camera:FreeCamera,title:Mesh,animate:boolean,extend:(z:number)=>void){
    let z=0;
    const speedAt=(z:number)=>Vector3.Distance(tunnelCentre(z-.01),tunnelCentre(z+.01))/.02;
    const look=new Vector3(0,0,4);
    function update(dt:number,reset:boolean){
        extend(z);
        const centre=tunnelCentre(z),ahead=tunnelCentre(z+2),behind=tunnelCentre(z-2);
        const forward=ahead.subtract(behind).normalize();
        const right=Vector3.Cross(Vector3.Up(),forward).normalize();
        const up=Vector3.Cross(forward,right).normalize();
        title.position.copyFrom(centre.add(up.scale(.35)));
        title.rotation.y=Math.atan2(forward.x,forward.z);
        title.rotation.x=-Math.asin(forward.y);
        title.rotation.z=-Vector3.Dot(tunnelCentre(z+2).add(tunnelCentre(z-2)).subtract(centre.scale(2)),right)*.22;
        const desired=centre.subtract(forward.scale(2.8));
        const target=centre.add(forward.scale(.8));
        const blend=reset?1:1-Math.exp(-dt*7);
        camera.position.copyFrom(Vector3.Lerp(camera.position,desired,blend));
        look.copyFrom(Vector3.Lerp(look,target,blend));
        camera.setTarget(look);
    }
    update(0,true);
    scene.onBeforeRenderObservable.add(()=>{
        if(!animate)return;
        const dt=Math.min(scene.getEngine().getDeltaTime(),50)/1000;
        const midpoint=z+dt*4.5/speedAt(z);
        z+=dt*9/speedAt(midpoint);
        update(dt,false);
    });
}
