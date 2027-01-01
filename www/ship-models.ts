import { rareEquipmentPaint, equipmentPresentation } from "./assets/rarity-paint";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { AssetContainer } from "@babylonjs/core/assetContainer";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Material } from "@babylonjs/core/Materials/material";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import "@babylonjs/loaders/glTF";
import { KHR_materials_variants } from "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants";
import { equipment_catalogue } from "../pkg/more_space.js";
import { mountWeapon, authoredMountParent } from "./weapon-mount-yaw.mjs";
import { authoredYaw } from "./ship-component-orientation";
import { componentGlb } from "./ship-component-glb.mjs";
import { captureComponentPaint, applyComponentPaint } from "./ship-component-materials.mjs";
import manifest from "./assets/ships/mesh-components.json";
import capitalUrl from "./assets/ships/capital.glb?url";
import scoutUrl from "./assets/ships/scout.glb?url";
import dreadnoughtUrl from "./assets/ships/dreadnought.glb?url";

import { EquipmentAssets, authoredEquipmentFor } from "./assets/equipment-assets";
export type VisualLoadout = Readonly<Record<string, {kind:string}>>;

import { WORLD_UNIT_TO_SCENE } from "./spatial";
import type { HullDimensions } from "./bindings/HullDimensions";

// Orientation corrections belong to the authored assets, not tactical poses.
const models={
    scout:{url:scoutUrl,yaw:authoredYaw.scout,ship:manifest.ships.scout},
    dreadnaught:{url:dreadnoughtUrl,yaw:authoredYaw.dreadnaught,ship:manifest.ships.dreadnought},
    capital:{url:capitalUrl,yaw:authoredYaw.capital,ship:manifest.ships.capital},
};
type Hull=keyof typeof models;

// Measured centres of the forward-most barrel face in scout.glb,
// relative to the extracted component pivots (authored local coordinates).
function attachPulseMuzzle(mesh:TransformNode,hardpoint:string,mirrored:boolean){
    const muzzle=new TransformNode(mesh.name+"-muzzle",mesh.getScene());
    muzzle.parent=mesh;
    muzzle.position.set(mirrored?-.0136830:.0136831,.0031000,-.3705326);
    muzzle.metadata={weaponMuzzle:hardpoint};
    return muzzle;
}

// Add an angular exhaust shroud and twin longitudinal ribs in the authored
// engine's local frame. Keep the mount and original hull scale unchanged.
function reinforceEngine(stock:AbstractMesh,hardpoint:string){
    const bounds=stock.getBoundingInfo().boundingBox;
    const min=bounds.minimum,max=bounds.maximum;
    const size=max.subtract(min), centre=min.add(max).scale(.5);
    const add=(name:string,mesh:AbstractMesh)=>{
        mesh.parent=stock;
        mesh.material=stock.material;
        mesh.isPickable=false;
        mesh.metadata={fittedHardpoint:hardpoint,engineGeometry:"reinforced-nozzle",enginePart:name};
    };
    const collar=MeshBuilder.CreateCylinder(stock.name+"-exhaust-shroud",{
        height:size.z*.30,diameterTop:size.x*1.18,diameterBottom:size.x*.82,tessellation:8
    },stock.getScene());
    collar.rotation.x=Math.PI/2;
    collar.scaling.z=size.y/size.x*.86;
    collar.position.set(centre.x,centre.y,max.z+size.z*.06);
    add("shroud",collar);
    for(const side of [-1,1]){
        const rib=MeshBuilder.CreateBox(stock.name+"-armour-"+side,{
            width:size.x*.22,height:size.y*.28,depth:size.z*.68
        },stock.getScene());
        rib.position.set(centre.x+side*size.x*.36,max.y+size.y*.04,centre.z+size.z*.12);
        add("armour",rib);
        const conduit=MeshBuilder.CreateBox(stock.name+"-energy-conduit-"+side,{
            width:size.x*.065,height:size.y*.045,depth:size.z*.48
        },stock.getScene());
        conduit.position.copyFrom(rib.position);
        conduit.position.y+=size.y*.15;
        add("energy-conduit",conduit);
        const scene=stock.getScene();
        const materialName="epic-engine-energy";
        let energy=scene.getMaterialByName(materialName);
        if(!energy){
            const glow=new PBRMaterial(materialName,scene);
            glow.albedoColor=new Color3(.24,.06,.48);
            glow.emissiveColor=new Color3(.65,.18,1);
            glow.metallic=0;
            glow.roughness=.35;
            energy=glow;
        }
        conduit.material=energy;
    }
}

