import { ArcRotateCamera, Axis, Color3, Color4, Engine, GlowLayer, HemisphericLight, Mesh, MeshBuilder, Matrix, Plane, Scene, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder";
import initWasm, { init_campaign, campaign_deploy, campaign_revision, campaign_submit, hex_window, generate_universe } from "../pkg/more_space.js";
import { createPreviewEnvironment } from "./preview-environment";
import { describeEnvironment, EnvironmentDescriptor, EnvironmentKind, Universe } from "./environment-descriptor";
import { MovementOverlay } from "./movement-overlay";
import { collectMovementTrails } from "./movement-trails";
import { buildMovementTracks, coverageChanges, MOVE_STEP_MS, COVERAGE_FADE_MS, movementDuration, sampleMovement, MovementStep, MovementTrack } from "./movement-playback";
import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";
import { CampaignUI } from "./campaign-ui";
import { ShipModels } from "./ship-models";
import { campaignMessages, deploymentEnvironment, orderSegments, reconcileOrders } from "./campaign-presentation";
import { TacticalGridOverlay } from "./tactical-grid-overlay";
import { edgeIndicator } from "./tactical-grid-data";
import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { TeamView } from "./bindings/TeamView";
import type { TeamTurnIntent } from "./bindings/TeamTurnIntent";
import type { CommandReply } from "./bindings/CommandReply";

type Cell = { id:string; q:number; r:number };
type Unit = {id:number; team_id:number; archetype:string; hp:number; movement_range:number; visible_radius:number; heading:HexHeading; inventory_used:number; inventory_slots:number; pos:Cell};
type Log = {teams:TeamView[]; beliefs:TeamBeliefView[]; events:({type:string}|MovementStep)[];turn:number; grid_radius:number; units:Unit[]; loot:{pos:Cell;claimed:boolean}[]; exits:{pos:Cell}[]};
const HEX_SIZE=2.3;
const canvas=document.querySelector<HTMLCanvasElement>("#scene")!;
const status=document.querySelector<HTMLElement>("#status")!;
const hover=document.querySelector<HTMLElement>("#hover")!;
const button=(id:string)=>document.querySelector<HTMLButtonElement>("#"+id)!;
const unwrap=<T,>(json:string):T=>{const r=JSON.parse(json);if(!r.ok)throw Error(JSON.stringify(r));return r.value;};
const world=(p:Pick<Cell,"q"|"r">,y=0)=>new Vector3(HEX_SIZE*Math.sqrt(3)*(p.q+p.r/2),y,HEX_SIZE*1.5*p.r);
const distance=(a:Cell,b:Cell)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
const key=(q:number,r:number)=>q+","+r;

function startScene(initial:Log,deploymentSeed:bigint,env:EnvironmentDescriptor,campaign?:CampaignUI):()=>void {
let log=initial;
const listeners=new AbortController();
const signal=listeners.signal;
for(const key of Object.keys(canvas.dataset))delete canvas.dataset[key];
const fleetPanel=document.getElementById("fleetPanel");
const fleetList=document.getElementById("unitList");
const deploymentNames=new Map(campaign?.deployment?.ships.map(s=>[s.unit_id,s.ship_id])??[]);
let queueMode=false;
hover.textContent="";
document.getElementById("queueBtn")?.setAttribute("aria-pressed","false");
const element=(id:string)=>document.getElementById(id);
const setText=(id:string,text:string)=>{const e=element(id);if(e)e.textContent=text;};
const disable=(id:string,value:boolean)=>{const e=element(id) as HTMLButtonElement|null;if(e)e.disabled=value;};
const cells=(JSON.parse(hex_window(0,0,log.grid_radius)).cells as Cell[]);
const byCoord=new Map(cells.map(c=>[key(c.q,c.r),c]));
const byId=new Map(cells.map(c=>[c.id,c]));

const params=new URLSearchParams(location.search);
const lite=params.has("lite");
const engine=new Engine(canvas,!lite,{preserveDrawingBuffer:true,stencil:true});
if(lite)engine.setHardwareScalingLevel(2);
const scene=new Scene(engine);
const shipModels=new ShipModels(scene);
let modelsSettled=false;
scene.clearColor=new Color4(.02,.04,.08,1);
scene.fogMode=Scene.FOGMODE_EXP2;scene.fogDensity=.0005;scene.fogColor=new Color3(.02,.04,.08);scene.fogStart=2000;
const cam=new ArcRotateCamera("hex-cam",Math.PI/2,Math.PI/3.2,28,Vector3.Zero(),scene);
cam.lowerRadiusLimit=7;cam.upperRadiusLimit=120;cam.lowerBetaLimit=.65;cam.upperBetaLimit=Math.PI/2.05;
cam.allowUpsideDown=false;cam.panningAxis=new Vector3(1,0,1);cam.panningSensibility=850;cam.minZ=.1;cam.maxZ=18000;
cam.inputs.removeByType("ArcRotateCameraMouseWheelInput");cam.inputs.removeByType("ArcRotateCameraKeyboardMoveInput");cam.attachControl(canvas,true);
const light=new HemisphericLight("light",Vector3.Up(),scene);light.intensity=.32;light.groundColor=new Color3(.04,.07,.12);
if(!lite){const glow=new GlowLayer("hex-glow",scene,{blurKernelSize:32});glow.intensity=.1;}

setText("expeditionTitle",env.location);
canvas.dataset.deploymentSeed=String(deploymentSeed);
createPreviewEnvironment(scene,env,lite);
canvas.dataset.environment=env.kind;
canvas.dataset.location=env.location;
const material=(name:string,color:Color3)=>{const m=new StandardMaterial(name,scene);m.diffuseColor=color;m.specularColor=new Color3(.25,.25,.25);return m;};
const hullMat=material("hull",new Color3(.57,.66,.76));const panelMat=material("panel",new Color3(.14,.23,.34));
const ownedMat=material("friendly",new Color3(.12,.8,.54));ownedMat.emissiveColor=new Color3(.02,.28,.15);
const salvageMat=material("salvage",new Color3(.85,.63,.25));salvageMat.emissiveColor=new Color3(.25,.13,.01);
const enemyMat=material("hostile",new Color3(.8,.2,.2));enemyMat.emissiveColor=new Color3(.25,.02,.02);
let selected=0;let visible=new Set<string>();let orders=new Map<number,string[]>();let units=new Map<number,TransformNode>();
let sensorGrid:Mesh|null=null,planningGrid:Mesh|null=null,highlight:Mesh|null=null;let extras:Mesh[]=[];let lastHover="";
const friendly=()=>log.units.filter(u=>u.hp>0&&u.team_id===0);
const coverage=(snapshot:Log)=>new Set(cells.filter(c=>snapshot.units.some(u=>u.hp>0&&u.team_id===0&&distance(c,u.pos)<=u.visible_radius)).map(c=>c.id));
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)").matches;
type GridFade={common:Mesh|null;leaving:Mesh|null;entering:Mesh|null;start:number};
type Playback={resolved:Log;previousUnits:Unit[];beforeVisible:Set<string>;afterVisible:Set<string>;tracks:MovementTrack[];start:number;duration:number;fade?:GridFade};
let playback:Playback|null=null;
const movementOverlay=new MovementOverlay(scene,world,HEX_SIZE);
const tacticalOverlay=new TacticalGridOverlay(scene,world,HEX_SIZE);
const edgeButton=document.createElement("button");
edgeButton.className="selection-edge";edgeButton.hidden=true;
edgeButton.setAttribute("aria-label","Focus off-screen selected ship");
edgeButton.innerHTML='<span class="selection-edge-arrow" aria-hidden="true">➤</span>';
document.body.append(edgeButton);
edgeButton.onclick=()=>focus(selected);
const legend=element("tacticalLegend");
function updateSelectionHighlight(){
 const u=friendly().find(u=>u.id===selected);
 tacticalOverlay.select(u?[u.pos]:[]);
 canvas.dataset.selected=String(u?.id??0);
 canvas.dataset.selectedCell=u?.pos.id??"";
 disable("focusSelection",!u||!!playback);
}
function updateTacticalGrid(){
 const data=tacticalOverlay.update(log,visible,byId);
 updateSelectionHighlight();
 canvas.dataset.occupancyCount=String(data.occupancy.length);
 canvas.dataset.signalCount=String(data.signals.length);
 if(params.has("test"))canvas.dataset.testOccupancy=JSON.stringify(data.occupancy.map(o=>({id:o.unitId,team:o.teamId,cell:o.cell.id})));
 if(legend){
  legend.replaceChildren();
  for(const id of new Set(data.occupancy.map(o=>o.teamId))){
   const team=log.teams?.find(t=>t.id===id);
   const label=document.createElement("span");label.textContent=(id===0?"● ":"◇ ")+(team?.name??(id===0?"Friendly":"Hostile"))+(id===0?" (own)":"");
   if(team)label.style.color="rgb("+team.color.r+","+team.color.g+","+team.color.b+")";
   legend.append(label);
  }
 }
}
function updateEdgeIndicator(){
 const root=units.get(selected);
 if(!root||playback){edgeButton.hidden=true;return;}
 const rect=canvas.getBoundingClientRect();
 if(!rect.width||!rect.height){edgeButton.hidden=true;return;}
 const point=root.position;
 const behind=Vector3.Dot(point.subtract(cam.position),cam.getForwardRay().direction)<=0;
 const projected=Vector3.Project(point,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));
 const edge=edgeIndicator(projected.x*rect.width/engine.getRenderWidth(),projected.y*rect.height/engine.getRenderHeight(),rect.width,rect.height,behind);
 edgeButton.hidden=!edge;
 if(edge){
  edgeButton.style.left=(rect.left+edge.x)+"px";edgeButton.style.top=(rect.top+edge.y)+"px";
  (edgeButton.firstElementChild as HTMLElement).style.transform="rotate("+edge.angle+"rad)";
 }
}

