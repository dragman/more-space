import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { WorldCombatEffects } from "./world-combat-effects";

export class DestructionEffects {
    constructor(private scene:Scene,private world:WorldCombatEffects){}
    spawn(event:ReturnType<WorldCombatEffects["destructions"]>[number],now:number){
        const {hull,age}=event;
        if(age>=1500)return;
        const size=Math.max(.35,hull.dimensions.length()*.5);
        const count=Math.min(7,Math.max(2,Math.ceil(size)));
        const bursts=Array.from({length:count+1},(_,i)=>{
            const material=new StandardMaterial("destruction-glow",this.scene);
            material.disableLighting=true;material.diffuseColor=Color3.Black();
            const mesh=MeshBuilder.CreateSphere("destruction-burst",{diameter:1,segments:12},this.scene);
            mesh.material=material;mesh.isPickable=false;
            const angle=i*2.399963;
            mesh.position.copyFrom(hull.centre);
            if(i)mesh.position.addInPlace(new Vector3(Math.cos(angle)*hull.dimensions.x*.35,Math.sin(angle*2)*hull.dimensions.y*.35,Math.sin(angle)*hull.dimensions.z*.35));
            return {mesh,material,delay:i?100+350*(i-1)/count:0,duration:i?1050:900};
        });
        const start=now-age;
        const update=(time:number)=>{
            const elapsed=time-start;
            if(elapsed>=1500)return false;
            for(const [i,{mesh,material,delay,duration}] of bursts.entries()){
                const t=(elapsed-delay)/duration;
                mesh.setEnabled(t>=0&&t<1);
                if(t<0||t>=1)continue;
                mesh.scaling.setAll(size*(i?.48:1.2)*(.15+Math.sqrt(t)*1.6));
                material.emissiveColor.set(1,Math.max(.12,1-t*1.6),Math.max(.02,1-t*3));
                material.alpha=(1-t)**2*(i?.8:1);
            }
            return true;
        };
        update(now);
        this.world.add({update,dispose(){for(const {mesh,material} of bursts){mesh.dispose();material.dispose();}}});
    }
}
