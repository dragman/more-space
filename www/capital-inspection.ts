// A separate, short-lived inspection scene. Uses the same owned hull models
// as tactical rendering; no simulation state or collision geometry here.
import { ArcRotateCamera, Color3, Color4, DirectionalLight, Engine, HemisphericLight, MeshBuilder, Scene, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { ShipModels, type VisualLoadout } from "./ship-models";

export class CapitalInspection {
    readonly canvas=document.createElement("canvas");
    private engine:Engine;
    private scene:Scene;
    private camera:ArcRotateCamera;
    private models:ShipModels;
    private root:TransformNode;
    private resizeObserver:ResizeObserver;
    private disposed=false;
    private archetype="";
    private loadout?:VisualLoadout;
    private loadoutKey:string|undefined;
    private escorts: {id:number;archetype:string;modules:VisualLoadout}[]=[];
    private escortRoots:TransformNode[]=[];
    private escortKey="";
    private focusedId:number|null=null;
    private flight?:{from:Vector3;to:Vector3;radius:number;endRadius:number;elapsed:number};
    constructor() {
        this.canvas.id="capitalInspection";
        this.canvas.setAttribute("aria-label","3D ship inspection: drag to orbit, scroll or pinch to zoom");
        this.canvas.tabIndex=0;
        this.engine=new Engine(this.canvas,true,{stencil:true});
        this.engine.setHardwareScalingLevel(Math.max(1,window.devicePixelRatio/1.5));
        this.scene=new Scene(this.engine);
        this.scene.clearColor=new Color4(.012,.022,.055,1);
        // Distant, deterministic streaks aligned with the fleet's travel axis.
        // Static initially: no additional animation loop or simulation coupling.
        const streaks:Vector3[][]=[];
        for(let i=0;i<480;i++){
            const y=1-2*(i+.5)/480;
            const angle=i*Math.PI*(3-Math.sqrt(5));
            const radial=Math.sqrt(1-y*y);
            const start=new Vector3(Math.cos(angle)*radial,y,Math.sin(angle)*radial).scale(100);
            streaks.push([start,start.add(new Vector3(0,0,2+(i%7)*.8))]);
        }
        const hyperspace=MeshBuilder.CreateLineSystem("hyperspace-streaks",{lines:streaks},this.scene);
        hyperspace.color=new Color3(.32,.55,.88);
        hyperspace.isPickable=false;
        this.camera=new ArcRotateCamera("inspection",Math.PI*.72,Math.PI*.34,7,Vector3.Zero(),this.scene);
        this.camera.lowerBetaLimit=.12;this.camera.upperBetaLimit=Math.PI-.12;
        this.camera.panningSensibility=0;this.camera.wheelDeltaPercentage=.09;
        this.camera.attachControl(this.canvas,true);
        const fill=new HemisphericLight("fill",Vector3.Up(),this.scene);
        fill.intensity=1.1;fill.groundColor=new Color3(.26,.35,.48);
        const key=new DirectionalLight("key",new Vector3(-.7,-1,-.4),this.scene);key.intensity=2.5;
        const rim=new DirectionalLight("rim",new Vector3(.6,.4,1),this.scene);rim.intensity=1.4;rim.diffuse=new Color3(.40,.68,1);
        this.root=new TransformNode("inspected-hull",this.scene);
        this.models=new ShipModels(this.scene);
        this.resizeObserver=new ResizeObserver(()=>{if(!this.disposed)this.engine.resize();});
        this.resizeObserver.observe(this.canvas);
        this.engine.runRenderLoop(()=>{if(!this.disposed&&this.canvas.isConnected){this.advanceCamera();this.scene.render();}});
        void this.models.load().then(()=>{if(!this.disposed){this.show(this.archetype,this.loadout,true);this.renderEscorts();this.updateModelMarker();}});
    }
    show(archetype:string,loadout?:VisualLoadout,force=false) {
        const key=JSON.stringify(loadout);
        if(this.disposed||(!force&&this.archetype===archetype&&this.loadoutKey===key))return;
        const changedHull=this.archetype!==archetype;
        this.loadout=loadout;
        this.loadoutKey=key;
        this.archetype=archetype;
        for(const child of this.root.getChildren())child.dispose();
        this.root.scaling.setAll(archetype==="capital"?6:1);
        const loaded=this.models.attach(this.root,archetype,true,undefined,loadout);
        this.canvas.dataset.model=loaded?archetype:"placeholder";
        if(!loaded){
            const length=archetype==="scout"?1.48:3.78;
            const keel=MeshBuilder.CreateCylinder("keel",{height:length,diameterTop:length*.16,diameterBottom:length*.52,tessellation:4},this.scene);
            keel.rotation.x=Math.PI/2;keel.scaling.z=.4;keel.parent=this.root;
            const material=new StandardMaterial("inspection-fallback",this.scene);
            material.diffuseColor=new Color3(.38,.50,.62);keel.material=material;
        }
        if(!force&&changedHull){this.reset();this.renderEscorts();}
    }
    showFleet(escorts:{id:number;archetype:string;modules:VisualLoadout}[]){
        const key=JSON.stringify(escorts);
        if(key===this.escortKey)return;
        this.escortKey=key;this.escorts=escorts;this.renderEscorts();this.updateModelMarker();
    }
    private renderEscorts(){
        for(const root of this.escortRoots)root.dispose();
        this.escortRoots=[];
        if(this.archetype!=="capital")return;
        this.escorts.forEach((ship,i)=>{
            const root=new TransformNode("escort-"+ship.id,this.scene);
            const side=i%2===0?-1:1;
            const rank=Math.floor(i/2);
            root.position.set(side*(9+rank*3),-1.5,5+rank*5);
            root.scaling.setAll(ship.archetype==="scout"?.7:1);
            if(this.models.attach(root,ship.archetype,true,undefined,ship.modules))this.escortRoots.push(root);
            else root.dispose();
        });
    }
    focus(id:number|null){
        if(this.focusedId===id)return;
        this.focusedId=id;this.updateModelMarker();this.flyToFocus();
    }
    private updateModelMarker(){
        if(this.focusedId===null){this.canvas.dataset.model=this.root.metadata?.shipModel??"placeholder";return;}
        const ship=this.escorts.find(s=>s.id===this.focusedId);
        this.canvas.dataset.model=this.escortRoots.some(r=>r.name==="escort-"+this.focusedId)?ship!.archetype:"placeholder";
    }
    private flyToFocus(){
        const i=this.escorts.findIndex(s=>s.id===this.focusedId);
        const rank=Math.floor(i/2);
        const target=i<0?Vector3.Zero():new Vector3((i%2===0?-1:1)*(9+rank*3),-1.5,5+rank*5);
        const radius=i<0?42:this.escorts[i].archetype==="scout"?3:7;
        this.camera.lowerRadiusLimit=2;this.camera.upperRadiusLimit=84;
        this.camera.inertialRadiusOffset=0;
        if(matchMedia("(prefers-reduced-motion: reduce)").matches||new URLSearchParams(location.search).get("test")==="1"){
            this.flight=undefined;this.camera.target.copyFrom(target);this.camera.radius=radius;return;
        }
        this.flight={from:this.camera.target.clone(),to:target,radius:this.camera.radius,endRadius:radius,elapsed:0};
    }
    private advanceCamera(){
        const f=this.flight;if(!f)return;
        f.elapsed+=Math.min(this.engine.getDeltaTime(),50);
        const t=Math.min(1,f.elapsed/700),e=t*t*(3-2*t);
        this.camera.target.copyFrom(Vector3.Lerp(f.from,f.to,e));
        this.camera.radius=f.radius+(f.endRadius-f.radius)*e;
        if(t===1)this.flight=undefined;
    }
    reset(){
        if(this.archetype==="capital"&&this.focusedId!==null){this.flyToFocus();return;}
        this.flight=undefined;
        const scale=this.archetype==="capital"?6:1;
        this.camera.setTarget(Vector3.Zero());
        this.camera.alpha=Math.PI*.72;
        this.camera.beta=Math.PI*.34;
        this.camera.lowerRadiusLimit=2.8*scale;
        this.camera.upperRadiusLimit=14*scale;
        this.camera.radius=(this.archetype==="scout"?4.2:7)*scale;
    }
    dispose(){if(this.disposed)return;this.disposed=true;this.resizeObserver.disconnect();this.engine.stopRenderLoop();this.camera.detachControl();this.root.dispose();this.models.dispose();this.scene.dispose();this.engine.dispose();}
}
