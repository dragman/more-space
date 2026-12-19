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

// Visual-only tuning, independent of collision dimensions and grid resolution.
export const MODEL_SCALE = { scout: 1.5, dreadnaught: 1.2 } as const;
export function modelScale(archetype: string): number {
    return archetype === "scout" ? MODEL_SCALE.scout : MODEL_SCALE.dreadnaught;
}
