import { Vector3 } from "@babylonjs/core";
import type { CombatPlan, CombatShot } from "./combat-playback";

export type CombatAnchors={a?:Vector3;b?:Vector3};
export type WorldShot={shot:CombatShot;anchors:CombatAnchors;elapsed:number;progress:number;afterImpact:number};
type Effect={update(now:number):boolean;dispose():void};

// Owns presentation resources independently of the authoritative playback clock.
export class WorldCombatEffects {
    private effects=new Set<Effect>();
    private anchors=new Map<CombatShot,CombatAnchors>();
    private plan?:CombatPlan;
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
                b:shot.to?current.b?.clone():undefined
            };
            this.anchors.set(shot,anchors);
            frames.push({shot,anchors,elapsed,progress:Math.min(1,(elapsed-shot.start)/Math.max(1,shot.impact-shot.start)),afterImpact:elapsed-shot.impact});
        }
        return frames;
    }
    clear(){
        for(const effect of this.effects)effect.dispose();
        this.effects.clear();this.anchors.clear();this.plan=undefined;
    }
    dispose(){this.clear();}
}
