// Register scene ray-picking methods when using direct Babylon imports.
import "@babylonjs/core/Culling/ray";
import { HEX_SIZE, axialToWorld as projectAxial, worldToAxial } from "./spatial";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Axis } from "@babylonjs/core/Maths/math.axis";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Engine } from "@babylonjs/core/Engines/engine";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { LinesMesh } from "@babylonjs/core/Meshes/linesMesh";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { PointerEventTypes, PointerInfo } from "@babylonjs/core/Events/pointerEvents";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder";
import initWasm, { hex_window } from "../pkg/more_space.js";
import {
    bodyStyle,
    createNebula,
    createPlanetMesh,
    createStarfield,
    createSystemStar,
    hexToColor3,
    OrbitalBody,
    PlanetMesh,
} from "./planet-helpers";

type HexCell = {
    id: string; // canonical packed id from Rust
    key: string;
    x: number;
    y: number;
    z: number;
    q: number;
    r: number;
    distance: number;
};

type HexGrid = {
    radius: number;
    diameter: number;
    cell_count: number;
    center_q: number;
    center_r: number;
    cells: HexCell[];
};

const canvas = document.getElementById("hexCanvas") as unknown as HTMLCanvasElement;
const radiusInput = document.getElementById("radiusInput") as HTMLInputElement;
const rebuildBtn = document.getElementById("buildGrid") as HTMLButtonElement;
const infoPanel = document.getElementById("hexInfo") as HTMLDivElement;
const planetCountInput = document.getElementById("planetCount") as HTMLInputElement;

const HEX_HEIGHT = 0.02; // effectively flat grid tiles
const DEFAULT_RADIUS = 3; // cells around the focus to render
const DEFAULT_PLANET_COUNT = 6;
const PLANET_Y_PADDING = 0.4;
const PLANET_KINDS = ["Planetoid", "Moon", "AsteroidBelt"];
const PLANET_SCALE_MULT = 20;
const PLANET_SPREAD_MULT = 3.2;
const PLAYABLE_RADIUS = 1000;
const ORBIT_GAP = 260;
const PLANET_Y_VARIANCE = 320;

const app = {
    engine: null as Engine | null,
    scene: null as Scene | null,
    hoverLine: null as LinesMesh | null,
    hoverFill: null as Mesh | null,
    hoverLabel: null as Mesh | null,
    glowLayer: null as GlowLayer | null,
    edgeScrollActive: false,
    edgeScrollTimer: null as number | null,
    maxPanRange: 0,
    gridLines: null as AbstractMesh | null,
    currentCenter: null as { q: number; r: number } | null,
    currentRadius: DEFAULT_RADIUS,
    nebulaCreated: false,
    systemStarCreated: false,
    planetsRoot: null as TransformNode | null,
    planetMeshes: [] as PlanetMesh[],
    planetSettings: { count: 0 },
    boundaryCircle: null as LinesMesh | null,
};

const clickedCells: Array<{ q: number; r: number; id: string }> = [];
const clickedLabels = new Map<string, Mesh>();

function ensureEngine(): void {
    if (app.engine) return;
    app.engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
    window.addEventListener("resize", () => app.engine?.resize());
    app.engine.runRenderLoop(() => {
        app.scene?.render();
    });
}

function axialToWorld(q: number, r: number): Vector3 {
    // Pointy-top axial projection to 3D world coordinates.
    const {x,z} = projectAxial({q,r});
    return new Vector3(x, 0, z);
}

