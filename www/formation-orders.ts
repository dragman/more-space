import { cellDistance, movementSteps } from "./spatial";
import type { MovementCell, MovementUnit } from "./movement-trails";
export type FormationView={id:number;unit_ids:number[];anchor:MovementCell;movement_range:number};
type Heading=import("./bindings/HexHeading").HexHeading;
export type FormationMove={unit_ids:number[];to_cell_id:number;arrival_heading?:Heading};
export type ExtractionOrder={unit_ids:number[];start:boolean};
// Match canonical Rust: prefer the anchor zone, then canonical zone order.
// Outside members may participate in a partially overlapping formation.
export function extractionGroupZone(units:readonly Pick<MovementUnit,"pos"|"occupied_cells">[],zones:readonly {id:number;cells:readonly MovementCell[]}[]):number|undefined{
 const zoneAt=(u:Pick<MovementUnit,"pos"|"occupied_cells">)=>
  zones.find(z=>z.cells.some(c=>c.id===u.pos.id))?.id??
  zones.find(z=>z.cells.some(c=>u.occupied_cells?.some(p=>p.id===c.id)))?.id;
 const touched=new Set(units.map(zoneAt).filter(z=>z!==undefined));
 return touched.size===1?[...touched][0]:undefined;
}
export type RouteStep={cell:MovementCell;uncertain:boolean;heading?:import("./bindings/HexHeading").HexHeading;occupied_cells?:MovementCell[]};
export type RoutePreview={origin:MovementCell;movement_range:number;legs:{target:MovementCell;steps:RouteStep[]|null;arrival_members?:{unit_id:number;cell:MovementCell;heading:Heading}[]}[]};
export type PlannedRoute={unitIds:number[];route:RoutePreview};
export function routeSummary(route:RoutePreview){
 let steps=0,turns=0,uncertain=false;
 for(const leg of route.legs){
  if(leg.steps===null)return {steps,turns,uncertain,blocked:true};
  steps+=leg.steps.length;turns+=Math.ceil(leg.steps.length/Math.max(1,movementSteps(route.movement_range)));
  uncertain ||= leg.steps.some(s=>s.uncertain);
 }
 return {steps,turns,uncertain,blocked:false};
}
export type GroupQueue={unitIds:number[];targets:string[];arrivalHeading?:Heading};
const same=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every(id=>b.includes(id));
export const groupKey=(ids:readonly number[])=>[...ids].sort((a,b)=>a-b).join(",");
export function findFormation(ids:readonly number[],formations:readonly FormationView[]){return formations.find(f=>same(ids,f.unit_ids));}
export function groupAnchor(ids:readonly number[],units:readonly MovementUnit[],formations:readonly FormationView[]):MovementCell|undefined{
 const existing=findFormation(ids,formations);if(existing)return existing.anchor;
 const members=units.filter(u=>ids.includes(u.id));if(!members.length)return;
 // Only a not-yet-assembled selection needs a provisional origin. Match
 // Rust's integer cube centroid, including its deterministic tie order.
 const n=members.length;
 const sums=[members.reduce((s,u)=>s+u.pos.q,0),members.reduce((s,u)=>s-u.pos.q-u.pos.r,0),members.reduce((s,u)=>s+u.pos.r,0)];
 const rounded=sums.map(s=>Math.floor((2*s+n)/(2*n)));
 const errors=rounded.map((v,i)=>Math.abs(v*n-sums[i]));
 const i=errors[0]>=errors[1]&&errors[0]>=errors[2]?0:errors[1]>=errors[2]?1:2;
 rounded[i]=-rounded[(i+1)%3]-rounded[(i+2)%3];
 const [q,,r]=rounded;
 const zig=(v:number)=>BigInt(v<0?-2*v-1:2*v);
 return {q,r,id:((zig(q)<<32n)|zig(r)).toString()};
}
export class FormationOrders {
 private groups=new Map<string,GroupQueue>();
 get(ids:readonly number[]){return this.groups.get(groupKey(ids));}
 forUnit(id:number){return [...this.groups.values()].find(g=>g.unitIds.includes(id));}
 values(){return [...this.groups.values()];}
 cancel(ids:readonly number[]){
  for(const [key,group] of this.groups){
   if(!group.unitIds.some(id=>ids.includes(id)))continue;
   this.groups.delete(key);
   const rest=group.unitIds.filter(id=>!ids.includes(id));
   if(rest.length&&!group.arrivalHeading)this.groups.set(groupKey(rest),{unitIds:rest,targets:[...group.targets]});
  }
 }
 issue(ids:readonly number[],target:string,append:boolean,arrivalHeading?:Heading){
  if(!ids.length)return;
  const queued=this.get(ids),previous=queued?[...queued.targets]:[];
  if(append&&queued?.arrivalHeading)return;
  this.cancel(ids);
  if(!append&&previous.length===1&&previous[0]===target&&queued?.arrivalHeading===arrivalHeading)return;
  const targets=append?(previous.at(-1)===target?previous:[...previous,target]):[target];
  const unitIds=[...ids].sort((a,b)=>a-b);this.groups.set(groupKey(unitIds),{unitIds,targets,arrivalHeading});
 }
 commands():FormationMove[]{return this.values().map(g=>({unit_ids:g.unitIds,to_cell_id:Number(g.targets[0]),...(g.arrivalHeading?{arrival_heading:g.arrivalHeading}:{})}));}
 reconcile(units:readonly (MovementUnit&{heading?:Heading})[],formations:readonly FormationView[]){
  const live=new Set(units.filter(u=>u.hp>0&&u.team_id===0).map(u=>u.id)),old=this.values();this.groups.clear();
  for(const group of old){
   const ids=group.unitIds.filter(id=>live.has(id));if(!ids.length)continue;
   if(group.arrivalHeading&&ids.length!==group.unitIds.length)continue;
   const targets=[...group.targets],anchor=groupAnchor(ids,units,formations);
   while(targets.length&&targets[0]===anchor?.id&&(!group.arrivalHeading||units.filter(u=>ids.includes(u.id)).every(u=>u.heading===group.arrivalHeading)))targets.shift();
   if(targets.length)this.groups.set(groupKey(ids),{unitIds:ids,targets,arrivalHeading:group.arrivalHeading});
  }
 }
 segments(units:readonly MovementUnit[],formations:readonly FormationView[],cells:ReadonlyMap<string,MovementCell>){
  return this.values().flatMap(g=>{
   let from=groupAnchor(g.unitIds,units,formations);
   return g.targets.flatMap(id=>{
    const to=cells.get(id);if(!from||!to)return [];
    const segment={unitId:g.unitIds[0],from,to};from=to;return [segment];
   });
  });
 }
}

