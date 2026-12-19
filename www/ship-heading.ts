import type { HexHeading } from "./bindings/HexHeading";
import type { HullDimensions } from "./bindings/HullDimensions";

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
// Fit their horizontal bounds to the canonical physical hull envelope.
export function hullModelScale(archetype:string, dimensions:HullDimensions, worldUnitToScene:number):{x:number;y:number;z:number}{
    const [assetLength,assetWidth]=archetype==="scout"?[1.48,.89]:[3.78,2.08];
    const x=dimensions.width*worldUnitToScene/assetWidth;
    const z=dimensions.length*worldUnitToScene/assetLength;
    return {x,y:Math.min(x,z),z};
}
