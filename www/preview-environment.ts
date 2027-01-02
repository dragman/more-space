import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Effect } from "@babylonjs/core/Materials/effect";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { bodyStyle, createPlanetMesh, createStarfield, createSystemStar } from "./planet-helpers";
import { EnvironmentDescriptor } from "./environment-descriptor";

// All celestial geometry is outside the tactical board. The far sky has no
// positional parallax; progressively nearer geometry moves with actual camera
// translation. Nothing here participates in hex picking or simulation.
function createSky(scene: Scene, env: EnvironmentDescriptor): void {
    Effect.ShadersStore.campaignSkyVertexShader = `
    precision highp float;
    attribute vec3 position;
    uniform mat4 worldViewProjection;
    varying vec3 direction;
    void main(){ direction=position; gl_Position=worldViewProjection*vec4(position,1.0); }`;
    Effect.ShadersStore.campaignSkyFragmentShader = `
    precision highp float;
    varying vec3 direction;
    uniform vec3 tint;
    uniform float seed;
    float hash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7))+seed)*43758.5453);}
    float noise(vec3 p){
        vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
    }
    void main(){
        vec3 d=normalize(direction);
        float band=exp(-pow(dot(d,normalize(vec3(.28,.83,-.48)))*3.2,2.0));
        float clouds=noise(d*7.0)*.55+noise(d*19.0)*.30+noise(d*48.0)*.15;
        float dust=smoothstep(.35,.77,clouds)*band;
        vec3 col=vec3(.012,.018,.032)+tint*(dust*.21+band*.018);
        gl_FragColor=vec4(col,1.0);
    }`;
    const sky = MeshBuilder.CreateSphere("distant-sky",{diameter:29000,segments:24,sideOrientation:Mesh.BACKSIDE},scene);
    const mat=new ShaderMaterial("distant-sky-material",scene,{vertex:"campaignSky",fragment:"campaignSky"},
        {attributes:["position"],uniforms:["worldViewProjection","tint","seed"]});
    mat.setVector3("tint",new Vector3(...env.skyTint)); mat.setFloat("seed",env.seed%997);
    sky.material=mat; sky.isPickable=false; sky.infiniteDistance=true; sky.applyFog=false;
}

// Periodic value noise keeps the shared texture seamless and deterministic.
function createRockMaterial(scene: Scene, seed: number, lite: boolean): StandardMaterial {
    const size=lite?128:256;
    const hash=(x:number,y:number)=> {
        let h=Math.imul(x,374761393)+Math.imul(y,668265263)+seed;
        h=Math.imul(h^(h>>>13),1274126177);
        return ((h^(h>>>16))>>>0)/4294967295;
    };
    const noise=(u:number,v:number,n:number)=>{
        const x=u*n,y=v*n,ix=Math.floor(x),iy=Math.floor(y);
        const fx=x-ix,fy=y-iy,s=fx*fx*(3-2*fx),t=fy*fy*(3-2*fy);
        const at=(a:number,b:number)=>hash((a%n+n)%n,(b%n+n)%n);
        const a=at(ix,iy)*(1-s)+at(ix+1,iy)*s;
        const b=at(ix,iy+1)*(1-s)+at(ix+1,iy+1)*s;
        return a*(1-t)+b*t;
    };
    const height=new Float32Array(size*size);
    const colour=new Uint8Array(size*size*4),normal=new Uint8Array(size*size*4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const u=x/size,v=y/size,i=y*size+x;
        const coarse=noise(u,v,5),detail=noise(u,v,17),grain=noise(u,v,53);
        height[i]=coarse*.5+detail*.35+grain*.15;
        const shade=.48+height[i]*.65;
        colour.set([Math.round(135*shade),Math.round(123*shade),Math.round(111*shade),255],i*4);
    }
    const at=(x:number,y:number)=>height[((y+size)%size)*size+(x+size)%size];
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const dx=(at(x+1,y)-at(x-1,y))*size*.045;
        const dy=(at(x,y+1)-at(x,y-1))*size*.045;
        const length=Math.hypot(dx,dy,1);
        normal.set([Math.round(127.5*(1-dx/length)),Math.round(127.5*(1-dy/length)),Math.round(127.5*(1+1/length)),255],(y*size+x)*4);
    }
    const material=new StandardMaterial("belt-rock",scene);
    material.diffuseTexture=RawTexture.CreateRGBATexture(colour,size,size,scene,true,false);
    material.bumpTexture=RawTexture.CreateRGBATexture(normal,size,size,scene,true,false);
    material.bumpTexture.gammaSpace=false;
    material.specularColor=new Color3(.025,.025,.025);
    return material;
}

