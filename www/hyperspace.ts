import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";

export const hyperspaceNoise=`
                float hash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
                float noise(vec3 p){
                    vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
                    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                                   mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                                   mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
                }
`;

// Shared visual tunnel; scene owns its resources.
export function createHyperspace(scene:Scene,animate:boolean){
        const hyperspace=MeshBuilder.CreateSphere("hyperspace",{diameter:240,segments:32},scene);
        hyperspace.isPickable=false;
        const warp=new ShaderMaterial("warp",scene,{
            vertexSource:`
                precision highp float;
                attribute vec3 position;
                uniform mat4 worldViewProjection;
                varying vec3 direction;
                void main(){direction=position;gl_Position=worldViewProjection*vec4(position,1.0);}
            `,
            fragmentSource:`
                precision highp float;
                varying vec3 direction;
                uniform float time;
                ${hyperspaceNoise}
                void main(){
                    vec3 d=normalize(direction);
                    // Sample a cylindrical tunnel aligned with the fleet's -Z travel axis.
                    float radial=max(length(d.xy),0.015);
                    vec2 around=d.xy/radial;
                    float axial=d.z/radial;
                    // Dense circumferential noise, stretched heavily along the tunnel.
                    vec3 p=vec3(around*95.0,axial*0.22+time*1.8);
                    float a=noise(p);
                    float b=noise(vec3(around*190.0,axial*0.38+time*3.1));
                    float streak=(pow(a,10.0)*3.4+pow(b,15.0)*4.5)*smoothstep(0.015,0.09,radial);
                    float haze=noise(vec3(around*5.0,axial*0.08+time*.25));
                    vec3 colour=vec3(.012,.018,.065)+haze*vec3(.035,.065,.17);
                    colour+=streak*vec3(.38,.75,1.0);
                    gl_FragColor=vec4(colour,1.0);
                }
            `
        },{attributes:["position"],uniforms:["worldViewProjection","time"]});
        warp.backFaceCulling=false;warp.disableDepthWrite=true;
        hyperspace.material=warp;hyperspace.infiniteDistance=true;hyperspace.renderingGroupId=0;
        let warpTime=0;
        warp.setFloat("time",0);
        scene.onBeforeRenderObservable.add(()=>{
            if(animate)warpTime+=Math.min(scene.getEngine().getDeltaTime(),50)/1000;
            warp.setFloat("time",warpTime);
        });
}
