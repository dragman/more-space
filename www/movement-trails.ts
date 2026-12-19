export type MovementCell = { id: string; q: number; r: number };
export type MovementUnit = { id: number; team_id: number; hp: number; pos: MovementCell; occupied_cells?: readonly MovementCell[] };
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
