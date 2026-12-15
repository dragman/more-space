// Screen-space stars stay sharp and do not inherit the physical hull scale.
// Seeded, tiled layers move at different rates as the camera pans and zooms.
export class ParallaxBackground {
    private canvas=document.createElement("canvas");
    private context:CanvasRenderingContext2D;
    private layers:{tile:HTMLCanvasElement;rate:number;zoomRate:number}[]=[];
    private last="";
    constructor(before:HTMLCanvasElement){
        this.canvas.id="parallaxCanvas";
        this.canvas.setAttribute("aria-hidden","true");
        this.context=this.canvas.getContext("2d")!;
        if(!this.context)throw new Error("Background canvas unavailable");
        before.before(this.canvas);
        let seed=84271;
        const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
        for(const config of [{count:160,rate:.025,zoomRate:.025,size:.6,alpha:.42},{count:75,rate:.10,zoomRate:.07,size:1,alpha:.65},{count:28,rate:.27,zoomRate:.14,size:1.5,alpha:.9}]){
            const tile=document.createElement("canvas");tile.width=tile.height=512;
            const ctx=tile.getContext("2d")!;
            for(let i=0;i<config.count;i++){
                const x=random()*512,y=random()*512,r=config.size*(.45+random()*.65);
                ctx.fillStyle=`rgba(185,210,255,${config.alpha*(.35+random()*.65)})`;
                ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
            }
            this.layers.push({tile,rate:config.rate,zoomRate:config.zoomRate});
        }
    }
    update(x:number,y:number,scale:number,w:number,h:number):void{
        const dpr=Math.min(2,window.devicePixelRatio||1);
        const key=[x,y,scale,w,h,dpr].join(":");if(key===this.last)return;this.last=key;
        const pw=Math.round(w*dpr),ph=Math.round(h*dpr);
        if(this.canvas.width!==pw||this.canvas.height!==ph){this.canvas.width=pw;this.canvas.height=ph;}
        const ctx=this.context;ctx.setTransform(dpr,0,0,dpr,0,0);
        ctx.fillStyle="#070c17";ctx.fillRect(0,0,w,h);
        // A restrained distant nebula, moving more slowly than the star layers.
        const nx=w*.65-Math.tanh(x/400)*w*.1,ny=h*.3-Math.tanh(y/400)*h*.1;
        const nebula=ctx.createRadialGradient(nx,ny,0,nx,ny,Math.max(w,h)*.65);
        nebula.addColorStop(0,"rgba(49,43,90,.25)");nebula.addColorStop(1,"rgba(49,43,90,0)");
        ctx.fillStyle=nebula;ctx.fillRect(0,0,w,h);
        for(const layer of this.layers){
            const z=Math.pow(Math.max(.01,scale),layer.zoomRate),size=512*z;
            const mod=(v:number)=>((v%size)+size)%size;
            const ox=mod(-x*layer.rate*z+w*.5*(1-z)),oy=mod(-y*layer.rate*z+h*.5*(1-z));
            ctx.save();ctx.translate(ox,oy);ctx.scale(z,z);
            const pattern=ctx.createPattern(layer.tile,"repeat");
            if(pattern){ctx.fillStyle=pattern;ctx.fillRect(-ox/z,-oy/z,w/z,h/z);}
            ctx.restore();
        }
        this.canvas.dataset.camera=`${x},${y},${scale}`;
    }
    dispose():void{this.canvas.remove();}
}
