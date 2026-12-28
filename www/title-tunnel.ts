import { Mesh, Scene, ShaderMaterial, Vector3, VertexData } from "@babylonjs/core";
import { hyperspaceNoise } from "./hyperspace";

// Smooth deterministic centreline; the first section points along +Z.
export function tunnelCentre(z:number):Vector3{
    return new Vector3(7*(1-Math.cos(z*.075)),4*(1-Math.cos(z*.11)),z);
}

export function createTitleTunnel(scene:Scene,animate:boolean){
    const radius=5,segments=240,sides=64;
    const positions:number[]=[],uvs:number[]=[],indices:number[]=[];
    let previous=tunnelCentre(-12),normal=Vector3.Right(),distance=0;
    for(let i=0;i<=segments;i++){
        const z=-12+i*.5,centre=tunnelCentre(z);
        const tangent=tunnelCentre(z+.01).subtract(tunnelCentre(z-.01)).normalize();
        // Project the previous frame onto the new normal plane.
        normal=normal.subtract(tangent.scale(Vector3.Dot(normal,tangent))).normalize();
        const binormal=Vector3.Cross(tangent,normal).normalize();
        distance+=Vector3.Distance(previous,centre);previous=centre;
        for(let j=0;j<=sides;j++){
            const angle=j/sides*Math.PI*2;
            const point=centre.add(normal.scale(radius*Math.cos(angle))).add(binormal.scale(radius*Math.sin(angle)));
            positions.push(point.x,point.y,point.z);uvs.push(j/sides,distance);
            if(i<segments&&j<sides){
                const a=i*(sides+1)+j,b=a+sides+1;
                indices.push(a,b,a+1,a+1,b,b+1);
            }
        }
    }
    const mesh=new Mesh("title-tunnel",scene),data=new VertexData();
    data.positions=positions;data.uvs=uvs;data.indices=indices;data.applyToMesh(mesh);
    mesh.isPickable=false;
    const material=new ShaderMaterial("title-tunnel",scene,{
        vertexSource:`
            precision highp float;
            attribute vec3 position;attribute vec2 uv;
            uniform mat4 worldViewProjection;
            varying vec2 vUV;
            void main(){vUV=uv;gl_Position=worldViewProjection*vec4(position,1.0);}
        `,
        fragmentSource:`
            precision highp float;
            varying vec2 vUV;
            uniform float time;
            ${hyperspaceNoise}
            void main(){
                float angle=vUV.x*6.283185307;
                vec2 around=vec2(cos(angle),sin(angle));
                float axial=vUV.y/5.0;
                float a=noise(vec3(around*95.0,axial*.22+time*1.8));
                float b=noise(vec3(around*190.0,axial*.38+time*3.1));
                float streak=pow(a,10.0)*3.4+pow(b,15.0)*4.5;
                float haze=noise(vec3(around*5.0,axial*.08+time*.25));
                vec3 colour=vec3(.012,.018,.065)+haze*vec3(.035,.065,.17)+streak*vec3(.38,.75,1.0);
                gl_FragColor=vec4(colour,1.0);
            }
        `
    },{attributes:["position","uv"],uniforms:["worldViewProjection","time"]});
    material.backFaceCulling=false;mesh.material=material;
    let time=0;material.setFloat("time",0);
    scene.onBeforeRenderObservable.add(()=>{
        if(animate)time+=Math.min(scene.getEngine().getDeltaTime(),50)/1000;
        material.setFloat("time",time);
    });
}
