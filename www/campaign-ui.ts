import { campaignOptions } from "./campaign-options";
import { equipmentRarity, equipmentPresentation } from "./assets/rarity-paint";
import {
    init_capital_campaign, init_capital_campaign_fixture, campaign_deploy_contact_fixture, campaign_deploy_extraction_fixture, campaign_deploy_credit_stacking_fixture, campaign_deploy_salvage_approach_fixture, campaign_deploy_capital_pose_fixture, campaign_deploy_all_in, campaign_state, campaign_deploy_formed, campaign_deploy_without_enemies, campaign_enable_god_mode, campaign_deploy_epic_loot, campaign_set_loadout_group, campaign_submit_formed, campaign_settle,
    campaign_repair, campaign_buy, campaign_hull_catalogue, equipment_catalogue,
    campaign_deployment_status, campaign_revision, campaign_preview_route, campaign_preview_reachability, campaign_preview_salvage_approach, campaign_cargo_action,
    campaign_fit, campaign_unfit, campaign_repair_module
} from "../pkg/more_space.js";
import { CapitalInspection } from "./capital-inspection";
import type { ReachabilityPreview } from "./bindings/ReachabilityPreview";
import type { TurnLog } from "./bindings/TurnLog";
import type { ExtractionOrder, LootOrder, CargoAction, FormationMove, FormationView, GroupQueue, RoutePreview, SalvageApproach } from "./formation-orders";
import type { CommandReply } from "./bindings/CommandReply";

import { equipmentName, definition, fittingProblem, hullHardpoints, moduleRepairCost, moduleBonuses,
    type OwnedModule as Module, type FittingShip as Ship, type EquipmentCatalogue } from "./equipment-fitting";
