import initWasm, { hex_window, init_game, revision, snapshot, submit_team_intent } from "../pkg/more_space.js";
import { CampaignUI } from "./campaign-ui";
import type { BabylonFleetRenderer } from "./babylon-fleet";
import type { SimEvent } from "./bindings/SimEvent";
import type { LootView } from "./bindings/LootView";
import type { TeamBeliefCell } from "./bindings/TeamBeliefCell";
import type { TeamBeliefView } from "./bindings/TeamBeliefView";
import type { TeamView } from "./bindings/TeamView";
import type { TurnLog } from "./bindings/TurnLog";
import type { UnitView } from "./bindings/UnitView";
import type { WeaponType } from "./bindings/WeaponType";
import type { ExitPointView } from "./bindings/ExitPointView";
import type { CommandReply } from "./bindings/CommandReply";
import type { TeamTurnIntent } from "./bindings/TeamTurnIntent";
import type { UnitIntent } from "./bindings/UnitIntent";

type HexCell = {
    id: string;
    q: number;
    r: number;
    x: number;
    y: number;
    z: number;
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

const seedInput = (document.getElementById("seedInput") ?? document.createElement("input")) as HTMLInputElement;
const initBtn = (document.getElementById("initBtn") ?? document.createElement("button")) as HTMLButtonElement;
const newSimBtn = (document.getElementById("newSimBtn") ?? document.createElement("button")) as HTMLButtonElement;
const initModal = (document.getElementById("initModal") ?? document.createElement("div")) as HTMLDivElement;
const stepBtn = document.getElementById("stepBtn") as HTMLButtonElement;
const runBtn = (document.getElementById("runBtn") ?? document.createElement("button")) as HTMLButtonElement;
const clearBtn = (document.getElementById("clearBtn") ?? document.createElement("button")) as HTMLButtonElement;
const speedInput = (document.getElementById("speedInput") ?? document.createElement("input")) as HTMLInputElement;
const viewModeSelect = (document.getElementById("viewMode") ?? document.createElement("select")) as HTMLSelectElement;
const logList = (document.getElementById("logList") ?? document.createElement("div")) as HTMLDivElement;
const unitList = document.getElementById("unitList") as HTMLDivElement;
const lootList = (document.getElementById("lootList") ?? document.createElement("div")) as HTMLDivElement;
const beliefList = (document.getElementById("beliefList") ?? document.createElement("div")) as HTMLDivElement;
const statusEl = document.getElementById("status") as HTMLDivElement;
const playerTeamEl = (document.getElementById("playerTeam") ?? document.createElement("div")) as HTMLDivElement;
const holdBtn = document.getElementById("holdBtn") as HTMLButtonElement;
const gridSvg = document.getElementById("gridSvg") as unknown as SVGSVGElement;
const gridWrap = gridSvg.parentElement as HTMLDivElement;
const controlTabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-control-tab]"));
const controlPanels = Array.from(document.querySelectorAll<HTMLElement>("[data-control-panel]"));

const MAX_LOGS = 60;
const HEX_SIZE = 14;
const LOOT_BELIEF_RENDER_THRESHOLD = 0.25;
const BASE_LOOT_PRIOR = 0.08;
const BASE_ENEMY_PRIOR = 0.04;
const GRID_ZOOM_STEP = 1.06;
const GRID_DRAG_THRESHOLD_PX = 6;
type TeamId = number;
type ViewMode = "global" | TeamId;

const campaignMode = document.body.dataset.campaign === "true";
let campaignUI: CampaignUI | null = null;
let fleetRenderer: BabylonFleetRenderer | null = null;
let running = false;
let timer: number | null = null;
let wasmReady = false;
let beliefMap: Map<string, { loot: number; teamSignal: Map<TeamId, number> }> | null = null;
let latestUnits: UnitView[] = [];
let displayedUnits: UnitView[] = [];
let latestLoot: LootView[] = [];
let displayedLoot: LootView[] = [];
let latestBeliefs: TeamBeliefView[] = [];
let latestTeams: TeamView[] = [];
let teamOptionsLocked = false;
let latestAttacks: { attackerId: number; targetId: number; weaponType: WeaponType; hit: boolean }[] = [];
let latestExits: ExitPointView[] = [];
let latestGridRadius: number | null = null;
let cachedGrid: HexGrid | null = null;
let gridCellMap: Map<string, { q: number; r: number; x: number; y: number; z: number }> | null = null;
let gridBaseView: { x: number; y: number; width: number; height: number } | null = null;
let gridCamera = { zoom: 1, panX: 0, panY: 0 };
let zoomFrame=0;
let zoomTarget:number|null=null;
function cancelZoom():void {if(zoomFrame)cancelAnimationFrame(zoomFrame);zoomFrame=0;zoomTarget=null;}
function clampZoom(z:number):number{return Math.max(fleetRenderer ? .25 : .5,Math.min(fleetRenderer ? 64 : 6,z));}
let gridPointer: { active: boolean; pointerId: number | null; startX: number; startY: number } = {
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
};
let gridInteractionsBound = false;
let nextCommandId = 1n;
let selectedUnitId: number | null = null;
let selectedUnits = new Set<number>();
let waypointQueues = new Map<number, number[]>();
let suppressGridClick = false;
let touchBoxSelect = false;
let touchQueue = false;
let lastTouchGesture = 0;
const coarsePointer = matchMedia('(pointer: coarse)');
function setTouchMode(id:string, enabled:boolean):void { document.getElementById(id)?.setAttribute('aria-pressed',String(enabled)); }
let hoveredCellId: string | null = null;
let plannedMoves = new Map<number, number>();
let explicitHolds = new Set<number>();
let playerTeamId = 0;
let simInitialized = false;
let resolvingTurn = false;
let playbackMotion = new Map<number, { q: number; r: number }>();
let deathMarkers: Array<{ q: number; r: number; expiresAt: number }> = [];
let deathMarkerFrame: number | null = null;

function randomSeed(): bigint {
    const upper = BigInt(Number.MAX_SAFE_INTEGER);
    const low = BigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));
    return (BigInt(Date.now()) ^ low) % upper;
}

function parseSeed(): bigint {
    const text = seedInput.value.trim();
    if (!text) return randomSeed();
    try {
        return BigInt(text);
    } catch {
        return randomSeed();
    }
}

function updateStatus(text: string): void {
    statusEl.textContent = text;
}

function setInitModalOpen(open: boolean): void {
    if(campaignMode){initModal.hidden=true;return;}
    initModal.hidden = !open;
    if (open) {
        setRunning(false);
        window.setTimeout(() => seedInput.focus(), 0);
    }
}

function setControlTab(tab: "turn" | "view" | "session"): void {
    for (const btn of controlTabButtons) {
        btn.classList.toggle("active", btn.dataset.controlTab === tab);
    }
    for (const panel of controlPanels) {
        panel.hidden = panel.dataset.controlPanel !== tab;
    }
}

