import type {CombatPlan} from "./combat-playback";
import type {MovementTrack} from "./movement-playback";
import type {CellRef} from "./bindings/CellRef";

// Presentation only: consume the same visibility-filtered plans as the renderer.
export class ExpeditionAudio {
 private context?:AudioContext;
 private master?:GainNode;
 private noise?:AudioBuffer;
 private voices=new Set<AudioScheduledSourceNode>();
 private enabled=false;
 private disposed=false;
 readonly button:HTMLButtonElement;
 constructor(parent:HTMLElement){
  this.button=document.createElement("button");
  this.button.type="button";this.button.textContent="Sound off";
  this.button.setAttribute("aria-pressed","false");
  parent.append(this.button);
  this.button.onclick=()=>{void this.toggle();};
 }
 private async toggle(){
  if(this.disposed)return;
  if(this.enabled){this.enabled=false;this.stop();this.update();return;}
  try{
   if(!this.context){
    const c=this.context=new AudioContext();
    const master=this.master=c.createGain();master.gain.value=.22;
    const limiter=c.createDynamicsCompressor();master.connect(limiter);limiter.connect(c.destination);
    this.noise=c.createBuffer(1,c.sampleRate*2,c.sampleRate);
    const data=this.noise.getChannelData(0);for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
   }
   await this.context.resume();
   if(this.disposed)return;
   this.enabled=this.context.state==="running";this.update();
  }catch{this.enabled=false;this.update();}
 }
 private update(){this.button.textContent=this.enabled?"Sound on":"Sound off";this.button.setAttribute("aria-pressed",String(this.enabled));}
 private get active(){return this.enabled&&!document.hidden&&this.context?.state==="running";}
 private voice(source:AudioScheduledSourceNode,tail:AudioNode,start:number,duration:number,gain:number,pan:number,attack:number){
  const c=this.context!,v=c.createGain(),p=c.createStereoPanner();
  p.pan.value=Math.max(-1,Math.min(1,pan));
  v.gain.setValueAtTime(.0001,start);v.gain.linearRampToValueAtTime(gain,start+Math.min(attack,duration/2));
  v.gain.exponentialRampToValueAtTime(.0001,start+duration);
  tail.connect(v);v.connect(p);p.connect(this.master!);
  this.voices.add(source);source.onended=()=>{this.voices.delete(source);source.disconnect();tail.disconnect();v.disconnect();p.disconnect();};
  source.start(start);source.stop(start+duration);
 }
 private tone(start:number,duration:number,from:number,to:number,gain:number,pan:number,type:OscillatorType="sine"){
  if(this.voices.size>=32)return;
  const o=this.context!.createOscillator();o.type=type;o.frequency.setValueAtTime(from,start);o.frequency.exponentialRampToValueAtTime(to,start+duration);
  this.voice(o,o,start,duration,gain,pan,.008);
 }
 private burst(start:number,duration:number,from:number,to:number,gain:number,pan:number,attack=.008){
  if(this.voices.size>=32)return;
  const c=this.context!,s=c.createBufferSource(),f=c.createBiquadFilter();s.buffer=this.noise!;s.loop=true;
  f.type="lowpass";f.frequency.setValueAtTime(from,start);f.frequency.exponentialRampToValueAtTime(to,start+duration);s.connect(f);
  this.voice(s,f,start,duration,gain,pan,attack);
 }
 movement(tracks:readonly MovementTrack[],duration:number,pan:(cell:CellRef)=>number){
  if(!this.active||duration<=0)return;
  const t=this.context!.currentTime+.015;
  // Limit the mix to four observable ships; one continuous envelope per track.
  for(const track of tracks.slice(0,4)){
   const d=Math.min(duration,track.steps.length*250)/1000;if(d<=0)continue;
   const position=track.steps[0].from;
   const p=pan(position as CellRef);
   this.burst(t,d,650,130,.20,p,.08);this.tone(t,d,65,48,.10,p,"triangle");
  }
 }
 combat(plan:CombatPlan,pan:(cell:CellRef)=>number,reduced:boolean){
  if(!this.active)return;
  const t=this.context!.currentTime+.015;
  for(const s of plan.shots.slice(0,8)){
   const fire=t+(reduced?0:s.start/1000),hit=t+(reduced?0:s.impact/1000);
   if(s.from){
    const p=pan(s.from);
    if(s.weapon==="pulse_laser"){this.tone(fire,.20,1800,170,.22,p,"triangle");this.burst(fire,.12,3500,500,.16,p);}
    else{this.burst(fire,.22,6500,180,.40,p);this.tone(fire,.20,120,38,.24,p);}
   }
   if(s.to&&s.hit){
    const p=pan(s.to);
    this.burst(hit,s.destroyed ? .52:.25,s.destroyed?2200:1400,70,s.destroyed ? .65:.32,p);
    this.tone(hit,s.destroyed ? .48:.18,s.destroyed?80:170,35,.30,p);
   }
  }
 }
 stop(){for(const source of this.voices){try{source.stop();}catch{}}this.voices.clear();}
 dispose(){this.disposed=true;this.stop();this.button.remove();void this.context?.close().catch(()=>{});}
}
