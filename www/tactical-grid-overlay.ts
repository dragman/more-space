import { referenceToWorld } from "./spatial";
import { Color3, Mesh, Scene, StandardMaterial, Vector3, VertexData } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import { headingYaw } from "./ship-heading";
import type { MovementCell } from "./movement-trails";
import { tacticalGridData, type TacticalSnapshot } from "./tactical-grid-data";

type ToWorld=(cell:MovementCell,y?:number)=>Vector3;
const enemySignal=Color3.FromHexString("#EAB45F"),lootSignal=Color3.FromHexString("#C9A2FA");
export class TacticalGridOverlay {
    private layers:Mesh[]=[];
    private extraction:Mesh[]=[];
    private boundary:Mesh[]=[];
    private occupancy:Mesh[]=[];
    private selection:Mesh[]=[];
    private perception:Mesh[]=[];
    constructor(private scene:Scene,private world:ToWorld,private size:number){}
    private clear(items:Mesh[]){for(const mesh of items)mesh.dispose(false,true);items.length=0;}
    private ring(c:MovementCell,radius:number,y:number,offset=0){
        const center=this.world(c,y);center.x+=offset;
        return Array.from({length:7},(_,i)=>{const a=Math.PI/6+i*Math.PI/3;return center.add(new Vector3(Math.cos(a)*radius,0,Math.sin(a)*radius));});
    }
    private fill(name:string,cells:MovementCell[],radius:number,y:number,color:Color3,alpha:number,offset=0,target=this.layers){
        if(!cells.length)return;
        const positions:number[]=[],indices:number[]=[];
        for(const c of cells){
            const base=positions.length/3,center=this.world(c,y);center.x+=offset;
            positions.push(center.x,center.y,center.z);
            for(const v of this.ring(c,radius,y,offset).slice(0,6))positions.push(v.x,v.y,v.z);
            for(let i=0;i<6;i++)indices.push(base,base+1+i,base+1+(i+1)%6);
        }
        const mesh=new Mesh(name,this.scene),data=new VertexData();
        data.positions=positions;data.indices=indices;data.applyToMesh(mesh);
        const mat=new StandardMaterial(name+"-material",this.scene);
        mat.disableLighting=true;mat.emissiveColor=color;mat.alpha=alpha;mat.backFaceCulling=false;mat.disableDepthWrite=true;
        mesh.material=mat;mesh.isPickable=false;mesh.applyFog=false;target.push(mesh);
    }
    private outlines(name:string,cells:MovementCell[],radius:number,y:number,color:Color3,width:number,target:Mesh[],dash=false){
        if(!cells.length)return;
        const mesh=CreateGreasedLine(name,{points:cells.map(c=>this.ring(c,radius,y))},{color,width,useDash:dash,dashCount:12,dashRatio:.35},this.scene);
        mesh.isPickable=false;mesh.applyFog=false;target.push(mesh);
    }
    setClearance(cells:MovementCell[]){
        this.clear(this.boundary);
        this.fill("manoeuvre-clearance",cells,this.size*.98,.024,Color3.FromHexString("#A65359"),.15,0,this.boundary);
    }
    showMovementRange(cells:MovementCell[]){
        if(!cells.length)return;
        const edges=new Map<string,Vector3[]>();
        const key=(v:Vector3)=>Math.round(v.x*10000)+","+Math.round(v.z*10000);
        for(const cell of cells){
            const ring=this.ring(cell,this.size,.19);
            for(let i=0;i<6;i++){
                const from=ring[i],to=ring[i+1],id=[key(from),key(to)].sort().join("|");
                if(edges.has(id))edges.delete(id);else edges.set(id,[from,to]);
            }
        }
        const mesh=CreateGreasedLine("movement-range",{points:[...edges.values()]},{color:Color3.FromHexString("#D4D99A"),width:.085},this.scene);
        mesh.isPickable=false;mesh.applyFog=false;this.selection.push(mesh);
    }
    setExtractionZones(zones:readonly {id:number;cells:MovementCell[]}[]){
        this.clear(this.extraction);
        const color=Color3.FromHexString("#68E4E9");
        for(const zone of zones){
            this.fill("extraction-zone-"+zone.id,zone.cells,this.size*.98,.025,color,.17,0,this.extraction);
            // Cancel shared edges so the perimeter shows the contiguous zone.
            const edges=new Map<string,Vector3[]>();
            const key=(v:Vector3)=>Math.round(v.x*10000)+","+Math.round(v.z*10000);
            for(const cell of zone.cells){
                const ring=this.ring(cell,this.size,.055);
                for(let i=0;i<6;i++){
                    const from=ring[i],to=ring[i+1],id=[key(from),key(to)].sort().join("|");
                    if(edges.has(id))edges.delete(id);else edges.set(id,[from,to]);
                }
            }
            if(!edges.size)continue;
            const mesh=CreateGreasedLine("extraction-perimeter-"+zone.id,{points:[...edges.values()]},{color,width:.13},this.scene);
            mesh.isPickable=false;mesh.applyFog=false;this.extraction.push(mesh);
        }
    }
    update(snapshot:TacticalSnapshot,visible:ReadonlySet<string>,byId:ReadonlyMap<string,MovementCell>,spatial=false,exploring=false){
        this.clear(this.layers);this.clear(this.occupancy);
        const data=tacticalGridData(snapshot,visible,byId,spatial);
        // Probability has its own inset channels. Occupancy is a perimeter
        // and a subtle outer fill, leaving both signal markers readable.
        if(!spatial)for(const [i,lo,hi] of [[0,.1,.3],[1,.3,.7],[2,.7,1.01]]){
            this.fill("enemy-belief-"+i,data.signals.filter(b=>b.enemy>=lo&&b.enemy<hi).map(b=>b.cell),this.size*.54,.072,enemySignal,.15+i*.17);
            this.fill("loot-belief-"+i,data.signals.filter(b=>b.loot>=Math.max(lo,.15)&&b.loot<hi).map(b=>b.cell),this.size*.19,.09,lootSignal,.35+i*.24,this.size*.48);
        }
        if(spatial){
            const circle=(c:MovementCell,r:number)=>Array.from({length:49},(_,i)=>{
                const a=i*Math.PI/24;return this.world(c,.12).add(new Vector3(Math.cos(a)*r,0,Math.sin(a)*r));
            });
            if(!exploring)for(const kind of ["enemy","loot"] as const){
                const color=kind==="enemy"?enemySignal:lootSignal;
                const positions:number[]=[],indices:number[]=[],colors:number[]=[];
                for(const s of data.signals){
                    const p=s[kind];if(p<.1)continue;
                    const c=this.world(s.cell,.075),base=positions.length/3;
                    positions.push(c.x,c.y,c.z);colors.push(1,1,1,p*.45);
                    for(let i=0;i<24;i++){
                        const a=i*Math.PI/12;
                        positions.push(c.x+Math.cos(a)*this.size*1.7,c.y,c.z+Math.sin(a)*this.size*1.7);
                        colors.push(1,1,1,0);
                        indices.push(base,base+1+i,base+1+(i+1)%24);
                    }
                }
                if(!indices.length)continue;
                const mesh=new Mesh("belief-haze-"+kind,this.scene),d=new VertexData();
                d.positions=positions;d.indices=indices;d.colors=colors;d.applyToMesh(mesh);
                const mat=new StandardMaterial(mesh.name+"-material",this.scene);
                mat.disableLighting=true;mat.emissiveColor=color;mat.backFaceCulling=false;mat.disableDepthWrite=true;mat.alpha=.95;
                mesh.hasVertexAlpha=true;mesh.material=mat;mesh.isPickable=false;mesh.applyFog=false;this.layers.push(mesh);
            }
            const ghosts=data.lastContacts;
            if(!exploring&&ghosts.length){
                const lines=ghosts.flatMap(c=>{
                    const age=Math.max(1,(snapshot.turn??0)-c.seen_turn);
                    const center=this.world(c.pos,.13),s=this.size*.45,yaw=headingYaw(c.heading);
                    const tip=center.add(new Vector3(Math.sin(yaw)*s*2,0,Math.cos(yaw)*s*2));
                    return [circle(c.pos,this.size*Math.sqrt(3)*(1+age*2)),
                        [center.add(new Vector3(-s,0,0)),center.add(new Vector3(s,0,0))],
                        [center.add(new Vector3(0,0,-s)),center.add(new Vector3(0,0,s))],[center,tip]];
                });
                const m=CreateGreasedLine("last-known-contacts",{points:lines},{color:Color3.FromHexString("#829BB5"),width:.085,useDash:true,dashCount:22,dashRatio:.38},this.scene);
                m.isPickable=false;m.applyFog=false;this.layers.push(m);
            }
        }
        for(const id of new Set(data.occupancy.map(o=>o.teamId))){
            const group=data.occupancy.filter(o=>o.teamId===id),rgb=group[0].team?.color;
            const color=rgb?Color3.FromInts(rgb.r,rgb.g,rgb.b):Color3.FromHexString(id===0?"#39B98A":"#DB6868");
            const cells=group.map(o=>o.cell);
            this.fill("occupancy-"+id,cells,this.size*.89,.045,color,.20,0,this.occupancy);
            this.outlines("occupancy-outline-"+id,cells,this.size*.89,.12,color,.12,this.occupancy,id!==0);
        }
        return data;
    }
    showPerception(snapshot:TacticalSnapshot,visible:ReadonlySet<string>,byId:ReadonlyMap<string,MovementCell>,anchor:MovementCell|undefined,members:readonly {pos:MovementCell;visible_radius:number}[]){
        this.clear(this.perception);if(!anchor||!members.length)return;
        const center=this.world(anchor,.18),n=192;
        const sensors=members.map(u=>({offset:this.world(u.pos,.18).subtract(center),radius:referenceToWorld(u.visible_radius)}));
        // Outer visual envelope along each bearing from the formation anchor.
        const radii=Array.from({length:n},(_,i)=>{
            const a=i*2*Math.PI/n,x=Math.cos(a),z=Math.sin(a);
            return Math.max(0,...sensors.map(({offset,radius})=>{
                const along=offset.x*x+offset.z*z,cross=offset.x*z-offset.z*x;
                return Math.abs(cross)<=radius?along+Math.sqrt(radius*radius-cross*cross):0;
            }));
        });
        const signals=tacticalGridData(snapshot,visible,byId,true).signals;
        const point=(i:number,h:number,r:number)=>new Vector3(center.x+Math.cos(i*2*Math.PI/n)*r,center.y+h,center.z+Math.sin(i*2*Math.PI/n)*r);
        const ring=CreateGreasedLine("perception-ring",{points:[Array.from({length:n+1},(_,i)=>point(i,0,radii[i%n]))]},{color:Color3.FromHexString("#619BAD"),width:.055},this.scene);
        ring.isPickable=false;ring.applyFog=false;this.perception.push(ring);
        for(const kind of ["enemy","loot"] as const){
            const bins=Array(n).fill(0) as number[];
            for(const s of signals){
                const p=s[kind];if(p<.1)continue;
                const delta=this.world(s.cell).subtract(center),angle=Math.atan2(delta.z,delta.x);
                for(let i=0;i<n;i++){
                    const diff=Math.atan2(Math.sin(i*2*Math.PI/n-angle),Math.cos(i*2*Math.PI/n-angle));
                    bins[i]=Math.max(bins[i],p*Math.exp(-.5*(diff/.16)**2));
                }
            }
            if(!bins.some(p=>p>.1))continue;
            const positions:number[]=[],indices:number[]=[],colors:number[]=[];
            for(let i=0;i<=n;i++){
                const h=bins[i%n]*this.size*2.8,r=radii[i%n]+(kind==="loot"?this.size*.18:0);
                for(const [v,alpha] of [[point(i,0,r),.04],[point(i,h,r),.75*bins[i%n]]] as const){
                    positions.push(v.x,v.y,v.z);colors.push(1,1,1,alpha);
                }
                if(i<n){const j=i*2;indices.push(j,j+1,j+2,j+1,j+3,j+2);}
            }
            const mesh=new Mesh("perception-"+kind,this.scene),d=new VertexData();
            d.positions=positions;d.indices=indices;d.colors=colors;d.applyToMesh(mesh);
            const mat=new StandardMaterial(mesh.name+"-material",this.scene);
            mat.disableLighting=true;mat.emissiveColor=kind==="enemy"?enemySignal:lootSignal;mat.backFaceCulling=false;mat.disableDepthWrite=true;mat.alpha=.95;
            mesh.hasVertexAlpha=true;mesh.material=mat;mesh.isPickable=false;mesh.applyFog=false;this.perception.push(mesh);
        }
    }
    select(cells:MovementCell[]){
        this.clear(this.selection);
        if(cells.length<=1){this.outlines("selected-cells",cells,this.size*.98,.14,Color3.FromHexString("#D9F8FF"),.16,this.selection);return;}
        const edges=new Map<string,Vector3[]>();
        const key=(v:Vector3)=>Math.round(v.x*10000)+","+Math.round(v.z*10000);
        for(const cell of cells){
            const ring=this.ring(cell,this.size,.14);
            for(let i=0;i<6;i++){
                const from=ring[i],to=ring[i+1],id=[key(from),key(to)].sort().join("|");
                if(edges.has(id))edges.delete(id);else edges.set(id,[from,to]);
            }
        }
        const mesh=CreateGreasedLine("formation-selection",{points:[...edges.values()]},{color:Color3.FromHexString("#D9F8FF"),width:.16},this.scene);
        mesh.isPickable=false;mesh.applyFog=false;this.selection.push(mesh);
    }
    movePerception(offset:Vector3){for(const mesh of this.perception)mesh.position.copyFrom(offset);}
    beginMovement(preservePerception=false){if(!preservePerception)this.clear(this.perception);this.clear(this.occupancy);this.clear(this.selection);}
    clearAll(){this.clear(this.boundary);this.clear(this.extraction);this.clear(this.layers);this.beginMovement();}
}