function updatePlayerTeamLabel(): void {
    const team = latestTeams.find((t) => t.id === playerTeamId);
    playerTeamEl.textContent = `Player team: ${team ? `${team.name} (#${team.id})` : `Team ${playerTeamId}`}`;
}

function setRunning(next: boolean): void {
    running = next;
    runBtn.classList.toggle("active", running);
    runBtn.textContent = running ? "Running" : "Auto";
    if (!running && timer) {
        window.clearInterval(timer);
        timer = null;
    }
    if (running) {
        const speed = parseInt(speedInput.value, 10) || 900;
        timer = window.setInterval(() => {
            void stepSim();
        }, Math.max(200, speed));
    }
}

function clearLog(): void {
    cancelZoom();
    fleetRenderer?.reset();
    logList.innerHTML = "";
    unitList.innerHTML = "";
    lootList.innerHTML = "";
    beliefList.innerHTML = "";
    beliefMap = null;
    latestUnits = [];
    displayedUnits = [];
    latestLoot = [];
    displayedLoot = [];
    latestBeliefs = [];
    latestTeams = [];
    teamOptionsLocked = false;
    latestAttacks = [];
    latestExits = [];
    latestGridRadius = null;
    gridCellMap = null;
    selectedUnitId = null;
    hoveredCellId = null;
    plannedMoves.clear();
    waypointQueues.clear(); selectedUnits.clear();
    explicitHolds.clear();
    updateViewOptions();
    updatePlayerTeamLabel();
}

function teamById(teamId: TeamId): TeamView | null {
    return latestTeams.find((team) => team.id === teamId) ?? null;
}

function teamName(teamId: TeamId): string {
    return teamById(teamId)?.name ?? `Team ${teamId}`;
}

function teamColor(teamId: TeamId, alpha = 1): string {
    const color = teamById(teamId)?.color ?? { r: 150, g: 160, b: 180 };
    return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

function teamBadge(teamId: TeamId): string {
    const name = teamName(teamId);
    return name.length > 0 ? name[0].toUpperCase() : "?";
}

function unitMaxHp(archetype: UnitView["archetype"]): number {
    if (archetype === "dreadnaught") return 32;
    return 24;
}

function viewOptionValue(teamId: TeamId): string {
    return `team:${teamId}`;
}

function updateViewOptions(): void {
    const active = currentViewMode();
    viewModeSelect.innerHTML = "";
    if (campaignMode) {
        const option = document.createElement("option");
        option.value = viewOptionValue(0); option.textContent = "Player intelligence";
        viewModeSelect.appendChild(option); return;
    }
    const globalOption = document.createElement("option");
    globalOption.value = "global";
    globalOption.textContent = "View: Global";
    viewModeSelect.appendChild(globalOption);
    for (const team of latestTeams) {
        const opt = document.createElement("option");
        opt.value = viewOptionValue(team.id);
        opt.textContent = `View: ${team.name}`;
        viewModeSelect.appendChild(opt);
    }
    if (active !== "global" && latestTeams.some((team) => team.id === active)) {
        viewModeSelect.value = viewOptionValue(active);
    } else if (latestTeams.some((team) => team.id === playerTeamId)) {
        viewModeSelect.value = viewOptionValue(playerTeamId);
    } else {
        viewModeSelect.value = "global";
    }
}

function weaponLineColor(weaponType: WeaponType): string {
    switch (weaponType) {
        case "railgun":
            return "rgba(255, 126, 89, 0.9)";
        case "pulse_laser":
            return "rgba(94, 208, 255, 0.9)";
        default:
            return "rgba(232, 236, 255, 0.75)";
    }
}

function currentViewMode(): ViewMode {
    if (campaignMode) return 0;
    const raw = viewModeSelect.value;
    if (raw.startsWith("team:")) {
        const id = Number(raw.slice("team:".length));
        if (Number.isFinite(id)) {
            return id;
        }
    }
    return "global";
}

function cubeDistanceFromAxial(a: { q: number; r: number }, b: { q: number; r: number }): number {
    const ax = a.q;
    const az = a.r;
    const ay = -ax - az;
    const bx = b.q;
    const bz = b.r;
    const by = -bx - bz;
    return Math.max(Math.abs(ax - bx), Math.abs(ay - by), Math.abs(az - bz));
}

function filterUnitsForView(units: UnitView[], view: ViewMode): UnitView[] {
    if (view === "global") return units;
    const allies = units.filter((unit) => unit.team_id === view);
    const allyVision = allies.filter((unit) => unit.hp > 0);
    return units.filter((unit) => {
        if (unit.team_id === view) return true;
        return allyVision.some((ally) => cubeDistanceFromAxial(ally.pos, unit.pos) <= ally.visible_radius);
    });
}

function filterLootForView(loot: LootView[], units: UnitView[], view: ViewMode): LootView[] {
    if (view === "global") return loot;
    const allyVision = units.filter((unit) => unit.team_id === view && unit.hp > 0);
    return loot.filter((node) =>
        allyVision.some((ally) => cubeDistanceFromAxial(ally.pos, node.pos) <= ally.visible_radius),
    );
}

function renderPerspective(): void {
    const view = currentViewMode();
    displayedUnits = filterUnitsForView(latestUnits, view);
    displayedLoot = filterLootForView(latestLoot, latestUnits, view);
    renderUnits(displayedUnits);
    if(!campaignMode)renderLoot(displayedLoot);
    renderBeliefs(latestBeliefs, view);
    renderGrid();
    updateEndTurnReadyState();
}

function playerUnits(): UnitView[] {
    return latestUnits.filter((u) => u.team_id === playerTeamId && u.hp > 0);
}

function playerUnitsMissingOrders(): UnitView[] {
    return playerUnits()
        .filter((u) => !plannedMoves.has(u.id) && !explicitHolds.has(u.id))
        .sort((a, b) => a.id - b.id);
}

function focusUnitInGrid(unit: UnitView): void {
    cancelZoom();
    if (!gridBaseView) return;
    const target = axialToPixel(unit.pos.q, unit.pos.r, HEX_SIZE);
    const baseCenterX = gridBaseView.x + gridBaseView.width / 2;
    const baseCenterY = gridBaseView.y + gridBaseView.height / 2;
    gridCamera.panX = target.x - baseCenterX;
    gridCamera.panY = target.y - baseCenterY;
    applyGridCamera();
}

function nextUnorderedUnitFromSelection(): UnitView | null {
    const missing = playerUnitsMissingOrders();
    if (missing.length === 0) return null;
    if (selectedUnitId == null) return missing[0];
    const idx = missing.findIndex((u) => u.id === selectedUnitId);
    if (idx < 0 || idx === missing.length - 1) return missing[0];
    return missing[idx + 1];
}

function updateEndTurnReadyState(): void {
    const ready = simInitialized && playerUnits().length > 0;
    stepBtn.classList.toggle("ready", ready);
    const idleButton=document.getElementById("cycleIdleBtn") as HTMLButtonElement|null;
    if(idleButton){const count=playerUnits().filter(u=>!plannedMoves.has(u.id)).length;idleButton.textContent=`Idle ships: ${count}${coarsePointer.matches?"":" (Tab)"}`;idleButton.disabled=!simInitialized||count===0;}
}

function selectedPlayerUnit(): UnitView | null {
    if (selectedUnitId == null) return null;
    return latestUnits.find((u) => u.id === selectedUnitId && u.team_id === playerTeamId && u.hp > 0) ?? null;
}

function validMoveTargetsFor(unit: UnitView): Set<string> {
    const occupied = new Set(
        (campaignMode ? displayedUnits : latestUnits)
            .filter((u) => u.hp > 0 && u.id !== unit.id)
            .map((u) => u.pos.id),
    );
    const targets = new Set<string>();
    if (!gridCellMap) return targets;
    for (const [cellId, cell] of gridCellMap.entries()) {
        if (occupied.has(cellId)) continue;
        const d = cubeDistanceFromAxial(unit.pos, { q: cell.q, r: cell.r });
        if (d >= 1 && d <= unit.movement_range) {
            targets.add(cellId);
        }
    }
    return targets;
}

function visibleCellsForUnits(teamId: TeamId, units: UnitView[]): Set<string> {
    const visible = new Set<string>();
    for (const ally of units.filter((u) => u.team_id === teamId && u.hp > 0)) {
        for (const [cellId, cell] of gridCellMap?.entries() ?? []) {
            const d = cubeDistanceFromAxial(ally.pos, { q: cell.q, r: cell.r });
            if (d <= ally.visible_radius) {
                visible.add(cellId);
            }
        }
    }
    return visible;
}

function visibleCellsFor(teamId: TeamId): Set<string> {
    return visibleCellsForUnits(teamId, latestUnits);
}

function unitRenderAxial(unit: UnitView): { q: number; r: number } {
    return playbackMotion.get(unit.id) ?? { q: unit.pos.q, r: unit.pos.r };
}

function pushDeathMarker(q: number, r: number): void {
    deathMarkers.push({ q, r, expiresAt: performance.now() + 380 });
    if (deathMarkerFrame != null) return;
    const tick = () => {
        deathMarkers = deathMarkers.filter((m) => m.expiresAt > performance.now());
        renderGrid();
        if (deathMarkers.length > 0) {
            deathMarkerFrame = window.requestAnimationFrame(tick);
        } else {
            deathMarkerFrame = null;
        }
    };
    deathMarkerFrame = window.requestAnimationFrame(tick);
}

async function animateMoveEventsBatch(
    moves: Array<{ unit_id: number; from: { q: number; r: number }; to: { q: number; r: number } }>,
): Promise<void> {
    if (moves.length === 0) return;
    const durationMs = fleetRenderer ? 900 : 220;
    const startTime = performance.now();
    await new Promise<void>((resolve) => {
        const tick = (now: number) => {
            const t = Math.max(0, Math.min(1, (now - startTime) / durationMs));
            for (const move of moves) {
                const scout = latestUnits.find(u=>u.id===move.unit_id)?.archetype === 'scout';
                const progress = fleetRenderer ? (scout ? Math.min(1,t*1.5) : t) : t;
                const eased = fleetRenderer ? progress*progress*(3-2*progress) : progress;
                playbackMotion.set(move.unit_id, {
                    q: move.from.q + (move.to.q - move.from.q) * eased,
                    r: move.from.r + (move.to.r - move.from.r) * eased,
                });
            }
            if(fleetRenderer)updateBabylonFleet();else renderGrid();
            if (t < 1) {
                window.requestAnimationFrame(tick);
            } else {
                for (const move of moves) {
                    playbackMotion.delete(move.unit_id);
                }
                resolve();
            }
        };
        window.requestAnimationFrame(tick);
    });
}

async function animateTurnResolution(
    log: TurnLog,
    previousUnits: UnitView[],
    previousUnitPositions: Map<number, { q: number; r: number; cellId: string }>,
): Promise<void> {
    const events = log.events ?? [];
    if (events.length === 0) return;
    const viewMode = currentViewMode();
    const previousVisible = viewMode === "global" ? null : visibleCellsForUnits(viewMode, previousUnits);
    const currentVisible = viewMode === "global" ? null : visibleCellsForUnits(viewMode, latestUnits);

    const moveByUnit = new Map<number, { from: { id: string; q: number; r: number }; to: { id: string; q: number; r: number } }>();
    for (const event of events) {
        if (event.type !== "unit_moved") continue;
        const existing = moveByUnit.get(event.unit_id);
        if (!existing) {
            moveByUnit.set(event.unit_id, { from: event.from, to: event.to });
        } else {
            existing.to = event.to;
        }
    }

    const visibleMoves = [...moveByUnit.entries()]
        .map(([unit_id, move]) => ({ unit_id, move }))
        .filter(({ move }) => {
            if (!previousVisible || !currentVisible) return false;
            const fromVisible = previousVisible.has(move.from.id);
            const toVisible = currentVisible.has(move.to.id);
            return fleetRenderer ? fromVisible : fromVisible || toVisible;
        })
        .map(({ unit_id, move }) => ({
            unit_id,
            from: { q: move.from.q, r: move.from.r },
            to: { q: move.to.q, r: move.to.r },
        }));
    await animateMoveEventsBatch(visibleMoves);

    const destroyedIds = events
        .filter((e): e is Extract<SimEvent, { type: "unit_destroyed" }> => e.type === "unit_destroyed")
        .map((e) => e.unit_id);
    for (const unitId of destroyedIds) {
        const pos = previousUnitPositions.get(unitId);
        if (!pos) continue;
        if (previousVisible && currentVisible) {
            const wasVisible = previousVisible.has(pos.cellId);
            const nowVisible = currentVisible.has(pos.cellId);
            if (!wasVisible && !nowVisible) continue;
        } else {
            continue;
        }
        pushDeathMarker(pos.q, pos.r);
        await new Promise((resolve) => window.setTimeout(resolve, 120));
    }
    renderGrid();
}

function cellContentsSummary(cellId: string): string {
    const coord = gridCellMap?.get(cellId);
    const where = coord ? `(${coord.q},${coord.r})` : `cell ${cellId}`;
    if (campaignMode && !visibleCellsFor(0).has(cellId)) return `${where} | unconfirmed intelligence`;
    const aliveUnits = (campaignMode ? displayedUnits : latestUnits).filter((u) => u.hp > 0 && u.pos.id === cellId);
    const unclaimedLoot = (campaignMode ? displayedLoot : latestLoot).filter((l) => !l.claimed && l.pos.id === cellId);
    const exits = latestExits.filter((e) => e.pos.id === cellId);

    const unitPart =
        aliveUnits.length > 0
            ? `units: ${aliveUnits.map((u) => `#${u.id} ${teamName(u.team_id)}`).join(", ")}`
            : "units: none";
    const lootPart =
        unclaimedLoot.length > 0
            ? `loot: ${unclaimedLoot.map((l) => `#${l.id}(+${l.value})`).join(", ")}`
            : "loot: none";
    const exitPart = exits.length > 0 ? `exit: #${exits.map((e) => e.id).join(",#")}` : "exit: none";
    return `${where} | ${unitPart} | ${lootPart} | ${exitPart}`;
}

function buildPlayerTurnIntent(): TeamTurnIntent {
    const unit_intents: UnitIntent[] = playerUnits().map((unit) => {
        const toCellId = plannedMoves.get(unit.id);
        if (toCellId != null) {
            return { type: "move", unit_id: unit.id, to_cell_id: toCellId };
        }
        if (explicitHolds.has(unit.id)) {
            return { type: "hold", unit_id: unit.id };
        }
        return { type: "hold", unit_id: unit.id };
    });
    return { unit_intents };
}

function selectUnit(unitId: number, additive = false): void {
    if (resolvingTurn || !playerUnits().some(u=>u.id===unitId)) return;
    if (!additive) selectedUnits.clear();
    if (additive && selectedUnits.has(unitId)) selectedUnits.delete(unitId); else selectedUnits.add(unitId);
    selectedUnitId = [...selectedUnits][0] ?? null;
    updateStatus(`${selectedUnits.size} ships selected. Right-click destination; Shift-right-click adds a waypoint.`);
    renderPerspective();
}

function selectUnitIfOwned(unitId: number): void {
    const unit = latestUnits.find((u) => u.id === unitId && u.hp > 0);
    if (!unit) {
        updateStatus(`Unit ${unitId} is unavailable.`);
        return;
    }
    if (unit.team_id !== playerTeamId) {
        updateStatus(`Unit ${unitId} belongs to ${teamName(unit.team_id)}. You control ${teamName(playerTeamId)}.`);
        return;
    }
    selectUnit(unitId);
}

function planMoveForSelectedUnit(cellId: string, append = false): void {
    if (resolvingTurn || !simInitialized) return;
    const destination = gridCellMap?.get(cellId);
    const units = playerUnits().filter(u=>selectedUnits.has(u.id)).sort((a,b)=>a.id-b.id);
    if (!destination || !units.length) { updateStatus("Select friendly ships first."); return; }
    const exit = latestExits.some(e=>e.pos.id===cellId);
    const reserved = new Set<string>();
    const occupied = new Set(displayedUnits.filter(u=>u.hp>0&&!selectedUnits.has(u.id)).map(u=>u.pos.id));
    for (const unit of units) {
        // Exits remove ships from play, so all may use the same exit.
        const candidates = [...gridCellMap!.entries()].filter(([id])=>!reserved.has(id)&&!occupied.has(id))
            .sort((a,b)=>cubeDistanceFromAxial(a[1],destination)-cubeDistanceFromAxial(b[1],destination)
                || cubeDistanceFromAxial(a[1],unit.pos)-cubeDistanceFromAxial(b[1],unit.pos) || a[0].localeCompare(b[0]));
        const target = exit || units.length===1 ? cellId : candidates[0]?.[0];
        if (!target) continue;
        reserved.add(target);
        const queue = append ? [...(waypointQueues.get(unit.id)??[])] : [];
        const id = Number(target);
        if ((queue.at(-1)??Number(unit.pos.id))!==id) queue.push(id);
        if (queue.length) { waypointQueues.set(unit.id,queue); plannedMoves.set(unit.id,queue[0]); }
        else { waypointQueues.delete(unit.id); plannedMoves.delete(unit.id); }
        explicitHolds.delete(unit.id);
    }
    updateStatus(`${units.length} ships: ${append?"waypoint appended":"destination ordered"}. Orders continue each turn.`);
    renderPerspective();
}

function setHoldForSelectedUnit(): void {
    if (resolvingTurn) return;
    if (!selectedUnits.size) { updateStatus("Select friendly ships first."); return; }
    for (const id of selectedUnits) { waypointQueues.delete(id); plannedMoves.delete(id); explicitHolds.add(id); }
    updateStatus(`Cancelled movement for ${selectedUnits.size} ships.`);
    renderPerspective();
}

function axialToPixel(q: number, r: number, size: number): { x: number; y: number } {
    const x = size * Math.sqrt(3) * (q + r / 2);
    const y = size * 1.5 * r;
    return { x, y };
}

function hexPoints(x: number, y: number, size: number): string {
    const points: string[] = [];
    for (let i = 0; i < 6; i += 1) {
        const angle = ((60 * i - 30) * Math.PI) / 180;
        const px = x + size * Math.cos(angle);
        const py = y + size * Math.sin(angle);
        points.push(`${px.toFixed(2)},${py.toFixed(2)}`);
    }
    return points.join(" ");
}

function regularPolygonPoints(x: number, y: number, size: number, sides: number, rotateDeg = -90): string {
    const points: string[] = [];
    for (let i = 0; i < sides; i += 1) {
        const angle = ((360 / sides) * i + rotateDeg) * (Math.PI / 180);
        const px = x + size * Math.cos(angle);
        const py = y + size * Math.sin(angle);
        points.push(`${px.toFixed(2)},${py.toFixed(2)}`);
    }
    return points.join(" ");
}

function directionalTrianglePoints(x: number, y: number, size: number, angleRad: number): string {
    const tipX = x + Math.cos(angleRad) * size;
    const tipY = y + Math.sin(angleRad) * size;
    const leftX = x + Math.cos(angleRad + (2.45 * Math.PI) / 3) * size * 0.82;
    const leftY = y + Math.sin(angleRad + (2.45 * Math.PI) / 3) * size * 0.82;
    const rightX = x + Math.cos(angleRad - (2.45 * Math.PI) / 3) * size * 0.82;
    const rightY = y + Math.sin(angleRad - (2.45 * Math.PI) / 3) * size * 0.82;
    return `${tipX.toFixed(2)},${tipY.toFixed(2)} ${leftX.toFixed(2)},${leftY.toFixed(2)} ${rightX.toFixed(2)},${rightY.toFixed(2)}`;
}

function clearSvg(svg: SVGSVGElement): void {
    while (svg.firstChild) {
        svg.removeChild(svg.firstChild);
    }
}

function currentSvgViewBox(): { x: number; y: number; width: number; height: number } | null {
    const attr = gridSvg.getAttribute("viewBox");
    if (!attr) return null;
    const values = attr
        .split(/\s+/)
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value));
    if (values.length !== 4) return null;
    const [x, y, width, height] = values;
    return { x, y, width, height };
}

