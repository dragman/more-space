import { describeEnvironment, type EnvironmentDescriptor, type EnvironmentKind, type Universe } from "./environment-descriptor";
import type { MovementCell, MovementUnit } from "./movement-trails";

export function deploymentEnvironment(universe:Universe, seed:bigint, requested?:string|null):EnvironmentDescriptor {
    const systems=universe.systems.filter(s=>s.stars.length);
    if(!systems.length)throw Error("No stellar systems for deployment");
    const system=systems[Number(seed%BigInt(systems.length))];
    const kinds:EnvironmentKind[]=["deep"];
    if(system.orbitals.some(o=>o.kind==="Planetoid"))kinds.push("orbit");
    if(system.orbitals.some(o=>o.kind==="Asteroid Belt"))kinds.push("belt");
    const kind=kinds.includes(requested as EnvironmentKind)?requested as EnvironmentKind:kinds[Number(seed%BigInt(kinds.length))];
    return describeEnvironment(universe,kind,system.id);
}

export function reconcileOrders(orders:Map<number,string[]>, units:readonly MovementUnit[]):void {
    for(const [id,queue] of orders){
        const unit=units.find(u=>u.id===id&&u.team_id===0&&u.hp>0);
        if(unit)while(queue.length&&queue[0]===unit.pos.id)queue.shift();
        if(!unit||!queue.length)orders.delete(id);
    }
}
export function orderSegments(orders:ReadonlyMap<number,string[]>,units:readonly MovementUnit[],cells:ReadonlyMap<string,MovementCell>){
    return units.flatMap(u=>{
        let from=u.pos;
        return (orders.get(u.id)??[]).flatMap(id=>{
            const to=cells.get(id);if(!to)return [];
            const segment={unitId:u.id,from,to};from=to;return [segment];
        });
    });
}
type Attack={type:"attack";attacker_id:number;target_id:number;hit:boolean;damage:number;weapon_type:string};
type Outcome={type:"unit_destroyed"|"unit_exited"|"loot_recovered"|"module_recovered"|"loot_progress"|"cargo_relocated";unit_id:number;destination?:number|null;value?:number;progress?:number;required?:number};
export function campaignMessages(events:readonly ({type:string}|Attack|Outcome)[], own:ReadonlyMap<number,number>):string[]{
    const label=(id:number)=>"Ship #"+own.get(id);
    const messages:string[]=[];
    for(const e of events){
        if(e.type==="attack"&&"attacker_id" in e){
            const outgoing=own.has(e.attacker_id),incoming=own.has(e.target_id);
            if(!outgoing&&!incoming)continue;
            messages.push((outgoing?label(e.attacker_id)+" fired":label(e.target_id)+" under fire")+" · "+e.weapon_type.replaceAll("_"," ")+" · "+(e.hit?e.damage+" damage":"miss"));
        }else if("unit_id" in e&&own.has(e.unit_id)){
            const ship=label(e.unit_id);
            if(e.type==="unit_destroyed")messages.push(ship+" destroyed");
            if(e.type==="unit_exited")messages.push(ship+" extracted");
            if(e.type==="loot_recovered")messages.push(ship+" recovered "+e.value+" CR");
            if(e.type==="cargo_relocated")messages.push(ship+(e.destination==null?" jettisoned cargo":" transferred cargo to "+label(e.destination)));
            if(e.type==="loot_progress")messages.push(ship+(e.progress===e.required?" opened salvage":" opening salvage · "+e.progress+"/"+e.required));
            if(e.type==="module_recovered")messages.push(ship+" recovered equipment");
        }
    }
    return messages;
}
