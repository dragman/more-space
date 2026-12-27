import type { FormationMotion } from "./bindings/FormationMotion";
import type { HexHeading } from "./bindings/HexHeading";
import { headingYaw } from "./ship-heading";
import { hullCentre, travelDistance, withinSensorRange } from "./spatial";
import type { MovementCell, MovementUnit } from "./movement-trails";
import type { PlannedRoute } from "./formation-orders";

export const MOVE_STEP_MS = 500;
export const COVERAGE_FADE_MS = 180;
export type MovementStep = {
    type: "unit_moved"; unit_id: number; from: MovementCell; to: MovementCell;
    from_heading: HexHeading; to_heading: HexHeading;
    formation_motion?: FormationMotion;
};
export type PlaybackUnit = MovementUnit & { heading: HexHeading; archetype?: string; hull_dimensions?: {length:number} };
export type MovementTrack = { unitId: number; steps: MovementStep[]; archetype?: string; hullLength?:number; extended?:boolean; paceScale?:number };
export type PlaybackPose = { q: number; r: number; yaw: number };

export function buildMovementTracks(
    events: readonly ({ type: string } | MovementStep)[],
    previousUnits: readonly PlaybackUnit[],
): MovementTrack[] {
    const tracks = new Map<number,MovementStep[]>();
    for (const event of events) {
        if (event.type !== "unit_moved" || !("from_heading" in event)) continue;
        const steps = tracks.get(event.unit_id) ?? [];
        steps.push(event);
        tracks.set(event.unit_id,steps);
    }
    const built:MovementTrack[]=previousUnits.flatMap(unit=>{
        const steps=tracks.get(unit.id);
        if (!steps?.length || unit.hp<=0) return [];
        // A discontinuity cannot be animated faithfully; the final snapshot
        // will still be applied by the caller.
        let last=unit.pos, heading=unit.heading;
        for (const step of steps) {
            if (step.from.id!==last.id || step.from_heading!==heading) return [];
            last=step.to;heading=step.to_heading;
        }
        return [{unitId:unit.id,steps,archetype:unit.archetype,hullLength:unit.hull_dimensions?.length??1,...((unit.occupied_cells?.length??1)>1?{extended:true}:{})}];
    });
    // A formation has one arrival time. Stretch faster visual tracks to
    // the slowest member; never accelerate a heavy ship to meet a scout.
    // The canonical pivot sequence identifies members of the same order.
    const teams=new Map(previousUnits.map(u=>[u.id,u.team_id]));
    const groups=new Map<string,MovementTrack[]>();
    for(const track of built){
        if(!track.steps.every(s=>s.formation_motion))continue;
        const key=JSON.stringify([teams.get(track.unitId),track.steps.map(s=>[s.formation_motion!.pivot_from.id,s.formation_motion!.pivot_to.id,s.to_heading])]);
        const members=groups.get(key)??[];
        members.push(track);groups.set(key,members);
    }
    for(const members of groups.values()){
        if(members.length<2)continue;
        const times=members.map(t=>trackDuration(t,MOVE_STEP_MS));
        const longest=Math.max(...times);
        members.forEach((track,i)=>{if(times[i]>0)track.paceScale=longest/times[i];});
    }
    return built;
}

export function movementDuration(tracks: readonly MovementTrack[], stepMs=MOVE_STEP_MS): number {
    return tracks.reduce((max,t)=>Math.max(max,trackDuration(t,stepMs)),0);
}

// Visual tuning only: neither the navigation solver nor movement costs use
// these parameters. Scouts can settle their heading earlier; larger ships
// carry a broader arc and take longer to reorient.
export const MOTION_STYLE = {
    scout: { curve: 1.25, corner: .75, turn: .2, pace: 1, bank: .25 },
    dreadnaught: { curve: 1.85, corner: 1, turn: 0, pace: 1.55, bank: .12 },
} as const;

type Vec = { x:number; z:number };
type Style = typeof MOTION_STYLE[keyof typeof MOTION_STYLE];
const add=(a:Vec,b:Vec):Vec=>({x:a.x+b.x,z:a.z+b.z});
const sub=(a:Vec,b:Vec):Vec=>({x:a.x-b.x,z:a.z-b.z});
const mul=(a:Vec,t:number):Vec=>({x:a.x*t,z:a.z*t});
const dot=(a:Vec,b:Vec)=>a.x*b.x+a.z*b.z;
const length=(a:Vec)=>Math.hypot(a.x,a.z);
const world=(p:Pick<MovementCell,"q"|"r">):Vec=>({x:Math.sqrt(3)*(p.q+p.r/2),z:1.5*p.r});
const chord=(step:MovementStep):Vec=>sub(world(step.to),world(step.from));
const centre=(track:MovementTrack,cell:MovementCell,heading:HexHeading)=>hullCentre(cell,track.hullLength??1,headingYaw(heading));
const centreChord=(track:MovementTrack,step:MovementStep):Vec=>sub(world(centre(track,step.to,step.to_heading)),world(centre(track,step.from,step.from_heading)));