function applyGridCamera(): void {
    if (!gridBaseView) return;
    const zoom = clampZoom(gridCamera.zoom);
    gridCamera.zoom = zoom;
    const base = gridBaseView;
    const width = base.width / zoom;
    const height = base.height / zoom;
    const centerX = base.x + base.width / 2 + gridCamera.panX;
    const centerY = base.y + base.height / 2 + gridCamera.panY;
    const x = centerX - width / 2;
    const y = centerY - height / 2;
    gridSvg.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
    fleetRenderer?.setView({x,y,width,height});
    if(fleetRenderer){gridSvg.dataset.zoom=String(zoom);gridSvg.style.setProperty("--grid-detail",String(Math.max(.12,Math.min(1,2/zoom))));gridSvg.style.setProperty("--hud-detail",String(Math.max(0,Math.min(1,(12-zoom)/8))));}
}

function zoomGridAt(clientX:number,clientY:number,scale:number,smooth=false):void {
    if(!gridBaseView)return;
    const matrix=gridSvg.getScreenCTM();
    if(!matrix)return;
    const anchor=new DOMPoint(clientX,clientY).matrixTransform(matrix.inverse());
    const base=gridBaseView;
    const cx=base.x+base.width/2+gridCamera.panX,cy=base.y+base.height/2+gridCamera.panY;
    const initial=gridCamera.zoom;
    const target=clampZoom((smooth?(zoomTarget??initial):initial)*scale);
    cancelZoom();
    if(Math.abs(target-initial)<1e-6)return;
    const apply=(z:number)=>{
        gridCamera.zoom=z;
        // Keep the same world point beneath the cursor despite letterboxing.
        gridCamera.panX=anchor.x+(cx-anchor.x)*initial/z-(base.x+base.width/2);
        gridCamera.panY=anchor.y+(cy-anchor.y)*initial/z-(base.y+base.height/2);
        applyGridCamera();
    };
    if(!smooth||!fleetRenderer){apply(target);return;}
    zoomTarget=target;
    const start=performance.now();
    const tick=(now:number)=>{
        const t=Math.max(0,Math.min(1,(now-start)/180)),e=1-Math.pow(1-t,3);
        apply(Math.exp(Math.log(initial)+(Math.log(target)-Math.log(initial))*e));
        if(t<1)zoomFrame=requestAnimationFrame(tick);else{zoomFrame=0;zoomTarget=null;}
    };
    zoomFrame=requestAnimationFrame(tick);
}