type State = { capital_ship_id?:number; campaign_over:boolean; formation_groups:Record<number,number>; credits: number; fleet: Ship[]; stash: Module[]; asset_value: number; expeditions: number; active: boolean };
type Settlement = { expedition:number; returned:Ship[]; destroyed:number[]; stranded:number[]; extracted_value:number; lost_value:number; stranded_value:number; recovered_modules:Module[]; equipment_lost_value:number };
type Deployment = { capital_ship_id?:number; capital_at_risk:boolean; campaign_over:boolean; formations:FormationView[]; ships:{unit_id:number;ship_id:number;max_hp:number;cash_cargo:number;modules:Module[]}[]; secured_cash:number; secured_modules:number; returned:number[]; destroyed:number[]; ready:boolean };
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
    private hulls=JSON.parse(campaign_hull_catalogue()) as {hulls:{archetype:string;price:number;bare_price:number;max_hp:number;purchasable:boolean}[];max_fleet:number;repair_per_hp:number};
    private catalogue=JSON.parse(equipment_catalogue()) as EquipmentCatalogue;
    private fittingShipId:number|undefined;
    private inspection:CapitalInspection|null=null;
    private hangarDrawerOpen=false;
    private launching=false;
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
        this.closeInspection();
        const fixture=campaignOptions().testFleet;
        const s=unwrap<State>(fixture?init_capital_campaign_fixture():init_capital_campaign());
        this.selected=new Set(s.fleet.filter(x=>x.id!==s.capital_ship_id).map(x=>x.id));
        this.fittingShipId=s.capital_ship_id;
        this.hangar();
    }
    private state():State { return unwrap<State>(campaign_state()); }
    private hull(ship:Ship) { return this.hulls.hulls.find(h=>h.archetype===ship.archetype)!; }
    private maxHp(ship:Ship):number { return this.hull(ship).max_hp+Object.values(ship.modules).reduce((n,m)=>n+(this.catalogue.modules.find(d=>d.kind===m.kind)?.hp??0),0); }
    private value(ship:Ship):number { return this.hull(ship).bare_price+Object.values(ship.modules).reduce((n,m)=>{const p=this.catalogue.modules.find(d=>d.kind===m.kind)?.price??0;return n+p-Math.ceil(p*(100-m.integrity)/200)},0); }
    private safely(action:()=>void):void { try{action();}catch(e){this.message.textContent=(e as Error).message;} }
    private closeInspection():void {
        this.inspection?.dispose();this.inspection=null;
    }
    private deploy(allIn:boolean):void {
        if(this.launching)return;
        this.safely(()=>{
            const state=this.state();
            if(allIn&&!confirm("ALL IN: Deploy your capital ship and selected escorts? Losing or abandoning your capital ship ends the campaign permanently."))return;
            const ids=[...this.selected].sort((a,b)=>a-b);
            const seed=this.seed;
            const options=campaignOptions();
            if(options.conflictingFixtures) throw new Error("Choose only one scenario fixture.");
            const fixture=options.fixture;
            if(fixture && (allIn !== (fixture==="testCapitalPose"))) throw new Error("Scenario fixture does not match deployment type.");
            if(fixture && (options.epicLoot || options.noEnemies)) throw new Error("Fixed scenario fixtures cannot combine with loot or enemy overrides.");
            if(allIn && (options.epicLoot || options.noEnemies)) throw new Error("Loot and enemy overrides require escort deployment.");
            const roster=JSON.stringify(ids);
            let log=unwrap<TurnLog>(
                allIn ? (fixture==="testCapitalPose" ? campaign_deploy_capital_pose_fixture() : campaign_deploy_all_in(seed,roster)) :
                fixture==="testContact" ? campaign_deploy_contact_fixture() :
                fixture==="testSalvage" ? campaign_deploy_credit_stacking_fixture() :
                fixture==="testExtraction" ? campaign_deploy_extraction_fixture() :
                fixture==="testSalvageApproach" ? campaign_deploy_salvage_approach_fixture() :
                options.noEnemies ? campaign_deploy_without_enemies(seed,roster,options.epicLoot) :
                options.epicLoot ? campaign_deploy_epic_loot(seed,roster) : campaign_deploy_formed(seed,roster));
            if(options.godMode) log=unwrap<TurnLog>(campaign_enable_god_mode());
            this.before=state;this.seed++;
            const finish=()=>{this.launching=false;this.closeInspection();this.panel.hidden=true;this.app.hidden=false;this.refresh();this.onDeploy(log,seed);};
            this.launching=true;
            if(this.inspection){
                this.content.inert=true;
                this.inspection.depart(ids,allIn,()=>{this.content.inert=false;finish();});
            }else finish();
        });
    }
    hangar():void {
        const s=this.state();
        this.title.textContent="Capital ship";
        this.panel.hidden=false; this.app.hidden=true; this.content.replaceChildren();
        if(s.campaign_over){
            this.closeInspection();this.title.textContent="Campaign over";
            this.message.textContent="Your capital ship was lost. There is no base to return to.";
            this.content.append(button("Start new campaign",()=>this.start()));return;
        }
        this.message.textContent="Progress is held in memory until you leave or reload.";
        const capital=s.fleet.find(x=>x.id===s.capital_ship_id)!;
        const escorts=s.fleet.filter(x=>x.id!==s.capital_ship_id);
        this.selected=new Set([...this.selected].filter(id=>escorts.some(x=>x.id===id)));
        const inspected=s.fleet.find(x=>x.id===this.fittingShipId)??capital;
        this.fittingShipId=inspected.id;
        const capitalValue=this.value(capital);
        const risk=escorts.filter(x=>this.selected.has(x.id)).reduce((n,x)=>n+this.value(x),0);
        const account=element("p",`Credits: ${s.credits} CR · Asset value: ${s.asset_value} CR · Expeditions: ${s.expeditions}`);
        account.className="hangar-account";this.content.append(account);
        const bridge=element("section");bridge.className="capital-bridge";
        const viewport=element("div");viewport.className="capital-viewport";
        const fallback=element("p","3D inspection unavailable on this device.");fallback.className="inspection-fallback";
        try{
            if(!this.inspection)this.inspection=new CapitalInspection(id=>{
                if(this.launching)return;
                const shipId=id??this.state().capital_ship_id;
                if(this.fittingShipId===shipId)return;
                this.fittingShipId=shipId;this.hangar();
            },id=>this.selectHardpoint(id));
            viewport.append(this.inspection.canvas,this.inspection.markers);
            this.inspection.show("capital",capital.modules);
            this.inspection.showFleet(escorts);
            this.inspection.focus(inspected.id===capital.id?null:inspected.id);
        }catch(e){this.closeInspection();viewport.append(fallback);}
        const caption=element("div");caption.className="inspection-caption";
        caption.append(element("strong",inspected.id===capital.id?"Capital ship · #"+capital.id:equipmentName(inspected.archetype)+" · #"+inspected.id));
        caption.append(button("Reset view",()=>this.inspection?.reset(),!this.inspection));
        viewport.append(caption);
        const details=element("div");details.className="capital-controls";
        details.append(element("h2",inspected.id===capital.id?"Your mobile base":equipmentName(inspected.archetype)+" #"+inspected.id));
        const health=element("progress");health.max=this.maxHp(inspected);health.value=inspected.hp;health.setAttribute("aria-label","Hull condition");
        details.append(element("p",`Hull ${inspected.hp}/${this.maxHp(inspected)} · ${this.value(inspected)} CR`),health);
        const cost=(this.maxHp(inspected)-inspected.hp)*this.hulls.repair_per_hp;
        details.append(button(`Repair inspected hull (${cost} CR)`,()=>this.safely(()=>{unwrap(campaign_repair(inspected.id));this.hangar();}),cost===0||cost>s.credits));
        if(inspected.id!==capital.id)details.append(button("Inspect capital ship",()=>{this.fittingShipId=capital.id;this.hangar();}));
        const deploy=button("Launch expedition",()=>this.deploy(false),!this.selected.size);deploy.id="deployBtn";
        const allIn=button("All in · Deploy capital ship",()=>this.deploy(true));allIn.id="allInBtn";allIn.className="all-in";
        details.append(element("h2","Deployment"),deploy,element("p",`${this.selected.size} escorts · ${risk} CR at risk. Capital ship stays safe.`),
            allIn,element("p",`Capital ship + ${this.selected.size} escorts · ${capitalValue+risk} CR in deployed hulls and fittings. Loss of capital ship ends campaign.`));
        bridge.append(viewport,details);this.content.append(bridge);
        this.content.append(element("h2","Docked escort fleet"));
        for(const ship of escorts){
            const card=element("div");card.className="fleet-card";
            const label=element("label");const check=element("input");check.type="checkbox";check.checked=this.selected.has(ship.id);check.dataset.shipId=String(ship.id);
            check.addEventListener("change",()=>{if(check.checked)this.selected.add(ship.id);else this.selected.delete(ship.id);this.hangar();});
            label.append(check,document.createTextNode(` ${equipmentName(ship.archetype)} #${ship.id} · Hull ${ship.hp}/${this.maxHp(ship)} · ${this.value(ship)} CR`));
            const repair=(this.maxHp(ship)-ship.hp)*this.hulls.repair_per_hp;
            card.append(label);
            const inspect=button("Inspect",()=>{this.fittingShipId=ship.id;this.hangar();});
            inspect.dataset.inspectShip=String(ship.id);inspect.setAttribute("aria-label","Inspect "+equipmentName(ship.archetype)+" #"+ship.id);inspect.setAttribute("aria-pressed",String(inspected.id===ship.id));card.append(inspect);
            const group=element("select");group.dataset.formationShip=String(ship.id);group.setAttribute("aria-label","Formation for "+ship.archetype+" #"+ship.id);
            for(let i=1;i<=this.hulls.max_fleet;i++){const option=element("option","Formation "+i);option.value=String(i);group.append(option);}
            group.value=String(s.formation_groups[ship.id]??1);
            group.onchange=()=>this.safely(()=>{unwrap(campaign_set_loadout_group(ship.id,Number(group.value)));});
            const advanced=element("details");advanced.append(element("summary","Formation"),group);card.append(advanced);
            card.append(button(`Repair (${repair} CR)`,()=>this.safely(()=>{unwrap(campaign_repair(ship.id));this.hangar();}),repair===0||repair>s.credits));
            this.content.append(card);
        }
        if(!escorts.length)this.content.append(element("p","No escorts docked. Buy a replacement or deploy the capital ship alone."));
        const actions=element("div");actions.className="actions";
        for(const h of this.hulls.hulls.filter(h=>h.purchasable))actions.append(button(`Buy ${h.archetype} (${h.price} CR)`,()=>this.safely(()=>{const id=unwrap<number>(campaign_buy(h.archetype));this.selected.add(id);this.hangar();}),s.credits<h.price||s.fleet.length>=this.hulls.max_fleet));
        this.content.append(actions);
        this.renderFitting(s);
        // Keep the existing controls and selectors, but give the scene priority.
        const drawer=element("details");drawer.className="hangar-drawer";
        drawer.open=this.hangarDrawerOpen||typeof location==="undefined"||campaignOptions().instrumentation;
        drawer.addEventListener("toggle",()=>{this.hangarDrawerOpen=drawer.open;});
        drawer.append(element("summary","Fleet & equipment"));
        const drawerBody=element("div");drawerBody.className="hangar-drawer-body";
        const toolbar=element("div");toolbar.className="hangar-toolbar";
        toolbar.append(deploy,allIn);
        drawerBody.append(details);
        for(const child of Array.from(this.content.children)){
            if(child!==account&&child!==bridge)drawerBody.append(child);
        }
        drawer.append(drawerBody);
        this.content.append(toolbar,drawer);
    }
    private selectHardpoint(id:string):void {
        if(this.launching)return;
        const state=this.state();
        const ship=state.fleet.find(s=>s.id===this.fittingShipId);
        const point=ship&&hullHardpoints(ship,this.catalogue).find(p=>p.key===id);
        if(!ship||!point)return;
        this.content.querySelector(".context-fitting")?.remove();
        const panel=element("section");panel.className="context-fitting";panel.dataset.contextHardpoint=id;
        panel.setAttribute("aria-label","Hardpoint equipment");
        const header=element("div");header.className="context-fitting-header";
        const close=button("×",()=>{panel.remove();this.inspection?.clearMountSelection();});
        close.setAttribute("aria-label","Close hardpoint equipment");
        header.append(element("strong",equipmentName(id)),close);panel.append(header);
        const update=(action:()=>void)=>this.safely(()=>{action();this.hangar();this.selectHardpoint(id);});
        const tile=(module:Module,action:()=>void,label:string,disabled=false)=>{
            const b=button("",action,disabled);b.className="context-module";
            b.setAttribute("aria-label",label);b.title=label;
            const icon=element("img");icon.alt="";icon.src=`${import.meta.env?.BASE_URL ?? "./"}assets/inventory/${module.kind}.png`;
            icon.addEventListener("error",()=>icon.remove(),{once:true});
            b.append(icon,element("span",equipmentName(module.kind)),element("small",module.integrity+"%"));
            return b;
        };
        const fitted=ship.modules[id];
        if(fitted){
            const remove=tile(fitted,()=>update(()=>{unwrap(campaign_unfit(ship.id,id));}),"Remove "+equipmentName(fitted.kind));
            remove.append(element("span","−"));panel.append(remove);
        }else{
            const compatible=state.stash.filter(m=>definition(this.catalogue,m.kind)?.slot===point.slot);
            const grid=element("div");grid.className="context-module-grid";
            for(const module of compatible){
                const problem=fittingProblem(ship,module,this.catalogue,id);
                const fit=tile(module,()=>update(()=>{unwrap(campaign_fit(ship.id,module.id,id));}),"Fit "+equipmentName(module.kind),!!problem);
                if(problem)fit.title=problem;
                grid.append(fit);
            }
            if(!compatible.length)panel.append(element("p","No compatible equipment in storage."));
            panel.append(grid);
        }
        this.content.append(panel);
    }
    private renderFitting(state:State):void {
        const section=element("section");section.className="fitting-panel";
        section.setAttribute("aria-labelledby","fittingTitle");
        const title=element("h2","Equipment storage");title.id="fittingTitle";section.append(title);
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
            const detail=element("span",module.integrity+"% condition");detail.className="fitting-muted";lines.append(detail);
            if(def){const bonuses=element("span",moduleBonuses(def));bonuses.className="fitting-bonuses";lines.append(bonuses);}
            const row=element("div");row.className="fitting-module-preview";
            const presentation=equipmentPresentation(module.kind);
            if(presentation.tint){
                row.classList.add("fitting-module-"+equipmentRarity(module.kind));
                const rarity=element("span",presentation.label);rarity.className="fitting-rarity";lines.append(rarity);
            }
            const icon=element("img");icon.className="fitting-module-icon";icon.alt="";
            icon.src=`${import.meta.env?.BASE_URL ?? "./"}assets/inventory/${module.kind}.png`;
            icon.addEventListener("error",()=>icon.remove(),{once:true});
            row.append(icon,lines);
            return row;
        };
        const manual=element("details");manual.className="manual-fitting";
        manual.open=!this.inspection;
        manual.append(element("summary","Manual fitting"));
        if(ship){
            const header=element("div");header.className="fitting-header";
            const label=element("strong",ship.id===state.capital_ship_id?"Capital ship #"+ship.id:equipmentName(ship.archetype)+" #"+ship.id);
            label.id="fittingShip";header.append(label);
            manual.append(header);
            const slots=element("div");slots.className="fitting-slots";
            for(const point of hullHardpoints(ship,this.catalogue)){
                const slot=element("div");slot.className="fitting-slot";slot.dataset.fittingSlot=point.key;
                slot.append(element("h3",equipmentName(point.key)));
                const fitted=ship.modules[point.key];
                if(fitted){
                    slot.dataset.moduleId=String(fitted.id);slot.classList.add("fitting-filled");
                    slot.append(moduleText(fitted));
                    const remove=button("Remove",()=>update(equipmentName(fitted.kind)+" returned to storage",()=>{unwrap(campaign_unfit(ship.id,point.key));}));
                    remove.setAttribute("aria-label","Remove "+equipmentName(fitted.kind)+" from "+equipmentName(ship.archetype)+" #"+ship.id);
                    slot.append(remove);
                }else slot.append(element("span","Empty"));
                slots.append(slot);
            }
            manual.append(slots);
        }else manual.append(element("p","No ships available for refitting."));
        const manualStash=element("div");manualStash.className="fitting-stash";
        const recovered=element("h3","Recovered equipment");section.append(recovered);
        if(!state.stash.length)section.append(element("p","No recovered modules. Extract equipment in a ship’s cargo hold to add it to storage."));
        const stash=element("div");stash.className="fitting-stash";
        for(const module of state.stash){
            const card=element("div");card.className="fitting-stash-item";card.dataset.stashedModule=String(module.id);
            card.append(moduleText(module));
            const actions=element("div");actions.className="fitting-actions";
            const points=ship?hullHardpoints(ship,this.catalogue).filter(p=>p.slot===definition(this.catalogue,module.kind)?.slot):[];
            const manualActions=element("div");manualActions.className="fitting-actions";
            if(!points.length)manualActions.append(element("span","No compatible hardpoint"));
            if(ship)for(const point of points){
                const problem=fittingProblem(ship,module,this.catalogue,point.key);
                const fit=button("Fit to "+equipmentName(point.key),()=>{
                    update(equipmentName(module.kind)+" fitted to ship #"+ship.id,()=>{unwrap(campaign_fit(ship.id,module.id,point.key));});
                },!!problem);
                fit.dataset.fitHardpoint=point.key;
                if(problem)fit.title=problem;
                manualActions.append(fit);
            }
            const cost=moduleRepairCost(module,this.catalogue);
            if(cost!==null&&cost>0){
                const repair=button("Repair ("+cost+" CR)",()=>update(equipmentName(module.kind)+" repaired",()=>{unwrap(campaign_repair_module(module.id));}),cost>state.credits);
                repair.setAttribute("aria-label","Repair "+equipmentName(module.kind)+" for "+cost+" credits");
                actions.append(repair);
            }
            card.append(actions);
            stash.append(card);
            const manualCard=element("div");manualCard.className="fitting-stash-item";manualCard.dataset.manualModule=String(module.id);
            manualCard.append(moduleText(module),manualActions);manualStash.append(manualCard);
        }
        manual.append(manualStash);
        section.append(stash,manual);this.content.append(section);
    }
    previewReachability(ids:readonly number[]):ReachabilityPreview {
        return unwrap<ReachabilityPreview>(campaign_preview_reachability(JSON.stringify({unit_ids:ids})));
    }
    previewRoute(group:GroupQueue):RoutePreview {
        return unwrap<RoutePreview>(campaign_preview_route(JSON.stringify({unit_ids:group.unitIds,targets:group.targets.map(Number),arrival_heading:group.arrivalHeading})));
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
        document.getElementById("campaignTacticalStatus")!.textContent=(d.capital_at_risk?"ALL IN · Capital ship at risk | ":"")+`Carried: ${carriedCash} CR · ${carriedModules} modules | Secured: ${d.secured_cash} CR · ${d.secured_modules} modules · Returned ${d.returned.length} · Lost ${d.destroyed.length}`;
    }
    settle(abandon:boolean):void {
        if(abandon&&!confirm(this.deployment?.capital_at_risk?"Abandon the capital ship? This ends the campaign permanently.":"Abandon all ships still deployed and their cargo? This cannot be undone."))return;
        const s=unwrap<Settlement>(campaign_settle(abandon));
        const after=this.state();
        this.deployment=null;this.onEnd();this.app.hidden=true;this.panel.hidden=false;
        this.title.textContent=after.campaign_over?"Campaign over":`Expedition ${s.expedition} settled`;
        this.message.textContent=after.campaign_over?"Capital ship lost. There is no base to return to.":"Only extracted cargo and equipment have been secured.";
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
        if(after.campaign_over){this.content.append(button("Start new campaign",()=>this.start()));return;}
        const back=button("Return to capital ship",()=>{this.selected=new Set(after.fleet.filter(x=>x.id!==after.capital_ship_id).map(x=>x.id));this.fittingShipId=after.capital_ship_id;this.hangar();});back.id="returnHangarBtn";this.content.append(back);
    }
}
