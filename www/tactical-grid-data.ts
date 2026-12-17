import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { TeamView } from "./bindings/TeamView";
import type { MovementCell, MovementUnit } from "./movement-trails";

export type TacticalSnapshot={units:readonly MovementUnit[];teams?:readonly TeamView[];beliefs?:readonly TeamBeliefView[]};
export function tacticalGridData(snapshot:TacticalSnapshot, visible:ReadonlySet<string>, byId:ReadonlyMap<string,MovementCell>){
    const contacts=snapshot.units.filter(u=>u.hp>0&&(u.team_id===0||visible.has(u.pos.id)));
    const teams=new Map((snapshot.teams??[]).map(t=>[t.id,t]));
    const occupancy=contacts.map(u=>({unitId:u.id,teamId:u.team_id,cell:u.pos,team:teams.get(u.team_id)}));
    // Only our own belief distribution. Elevated signals, not the omniscient
    // unit positions, can be displayed outside visual coverage.
    const signals=(snapshot.beliefs?.find(b=>b.team_id===0)?.cells??[]).flatMap(b=>{
        const cell=byId.get(b.cell_id);
        if(!cell)return [];
        return [{cell,enemy:b.enemy,loot:b.loot}];
    }).filter(b=>b.enemy>=.1||b.loot>=.15);
    return {occupancy,signals};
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