function setupGridInteractions(): void {
    if (gridInteractionsBound) return;
    gridInteractionsBound=true; gridSvg.style.touchAction="none";
    let drag: {id:number;x:number;y:number;lastX:number;lastY:number;pan:boolean;add:boolean;started:boolean}|null=null;
    const touches=new Map<number,{x:number;y:number}>();
    let multiTouch=false;
    const marquee=document.createElement("div");
    Object.assign(marquee.style,{position:"fixed",border:"1px solid #5ed0ff",background:"rgba(94,208,255,.14)",pointerEvents:"none",zIndex:"100",display:"none"});
    document.body.appendChild(marquee);
    gridSvg.addEventListener("contextmenu",e=>e.preventDefault());
    gridSvg.addEventListener("pointerdown",e=>{
        if(resolvingTurn || (e.button!==0&&e.button!==1))return;
        cancelZoom();
        if(e.pointerType==="touch") {
            touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
            if(touches.size>1){multiTouch=true;drag=null;marquee.style.display="none";suppressGridClick=true;return;}
        }
        suppressGridClick=false;
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,pan:e.button===1||e.altKey||(e.pointerType==="touch"&&!touchBoxSelect),add:e.shiftKey,started:false};
        if(e.button===1)e.preventDefault();
    });
    gridSvg.addEventListener("pointermove",e=>{
        if(e.pointerType==="touch"&&touches.has(e.pointerId)) {
            const previous=[...touches.values()];
            touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
            if(multiTouch){
                const next=[...touches.values()];
                if(previous.length===2&&next.length===2){
                    const midpoint=(p:{x:number;y:number}[])=>({x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2});
                    const distance=(p:{x:number;y:number}[])=>Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
                    const a=midpoint(previous),b=midpoint(next),d=distance(previous);
                    const matrix=gridSvg.getScreenCTM();
                    if(matrix){const inv=matrix.inverse(),p=new DOMPoint(a.x,a.y).matrixTransform(inv),q=new DOMPoint(b.x,b.y).matrixTransform(inv);gridCamera.panX+=p.x-q.x;gridCamera.panY+=p.y-q.y;applyGridCamera();}
                    if(d>0)zoomGridAt(b.x,b.y,distance(next)/d);
                }
                return;
            }
        }
        if(!drag||drag.id!==e.pointerId)return;
        if(!drag.started){
            if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<GRID_DRAG_THRESHOLD_PX)return;
            drag.started=true; suppressGridClick=true;gridSvg.setPointerCapture(e.pointerId);
        }
        if(drag.pan){
            const rect=gridSvg.getBoundingClientRect(),view=currentSvgViewBox();
            if(view&&rect.width&&rect.height){const scale=Math.min(rect.width/view.width,rect.height/view.height);gridCamera.panX-=(e.clientX-drag.lastX)/scale;gridCamera.panY-=(e.clientY-drag.lastY)/scale;applyGridCamera();}
        }else Object.assign(marquee.style,{display:"block",left:Math.min(drag.x,e.clientX)+"px",top:Math.min(drag.y,e.clientY)+"px",width:Math.abs(e.clientX-drag.x)+"px",height:Math.abs(e.clientY-drag.y)+"px"});
        drag.lastX=e.clientX;drag.lastY=e.clientY;
    });
    const finish=(e:PointerEvent)=>{
        if(e.pointerType==="touch"){
            touches.delete(e.pointerId);
            if(multiTouch){lastTouchGesture=performance.now();if(!touches.size){multiTouch=false;suppressGridClick=false;}return;}
        }
        if(!drag||drag.id!==e.pointerId)return;
        const d=drag;drag=null;marquee.style.display="none";
        if(d.started&&e.pointerType==="touch")lastTouchGesture=performance.now();
        if(gridSvg.hasPointerCapture(e.pointerId))gridSvg.releasePointerCapture(e.pointerId);
        if(d.started&&!d.pan&&e.type==="pointerup"){
            if(!d.add)selectedUnits.clear();
            const matrix=gridSvg.getScreenCTM();
            if(matrix)for(const unit of playerUnits()){
                const p=axialToPixel(unit.pos.q,unit.pos.r,HEX_SIZE);
                const screen=new DOMPoint(p.x,p.y).matrixTransform(matrix);
                if(screen.x>=Math.min(d.x,e.clientX)&&screen.x<=Math.max(d.x,e.clientX)&&screen.y>=Math.min(d.y,e.clientY)&&screen.y<=Math.max(d.y,e.clientY))selectedUnits.add(unit.id);
            }
            selectedUnitId=[...selectedUnits][0]??null;
            if(e.pointerType==="touch"){touchBoxSelect=false;setTouchMode("touchSelectBtn",false);}
            updateStatus(`${selectedUnits.size} friendly ships selected.`);renderPerspective();
        }
        if(d.started)setTimeout(()=>{suppressGridClick=false},0);
    };
    gridSvg.addEventListener("pointerup",finish);gridSvg.addEventListener("pointercancel",finish);
    gridWrap.addEventListener("wheel",e=>{
        e.preventDefault();
        // Ordinary wheel/trackpad scrolling pans on both axes. Browser pinch gestures carry ctrlKey.
        const unit=e.deltaMode===1?16:e.deltaMode===2?gridSvg.clientHeight:1;
        const dx=e.deltaX*unit,dy=e.deltaY*unit;
        if(e.ctrlKey||e.metaKey){const factor=fleetRenderer?Math.exp(-Math.max(-240,Math.min(240,dy))*.003):(dy<0?GRID_ZOOM_STEP:1/GRID_ZOOM_STEP);zoomGridAt(e.clientX,e.clientY,factor,!!fleetRenderer);return;}
        cancelZoom();
        const view=currentSvgViewBox(),rect=gridSvg.getBoundingClientRect();
        if(view&&rect.width&&rect.height){const scale=Math.min(rect.width/view.width,rect.height/view.height);gridCamera.panX+=dx/scale;gridCamera.panY+=dy/scale;applyGridCamera();}
    },{passive:false});
}