export type LootOrder={unit_id:number;loot_id:number;cargo_cell:number|null};
export type CargoAction =
 | {type:"take";unit_id:number;loot_id:number;cell:number}
 | {type:"move";unit_id:number;loot_id:number;cell:number|null}
 | {type:"transfer";from_unit:number;to_unit:number;loot_id:number;cell:number};



// A formation's reach is independent of the hold that receives salvage.
export function interactionMembers(id:number,units:readonly MovementUnit[],formations:readonly FormationView[]){
 const group=formations.find(f=>f.unit_ids.includes(id));
 const ids=group?.unit_ids??[id];
 return units.filter(u=>u.hp>0&&ids.includes(u.id));
}
export function formationCanReach(id:number,target:MovementCell,units:readonly MovementUnit[],formations:readonly FormationView[]){
 return interactionMembers(id,units,formations).some(u=>cellDistance(u.pos,target)<=1);
}
export type SalvageApproach={unit_id:number;target:MovementCell|null};
export function lootApproach(members:readonly MovementUnit[],target:MovementCell,preview:(ids:number[],target:string)=>SalvageApproach|null){
 if(!members.length)return;
 const plan=preview(members.map(u=>u.id),target.id);
 return plan?{unitId:plan.unit_id,target:plan.target?.id}:undefined;
}
