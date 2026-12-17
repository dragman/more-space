import { Color3, Mesh, Scene, StandardMaterial, Vector3, VertexData } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import type { MovementCell } from "./movement-trails";
import { tacticalGridData, type TacticalSnapshot } from "./tactical-grid-data";

type ToWorld=(cell:MovementCell,y?:number)=>Vector3;
const enemySignal=Color3.FromHexString("#EAB45F"),lootSignal=Color3.FromHexString("#C9A2FA");
export class TacticalGridOverlay {
    private layers:Mesh[]=[];
    private extraction:Mesh[]=[];
    private occupancy:Mesh[]=[];
    private selection:Mesh[]=[];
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
    update(snapshot:TacticalSnapshot,visible:ReadonlySet<string>,byId:ReadonlyMap<string,MovementCell>){
        this.clear(this.layers);this.clear(this.occupancy);
        const data=tacticalGridData(snapshot,visible,byId);
        // Probability has its own inset channels. Occupancy is a perimeter
        // and a subtle outer fill, leaving both signal markers readable.
        for(const [i,lo,hi] of [[0,.1,.3],[1,.3,.7],[2,.7,1.01]]){
            this.fill("enemy-belief-"+i,data.signals.filter(b=>b.enemy>=lo&&b.enemy<hi).map(b=>b.cell),this.size*.54,.072,enemySignal,.15+i*.17);
            this.fill("loot-belief-"+i,data.signals.filter(b=>b.loot>=Math.max(lo,.15)&&b.loot<hi).map(b=>b.cell),this.size*.19,.09,lootSignal,.35+i*.24,this.size*.48);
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
    beginMovement(){this.clear(this.occupancy);this.clear(this.selection);}
    clearAll(){this.clear(this.extraction);this.clear(this.layers);this.beginMovement();}
}