function renderGrid(): void {
    if (!wasmReady) return;
    const radius = latestGridRadius ?? 6;
    if(!cachedGrid || cachedGrid.radius!==radius)cachedGrid=JSON.parse(hex_window(0,0,radius)) as HexGrid;
    const grid=cachedGrid;
    gridCellMap = new Map(
        grid.cells.map((cell) => [cell.id, { q: cell.q, r: cell.r, x: cell.x, y: cell.y, z: cell.z }]),
    );

    clearSvg(gridSvg);
    const positions = grid.cells.map((cell) => ({
        cell,
        ...axialToPixel(cell.q, cell.r, HEX_SIZE),
    }));
    const xs = positions.map((pos) => pos.x);
    const ys = positions.map((pos) => pos.y);
    const minX = Math.min(...xs) - HEX_SIZE * 1.4;
    const maxX = Math.max(...xs) + HEX_SIZE * 1.4;
    const minY = Math.min(...ys) - HEX_SIZE * 1.4;
    const maxY = Math.max(...ys) + HEX_SIZE * 1.4;
    gridBaseView = {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
    };
    applyGridCamera();

    const svgNs = "http://www.w3.org/2000/svg";
    const viewMode = currentViewMode();
    const visibleCells = viewMode === "global" ? null : visibleCellsFor(viewMode);
    const selected = selectedPlayerUnit();
    const validTargets = selected ? validMoveTargetsFor(selected) : new Set<string>();
    const posByCellId = new Map(positions.map((p) => [p.cell.id, p]));
    for (const pos of positions) {
        const belief = beliefMap?.get(pos.cell.id);
        const lootBelief = belief?.loot ?? 0;
        const teamSignal = belief?.teamSignal ?? new Map<TeamId, number>();
        const isVisible = visibleCells == null || visibleCells.has(pos.cell.id);
        const fill = isVisible ? "rgba(12, 18, 32, 0.8)" : beliefFogFill(lootBelief, teamSignal);
        const poly = document.createElementNS(svgNs, "polygon");
        poly.setAttribute("points", hexPoints(pos.x, pos.y, HEX_SIZE));
        poly.dataset.cellId = pos.cell.id;
        poly.setAttribute("fill", fill);
        if(fleetRenderer) {poly.setAttribute("fill-opacity",isVisible?".16":".63");poly.style.strokeOpacity="var(--grid-detail,1)";poly.setAttribute("vector-effect","non-scaling-stroke");}
        const isValidTarget = validTargets.has(pos.cell.id);
        const isHovered = hoveredCellId === pos.cell.id;
        poly.setAttribute(
            "stroke",
            isHovered
                ? "rgba(232, 236, 255, 0.95)"
                : isValidTarget
                  ? "rgba(244, 201, 122, 0.95)"
                  : isVisible
                    ? "rgba(94, 208, 255, 0.35)"
                    : "rgba(36, 52, 76, 0.65)",
        );
        poly.setAttribute("stroke-width", isHovered ? "2.2" : isValidTarget ? "1.9" : "1");
        poly.style.cursor = "pointer";
        // No full-grid redraw on hover: pointer targets must remain stable during drag.
        poly.addEventListener("click", (event) => {
            if (suppressGridClick || resolvingTurn || performance.now()-lastTouchGesture<350&&lastTouchGesture>0) return;
            if(fleetRenderer){
                const matrix=gridSvg.getScreenCTM();
                const nearest=matrix?playerUnits().map(unit=>{
                    const p=axialToPixel(unit.pos.q,unit.pos.r,HEX_SIZE),screen=new DOMPoint(p.x,p.y).matrixTransform(matrix);
                    return {unit,d:Math.hypot(screen.x-event.clientX,screen.y-event.clientY)};
                }).filter(p=>p.d<=12).sort((a,b)=>a.d-b.d)[0]:null;
                if(nearest){selectUnit(nearest.unit.id,event.shiftKey);return;}
            }
            const clickedPlayerUnit = latestUnits.find(
                (u) => u.team_id === playerTeamId && u.hp > 0 && u.pos.id === pos.cell.id,
            );
            if (clickedPlayerUnit) {
                selectUnit(clickedPlayerUnit.id,event.shiftKey);
                return;
            }
            if (selectedUnits.size) planMoveForSelectedUnit(pos.cell.id,event.shiftKey||touchQueue);
            else { selectedUnits.clear(); selectedUnitId=null; renderPerspective(); }
        });
        poly.addEventListener("contextmenu", event => { event.preventDefault(); if(!coarsePointer.matches)planMoveForSelectedUnit(pos.cell.id,event.shiftKey||touchQueue); });
        gridSvg.appendChild(poly);
    }

    if (visibleCells != null) {
        const visiblePos = [...visibleCells]
            .map((id) => posByCellId.get(id))
            .filter((p): p is (typeof positions)[number] => p != null);
        const hiddenCandidates = positions
            .filter((p) => !visibleCells.has(p.cell.id))
            .map((p) => {
                const belief = beliefMap?.get(p.cell.id);
                const loot = belief?.loot ?? 0;
                const enemy = Math.max(...(belief ? [...belief.teamSignal.values()] : [0]));
                return { pos: p, loot, enemy, score: Math.max(loot, enemy) };
            })
            .filter((c) => c.score >= 0.06)
            .sort((a, b) => b.score - a.score)
            .slice(0, 60);

        for (const candidate of hiddenCandidates) {
            let nearestVisible: (typeof positions)[number] | null = null;
            let nearestDist = Number.POSITIVE_INFINITY;
            for (const vp of visiblePos) {
                const d = cubeDistanceFromAxial(candidate.pos.cell, vp.cell);
                if (d < nearestDist) {
                    nearestDist = d;
                    nearestVisible = vp;
                }
            }
            if (!nearestVisible || nearestDist > 2) continue;

            const dx = candidate.pos.x - nearestVisible.x;
            const dy = candidate.pos.y - nearestVisible.y;
            const angle = Math.atan2(dy, dx);
            const strength = Math.max(0.06, Math.min(1, candidate.score));
            const sizeScale = 0.42 + strength * 0.9;
            const alpha = 0.82;
            // Push marker beyond the visible cell edge into fog space.
            const hintX = nearestVisible.x + Math.cos(angle) * HEX_SIZE * 1.08;
            const hintY = nearestVisible.y + Math.sin(angle) * HEX_SIZE * 1.08;
            const hint = document.createElementNS(svgNs, "polygon");
            hint.setAttribute("points", directionalTrianglePoints(hintX, hintY, HEX_SIZE * 0.16 * sizeScale, angle));
            if (candidate.enemy >= candidate.loot) {
                hint.setAttribute("fill", `rgba(242, 99, 99, ${alpha.toFixed(2)})`);
            } else {
                hint.setAttribute("fill", `rgba(244, 201, 122, ${alpha.toFixed(2)})`);
            }
            hint.style.pointerEvents = "none";
            gridSvg.appendChild(hint);
        }
    }

    const plannedCells = new Set<number>([...waypointQueues.values()].flat());
    for (const plannedCell of plannedCells) {
        const coord = gridCellMap?.get(plannedCell.toString());
        if (!coord) continue;
        const { x, y } = axialToPixel(coord.q, coord.r, HEX_SIZE);
        const marker = document.createElementNS(svgNs, "circle");
        marker.setAttribute("cx", x.toString());
        marker.setAttribute("cy", y.toString());
        marker.setAttribute("r", (HEX_SIZE * 0.18).toString());
        marker.setAttribute("fill", "rgba(94, 208, 255, 0.95)");
        marker.setAttribute("stroke", "rgba(6, 26, 39, 0.95)");
        marker.setAttribute("stroke-width", "1.2");
        marker.style.pointerEvents = "none";
        gridSvg.appendChild(marker);
    }

    // Subsequent waypoints, drawn from the preceding destination.
    for (const queue of waypointQueues.values()) for(let i=1;i<queue.length;i++) {
        const a=gridCellMap?.get(String(queue[i-1])), b=gridCellMap?.get(String(queue[i])); if(!a||!b)continue;
        const from=axialToPixel(a.q,a.r,HEX_SIZE),to=axialToPixel(b.q,b.r,HEX_SIZE);
        const line=document.createElementNS(svgNs,"line");
        for(const [k,v] of Object.entries({x1:from.x,y1:from.y,x2:to.x,y2:to.y,stroke:"#5ed0ff","stroke-width":1.5,"stroke-dasharray":"3 4"}))line.setAttribute(k,String(v));
        line.style.pointerEvents="none";gridSvg.appendChild(line);
    }
    // Planned move arrows.
    for (const [unitId, toCellId] of plannedMoves.entries()) {
        const unit = latestUnits.find((u) => u.id === unitId);
        const toCoord = gridCellMap?.get(toCellId.toString());
        if (!unit || !toCoord) continue;
        const from = axialToPixel(unit.pos.q, unit.pos.r, HEX_SIZE);
        const to = axialToPixel(toCoord.q, toCoord.r, HEX_SIZE);
        const line = document.createElementNS(svgNs, "line");
        line.setAttribute("x1", from.x.toString());
        line.setAttribute("y1", from.y.toString());
        line.setAttribute("x2", to.x.toString());
        line.setAttribute("y2", to.y.toString());
        line.setAttribute("stroke", "rgba(244, 201, 122, 0.95)");
        line.setAttribute("stroke-width", "2.2");
        line.setAttribute("stroke-dasharray", "5 3");
        line.style.pointerEvents = "none";
        gridSvg.appendChild(line);

        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        const tipX = to.x;
        const tipY = to.y;
        const leftX = tipX - 7 * Math.cos(angle - Math.PI / 7);
        const leftY = tipY - 7 * Math.sin(angle - Math.PI / 7);
        const rightX = tipX - 7 * Math.cos(angle + Math.PI / 7);
        const rightY = tipY - 7 * Math.sin(angle + Math.PI / 7);
        const head = document.createElementNS(svgNs, "polygon");
        head.setAttribute(
            "points",
            `${tipX.toFixed(2)},${tipY.toFixed(2)} ${leftX.toFixed(2)},${leftY.toFixed(2)} ${rightX.toFixed(2)},${rightY.toFixed(2)}`,
        );
        head.setAttribute("fill", "rgba(244, 201, 122, 0.95)");
        head.style.pointerEvents = "none";
        gridSvg.appendChild(head);
    }

    for (const loot of displayedLoot.filter((node) => !node.claimed)) {
        const { x, y } = axialToPixel(loot.pos.q, loot.pos.r, HEX_SIZE);
        const marker = document.createElementNS(svgNs, "polygon");
        marker.setAttribute("points", regularPolygonPoints(x, y, HEX_SIZE * 0.28, 4, 45));
        marker.setAttribute("fill", "rgba(244, 201, 122, 0.95)");
        marker.setAttribute("stroke", "rgba(35, 23, 8, 0.95)");
        marker.setAttribute("stroke-width", "1.4");
        marker.style.pointerEvents = "none";
        gridSvg.appendChild(marker);
    }

    for (const exit of latestExits) {
        const { x, y } = axialToPixel(exit.pos.q, exit.pos.r, HEX_SIZE);
        const marker = document.createElementNS(svgNs, "polygon");
        marker.setAttribute("points", regularPolygonPoints(x, y, HEX_SIZE * 0.34, 3, 90));
        marker.setAttribute("fill", "rgba(129, 236, 162, 0.95)");
        marker.setAttribute("stroke", "rgba(12, 57, 26, 0.95)");
        marker.setAttribute("stroke-width", "1.6");
        marker.style.pointerEvents = "none";
        gridSvg.appendChild(marker);
    }

    const unitById = new Map(displayedUnits.map((unit) => [unit.id, unit]));
    for (const attack of latestAttacks) {
        const attacker = unitById.get(attack.attackerId);
        const target = unitById.get(attack.targetId);
        if (!attacker || !target) {
            continue;
        }
        const attackerPos = unitRenderAxial(attacker);
        const targetPos = unitRenderAxial(target);
        const from = axialToPixel(attackerPos.q, attackerPos.r, HEX_SIZE);
        const to = axialToPixel(targetPos.q, targetPos.r, HEX_SIZE);
        const line = document.createElementNS(svgNs, "line");
        line.setAttribute("x1", from.x.toString());
        line.setAttribute("y1", from.y.toString());
        line.setAttribute("x2", to.x.toString());
        line.setAttribute("y2", to.y.toString());
        line.setAttribute("stroke", weaponLineColor(attack.weaponType));
        line.setAttribute("stroke-width", attack.hit ? "2.4" : "1.6");
        if (!attack.hit) {
            line.setAttribute("stroke-dasharray", "4 3");
            line.setAttribute("opacity", "0.75");
        }
        line.style.pointerEvents = "none";
        gridSvg.appendChild(line);
    }

    for (const unit of displayedUnits) {
        const renderedPos = unitRenderAxial(unit);
        const { x, y } = axialToPixel(renderedPos.q, renderedPos.r, HEX_SIZE);
        const dead = unit.hp <= 0;
        if (unit.team_id===playerTeamId && !dead) {
            const anchor=document.createElementNS(svgNs,"circle");
            anchor.setAttribute("cx",String(x));anchor.setAttribute("cy",String(y));anchor.setAttribute("r","2");anchor.setAttribute("fill","none");anchor.style.pointerEvents="none";anchor.dataset.ownUnit=String(unit.id);anchor.dataset.q=String(unit.pos.q);anchor.dataset.r=String(unit.pos.r);anchor.dataset.cellId=unit.pos.id;anchor.dataset.selected=String(selectedUnits.has(unit.id));anchor.dataset.queue=JSON.stringify(waypointQueues.get(unit.id)??[]);gridSvg.appendChild(anchor);
        }
        const color = dead ? "#8b94a1" : teamColor(unit.team_id, 0.95);
        const fill = dead ? "rgba(95, 103, 118, 0.45)" : teamColor(unit.team_id, 0.38);
        const strokeWidth = dead ? "1.6" : "2";

        const hpMax = Math.max(1, campaignUI?.deployment?.ships.find(s => s.unit_id === unit.id)?.max_hp ?? unitMaxHp(unit.archetype));
        const hpRatio = Math.max(0, Math.min(1, unit.hp / hpMax));
        const hpBarWidth = HEX_SIZE * 0.92;
        const hpBarHeight = 2.8;
        const hpBarX = x - hpBarWidth / 2;
        const hpBarY = y - HEX_SIZE * 0.78;

        const hpBg = document.createElementNS(svgNs, "rect");
        if(fleetRenderer)hpBg.classList.add("ship-hud");
        hpBg.setAttribute("x", hpBarX.toFixed(2));
        hpBg.setAttribute("y", hpBarY.toFixed(2));
        hpBg.setAttribute("width", hpBarWidth.toFixed(2));
        hpBg.setAttribute("height", hpBarHeight.toFixed(2));
        hpBg.setAttribute("rx", "1.1");
        hpBg.setAttribute("fill", "rgba(0, 0, 0, 0.52)");
        hpBg.setAttribute("stroke", "rgba(232, 236, 255, 0.32)");
        hpBg.setAttribute("stroke-width", "0.4");
        hpBg.style.pointerEvents = "none";
        gridSvg.appendChild(hpBg);

        const hpFg = document.createElementNS(svgNs, "rect");
        if(fleetRenderer)hpFg.classList.add("ship-hud");
        hpFg.setAttribute("x", hpBarX.toFixed(2));
        hpFg.setAttribute("y", hpBarY.toFixed(2));
        hpFg.setAttribute("width", (hpBarWidth * hpRatio).toFixed(2));
        hpFg.setAttribute("height", hpBarHeight.toFixed(2));
        hpFg.setAttribute("rx", "1.1");
        hpFg.setAttribute(
            "fill",
            hpRatio > 0.66 ? "rgba(129, 236, 162, 0.95)" : hpRatio > 0.33 ? "rgba(244, 201, 122, 0.95)" : "rgba(242, 99, 99, 0.95)",
        );
        hpFg.style.pointerEvents = "none";
        gridSvg.appendChild(hpFg);

        // Discrete inventory pips below the unit body.
        const slots = Math.max(0, unit.inventory_slots);
        if (slots > 0) {
            const gap = 1.2;
            const maxWidth = HEX_SIZE * 0.96;
            const pip = Math.max(1.8, Math.min(4.2, (maxWidth - (slots - 1) * gap) / slots));
            const totalWidth = slots * pip + (slots - 1) * gap;
            const startX = x - totalWidth / 2;
            const yInv = y + HEX_SIZE * 0.62;
            for (let i = 0; i < slots; i += 1) {
                const filled = i < unit.inventory_used;
                const rect = document.createElementNS(svgNs, "rect");
                if(fleetRenderer)rect.classList.add("ship-hud");
                rect.setAttribute("x", (startX + i * (pip + gap)).toFixed(2));
                rect.setAttribute("y", yInv.toFixed(2));
                rect.setAttribute("width", pip.toFixed(2));
                rect.setAttribute("height", "2.6");
                rect.setAttribute("rx", "0.9");
                rect.setAttribute("fill", filled ? "rgba(94, 208, 255, 0.9)" : "rgba(16, 24, 40, 0.9)");
                rect.setAttribute("stroke", "rgba(232, 236, 255, 0.32)");
                rect.setAttribute("stroke-width", "0.35");
                rect.style.pointerEvents = "none";
                gridSvg.appendChild(rect);
            }
        }

        if (!fleetRenderer || dead) {
        if (unit.archetype === "scout") {
            const tri = document.createElementNS(svgNs, "polygon");
            tri.setAttribute("points", regularPolygonPoints(x, y, HEX_SIZE * 0.45, 3));
            tri.setAttribute("fill", fill);
            tri.setAttribute("stroke", color);
            tri.setAttribute("stroke-width", strokeWidth);
            tri.style.pointerEvents = "none";
            gridSvg.appendChild(tri);
        } else {
            const box = document.createElementNS(svgNs, "rect");
            const size = HEX_SIZE * 0.75;
            box.setAttribute("x", (x - size / 2).toString());
            box.setAttribute("y", (y - size / 2).toString());
            box.setAttribute("width", size.toString());
            box.setAttribute("height", size.toString());
            box.setAttribute("rx", "2");
            box.setAttribute("fill", fill);
            box.setAttribute("stroke", color);
            box.setAttribute("stroke-width", strokeWidth);
            box.style.pointerEvents = "none";
            gridSvg.appendChild(box);
        }

        }
        if (selectedUnits.has(unit.id)) {
            const rangeRing = document.createElementNS(svgNs, "circle");
            rangeRing.setAttribute("cx", x.toString());
            rangeRing.setAttribute("cy", y.toString());
            rangeRing.setAttribute("r", (HEX_SIZE * unit.movement_range + HEX_SIZE * 0.58).toString());
            rangeRing.setAttribute("fill", "none");
            rangeRing.setAttribute("stroke", "rgba(244, 201, 122, 0.55)");
            rangeRing.setAttribute("stroke-width", "1.4");
            rangeRing.setAttribute("stroke-dasharray", "6 5");
            rangeRing.style.pointerEvents = "none";
            gridSvg.appendChild(rangeRing);
        }
    }

    updateBabylonFleet();
    for (const marker of deathMarkers) {
        const { x, y } = axialToPixel(marker.q, marker.r, HEX_SIZE);
        const life = Math.max(0, Math.min(1, (marker.expiresAt - performance.now()) / 380));
        const radius = HEX_SIZE * (0.25 + (1 - life) * 0.28);
        const ring = document.createElementNS(svgNs, "circle");
        ring.setAttribute("cx", x.toString());
        ring.setAttribute("cy", y.toString());
        ring.setAttribute("r", radius.toFixed(2));
        ring.setAttribute("fill", "none");
        ring.setAttribute("stroke", `rgba(242, 99, 99, ${(life * 0.9).toFixed(2)})`);
        ring.setAttribute("stroke-width", "1.8");
        ring.style.pointerEvents = "none";
        gridSvg.appendChild(ring);
    }
}

