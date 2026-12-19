import {
    init_campaign, campaign_state, campaign_deploy_formed, campaign_set_loadout_group, campaign_submit_formed, campaign_settle,
    campaign_repair, campaign_buy, campaign_hull_catalogue, equipment_catalogue,
    campaign_deployment_status, campaign_revision, campaign_preview_route, campaign_preview_salvage_approach, campaign_cargo_action,
    campaign_fit, campaign_unfit, campaign_repair_module
} from "../pkg/more_space.js";
import type { TurnLog } from "./bindings/TurnLog";
import type { ExtractionOrder, LootOrder, CargoAction, FormationMove, FormationView, GroupQueue, RoutePreview, SalvageApproach } from "./formation-orders";
import type { CommandReply } from "./bindings/CommandReply";

import { equipmentName, definition, fittingBudget, fittingProblem, hullHardpoints, moduleRepairCost, moduleBonuses,
    type OwnedModule as Module, type FittingShip as Ship, type EquipmentCatalogue } from "./equipment-fitting";
type State = { formation_groups:Record<number,number>; credits: number; fleet: Ship[]; stash: Module[]; asset_value: number; expeditions: number; active: boolean };
type Settlement = { expedition:number; returned:Ship[]; destroyed:number[]; stranded:number[]; extracted_value:number; lost_value:number; stranded_value:number; recovered_modules:Module[]; equipment_lost_value:number };
type Deployment = { formations:FormationView[]; ships:{unit_id:number;ship_id:number;max_hp:number;cash_cargo:number;modules:Module[]}[]; secured_cash:number; secured_modules:number; returned:number[]; destroyed:number[]; ready:boolean };
export function unwrap<T>(json:string):T {
    const r=JSON.parse(json);
    if (!r.ok) throw new Error(r.error || "Campaign operation failed");
    return r.value as T;
}
function element<K extends keyof HTMLElementTagNameMap>(tag:K, text?:string):HTMLElementTagNameMap[K] {
    const e=document.createElement(tag); if(text!==undefined)e.textContent=text; return e;
}
function button(text:string, action:()=>void, disabled=false):HTMLButtonElement {
    const b=element("button",text); b.disabled=disabled; b.addEventListener("click",action); return b;
}
export class CampaignUI {
    private panel=document.getElementById("campaignPanel")!;
    private content=document.getElementById("campaignContent")!;
    private message=document.getElementById("campaignMessage")!;
    private app=document.getElementById("app")!;
    private title=this.panel.querySelector("h1")!;
    private hulls=JSON.parse(campaign_hull_catalogue()) as {hulls:{archetype:string;price:number;max_hp:number}[];max_fleet:number;repair_per_hp:number};
    private catalogue=JSON.parse(equipment_catalogue()) as EquipmentCatalogue;
    private fittingShipId:number|undefined;
    private selected=new Set<number>();
    private before:State|null=null;
    private seed=BigInt(Date.now());
    private initialSeed():bigint {
        const raw=new URLSearchParams(location.search).get("seed");
        if(raw!==null && /^\d{1,20}$/.test(raw)){
            const value=BigInt(raw);
            if(value < (1n<<64n)-1000n)return value;
        }
        return BigInt(Date.now());
    }
    deployment:Deployment|null=null;
    constructor(private onDeploy:(log:TurnLog, seed:bigint)=>void, private onEnd:()=>void) {}
    start():void {
        this.seed=this.initialSeed();
        const s=unwrap<State>(init_campaign());
        this.selected=new Set(s.fleet.map(x=>x.id));
        this.fittingShipId=undefined;
        this.hangar();
    }
    private state():State { return unwrap<State>(campaign_state()); }
    private hull(ship:Ship) { return this.hulls.hulls.find(h=>h.archetype===ship.archetype)!; }
    private maxHp(ship:Ship):number { return this.hull(ship).max_hp+Object.values(ship.modules).reduce((n,m)=>n+(this.catalogue.modules.find(d=>d.kind===m.kind)?.hp??0),0); }
    private value(ship:Ship):number { return this.hull(ship).price+Object.values(ship.modules).reduce((n,m)=>{const p=this.catalogue.modules.find(d=>d.kind===m.kind)?.price??0;return n+p-Math.ceil(p*(100-m.integrity)/200)},0); }
    private safely(action:()=>void):void { try{action();}catch(e){this.message.textContent=(e as Error).message;} }
    hangar():void {
        const s=this.state();
        this.title.textContent="Fleet hangar";
        this.panel.hidden=false; this.app.hidden=true; this.content.replaceChildren();
        this.message.textContent="Campaign is held in memory. Reloading or leaving this page loses progress.";
        this.selected=new Set([...this.selected].filter(id=>s.fleet.some(x=>x.id===id)));
        this.content.append(element("p",`Credits: ${s.credits} CR · Asset value: ${s.asset_value} CR · Expeditions: ${s.expeditions}`));
        this.content.append(element("h2","Owned ships"));
        for(const ship of s.fleet){
            const card=element("div");card.className="fleet-card";
            const label=element("label");const check=element("input");check.type="checkbox";check.checked=this.selected.has(ship.id);check.dataset.shipId=String(ship.id);
            check.addEventListener("change",()=>{if(check.checked)this.selected.add(ship.id);else this.selected.delete(ship.id);this.hangar();});
            label.append(check,document.createTextNode(` ${ship.archetype} #${ship.id} · Hull ${ship.hp}/${this.maxHp(ship)} · ${this.value(ship)} CR`));
            const cost=(this.maxHp(ship)-ship.hp)*this.hulls.repair_per_hp;
            card.append(label);
            const group=element("select");group.dataset.formationShip=String(ship.id);group.setAttribute("aria-label","Formation for "+ship.archetype+" #"+ship.id);
            for(let i=1;i<=this.hulls.max_fleet;i++){const option=element("option","Formation "+i);option.value=String(i);group.append(option);}
            group.value=String(s.formation_groups[ship.id]??1);
            group.onchange=()=>this.safely(()=>{unwrap(campaign_set_loadout_group(ship.id,Number(group.value)));this.hangar();});
            card.append(group);
            card.append(button(`Repair (${cost} CR)`,()=>this.safely(()=>{unwrap(campaign_repair(ship.id));this.hangar();}),cost===0||cost>s.credits));
            this.content.append(card);
        }
        const actions=element("div");actions.className="actions";
        for(const h of this.hulls.hulls)actions.append(button(`Buy ${h.archetype} (${h.price} CR)`,()=>this.safely(()=>{const id=unwrap<number>(campaign_buy(h.archetype));this.selected.add(id);this.hangar();}),s.credits<h.price||s.fleet.length>=this.hulls.max_fleet));
        this.content.append(actions);
        this.renderFitting(s);
        const atRisk=s.fleet.filter(x=>this.selected.has(x.id)).reduce((n,x)=>n+this.value(x),0);
        this.content.append(element("p",`${this.selected.size} ships selected · ${atRisk} CR at risk`));
        const deploy=button("Deploy selected ships",()=>this.safely(()=>{
            this.before=this.state();
            const seed=this.seed++;
            const log=unwrap<TurnLog>(campaign_deploy_formed(seed,JSON.stringify([...this.selected].sort((a,b)=>a-b))));
            this.panel.hidden=true;this.app.hidden=false;this.refresh();this.onDeploy(log,seed);
        }),!this.selected.size);deploy.id="deployBtn";this.content.append(deploy);
        if(!s.fleet.length&&s.credits<Math.min(...this.hulls.hulls.map(h=>h.price))){
            this.content.append(element("p","No deployable ships or affordable replacements. Campaign ended."));
            this.content.append(button("Start new campaign",()=>{if(confirm("Discard this campaign?"))this.start();}));
        }
    }
    private renderFitting(state:State):void {
        const section=element("section");section.className="fitting-panel";
        section.setAttribute("aria-labelledby","fittingTitle");
        const title=element("h2","Equipment fitting");title.id="fittingTitle";section.append(title);
        const ship=state.fleet.find(s=>s.id===this.fittingShipId)??state.fleet[0];
        this.fittingShipId=ship?.id;
        const update=(message:string,action:()=>void)=>this.safely(()=>{
            action();this.hangar();
            this.message.textContent=message+" · Campaign progress is held in memory.";
        });
        const moduleText=(module:Module)=>{
            const def=definition(this.catalogue,module.kind);
            const lines=element("div");lines.className="fitting-module-text";
            const name=element("strong",equipmentName(module.kind));lines.append(name);
            const detail=element("span",module.integrity+"% condition"+(def?" · "+def.fitting_cost+" fitting points":""));detail.className="fitting-muted";lines.append(detail);
            if(def){const bonuses=element("span",moduleBonuses(def));bonuses.className="fitting-bonuses";lines.append(bonuses);}
            return lines;
        };
        if(ship){
            const header=element("div");header.className="fitting-header";
            const label=element("label","Refit ship");label.htmlFor="fittingShip";
            const selector=element("select");selector.id="fittingShip";
            for(const s of state.fleet){
                const option=element("option",equipmentName(s.archetype)+" #"+s.id);
                option.value=String(s.id);selector.append(option);
            }
            selector.value=String(ship.id);
            selector.onchange=()=>{this.fittingShipId=Number(selector.value);this.hangar();document.getElementById("fittingShip")?.focus();};
            label.append(selector);header.append(label);
            const budget=fittingBudget(ship,this.catalogue);
            const capacity=element("div");capacity.className="fitting-capacity";
            const capacityText=element("span",budget.used+" / "+budget.capacity+" fitting points");capacityText.id="fittingBudget";
            const meter=element("progress");meter.max=Math.max(1,budget.capacity);meter.value=budget.used;meter.setAttribute("aria-labelledby","fittingBudget");
            capacity.append(capacityText,meter);header.append(capacity);
            section.append(header);
            const slots=element("div");slots.className="fitting-slots";
            for(const point of hullHardpoints(ship,this.catalogue)){
                const slot=element("div");slot.className="fitting-slot";slot.dataset.fittingSlot=point.slot;
                slot.append(element("h3",equipmentName(point.slot)));
                const fitted=ship.modules[point.slot];
                if(fitted){
                    slot.dataset.moduleId=String(fitted.id);slot.classList.add("fitting-filled");
                    slot.append(moduleText(fitted));
                    const remove=button("Remove",()=>update(equipmentName(fitted.kind)+" returned to storage",()=>{unwrap(campaign_unfit(ship.id,point.slot));}));
                    remove.setAttribute("aria-label","Remove "+equipmentName(fitted.kind)+" from "+equipmentName(ship.archetype)+" #"+ship.id);
                    slot.append(remove);
                }else slot.append(element("span","Empty"));
                slots.append(slot);
            }
            section.append(slots);
        }else section.append(element("p","No ships available for refitting."));
        const recovered=element("h3","Recovered equipment");section.append(recovered);
        if(!state.stash.length)section.append(element("p","No recovered modules. Extract equipment in a ship’s cargo hold to add it to storage."));
        const stash=element("div");stash.className="fitting-stash";
        for(const module of state.stash){
            const card=element("div");card.className="fitting-stash-item";card.dataset.stashedModule=String(module.id);
            card.append(moduleText(module));
            const actions=element("div");actions.className="fitting-actions";
            const problem=ship?fittingProblem(ship,module,this.catalogue):"No ship available";
            const fit=button(ship?"Fit to #"+ship.id:"Fit",()=>{
                if(ship)update(equipmentName(module.kind)+" fitted to ship #"+ship.id,()=>{unwrap(campaign_fit(ship.id,module.id));});
            },!!problem);
            fit.setAttribute("aria-label","Fit "+equipmentName(module.kind)+(ship?" to "+equipmentName(ship.archetype)+" #"+ship.id:""));
            if(problem)fit.title=problem;
            actions.append(fit);
            const cost=moduleRepairCost(module,this.catalogue);
            if(cost!==null&&cost>0){
                const repair=button("Repair ("+cost+" CR)",()=>update(equipmentName(module.kind)+" repaired",()=>{unwrap(campaign_repair_module(module.id));}),cost>state.credits);
                repair.setAttribute("aria-label","Repair "+equipmentName(module.kind)+" for "+cost+" credits");
                actions.append(repair);
            }
            card.append(actions);
            if(problem){const reason=element("span",problem);reason.className="fitting-muted";card.append(reason);}
            stash.append(card);
        }
        section.append(stash);this.content.append(section);
    }
    previewRoute(group:GroupQueue):RoutePreview {
        return unwrap<RoutePreview>(campaign_preview_route(JSON.stringify({unit_ids:group.unitIds,targets:group.targets.map(Number)})));
    }
    previewSalvageApproach(ids:number[],target:string):SalvageApproach|null {
        return unwrap<SalvageApproach|null>(campaign_preview_salvage_approach(JSON.stringify({unit_ids:ids,target_cell_id:Number(target)})));
    }
    revision():bigint { return BigInt(unwrap<string>(campaign_revision())); }
    submitFormations(id:bigint,orders:FormationMove[],extraction:ExtractionOrder[],loot:LootOrder[]=[]):CommandReply {
        return unwrap<CommandReply>(campaign_submit_formed(id,this.revision(),JSON.stringify({moves:orders,extraction,loot})));
    }
    cargoAction(action:CargoAction):TurnLog {
        return unwrap<TurnLog>(campaign_cargo_action(this.revision(),JSON.stringify(action)));
    }
    refresh():void {
        this.deployment=unwrap<Deployment>(campaign_deployment_status());
        const d=this.deployment;
        const carriedCash=d.ships.reduce((sum,s)=>sum+s.cash_cargo,0);
        const carriedModules=d.ships.reduce((sum,s)=>sum+s.modules.length,0);
        document.getElementById("campaignTacticalStatus")!.textContent=`Carried: ${carriedCash} CR · ${carriedModules} modules | Secured: ${d.secured_cash} CR · ${d.secured_modules} modules · Returned ${d.returned.length} · Lost ${d.destroyed.length}`;
    }
    settle(abandon:boolean):void {
        if(abandon&&!confirm("Abandon all ships still deployed and their cargo? This cannot be undone."))return;
        const s=unwrap<Settlement>(campaign_settle(abandon));
        const after=this.state();
        this.deployment=null;this.onEnd();this.app.hidden=true;this.panel.hidden=false;
        this.title.textContent=`Expedition ${s.expedition} settled`;
        this.message.textContent="Only extracted cargo and equipment have been secured.";
        this.content.replaceChildren();
        const lines=[
            `Returned ships: ${s.returned.map(x=>"#"+x.id).join(", ")||"none"}`,
            `Destroyed: ${s.destroyed.map(x=>"#"+x).join(", ")||"none"}`,
            `Abandoned: ${s.stranded.map(x=>"#"+x).join(", ")||"none"}`,
            `Extracted cash: +${s.extracted_value} CR`,
            `Cargo lost or abandoned: ${s.lost_value+s.stranded_value} CR`,
            `Equipment lost: ${s.equipment_lost_value} CR`,
            `Recovered modules: ${s.recovered_modules.length}`,
            `Asset value change: ${after.asset_value-(this.before?.asset_value??after.asset_value)} CR (before repairs)`,
            `Credits available: ${after.credits} CR`
        ];
        for(const line of lines)this.content.append(element("p",line));
        const back=button("Return to hangar",()=>{this.selected=new Set(after.fleet.map(x=>x.id));this.hangar();});back.id="returnHangarBtn";this.content.append(back);
    }
}
