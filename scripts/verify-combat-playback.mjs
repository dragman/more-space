import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/combat-playback.ts",import.meta.url),"utf8");
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const playbackUrl=url(compile(source));
const {combatPositions,buildCombatPlan,combatTargetState,overlapCombatPlayback,SHOT_TRAVEL_MS,RAILGUN_TRAVEL_MS,COMBAT_TAIL_MS}=await import(playbackUrl);
const cell=(q,r)=>({id:q+","+r,q,r});
const own=cell(0,0),moved=cell(1,0),enemy=cell(2,0),unknown=cell(8,0),unknown2=cell(9,0);
const units=[
 {id:1,team_id:0,hp:16,hp_max:24,pos:own,heading:"east"},
 {id:2,team_id:1,hp:9,hp_max:32,pos:enemy,heading:"west"},
 {id:3,team_id:1,hp:24,hp_max:24,pos:unknown,heading:"west"},
 {id:4,team_id:2,hp:24,hp_max:24,pos:unknown2,heading:"west"}
];
const fire=(attacker_id,target_id,attacker_pos,target_pos,weapon_type,hit,damage)=>({type:"attack",attacker_id,target_id,attacker_pos,target_pos,weapon_type,hit,damage,firing_hardpoint:"test-mount"});
const events=[
 {type:"unit_moved",unit_id:1,from:own,to:moved,from_heading:"east",to_heading:"north_east"},
 fire(1,2,moved,enemy,"pulse_laser",true,4),
 fire(2,1,enemy,moved,"railgun",false,0),
 fire(3,1,unknown,moved,"railgun",true,5), // hidden shooter: victim only
 fire(1,3,moved,unknown,"pulse_laser",true,4), // hidden target: muzzle only
 fire(3,4,unknown,unknown2,"railgun",true,5), // no visual evidence
 fire(1,2,moved,enemy,"pulse_laser",true,5),
 {type:"unit_destroyed",unit_id:2},
];
const atCombat=combatPositions(units,events);
assert.equal(atCombat[0].pos,moved);
assert.equal(atCombat[0].heading,"north_east");
assert.equal(atCombat[1].hp,9,"destroyed ships exist until their impact");
assert.equal(units[0].pos,own,"playback must not mutate canonical snapshot");
const p=buildCombatPlan(events,atCombat,new Set([moved.id,enemy.id]));
assert.equal(p.shots.length,5);
assert.equal(p.shots[0].from,moved);
assert.equal(p.shots[0].attackerId,1);
assert.equal(p.shots[0].firingHardpoint,"test-mount");
assert.equal(p.shots[2].attackerId,undefined);
assert.equal(p.shots[2].firingHardpoint,undefined);
assert.equal(p.shots[0].to,enemy);
assert.equal(p.shots[1].hit,false);
assert.ok(p.shots[1].impact-p.shots[1].start>=RAILGUN_TRAVEL_MS);
assert.ok(p.shots.every((s,i)=>i===0||s.impact>=p.shots[i-1].impact));
assert.equal(p.shots[1].start,p.shots[0].start,"different visible ships fire concurrently");
assert.equal(p.shots[2].start,0,"hidden shots use an anonymous timeline");
assert.equal(p.shots[3].start,140);
assert.equal(p.shots[4].start,280);
assert.equal(p.shots[2].from,undefined);
assert.equal(p.shots[2].to,moved);
assert.equal(p.shots[3].to,undefined);
assert.equal(p.shots[3].targetId,undefined);
assert.equal(p.shots[3].damage,0);
assert.equal(p.shots[3].hit,false);
assert.equal(p.shots[4].destroyed,true);
assert.ok(!JSON.stringify(p).includes(unknown.id)&&!JSON.stringify(p).includes(unknown2.id));
const target=p.targets.find(t=>t.id===2),friendly=p.targets.find(t=>t.id===1);
assert.equal(target.maxHp,32);
assert.equal(combatTargetState(p,target,SHOT_TRAVEL_MS-1).hp,9);
assert.equal(combatTargetState(p,target,SHOT_TRAVEL_MS).hp,5);
assert.equal(combatTargetState(p,target,p.duration).hp,0);
assert.equal(combatTargetState(p,target,p.duration).destroyed,true);
assert.equal(combatTargetState(p,friendly,p.duration).hp,11);
assert.equal(combatTargetState(p,friendly,p.duration).misses,1);
assert.equal(p.duration,p.shots.at(-1).impact+COMBAT_TAIL_MS);
assert.ok(p.duration<=2500);
assert.equal(buildCombatPlan([],atCombat,new Set()).duration,0);
assert.equal(buildCombatPlan([events[5]],atCombat,new Set()).shots.length,0);
const volleys=Array.from({length:90},()=>events[1]);
const busy=buildCombatPlan(volleys,atCombat,new Set([enemy.id]));
assert.ok(busy.duration<=2500,"busy combat has a bounded duration");
assert.ok(busy.shots.every((s,i)=>i===0||s.start>busy.shots[i-1].start),"late shots retain distinct launch times");
const burst=buildCombatPlan(volleys.slice(0,4),atCombat,new Set([enemy.id]));
assert.deepEqual(burst.shots.map(s=>s.start),[0,140,280,420],"four-shot burst retains cadence");
export function verifyCombatReplay(previous,resolved,visible){
 const positions=combatPositions(previous.units,resolved.events);
 const plan=buildCombatPlan(resolved.events,positions,visible);
 assert.ok(plan.shots.some(s=>s.hit),"real WASM combat fixture");
 for(const target of plan.targets){
   const state=combatTargetState(plan,target,plan.duration);
   const final=resolved.units.find(u=>u.id===target.id);
   if(final)assert.equal(state.hp,final.hp);
   else if(resolved.events.some(e=>e.type==="unit_destroyed"&&e.unit_id===target.id))assert.equal(state.hp,0);
 }
 console.log("Canonical WASM shot playback and final hull health reconciled");
}
// Exercise the real Canvas2D renderer without another browser boot.
const renderSource=fs.readFileSync(new URL("../www/combat-effects.ts",import.meta.url),"utf8");
const {CombatEffects}=await import(url(compile(renderSource).replace('"./combat-playback"',JSON.stringify(playbackUrl))));
const calls=[];
const ctx=new Proxy({}, {get:(o,k)=>o[k]??((...args)=>calls.push([k,...args]))});
const canvas={clientWidth:400,clientHeight:300,width:0,height:0,hidden:true,setAttribute(){},getContext:()=>ctx,remove(){this.removed=true;}};
const previousDocument=globalThis.document,previousWindow=globalThis.window;
globalThis.document={createElement:()=>canvas};
globalThis.window={devicePixelRatio:1};
try {
 const effects=new CombatEffects({append(){}});
 const project=cell=>{assert.ok(![unknown.id,unknown2.id].includes(cell.id));return {x:100+cell.q*60,y:100+cell.r*60};};
 effects.draw(p,100,false,project,shot=>shot===p.shots[1]?{x:42,y:43}:undefined);
 assert.ok(!calls.some(c=>c[0]==="arc"),"weapon flashes no longer drawn on canvas");
 assert.equal(canvas.hidden,false);
 assert.ok(!calls.some(c=>c[0]==="lineTo"),"weapon streaks no longer drawn on canvas");
 calls.length=0;
 effects.draw(p,p.shots[4].impact+25,false,project);
 assert.ok(!calls.some(c=>c[0]==="arc"),"destruction no longer drawn on canvas");
 assert.ok(calls.some(c=>c[0]==="fillText"&&c[1]==="DESTROYED"));
 calls.length=0;
 effects.draw(p,0,true,project);
 assert.ok(!calls.some(c=>c[0]==="arc"||c[0]==="lineTo"),"reduced motion uses static damage only");
 assert.ok(calls.some(c=>c[0]==="fillText"&&c[1]==="0 HP"));
 effects.clear();assert.equal(canvas.hidden,true);
 effects.dispose();assert.equal(canvas.removed,true);
} finally {
 if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;
 if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow;
}
console.log("Combat playback: movement endpoints, hits, misses, destruction, hidden contacts, health, effects and duration verified");