function updateBabylonFleet():void {
    fleetRenderer?.update(displayedUnits.filter(u=>u.hp>0).map(unit=>{
        const p=unitRenderAxial(unit), {x,y}=axialToPixel(p.q,p.r,HEX_SIZE);
        const color=teamById(unit.team_id)?.color??{r:150,g:160,b:180};
        const moving=playbackMotion.has(unit.id) && Math.hypot(p.q-unit.pos.q,p.r-unit.pos.r)>.001;
        return {id:unit.id,x,y,scout:unit.archetype==="scout",color:[color.r/255,color.g/255,color.b/255] as [number,number,number],moving};
    }));
}

function clamp01(v: number): number {
    if (v < 0) return 0;
    if (v > 1) return 1;
    return v;
}

function mixChannel(a: number, b: number, t: number): number {
    return Math.round(a + (b - a) * t);
}

function beliefFogFill(loot: number, teamSignal: Map<TeamId, number>): string {
    const lootT = clamp01((loot - BASE_LOOT_PRIOR) / (1 - BASE_LOOT_PRIOR));
    let strongestSignal = 0;
    for (const raw of teamSignal.values()) {
        const normalized = clamp01((raw - BASE_ENEMY_PRIOR) / (1 - BASE_ENEMY_PRIOR));
        strongestSignal = Math.max(strongestSignal, normalized);
    }
    const strength = Math.max(lootT, strongestSignal);
    if (strength <= 0.06) return "rgba(2, 6, 14, 0.94)";

    const base = { r: 2, g: 6, b: 14 };
    const lootColor = { r: 244, g: 201, b: 122 };
    const hostileColor = { r: 242, g: 99, b: 99 };
    const dominant = strongestSignal >= lootT ? hostileColor : lootColor;
    const mix = 0.14 + strength * 0.22;
    const r = mixChannel(base.r, dominant.r, mix);
    const g = mixChannel(base.g, dominant.g, mix);
    const b = mixChannel(base.b, dominant.b, mix);
    return `rgba(${r}, ${g}, ${b}, 0.94)`;
}

function initSim(): void {
    if (!wasmReady || campaignMode) return;
    const seed = parseSeed();
    init_game(seed);
    loadTactical(JSON.parse(snapshot()) as TurnLog);
    updateStatus(`Initialized with seed ${seed.toString()}. Plan turn 1 now.`);
}

function loadTactical(log: TurnLog): void {
    setControlTab("turn");
    touchBoxSelect=false;touchQueue=false;setTouchMode("touchSelectBtn",false);setTouchMode("touchQueueBtn",false);
    if(campaignMode){setFleetOpen(!coarsePointer.matches);const turn=document.getElementById("turnLabel");if(turn)turn.textContent="Turn 0";const notice=document.getElementById("combatNotice");if(notice)notice.hidden=true;}
    nextCommandId = 1n;
    selectedUnitId = null;
    plannedMoves.clear();
    explicitHolds.clear();
    clearLog();
    gridCamera = { zoom: 1, panX: 0, panY: 0 };
    playbackMotion.clear(); deathMarkers = [];
    {
        latestUnits = log.units ?? [];
        latestLoot = log.loot ?? [];
        latestBeliefs = log.beliefs ?? [];
        latestTeams = log.teams ?? [];
        if (latestTeams.length > 0) {
            playerTeamId = latestTeams[0].id;
        }
        latestExits = log.exits ?? [];
        latestGridRadius = typeof log.grid_radius === "number" ? log.grid_radius : null;
    }
    updateViewOptions();
    updatePlayerTeamLabel();
    simInitialized = true;
    setInitModalOpen(false);
    stepBtn.disabled = false;
    runBtn.disabled = campaignMode;
    clearBtn.disabled = campaignMode;
    holdBtn.disabled = false;
    viewModeSelect.disabled = campaignMode;
    renderPerspective();
    updateStatus("Select ships and order destinations. Idle ships hold when you end the turn.");
}

function describeEvent(event: SimEvent): string {
    switch (event.type) {
        case "turn_start":
            return `Turn ${event.turn} begins.`;
        case "scan_result": {
            const tag = `${teamName(event.team_id)} ${event.mode}`;
            return `${tag} scan updated ${event.updates.length} cells.`;
        }
        case "unit_decision": {
            const target = event.target ? ` toward (${event.target.q},${event.target.r})` : "";
            return `Unit ${event.unit_id} decision ${event.intent}${target}: ${event.reason}`;
        }
        case "unit_moved":
            return `Unit ${event.unit_id} moved (${event.from.q},${event.from.r}) → (${event.to.q},${event.to.r}) [move ${event.movement_range}].`;
        case "attack":
            return `Unit ${event.attacker_id} attacked ${event.target_id} with ${event.weapon_type} (r${event.weapon_range}, base ${event.base_damage}) (${event.hit ? "hit" : "miss"}) for ${event.damage}.`;
        case "unit_destroyed":
            return `Unit ${event.unit_id} destroyed.`;
        case "loot_recovered":
            return `Unit ${event.unit_id} recovered loot ${event.loot_id} (+${event.value}).`;
        case "module_recovered":
            return `Unit ${event.unit_id} recovered ${event.module.kind} (${event.module.integrity}% condition).`;
        case "loot_dropped":
            return `Unit ${event.unit_id} dropped loot ${event.loot_id} (+${event.value}) at (${event.pos.q},${event.pos.r}).`;
        case "unit_exited":
            return `Unit ${event.unit_id} exited the map via exit ${event.exit_id}.`;
        case "active_scan_ping":
            return `Active scan ping by ${event.unit_id} at (${event.center.q},${event.center.r}).`;
        default:
            return "Unknown event.";
    }
}

