type Peak={x:number;z:number;height:number;confidence:number;phase:number};
type Contribution={peak:number;weight:number};
export type MassSurface={positions:Float32Array;indices:number[];colors:number[];peaks:Peak[];vertices:Contribution[][];heights:Float32Array};
export function buildMassSurface(peaks:Peak[],size:number):MassSurface{
    const step=size/5,radius=size*1.6;
    const samples=new Map<string,{x:number;z:number;contributions:Contribution[]}>();
    const key=(x:number,z:number)=>x+","+z;
    // Sparse lattice: visit only the neighbourhood of each observation.
    peaks.forEach((p,peak)=>{
        for(let x=Math.floor((p.x-radius)/step);x<=Math.ceil((p.x+radius)/step);x++){
            for(let z=Math.floor((p.z-radius)/step);z<=Math.ceil((p.z+radius)/step);z++){
                const t=((x*step-p.x)**2+(z*step-p.z)**2)/radius**2;
                if(t>=1)continue;
                const k=key(x,z),sample=samples.get(k)??{x,z,contributions:[]};
                sample.contributions.push({peak,weight:(1-t)**3});samples.set(k,sample);
            }
        }
    });
    const tiles=new Map<string,[number,number]>();
    for(const {x,z} of samples.values())for(const dx of [-1,0])for(const dz of [-1,0]){
        tiles.set(key(x+dx,z+dz),[x+dx,z+dz]);
    }
    const positions:number[]=[],colors:number[]=[],indices:number[]=[],vertices:Contribution[][]=[];
    const ids=new Map<string,number>();
    const vertex=(x:number,z:number)=>{
        const k=key(x,z),existing=ids.get(k);if(existing!==undefined)return existing;
        const contributions=samples.get(k)?.contributions??[];
        const id=vertices.length;ids.set(k,id);vertices.push(contributions);
        positions.push(x*step,.18+contributions.reduce((h,c)=>h+peaks[c.peak].height*c.weight,0),z*step);
        colors.push(1,1,1,Math.min(.85,contributions.reduce((a,c)=>a+.85*peaks[c.peak].confidence*c.weight,0)));
        return id;
    };
    for(const [x,z] of tiles.values()){
        const a=vertex(x,z),b=vertex(x+1,z),c=vertex(x,z+1),d=vertex(x+1,z+1);
        indices.push(a,c,b,b,c,d);
    }
    return {positions:new Float32Array(positions),indices,colors,peaks,vertices,heights:new Float32Array(peaks.length)};
}
export function animateMassSurface(surface:MassSurface,now:number){
    surface.peaks.forEach((p,i)=>{surface.heights[i]=p.height*(1+.45*(1-p.confidence)*Math.sin(now*.002+p.phase));});
    surface.vertices.forEach((contributions,i)=>{
        let height=.18;
        for(const c of contributions)height+=surface.heights[c.peak]*c.weight;
        surface.positions[i*3+1]=height;
    });
}
