import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { WorldShot } from "./world-combat-effects";

// Leave room for the two global lights in the default four-light material budget.
export class CombatLighting {
    private lights:PointLight[];
    private pulse=new Color3(.12,.65,1);
    private railgun=new Color3(.8,.65,1);
    constructor(scene:Scene,limit:number){
        this.lights=Array.from({length:limit},(_,i)=>{
            const light=new PointLight("combat-light-"+i,Vector3.Zero(),scene);
            light.range=5;
            light.setEnabled(false);
            return light;
        });
    }
    frame(frames:readonly WorldShot[],camera:Vector3,ships:Iterable<TransformNode>){
        const candidates=frames.flatMap(f=>{
            const position=f.anchors.a;
            if(!position)return [];
            const railgun=f.shot.weapon==="railgun";
            // Match the existing flash envelopes, including railgun playback at impact.
            const fade=railgun?1-f.afterImpact/220:1-f.progress/.35;
            if((railgun?f.afterImpact<0:f.afterImpact>=0)||fade<=0)return [];
            const intensity=6+(railgun?24:16)*fade*fade;
            return [{position,intensity,range:5,colour:railgun?this.railgun:this.pulse,
                score:intensity/(1+Vector3.DistanceSquared(camera,position))}];
        }).sort((a,b)=>b.score-a.score);
        // Fill unused flash slots with steady lights on visible, fitted weapons.
        // Use the same pool during planning, movement and combat.
        if(candidates.length<this.lights.length){
            const idle:typeof candidates=[];
            for(const root of ships){
                if(!root.isEnabled())continue;
                for(const muzzle of root.getChildTransformNodes(false)){
                    const kind=muzzle.metadata?.idleMuzzleKind;
                    if((kind!=="pulse"&&kind!=="railgun")||!muzzle.isEnabled())continue;
                    muzzle.computeWorldMatrix(true);
                    const position=muzzle.getAbsolutePosition().clone();
                    if(candidates.some(c=>Vector3.DistanceSquared(c.position,position)<.01))continue;
                    idle.push({position,intensity:6,range:2.5,colour:kind==="railgun"?this.railgun:this.pulse,
                        score:1/(1+Vector3.DistanceSquared(camera,position))});
                }
            }
            idle.sort((a,b)=>b.score-a.score);
            candidates.push(...idle.slice(0,this.lights.length-candidates.length));
        }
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
    dispose(){for(const light of this.lights)light.dispose();}
}