function createLabel(text: string, s: Scene): Mesh {
    const texture = new DynamicTexture(`label-${text}`, { width: 256, height: 128 }, s, false);
    texture.hasAlpha = true;
    texture.drawText(text, 20, 84, "700 72px 'Space Grotesk', sans-serif", "#e8ecff", "transparent", true, true);
    const mat = new StandardMaterial(`labelMat-${text}`, s);
    mat.diffuseTexture = texture;
    mat.emissiveColor = new Color3(0.2, 0.25, 0.3); // toned down so glow only applies to highlights
    mat.specularColor = Color3.Black();
    mat.backFaceCulling = false;

    const plane = MeshBuilder.CreatePlane(`label-${text}-plane`, { width: 1.6, height: 0.9 }, s);
    plane.material = mat;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    plane.isPickable = false;
    plane.position.y = HEX_HEIGHT * 1.8;
    return plane;
}

function createBoundaryCircle(s: Scene): LinesMesh {
    const points: Vector3[] = [];
    const segments = 160;
    for (let i = 0; i <= segments; i++) {
        const angle = (i / segments) * Math.PI * 2;
        points.push(new Vector3(Math.cos(angle) * PLAYABLE_RADIUS, HEX_HEIGHT * 0.2, Math.sin(angle) * PLAYABLE_RADIUS));
    }
    const line = MeshBuilder.CreateLines("playable-boundary", { points }, s);
    line.color = hexToColor3(0x5ed0ff);
    line.alpha = 0.35;
    line.isPickable = false;
    line.applyFog = true;
    line.renderingGroupId = 1;
    return line;
}

function zigzag(v: number): number {
    return (v << 1) ^ (v >> 31);
}

function packId(q: number, r: number): string {
    const qq = BigInt(zigzag(q));
    const rr = BigInt(zigzag(r));
    return ((qq << 32n) | rr).toString();
}

function cubeRound(x: number, y: number, z: number): { x: number; y: number; z: number } {
    let rx = Math.round(x);
    let ry = Math.round(y);
    let rz = Math.round(z);

    const x_diff = Math.abs(rx - x);
    const y_diff = Math.abs(ry - y);
    const z_diff = Math.abs(rz - z);

    if (x_diff > y_diff && x_diff > z_diff) {
        rx = -ry - rz;
    } else if (y_diff > z_diff) {
        ry = -rx - rz;
    } else {
        rz = -rx - ry;
    }
    return { x: rx, y: ry, z: rz };
}

function worldToCell(pos: Vector3): HexCell | null {
    // Inverse of axialToWorld for pointy-top orientation.
    const {q,r} = worldToAxial(pos);
    const x = q;
    const z = r;
    const y = -x - z;
    const rounded = cubeRound(x, y, z);
    const key = `${rounded.x},${rounded.y},${rounded.z}`;
    const id = packId(rounded.x, rounded.z);
    return {
        id,
        key,
        x: rounded.x,
        y: rounded.y,
        z: rounded.z,
        q: rounded.x,
        r: rounded.z,
        distance: Math.max(Math.abs(rounded.x), Math.abs(rounded.y), Math.abs(rounded.z)),
    };
}

function isWorldPlayable(pos: Vector3): boolean {
    const dist = Math.hypot(pos.x, pos.z);
    return dist <= PLAYABLE_RADIUS - HEX_SIZE;
}

function isCellPlayable(cell: HexCell): boolean {
    const center = axialToWorld(cell.q, cell.r);
    return isWorldPlayable(center);
}

