// Estudio: ¿conviene meter 2 MES extra cuando sale un "15 +1" / "5 +1" y la entrada anterior sigue abierta?
// (6-dic-2026, Guillermo: "si tenemos un 15 +1 o un 5 +1 vamos a meter ... contrato adicional aunque ya esté abierta la señal
// anterior ... la tendencia inicial se mantiene"; luego: "entremos con 2 contratos extra y con los mismos stops de la entrada original").
// Señales de día (SPX, 9:30–16:00) con la regla de public/senal_alejandro.js sobre las velas de 1 min de /api/hiro, 15m (A) y 5m (B),
// sin maduras. Simula la cuenta como hoy: UNA posición a la vez de 6 contratos ($5/pt), stop 20 que sigue al mejor precio, mitad (3)
// a +8/+5 y el resto a +12/+10, plano a las 15:55, comisión 1,90 por contrato. Sobre eso, cuando llega un +1 (orden 2) con la
// posición abierta, se suman 2 contratos de dos maneras:
//   PROPIA  = los 2 se manejan como una entrada propia desde SU precio (stop 20 que sigue, 1 en la mitad y 1 en la meta).
//   PEGADA  = los 2 usan el stop de la original (se mueve con ella) y los precios de mitad/meta de la original; si la original ya
//             cerró su mitad, los 2 van a la meta.
// No incluye la noche (A/B de noche sobre el MES) ni noticias ni las ventanas de apertura. Es el precio del SPX, no el del MES.
// Uso: node scripts/estudio_extra_reentrada.js 2026-11-17 2026-11-18 ...
const https = require('https');
const { senalAlejandro, esMaduraTT } = require('../public/senal_alejandro.js');
const BASE = 'https://web-production-23473.up.railway.app';
const get = (u) => new Promise((ok, ko) => https.get(u, (r) => { let s = ''; r.on('data', (d) => (s += d)).on('end', () => { try { ok(JSON.parse(s)); } catch (e) { ko(e); } }); }).on('error', ko));
const mm = (h) => +h.slice(0, 2) * 60 + +h.slice(3, 5);
const R = { 15: { mit: 8, meta: 12 }, 5: { mit: 5, meta: 10 } };
const MEDIOS = new Set(['2026-11-27', '2026-12-24']);
const COM = 1.9, EXTRA = 2;

function simDia(v1, lista, TT, flat, modo, tpCorto = null) {
  // modo: 'base' | 'propia' | 'pegada'. Devuelve { usd, extras: [{hm, usd}] }
  const r = R[TT];
  let pos = null, usd = 0; const extras = [];
  const cerrarTodo = (p, px) => { for (const l of p.lotes) if (l.n > 0) { l.pnl += p.D * (px - l.e) * 5 * l.n; l.n = 0; } };
  const liquidar = (p) => { for (const l of p.lotes) { usd += l.pnl - COM * l.n0; if (l.extra) extras.push({ hm: l.hm, usd: Math.round(l.pnl - COM * l.n0) }); } };
  const paso = (c) => {   // un minuto para la posición abierta
    const p = pos, D = p.D;
    if (c.m >= flat) { cerrarTodo(p, c.o); liquidar(p); pos = null; return; }
    for (const l of p.lotes) {
      if (l.n <= 0) continue;
      const stop = l.pegado ? p.lotes[0].stop : l.stop;
      if (D > 0 ? c.l <= stop : c.h >= stop) { l.pnl += D * (stop - l.e) * 5 * l.n; l.n = 0; continue; }
      const mit = l.tp != null ? l.e + D * l.tp : l.pegado ? p.lotes[0].e + D * r.mit : l.e + D * r.mit, meta = l.tp != null ? l.e + D * l.tp : l.pegado ? p.lotes[0].e + D * r.meta : l.e + D * r.meta;
      if (!l.mitad && (D > 0 ? c.h >= mit : c.l <= mit)) { const k = l.n0 / 2; l.pnl += D * (mit - l.e) * 5 * k; l.n -= k; l.mitad = true; }
      if (l.n > 0 && (D > 0 ? c.h >= meta : c.l <= meta)) { l.pnl += D * (meta - l.e) * 5 * l.n; l.n = 0; }
    }
    for (const l of p.lotes) if (!l.pegado) { l.best = D > 0 ? Math.max(l.best, c.h) : Math.min(l.best, c.l); const n = l.best - 20 * D; if (D > 0 ? n > l.stop : n < l.stop) l.stop = n; }
    if (p.lotes.every((l) => l.n <= 0)) { liquidar(p); pos = null; }
  };
  let i = 0;
  const avanzar = (hasta) => { while (i < v1.length && v1[i].m < hasta) { if (pos) paso(v1[i]); i++; } };
  for (const s of lista) {
    const desde = mm(s.hm) + 2;
    if (desde >= flat) continue;
    avanzar(desde);
    const D = s.lado === 'C' ? 1 : -1;
    const lote = (n, extra, pegado) => ({ n, n0: n, e: s.c, stop: s.c - 20 * D, best: s.c, pnl: 0, mitad: false, extra, pegado, hm: s.hm });
    if (!pos) { pos = { D, lotes: [lote(6, false, false)] }; continue; }
    if (modo !== 'base' && s.orden === 2 && pos.D === D && !pos.lotes.some((l) => l.extra)) {
      const l = lote(EXTRA, true, modo === 'pegada'); if (tpCorto != null) l.tp = tpCorto;
      if (modo === 'pegada' && pos.lotes[0].mitad) l.mitad = true;   // la original ya cobró su mitad: los 2 van a la meta
      pos.lotes.push(l);
    }
  }
  avanzar(Infinity);
  if (pos) { const u = v1[v1.length - 1]; cerrarTodo(pos, u.c); liquidar(pos); }
  return { usd: Math.round(usd), extras };
}