export class ShipModels {
    private assets=new Map<Hull,{asset:AssetContainer,paints:ReturnType<typeof captureComponentPaint>}>();
    private rareEnginePaint=new Map<Material,Material>();
    private muzzlePaint=new Map<string,PBRMaterial>();
    private disposed=false;
    private equipmentAssets: EquipmentAssets;
    constructor(private scene:Scene) { this.equipmentAssets = new EquipmentAssets(scene); }
    private addMuzzleEmission(muzzle:TransformNode,pulse:boolean){
        const kind=pulse?"pulse":"railgun";
        muzzle.metadata={...muzzle.metadata,idleMuzzleKind:kind};
        let material=this.muzzlePaint.get(kind);
        if(!material){
            material=new PBRMaterial("idle-"+kind+"-emission",this.scene);
            material.albedoColor=Color3.Black();
            material.emissiveColor=pulse?new Color3(.12,.48,.8):new Color3(.22,.32,.48);
            material.disableLighting=true;
            this.muzzlePaint.set(kind,material);
        }
        const core=MeshBuilder.CreateSphere(muzzle.name+"-idle-emission",{diameter:pulse ? .025 : .055,segments:8},this.scene);
        core.parent=muzzle;
        core.material=material;
        core.isPickable=false;
        core.metadata={idleMuzzleEmission:true};
    }
    async load(includeCapital=true):Promise<number>{
        await Promise.all(Object.entries(models).filter(([name])=>includeCapital||name!=="capital").map(async ([name,{url,ship}])=>{
            let asset:AssetContainer|undefined;
            try{
                const response=await fetch(url);
                if(!response.ok)throw new Error("Ship asset fetch failed: "+response.status);
                const bytes=componentGlb(await response.arrayBuffer(),ship);
                asset=await LoadAssetContainerAsync(bytes,this.scene,{pluginExtension:".glb"});
                if(this.disposed||this.scene.isDisposed){asset.dispose();return;}
                const root=asset.rootNodes.find(n=>n instanceof TransformNode&&KHR_materials_variants.GetAvailableVariants(n).includes("Red")) as TransformNode;
                if(!root)throw new Error("Missing faction variants");
                const meshes=ship.components.map(c=>asset.meshes.find(m=>m.name===c.id));
                if(meshes.some(m=>!m))throw new Error("Missing component mesh");
                const paints=captureComponentPaint(root,meshes,KHR_materials_variants);
                this.assets.set(name as Hull,{asset,paints});
            }catch(error){
                asset?.dispose();
                if(!this.disposed) console.warn("Ship model unavailable: "+name,error);
            }
        }));
        return this.assets.size;
    }
    attach(root:TransformNode,archetype:string,friendly:boolean,dimensions?:HullDimensions,loadout?:VisualLoadout):boolean{
        const model=this.assets.get(archetype as Hull);
        if(!model||this.disposed)return false;
        const {asset,paints}=model;
        const old=root.getChildren();
        const visual=new TransformNode(root.name+"-visual",this.scene);
        try{
        const entries=asset.instantiateModelsToScene(name=>root.name+"-"+name,false,{doNotInstantiate:true});
        for(const node of entries.rootNodes){
            node.parent=visual;
            if(!(node instanceof TransformNode))continue;
            if(node instanceof AbstractMesh)node.isPickable=false;
            for(const mesh of node.getChildMeshes(false))mesh.isPickable=false;
        }
        const prefix=root.name+"-";
        const meshes=visual.getChildMeshes(false).filter(m=>m.getTotalVertices()>0);
        applyComponentPaint(meshes,friendly?"Blue":"Red",paints,m=>m.name.slice(prefix.length));
        for(const mesh of meshes)mesh.metadata={...mesh.metadata,componentId:mesh.name.slice(prefix.length)};
        visual.rotation.y=models[archetype as Hull].yaw;
        if(dimensions){
            // Measure in corrected model space, before attaching to the tactical pose.
            const min=new Vector3(Infinity,Infinity,Infinity);
            const max=new Vector3(-Infinity,-Infinity,-Infinity);
            for(const mesh of visual.getChildMeshes(false)){
                if(!mesh.getTotalVertices())continue;
                mesh.computeWorldMatrix(true);
                const bounds=mesh.getBoundingInfo().boundingBox;
                min.minimizeInPlace(bounds.minimumWorld);
                max.maximizeInPlace(bounds.maximumWorld);
            }
            const size=max.subtract(min);
            if(!Number.isFinite(size.x)||!Number.isFinite(size.z)||size.x<=0||size.z<=0)
                throw new Error("Invalid ship model bounds");
            const sx=dimensions.width*WORLD_UNIT_TO_SCENE/size.x;
            const sz=dimensions.length*WORLD_UNIT_TO_SCENE/size.z;
            const scale=Math.min(sx,sz);
            visual.scaling.setAll(scale);
            const centre=min.add(max).scale(.5);
            // The tactical root already hovers .35 scene units above the grid.
            visual.position.set(-centre.x*scale,-min.y*scale,-centre.z*scale);
        }
        if(loadout){
            const ship=models[archetype as Hull].ship;
            const catalogue=JSON.parse(equipment_catalogue()) as {hardpoints:Record<string,{key:string;firing_yaw_degrees?:number|null}[]>};
            for(const point of ship.hardpoints){
                const fitted=loadout[point.id];
                const parent=authoredMountParent(meshes,prefix,point,visual);
                if(!parent)throw new Error("Missing hardpoint parent");
                const component=ship.components.find(c=>c.id===point.parent_component);
                const contact=Vector3.FromArray(point.position);
                if(component)contact.subtractInPlace(Vector3.FromArray(component.pivot));
                const yaw=catalogue.hardpoints[archetype]?.find(p=>p.key===point.id)?.firing_yaw_degrees??0;
                if(point.stock_component){
                    const stock=meshes.find(m=>m.name===prefix+point.stock_component);
                    const useStock=point.slot==="weapon"?fitted?.kind==="stock_weapon":!!fitted;
                    stock?.setEnabled(useStock);
                    if(stock&&useStock){
                        stock.metadata={...stock.metadata,fittedHardpoint:point.id};
                        if(point.slot==="engine" && fitted && authoredEquipmentFor(fitted.kind) && equipmentPresentation(fitted.kind).tint && stock.material instanceof PBRMaterial){
                            const original=stock.material;
                            let paint=this.rareEnginePaint.get(original);
                            if(!paint){
                                const tinted=rareEquipmentPaint(original);
                                paint=tinted;
                                this.rareEnginePaint.set(original,paint);
                            }
                            stock.material=paint;
                        }
                        const definition=fitted&&authoredEquipmentFor(fitted.kind);
                        if(point.slot==="engine" && definition && "geometry" in definition && definition.geometry==="reinforced-nozzle") reinforceEngine(stock,point.id);
                    }
                    if(!fitted||useStock&&point.slot!=="weapon")continue;
                }
                if(fitted && point.slot==="weapon"){
                    if(fitted.kind==="stock_weapon"){
                        const scout=this.assets.get("scout");
                        const stock=meshes.find(m=>m.name===prefix+point.stock_component);
                        const source=stock??scout?.asset.meshes.find(m=>m.name==="equipment-negative-x");
                        if(!source)throw new Error("Missing authored pulse laser asset");
                        const sourceShip=stock?ship:manifest.ships.scout;
                        const sourcePoint=stock?point:sourceShip.hardpoints.find(p=>p.stock_component==="equipment-negative-x")!;
                        const sourceComponent=sourceShip.components.find(c=>c.id===sourcePoint.stock_component)!;
                        const pulse=stock??source.clone(root.name+"-"+point.id+"-pulse",parent,true);
                        if(!pulse)throw new Error("Unable to clone authored pulse laser");
                        mountWeapon(parent,pulse,contact,point.normal,yaw,{
                            normal:sourcePoint.normal,forward:sourcePoint.forward,fallbackForward:point.forward,
                            socket:Vector3.FromArray(sourcePoint.position).subtract(Vector3.FromArray(sourceComponent.pivot)).asArray(),
                            scale:1,traverse:Math.PI/3
                        },point.id);
                        pulse.isPickable=false;
                        pulse.setEnabled(true);
                        if(!stock&&scout)applyComponentPaint([pulse],friendly?"Blue":"Red",scout.paints,()=>source.name);
                        pulse.metadata={...pulse.metadata,fittedHardpoint:point.id};
                        this.addMuzzleEmission(attachPulseMuzzle(pulse,point.id,sourcePoint.stock_component==="equipment-positive-x"),true);
                        continue;
                    }
                    const {root:equipment,mount,functional:muzzle,weapon}=this.equipmentAssets.instantiateWeapon(fitted.kind);
                    if(muzzle)muzzle.metadata={weaponMuzzle:point.id};
                    mountWeapon(parent,equipment,contact,point.normal,yaw,{
                        ...weapon,socket:mount.position.asArray(),fallbackForward:point.forward
                    },point.id);
                    // Move the barrel assembly and its muzzle together, leaving the mount fixed.
                    const recoil=new TransformNode(equipment.name+"-recoil",this.scene);
                    recoil.parent=equipment;
                    recoil.metadata={weaponRecoil:point.id};
                    for(const mesh of equipment.getChildMeshes(false)){
                        mesh.metadata={...mesh.metadata,fittedHardpoint:point.id};
                        if(weapon.recoilParts.includes(mesh.name))mesh.parent=recoil;
                    }
                    if(muzzle){muzzle.parent=recoil;this.addMuzzleEmission(muzzle,false);}
                }
            }
        }
        // Keep authored mount positions available even when equipment is absent.
        for(const point of models[archetype as Hull].ship.hardpoints){
            const parent=authoredMountParent(meshes,prefix,point,visual);
            const component=models[archetype as Hull].ship.components.find(c=>c.id===point.parent_component);
            if(point.parent_component&&(!parent||!component))continue;
            const anchor=new TransformNode(root.name+"-mount-"+point.id,this.scene);
            anchor.parent=parent??visual;
            anchor.position.copyFrom(Vector3.FromArray(point.position));
            if(component)anchor.position.subtractInPlace(Vector3.FromArray(component.pivot));
            anchor.metadata={inspectionHardpoint:point.id};
        }
        // Exhaust sockets use the same authored component frame as weapon muzzles.
        const ship=models[archetype as Hull].ship;
        for(const socket of ship.exhausts){
            const component=ship.components.find(c=>c.id===socket.component);
            const parent=meshes.find(m=>m.name===prefix+socket.component);
            if(!component||!parent)throw new Error("Missing exhaust component");
            const anchor=new TransformNode(parent.name+"-exhaust",this.scene);
            anchor.parent=parent;
            anchor.position.copyFrom(Vector3.FromArray(socket.position).subtract(Vector3.FromArray(component.pivot)));
            anchor.metadata={engineExhaust:true};
        }
        visual.parent=root;
        for(const node of old)node.dispose();
        root.metadata={shipModel:archetype};
        return true;
        }catch(error){
            visual.dispose();
            for(const child of root.getChildren())if(!old.includes(child))child.dispose();
            console.warn("Ship model instantiation failed: "+archetype,error);
            return false;
        }
    }
    dispose(){
        this.disposed=true;
        for(const {asset} of this.assets.values())asset.dispose();
        this.assets.clear();
        this.equipmentAssets.dispose();
        for(const paint of this.rareEnginePaint.values())paint.dispose();
        this.rareEnginePaint.clear();
        for(const paint of this.muzzlePaint.values())paint.dispose();
        this.muzzlePaint.clear();
    }
}
