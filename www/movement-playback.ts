import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";
import type { MovementCell, MovementUnit } from "./movement-trails";

export const MOVE_STEP_MS = 250;
export const COVERAGE_FADE_MS = 180;
export type MovementStep = {
    type: "unit_moved"; unit_id: number; from: MovementCell; to: MovementCell;
    from_heading: HexHeading; to_heading: HexHeading;
};
export type PlaybackUnit = MovementUnit & { heading: HexHeading };
export type MovementTrack = { unitId: number; steps: MovementStep[] };
export type PlaybackPose = { q: number; r: number; yaw: number };

export function buildMovementTracks(
    events: readonly ({ type: string } | MovementStep)[],
    previousUnits: readonly PlaybackUnit[],
    beforeVisible: ReadonlySet<string>,
    afterVisible: ReadonlySet<string>,
): MovementTrack[] {
    const tracks = new Map<number,MovementStep[]>();
    for (const event of events) {
        if (event.type !== "unit_moved" || !("from_heading" in event)) continue;
        const steps = tracks.get(event.unit_id) ?? [];
        steps.push(event);
        tracks.set(event.unit_id,steps);
    }
    return previousUnits.flatMap(unit=>{
        const steps=tracks.get(unit.id);
        if (!steps?.length || unit.hp<=0) return [];
        // Only animate a contact when its complete route was observable. Do
        // not interpolate through an unseen segment or reveal a hidden ship.
        if (unit.team_id!==0 && !steps.every(step=>[step.from.id,step.to.id].every(id=>beforeVisible.has(id)&&afterVisible.has(id)))) return [];
        // A discontinuity cannot be animated faithfully; the final snapshot
        // will still be applied by the caller.
        let last=unit.pos, heading=unit.heading;
        for (const step of steps) {
            if (step.from.id!==last.id || step.from_heading!==heading) return [];
            last=step.to;heading=step.to_heading;
        }
        return [{unitId:unit.id,steps}];
    });
}

export function movementDuration(tracks: readonly MovementTrack[], stepMs=MOVE_STEP_MS): number {
    return tracks.reduce((max,t)=>Math.max(max,t.steps.length*stepMs),0);
}

function smooth(t:number):number { return t*t*(3-2*t); }

export function sampleMovement(track: MovementTrack, elapsedMs: number, stepMs=MOVE_STEP_MS): PlaybackPose {
    const count=track.steps.length;
    if (!count) throw new Error("Empty movement track");
    if (stepMs<=0 || elapsedMs>=count*stepMs) {
        const end=track.steps[count-1];
        return {q:end.to.q,r:end.to.r,yaw:headingYaw(end.to_heading)};
    }
    const elapsed=Math.max(0,elapsedMs);
    const index=Math.min(count-1,Math.floor(elapsed/stepMs));
    const step=track.steps[index];
    const t=smooth((elapsed-index*stepMs)/stepMs);
    const a=headingYaw(step.from_heading), b=headingYaw(step.to_heading);
    const angle=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    return {q:step.from.q+(step.to.q-step.from.q)*t,r:step.from.r+(step.to.r-step.from.r)*t,yaw:a+angle*t};
}

export function coverageChanges(before: ReadonlySet<string>, after: ReadonlySet<string>) {
    return {
        common:new Set([...before].filter(id=>after.has(id))),
        leaving:new Set([...before].filter(id=>!after.has(id))),
        entering:new Set([...after].filter(id=>!before.has(id))),
    };
}
