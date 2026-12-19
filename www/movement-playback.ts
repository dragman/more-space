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
export type PlaybackUnit = MovementUnit & { heading: HexHeading; archetype?: string };
export type MovementTrack = { unitId: number; steps: MovementStep[]; archetype?: string; extended?:boolean };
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
        return [{unitId:unit.id,steps,archetype:unit.archetype,...((unit.occupied_cells?.length??1)>1?{extended:true}:{})}];
    });
}

export function movementDuration(tracks: readonly MovementTrack[], stepMs=MOVE_STEP_MS): number {
    return tracks.reduce((max,t)=>Math.max(max,trackDuration(t,stepMs)),0);
}

// Visual tuning only: neither the navigation solver nor movement costs use
// these parameters. Scouts can settle their heading earlier; larger ships
// carry a broader arc and take longer to reorient.
export const MOTION_STYLE = {
    scout: { curve: .22, corner: .75, turn: .2, pace: 1, height: .45, bank: .4, pitch: .24, wholeManoeuvre: true },
    dreadnaught: { curve: .65, corner: 1, turn: 0, pace: 1.55, height: .04, bank: .16, pitch: .06, wholeManoeuvre: false },
} as const;

type Vec = { x:number; z:number };
type Style = typeof MOTION_STYLE[keyof typeof MOTION_STYLE];
const add=(a:Vec,b:Vec):Vec=>({x:a.x+b.x,z:a.z+b.z});
const sub=(a:Vec,b:Vec):Vec=>({x:a.x-b.x,z:a.z-b.z});
const mul=(a:Vec,t:number):Vec=>({x:a.x*t,z:a.z*t});
const dot=(a:Vec,b:Vec)=>a.x*b.x+a.z*b.z;
const length=(a:Vec)=>Math.hypot(a.x,a.z);
const world=(p:MovementCell):Vec=>({x:Math.sqrt(3)*(p.q+p.r/2),z:1.5*p.r});
const chord=(step:MovementStep):Vec=>sub(world(step.to),world(step.from));

function smooth(t:number):number { return t*t*(3-2*t); }
function yawDelta(a:number,b:number):number {
    const d=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    return Math.abs(Math.abs(d)-Math.PI)<1e-8?Math.PI:d;
}

function styleFor(track:MovementTrack):Style {
    return MOTION_STYLE[track.archetype as keyof typeof MOTION_STYLE]??MOTION_STYLE.scout;
}
// Scale visual duration by actual distance travelled, not pivot displacement.
// A long outer-formation manoeuvre no longer has the same time budget as a
// scout moving one cell. Unknown archetypes keep the nominal timing.
export function movementStepDuration(track:MovementTrack,index:number,stepMs=MOVE_STEP_MS):number {
    if(stepMs<=0)return 0;
    if(!track.archetype)return stepMs;
    const step=track.steps[index];
    const turn=Math.abs(yawDelta(headingYaw(step.from_heading),headingYaw(step.to_heading)));
    return stepMs*styleFor(track).pace*Math.max(1,length(chord(step))/Math.sqrt(3),turn/(Math.PI/2));
}
function trackDuration(track:MovementTrack,stepMs:number,steps=track.steps.length):number {
    let total=0;
    for(let i=0;i<steps;i++)total+=movementStepDuration(track,i,stepMs);
    return total;
}
function segmentAt(track:MovementTrack,elapsedMs:number,stepMs:number):{index:number;fraction:number}|null {
    let elapsed=Math.max(0,elapsedMs);
    if(stepMs<=0||elapsed>=trackDuration(track,stepMs))return null;
    for(let i=0;i<track.steps.length;i++){
        const duration=movementStepDuration(track,i,stepMs);
        if(elapsed<duration)return {index:i,fraction:elapsed/duration};
        elapsed-=duration;
    }
    return null;
}

// One tangent per shared waypoint: adjacent curves have the same velocity at
// the join. Limit it to the shorter segment to avoid overshooting tight turns.
function corner(before:Vec,after:Vec,style:Style):Vec {
    const beforeLen=length(before),afterLen=length(after);
    if(beforeLen<1e-9||afterLen<1e-9)return {x:0,z:0};
    const bend=(1-Math.max(-1,Math.min(1,dot(before,after)/(beforeLen*afterLen))))/2;
    const v=mul(add(before,after),(1-(1-style.corner)*bend)/2);
    const limit=Math.min(beforeLen,afterLen);
    const speed=length(v);
    return speed>limit?mul(v,limit/speed):v;
}
function endpoint(step:MovementStep,heading:HexHeading,style:Style):Vec {
    const d=chord(step),size=length(d);
    if(size<1e-9||step.from_heading===step.to_heading)return d;
    const forward=mul(d,1/size);
    const yaw=headingYaw(heading);
    const nose={x:Math.sin(yaw),z:Math.cos(yaw)};
    // Add a heading-dependent lateral component, but never force a ship
    // backwards along its chord or make it orbit another ship.
    const lateral=sub(nose,mul(forward,dot(nose,forward)));
    return add(d,mul(lateral,size*style.curve));
}

