import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";
import type { MovementCell, MovementUnit } from "./movement-trails";
import type { PlannedRoute } from "./formation-orders";

export const MOVE_STEP_MS = 250;
export const COVERAGE_FADE_MS = 180;
export type MovementStep = {
    type: "unit_moved"; unit_id: number; from: MovementCell; to: MovementCell;
    from_heading: HexHeading; to_heading: HexHeading;
    formation_from?: MovementCell; formation_to?: MovementCell;
    formation_aligned_heading?: HexHeading;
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
        if (unit.team_id!==0 && !steps.every(step=>[step.from,step.to,step.formation_from,step.formation_to].every(cell=>!cell||(beforeVisible.has(cell.id)&&afterVisible.has(cell.id))))) return [];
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
function shortestAngle(a:number,b:number,clockwiseTie:boolean):number {
    const angle=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    return clockwiseTie&&Math.abs(Math.abs(angle)-Math.PI)<1e-8?Math.PI:angle;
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
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    const rigidTurn=Boolean(track.extended||step.formation_from);
    const aligned=step.formation_aligned_heading;
    const base=aligned?headingYaw(aligned):a;
    const alignmentEnd=aligned ? .25 : 0;
    const alignment=shortestAngle(a,base,true)*smooth(alignmentEnd?Math.min(1,fraction/alignmentEnd):1);
    const angle=shortestAngle(base,b,rigidTurn);
    const turnDuration=rigidTurn&&(aligned??step.from_heading)!==step.to_heading ? (aligned ? .25 : .4) : 0;
    const pivot=alignmentEnd+turnDuration;
    const travel=Math.max(0,(fraction-pivot)/(1-pivot));
    const t=cruising?travel:smooth(travel);
    const yawFraction=turnDuration?Math.max(0,Math.min(1,(fraction-alignmentEnd)/turnDuration)):rigidTurn?1:fraction;
    const turn=angle*smooth(yawFraction);
    if(step.formation_from&&step.formation_to){
        const from=step.formation_from,to=step.formation_to;
        // Rotate the member's relative position around the shared pivot,
        // then translate the whole group using the same interpolation.
        const dq=step.from.q-from.q,dr=step.from.r-from.r;
        const x=dq+dr/2,z=dr*Math.sqrt(3)/2;
        const rx=x*Math.cos(turn)+z*Math.sin(turn),rz=-x*Math.sin(turn)+z*Math.cos(turn);
        const r=2*rz/Math.sqrt(3),q=rx-r/2;
        return {q:from.q+(to.q-from.q)*t+q,r:from.r+(to.r-from.r)*t+r,yaw:a+alignment+turn};
    }
    return {q:step.from.q+(step.to.q-step.from.q)*t,r:step.from.r+(step.to.r-step.from.r)*t,yaw:a+alignment+turn};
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
        if(!moving.every(t=>{const s=t?.steps[completed];return s&&(s.formation_to?.q??s.to.q)-(s.formation_from?.q??s.from.q)===dq&&(s.formation_to?.r??s.to.r)-(s.formation_from?.r??s.from.r)===dr;}))break;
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
