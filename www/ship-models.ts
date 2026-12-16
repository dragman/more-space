// The existing package lock includes the matching Babylon 8.44.1 glTF loader
// through Inspector's peer dependencies. Keep this trial on the existing lock.
import { AbstractMesh, AssetContainer, Color3, LoadAssetContainerAsync, Material, PBRMaterial, Scene, TransformNode } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import scoutUrl from "./assets/ships/scout.glb?url";
import dreadnoughtUrl from "./assets/ships/dreadnought.glb?url";

const paths={scout:scoutUrl,dreadnaught:dreadnoughtUrl};
type Hull=keyof typeof paths;

export class ShipModels {
    private assets=new Map<Hull,AssetContainer>();
    private accents=new Map<Material,Map<boolean,PBRMaterial>>();
    private disposed=false;
    constructor(private scene:Scene) {}
    async load():Promise<number>{
        await Promise.all(Object.entries(paths).map(async ([name,url])=>{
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
            if(node instanceof TransformNode){
                for(const mesh of [...(node instanceof AbstractMesh?[node]:[]),...node.getChildMeshes(false)]){
                    mesh.isPickable=false;
                    const source=mesh.material;
                    if(source instanceof PBRMaterial&&source.name==="FactionAccent"){
                        let variants=this.accents.get(source);
                        if(!variants){variants=new Map();this.accents.set(source,variants);}
                        let mat=variants.get(friendly);
                        if(!mat){
                            mat=source.clone("FactionAccent-"+(friendly?"friendly":"hostile"));
                            mat.albedoColor=friendly?new Color3(.14,.76,.42):new Color3(.80,.19,.13);
                            mat.emissiveColor=mat.albedoColor.scale(.12);
                            variants.set(friendly,mat);
                        }
                        mesh.material=mat;
                    }
                }
            }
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
        for(const map of this.accents.values())for(const mat of map.values())mat.dispose();
        this.accents.clear();
    }
}
