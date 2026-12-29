import os from 'node:os';
export function avaliarRecursos({ramMB,cpuPct}) { return ramMB >= 3072 && Number.isFinite(cpuPct) && cpuPct <= 85; }
const amostra=()=>os.cpus().reduce((r,c)=>{r.idle+=c.times.idle;r.total+=Object.values(c.times).reduce((a,b)=>a+b,0);return r;},{idle:0,total:0});
let prev=amostra(), cpuPct=NaN;
setInterval(()=>{const now=amostra();const dt=now.total-prev.total;cpuPct=dt>0?100*(1-(now.idle-prev.idle)/dt):NaN;prev=now;},2000).unref();
export function recursosDisponiveis(){return avaliarRecursos({ramMB:os.freemem()/1048576,cpuPct});}
