// The combat plan is a presentation of authoritative turn events, not a second
// simulation. Only positions visible at the end of movement enter the FX plan.
import type { SimEvent } from "./bindings/SimEvent";
import type { CellRef } from "./bindings/CellRef";
import type { HexHeading } from "./bindings/HexHeading";
import type { WeaponType } from "./bindings/WeaponType";

type Attack=Extract<SimEvent,{type:"attack"}>;
type Move=Extract<SimEvent,{type:"unit_moved"}>;
type Destroyed=Extract<SimEvent,{type:"unit_destroyed"}>;
type Event={type:string}|Attack|Move|Destroyed;
export type CombatUnit={id:number;team_id:number;hp:number;hp_max:number;pos:CellRef;heading:HexHeading};
export type CombatShot={
    from?:CellRef;to?:CellRef;targetId?:number;attackerId?:number;firingHardpoint?:string;weapon:WeaponType;
    hit:boolean;damage:number;start:number;impact:number;destroyed:boolean;
};
export type CombatTarget={id:number;pos:CellRef;hp:number;maxHp:number;friendly:boolean};
export type CombatPlan={shots:CombatShot[];targets:CombatTarget[];duration:number};
export const SHOT_TRAVEL_MS=220;
export const RAILGUN_TRAVEL_MS=55;
export const COMBAT_TAIL_MS=900;
export const MAX_LAUNCH_SPAN_MS=1300;
export const PULSE_CADENCE_MS=140;
export const RAILGUN_CADENCE_MS=280;
export const REDUCED_COMBAT_MS=320;
const weaponTiming={pulse_laser:{travel:SHOT_TRAVEL_MS,cadence:PULSE_CADENCE_MS},railgun:{travel:RAILGUN_TRAVEL_MS,cadence:RAILGUN_CADENCE_MS}} satisfies Record<WeaponType,{travel:number;cadence:number}>;

export function combatPositions<T extends CombatUnit>(previous:readonly T[],events:readonly Event[]):T[]{
    const moved=new Map<number,Move>();
    for(const e of events)if(e.type==="unit_moved"&&"to_heading" in e)moved.set(e.unit_id,e);
    return previous.filter(u=>u.hp>0).map(u=>{
        const step=moved.get(u.id);
        return step?{...u,pos:step.to,heading:step.to_heading}:u;
    });
}

export function buildCombatPlan(events:readonly Event[],units:readonly CombatUnit[],visible:ReadonlySet<string>):CombatPlan{
    const byId=new Map(units.map(u=>[u.id,u]));
    const shots:CombatShot[]=[],targets=new Map<number,CombatTarget>();
    let last:CombatShot|undefined;
    const nextLaunch=new Map<number,number>();
    let hiddenLaunch=0;
    for(const e of events){
        if(e.type==="attack"&&"attacker_pos" in e){
            last=undefined;
            const source=byId.get(e.attacker_id),target=byId.get(e.target_id);
            const sourceVisible=source?.team_id===0||visible.has(e.attacker_pos.id);
            const targetVisible=target?.team_id===0||visible.has(e.target_pos.id);
            if(!sourceVisible&&!targetVisible)continue;
            // Never expose a hidden endpoint (including its ID or direction).
            const cadence=weaponTiming[e.weapon_type].cadence;
            const start=sourceVisible?(nextLaunch.get(e.attacker_id)??0):hiddenLaunch;
            if(sourceVisible)nextLaunch.set(e.attacker_id,start+cadence);
            else hiddenLaunch+=cadence;
            last={from:sourceVisible?e.attacker_pos:undefined,to:targetVisible?e.target_pos:undefined,
                attackerId:sourceVisible?e.attacker_id:undefined,firingHardpoint:sourceVisible?e.firing_hardpoint:undefined,
                targetId:targetVisible?e.target_id:undefined,weapon:e.weapon_type,hit:targetVisible&&e.hit,
                damage:targetVisible?e.damage:0,start,impact:start+SHOT_TRAVEL_MS,destroyed:false};
            shots.push(last);
            if(targetVisible&&target&&!targets.has(target.id)){
                targets.set(target.id,{id:target.id,pos:e.target_pos,hp:target.hp,maxHp:target.hp_max,friendly:target.team_id===0});
            }
        }else if(e.type==="unit_destroyed"&&"unit_id" in e){
            if(last?.targetId===e.unit_id)last.destroyed=true;
        }
    }
    // Compress the launch sequence uniformly rather than collapsing late shots.
    const launchSpan=shots.reduce((max,shot)=>Math.max(max,shot.start),0);
    if(launchSpan>MAX_LAUNCH_SPAN_MS){
        for(const shot of shots){
            shot.start=shot.start*MAX_LAUNCH_SPAN_MS/launchSpan;
            shot.impact=shot.start+SHOT_TRAVEL_MS;
        }
    }
    // Keep authoritative impact order even when compressed launches overlap.
    let previousImpact=0;
    for(const shot of shots){
        const travel=weaponTiming[shot.weapon].travel;
        shot.impact=Math.max(previousImpact,shot.start+travel);
        previousImpact=shot.impact;
    }
    return {shots,targets:[...targets.values()],duration:shots.length?shots.at(-1)!.impact+COMBAT_TAIL_MS:0};
}

export function combatTargetState(plan:CombatPlan,target:CombatTarget,elapsed:number){
    const shots=plan.shots.filter(s=>s.targetId===target.id&&s.impact<=elapsed);
    const damage=shots.reduce((sum,s)=>sum+Math.max(0,s.damage),0);
    const destroyed=shots.some(s=>s.destroyed);
    return {hp:destroyed?0:Math.max(0,target.hp-damage),damage,misses:shots.filter(s=>!s.hit).length,
        destroyed,lastImpact:shots.at(-1)?.impact??null};
}

// Every weapon shares this clock. Only already observable endpoints may fire early.
export function overlapCombatPlayback(plan:CombatPlan,movementMs:number,observable:ReadonlySet<number>):CombatPlan{
 if(movementMs<=0||!plan.shots.length)return plan;
 let previousImpact=0;
 const shots=plan.shots.map(s=>{
  const early=s.attackerId!==undefined&&observable.has(s.attackerId)&&s.targetId!==undefined&&observable.has(s.targetId);
  const offset=early?movementMs*.25:movementMs;
  const start=s.start+offset;
  const impact=Math.max(previousImpact,s.impact+offset);
  previousImpact=impact;
  return {...s,start,impact};
 });
 return {...plan,shots,duration:Math.max(movementMs,shots.at(-1)!.impact+COMBAT_TAIL_MS)};
}
