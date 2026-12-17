import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source=fs.readFileSync(new URL("../www/unit-activities.ts",import.meta.url),"utf8");
const {unitActivities,activityFraction,activityLabel,activityDescription,placeActivityBadges}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));

const snapshot={
 units:[{id:1,team_id:0,hp:24},{id:2,team_id:0,hp:32},{id:3,team_id:1,hp:24},{id:4,team_id:0,hp:0}],
 loot:[{id:7,container_id:7,claimed:false,progress:0,required:3}],
 extraction_status:[{unit_id:1,zone_id:null,progress:0,required:1},{unit_id:2,zone_id:3,progress:2,required:5},{unit_id:3,zone_id:3,progress:2,required:3},{unit_id:4,zone_id:3,progress:1,required:2}],
 events:[]
};
const opening=[{unit_id:1,loot_id:7,cargo_cell:null}];
let activities=unitActivities(snapshot,opening,[]);
assert.deepEqual(activities,[
 {unitId:1,kind:"unlock",phase:"queued",progress:0,required:3},
 {unitId:2,kind:"charge",phase:"active",progress:2,required:5}
]);
assert.equal(activityFraction(activities[1]),.4);
assert.equal(activityLabel(activities[1]),"2/5");
assert.match(activityDescription(activities[1],"Ship #2"),/2 of 5 turns/);
snapshot.loot[0].progress=1;
activities=unitActivities(snapshot,opening,[]);
assert.equal(activities[0].phase,"active");
assert.equal(activityFraction(activities[0]),1/3);
assert.equal(activityLabel(activities[0]),"1/3");
// Interrupting opening does not misrepresent retained container progress as an active timer.
assert.equal(unitActivities(snapshot,[],[]).some(a=>a.unitId===1),false);
// Charge order without a resolved formation requirement must not invent one.
activities=unitActivities(snapshot,[],[{unit_ids:[1],start:true},{unit_ids:[2],start:false}]);
assert.deepEqual(activities,[{unitId:1,kind:"charge",phase:"queued",progress:0,required:null}]);
assert.equal(activityLabel(activities[0]),"Queued");
assert.equal(activityFraction(activities[0]),0);
// A pending opening supersedes a pending charge cancellation, with its own progress.
assert.equal(unitActivities(snapshot,opening,[{unit_ids:[1],start:false}])[0].kind,"unlock");
// Charge can be complete while waiting for other formation members.
snapshot.extraction_status[1].progress=5;
activities=unitActivities(snapshot,[],[]);
assert.equal(activities[0].phase,"ready");
assert.equal(activityFraction(activities[0]),1);
assert.equal(activityLabel(activities[0]),"Ready");
// Opening completion stays readable until its loot is consumed or a new turn.
snapshot.loot[0].progress=3;
snapshot.events=[{type:"loot_progress",unit_id:1,loot_id:7,progress:3,required:3}];
activities=unitActivities(snapshot,[],[]);
assert.equal(activities[0].phase,"ready");
assert.equal(activityLabel(activities[0]),"Open");
assert.equal(activityFraction(activities[0]),1);
snapshot.loot[0].claimed=true;
assert.equal(unitActivities(snapshot,[],[]).some(a=>a.unitId===1),false);
// Nearby projected markers do not obscure each other and keep their stems.
const positions=placeActivityBadges([{unitId:2,x:105,y:210},{unitId:1,x:100,y:200},{unitId:3,x:250,y:205}]);
assert.equal(positions.length,3);
assert.ok(Math.abs(positions[0].y-positions[2].y)>=51);
assert.ok(positions[2].stem>10);
assert.equal(positions[1].stem,10);
console.log("Ship activity timers: queued, active, interrupted, ready, hostile/removed filtering and overlap layout verified");
