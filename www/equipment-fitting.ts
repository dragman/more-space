// The WASM catalogue is the source of fitting budgets, slots and bonuses.
// These checks explain invalid choices; campaign_fit validates again in Rust.
export type OwnedModule={id:number;kind:string;integrity:number};
export type FittingShip={id:number;archetype:string;hp:number;modules:Record<string,OwnedModule>};
export type ModuleDefinition={kind:string;slot:string;price:number;fitting_cost:number;damage:number;hp:number;scan:number;cargo:number;movement:number};
export type EquipmentCatalogue={modules:ModuleDefinition[];hardpoints:Record<string,{key:string;slot:string}[]>;capacities:Record<string,number>};

export const equipmentName=(key:string)=>key.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());
export const definition=(catalogue:EquipmentCatalogue,kind:string)=>catalogue.modules.find(m=>m.kind===kind);
export function fittingBudget(ship:FittingShip,catalogue:EquipmentCatalogue){
    return {used:Object.values(ship.modules).reduce((sum,m)=>sum+(definition(catalogue,m.kind)?.fitting_cost??0),0),
        capacity:catalogue.capacities[ship.archetype]??0};
}
export const hullHardpoints=(ship:FittingShip,catalogue:EquipmentCatalogue)=>catalogue.hardpoints[ship.archetype]??[];
export function fittingProblem(ship:FittingShip,module:OwnedModule,catalogue:EquipmentCatalogue):string|undefined{
    const def=definition(catalogue,module.kind);
    if(!def)return "Unknown equipment";
    if(!hullHardpoints(ship,catalogue).some(point=>point.slot===def.slot))return "Hull has no "+def.slot+" hardpoint";
    if(module.integrity===0)return "Repair required";
    if(ship.modules[def.slot])return equipmentName(def.slot)+" slot occupied";
    const {used,capacity}=fittingBudget(ship,catalogue);
    if(used+def.fitting_cost>capacity)return "Insufficient fitting capacity";
    return undefined;
}
export function moduleRepairCost(module:OwnedModule,catalogue:EquipmentCatalogue){
    const def=definition(catalogue,module.kind);
    return def?Math.ceil(def.price*(100-module.integrity)/200):null;
}
export function moduleBonuses(def:ModuleDefinition):string{
    return [[def.damage,"damage"],[def.hp,"max hull"],[def.scan,"sensor range"],[def.cargo,"cargo cells"],[def.movement,"movement"]]
        .filter(([value])=>Number(value)!==0).map(([value,label])=>(Number(value)>0?"+":"")+value+" "+label).join(" · ");
}
