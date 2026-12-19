import type { FormationMotion } from "./bindings/FormationMotion";
import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";
import type { MovementCell, MovementUnit } from "./movement-trails";
import type { PlannedRoute } from "./formation-orders";

export const MOVE_STEP_MS = 250;
export const COVERAGE_FADE_MS = 180;
export type MovementStep = {
    type: "unit_moved"; unit_id: number; from: MovementCell; to: MovementCell;
    from_heading: HexHeading; to_heading: HexHeading;
    formation_turn_after_move?: boolean;
    formation_motion?: FormationMotion;
};
export type PlaybackUnit = MovementUnit & { heading: HexHeading };
export type MovementTrack = { unitId: number; steps: MovementStep[]; extended?:boolean };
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
        return [{unitId:unit.id,steps,...((unit.occupied_cells?.length??1)>1?{extended:true}:{})}];
    });
}

export function movementDuration(tracks: readonly MovementTrack[], stepMs=MOVE_STEP_MS): number {
    return tracks.reduce((max,t)=>Math.max(max,t.steps.length*stepMs),0);
}

function smooth(t:number):number { return t*t*(3-2*t); }

// Same clockwise tie-break as the canonical 60° rotation.
function yawDelta(a:number,b:number):number {
    const d=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    return Math.abs(Math.abs(d)-Math.PI)<1e-8?Math.PI:d;
}
function sampleFormation(step:MovementStep,motion:FormationMotion,fraction:number,cruising:boolean):PlaybackPose {
    const a=headingYaw(step.from_heading),aligned=headingYaw(motion.aligned_heading),b=headingYaw(step.to_heading);
    const angle=yawDelta(aligned,b);
    const assembly=motion.assemble ? (Math.abs(angle)>1e-8 ? .25 : .4) : 0;
    const rotation=Math.abs(angle)>1e-8 ? (assembly ? .35 : .4) : 0;
    if(fraction===0)return {q:step.from.q,r:step.from.r,yaw:a};
    // Joining ships freely align at their resolved initial centres. No
    // member pathfinder or collision checks are involved in playback.
    if(fraction<assembly)return {q:step.from.q,r:step.from.r,yaw:a+yawDelta(a,aligned)*smooth(fraction/assembly)};
    if(fraction<assembly+rotation){
        const theta=angle*smooth((fraction-assembly)/rotation);
        // Rotate the local offset in world XZ, never independently lerp
        // members along chords (which would shrink the formation).
        const dq=step.from.q-motion.pivot_from.q,dr=step.from.r-motion.pivot_from.r;
        const x=Math.sqrt(3)*(dq+dr/2),z=1.5*dr;
        const rx=x*Math.cos(theta)+z*Math.sin(theta);
        const rz=-x*Math.sin(theta)+z*Math.cos(theta);
        const r=rz/1.5,q=rx/Math.sqrt(3)-r/2;
        return {q:motion.pivot_from.q+q,r:motion.pivot_from.r+r,yaw:aligned+theta};
    }
    const travel=(fraction-assembly-rotation)/(1-assembly-rotation);
    const t=cruising?travel:smooth(travel);
    // Rotated source is exactly the canonical destination minus the pivot
    // translation. Using it avoids numerical drift at resolved endpoints.
    const dq=motion.pivot_to.q-motion.pivot_from.q,dr=motion.pivot_to.r-motion.pivot_from.r;
    return {q:step.to.q-dq*(1-t),r:step.to.r-dr*(1-t),yaw:b};
}

export function sampleMovement(track: MovementTrack, elapsedMs: number, stepMs=MOVE_STEP_MS, cruising=false): PlaybackPose {
    const count=track.steps.length;
    if (!count) throw new Error("Empty movement track");
    if (stepMs<=0 || elapsedMs>=count*stepMs) {
        const end=track.steps[count-1];
        return {q:end.to.q,r:end.to.r,yaw:headingYaw(end.to_heading)};
    }
    const elapsed=Math.max(0,elapsedMs);
    const index=Math.min(count-1,Math.floor(elapsed/stepMs));
    const step=track.steps[index];
    const fraction=(elapsed-index*stepMs)/stepMs;
    if(step.formation_motion)return sampleFormation(step,step.formation_motion,fraction,cruising);
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    let angle=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    // Match Rust's clockwise tie-break for a half turn. Rotate at the
    // source before moving an extended hull into its validated destination.
    const shared=step.formation_turn_after_move!==undefined;
    if((track.extended||shared)&&Math.abs(Math.abs(angle)-Math.PI)<1e-8)angle=Math.PI;
    const pivot=shared||(track.extended&&step.from_heading!==step.to_heading) ? .4 : 0;
    const after=step.formation_turn_after_move===true;
    const travel=after?Math.min(1,fraction/(1-pivot)):Math.max(0,(fraction-pivot)/(1-pivot));
    const t=cruising?travel:smooth(travel);
    const yawFraction=pivot?(after?Math.max(0,(fraction-(1-pivot))/pivot):Math.min(1,fraction/pivot)):fraction;
    return {q:step.from.q+(step.to.q-step.from.q)*t,r:step.from.r+(step.to.r-step.from.r)*t,yaw:a+angle*smooth(yawFraction)};
}

// Retire only the executed prefix of the current preview leg. A canonical
// detour or formation split must not erase untravelled planned steps.
export function completedRouteSteps(planned: PlannedRoute, tracks: readonly MovementTrack[], elapsed: number, stepMs=MOVE_STEP_MS): number {
    const leg=planned.route.legs[0];
    if(!leg?.steps?.length)return 0;
    const moving=planned.unitIds.map(id=>tracks.find(t=>t.unitId===id));
    if(moving.some(t=>!t))return 0;
    let from=planned.route.origin, completed=0;
    for(const {cell} of leg.steps){
        if(stepMs>0 && elapsed<(completed+1)*stepMs)break;
        const dq=cell.q-from.q, dr=cell.r-from.r;
        const steps=moving.map(t=>t?.steps[completed]);
        if(!steps.every(s=>s))break;
        // Individual orbital displacements differ. Validate the shared
        // route pivot instead of comparing each ship's movement delta.
        if(steps.some(s=>s?.formation_motion)){
            if(!steps.every(s=>{const m=s?.formation_motion;return m&&m.pivot_from.q===from.q&&m.pivot_from.r===from.r&&m.pivot_to.q===cell.q&&m.pivot_to.r===cell.r;}))break;
        }else if(!steps.every(s=>s&&s.to.q-s.from.q===dq&&s.to.r-s.from.r===dr))break;
        completed++;from=cell;
    }
    return completed;
}

export function coverageChanges(before: ReadonlySet<string>, after: ReadonlySet<string>) {
    return {
        common:new Set([...before].filter(id=>after.has(id))),
        leaving:new Set([...before].filter(id=>!after.has(id))),
        entering:new Set([...after].filter(id=>!before.has(id))),
    };
}
