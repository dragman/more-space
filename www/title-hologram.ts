import { Camera } from "@babylonjs/core/Cameras/camera";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene } from "@babylonjs/core/scene";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

// The texture is a glyph mask; all colour and scanning is performed on the GPU.
export function createTitleHologram(scene:Scene,camera:Camera,animate:boolean){
    const mask=new DynamicTexture("title-glyphs",{width:1024,height:512},scene,false);
    mask.hasAlpha=true;
    const ctx=mask.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0,0,1024,512);
    ctx.font="italic 900 230px system-ui, sans-serif";
    ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillStyle="white";
    ctx.fillText("MORE",512,132,940);ctx.fillText("SPACE",512,380,940);
    mask.update();
    const plane=MeshBuilder.CreatePlane("title-hologram",{width:2,height:1},scene);
    plane.position=new Vector3(0,.35,2);
    plane.isPickable=false;plane.renderingGroupId=1;
    const material=new ShaderMaterial("title-hologram",scene,{
        vertexSource:`
            precision highp float;
            attribute vec3 position;attribute vec2 uv;
            uniform mat4 worldViewProjection;
            varying vec2 vUV;
            void main(){vUV=uv;gl_Position=worldViewProjection*vec4(position,1.0);}
        `,
        fragmentSource:`
            precision highp float;
            varying vec2 vUV;
            uniform sampler2D glyphs;
            uniform float scanTime;
            float noise(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
            void main(){
                float glyph=texture2D(glyphs,vUV).a;
                float grain=noise(vec3(floor(vUV*vec2(256.0,128.0)),floor(scanTime*12.0)*17.0));
                float phase=vUV.y*440.0-scanTime*9.0+(grain-.5)*1.8;
                float stripe=.83+.17*cos(phase);
                float sweep=pow(.5+.5*cos(vUV.y*12.0-scanTime*2.0),12.0);
                vec3 colour=mix(vec3(.95,.24,.8),vec3(.38,.91,1.0),smoothstep(.1,.9,vUV.y));
                colour=mix(colour,vec3(1.0),.28);
                colour*=stripe*(.92+.08*grain)+sweep*.35;
                float halo=0.0,edge=0.0;
                for(int i=0;i<8;i++){
                    float angle=float(i)*.785398;
                    vec2 direction=vec2(cos(angle)/1024.0,sin(angle)/512.0);
                    edge=max(edge,texture2D(glyphs,vUV+direction*3.0).a);
                    halo+=texture2D(glyphs,vUV+direction*7.0).a;
                }
                float outline=max(0.0,edge-glyph);
                vec3 rim=mix(vec3(1.0,.65,.94),vec3(.72,.97,1.0),smoothstep(.1,.9,vUV.y));
                float fill=glyph*(.94+.06*stripe);
                float glow=halo*.025;
                float alpha=max(max(fill,outline*.95),glow);
                vec3 rgb=(colour*fill+rim*outline*.95+rim*max(0.0,glow-max(fill,outline*.95)))/max(.001,alpha);
                gl_FragColor=vec4(rgb,alpha);
            }
        `
    },{attributes:["position","uv"],uniforms:["worldViewProjection","scanTime"],samplers:["glyphs"],needAlphaBlending:true});
    material.setTexture("glyphs",mask);material.backFaceCulling=false;material.disableDepthWrite=true;plane.material=material;
    let time=0;
    scene.onBeforeRenderObservable.add(()=>{
        const engine=scene.getEngine(),aspect=engine.getAspectRatio(camera);
        const scale=Math.min(1,aspect/.95);
        plane.scaling.setAll(scale);
        if(animate)time+=Math.min(engine.getDeltaTime(),50)/1000;
        material.setFloat("scanTime",time);
    });
    return plane;
}
