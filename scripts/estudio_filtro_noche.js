// Estudio del filtro de noche de A y B (4-dic-2026, Guillermo: "las entradas filtradas por el ATR, ¿cómo les ha ido?").
// Simula CADA señal de noche del MES (6:30 pm – 9:30 am, sin maduras) por separado con la regla de A/B: 6 MES, stop 20 que sigue
// al mejor precio, mitad +8/+5 y resto +12/+10 (15m/5m), plano 5 min antes de Asia/Londres/NY, comisión 1,90 por MES.
// Agrupa por motivo: TOMADA (pasa el filtro), ATR, HORA (exclusión de B) o ATR+HORA. Ojo: aislado, ignora "una posición a la vez".
// Uso: node scripts/estudio_filtro_noche.js 2026-11-25 2026-11-27 ...   (baja /api/mes?fecha= de producción)
const https=require('https');const get=(u)=>new Promise((ok,ko)=>https.get(u,(r)=>{let s='';r.on('data',(d)=>s+=d).on('end',()=>ok(JSON.parse(s)))}).on('error',ko));
(async()=>{const dias=process.argv.slice(2);const datos={};for(const d of dias)datos[d]=await get('https://web-production-23473.up.railway.app/api/mes?fecha='+d);
const AP=[[55,60,'Asia'],[535,540,'Londres'],[925,930,'NY']];const R={15:{min:12,mit:8,meta:12},5:{min:6,mit:5,meta:10}};
const exclB=(ms)=>(ms>120&&ms<=480)||(ms>840&&ms<=930); // 20-02 => ms 120..480 ; 08-09:30 => 840..930
const out=[];
for(const d of dias){const j=datos[d];const v=j.velas.map(a=>({o:a[1],h:a[2],l:a[3],c:a[4],m:a[5]}));const ult=v[v.length-1].m;
 for(const s of j.senales.filter(s=>s.noche&&!s.madura&&s.ms>=30&&s.ms<=930)){
  const r=R[s.tt],pasa=s.tt===15?s.pasaA:s.pasaB;let motivo=pasa?'TOMADA':[];if(!pasa){if(!(s.atr>=r.min))motivo.push('ATR');if(s.tt===5&&exclB(s.ms))motivo.push('HORA');motivo=motivo.join('+')||'?';}
  if(AP.some(([a,b])=>s.ms>=a&&s.ms<b)){out.push({d,...s,motivo,res:'en ventana apertura'});continue;}
  const D=s.lado==='C'?1:-1,e=s.c;let stop=e-20*D,best=e,ctr=6,pnl=0,mitadOk=false,fin=null,det=[];
  const cl=(p,n,why,m)=>{pnl+=D*(p-e)*5*n;ctr-=n;det.push(why+'@'+p);};
  for(const c of v.filter(c=>c.m>=s.ms)){
   const ap=AP.find(([a])=>c.m===a);if(ap){cl(c.o,ctr,'apertura '+ap[2],c.m);break;}
   if(D>0?c.l<=stop:c.h>=stop){cl(stop,ctr,'stop',c.m);break;}
   if(!mitadOk&&(D>0?c.h>=e+D*r.mit:c.l<=e+D*r.mit)){cl(e+D*r.mit,3,'mitad',c.m);mitadOk=true;}
   if(D>0?c.h>=e+D*r.meta:c.l<=e+D*r.meta){cl(e+D*r.meta,ctr,'meta',c.m);break;}
   best=D>0?Math.max(best,c.h):Math.min(best,c.l);const n=best-20*D;if(D>0?n>stop:n<stop)stop=n;
  }
  const abierta=ctr>0;if(abierta){const u=v[v.length-1];pnl+=D*(u.c-e)*5*ctr;det.push('ABIERTA@'+u.c);}
  out.push({d,...s,motivo,usd:Math.round(pnl-1.9*6),det:det.join(' '),abierta});
 }}
const fmt=(x)=>`${x.d} ${x.hm} ${x.tt}m ${x.lado} ${x.c} atr=${x.atr} ${x.motivo.padEnd(8)} ${x.res||(x.usd+'$ '+x.det)}`;
for(const x of out)console.log(fmt(x));
const g={};for(const x of out){if(x.res)continue;const k=x.tt+'m '+x.motivo;(g[k]=g[k]||[]).push(x.usd);}
console.log('\nRESUMEN');for(const[k,a]of Object.entries(g))console.log(k.padEnd(14),'n='+a.length,'ganan='+a.filter(u=>u>0).length,'total=$'+a.reduce((p,q)=>p+q,0),'prom=$'+Math.round(a.reduce((p,q)=>p+q,0)/a.length));
})();
