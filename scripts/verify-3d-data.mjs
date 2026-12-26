import fs from "node:fs";
import assert from "node:assert/strict";
import * as wasm from "../pkg/more_space.js";
wasm.initSync({module:fs.readFileSync(new URL("../pkg/more_space_bg.wasm",import.meta.url))});
const unwrap=s=>{const r=JSON.parse(s);assert.equal(r.ok,true);return r.value;};
unwrap(wasm.init_campaign());
const log=unwrap(wasm.campaign_deploy(42n,"[1,2]"));
const board=JSON.parse(wasm.hex_window(0,0,log.grid_radius)).cells;
const distance=(a,b)=>Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
const coverage=log=>new Set(board.filter(c=>log.units.some(u=>u.team_id===0&&u.hp>0&&distance(c,u.pos)<=u.visible_radius)).map(c=>c.id));
const before=coverage(log);
const friendlies=log.units.filter(u=>u.team_id===0&&u.hp>0);
assert.equal(friendlies.length,2);
assert.ok(before.size<board.length);
for(const u of friendlies)assert.ok(before.has(u.pos.id));
const scout=friendlies.find(u=>u.archetype==="scout");
const destination=board.find(c=>distance(c,scout.pos)===1&&!log.units.some(u=>u.pos.id===c.id));
assert.ok(destination);
const rev=BigInt(unwrap(wasm.campaign_revision()));
const reply=unwrap(wasm.campaign_submit(1n,rev,JSON.stringify({unit_intents:friendlies.map(u=>u.id===scout.id?{type:"move",unit_id:u.id,to_cell_id:Number(destination.id)}:{type:"hold",unit_id:u.id})})));
assert.equal(reply.resolved_turn.turn,1);
const after=coverage(reply.resolved_turn);
assert.notDeepEqual(before,after);
console.log(JSON.stringify({seed:42,boardCells:board.length,visibleBefore:before.size,visibleAfter:after.size,turn:reply.resolved_turn.turn,destination:destination.id},null,2));

await import("./verify-environment.mjs");
const {verifyMovementTrails}=await import("./verify-movement-trails.mjs");
verifyMovementTrails(log,reply.resolved_turn,before,after,scout,destination);
const {verifyCanonicalHeading}=await import("./verify-canonical-heading.mjs");
verifyCanonicalHeading(log,reply.resolved_turn);
const {verifyMovementPlayback}=await import("./verify-movement-playback.mjs");
verifyMovementPlayback(log,reply.resolved_turn,before,after,scout);

await import("./verify-ship-models.mjs");
await import("./verify-tactical-grid.mjs");
await import("./verify-formation-orders.mjs");
await import("./verify-unit-activities.mjs");

await import("./verify-combat-playback.mjs");
await import("./verify-exploration.mjs");

await import("./verify-weapon-sectors.mjs");

await import("./verify-perception-ring.mjs");
