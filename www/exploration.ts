// Exploration is a presentation policy over the same authoritative global turns.
// Never use hidden enemy positions or enemy-only events to interrupt travel.
import type { UnitView } from "./bindings/UnitView";
import type { SimEvent } from "./bindings/SimEvent";
import type { LootView } from "./bindings/LootView";
import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { ExtractionStatus } from "./bindings/ExtractionStatus";
import type { GroupQueue } from "./formation-orders";
type Ship=Pick<UnitView,"id"|"team_id"|"hp"|"pos"|"attack_range"|"movement_range">;
type Snapshot={units:readonly Ship[];loot:readonly LootView[];beliefs?:readonly TeamBeliefView[];extraction_status?:readonly ExtractionStatus[]};
type Cell=Ship["pos"];
const dist=(a:Cell,b:Cell)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
export function engagementZones(snapshot:Snapshot,visible:ReadonlySet<string>){
 const own=snapshot.units.filter(u=>u.hp>0&&u.team_id===0);
 const contacts=snapshot.units.filter(u=>u.hp>0&&u.team_id!==0&&visible.has(u.pos.id));
 return own.flatMap(u=>{
  const radii=contacts.map(e=>Math.max(u.attack_range,e.attack_range)+u.movement_range+e.movement_range).filter((r,i)=>dist(u.pos,contacts[i].pos)<=r);
  return radii.length?[{ship:u,radius:Math.max(...radii)}]:[];
 });
}
export function engagementShips(snapshot:Snapshot,visible:ReadonlySet<string>){
 return engagementZones(snapshot,visible).map(z=>z.ship);
}
export function hasWork(routes:readonly GroupQueue[],openingCount:number,chargeCount:number,status:readonly ExtractionStatus[]){
 return routes.length>0||openingCount>0||chargeCount>0||status.some(s=>s.zone_id!==null&&s.progress<s.required);
}
export function interruption(before:Snapshot,after:Snapshot,beforeVisible:ReadonlySet<string>,afterVisible:ReadonlySet<string>,events:readonly SimEvent[],oldRoutes:readonly GroupQueue[],remainingRoutes:readonly GroupQueue[],combatObserved:boolean,cells:ReadonlyMap<string,Cell>=new Map(),openingOrders:readonly {unit_id:number;loot_id:number}[]=[]):string|null{
 const own=new Set(before.units.filter(u=>u.team_id===0).map(u=>u.id));
 if(events.some(e=>(e.type==="unit_destroyed"||e.type==="unit_exited")&&own.has(e.unit_id)))return "Fleet outcome";
 if(combatObserved||events.some(e=>e.type==="attack"&&(own.has(e.attacker_id)||own.has(e.target_id))))return "Combat detected";
 const oldContacts=new Set(before.units.filter(u=>u.hp>0&&u.team_id!==0&&beforeVisible.has(u.pos.id)).map(u=>u.id));
 if(after.units.some(u=>u.hp>0&&u.team_id!==0&&afterVisible.has(u.pos.id)&&!oldContacts.has(u.id)))return "New hostile contact";
 if(engagementShips(after,afterVisible).length)return "Hostiles within tactical range";
 if(events.some(e=>e.type==="loot_progress"&&own.has(e.unit_id)&&e.progress>=e.required))return "Salvage opened";
 if(after.extraction_status?.some(s=>own.has(s.unit_id)&&s.zone_id!==null&&s.progress>=s.required&&!before.extraction_status?.some(b=>b.unit_id===s.unit_id&&b.zone_id===s.zone_id&&b.progress>=b.required)))return "Drive charged";
 const oldLoot=new Set(before.loot.filter(l=>!l.claimed&&beforeVisible.has(l.pos.id)).map(l=>l.container_id));
 if(after.loot.some(l=>!l.claimed&&afterVisible.has(l.pos.id)&&!oldLoot.has(l.container_id)))return "Salvage located";
 // Only a newly meaningful belief, not every fluctuation in an existing signal.
 const beliefs=(s:Snapshot)=>s.beliefs?.find(b=>b.team_id===0)?.cells??[];
 const strong=(s:Snapshot)=>beliefs(s).filter(b=>b.enemy>=.25||b.loot>=.25);
 const oldSignals=strong(before);
 for(const kind of ["enemy","loot"] as const){
  const previous=oldSignals.filter(b=>b[kind]>=.25);
  if(strong(after).some(b=>{
   if(b[kind]<.25||afterVisible.has(b.cell_id))return false;
   const cell=cells.get(b.cell_id);
   return !previous.some(p=>p.cell_id===b.cell_id||(cell&&cells.has(p.cell_id)&&dist(cell,cells.get(p.cell_id)!)<=2));
  }))return "New sensor signal";
 }
 if(openingOrders.some(o=>!events.some(e=>e.type==="loot_progress"&&e.unit_id===o.unit_id&&e.loot_id===(before.loot.find(l=>l.id===o.loot_id)?.container_id??o.loot_id))))return "Opening interrupted";
 for(const route of oldRoutes){
  const remaining=remainingRoutes.find(r=>r.unitIds.some(id=>route.unitIds.includes(id)));
  if(!remaining)return "Destination reached";
  if(remaining.targets[0]===route.targets[0]&&!events.some(e=>e.type==="unit_moved"&&route.unitIds.includes(e.unit_id)))return "Route blocked";
 }
 return null;
}
