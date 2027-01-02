import { Color4 } from "@babylonjs/core/Maths/math.color";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

type Exhaust = { system:ParticleSystem; origin:Vector3 };
const MAX_EMITTERS=32;
export class PropulsionParticles {
    private texture:RawTexture;
    private exhausts=new Map<TransformNode,Exhaust>();
    private previous=new WeakMap<TransformNode,Vector3>();
    constructor(private scene:Scene){
        const size=32,data=new Uint8Array(size*size*4);
        for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const i=(y*size+x)*4,r=Math.hypot((x+.5)/size*2-1,(y+.5)/size*2-1);
            data[i]=data[i+1]=data[i+2]=255;
            data[i+3]=Math.round(255*Math.max(0,1-r));
        }
        this.texture=RawTexture.CreateRGBATexture(data,size,size,scene,false,false);
    }
    diagnostic={frames:0,movingFrames:0,gatedFrames:0,maxRate:0,maxLive:0,maxSockets:0,ready:false,textureReady:false,maxDt:0,maxDistance:0};
    update(ships:Iterable<{root:TransformNode;friendly:boolean;moving:boolean}>,dt:number,enabled:boolean,observe=false){
        if(observe){this.diagnostic.frames++;this.diagnostic.maxDt=Math.max(this.diagnostic.maxDt,dt);}
        const active=new Set<TransformNode>();
        for(const {root,friendly,moving} of ships){
            const position=root.position.clone(),previous=this.previous.get(root);
            this.previous.set(root,position);
            if(!enabled||!root.isEnabled())continue;
            const distance=previous?Vector3.Distance(position,previous):0;
            const speed=moving&&dt>0?distance/dt:0;
            if(observe&&distance>0){this.diagnostic.movingFrames++;this.diagnostic.maxDistance=Math.max(this.diagnostic.maxDistance,distance);if(!moving)this.diagnostic.gatedFrames++;}
            for(const anchor of root.getChildTransformNodes(false).filter(n=>n.metadata?.engineExhaust&&n.isEnabled())){
                if(active.size>=MAX_EMITTERS)break;
                active.add(anchor);
                let exhaust=this.exhausts.get(anchor);
                if(!exhaust){
                    const system=new ParticleSystem("propulsion",96,this.scene);
                    const origin=anchor.getAbsolutePosition().clone();
                    system.emitter=origin;
                    system.particleTexture=this.texture;
                    system.isLocal=false;
                    system.addColorGradient(0,new Color4(1,1,1,1));
                    system.addColorGradient(.18,friendly?new Color4(.45,.9,1,1):new Color4(1,.65,.3,1));
                    system.addColorGradient(.55,friendly?new Color4(.12,.5,1,.65):new Color4(1,.15,.06,.65));
                    system.addColorGradient(1,new Color4(0,0,0,0));
                    system.addSizeGradient(0,.12);
                    system.addSizeGradient(.35,.26);
                    system.addSizeGradient(1,.48);
                    system.minLifeTime=.35;system.maxLifeTime=.65;
                    system.minEmitPower=.5;system.maxEmitPower=1.6;
                    system.blendMode=ParticleSystem.BLENDMODE_ADD;
                    system.emitRate=0;system.start();
                    exhaust={system,origin};
                    this.exhausts.set(anchor,exhaust);
                }
                const {system,origin}=exhaust;
                anchor.computeWorldMatrix(true);
                origin.copyFrom(anchor.getAbsolutePosition());
                const aft=Vector3.TransformNormal(new Vector3(0,0,-1),root.computeWorldMatrix(true)).normalize();
                system.direction1.copyFrom(aft).addInPlaceFromFloats(-.055,-.055,-.055);
                system.direction2.copyFrom(aft).addInPlaceFromFloats(.055,.055,.055);
                system.emitRate=moving?Math.min(180,60+speed*12):0;
                if(observe){const d=this.diagnostic;d.maxRate=Math.max(d.maxRate,system.emitRate);d.maxLive=Math.max(d.maxLive,system.getActiveCount());d.ready ||= system.isReady();d.textureReady ||= this.texture.isReady();}
            }
        }
        if(observe)this.diagnostic.maxSockets=Math.max(this.diagnostic.maxSockets,active.size);
        for(const [anchor,{system}] of this.exhausts)if(!active.has(anchor)){
            system.dispose(false);this.exhausts.delete(anchor);
        }
    }
    dispose(){
        for(const {system} of this.exhausts.values())system.dispose(false);
        this.exhausts.clear();this.texture.dispose();
    }
}
