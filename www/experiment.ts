// Register scene ray-picking methods when using direct Babylon imports.
import "@babylonjs/core/Culling/ray";
import { createTitleFlight } from "./title-flight";
import { createTitleHologram } from "./title-hologram";
import { createTitleTunnel } from "./title-tunnel";
import { parseCampaignOptions } from "./campaign-options";
import { WORLD_UNIT_TO_SCENE, HEX_SIZE, hullCentre, axialToWorld, worldToAxial, roundAxial, cellDistance as distance, travelDistance } from "./spatial";
import { createSalvageMaterials } from "./assets/procedural/materials";
import { buildSalvage } from "./assets/procedural/salvage-kit";
import type { LootKind } from "./bindings/LootKind";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Axis } from "@babylonjs/core/Maths/math.axis";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Engine } from "@babylonjs/core/Engines/engine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { Material } from "@babylonjs/core/Materials/material";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { ArcRotateCameraPointersInput } from "@babylonjs/core/Cameras/Inputs/arcRotateCameraPointersInput";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder";
import initWasm, { init_campaign, campaign_deploy, campaign_revision, campaign_submit, hex_window, generate_universe, fitted_weapon_sectors } from "../pkg/more_space.js";
import { createPreviewEnvironment } from "./preview-environment";
import { describeCanonicalEnvironment, describeEnvironment, EnvironmentDescriptor, EnvironmentKind, Universe } from "./environment-descriptor";
import { MovementOverlay } from "./movement-overlay";
import { collectMovementTrails } from "./movement-trails";
import { buildMovementTracks, completedRouteSteps, coverageChanges, MOVE_STEP_MS, COVERAGE_FADE_MS, movementDuration, observableMovementDuration, playbackContactVisible, sampleShipMotion, MovementStep, MovementTrack } from "./movement-playback";
import type { HexHeading } from "./bindings/HexHeading";
import type { HullDimensions } from "./bindings/HullDimensions";
import { headingYaw } from "./ship-heading";
import { CampaignUI, fleetSelector } from "./campaign-ui";
import { ShipModels } from "./ship-models";
import { PropulsionParticles } from "./propulsion-particles";
import { campaignMessages, orderSegments, reconcileOrders } from "./campaign-presentation";
import { TacticalGridOverlay } from "./tactical-grid-overlay";
import { createWeaponSectorResolver } from "./weapon-envelope-data";
import { engagementShips, engagementZones, hasWork, interruption ,stalledRoutes} from "./exploration";
import { ActivityHud } from "./activity-hud";
import { CombatEffects } from "./combat-effects";
import { DestructionDebris } from "./destruction-debris";
import { DestructionEffects } from "./destruction-effects";
import { RailgunEffects } from "./railgun-effects";
import { PulseLaserEffects } from "./pulse-laser-effects";
import { WorldCombatEffects, type WorldShot } from "./world-combat-effects";
import { CombatLighting } from "./combat-lighting";
import { ExpeditionAudio } from "./expedition-audio";
import { buildCombatPlan, combatPositions, combatTargetState, overlapCombatPlayback, REDUCED_COMBAT_MS, type CombatPlan } from "./combat-playback";
import type { SimEvent } from "./bindings/SimEvent";
import { unitActivities, type UnitActivity } from "./unit-activities";
import { edgeIndicator, withinSensorRange, type LastContact } from "./tactical-grid-data";
import { FormationOrders, findFormation, groupAnchor, groupKey, routeSummary, lootApproach, interactionMembers, formationCanReach, extractionGroupZone, type PlannedRoute, type ExtractionOrder } from "./formation-orders";
import type { CargoItem } from "./bindings/CargoItem";
import type { LootView } from "./bindings/LootView";
import type { LootOrder, CargoAction } from "./formation-orders";
import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { TeamView } from "./bindings/TeamView";
import type { TeamTurnIntent } from "./bindings/TeamTurnIntent";
import type { CommandReply } from "./bindings/CommandReply";

type Cell = { id:string; q:number; r:number };
type Unit = {preferred_target?:number;loadout?:Partial<Record<string,string>>;id:number; team_id:number; archetype:string; hull_dimensions:HullDimensions; hp:number; hp_max:number; movement_range:number; attack_range:number; visible_radius:number; heading:HexHeading; inventory_used:number; inventory_slots:number; cargo:CargoItem[]; pos:Cell; occupied_cells?:Cell[]};
type Log = {last_contacts?:LastContact[];extraction_status?:import("./bindings/ExtractionStatus").ExtractionStatus[]; environment?:import("./bindings/DeploymentEnvironment").DeploymentEnvironment|null; extraction_zones?:import("./bindings/ExtractionZone").ExtractionZone[]; teams:TeamView[]; beliefs:TeamBeliefView[]; events:({type:string}|SimEvent)[];turn:number; grid_radius:number; manoeuvre_radius?:number; units:Unit[]; loot:LootView[]; exits:{pos:Cell}[]};

const canvas=document.querySelector<HTMLCanvasElement>("#scene")!;
const status=document.querySelector<HTMLElement>("#status")!;
const hover=document.querySelector<HTMLElement>("#hover")!;
const button=(id:string)=>document.querySelector<HTMLButtonElement>("#"+id)!;
const unwrap=<T,>(json:string):T=>{const r=JSON.parse(json);if(!r.ok)throw Error(JSON.stringify(r));return r.value;};
const world=(p:Pick<Cell,"q"|"r">,y=0)=>{const {x,z}=axialToWorld(p);return new Vector3(x,y,z);};
const key=(q:number,r:number)=>q+","+r;

function startScene(initial:Log,deploymentSeed:bigint,env:EnvironmentDescriptor,campaign?:CampaignUI):()=>void {
let log=initial;
const listeners=new AbortController();
const signal=listeners.signal;
for(const key of Object.keys(canvas.dataset))delete canvas.dataset[key];
const fleetList=document.getElementById("unitList");
const deploymentNames=new Map(campaign?.deployment?.ships.map(s=>[s.unit_id,s.ship_id])??[]);
const capitalShipId=campaign?.deployment?.capital_ship_id;
const visualLoadout=(unit:Unit)=>unit.loadout===undefined?undefined:Object.fromEntries(Object.entries(unit.loadout).filter(([,kind])=>kind!==undefined).map(([key,kind])=>[key,{kind:kind!}]));
const visualHull=(unit:Unit)=>capitalShipId!==undefined&&deploymentNames.get(unit.id)===capitalShipId
 ? "capital" : unit.archetype;
let extractionOrders:ExtractionOrder[]=[];
let lootOrders:LootOrder[]=[];
type LootApproach={unitIds:number[];unitId:number;containerId:number;cellId:string;failedTarget?:string};
let lootApproaches:LootApproach[]=[];
let lootNotice="";
hover.textContent="";
const element=(id:string)=>document.getElementById(id);
const setText=(id:string,text:string)=>{const e=element(id);if(e)e.textContent=text;};
const disable=(id:string,value:boolean)=>{const e=element(id) as HTMLButtonElement|null;if(e)e.disabled=value;};
const weaponSectors=createWeaponSectorResolver(fitted_weapon_sectors);
const manoeuvreRadius=log.manoeuvre_radius??log.grid_radius;
const orderable=(c:Cell)=>Math.max(Math.abs(c.q),Math.abs(c.r),Math.abs(c.q+c.r))<=log.grid_radius;
const cells=(JSON.parse(hex_window(0,0,manoeuvreRadius)).cells as Cell[]);
const byCoord=new Map(cells.map(c=>[key(c.q,c.r),c]));
const byId=new Map(cells.map(c=>[c.id,c]));

const params=new URLSearchParams(location.search);
const options=parseCampaignOptions(params);
 const godView=options.godMode;
const lite=params.has("lite");
const engine=new Engine(canvas,!lite,{preserveDrawingBuffer:true,stencil:true});
if(lite)engine.setHardwareScalingLevel(2);
const scene=new Scene(engine);
const shipModels=new ShipModels(scene);
const propulsion=new PropulsionParticles(scene);
let modelsSettled=false;
scene.clearColor=new Color4(.02,.04,.08,1);
scene.fogMode=Scene.FOGMODE_EXP2;scene.fogDensity=.0005;scene.fogColor=new Color3(.02,.04,.08);scene.fogStart=2000;
const cam=new ArcRotateCamera("hex-cam",Math.PI/2,Math.PI/3.2,28,Vector3.Zero(),scene);
const maxZoom=campaign?Math.max(120,manoeuvreRadius*9):120;
cam.lowerRadiusLimit=7;cam.upperRadiusLimit=maxZoom;cam.lowerBetaLimit=.65;cam.upperBetaLimit=Math.PI/2.05;
cam.allowUpsideDown=false;cam.panningAxis=new Vector3(1,0,1);cam.panningSensibility=850;cam.minZ=.1;cam.maxZ=18000;
cam.inputs.removeByType("ArcRotateCameraMouseWheelInput");cam.inputs.removeByType("ArcRotateCameraKeyboardMoveInput");cam.attachControl(canvas,true);
// Low cool fill preserves hull readability without competing with the stellar key.
const light=new HemisphericLight("light",Vector3.Up(),scene);light.intensity=.18;light.diffuse=new Color3(.65,.78,1);light.groundColor=new Color3(.04,.07,.12);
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
const cargoMaterials=createSalvageMaterials(scene);
const cargoHullMat=cargoMaterials.hull;
const cargoFrameMat=cargoMaterials.frame;
const openSalvageMat=material("opened-salvage",new Color3(.24,.95,.85));openSalvageMat.emissiveColor=new Color3(.05,.65,.53);
const enemyMat=material("hostile",new Color3(.8,.2,.2));enemyMat.emissiveColor=new Color3(.25,.02,.02);
let selected=0;let selectedIds:number[]=[];let multiSelect=false;const groupOrders=new FormationOrders();let visible=new Set<string>();let orders=new Map<number,string[]>();let units=new Map<number,TransformNode>();
let sensorGrid:Mesh|null=null,planningGrid:Mesh|null=null,highlight:Mesh|null=null,signatureGrid:Mesh|null=null,chargingGrid:Mesh|null=null;type CargoVisual={root:Mesh;ring:Mesh;open:boolean;kind:LootKind};
const cargoVisuals=new Map<string,CargoVisual>();
const exitVisuals=new Map<string,Mesh>();
let sensorKey="";let lastHover="";
const friendly=()=>log.units.filter(u=>u.hp>0&&u.team_id===0);
const friendlyAtCell=(id:string)=>friendly().find(u=>(u.occupied_cells??[u.pos]).some(p=>p.id===id));
const formations=()=>campaign?.deployment?.formations??[];
const interactionGroup=(id:number)=>interactionMembers(id,friendly(),formations());
const canReachLoot=(id:number,cell:Cell)=>formationCanReach(id,cell,friendly(),formations());
const selectedUnits=()=>friendly().filter(u=>selectedIds.includes(u.id));
const selectedAnchor=()=>groupAnchor(selectedIds,friendly(),formations());
const currentQueue=()=>campaign?groupOrders.get(selectedIds)?.targets:orders.get(selected);
const chargeState=(id:number)=>log.extraction_status?.find(s=>s.unit_id===id);
const selectedFormation=()=>findFormation(selectedIds,formations());
const selectedLabel=()=>selectedIds.length>1?(selectedFormation()?"Formation "+selectedFormation()!.id:"Selected group")+" · "+selectedIds.length+" ships":(selectedUnits()[0]?.archetype??"No ship");

const coverage=(snapshot:Log)=>new Set(cells.filter(c=>snapshot.units.some(u=>u.hp>0&&u.team_id===0&&(snapshot.environment?withinSensorRange(c,u.pos,u.visible_radius):travelDistance(c,u.pos)<=u.visible_radius))).map(c=>c.id));
const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)").matches;
let lensPosition:Vector3|undefined;
let lensScale=0;
 // Arrival lens enabled by default; retain an explicit opt-out for comparison.
 const arrivalLensEnabled=!!campaign&&!reducedMotion&&!options.skipAnimations&&params.get("lens")!=="0";
 let arrivalLens:PostProcess|undefined;
 if(arrivalLensEnabled){
  Effect.ShadersStore["expeditionLensFragmentShader"]=`
   precision highp float;
   varying vec2 vUV;
   uniform sampler2D textureSampler;
   uniform vec2 centre;
   uniform float aspect;
   uniform float radius;
   uniform float strength;
   uniform float chroma;
   void main(){
    if(radius<=0.0001){gl_FragColor=texture2D(textureSampler,vUV);return;}
    vec2 p=(vUV-centre)*vec2(aspect,1.0);
    float d=length(p);
    float n=d/max(radius,0.0001);
    vec2 dir=p/max(d,0.0001)/vec2(aspect,1.0);
    float band=exp(-pow((n-1.0)*2.8,2.0));
    float shift=radius*strength*band;
    float split=radius*chroma*exp(-pow((n-1.0)*5.0,2.0));
    vec2 uv=vUV-dir*shift;
    vec3 rgb=vec3(texture2D(textureSampler,clamp(uv+dir*split,0.0,1.0)).r,
                  texture2D(textureSampler,clamp(uv,0.0,1.0)).g,
                  texture2D(textureSampler,clamp(uv-dir*split,0.0,1.0)).b);
    gl_FragColor=vec4(rgb,1.0);
   }`;
  const lens=arrivalLens=new PostProcess("expedition-lens","expeditionLens",["centre","aspect","radius","strength","chroma"],null,1,cam);
  lens.onApply=effect=>{
   const position=lensPosition??Vector3.Zero();
   const w=engine.getRenderWidth(),h=engine.getRenderHeight();
   const point=Vector3.Project(position,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(w,h));
   const edge=Vector3.Project(position.add(cam.getDirection(Axis.X).scale(3)),Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(w,h));
   effect.setFloat2("centre",point.x/w,1-point.y/h);
   effect.setFloat("aspect",w/h);
   effect.setFloat("radius",lensPosition&&point.z>=0&&point.z<=1?lensScale*Math.hypot(edge.x-point.x,edge.y-point.y)/h:0);
   effect.setFloat("strength",lensPosition&&lensScale>0&&point.z>=0&&point.z<=1?.5:0);
   effect.setFloat("chroma",lensPosition&&lensScale>0&&point.z>=0&&point.z<=1?.04:0);
  };
 }

type GridFade={common:Mesh|null;leaving:Mesh|null;entering:Mesh|null;start:number};
type Playback={resolved:Log;before:Log;oldRoutes:ReturnType<FormationOrders["values"]>;wasExploring:boolean;openingOrders:LootOrder[];activities:UnitActivity[];previousUnits:Unit[];beforeVisible:Set<string>;afterVisible:Set<string>;tracks:MovementTrack[];start:number;duration:number;combat:CombatPlan;combatUnits:Unit[];combatVisible:Set<string>;playbackContacts:Unit[];combatStart?:number;reconciled?:boolean;fade?:GridFade};
let playback:Playback|null=null;
let tactical=!campaign,modeReason="",autoTimer:number|undefined,gridRevealStart:number|undefined;
const clearAuto=()=>{if(autoTimer!==undefined)window.clearTimeout(autoTimer);autoTimer=undefined;};
const workPending=()=>hasWork(groupOrders.values(),lootOrders.length+lootApproaches.length,extractionOrders.length,(log.extraction_status??[]).filter(s=>friendly().some(u=>u.id===s.unit_id)));
function updateMode(){
 if(!campaign)return;
 const busy=!!playback||workPending();
 const ready=!!campaign.deployment?.ready||!friendly().length;
 canvas.dataset.mode=tactical?"tactical":"exploration";
 canvas.dataset.autoAdvancing=String(!tactical&&busy&&!ready&&!lootDialog?.open);
 setText("modeLabel",tactical?"Tactical":busy?"Exploring":"Exploration");
 setText("modeReason",tactical?modeReason:"");
 element("modeIndicator")?.setAttribute("data-mode",canvas.dataset.mode);
 element("modeIndicator")?.setAttribute("data-active",String(!tactical&&busy));
 element("app")?.setAttribute("data-mode",canvas.dataset.mode);
 setText("modeBtn",tactical?"Resume exploration":"Tactical mode");
 button("modeBtn").dataset.action=tactical?"resume":"tactical";
 button("modeBtn").setAttribute("aria-label",tactical?"Resume exploration":"Tactical mode");
 const engaged=tactical&&engagementShips(log,visible).length>0;
 disable("modeBtn",ready||!!playback||engaged);
 button("modeBtn").dataset.resumeReady=String(tactical&&!engaged&&!ready&&!playback);
 button("modeBtn").title=engaged?"Move beyond hostile tactical range before resuming exploration":tactical?"Resume exploration (Tab)":"Tactical mode (Tab)";
 if(engaged&&!modeReason){modeReason="Hostiles within tactical range";setText("modeReason",modeReason);}
 button("endTurn").hidden=!tactical;
 setText("endTurn","End turn");
 disable("endTurn",ready||(tactical&&!!playback));
 clearAuto();
 if(!tactical&&workPending()&&!playback&&!ready&&!document.hidden&&!lootDialog?.open)
  autoTimer=window.setTimeout(()=>{autoTimer=undefined;if(!tactical&&!playback&&!document.hidden&&!lootDialog?.open&&workPending())advanceTurn();},550);
}
function setTactical(reason:string){
 tactical=true;modeReason=reason;clearAuto();updateMode();
 if(!playback){refreshModeGrid();if(sensorGrid&&!reducedMotion){sensorGrid.visibility=0;gridRevealStart=performance.now();}}
 else {tacticalOverlay.beginMovement();movementOverlay.setRoutes([]);}
}
function refreshModeGrid(){
 syncSensorGrid();
 planningGrid?.dispose(false,true);planningGrid=null;
 lastHover="";
 updateTacticalGrid();
}