function createBelt(scene: Scene, env: EnvironmentDescriptor, lite: boolean): void {
    let state=env.seed;
    const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
    const material=createRockMaterial(scene,env.seed,lite);
    // Separate random stream preserves existing belt placement and initial orientations.
    let spinState=env.seed^0x9e3779b9;
    const spinRandom=()=>{spinState=(Math.imul(spinState,1664525)+1013904223)>>>0;return spinState/4294967296;};
    // Background belt, not collision geometry. Keep every rock below the board.
    for(let variant=0;variant<3;variant++){
        const base=MeshBuilder.CreateIcoSphere("belt-"+variant,{radius:1,subdivisions:1,flat:true},scene);
        base.material=material;base.isPickable=false;base.applyFog=false;
        const count=lite?30:85, matrices=new Float32Array(count*16);
        const rocks: {scale:Vector3; position:Vector3; rotation:Quaternion; axis:Vector3; speed:number}[]=[];
        for(let i=0;i<count;i++){
            const x=(random()-.5)*2600;
            const z=(random()-.5)*2300;
            const y=-150-random()*550;
            const size=2+Math.pow(random(),3)*22;
            const scale=new Vector3(size*(.6+random()),size*(.5+random()),size*(.6+random()));
            const rotation=Quaternion.RotationYawPitchRoll(random()*6.28,random()*6.28,random()*6.28);
            const position=new Vector3(x,y,z);
            const azimuth=spinRandom()*Math.PI*2, vertical=spinRandom()*2-1;
            const radial=Math.sqrt(1-vertical*vertical);
            const axis=new Vector3(radial*Math.cos(azimuth),vertical,radial*Math.sin(azimuth));
            rocks.push({scale,position,rotation,axis,speed:.025+spinRandom()*.065});
            Matrix.Compose(scale,rotation,position).copyToArray(matrices,16*i);
        }
        base.thinInstanceSetBuffer("matrix",matrices,16,false);
        base.thinInstanceRefreshBoundingInfo(true);
        // Keep the original instance bounds conservative as irregular rocks tumble.
        base.alwaysSelectAsActiveMesh=true;
        const matrix=Matrix.Identity(),spin=Quaternion.Identity(),orientation=Quaternion.Identity();
        let elapsed=0;
        const observer=scene.onBeforeRenderObservable.add(()=>{
            elapsed+=Math.min(scene.getEngine().getDeltaTime(),100)/1000;
            for(let i=0;i<count;i++){
                const rock=rocks[i];
                Quaternion.RotationAxisToRef(rock.axis,(elapsed*rock.speed)%(Math.PI*2),spin);
                rock.rotation.multiplyToRef(spin,orientation);
                Matrix.ComposeToRef(rock.scale,orientation,rock.position,matrix);
                matrix.copyToArray(matrices,i*16);
            }
            base.thinInstanceBufferUpdated("matrix");
        });
        base.onDisposeObservable.add(()=>scene.onBeforeRenderObservable.remove(observer));
    }
}

