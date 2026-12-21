// The existing package lock includes the matching Babylon 8.44.1 glTF loader
// through Inspector's peer dependencies. Keep this trial on the existing lock.
import { AbstractMesh, AssetContainer, LoadAssetContainerAsync, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { KHR_materials_variants } from "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants";
import capitalUrl from "./assets/ships/capital.glb?url";
import scoutUrl from "./assets/ships/scout.glb?url";
import dreadnoughtUrl from "./assets/ships/dreadnought.glb?url";

import { WORLD_UNIT_TO_SCENE } from "./spatial";
import type { HullDimensions } from "./bindings/HullDimensions";

const paths={scout:scoutUrl,dreadnaught:dreadnoughtUrl,capital:capitalUrl};
type Hull=keyof typeof paths;

export class ShipModels {
    private assets=new Map<Hull,AssetContainer>();
    private disposed=false;
    constructor(private scene:Scene) {}
    async load(includeCapital=true):Promise<number>{
        await Promise.all(Object.entries(paths).filter(([name])=>includeCapital||name!=="capital").map(async ([name,url])=>{
            try{
                const asset=await LoadAssetContainerAsync(url,this.scene);
                if(this.disposed||this.scene.isDisposed){asset.dispose();return;}
                this.assets.set(name as Hull,asset);
            }catch(error){
                if(!this.disposed) console.warn("Ship model unavailable: "+name,error);
            }
        }));
        return this.assets.size;
    }
    attach(root:TransformNode,archetype:string,friendly:boolean,dimensions?:HullDimensions):boolean{
        const asset=this.assets.get(archetype as Hull);
        if(!asset||this.disposed)return false;
        const old=root.getChildren();
        const visual=new TransformNode(root.name+"-visual",this.scene);
        try{
        const entries=asset.instantiateModelsToScene(name=>root.name+"-"+name,false,{doNotInstantiate:true});
        for(const node of entries.rootNodes){
            node.parent=visual;
            if(!(node instanceof TransformNode))continue;
            // Select explicitly for each cloned hull, including friendly ships.
            const paint=friendly?"Blue":"Red";
            for(const candidate of [node,...node.getDescendants(false)]){
                if(candidate instanceof TransformNode&&KHR_materials_variants.GetAvailableVariants(candidate).includes(paint))
                    KHR_materials_variants.SelectVariant(candidate,paint);
            }
            if(node instanceof AbstractMesh)node.isPickable=false;
            for(const mesh of node.getChildMeshes(false))mesh.isPickable=false;
        }
        if(dimensions){
            // Measure in unrotated model space, before attaching to the tactical pose.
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
        // These two authored GLBs face aft. Correct only the imported visual,
        // preserving the tactical root heading and the centred model bounds.
        if(archetype==="scout"||archetype==="dreadnaught"){
            visual.rotation.y=Math.PI;
            visual.position.x=-visual.position.x;
            visual.position.z=-visual.position.z;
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
        for(const asset of this.assets.values())asset.dispose();
        this.assets.clear();
    }
}
