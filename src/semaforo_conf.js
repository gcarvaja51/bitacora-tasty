// Semáforo de confluencia (17-dic-2026, Guillermo: "ponlo también en TradingView").
// Las mismas 6 filas y el mismo veredicto de la tabla «TTD plataformas» de Discord data (public/hiro.html: accionPrecio,
// filasTTD, veredictoTTD), para que el vigilante del clic maestro las dibuje en TradingView. Si se cambia la regla en
// hiro.html, hay que cambiarla también acá (y al revés).
// Entrada: capas del día (registros de /api/capas), velas de 1 min del día y de los días previos del SPX, minuto ET de referencia.
// Salida: filas [{pl, c: 'V'|'R'|'B'|null, vota}], nV, nR (luces verdes y rojas) y el veredicto.

const TTD_VIEJA = 15;
const hmDe = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const minDe = (s) => +String(s).slice(0, 2) * 60 + +String(s).slice(3, 5);

function accionPrecio(fecha, velasDia, velasPrevias, tf) {
  if (!fecha || !velasDia.length) return null;
  const todas = [...velasPrevias, ...velasDia.map((v) => ({ ...v, dia: fecha }))], cierres = [];
  for (const v of todas) {
    if (String(v.hora).slice(0, 5) >= '16:15') continue;
    const m = minDe(v.hora), k = 570 + Math.floor((m - 570) / tf) * tf, clave = v.dia + ' ' + hmDe(k);
    const u = cierres[cierres.length - 1];
    if (u && u.clave === clave) u.c = v.c; else cierres.push({ clave, c: v.c });
  }
  if (cierres.length < 21) return null;
  let e10 = null, e20 = null, lado = null; const a10 = 2 / 11, a20 = 2 / 21;
  for (const x of cierres) {
    e10 = e10 == null ? x.c : a10 * x.c + (1 - a10) * e10; e20 = e20 == null ? x.c : a20 * x.c + (1 - a20) * e20;
    if (e10 > e20 && x.c > e10 && x.c > e20) lado = 'V'; else if (e10 < e20 && x.c < e10 && x.c < e20) lado = 'R';
  }
  return lado || (e10 > e20 ? 'V' : 'R');
}

