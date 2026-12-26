const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const escape = s => s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const out = "dist/asset-gallery";
const files = fs.readdirSync("asset-previews").filter(f => /^[a-z0-9_-]+\.png$/.test(f)).sort();
assert(files.length > 0, "No asset previews");
fs.mkdirSync(out,{recursive:true});
const cards = files.map(file => {
 const galleryOnly=["dreadnaught_loaded.png","dreadnaught_improved.png"].includes(file);
 if(!galleryOnly)assert(fs.existsSync(path.join("generated-assets",file)), "Missing inventory icon: "+file);
 fs.copyFileSync(path.join("asset-previews",file),path.join(out,file));
 const name = galleryOnly?(file==="dreadnaught_improved.png"?"Dreadnought — improved weapons":"Fully loaded dreadnought"):file.slice(0,-4).replaceAll("_"," ");
 if(galleryOnly)return '<article><h2>'+escape(name)+'</h2><a href="'+file+'"><img class="preview" loading="lazy" src="'+file+'" alt="'+escape(name)+'"></a><p>Gameplay-mounted weapons and stock engines</p></article>';
 return '<article><h2>'+escape(name)+'</h2><a href="'+file+'"><img class="preview" loading="lazy" src="'+file+'" alt="'+escape(name)+' render"></a><div class="icon"><img loading="lazy" src="../assets/inventory/'+file+'" alt="'+escape(name)+' inventory icon"><span>256 px inventory icon</span></div></article>';
});
const sha = escape(process.env.GITHUB_SHA || "local build");
fs.writeFileSync(path.join(out,"index.html"),'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>More Space — Asset gallery</title><style>body{background:#10151c;color:#e0e7ef;font:16px system-ui;margin:0;padding:clamp(16px,4vw,48px)}main{max-width:1200px;margin:auto}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:20px}article{background:#1b2530;border:1px solid #354353;border-radius:12px;padding:16px}h2{font-size:18px;text-transform:capitalize}img{max-width:100%;height:auto}.preview{width:100%;background:#283440;border-radius:8px}.icon{display:flex;align-items:center;gap:12px;color:#b9c5d1}.icon img{width:80px}a{color:#a9d9ff}code{overflow-wrap:anywhere}</style><main><h1>More Space — Asset gallery</h1><p>Build <code>'+sha+'</code></p><p>Tap a render to open its full 1024 px image.</p><section>'+cards.join("")+'</section></main></html>');
console.log("Published "+files.length+" asset previews");