function setHover(cell: HexCell | null, s: Scene): void {
    // Guarantee hover meshes exist when pointer moves.
    ensureHoverMeshes(s);
    if (!app.hoverLine || !app.hoverFill || !app.hoverLabel) return;
    if (!cell) {
        app.hoverLine.isVisible = false;
        app.hoverFill.isVisible = false;
        app.hoverLabel.isVisible = false;
        const fillMat = app.hoverFill.material as StandardMaterial;
        if (fillMat) fillMat.alpha = 0.0;
        if (app.gridLines) {
            app.gridLines.setEnabled(false);
        }
        infoPanel.textContent = "Hover a hex to see details.";
        return;
    }

    const center = axialToWorld(cell.q, cell.r);
    app.hoverLine.position = center;
    app.hoverFill.position = center.add(new Vector3(0, HEX_HEIGHT * 0.4, 0));
    app.hoverLabel.position = center.add(new Vector3(0, HEX_HEIGHT * 2, 0));

    const mat = app.hoverLabel.material as StandardMaterial;
    const tex = mat?.diffuseTexture as DynamicTexture;
    if (tex) {
        tex.clear();
        tex.drawText(
            cell.id.toString(),
            20,
            84,
            "700 72px 'Space Grotesk', sans-serif",
            "#e8ecff",
            "transparent",
            true,
            true
        );
    }
    app.hoverLine.isVisible = true;
    app.hoverFill.isVisible = true;
    const fillMat = app.hoverFill.material as StandardMaterial;
    if (fillMat) fillMat.alpha = 0.35;
    app.hoverLabel.isVisible = true;

    if (!app.currentCenter || app.currentCenter.q !== cell.q || app.currentCenter.r !== cell.r) {
        app.currentCenter = { q: cell.q, r: cell.r };
        app.currentRadius = parseRadiusCap();
        renderGrid(cell.q, cell.r, app.currentRadius, s);
    } else if (app.gridLines) {
        app.gridLines.setEnabled(true);
    }
}

function describeCell(cell: HexCell): string {
    return `ID ${cell.id} · key ${cell.key} · q${cell.q} r${cell.r} · xyz(${cell.x}, ${cell.y}, ${cell.z}) · dist ${cell.distance}`;
}

function roundtripStatus(cell: HexCell): string {
    try {
        const res = JSON.parse(hex_window(cell.q, cell.r, 0)) as HexGrid;
        const found = res.cells.find((c) => c.q === cell.q && c.r === cell.r);
        if (!found) return "roundtrip: missing";
        return found.id === cell.id ? "roundtrip: ok" : `roundtrip: mismatch wasm=${found.id}`;
    } catch (e) {
        return "roundtrip: error";
    }
}

