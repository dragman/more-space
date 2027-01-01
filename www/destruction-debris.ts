import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { SolidParticleSystem } from "@babylonjs/core/Particles/solidParticleSystem";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { WorldCombatEffects } from "./world-combat-effects";

export class DestructionDebris {
    private allocated=0;
    constructor(private scene:Scene,private world:WorldCombatEffects){}
    spawn(event:ReturnType<WorldCombatEffects["destructions"]>[number],now:number){
        const {hull,age}=event;
        const duration=2400;
        if(age>=duration)return;
        const size=Math.max(.35,hull.dimensions.length()*.5);
        const count=Math.min(256-this.allocated,48,Math.max(8,Math.ceil(size*8)));
        if(count<=0)return;
        const sps=new SolidParticleSystem("destruction-debris",this.scene,{updatable:true});
        const shape=MeshBuilder.CreatePolyhedron("debris-shape",{type:0,size:1},this.scene);
        sps.addShape(shape,count);shape.dispose();
        const mesh=sps.buildMesh();mesh.isPickable=false;mesh.alwaysSelectAsActiveMesh=true;
        const material=new StandardMaterial("debris-material",this.scene);
        material.disableLighting=true;material.emissiveColor=Color3.White();material.diffuseColor=Color3.White();
        mesh.material=material;mesh.hasVertexAlpha=true;
        const fragments=Array.from({length:count},(_,i)=>{
            const angle=i*2.399963,y=2*(i+.5)/count-1,r=Math.sqrt(1-y*y);
            const direction=new Vector3(Math.cos(angle)*r,y,Math.sin(angle)*r);
            const scale=size*(.035+.045*((i*13)%17)/16);
            return {offset:direction.multiply(hull.dimensions).scale(.35),velocity:direction.scale(size*(.5+((i*7)%11)/10)),scale,spin:new Vector3(.7+i%3,1+i%5,.4+i%7)};
        });
        const start=now-age;
        let elapsed=0;
        sps.updateParticle=p=>{
            const f=fragments[p.idx],t=elapsed/duration,seconds=elapsed/1000;
            p.position.copyFrom(hull.centre).addInPlace(f.offset).addInPlace(f.velocity.scale(seconds));
            p.rotation.copyFrom(f.spin.scale(seconds));
            p.scaling.set(f.scale,f.scale*.55,f.scale*.8);
            p.color=new Color4(1,Math.max(.06,1-t*1.8),Math.max(.015,1-t*3),Math.max(0,1-t));
            return p;
        };
        this.allocated+=count;
        const update=(time:number)=>{
            elapsed=Math.max(0,time-start);
            if(elapsed>=duration)return false;
            sps.setParticles();return true;
        };
        update(now);
        this.world.add({update,dispose:()=>{sps.dispose();material.dispose();this.allocated-=count;}});
    }
}