// Bake periodic cloud density once; the render shader only samples the map.
function createCloudTexture(scene: Scene, seed: number, lite: boolean): RawTexture {
    const width=lite?1024:2048,height=width/2;
    const hash=(x:number,y:number,salt:number)=>{
        let h=Math.imul(x,374761393)+Math.imul(y,668265263)+seed+salt;
        h=Math.imul(h^(h>>>13),1274126177);
        return ((h^(h>>>16))>>>0)/4294967295;
    };
    // Precompute small noise lattices rather than hashing for every texel.
    const lattice=(nx:number,ny:number,salt:number)=>{
        const values=new Float32Array(nx*(ny+1));
        for(let y=0;y<=ny;y++)for(let x=0;x<nx;x++)
            values[y*nx+x]=hash(y===0||y===ny?0:x,y,salt);
        return (u:number,v:number)=>{
            const x=(u-Math.floor(u))*nx,y=Math.max(0,Math.min(1,v))*ny;
            const ix=Math.floor(x),iy=Math.min(ny-1,Math.floor(y));
            const fx=x-ix,fy=y-iy,s=fx*fx*(3-2*fx),t=fy*fy*(3-2*fy);
            const next=(ix+1)%nx;
            const a=values[iy*nx+ix]*(1-s)+values[iy*nx+next]*s;
            const b=values[(iy+1)*nx+ix]*(1-s)+values[(iy+1)*nx+next]*s;
            return a*(1-t)+b*t;
        };
    };
    const warp=lattice(12,10,7919);
    const layers=Array.from({length:6},(_,i)=>lattice(12*2**i,10*2**i,104729*i));
    const weights=[.34,.24,.17,.12,.08,.05];
    const data=new Uint8Array(width*height);
    for(let y=0;y<height;y++){
        const v=(y+.5)/height,polar=Math.sin(Math.PI*v);
        for(let x=0;x<width;x++){
            const u=(x+.5)/width;
            const a=u+(warp(u,v)-.5)*.16*polar;
            const b=v+(warp(u+.37,v)-.5)*.10*polar;
            let density=0;
            for(let i=0;i<layers.length;i++)density+=layers[i](a,b)*weights[i];
            const cloud=Math.max(0,Math.min(1,(density-.43)/.24));
            data[y*width+x]=Math.round(255*cloud*cloud*(3-2*cloud));
        }
    }
    const texture=RawTexture.CreateRTexture(data,width,height,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
    texture.gammaSpace=false;
    texture.wrapU=Texture.WRAP_ADDRESSMODE;
    texture.wrapV=Texture.CLAMP_ADDRESSMODE;
    return texture;
}

// A separate transparent shell leaves the existing surface shader untouched.
function createAtmosphere(scene: Scene, body: ReturnType<typeof createPlanetMesh>, radius: number, lightDir: Vector3, clouds: RawTexture, lite: boolean): void {
    Effect.ShadersStore.planetCloudVertexShader=`
    precision highp float;
    attribute vec3 position;
    uniform mat4 world;
    uniform mat4 worldViewProjection;
    varying vec3 localDirection;
    varying vec3 worldNormal;
    void main(){
        localDirection=normalize(position);
        worldNormal=normalize(mat3(world)*localDirection);
        gl_Position=worldViewProjection*vec4(position,1.0);
    }`;
    Effect.ShadersStore.planetCloudFragmentShader=`
    precision highp float;
    varying vec3 localDirection;
    varying vec3 worldNormal;
    uniform vec3 lightDir;
    uniform sampler2D cloudMap;
    uniform float cloudTime;
    void main(){
        vec3 d=normalize(localDirection);
        float v=acos(clamp(d.y,-1.0,1.0))/3.14159265;
        float u=atan(d.z,d.x)/6.2831853+.5;
        float drift=cloudTime*.0015*(1.0-d.y*d.y);
        float cloud=texture2D(cloudMap,vec2(u+drift,v)).r;
        float day=smoothstep(-.12,.65,dot(normalize(worldNormal),lightDir));
        gl_FragColor=vec4(mix(vec3(.09,.12,.19),vec3(.86,.91,1.0),day),cloud*.58);
    }`;
    const shell=MeshBuilder.CreateSphere("planet-clouds",{diameter:radius*2.024,segments:lite?24:48},scene);
    shell.parent=body.root;
    shell.rotation.z=body.mesh.rotation.z;
    shell.isPickable=false;
    shell.applyFog=false;
    const material=new ShaderMaterial("planet-cloud-material",scene,{vertex:"planetCloud",fragment:"planetCloud"},
        {attributes:["position"],uniforms:["world","worldViewProjection","lightDir","cloudTime"],samplers:["cloudMap"],needAlphaBlending:true});
    material.disableDepthWrite=true;
    material.setVector3("lightDir",lightDir);
    material.setTexture("cloudMap",clouds);
    material.setFloat("cloudTime",0);
    shell.material=material;
    let elapsed=0;
    const observer=scene.onBeforeRenderObservable.add(()=>{
        const dt=Math.min(scene.getEngine().getDeltaTime(),100);
        elapsed+=dt/1000;
        material.setFloat("cloudTime",elapsed);
        shell.rotation.y=(shell.rotation.y+dt*.000035)%(Math.PI*2);
    });
    shell.onDisposeObservable.add(()=>scene.onBeforeRenderObservable.remove(observer));
}

export function createPreviewEnvironment(scene: Scene, env: EnvironmentDescriptor, lite = false): void {
    createSky(scene,env);
    createStarfield(scene,{baseName:"far-stars",radius:12500,count:lite?3000:12500,
        scaleRange:[3.0,14],tintVariance:true,seed:env.seed});
    createStarfield(scene,{baseName:"near-stars",radius:7200,count:lite?750:2600,
        scaleRange:[3,12],tintVariance:true,seed:env.seed^0x8945});
    const starPosition=new Vector3(...env.star.position);
    const starColor=new Color3(...env.star.color);
    createSystemStar(scene,{color:starColor,intensity:1.3,size:env.star.radius*2,position:starPosition,name:env.star.name});
    const key=new DirectionalLight("system-key",starPosition.negate().normalize(),scene);
    // The visible star is the single dominant directional light for the tactical scene.
    key.diffuse=starColor; key.intensity=1.6;
    let clouds: RawTexture | undefined;
    for(const p of env.bodies){
        const orb={name:p.name,kind:p.kind};
        const style={...bodyStyle(orb,700),radius:p.radius,baseColor:p.baseColor,highlightColor:p.highlightColor,ring:null};
        const body=createPlanetMesh(orb,style,scene);
        body.root.position.set(...p.position);
        body.mesh.rotation.z=.18;body.mesh.isPickable=false;body.mesh.applyFog=false;
        const material=body.mesh.material as ShaderMaterial;
        material.setFloat("u_realistic",1);
        material.setFloat("u_rimStrength",p.rim);
        const lightDir=starPosition.subtract(body.root.position).normalize();
        material.setVector3("u_lightDir",lightDir);
        if(p.kind==="Planetoid"){
            clouds??=createCloudTexture(scene,env.seed,lite);
            createAtmosphere(scene,body,p.radius,lightDir,clouds,lite);
        }
    }
    if(env.belt)createBelt(scene,env,lite);
}