const movementOverlay=new MovementOverlay(scene,world,HEX_SIZE);
const tacticalOverlay=new TacticalGridOverlay(scene,world,HEX_SIZE);
const activityHud=campaign?new ActivityHud(canvas.parentElement!):undefined;
const combatEffects=new CombatEffects(canvas.parentElement!);
const worldCombatEffects=new WorldCombatEffects();
const combatLighting=new CombatLighting(scene,lite?1:2,!lite&&params.get("lighting")!=="legacy");
canvas.dataset.lightingMode=combatLighting.mode;
canvas.dataset.lightingBudget=String(combatLighting.budget);
const pulseLaserEffects=new PulseLaserEffects(scene);
const railgunEffects=new RailgunEffects(scene,worldCombatEffects);
const destructionEffects=new DestructionEffects(scene,worldCombatEffects);
const destructionDebris=new DestructionDebris(scene,worldCombatEffects);
const audio=new ExpeditionAudio();
const audioPan=(cell:{q:number;r:number})=>{const rw=engine.getRenderWidth(),rh=engine.getRenderHeight();if(!rw||!rh)return 0;const p=Vector3.Project(world(cell,.55),Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(rw,rh));return p.z<0||p.z>1?0:Math.max(-1,Math.min(1,p.x/rw*2-1));};
document.addEventListener("visibilitychange",()=>{if(document.hidden)audio.stop();},{signal});
const plannedActivities=()=>campaign?unitActivities(log,lootOrders,extractionOrders):[];
function updateActivityHud(){
 if(!activityHud)return;
 activityHud.sync(playback?.activities??plannedActivities(),id=>"Ship #"+(deploymentNames.get(id)??id));
}
function projectActivities(){
 if(!activityHud?.size)return;
 const width=canvas.clientWidth,height=canvas.clientHeight;
 if(!width||!height){activityHud.project(()=>undefined);return;}
 const rw=engine.getRenderWidth(),rh=engine.getRenderHeight();
 const viewport=cam.viewport.toGlobal(rw,rh),matrix=Matrix.Identity(),forward=cam.getForwardRay().direction;
 const transform=scene.getTransformMatrix();
 activityHud.project(id=>{
  const root=units.get(id);if(!root||!root.isEnabled())return;
  const point=root.getAbsolutePosition();
  if(Vector3.Dot(point.subtract(cam.position),forward)<=0)return;
  const p=Vector3.Project(point,matrix,transform,viewport);
  const x=p.x*width/rw,y=p.y*height/rh;
  if(p.z<0||p.z>1||x<0||x>width||y<0||y>height)return;
  return {unitId:id,x,y};
 });
}
const zones=log.extraction_zones??[];
const zoneByCell=new Map(zones.flatMap(zone=>zone.cells.map(cell=>[cell.id,zone.id] as const)));
tacticalOverlay.setExtractionZones(zones);
canvas.dataset.extractionZoneCount=String(zones.length);
canvas.dataset.extractionCellCount=String(zoneByCell.size);
if(log.environment){
 canvas.dataset.locationId=log.environment.location_id;
 canvas.dataset.galaxySeed=log.environment.galaxy_seed;
}
const edgeButton=document.createElement("button");
edgeButton.className="selection-edge";edgeButton.hidden=true;
edgeButton.setAttribute("aria-label","Focus off-screen selected ship");
edgeButton.innerHTML='<span class="selection-edge-arrow" aria-hidden="true">➤</span>';
document.body.append(edgeButton);
edgeButton.onclick=()=>focusSelection();
const rotationHeadings:HexHeading[]=["north_east","east","south_east","south_west","west","north_west"];
let rotationOpen=false,rotationContext="";
function rotationButton(label:string,glyph:string){
 const b=document.createElement("button");b.type="button";b.hidden=true;
 b.setAttribute("aria-label",label);b.title=label;b.textContent=glyph;
 b.className="spatial-action rotation-action";
 document.body.append(b);return b;
}
const rotationHandle=rotationButton("Choose arrival heading","↻");
rotationHandle.onclick=()=>{if(tactical)rotationOpen=!rotationOpen;};
const rotationAnchors=rotationHeadings.map(heading=>{
 const b=rotationButton("Face "+heading.replaceAll("_"," "),"•");
 b.onclick=()=>{issueArrivalHeading(heading);rotationOpen=false;};return b;
});
let inspectedTarget:number|undefined;
const targetAction=rotationButton("Prefer target","⊕");
const clearTargetAction=rotationButton("Clear targeting preferences","⊘");
const targetMarkers=new Map<number,HTMLSpanElement>();
function applyTargetPreference(target?:number){
 if(!campaign||playback||!selectedIds.length)return;
 try{
  const result=campaign.setPreferredTarget([...selectedIds],target) as unknown as Log;
  log={...result,events:log.events};
  updateOrders();selectionStatus();
 }catch(error){status.textContent=String(error);}
}
targetAction.onclick=()=>{
 if(inspectedTarget===undefined)return;
 applyTargetPreference(selectedUnits().every(u=>u.preferred_target===inspectedTarget)?undefined:inspectedTarget);
};
clearTargetAction.onclick=()=>applyTargetPreference();
function projectTargetActions(){
 targetAction.hidden=true;clearTargetAction.hidden=true;
 if(!campaign||playback||!tactical){
  for(const marker of targetMarkers.values())marker.hidden=true;
  return;
 }
 const contacts=log.units.filter(u=>u.team_id!==0&&u.hp>0&&visible.has(u.pos.id));
 const preferred=new Set(friendly().flatMap(u=>u.preferred_target===undefined?[]:[u.preferred_target]));
 const project=(id:number,el:HTMLElement,offset:number)=>{
  const root=units.get(id),p=root?.isEnabled()?projectActionPoint(root.getAbsolutePosition()):undefined;
  el.hidden=true;
  if(!p)return;
  const y=p.y+offset;
  if(p.x<p.rect.left+22||p.x>p.rect.right-22||y<p.rect.top+22||y>p.rect.bottom-22)return;
  el.style.left=p.x+"px";el.style.top=y+"px";el.hidden=false;
 };
 for(const [id,marker] of targetMarkers)if(!preferred.has(id)||!contacts.some(u=>u.id===id)){marker.remove();targetMarkers.delete(id);}
 for(const u of contacts.filter(u=>preferred.has(u.id))){
  let marker=targetMarkers.get(u.id);
  if(!marker){
   marker=document.createElement("span");marker.textContent="⊕";marker.title="Preferred target";
   Object.assign(marker.style,{position:"fixed",transform:"translate(-50%,-50%)",color:"#ffb16b",fontSize:"26px",pointerEvents:"none",zIndex:"5"});
   document.body.append(marker);targetMarkers.set(u.id,marker);
  }
  project(u.id,marker,-26);
 }
 if(inspectedTarget!==undefined&&!contacts.some(u=>u.id===inspectedTarget))inspectedTarget=undefined;
 if(inspectedTarget!==undefined&&selectedIds.length){
  const active=selectedUnits().every(u=>u.preferred_target===inspectedTarget);
  targetAction.title=active?"Clear preferred target":"Prefer target";
  targetAction.setAttribute("aria-label",targetAction.title);
  targetAction.setAttribute("aria-pressed",String(active));
  targetAction.textContent=active?"⊘":"⊕";
  project(inspectedTarget,targetAction,-60);
 }
 if(selectedUnits().some(u=>u.preferred_target!==undefined))project(selectedIds[0],clearTargetAction,52);
}
function projectActionPoint(point:Vector3){
 const rect=canvas.getBoundingClientRect(),rw=engine.getRenderWidth(),rh=engine.getRenderHeight();
 if(!rect.width||!rect.height||!rw||!rh)return;
 if(Vector3.Dot(point.subtract(cam.position),cam.getForwardRay().direction)<=0)return;
 const p=Vector3.Project(point,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(rw,rh));
 if(p.z<0||p.z>1)return;
 return {x:rect.left+p.x*rect.width/rw,y:rect.top+p.y*rect.height/rh,rect};
}
function projectFormationAction(id:string,offset:number){
 const charge=element(id);if(!charge)return;
 charge.hidden=true;
 if(charge.dataset.available!=="true"||playback)return;
 const roots=selectedIds.map(id=>units.get(id)).filter((root):root is TransformNode=>!!root&&root.isEnabled());
 if(!roots.length)return;
 const points=roots.map(root=>projectActionPoint(root.getAbsolutePosition()));
 if(points.some(p=>!p))return;
 const projected=points.filter((p):p is NonNullable<typeof p>=>!!p);
 const x=projected.reduce((sum,p)=>sum+p.x,0)/projected.length+offset,y=Math.min(...projected.map(p=>p.y))-52;
 const rect=projected[0].rect;
 if(x<rect.left+22||x>rect.right-22||y<rect.top+22||y>rect.bottom-22)return;
 charge.style.left=x+"px";charge.style.top=y+"px";charge.hidden=false;
}
function projectRotationHandle(){
 const queued=groupOrders.get(selectedIds),anchor=selectedAnchor();
 const pivot=queued?.targets[0]??anchor?.id;
 const cell=pivot===undefined?undefined:byId.get(pivot);
 const response=reachabilityCache?.response;
 const heading=queued?.arrivalHeading??selectedUnits()[0]?.heading;
 const context=groupKey(selectedIds)+":"+pivot;
 if(context!==rotationContext){rotationContext=context;rotationOpen=false;}
 rotationHandle.hidden=true;for(const b of rotationAnchors)b.hidden=true;
 if(!campaign||!tactical||playback||!cell||!heading||!response||!visible.has(cell.id)){rotationOpen=false;return;}
 const valid=rotationHeadings.map(h=>arrivalHeadingAvailable(cell,h)||(pivot===anchor?.id&&selectedUnits().every(u=>u.heading===h)));
 if(!valid.some((v,i)=>v&&rotationHeadings[i]!==heading)){rotationOpen=false;return;}
 const rect=canvas.getBoundingClientRect(),rw=engine.getRenderWidth(),rh=engine.getRenderHeight();
 const centre=world(cell,.55);
 const geometry=response.geometry.find(g=>g.heading===heading);
 const extent=Math.max(HEX_SIZE,...(geometry?.members??[]).map(m=>Vector3.Distance(world(m.cell),world({q:0,r:0}))+HEX_SIZE));
 const radius=extent+HEX_SIZE;
 // Measure the smallest projected gap between adjacent heading anchors in CSS pixels.
 const projected=rotationHeadings.map(h=>{
  const yaw=headingYaw(h);
  const point=centre.add(new Vector3(Math.sin(yaw)*radius,0,Math.cos(yaw)*radius));
  const p=Vector3.Project(point,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(rw,rh));
  return {x:p.x*rect.width/rw,y:p.y*rect.height/rh};
 });
 const gap=Math.min(...projected.map((p,i)=>{
  const next=projected[(i+1)%projected.length];
  return Math.hypot(p.x-next.x,p.y-next.y);
 }));
 if(gap<=36){rotationOpen=false;return;}
 const place=(b:HTMLButtonElement,h:HexHeading)=>{
  const yaw=headingYaw(h),point=centre.add(new Vector3(Math.sin(yaw)*radius,0,Math.cos(yaw)*radius));
  const p=projectActionPoint(point);if(!p)return;
  if(p.x<rect.left+18||p.y<rect.top+18||p.x>rect.right-18||p.y>rect.bottom-18)return;
  b.style.left=p.x+"px";b.style.top=p.y+"px";b.hidden=false;
 };
 if(!rotationOpen){place(rotationHandle,heading);return;}
 rotationAnchors.forEach((b,i)=>{b.disabled=!valid[i];b.textContent=rotationHeadings[i]===heading?"↻":"•";place(b,rotationHeadings[i]);});
}
const legend=element("tacticalLegend");
let reachabilityCache:{snapshot:Log;key:string;response:ReturnType<CampaignUI["previewReachability"]>|null}|undefined;
let ghostRoots:TransformNode[]=[];
let ghostMaterial:StandardMaterial|undefined;
let ghostPoseIndex:number|undefined;
function clearMovementPreview(){clearBodyGhost();updateWeaponEnvelope(selectedUnits());}
function clearBodyGhost(){
 for(const root of ghostRoots)root.dispose(false,false);
 ghostRoots=[];ghostMaterial?.dispose();ghostMaterial=undefined;ghostPoseIndex=undefined;
}
function destinationPoseIndex(cell:Cell|undefined,heading?:HexHeading){
 if(heading!==undefined){
  if(!cell||playback||!orderable(cell)||!visible.has(cell.id))return undefined;
  const response=reachabilityCache?.response;
  const index=response?.poses.findIndex(p=>p.pivot.id===cell.id&&p.heading===heading&&!p.uncertain&&p.steps>0);
  return index===undefined||index<0?undefined:index;
 }
 if(!cell||playback||!orderable(cell)||!visible.has(cell.id)||friendlyAtCell(cell.id)|| (visible.has(cell.id)&&log.loot.some(l=>!l.claimed&&l.pos.id===cell.id)))return undefined;
 const response=reachabilityCache?.response;
 return response?.destinations.find(d=>d.cell.id===cell.id)?.pose_indices.find(i=>!response.poses[i].uncertain);
}
// Cache route validation: rotation controls are projected every frame.
let arrivalValidation:{snapshot:Log;key:string;results:Map<HexHeading,boolean>}|undefined;
function arrivalHeadingAvailable(cell:Cell,heading:HexHeading){
 if(destinationPoseIndex(cell,heading)!==undefined)return true;
 if(!campaign||playback||!orderable(cell)||!visible.has(cell.id)||!selectedIds.length)return false;
 const key=groupKey(selectedIds)+":"+cell.id;
 if(arrivalValidation?.snapshot!==log||arrivalValidation.key!==key)arrivalValidation={snapshot:log,key,results:new Map()};
 const cached=arrivalValidation.results.get(heading);
 if(cached!==undefined)return cached;
 let valid=false;
 try{
  const route=campaign.previewRoute({unitIds:[...selectedIds],targets:[cell.id],arrivalHeading:heading});
  const steps=route.legs[0]?.steps;
  const last=steps?.[steps.length-1];
  valid=!!last&&last.heading===heading&&last.cell.id===cell.id&&!!last.occupied_cells?.length&&last.occupied_cells.every(p=>visible.has(p.id));
 }catch{}
 arrivalValidation.results.set(heading,valid);
 return valid;
}
function showBodyGhost(cell:Cell|undefined,heading?:HexHeading){
 const response=reachabilityCache?.response;
 const index=destinationPoseIndex(cell,heading);
 if(index===ghostPoseIndex)return;
 clearBodyGhost();
 if(index===undefined||!response){updateWeaponEnvelope(selectedUnits());return;}
 const pose=response.poses[index];
 ghostPoseIndex=index;
 const geometry=response.geometry.find(g=>g.heading===pose.heading);
 if(geometry&&!committedGhosts.has(ghostKey(selectedIds,pose.pivot.id,pose.heading))){
  const visual=createBodyGhost(pose,geometry.members);
  ghostRoots=visual.roots;ghostMaterial=visual.material;
 }
 updateWeaponEnvelope(selectedUnits());
}
function createBodyGhost(pose:{pivot:{q:number;r:number};heading:HexHeading},members:readonly {unit_id:number;cell:{q:number;r:number}}[]){
 const roots:TransformNode[]=[];
 const material=new StandardMaterial("body-ghost-material",scene);
 material.disableLighting=true;
 material.emissiveColor=Color3.FromHexString("#D4D99A");
 material.alpha=.32;material.disableDepthWrite=true;
 for(const member of members){
  const source=units.get(member.unit_id),unit=log.units.find(u=>u.id===member.unit_id);
  if(!source||!unit)continue;
  const root=source.clone("body-ghost-"+member.unit_id,null);
  if(!root)continue;
  root.position.copyFrom(world(hullCentre({q:pose.pivot.q+member.cell.q,r:pose.pivot.r+member.cell.r},unit.hull_dimensions.length,headingYaw(pose.heading)),.35));
  root.rotation.set(0,headingYaw(pose.heading),0);
  for(const mesh of root.getChildMeshes(false)){
   if(mesh.metadata?.idleMuzzleEmission){mesh.dispose(false,false);continue;}
   mesh.isPickable=false;mesh.material=material;mesh.applyFog=false;
  }
  roots.push(root);
 }
 return {roots,material,pose,members};
}
const ghostKey=(ids:readonly number[],target:string,heading:HexHeading)=>groupKey(ids)+":"+target+":"+heading;
const committedGhosts=new Map<string,ReturnType<typeof createBodyGhost>>();
function syncCommittedGhosts(){
 const active=new Set(groupOrders.values().flatMap(g=>g.arrivalHeading?[ghostKey(g.unitIds,g.targets[0],g.arrivalHeading)]:[]));
 for(const [key,ghost] of committedGhosts){
  if(active.has(key))continue;
  for(const root of ghost.roots)root.dispose(false,false);
  ghost.material.dispose();committedGhosts.delete(key);
 }
}
let displayedReachability:typeof reachabilityCache;
function updateReachability(members:readonly Unit[]){
 if(!campaign||playback||!members.length){
  clearBodyGhost();displayedReachability=undefined;reachabilityCache=undefined;return;
 }
 const ids=members.map(u=>u.id).sort((a,b)=>a-b),key=ids.join(",");
 if(reachabilityCache?.snapshot!==log||reachabilityCache.key!==key){
  let response:ReturnType<CampaignUI["previewReachability"]>|null=null;
  try{response=campaign.previewReachability(ids);}catch{/* Selection may not form a legal body. */}
  reachabilityCache={snapshot:log,key,response};
 }
 if(displayedReachability===reachabilityCache)return;
 clearMovementPreview();displayedReachability=reachabilityCache;

}
function updateWeaponEnvelope(members:Unit[]){
 if(!campaign||!tactical||playback||!members.length){tacticalOverlay.showWeaponEnvelope([]);return;}
 const response=reachabilityCache?.response;
 const pose=ghostPoseIndex===undefined?undefined:response?.poses[ghostPoseIndex];
 const geometry=pose&&!pose.uncertain?response?.geometry.find(g=>g.heading===pose.heading):undefined;
 const sectors=members.flatMap(u=>{
  const order=groupOrders.forUnit(u.id);
  const committed=order?.arrivalHeading?committedGhosts.get(ghostKey(order.unitIds,order.targets[0],order.arrivalHeading)):undefined;
  const previewMember=geometry?.members.find(m=>m.unit_id===u.id);
  const committedMember=committed?.members.find(m=>m.unit_id===u.id);
  const target=pose&&previewMember?pose:committedMember?committed?.pose:undefined;
  const member=pose&&previewMember?previewMember:committedMember;
  return weaponSectors({
   archetype:u.archetype,modules:Object.entries(u.loadout??{}).flatMap(([socket,kind])=>kind===undefined?[]:[[socket,kind] as [string,string]]),
   origin:target&&member?{q:target.pivot.q+member.cell.q,r:target.pivot.r+member.cell.r}:u.pos,
   yaw:headingYaw(target&&member?target.heading:u.heading)
  });
 });
 tacticalOverlay.showWeaponEnvelope(sectors);
}
function updateSelectionHighlight(){
 const members=selectedUnits();
 tacticalOverlay.select(members.flatMap(u=>u.occupied_cells??[u.pos]));
 updateReachability(members);
 updateWeaponEnvelope(members);
 tacticalOverlay.showPerception(campaign?selectedAnchor():undefined,members,reducedMotion);
 canvas.dataset.selected=String(members.some(u=>u.id===selected)?selected:(members[0]?.id??0));
 canvas.dataset.selectedCell=selectedAnchor()?.id??"";
 canvas.dataset.selectedUnits=JSON.stringify(members.map(u=>u.id));
 canvas.dataset.formationCount=String(formations().length);
 disable("focusSelection",!members.length||!!playback);
}
function updateTacticalGrid(){
 const data=tacticalOverlay.update(log,visible,byId,!!campaign,!!campaign&&!tactical);
 updateSelectionHighlight();
 canvas.dataset.occupancyCount=String(data.occupancy.length);
 canvas.dataset.signalCount=String(campaign?data.massSignals.length+data.energySignals.length:data.signals.length);
 canvas.dataset.lastContactCount=String(data.lastContacts.length);
 if(options.instrumentation)canvas.dataset.testOccupancy=JSON.stringify(data.occupancy.map(o=>({id:o.unitId,team:o.teamId,cell:o.cell.id})));
 if(legend){
  legend.replaceChildren();
  if(manoeuvreRadius>log.grid_radius){const label=document.createElement("span");label.textContent="⬡ Manoeuvre clearance";label.style.color="#A65359";legend.append(label);}
  if(zones.length){const label=document.createElement("span");label.textContent="⬡ Extraction zone";label.style.color="#68E4E9";legend.append(label);}
  if(campaign){
   for(const [label,color] of [["Mass signature","#7BDDFC"],["Energy emission","#FFB44F"],["Last known position","#829BB5"]]){
    const e=document.createElement("span");e.textContent="◌ "+label;e.style.color=color;legend.append(e);
   }
  }
  for(const id of new Set(data.occupancy.map(o=>o.teamId))){
   const team=log.teams?.find(t=>t.id===id);
   const label=document.createElement("span");label.textContent=(id===0?"● ":"◇ ")+(team?.name??(id===0?"Friendly":"Hostile"))+(id===0?" (own)":"");
   if(team)label.style.color="rgb("+team.color.r+","+team.color.g+","+team.color.b+")";
   legend.append(label);
  }
 }
}
function updateEdgeIndicator(){
 const anchor=selectedAnchor();
 if(!anchor||playback){edgeButton.hidden=true;return;}
 const rect=canvas.getBoundingClientRect();
 if(!rect.width||!rect.height){edgeButton.hidden=true;return;}
 const point=world(anchor,.35);
 const behind=Vector3.Dot(point.subtract(cam.position),cam.getForwardRay().direction)<=0;
 const projected=Vector3.Project(point,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));
 const edge=edgeIndicator(projected.x*rect.width/engine.getRenderWidth(),projected.y*rect.height/engine.getRenderHeight(),rect.width,rect.height,behind);
 edgeButton.hidden=!edge;
 if(edge){
  edgeButton.style.left=(rect.left+edge.x)+"px";edgeButton.style.top=(rect.top+edge.y)+"px";
  (edgeButton.firstElementChild as HTMLElement).style.transform="rotate("+edge.angle+"rad)";
 }
}

