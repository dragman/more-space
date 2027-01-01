import { equipment_catalogue } from "../../pkg/more_space.js";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";

export function rareEquipmentColor(base: Color3): Color3 {
    return Color3.Lerp(base, new Color3(.48,.32,.72), .25);
}

export function rareEquipmentPaint(original: PBRMaterial): PBRMaterial {
    const paint = original.clone(original.name + "-rare-equipment");
    paint.albedoColor = rareEquipmentColor(original.albedoColor);
    return paint;
}

export type Rarity = "common" | "epic";
export const rarityPresentation = {
    common: { label: "Common", tint: false },
    epic: { label: "Epic", tint: true },
} satisfies Record<Rarity, {label:string;tint:boolean}>;
let catalogue: Map<string,Rarity> | undefined;
export function equipmentRarity(kind:string): Rarity {
    catalogue ??= new Map<string,Rarity>((JSON.parse(equipment_catalogue()).modules as {kind:string;rarity:Rarity}[]).map(m=>[m.kind,m.rarity]));
    const rarity=catalogue.get(kind);
    if(!rarity || !Object.prototype.hasOwnProperty.call(rarityPresentation,rarity)) throw new Error("Missing equipment rarity: "+kind);
    return rarity;
}
export function equipmentPresentation(kind:string) { return rarityPresentation[equipmentRarity(kind)]; }
