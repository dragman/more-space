import type {CombatPlan} from "./combat-playback";
import type {CellRef} from "./bindings/CellRef";

// Presentation only: consume the same visibility-filtered plans as the renderer.
export class ExpeditionAudio {
 private context?:AudioContext;
 private master?:GainNode;
 private noise?:AudioBuffer;
 private engine?:{osc:OscillatorNode;noise:AudioBufferSourceNode;filter:BiquadFilterNode;gain:GainNode;pan:StereoPannerNode};
 private engineLevel=0;
 private engineLoad=0;
 private enginePan=0;
 private world?:GainNode;
 private heavy?:GainNode;
 private music?:GainNode;
 private alerts?:GainNode;
 private nextBeat=0;
 private beat=0;
 private harmony=[55,82.407,110,164.814];
 private worldFilter?:BiquadFilterNode;
 private heavyFilter?:BiquadFilterNode;
 private musicVoices:OscillatorNode[]=[];
 private zoom=0;
 private nextChord=0;
 private chordIndex=0;
 private voices=new Set<AudioScheduledSourceNode>();
 private combatQueue:{time:number;priority:number;play:(time:number)=>void}[]=[];
 private enabled=true;
 private starting=false;
 private readonly unlock=()=>{if(this.enabled)void this.start();};
 private disposed=false;
 readonly button:HTMLButtonElement;
 constructor(parent:HTMLElement){
  this.button=document.createElement("button");
  this.button.type="button";this.button.textContent="Sound on";
  this.button.setAttribute("aria-pressed","true");
  parent.append(this.button);
  this.button.onclick=()=>{void this.toggle();};
  document.addEventListener("click",this.unlock);
  document.addEventListener("keydown",this.unlock);
 }
 private async toggle(){
  if(this.disposed)return;
  if(this.enabled){this.enabled=false;this.stop();this.update();return;}
  this.enabled=true;this.update();await this.start();
 }
 private async start(){
  if(this.disposed||!this.enabled||this.starting||this.context?.state==="running")return;
  this.starting=true;
  try{
   if(!this.context){
    const c=this.context=new AudioContext();
    const master=this.master=c.createGain();master.gain.value=.22;
    const limiter=c.createDynamicsCompressor();master.connect(limiter);limiter.connect(c.destination);
    this.world=c.createGain();this.heavy=c.createGain();this.music=c.createGain();
    this.worldFilter=c.createBiquadFilter();this.heavyFilter=c.createBiquadFilter();
    for(const [bus,filter] of [[this.world,this.worldFilter],[this.heavy,this.heavyFilter]] as const){
     filter.type="lowpass";filter.Q.value=.35;bus.connect(filter);filter.connect(master);
    }
    this.music.connect(master);this.music.gain.value=0;
    this.alerts=c.createGain();this.alerts.gain.value=.85;this.alerts.connect(master);
    this.applyMix();
    this.noise=c.createBuffer(1,c.sampleRate*2,c.sampleRate);
    const data=this.noise.getChannelData(0);for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
   }
   await this.context.resume();
   if(this.disposed)return;
   this.applyMix();this.update();
  }catch{this.update();}finally{this.starting=false;}
 }
 private update(){this.button.textContent=this.enabled?"Sound on":"Sound off";this.button.setAttribute("aria-pressed",String(this.enabled));}
 private get active(){return this.enabled&&!document.hidden&&this.context?.state==="running";}
 // Camera radius 20 is the normal ship-focus view. At overview distance
 // ordinary effects nearly disappear, but destruction retains a low rumble.
 updateCamera(radius:number){
  const z=Math.max(0,Math.min(1,Math.log(Math.max(20,radius)/20)/Math.log(5)));
  if(Math.abs(z-this.zoom)>.002){this.zoom=z;this.applyMix();}
  this.pumpCombat();
  if(this.active&&this.zoom>.03){
   const now=this.context!.currentTime;
   if(now>=this.nextChord)this.scheduleChord();
   if(this.nextBeat<now)this.nextBeat=now+.025;
   while(this.nextBeat<now+.12){this.scheduleBeat(this.nextBeat);this.nextBeat+=60/90/2;}
  }else this.nextBeat=0;
 }
 // One persistent, bounded engine bed for the nearest observable ships.
 updateEngines(level:number,load:number,pan:number){
  if(!this.active)return;
  const c=this.context!,t=c.currentTime;
  if(!this.engine){
   const osc=c.createOscillator(),noise=c.createBufferSource(),filter=c.createBiquadFilter(),gain=c.createGain(),p=c.createStereoPanner(),rumble=c.createGain();
   osc.type="triangle";osc.frequency.value=58;noise.buffer=this.noise!;noise.loop=true;
   filter.type="lowpass";filter.frequency.value=180;rumble.gain.value=.32;gain.gain.value=0;
   osc.connect(rumble);rumble.connect(gain);noise.connect(filter);filter.connect(gain);gain.connect(p);p.connect(this.master!);
   osc.start();noise.start();this.engine={osc,noise,filter,gain,pan:p};
   this.engineLevel=-1;this.engineLoad=-1;this.enginePan=2;
  }
  const e=this.engine;
  if(Math.abs(level-this.engineLevel)>.002){e.gain.gain.setTargetAtTime(level*.34,t,.18);this.engineLevel=level;}
  if(Math.abs(load-this.engineLoad)>.01){e.osc.frequency.setTargetAtTime(58+22*load,t,.22);e.filter.frequency.setTargetAtTime(180+470*load,t,.22);this.engineLoad=load;}
  if(Math.abs(pan-this.enginePan)>.01){e.pan.pan.setTargetAtTime(pan,t,.15);this.enginePan=pan;}
 }
 private applyMix(){
  if(!this.context||!this.world||!this.heavy||!this.music)return;
  const t=this.context.currentTime,z=this.zoom;
  this.world.gain.setTargetAtTime(Math.pow(1-z,3)*.98+.02,t,.18);
  this.heavy.gain.setTargetAtTime(1-.72*z,t,.18);
  this.worldFilter!.frequency.setTargetAtTime(10000*Math.pow(.035,z),t,.18);
  this.heavyFilter!.frequency.setTargetAtTime(10000*Math.pow(.018,z),t,.18);
  this.music.gain.setTargetAtTime(this.enabled ? .65*z:0,t,.45);
 }
 private scheduleChord(){
  const c=this.context!,start=c.currentTime+.025,duration=12;
  // Original, slowly crossfading open harmonies; no recordings.
  const chords=[[55,82.407,110,164.814],[49,73.416,110,146.832],[65.406,98,130.813,196],[55,82.407,123.471,164.814]];
  const notes=chords[this.chordIndex++%chords.length];
  this.nextChord=start+8;
  this.harmony=notes;
  for(const [i,hz] of notes.entries()){
   const o=c.createOscillator(),v=c.createGain(),p=c.createStereoPanner();
   o.type="sine";o.frequency.value=hz*(i===2?2:1);o.detune.value=i%2?3:-3;p.pan.value=(i-1.5)*.28;
   v.gain.setValueAtTime(0,start);v.gain.linearRampToValueAtTime(i===0 ? .11:.065,start+4);
   v.gain.setValueAtTime(i===0 ? .11:.065,start+8);v.gain.linearRampToValueAtTime(0,start+duration);
   o.connect(v);v.connect(p);p.connect(this.music!);this.musicVoices.push(o);
   o.onended=()=>{this.musicVoices=this.musicVoices.filter(n=>n!==o);o.disconnect();v.disconnect();p.disconnect();};
   o.start(start);o.stop(start+duration);
  }
 }
 private scheduleBeat(start:number){
  const step=this.beat++%8,root=this.harmony[0];
  if(step%2===0)this.musicNote(start,root*(step===6?2:1),.48,.22,"triangle",380,0);
  const note=this.harmony[[0,2,1,3,2,1,3,1][step]]*4;
  this.musicNote(start,note,.42,.047,"sine",2400,step%2 ? .38:-.38);
  this.musicNote(start+.25,note,.55,.018,"sine",1600,step%2?-.5:.5);
 }
 private musicNote(start:number,hz:number,duration:number,level:number,type:OscillatorType,cutoff:number,pan:number){
  const c=this.context!,o=c.createOscillator(),f=c.createBiquadFilter(),v=c.createGain(),p=c.createStereoPanner();
  o.type=type;o.frequency.value=hz;f.type="lowpass";f.frequency.value=cutoff;p.pan.value=pan;
  v.gain.setValueAtTime(.0001,start);v.gain.linearRampToValueAtTime(level,start+.035);v.gain.exponentialRampToValueAtTime(.0001,start+duration);
  o.connect(f);f.connect(v);v.connect(p);p.connect(this.music!);this.musicVoices.push(o);
  o.onended=()=>{this.musicVoices=this.musicVoices.filter(n=>n!==o);o.disconnect();f.disconnect();v.disconnect();p.disconnect();};
  o.start(start);o.stop(start+duration);
 }
 contact(hostile:boolean){
  if(!this.active)return;
  const t=this.context!.currentTime+.015;
  for(const [i,hz] of (hostile?[740,540,740]:[520,780]).entries()){
   const o=this.context!.createOscillator();o.type=hostile?"triangle":"sine";o.frequency.value=hz;
   this.voice(o,o,t+i*.14,.23,hostile ? .32:.24,0,.018,false,true);
  }
 }
 private voice(source:AudioScheduledSourceNode,tail:AudioNode,start:number,duration:number,gain:number,pan:number,attack:number,heavy=false,alert=false){
  const c=this.context!,v=c.createGain(),p=c.createStereoPanner();
  p.pan.value=Math.max(-1,Math.min(1,pan));
  v.gain.setValueAtTime(.0001,start);v.gain.linearRampToValueAtTime(gain,start+Math.min(attack,duration/2));
  v.gain.exponentialRampToValueAtTime(.0001,start+duration);
  tail.connect(v);v.connect(p);p.connect(alert?this.alerts!:heavy?this.heavy!:this.world!);
  this.voices.add(source);source.onended=()=>{this.voices.delete(source);source.disconnect();tail.disconnect();v.disconnect();p.disconnect();};
  source.start(start);source.stop(start+duration);
 }
 private tone(start:number,duration:number,from:number,to:number,gain:number,pan:number,type:OscillatorType="sine",heavy=false){
  if(this.voices.size>=32)return;
  const o=this.context!.createOscillator();o.type=type;o.frequency.setValueAtTime(from,start);o.frequency.exponentialRampToValueAtTime(to,start+duration);
  this.voice(o,o,start,duration,gain,pan,.008,heavy);
 }
 private burst(start:number,duration:number,from:number,to:number,gain:number,pan:number,attack=.008,heavy=false){
  if(this.voices.size>=32)return;
  const c=this.context!,s=c.createBufferSource(),f=c.createBiquadFilter();s.buffer=this.noise!;s.loop=true;
  f.type="lowpass";f.frequency.setValueAtTime(from,start);f.frequency.exponentialRampToValueAtTime(to,start+duration);s.connect(f);
  this.voice(s,f,start,duration,gain,pan,attack,heavy);
 }

