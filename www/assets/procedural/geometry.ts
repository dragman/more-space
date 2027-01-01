import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";

// Flat shaded polygon faces, with outward winding supplied by the caller.
function faces(name:string,scene:Scene,polygons:number[][][]){
 const positions:number[]=[],indices:number[]=[],normals:number[]=[],uvs:number[]=[];
 for(const face of polygons){
  const start=positions.length/3;
  for(const p of face){positions.push(...p);uvs.push(p[0]+p[2],p[1]+p[2]);}
  for(let i=1;i<face.length-1;i++)indices.push(start,start+i,start+i+1);
 }
 VertexData.ComputeNormals(positions,indices,normals);
 const data=new VertexData();data.positions=positions;data.indices=indices;data.normals=normals;data.uvs=uvs;
 const mesh=new Mesh(name,scene);data.applyToMesh(mesh);return mesh;
}

// Chamfered rectangular housing: inset top/bottom and clipped vertical corners.
export function chamferedBox(name:string,scene:Scene,w:number,h:number,d:number){
 const x=w/2,y=h/2,z=d/2,b=Math.min(w,h,d)*.16;
 const ring=(yy:number,inset:number)=>{
  const a=x-inset,c=z-inset,k=b-inset*.5;
  return [[-a+k,yy,-c],[a-k,yy,-c],[a,yy,-c+k],[a,yy,c-k],[a-k,yy,c],[-a+k,yy,c],[-a,yy,c-k],[-a,yy,-c+k]];
 };
 const rings=[ring(-y,b*.6),ring(-y+b,0),ring(y-b,0),ring(y,b*.6)];
 const polygons:number[][][]=[rings[0].slice().reverse(),rings[3]];
 for(let j=0;j<3;j++)for(let i=0;i<8;i++){const k=(i+1)%8;polygons.push([rings[j][i],rings[j][k],rings[j+1][k],rings[j+1][i]]);}
 return faces(name,scene,polygons);
}

// Open-ended tapered tube along X, with annular end faces and real inner walls.
export function hollowTube(name:string,scene:Scene,length:number,front:number,back:number,wall:number){
 const n=32,ring=(x:number,r:number)=>Array.from({length:n},(_,i)=>[x,r*Math.cos(i*2*Math.PI/n),r*Math.sin(i*2*Math.PI/n)]);
 const a=ring(-length/2,back/2),b=ring(length/2,front/2),c=ring(-length/2,back/2-wall),d=ring(length/2,front/2-wall);
 const polygons:number[][][]=[];
 for(let i=0;i<n;i++){const k=(i+1)%n;polygons.push([a[i],b[i],b[k],a[k]],[c[i],c[k],d[k],d[i]],[a[i],a[k],c[k],c[i]],[b[i],d[i],d[k],b[k]]);}
 return faces(name,scene,polygons);
}
