import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Engine } from "@babylonjs/core/Engines/engine";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { sectorGeometry, type SectorVertex, type WeaponSector } from "./weapon-envelope-data";

// Additive blending makes overlapping expected damage brighter without
// contouring a sampled red grid.
export function weaponEnvelopeMesh(scene:Scene,sectors:readonly WeaponSector[],world:(point:SectorVertex)=>Vector3):Mesh|undefined{
    const {vertices,indices}=sectorGeometry(sectors);
    if(!indices.length)return;
    const positions:number[]=[],colors:number[]=[];
    for(const vertex of vertices){
        const p=world(vertex);positions.push(p.x,p.y,p.z);
        colors.push(1,vertex.selected ? .88 : .64,vertex.selected ? .48 : .24,Math.min(.65,vertex.damage*.055));
    }
    const mesh=new Mesh("weapon-envelope-surface",scene),data=new VertexData();
    data.positions=positions;data.indices=indices;data.colors=colors;data.applyToMesh(mesh);
    mesh.isPickable=false;mesh.hasVertexAlpha=true;mesh.applyFog=false;
    const material=new StandardMaterial("weapon-envelope-sector",scene);
    material.disableLighting=true;material.emissiveColor=Color3.White();
    material.backFaceCulling=false;material.disableDepthWrite=true;material.alpha=.999;
    material.alphaMode=Engine.ALPHA_ADD;
    mesh.material=material;
    return mesh;
}