function setupPointerHandling(s: Scene): void {
    const plane = new Plane(0, 1, 0, 0);
    const KEY_PAN_SPEED = 0.8;
    const keysDown = new Set<string>();

    s.onPointerObservable.add((pointerInfo: PointerInfo) => {
        const cam = s.activeCamera as ArcRotateCamera;
        if (!cam) return;
        const ray = s.createPickingRay(s.pointerX, s.pointerY, Matrix.Identity(), cam);
        const dist = ray.intersectsPlane(plane);

        if (pointerInfo.type === PointerEventTypes.POINTERMOVE) {
            if (dist !== null && dist !== undefined) {
                const hit = ray.origin.add(ray.direction.scale(dist));
                const cell = worldToCell(hit);
                if (cell && isCellPlayable(cell)) {
                    setHover(cell, s);
                    infoPanel.textContent = `${describeCell(cell)} · ${roundtripStatus(cell)} · clicked ${clickedCells.length}`;
                    return;
                }
            }
            setHover(null, s);
            infoPanel.textContent = "Hover a hex to see details.";
        } else if (pointerInfo.type === PointerEventTypes.POINTERDOWN) {
            if (dist !== null && dist !== undefined) {
                const hit = ray.origin.add(ray.direction.scale(dist));
                const cell = worldToCell(hit);
                if (cell && isCellPlayable(cell)) {
                    const exists = clickedCells.find((c) => c.q === cell.q && c.r === cell.r);
                    if (!exists) {
                        clickedCells.push({ q: cell.q, r: cell.r, id: cell.id });
                        const key = `${cell.q},${cell.r}`;
                        if (!clickedLabels.has(key) && app.scene) {
                            const label = createLabel(cell.id, app.scene);
                            const pos = axialToWorld(cell.q, cell.r);
                            label.position = pos.add(new Vector3(0, HEX_HEIGHT * 2.5, 0));
                            clickedLabels.set(key, label);
                        }
                    }
                    infoPanel.textContent = `${describeCell(cell)} · ${roundtripStatus(cell)} · clicked ${clickedCells.length}`;
                }
            }
        }
    });

    const handleKeyPan = (dtMs: number) => {
        if (!app.scene || !app.scene.activeCamera) return;
        const cam = app.scene.activeCamera as ArcRotateCamera;
        const forward = cam.getDirection(Axis.Z);
        const right = cam.getDirection(Axis.X);
        forward.y = 0;
        right.y = 0;
        forward.normalize();
        right.normalize();

        let dx = 0;
        let dz = 0;
        if (keysDown.has("ArrowLeft") || keysDown.has("a")) dx -= 1;
        if (keysDown.has("ArrowRight") || keysDown.has("d")) dx += 1;
        if (keysDown.has("ArrowUp") || keysDown.has("w")) dz -= 1;
        if (keysDown.has("ArrowDown") || keysDown.has("s")) dz += 1;
        if (dx === 0 && dz === 0) return;

        const dt = dtMs / 1000;
        const scale = KEY_PAN_SPEED * (cam.radius || 1) * dt;
        const offset = right.scale(dx * scale).add(forward.scale(-dz * scale));
        cam.target.addInPlace(offset);
        const len = Math.hypot(cam.target.x, cam.target.z);
        if (len > app.maxPanRange) {
            cam.target.scaleInPlace(app.maxPanRange / len);
        }
    };

    let lastFrame = performance.now();
    const keyLoop = () => {
        const now = performance.now();
        const dt = now - lastFrame;
        lastFrame = now;
        handleKeyPan(dt);
        requestAnimationFrame(keyLoop);
    };
    keyLoop();

    window.addEventListener("keydown", (e) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "w", "a", "s", "d"].includes(e.key)) {
            e.preventDefault();
            keysDown.add(e.key);
        }
    });
    window.addEventListener("keyup", (e) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "w", "a", "s", "d"].includes(e.key)) {
            e.preventDefault();
            keysDown.delete(e.key);
        }
    });

    canvas.addEventListener("mouseleave", () => {
        setHover(null, s);
        infoPanel.textContent = "Hover a hex to see details.";
    });

    // Edge scrolling (auto-pan when the cursor is near the viewport edges).
    const EDGE_PX = 32;
    const PAN_SPEED = 0.0008;
    const clampTarget = (cam: ArcRotateCamera) => {
        const len = Math.hypot(cam.target.x, cam.target.z);
        if (len > app.maxPanRange) {
            cam.target.scaleInPlace(app.maxPanRange / len);
        }
    };
    const loop = () => {
        if (!app.edgeScrollActive || !app.scene || !app.scene.activeCamera) return;
        const cam = app.scene.activeCamera as ArcRotateCamera;
        const rect = canvas.getBoundingClientRect();
        const x = app.scene.pointerX;
        const y = app.scene.pointerY;
        let dx = 0;
        let dz = 0;
        if (x < EDGE_PX) dx = -1;
        else if (x > rect.width - EDGE_PX) dx = 1;
        if (y < EDGE_PX) dz = -1;
        else if (y > rect.height - EDGE_PX) dz = 1;

        if (dx !== 0 || dz !== 0) {
            const dt = app.scene.getEngine().getDeltaTime();
            const scale = PAN_SPEED * (cam.radius || 1) * dt;
            // Move in screen-space directions projected onto the grid plane based on current camera rotation.
            const forward = cam.getDirection(Axis.Z);
            const right = cam.getDirection(Axis.X);
            forward.y = 0;
            right.y = 0;
            forward.normalize();
            right.normalize();
            // Flip forward/backward to make edge scroll intuitive.
            const offset = right.scale(dx * scale).add(forward.scale(-dz * scale));
            cam.target.addInPlace(offset);
            clampTarget(cam);
        }
        app.edgeScrollTimer = requestAnimationFrame(loop) as unknown as number;
    };

    canvas.addEventListener("mouseenter", () => {
        app.edgeScrollActive = true;
        if (app.edgeScrollTimer === null) {
            app.edgeScrollTimer = requestAnimationFrame(loop) as unknown as number;
        }
    });
    canvas.addEventListener("mouseleave", () => {
        app.edgeScrollActive = false;
        if (app.edgeScrollTimer !== null) {
            cancelAnimationFrame(app.edgeScrollTimer);
            app.edgeScrollTimer = null;
        }
    });
}

