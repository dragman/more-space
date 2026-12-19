import type { HexHeading } from "./bindings/HexHeading";

// Babylon's ship nose is +Z. Canonical north_east is axial (0, +1),
// and a clockwise step is +60° about the Y axis.
const HEADING_YAW: Record<HexHeading, number> = {
    north_east: Math.PI/6,
    east: Math.PI/2,
    south_east: 5*Math.PI/6,
    south_west: -5*Math.PI/6,
    west: -Math.PI/2,
    north_west: -Math.PI/6,
};

export function headingYaw(heading: HexHeading): number {
    const yaw = HEADING_YAW[heading];
    if (yaw === undefined) throw new Error("Invalid canonical heading: " + heading);
    return yaw;
}

// Assets are centred and +Z-forward (verified against their GLB accessors).
// Keep the scout unchanged; fit extended hulls inside the longitudinal row.
export function footprintModelScale(cellCount:number,hexSize:number):{x:number;y:number;z:number}{
    if(cellCount<=1)return {x:1,y:1,z:1};
    const length=cellCount*Math.sqrt(3)*hexSize*.90;
    const width=hexSize*1.5;
    const x=width/2.08, z=length/3.78;
    return {x,y:Math.min(x,z),z};
}
