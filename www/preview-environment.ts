import { Color3, Scene, ShaderMaterial, Vector3 } from "@babylonjs/core";
import { bodyStyle, createNebula, createPlanetMesh, createStarfield, createSystemStar } from "./planet-helpers";

// Large bodies are fixed in the sector's world, not attached to the camera.
// The distances deliberately exceed the finite tactical board by an order of
// magnitude. Keep the playing surface and the centre of the view uncluttered.
export const PREVIEW_STAR = { position: [3500, 400, -3500] as const, radius: 120 };
export const PREVIEW_BODIES = [
    { name: "Outer giant", kind: "Planetoid", position: [-450, -400, -1000] as const,
      radius: 165, baseColor: 0x4c423a, highlightColor: 0xc1a887, rim: 0.09 },
    { name: "Distant moon", kind: "Moon", position: [550, -575, -1500] as const,
      radius: 38, baseColor: 0x343a48, highlightColor: 0x92939a, rim: 0.025 },
] as const;

export function createPreviewEnvironment(scene: Scene, lite = false): void {
    createStarfield(scene, {
        baseName: "starfield", radius: 8400, count: lite ? 1200 : 6000,
        scaleRange: [2.2, 10.6], tintVariance: true, seed: 4242,
    });
    createNebula(scene, {
        seed: 4242, color: new Color3(0.28, 0.43, 0.65), alpha: 0.24,
        y: -220, size: 6000, scale: 1.4, rotationSpeed: 0.0000015, name: "hex-nebula",
    });
    const starPosition = new Vector3(...PREVIEW_STAR.position);
    createSystemStar(scene, {
        color: new Color3(1, 0.85, 0.65), intensity: 1.5,
        size: PREVIEW_STAR.radius * 2, position: starPosition, name: "hex-system-star",
    });
    for (const p of PREVIEW_BODIES) {
        const orb = { name: p.name, kind: p.kind };
        const style = { ...bodyStyle(orb, 700), radius: p.radius,
            baseColor: p.baseColor, highlightColor: p.highlightColor, ring: null };
        const body = createPlanetMesh(orb, style, scene);
        body.root.position.set(p.position[0], p.position[1], p.position[2]);
        body.mesh.rotation.z = 0.18;
        body.mesh.isPickable = false;
        const material = body.mesh.material as ShaderMaterial;
        material.setFloat("u_realistic", 1);
        material.setFloat("u_rimStrength", p.rim);
        material.setVector3("u_lightDir", starPosition.subtract(body.root.position).normalize());
    }
}
