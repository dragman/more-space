const { chromium } = require("playwright");
const { build } = require("vite");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
(async () => {
 const dir = path.resolve("asset-render-build");
 await build({configFile:false,root:process.cwd(),base:"/",build:{outDir:dir,emptyOutDir:true,rollupOptions:{input:path.resolve("asset-render.html")}}});
 const server = http.createServer((req,res)=>{
  const file=path.resolve(dir,"."+new URL(req.url,"http://localhost").pathname);
  if(!file.startsWith(dir+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
  res.setHeader("Content-Type",file.endsWith(".js")?"text/javascript":file.endsWith(".html")?"text/html":"application/octet-stream");
  fs.createReadStream(file).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 let browser;
 try {
  browser=await chromium.launch({headless:true,args:["--enable-webgl","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  const page=await browser.newPage({viewport:{width:1024,height:1024}});
  await page.goto("http://127.0.0.1:"+server.address().port+"/asset-render.html");
  await page.waitForFunction(()=>window.renderAsset, null,{timeout:45000});
  for(const id of ["stock_weapon","stock_engine","scout","dreadnaught","dreadnaught_loaded","sealed_container","sealed_container_open","floating_cargo","floating_cargo_open","military_cache","military_cache_open","wreck","wreck_open","improved_weapon","reinforced_armour","advanced_sensors","cargo_expansion","improved_propulsion"]){
   for(const size of id==="dreadnaught_loaded"?[1024]:[256,1024]){
    const png=await page.evaluate(async ({id,size})=>window.renderAsset(id,size),{id,size});
    const bytes=Buffer.from(png.split(",")[1],"base64");
    assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);
    const out=size===256?"generated-assets":"asset-previews";
    fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,id+".png"),bytes);
   }
  }
 } finally {if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