 private pumpCombat(){
  if(!this.active)return;
  const now=this.context!.currentTime;
  while(this.combatQueue.length&&this.combatQueue[0].time<=now+.05){
   const cue=this.combatQueue.shift()!;
   // Do not replay stale effects after a stalled frame.
   if(cue.time>=now-.1)cue.play(Math.max(now,cue.time));
  }
 }
 combat(plan:CombatPlan,pan:(cell:CellRef)=>number,reduced:boolean){
  if(!this.active)return;
  const t=this.context!.currentTime+.015;
  this.combatQueue=[];
  for(const s of plan.shots){
   const fire=t+(reduced?0:s.start/1000),hit=t+(reduced?0:s.impact/1000);
   if(s.from){
    const p=pan(s.from);
    this.combatQueue.push({time:fire,priority:0,play:time=>{
     if(s.weapon==="pulse_laser"){this.tone(time,.20,1800,170,.22,p,"triangle");this.burst(time,.12,3500,500,.16,p);}
     else{this.burst(time,.22,6500,180,.40,p);this.tone(time,.20,120,38,.24,p);}
    }});
   }
   if(s.to&&s.hit){
    const p=pan(s.to);
    this.combatQueue.push({time:hit,priority:s.destroyed?2:1,play:time=>{
     this.burst(time,s.destroyed ? .52:.25,s.destroyed?2200:1400,70,s.destroyed ? .65:.32,p,.008,s.destroyed);
     this.tone(time,s.destroyed ? .48:.18,s.destroyed?80:170,35,.30,p,"sine",s.destroyed);
    }});
   }
  }
  this.combatQueue.sort((a,b)=>a.time-b.time||b.priority-a.priority);
  this.pumpCombat();
 }
 stop(){this.combatQueue=[];if(this.engine){const e=this.engine;e.osc.stop();e.noise.stop();e.osc.disconnect();e.noise.disconnect();e.filter.disconnect();e.gain.disconnect();e.pan.disconnect();this.engine=undefined;}for(const source of this.voices){try{source.stop();}catch{}}this.voices.clear();for(const o of this.musicVoices){try{o.stop();}catch{}}this.musicVoices=[];this.nextChord=0;this.nextBeat=0;this.beat=0;this.applyMix();}
 dispose(){this.disposed=true;document.removeEventListener("click",this.unlock);document.removeEventListener("keydown",this.unlock);this.stop();this.button.remove();void this.context?.close().catch(()=>{});}
}
