import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { CombatPlan, CombatShot } from "./combat-playback";

export type HullVisual={centre:Vector3;dimensions:Vector3;rotation:Vector3};
export type CombatAnchors={a?:Vector3;b?:Vector3;hull?:HullVisual};
export type WorldShot={shot:CombatShot;anchors:CombatAnchors;elapsed:number;progress:number;afterImpact:number};
type Effect={update(now:number):boolean;dispose():void};

// Owns presentation resources independently of the authoritative playback clock.
export class WorldCombatEffects {
    private effects=new Set<Effect>();
    private anchors=new Map<CombatShot,CombatAnchors>();
    private plan?:CombatPlan;
    private destroyed=new WeakSet<CombatShot>();
    private static readonly limit=128;
    add(effect:Effect){
        if(this.effects.size>=WorldCombatEffects.limit){effect.dispose();return false;}
        this.effects.add(effect);return true;
    }
    update(now:number){
        for(const effect of this.effects)if(!effect.update(now)){
            effect.dispose();this.effects.delete(effect);
        }
    }
    frame(plan:CombatPlan,elapsed:number,resolve:(shot:CombatShot)=>CombatAnchors):WorldShot[]{
        if(this.plan!==plan){this.anchors.clear();this.plan=plan;}
        const frames:WorldShot[]=[];
        for(const shot of plan.shots){
            if(elapsed<shot.start||elapsed>shot.impact+1200)continue;
            const previous=this.anchors.get(shot);
            const current=elapsed<=shot.impact||!previous?resolve(shot):previous;
            const anchors={
                a:shot.from?current.a?.clone():undefined,
                b:shot.to?(current.b??previous?.b)?.clone():undefined,
                hull:shot.to&&shot.destroyed?(current.hull??previous?.hull):undefined
            };
            this.anchors.set(shot,anchors);
            frames.push({shot,anchors,elapsed,progress:Math.min(1,(elapsed-shot.start)/Math.max(1,shot.impact-shot.start)),afterImpact:elapsed-shot.impact});
        }
        return frames;
    }
    destructions(frames:WorldShot[],fallback?:(shot:CombatShot)=>HullVisual|undefined):{shot:CombatShot;hull:HullVisual;age:number}[]{
        const result:{shot:CombatShot;hull:HullVisual;age:number}[]=[];
        for(const {shot,anchors,afterImpact} of frames){
            if(!shot.destroyed||!shot.hit||!shot.to||afterImpact<0||this.destroyed.has(shot) )continue;
            const hull=anchors.hull??fallback?.(shot);
            if(!hull)continue;
            this.destroyed.add(shot);
            result.push({shot,hull,age:afterImpact});
        }
        return result;
    }
    clear(){
        for(const effect of this.effects)effect.dispose();
        this.effects.clear();this.anchors.clear();this.plan=undefined;this.destroyed=new WeakSet();
    }
    dispose(){this.clear();}
}