(async () => {
  const tot = {}, corto = {}, TPS = [2, 3, 4, 5, 6, 8];
  for (const dia of process.argv.slice(2)) {
    const [h, p] = await Promise.all([get(`${BASE}/api/hiro?fecha=${dia}`), get(`${BASE}/api/hiro/previas?fecha=${dia}`)]);
    const vd = (h.velas || []).filter((v) => v.o != null);
    if (!vd.length) { console.log(dia, 'sin velas'); continue; }
    const vel = [...(p.velas || []), ...vd.map((v) => ({ ...v, dia, hora: String(v.hora).slice(0, 5) }))];
    const flat = MEDIOS.has(dia) ? 775 : 955;
    const v1 = vd.map((v) => ({ ...v, m: mm(v.hora) })).sort((a, b) => a.m - b.m);
    for (const TT of [15, 5]) {
      const lista = senalAlejandro(vel, { dia, cerrada: () => true, TT }).filter((s) => s.dia === dia && !esMaduraTT(s, TT));
      const b = simDia(v1, lista, TT, flat, 'base'), pr = simDia(v1, lista, TT, flat, 'propia'), pg = simDia(v1, lista, TT, flat, 'pegada');
      for (const tp of TPS) { const x = simDia(v1, lista, TT, flat, 'propia', tp); const kk = TT + 'm tp' + tp; corto[kk] = corto[kk] || []; corto[kk].push(...x.extras); }
      const k = TT + 'm'; tot[k] = tot[k] || { base: 0, propia: 0, pegada: 0, xp: [], xg: [] };
      tot[k].base += b.usd; tot[k].propia += pr.usd; tot[k].pegada += pg.usd; tot[k].xp.push(...pr.extras); tot[k].xg.push(...pg.extras);
      console.log(`${dia} ${k}: base ${b.usd}$ · propia ${pr.usd}$ (${pr.extras.map((x) => x.hm + ' ' + x.usd + '$').join(', ') || 'sin extra'}) · pegada ${pg.usd}$ (${pg.extras.map((x) => x.hm + ' ' + x.usd + '$').join(', ') || 'sin extra'})`);
    }
  }
  console.log('\nRESUMEN (neto de comisión, precio SPX, solo de día)');
  for (const [k, t] of Object.entries(tot)) {
    const g = (a) => `${a.length} veces, ganan ${a.filter((x) => x.usd > 0).length}, suman ${a.reduce((s, x) => s + x.usd, 0)}$`;
    console.log(`${k}: base ${t.base}$ | PROPIA ${t.propia}$ (extra: ${g(t.xp)}) | PEGADA ${t.pegada}$ (extra: ${g(t.xg)})`);
  }
  console.log('\nEXTRA (2 MES, stop 20 propio que sigue) cerrando LOS DOS en un take profit corto:');
  for (const [k, a] of Object.entries(corto)) console.log(`${k}: ${a.length} veces, ganan ${a.filter((x) => x.usd > 0).length}, suman ${a.reduce((s, x) => s + x.usd, 0)}$  [${a.map((x) => x.usd).join(' ')}]`);
})();
