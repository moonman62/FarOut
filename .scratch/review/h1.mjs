import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const CHROME="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url=process.argv[2], w=Number(process.argv[3]);
const profile=mkdtempSync(join(tmpdir(),"h-")); const port=9700+Math.floor(Math.random()*20);
const c=spawn(CHROME,["--headless=new","--disable-gpu","--hide-scrollbars",`--user-data-dir=${join(profile,"c")}`,`--remote-debugging-port=${port}`,"about:blank"],{stdio:"ignore"});
for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/json/version`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
const t=await(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,{method:"PUT"})).json();
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
let id=0;const p=new Map();ws.onmessage=m=>{const x=JSON.parse(m.data);if(p.has(x.id)){p.get(x.id)(x.result);p.delete(x.id);}};
const send=(m,q={})=>new Promise(r=>{const n=++id;p.set(n,r);ws.send(JSON.stringify({id:n,method:m,params:q}));});
await send("Emulation.setDeviceMetricsOverride",{width:w,height:1000,deviceScaleFactor:1,mobile:false,screenWidth:w,screenHeight:1000});
await send("Page.navigate",{url}); await new Promise(r=>setTimeout(r,2300));
const out=await send("Runtime.evaluate",{returnByValue:true,expression:`(()=>{const n=document.querySelector('h1');const c=getComputedStyle(n);const r=n.getBoundingClientRect();const after=n.nextElementSibling;return JSON.stringify({tag:n.tagName,cls:n.className,fs:c.fontSize,fw:c.fontWeight,lh:c.lineHeight,m:c.marginTop+" "+c.marginBottom,maxw:c.maxWidth,ff:c.fontFamily,y:Math.round(r.y+scrollY),h:Math.round(r.height),next:after.className+"@"+Math.round(after.getBoundingClientRect().y+scrollY)})})()`});
console.log(out.result.value);
ws.close();c.kill();try{rmSync(profile,{recursive:true,force:true});}catch{}
