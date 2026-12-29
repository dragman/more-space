import {combatTargetState, type CombatPlan, type CombatShot} from "./combat-playback";
import type {CellRef} from "./bindings/CellRef";

type Point={x:number;y:number};
type Anchor={x:number;y:number;z:number};
const clamp=(t:number)=>Math.min(1,Math.max(0,t));

// One transparent, non-interactive canvas for all effects. The points are
// reprojected each frame while the camera pans/zooms. No per-shot WebGL meshes,
// extra render passes, texture downloads or emitter allocations.
export class CombatEffects {
    readonly layer:HTMLCanvasElement;
    private ctx:CanvasRenderingContext2D;
    get hasAfterglow(){return false;}

    constructor(parent:HTMLElement){
        this.layer=document.createElement("canvas");
        this.layer.className="combat-effects";
        this.layer.setAttribute("aria-hidden","true");
        this.layer.hidden=true;
        const ctx=this.layer.getContext("2d");
        if(!ctx)throw Error("Combat effects canvas unavailable");
        this.ctx=ctx;
        parent.append(this.layer);
    }
    private line(a:Point,b:Point,colour:string,width:number,alpha=1){
        const c=this.ctx;c.globalAlpha=alpha;c.strokeStyle=colour;c.lineWidth=width;c.lineCap="round";
        c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();
    }
    private circle(p:Point,r:number,colour:string,alpha:number,ring=false){
        const c=this.ctx;c.globalAlpha=alpha;c.beginPath();c.arc(p.x,p.y,Math.max(.1,r),0,Math.PI*2);
        if(ring){c.strokeStyle=colour;c.lineWidth=1.5;c.stroke();}else{c.fillStyle=colour;c.fill();}
    }
    private burst(p:Point,t:number,seed:number,large:boolean){
        const c=this.ctx,fade=1-t,reach=large?62:24,count=large?24:9;
        this.circle(p,(large?26:10)*Math.max(.15,t),"#ff994b",fade*.28);
        this.circle(p,(large?47:16)*t+2,"#ffc880",fade*.7,true);
        this.circle(p,(large?14:5)*fade,"#fff5c2",fade*.95);
        for(let i=0;i<count;i++){
            const angle=i*2.399963+seed*.91,speed=.45+((i*17+seed*7)%19)/30;
            const d=reach*t*speed;
            const x=p.x+Math.cos(angle)*d,y=p.y+Math.sin(angle)*d;
            c.globalAlpha=fade*.9;c.fillStyle=i%3===0?"#fff1b2":i%3===1?"#ffad51":"#ea693d";
            c.fillRect(x,y,(large?3:2)*fade+.5,(large?3:2)*fade+.5);
        }
    }
    private text(p:Point,value:string,colour:string,alpha=1,size=14){
        const c=this.ctx;c.globalAlpha=alpha;c.font="700 "+size+"px system-ui, sans-serif";c.textAlign="center";
        c.strokeStyle="#070d18";c.lineWidth=3;c.lineJoin="round";c.strokeText(value,p.x,p.y);c.fillStyle=colour;c.fillText(value,p.x,p.y);
    }
    draw(plan:CombatPlan,elapsed:number,reduced:boolean,project:(p:CellRef)=>Point|undefined,projectMuzzle?:(shot:CombatShot)=>Point|undefined,projectUnit?:(id:number,cell:CellRef)=>Point|undefined,anchors?:(shot:CombatShot)=>{a?:Anchor;b?:Anchor},projectAnchor?:(p:Anchor)=>Point|undefined){
        this.layer.hidden=false;
        const w=this.layer.clientWidth,h=this.layer.clientHeight;if(!w||!h)return;
        const dpr=Math.min(2,window.devicePixelRatio||1),width=Math.round(w*dpr),height=Math.round(h*dpr);
        if(this.layer.width!==width||this.layer.height!==height){this.layer.width=width;this.layer.height=height;}
        const c=this.ctx;c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,h);
        const time=reduced?plan.duration:elapsed;
        if(!reduced)for(const [i,s] of plan.shots.entries()){
            const after=time-s.impact;
            if(!s.destroyed||!s.hit||!s.to||after<0||after>540)continue;
            const b=s.targetId!==undefined&&projectUnit?projectUnit(s.targetId,s.to):project(s.to);
            if(b){this.burst(b,clamp(after/540),i,true);this.circle(b,30+after*.10,"#ffb36b",Math.max(0,1-after/540)*.8,true);}
        }
        for(const target of plan.targets){
            const p=projectUnit?projectUnit(target.id,target.pos):project(target.pos);if(!p)continue;
            if(!reduced&&!plan.shots.some(s=>s.targetId===target.id&&s.start<=time))continue;
            const state=combatTargetState(plan,target,time);
            const width=48,x=p.x-width/2,y=p.y+18;
            c.globalAlpha=1;c.fillStyle="#07101ce8";c.fillRect(x-2,y-2,width+4,8);
            c.fillStyle="#35475a";c.fillRect(x,y,width,4);
            c.fillStyle=target.friendly?"#67e1a4":"#ff6967";c.fillRect(x,y,width*clamp(state.hp/Math.max(1,target.maxHp)),4);
            this.text({x:p.x,y:y+17},state.hp+" HP","#d9e9f6",1,11);
            if(state.lastImpact!==null){
                const age=reduced?0:clamp((time-state.lastImpact)/540);
                const label=state.destroyed?"DESTROYED":state.damage>0?"−"+state.damage+" HP":"MISS";
                const colour=state.destroyed?"#ffc272":state.damage>0?"#ff9991":"#b3c9dc";
                this.text({x:p.x+15,y:p.y-14-age*16},label,colour,Math.max(.35,1-age*.65),state.destroyed?12:15);
            }
        }
        c.globalAlpha=1;
    }
    clear(){this.layer.hidden=true;this.ctx.clearRect(0,0,this.layer.width,this.layer.height);}
    drawAfterglow(project:(p:CellRef)=>Point|undefined,projectAnchor:(p:Anchor)=>Point|undefined){
        if(!this.hasAfterglow)return;
        this.draw({shots:[],targets:[],duration:0},0,false,project,undefined,undefined,undefined,projectAnchor);
        if(!this.hasAfterglow)this.clear();
    }
    dispose(){this.clear();this.layer.remove();}
}
