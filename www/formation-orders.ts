import { cellDistance, movementSteps } from "./spatial";
import type { MovementCell, MovementUnit } from "./movement-trails";
export type FormationView={id:number;unit_ids:number[];anchor:MovementCell;movement_range:number};
export type FormationMove={unit_ids:number[];to_cell_id:number};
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
export type RouteStep={cell:MovementCell;uncertain:boolean;heading?:import("./bindings/HexHeading").HexHeading;occupied_cells?:MovementCell[];members?:{unit_id:number;cell:MovementCell}[]};
export type RoutePreview={origin:MovementCell;movement_range:number;legs:{target:MovementCell;steps:RouteStep[]|null}[]};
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
export type GroupQueue={unitIds:number[];targets:string[]};
const same=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every(id=>b.includes(id));
export const groupKey=(ids:readonly number[])=>[...ids].sort((a,b)=>a-b).join(",");
export function findFormation(ids:readonly number[],formations:readonly FormationView[]){return formations.find(f=>same(ids,f.unit_ids));}
export function groupAnchor(ids:readonly number[],units:readonly MovementUnit[],formations:readonly FormationView[]):MovementCell|undefined{
 const existing=findFormation(ids,formations);if(existing)return existing.anchor;
 const members=units.filter(u=>ids.includes(u.id));if(!members.length)return;
 // Nearest actual member to the exact centroid, with a stable ID tie.
 const n=members.length,sum=members.reduce((s,u)=>[s[0]+u.pos.q,s[1]+u.pos.r],[0,0]);
 const score=(u:MovementUnit)=>{const q=n*u.pos.q-sum[0],r=n*u.pos.r-sum[1];return q*q+r*r+(q+r)*(q+r);};
 return members.reduce((a,b)=>score(a)<score(b)||(score(a)===score(b)&&a.id<b.id)?a:b).pos;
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
   if(rest.length)this.groups.set(groupKey(rest),{unitIds:rest,targets:[...group.targets]});
  }
 }
 issue(ids:readonly number[],target:string,append:boolean){
  if(!ids.length)return;
  const queued=this.get(ids),previous=queued?[...queued.targets]:[];
  this.cancel(ids);
  if(!append&&previous.length===1&&previous[0]===target)return;
  const targets=append?(previous.at(-1)===target?previous:[...previous,target]):[target];
  const unitIds=[...ids].sort((a,b)=>a-b);this.groups.set(groupKey(unitIds),{unitIds,targets});
 }
 commands():FormationMove[]{return this.values().map(g=>({unit_ids:g.unitIds,to_cell_id:Number(g.targets[0])}));}
 reconcile(units:readonly MovementUnit[],formations:readonly FormationView[]){
  const live=new Set(units.filter(u=>u.hp>0&&u.team_id===0).map(u=>u.id)),old=this.values();this.groups.clear();
  for(const group of old){
   const ids=group.unitIds.filter(id=>live.has(id));if(!ids.length)continue;
   const targets=[...group.targets],anchor=groupAnchor(ids,units,formations);
   while(targets.length&&targets[0]===anchor?.id)targets.shift();
   if(targets.length)this.groups.set(groupKey(ids),{unitIds:ids,targets});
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



// Find a reachable formation anchor that brings a selected member within
// interaction range. The canonical preview validates the entire footprint.
export function lootApproach(members:readonly MovementUnit[],target:MovementCell,cells:ReadonlyMap<string,MovementCell>,preview:(group:GroupQueue)=>RoutePreview){
 const unitIds=members.map(u=>u.id);
 if(!unitIds.length)return;
 const adjacent=members.find(u=>cellDistance(u.pos,target)<=1);
 if(adjacent)return {unitId:adjacent.id,target:undefined};
 const origin=preview({unitIds,targets:[]}).origin;
 const candidates=new Set<string>();
 for(const u of members){
  let q=u.pos.q-origin.q,r=u.pos.r-origin.r;
  for(let h=0;h<6;h++){
   for(const [dq,dr] of [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]]){
    const c=cells.get((target.q+dq-q)+","+(target.r+dr-r));
    if(c)candidates.add(c.id);
   }
   [q,r]=[q+r,-q];
  }
 }
 let best:{unitId:number;target:string;steps:number}|undefined;
 for(const candidate of candidates){
  const result=preview({unitIds,targets:[candidate]});
  const route=routeSummary(result);
  const step=result.legs[0]?.steps?.at(-1);
  if(route.blocked||!step)continue;
  const arrival=step.members??[{unit_id:unitIds[0],cell:step.cell}];
  const close=arrival.find(u=>cellDistance(u.cell,target)<=1);
  if(close&&(!best||route.steps<best.steps))best={unitId:close.unit_id,target:candidate,steps:route.steps};
 }
 return best;
}