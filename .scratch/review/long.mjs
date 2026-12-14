import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const CHROME="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url=process.argv[2];
const profile=mkdtempSync(join(tmpdir(),"l-")); const port=9725+Math.floor(Math.random()*20);
const c=spawn(CHROME,["--headless=new","--disable-gpu","--hide-scrollbars",`--user-data-dir=${join(profile,"c")}`,`--remote-debugging-port=${port}`,"about:blank"],{stdio:"ignore"});
for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/json/version`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
const t=await(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,{method:"PUT"})).json();
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
let id=0;const p=new Map();ws.onmessage=m=>{const x=JSON.parse(m.data);if(p.has(x.id)){p.get(x.id)(x.result);p.delete(x.id);}};
const send=(m,q={})=>new Promise(r=>{const n=++id;p.set(n,r);ws.send(JSON.stringify({id:n,method:m,params:q}));});
await send("Emulation.setDeviceMetricsOverride",{width:390,height:1000,deviceScaleFactor:1,mobile:false,screenWidth:390,screenHeight:1000});
await send("Page.navigate",{url}); await new Promise(r=>setTimeout(r,2300));
const out=await send("Runtime.evaluate",{returnByValue:true,expression:`(()=>{const n=document.querySelector('.home .tape .signal');n.textContent='Rep. Priya Raman discloses a spouse purchase of a long-dated utilities call spread across two accounts and a trust, reported forty-one days after the trade';const r=document.querySelector('.home .tape tbody tr');return JSON.stringify({signalH:Math.round(n.getBoundingClientRect().height),rowH:Math.round(r.getBoundingClientRect().height),docW:document.documentElement.scrollWidth,clientW:document.documentElement.clientWidth,clipped:n.scrollWidth>n.clientWidth+1,text:n.innerText})})()`});
console.log(out.result.value);
ws.close();c.kill();try{rmSync(profile,{recursive:true,force:true});}catch{}
