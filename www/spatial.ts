// Reference spacing is the original adjacent-cell centre distance.
// Mirror the integer scale in src/hex.rs; keep balance and wire values unchanged.
export const TICKS_PER_REFERENCE = 60;
export const CELL_STEP_TICKS = TICKS_PER_REFERENCE;
// A physical hull world unit is the original hex circumradius in scene units.
export const WORLD_UNIT_TO_SCENE = 2.3;
export const REFERENCE_HEX_SIZE = WORLD_UNIT_TO_SCENE;
export const HEX_SIZE = WORLD_UNIT_TO_SCENE * (CELL_STEP_TICKS / TICKS_PER_REFERENCE);
type Axial = {q:number;r:number};
export function cellDistance(a:Axial,b:Axial):number {
    return Math.max(Math.abs(a.q-b.q),Math.abs(a.r-b.r),Math.abs(a.q+a.r-b.q-b.r));
}
export function travelDistance(a:Axial,b:Axial):number {
    return cellDistance(a,b)*CELL_STEP_TICKS/TICKS_PER_REFERENCE;
}
export function movementSteps(budget:number):number {
    return Math.floor(budget*TICKS_PER_REFERENCE/CELL_STEP_TICKS);
}
export function withinSensorRange(a:Axial,b:Axial,radius:number):boolean {
    const q=a.q-b.q,r=a.r-b.r;
    const cells=radius*TICKS_PER_REFERENCE/CELL_STEP_TICKS;
    return q*q+q*r+r*r<=cells*cells;
}
export function referenceToWorld(distance:number):number {
    return distance*REFERENCE_HEX_SIZE*Math.sqrt(3);
}
export function axialToWorld(p:Axial):{x:number;z:number} {
    return {x:HEX_SIZE*Math.sqrt(3)*(p.q+p.r/2),z:HEX_SIZE*1.5*p.r};
}
export function worldToAxial(p:{x:number;z:number}):Axial {
    return {q:(Math.sqrt(3)/3*p.x-p.z/3)/HEX_SIZE,r:(2/3*p.z)/HEX_SIZE};
}
// Rendered hull centre from the canonical axis reference cell.
// The offset is physical reference spacing, not a count of current cells.
export function hullCentre(anchor:Axial,length:number,yaw:number):Axial {
    const distance=referenceToWorld(Math.max(0,length-1)/2);
    if(distance===0)return {q:anchor.q,r:anchor.r};
    // Opposite headings share the same physical centre. The positive-X
    // direction picks one of the three undirected hex axes.
    const sign=Math.sin(yaw)<0?-1:1;
    const offset=worldToAxial({x:sign*Math.sin(yaw)*distance,z:sign*Math.cos(yaw)*distance});
    return {q:anchor.q+offset.q,r:anchor.r+offset.r};
}
export function roundAxial({q,r}:Axial):Axial {
    const s=-q-r;
    let a=Math.round(q),b=Math.round(r),c=Math.round(s);
    const dq=Math.abs(a-q),dr=Math.abs(b-r),ds=Math.abs(c-s);
    if(dq>dr&&dq>ds)a=-b-c;
    else if(dr>ds)b=-a-c;
    return {q:a,r:b};
}