function sampleCurve(track:MovementTrack,index:number,fraction:number,cruising:boolean,stepMs:number):PlaybackPose {
    const step=track.steps[index],last=index===track.steps.length-1;
    const style=styleFor(track);
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    if(fraction===0)return {q:step.from.q,r:step.from.r,yaw:a};
    const p=world(step.from),q=world(step.to),d=chord(step);
    const duration=movementStepDuration(track,index,stepMs);
    // Shared tangent in world units per millisecond, then convert to the
    // current segment's parametric derivative. This preserves velocity even
    // when adjacent segments have very different durations.
    const velocity=(i:number)=>mul(chord(track.steps[i]),1/movementStepDuration(track,i,stepMs));
    const v0=index>0?mul(corner(velocity(index-1),velocity(index),style),duration):endpoint(step,step.from_heading,style);
    const v1=!last?mul(corner(velocity(index),velocity(index+1),style),duration):endpoint(step,step.to_heading,style);
    // Ease only at the ends of a tactical track, not at every hex. These
    // maps have unit derivative at the adjacent internal waypoint.
    let t=fraction;
    if(!cruising){
        if(index===0&&last)t=smooth(t);
        else if(index===0)t=t*t*(2-t);
        else if(last)t=1-(1-t)*(1-t)*(1+t);
    }
    const t2=t*t,t3=t2*t;
    const pos=add(add(mul(p,2*t3-3*t2+1),mul(v0,t3-2*t2+t)),
        add(mul(q,-2*t3+3*t2),mul(v1,t3-t2)));
    const r=pos.z/1.5;
    const turn=smooth(fraction);
    const yaw=a+yawDelta(a,b)*(turn+style.turn*turn*(1-turn));
    return {q:pos.x/Math.sqrt(3)-r/2,r,yaw};
}

export function sampleMovement(track: MovementTrack, elapsedMs: number, stepMs=MOVE_STEP_MS, cruising=false): PlaybackPose {
    if (!track.steps.length) throw new Error("Empty movement track");
    const segment=segmentAt(track,elapsedMs,stepMs);
    if(!segment){
        const end=track.steps[track.steps.length-1];
        return {q:end.to.q,r:end.to.r,yaw:headingYaw(end.to_heading)};
    }
    // A scout joining or moving with a group flies to its resolved berth in
    // one arc. Intermediate formation permutations are not flight waypoints.
    // Independent navigation still honours its actual route waypoints.
    if(styleFor(track).wholeManoeuvre&&track.steps.every(s=>s.formation_motion)){
        const first=track.steps[0],last=track.steps[track.steps.length-1];
        const endToEnd={...first,to:last.to,to_heading:last.to_heading};
        const t=Math.max(0,elapsedMs)/trackDuration(track,stepMs);
        return sampleCurve({...track,steps:[endToEnd]},0,Math.min(1,t),cruising,stepMs);
    }
    return sampleCurve(track,segment.index,segment.fraction,cruising,stepMs);
}

// Vertical motion and banking are purely model presentation. The
// normalised height is scaled by the renderer's world cell radius.
export type ShipMotionPose=PlaybackPose & {height:number;pitch:number;roll:number};
export function sampleShipMotion(track:MovementTrack,elapsedMs:number,stepMs=MOVE_STEP_MS,cruising=false):ShipMotionPose {
    const pose=sampleMovement(track,elapsedMs,stepMs,cruising);
    const segment=segmentAt(track,elapsedMs,stepMs);
    if(!segment)return {...pose,height:0,pitch:0,roll:0};
    const style=styleFor(track),step=track.steps[segment.index];
    const first=style.wholeManoeuvre?track.steps[0]:step;
    const last=style.wholeManoeuvre?track.steps[track.steps.length-1]:step;
    const t=style.wholeManoeuvre?Math.max(0,elapsedMs)/trackDuration(track,stepMs):segment.fraction;
    const delta=yawDelta(headingYaw(first.from_heading),headingYaw(last.to_heading));
    const turn=Math.min(1,Math.abs(delta)/(Math.PI/2));
    const sign=Math.sign(delta);
    const envelope=Math.sin(Math.PI*t)**2;
    const phase=2*Math.PI*t;
    // A single modest climb/dive and bank across the manoeuvre, with a
    // level pose and zero vertical velocity at both ends. No barrel rolls.
    return {...pose,height:style.height*turn*Math.sin(phase)*envelope,
        pitch:-style.pitch*turn*(Math.cos(phase)*envelope+.5*Math.sin(phase)**2),
        roll:sign*style.bank*turn*envelope};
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
        const dq=cell.q-from.q, dr=cell.r-from.r;
        const steps=moving.map(t=>t?.steps[completed]);
        if(!steps.every(s=>s))break;
        if(stepMs>0 && moving.some(t=>t&&elapsed<trackDuration(t,stepMs,completed+1)))break;
        // Resolved member displacements differ. Validate the shared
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
