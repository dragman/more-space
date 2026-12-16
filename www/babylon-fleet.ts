import { Engine, Scene, FreeCamera, Camera, Vector3, Color3, Color4, HemisphericLight, MeshBuilder, StandardMaterial, TransformNode, Mesh, DynamicTexture, ParticleSystem } from "@babylonjs/core";
import { CelestialBackground } from "./celestial-background";

export type ShipPresentation = {
    id: number; x: number; y: number; scout: boolean; color: [number, number, number];
    moving: boolean;
};
type Hull = { length:number; marker:TransformNode; markerMesh:Mesh; accent:StandardMaterial; effects:boolean; root: TransformNode; model: TransformNode; plume: Mesh; particles: ParticleSystem; x: number; y: number; heading: number; moving: boolean };
type View = { x: number; y: number; width: number; height: number };

export class BabylonFleetRenderer {
    private engine: Engine;
    private scene: Scene;
    private camera: FreeCamera;
    private hulls = new Map<number, Hull>();
    private texture: DynamicTexture;
    private hullMaterial: StandardMaterial;
    private panelMaterial: StandardMaterial;
    private engineMaterial: StandardMaterial;
    private view: View | null = null;
    private observer: ResizeObserver;
    private background:CelestialBackground;

    constructor(private canvas: HTMLCanvasElement, private svg: SVGSVGElement) {
        this.engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false, alpha: true });
        this.scene = new Scene(this.engine);
        this.scene.clearColor = new Color4(0,0,0,0);
        // Preserve the celestial scene colour, but clear its depth before the tactical pass.
        this.scene.autoClear = false;
        this.scene.autoClearDepthAndStencil = true;
        // Looking down the Z axis: SVG x maps to world x; SVG y maps to -world y.
        this.camera = new FreeCamera("tactical-camera",new Vector3(0,0,-1000),this.scene);
        this.camera.setTarget(Vector3.Zero());
        this.camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        this.camera.minZ = .1; this.camera.maxZ = 3000;
        const light = new HemisphericLight("sector-light",new Vector3(-.4,.7,-1),this.scene);
        light.intensity = 1.25;
        this.hullMaterial=this.material("hull",new Color3(.37,.46,.57));
        this.panelMaterial=this.material("panels",new Color3(.13,.19,.26));
        this.engineMaterial=this.material("thrust",new Color3(.10,.62,1),true);
        this.texture=new DynamicTexture("particle",32,this.scene,false);
        const ctx=this.texture.getContext();
        const gradient=ctx.createRadialGradient(16,16,0,16,16,16);
        gradient.addColorStop(0,"rgba(255,255,255,1)"); gradient.addColorStop(1,"rgba(255,255,255,0)");
        ctx.fillStyle=gradient; ctx.fillRect(0,0,32,32); this.texture.hasAlpha=true; this.texture.update();
        this.background=new CelestialBackground(this.engine,canvas);
        this.observer=new ResizeObserver(()=>{this.engine.resize();this.applyCamera();});
        this.observer.observe(canvas);
        this.engine.runRenderLoop(()=>{
            if(!canvas.clientWidth||!canvas.clientHeight)return;
            this.background.render();
            this.scene.render();
        });
    }
    private material(name:string,color:Color3,glow=false):StandardMaterial {
        const m=new StandardMaterial(name,this.scene);m.diffuseColor=color;
        m.specularColor=new Color3(.32,.32,.32);
        if(glow){m.emissiveColor=color;m.disableLighting=true;}
        return m;
    }
    setView(view:View):void {this.view=view;this.applyCamera();}
    private applyCamera():void {
        if(!this.view)return;
        const {x,y,width,height}=this.view;
        const w=this.svg.clientWidth,h=this.svg.clientHeight;if(!w||!h)return;
        // Match default SVG xMidYMid meet including letterbox area.
        const scale=Math.min(w/width,h/height);
        const halfW=w/(2*scale),halfH=h/(2*scale);
        this.camera.position.set(x+width/2,-y-height/2,-1000);
        this.camera.setTarget(new Vector3(x+width/2,-y-height/2,0));
        this.camera.orthoLeft=-halfW;this.camera.orthoRight=halfW;
        this.camera.orthoTop=halfH;this.camera.orthoBottom=-halfH;
        this.background.update(x+width/2,y+height/2,scale);
        this.scaleHulls();
    }
    private scaleHulls():void {
        if(!this.view)return;
        const px=Math.min(this.svg.clientWidth/this.view.width,this.svg.clientHeight/this.view.height);
        if(px<=0)return;
        // Shared reference scale: all hulls crossfade together, regardless of class or fleet composition.
        // Start when a reference scout projects to 14px; finish at 28px.
        const t=Math.max(0,Math.min(1,Math.log2(Math.max(.001,9*px)/14)));
        const blend=t*t*(3-2*t);
        let markers=0,models=0;
        for(const hull of this.hulls.values()){
            const projected=hull.length*px;
            hull.model.setEnabled(blend>.001);
            hull.marker.setEnabled(blend<.999);
            // The physical hull is never enlarged. Only the tactical symbol is screen-sized.
            hull.marker.scaling.set(1/px,1/px,1);
            hull.markerMesh.visibility=1-blend;
            for(const mesh of hull.model.getChildMeshes())mesh.visibility=blend;
            const effects=hull.moving&&blend>=.999&&projected>=32;
            if(effects!==hull.effects){
                hull.effects=effects;hull.plume.setEnabled(effects);
                if(effects)hull.particles.start();else {hull.particles.stop();hull.particles.reset();}
            }
            if(blend<.999)markers++;if(blend>.001)models++;
        }
        this.canvas.dataset.markers=String(markers);this.canvas.dataset.models=String(models);
        this.canvas.dataset.pixelScale=String(px);
        this.canvas.dataset.lodBlend=String(blend);
        this.canvas.dataset.shipCount=String(this.hulls.size);
    }
    private create(ship:ShipPresentation):Hull {
        const root=new TransformNode("ship-"+ship.id,this.scene);
        const model=new TransformNode("model-"+ship.id,this.scene);model.parent=root;
        const length=ship.scout?9:23, width=ship.scout?4:10;
        const accent=this.material("team-"+ship.id,new Color3(...ship.color),true);
        const marker=new TransformNode("marker-"+ship.id,this.scene);marker.parent=root;
        const markerMesh=MeshBuilder.CreateCylinder("symbol-"+ship.id,{height:.25,diameter:ship.scout?16:20,tessellation:ship.scout?3:4},this.scene);
        markerMesh.rotation.x=Math.PI/2;markerMesh.position.z=-12;
        markerMesh.parent=marker;markerMesh.material=accent;markerMesh.isPickable=false;
        const box=(name:string,x:number,y:number,z:number,w:number,h:number,d:number,mat:StandardMaterial)=>{
            const m=MeshBuilder.CreateBox(name,{width:w,height:h,depth:d},this.scene);
            m.position.set(x,y,z);m.parent=model;m.material=mat;m.isPickable=false;return m;
        };
        // Local +Y is forward; the visible face is the negative Z face.
        const body=MeshBuilder.CreateCylinder("keel",{height:length,diameterTop:width*.34,diameterBottom:width,tessellation:4},this.scene);
        body.parent=model;body.material=this.hullMaterial;body.isPickable=false;body.scaling.z=.45;
        box("bridge",0,length*.19,-width*.25,width*.42,length*.22,width*.35,accent);
        for(const side of [-1,1]){
            box("engine nacelle",side*width*.48,-length*.18,0,width*.32,length*.52,width*.35,this.panelMaterial);
            box("engine nozzle",side*width*.48,-length*.46,-.2,width*.22,length*.11,width*.22,this.engineMaterial);
            if(!ship.scout)box("weapon mount",side*width*.52,length*.13,-width*.3,width*.3,length*.24,width*.35,this.hullMaterial);
        }
        const plume=MeshBuilder.CreateCylinder("exhaust",{height:length*.55,diameterTop:width*.42,diameterBottom:0,tessellation:6},this.scene);
        plume.position.y=-length*.73;plume.parent=model;plume.material=this.engineMaterial;plume.isPickable=false;plume.setEnabled(false);
        const particles=new ParticleSystem("wake-"+ship.id,64,this.scene);
        particles.particleTexture=this.texture;particles.emitter=plume;
        particles.minEmitBox=new Vector3(-.3,0,-.1);particles.maxEmitBox=new Vector3(.3,0,.1);
        particles.color1=new Color4(.25,.75,1,.85);particles.color2=new Color4(.5,.9,1,.6);particles.colorDead=new Color4(.12,.32,1,0);
        particles.minSize=.45;particles.maxSize=1.4;particles.minLifeTime=.15;particles.maxLifeTime=.55;
        particles.emitRate=65;particles.minEmitPower=1;particles.maxEmitPower=3;
        particles.direction1=new Vector3(-.5,-3,0);particles.direction2=new Vector3(.5,-6,0);
        particles.updateSpeed=.015;particles.blendMode=ParticleSystem.BLENDMODE_ADD;
        return {length,marker,markerMesh,accent,effects:false,root,model,plume,particles,x:ship.x,y:ship.y,heading:0,moving:false};
    }
    update(ships:ShipPresentation[]):void {
        const active=new Set(ships.map(s=>s.id));
        for(const [id,h] of this.hulls)if(!active.has(id)){this.remove(h);this.hulls.delete(id);}
        for(const ship of ships){
            let h=this.hulls.get(ship.id);if(!h){h=this.create(ship);this.hulls.set(ship.id,h);}
            const dx=ship.x-h.x,dy=ship.y-h.y;
            if(ship.moving&&Math.hypot(dx,dy)>.001)h.heading=Math.atan2(-dx,-dy);
            h.root.position.set(ship.x,-ship.y,0);h.model.rotation.z=h.heading;
            h.x=ship.x;h.y=ship.y;
            h.moving=ship.moving;
        }
        this.scaleHulls();
    }
    private remove(h:Hull):void {
        // The particle texture and common hull materials belong to the scene.
        h.particles.dispose(false);h.accent.dispose();
        h.root.dispose();
    }
    reset():void {for(const h of this.hulls.values())this.remove(h);this.hulls.clear();}
    dispose():void {this.observer.disconnect();this.background.dispose();this.reset();this.scene.dispose();this.engine.dispose();}
}
