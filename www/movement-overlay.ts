import { hexPerimeter } from "./hex-perimeter";
import { movementSteps } from "./spatial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder.js";
import type { PlannedRoute } from "./formation-orders";
import type { MovementCell, MovementTrail } from "./movement-trails";

type OverlayLine = ReturnType<typeof CreateGreasedLine>;
type ToWorld = (cell: MovementCell, y?: number) => Vector3;
const AMBER = new Color3(1,.72,.24);
const CYAN = new Color3(.22,.87,1);
const HOSTILE = new Color3(1,.32,.27);

export class MovementOverlay {
    private orders: OverlayLine[] = [];
    private trails: OverlayLine[] = [];
    private routeSteps = new Map<number,OverlayLine[][]>();
    constructor(private scene: Scene, private world: ToWorld, private hexSize: number) {}

    private clear(lines: OverlayLine[]) {
        for (const line of lines) line.dispose(false,true);
        lines.length = 0;
    }

    private line(name: string, points: Vector3[], color: Color3, width: number,
        target: OverlayLine[], options: { dashCount?: number; widths?: number[] } = {}) {
        const line = CreateGreasedLine(name,{points,widths:options.widths},{
            color,width,useDash:options.dashCount !== undefined,
            dashCount:options.dashCount ?? 1,dashRatio:.45,
        },this.scene);
        line.isPickable=false;
        line.applyFog=false;
        target.push(line);
    }

    private ring(center: Vector3, radius: number, sides: number, phase = 0) {
        return Array.from({length:sides+1},(_,i)=>{
            const a=phase+2*Math.PI*i/sides;
            return center.add(new Vector3(Math.cos(a)*radius,0,Math.sin(a)*radius));
        });
    }

    setOrders(orders: readonly {unitId:number;from:MovementCell;to:MovementCell}[]) {
        this.clear(this.orders);
        for (const order of orders) {
            const from=this.world(order.from,.16), to=this.world(order.to,.16);
            const delta=to.subtract(from), length=delta.length();
            if(length<.01)continue;
            const direction=delta.scale(1/length), sideways=new Vector3(-direction.z,0,direction.x);
            const name="order-"+order.unitId;
            // This is intent, not a prediction of the resolved route.
            this.line(name,[from,to],AMBER,.12,this.orders,{dashCount:Math.max(3,Math.ceil(length/.9))});
            const tip=to.subtract(direction.scale(.25));
            const tail=tip.subtract(direction.scale(.8));
            this.line(name+"-arrow",[tail.add(sideways.scale(.4)),tip,tail.subtract(sideways.scale(.4))],AMBER,.13,this.orders);
            this.line(name+"-destination",this.ring(to,this.hexSize*.87,6,Math.PI/6),AMBER,.11,this.orders);
        }
    }

    setRoutes(routes: readonly PlannedRoute[]) {
        this.clear(this.orders);this.routeSteps.clear();
        for(const {unitIds,route} of routes){
            let from=route.origin,firstTurn=true;
            const firstLeg:OverlayLine[][]=[];this.routeSteps.set(unitIds[0],firstLeg);
            const name="route-"+unitIds[0],speed=Math.max(1,movementSteps(route.movement_range));
            for(const [legIndex,leg] of route.legs.entries()){
                const label=name+"-"+legIndex;
                if(leg.steps===null){
                    const to=this.world(leg.target,.18);
                    this.line(label+"-blocked",this.ring(to,this.hexSize*.85,6,Math.PI/6),HOSTILE,.15,this.orders);
                    break;
                }
                for(const [i,step] of leg.steps.entries()){
                    const start=this.orders.length;
                    const to=this.world(step.cell,.18), immediate=firstTurn&&i<speed;
                    const color=step.uncertain?new Color3(.61,.59,.48):AMBER;
                    this.line(label+"-"+i,[this.world(from,.18),to],color,immediate?.17:.10,this.orders,
                        immediate&&!step.uncertain?{}:{dashCount:3});
                    if((i+1)%speed===0||i===leg.steps.length-1){
                        this.line(label+"-turn-"+i,this.ring(to,this.hexSize*(i===leg.steps.length-1?.72:.24),6,Math.PI/6),color,.10,this.orders);
                    }
                    if(i===leg.steps.length-1&&step.occupied_cells){
                        const edges=hexPerimeter(step.occupied_cells,body=>this.ring(this.world(body,.19),this.hexSize,6,Math.PI/6));
                        if(edges.length){
                            const mesh=CreateGreasedLine(label+"-hull",{points:edges},{color,width:.09},this.scene);
                            mesh.isPickable=false;mesh.applyFog=false;this.orders.push(mesh);
                        }
                    }
                    if(legIndex===0)firstLeg.push(this.orders.slice(start));
                    from=step.cell;
                }
                if(leg.steps.length)firstTurn=false;
            }
        }
    }

    consumeRouteSteps(unitId:number,count:number){
        const steps=this.routeSteps.get(unitId)??[];
        for(let i=0;i<Math.min(count,steps.length);i++)for(const mesh of steps[i])if(mesh.isEnabled())mesh.setEnabled(false);
    }

    setTrails(trails: readonly MovementTrail[]) {
        this.clear(this.trails);
        for (const [i,trail] of trails.entries()) {
            const color=trail.friendly?CYAN:HOSTILE;
            const points=trail.cells.map(c=>this.world(c,.24));
            if(points.length<2)continue;
            const name="last-move-"+trail.unitId+"-"+i;
            // Taper towards the old location. Use two width values per vertex,
            // one for each side of the GreasedLine.
            const widths=points.flatMap((_,j)=>{
                const width=.32+.68*j/(points.length-1);
                return [width,width];
            });
            this.line(name,points,color,.22,this.trails,{widths});
            this.line(name+"-origin",this.ring(points[0],this.hexSize*.27,18),color,.085,this.trails);
        }
    }
}
