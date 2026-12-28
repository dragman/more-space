import { sharedAudioContext } from "./audio-context";

// Original procedural hangar groove, scheduled against the audio clock.
export class HangarMusic {
 private context?:AudioContext;
 private bus?:GainNode;
 private limiter?:DynamicsCompressorNode;
 private noise?:AudioBuffer;
 private detail?:BiquadFilterNode;
 private space?:GainNode;
 private zoom=0;
 updateCamera(zoom:number){
  const z=Math.max(0,Math.min(1,zoom));
  if(Math.abs(z-this.zoom)<.005)return;
  this.zoom=z;this.applyMix();
 }
 private applyMix(){
  if(!this.context||!this.detail||!this.space)return;
  const t=this.context.currentTime;
  this.detail.frequency.setTargetAtTime(350*Math.pow(16000/350,this.zoom),t,.13);
  this.space.gain.setTargetAtTime(.015+.985*this.zoom,t,.13);
 }
 private timer?:ReturnType<typeof setInterval>;
 private next=0;
 private step=0;
 private wanted=false;
 private generation=0;
 private readonly interval=60/112/4;
 private readonly unlock=()=>{void this.start();};
 private readonly visibility=()=>{if(document.hidden)this.stopClock();else if(this.wanted&&this.context?.state==="running")void this.start();};
 private readonly pagehide=()=>this.stop();
 play(){
  if(this.wanted)return;
  this.wanted=true;
  document.addEventListener("click",this.unlock,true);
  document.addEventListener("keydown",this.unlock,true);
  document.addEventListener("pointerup",this.unlock,true);
  document.addEventListener("visibilitychange",this.visibility);
  window.addEventListener("pagehide",this.pagehide);
  // Reuse an already unlocked context when returning to the hangar.
  if(sharedAudioContext.current()?.state==="running")void this.start();
 }
 unlockFromGesture(){void this.start();}
 private async start(){
  if(!this.wanted||document.hidden||this.timer!==undefined)return;
  const generation=this.generation;
  try{
   if(!this.context){
    const c=this.context=sharedAudioContext.acquire();
    const bus=this.bus=c.createGain();bus.gain.value=0;
    const limiter=this.limiter=c.createDynamicsCompressor();bus.connect(limiter);limiter.connect(c.destination);
    this.detail=c.createBiquadFilter();this.detail.type="lowpass";this.detail.Q.value=.35;this.detail.connect(bus);
    this.space=c.createGain();this.space.connect(this.detail);
    this.applyMix();
    this.noise=c.createBuffer(1,c.sampleRate,c.sampleRate);
    const samples=this.noise.getChannelData(0);
    for(let i=0;i<samples.length;i++)samples[i]=Math.random()*2-1;
   }
   const c=this.context;
   if(c.state!=="running")await c.resume();
   if(!this.wanted||document.hidden||generation!==this.generation||this.timer!==undefined||c.state!=="running")return;
   const now=c.currentTime;
   this.bus!.gain.cancelScheduledValues(now);
   this.bus!.gain.setTargetAtTime(.25,now,.08);
   this.next=now+.04;
   this.timer=setInterval(()=>this.pump(),25);
   this.pump();
  }catch(error){console.warn("Hangar audio could not start",error);}
 }
 private pump(){
  const c=this.context;
  if(!c||c.state!=="running"||document.hidden)return;
  const now=c.currentTime;
  // Drop missed beats rather than scheduling a burst after a stalled tab.
  if(this.next<now){const missed=Math.ceil((now-this.next)/this.interval);this.step+=missed;this.next+=missed*this.interval;}
  while(this.next<now+.12){
   this.beat(this.next,this.step++);
   this.next+=this.interval;
  }
 }
 private beat(t:number,step:number){
  const s=step%16,bar=Math.floor(step/16);
  if(s%4===0)this.kick(t);
  if(s===0)this.pad(t,bar);
  if(s===0)this.clap(t,.18);
  if(s===15&&bar%2===0)this.clap(t,.10);
  // Descending A minor / B-flat major arpeggios over the A pedal.
  const notes=bar%4===3?[77,74,70,65]:[76,72,69,64];
  const hz=440*Math.pow(2,(notes[s%4]-81)/12);
  this.arp(t,hz,.085,0);
  this.arp(t+this.interval*3,hz,.023,s%2?.65:-.65);
  if(bar%4===3&&s>=12&&s<=14){
   const high=440*Math.pow(2,([84,82,81][s-12]-69)/12);
   this.sting(t,high);
  }
  if(s===4||s===12)this.percussion(t,.16,1800,.22,"bandpass");
  if(s%2===0)this.percussion(t,s%4===2?.085:.035,7800,s%4===2?.095:.045,"highpass");
  if(s===15&&bar%4===3)this.percussion(t,.05,6500,.07,"highpass");
  if(s%4!==0){
   const root=55;
   const octave=s===14&&bar%2===1?2:1;
   this.bass(t,root*octave,s%4===2?.24:.16);
  }
 }
 private voice(source:AudioScheduledSourceNode,tail:AudioNode,t:number,duration:number,level:number,attack=.004,layer:"rhythm"|"detail"|"space"="detail"){
  const c=this.context!,gain=c.createGain();
  gain.gain.setValueAtTime(.0001,t);
  gain.gain.linearRampToValueAtTime(level,t+attack);
  gain.gain.exponentialRampToValueAtTime(.0001,t+duration);
  tail.connect(gain);gain.connect(layer==="rhythm"?this.bus!:layer==="space"?this.space!:this.detail!);
  source.onended=()=>{source.disconnect();tail.disconnect();gain.disconnect();};
  source.start(t);source.stop(t+duration);
 }
 private kick(t:number){
  const o=this.context!.createOscillator();
  o.frequency.setValueAtTime(145,t);o.frequency.exponentialRampToValueAtTime(48,t+.065);
  this.voice(o,o,t,.29,.8,.002,"rhythm");
 }
 private bass(t:number,hz:number,level:number){
  const c=this.context!,o=c.createOscillator(),f=c.createBiquadFilter();
  o.type="sawtooth";o.frequency.value=hz;
  f.type="lowpass";f.Q.value=1.2;
  f.frequency.setValueAtTime(780,t);f.frequency.exponentialRampToValueAtTime(150,t+.11);
  o.connect(f);this.voice(o,f,t,.12,level,.004,"detail");
 }
 private percussion(t:number,duration:number,hz:number,level:number,type:BiquadFilterType){
  const c=this.context!,s=c.createBufferSource(),f=c.createBiquadFilter();
  s.buffer=this.noise!;f.type=type;f.frequency.value=hz;
  s.connect(f);this.voice(s,f,t,duration,level);
 }
 private clap(t:number,level:number){
  for(let i=0;i<3;i++)this.percussion(t+i*.012,i===2?.12:.025,2400,level*(i===2?1:.65),"bandpass");
 }
 private arp(t:number,hz:number,level:number,pan:number){
  const c=this.context!,o=c.createOscillator(),f=c.createBiquadFilter(),p=c.createStereoPanner();
  o.type="square";o.frequency.value=hz;
  f.type="lowpass";f.Q.value=.8;
  f.frequency.setValueAtTime(1350,t);f.frequency.exponentialRampToValueAtTime(330,t+.055);
  p.pan.value=pan;o.connect(f);f.connect(p);
  this.voice(o,p,t,.085,level,.004,pan===0?"detail":"space");
  o.addEventListener("ended",()=>f.disconnect(),{once:true});
 }
 private sting(t:number,hz:number){
  // Bounded ping-pong repeats, no persistent feedback graph.
  for(let echo=0;echo<=4;echo++){
   const start=t+echo*this.interval*3,pan=echo===0?0:echo%2?-.8:.8;
   for(let octave=0;octave<2;octave++){
    const c=this.context!,o=c.createOscillator(),p=c.createStereoPanner();
    o.type="triangle";o.frequency.value=hz*Math.pow(2,octave);p.pan.value=pan;
    o.connect(p);
    this.voice(o,p,start,.14,.09*Math.pow(.58,echo)*(octave===0?1:.65),.006,"space");
   }
  }
 }
 private pad(t:number,bar:number){
  const c=this.context!,notes=bar%4===3?[58,62,65]:[57,60,64];
  for(const [i,note] of notes.entries()){
   const o=c.createOscillator(),p=c.createStereoPanner();
   o.type="triangle";o.frequency.value=440*Math.pow(2,(note-69)/12);
   o.detune.value=(i-1)*5;p.pan.value=(i-1)*.65;o.connect(p);
   this.voice(o,p,t,this.interval*20,.065,.55,"space");
  }
 }
 private stopClock(){
  if(this.timer!==undefined){clearInterval(this.timer);this.timer=undefined;}
  if(this.context&&this.bus){
   const t=this.context.currentTime;
   this.bus.gain.cancelScheduledValues(t);this.bus.gain.setTargetAtTime(0,t,.025);
  }
 }
 stop(){
  this.wanted=false;this.generation++;this.stopClock();
  document.removeEventListener("click",this.unlock,true);
  document.removeEventListener("keydown",this.unlock,true);
  document.removeEventListener("pointerup",this.unlock,true);
  document.removeEventListener("visibilitychange",this.visibility);
  window.removeEventListener("pagehide",this.pagehide);
  const bus=this.bus,limiter=this.limiter;
  this.context=undefined;this.bus=undefined;this.limiter=undefined;this.noise=undefined;this.detail=undefined;this.space=undefined;
  // Release only this scene's output graph after its short gain fade.
  if(bus||limiter)setTimeout(()=>{bus?.disconnect();limiter?.disconnect();},150);
 }
}
