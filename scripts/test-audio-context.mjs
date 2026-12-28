import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const load=async(name,replace=s=>s)=>{
 const source=replace(fs.readFileSync(new URL("../www/"+name+".ts",import.meta.url),"utf8"));
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 const url="data:text/javascript;base64,"+Buffer.from(js).toString("base64");
 return {url,module:await import(url)};
};
let created=0,closed=0;
const param=()=>({value:0,setTargetAtTime(){},cancelScheduledValues(){}});
const nodes=[];
const node=()=>{const n={gain:param(),frequency:param(),Q:param(),connect(){},disconnect(){this.disconnected=true;}};nodes.push(n);return n;};
globalThis.AudioContext=class{
 constructor(){created++;this.state="suspended";this.currentTime=0;this.sampleRate=8;this.destination=node();}
 async resume(){this.state="running";}
 async close(){closed++;this.state="closed";}
 createGain(){return node();}
 createDynamicsCompressor(){return node();}
 createBiquadFilter(){return node();}
 createBuffer(){return {getChannelData:()=>new Float32Array(16)};}
};
globalThis.document=new EventTarget();document.hidden=false;
globalThis.window=new EventTarget();
const owner=await load("audio-context");
const replace=s=>s.replace('"./audio-context"',JSON.stringify(owner.url));
const {HangarMusic}= (await load("hangar-music",replace)).module;
const {ExpeditionAudio}= (await load("expedition-audio",replace)).module;
const hangar=new HangarMusic();
// Avoid synthesising notes: this test exercises lifecycle, not sound design.
hangar.pump=()=>{};
hangar.play();
assert.equal(created,0);
hangar.unlockFromGesture();
await Promise.resolve();
const context=owner.module.sharedAudioContext.current();
assert.equal(context.state,"running");
for(let i=0;i<3;i++){
 const oldBus=hangar.bus,oldLimiter=hangar.limiter;
 assert.ok(hangar.timer!==undefined);
 hangar.stop();
 assert.equal(hangar.timer,undefined);
 const expedition=new ExpeditionAudio();
 assert.equal(expedition.context,context);
 assert.ok(expedition.master);
 const mixer=[expedition.world,expedition.heavy,expedition.music,expedition.alerts,expedition.worldFilter,expedition.heavyFilter,expedition.master,expedition.limiter];
 expedition.dispose();
 assert.ok(mixer.every(n=>n.disconnected));
 hangar.play();
 assert.equal(hangar.context,context);
 assert.ok(hangar.timer!==undefined);
 await new Promise(resolve=>setTimeout(resolve,160));
 assert.ok(oldBus.disconnected&&oldLimiter.disconnected);
 assert.equal(created,1);
 assert.equal(closed,0);
}
hangar.stop();
context.state="suspended";
const expedition=new ExpeditionAudio();
assert.equal(expedition.context,undefined);
document.dispatchEvent(new Event("click"));
await Promise.resolve();
assert.equal(expedition.context,context);
assert.equal(context.state,"running");
expedition.dispose();
assert.equal(created,1);
assert.equal(closed,0);
console.log("Shared audio lifecycle verified");