function ensureScene(): Scene {
    if (app.scene) return app.scene;

    app.scene = new Scene(app.engine as Engine);
    app.scene.clearColor = new Color4(0.02, 0.04, 0.08, 1);
    app.glowLayer = new GlowLayer("hex-glow", app.scene, { blurKernelSize: 32 });
    app.glowLayer.intensity = 0.1;
    // Edge fog to fade distant cells.
    app.scene.fogMode = Scene.FOGMODE_EXP2;
    app.scene.fogDensity = 0.0005;
    app.scene.fogColor = new Color3(0.02, 0.04, 0.08);
    app.scene.fogStart = 2000;

    const camera = new ArcRotateCamera(
        "hex-cam",
        Math.PI / 2,
        Math.PI / 3.2, // more top-down
        80,
        Vector3.Zero(),
        app.scene
    );
    camera.lowerRadiusLimit = 18;
    camera.upperRadiusLimit = 120;
    camera.wheelDeltaPercentage = -0.01; // invert scroll direction
    camera.panningSensibility = 850; // enable smooth panning
    camera.panningAxis = new Vector3(1, 0, 1); // lock panning to the grid plane (no vertical component)
    camera.lowerBetaLimit = 0.65; // keep some pitch but avoid top-down lock
    camera.upperBetaLimit = Math.PI / 2.05; // prevent rotating below the grid plane
    camera.allowUpsideDown = false;
    const kb = (camera.inputs.attached as any).keyboard;
    if (kb) {
        kb.keysUp = [];
        kb.keysDown = [];
        kb.keysLeft = [];
        kb.keysRight = [];
    }
    camera.attachControl(canvas, true);

    const light = new HemisphericLight("light", new Vector3(0, 1, 0), app.scene);
    light.intensity = 0.7;
    light.groundColor = new Color3(0.04, 0.07, 0.12);

    // Single starfield with damped parallax so the distant system star feels consistent.
    createStarfield(app.scene, {
        baseName: "starfield",
        radius: 8400,
        count: 10000,
        scaleRange: [2.2, 10.6],
        tintVariance: true,
    });

    if (!app.boundaryCircle) {
        app.boundaryCircle = createBoundaryCircle(app.scene);
    }

    if (!app.nebulaCreated) {
        // Soft, distant nebula below the grid to give regional mood.
        createNebula(app.scene, {
            seed: 4242,
            color: new Color3(0.45, 0.72, 1.0),
            alpha: 0.45,
            y: -220,
            size: 6000,
            scale: 1.4,
            rotationSpeed: 0.0000015,
            name: "hex-nebula",
        });
        app.nebulaCreated = true;
    }

    if (!app.systemStarCreated) {
        createSystemStar(app.scene, {
            color: new Color3(1.0, 0.56, 0.58),
            intensity: 2.6,
            size: 1020,
            position: new Vector3(-900, -520, -4600),
            name: "hex-system-star",
        });
        app.systemStarCreated = true;
    }

    app.maxPanRange = PLAYABLE_RADIUS - HEX_SIZE;

    setupPointerHandling(app.scene);
    ensureHoverMeshes(app.scene);
    return app.scene;
}

