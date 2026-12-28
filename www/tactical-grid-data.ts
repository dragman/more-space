import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { HexHeading } from "./bindings/HexHeading";
import type { TeamView } from "./bindings/TeamView";
import type { MovementCell, MovementUnit } from "./movement-trails";

export { withinSensorRange } from "./spatial";
export type LastContact={unit_id:number;team_id:number;pos:MovementCell;seen_turn:number;heading:HexHeading};
export type Signal={cell:MovementCell;enemy:number;loot:number};
export type SpatialSignal={center:MovementCell;radius:number;strength:number;kind:"enemy"|"loot"};
export function clusterSignals(signals:readonly Signal[]):SpatialSignal[]{
 const result:SpatialSignal[]=[];
 for(const kind of ["enemy","loot"] as const){
  const pending=new Map(signals.filter(s=>s[kind]>=.25).map(s=>[s.cell.q+","+s.cell.r,s]));
  while(pending.size){
   const first=pending.values().next().value as Signal;const group=[first];pending.delete(first.cell.q+","+first.cell.r);
   for(const s of group){
    for(const [dq,dr] of [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]]){
     const key=(s.cell.q+dq)+","+(s.cell.r+dr),next=pending.get(key);if(next){pending.delete(key);group.push(next);}
    }
   }
   const q=group.reduce((n,s)=>n+s.cell.q,0)/group.length,r=group.reduce((n,s)=>n+s.cell.r,0)/group.length;
   const radius=1.25+Math.max(...group.map(s=>Math.hypot(s.cell.q-q+(s.cell.r-r)/2,Math.sqrt(3)/2*(s.cell.r-r))));
   result.push({center:{q,r,id:first.cell.id},radius,strength:Math.max(...group.map(s=>s[kind])),kind});
  }
 }
 return result;
}
export type TacticalSnapshot={units:readonly MovementUnit[];teams?:readonly TeamView[];beliefs?:readonly TeamBeliefView[];last_contacts?:readonly LastContact[];turn?:number};
export function tacticalGridData(snapshot:TacticalSnapshot, visible:ReadonlySet<string>, byId:ReadonlyMap<string,MovementCell>,spatial=false){
    const contacts=snapshot.units.filter(u=>u.hp>0&&(u.team_id===0||visible.has(u.pos.id)));
    const teams=new Map((snapshot.teams??[]).map(t=>[t.id,t]));
    const occupancy=contacts.flatMap(u=>(u.occupied_cells??[u.pos]).map(cell=>({unitId:u.id,teamId:u.team_id,cell,team:teams.get(u.team_id)})));
    // Only our own belief distribution. Elevated signals, not the omniscient
    // unit positions, can be displayed outside visual coverage.
    const signals=(snapshot.beliefs?.find(b=>b.team_id===0)?.cells??[]).flatMap(b=>{
        const cell=byId.get(b.cell_id);
        if(!cell||(spatial&&visible.has(cell.id)))return [];
        return [{cell,enemy:b.enemy,loot:b.loot}];
    }).filter(b=>b.enemy>=.1||b.loot>=.15);
    const massSignals=(snapshot.beliefs?.find(b=>b.team_id===0)?.cells??[]).flatMap(b=>{
        const cell=byId.get(b.cell_id);
        return cell&&!visible.has(cell.id)&&b.mass&&b.mass.confidence>=.025?[{cell,...b.mass}]:[];
    });
    const energySignals=(snapshot.beliefs?.find(b=>b.team_id===0)?.cells??[]).flatMap(b=>{
        const cell=byId.get(b.cell_id);
        return cell&&b.energy?[{cell,...b.energy}]:[];
    });
    return {occupancy,signals,massSignals,energySignals,spatialSignals:spatial?clusterSignals(signals):[],lastContacts:spatial?(snapshot.last_contacts??[]):[]};
}

// Clip a ray from the centre of the canvas to an inset rectangle.
export function edgeIndicator(x:number,y:number,width:number,height:number,behind:boolean){
    const insetX=Math.min(38,width/4),insetY=Math.min(66,height/4);
    const halfW=width/2-insetX,halfH=height/2-insetY;
    let dx=x-width/2,dy=y-height/2;
    if(behind){dx=-dx;dy=-dy;}
    if(!behind&&Math.abs(dx)<=halfW&&Math.abs(dy)<=halfH)return null;
    if(!Number.isFinite(dx)||!Number.isFinite(dy)){dx=0;dy=-1;}
    if(Math.abs(dx)+Math.abs(dy)<.001)dy=-1;
    const t=1/Math.max(Math.abs(dx)/halfW,Math.abs(dy)/halfH);
    return {x:width/2+dx*t,y:height/2+dy*t,angle:Math.atan2(dy,dx)};
}
