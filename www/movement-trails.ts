export type MovementCell = { id: string; q: number; r: number };
export type MovementUnit = { id: number; team_id: number; hp: number; pos: MovementCell };
export type MovementEvent = { type: "unit_moved"; unit_id: number; from: MovementCell; to: MovementCell };
export type MovementTrail = { unitId: number; friendly: boolean; cells: MovementCell[] };

// Preserve the individual steps emitted by the simulation, rather than
// inferring a straight line between snapshots. Never connect across a hidden
// enemy movement: only show segments whose endpoints were in sensor coverage
// both before and after turn resolution.
export function collectMovementTrails(
    events: readonly ({ type: string } | MovementEvent)[],
    previousUnits: readonly MovementUnit[],
    beforeVisible: ReadonlySet<string>,
    afterVisible: ReadonlySet<string>,
): MovementTrail[] {
    const teams = new Map(previousUnits.filter(u => u.hp > 0).map(u => [u.id, u.team_id]));
    const active = new Map<number, MovementTrail>();
    const trails: MovementTrail[] = [];
    for (const event of events) {
        if (event.type !== "unit_moved" || !("unit_id" in event)) continue;
        const { unit_id, from, to } = event;
        const team = teams.get(unit_id);
        if (team === undefined || from.id === to.id) continue;
        const friendly = team === 0;
        if (!friendly && ![from.id,to.id].every(id => beforeVisible.has(id) && afterVisible.has(id))) {
            active.delete(unit_id);
            continue;
        }
        const prior = active.get(unit_id);
        if (prior?.cells[prior.cells.length-1].id === from.id) {
            prior.cells.push(to);
        } else {
            const trail = { unitId: unit_id, friendly, cells: [from,to] };
            trails.push(trail);
            active.set(unit_id,trail);
        }
    }
    return trails;
}

// Spawn facing is cosmetic and reproducible: choose one of the six axial
// directions using the deployment seed and stable unit ID, never Math.random.
export function spawnHeading(seed: bigint, unitId: number): number {
    const folded = Number((seed ^ (seed >> 32n)) & 0xffffffffn);
    let h = Math.imul(unitId,0x9e3779b1) ^ folded;
    h = Math.imul(h ^ (h >>> 16),0x21f0aaad);
    h = Math.imul(h ^ (h >>> 15),0x735a2d97);
    h = (h ^ (h >>> 15)) >>> 0;
    return (h % 6)*Math.PI/3 - Math.PI/6;
}

export function movementHeading(from: MovementCell, to: MovementCell): number {
    const dq=to.q-from.q, dr=to.r-from.r;
    // Match the pointy-top axial -> XZ transform in the preview.
    return Math.atan2(Math.sqrt(3)*(dq+dr/2),1.5*dr);
}

export function rememberMovementHeadings(
    headings: Map<number,number>, trails: readonly MovementTrail[], units: readonly MovementUnit[],
): void {
    const alive = new Map(units.filter(u => u.hp > 0).map(u => [u.id,u.pos.id]));
    for (const trail of trails) {
        if (trail.cells.length < 2) continue;
        const final=trail.cells[trail.cells.length-1], prior=trail.cells[trail.cells.length-2];
        // Don't infer a contact's facing from a partial route that ends before
        // its current position. Ships that hold retain their previous heading.
        if (alive.get(trail.unitId) === final.id && final.id !== prior.id)
            headings.set(trail.unitId,movementHeading(prior,final));
    }
}