// Discover every generated weapon variant, so additions automatically enter this regression.
const weaponSource=fs.readFileSync(new URL("../www/bindings/WeaponType.ts",import.meta.url),"utf8");
const weapons=[...weaponSource.split("export type WeaponType =")[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
assert.ok(weapons.length>0);
for(const weapon of weapons){
 const base=buildCombatPlan([fire(1,2,moved,enemy,weapon,true,4)],atCombat,new Set([enemy.id]));
 const overlap=overlapCombatPlayback(base,500,new Set([1,2]));
 assert.equal(overlap.shots[0].start,125,weapon+" fires early during movement");
 assert.equal(overlap.shots[0].impact,base.shots[0].impact+125);
 assert.ok(overlap.shots[0].impact<500,weapon+" impacts during movement");
 assert.equal(overlapCombatPlayback(base,500,new Set([1])).shots[0].start,500,"new contact must not fire early");
 assert.equal(overlapCombatPlayback(base,0,new Set([1,2])),base);
}
const shared=overlapCombatPlayback(p,500,new Set([1,2]));
assert.ok(shared.shots.every((s,i)=>i===0||s.impact>=shared.shots[i-1].impact),"authoritative impact order preserved");
assert.ok(shared.shots.every(s=>s.impact>=s.start),"no impact before launch");
assert.ok(shared.duration>=500,"movement completes before reconciliation");
assert.deepEqual(shared.shots.map(s=>s.damage),p.shots.map(s=>s.damage));
assert.equal(shared.shots[2].start,p.shots[2].start+500,"hidden shooter stays hidden");

 // Exercise the world-space pulse renderer with Babylon's NullEngine.
 const babylonUrl=import.meta.resolve("@babylonjs/core");
 const {NullEngine,Scene,Vector3}=await import(babylonUrl);
 const pulseSource=fs.readFileSync(new URL("../www/pulse-laser-effects.ts",import.meta.url),"utf8");
 const {PulseLaserEffects}=await import(url(compile(pulseSource).replace('"@babylonjs/core"',JSON.stringify(babylonUrl))));
 const engine=new NullEngine(),scene=new Scene(engine),pulse=new PulseLaserEffects(scene);
 try{
  const shot=p.shots[0],a=new Vector3(42,43,44),b=new Vector3(46,43,44);
  pulse.frame([{shot,anchors:{a,b},elapsed:20,progress:.1,afterImpact:-200}]);
  const flash=scene.getMeshByName("pulse-flash"),bolt=scene.getMeshByName("pulse-bolt");
  assert.ok(flash.isEnabled()&&flash.position.equals(a),"world muzzle flash uses authored mount");
  assert.ok(bolt.isEnabled(),"visible endpoints produce bolt");
  pulse.frame([{shot,anchors:{a},elapsed:20,progress:.1,afterImpact:-200}]);
  assert.ok(!bolt.isEnabled(),"hidden target has no projectile trajectory");
  pulse.frame([{shot,anchors:{b},elapsed:shot.impact+20,progress:1,afterImpact:20}]);
  assert.ok(!flash.isEnabled()&&scene.getMeshByName("pulse-impact").isEnabled(),"hidden source has impact only");
  pulse.frame([]);
  assert.equal(scene.meshes.length,0,"pulse meshes disposed after playback");
 }finally{pulse.dispose();scene.dispose();engine.dispose();}

const worldSource=fs.readFileSync(new URL("../www/world-combat-effects.ts",import.meta.url),"utf8");
const {WorldCombatEffects}=await import(url(compile(worldSource).replace('"@babylonjs/core"',JSON.stringify(babylonUrl))));
const railSource=fs.readFileSync(new URL("../www/railgun-effects.ts",import.meta.url),"utf8");
const {RailgunEffects}=await import(url(compile(railSource).replace('"@babylonjs/core"',JSON.stringify(babylonUrl))));
const railEngine=new NullEngine(),railScene=new Scene(railEngine),worldEffects=new WorldCombatEffects(),rail=new RailgunEffects(railScene,worldEffects);
try{
 const shot={...p.shots[1],weapon:"railgun",hit:true},a=new Vector3(1,2,3),b=new Vector3(5,2,3);
 rail.frame([{shot,anchors:{a,b},elapsed:shot.impact,progress:1,afterImpact:0}],1000);
 assert.ok(railScene.getMeshByName("railgun-core").isEnabled());
 assert.ok(railScene.getMeshByName("railgun-muzzle").position.equals(a));
 worldEffects.update(1500);
 assert.ok(!railScene.getMeshByName("railgun-core").isEnabled());
 assert.ok(railScene.getMeshByName("railgun-ionisation").isEnabled());
 worldEffects.update(2200);
 assert.equal(railScene.meshes.length,0);
 rail.frame([{shot:{...shot},anchors:{b},elapsed:shot.impact,progress:1,afterImpact:0}],2300);
 assert.equal(railScene.getMeshByName("railgun-core"),null);
 assert.ok(railScene.getMeshByName("railgun-impact"));
}finally{worldEffects.dispose();railScene.dispose();railEngine.dispose();}

const destructionWorld=new WorldCombatEffects();
try{
 const shot={...p.shots[1],hit:true,destroyed:true,start:0,impact:100};
 const plan={shots:[shot],targets:[],duration:1000};
 const hull={centre:new Vector3(1,2,3),dimensions:new Vector3(2,1,4),rotation:new Vector3(0,1,0)};
 destructionWorld.frame(plan,50,()=>({b:hull.centre,hull}));
 const frames=destructionWorld.frame(plan,250,()=>({}));
 const events=destructionWorld.destructions(frames);
 assert.equal(events.length,1);
 assert.ok(events[0].hull.centre.equals(hull.centre));
 assert.equal(events[0].age,150);
 assert.equal(destructionWorld.destructions(frames).length,0);
 const hidden={...shot,to:undefined};
 const hiddenFrames=destructionWorld.frame({...plan,shots:[hidden]},250,()=>({hull,b:hull.centre}));
 assert.equal(destructionWorld.destructions(hiddenFrames).length,0);
}finally{destructionWorld.dispose();}

const explosionSource=fs.readFileSync(new URL("../www/destruction-effects.ts",import.meta.url),"utf8");
const {DestructionEffects}=await import(url(compile(explosionSource).replace('"@babylonjs/core"',JSON.stringify(babylonUrl))));
const explosionEngine=new NullEngine(),explosionScene=new Scene(explosionEngine),explosionWorld=new WorldCombatEffects();
try{
 const explosions=new DestructionEffects(explosionScene,explosionWorld);
 const event={shot:p.shots[1],hull:{centre:new Vector3(1,2,3),dimensions:new Vector3(2,1,4),rotation:Vector3.Zero()},age:0};
 explosions.spawn(event,1000);
 assert.ok(explosionScene.meshes.length>=3);
 assert.equal(explosionScene.meshes.filter(m=>m.isEnabled()).length,1);
 explosionWorld.update(1350);
 assert.ok(explosionScene.meshes.filter(m=>m.isEnabled()).length>1);
 explosionWorld.update(2500);
 assert.equal(explosionScene.meshes.length,0);
 assert.equal(explosionScene.materials.filter(m=>m.name==="destruction-glow").length,0);
}finally{explosionWorld.dispose();explosionScene.dispose();explosionEngine.dispose();}

const debrisSource=fs.readFileSync(new URL("../www/destruction-debris.ts",import.meta.url),"utf8");
const {DestructionDebris}=await import(url(compile(debrisSource).replace('"@babylonjs/core"',JSON.stringify(babylonUrl))));
const debrisEngine=new NullEngine(),debrisScene=new Scene(debrisEngine),debrisWorld=new WorldCombatEffects();
try{
 const debris=new DestructionDebris(debrisScene,debrisWorld);
 const event={shot:p.shots[1],hull:{centre:new Vector3(1,2,3),dimensions:new Vector3(2,1,4),rotation:Vector3.Zero()},age:0};
 debris.spawn(event,1000);
 assert.equal(debrisScene.meshes.length,1);
 const mesh=debrisScene.meshes[0],before=Array.from(mesh.getVerticesData("position"));
 debrisWorld.update(1600);
 assert.notDeepEqual(Array.from(mesh.getVerticesData("position")),before,"debris disperses and tumbles");
 for(let i=0;i<40;i++)debris.spawn(event,1600);
 assert.ok(debrisScene.meshes.length<=32,"bounded debris allocations");
 debrisWorld.update(4000);
 assert.equal(debrisScene.meshes.length,0);
 assert.equal(debrisScene.materials.filter(m=>m.name==="debris-material").length,0);
 debris.spawn(event,4000);
 assert.equal(debrisScene.meshes.length,1,"capacity reclaimed");
}finally{debrisWorld.dispose();debrisScene.dispose();debrisEngine.dispose();}
