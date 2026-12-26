// The WASM catalogue is the source of named hardpoints, compatibility and bonuses.
// These checks explain invalid choices; campaign_fit validates again in Rust.
export type OwnedModule={id:number;kind:string;integrity:number};
export type FittingShip={id:number;archetype:string;hp:number;modules:Record<string,OwnedModule>};
export type ModuleDefinition={kind:string;rarity:import('./assets/rarity-paint').Rarity;slot:string;price:number;damage:number;hp:number;scan:number;cargo:number;mass:number;thrust:number};
export type EquipmentCatalogue={modules:ModuleDefinition[];hardpoints:Record<string,{key:string;slot:string;stock_component:string|null}[]>};

export const equipmentName=(key:string)=>key==="stock_weapon"?"Pulse Laser":key==="improved_weapon"?"Railgun":key.replace(/-positive-x$/,"-starboard").replace(/-negative-x$/,"-port").replace(/[_-]/g," ").replace(/^./,c=>c.toUpperCase());
export const definition=(catalogue:EquipmentCatalogue,kind:string)=>catalogue.modules.find(m=>m.kind===kind);
export const hullHardpoints=(ship:FittingShip,catalogue:EquipmentCatalogue)=>catalogue.hardpoints[ship.archetype]??[];
export function fittingProblem(ship:FittingShip,module:OwnedModule,catalogue:EquipmentCatalogue,hardpoint:string):string|undefined{
    const def=definition(catalogue,module.kind);
    if(!def)return "Unknown equipment";
    const point=hullHardpoints(ship,catalogue).find(p=>p.key===hardpoint);
    if(!point || point.slot!==def.slot)return "Incompatible hardpoint";
    if(module.integrity===0)return "Repair required";
    if(ship.modules[point.key])return "Hardpoint occupied";
    return undefined;
}
export function moduleRepairCost(module:OwnedModule,catalogue:EquipmentCatalogue){
    const def=definition(catalogue,module.kind);
    return def?Math.ceil(def.price*(100-module.integrity)/200):null;
}
export function moduleBonuses(def:ModuleDefinition):string{
    return [[def.damage,"damage"],[def.hp,"max hull"],[def.scan,"sensor range"],[def.cargo,"cargo cells"],[def.thrust,"thrust"],[def.mass,"mass"]]
        .filter(([value])=>Number(value)!==0).map(([value,label])=>(Number(value)>0?"+":"")+value+" "+label).join(" · ");
}