let plannedRoutes:PlannedRoute[]=[];
function updateOrders(){
 syncCommittedGhosts();
 updateWeaponEnvelope(selectedUnits());
 const queued=campaign?groupOrders.segments(friendly(),formations(),byId):orderSegments(orders,friendly(),byId);
 if(campaign){
  // Keep the pre-resolution preview until canonical reconciliation.
  if(!playback||tactical){
   plannedRoutes=playback?[]:groupOrders.values().map(g=>({unitIds:g.unitIds,route:campaign.previewRoute(g)}));
   movementOverlay.setRoutes(plannedRoutes);
  }
  if(options.instrumentation)canvas.dataset.testRoutes=JSON.stringify(plannedRoutes);
 }else movementOverlay.setOrders(playback?[]:queued);
 canvas.dataset.orderCount=String(queued.length);
 const chosen=currentQueue()?.[0];
 if(chosen!==undefined)canvas.dataset.order=chosen;else delete canvas.dataset.order;
 button("endTurn").disabled=playback!==null||!friendly().length||(!campaign&&queued.length===0)||Boolean(campaign?.deployment?.ready);
 disable("holdBtn",!hasSelectionOrders());
 if(campaign&&element("holdBtn"))button("holdBtn").hidden=!hasSelectionOrders();
 disable("multiSelect",!!playback);
 disable("abandonBtn",!!playback);
 if(campaign){
  const touched=extractionGroupZone(selectedUnits(),zones);
  const pending=extractionOrders.find(o=>groupKey(o.unit_ids)===groupKey(selectedIds));
  const charging=selectedIds.some(id=>chargeState(id)?.zone_id!=null||extractionOrders.some(o=>o.start&&o.unit_ids.includes(id)));
  const chargeAction=pending?pending.start:!charging;
  const chargeLabel=pending?(pending.start?"Undo charge order":"Undo cancel order"):charging?"Cancel charge":"Charge drive";
  const charge=button("chargeBtn");
  charge.dataset.available=String(!!pending||charging||touched!==undefined);
  if(charge.dataset.available!=="true")charge.hidden=true;
  charge.disabled=!!playback;
  charge.dataset.start=String(chargeAction);
  charge.dataset.cancel=String(!!pending||charging);
  charge.setAttribute("aria-label",chargeLabel);charge.title=chargeLabel;
  disable("lootBtn",!!playback||!friendly().length);
  const salvage=button("salvageBtn");
  salvage.dataset.available=String(log.loot.some(l=>!l.claimed&&selectedUnits().some(u=>distance(u.pos,l.pos)<=1)));
  salvage.disabled=!!playback;
  if(salvage.dataset.available!=="true")salvage.hidden=true;
  canvas.dataset.extractionOrders=JSON.stringify(extractionOrders);
 }
 renderFleet();
 updateActivityHud();
 updateMode();
}
function selectionStatus(){
 const anchor=selectedAnchor(),members=selectedUnits();if(!anchor||!members.length){status.textContent="";return;}
 const id=currentQueue()?.[0], target=id===undefined?undefined:byId.get(id);
 const speed=Math.min(...members.map(u=>u.movement_range));
 const used=members.reduce((sum,u)=>sum+u.inventory_used,0),capacity=members.reduce((sum,u)=>sum+u.inventory_slots,0);
 const cargo=campaign?" · Cargo "+used+"/"+capacity+(used>=capacity?" (full)":""):"";
 const route=plannedRoutes.find(p=>groupKey(p.unitIds)===groupKey(selectedIds))?.route;
 if(route){
  const info=routeSummary(route);
  status.textContent=selectedLabel()+cargo+" · "+(info.blocked?"Route blocked — change destination or split formation":info.steps+" hexes · "+info.turns+" turns"+(info.uncertain?" (unscanned route)":""));
  return;
 }
 status.textContent=selectedLabel()+cargo+" · "+(target?"Move "+distance(anchor,target)+" hexes · "+speed+" per turn":speed+" per turn · click a destination");
}
function renderFleet(){
 if(!fleetList||!campaign)return;
 fleetList.replaceChildren();
 const d=campaign.deployment;
 const own=friendly().filter(u=>d?.ships.some(ship=>ship.unit_id===u.id));
 setText("fleetOutcomes",[d?.returned.length?"Extracted: "+d.returned.map(id=>"#"+id).join(", "):"",d?.destroyed.length?"Lost: "+d.destroyed.map(id=>"#"+id).join(", "):""].filter(Boolean).join(" · "));
 for(const formation of formations()){
  const heading=document.createElement("button");heading.className="formation-heading";heading.dataset.formationId=String(formation.id);
  heading.textContent="F"+formation.id+" · "+formation.unit_ids.length+" ships · "+formation.movement_range+"/turn";
  heading.title="Formation "+formation.id+" · "+formation.unit_ids.length+" ships · "+formation.movement_range+"/turn";
  const charging=formation.unit_ids.map(chargeState).filter(s=>s?.zone_id!=null);
  if(charging.length)heading.title+=" · "+charging.length+"/"+formation.unit_ids.length+" charging"+(charging.length===formation.unit_ids.length?" · "+Math.max(...charging.map(s=>Math.max(0,s!.required-s!.progress)))+" turns":"");
  heading.setAttribute("aria-label",heading.title);
  heading.setAttribute("aria-pressed",String(selectedFormation()?.id===formation.id));heading.disabled=!!playback;
  heading.onclick=()=>{clearDrill();selectMembers(formation.unit_ids);};
  const group=document.createElement("section");group.className="expedition-formation";group.append(heading);fleetList.append(group);
  const members=own.filter(u=>formation.unit_ids.includes(u.id));
  const tiles=members.map(u=>{
   const ship=d!.ships.find(x=>x.unit_id===u.id)!;
   const charge=chargeState(u.id),queuedCharge=extractionOrders.find(o=>o.unit_ids.includes(u.id));
   const drive=queuedCharge?(queuedCharge.start?"Extraction ordered":"Cancel ordered"):charge?.zone_id!=null?
    "Drive "+charge.progress+"/"+charge.required+(charge.progress>=charge.required?" · Ready, awaiting formation":" · "+(charge.required-charge.progress)+" turns"):
    charge?.progress?"Residual charge "+charge.progress:"Drive idle"+(charge?" · "+charge.required+" turns":"");
   const activity=lootOrders.some(o=>o.unit_id===u.id)?"Opening salvage":log.loot.some(l=>!l.claimed&&l.progress>=l.required&&distance(u.pos,l.pos)<=1)?"Loot ready":groupOrders.forUnit(u.id)?.targets.length?"Moving ("+groupOrders.forUnit(u.id)!.targets.length+")":"Idle";
   const capital=ship.ship_id===d!.capital_ship_id;
   const name=(capital?"Capital ship":u.archetype)+" #"+ship.ship_id;
   const status=activity+" · Hull "+u.hp+"/"+ship.max_hp+" · Cargo "+u.inventory_used+"/"+u.inventory_slots+" · "+ship.cash_cargo+" CR · "+ship.modules.length+" modules unsecured · "+drive;
   return {id:ship.ship_id,unitId:u.id,name,archetype:capital?"capital":u.archetype,hp:u.hp,maxHp:ship.max_hp,focused:selectedIds.includes(u.id),disabled:!!playback,status};
  });
  group.append(fleetSelector(tiles,id=>{
   const unit=tiles.find(t=>t.id===id)!.unitId;
   if(multiSelect)toggleMember(unit);else {activateShip(unit,true);}
  },()=>{}));
  for(const tile of tiles.filter(t=>t.focused)){
   const detail=document.createElement("p");detail.className="fleet-selection-status";
   const unit=members.find(u=>u.id===tile.unitId)!;
   detail.textContent="#"+tile.id+" · ▣ "+unit.inventory_used+"/"+unit.inventory_slots;
   detail.title=tile.status;group.append(detail);
  }
 }
}
const combatLogPanel=element("combatLogPanel");
const combatLogEntries=element("combatLogEntries");
function showPanelTab(fleet:boolean){
 const f=element("fleetPanel"),l=element("logContent");if(!f||!l)return;
 f.hidden=!fleet;l.hidden=fleet;
 element("fleetTab")?.setAttribute("aria-pressed",String(fleet));element("logTab")?.setAttribute("aria-pressed",String(!fleet));
 if(!fleet){multiSelect=false;element("multiSelect")?.setAttribute("aria-pressed","false");}
}
function setCombatLogOpen(open:boolean){
 if(!combatLogPanel)return;
 if(!open){multiSelect=false;element("multiSelect")?.setAttribute("aria-pressed","false");}
 combatLogPanel.hidden=!open;element("combatLogBtn")?.setAttribute("aria-expanded",String(open));
}
function showCombat(events:Log["events"]){
 const notice=element("combatNotice");
 const isCombat=(event:Log["events"][number])=>event.type==="attack"||event.type==="unit_destroyed";
 const messages=campaignMessages(events.filter(event=>!isCombat(event)),deploymentNames);
 for(const event of events)if(event.type==="extraction_signature"&&"team_id" in event&&event.team_id===0)messages.push("Extraction signature · Zone "+event.zone_id);
 if(notice){notice.textContent=messages.join("\n");notice.hidden=!messages.length;}
 const combatMessages=campaignMessages(events.filter(isCombat),deploymentNames);
 if(combatLogEntries&&combatMessages.length){
  for(const message of combatMessages){const entry=document.createElement("li");entry.textContent=`Turn ${log.turn} · ${message}`;combatLogEntries.append(entry);}
  const empty=element("combatLogEmpty");if(empty)empty.hidden=true;
 }
}
const loops=(locations:Cell[])=>locations.map(c=>{const center=world(c,.02);return Array.from({length:7},(_,i)=>{const a=Math.PI/6+i*Math.PI/3;return center.add(new Vector3(Math.cos(a)*HEX_SIZE,0,Math.sin(a)*HEX_SIZE));});});
const makeGrid=(name:string,locations:Cell[],color:Color3,width:number)=>{if(!locations.length)return null;const m=CreateGreasedLine(name,{points:loops(locations)},{color,width},scene);m.isPickable=false;m.applyFog=true;return m;};
// Persistent, non-pickable outline of the clearance band. Individual hull
// cells are still selectable inside it, but it is not a destination surface.
if(manoeuvreRadius>log.grid_radius){
 const rim=cells.filter(c=>Math.max(Math.abs(c.q),Math.abs(c.r),Math.abs(c.q+c.r))===log.grid_radius+1);
 makeGrid("manoeuvre-clearance",rim,new Color3(.42,.15,.18),.045);
 const outer=cells.filter(c=>Math.max(Math.abs(c.q),Math.abs(c.r),Math.abs(c.q+c.r))===manoeuvreRadius);
 makeGrid("manoeuvre-outer-limit",outer,new Color3(.30,.10,.13),.035);
}
const coverageCells=(ids:ReadonlySet<string>)=>{
 if(!tactical)return [];
 const engaged=campaign?engagementZones(log,visible):[];
 return cells.filter(c=>ids.has(c.id)&&(!engaged.length||engaged.some(z=>travelDistance(c,z.ship.pos)<=z.radius)));
};
const coverageMesh=(name:string,ids:ReadonlySet<string>)=>makeGrid(name,coverageCells(ids),new Color3(.17,.40,.58),.038);
function syncSensorGrid(){
 const locations=coverageCells(visible),key=locations.map(c=>c.id).join(",");
 if(key===sensorKey&&(sensorGrid!==null||!locations.length))return;
 sensorGrid?.dispose(false,true);
 sensorGrid=makeGrid("sensor-coverage",locations,new Color3(.17,.40,.58),.038);
 sensorKey=key;
}
function syncShips(ships:readonly Unit[],observed:ReadonlySet<string>){
 for(const [id,u] of units){if(!ships.some(s=>s.id===id&&s.hp>0&&(godView||s.team_id===0||observed.has(s.pos.id)))){u.dispose();units.delete(id);}}
 for(const u of ships.filter(u=>u.hp>0&&(godView||u.team_id===0||observed.has(u.pos.id))))syncShip(u);
}
function syncShip(u:Unit){
  let root=units.get(u.id);if(!root){
   root=new TransformNode("unit-"+u.id,scene);units.set(u.id,root);
   if(!shipModels.attach(root,visualHull(u),u.team_id===0,u.hull_dimensions,visualLoadout(u))){
   const length=u.hull_dimensions.length*WORLD_UNIT_TO_SCENE;const width=u.hull_dimensions.width*WORLD_UNIT_TO_SCENE;
   const body=MeshBuilder.CreateCylinder("placeholder-keel",{height:length,diameterTop:width*.3,diameterBottom:width,tessellation:4},scene);
   body.rotation.x=Math.PI/2;body.scaling.z=.4;body.position.y=width*.2;body.parent=root;body.material=hullMat;body.isPickable=false;
   for(const side of [-1,1]){const nacelle=MeshBuilder.CreateBox("nacelle",{width:width*.32,height:width*.33,depth:length*.56},scene);nacelle.position.set(side*width*.46,width*.2,-length*.19);nacelle.parent=root;nacelle.material=panelMat;nacelle.isPickable=false;}
   const bridge=MeshBuilder.CreateBox("bridge",{width:width*.5,height:width*.3,depth:length*.2},scene);bridge.position.set(0,width*.4,length*.18);bridge.parent=root;bridge.material=u.team_id===0?ownedMat:enemyMat;bridge.isPickable=false;
   }
  }
  root.setEnabled(true);
  root.position.copyFrom(world(hullCentre(u.pos,u.hull_dimensions.length,headingYaw(u.heading)),.35));
  root.rotation.set(0,headingYaw(u.heading),0);
  root.scaling.setAll(1);
}
const recalc=(rebuildGrid=true)=>{
 visible=coverage(log);
 signatureGrid?.dispose(false,true);chargingGrid?.dispose(false,true);
 const detected=new Set(log.events.flatMap(e=>e.type==="extraction_signature"&&"team_id" in e&&e.team_id===0?[e.zone_id]:[]));
 signatureGrid=makeGrid("extraction-signature",zones.filter(z=>detected.has(z.id)).flatMap(z=>z.cells),new Color3(1,.66,.25),.20);
 chargingGrid=makeGrid("charging-drives",friendly().filter(u=>chargeState(u.id)?.zone_id!=null).map(u=>u.pos),new Color3(.3,1,.95),.20);
 canvas.dataset.chargingCount=String(friendly().filter(u=>chargeState(u.id)?.zone_id!=null).length);
 if(rebuildGrid)syncSensorGrid();
 // Keep opened containers visible even after their contents have been claimed.
 const confirmed=new Map<string,{pos:Cell;open:boolean;kind:LootKind}>();
 for(const l of log.loot.filter(l=>(!l.claimed||(!!campaign&&l.id===l.container_id))&&(godView||visible.has(l.pos.id)))){
  const open=!!campaign&&l.progress>=l.required;
  const existing=confirmed.get(l.pos.id);
  confirmed.set(l.pos.id,{pos:l.pos,open:open||!!existing?.open,kind:existing?.kind??l.kind});
 }
 canvas.dataset.openLootCount=String([...confirmed.values()].filter(l=>l.open).length);
 // Retain unchanged scene objects across snapshot reconciliation. Rebuilding
 // their geometry each turn can leave a frame waiting for a new material/effect.
 for(const [id,visual] of cargoVisuals){
  const next=confirmed.get(id);
  if(!next||next.open!==visual.open||next.kind!==visual.kind){visual.root.dispose();visual.ring.dispose();cargoVisuals.delete(id);}
 }
 for(const {pos,open,kind} of confirmed.values()){
  if(cargoVisuals.has(pos.id))continue;
  const mat=open?openSalvageMat:salvageMat;
  const root=new Mesh("cargo-capsule",scene);root.position=world(pos,.78);root.isPickable=false;
  buildSalvage(scene,root,kind,open,cargoHullMat,cargoFrameMat,open?cargoMaterials.open:cargoMaterials.sealed);
  const ring=MeshBuilder.CreateTorus(open?"opened-salvage-ring":"salvage-ring",{diameter:open?2.02:1.9,thickness:open?.17:.09,tessellation:24},scene);ring.position=world(pos,.08);ring.material=mat;ring.isPickable=false;
  cargoVisuals.set(pos.id,{root,ring,open,kind});
 }
 const exits=log.exits.filter(x=>!zoneByCell.has(x.pos.id));
 for(const [id,mesh] of exitVisuals)if(!exits.some(x=>x.pos.id===id)){mesh.dispose();exitVisuals.delete(id);}
 for(const x of exits)if(!exitVisuals.has(x.pos.id)){const m=MeshBuilder.CreateCylinder("extraction",{height:.06,diameter:.8,tessellation:3},scene);m.position=world(x.pos,.05);m.material=ownedMat;m.isPickable=false;exitVisuals.set(x.pos.id,m);}
 syncShips(log.units,visible);
 updateTacticalGrid();
 canvas.dataset.visibleCells=String(visible.size);canvas.dataset.shipCount=String(units.size);canvas.dataset.turn=String(log.turn);

 document.querySelector("#turn")!.textContent="Turn "+log.turn;
 status.textContent=visible.size+" visible hexes · "+friendly().length+" friendly ships";
};
function pick(x:number,y:number):Cell|undefined{
 const rect=canvas.getBoundingClientRect();const ray=scene.createPickingRay(x-rect.left,y-rect.top,Matrix.Identity(),cam);const t=ray.intersectsPlane(new Plane(0,1,0,0));
 if(t===null||t<0)return;const p=ray.origin.add(ray.direction.scale(t));const {q,r}=roundAxial(worldToAxial(p));
 return byCoord.get(key(q,r));
}
function mark(c:Cell|undefined){
 if(playback&&c)return;
 showBodyGhost(c);
 const id=c?.id??"";if(id===lastHover)return;lastHover=id;
 planningGrid?.dispose(false,true);planningGrid=null;highlight?.dispose(false,true);highlight=null;
 if(!c){hover.textContent="";return;}
 const belief=log.beliefs?.find(b=>b.team_id===0)?.cells.find(b=>b.cell_id===c.id);
 const salvage=visible.has(c.id)?log.loot.filter(l=>!l.claimed&&l.pos.id===c.id):[];
 const open=salvage.filter(l=>l.progress>=l.required);
 const salvageLabel=salvage.length?" · "+(open.length?open.length+" revealed items · Open container":"Sealed salvage") : (visible.has(c.id)&&log.loot.some(l=>l.id===l.container_id&&l.claimed&&l.pos.id===c.id)?" · Empty container":"");
 hover.textContent="q "+c.q+" · r "+c.r+(!orderable(c)?" · Manoeuvre clearance (no destinations)":"")+(visible.has(c.id)?" · directly observed":" · outside visual range")+
  (zoneByCell.has(c.id)?" · Extraction zone "+zoneByCell.get(c.id):"")+salvageLabel+
  (!campaign&&belief?" · enemy "+Math.round(belief.enemy*100)+"% · salvage "+Math.round(belief.loot*100)+"%":"");
 highlight=makeGrid("hover",[c],new Color3(.85,.98,1),.14);
 if(tactical&&!visible.has(c.id))planningGrid=makeGrid("planning",cells.filter(p=>distance(c,p)<=2&&!visible.has(p.id)),new Color3(.14,.25,.34),.045);
}
// A projection is only valid for the camera/selection that rendered it.
function invalidateTestTargets(){
 if(!options.instrumentation)return;
 for(const key of ["testTarget","testGroupTarget","testExit","testDestination","testShipPositions"])delete canvas.dataset[key];
}
function selectMembers(ids:readonly number[],primary?:number){
 if(playback)return;
 clearMovementPreview();
 inspectedTarget=undefined;
 selectedIds=[...new Set(ids)].filter(id=>friendly().some(u=>u.id===id));
 selected=primary!==undefined&&selectedIds.includes(primary)?primary:selectedIds[0]??0;
 invalidateTestTargets();
 element("scout")?.setAttribute("aria-pressed",String(selected===1));element("dread")?.setAttribute("aria-pressed",String(selected===2));
 updateSelectionHighlight();updateOrders();selectionStatus();
}
function toggleMember(id:number){selectMembers(selectedIds.includes(id)?selectedIds.filter(x=>x!==id):[...selectedIds,id],id);}
function selectShip(id:number){selectMembers([id],id);}
function focusSelection(){
 const anchor=selectedAnchor();if(playback||!anchor)return;
 clearDrill();invalidateTestTargets();
 const centre=world(anchor);cam.target.copyFrom(centre);
 // Frame the whole selected formation, including a hex of clearance. A
 // full-height portrait canvas has a much narrower horizontal field of view.
 const aspect=canvas.clientWidth&&canvas.clientHeight?canvas.clientWidth/canvas.clientHeight:1;
 const halfFov=Math.atan(Math.tan(cam.fov/2)*Math.min(1,aspect));
 const extent=Math.max(HEX_SIZE,...selectedUnits().flatMap(u=>(u.occupied_cells??[u.pos]).map(p=>Vector3.Distance(centre,world(p))+HEX_SIZE)));
 cam.radius=Math.min(maxZoom,Math.max(20,extent/Math.sin(halfFov)));
}
function focus(id:number){if(playback||!friendly().some(u=>u.id===id))return;selectShip(id);focusSelection();}
let lastActivation:{id:number;time:number}|undefined;
let drillTimer:number|undefined,drillId:number|undefined;
function clearDrill(apply=false){
 if(drillTimer!==undefined)window.clearTimeout(drillTimer);
 const id=drillId;drillTimer=undefined;drillId=undefined;
 if(apply&&id!==undefined)selectShip(id);
}
function activateShip(id:number,individual=false){
 const now=performance.now();
 if(lastActivation?.id===id&&now-lastActivation.time<=325){clearDrill();lastActivation=undefined;focusSelection();return;}
 clearDrill();lastActivation={id,time:now};
 if(!campaign||individual||selectedIds.length===1&&selectedIds[0]===id){selectShip(id);return;}
 const formation=formations().find(f=>f.unit_ids.includes(id));
 if(formation&&selectedFormation()?.id===formation.id&&formation.unit_ids.length>1){
  // A deliberate second click drills down; a fast double-click focuses the
  // existing formation rather than changing selection halfway through.
  drillId=id;drillTimer=window.setTimeout(()=>clearDrill(true),325);
 }else if(formation)selectMembers(formation.unit_ids,id);
 else selectShip(id);
}
function cancelLootApproaches(ids:readonly number[]){
 const cancelled=lootApproaches.filter(a=>a.unitIds.some(id=>ids.includes(id)));
 for(const a of cancelled)groupOrders.cancel(a.unitIds);
 lootApproaches=lootApproaches.filter(a=>!cancelled.includes(a));
}
function issueDestination(c:Cell,heading?:HexHeading){
 clearDrill(true);lastActivation=undefined;
 if(!selectedIds.length)return;
 if(campaign&&!orderable(c)){status.textContent="Manoeuvre clearance · select a destination inside the boundary";return;}
 if(campaign){
  const queued=groupOrders.get(selectedIds);
  const index=destinationPoseIndex(c,heading);
  if(heading!==undefined&&!arrivalHeadingAvailable(c,heading))return;
  const pose=index===undefined?undefined:reachabilityCache?.response?.poses[index];
  const target=pose?.pivot.id??c.id,arrivalHeading=heading??pose?.heading;
  const current=queued?.targets??[];
  const cancelling=current.length===1&&current[0]===target&&queued?.arrivalHeading===arrivalHeading;
  if(!cancelling){
   const targets=[target];
   try{
    const preview=campaign.previewRoute({unitIds:[...selectedIds],targets,arrivalHeading});
    if(routeSummary(preview).blocked){status.textContent="Destination unreachable";return;}
   }catch{status.textContent="Destination unreachable";return;}
  }
  cancelLootApproaches(selectedIds);
  lootOrders=lootOrders.filter(o=>!selectedIds.includes(o.unit_id));
  extractionOrders=extractionOrders.filter(o=>!o.start||!o.unit_ids.some(id=>selectedIds.includes(id))||groupKey(o.unit_ids)===groupKey(selectedIds));
  if(heading===undefined||!cancelling)groupOrders.issue(selectedIds,target,false,arrivalHeading);
  syncCommittedGhosts();
  const order=groupOrders.get(selectedIds);
  const geometry=arrivalHeading&&reachabilityCache?.response?.geometry.find(g=>g.heading===arrivalHeading);
  if(order&&arrivalHeading&&geometry){
   const key=ghostKey(selectedIds,target,arrivalHeading);
   if(!committedGhosts.has(key))committedGhosts.set(key,createBodyGhost({pivot:pose?.pivot??c,heading:arrivalHeading},geometry.members));
  }
  clearMovementPreview();multiSelect=false;element("multiSelect")?.setAttribute("aria-pressed","false");}
 else {const queue=orders.get(selected)??[];if(queue.length===1&&queue[0]===c.id)orders.delete(selected);else orders.set(selected,[c.id]);}
 updateOrders();selectionStatus();
}
// Rotation changes the queued pose without changing its canonical pivot.
function issueArrivalHeading(heading:HexHeading){
 if(!campaign||!tactical||playback||!selectedIds.length)return;
 const queued=groupOrders.get(selectedIds);
 const anchor=selectedAnchor();
 const pivot=queued?.targets[0]??anchor?.id;
 const cell=pivot===undefined?undefined:byId.get(pivot);
 if(!cell)return;
 if(pivot===anchor?.id&&selectedUnits().every(u=>u.heading===heading)){
  if(queued){groupOrders.cancel(selectedIds);clearMovementPreview();updateOrders();selectionStatus();}
  return;
 }
 if(!arrivalHeadingAvailable(cell,heading))return;
 issueDestination(cell,heading);
}
function queueExtraction(start:boolean){
 if(playback||!campaign||!selectedIds.length)return;
 const key=groupKey(selectedIds);
 const existing=extractionOrders.find(o=>groupKey(o.unit_ids)===key&&o.start===start);
 extractionOrders=extractionOrders.flatMap(o=>{
  const remaining=o.unit_ids.filter(id=>!selectedIds.includes(id));
  return remaining.length?[{...o,unit_ids:remaining}]:[];
 });
 if(!existing){
  if(start){cancelLootApproaches(selectedIds);lootOrders=lootOrders.filter(o=>!selectedIds.includes(o.unit_id));}
  if(start&&groupOrders.values().some(o=>o.unitIds.some(id=>selectedIds.includes(id))&&groupKey(o.unitIds)!==key))groupOrders.cancel(selectedIds);
  extractionOrders.push({unit_ids:[...selectedIds],start});
 }
 updateOrders();
}
if(element("chargeBtn"))button("chargeBtn").onclick=()=>queueExtraction(button("chargeBtn").dataset.start==="true");
// Opening is a tactical order. Revealed inventory is manipulated directly in
// the planning phase, using the same authoritative action API for pointer and keyboard.
const lootDialog=element("lootDialog") as HTMLDialogElement|null;
type CargoSource={kind:"loot";item:LootView}|{kind:"cargo";item:CargoItem;unitId:number};
function queueOpening(item:LootView,unit:Unit){
 for(const a of [...lootApproaches])if(a.containerId===item.container_id)cancelLootApproaches(a.unitIds);
 const ids=interactionGroup(unit.id).map(u=>u.id);
 groupOrders.cancel(ids);
 extractionOrders=extractionOrders.flatMap(o=>{const rest=o.unit_ids.filter(id=>!ids.includes(id));return rest.length?[{...o,unit_ids:rest}]:[];});
 if(ids.some(id=>chargeState(id)?.zone_id!=null))extractionOrders.push({unit_ids:ids,start:false});
 lootOrders=lootOrders.filter(o=>!ids.includes(o.unit_id)&&!log.loot.some(l=>l.id===o.loot_id&&l.container_id===item.container_id));
 lootOrders.push({unit_id:unit.id,loot_id:item.id,cargo_cell:null});
}
function queueSalvage(cell:Cell){
 if(!campaign||playback||!visible.has(cell.id))return false;
 const item=log.loot.find(l=>!l.claimed&&l.pos.id===cell.id);
 if(!item)return false;
 const members=selectedUnits();
 if(!members.length){status.textContent="Select a ship or formation to collect salvage";return true;}
 const plan=lootApproach(members,cell,(ids,target)=>campaign.previewSalvageApproach(ids,target));
 if(!plan){status.textContent="No reachable approach to salvage";return true;}
 const ids=members.map(u=>u.id);
 cancelLootApproaches(ids);
 const competing=lootApproaches.filter(a=>a.containerId===item.container_id);
 for(const a of competing)cancelLootApproaches(a.unitIds);
 groupOrders.cancel(ids);
 lootOrders=lootOrders.filter(o=>!ids.includes(o.unit_id)&&!log.loot.some(l=>l.id===o.loot_id&&l.container_id===item.container_id));
 extractionOrders=extractionOrders.flatMap(o=>{const rest=o.unit_ids.filter(id=>!ids.includes(id));return rest.length?[{...o,unit_ids:rest}]:[];});
 if(plan.target){
  groupOrders.issue(ids,plan.target,false);
  lootApproaches.push({unitIds:ids,unitId:plan.unitId,containerId:item.container_id,cellId:cell.id});
  updateOrders();status.textContent="Approaching salvage";
 }else if(item.progress>=item.required){
  updateOrders();openLootPanel(cell.id,plan.unitId);
 }else{
  queueOpening(item,members.find(u=>u.id===plan.unitId)!);
  updateOrders();status.textContent=tactical?"Opening ordered · End turn to progress":"Opening ordered";
 }
 return true;
}
// Advance an approach only after the authoritative movement has finished.
// If combat interrupted travel, defer the cargo dialog until exploration resumes.
function progressLootApproaches(allowDialog:boolean){
 let ready:{cellId:string;unitId:number}|undefined;
 for(const a of [...lootApproaches]){
  const item=log.loot.find(l=>!l.claimed&&l.container_id===a.containerId);
  const members=friendly().filter(u=>a.unitIds.includes(u.id));
  const remove=()=>{lootApproaches=lootApproaches.filter(x=>x!==a);groupOrders.cancel(a.unitIds);};
  if(!campaign||members.length!==a.unitIds.length||(!item&&visible.has(a.cellId))){remove();lootNotice="Salvage approach interrupted";continue;}
  const unit=item&&members.find(u=>distance(u.pos,item.pos)<=1);
  if(!item||!unit){
   if(groupOrders.get(a.unitIds))continue;
   // A changed pose or obstruction can invalidate the previous berth.
   // Replan once the canonical movement has finished; avoid repeating a
   // stalled destination and spending turns indefinitely.
   const plan=item&&lootApproach(members,item.pos,(ids,target)=>campaign.previewSalvageApproach(ids,target));
   if(plan?.target&&plan.target!==a.failedTarget){
    a.unitId=plan.unitId;groupOrders.issue(a.unitIds,plan.target,false);continue;
   }
   remove();lootNotice="No reachable approach to salvage";continue;
  }
  groupOrders.cancel(a.unitIds);
  if(item.progress>=item.required){
   if(!allowDialog||ready)continue;
   remove();ready={cellId:item.pos.id,unitId:unit.id};
  }else{
   remove();queueOpening(item,unit);
  }
 }
 return ready;
}
function openLootPanel(focusCell?:string,preferredUnit?:number,cargoOnly=false){
 if(!campaign||playback||!lootDialog||!friendly().length)return;
 const primary=friendly().find(u=>u.id===preferredUnit)??focusedCargoShip(focusCell);
 const grid=element("cargoGrid")!,nearbyGrid=element("nearbyCargo")!,list=element("lootList")!,info=element("lootInfo")!,jettison=element("cargoActions")!;
 let chosen:CargoSource|undefined;
 let ghost:HTMLElement|undefined;
 const label=(u:Unit)=>u.archetype+" #"+(deploymentNames.get(u.id)??u.id);
 const name=(item:Pick<LootView,"module"|"value">)=>item.module?
   item.module.kind.replaceAll("_"," "):item.value+" CR";
 const visualItem=(button:HTMLButtonElement,item:Pick<LootView,"module"|"value"|"size">)=>{
   button.classList.add("cargo-visual");
   const description=name(item)+" · "+item.size+" cells";
   button.title=description;button.setAttribute("aria-label",description);
   button.replaceChildren();
   if(item.module){
     const image=document.createElement("img");
     image.src=import.meta.env.BASE_URL+"assets/inventory/"+item.module.kind+".png";
     image.alt="";image.draggable=false;
     const fallback=document.createElement("span");fallback.className="cargo-fallback";fallback.textContent=item.module.kind.replaceAll("_"," ");fallback.hidden=true;
     image.onerror=()=>{image.hidden=true;fallback.hidden=false;};
     button.append(image,fallback);
   }else{
     const credit=document.createElement("span");credit.className="cargo-credit";credit.textContent="¤";button.append(credit);
   }
   if(!item.module){const detail=document.createElement("span");detail.className="cargo-quantity";detail.textContent=String(item.value);button.append(detail);}
 };
 const itemId=(source:CargoSource)=>source.kind==="loot"?source.item.id:source.item.loot_id;
 const accessible=()=>cargoOnly?[]:log.loot.filter(l=>!l.claimed&&friendly().some(u=>distance(u.pos,l.pos)<=1));
 const allowed=(source:CargoSource,target:HTMLElement):CargoAction|undefined=>{
   const id=itemId(source);
   if(target.dataset.jettison!==undefined)return source.kind==="cargo"?{type:"move",unit_id:source.unitId,loot_id:id,cell:null}:undefined;
   const to=friendly().find(u=>u.id===Number(target.dataset.cargoUnit)),cell=Number(target.dataset.cell);
   if(!to||!Number.isInteger(cell)||cell<0||cell%2+source.item.size>2||cell+source.item.size>to.inventory_slots)return;
   const own=source.kind==="cargo"&&source.unitId===to.id;
   if(source.kind==="cargo"&&own&&source.item.cell===cell)return;
   const overlaps=to.cargo.filter(i=>!(own&&i.loot_id===id)&&cell+source.item.size>i.cell&&i.cell+i.size>cell);
   if(overlaps.length){
     const stack=overlaps[0];
     if(overlaps.length!==1||source.item.module||stack.module||source.item.size!==1||stack.size!==1||stack.cell!==cell||stack.value+source.item.value>0xffffffff)return;
   }
   if(source.kind==="loot"){
     if(!canReachLoot(to.id,source.item.pos))return;
     return {type:"take",unit_id:to.id,loot_id:id,cell};
   }
   const from=friendly().find(u=>u.id===source.unitId);
   if(!from||(!interactionGroup(from.id).some(u=>u.id===to.id)&&distance(to.pos,from.pos)>1))return;
   return own?{type:"move",unit_id:from.id,loot_id:id,cell}:{type:"transfer",from_unit:from.id,to_unit:to.id,loot_id:id,cell};
 };
 const targetAt=(x:number,y:number)=>document.elementFromPoint(x,y)?.closest<HTMLElement>("[data-cargo-unit],[data-jettison]");
 const highlightTargets=()=>{
   lootDialog.querySelectorAll<HTMLElement>("[data-cargo-unit],[data-jettison]").forEach(t=>t.classList.toggle("drop-valid",!!chosen&&!!allowed(chosen,t)));
   lootDialog.querySelectorAll<HTMLElement>("[data-source]").forEach(t=>t.classList.toggle("cargo-selected",!!chosen&&t.dataset.source===sourceKey(chosen)));
 };
 const sourceKey=(source:CargoSource)=>source.kind+":"+itemId(source);
 const clearPreview=()=>lootDialog.querySelectorAll(".drop-hover,.drop-invalid").forEach(t=>t.classList.remove("drop-hover","drop-invalid"));
 const preview=(source:CargoSource,target:HTMLElement|undefined)=>{
   clearPreview();if(!target)return;
   const valid=!!allowed(source,target),style=valid?"drop-hover":"drop-invalid";
   target.classList.add(style);
   if(target.dataset.cargoUnit===undefined)return;
   const start=Number(target.dataset.cell);
   for(const tile of lootDialog.querySelectorAll<HTMLElement>("[data-cargo-unit][data-cell]")){
     const cell=Number(tile.dataset.cell),span=Number(tile.dataset.span??1);
     if(tile.dataset.cargoUnit===target.dataset.cargoUnit&&cell<start+source.item.size&&cell+span>start&&Math.floor(cell/2)===Math.floor(start/2))tile.classList.add(style);
   }
 };
 const cleanDrag=()=>{ghost?.remove();ghost=undefined;clearPreview();};
 const choose=(source:CargoSource|undefined)=>{
   chosen=source;
   info.textContent=source?name(source.item)+" · "+source.item.size+" cells · "+source.item.value+" CR. Select a highlighted cargo cell"+(source.kind==="cargo"?", or jettison it.":"."):"Double-click loot to collect it, or drag it into a hold. Transfers are instant.";
   highlightTargets();
   if(source&&!lootDialog.querySelector(".drop-valid"))info.textContent=name(source.item)+" · "+source.item.size+" cells · "+source.item.value+" CR. No valid destination.";
 };
 const apply=(action:CargoAction)=>{
   try{
     const result=campaign.cargoAction(action) as unknown as Log;
     // Keep the last tactical events for the map; the action returns its own events.
     log={...result,events:log.events};
     campaign.refresh();mark(undefined);recalc();updateOrders();selectionStatus();
     if(result.events.length)showCombat(result.events);
     chosen=undefined;render();
     info.textContent="Cargo updated · No turn spent.";
   }catch(error){choose(undefined);info.textContent=String(error);}
 };
 const drop=(target:HTMLElement|undefined)=>{
   if(!chosen||!target)return false;
   const action=allowed(chosen,target);
   if(!action)return false;
   apply(action);return true;
 };
 const quickTake=(source:Extract<CargoSource,{kind:"loot"}>)=>{
    const slots=Array.from(lootDialog.querySelectorAll<HTMLElement>("[data-cargo-unit][data-cell]"));
    for(const slot of [...slots.filter(t=>t.dataset.source===undefined),...slots.filter(t=>t.dataset.source!==undefined)]){
      const action=allowed(source,slot);
      if(action){apply(action);return;}
    }
    choose(source);
    info.textContent="No valid space or compatible stack in reach.";
  };
  const attachSource=(b:HTMLButtonElement,source:CargoSource)=>{
   b.dataset.source=sourceKey(source);b.classList.add("cargo-draggable");
   let dragged=false;
   b.onclick=e=>{
      if(dragged){dragged=false;return;}
      if(source.kind==="loot"&&e.detail===2){quickTake(source);return;}
     if(chosen&&drop(b))return;
     choose(chosen&&sourceKey(chosen)===sourceKey(source)?undefined:source);
   };
   b.onpointerdown=e=>{
     if(e.button!==0)return;
     dragged=false;
     const x=e.clientX,y=e.clientY,id=e.pointerId;
     b.setPointerCapture(id);
     b.onpointermove=move=>{
       if(move.pointerId!==id||(!dragged&&Math.hypot(move.clientX-x,move.clientY-y)<6))return;
       if(!dragged){
         dragged=true;choose(source);ghost=document.createElement("div");ghost.className="cargo-drag-ghost";const tile=b.cloneNode(true) as HTMLElement;tile.removeAttribute("data-source");tile.removeAttribute("data-cargo-unit");tile.removeAttribute("data-cell");tile.removeAttribute("id");tile.setAttribute("aria-hidden","true");tile.setAttribute("tabindex","-1");ghost.setAttribute("aria-hidden","true");ghost.style.width=b.getBoundingClientRect().width+"px";ghost.append(tile);lootDialog.append(ghost);
       }
       if(ghost){ghost.style.left=move.clientX+12+"px";ghost.style.top=move.clientY+12+"px";}
       preview(source,targetAt(move.clientX,move.clientY));
     };
     const done=(event:PointerEvent,cancel:boolean)=>{
       if(event.pointerId!==id)return;
       b.onpointermove=null;b.onpointerup=null;b.onpointercancel=null;
       if(b.hasPointerCapture(id))b.releasePointerCapture(id);
       cleanDrag();
       if(dragged&&!cancel){if(!drop(targetAt(event.clientX,event.clientY)))choose(undefined);}
       else if(cancel)choose(undefined);
     };
     b.onpointerup=up=>done(up,false);b.onpointercancel=cancel=>done(cancel,true);
   };
 };
 const open=(item:LootView,unit:Unit)=>{
   cancelLootApproaches([unit.id]);
   queueOpening(item,unit);
   lootDialog.close();updateOrders();status.textContent=tactical?"Opening ordered · End turn to progress":"Opening ordered";
 };
 const renderHold=(u:Unit,hold:HTMLElement)=>{
   hold.replaceChildren();
   for(let cell=0;cell<u.inventory_slots;cell++){
     const item=u.cargo.find(i=>i.cell===cell);
     if(u.cargo.some(i=>i.cell<cell&&i.cell+i.size>cell))continue;
     const slot=document.createElement("button");slot.className="cargo-cell";
     slot.style.gridColumn="span "+(item?.size??1);slot.textContent="";
     slot.dataset.cargoUnit=String(u.id);slot.dataset.cell=String(cell);slot.dataset.span=String(item?.size??1);
     slot.setAttribute("aria-label",label(u)+" cell "+(cell+1)+": "+(item?name(item):"Empty"));
     if((u.archetype==="dreadnaught"||u.archetype==="capital")&&cell>=u.inventory_slots-2){slot.classList.add("cargo-protected");slot.title="Reinforced module bay";}
     if(item){visualItem(slot,item);slot.setAttribute("aria-label",label(u)+" cell "+(cell+1)+": "+name(item));attachSource(slot,{kind:"cargo",item,unitId:u.id});}
     else slot.onclick=()=>{drop(slot);};
     hold.append(slot);
   }
 };
 const render=()=>{
   const current=friendly().find(u=>u.id===primary.id)??friendly()[0];
   if(!current)return;
   element("lootTitle")!.textContent=cargoOnly?"Cargo":"Cargo / salvage";
   list.parentElement!.hidden=cargoOnly;
   element("primaryCargoTitle")!.textContent=label(current)+" · "+current.inventory_used+"/"+current.inventory_slots;
   renderHold(current,grid);nearbyGrid.replaceChildren();
   const items=accessible();
   const others=friendly().filter(u=>u.id!==current.id&&(selectedIds.includes(u.id)||interactionGroup(current.id).some(m=>m.id===u.id)||distance(u.pos,current.pos)<=1||items.some(l=>canReachLoot(u.id,l.pos))));
   for(const other of others){
     const section=document.createElement("section"),heading=document.createElement("h3"),hold=document.createElement("div");
     heading.textContent=label(other)+" · "+other.inventory_used+"/"+other.inventory_slots;hold.className="cargo-grid";
     renderHold(other,hold);section.append(heading,hold);nearbyGrid.append(section);
   }
   jettison.replaceChildren();
   const discard=document.createElement("button");discard.className="jettison-zone";discard.textContent="Jettison cargo";discard.dataset.jettison="";discard.onclick=()=>{drop(discard);};jettison.append(discard);
   list.replaceChildren();
   const containers=new Map<number,LootView[]>();
   for(const item of items){const group=containers.get(item.container_id)??[];group.push(item);containers.set(item.container_id,group);}
   for(const group of [...containers.values()].sort((a,b)=>Number(b[0].pos.id===focusCell)-Number(a[0].pos.id===focusCell)||Number(b[0].progress>=b[0].required)-Number(a[0].progress>=a[0].required))){
     const item=group[0],sealed=item.progress<item.required;
     const type={floating_cargo:"Floating cargo",sealed_container:"Sealed container",military_cache:"Military cache",wreck:"Shipwreck"}[item.kind];
     const section=document.createElement("section");section.className="loot-container"+(sealed?"":" loot-container-open");section.dataset.containerId=String(item.container_id);
     const heading=document.createElement("h3");heading.textContent=type+" #"+item.container_id+" · "+(sealed?item.progress+"/"+item.required+" turns":"OPEN");const icon=document.createElement("img");icon.className="loot-container-icon";icon.alt="";icon.src=import.meta.env.BASE_URL+"assets/inventory/"+item.kind+(sealed?"":"_open")+".png";icon.onerror=()=>icon.remove();heading.prepend(icon);section.append(heading);
     if(sealed){
       const pending=lootOrders.find(o=>group.some(l=>l.id===o.loot_id));
       for(const u of friendly().filter(u=>distance(u.pos,item.pos)<=1)){
         const b=document.createElement("button");b.className="loot-item";
         b.textContent=pending?.unit_id===u.id?"Cancel opening · "+label(u):"Open with "+label(u)+" ("+(item.required-item.progress)+" turns)";
         b.onclick=()=>{if(pending?.unit_id===u.id){lootOrders=lootOrders.filter(o=>o!==pending);updateOrders();render();}else open(item,u);};section.append(b);
       }
     }else{
       const contents=document.createElement("div");contents.className="cargo-grid loot-contents";
       for(const revealed of group){
         const b=document.createElement("button");b.className="loot-item";b.style.gridColumn="span "+Math.min(2,revealed.size);visualItem(b,revealed);
         attachSource(b,{kind:"loot",item:revealed});contents.append(b);
       }
       section.append(contents);
     }
     list.append(section);
   }
   if(!items.length)list.textContent="No salvage within one hex of a friendly ship.";
   choose(undefined);
 };
 render();if(!lootDialog.open)lootDialog.showModal();updateMode();
}
function focusedCargoShip(cellId?:string):Unit{
 const cell=cellId===undefined?undefined:byId.get(cellId);
 return (cell&&friendly().find(u=>distance(u.pos,cell)<=1))||selectedUnits()[0]||friendly()[0];
}
if(element("lootBtn"))button("lootBtn").onclick=()=>openLootPanel(undefined,undefined,true);
if(element("salvageBtn"))button("salvageBtn").onclick=()=>openLootPanel();
if(element("closeLoot"))button("closeLoot").onclick=()=>lootDialog?.close();
lootDialog?.addEventListener("close",updateMode,{signal});
document.addEventListener("visibilitychange",updateMode,{signal});
if(element("modeBtn"))button("modeBtn").onclick=()=>{
 if(playback)return;
 if(!tactical){setTactical("Manual control");return;}
 if(engagementShips(log,visible).length){modeReason="Hostiles within tactical range";updateMode();return;}
 clearMovementPreview();tactical=false;modeReason="";refreshModeGrid();
 const readyLoot=progressLootApproaches(true);updateOrders();
 if(readyLoot)openLootPanel(readyLoot.cellId,readyLoot.unitId);
};
function hasSelectionOrders(){
 return campaign?selectedIds.some(id=>groupOrders.forUnit(id)||lootOrders.some(o=>o.unit_id===id)||lootApproaches.some(a=>a.unitIds.includes(id))||extractionOrders.some(o=>o.unit_ids.includes(id))):orders.has(selected);
}
function cancelSelectionOrders(){
 clearDrill();lastActivation=undefined;
 mark(undefined);clearMovementPreview();
 if(campaign){
  cancelLootApproaches(selectedIds);groupOrders.cancel(selectedIds);
  lootOrders=lootOrders.filter(o=>!selectedIds.includes(o.unit_id));
  extractionOrders=extractionOrders.flatMap(o=>{
   const remaining=o.unit_ids.filter(id=>!selectedIds.includes(id));
   return remaining.length?[{...o,unit_ids:remaining}]:[];
  });
  // The submitted turn is authoritative. Stop exploration before it can
  // automatically submit another turn, but let its playback reconcile.
  if(playback&&!tactical)setTactical("Orders cancelled");
 }else orders.delete(selected);
 updateOrders();
 if(!playback)selectionStatus();
}
let down:{x:number;y:number;id:number}|undefined;
const pointers=new Set<number>();
let multiTouch=false;
const selectionBox=document.createElement("div");selectionBox.className="formation-selection-box";selectionBox.hidden=true;document.body.append(selectionBox);
let boxStart:{x:number;y:number;id:number}|undefined;
canvas.addEventListener("pointerdown",e=>{
 if(!campaign||playback||!e.shiftKey||e.button!==0||e.pointerType!=="mouse")return;
 e.preventDefault();e.stopImmediatePropagation();clearDrill();boxStart={x:e.clientX,y:e.clientY,id:e.pointerId};canvas.setPointerCapture(e.pointerId);
},{capture:true,signal});
canvas.addEventListener("pointermove",e=>{
 if(!boxStart||boxStart.id!==e.pointerId)return;
 e.stopImmediatePropagation();selectionBox.hidden=false;
 Object.assign(selectionBox.style,{left:Math.min(boxStart.x,e.clientX)+"px",top:Math.min(boxStart.y,e.clientY)+"px",width:Math.abs(e.clientX-boxStart.x)+"px",height:Math.abs(e.clientY-boxStart.y)+"px"});
},{capture:true,signal});
canvas.addEventListener("pointerup",e=>{
 if(!boxStart||boxStart.id!==e.pointerId)return;
 e.stopImmediatePropagation();const start=boxStart;boxStart=undefined;selectionBox.hidden=true;
 if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);
 if(Math.hypot(start.x-e.clientX,start.y-e.clientY)<6){
  const cell=pick(e.clientX,e.clientY),u=cell&&friendlyAtCell(cell.id);
  if(u)toggleMember(u.id);else if(cell&&!queueSalvage(cell))issueDestination(cell);return;
 }
 const rect=canvas.getBoundingClientRect(),left=Math.min(start.x,e.clientX),right=Math.max(start.x,e.clientX),top=Math.min(start.y,e.clientY),bottom=Math.max(start.y,e.clientY);
 const ids=friendly().filter(u=>{
  const point=world(u.pos,.35);if(Vector3.Dot(point.subtract(cam.position),cam.getForwardRay().direction)<=0)return false;
  const p=Vector3.Project(point,Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));
  const x=rect.left+p.x*rect.width/engine.getRenderWidth(),y=rect.top+p.y*rect.height/engine.getRenderHeight();
  return x>=left&&x<=right&&y>=top&&y<=bottom;
 }).map(u=>u.id);
 selectMembers(ids);
},{capture:true,signal});
function cancelMapPointer(id:number){
 pointers.delete(id);
 if(down?.id===id)down=undefined;
 if(boxStart?.id===id){boxStart=undefined;selectionBox.hidden=true;}
 if(!pointers.size)multiTouch=false;
}
function resetMapPointers(){
 pointers.clear();down=undefined;multiTouch=false;boxStart=undefined;selectionBox.hidden=true;
}
canvas.style.userSelect="none";
canvas.addEventListener("dragstart",e=>e.preventDefault(),{signal});
 const gameRoot=canvas.closest("#app")??document.body;
 const nativeInput=(target:EventTarget|null)=>target instanceof Element&&!!target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false]),dialog");
 for(const event of ["selectstart","dragstart"])gameRoot?.addEventListener(event,e=>{if(!nativeInput(e.target))e.preventDefault();},{signal});