function smooth(t:number):number { return t*t*(3-2*t); }
function yawDelta(a:number,b:number):number {
    const d=Math.atan2(Math.sin(b-a),Math.cos(b-a));
    return Math.abs(Math.abs(d)-Math.PI)<1e-8?Math.PI:d;
}

function isHalfTurn(step:MovementStep):boolean {
    return Math.abs(Math.abs(yawDelta(headingYaw(step.from_heading),headingYaw(step.to_heading)))-Math.PI)<1e-8;
}

function styleFor(track:MovementTrack):Style {
    return MOTION_STYLE[track.archetype as keyof typeof MOTION_STYLE]??MOTION_STYLE.scout;
}
// Scale visual duration by actual distance travelled, not pivot displacement.
// A long outer-formation manoeuvre no longer has the same time budget as a
// scout moving one cell. Unknown archetypes keep the nominal timing.
export function movementStepDuration(track:MovementTrack,index:number,stepMs=MOVE_STEP_MS):number {
    if(stepMs<=0)return 0;
    if(!track.archetype)return stepMs*(track.paceScale??1);
    const step=track.steps[index];
    const turn=Math.abs(yawDelta(headingYaw(step.from_heading),headingYaw(step.to_heading)));
    return stepMs*styleFor(track).pace*(track.paceScale??1)*Math.max(1,length(chord(step))/Math.sqrt(3),turn/(Math.PI/2));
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
function endpoint(track:MovementTrack,step:MovementStep,heading:HexHeading,style:Style):Vec {
    const d=centreChord(track,step),size=length(d);
    if(size<1e-9||length(chord(step))<1e-9||step.from_heading===step.to_heading)return d;
    const forward=mul(d,1/size);
    if(isHalfTurn(step)){
        // One gentle bow towards the middle heading, with no self-correcting
        // counter-turn. The two endpoint tangents bow to the same side.
        const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
        const mid=a+yawDelta(a,b)/2;
        const nose={x:Math.sin(mid),z:Math.cos(mid)};
        const lateral=sub(nose,mul(forward,dot(nose,forward)));
        return add(d,mul(lateral,size*style.curve*.4*(heading===step.from_heading?1:-1)));
    }
    const yaw=headingYaw(heading);
    const nose={x:Math.sin(yaw),z:Math.cos(yaw)};
    // Add a heading-dependent lateral component, but never force a ship
    // backwards along its chord or make it orbit another ship.
    const lateral=sub(nose,mul(forward,dot(nose,forward)));
    // For a full half-turn the perpendicular projection vanishes. Give
    // it a deterministic side so it remains a real arc, not a straight
    // reverse slide. The forward component stays positive.
    const side=length(lateral)<1e-8&&dot(nose,forward)<0
        ? {x:forward.z,z:-forward.x}:lateral;
    return add(d,mul(side,size*style.curve));
}

type CurveSample={pose:PlaybackPose;bank:number;height?:number;pitch?:number};
// Script a pitch-over followed by a roll upright. At the Euler pole the
// equivalent yaw/roll representation changes, without changing attitude.
function sampleReversal(track:MovementTrack,step:MovementStep,t:number):CurveSample {
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    const from=centre(track,step.from,step.from_heading),to=centre(track,step.to,step.to_heading);
    const phase=(lo:number,hi:number)=>smooth(Math.max(0,Math.min(1,(t-lo)/(hi-lo))));
    const flip=phase(.12,.48),recover=phase(.48,.70);
    const angle=Math.PI*flip;
    const heavy=track.archetype==="dreadnaught";
    const wobble=t>.70?Math.sin((t-.70)/.30*4*Math.PI)*Math.pow((1-t)/.30,2):0;
    const height=(heavy?.65:1.05)*phase(.05,.32)*(1-phase(.42,.78));
    const pitch=flip<.5?-angle:angle-Math.PI;
    const bank=flip<.5?0:Math.PI*(1-recover);
    const travel=smooth(t);
    return {pose:{q:from.q+(to.q-from.q)*travel,r:from.r+(to.r-from.r)*travel,yaw:flip<.5?a:b},
        height,pitch:pitch+wobble*(heavy?.05:.12),bank:bank+wobble*(heavy?.09:.20)};
}
function sampleCurve(track:MovementTrack,index:number,fraction:number,cruising:boolean,stepMs:number):CurveSample {
    const step=track.steps[index],last=index===track.steps.length-1;
    if(isHalfTurn(step))return sampleReversal(track,step,fraction);
    const style=styleFor(track);
    const a=headingYaw(step.from_heading),b=headingYaw(step.to_heading);
    const from=centre(track,step.from,step.from_heading),to=centre(track,step.to,step.to_heading);
    if(fraction===0)return {pose:{...from,yaw:a},bank:0};
    const p=world(from),q=world(to),d=sub(q,p);
    const duration=movementStepDuration(track,index,stepMs);
    // Shared tangent in world units per millisecond, then convert to the
    // current segment's parametric derivative. This preserves velocity even
    // when adjacent segments have very different durations.
    const velocity=(i:number)=>mul(centreChord(track,track.steps[i]),1/movementStepDuration(track,i,stepMs));
    const v0=index>0?mul(corner(velocity(index-1),velocity(index),style),duration):endpoint(track,step,step.from_heading,style);
    const v1=!last?mul(corner(velocity(index),velocity(index+1),style),duration):endpoint(track,step,step.to_heading,style);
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
    const baseYaw=a+yawDelta(a,b)*(turn+style.turn*turn*(1-turn));
    // Analytical tangent and curvature of the SAME curve as the position.
    // Orient into the direction of flight, then settle to the canonical
    // heading at the ends. Bank towards the centre of the actual turn.
    const tangent=add(add(mul(p,6*t2-6*t),mul(v0,3*t2-4*t+1)),
        add(mul(q,-6*t2+6*t),mul(v1,3*t2-2*t)));
    const acceleration=add(add(mul(p,12*t-6),mul(v0,6*t-4)),
        add(mul(q,-12*t+6),mul(v1,6*t-2)));
    const speed2=dot(tangent,tangent);
    // A turn at a fixed navigation anchor still has distinct hull-centre
    // endpoints: interpolate between them without facing along that shift.
    const blend=length(chord(step))<1e-9?0:smooth(Math.min(1,fraction/.22))*smooth(Math.min(1,(1-fraction)/.22));
    const reference=a+yawDelta(a,b)/2;
    const pathYaw=length(d)>1e-8?reference+yawDelta(reference,Math.atan2(d.x,d.z)):reference;
    const facing=speed2>1e-8?pathYaw+yawDelta(pathYaw,Math.atan2(tangent.x,tangent.z)):baseYaw;
    // Tangent following is ambiguous for a reversal: it can steer past the
    // final heading and then unwind. A half turn uses one monotonic yaw.
    const yaw=isHalfTurn(step)?baseYaw:baseYaw+(facing-baseYaw)*blend;
    const curvature=speed2>1e-8?(tangent.z*acceleration.x-tangent.x*acceleration.z)/speed2:0;
    const bank=-style.bank*Math.tanh(curvature*.65)*blend;
    return {pose:{q:pos.x/Math.sqrt(3)-r/2,r,yaw},bank};
}

function sampleFlight(track:MovementTrack,elapsedMs:number,stepMs:number,cruising:boolean):CurveSample {
    if(!track.steps.length)throw new Error("Empty movement track");
    const segment=segmentAt(track,elapsedMs,stepMs);
    if(!segment){
        const end=track.steps[track.steps.length-1];
        return {pose:{...centre(track,end.to,end.to_heading),yaw:headingYaw(end.to_heading)},bank:0};
    }
    // Both classes fly to their resolved berth on an independent continuous
    // curve. Intermediate formation permutations are not aeronautical
    // waypoints. Individual routes still retain their detour waypoints.
    if(track.steps.every(s=>s.formation_motion)){
        const first=track.steps[0],last=track.steps[track.steps.length-1];
        const endToEnd={...first,to:last.to,to_heading:last.to_heading};
        const t=Math.max(0,elapsedMs)/trackDuration(track,stepMs);
        // Aligned formation reversals rotate each berth around the moving
        // pivot rather than crossing the formation centre along a chord.
        if(isHalfTurn(endToEnd)&&track.steps.every(s=>!s.formation_motion!.assemble)){
            const progress=smooth(Math.min(1,t));
            const from=centre(track,first.from,first.from_heading);
            const to=centre(track,last.to,last.to_heading);
            if(progress===0)return {pose:{...from,yaw:headingYaw(first.from_heading)},bank:0};
            const p=world(first.formation_motion!.pivot_from),q=world(last.formation_motion!.pivot_to);
            const offset=sub(world(from),p),endOffset=sub(world(to),q);
            const angle=Math.PI*progress;
            const rotated={x:offset.x*Math.cos(angle)+offset.z*Math.sin(angle),z:offset.z*Math.cos(angle)-offset.x*Math.sin(angle)};
            // Reconcile any canonical endpoint rounding without a snap.
            const correction=mul(add(endOffset,offset),progress);
            const pos=add(add(p,mul(sub(q,p),progress)),add(rotated,correction));
            const r=pos.z/1.5;
            return {pose:{q:pos.x/Math.sqrt(3)-r/2,r,yaw:headingYaw(first.from_heading)+angle},bank:0};
        }
        return sampleCurve({...track,steps:[endToEnd]},0,Math.min(1,t),cruising,stepMs);
    }
    const {index,fraction}=segment;
    const sample=sampleCurve(track,index,fraction,cruising,stepMs);
    // Crossfade the bank across moving joins, using equal time windows
    // on both sides even when the segment durations differ.
    const duration=movementStepDuration(track,index,stepMs);
    for(const left of [index-1,index]){
        if(left<0||left+1>=track.steps.length)continue;
        if(length(chord(track.steps[left]))<1e-9||length(chord(track.steps[left+1]))<1e-9)continue;
        const before=movementStepDuration(track,left,stepMs);
        const after=movementStepDuration(track,left+1,stepMs);
        const window=.22*Math.min(before,after);
        const offset=index===left?(fraction-1)*duration:fraction*duration;
        if(Math.abs(offset)>window)continue;
        if(isHalfTurn(track.steps[left])||isHalfTurn(track.steps[left+1]))continue;
        const a=sampleCurve(track,left,1-window/before,cruising,stepMs).bank;
        const b=sampleCurve(track,left+1,window/after,cruising,stepMs).bank;
        const weight=smooth((offset+window)/(2*window));
        return {...sample,bank:a+(b-a)*weight};
    }
    return sample;
}

// Both samplers return the visual hull centre, never the simulation anchor.
export function sampleMovement(track: MovementTrack, elapsedMs: number, stepMs=MOVE_STEP_MS, cruising=false): PlaybackPose {
    return sampleFlight(track,elapsedMs,stepMs,cruising).pose;
}

// Use the same movement timing and sensor geometry as the renderer, but
// sample navigation anchors rather than the offset physical hull centres.
export function playbackContactVisible(contact:PlaybackUnit, observers:readonly (PlaybackUnit & {visible_radius:number})[], tracks:readonly MovementTrack[], elapsedMs:number, stepMs:number, campaign:boolean, cruising:boolean):boolean {
    const position=(unit:PlaybackUnit)=>{
        const track=tracks.find(t=>t.unitId===unit.id);
        return track?sampleMovement({...track,hullLength:1},elapsedMs,stepMs,cruising&&unit.team_id===0):unit.pos;
    };
    const target=position(contact);
    return observers.some(u=>u.team_id===0&&u.hp>0&&(campaign?withinSensorRange(target,position(u),u.visible_radius):travelDistance(target,position(u))<=u.visible_radius));
}

// Only observable motion may extend the presentation clock. Keep the full
// trajectories for relative sensor sampling, including hidden formation members.
export function observableMovementDuration(tracks:readonly MovementTrack[], units:readonly (PlaybackUnit & {visible_radius:number})[], stepMs:number, campaign:boolean, cruising:boolean, revealAll=false):number {
    if(stepMs<=0)return 0;
    if(revealAll)return movementDuration(tracks,stepMs);
    let duration=movementDuration(tracks.filter(t=>units.some(u=>u.id===t.unitId&&u.team_id===0)),stepMs);
    for(const track of tracks){
        const contact=units.find(u=>u.id===track.unitId&&u.team_id!==0&&u.hp>0);
        if(!contact)continue;
        const end=movementDuration([track],stepMs);
        // Scan backwards at presentation-frame resolution, retaining one
        // sample of padding so the renderer can apply the visibility exit.
        const samples=Math.ceil(end/16);
        for(let i=samples;i>=0;i--){
            const t=end*i/Math.max(1,samples);
            if(t<=duration)break;
            if(playbackContactVisible(contact,units,tracks,t,stepMs,campaign,cruising)){
                duration=Math.max(duration,Math.min(end,t+16));
                break;
            }
        }
    }
    return duration;
}

// Flight stays on the navigation plane. Roll comes from the curve itself.
export type ShipMotionPose=PlaybackPose & {height:number;pitch:number;roll:number};
export function sampleShipMotion(track:MovementTrack,elapsedMs:number,stepMs=MOVE_STEP_MS,cruising=false):ShipMotionPose {
    const {pose,bank,height=0,pitch=0}=sampleFlight(track,elapsedMs,stepMs,cruising);
    return {...pose,height,pitch,roll:bank};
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
