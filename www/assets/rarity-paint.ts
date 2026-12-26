import { Color3, PBRMaterial } from "@babylonjs/core";

export function rareEquipmentColor(base: Color3): Color3 {
    return Color3.Lerp(base, new Color3(.48,.32,.72), .25);
}

export function rareEquipmentPaint(original: PBRMaterial): PBRMaterial {
    const paint = original.clone(original.name + "-rare-equipment");
    paint.albedoColor = rareEquipmentColor(original.albedoColor);
    return paint;
}
