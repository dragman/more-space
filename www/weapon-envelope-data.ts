import { travelDistance } from "./spatial";

type Point={q:number;r:number};
export type WeaponCatalogue={hardpoints:Record<string,readonly {key:string;slot:string;firing_yaw_degrees:number|null}[]>};
export type WeaponPose={archetype:string;modules:readonly (readonly [string,string])[];origin:Point;yaw:number};
type DamageKnot=readonly [number,number];
type Capability={socket:string;yaw_degrees:number;arc_degrees:number;damage_profile:readonly DamageKnot[]};
export type WeaponSector={origin:Point;yaw:number;halfArc:number;damageProfile:readonly DamageKnot[];selected:boolean};
export function createWeaponSectorResolver(resolve:(request:string)=>string){
    const cache=new Map<string,Capability[]>();
    return (pose:WeaponPose,selectedMount?:string|null):WeaponSector[]=>{
        const key=JSON.stringify({archetype:pose.archetype,modules:pose.modules});
        let capabilities=cache.get(key);
        if(!capabilities){
            const reply=JSON.parse(resolve(key)) as {ok:true;value:Capability[]}|{ok:false;error:string};
            if(reply.ok===false)throw new Error(reply.error);
            capabilities=reply.value;
            if(cache.size>=128)cache.clear();
            cache.set(key,capabilities);
        }
        return capabilities.map(c=>({origin:pose.origin,yaw:pose.yaw+c.yaw_degrees*Math.PI/180,
            halfArc:c.arc_degrees*Math.PI/360,damageProfile:c.damage_profile,selected:c.socket===selectedMount}));
    };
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
        vertices.push({...sector.origin,damage:sector.damageProfile[0][1],selected:sector.selected});
        for(const [range,damage] of sector.damageProfile.slice(1)){
            for(const ray of rays){
                const target={q:sector.origin.q+range*ray.q,r:sector.origin.r+range*ray.r};
                vertices.push({...target,damage,selected:sector.selected});
            }
        }
        const inner=centre+1;
        for(let i=0;i<rays.length-1;i++)indices.push(centre,inner+i,inner+i+1);
        for(let ring=1;ring<sector.damageProfile.length-1;ring++){
            const a=inner+(ring-1)*rays.length,b=a+rays.length;
            for(let i=0;i<rays.length-1;i++)indices.push(a+i,b+i,b+i+1,a+i,b+i+1,a+i+1);
        }
    }
    return {vertices,indices};
}
