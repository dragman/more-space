import { campaignOptions } from "./campaign-options";
// A separate, short-lived inspection scene. Uses the same owned hull models
// as tactical rendering; no simulation state or collision geometry here.
import { ArcRotateCamera, Color3, Color4, DirectionalLight, Engine, HemisphericLight, Mesh, Matrix, MeshBuilder, PointerEventTypes, Scene, ShaderMaterial, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { equipment_catalogue, fitted_weapon_sectors } from "../pkg/more_space.js";
import { weaponEnvelopeMesh } from "./weapon-envelope-mesh";
import { createWeaponSectorResolver, type WeaponCatalogue } from "./weapon-envelope-data";
import { ShipModels, type VisualLoadout } from "./ship-models";

export class CapitalInspection {
    readonly canvas=document.createElement("canvas");
    private engine:Engine;
    private scene:Scene;
    private highlighted=new Set<Mesh>();
    private pulseTime=0;
    private animateHighlights=false;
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
    private purchaseMarker?:HTMLButtonElement;
    private berth?:Mesh;
    private berthPosition(){const i=this.escorts.length,rank=Math.floor(i/2);return new Vector3((i%2===0?-1:1)*(9+rank*3),-1.5,5+rank*5);}
    setPurchaseMarker(button:HTMLButtonElement|undefined){
        this.purchaseMarker?.remove();this.purchaseMarker=button;
        this.berth?.dispose();this.berth=undefined;
        if(!button)return;
        this.markers.append(button);
        this.berth=MeshBuilder.CreateTorus("empty-berth",{diameter:3,thickness:.035,tessellation:48},this.scene);
        this.berth.position.copyFrom(this.berthPosition());this.berth.isPickable=false;
    }
    readonly markers=document.createElement('div');
    private markerButtons=new Map<string,HTMLButtonElement>();
    private selectedMount:string|null=null;
    private envelopeRoot?:TransformNode;
    private envelopeKey="";
    private envelopeMaterials:StandardMaterial[]=[];
    private readonly weaponSectors=createWeaponSectorResolver(fitted_weapon_sectors);
    private readonly weaponCatalogue=JSON.parse(equipment_catalogue()) as WeaponCatalogue;
    private departing=false;
    private flight?:{from:Vector3;to:Vector3;radius:number;endRadius:number;elapsed:number};
    constructor(private onInspect:(id:number|null)=>void=()=>{},private onHardpoint:(id:string)=>void=()=>{},private onZoom:(radius:number)=>void=()=>{}) {
        this.markers.className="hangar-hardpoints";
        this.canvas.id="capitalInspection";
        this.canvas.setAttribute("aria-label","3D ship inspection: tap a ship to inspect, drag to orbit, scroll or pinch to zoom");
        this.canvas.tabIndex=0;
        this.engine=new Engine(this.canvas,true,{stencil:true});
        this.scene=new Scene(this.engine);
        this.animateHighlights=!matchMedia("(prefers-reduced-motion: reduce)").matches&&!campaignOptions().skipAnimations;
        this.scene.clearColor=new Color4(.012,.022,.055,1);
        const hyperspace=MeshBuilder.CreateSphere("hyperspace",{diameter:240,segments:32},this.scene);
        hyperspace.isPickable=false;
        const warp=new ShaderMaterial("warp",this.scene,{
            vertexSource:`
                precision highp float;
                attribute vec3 position;
                uniform mat4 worldViewProjection;
                varying vec3 direction;
                void main(){direction=position;gl_Position=worldViewProjection*vec4(position,1.0);}
            `,
            fragmentSource:`
                precision highp float;
                varying vec3 direction;
                uniform float time;
                float hash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
                float noise(vec3 p){
                    vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
                    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                                   mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                                   mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
                }
                void main(){
                    vec3 d=normalize(direction);
                    // Sample a cylindrical tunnel aligned with the fleet's -Z travel axis.
                    float radial=max(length(d.xy),0.015);
                    vec2 around=d.xy/radial;
                    float axial=d.z/radial;
                    // Dense circumferential noise, stretched heavily along the tunnel.
                    vec3 p=vec3(around*95.0,axial*0.22+time*1.8);
                    float a=noise(p);
                    float b=noise(vec3(around*190.0,axial*0.38+time*3.1));
                    float streak=(pow(a,10.0)*3.4+pow(b,15.0)*4.5)*smoothstep(0.015,0.09,radial);
                    float haze=noise(vec3(around*5.0,axial*0.08+time*.25));
                    vec3 colour=vec3(.012,.018,.065)+haze*vec3(.035,.065,.17);
                    colour+=streak*vec3(.38,.75,1.0);
                    gl_FragColor=vec4(colour,1.0);
                }
            `
        },{attributes:["position"],uniforms:["worldViewProjection","time"]});
        warp.backFaceCulling=false;warp.disableDepthWrite=true;
        hyperspace.material=warp;hyperspace.infiniteDistance=true;hyperspace.renderingGroupId=0;
        let warpTime=0;
        const animateWarp=!matchMedia("(prefers-reduced-motion: reduce)").matches&&!campaignOptions().skipAnimations;
        warp.setFloat("time",0);
        this.scene.onBeforeRenderObservable.add(()=>{
            if(animateWarp)warpTime+=Math.min(this.engine.getDeltaTime(),50)/1000;
            warp.setFloat("time",warpTime);
        });
        this.camera=new ArcRotateCamera("inspection",Math.PI*.72,Math.PI*.34,7,Vector3.Zero(),this.scene);
        this.camera.lowerBetaLimit=.12;this.camera.upperBetaLimit=Math.PI-.12;
        this.camera.panningSensibility=0;this.camera.wheelDeltaPercentage=.09;
        this.camera.attachControl(this.canvas,true);
        this.scene.onPointerObservable.add(info=>{
            if(this.departing||info.type!==PointerEventTypes.POINTERTAP)return;
            const mesh=info.pickInfo?.pickedMesh;
            if(!mesh)return;
            const focused=this.focusedId===null?this.root:this.escortRoots.find(root=>root.name==="escort-"+this.focusedId);
            if(focused&&mesh.isDescendantOf(focused)&&mesh.metadata?.fittedHardpoint){
                this.selectMount(mesh.metadata.fittedHardpoint);return;
            }
            if(mesh.isDescendantOf(this.root)){this.onInspect(null);return;}
            const escort=this.escortRoots.find(root=>mesh.isDescendantOf(root));
            if(escort)this.onInspect(Number(escort.name.slice("escort-".length)));
        },PointerEventTypes.POINTERTAP);
        const fill=new HemisphericLight("fill",Vector3.Up(),this.scene);
        fill.intensity=1.1;fill.groundColor=new Color3(.26,.35,.48);
        const key=new DirectionalLight("key",new Vector3(-.7,-1,-.4),this.scene);key.intensity=2.5;
        const rim=new DirectionalLight("rim",new Vector3(.6,.4,1),this.scene);rim.intensity=1.4;rim.diffuse=new Color3(.40,.68,1);
        this.root=new TransformNode("inspected-hull",this.scene);
        this.models=new ShipModels(this.scene);
        this.resizeObserver=new ResizeObserver(()=>{if(!this.disposed)this.engine.resize();});
        this.resizeObserver.observe(this.canvas);
        this.engine.runRenderLoop(()=>{if(!this.disposed&&this.canvas.isConnected){if(!this.departing){this.advanceCamera();this.updateHighlights();this.updateWeaponEnvelope();}this.scene.render();if(!this.departing){this.updateMarkers();this.onZoom(this.normalisedZoom());}}});
        void this.models.load().then(()=>{if(!this.disposed){this.show(this.archetype,this.loadout,true);this.renderEscorts();this.updateModelMarker();}});
    }
    private normalisedZoom(){
        const near=this.camera.lowerRadiusLimit!,far=this.camera.upperRadiusLimit!;
        return Math.max(0,Math.min(1,Math.log(this.camera.radius/near)/Math.log(far/near)));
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
        if(archetype==="capital"){
            const storage=new TransformNode("storage-access",this.scene);storage.parent=this.root;storage.position.set(0,0.4,0);storage.metadata={inspectionHardpoint:"storage"};
        }
        for(const mesh of this.root.getChildMeshes(false))mesh.isPickable=true;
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
            if(this.models.attach(root,ship.archetype,true,undefined,ship.modules)){
                for(const mesh of root.getChildMeshes(false))mesh.isPickable=true;
                this.escortRoots.push(root);
            }
            else root.dispose();
        });
    }
    private hardpointsVisible(root:TransformNode|undefined):boolean{
        if(!root||this.flight)return false;
        const bounds=root.getHierarchyBoundingVectors(true);
        const size=bounds.max.subtract(bounds.min).length();
        const centre=bounds.min.add(bounds.max).scale(.5);
        const distance=Vector3.Distance(this.camera.position,centre);
        return Number.isFinite(size)&&size/(Math.max(distance,.01)*2*Math.tan(this.camera.fov/2))>=.4;
    }
    private updateHighlights(){
        const root=this.focusedId===null?this.root:this.escortRoots.find(r=>r.name==="escort-"+this.focusedId);
        const meshes=new Set((this.hardpointsVisible(root)?root?.getChildMeshes(false)??[]:[]).filter((m):m is Mesh=>m instanceof Mesh&&!!m.metadata?.fittedHardpoint&&m.isEnabled()));
        for(const mesh of this.highlighted)if(!meshes.has(mesh)){if(!mesh.isDisposed())mesh.renderOutline=false;this.highlighted.delete(mesh);}
        if(this.animateHighlights)this.pulseTime+=Math.min(this.engine.getDeltaTime(),50)/1000;
        const pulse=this.animateHighlights?.8+.2*Math.sin(this.pulseTime*Math.PI):1;
        for(const mesh of meshes){
            mesh.renderOutline=true;
            mesh.outlineWidth=.025;
            mesh.outlineColor.set(.3*pulse,.95*pulse,pulse);
            this.highlighted.add(mesh);
        }
    }
    depart(ids:number[],allIn:boolean,complete:()=>void){
        if(!this.animateHighlights||this.disposed||!this.canvas.isConnected){complete();return;}
        const roots=this.escortRoots.filter(root=>ids.some(id=>root.name==="escort-"+id));
        if(allIn)roots.push(this.root);
        if(!roots.length){complete();return;}
        this.clearWeaponEnvelope();
        this.departing=true;
        this.flight=undefined;
        this.markers.style.display="none";
        for(const mesh of this.highlighted)if(!mesh.isDisposed())mesh.renderOutline=false;
        this.highlighted.clear();
        const directions=roots.map(root=>root.getDirection(Vector3.Forward()).normalize());
        const distance=Math.max(24,this.camera.radius*2.5);
        const starts=roots.map(root=>root.position.clone());
        const started=performance.now();
        const duration=700;
        const observer=this.scene.onBeforeRenderObservable.add(()=>{
            const t=Math.min(1,(performance.now()-started)/duration);
            roots.forEach((root,i)=>root.position.copyFrom(starts[i].add(directions[i].scale(distance*t*t))));
        });
        // Wall-clock completion also handles throttled rendering in background tabs.
        setTimeout(()=>{if(!this.disposed)this.scene.onBeforeRenderObservable.remove(observer);complete();},duration);
    }
    private clearWeaponEnvelope(){
        this.envelopeRoot?.dispose();this.envelopeRoot=undefined;
        for(const material of this.envelopeMaterials)material.dispose();
        this.envelopeMaterials=[];this.envelopeKey="";
    }
    private updateWeaponEnvelope(){
        if(this.focusedId===-1){this.canvas.dataset.model="empty-berth";return;}
        const ship=this.escorts.find(s=>s.id===this.focusedId);
        const root=this.escortRoots.find(r=>r.name==="escort-"+this.focusedId);
        const key=JSON.stringify([ship,root?.uniqueId,this.selectedMount]);
        if(key===this.envelopeKey)return;
        this.clearWeaponEnvelope();this.envelopeKey=key;
        if(!ship||!root)return;
        const modules=Object.entries(ship.modules).flatMap(([socket,m])=>m?[[socket,m.kind] as [string,string]]:[]);
        const sectors=this.weaponSectors({archetype:ship.archetype,modules,origin:{q:0,r:0},yaw:Math.PI/2},this.selectedMount);
        const overlay=new TransformNode("weapon-envelope",this.scene);
        this.envelopeRoot=overlay;
        overlay.position.copyFrom(root.position);overlay.position.y-=.55;
        // Preview-only scale: one reference cell is 1.25 inspection scene units.
        const spacing=1.25;
        const mesh=weaponEnvelopeMesh(this.scene,sectors,({q,r})=>new Vector3(-r*Math.sqrt(3)*spacing/2,0,(q+r/2)*spacing));
        if(mesh){
            mesh.parent=overlay;
            this.envelopeMaterials.push(mesh.material as StandardMaterial);
        }
        const mount=this.weaponCatalogue.hardpoints[ship.archetype]?.find(p=>p.key===this.selectedMount);
        if(mount?.firing_yaw_degrees!=null){
            const yaw=mount.firing_yaw_degrees*Math.PI/180;
            const line=MeshBuilder.CreateLines("selected-weapon-direction",{points:[Vector3.Zero(),new Vector3(Math.sin(yaw)*spacing,0,Math.cos(yaw)*spacing)]},this.scene);
            line.parent=overlay;line.isPickable=false;line.color=new Color3(1,.72,.2);line.alpha=.7;
        }
    }
    private updateMarkers(){
        if(this.purchaseMarker){
            const rect=this.canvas.getBoundingClientRect();
            const p=Vector3.Project(this.berthPosition(),Matrix.Identity(),this.scene.getTransformMatrix(),this.camera.viewport.toGlobal(rect.width,rect.height));
            this.purchaseMarker.hidden=this.focusedId!==-1||!!this.flight||p.z<0||p.z>1||p.x<0||p.x>rect.width||p.y<0||p.y>rect.height;
            this.purchaseMarker.style.left=(rect.left+p.x)+"px";this.purchaseMarker.style.top=(rect.top+p.y)+"px";
        }
        const root=this.focusedId===null?this.root:this.escortRoots.find(r=>r.name==="escort-"+this.focusedId);
        const loadout=this.focusedId===null?this.loadout:this.escorts.find(s=>s.id===this.focusedId)?.modules;
        const anchors=this.hardpointsVisible(root)?root?.getChildTransformNodes(false).filter(n=>n.metadata?.inspectionHardpoint)??[]:[];
        const keys=new Set<string>();
        const rect=this.canvas.getBoundingClientRect();
        for(const anchor of anchors){
            const id:string=anchor.metadata.inspectionHardpoint;keys.add(id);
            let button=this.markerButtons.get(id);
            if(!button){
                button=document.createElement("button");button.type="button";button.className="hangar-hardpoint";
                button.dataset.hardpoint=id;
                button.onclick=()=>this.selectMount(id);
                this.markers.append(button);this.markerButtons.set(id,button);
            }
            const occupied=!!loadout?.[id];
            button.textContent=id==="storage"?"▣":occupied?"●":"＋";
            button.setAttribute("aria-label",id==="storage"?"Equipment storage":id+" · "+(occupied?"Fitted":"Empty"));
            button.setAttribute("aria-pressed",String(this.selectedMount===id));
            anchor.computeWorldMatrix(true);
            const projected=Vector3.Project(anchor.getAbsolutePosition(),Matrix.Identity(),this.scene.getTransformMatrix(),this.camera.viewport.toGlobal(rect.width,rect.height));
            button.hidden=projected.z<0||projected.z>1||projected.x<0||projected.x>rect.width||projected.y<0||projected.y>rect.height;
            button.style.left=(rect.left+projected.x)+"px";button.style.top=(rect.top+projected.y)+"px";
        }
        for(const [id,button] of this.markerButtons)if(!keys.has(id)){button.remove();this.markerButtons.delete(id);}
    }
    clearMountSelection(){this.selectedMount=null;}
    private selectMount(id:string){
        if(this.departing)return;
        this.selectedMount=id;
        this.onHardpoint(id);
    }
    focus(id:number|null){
        if(this.focusedId===id)return;
        this.focusedId=id;this.selectedMount=null;this.updateModelMarker();this.flyToFocus();
    }
    private updateModelMarker(){
        if(this.focusedId===null){this.canvas.dataset.model=this.root.metadata?.shipModel??"placeholder";return;}
        const ship=this.escorts.find(s=>s.id===this.focusedId);
        this.canvas.dataset.model=this.escortRoots.some(r=>r.name==="escort-"+this.focusedId)?ship!.archetype:"placeholder";
    }
    private flyToFocus(){
        const i=this.escorts.findIndex(s=>s.id===this.focusedId);
        const rank=Math.floor(i/2);
        const target=this.focusedId===-1?this.berthPosition():i<0?Vector3.Zero():new Vector3((i%2===0?-1:1)*(9+rank*3),-1.5,5+rank*5);
        const radius=this.focusedId===-1?7:i<0?42:this.escorts[i].archetype==="scout"?3:7;
        this.camera.lowerRadiusLimit=2;this.camera.upperRadiusLimit=84;
        this.camera.inertialRadiusOffset=0;
        if(matchMedia("(prefers-reduced-motion: reduce)").matches||campaignOptions().skipAnimations){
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
    dispose(){if(this.disposed)return;this.disposed=true;this.markers.remove();this.resizeObserver.disconnect();this.engine.stopRenderLoop();this.camera.detachControl();this.clearWeaponEnvelope();this.root.dispose();this.models.dispose();this.scene.dispose();this.engine.dispose();}
}
