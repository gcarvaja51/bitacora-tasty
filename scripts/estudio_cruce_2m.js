// Estudio: ¿conviene exigir el cruce de EMAs de 2 min en el gatillo? (4-dic-2026, Guillermo: "veo una señal bajista en 15 minutos
// pero en 2 minutos no veo cruce de emas"). Recalcula las señales de día (SPX, 9:30–16:00) con la regla ACTUAL de
// public/senal_alejandro.js sobre las velas de 1 min guardadas por /api/hiro, para 15m y 5m, sin las maduras (A y B no las toman).
// Cada señal se simula AISLADA (ignora "una posición a la vez") con la regla de A/B sobre el precio del SPX: 6 contratos de $5/pt,
// stop 20 pts que sigue al mejor precio a 20, mitad (3) a +8 (15m) / +5 (5m) y el resto a +12 / +10, plano a las 15:55 (12:55 en
// medio día), comisión 1,90 por contrato. Agrupa por si en la vela del gatillo la EMA10 de 2m ya estaba del lado de la señal
// (venta: EMA10 < EMA20; compra: EMA10 > EMA20) = "CRUZADAS" o no = "SIN CRUCE".
// Uso: node scripts/estudio_cruce_2m.js 2026-11-20 2026-11-23 ...
const https = require('https');
const { senalAlejandro, esMaduraTT } = require('../public/senal_alejandro.js');
const BASE = 'https://web-production-23473.up.railway.app';
const get = (u) => new Promise((ok, ko) => https.get(u, (r) => { let s = ''; r.on('data', (d) => (s += d)).on('end', () => { try { ok(JSON.parse(s)); } catch (e) { ko(e); } }); }).on('error', ko));
const mm = (h) => +h.slice(0, 2) * 60 + +h.slice(3, 5);
const R = { 15: { mit: 8, meta: 12 }, 5: { mit: 5, meta: 10 } };
const MEDIOS = new Set(['2026-11-27', '2026-12-24']);

(async () => {
  const out = [];
  for (const dia of process.argv.slice(2)) {
    const [h, p] = await Promise.all([get(`${BASE}/api/hiro?fecha=${dia}`), get(`${BASE}/api/hiro/previas?fecha=${dia}`)]);
    const vd = (h.velas || []).filter((v) => v.o != null);
    if (!vd.length) { console.log(dia, 'sin velas'); continue; }
    const vel = [...(p.velas || []), ...vd.map((v) => ({ ...v, dia, hora: String(v.hora).slice(0, 5) }))];
    const flat = MEDIOS.has(dia) ? 775 : 955;
    const v1 = vd.map((v) => ({ ...v, m: mm(v.hora) })).sort((a, b) => a.m - b.m);
    for (const TT of [15, 5]) {
      const lista = senalAlejandro(vel, { dia, cerrada: () => true, TT }).filter((s) => s.dia === dia && !esMaduraTT(s, TT));
      for (const s of lista) {
        const desde = mm(s.hm) + 2;   // entra al cierre de la vela de 2 min del gatillo
        if (desde >= flat) continue;
        const D = s.lado === 'C' ? 1 : -1, e = s.c, r = R[TT];
        const cruzadas = D > 0 ? s.det.e10_2 > s.det.e20_2 : s.det.e10_2 < s.det.e20_2;
        let stop = e - 20 * D, best = e, ctr = 6, pnl = 0, mitad = false, fin = '';
        const cl = (px, n, why) => { pnl += D * (px - e) * 5 * n; ctr -= n; fin = why; };
        for (const c of v1.filter((c) => c.m >= desde)) {
          if (c.m >= flat) { cl(c.o, ctr, 'hora'); break; }
          if (D > 0 ? c.l <= stop : c.h >= stop) { cl(stop, ctr, mitad ? 'mitad+stop' : 'stop'); break; }
          if (!mitad && (D > 0 ? c.h >= e + D * r.mit : c.l <= e + D * r.mit)) { cl(e + D * r.mit, 3, 'mitad'); mitad = true; }
          if (D > 0 ? c.h >= e + D * r.meta : c.l <= e + D * r.meta) { cl(e + D * r.meta, ctr, 'meta'); break; }
          best = D > 0 ? Math.max(best, c.h) : Math.min(best, c.l); const n = best - 20 * D; if (D > 0 ? n > stop : n < stop) stop = n;
        }
        if (ctr > 0) { const u = v1[v1.length - 1]; pnl += D * (u.c - e) * 5 * ctr; fin = 'abierta'; }
        out.push({ dia, hm: s.hm, TT, lado: s.lado, c: e, cruzadas, sep: Math.round(D * (s.det.e10_2 - s.det.e20_2) * 100) / 100, usd: Math.round(pnl - 1.9 * 6), fin });
      }
    }
  }
  for (const x of out) console.log(`${x.dia} ${x.hm} ${x.TT}m ${x.lado} ${x.c.toFixed(2)} ${x.cruzadas ? 'CRUZADAS ' : 'SIN CRUCE'} (EMA10−EMA20 a favor ${x.sep}) ${x.usd}$ ${x.fin}`);
  console.log('\nRESUMEN (cada señal aislada, 6 contratos, neto de comisión)');
  for (const TT of [15, 5]) for (const k of [true, false]) {
    const a = out.filter((x) => x.TT === TT && x.cruzadas === k).map((x) => x.usd);
    if (!a.length) continue;
    const t = a.reduce((p, q) => p + q, 0);
    console.log(`${TT}m ${k ? 'CRUZADAS ' : 'SIN CRUCE'} n=${a.length} ganan=${a.filter((u) => u > 0).length} (${Math.round(100 * a.filter((u) => u > 0).length / a.length)}%) total=$${t} prom=$${Math.round(t / a.length)}`);
  }
})();