function calcular({ fecha, capas, velasDia, velasPrevias = [], minRef, tf = 5 }) {
  // 18-dic: por hora de captura (como hiro.html): una lectura atrasada (la de las 11:01 llegó a las 14:5x) quedaba al final y
  // el semáforo la tomaba como la última → HIRO y Tradytics con «229 min» y sin votar
  capas = (capas || []).filter((x) => x.at && x.at.slice(0, 10) === fecha).sort((a, b) => a.at.localeCompare(b.at));
  const ultimo = (f) => { for (let i = capas.length - 1; i >= 0; i--) { const v = f(capas[i]); if (v != null) return { v, at: capas[i].at }; } return null; };
  const edad = (at) => minRef - minDe(at.slice(11, 16));
  const spx = velasDia.length ? velasDia[velasDia.length - 1].c : (ultimo((x) => x.spx) || {}).v || null;
  const F = [];
  const fila = (pl, at, c) => F.push({ pl, at, c });
  const ap = accionPrecio(fecha, velasDia, velasPrevias, tf);
  fila(`Acción precio ${tf}m`, ap ? fecha + 'T' + hmDe(minRef) : null, ap);
  F[0].peso = 2;   // 22-dic (Guillermo): la acción de precio vale 2 votos (2 luces) en SPX y en MES
  const g = ultimo((x) => (x.gexbot_classic?.barras?.length || x.gexbot_classic?.flip ? x.gexbot_classic : null));
  let gpos = false;
  if (g && spx) {
    const flip = g.v.flip && Math.abs(g.v.flip - spx) < 300 ? g.v.flip : null;
    gpos = !!(flip && spx >= flip);
    const cerca = (g.v.barras || []).filter((b) => Math.abs(b[0] - spx) <= 100);
    const im = cerca.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a?.[1] ?? 0) ? b : a), null);
    let c = 'B'; if (im) { const dd = im[0] - spx; c = Math.abs(dd) <= 5 ? 'B' : dd > 0 ? 'V' : 'R'; }
    fila('GexBot', g.at, c);
  } else fila('GexBot', null, null);
  const h = ultimo((x) => (x.hiro?.curva?.length ? x.hiro : null));
  if (h) {
    const cu = h.v.curva.filter((p) => p[1] != null && p[2] != null), u = cu[cu.length - 1];
    const a = u && [...cu].reverse().find((p) => minDe(u[0]) - minDe(p[0]) >= 10);
    if (u && a) { const dN = (u[1] + u[2]) - (a[1] + a[2]); fila('HIRO', h.at, dN > 0.1 ? 'V' : dN < -0.1 ? 'R' : 'B'); }
    else fila('HIRO', h.at, null);
  } else fila('HIRO', null, null);
  const t = ultimo((x) => x.tradytics);
  if (t) { const s = t.v.sentimiento; fila('Tradytics', t.at, s === 'bullish' ? 'V' : s === 'bearish' ? 'R' : 'B'); } else fila('Tradytics', null, null);
  const o = ultimo((x) => (x.option_flow?.filas?.length ? x.option_flow : null));
  if (o) {
    const al = o.v.filas.reduce((s, f) => s + (f.sentimiento === 'bullish' ? f.prima || 0 : 0), 0);
    const ba = o.v.filas.reduce((s, f) => s + (f.sentimiento === 'bearish' ? f.prima || 0 : 0), 0);
    if (al + ba > 0) { const p = al / (al + ba); fila('Option flow', o.at, p > 0.65 ? 'V' : p < 0.35 ? 'R' : 'B'); } else fila('Option flow', o.at, null);
  } else fila('Option flow', null, null);
  const b = ultimo((x) => x.bola8);
  if (b) { const fz = b.v.fuerza; fila('Bola 8', b.at, fz == null || fz < 0.6 ? 'B' : b.v.sesgo === 'bullish' ? 'V' : b.v.sesgo === 'bearish' ? 'R' : 'B'); }
  else fila('Bola 8', null, null);
  for (const f of F) { f.edad = f.at ? edad(f.at) : null; f.vota = f.c != null && !(f.edad != null && f.edad > TTD_VIEJA); }
  const votos = F.filter((f) => f.vota), suma = (c) => votos.filter((f) => f.c === c).reduce((s, f) => s + (f.peso || 1), 0);
  const V = suma('V'), R = suma('R'), B = suma('B');
  let veredicto;
  if (R >= 3 && R - V >= 2) veredicto = 'BAJISTA';
  else if (V >= 3 && V - R >= 2) veredicto = 'ALCISTA';
  else if ((Math.abs(V - R) <= 1 || B > Math.max(V, R)) && gpos) veredicto = 'NEUTRAL';
  else veredicto = 'ESPERAR';
  return { fecha, hora: hmDe(minRef), spx, nV: V, nR: R, veredicto, filas: F.map(({ pl, c, vota, edad, peso }) => ({ pl, c, vota, edad, peso: peso || 1 })) };
}

// 22-dic (Guillermo): fuera del horario de NY, en el MES queda la acción de precio de 5 min del MES (24 h), con sus 2 luces.
// Misma regla que accionPrecioMes de hiro.html: velas de 5 min por minuto de sesión (ms), EMA 10/20 + cierre.
// velas: [{ t, ms, c }] de las sesiones previas y la de hoy, en orden.
function accionPrecioMes(velas) {
  const vm = [];
  for (const v of velas || []) {
    if (v.c == null) continue;
    const k = Math.floor(v.ms / 5) * 5, ses = v.t - v.ms * 60000, u = vm[vm.length - 1];
    if (u && u.k === k && Math.abs(u.ses - ses) < 3600000) u.c = v.c; else vm.push({ k, ses, c: v.c });
  }
  if (vm.length < 21) return null;
  let e10 = null, e20 = null, lado = null; const a10 = 2 / 11, a20 = 2 / 21;
  for (const x of vm) {
    e10 = e10 == null ? x.c : a10 * x.c + (1 - a10) * e10; e20 = e20 == null ? x.c : a20 * x.c + (1 - a20) * e20;
    if (e10 > e20 && x.c > e10 && x.c > e20) lado = 'V'; else if (e10 < e20 && x.c < e10 && x.c < e20) lado = 'R';
  }
  return lado || (e10 > e20 ? 'V' : 'R');
}

module.exports = { calcular, accionPrecio, accionPrecioMes };
