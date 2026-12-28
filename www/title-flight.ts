import { FreeCamera, Mesh, Scene, Vector3 } from "@babylonjs/core";
import { tunnelCentre } from "./title-tunnel";

export function createTitleFlight(scene:Scene,camera:FreeCamera,title:Mesh,animate:boolean){
    // Precompute distance along the finite test corridor.
    const samples=[{z:0,distance:0}];
    for(let i=1;i<=320;i++){
        const previous=samples[i-1],z=i*.25;
        samples.push({z,distance:previous.distance+Vector3.Distance(tunnelCentre(previous.z),tunnelCentre(z))});
    }
    let distance=0,index=0;
    const look=new Vector3(0,0,4);
    function update(dt:number,reset:boolean){
        while(index<samples.length-2&&samples[index+1].distance<distance)index++;
        const a=samples[index],b=samples[index+1];
        const z=a.z+(b.z-a.z)*(distance-a.distance)/(b.distance-a.distance);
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
        distance+=dt*9;
        const reset=distance>=samples[samples.length-1].distance;
        if(reset){distance=0;index=0;}
        update(dt,reset);
    });
}
