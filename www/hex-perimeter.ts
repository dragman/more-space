import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { MovementCell } from "./movement-trails";

// Full-size hex rings share edges. Deduplicate cells before cancelling edges.
export function hexPerimeter(cells:readonly MovementCell[],ring:(cell:MovementCell)=>Vector3[]){
 const edges=new Map<string,Vector3[]>();
 const key=(v:Vector3)=>Math.round(v.x*10000)+","+Math.round(v.z*10000);
 for(const cell of new Map(cells.map(c=>[c.id,c])).values()){
  const points=ring(cell);
  for(let i=0;i<6;i++){
   const from=points[i],to=points[i+1],id=[key(from),key(to)].sort().join("|");
   if(edges.has(id))edges.delete(id);else edges.set(id,[from,to]);
  }
 }
 return [...edges.values()];
}
