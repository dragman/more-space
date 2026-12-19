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
    return tracks.reduce((max,t)=>Math.max(max,t.steps.length*stepMs),0);
}

// Visual tuning only: neither the navigation solver nor movement costs use
// these parameters. Scouts can settle their heading earlier; larger ships
// carry a broader arc and take longer to reorient.
export const MOTION_STYLE = {
    scout: { curve: .25, corner: .75, turn: .55 },
    dreadnaught: { curve: .65, corner: 1, turn: 0 },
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

function sampleCurve(track:MovementTrack,index:number,fraction:number,cruising:boolean):PlaybackPose {
    const step=track.steps[index],last=index===track.steps.length-1;
    const style=track.archetype==="dreadnaught"?MOTION_STYLE.dreadnaught:MOTION_STYLE.scout;
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    if(fraction===0)return {q:step.from.q,r:step.from.r,yaw:a};
    const p=world(step.from),q=world(step.to),d=chord(step);
    const v0=index>0?corner(chord(track.steps[index-1]),d,style):endpoint(step,step.from_heading,style);
    const v1=!last?corner(d,chord(track.steps[index+1]),style):endpoint(step,step.to_heading,style);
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
    const count=track.steps.length;
    if (!count) throw new Error("Empty movement track");
    if (stepMs<=0 || elapsedMs>=count*stepMs) {
        const end=track.steps[count-1];
        return {q:end.to.q,r:end.to.r,yaw:headingYaw(end.to_heading)};
    }
    const elapsed=Math.max(0,elapsedMs);
    const index=Math.min(count-1,Math.floor(elapsed/stepMs));
    return sampleCurve(track,index,(elapsed-index*stepMs)/stepMs,cruising);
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
