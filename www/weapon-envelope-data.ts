import { travelDistance } from "./spatial";

type Point={q:number;r:number};
type Statistics={shots_per_turn:number;optimal_accuracy:number;optimal_range:number;maximum_range:number};
export type WeaponCatalogue={
    modules:readonly {kind:string;slot:string;damage:number;firing_arc_degrees:number|null;weapon_statistics:Statistics|null}[];
    hardpoints:Record<string,readonly {key:string;slot:string;firing_yaw_degrees:number|null}[]>;
};
export type WeaponPose={archetype:string;modules:readonly (readonly [string,string])[];origin:Point;yaw:number};
export type WeaponSector={origin:Point;yaw:number;halfArc:number;optimalRange:number;maximumRange:number;peakDamage:number;selected:boolean};

// The WASM catalogue supplies the fittings and capabilities. Combat measures
// from the canonical ship anchor, not from the visual mount.
export function weaponSectors(catalogue:WeaponCatalogue,pose:WeaponPose,selectedMount?:string|null):WeaponSector[]{
    return pose.modules.flatMap(([socket,kind])=>{
        const mount=catalogue.hardpoints[pose.archetype]?.find(p=>p.key===socket&&p.slot==="weapon");
        const def=catalogue.modules.find(m=>m.kind===kind&&m.slot==="weapon");
        const stats=def?.weapon_statistics;
        if(mount?.firing_yaw_degrees==null||def?.firing_arc_degrees==null||!stats||def.damage<=0||stats.shots_per_turn<=0||stats.optimal_accuracy<=0)return [];
        return [{origin:pose.origin,yaw:pose.yaw+mount.firing_yaw_degrees*Math.PI/180,
            halfArc:def.firing_arc_degrees*Math.PI/360,optimalRange:stats.optimal_range,maximumRange:stats.maximum_range,
            peakDamage:def.damage*stats.shots_per_turn*stats.optimal_accuracy,selected:socket===selectedMount}];
    });
}

export type SectorVertex=Point&{damage:number;selected:boolean};
export function sectorGeometry(sectors:readonly WeaponSector[]){
    const vertices:SectorVertex[]=[],indices:number[]=[];
    for(const sector of sectors){
        const start=sector.yaw-sector.halfArc,end=sector.yaw+sector.halfArc;
        const steps=Math.max(1,Math.ceil((end-start)/(Math.PI/90)));
        const angles=Array.from({length:steps+1},(_,i)=>start+(end-start)*i/steps);
        // Include each corner of the hex-distance boundary exactly.
        for(let i=Math.ceil((start-Math.PI/6)/(Math.PI/3));Math.PI/6+i*Math.PI/3<end;i++){
            const angle=Math.PI/6+i*Math.PI/3;
            if(angle>start)angles.push(angle);
        }
        angles.sort((a,b)=>a-b);
        const rays=angles.filter((a,i)=>i===0||a-angles[i-1]>1e-9).map(angle=>{
            const r=2*Math.cos(angle)/Math.sqrt(3),q=Math.sin(angle)-r/2;
            const scale=travelDistance({q:0,r:0},{q,r});
            return {q:q/scale,r:r/scale};
        });
        const centre=vertices.length;
        vertices.push({...sector.origin,damage:sector.peakDamage,selected:sector.selected});
        for(const range of [sector.optimalRange,sector.maximumRange]){
            for(const ray of rays){
                const target={q:sector.origin.q+range*ray.q,r:sector.origin.r+range*ray.r};
                vertices.push({...target,damage:range===sector.optimalRange?sector.peakDamage:0,selected:sector.selected});
            }
        }
        const inner=centre+1,outer=inner+rays.length;
        for(let i=0;i<rays.length-1;i++){
            indices.push(centre,inner+i,inner+i+1,
                inner+i,outer+i,outer+i+1,inner+i,outer+i+1,inner+i+1);
        }
    }
    return {vertices,indices};
}