canvas.addEventListener("lostpointercapture",e=>cancelMapPointer(e.pointerId),{signal});
window.addEventListener("pointercancel",e=>cancelMapPointer(e.pointerId),{capture:true,signal});
window.addEventListener("pointerup",e=>{
 if(!e.composedPath().includes(canvas))cancelMapPointer(e.pointerId);
},{capture:true,signal});
window.addEventListener("blur",resetMapPointers,{signal});
document.addEventListener("visibilitychange",resetMapPointers,{signal});
canvas.addEventListener("pointerdown",e=>{
 pointers.add(e.pointerId);if(playback){down=undefined;return;}if(pointers.size>1){multiTouch=true;down=undefined;return;}
 down={x:e.clientX,y:e.clientY,id:e.pointerId};
},{signal});

canvas.addEventListener("contextmenu",e=>e.preventDefault(),{signal});
// Use Babylon's own pointer recognition for all camera gestures.
const mapPoint=(x:number,y:number)=>{
 const rect=canvas.getBoundingClientRect();
 const ray=scene.createPickingRay(x-rect.left,y-rect.top,Matrix.Identity(),cam);
 const t=ray.intersectsPlane(new Plane(0,1,0,0));
 return t===null||t<0?undefined:ray.origin.add(ray.direction.scale(t));
};
const translateTouch=(previous:{x:number;y:number},next:{x:number;y:number},twist=0)=>{
 const from=mapPoint(previous.x,previous.y);
 cam.alpha-=twist;cam.inertialAlphaOffset=0;cam.inertialBetaOffset=0;
 cam.inertialPanningX=0;cam.inertialPanningY=0;
 cam.getViewMatrix(true);
 const to=mapPoint(next.x,next.y);
 if(from&&to){cam.target.addInPlace(from.subtract(to));cam.getViewMatrix(true);}
};
const cameraPointers=cam.inputs.attached.pointers as ArcRotateCameraPointersInput|undefined;
if(cameraPointers){
 const originalTouch=cameraPointers.onTouch.bind(cameraPointers);
 const originalMultiTouch=cameraPointers.onMultiTouch.bind(cameraPointers);
 let angle:number|undefined;
 cameraPointers.multiTouchPanAndZoom=false;
 cameraPointers.multiTouchPanning=false;
 cameraPointers.onTouch=(point,dx,dy)=>{
  angle=undefined;
  if(point?.type!=="touch"){originalTouch(point,dx,dy);return;}
  if(down&&Math.hypot(point.x-down.x,point.y-down.y)<=6)return;
  down=undefined;
  translateTouch({x:point.x-dx,y:point.y-dy},point);
 };
 cameraPointers.onMultiTouch=(a,b,previousDistance,distance,previousCentre,centre)=>{
  // Babylon sends a zero-distance/null-centre sentinel at gesture boundaries.
  if(!a||!b||!centre||!previousCentre||!previousDistance||!distance){
   angle=a&&b&&centre&&distance>=144?Math.atan2(b.y-a.y,b.x-a.x):undefined;
   return;
  }
  if(a.type!=="touch"||b.type!=="touch"){originalMultiTouch(a,b,previousDistance,distance,previousCentre,centre);return;}
  const nextAngle=distance>=144?Math.atan2(b.y-a.y,b.x-a.x):undefined;
  const delta=angle!==undefined&&nextAngle!==undefined?nextAngle-angle:0;
  angle=nextAngle;down=undefined;
  translateTouch(previousCentre,centre,Math.atan2(Math.sin(delta),Math.cos(delta)));
  // With native multi-touch panning disabled, this retains only native pinch.
  originalMultiTouch(a,b,previousDistance,distance,previousCentre,centre);
 };
}
canvas.addEventListener("pointermove",e=>{if(e.pointerType!=="touch")mark(pick(e.clientX,e.clientY));},{signal});
canvas.addEventListener("pointerleave",e=>{if(e.pointerType!=="touch")mark(undefined);},{signal});
canvas.addEventListener("pointerup",e=>{
 pointers.delete(e.pointerId);
 if(multiTouch){if(!pointers.size)multiTouch=false;down=undefined;return;}
 if(!down||down.id!==e.pointerId||Math.hypot(e.clientX-down.x,e.clientY-down.y)>6){down=undefined;return;}
 down=undefined;if(playback)return;const c=pick(e.clientX,e.clientY);if(!c)return;
 const u=friendlyAtCell(c.id);
 const hostile=campaign&&tactical&&selectedIds.length&&log.units.find(u=>u.team_id!==0&&u.hp>0&&visible.has(u.pos.id)&&(u.occupied_cells??[u.pos]).some(p=>p.id===c.id));
 if(hostile&&!u){clearMovementPreview();inspectedTarget=inspectedTarget===hostile.id?undefined:hostile.id;return;}
 inspectedTarget=undefined;
 // Any canonical occupied tile selects its ship, even in waypoint mode.
 if(u){clearMovementPreview();if(multiSelect||e.shiftKey)toggleMember(u.id);else activateShip(u.id);return;}
 if(visible.has(c.id)&&log.loot.some(l=>!l.claimed&&l.pos.id===c.id))clearMovementPreview();
 if(queueSalvage(c))return;
 clearMovementPreview();
 issueDestination(c);
},{signal});
const cameraKeys=new Set<string>();
const movementKeys=new Set(["w","a","s","d","q","e"]);
canvas.addEventListener("pointerdown",()=>canvas.focus({preventScroll:true}),{capture:true,signal});
canvas.addEventListener("blur",()=>cameraKeys.clear(),{signal});
window.addEventListener("blur",()=>cameraKeys.clear(),{signal});
document.addEventListener("visibilitychange",()=>cameraKeys.clear(),{signal});
window.addEventListener("keyup",e=>cameraKeys.delete(e.key.toLowerCase()),{signal});
window.addEventListener("keydown",e=>{
 const dialog=document.querySelector<HTMLDialogElement>("dialog[open]");
 if(dialog){cameraKeys.clear();if(e.key==="Escape"){e.preventDefault();dialog.close();}return;}
 if(e.ctrlKey||e.metaKey||e.altKey)return;
 const key=e.key.toLowerCase();
 if(key==="escape"){
  if(e.repeat||document.activeElement?.matches("input,textarea,select,[contenteditable=true]"))return;
  e.preventDefault();
  if(hasSelectionOrders())cancelSelectionOrders();
  else if(!playback){
   if(ghostPoseIndex!==undefined){mark(undefined);}
   else {clearDrill();mark(undefined);selectMembers([]);}
  }
  return;
 }
 if(nativeInput(document.activeElement)||gameRoot?.closest("[hidden]"))return;
 if(key==="tab"&&!e.shiftKey&&element("modeBtn")){e.preventDefault();if(!playback&&!e.repeat)button("modeBtn").click();return;}
 if(key===" "){e.preventDefault();if(!playback&&!e.repeat&&tactical&&!button("endTurn").disabled)button("endTurn").click();return;}
 if(key==="h"&&!e.repeat&&hasSelectionOrders()){e.preventDefault();cancelSelectionOrders();return;}
 if(movementKeys.has(key)){e.preventDefault();cameraKeys.add(key);return;}
 if(playback)return;
 if(e.repeat)return;
 if(key==="f"){e.preventDefault();focusSelection();}
},{signal});
function tickKeyboardCamera(){
 if(!cameraKeys.size||nativeInput(document.activeElement)||gameRoot?.closest("[hidden]")||document.querySelector("dialog[open]"))return;
 const dt=Math.min(.05,engine.getDeltaTime()/1000);
 const x=Number(cameraKeys.has("d"))-Number(cameraKeys.has("a"));
 const z=Number(cameraKeys.has("w"))-Number(cameraKeys.has("s"));
 const rotation=Number(cameraKeys.has("e"))-Number(cameraKeys.has("q"));
 if(rotation)cam.alpha+=rotation*dt*1.5;
 if(x||z){
  const right=cam.getDirection(Axis.X);right.y=0;right.normalize();
  const forward=cam.getDirection(Axis.Z);forward.y=0;forward.normalize();
  const speed=cam.radius*dt*.8/Math.hypot(x,z);
  cam.target.addInPlace(right.scale(x*speed)).addInPlace(forward.scale(z*speed));
 }
}
canvas.addEventListener("wheel",e=>{e.preventDefault();if(!e.shiftKey||e.ctrlKey||e.metaKey){cam.radius=Math.max(7,Math.min(maxZoom,cam.radius*Math.exp(e.deltaY*.003)));return;}const dx=cam.getDirection(Axis.X);dx.y=0;dx.normalize();const dz=cam.getDirection(Axis.Z);dz.y=0;dz.normalize();cam.target.addInPlace(dx.scale(e.deltaX*cam.radius*.001)).addInPlace(dz.scale(-e.deltaY*cam.radius*.001));},{passive:false,signal});
if(element("focusSelection"))button("focusSelection").onclick=()=>focusSelection();
if(element("multiSelect"))button("multiSelect").onclick=()=>{clearDrill();multiSelect=!multiSelect;button("multiSelect").setAttribute("aria-pressed",String(multiSelect));if(multiSelect)selectMembers([]);};
if(element("scout"))button("scout").onclick=()=>focus(1);
if(element("dread"))button("dread").onclick=()=>focus(2);
if(element("holdBtn"))button("holdBtn").onclick=()=>{if(hasSelectionOrders())cancelSelectionOrders();};

