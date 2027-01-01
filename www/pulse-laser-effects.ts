import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { WorldShot } from "./world-combat-effects";

type Visual={bolt:Mesh;halo:Mesh;flash:Mesh;impact:Mesh;sparks:Mesh[]};
export class PulseLaserEffects {
    private visuals=new Map<WorldShot["shot"],Visual>();
    private core:StandardMaterial;
    private glow:StandardMaterial;
    constructor(private scene:Scene){
        const material=(name:string,colour:Color3,alpha:number)=>{
            const m=new StandardMaterial(name,scene);m.disableLighting=true;m.emissiveColor=colour;m.diffuseColor=Color3.Black();m.alpha=alpha;return m;
        };
        this.core=material("pulse-core",new Color3(.8,1,1),1);
        this.glow=material("pulse-glow",new Color3(.08,.65,1),.45);
    }
    private sphere(name:string,material:StandardMaterial){
        const m=MeshBuilder.CreateSphere(name,{diameter:1,segments:8},this.scene);
        m.material=material;m.isPickable=false;m.setEnabled(false);return m;
    }
    private remove(v:Visual){for(const m of [v.bolt,v.halo,v.flash,v.impact,...v.sparks])m.dispose();}
    frame(frames:WorldShot[]){
        const active=new Set<WorldShot["shot"]>();
        for(const f of frames){
            const {shot,anchors,progress,afterImpact}=f;
            if(shot.weapon!=="pulse_laser"||afterImpact>300||(!anchors.a&&!anchors.b))continue;
            if(active.size>=32)break;
            active.add(shot);
            let v=this.visuals.get(shot);
            if(!v){
                v={bolt:this.sphere("pulse-bolt",this.core),halo:this.sphere("pulse-halo",this.glow),flash:this.sphere("pulse-flash",this.core),impact:this.sphere("pulse-impact",this.glow),sparks:Array.from({length:5},()=>this.sphere("pulse-spark",this.core))};
                this.visuals.set(shot,v);
            }
            for(const m of [v.bolt,v.halo,v.flash,v.impact,...v.sparks])m.setEnabled(false);
            const {a,b}=anchors;
            if(a&&afterImpact<0){
                if(progress<.35){v.flash.position.copyFrom(a);v.flash.scaling.setAll(.25*(1-progress/.35));v.flash.setEnabled(true);}
                if(b){
                    const end=b.clone();
                    if(!shot.hit){const side=Vector3.Cross(b.subtract(a),Vector3.Up()).normalize();end.addInPlace(side.scale(.65));}
                    const direction=end.subtract(a),length=direction.length();
                    if(length>.001){
                        const head=Vector3.Lerp(a,end,progress),tail=Vector3.Lerp(a,end,Math.max(0,progress-.28)),span=Vector3.Distance(head,tail);
                        for(const [mesh,width] of [[v.bolt,.065],[v.halo,.16]] as const){
                            mesh.position.copyFrom(Vector3.Center(head,tail));mesh.rotationQuaternion=Quaternion.Identity();Quaternion.FromUnitVectorsToRef(Vector3.Up(),direction.normalize(),mesh.rotationQuaternion);
                            mesh.scaling.set(width,Math.max(.04,span),width);mesh.setEnabled(true);
                        }
                    }
                }
            }
            if(b&&shot.hit&&!shot.destroyed&&afterImpact>=0){
                const t=afterImpact/300;
                v.impact.position.copyFrom(b);v.impact.scaling.setAll(.15+.45*t);v.impact.setEnabled(true);
                v.sparks.forEach((m,i)=>{const angle=i*2.399963;m.position.copyFrom(b).addInPlaceFromFloats(Math.cos(angle)*t*.7,Math.sin(angle*2)*t*.4,Math.sin(angle)*t*.7);m.scaling.setAll(.07*(1-t));m.setEnabled(true);});
            }
        }
        for(const [shot,v] of this.visuals)if(!active.has(shot)){this.remove(v);this.visuals.delete(shot);}
    }
    dispose(){this.frame([]);this.core.dispose();this.glow.dispose();}
}
