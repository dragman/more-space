import { Scene, Mesh, TransformNode } from "@babylonjs/core";
import type { ModuleKind } from "../bindings/ModuleKind";
import { buildEquipment } from "./procedural/equipment-kit";
import { createSalvageMaterials } from "./procedural/materials";

export const authoredEquipment = {
    stock_weapon: { hull: "scout", hardpoint: "weapon-negative-x", alpha: Math.PI/4, beta: Math.PI/3, rare: false },
    stock_engine: { hull: "dreadnaught", hardpoint: "engine-negative-x", alpha: -Math.PI/4, beta: Math.PI/3, rare: false },
    improved_propulsion: { hull: "dreadnaught", hardpoint: "engine-negative-x", alpha: -Math.PI/4, beta: Math.PI/3, rare: true },
} as const;
export function authoredEquipmentFor(kind: string) {
    return Object.prototype.hasOwnProperty.call(authoredEquipment, kind)
        ? authoredEquipment[kind as keyof typeof authoredEquipment] : undefined;
}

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
    dispose() {
        for (const template of this.templates.values()) template.root.dispose(false, true);
        this.templates.clear();
    }
}
