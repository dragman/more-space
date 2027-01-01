import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";
import type { Scene } from "@babylonjs/core/scene";
import type { WorldShot } from "./world-combat-effects";

// The cluster occupies one material light slot; legacy mode leaves two slots for the global lights.
export class CombatLighting {
    private lights:PointLight[];
    private cluster?:ClusteredLightContainer;
    get mode(){return this.cluster?"clustered":"legacy";}
    get budget(){return this.lights.length;}
    get activeCount(){return this.lights.filter(light=>light.isEnabled()).length;}
    private pulse=new Color3(.12,.65,1);
    private railgun=new Color3(.8,.65,1);
    constructor(scene:Scene,legacyLimit:number,preferClustered:boolean){
        const first=new PointLight("combat-light-0",Vector3.Zero(),scene);
        const clustered=preferClustered&&ClusteredLightContainer.IsLightSupported(first);
        this.lights=Array.from({length:clustered?16:legacyLimit},(_,i)=>{
            const light=i===0?first:new PointLight("combat-light-"+i,Vector3.Zero(),scene,clustered);
            light.range=5;
            return light;
        });
        if(clustered)this.cluster=new ClusteredLightContainer("combat-light-cluster",this.lights,scene);
        this.clear();
    }
    frame(frames:readonly WorldShot[],camera:Vector3){
        const candidates=frames.flatMap(f=>{
            const position=f.anchors.a;
            if(!position)return [];
            const railgun=f.shot.weapon==="railgun";
            // Match the existing flash envelopes, including railgun playback at impact.
            const fade=railgun?1-f.afterImpact/220:1-f.progress/.35;
            if((railgun?f.afterImpact<0:f.afterImpact>=0)||fade<=0)return [];
            const intensity=(railgun?30:22)*fade*fade;
            return [{position,intensity,range:5,colour:railgun?this.railgun:this.pulse,
                score:intensity/(1+Vector3.DistanceSquared(camera,position))}];
        }).sort((a,b)=>b.score-a.score);
        this.lights.forEach((light,i)=>{
            const candidate=candidates[i];
            if(!candidate){light.setEnabled(false);return;}
            // Lift the source above the barrel so it reaches the upper hull surfaces.
            light.position.copyFrom(candidate.position);
            light.position.y+=.25;
            light.range=candidate.range;
            light.diffuse.copyFrom(candidate.colour);
            light.specular.copyFrom(candidate.colour);
            light.intensity=candidate.intensity;
            light.setEnabled(true);
        });
    }
    clear(){for(const light of this.lights)light.setEnabled(false);}
    dispose(){if(this.cluster)this.cluster.dispose();else for(const light of this.lights)light.dispose();}
}