function ensureHoverMeshes(s: Scene): void {
    if (app.hoverLine && app.hoverFill && app.hoverLabel) return;

    const hexPoints: Vector3[] = [];
    for (let i = 0; i <= 6; i++) {
        const angle = Math.PI / 6 + (i / 6) * Math.PI * 2;
        hexPoints.push(new Vector3(Math.cos(angle) * HEX_SIZE, HEX_HEIGHT, Math.sin(angle) * HEX_SIZE));
    }

    app.hoverLine = MeshBuilder.CreateLines(
        "hover-line",
        { points: hexPoints, updatable: false },
        app.scene
    ) as LinesMesh;
    app.hoverLine.color = hexToColor3(0xffffff);
    app.hoverLine.isVisible = false;
    app.hoverLine.isPickable = false;
    app.hoverLine.renderingGroupId = 3;
    app.glowLayer?.addIncludedOnlyMesh(app.hoverLine);

    app.hoverFill = MeshBuilder.CreateCylinder(
        "hover-fill",
        {
            height: HEX_HEIGHT * 0.6,
            tessellation: 6,
            diameterTop: HEX_SIZE * 1.9,
            diameterBottom: HEX_SIZE * 1.9,
        },
        app.scene
    );
    app.hoverFill.rotation.y = Math.PI / 6;
    const fillMat = new StandardMaterial("hover-fill-mat", app.scene);
    fillMat.diffuseColor = hexToColor3(0xaff3ff);
    fillMat.emissiveColor = hexToColor3(0xaff3ff).scale(0.8);
    fillMat.alpha = 0.0;
    fillMat.specularColor = Color3.Black();
    app.hoverFill.material = fillMat;
    app.hoverFill.isPickable = false;
    app.hoverFill.renderingGroupId = 2;
    app.hoverFill.isVisible = false;
    app.glowLayer?.addIncludedOnlyMesh(app.hoverFill);

    app.hoverLabel = createLabel("", s);
    app.hoverLabel.isVisible = false;
    app.hoverLabel.renderingGroupId = 4;
}

