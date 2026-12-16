import {
    Color3, Color4, Engine, FreeCamera, HemisphericLight, Scene, ShaderMaterial, Vector3,
} from "@babylonjs/core";
import { bodyStyle, createNebula, createPlanetMesh, createStarfield, createSystemStar } from "./planet-helpers";

// A second scene on the same WebGL engine, rendered before the tactical scene.
// Its perspective camera is intentionally independent of the SVG/orthographic
// camera: distances and celestial scale must never affect game coordinates.
export class CelestialBackground {
    private readonly scene: Scene;
    private readonly camera: FreeCamera;
    private ready = false;

    constructor(engine: Engine, private readonly canvas: HTMLCanvasElement) {
        this.scene = new Scene(engine);
        this.scene.clearColor = new Color4(0.02, 0.04, 0.08, 1);
        this.camera = new FreeCamera("celestial-camera", new Vector3(0, 0, -900), this.scene);
        this.camera.setTarget(new Vector3(0, 0, 0));
        this.camera.minZ = 10;
        this.camera.maxZ = 18000;
        this.camera.fov = 0.85;
        this.scene.activeCamera = this.camera;

        const light = new HemisphericLight("celestial-fill", new Vector3(-0.5, 0.8, -0.3), this.scene);
        light.intensity = 0.65;
        createStarfield(this.scene, {
            baseName: "campaign-stars", radius: 8400, count: 6000,
            scaleRange: [2.2, 10.6], tintVariance: true, seed: 84271,
        });
        const nebula = createNebula(this.scene, {
            name: "campaign-nebula", seed: 4242, color: new Color3(0.45, 0.72, 1),
            alpha: 0.55, size: 6000, y: 0, scale: 1, rotationSpeed: 0.0000015,
        });
        // The old hex test placed the cloud beneath an XZ grid. Here the
        // tactical plane is XY, so the cloud faces the perspective camera.
        nebula.rotation.x = 0;
        nebula.position.set(0, 0, 3200);

        const starPosition = new Vector3(-1100, 650, 3900);
        createSystemStar(this.scene, {
            name: "campaign-system-star", color: new Color3(1, 0.56, 0.58),
            intensity: 2.6, size: 700, position: starPosition,
        });

        const planet = (name: string, kind: string, position: Vector3, radius: number,
                        baseColor: number, highlightColor: number, ring: boolean) => {
            const orb = { name, kind };
            const style = {
                ...bodyStyle(orb, 700), radius, baseColor, highlightColor,
                ring: ring ? { color: 0xa79c8a } : null,
            };
            const body = createPlanetMesh(orb, style, this.scene);
            body.root.position.copyFrom(position);
            body.mesh.rotation.z = -0.22;
            body.mesh.isPickable = false;
            if (body.ring) {
                body.ring.rotation.x = 0.64;
                body.ring.rotation.z = -0.28;
            }
            const material = body.mesh.material as ShaderMaterial;
            // Light from the red star, with enough frontal illumination
            // to reveal the procedural detail against a tactical overlay.
            material.setVector3("u_lightDir", new Vector3(-0.55, 0.65, -0.45));
        };
        planet("Campaign giant", "Planetoid", new Vector3(620, -360, 520), 420, 0x52476f, 0x9c9ed2, true);
        planet("Campaign moon", "Moon", new Vector3(-440, 190, 880), 135, 0x46566b, 0xb7cadb, false);
        this.canvas.dataset.environmentBodies = "2";
    }

    update(x: number, y: number, scale: number): void {
        // Pan through a bounded background volume, with nearer celestial
        // bodies naturally shifting more than the distant stellar shell.
        const px = Math.tanh(x / 550) * 180;
        const py = -Math.tanh(y / 550) * 180;
        this.camera.position.set(px, py, -900);
        this.camera.setTarget(new Vector3(px, py, 0));
        this.camera.fov = 0.85 - 0.06 * Math.tanh(Math.log2(Math.max(scale, 0.001)));
        this.canvas.dataset.environmentCamera = [px, py, this.camera.fov].join(":");
    }

    render(): void {
        this.scene.render();
        if (!this.ready && this.scene.isReady()) {
            this.ready = true;
            this.canvas.dataset.environmentReady = "true";
        }
    }

    dispose(): void {
        this.scene.dispose();
    }
}