if(combatLogPanel){
 showPanelTab(true);
 button("fleetTab").onclick=()=>showPanelTab(true);
 button("logTab").onclick=()=>showPanelTab(false);
 combatLogEntries?.replaceChildren();const empty=element("combatLogEmpty");if(empty)empty.hidden=false;
 setCombatLogOpen(false);
 button("combatLogBtn").onclick=()=>setCombatLogOpen(combatLogPanel.hidden);
 button("closeCombatLog").onclick=()=>{setCombatLogOpen(false);button("combatLogBtn").focus();};
}
if(element("overview"))button("overview").onclick=()=>{cam.target.set(0,0,0);cam.radius=campaign?maxZoom:100;};

function setResolvedTrails(p:Playback){
 const trails=collectMovementTrails(p.resolved.events??[],p.previousUnits,p.beforeVisible,p.afterVisible);
 movementOverlay.setTrails(trails);
 canvas.dataset.trailCount=String(trails.length);
 canvas.dataset.friendlyTrailCount=String(trails.filter(t=>t.friendly).length);
 canvas.dataset.friendlyTrailSteps=String(trails.filter(t=>t.friendly).reduce((n,t)=>n+t.cells.length-1,0));
}
function resetWeaponTraverse(){
 for(const root of units.values())for(const node of root.getChildTransformNodes(false)){
  if(typeof node.metadata?.weaponNeutralYaw==="number")node.rotation.y=node.metadata.weaponNeutralYaw;
  if(node.metadata?.weaponRecoil)node.position.x=0;
 }
}
function updateWeaponTraverse(plan:CombatPlan,elapsed:number,moving=false){
 resetWeaponTraverse();
 for(const shot of plan.shots){
  if(shot.attackerId===undefined||!shot.firingHardpoint)continue;
  const age=elapsed-shot.start;
  if(shot.weapon==="railgun"&&age>=0&&age<650){
   const recoil=units.get(shot.attackerId)?.getChildTransformNodes(false).find(n=>n.metadata?.weaponRecoil===shot.firingHardpoint);
   if(recoil){
    const kick=age<25?age/25:Math.pow(1-(age-25)/625,2);
    recoil.position.x=Math.min(recoil.position.x,-.28*kick);
   }
  }
  if(!shot.to||elapsed<shot.start-120||elapsed>shot.impact+180)continue;
  const root=units.get(shot.attackerId);
  const mount=root?.getChildTransformNodes(false).find(n=>n.metadata?.hardpointId===shot.firingHardpoint&&typeof n.metadata?.weaponNeutralYaw==="number");
  if(!mount||!mount.parent)continue;
  const parent=mount.parent as TransformNode;
  const inverse=parent.computeWorldMatrix(true).clone().invert();
  const targetRoot=shot.targetId===undefined?undefined:units.get(shot.targetId);
  if(moving&&(!root?.isEnabled()||!targetRoot?.isEnabled()))continue;
  const target=Vector3.TransformCoordinates(moving&&targetRoot?targetRoot.position:world(shot.to,.55),inverse).subtract(mount.position);
  const neutral=mount.metadata.weaponNeutralYaw as number;
  const desired=Math.atan2(target.x,target.z)-mount.metadata.weaponForwardYaw;
  const delta=Math.atan2(Math.sin(desired-neutral),Math.cos(desired-neutral));
  const weight=Math.min(1,Math.max(0,(elapsed-shot.start+120)/120),Math.max(0,(shot.impact+180-elapsed)/180));
  mount.rotation.y=neutral+Math.max(-mount.metadata.weaponTraverse,Math.min(mount.metadata.weaponTraverse,delta))*weight;
 }
}
function finishPlayback(p:Playback){
 resetWeaponTraverse();
 combatEffects.clear();
 if(p.fade)for(const mesh of [p.fade.common,p.fade.leaving,p.fade.entering])mesh?.dispose(false,true);
 syncSensorGrid();
 playback=null;
 canvas.dataset.playing="false";
 canvas.dataset.playbackPhase="idle";
 disable("scout",false);disable("dread",false);
 let readyLoot:{cellId:string;unitId:number}|undefined;
 if(campaign){
  campaign.refresh();groupOrders.reconcile(friendly(),formations());
  selectedIds=selectedIds.filter(id=>friendly().some(u=>u.id===id));
  if(!selectedIds.length&&friendly().length)selectedIds=formations()[0]?.unit_ids??[friendly()[0].id];
  if(!selectedIds.includes(selected))selected=selectedIds[0]??0;
  showCombat(p.resolved.events);
  if(p.wasExploring&&!tactical){
   const reason=interruption(p.before,p.resolved,p.beforeVisible,p.afterVisible,p.resolved.events as SimEvent[],p.oldRoutes,groupOrders.values(),p.combat.shots.length>0,byId,p.openingOrders);
   if(reason)setTactical(reason);
   for(const route of stalledRoutes(p.oldRoutes,groupOrders.values(),p.resolved.events as SimEvent[])){
    const approach=lootApproaches.find(a=>groupKey(a.unitIds)===groupKey(route.unitIds));
    if(approach)approach.failedTarget=route.targets[0];
    else cancelLootApproaches(route.unitIds);
    groupOrders.cancel(route.unitIds);
   }
  }
  const newContact=log.units.some(u=>u.team_id!==0&&u.hp>0&&visible.has(u.pos.id)&&!p.before.units.some(b=>b.id===u.id&&b.hp>0&&p.beforeVisible.has(b.pos.id)));
  const newSalvage=log.loot.some(l=>!l.claimed&&visible.has(l.pos.id)&&!p.before.loot.some(b=>b.container_id===l.container_id&&!b.claimed&&p.beforeVisible.has(b.pos.id)));
  if(newContact)audio.contact(true);
  else if(newSalvage)audio.contact(false);
  const allowCargo=!tactical||(!p.wasExploring&&!p.combat.shots.length&&!newContact&&!engagementShips(log,visible).length);
  readyLoot=progressLootApproaches(allowCargo);
  if(allowCargo&&!readyLoot){
   for(const order of p.openingOrders){
    const previous=p.before.loot.find(l=>l.id===order.loot_id);
    const item=previous&&log.loot.find(l=>l.container_id===previous.container_id&&!l.claimed&&l.progress>=l.required);
    const unit=friendly().find(u=>u.id===order.unit_id);
    if(item&&unit&&canReachLoot(unit.id,item.pos)){readyLoot={cellId:item.pos.id,unitId:unit.id};break;}
   }
  }
 }
 updateSelectionHighlight();updateOrders();
 if(readyLoot)openLootPanel(readyLoot.cellId,readyLoot.unitId);
 if(campaign?.deployment?.ready){clearAuto();queueMicrotask(()=>{if(campaign.deployment?.ready){try{campaign.settle(false);}catch(e){status.textContent=String(e);}}});return;}else if(lootNotice){status.textContent=lootNotice;lootNotice="";}else selectionStatus();
 // Chain journey turns only after reconciliation, interruption and cargo handling.
 // Non-moving work retains its deliberate cadence, and hidden tabs do not advance.
 if(p.wasExploring&&!tactical&&!document.hidden&&!lootDialog?.open&&!campaign?.deployment?.ready&&groupOrders.values().length&&p.tracks.some(t=>p.previousUnits.some(u=>u.id===t.unitId&&u.team_id===0)))advanceTurn();
}
function tickPlayback(now:number){
 const p=playback;if(!p)return;
 if(!p.reconciled){
  if(p.combatStart===undefined){
   const elapsed=now-p.start;
   const stepMs=reducedMotion?0:MOVE_STEP_MS;
   if(!reducedMotion)for(const contact of p.playbackContacts){
    if(godView||playbackContactVisible(contact,p.previousUnits,p.tracks,elapsed,stepMs,!!p.before.environment,p.wasExploring))syncShip(contact);
    else units.get(contact.id)?.setEnabled(false);
   }
   for(const track of p.tracks){
    const root=units.get(track.unitId);if(!root||!root.isEnabled())continue;
    const cruising=p.wasExploring&&p.previousUnits.some(u=>u.id===track.unitId&&u.team_id===0);
    const pose=sampleShipMotion(track,elapsed,stepMs,cruising);
    root.position.copyFrom(world(pose,.35+HEX_SIZE*pose.height));root.rotation.set(pose.pitch,pose.yaw,pose.roll);
   }
   if(p.wasExploring&&!tactical){
     // Move the last authorised sensor envelope with the rendered formation.
     // The canonical coverage grid updates at turn boundaries.
     const members=p.previousUnits.filter(u=>selectedIds.includes(u.id)&&u.team_id===0);
     const offset=Vector3.Zero();
     for(const u of members){const root=units.get(u.id);if(root)offset.addInPlace(root.position.subtract(world(hullCentre(u.pos,u.hull_dimensions.length,headingYaw(u.heading)),.35)));}
     if(members.length){offset.y=0;tacticalOverlay.movePerception(offset.scale(1/members.length));}
     for(const planned of plannedRoutes)movementOverlay.consumeRouteSteps(planned.unitIds[0],completedRouteSteps(planned,p.tracks,elapsed,stepMs));
    }
    if(elapsed<observableMovementDuration(p.tracks,id=>units.get(id)?.isEnabled()===true,stepMs)){if(!reducedMotion)updateWeaponTraverse(p.combat,elapsed,true);return;}
   if(p.combat.shots.length){
    // The movement events include the final positions of ships subsequently
    // destroyed or extracted. Render the observable pre-combat state first.
    syncShips(p.combatUnits,p.combatVisible);
    p.combatStart=now;
    if(reducedMotion)audio.combat(p.combat,audioPan,true);
    canvas.dataset.playbackPhase="combat";
    status.textContent="Resolving combat…";
   }
  }
  if(p.combatStart!==undefined){
   const elapsed=now-(reducedMotion?p.combatStart:p.start);
   const duration=reducedMotion?REDUCED_COMBAT_MS:p.combat.duration;
   const time=reducedMotion?p.combat.duration:elapsed;
   if(!reducedMotion)updateWeaponTraverse(p.combat,elapsed);
   for(const target of p.combat.targets){
    const state=combatTargetState(p.combat,target,time);
    if(state.destroyed&&(reducedMotion||time-(state.lastImpact??time)>=120))units.get(target.id)?.setEnabled(false);
   }
   if(elapsed<duration)return;
   resetWeaponTraverse();
   combatEffects.clear();
  }
  // Reconcile the complete canonical snapshot only after combat playback.
  p.reconciled=true;
  log=p.resolved;recalc(false);setResolvedTrails(p);
  const diff=coverageChanges(p.beforeVisible,p.afterVisible);
  if(!tactical||reducedMotion||(!diff.entering.size&&!diff.leaving.size)){finishPlayback(p);return;}
  sensorGrid?.dispose(false,true);sensorGrid=null;sensorKey="";
  p.fade={common:coverageMesh("sensor-common",diff.common),leaving:coverageMesh("sensor-leaving",diff.leaving),entering:coverageMesh("sensor-entering",diff.entering),start:now};
  if(p.fade.entering)p.fade.entering.visibility=0;
  canvas.dataset.playbackPhase="coverage";
  status.textContent="Updating sensor coverage…";
 }
 if(!p.fade)return;
 const t=Math.min(1,Math.max(0,(now-p.fade.start)/COVERAGE_FADE_MS));
 if(p.fade.leaving)p.fade.leaving.visibility=1-t;
 if(p.fade.entering)p.fade.entering.visibility=t;
 if(t>=1)finishPlayback(p);
}
let command=1n;
button("endTurn").onclick=()=>{
 if(campaign&&!tactical)return;
 advanceTurn();
};
function advanceTurn(){
 clearMovementPreview();
 if(playback||lootDialog?.open)return;
 if(campaign&&!tactical){const ready=progressLootApproaches(true);if(ready){updateOrders();openLootPanel(ready.cellId,ready.unitId);return;}}
 clearAuto();
 if(campaign){
  const blocked=groupOrders.values().filter(g=>{
   try{return campaign.previewRoute({unitIds:g.unitIds,targets:g.targets.slice(0,1),arrivalHeading:g.arrivalHeading}).legs[0]?.steps==null;}
   catch{return true;}
  });
  if(blocked.length){
   for(const g of blocked){cancelLootApproaches(g.unitIds);groupOrders.cancel(g.unitIds);}
   setTactical("Destination unreachable");updateOrders();status.textContent="Unreachable orders cancelled; no turn elapsed";return;
  }
 }
 try{
  const previousUnits=log.units,beforeVisible=new Set(visible),activities=plannedActivities(),openingOrders=[...lootOrders];
  const intent:TeamTurnIntent={unit_intents:friendly().map(u=>orders.has(u.id)?{type:"move",unit_id:u.id,to_cell_id:Number(orders.get(u.id)![0])}:{type:"hold",unit_id:u.id})};
  const reply=campaign?campaign.submitFormations(command++,groupOrders.commands(),extractionOrders,lootOrders):unwrap<CommandReply>(campaign_submit(command++,BigInt(unwrap<string>(campaign_revision())),JSON.stringify(intent)));
  if(reply.status==="rejected"){if(campaign)setTactical("Order rejected");status.textContent="Command rejected: "+(reply.detail??reply.reason);return;}
  if(!reply.resolved_turn){if(campaign)setTactical("Turn did not resolve");status.textContent="Turn did not resolve";return;}
  extractionOrders=[];
  const resolved=reply.resolved_turn as unknown as Log,afterVisible=coverage(resolved);
  // Continue an opening order on subsequent end turns until opened or cancelled.
  lootOrders=lootOrders.filter(o=>o.cargo_cell===null&&resolved.units.some(u=>u.id===o.unit_id&&u.hp>0)&&resolved.loot.some(l=>l.id===o.loot_id&&!l.claimed&&l.progress<l.required));
  const combatUnits=combatPositions(previousUnits,resolved.events);
  const combatVisible=coverage({...log,units:combatUnits});
  const tracks=buildMovementTracks(resolved.events??[],previousUnits);
  const movedIds=new Set(resolved.events.flatMap(e=>e.type==="unit_moved"&&"unit_id" in e?[e.unit_id]:[]));
  // Visibility is independent of valid movement tracks.
  const playbackContacts=previousUnits.filter(u=>u.team_id!==0&&u.hp>0
   &&(!movedIds.has(u.id)||tracks.some(t=>t.unitId===u.id)));
  const duration=observableMovementDuration(tracks,id=>godView||previousUnits.some(u=>u.id===id&&(u.team_id===0||beforeVisible.has(u.pos.id))),reducedMotion?0:MOVE_STEP_MS);
  const observable=new Set(previousUnits.filter(u=>u.hp>0&&(u.team_id===0||beforeVisible.has(u.pos.id))).map(u=>u.id));
  const combat=overlapCombatPlayback(buildCombatPlan(resolved.events,combatUnits,combatVisible),duration,observable);
  canvas.dataset.combatRendered="false";
  canvas.dataset.combatShotCount=String(combat.shots.length);
  canvas.dataset.combatHitCount=String(combat.shots.filter(s=>s.hit).length);
  canvas.dataset.combatDestroyedCount=String(combat.shots.filter(s=>s.destroyed).length);
  mark(undefined);
  playback={resolved,before:log,oldRoutes:groupOrders.values(),wasExploring:!tactical,openingOrders,activities,previousUnits,beforeVisible,afterVisible,tracks,start:performance.now(),duration,combat,combatUnits,combatVisible,playbackContacts};
  if(!reducedMotion&&combat.shots.length)audio.combat(combat,audioPan,false);
  if(!campaign)orders.clear();updateOrders();movementOverlay.setTrails([]);
  clearBodyGhost();displayedReachability=undefined;reachabilityCache=undefined;
  tacticalOverlay.beginMovement(playback.wasExploring);disable("focusSelection",true);
   if(options.instrumentation&&playback.wasExploring&&plannedRoutes.length){
    const previous=JSON.parse(canvas.dataset.testTravelOverlays??"[]");
    const hasMesh=(name:string)=>scene.meshes.some(m=>m.name.startsWith(name)&&m.isEnabled());
    previous.push({turn:resolved.turn,perception:hasMesh("perception-ring"),route:hasMesh("route-")});
    canvas.dataset.testTravelOverlays=JSON.stringify(previous);
   }
  canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
  canvas.dataset.playing="true";canvas.dataset.playbackPhase="movement";
  canvas.dataset.playbackDuration=String(playback.duration);
  if(options.instrumentation)canvas.dataset.testTrackDurations=JSON.stringify(tracks.filter(track=>!playbackContacts.some(u=>u.id===track.unitId)).map(track=>({id:track.unitId,duration:movementDuration([track],reducedMotion?0:MOVE_STEP_MS)})));
  disable("scout",true);disable("dread",true);
  status.textContent="Resolving movement…";
 }catch(error){if(campaign)setTactical("Turn interrupted");status.textContent="Unable to resolve turn: "+String(error);}
}
canvas.dataset.playing="false";canvas.dataset.playbackPhase="idle";
canvas.dataset.combatShotCount="0";canvas.dataset.combatHitCount="0";canvas.dataset.combatDestroyedCount="0";
canvas.dataset.trailCount="0";canvas.dataset.friendlyTrailCount="0";canvas.dataset.friendlyTrailSteps="0";
const notice=element("combatNotice");if(notice){notice.hidden=true;notice.textContent="";}
recalc();if(campaign&&engagementShips(log,visible).length)setTactical("Hostiles within tactical range");updateOrders();if(campaign){selectMembers(formations()[0]?.unit_ids??friendly().map(u=>u.id));focusSelection();}else focus(2);
canvas.dataset.modelsLoaded="0";
void shipModels.load(initial.units.some(unit=>visualHull(unit)==="capital")).then(count=>{
 if(signal.aborted)return;
 for(const [id,root] of units){
  const unit=log.units.find(u=>u.id===id);
  if(unit&&!root.metadata?.shipModel)shipModels.attach(root,visualHull(unit),unit.team_id===0,unit.hull_dimensions,visualLoadout(unit));
 }
 canvas.dataset.modelsLoaded=String(count);
 modelsSettled=true;
});
let ready=false;
let arrivalStarted=false;
let arrivalStart=0;
const arrivals=new Map<TransformNode,{end:Vector3;offset:Vector3;disc:Mesh;material:ShaderMaterial;delay:number;duration:number;clipped:{mesh:AbstractMesh;original:Material;temporary:Material}[]}>();
function tickArrival(now:number){
 if(!campaign||reducedMotion||options.skipAnimations)return;
 if(!arrivalStarted){
  if(!modelsSettled||!scene.isReady())return;
  arrivalStarted=true;arrivalStart=now;
  const arriving=initial.units.filter(u=>u.team_id===0&&u.hp>0);
  const escorts=arriving.filter(u=>visualHull(u)!=="capital");
  for(const unit of [...escorts,...arriving.filter(u=>visualHull(u)==="capital")]){
   const root=units.get(unit.id);if(!root)continue;
   const yaw=headingYaw(unit.heading);
   const forward=new Vector3(Math.sin(yaw),0,Math.cos(yaw));
   const end=root.position.clone();
   const bounds=root.getHierarchyBoundingVectors(true);
   const extent=bounds.max.subtract(bounds.min);
   const length=Math.max(unit.hull_dimensions.length*WORLD_UNIT_TO_SCENE,extent.length());
   const offset=forward.scale(-length*1.6);
   const centre=end.add(offset.scale(.5));
   const radius=Math.max(unit.hull_dimensions.width*WORLD_UNIT_TO_SCENE,extent.y)*.8;
   const disc=MeshBuilder.CreateDisc("arrival-aperture-"+unit.id,{radius,tessellation:64},scene);
   disc.position.copyFrom(centre);disc.rotation.y=yaw;disc.isPickable=false;
   const material=new ShaderMaterial("arrival-warp-"+unit.id,scene,{
    vertexSource:`precision highp float;
     attribute vec3 position;attribute vec2 uv;
     uniform mat4 worldViewProjection;varying vec2 vUV;
     void main(){vUV=uv;gl_Position=worldViewProjection*vec4(position,1.0);}`,
    fragmentSource:`precision highp float;
     varying vec2 vUV;uniform float time;
     void main(){
      vec2 p=vUV*2.0-1.0;float r=length(p);
      float angle=atan(p.y,p.x);
      float streak=pow(max(0.0,sin(angle*83.0+sin(angle*19.0)*4.0)),12.0);
      float wave=0.5+0.5*sin(r*28.0+time*18.0+angle*3.0);
      vec3 colour=vec3(.012,.018,.065)+vec3(.38,.75,1.0)*streak*wave*r;
      colour+=vec3(.3,.65,1.0)*exp(-pow((r-.96)*35.0,2.0));
      gl_FragColor=vec4(colour,1.0);
     }`
   },{attributes:["position","uv"],uniforms:["worldViewProjection","time"]});
   material.backFaceCulling=false;disc.material=material;disc.scaling.setAll(.001);
   // Babylon clips the positive half-space: retain the forward side only.
   const plane=Plane.FromPositionAndNormal(centre,forward.scale(-1));
   const clipped:{mesh:AbstractMesh;original:Material;temporary:Material}[]=[];
   for(const mesh of root.getChildMeshes(false)){
    const original=mesh.material;if(!original)continue;
    const temporary=original.clone("arrival-clip-"+mesh.uniqueId);
    if(!temporary)continue;
    temporary.clipPlane=plane;
    mesh.material=temporary;
    clipped.push({mesh,original,temporary});
   }
   const capital=visualHull(unit)==="capital";
   const delay=capital?(escorts.length?1000+(escorts.length-1)*120+400:0):escorts.indexOf(unit)*120;
   const duration=capital?1200:650;
   root.position.copyFrom(end.add(offset));root.setEnabled(false);disc.setEnabled(false);
   arrivals.set(root,{end,offset,disc,material,clipped,delay,duration});
  }
 }
 lensScale=0;
 for(const [root,a] of arrivals){
  const elapsed=now-arrivalStart-a.delay;
  if(elapsed<0)continue;
  const total=150+a.duration+200;
  const scale=Math.max(0,Math.min(1,elapsed/150,(total-elapsed)/200));
  const t=Math.max(0,Math.min(1,(elapsed-150)/a.duration));
  if(!root.isDisposed()){root.setEnabled(true);root.position.copyFrom(a.end.add(a.offset.scale((1-t)*(1-t))));}
  a.disc.setEnabled(true);
  a.disc.scaling.setAll(Math.max(.001,scale));a.material.setFloat("time",elapsed/1000);
  if(arrivalLensEnabled&&scale>lensScale){lensPosition=a.disc.position; lensScale=scale;}
  if(elapsed>=total){
   for(const {mesh,original,temporary} of a.clipped){if(!mesh.isDisposed())mesh.material=original;temporary.dispose(false,false);}
   a.disc.dispose();a.material.dispose();arrivals.delete(root);
  }
 }
 if(arrivals.size===0&&arrivalLens){arrivalLens.dispose(cam);arrivalLens=undefined;lensPosition=undefined;}
}

