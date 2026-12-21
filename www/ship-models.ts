// The existing package lock includes the matching Babylon 8.44.1 glTF loader
// through Inspector's peer dependencies. Keep this trial on the existing lock.
import { AbstractMesh, AssetContainer, LoadAssetContainerAsync, Scene, TransformNode } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { KHR_materials_variants } from "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants";
import capitalUrl from "./assets/ships/capital.glb?url";
import scoutUrl from "./assets/ships/scout.glb?url";
import dreadnoughtUrl from "./assets/ships/dreadnought.glb?url";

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
    attach(root:TransformNode,archetype:string,friendly:boolean):boolean{
        const asset=this.assets.get(archetype as Hull);
        if(!asset||this.disposed)return false;
        const old=root.getChildren();
        try{
        const entries=asset.instantiateModelsToScene(name=>root.name+"-"+name,false,{doNotInstantiate:true});
        for(const node of entries.rootNodes){
            node.parent=root;
            if(!(node instanceof TransformNode))continue;
            if(!friendly&&KHR_materials_variants.GetAvailableVariants(node).includes("Red")){
                KHR_materials_variants.SelectVariant(node,"Red");
            }
            if(node instanceof AbstractMesh)node.isPickable=false;
            for(const mesh of node.getChildMeshes(false))mesh.isPickable=false;
        }
        for(const node of old)node.dispose();
        root.metadata={shipModel:archetype};
        return true;
        }catch(error){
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
