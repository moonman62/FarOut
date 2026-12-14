import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const CHROME="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url=process.argv[2];
const profile=mkdtempSync(join(tmpdir(),"w-")); const port=9770+Math.floor(Math.random()*40);
const c=spawn(CHROME,["--headless=new","--disable-gpu","--hide-scrollbars",`--user-data-dir=${join(profile,"c")}`,`--remote-debugging-port=${port}`,"about:blank"],{stdio:"ignore"});
for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/json/version`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
const t=await(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,{method:"PUT"})).json();
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
let id=0;const p=new Map();ws.onmessage=m=>{const x=JSON.parse(m.data);if(p.has(x.id)){p.get(x.id)(x.result);p.delete(x.id);}};
const send=(m,q={})=>new Promise(r=>{const n=++id;p.set(n,r);ws.send(JSON.stringify({id:n,method:m,params:q}));});
await send("Emulation.setDeviceMetricsOverride",{width:Number(process.argv[3]||390),height:1000,deviceScaleFactor:1,mobile:false,screenWidth:390,screenHeight:1000});
await send("Page.navigate",{url}); await new Promise(r=>setTimeout(r,2400));
const out=await send("Runtime.evaluate",{returnByValue:true,expression:`JSON.stringify({
 signals:[...document.querySelectorAll('.home .tape .signal')].map(n=>{const c=getComputedStyle(n);return {t:n.textContent.slice(0,50),ws:c.whiteSpace,ov:c.overflow,maxw:c.maxWidth,sw:n.scrollWidth,cw:n.clientWidth,h:Math.round(n.getBoundingClientRect().height)}}),
 th:[...document.querySelectorAll('.home .tape th')].map(n=>({t:n.textContent,h:Math.round(n.getBoundingClientRect().height),w:Math.round(n.getBoundingClientRect().width)})),
 h1:document.querySelectorAll('h1').length,
 heads:[...document.querySelectorAll('h1,h2,h3')].map(n=>n.tagName)
})`});
console.log(out.result.value);
ws.close();c.kill();try{rmSync(profile,{recursive:true,force:true});}catch{}