let noticeTimer:number|undefined;
function renderCampaignNotice(log:TurnLog):void {
    const turn=document.getElementById("turnLabel");if(turn)turn.textContent="Turn "+log.turn;
    const notice=document.getElementById("combatNotice");if(!notice)return;
    const d=campaignUI?.deployment;
    const messages:string[]=[];
    for(const e of log.events??[]){
        switch(e.type){
            case "attack":if(e.hit)messages.push("Combat hit · "+e.damage+" damage");break;
            case "unit_destroyed":messages.push("Ship lost");break;
            case "unit_exited":messages.push("Ship extracted");break;
            case "loot_recovered":messages.push("Salvage recovered · "+e.value+" CR");break;
            case "module_recovered":messages.push("Equipment recovered");break;
        }
    }
    if(noticeTimer!==undefined)window.clearTimeout(noticeTimer);
    notice.textContent=messages.slice(-3).join(" · ");notice.hidden=!messages.length;
    if(messages.length)noticeTimer=window.setTimeout(()=>{notice.hidden=true;},5000);
}
function renderLog(log: TurnLog): void {
    if(campaignMode){renderCampaignNotice(log);return;}
    const entry = document.createElement("div");
    entry.className = "log-entry";

    const header = document.createElement("h3");
    const eventCount = log.events ? log.events.length : 0;
    header.innerHTML = `<span class="tag">Turn ${log.turn ?? "?"}</span>${eventCount} events`;
    entry.appendChild(header);

    const events = log.events && log.events.length ? log.events : [{ type: "turn_start", turn: log.turn } as SimEvent];
    for (const event of events) {
        const row = document.createElement("div");
        row.className = "event";
        row.textContent = describeEvent(event);
        entry.appendChild(row);
    }

    logList.appendChild(entry);
    while (logList.children.length > MAX_LOGS) {
        logList.removeChild(logList.firstChild as ChildNode);
    }
    logList.scrollTop = logList.scrollHeight;
}

function setFleetOpen(open:boolean):void {
    const panel=document.getElementById("fleetPanel"), btn=document.getElementById("fleetToggleBtn");
    if(panel)panel.hidden=!open;if(btn)btn.setAttribute("aria-expanded",String(open));
}
function renderCampaignFleet():void {
    unitList.replaceChildren();
    const d=campaignUI?.deployment;
    const units=playerUnits().filter(u=>d?.ships.some(s=>s.unit_id===u.id));
    const summary=document.getElementById("fleetSummary");
    if(summary)summary.textContent=units.length+" active · "+units.filter(u=>!plannedMoves.has(u.id)).length+" idle";
    const outcomes=document.getElementById("fleetOutcomes");
    if(outcomes)outcomes.textContent=d?[d.returned.length? "Extracted: "+d.returned.map(id=>"#"+id).join(", "):"",d.destroyed.length?"Lost: "+d.destroyed.map(id=>"#"+id).join(", "):""].filter(Boolean).join(" · "):"";
    if(!units.length){unitList.textContent="No active ships.";return;}
    for(const unit of units){
        const ship=d!.ships.find(s=>s.unit_id===unit.id)!;
        const row=document.createElement("button");row.type="button";row.className="fleet-row";row.dataset.shipId=String(ship.ship_id);
        row.setAttribute("aria-pressed",String(selectedUnits.has(unit.id)));
        const head=document.createElement("span");head.className="fleet-row-head";
        const name=document.createElement("span");name.textContent=(unit.archetype==="scout"?"Scout":"Dreadnaught")+" #"+ship.ship_id;
        const state=document.createElement("span");const count=waypointQueues.get(unit.id)?.length??0;state.textContent=count? "Moving · "+count:"Idle";
        head.append(name,state);
        const track=document.createElement("span");track.className="hull-track";
        const fill=document.createElement("span");fill.className="hull-fill";const ratio=Math.max(0,Math.min(1,unit.hp/ship.max_hp));fill.style.width=ratio*100+"%";fill.style.background=ratio<.33?"#f26363":ratio<.66?"#f4c97a":"#81eca2";track.append(fill);
        const detail=document.createElement("span");detail.className="fleet-row-detail";
        const hull=document.createElement("span");hull.textContent="Hull "+unit.hp+"/"+ship.max_hp;
        const cargo=document.createElement("span");cargo.textContent="Cargo "+unit.inventory_used+"/"+unit.inventory_slots;
        detail.append(hull,cargo);
        const loot=document.createElement("span");loot.className="fleet-row-detail";loot.textContent=ship.cash_cargo+" CR · "+ship.modules.length+" modules unsecured";
        row.append(head,track,detail,loot);
        row.addEventListener("click",e=>{if(resolvingTurn)return;selectUnit(unit.id,e.shiftKey);focusUnitInGrid(unit);if(coarsePointer.matches)setFleetOpen(false);});
        unitList.append(row);
    }
}
function renderUnits(units: UnitView[]): void {
    if(campaignMode){renderCampaignFleet();return;}
    unitList.innerHTML = "";
    if (!units.length) {
        unitList.textContent = "No units yet.";
        return;
    }
    for (const unit of units) {
        const row = document.createElement("div");
        const plannedTo = plannedMoves.get(unit.id);
        const plannedHold = explicitHolds.has(unit.id);
        row.innerHTML = `#${unit.id} <span class="mono">${teamName(unit.team_id)}</span> <span class="mono">${unit.archetype}</span> HP ${unit.hp} @ (${unit.pos.q},${unit.pos.r}) · ${unit.weapon_type} r${unit.attack_range} d${unit.attack_damage} · move ${unit.movement_range} · inv ${unit.inventory_used}/${unit.inventory_slots}${
            unit.has_active_scan ? " · scan" : ""
        }${unit.hp <= 0 ? " · destroyed" : ""}${plannedTo ? ` · planned→${plannedTo}` : ""}${plannedHold ? " · planned hold" : ""}`;
        if (selectedUnits.has(unit.id)) {
            row.style.color = "#f4c97a";
        }
        const owned = campaignUI?.deployment?.ships.find(s => s.unit_id === unit.id);
        if (owned) {
            row.dataset.shipId = String(owned.ship_id);
            row.textContent = `Ship #${owned.ship_id} · ${unit.archetype} · Hull ${unit.hp}/${owned.max_hp} · Cargo ${unit.inventory_used}/${unit.inventory_slots} · ${owned.cash_cargo} CR unsecured · ${owned.modules.length} modules${plannedTo != null ? ` · ${waypointQueues.get(unit.id)?.length??1} waypoint(s)` : " · holding"}`;
            row.style.cursor = "pointer";
            row.addEventListener("click", (e) => { selectUnit(unit.id,e.shiftKey); });
        }
        unitList.appendChild(row);
    }
}

function renderLoot(loot: LootView[]): void {
    lootList.innerHTML = "";
    const available = loot.filter((node) => !node.claimed);
    const summary = document.createElement("div");
    summary.textContent = `${available.length} unclaimed / ${loot.length} total`;
    lootList.appendChild(summary);

    const top = [...available].sort((a, b) => b.value - a.value).slice(0, 4);
    for (const node of top) {
        const row = document.createElement("div");
        row.textContent = `Loot ${node.id} (+${node.value}) at (${node.pos.q},${node.pos.r})`;
        lootList.appendChild(row);
    }
}

function pickTopCells(
    cells: TeamBeliefCell[],
    key: "loot" | "enemy",
    count: number,
): TeamBeliefCell[] {
    const minConfidence = key === "loot" ? LOOT_BELIEF_RENDER_THRESHOLD : 0.05;
    return [...cells]
        .filter((cell) => cell[key] > minConfidence)
        .sort((a, b) => b[key] - a[key])
        .slice(0, count);
}

function renderBeliefs(beliefs: TeamBeliefView[], view: ViewMode): void {
    beliefList.innerHTML = "";
    beliefMap = null;
    if (!beliefs.length) {
        beliefList.textContent = "No belief data yet.";
        return;
    }
    const scopedBeliefs = view === "global" ? beliefs : beliefs.filter((teamBelief) => teamBelief.team_id === view);
    if (!scopedBeliefs.length) {
        beliefList.textContent = "No belief data yet for selected view.";
        return;
    }
    if (view === "global") {
        const merged = new Map<string, { loot: number; teamSignal: Map<TeamId, number> }>();
        for (const teamBelief of beliefs) {
            for (const cell of teamBelief.cells) {
                const prev = merged.get(cell.cell_id);
                merged.set(cell.cell_id, {
                    loot: Math.max(prev?.loot ?? 0, cell.loot),
                    // Hostile belief is observer-team specific in this model.
                    teamSignal: new Map([...(prev?.teamSignal.entries() ?? []), [teamBelief.team_id, cell.enemy]]),
                });
            }
        }
        beliefMap = merged;
    } else {
        const activeBelief = scopedBeliefs[0];
        beliefMap = new Map(
            activeBelief.cells.map((cell) => [
                cell.cell_id,
                {
                    loot: cell.loot,
                    teamSignal: new Map([[activeBelief.team_id, cell.enemy]]),
                },
            ]),
        );
    }

    for (const team of scopedBeliefs) {
        const header = document.createElement("div");
        header.innerHTML = `<span class="tag">${teamName(team.team_id)}</span> top cells`;
        beliefList.appendChild(header);

        const lootTop = pickTopCells(team.cells, "loot", 3);
        const hostileTop = pickTopCells(team.cells, "enemy", 3);

        for (const cell of lootTop) {
            const coord = gridCellMap?.get(cell.cell_id);
            const label = coord ? `${coord.q},${coord.r}` : cell.cell_id;
            const row = document.createElement("div");
            row.textContent = `loot ${label} → ${(cell.loot * 100).toFixed(0)}%`;
            beliefList.appendChild(row);
        }
        for (const cell of hostileTop) {
            const coord = gridCellMap?.get(cell.cell_id);
            const label = coord ? `${coord.q},${coord.r}` : cell.cell_id;
            const row = document.createElement("div");
            row.textContent = `hostile ${label} → ${(cell.enemy * 100).toFixed(0)}%`;
            beliefList.appendChild(row);
        }
    }
}

