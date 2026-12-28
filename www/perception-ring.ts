// Geometry and animation of the authorised sensor display. Distances here
// describe the existing visual envelope, never a new detection rule.
export type RingPoint={x:number;z:number};
type Sensor=RingPoint&{radius:number};
type MassSignal=RingPoint&{magnitude:number;confidence:number};
type EnergySignal=RingPoint&{intensity:number;confidence:number;retention:number};
export type RingProfile={radii:Float32Array;mass:Float32Array;massBands:{weights:Float32Array;uncertainty:number;phase:number}[];energy:Float32Array};

function angularWeight(angle:number,bearing:number,width:number){
    const delta=Math.atan2(Math.sin(angle-bearing),Math.cos(angle-bearing));
    const t=Math.abs(delta)/width;
    return t>=1?0:(1-t*t)**2;
}

export function buildRingProfile(sensors:readonly Sensor[],mass:readonly MassSignal[],energy:readonly EnergySignal[],samples=384):RingProfile{
    const radii=new Float32Array(samples),massWeights=new Float32Array(samples);
    const angles=Array.from({length:samples},(_,i)=>i*2*Math.PI/samples);
    for(const [i,angle] of angles.entries()){
        const x=Math.cos(angle),z=Math.sin(angle);
        radii[i]=Math.max(0,...sensors.map(sensor=>{
            const along=sensor.x*x+sensor.z*z,cross=sensor.x*z-sensor.z*x;
            return Math.abs(cross)<=sensor.radius?along+Math.sqrt(sensor.radius**2-cross**2):0;
        }));
    }
    const massBands:RingProfile['massBands']=[];
    for(const signal of mass){
        if(Math.hypot(signal.x,signal.z)<1e-6)continue;
        const bearing=Math.atan2(signal.z,signal.x);
        const strength=Math.min(1,Math.log1p(signal.magnitude/18)*signal.confidence);
        const weights=Float32Array.from(angles,angle=>strength*angularWeight(angle,bearing,Math.PI/8));
        massBands.push({weights,uncertainty:Math.max(0,1-signal.confidence),phase:bearing*3});
        for(let i=0;i<samples;i++)massWeights[i]=Math.min(1,massWeights[i]+weights[i]);
    }
    const energyWeights=new Float32Array(samples);
    for(const signal of energy){
        if(Math.hypot(signal.x,signal.z)<1e-6)continue;
        const bearing=Math.atan2(signal.z,signal.x);
        const strength=Math.min(1,Math.log1p(signal.intensity)*.35*signal.confidence);
        const width=signal.retention>0?Math.PI/7:Math.PI/22;
        for(let i=0;i<samples;i++)energyWeights[i]=Math.min(1,energyWeights[i]+strength*angularWeight(angles[i],bearing,width));
    }
    return {radii,mass:massWeights,massBands,energy:energyWeights};
}

// A single ribbon, centred at the true sensor radius. Signals change its
// vertical height, thickness and colour, not the apparent detection radius.
export function writeRingFrame(profile:RingProfile,center:RingPoint&{y:number},size:number,now:number,reducedMotion:boolean,positions:Float32Array,colors:Float32Array){
    const n=profile.radii.length;
    const curtainOffset=(n+1)*2;
    const oscillations=profile.massBands.map(b=>reducedMotion?0:.45*b.uncertainty*Math.sin(now*.002+b.phase));
    const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
    for(let i=0;i<=n;i++){
        const index=i%n,angle=index*2*Math.PI/n;
        const mass=profile.mass[index];
        const energy=profile.energy[index];
        let massHeight=mass;
        for(let j=0;j<oscillations.length;j++)massHeight+=profile.massBands[j].weights[index]*oscillations[j];
        const height=size*(Math.max(0,Math.min(1,massHeight))*1.1+energy*1.8),halfWidth=size*(.025+mass*.055+energy*.085);
        // Lift weak signals perceptually without changing their geometric strength.
        const massLight=Math.sqrt(mass),energyLight=Math.sqrt(energy);
        const red=mix(mix(.45,.48,massLight),1,energyLight),green=mix(mix(.45,.87,massLight),.69,energyLight),blue=mix(mix(.45,1,massLight),.24,energyLight);
        const signalLight=Math.sqrt(Math.min(1,mass+energy));
        for(let edge=0;edge<2;edge++){
            const vertex=i*2+edge,radius=Math.max(0,profile.radii[index]+(edge?halfWidth:-halfWidth));
            positions[vertex*3]=center.x+Math.cos(angle)*radius;
            positions[vertex*3+1]=center.y+height;
            positions[vertex*3+2]=center.z+Math.sin(angle)*radius;
            colors[vertex*4]=red;colors[vertex*4+1]=green;colors[vertex*4+2]=blue;
            colors[vertex*4+3]=Math.min(1,.32+.68*signalLight);
        }
        if(positions.length>curtainOffset*3){
            for(let edge=0;edge<2;edge++){
                const vertex=curtainOffset+i*2+edge;
                positions[vertex*3]=center.x+Math.cos(angle)*profile.radii[index];
                positions[vertex*3+1]=center.y+(edge?height:0);
                positions[vertex*3+2]=center.z+Math.sin(angle)*profile.radii[index];
                colors[vertex*4]=red;colors[vertex*4+1]=green;colors[vertex*4+2]=blue;
                colors[vertex*4+3]=edge?Math.min(.65,.65*signalLight):0;
            }
        }
    }
    return (!reducedMotion&&profile.massBands.some(b=>b.uncertainty>0&&b.weights.some(w=>w>0)));
}
