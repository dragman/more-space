import { buildRingProfile, writeRingFrame, type RingProfile } from "./perception-ring";
import { weaponEnvelopeMesh } from "./weapon-envelope-mesh";
import type { WeaponSector } from "./weapon-envelope-data";
import { referenceToWorld } from "./spatial";
import { Color3, Mesh, Scene, ShaderMaterial, StandardMaterial, Vector3, VertexData, VertexBuffer } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import { headingYaw } from "./ship-heading";
import type { MovementCell } from "./movement-trails";
import { tacticalGridData, type TacticalSnapshot } from "./tactical-grid-data";

type ToWorld=(cell:Pick<MovementCell,"q"|"r">,y?:number)=>Vector3;
const enemySignal=Color3.FromHexString("#EAB45F"),lootSignal=Color3.FromHexString("#C9A2FA");
export class TacticalGridOverlay {
    private layers:Mesh[]=[];
    private ringAnimation?:{mesh:Mesh;material:ShaderMaterial;profile:RingProfile;center:Vector3;positions:Float32Array;colors:Float32Array;active:boolean};
    private ringSignals:Pick<ReturnType<typeof tacticalGridData>,"massSignals"|"energySignals">={massSignals:[],energySignals:[]};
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
        this.clear(this.layers);this.clear(this.occupancy);
        const data=tacticalGridData(snapshot,visible,byId,spatial);
        this.ringSignals=data;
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
    private clearPerception(){this.ringAnimation=undefined;this.clear(this.perception);}
    showPerception(anchor:MovementCell|undefined,members:readonly {pos:MovementCell;visible_radius:number}[],reducedMotion:boolean){
        this.clearPerception();if(!anchor||!members.length)return;
        const center=this.world(anchor,.18),n=384;
        const offset=(cell:MovementCell)=>this.world(cell,.18).subtract(center);
        const sensors=members.map(u=>{
            const p=offset(u.pos);return {x:p.x,z:p.z,radius:referenceToWorld(u.visible_radius)};
        });
        const mass=this.ringSignals.massSignals.map(signal=>{
            const p=offset(signal.cell);return {x:p.x,z:p.z,magnitude:signal.magnitude,confidence:signal.confidence};
        });
        const now=performance.now();
        const energy=this.ringSignals.energySignals.map(signal=>{
            const p=offset(signal.cell);
            return {x:p.x,z:p.z,intensity:signal.intensity,confidence:signal.confidence,retention:signal.retention};
        });
        const profile=buildRingProfile(sensors,mass,energy,n);
        const positions=new Float32Array((n+1)*12),colors=new Float32Array((n+1)*16),indices:number[]=[];
        const active=writeRingFrame(profile,Vector3.Zero(),this.size,now,reducedMotion,positions,colors);
        for(const base of [0,(n+1)*2])for(let i=0;i<n;i++){const j=base+i*2;indices.push(j,j+2,j+1,j+1,j+2,j+3);}
        const mesh=new Mesh("perception-ring",this.scene),d=new VertexData();
        d.positions=positions;d.indices=indices;d.colors=colors;
        d.uvs=Float32Array.from({length:(n+1)*8},(_,i)=>i%2===0?(Math.floor(i/2)%2):Math.floor(i/2)<(n+1)*2?0:1);
        d.applyToMesh(mesh,true);
        const material=new ShaderMaterial("perception-ring-material",this.scene,{
            vertexSource:`
                precision highp float;
                attribute vec3 position;
                attribute vec4 color;
                attribute vec2 uv;
                uniform mat4 worldViewProjection;
                varying vec4 vColor;
                varying vec2 vRing;
                varying float vHeight;
                varying vec2 vLocal;
                void main(){vLocal=position.xz;vColor=color;vRing=uv;vHeight=position.y;gl_Position=worldViewProjection*vec4(position,1.0);}
            `,
            fragmentSource:`
                precision highp float;
                varying vec4 vColor;
                varying vec2 vRing;
                varying float vHeight;
                varying vec2 vLocal;
                uniform float scanTime;
                float noise(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
                void main(){
                    vec3 rgb=vColor.rgb;
                    float signal=clamp((max(rgb.r,max(rgb.g,rgb.b))-.45)/.55,0.0,1.0);
                    float energy=signal*clamp((rgb.r-rgb.b)*2.0,0.0,1.0);
                    float grain=noise(vec3(floor(vLocal*12.0),floor(vHeight*24.0)+floor(scanTime*12.0)*17.0));
                    float phase=vHeight*18.0-scanTime*9.0+(grain-.5)*energy*1.8;
                    float stripe=.82+.18*cos(phase);
                    float interference=1.0-(.06+.24*energy)*grain;
                    float rim=1.0-smoothstep(0.0,.45,abs(vRing.x-.5));
                    if(vRing.y>.5){
                        rgb*=stripe*interference;
                    }else{
                        rgb=mix(rgb,vec3(1.0),rim*signal*.28);
                        float fringe=(vRing.x-.5)*2.0*signal*.12;
                        rgb=clamp(rgb+vec3(fringe,0.0,-fringe),0.0,1.0);
                    }
                    gl_FragColor=vec4(rgb,vColor.a);
                }
            `
        },{attributes:["position","color","uv"],uniforms:["worldViewProjection","scanTime"],needAlphaBlending:true});
        material.setFloat("scanTime",reducedMotion?0:now*.001);
        material.backFaceCulling=false;material.disableDepthWrite=true;
        mesh.position.copyFrom(center);
        mesh.material=material;mesh.isPickable=false;mesh.applyFog=false;mesh.alwaysSelectAsActiveMesh=true;
        this.perception.push(mesh);this.ringAnimation={mesh,material,profile,center,positions,colors,active};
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
    showWeaponEnvelope(sectors:readonly WeaponSector[]){
        this.clear(this.weapons);
        const mesh=weaponEnvelopeMesh(this.scene,sectors,point=>this.world(point,.06));
        if(mesh)this.weapons.push(mesh);
    }
    animatePerception(now:number,reducedMotion:boolean){
        const animation=this.ringAnimation;if(!animation)return;
        animation.material.setFloat("scanTime",reducedMotion?0:now*.001);
        if(!animation.active)return;
        animation.active=writeRingFrame(animation.profile,Vector3.Zero(),this.size,now,reducedMotion,animation.positions,animation.colors);
        animation.mesh.updateVerticesData(VertexBuffer.PositionKind,animation.positions,false,false);
        animation.mesh.updateVerticesData(VertexBuffer.ColorKind,animation.colors,false,false);
    }
    movePerception(offset:Vector3){const ring=this.ringAnimation;if(ring)ring.mesh.position.copyFrom(ring.center).addInPlace(offset);}
    beginMovement(preservePerception=false){this.clear(this.weapons);if(!preservePerception)this.clearPerception();this.clear(this.occupancy);this.clear(this.selection);}
    clearAll(){this.ringSignals={massSignals:[],energySignals:[]};this.clear(this.extraction);this.clear(this.layers);this.beginMovement();}
}
