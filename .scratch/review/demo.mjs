import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const CHROME="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const url=process.argv[2];
const profile=mkdtempSync(join(tmpdir(),"f-")); const port=9820+Math.floor(Math.random()*40);
const c=spawn(CHROME,["--headless=new","--disable-gpu","--hide-scrollbars",`--user-data-dir=${join(profile,"c")}`,`--remote-debugging-port=${port}`,"about:blank"],{stdio:"ignore"});
for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/json/version`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
const t=await(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,{method:"PUT"})).json();
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
let id=0;const p=new Map();ws.onmessage=m=>{const x=JSON.parse(m.data);if(p.has(x.id)){p.get(x.id)(x.result);p.delete(x.id);}};
const send=(m,q={})=>new Promise(r=>{const n=++id;p.set(n,r);ws.send(JSON.stringify({id:n,method:m,params:q}));});
await send("Page.navigate",{url}); await new Promise(r=>setTimeout(r,2300));
const out=await send("Runtime.evaluate",{returnByValue:true,expression:`JSON.stringify({footerNav:[...document.querySelectorAll('.footer-nav a')].map(a=>a.textContent),map:[...document.querySelectorAll('.map a')].map(a=>a.getAttribute('href')),footer:!!document.querySelector('footer')})`});
console.log(out.result.value);
ws.close();c.kill();try{rmSync(profile,{recursive:true,force:true});}catch{}
