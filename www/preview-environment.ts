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

function createBelt(scene: Scene, env: EnvironmentDescriptor, lite: boolean): void {
    let state=env.seed;
    const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
    const material=new StandardMaterial("belt-rock",scene);
    material.diffuseColor=new Color3(.32,.29,.26);
    material.specularColor=new Color3(.025,.025,.025);
    // Background belt, not collision geometry. Keep every rock below the board.
    for(let variant=0;variant<3;variant++){
        const base=MeshBuilder.CreateIcoSphere("belt-"+variant,{radius:1,subdivisions:1,flat:true},scene);
        base.material=material;base.isPickable=false;base.applyFog=false;
        const count=lite?30:85, matrices=new Float32Array(count*16);
        for(let i=0;i<count;i++){
            const x=(random()-.5)*2600;
            const z=(random()-.5)*2300;
            const y=-150-random()*550;
            const size=2+Math.pow(random(),3)*22;
            const scale=new Vector3(size*(.6+random()),size*(.5+random()),size*(.6+random()));
            const rotation=Quaternion.RotationYawPitchRoll(random()*6.28,random()*6.28,random()*6.28);
            Matrix.Compose(scale,rotation,new Vector3(x,y,z)).copyToArray(matrices,16*i);
        }
        base.thinInstanceSetBuffer("matrix",matrices,16);
        base.thinInstanceRefreshBoundingInfo(true);
    }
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
    for(const p of env.bodies){
        const orb={name:p.name,kind:p.kind};
        const style={...bodyStyle(orb,700),radius:p.radius,baseColor:p.baseColor,highlightColor:p.highlightColor,ring:null};
        const body=createPlanetMesh(orb,style,scene);
        body.root.position.set(...p.position);
        body.mesh.rotation.z=.18;body.mesh.isPickable=false;body.mesh.applyFog=false;
        const material=body.mesh.material as ShaderMaterial;
        material.setFloat("u_realistic",1);
        material.setFloat("u_rimStrength",p.rim);
        material.setVector3("u_lightDir",starPosition.subtract(body.root.position).normalize());
    }
    if(env.belt)createBelt(scene,env,lite);
}
