import { buildMassSurface, animateMassSurface, type MassSurface } from "./mass-surface";
import { weaponEnvelopeMesh } from "./weapon-envelope-mesh";
import { referenceToWorld } from "./spatial";
import { Color3, Mesh, Scene, StandardMaterial, Vector3, VertexData, VertexBuffer } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import { headingYaw } from "./ship-heading";
import type { MovementCell } from "./movement-trails";
import { tacticalGridData, type TacticalSnapshot } from "./tactical-grid-data";

type ToWorld=(cell:MovementCell,y?:number)=>Vector3;
const enemySignal=Color3.FromHexString("#EAB45F"),lootSignal=Color3.FromHexString("#C9A2FA");
export class TacticalGridOverlay {
    private layers:Mesh[]=[];
    private massAnimation?:{mesh:Mesh;surface:MassSurface};
    private energyRipples:{mesh:Mesh;material:StandardMaterial;start:number;strength:number;radius:number;sustained:boolean}[]=[];
    private energyTurn?:number;
    private energyStarts=new Map<string,number>();
    private extraction:Mesh[]=[];
    private occupancy:Mesh[]=[];
    private selection:Mesh[]=[];
    private perception:Mesh[]=[];
    private weapons:Mesh[]=[];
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
        this.massAnimation=undefined;
        this.energyRipples=[];
        if(this.energyTurn!==snapshot.turn){this.energyStarts.clear();this.energyTurn=snapshot.turn;}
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
            const surface=buildMassSurface(data.massSignals.map(signal=>{
                const center=this.world(signal.cell,.18);
                return {x:center.x,z:center.z,height:this.size*signal.magnitude/18*signal.confidence,
                    confidence:signal.confidence,phase:signal.cell.q*2.399963+signal.cell.r*1.618034};
            }),this.size);
            if(surface.indices.length){
                const mesh=new Mesh("mass-signatures",this.scene),d=new VertexData();
                d.positions=surface.positions;d.indices=surface.indices;d.colors=surface.colors;d.applyToMesh(mesh,true);
                this.massAnimation={mesh,surface};
                mesh.alwaysSelectAsActiveMesh=true;
                const mat=new StandardMaterial(mesh.name+"-material",this.scene);
                mat.disableLighting=true;mat.emissiveColor=Color3.FromHexString("#619BAD");mat.backFaceCulling=false;mat.disableDepthWrite=true;
                mesh.hasVertexAlpha=true;mesh.material=mat;mesh.isPickable=false;mesh.applyFog=false;this.layers.push(mesh);
            }
            for(const signal of data.energySignals){
                const key=signal.cell.id+":"+signal.observed_turn;
                const start=this.energyStarts.get(key)??performance.now();
                this.energyStarts.set(key,start);
                const sustained=signal.retention>0;
                if(!sustained&&performance.now()-start>=1100)continue;
                const mesh=new Mesh("energy-ripple",this.scene),d=new VertexData();
                const positions:number[]=[],indices:number[]=[],colors:number[]=[];
                for(let i=0;i<=64;i++){
                    const a=i*Math.PI/32;
                    for(const [radius,alpha] of [[.82,0],[.94,1],[1,0]]){
                        positions.push(Math.cos(a)*radius,0,Math.sin(a)*radius);colors.push(1,1,1,alpha);
                    }
                    if(i<64){const j=i*3;indices.push(j,j+3,j+1,j+1,j+3,j+4,j+1,j+4,j+2,j+2,j+4,j+5);}
                }
                d.positions=positions;d.indices=indices;d.colors=colors;d.applyToMesh(mesh);
                const material=new StandardMaterial(mesh.name+"-material",this.scene);
                material.disableLighting=true;material.emissiveColor=Color3.FromHexString("#FFB44F");
                material.backFaceCulling=false;material.disableDepthWrite=true;
                mesh.material=material;mesh.hasVertexAlpha=true;mesh.isPickable=false;mesh.applyFog=false;
                mesh.position.copyFrom(this.world(signal.cell,.20));
                mesh.scaling.set(this.size*.3,1,this.size*.3);
                const strength=Math.min(.85,Math.log1p(signal.intensity)*.35*signal.confidence);
                material.alpha=strength;
                this.energyRipples.push({mesh,material,start,strength,sustained,radius:this.size*(2+Math.min(4,Math.log1p(signal.intensity)))});
                this.layers.push(mesh);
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
    showPerception(_snapshot:TacticalSnapshot,_visible:ReadonlySet<string>,_byId:ReadonlyMap<string,MovementCell>,anchor:MovementCell|undefined,members:readonly {pos:MovementCell;visible_radius:number}[]){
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
        const point=(i:number,h:number,r:number)=>new Vector3(center.x+Math.cos(i*2*Math.PI/n)*r,center.y+h,center.z+Math.sin(i*2*Math.PI/n)*r);
        const ring=CreateGreasedLine("perception-ring",{points:[Array.from({length:n+1},(_,i)=>point(i,0,radii[i%n]))]},{color:Color3.FromHexString("#619BAD"),width:.055},this.scene);
        ring.isPickable=false;ring.applyFog=false;this.perception.push(ring);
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
    showWeaponEnvelope(cells:readonly {cell:MovementCell;damage:number}[]){
        this.clear(this.weapons);
        const byCoord=new Map(cells.map(({cell})=>[cell.q+":"+cell.r,cell]));
        const mesh=weaponEnvelopeMesh(this.scene,cells.map(({cell,damage})=>({q:cell.q,r:cell.r,damage})),
            ({q,r})=>this.world(byCoord.get(q+":"+r)!,.06));
        if(mesh)this.weapons.push(mesh);
    }
    animateMass(now:number,reducedMotion:boolean){
        for(const ripple of this.energyRipples){
            const elapsed=Math.max(0,now-ripple.start);
            const t=ripple.sustained?(elapsed%2400)/2400:Math.min(1,elapsed/1100);
            const radius=reducedMotion?ripple.radius*.5:this.size*.3+ripple.radius*t;
            ripple.mesh.scaling.set(radius,1,radius);
            ripple.material.alpha=ripple.strength*(ripple.sustained?.25+.75*(1-t)**2:(1-t)**2);
            ripple.mesh.setEnabled(t<1);
        }
        const animation=this.massAnimation;if(!animation||reducedMotion)return;
        animateMassSurface(animation.surface,now);
        animation.mesh.updateVerticesData(VertexBuffer.PositionKind,animation.surface.positions,false,false);
    }
    movePerception(offset:Vector3){for(const mesh of this.perception)mesh.position.copyFrom(offset);}
    beginMovement(preservePerception=false){this.clear(this.weapons);if(!preservePerception)this.clear(this.perception);this.clear(this.occupancy);this.clear(this.selection);}
    clearAll(){this.massAnimation=undefined;this.energyRipples=[];this.energyStarts.clear();this.energyTurn=undefined;this.clear(this.extraction);this.clear(this.layers);this.beginMovement();}
}