// Test-only observation of consecutive actual render frames. Compare unchanged
// visual states, not merely snapshots at the beginning/end of playback.
type VisualFrameEntry={identity:string;shown:boolean;state:string};
let previousVisualFrame=new Map<string,VisualFrameEntry>(),previousVisualTurn=-1;
let continuityChecks=0,continuityFailures:string[]=[];
function observePersistentVisuals(){
 const current=new Map<string,VisualFrameEntry>();
 for(const [id,v] of cargoVisuals)current.set("cargo:"+id,{identity:v.root.uniqueId+":"+v.ring.uniqueId,state:v.kind+":"+v.open,shown:v.root.isEnabled()&&v.ring.isEnabled()&&v.ring.isVisible&&v.ring.isReady()&&v.root.getChildMeshes().every(m=>m.isEnabled()&&m.isVisible&&m.isReady())});
 for(const [id,m] of exitVisuals)current.set("exit:"+id,{identity:String(m.uniqueId),state:"exit",shown:m.isEnabled()&&m.isVisible&&m.isReady()});
 if(sensorGrid&&gridRevealStart===undefined&&!playback?.fade)current.set("sensor",{identity:String(sensorGrid.uniqueId),state:sensorKey,shown:sensorGrid.isEnabled()&&sensorGrid.isVisible&&sensorGrid.visibility>0&&sensorGrid.isReady()});
 if(previousVisualTurn>=0){
  for(const [id,v] of current){
   const previous=previousVisualFrame.get(id);
   if(!previous||previous.state!==v.state||!previous.shown)continue;
   if(previousVisualTurn!==log.turn)continuityChecks++;
   if(previous.identity!==v.identity||!v.shown)continuityFailures.push(id+" at turn "+log.turn);
  }
 }
 previousVisualFrame=current;previousVisualTurn=log.turn;
 canvas.dataset.testVisualContinuity=JSON.stringify({checks:continuityChecks,failures:continuityFailures});
}
// Test bounds are root-local, so movement and camera changes cannot alter them.
// Measure actual fitted geometry once per model attachment, not once per frame.
function measureTestModelBounds(root:TransformNode){
 const inverse=root.computeWorldMatrix(true).clone().invert();
 const min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);
 for(const mesh of root.getChildMeshes(false)){
  const positions=mesh.getVerticesData(VertexBuffer.PositionKind);
  if(!positions)continue;
  const transform=mesh.computeWorldMatrix(true).multiply(inverse);
  for(let i=0;i<positions.length;i+=3){
   const point=Vector3.TransformCoordinates(Vector3.FromArray(positions,i),transform);
   min.minimizeInPlace(point);max.maximizeInPlace(point);
  }
 }
 return {width:max.x-min.x,length:max.z-min.z,centreX:(max.x+min.x)/2,centreZ:(max.z+min.z)/2,bottom:min.y};
}
const testModelBounds=new WeakMap<TransformNode,{model:unknown;bounds:ReturnType<typeof measureTestModelBounds>}>();
engine.runRenderLoop(()=>{
 tickKeyboardCamera();
 try{tickPlayback(performance.now());}
 catch(error){
  console.error("Turn playback failed",error);
  if(campaign)setTactical("Playback interrupted");
  const failed=playback;
  if(failed){
   log=failed.resolved;recalc(false);setResolvedTrails(failed);finishPlayback(failed);
  }
  canvas.dataset.error=String(error);
 }
 if(gridRevealStart!==undefined){
  const progress=Math.min(1,(performance.now()-gridRevealStart)/300);
  if(sensorGrid&&!playback)sensorGrid.visibility=progress;
  if(progress>=1)gridRevealStart=undefined;
 }
 if(!reducedMotion)for(const {root} of cargoVisuals.values()){root.rotation.x=performance.now()*.00016;root.rotation.y=.32;}
 tickArrival(performance.now());
 tacticalOverlay.animatePerception(performance.now(),reducedMotion);
 const movingIds=new Set(playback&&!playback.reconciled&&playback.combatStart===undefined&&!reducedMotion?playback.tracks.filter(t=>performance.now()-playback!.start<t.steps.length*MOVE_STEP_MS).map(t=>t.unitId):[]);
 propulsion.update([...units].map(([id,root])=>({root,friendly:log.units.find(u=>u.id===id)?.team_id===0,moving:movingIds.has(id)})),engine.getDeltaTime()/1000,!reducedMotion&&!options.skipAnimations,options.instrumentation);
 if(options.instrumentation)canvas.dataset.testPropulsion=JSON.stringify({...propulsion.diagnostic,reducedMotion,skipAnimations:options.skipAnimations});
 worldCombatEffects.update(performance.now());
 let lightingFrames:WorldShot[]=[];
 scene.render();
 if(options.instrumentation)observePersistentVisuals();
 audio.updateCamera(cam.radius);
 // Use rendered positions, not hidden canonical contacts. Blend the nearest
 // four hulls into a single engine bed rather than allocating per-ship voices.
 const engineShips=[...units.entries()].filter(([,root])=>root.isEnabled()).map(([id,root])=>({id,root,d:Vector3.Distance(cam.position,root.position)})).sort((a,b)=>a.d-b.d).slice(0,4);
 const engineWeights=engineShips.map(s=>Math.pow(Math.max(0,1-s.d/36),2));
 const engineWeight=engineWeights.reduce((a,b)=>a+b,0);
 const engineLoad=engineWeight?engineShips.reduce((sum,s,i)=>sum+(movingIds.has(s.id)?engineWeights[i]:0),0)/engineWeight:0;
 const enginePan=engineWeight?engineShips.reduce((sum,s,i)=>{const v=s.root.position;return sum+engineWeights[i]*audioPan(worldToAxial(v));},0)/engineWeight:0;
 audio.updateEngines(Math.min(1,engineWeight),engineLoad,enginePan);
 updateEdgeIndicator();projectActivities();projectRotationHandle();projectTargetActions();projectFormationAction("chargeBtn",0);projectFormationAction("salvageBtn",element("chargeBtn")?.hidden===false?50:0);
 if(playback&&!playback.reconciled&&playback.combat.shots.length&&(playback.combatStart!==undefined||(!reducedMotion&&playback.combat.shots.some(s=>performance.now()-playback!.start>=s.start)))){
  const p=playback,rw=engine.getRenderWidth(),rh=engine.getRenderHeight(),viewport=cam.viewport.toGlobal(rw,rh),matrix=Matrix.Identity(),transform=scene.getTransformMatrix();
  try{
   const projectPoint=(v:Vector3)=>{
    const point=Vector3.Project(v,matrix,transform,viewport);
    if(point.z<0||point.z>1)return;
    return {x:point.x*canvas.clientWidth/rw,y:point.y*canvas.clientHeight/rh};
   };
   const hullPoint=(id:number|undefined)=>{
    const root=id===undefined?undefined:units.get(id);
    if(!root?.isEnabled())return;
    const bounds=root.getHierarchyBoundingVectors(true);
    const centre=bounds.min.add(bounds.max).scale(.5);
    return Number.isFinite(centre.x+centre.y+centre.z)?centre:root.position.clone();
   };
   const destructionHull=(shot:import("./combat-playback").CombatShot)=>{
    if(!shot.destroyed||!shot.to)return;
    const root=shot.targetId===undefined?undefined:units.get(shot.targetId);
    if(!root?.isEnabled())return;
    const bounds=root.getHierarchyBoundingVectors(true),dimensions=bounds.max.subtract(bounds.min),centre=bounds.min.add(bounds.max).scale(.5);
    if(!Number.isFinite(centre.x+centre.y+centre.z+dimensions.x+dimensions.y+dimensions.z))return;
    return {centre,dimensions,rotation:root.rotation.clone()};
   };
   const muzzlePoint=(shot:import("./combat-playback").CombatShot)=>{
    const root=shot.attackerId===undefined?undefined:units.get(shot.attackerId);
    if(!root?.isEnabled())return;
    const muzzle=root.getChildTransformNodes(false).find(n=>n.metadata?.weaponMuzzle===shot.firingHardpoint);
    if(muzzle){muzzle.computeWorldMatrix(true);return muzzle.getAbsolutePosition().clone();}
    return hullPoint(shot.attackerId);
   };
   if(!reducedMotion){const frames=worldCombatEffects.frame(p.combat,performance.now()-p.start,shot=>({
    a:shot.from?muzzlePoint(shot):undefined,b:shot.to?hullPoint(shot.targetId):undefined,hull:destructionHull(shot)
   }));
   pulseLaserEffects.frame(frames);railgunEffects.frame(frames,performance.now());
   if(!options.skipAnimations)lightingFrames=frames;
   for(const event of worldCombatEffects.destructions(frames,shot=>shot.to?{centre:world(shot.to,.55),dimensions:new Vector3(1,1,1),rotation:Vector3.Zero()}:undefined)){const now=performance.now();destructionEffects.spawn(event,now);destructionDebris.spawn(event,now);}}
   const projectAnchor=(v:{x:number;y:number;z:number})=>projectPoint(new Vector3(v.x,v.y,v.z));
   combatEffects.draw(p.combat,performance.now()-p.start,reducedMotion,cell=>projectPoint(world(cell,.55)),shot=>{
    const v=muzzlePoint(shot);return v&&projectPoint(v);
   },id=>{const v=hullPoint(id);return v&&projectPoint(v);},shot=>({
    a:shot.from?muzzlePoint(shot):undefined,b:shot.to?hullPoint(shot.targetId):undefined
   }),projectAnchor);
   canvas.dataset.combatRendered="true";
  }catch(error){
   lightingFrames=[];
   console.error("Combat effects failed",error);
   if(campaign)setTactical("Playback interrupted");
   log=p.resolved;recalc(false);setResolvedTrails(p);finishPlayback(p);
   canvas.dataset.error=String(error);
  }
 }
 else pulseLaserEffects.frame([]);
 combatLighting.frame(lightingFrames,cam.position,units.values());
 if(options.instrumentation)canvas.dataset.testLightingActive=String(combatLighting.activeCount);
 if((!playback||playback.reconciled)&&combatEffects.hasAfterglow&&!reducedMotion){
  const rw=engine.getRenderWidth(),rh=engine.getRenderHeight(),viewport=cam.viewport.toGlobal(rw,rh),transform=scene.getTransformMatrix();
  const projectAfterglow=(v:Vector3)=>{
   const point=Vector3.Project(v,Matrix.Identity(),transform,viewport);
   if(point.z<0||point.z>1)return;
   return {x:point.x*canvas.clientWidth/rw,y:point.y*canvas.clientHeight/rh};
  };
  combatEffects.drawAfterglow(cell=>projectAfterglow(world(cell,.55)),v=>projectAfterglow(new Vector3(v.x,v.y,v.z)));
 }
 // Test-only framing: the smoke still has to pick and click the real cell.
 if(options.instrumentation&&canvas.dataset.testCameraFocusCell!==undefined){
  const cell=byId.get(canvas.dataset.testCameraFocusCell);
  delete canvas.dataset.testCameraFocusCell;
  if(cell){
   cam.inertialPanningX=0;cam.inertialPanningY=0;
   cam.target.copyFrom(world(cell));cam.getViewMatrix(true);
  }
 }
 if(options.instrumentation&&canvas.dataset.testCameraRadius!==undefined){
  const radius=Number(canvas.dataset.testCameraRadius);
  delete canvas.dataset.testCameraRadius;
  if(Number.isFinite(radius)){cam.inertialRadiusOffset=0;cam.radius=Math.max(7,Math.min(maxZoom,radius));cam.getViewMatrix(true);}
 }
 canvas.dataset.camera=[cam.alpha,cam.beta,cam.radius,cam.target.x,cam.target.z].join(":");
 if(!ready&&modelsSettled&&scene.isReady()){ready=true;canvas.dataset.ready="true";}
 // Expose a projected, adjacent destination only in the test harness.
 if(options.instrumentation){
   canvas.dataset.testModels=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>[id,root.metadata?.shipModel??"placeholder"])));
   canvas.dataset.testModelForward=JSON.stringify(Object.fromEntries([...units].flatMap(([id,root])=>{
    const nose=root.getDescendants(false,n=>n.name.endsWith("NoseReference"))[0];
    if(!(nose instanceof TransformNode))return [];
    nose.computeWorldMatrix(true);root.computeWorldMatrix(true);
    const delta=nose.getAbsolutePosition().subtract(root.getAbsolutePosition());
    delta.y=0;delta.normalize();
    return [[id,{x:delta.x,z:delta.z}]];
   })));
   canvas.dataset.testModelBounds=JSON.stringify(Object.fromEntries([...units].flatMap(([id,root])=>{
    if(!root.metadata?.shipModel)return [];
    // ShipModels.attach replaces root.metadata whenever it installs a new visual.
    const cached=testModelBounds.get(root);
    if(cached&&cached.model===root.metadata)return [[id,cached.bounds]];
    const bounds=measureTestModelBounds(root);
    testModelBounds.set(root,{model:root.metadata,bounds});
    return [[id,bounds]];
   })));
   canvas.dataset.testModelPoses=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>{
    const p=root.getAbsolutePosition();
    return [id,{x:p.x,z:p.z,yaw:root.rotation.y}];
   })));
   canvas.dataset.testHeadings=JSON.stringify(Object.fromEntries([...units].map(([id,root])=>[id,root.rotation.y])));
   const u=friendly().find(s=>s.id===selected);
   
   const project=(target:Cell)=>{const pos=Vector3.Project(world(target),Matrix.Identity(),scene.getTransformMatrix(),cam.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));const rect=canvas.getBoundingClientRect();return {id:target.id,from:u?.pos,to:target,x:rect.left+pos.x*rect.width/engine.getRenderWidth(),y:rect.top+pos.y*rect.height/engine.getRenderHeight()};};
   // Only publish targets that the actual input handler can pick, and that
   // are not covered by HUD controls. The browser still clicks the canvas.
   const clickable=(c:Cell)=>{const p=project(c);return document.elementFromPoint(p.x,p.y)===canvas&&pick(p.x,p.y)?.id===c.id;};
   // Visible salvage clicks request looting rather than a plain move.
   const testSalvageClick=(c:Cell)=>!!campaign&&visible.has(c.id)&&log.loot.some(l=>!l.claimed&&l.pos.id===c.id);
   const testOccupied=(c:Cell)=>log.units.some(s=>s.hp>0&&(s.occupied_cells??[s.pos]).some(p=>p.id===c.id));
   const target=u&&cells.find(c=>orderable(c)&&!testSalvageClick(c)&&distance(c,u.pos)===1&&!testOccupied(c)&&(!campaign||!log.exits.some(e=>e.pos.id===c.id))&&clickable(c));
   canvas.dataset.testLootTargets=JSON.stringify(Object.fromEntries(log.loot.filter(l=>!l.claimed&&visible.has(l.pos.id)&&clickable(l.pos)&&!friendly().some(u=>u.pos.id===l.pos.id)).map(l=>[l.container_id,project(l.pos)])));
   canvas.dataset.testShipPositions=JSON.stringify(Object.fromEntries(friendly().map(ship=>{
    // Report the physical centre independently of reference-cell rebasing.
    const occupied=ship.occupied_cells??[ship.pos];
    const centre={q:occupied.reduce((sum,p)=>sum+p.q,0)/occupied.length,r:occupied.reduce((sum,p)=>sum+p.r,0)/occupied.length};
    return [ship.id,{...project(ship.pos),centre}];
   })));
   canvas.dataset.testOccupiedTargets=JSON.stringify(friendly().flatMap(ship=>(ship.occupied_cells??[ship.pos]).filter(clickable).map(p=>({unitId:ship.id,anchor:p.id===ship.pos.id,...project(p)}))));
   canvas.dataset.testFormations=JSON.stringify(formations());
   const anchor=selectedAnchor();
   const groupTarget=anchor&&cells.find(c=>orderable(c)&&!testSalvageClick(c)&&distance(c,anchor)===1&&clickable(c)&&!testOccupied(c)&&selectedUnits().every(u=>byCoord.has(key(u.pos.q+c.q-anchor.q,u.pos.r+c.r-anchor.r))&&!log.units.some(other=>!selectedIds.includes(other.id)&&other.pos.q===u.pos.q+c.q-anchor.q&&other.pos.r===u.pos.r+c.r-anchor.r)&&!log.exits.some(e=>e.pos.q===u.pos.q+c.q-anchor.q&&e.pos.r===u.pos.r+c.r-anchor.r)));
   if(groupTarget)canvas.dataset.testGroupTarget=JSON.stringify(project(groupTarget));else delete canvas.dataset.testGroupTarget;
   // A deterministic smoke fixture can specify a more distant grid coordinate;
   // the harness still has to click the actual rendered/pickable cell.
   const fixtureDestination=byId.get(canvas.dataset.testRequestedCell??params.get("testTargetCell")??"");
   if(fixtureDestination&&orderable(fixtureDestination)&&clickable(fixtureDestination))canvas.dataset.testDestination=JSON.stringify(project(fixtureDestination));else delete canvas.dataset.testDestination;
   if(target)canvas.dataset.testTarget=JSON.stringify(project(target));
   else delete canvas.dataset.testTarget;
   const exit=u&&log.exits.map(e=>e.pos).sort((a,b)=>distance(u.pos,a)-distance(u.pos,b)).find(c=>!log.units.some(ship=>ship.pos.id===c.id)&&clickable(c));
   if(exit&&clickable(exit))canvas.dataset.testExit=JSON.stringify(project(exit));else delete canvas.dataset.testExit;
 }
});
window.addEventListener("resize",()=>engine.resize(),{signal});
return ()=>{
 setCombatLogOpen(false);combatLogEntries?.replaceChildren();
 for(const id of ["chargeBtn","salvageBtn"])if(element(id))button(id).hidden=true;
 clearAuto();clearDrill();listeners.abort();selectionBox.remove();edgeButton.remove();rotationHandle.remove();targetAction.remove();clearTargetAction.remove();for(const marker of targetMarkers.values())marker.remove();targetMarkers.clear();rotationAnchors.forEach(b=>b.remove());activityHud?.dispose();pulseLaserEffects.dispose();combatLighting.dispose();worldCombatEffects.dispose();combatEffects.dispose();audio.dispose();clearBodyGhost();for(const ghost of committedGhosts.values()){for(const root of ghost.roots)root.dispose(false,false);ghost.material.dispose();}committedGhosts.clear();tacticalOverlay.clearAll();engine.stopRenderLoop();cam.detachControl();for(const root of units.values())root.dispose();propulsion.dispose();shipModels.dispose();scene.dispose();engine.dispose();
 for(const id of ["endTurn","modeBtn","focusSelection","fleetTab","logTab","multiSelect","holdBtn","chargeBtn","salvageBtn","combatLogBtn","closeCombatLog","overview","scout","dread"]){const e=element(id);if(e)e.onclick=null;}
};
}
async function boot(){
 await initWasm();
 if(document.body.dataset.nativeCampaign==="true"){
  let dispose:(()=>void)|undefined;
  const campaign=new CampaignUI((log,seed)=>{
   dispose?.();dispose=undefined;
   try{
    if(!log.environment)throw Error("Missing canonical deployment environment");
    const env=describeCanonicalEnvironment(log.environment);
    if(campaign.deployment?.ready){campaign.settle(false);return;}
    dispose=startScene(log as unknown as Log,seed,env,campaign);
   }catch(e){status.textContent="Unable to initialise tactical view: "+String(e);canvas.dataset.playing="false";canvas.dataset.error=String(e);button("abandonBtn").disabled=false;}
  },()=>{dispose?.();dispose=undefined;});
  const settle=(abandon:boolean)=>{if(canvas.dataset.playing==="true")return;try{campaign.settle(abandon);}catch(e){status.textContent=String(e);}};
  button("abandonBtn").onclick=()=>settle(true);
  const screen=document.getElementById("startScreen")!;
  let disposeTitle:(()=>void)|undefined;
  const enter=()=>{
   disposeTitle?.();disposeTitle=undefined;
   screen.hidden=true;
   document.getElementById("campaignPanel")!.hidden=false;
   campaign.start();
  };
  if(parseCampaignOptions(new URLSearchParams(location.search)).instrumentation){enter();}
  else{
   const titleCanvas=document.querySelector<HTMLCanvasElement>("#titleHyperspace")!;
   let titleEngine:Engine|undefined;
   try{
    const engine=titleEngine=new Engine(titleCanvas,true);
    const scene=new Scene(engine);
    scene.clearColor=new Color4(.012,.022,.055,1);
    const camera=new FreeCamera("title",new Vector3(0,0,-2.8),scene);
    const animate=!matchMedia("(prefers-reduced-motion: reduce)").matches&&!parseCampaignOptions(new URLSearchParams(location.search)).skipAnimations;
    const extendTunnel=createTitleTunnel(scene,animate);
    const hologram=createTitleHologram(scene,camera,animate);
    createTitleFlight(scene,camera,hologram,animate,extendTunnel);
    screen.classList.add("shader-title");
    const resize=new ResizeObserver(()=>engine.resize());
    resize.observe(titleCanvas);
    engine.runRenderLoop(()=>scene.render());
    disposeTitle=()=>{resize.disconnect();engine.stopRenderLoop();scene.dispose();engine.dispose();};
   }catch(error){titleEngine?.dispose();console.warn("Title hyperspace unavailable",error);}
   const start=button("startGame");
   document.getElementById("startStatus")!.textContent="";
   start.disabled=false;
   start.onclick=()=>{start.disabled=true;campaign.unlockAudio();enter();};
  }
 }else{
  unwrap(init_campaign());
  const mode=new URLSearchParams(location.search).get("environment");
  const kind:EnvironmentKind=mode==="belt"||mode==="deep"?mode:"orbit";
  const env=describeEnvironment(JSON.parse(generate_universe(42n)) as Universe,kind);
  startScene(unwrap<Log>(campaign_deploy(42n,"[1,2]")),42n,env);
 }
}
boot().catch(error=>{ console.error(error); status.textContent="3D preview failed: "+String(error);canvas.dataset.error=String(error);const message=document.getElementById("campaignMessage");if(message)message.textContent=String(error);const startStatus=document.getElementById("startStatus");if(startStatus)startStatus.textContent=String(error); });
