import { ArcRotateCamera, Axis, Color3, Color4, Engine, GlowLayer, HemisphericLight, Mesh, MeshBuilder, Matrix, Plane, Scene, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder";
import initWasm, { init_campaign, campaign_deploy, campaign_revision, campaign_submit, hex_window, generate_universe } from "../pkg/more_space.js";
import { createPreviewEnvironment } from "./preview-environment";
import { describeEnvironment, EnvironmentKind, Universe } from "./environment-descriptor";
import { MovementOverlay } from "./movement-overlay";
import { collectMovementTrails } from "./movement-trails";
import { buildMovementTracks, coverageChanges, MOVE_STEP_MS, COVERAGE_FADE_MS, movementDuration, sampleMovement, MovementStep, MovementTrack } from "./movement-playback";
import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";

type Cell = { id:string; q:number; r:number };
type Unit = {id:number; team_id:number; archetype:string; hp:number; movement_range:number; visible_radius:number; heading:HexHeading; pos:Cell};
type Log = {events:({type:string}|MovementStep)[];turn:number; grid_radius:number; units:Unit[]; loot:{pos:Cell;claimed:boolean}[]; exits:{pos:Cell}[]};
const HEX_SIZE=2.3;
const canvas=document.querySelector<HTMLCanvasElement>("#scene")!;
const status=document.querySelector<HTMLElement>("#status")!;
const hover=document.querySelector<HTMLElement>("#hover")!;
const button=(id:string)=>document.querySelector<HTMLButtonElement>("#"+id)!;
const unwrap=<T,>(json:string):T=>{const r=JSON.parse(json);if(!r.ok)throw Error(JSON.stringify(r));return r.value;};
const world=(p:Pick<Cell,"q"|"r">,y=0)=>new Vector3(HEX_SIZE*Math.sqrt(3)*(p.q+p.r/2),y,HEX_SIZE*1.5*p.r);
const distance=(a:Cell,b:Cell)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
const key=(q:number,r:number)=>q+","+r;

async function boot():Promise<void> {
await initWasm();
unwrap(init_campaign());
const deploymentSeed=42n;
let log=unwrap<Log>(campaign_deploy(deploymentSeed,"[1,2]"));
const cells=(JSON.parse(hex_window(0,0,log.grid_radius)).cells as Cell[]);
const byCoord=new Map(cells.map(c=>[key(c.q,c.r),c]));
const byId=new Map(cells.map(c=>[c.id,c]));

const params=new URLSearchParams(location.search);
const lite=params.has("lite");
const engine=new Engine(canvas,!lite,{preserveDrawingBuffer:true,stencil:true});
if(lite)engine.setHardwareScalingLevel(2);
const scene=new Scene(engine);
scene.clearColor=new Color4(.02,.04,.08,1);
scene.fogMode=Scene.FOGMODE_EXP2;scene.fogDensity=.0005;scene.fogColor=new Color3(.02,.04,.08);scene.fogStart=2000;
const cam=new ArcRotateCamera("hex-cam",Math.PI/2,Math.PI/3.2,28,Vector3.Zero(),scene);
cam.lowerRadiusLimit=7;cam.upperRadiusLimit=120;cam.lowerBetaLimit=.65;cam.upperBetaLimit=Math.PI/2.05;
cam.allowUpsideDown=false;cam.panningAxis=new Vector3(1,0,1);cam.panningSensibility=850;cam.minZ=.1;cam.maxZ=18000;
cam.inputs.removeByType("ArcRotateCameraMouseWheelInput");cam.inputs.removeByType("ArcRotateCameraKeyboardMoveInput");cam.attachControl(canvas,true);
const light=new HemisphericLight("light",Vector3.Up(),scene);light.intensity=.32;light.groundColor=new Color3(.04,.07,.12);
if(!lite){const glow=new GlowLayer("hex-glow",scene,{blurKernelSize:32});glow.intensity=.1;}

const mode=params.get("environment");
const kind:EnvironmentKind=mode==="belt"||mode==="deep"?mode:"orbit";
const env=describeEnvironment(JSON.parse(generate_universe(42n)) as Universe,kind);
createPreviewEnvironment(scene,env,lite);
canvas.dataset.environment=env.kind;
canvas.dataset.location=env.location;
const material=(name:string,color:Color3)=>{const m=new StandardMaterial(name,scene);m.diffuseColor=color;m.specularColor=new Color3(.25,.25,.25);return m;};
const hullMat=material("hull",new Color3(.57,.66,.76));const panelMat=material("panel",new Color3(.14,.23,.34));
const ownedMat=material("friendly",new Color3(.12,.8,.54));ownedMat.emissiveColor=new Color3(.02,.28,.15);
const enemyMat=material("hostile",new Color3(.8,.2,.2));enemyMat.emissiveColor=new Color3(.25,.02,.02);
let selected=1;let visible=new Set<string>();let orders=new Map<number,string>();let units=new Map<number,TransformNode>();
let sensorGrid:Mesh|null=null,planningGrid:Mesh|null=null,highlight:Mesh|null=null;let extras:Mesh[]=[];let lastHover="";
const friendly=()=>log.units.filter(u=>u.hp>0&&u.team_id===0);
const coverage=(snapshot:Log)=>new Set(cells.filter(c=>snapshot.units.some(u=>u.hp>0&&u.team_id===0&&distance(c,u.pos)<=u.visible_radius)).map(c=>c.id));
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)").matches;
type GridFade={common:Mesh|null;leaving:Mesh|null;entering:Mesh|null;start:number};
type Playback={resolved:Log;previousUnits:Unit[];beforeVisible:Set<string>;afterVisible:Set<string>;tracks:MovementTrack[];start:number;duration:number;fade?:GridFade};
let playback:Playback|null=null;
const movementOverlay=new MovementOverlay(scene,world,HEX_SIZE);
function updateOrders(){
 const queued=friendly().flatMap(u=>{
   const id=orders.get(u.id), to=id===undefined?undefined:byId.get(id);
   return to?[{unitId:u.id,from:u.pos,to}]:[];
 });
 movementOverlay.setOrders(queued);
 canvas.dataset.orderCount=String(queued.length);
 const chosen=orders.get(selected);
 if(chosen!==undefined)canvas.dataset.order=chosen;else delete canvas.dataset.order;
 button("endTurn").disabled=playback!==null||queued.length===0;
}
function selectionStatus(){
 const u=friendly().find(s=>s.id===selected);if(!u)return;
 const id=orders.get(selected), target=id===undefined?undefined:byId.get(id);
 status.textContent=target?"Move target: "+target.q+", "+target.r+" · "+distance(u.pos,target)+" hexes · "+u.movement_range+" per turn · tap target again to clear":"Selected "+u.archetype+" · click a destination";
}
const loops=(locations:Cell[])=>locations.map(c=>{const center=world(c,.02);return Array.from({length:7},(_,i)=>{const a=Math.PI/6+i*Math.PI/3;return center.add(new Vector3(Math.cos(a)*HEX_SIZE,0,Math.sin(a)*HEX_SIZE));});});
const makeGrid=(name:string,locations:Cell[],color:Color3,width:number)=>{if(!locations.length)return null;const m=CreateGreasedLine(name,{points:loops(locations)},{color,width},scene);m.isPickable=false;m.applyFog=true;return m;};
const coverageMesh=(name:string,ids:ReadonlySet<string>)=>makeGrid(name,cells.filter(c=>ids.has(c.id)),new Color3(.17,.40,.58),.038);
const recalc=(rebuildGrid=true)=>{
 visible=coverage(log);
 if(rebuildGrid){sensorGrid?.dispose(false,true);sensorGrid=coverageMesh("sensor-coverage",visible);}
 for(const m of extras)m.dispose();extras=[];
 for(const node of log.loot.filter(l=>!l.claimed&&visible.has(l.pos.id))){
  const m=MeshBuilder.CreateSphere("salvage",{diameter:.35,segments:8},scene);m.position=world(node.pos,.18);m.material=ownedMat;m.isPickable=false;extras.push(m);
 }
 for(const x of log.exits){const m=MeshBuilder.CreateCylinder("extraction",{height:.06,diameter:.8,tessellation:3},scene);m.position=world(x.pos,.05);m.material=ownedMat;m.isPickable=false;extras.push(m);}
 for(const [id,u] of units){if(!log.units.some(s=>s.id===id&&s.hp>0&&(s.team_id===0||visible.has(s.pos.id)))){u.dispose();units.delete(id);}}
 for(const u of log.units.filter(u=>u.hp>0&&(u.team_id===0||visible.has(u.pos.id)))){
  let root=units.get(u.id);if(!root){
   root=new TransformNode("unit-"+u.id,scene);units.set(u.id,root);
   const length=u.archetype==="scout"?1.48:3.78;const width=length*.43;
   const body=MeshBuilder.CreateCylinder("placeholder-keel",{height:length,diameterTop:width*.3,diameterBottom:width,tessellation:4},scene);
   body.rotation.x=Math.PI/2;body.scaling.z=.4;body.parent=root;body.material=hullMat;body.isPickable=false;
   for(const side of [-1,1]){const nacelle=MeshBuilder.CreateBox("nacelle",{width:width*.32,height:width*.33,depth:length*.56},scene);nacelle.position.set(side*width*.46,0,-length*.19);nacelle.parent=root;nacelle.material=panelMat;nacelle.isPickable=false;}
   const bridge=MeshBuilder.CreateBox("bridge",{width:width*.5,height:width*.3,depth:length*.2},scene);bridge.position.set(0,width*.2,length*.18);bridge.parent=root;bridge.material=u.team_id===0?ownedMat:enemyMat;bridge.isPickable=false;
  }
  root.position.copyFrom(world(u.pos,.35));
  root.rotation.y=headingYaw(u.heading);
 }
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
 hover.textContent="q "+c.q+" · r "+c.r+(visible.has(c.id)?" · sensor contact":" · unexplored");
 highlight=makeGrid("hover",[c],new Color3(.85,.98,1),.14);
 if(document.querySelector<HTMLInputElement>("#hoverGrid")!.checked&&!visible.has(c.id))planningGrid=makeGrid("planning",cells.filter(p=>distance(c,p)<=2&&!visible.has(p.id)),new Color3(.14,.25,.34),.045);
}
function focus(id:number){
 if(playback)return;
 const u=friendly().find(s=>s.id===id);if(!u)return;selected=id;cam.target.copyFrom(world(u.pos));cam.radius=20;
 button("scout").setAttribute("aria-pressed",String(id===1));button("dread").setAttribute("aria-pressed",String(id===2));
 updateOrders();selectionStatus();canvas.dataset.selected=String(id);
}
let down:{x:number;y:number;id:number}|undefined;
const pointers=new Set<number>();
let multiTouch=false;
canvas.addEventListener("pointerdown",e=>{
 pointers.add(e.pointerId);if(playback){down=undefined;return;}if(pointers.size>1){multiTouch=true;down=undefined;return;}
 down={x:e.clientX,y:e.clientY,id:e.pointerId};
});
canvas.addEventListener("pointercancel",e=>{pointers.delete(e.pointerId);down=undefined;if(!pointers.size)multiTouch=false;});
canvas.addEventListener("contextmenu",e=>e.preventDefault());
canvas.addEventListener("pointermove",e=>mark(pick(e.clientX,e.clientY)));
canvas.addEventListener("pointerleave",()=>mark(undefined));
canvas.addEventListener("pointerup",e=>{
 pointers.delete(e.pointerId);
 if(multiTouch){if(!pointers.size)multiTouch=false;down=undefined;return;}
 if(!down||down.id!==e.pointerId||Math.hypot(e.clientX-down.x,e.clientY-down.y)>6){down=undefined;return;}
 down=undefined;if(playback)return;const c=pick(e.clientX,e.clientY);if(!c)return;
 const u=friendly().find(u=>u.pos.id===c.id);if(u){focus(u.id);return;}
 if(!friendly().some(u=>u.id===selected))return;
 if(orders.get(selected)===c.id)orders.delete(selected);else orders.set(selected,c.id);updateOrders();selectionStatus();
});
window.addEventListener("keydown",e=>{
 if(!playback&&e.key==="Escape"&&orders.delete(selected)){updateOrders();selectionStatus();}
});
canvas.addEventListener("wheel",e=>{e.preventDefault();if(e.ctrlKey||e.metaKey){cam.radius=Math.max(7,Math.min(120,cam.radius*Math.exp(e.deltaY*.003)));return;}const dx=cam.getDirection(Axis.X);dx.y=0;dx.normalize();const dz=cam.getDirection(Axis.Z);dz.y=0;dz.normalize();cam.target.addInPlace(dx.scale(e.deltaX*cam.radius*.001)).addInPlace(dz.scale(-e.deltaY*cam.radius*.001));},{passive:false});
button("scout").onclick=()=>focus(1);button("dread").onclick=()=>focus(2);button("overview").onclick=()=>{cam.target.set(0,0,0);cam.radius=100;};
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
 button("scout").disabled=false;button("dread").disabled=false;
 updateOrders();
 status.textContent=visible.size+" visible hexes · "+friendly().length+" friendly ships";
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
  const rev=BigInt(unwrap<string>(campaign_revision()));
  const intent={unit_intents:friendly().map(u=>orders.has(u.id)?{type:"move",unit_id:u.id,to_cell_id:Number(orders.get(u.id))}:{type:"hold",unit_id:u.id})};
  const reply=unwrap<{resolved_turn?:Log}>(campaign_submit(command++,rev,JSON.stringify(intent)));
  if(!reply.resolved_turn){status.textContent="Turn did not resolve";return;}
  const resolved=reply.resolved_turn,afterVisible=coverage(resolved);
  const tracks=buildMovementTracks(resolved.events??[],previousUnits,beforeVisible,afterVisible);
  mark(undefined);
  playback={resolved,previousUnits,beforeVisible,afterVisible,tracks,start:performance.now(),duration:movementDuration(tracks,reducedMotion?0:MOVE_STEP_MS)};
  orders.clear();updateOrders();movementOverlay.setTrails([]);
  canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
  canvas.dataset.playing="true";canvas.dataset.playbackPhase="movement";
  canvas.dataset.playbackDuration=String(playback.duration);
  button("scout").disabled=true;button("dread").disabled=true;
  status.textContent="Resolving movement…";
 }catch(error){status.textContent="Unable to resolve turn: "+String(error);}
};
canvas.dataset.playing="false";canvas.dataset.playbackPhase="idle";
canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
recalc();focus(2);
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
 canvas.dataset.camera=[cam.alpha,cam.beta,cam.radius,cam.target.x,cam.target.z].join(":");
 if(!ready&&scene.isReady()){ready=true;canvas.dataset.ready="true";}
 // Expose a projected, adjacent destination only in the test harness.
 if(params.has("test")){
   canvas.dataset.testHeadings=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>[id,root.rotation.y])));
   const u=friendly().find(s=>s.id===selected);
   const target=u&&cells.find(c=>distance(c,u.pos)===1&&!log.units.some(s=>s.hp>0&&s.pos.id===c.id));
   if(target){
     const pos=Vector3.Project(world(target),Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));
     const rect=canvas.getBoundingClientRect();
     canvas.dataset.testTarget=JSON.stringify({id:target.id,from:u.pos,to:target,x:rect.left+pos.x*rect.width/engine.getRenderWidth(),y:rect.top+pos.y*rect.height/engine.getRenderHeight()});
   }
 }
});
window.addEventListener("resize",()=>engine.resize());

}
boot().catch(error=>{ console.error(error); status.textContent="3D preview failed: "+String(error);canvas.dataset.error=String(error); });
