import { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { ModuleKind } from "../bindings/ModuleKind";
import { buildEquipment } from "./procedural/equipment-kit";
import { createSalvageMaterials } from "./procedural/materials";

export const authoredEquipment = {
    stock_weapon: { hull: "scout", hardpoint: "weapon-negative-x", alpha: Math.PI/4, beta: Math.PI/3 },
    stock_engine: { hull: "dreadnaught", hardpoint: "engine-negative-x", alpha: -Math.PI/4, beta: Math.PI/3 },
    improved_propulsion: { geometry: "reinforced-nozzle", hull: "dreadnaught", hardpoint: "engine-negative-x", alpha: -Math.PI/4, beta: Math.PI/3 },
} as const;
export function authoredEquipmentFor(kind: string) {
    return Object.prototype.hasOwnProperty.call(authoredEquipment, kind)
        ? authoredEquipment[kind as keyof typeof authoredEquipment] : undefined;
}

// Every procedural weapon must register its asset frame and recoil geometry.
const weaponDefinitions: Partial<Record<ModuleKind, {normal:number[];forward:number[];scale:number;traverse:number;recoilParts:string[]}>> = {
    improved_weapon:{normal:[0,1,0],forward:[1,0,0],scale:.4,traverse:Math.PI/6,recoilParts:["barrel","muzzle-collar"]},
};

// Babylon geometry and materials belong to a scene. Clone transforms, not geometry,
// so recoil and mounting remain independent for each fitted weapon.
export class EquipmentAssets {
    private templates = new Map<ModuleKind, ReturnType<typeof buildEquipment>>();
    constructor(private scene: Scene) {}
    instantiate(kind: ModuleKind) {
        if (authoredEquipmentFor(kind)) throw new Error("Use authored component for " + kind);
        let template = this.templates.get(kind);
        if (!template) {
            const materials = createSalvageMaterials(this.scene);
            for (const surface of [materials.hull, materials.frame]) surface.metallicTexture = null;
            template = buildEquipment(this.scene, kind, materials);
            template.root.setEnabled(false);
            this.templates.set(kind, template);
        }
        const root = template.root.clone(kind, null, true) as Mesh;
        let mount: TransformNode | undefined;
        let functional: TransformNode | undefined;
        for (const child of template.root.getChildren()) {
            if (!(child instanceof TransformNode)) continue;
            const copy = child.clone(child.name, root);
            if (!copy) throw new Error("Unable to clone equipment node " + child.name);
            if (child === template.mount) mount = copy;
            if (child === template.functional) functional = copy;
        }
        root.setEnabled(true);
        if (!mount) throw new Error("Missing equipment mount " + kind);
        return { root, mount, functional };
    }
    weaponKinds() { return Object.keys(weaponDefinitions); }
    instantiateWeapon(kind: string) {
        const weapon=weaponDefinitions[kind as ModuleKind];
        if(!weapon)throw new Error("Missing weapon mounting definition: "+kind);
        const asset=this.instantiate(kind as ModuleKind);
        if(!asset.functional)throw new Error("Missing weapon muzzle: "+kind);
        return {...asset,weapon};
    }
    dispose() {
        for (const template of this.templates.values()) template.root.dispose(false, true);
        this.templates.clear();
    }
}
