import {activityDescription,activityFraction,activityLabel,placeActivityBadges,type ActivityAnchor,type UnitActivity} from "./unit-activities";

type Entry={element:HTMLElement;activity:UnitActivity;signature:string};
export class ActivityHud {
    private readonly layer:HTMLElement;
    private readonly entries=new Map<number,Entry>();
    constructor(parent:HTMLElement){
        this.layer=document.createElement("div");
        this.layer.className="unit-activity-layer";
        this.layer.setAttribute("aria-label","Ship activities");
        parent.append(this.layer);
    }
    sync(activities:readonly UnitActivity[],shipName:(id:number)=>string){
        const live=new Set(activities.map(a=>a.unitId));
        for(const [id,entry] of this.entries)if(!live.has(id)){
            entry.element.remove();this.entries.delete(id);
        }
        for(const activity of activities){
            let entry=this.entries.get(activity.unitId);
            if(!entry){
                const element=document.createElement("div");
                element.className="unit-activity";
                element.dataset.unitId=String(activity.unitId);
                element.setAttribute("role","img");
                element.hidden=true;
                // CSS draws the small lock/lightning pictograms and the
                // clockwise progress mask, so they stay crisp at every zoom.
                element.innerHTML='<span class="activity-dial" aria-hidden="true"><span class="activity-icon"></span></span><span class="activity-count" aria-hidden="true"></span>';
                this.layer.append(element);
                entry={element,activity,signature:""};
                this.entries.set(activity.unitId,entry);
            }
            const signature=JSON.stringify(activity);
            if(entry.signature===signature)continue;
            entry.signature=signature;entry.activity=activity;
            const el=entry.element;
            el.dataset.kind=activity.kind;el.dataset.phase=activity.phase;
            el.dataset.progress=String(activity.progress);
            el.dataset.required=activity.required===null?"":String(activity.required);
            el.style.setProperty("--activity-progress",100*activityFraction(activity)+"%");
            el.querySelector(".activity-count")!.textContent=activityLabel(activity);
            el.setAttribute("aria-label",activityDescription(activity,shipName(activity.unitId)));
        }
    }
    get size(){return this.entries.size;}
    project(anchor:(id:number)=>ActivityAnchor|undefined){
        const anchors:ActivityAnchor[]=[];
        for(const [id,entry] of this.entries){
            const p=anchor(id);
            entry.element.hidden=!p;
            if(p)anchors.push(p);
        }
        for(const p of placeActivityBadges(anchors)){
            const el=this.entries.get(p.unitId)!.element;
            el.style.left=p.x+"px";el.style.top=p.y+"px";
            el.style.setProperty("--activity-stem",p.stem+"px");
        }
    }
    dispose(){this.entries.clear();this.layer.remove();}
}