function updateOrders(){
 const queued=orderSegments(orders,friendly(),byId);
 movementOverlay.setOrders(playback?[]:queued);
 canvas.dataset.orderCount=String(queued.length);
 const chosen=orders.get(selected)?.[0];
 if(chosen!==undefined)canvas.dataset.order=chosen;else delete canvas.dataset.order;
 button("endTurn").disabled=playback!==null||!friendly().length||(!campaign&&queued.length===0)||Boolean(campaign?.deployment?.ready);
 disable("holdBtn",!!playback||!orders.has(selected));
 disable("queueBtn",!!playback||!friendly().length);
 disable("settleBtn",!!playback);disable("abandonBtn",!!playback);
 renderFleet();
}
function selectionStatus(){
 const u=friendly().find(s=>s.id===selected);if(!u){status.textContent="Select a friendly ship";return;}
 const id=orders.get(selected)?.[0], target=id===undefined?undefined:byId.get(id);
 status.textContent=target?"Move target: "+target.q+", "+target.r+" · "+distance(u.pos,target)+" hexes · "+u.movement_range+" per turn · tap target again to clear":"Selected "+u.archetype+" · click a destination";
}
function renderFleet(){
 if(!fleetList||!campaign)return;
 fleetList.replaceChildren();
 const d=campaign.deployment;
 const own=friendly().filter(u=>d?.ships.some(ship=>ship.unit_id===u.id));
 setText("fleetSummary",own.length+" active");
 setText("fleetOutcomes",[d?.returned.length?"Extracted: "+d.returned.map(id=>"#"+id).join(", "):"",d?.destroyed.length?"Lost: "+d.destroyed.map(id=>"#"+id).join(", "):""].filter(Boolean).join(" · "));
 for(const u of own){
  const ship=d!.ships.find(x=>x.unit_id===u.id)!;
  const row=document.createElement("button");row.className="fleet-row";row.dataset.shipId=String(ship.ship_id);row.dataset.unitId=String(u.id);row.disabled=!!playback;
  row.setAttribute("aria-pressed",String(u.id===selected));
  const head=document.createElement("span");head.className="fleet-row-head";head.textContent=u.archetype+" #"+ship.ship_id+" · "+(orders.get(u.id)?.length?"Moving ("+orders.get(u.id)!.length+")":"Idle");
  const bar=document.createElement("span");bar.className="hull-track";const fill=document.createElement("span");fill.className="hull-fill";const ratio=Math.max(0,Math.min(1,u.hp/ship.max_hp));fill.style.width=ratio*100+"%";fill.style.background=ratio<.33?"#f26363":ratio<.66?"#f4c97a":"#81eca2";bar.append(fill);
  const detail=document.createElement("span");detail.className="fleet-row-detail";detail.textContent="Hull "+u.hp+"/"+ship.max_hp+" · Cargo "+u.inventory_used+"/"+u.inventory_slots;
  const cargo=document.createElement("span");cargo.className="fleet-row-detail";cargo.textContent=ship.cash_cargo+" CR · "+ship.modules.length+" modules unsecured";
  row.append(head,bar,detail,cargo);row.onclick=()=>{activateShip(u.id);if(matchMedia("(pointer:coarse)").matches)setFleetOpen(false);};fleetList.append(row);
 }
}
function setFleetOpen(open:boolean){if(fleetPanel)fleetPanel.hidden=!open;element("fleetToggleBtn")?.setAttribute("aria-expanded",String(open));engine.resize();}
function showCombat(events:Log["events"]){
 const notice=element("combatNotice");if(!notice)return;
 const messages=campaignMessages(events,deploymentNames);
 notice.textContent=messages.join("\n");notice.hidden=!messages.length;
}
const loops=(locations:Cell[])=>locations.map(c=>{const center=world(c,.02);return Array.from({length:7},(_,i)=>{const a=Math.PI/6+i*Math.PI/3;return center.add(new Vector3(Math.cos(a)*HEX_SIZE,0,Math.sin(a)*HEX_SIZE));});});
const makeGrid=(name:string,locations:Cell[],color:Color3,width:number)=>{if(!locations.length)return null;const m=CreateGreasedLine(name,{points:loops(locations)},{color,width},scene);m.isPickable=false;m.applyFog=true;return m;};
const coverageMesh=(name:string,ids:ReadonlySet<string>)=>makeGrid(name,cells.filter(c=>ids.has(c.id)),new Color3(.17,.40,.58),.038);
const recalc=(rebuildGrid=true)=>{
 visible=coverage(log);
 if(rebuildGrid){sensorGrid?.dispose(false,true);sensorGrid=coverageMesh("sensor-coverage",visible);}
 for(const m of extras)m.dispose();extras=[];
 for(const node of log.loot.filter(l=>!l.claimed&&visible.has(l.pos.id))){
  const m=MeshBuilder.CreateSphere("salvage",{diameter:.35,segments:8},scene);m.position=world(node.pos,.18);m.material=salvageMat;m.isPickable=false;extras.push(m);
 }
 for(const x of log.exits){const m=MeshBuilder.CreateCylinder("extraction",{height:.06,diameter:.8,tessellation:3},scene);m.position=world(x.pos,.05);m.material=ownedMat;m.isPickable=false;extras.push(m);}
 for(const [id,u] of units){if(!log.units.some(s=>s.id===id&&s.hp>0&&(s.team_id===0||visible.has(s.pos.id)))){u.dispose();units.delete(id);}}
 for(const u of log.units.filter(u=>u.hp>0&&(u.team_id===0||visible.has(u.pos.id)))){
  let root=units.get(u.id);if(!root){
   root=new TransformNode("unit-"+u.id,scene);units.set(u.id,root);
   if(!shipModels.attach(root,u.archetype,u.team_id===0)){
   const length=u.archetype==="scout"?1.48:3.78;const width=length*.43;
   const body=MeshBuilder.CreateCylinder("placeholder-keel",{height:length,diameterTop:width*.3,diameterBottom:width,tessellation:4},scene);
   body.rotation.x=Math.PI/2;body.scaling.z=.4;body.parent=root;body.material=hullMat;body.isPickable=false;
   for(const side of [-1,1]){const nacelle=MeshBuilder.CreateBox("nacelle",{width:width*.32,height:width*.33,depth:length*.56},scene);nacelle.position.set(side*width*.46,0,-length*.19);nacelle.parent=root;nacelle.material=panelMat;nacelle.isPickable=false;}
   const bridge=MeshBuilder.CreateBox("bridge",{width:width*.5,height:width*.3,depth:length*.2},scene);bridge.position.set(0,width*.2,length*.18);bridge.parent=root;bridge.material=u.team_id===0?ownedMat:enemyMat;bridge.isPickable=false;
   }
  }
  root.position.copyFrom(world(u.pos,.35));
  root.rotation.y=headingYaw(u.heading);
 }
 updateTacticalGrid();
 canvas.dataset.visibleCells=String(visible.size);canvas.dataset.shipCount=String(units.size);canvas.dataset.turn=String(log.turn);

 document.querySelector("#turn")!.textContent="Turn "+log.turn;
 status.textContent=visible.size+" visible hexes · "+friendly().length+" friendly ships";
};
function pick(x:number,y:number):Cell|undefined{
 const rect=canvas.getBoundingClientRect();const ray=scene.createPickingRay(x-rect.left,y-rect.top,Matrix.Identity(),cam);const t=ray.intersectsPlane(new Plane(0,1,0,0));
 if(t===null||t<0)return;const p=ray.origin.add(ray.direction.scale(t));const q=(Math.sqrt(3)/3*p.x-p.z/3)/HEX_SIZE,r=(2/3*p.z)/HEX_SIZE,s=-q-r;
 let a=Math.round(q),b=Math.round(r),c=Math.round(s);const dq=Math.abs(a-q),dr=Math.abs(b-r),ds=Math.abs(c-s);if(dq>dr&&dq>ds)a=-b-c;else if(dr>ds)b=-a-c;
 return byCoord.get(key(a,b));
}
function mark(c:Cell|undefined){
 if(playback&&c)return;
 const id=c?.id??"";if(id===lastHover)return;lastHover=id;
 planningGrid?.dispose(false,true);planningGrid=null;highlight?.dispose(false,true);highlight=null;
 if(!c){hover.textContent="";return;}
 const belief=log.beliefs?.find(b=>b.team_id===0)?.cells.find(b=>b.cell_id===c.id);
 hover.textContent="q "+c.q+" · r "+c.r+(visible.has(c.id)?" · in sensor range":" · outside visual range")+
  (belief?" · enemy "+Math.round(belief.enemy*100)+"% · salvage "+Math.round(belief.loot*100)+"%":"");
 highlight=makeGrid("hover",[c],new Color3(.85,.98,1),.14);
 if(document.querySelector<HTMLInputElement>("#hoverGrid")!.checked&&!visible.has(c.id))planningGrid=makeGrid("planning",cells.filter(p=>distance(c,p)<=2&&!visible.has(p.id)),new Color3(.14,.25,.34),.045);
}
function selectShip(id:number){
 if(playback||!friendly().some(s=>s.id===id))return;
 selected=id;
 element("scout")?.setAttribute("aria-pressed",String(id===1));element("dread")?.setAttribute("aria-pressed",String(id===2));
 updateSelectionHighlight();updateOrders();selectionStatus();
}
function focus(id:number){
 const u=friendly().find(s=>s.id===id);if(playback||!u)return;
 selectShip(id);cam.target.copyFrom(world(u.pos));cam.radius=20;
}
let lastActivation:{id:number;time:number}|undefined;
function activateShip(id:number){
 const now=performance.now();
 if(lastActivation?.id===id&&now-lastActivation.time<=325){lastActivation=undefined;focus(id);}
 else{lastActivation={id,time:now};selectShip(id);}
}
let down:{x:number;y:number;id:number}|undefined;
const pointers=new Set<number>();
let multiTouch=false;
canvas.addEventListener("pointerdown",e=>{
 pointers.add(e.pointerId);if(playback){down=undefined;return;}if(pointers.size>1){multiTouch=true;down=undefined;return;}
 down={x:e.clientX,y:e.clientY,id:e.pointerId};
},{signal});
canvas.addEventListener("pointercancel",e=>{pointers.delete(e.pointerId);down=undefined;if(!pointers.size)multiTouch=false;},{signal});
canvas.addEventListener("contextmenu",e=>e.preventDefault(),{signal});
canvas.addEventListener("pointermove",e=>mark(pick(e.clientX,e.clientY)),{signal});
canvas.addEventListener("pointerleave",()=>mark(undefined),{signal});
canvas.addEventListener("pointerup",e=>{
 pointers.delete(e.pointerId);
 if(multiTouch){if(!pointers.size)multiTouch=false;down=undefined;return;}
 if(!down||down.id!==e.pointerId||Math.hypot(e.clientX-down.x,e.clientY-down.y)>6){down=undefined;return;}
 down=undefined;if(playback)return;const c=pick(e.clientX,e.clientY);if(!c)return;
 const u=friendly().find(u=>u.pos.id===c.id);if(u){activateShip(u.id);return;}
 lastActivation=undefined;
 if(!friendly().some(u=>u.id===selected))return;
 const queue=orders.get(selected)??[];
 if(campaign&&(queueMode||e.shiftKey)){if(queue.at(-1)!==c.id)orders.set(selected,[...queue,c.id]);}
 else if(queue.length===1&&queue[0]===c.id)orders.delete(selected);
 else orders.set(selected,[c.id]);
 updateOrders();selectionStatus();
},{signal});
window.addEventListener("keydown",e=>{
 if(playback)return;
 if(e.key.toLowerCase()==="h"||(e.key==="Escape"&&orders.has(selected))){orders.delete(selected);updateOrders();selectionStatus();}
 else if(e.key==="Escape"){selected=0;updateSelectionHighlight();updateOrders();selectionStatus();}
},{signal});
canvas.addEventListener("wheel",e=>{e.preventDefault();if(e.ctrlKey||e.metaKey){cam.radius=Math.max(7,Math.min(120,cam.radius*Math.exp(e.deltaY*.003)));return;}const dx=cam.getDirection(Axis.X);dx.y=0;dx.normalize();const dz=cam.getDirection(Axis.Z);dz.y=0;dz.normalize();cam.target.addInPlace(dx.scale(e.deltaX*cam.radius*.001)).addInPlace(dz.scale(-e.deltaY*cam.radius*.001));},{passive:false,signal});
if(element("focusSelection"))button("focusSelection").onclick=()=>focus(selected);
if(element("scout"))button("scout").onclick=()=>focus(1);
if(element("dread"))button("dread").onclick=()=>focus(2);
if(element("holdBtn"))button("holdBtn").onclick=()=>{if(!playback){orders.delete(selected);updateOrders();selectionStatus();}};
if(element("queueBtn"))button("queueBtn").onclick=()=>{if(!playback){queueMode=!queueMode;button("queueBtn").setAttribute("aria-pressed",String(queueMode));}};
if(element("fleetToggleBtn"))button("fleetToggleBtn").onclick=()=>setFleetOpen(!!fleetPanel?.hidden);
if(campaign)setFleetOpen(!matchMedia("(pointer:coarse)").matches);
button("overview").onclick=()=>{cam.target.set(0,0,0);cam.radius=100;};
button("zoomIn").onclick=()=>{cam.radius=Math.max(7,cam.radius/1.6);};button("zoomOut").onclick=()=>{cam.radius=Math.min(120,cam.radius*1.6);};
function setResolvedTrails(p:Playback){
 const trails=collectMovementTrails(p.resolved.events??[],p.previousUnits,p.beforeVisible,p.afterVisible);
 movementOverlay.setTrails(trails);
 canvas.dataset.trailCount=String(trails.length);
 canvas.dataset.friendlyTrailCount=String(trails.filter(t=>t.friendly).length);
 canvas.dataset.friendlyTrailSteps=String(trails.filter(t=>t.friendly).reduce((n,t)=>n+t.cells.length-1,0));
}
function finishPlayback(p:Playback){
 if(p.fade)for(const mesh of [p.fade.common,p.fade.leaving,p.fade.entering])mesh?.dispose(false,true);
 sensorGrid?.dispose(false,true);
 sensorGrid=coverageMesh("sensor-coverage",visible);
 playback=null;
 canvas.dataset.playing="false";
 canvas.dataset.playbackPhase="idle";
 disable("scout",false);disable("dread",false);
 if(campaign){
  campaign.refresh();reconcileOrders(orders,friendly());
  if(!friendly().some(u=>u.id===selected)){selected=friendly()[0]?.id??0;canvas.dataset.selected=String(selected);}
  showCombat(p.resolved.events);
 }
 updateSelectionHighlight();updateOrders();
 status.textContent=campaign?.deployment?.ready?"All deployed ships resolved. Settle expedition.":visible.size+" visible hexes · "+friendly().length+" friendly ships";
}
function tickPlayback(now:number){
 const p=playback;if(!p)return;
 if(!p.fade){
  const elapsed=now-p.start;
  const stepMs=reducedMotion?0:MOVE_STEP_MS;
  for(const track of p.tracks){
   const root=units.get(track.unitId);if(!root)continue;
   const pose=sampleMovement(track,elapsed,stepMs);
   root.position.copyFrom(world(pose,.35));root.rotation.y=pose.yaw;
  }
  if(elapsed<p.duration)return;
  // Reconcile to the canonical snapshot once motion finishes. Keep the old
  // grid until its world-aligned coverage subsets are ready to fade.
  log=p.resolved;recalc(false);setResolvedTrails(p);
  const diff=coverageChanges(p.beforeVisible,p.afterVisible);
  if(reducedMotion||(!diff.entering.size&&!diff.leaving.size)){finishPlayback(p);return;}
  sensorGrid?.dispose(false,true);sensorGrid=null;
  p.fade={common:coverageMesh("sensor-common",diff.common),leaving:coverageMesh("sensor-leaving",diff.leaving),entering:coverageMesh("sensor-entering",diff.entering),start:now};
  if(p.fade.entering)p.fade.entering.visibility=0;
  canvas.dataset.playbackPhase="coverage";
  status.textContent="Updating sensor coverage…";
 }
 const t=Math.min(1,Math.max(0,(now-p.fade.start)/COVERAGE_FADE_MS));
 if(p.fade.leaving)p.fade.leaving.visibility=1-t;
 if(p.fade.entering)p.fade.entering.visibility=t;
 if(t>=1)finishPlayback(p);
}
let command=1n;
button("endTurn").onclick=()=>{
 if(playback)return;
 try{
  const previousUnits=log.units,beforeVisible=new Set(visible);
  const intent:TeamTurnIntent={unit_intents:friendly().map(u=>orders.has(u.id)?{type:"move",unit_id:u.id,to_cell_id:Number(orders.get(u.id)![0])}:{type:"hold",unit_id:u.id})};
  const reply=campaign?campaign.submit(command++,intent):unwrap<CommandReply>(campaign_submit(command++,BigInt(unwrap<string>(campaign_revision())),JSON.stringify(intent)));
  if(reply.status==="rejected"){status.textContent="Command rejected: "+reply.reason;return;}
  if(!reply.resolved_turn){status.textContent="Turn did not resolve";return;}
  const resolved=reply.resolved_turn as unknown as Log,afterVisible=coverage(resolved);
  const tracks=buildMovementTracks(resolved.events??[],previousUnits,beforeVisible,afterVisible);
  mark(undefined);
  playback={resolved,previousUnits,beforeVisible,afterVisible,tracks,start:performance.now(),duration:movementDuration(tracks,reducedMotion?0:MOVE_STEP_MS)};
  if(!campaign)orders.clear();updateOrders();movementOverlay.setTrails([]);
  tacticalOverlay.beginMovement();disable("focusSelection",true);
  canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
  canvas.dataset.playing="true";canvas.dataset.playbackPhase="movement";
  canvas.dataset.playbackDuration=String(playback.duration);
  disable("scout",true);disable("dread",true);
  status.textContent="Resolving movement…";
 }catch(error){status.textContent="Unable to resolve turn: "+String(error);}
};
canvas.dataset.playing="false";canvas.dataset.playbackPhase="idle";
canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
const notice=element("combatNotice");if(notice){notice.hidden=true;notice.textContent="";}
recalc();updateOrders();focus(campaign?(friendly()[0]?.id??0):2);
canvas.dataset.modelsLoaded="0";
void shipModels.load().then(count=>{
 if(signal.aborted)return;
 for(const [id,root] of units){
  const unit=log.units.find(u=>u.id===id);
  if(unit&&!root.metadata?.shipModel)shipModels.attach(root,unit.archetype,unit.team_id===0);
 }
 canvas.dataset.modelsLoaded=String(count);
 modelsSettled=true;
});
let ready=false;
engine.runRenderLoop(()=>{
 try{tickPlayback(performance.now());}
 catch(error){
  console.error("Movement playback failed",error);
  const failed=playback;
  if(failed){
   log=failed.resolved;recalc(false);setResolvedTrails(failed);finishPlayback(failed);
  }
  canvas.dataset.error=String(error);
 }
 scene.render();
 updateEdgeIndicator();
 canvas.dataset.camera=[cam.alpha,cam.beta,cam.radius,cam.target.x,cam.target.z].join(":");
 if(!ready&&modelsSettled&&scene.isReady()){ready=true;canvas.dataset.ready="true";}
 // Expose a projected, adjacent destination only in the test harness.
 if(params.has("test")){
   canvas.dataset.testModels=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>[id,root.metadata?.shipModel??"placeholder"])));
   canvas.dataset.testModelForward=JSON.stringify(Object.fromEntries([...units].flatMap(([id,root])=>{
    const nose=root.getDescendants(false,n=>n.name.endsWith("NoseReference"))[0];
    if(!(nose instanceof TransformNode))return [];
    nose.computeWorldMatrix(true);root.computeWorldMatrix(true);
    const delta=nose.getAbsolutePosition().subtract(root.getAbsolutePosition()).normalize();
    return [[id,{x:delta.x,z:delta.z}]];
   })));
   canvas.dataset.testHeadings=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>[id,root.rotation.y])));
   const u=friendly().find(s=>s.id===selected);
   const target=u&&cells.find(c=>distance(c,u.pos)===1&&!log.units.some(s=>s.hp>0&&s.pos.id===c.id));
   const project=(target:Cell)=>{const pos=Vector3.Project(world(target),Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));const rect=canvas.getBoundingClientRect();return {id:target.id,from:u?.pos,to:target,x:rect.left+pos.x*rect.width/engine.getRenderWidth(),y:rect.top+pos.y*rect.height/engine.getRenderHeight()};};
   canvas.dataset.testShipPositions=JSON.stringify(Object.fromEntries(friendly().map(ship=>[ship.id,project(ship.pos)])));
   if(target)canvas.dataset.testTarget=JSON.stringify(project(target));
   else delete canvas.dataset.testTarget;
   const exit=u&&log.exits.map(e=>e.pos).sort((a,b)=>distance(u.pos,a)-distance(u.pos,b))[0];
   if(exit)canvas.dataset.testExit=JSON.stringify(project(exit));else delete canvas.dataset.testExit;
 }
});
window.addEventListener("resize",()=>engine.resize(),{signal});
return ()=>{
 listeners.abort();edgeButton.remove();tacticalOverlay.clearAll();engine.stopRenderLoop();cam.detachControl();for(const root of units.values())root.dispose();shipModels.dispose();scene.dispose();engine.dispose();
 for(const id of ["endTurn","focusSelection","holdBtn","queueBtn","fleetToggleBtn","overview","zoomIn","zoomOut","scout","dread"]){const e=element(id);if(e)e.onclick=null;}
};
}
async function boot(){
 await initWasm();
 if(document.body.dataset.nativeCampaign==="true"){
  let dispose:(()=>void)|undefined;
  const campaign=new CampaignUI((log,seed)=>{
   dispose?.();dispose=undefined;
   try{
    const env=deploymentEnvironment(JSON.parse(generate_universe(seed)) as Universe,seed);
    dispose=startScene(log as unknown as Log,seed,env,campaign);
   }catch(e){status.textContent="Unable to initialise tactical view: "+String(e);canvas.dataset.playing="false";canvas.dataset.error=String(e);button("abandonBtn").disabled=false;}
  },()=>{dispose?.();dispose=undefined;});
  const settle=(abandon:boolean)=>{if(canvas.dataset.playing==="true")return;try{campaign.settle(abandon);}catch(e){status.textContent=String(e);}};
  button("settleBtn").onclick=()=>settle(false);button("abandonBtn").onclick=()=>settle(true);
  campaign.start();
 }else{
  unwrap(init_campaign());
  const mode=new URLSearchParams(location.search).get("environment");
  const kind:EnvironmentKind=mode==="belt"||mode==="deep"?mode:"orbit";
  const env=describeEnvironment(JSON.parse(generate_universe(42n)) as Universe,kind);
  startScene(unwrap<Log>(campaign_deploy(42n,"[1,2]")),42n,env);
 }
}
boot().catch(error=>{ console.error(error); status.textContent="3D preview failed: "+String(error);canvas.dataset.error=String(error);const message=document.getElementById("campaignMessage");if(message)message.textContent=String(error); });