async function stepSim(): Promise<void> {
    if (!wasmReady || !simInitialized || resolvingTurn || stepBtn.disabled) return;
    resolvingTurn = true;
    try {
        const intent = buildPlayerTurnIntent();
        const reply = campaignUI ? campaignUI.submit(nextCommandId++, intent) : JSON.parse(submit_team_intent(nextCommandId++, revision(), playerTeamId, JSON.stringify(intent))) as CommandReply;
        if (reply.status === "rejected") {
            updateStatus(
                `Command rejected (${reply.reason}), local rev=${reply.current_revision}.${reply.detail ? ` detail: ${reply.detail}` : ""}`,
            );
            return;
        }

        if (reply.pending_teams.length > 0 || !reply.resolved_turn) {
            updateStatus(
                `Accepted at rev ${reply.revision}; waiting on ${reply.pending_teams.length} teams.`,
            );
            return;
        }

        const log = reply.resolved_turn;
        const previousUnits = latestUnits;
        const previousUnitPositions = new Map(
            previousUnits.map((u) => [u.id, { q: u.pos.q, r: u.pos.r, cellId: u.pos.id }]),
        );
        latestUnits = log.units ?? [];
        const live = new Map(playerUnits().map(u=>[u.id,u]));
        for (const [id,queue] of waypointQueues) {
            const unit = live.get(id);
            if (unit) while(queue.length && String(queue[0])===unit.pos.id) queue.shift();
            if (!unit || !queue.length) { waypointQueues.delete(id); plannedMoves.delete(id); }
            else plannedMoves.set(id,queue[0]);
        }
        for (const id of selectedUnits) if (!live.has(id)) selectedUnits.delete(id);
        selectedUnitId = [...selectedUnits][0] ?? null;
        for (const id of explicitHolds) if(!live.has(id)) explicitHolds.delete(id);
        latestLoot = log.loot ?? [];
        latestBeliefs = log.beliefs ?? [];
        if (!teamOptionsLocked && (log.teams?.length ?? 0) > 0) {
            latestTeams = log.teams;
            updateViewOptions();
            updatePlayerTeamLabel();
            teamOptionsLocked = true;
        }
        latestExits = log.exits ?? [];
        latestAttacks = (log.events ?? [])
            .filter((event): event is Extract<SimEvent, { type: "attack" }> => event.type === "attack")
            .map((event) => ({
                attackerId: event.attacker_id,
                targetId: event.target_id,
                weaponType: event.weapon_type,
                hit: event.hit,
            }));
        latestGridRadius = typeof log.grid_radius === "number" ? log.grid_radius : null;
        if (campaignUI) {
            campaignUI.refresh();
            // Only own events appear in the campaign log; never expose enemy orders or scan results.
            const own = new Set(previousUnits.filter(u => u.team_id === 0).map(u => u.id));
            const events = log.events.filter(e => e.type === "turn_start" || (e.type === "scan_result" && e.team_id === 0) || (e.type === "attack" && (own.has(e.attacker_id) || own.has(e.target_id))) || ("unit_id" in e && own.has(e.unit_id)));
            renderLog({...log, events});
        } else renderLog(log);
        if(fleetRenderer) {
            const visible=visibleCellsForUnits(playerTeamId,previousUnits);
            for(const e of log.events??[]) if(e.type==="unit_moved"&&visible.has(e.from.id)&&!playbackMotion.has(e.unit_id)) playbackMotion.set(e.unit_id,{q:e.from.q,r:e.from.r});
        }
        renderPerspective();
        await animateTurnResolution(log, previousUnits, previousUnitPositions);
        if(fleetRenderer){playbackMotion.clear();renderGrid();}
        updateStatus(campaignMode?`Turn ${log.turn} resolved.`:`Turn ${log.turn} resolved at revision ${reply.revision}.`);
        if (campaignUI?.deployment?.ready) {
            stepBtn.disabled = true; holdBtn.disabled = true; setRunning(false);
            updateStatus("All deployed ships resolved. Settle expedition.");
        }
    } catch (err) {
        updateStatus(`Command error: ${(err as Error).message}`);
        setRunning(false);
    } finally {
        resolvingTurn = false;
    }
}

function requestEndTurn(): void {
    if (!simInitialized || resolvingTurn || stepBtn.disabled) return;
    void stepSim();
}

async function boot(): Promise<void> {
    await initWasm();
    wasmReady = true;
    updateStatus("Wasm ready. Start a simulation.");
    initBtn.disabled = false;
    newSimBtn.disabled = false;
    if(campaignMode && new URLSearchParams(location.search).get("renderer")==="babylon") {
        const canvas=document.createElement("canvas");canvas.id="fleetCanvas";canvas.setAttribute("aria-hidden","true");gridWrap.prepend(canvas);
        try {
            const {BabylonFleetRenderer}=await import("./babylon-fleet");
            fleetRenderer=new BabylonFleetRenderer(canvas,gridSvg);
            gridWrap.dataset.renderer="babylon";
        } catch(error) {canvas.remove();document.getElementById("parallaxCanvas")?.remove();console.warn("Babylon unavailable; using SVG",error);gridWrap.dataset.renderer="svg-fallback";}
    }
    setupGridInteractions();
    updateViewOptions();
    updatePlayerTeamLabel();
    renderPerspective();
    if (campaignMode) {
        campaignUI = new CampaignUI(loadTactical, () => { simInitialized = false; stepBtn.disabled = true; holdBtn.disabled = true; clearLog(); });
        campaignUI.start();
        document.getElementById("settleBtn")!.addEventListener("click", () => { if (!resolvingTurn) { try { campaignUI!.settle(false); } catch(e) { updateStatus((e as Error).message); } } });
        document.getElementById("abandonBtn")!.addEventListener("click", () => { if (!resolvingTurn) { try { campaignUI!.settle(true); } catch(e) { updateStatus((e as Error).message); } } });
        window.addEventListener("beforeunload", e => { e.preventDefault(); e.returnValue = ""; });
    } else setInitModalOpen(true);
}

document.getElementById("fleetToggleBtn")?.addEventListener("click",()=>{const panel=document.getElementById("fleetPanel");if(panel)setFleetOpen(panel.hidden);});
initBtn.addEventListener("click", () => initSim());
newSimBtn.addEventListener("click", () => setInitModalOpen(true));
stepBtn.addEventListener("click", () => requestEndTurn());
function cycleIdle(backwards = false): void {
    const idle = playerUnits().filter(u => !plannedMoves.has(u.id)).sort((a,b)=>a.id-b.id);
    if (!idle.length) { updateStatus("No idle ships. All surviving ships have movement orders."); return; }
    const current = idle.findIndex(u=>u.id===selectedUnitId);
    const index = current < 0 ? (backwards ? idle.length-1 : 0) : (current+(backwards?-1:1)+idle.length)%idle.length;
    selectUnit(idle[index].id);
    focusUnitInGrid(idle[index]);
    updateStatus(`Idle ship ${index+1}/${idle.length} selected.`);
}
window.addEventListener("keydown", (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || !simInitialized || resolvingTurn || stepBtn.disabled || !initModal.hidden) return;
    const active = document.activeElement as HTMLElement | null;
    const tag = active?.tagName;
    if (active?.isContentEditable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    switch(event.key.toLowerCase()) {
        case "tab": event.preventDefault(); cycleIdle(event.shiftKey); break;
        case "enter": event.preventDefault(); requestEndTurn(); break;
        case "a": event.preventDefault(); document.getElementById("selectAllBtn")?.click(); break;
        case "h": event.preventDefault(); setHoldForSelectedUnit(); break;
        case "escape": event.preventDefault(); selectedUnits.clear(); selectedUnitId=null; renderPerspective(); updateStatus("Selection cleared."); break;
    }
});
runBtn.addEventListener("click", () => setRunning(!running));
clearBtn.addEventListener("click", () => {
    clearLog();
    renderPerspective();
});
holdBtn.addEventListener("click", () => setHoldForSelectedUnit());
document.getElementById("touchSelectBtn")?.addEventListener("click",()=>{if(!simInitialized||resolvingTurn)return;touchBoxSelect=!touchBoxSelect;setTouchMode("touchSelectBtn",touchBoxSelect);updateStatus(touchBoxSelect?"Drag a box around friendly ships.":"Drag to pan.");});
document.getElementById("touchQueueBtn")?.addEventListener("click",()=>{if(!simInitialized||resolvingTurn)return;touchQueue=!touchQueue;setTouchMode("touchQueueBtn",touchQueue);updateStatus(touchQueue?"Tap to append waypoints.":"Tap to replace orders.");});
document.getElementById("touchClearBtn")?.addEventListener("click",()=>{if(!simInitialized||resolvingTurn)return;selectedUnits.clear();selectedUnitId=null;renderPerspective();updateStatus("Selection cleared.");});
for(const [id,scale] of [["zoomInBtn",GRID_ZOOM_STEP],["zoomOutBtn",1/GRID_ZOOM_STEP]] as const){document.getElementById(id)?.addEventListener("click",()=>{const r=gridSvg.getBoundingClientRect();zoomGridAt(r.x+r.width/2,r.y+r.height/2,fleetRenderer?Math.pow(1.6,scale>1?1:-1):scale,!!fleetRenderer);});}
document.getElementById("cycleIdleBtn")?.addEventListener("click",()=>{if(simInitialized&&!resolvingTurn&&!stepBtn.disabled)cycleIdle();});
document.getElementById("selectAllBtn")?.addEventListener("click", () => {
    if (!simInitialized || resolvingTurn) return;
    selectedUnits = new Set(playerUnits().map(u=>u.id)); selectedUnitId=[...selectedUnits][0]??null;
    updateStatus(`${selectedUnits.size} friendly ships selected.`); renderPerspective();
});
viewModeSelect.addEventListener("change", () => renderPerspective());
speedInput.addEventListener("change", () => {
    if (running) {
        setRunning(false);
        setRunning(true);
    }
});
for (const btn of controlTabButtons) {
    btn.addEventListener("click", () => {
        const tab = btn.dataset.controlTab;
        if (tab === "turn" || tab === "view" || tab === "session") {
            setControlTab(tab);
        }
    });
}
setControlTab("turn");

initBtn.disabled = true;
newSimBtn.disabled = true;
stepBtn.disabled = true;
runBtn.disabled = true;
clearBtn.disabled = true;
holdBtn.disabled = true;
viewModeSelect.disabled = true;

boot().catch((err) => {
    updateStatus(`Failed to init wasm: ${(err as Error).message}`);
    if (campaignMode) document.getElementById("campaignMessage")!.textContent = `Failed to start campaign: ${(err as Error).message}`;
});
