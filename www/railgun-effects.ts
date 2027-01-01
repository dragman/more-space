import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { WorldShot, WorldCombatEffects } from "./world-combat-effects";

export class RailgunEffects {
    private seen=new WeakSet<WorldShot["shot"]>();
    constructor(private scene:Scene,private world:WorldCombatEffects){}
    frame(frames:WorldShot[],now:number){
        for(const {shot,anchors,afterImpact} of frames){
            if(shot.weapon!=="railgun"||afterImpact<0||afterImpact>=1200||this.seen.has(shot))continue;
            this.seen.add(shot);
            const {a,b}=anchors;
            if(!a&&!b)continue;
            const meshes:ReturnType<typeof MeshBuilder.CreateSphere>[]=[];
            const materials:StandardMaterial[]=[];
            const make=(name:string,colour:Color3,alpha:number)=>{
                const m=new StandardMaterial(name,this.scene);
                m.disableLighting=true;m.emissiveColor=colour;m.diffuseColor=Color3.Black();m.alpha=alpha;
                const mesh=MeshBuilder.CreateSphere(name,{diameter:1,segments:8},this.scene);
                mesh.material=m;mesh.isPickable=false;meshes.push(mesh);materials.push(m);return mesh;
            };
            const core=new Color3(1,.94,1),violet=new Color3(.48,.22,1);
            const end=b?.clone();
            if(a&&end&&!shot.hit)end.addInPlace(Vector3.Cross(end.subtract(a),Vector3.Up()).normalize().scale(.9));
            const beams=a&&end&&Vector3.Distance(a,end)>.001?[make("railgun-core",core,1),make("railgun-ionisation",violet,.45)]:[];
            if(a&&end)for(const [i,m] of beams.entries()){
                m.position.copyFrom(Vector3.Center(a,end));m.rotationQuaternion=Quaternion.Identity();
                Quaternion.FromUnitVectorsToRef(Vector3.Up(),end.subtract(a).normalize(),m.rotationQuaternion);
                m.scaling.set(i?.25:.065,Vector3.Distance(a,end),i?.25:.065);
            }
            const flash=a?make("railgun-muzzle",core,1):undefined;
            if(flash&&a)flash.position.copyFrom(a);
            const impact=b&&shot.hit?make("railgun-impact",violet,.8):undefined;
            if(impact&&b)impact.position.copyFrom(b);
            const start=now-afterImpact;
            const update=(time:number)=>{
                const age=Math.max(0,time-start);
                if(age>=1200)return false;
                for(const [i,m] of beams.entries()){
                    const fade=Math.max(0,1-age/(i?900:140));
                    (m.material as StandardMaterial).alpha=fade*(i?.45:1);
                    m.setEnabled(fade>0);
                }
                if(flash){const fade=Math.max(0,1-age/220);flash.scaling.setAll(.65*fade);(flash.material as StandardMaterial).alpha=fade;flash.setEnabled(fade>0);}
                if(impact){const fade=1-age/1200;impact.scaling.setAll(.35+age/1200*1.5);(impact.material as StandardMaterial).alpha=.8*fade*fade;}
                return true;
            };
            update(now);
            this.world.add({update,dispose(){for(const m of meshes)m.dispose();for(const m of materials)m.dispose();}});
        }
    }
}
