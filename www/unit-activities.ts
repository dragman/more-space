// Read the current tactical snapshot and queued player orders, never estimate
// elapsed turns using wall-clock time. The same data drives the HUD and tests.
import type { ExtractionOrder, LootOrder } from "./formation-orders";
import type { ExtractionStatus } from "./bindings/ExtractionStatus";
import type { LootView } from "./bindings/LootView";

export type UnitActivity = {
    unitId:number;
    kind:"unlock"|"charge";
    phase:"queued"|"active"|"ready";
    progress:number;
    required:number|null;
};

type ActivitySnapshot = {
    units:readonly {id:number;team_id:number;hp:number}[];
    loot:readonly LootView[];
    extraction_status?:readonly ExtractionStatus[];
    events:readonly {type:string}[];
};

function completedOpening(event:{type:string}):event is {type:"loot_progress";unit_id:number;loot_id:number;progress:number;required:number}{
    return event.type==="loot_progress"&&"unit_id" in event&&typeof event.unit_id==="number"&&
        "loot_id" in event&&typeof event.loot_id==="number"&&"progress" in event&&typeof event.progress==="number"&&
        "required" in event&&typeof event.required==="number"&&event.progress>=event.required;
}

export function unitActivities(snapshot:ActivitySnapshot,lootOrders:readonly LootOrder[],extractionOrders:readonly ExtractionOrder[]):UnitActivity[]{
    const activities:UnitActivity[]=[];
    for(const unit of snapshot.units){
        // Never expose another faction's precise timers through fog of war.
        if(unit.team_id!==0||unit.hp<=0)continue;
        const lootOrder=lootOrders.find(order=>order.unit_id===unit.id&&order.cargo_cell===null);
        const container=lootOrder&&snapshot.loot.find(item=>item.id===lootOrder.loot_id&&!item.claimed&&item.progress<item.required);
        if(container){
            activities.push({unitId:unit.id,kind:"unlock",phase:container.progress?"active":"queued",progress:container.progress,required:container.required});
            continue;
        }
        const pending=extractionOrders.find(order=>order.unit_ids.includes(unit.id));
        const charge=snapshot.extraction_status?.find(state=>state.unit_id===unit.id);
        if(pending?.start||(!pending&&charge?.zone_id!=null)){
            if(charge?.zone_id!=null){
                activities.push({unitId:unit.id,kind:"charge",phase:charge.progress>=charge.required?"ready":"active",progress:Math.min(charge.progress,charge.required),required:charge.required});
            }else{
                // A new formation may change the charging requirement. Show
                // queued rather than inventing a total before the turn resolves.
                activities.push({unitId:unit.id,kind:"charge",phase:"queued",progress:0,required:null});
            }
            continue;
        }
        const opened=snapshot.events.find(event=>completedOpening(event)&&event.unit_id===unit.id&&
            snapshot.loot.some(item=>item.container_id===event.loot_id&&!item.claimed&&item.progress>=item.required));
        if(opened&&completedOpening(opened)){
            activities.push({unitId:unit.id,kind:"unlock",phase:"ready",progress:opened.required,required:opened.required});
        }
    }
    return activities;
}

export const activityFraction=(activity:UnitActivity)=>activity.required&&activity.required>0?
    Math.max(0,Math.min(1,activity.progress/activity.required)):0;

export function activityLabel(activity:UnitActivity):string{
    if(activity.phase==="ready")return activity.kind==="unlock"?"Open":"Ready";
    if(activity.required===null)return "Queued";
    return activity.progress+"/"+activity.required;
}

export function activityDescription(activity:UnitActivity,ship:string):string{
    const action=activity.kind==="unlock"?"Opening salvage":"Charging drive";
    if(activity.phase==="ready")return ship+" · "+(activity.kind==="unlock"?"Container open":"Drive ready");
    if(activity.required===null)return ship+" · "+action+" queued";
    return ship+" · "+action+" · "+activity.progress+" of "+activity.required+" turns"+(activity.phase==="queued"?" · Queued":"");
}

// Screen-space overlap handling keeps the markers legible when zoomed out.
// Offscreen anchors are omitted by the caller. The stem follows displaced
// markers back down to their own ship rather than making them float ambiguously.
export type ActivityAnchor={unitId:number;x:number;y:number};
export type ActivityPlacement=ActivityAnchor & {stem:number};
export function placeActivityBadges(anchors:readonly ActivityAnchor[]):ActivityPlacement[]{
    const placements:ActivityPlacement[]=[];
    for(const anchor of [...anchors].sort((a,b)=>a.y-b.y||a.unitId-b.unitId)){
        let y=anchor.y-10;
        // Badge width is 44px, total height roughly 50px.
        while(placements.some(p=>Math.abs(p.x-anchor.x)<44&&Math.abs(p.y-y)<51))y-=51;
        placements.push({...anchor,y,stem:anchor.y-y});
    }
    return placements;
}