function mulberry32(seed: number): () => number {
    return () => {
        let t = (seed += 0x6d2b79f5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function parsePlanetCount(): number {
    const parsed = parseInt(planetCountInput?.value ?? "", 10);
    if (Number.isNaN(parsed) || parsed < 0) return DEFAULT_PLANET_COUNT;
    return Math.min(24, parsed);
}

function clearPlanets(): void {
    app.planetMeshes.forEach((planet) => {
        planet.ring?.dispose();
        planet.mesh.dispose();
        planet.root.dispose();
    });
    app.planetMeshes = [];
    app.planetsRoot?.dispose();
    app.planetsRoot = null;
}

function renderPlanets(s: Scene): void {
    const count = parsePlanetCount();
    if (count === 0) {
        clearPlanets();
        app.planetSettings = { count: 0 };
        return;
    }

    if (app.planetsRoot && app.planetSettings.count === count) {
        return;
    }

    clearPlanets();
    const root = new TransformNode("hex-planets-root", s);
    root.position = Vector3.Zero();
    app.planetsRoot = root;
    app.planetSettings = { count };

    const seed = (count * 69069 + 1337) >>> 0;
    const rng = mulberry32(seed);
    const maxRadius = PLAYABLE_RADIUS - HEX_SIZE;
    const minRadius = Math.max(HEX_SIZE * 3, maxRadius * (1 - 1 / PLANET_SPREAD_MULT));
    const placed: Array<{ x: number; z: number; radius: number }> = [];
    const usedCells = new Set<string>();
    const orbitRadii: number[] = [];
    const span = Math.max(HEX_SIZE * 6, maxRadius - minRadius);
    const gap = Math.max(span / Math.max(1, count), ORBIT_GAP);
    let start = minRadius + gap * 0.5;
    const end = start + gap * (count - 1);
    if (end > maxRadius) {
        start = Math.max(minRadius, maxRadius - gap * (count - 1));
    }
    for (let i = 0; i < count; i++) {
        const base = start + gap * i;
        const jitter = (rng() * 0.3 - 0.15) * gap;
        orbitRadii.push(Math.min(maxRadius, Math.max(minRadius, base + jitter)));
    }
    for (let i = orbitRadii.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [orbitRadii[i], orbitRadii[j]] = [orbitRadii[j], orbitRadii[i]];
    }

    for (let i = 0; i < count; i++) {
        const kind = PLANET_KINDS[Math.floor(rng() * PLANET_KINDS.length)];
        const orb: OrbitalBody = { name: `Planet ${i + 1}`, kind };
        const distance = 250 + rng() * 700;
        const style = bodyStyle(orb, distance);
        const bodyRadius = (style.ring ? style.radius * 2.2 : style.radius * 1.1) * PLANET_SCALE_MULT;
        const orbitRadius = orbitRadii[i] ?? maxRadius;

        let x = 0;
        let z = 0;
        let placedOk = false;
        let cell: HexCell | null = null;
        for (let attempt = 0; attempt < 220; attempt++) {
            const angle = rng() * Math.PI * 2;
            const worldX = Math.cos(angle) * orbitRadius;
            const worldZ = Math.sin(angle) * orbitRadius;
            const candidate = worldToCell(new Vector3(worldX, 0, worldZ));
            if (!candidate || !isCellPlayable(candidate)) continue;
            const key = `${candidate.q},${candidate.r}`;
            if (usedCells.has(key)) continue;
            const center = axialToWorld(candidate.q, candidate.r);
            if (!isWorldPlayable(center)) continue;

            const ok = placed.every((p) => {
                const dx = center.x - p.x;
                const dz = center.z - p.z;
                const minDist = bodyRadius + p.radius + HEX_SIZE * 4;
                return dx * dx + dz * dz >= minDist * minDist;
            });
            if (ok) {
                x = center.x;
                z = center.z;
                cell = candidate;
                placedOk = true;
                break;
            }
        }

        if (!placedOk) {
            for (let attempt = 0; attempt < 220; attempt++) {
                const angle = rng() * Math.PI * 2;
                const worldX = Math.cos(angle) * orbitRadius;
                const worldZ = Math.sin(angle) * orbitRadius;
                const candidate = worldToCell(new Vector3(worldX, 0, worldZ));
                if (!candidate || !isCellPlayable(candidate)) continue;
                const key = `${candidate.q},${candidate.r}`;
                if (usedCells.has(key)) continue;
                const center = axialToWorld(candidate.q, candidate.r);
                x = center.x;
                z = center.z;
                cell = candidate;
                placedOk = true;
                break;
            }
        }

        if (!placedOk) {
            continue;
        }

        if (cell) {
            usedCells.add(`${cell.q},${cell.r}`);
        }
        placed.push({ x, z, radius: bodyRadius });

        const { root: planetRoot, mesh, ring } = createPlanetMesh(orb, style, s);
        planetRoot.parent = root;
        const yOffset = rng() * PLANET_Y_VARIANCE;
        planetRoot.position = new Vector3(
            x,
            -(style.radius * PLANET_SCALE_MULT + PLANET_Y_PADDING + yOffset),
            z
        );
        planetRoot.rotation.y = rng() * Math.PI * 2;
        planetRoot.scaling = new Vector3(PLANET_SCALE_MULT, PLANET_SCALE_MULT, PLANET_SCALE_MULT);
        mesh.isPickable = false;
        mesh.renderingGroupId = 0;
        ring?.setEnabled(true);
        if (ring) {
            ring.isPickable = false;
            ring.renderingGroupId = 0;
        }
        app.planetMeshes.push({ root: planetRoot, mesh, ring });
    }
}

function renderGrid(centerQ: number, centerR: number, radius: number, s: Scene): void {
    const json = hex_window(centerQ, centerR, radius);
    const grid = JSON.parse(json) as HexGrid;

    const polyPoints: Vector3[][] = [];
    const centerWorld = axialToWorld(centerQ, centerR);

    let playableCount = 0;
    grid.cells.forEach((cell) => {
        const center = axialToWorld(cell.q - centerQ, cell.r - centerR); // relative to center so we can move the mesh
        const worldCenter = new Vector3(centerWorld.x + center.x, 0, centerWorld.z + center.z);
        if (!isWorldPlayable(worldCenter)) return;
        const loop: Vector3[] = [];
        for (let i = 0; i <= 6; i++) {
            const angle = Math.PI / 6 + (i / 6) * Math.PI * 2;
            loop.push(
                new Vector3(center.x + Math.cos(angle) * HEX_SIZE, HEX_HEIGHT, center.z + Math.sin(angle) * HEX_SIZE)
            );
        }
        polyPoints.push(loop);
        playableCount += 1;
    });

    if (polyPoints.length === 0) {
        app.gridLines?.setEnabled(false);
        infoPanel.textContent = `Center q${centerQ} r${centerR}, radius ${radius}, cells 0`;
        renderPlanets(s);
        return;
    }

    // If the radius hasn't changed, reuse the existing mesh and just move it.
    if (
        app.gridLines &&
        (app.gridLines as any).metadata?.radius === radius &&
        (app.gridLines as any).metadata?.centerQ === centerQ &&
        (app.gridLines as any).metadata?.centerR === centerR
    ) {
        app.gridLines.position = centerWorld;
        app.gridLines.setEnabled(true);
    } else {
        app.gridLines?.dispose(false, true);
        app.gridLines = null;

        const opts: any = {
            points: polyPoints,
            widths: [0.22, 0.22], // consistent stroke
        };

        const applyGridProps = (mesh: AbstractMesh) => {
            (mesh as any).isPickable = false;
            mesh.renderingGroupId = 1;
            (mesh as any).applyFog = true;
            mesh.alwaysSelectAsActiveMesh = true;
            mesh.setEnabled(true);
            (mesh as any).metadata = { radius, centerQ, centerR };
            mesh.position = centerWorld;
        };

        const created = CreateGreasedLine(`grid-${radius}`, opts, { color: new Color3(0.37, 0.82, 1), width: 0.22 }, s);
        app.gridLines = created || app.gridLines;
        if (app.gridLines) {
            applyGridProps(app.gridLines);
        }
    }

    // Always position to the hovered cell even when reusing geometry.
    if (app.gridLines) {
        app.gridLines.position = centerWorld;
    }

    infoPanel.textContent = `Center q${centerQ} r${centerR}, radius ${radius}, cells ${playableCount}`;

    renderPlanets(s);
}

function parseRadiusCap(): number {
    const parsed = parseInt(radiusInput.value, 10);
    if (Number.isNaN(parsed) || parsed < 1) return DEFAULT_RADIUS;
    return Math.max(1, parsed);
}

async function updateWindowFromCamera(): Promise<void> {
    const s = ensureScene();
    ensureHoverMeshes(s);
    app.currentRadius = parseRadiusCap();
    if (!app.currentCenter) {
        app.gridLines?.setEnabled(false);
        renderPlanets(s);
        return;
    }
    renderGrid(app.currentCenter.q, app.currentCenter.r, app.currentRadius, s);
}

async function run(): Promise<void> {
    await initWasm();
    ensureEngine();
    ensureScene();
    radiusInput.value = radiusInput.value || `${DEFAULT_RADIUS}`;
    planetCountInput.value = planetCountInput.value || `${DEFAULT_PLANET_COUNT}`;
    app.currentRadius = parseRadiusCap();
    app.currentCenter = null; // wait for hover to render
}

rebuildBtn.addEventListener("click", () => {
    app.currentRadius = parseRadiusCap();
    updateWindowFromCamera();
});

radiusInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") {
        app.currentRadius = parseRadiusCap();
        updateWindowFromCamera();
    }
});

planetCountInput.addEventListener("change", () => {
    updateWindowFromCamera();
});

planetCountInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") {
        updateWindowFromCamera();
    }
});

run();
