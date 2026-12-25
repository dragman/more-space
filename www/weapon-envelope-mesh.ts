import { Color3, Mesh, Scene, StandardMaterial, Vector3, VertexData } from "@babylonjs/core";

export type WeaponSample={q:number;r:number;damage:number;selectedDamage?:number};

// Interpolate canonical samples on the triangular lattice of hex centres.
export function weaponEnvelopeMesh(scene:Scene,samples:readonly WeaponSample[],world:(sample:WeaponSample)=>Vector3):Mesh|undefined{
    const positions:number[]=[],colors:number[]=[],indices:number[]=[];
    const lookup=new Map<string,number>();
    samples.forEach((s,i)=>{
        lookup.set(s.q+":"+s.r,i);
        const highlight=s.damage>0?Math.min(1,(s.selectedDamage??0)/s.damage):0;
        const p=world(s);positions.push(p.x,p.y,p.z);
        colors.push(1,.06+.24*highlight,.04,Math.min(.68,s.damage*.16));
    });
    const triangle=(a:number|undefined,b:number|undefined,c:number|undefined)=>{
        if(a===undefined||b===undefined||c===undefined)return;
        if([a,b,c].some(i=>samples[i].damage>0))indices.push(a,b,c);
    };
    samples.forEach(({q,r},i)=>{
        const east=lookup.get((q+1)+":"+r),north=lookup.get(q+":"+(r+1));
        triangle(i,east,north);
        triangle(east,lookup.get((q+1)+":"+(r+1)),north);
    });
    if(!indices.length)return;
    const mesh=new Mesh("weapon-envelope-surface",scene),data=new VertexData();
    data.positions=positions;data.indices=indices;data.colors=colors;data.applyToMesh(mesh);
    mesh.isPickable=false;mesh.hasVertexAlpha=true;mesh.applyFog=false;
    const material=new StandardMaterial("weapon-envelope-red",scene);
    material.disableLighting=true;material.emissiveColor=Color3.White();
    material.backFaceCulling=false;material.disableDepthWrite=true;material.transparencyMode=2;
    mesh.material=material;
    return mesh;
}
