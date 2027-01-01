import { Engine } from "@babylonjs/core/Engines/engine";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { travelDistance } from "./spatial";
import { sectorGeometry, type SectorVertex, type WeaponSector } from "./weapon-envelope-data";

// Preserve the canonical damage mesh; the shader only changes its presentation.
export function weaponEnvelopeMesh(scene:Scene,sectors:readonly WeaponSector[],world:(point:SectorVertex)=>Vector3):Mesh|undefined{
    const positions:number[]=[],colors:number[]=[],indices:number[]=[],uvs:number[]=[],uvs2:number[]=[],uvs3:number[]=[];
    for(const sector of sectors){
        const {vertices,indices:triangles}=sectorGeometry([sector]);
        const base=positions.length/3;
        const origin=world(vertices[0]);
        const range=sector.damageProfile[sector.damageProfile.length-1][0];
        for(const vertex of vertices){
            const p=world(vertex);positions.push(p.x,p.y,p.z);
            colors.push(1,vertex.selected ? .88 : .64,vertex.selected ? .48 : .24,Math.min(.65,vertex.damage*.055));
            uvs.push(p.x-origin.x,p.z-origin.z);
            uvs2.push(Math.sin(sector.yaw),Math.cos(sector.yaw));
            uvs3.push(Math.cos(sector.halfArc),travelDistance(sector.origin,vertex)/Math.max(range,.001));
        }
        for(const index of triangles)indices.push(base+index);
    }
    if(!indices.length)return;
    const mesh=new Mesh("weapon-envelope-surface",scene),data=new VertexData();
    data.positions=positions;data.indices=indices;data.colors=colors;
    data.uvs=uvs;data.uvs2=uvs2;data.uvs3=uvs3;data.applyToMesh(mesh);
    mesh.isPickable=false;mesh.hasVertexAlpha=true;mesh.applyFog=false;
    const material=new ShaderMaterial("weapon-envelope-sector",scene,{
        vertexSource:`
            precision highp float;
            attribute vec3 position;
            attribute vec4 color;
            attribute vec2 uv;
            attribute vec2 uv2;
            attribute vec2 uv3;
            uniform mat4 worldViewProjection;
            varying vec4 vColor;
            varying vec2 vOffset;
            varying vec2 vAxis;
            varying vec2 vSector;
            void main(){
                vColor=color;vOffset=uv;vAxis=uv2;vSector=uv3;
                gl_Position=worldViewProjection*vec4(position,1.0);
            }
        `,
        fragmentSource:`
            precision highp float;
            varying vec4 vColor;
            varying vec2 vOffset;
            varying vec2 vAxis;
            varying vec2 vSector;
            uniform float scanTime;
            void main(){
                float radius=clamp(vSector.y,0.0,1.0);
                float alignment=dot(vOffset,vAxis)/max(length(vOffset),0.0001);
                float angular=clamp((alignment-vSector.x)/max(1.0-vSector.x,0.0001),0.0,1.0);
                angular=mix(1.0,angular,smoothstep(0.0,0.04,radius));
                float beam=mix(0.22,1.0,smoothstep(0.0,0.75,angular));
                float attenuation=mix(1.0,0.28,radius);
                float scan=0.88+0.12*cos(radius*42.0-scanTime*4.0);
                float rim=smoothstep(0.975,0.995,radius)*0.055;
                float alpha=vColor.a*beam*attenuation*scan+rim;
                vec3 rgb=mix(vColor.rgb,vec3(1.0,0.96,0.83),0.35*(1.0-radius)*angular);
                gl_FragColor=vec4(rgb,alpha);
            }
        `
    },{attributes:["position","color","uv","uv2","uv3"],uniforms:["worldViewProjection","scanTime"],needAlphaBlending:true});
    material.setFloat("scanTime",0);
    material.backFaceCulling=false;material.disableDepthWrite=true;
    material.alphaMode=Engine.ALPHA_ADD;
    mesh.material=material;
    return mesh;
}
