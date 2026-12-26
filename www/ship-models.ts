import { rareEquipmentPaint, equipmentPresentation } from "./assets/rarity-paint";
// The existing package lock includes the matching Babylon 8.44.1 glTF loader
// through Inspector's peer dependencies. Keep this trial on the existing lock.
import { AbstractMesh, AssetContainer, Color3, LoadAssetContainerAsync, Material, MeshBuilder, PBRMaterial, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { KHR_materials_variants } from "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants";
import { equipment_catalogue } from "../pkg/more_space.js";
import { weaponMountYaw, pulseSurfaceRotation } from "./weapon-mount-yaw.mjs";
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
    private disposed=false;
    private equipmentAssets: EquipmentAssets;
    constructor(private scene:Scene) { this.equipmentAssets = new EquipmentAssets(scene); }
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
                        if(point.slot==="weapon"){
                            // Preserve the imported mesh orientation beneath a yaw-only pivot.
                            const pivot=new TransformNode(root.name+"-"+point.id+"-traverse",this.scene);
                            pivot.parent=stock.parent;
                            // Use the authored attachment plane rather than the mesh centroid.
                            // Preserve the neutral mesh pose and its local muzzle coordinates.
                            const contact=Vector3.FromArray(point.position);
                            const parentComponent=ship.components.find(c=>c.id===point.parent_component);
                            if(parentComponent)contact.subtractInPlace(Vector3.FromArray(parentComponent.pivot));
                            const offset=stock.position.subtract(contact);
                            pivot.position.copyFrom(contact);
                            stock.parent=pivot;
                            stock.position.copyFrom(offset);
                            pivot.metadata={hardpointId:point.id,weaponNeutralYaw:0,weaponForwardYaw:Math.PI,weaponTraverse:Math.PI/3};
                            attachPulseMuzzle(stock,point.id,point.stock_component==="equipment-positive-x");
                        }
                    }
                    if(!fitted||useStock)continue;
                }
                if(fitted && point.slot==="weapon"){
                    const parent=point.parent_component?meshes.find(m=>m.name===prefix+point.parent_component):visual;
                    if(!parent)throw new Error("Missing hardpoint parent");
                    const component=ship.components.find(c=>c.id===point.parent_component);
                    // Dimensioned models are tactical; unscaled inspection models rest facing forward.
                    const yaw=dimensions?(catalogue.hardpoints[archetype]?.find(p=>p.key===point.id)?.firing_yaw_degrees??0):0;
                    const scout=this.assets.get("scout");
                    const source=scout?.asset.meshes.find(m=>m.name==="equipment-negative-x");
                    if(fitted.kind==="stock_weapon"){
                        if(!source||!scout)throw new Error("Missing authored pulse laser asset");
                        const pulse=source.clone(root.name+"-"+point.id+"-pulse",parent,true);
                        if(!pulse)throw new Error("Unable to clone authored pulse laser");
                        const mount=new TransformNode(root.name+"-"+point.id+"-pulse-traverse",this.scene);
                        mount.parent=parent;
                        mount.position.copyFrom(Vector3.FromArray(point.position));
                        if(component)mount.position.subtractInPlace(Vector3.FromArray(component.pivot));
                        mount.rotation.y=weaponMountYaw(parent,yaw,Math.PI);
                        mount.metadata={hardpointId:point.id,weaponNeutralYaw:mount.rotation.y,weaponForwardYaw:Math.PI,weaponTraverse:Math.PI/3};
                        // The source's inner X face is the authored attachment plane.
                        pulse.parent=mount;
                        pulse.rotationQuaternion=pulseSurfaceRotation(mount,yaw,point.normal);
                        const sourcePoint=manifest.ships.scout.hardpoints.find(p=>p.stock_component==="equipment-negative-x")!;
                        const sourceComponent=manifest.ships.scout.components.find(c=>c.id==="equipment-negative-x")!;
                        const contact=Vector3.FromArray(sourcePoint.position).subtract(Vector3.FromArray(sourceComponent.pivot));
                        pulse.position.copyFrom(contact.rotateByQuaternionToRef(pulse.rotationQuaternion,new Vector3()).negate());
                        pulse.isPickable=false;
                        pulse.setEnabled(true);
                        applyComponentPaint([pulse],friendly?"Blue":"Red",scout.paints,()=>source.name);
                        pulse.metadata={...pulse.metadata,fittedHardpoint:point.id};
                        attachPulseMuzzle(pulse,point.id,false);
                        continue;
                    }
                    const {root:equipment,functional:muzzle}=this.equipmentAssets.instantiate("improved_weapon");
                    if(muzzle)muzzle.metadata={weaponMuzzle:point.id};
                    equipment.parent=parent;
                    equipment.position.copyFrom(Vector3.FromArray(point.position));
                    if(component)equipment.position.subtractInPlace(Vector3.FromArray(component.pivot));
                    // Procedural weapons point +X. Resolve canonical yaw through the actual parent transform.
                    equipment.rotation.y=weaponMountYaw(parent,yaw,Math.PI/2);
                    equipment.scaling.setAll(dimensions ? .4 : .32);
                    equipment.metadata={hardpointId:point.id,weaponNeutralYaw:equipment.rotation.y,weaponForwardYaw:Math.PI/2,weaponTraverse:Math.PI/6};
                    // Move the barrel assembly and its muzzle together, leaving the mount fixed.
                    const recoil=new TransformNode(equipment.name+"-recoil",this.scene);
                    recoil.parent=equipment;
                    recoil.metadata={weaponRecoil:point.id};
                    for(const mesh of equipment.getChildMeshes(false)){
                        mesh.metadata={...mesh.metadata,fittedHardpoint:point.id};
                        if(mesh.name==="barrel"||mesh.name==="muzzle-collar")mesh.parent=recoil;
                    }
                    if(muzzle)muzzle.parent=recoil;
                }
            }
        }
        // Keep authored mount positions available even when equipment is absent.
        for(const point of models[archetype as Hull].ship.hardpoints){
            const parent=meshes.find(m=>m.name===prefix+point.parent_component);
            const component=models[archetype as Hull].ship.components.find(c=>c.id===point.parent_component);
            if(point.parent_component&&(!parent||!component))continue;
            const anchor=new TransformNode(root.name+"-mount-"+point.id,this.scene);
            anchor.parent=parent??visual;
            anchor.position.copyFrom(Vector3.FromArray(point.position));
            if(component)anchor.position.subtractInPlace(Vector3.FromArray(component.pivot));
            anchor.metadata={inspectionHardpoint:point.id};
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
    }
}
