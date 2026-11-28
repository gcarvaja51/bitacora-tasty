'use strict';
// ── Gamma propia minuto a minuto (2026-11-28) ─────────────────────────────────────────────────────────────────────
// Pedido de Guillermo tras revisar GAMMAlito (Chalito Trader, "powered by GexBot"): llevar a la hoja "Discord data" su
// forma de presentar la gamma — histograma de GEX por strike pegado al eje de precio, niveles que muestran su historia
// (no solo el último valor), "pelotitas" de máximo cambio a 1/5/15 min, convexidad a la derecha y un recuadro de estado.
//
// Todo sale de la cadena 0DTE del SPX que ya expone el servidor (/api/option-chain/SPX, precios y griegas de
// TastyTrade): NO depende de que el bot de Discord capture GexBot. Es la misma fórmula que gexbot-sombra/gexbot_propio.py
// (réplica de GexBot Classic), ahora en el servidor y cada minuto en vez de cada 5 en la PC.
//
// Definiciones (las de GAMMAlito no son públicas; estas son las nuestras y están escritas para poder auditarlas):
//   GEX de un strike   = (gamma_call·N_call − gamma_put·N_put) · 100 · S² · 0,01   (dealers largos calls / cortos puts)
//                        N = volumen del día ("vol", como GexBot Classic) u open interest ("oi").
//   Gamma flip         = precio hipotético donde la GEX total por volumen (recalculada con Black-Scholes a ese precio)
//                        cambia de signo; el cruce más cercano al spot.
//   Mayor + / Mayor −  = strike con la GEX por volumen más positiva / más negativa (= Imán ± de GexBot).
//   Dominantes         = los 2 strikes con más gamma ABSOLUTA sumando volumen y OI (flujo de hoy + posicionamiento):
//                        primaria y secundaria, separadas al menos 10 pts. El "imán" de GAMMAlito.
//   Max change (1/5/15)= strike cuya GEX por volumen más cambió contra la lectura de hace 1, 5 y 15 min.
//   Convexidad         = GEX total que tendrían los dealers SI el precio llegara a ese nivel (perfil de gamma, cada
//                        5 pts). Positiva (aguamarina) = ahí frenarían: resorte, rebote. Negativa (púrpura) = ahí
//                        acelerarían: tobogán. Su cruce por cero es, por construcción, el gamma flip (control).
const fs = require('fs');
const path = require('path');
const calendario = require('./calendario_nyse');

const VENTANAS = [1, 5, 15];
const BANDA_PERFIL = 0.025;   // strikes a ±2,5 % del spot en el histograma (~±180 pts con el SPX en 7.200)
const BANDA_CONV = 0.02;      // convexidad a ±2 %
const BANDA_FLIP = 0.04;      // el flip se busca a ±4 %

function bsGamma(S, K, iv, T) {
  if (!(iv > 0) || !(T > 0) || !(S > 0) || !(K > 0)) return 0;
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v;
  return Math.exp(-0.5 * d1 * d1) / (Math.sqrt(2 * Math.PI) * S * v);
}

// años hasta el cierre de hoy, con piso de 30 min (cerca del cierre la gamma de Black-Scholes degenera)
function aniosAlCierre(ahora = new Date()) {
  const min = Math.max(calendario.horaCierreMin(ahora) - calendario.minutosET(ahora), 30);
  return min / (365 * 24 * 60);
}

const gexDe = (gC, nC, gP, nP, S) => (gC * nC - gP * nP) * 100 * S * S * 0.01;

/**
 * Lectura pura (sin red ni disco) a partir de UN vencimiento de la cadena.
 * @param {{expiry:string, strikes:Array}} exp  formato de /api/option-chain (call/put con gamma, iv en %, volume, oi)
 * @param {number} S  spot del SPX
 * @param {number} T  años al vencimiento
 * @param {Array}  previas  lecturas anteriores del día (para el max change), cada una con `t` (ms) y `perfil`
 * @param {number} t  instante de esta lectura (ms)
 */
function calcular(exp, S, T, previas = [], t = Date.now()) {
  const strikes = (exp.strikes || []).filter((s) => Math.abs(s.strike - S) <= S * BANDA_FLIP * 1.5);
  const perfil = [];
  let net = 0, netOi = 0;
  for (const s of strikes) {
    const c = s.call || {}, p = s.put || {};
    const vol = gexDe(c.gamma || 0, c.volume || 0, p.gamma || 0, p.volume || 0, S);
    const oi = gexDe(c.gamma || 0, c.oi || 0, p.gamma || 0, p.oi || 0, S);
    net += vol; netOi += oi;
    if (Math.abs(s.strike - S) <= S * BANDA_PERFIL) perfil.push([s.strike, +(vol / 1e9).toFixed(4), +(oi / 1e9).toFixed(4)]);
  }
  // perfil de gamma a precios hipotéticos (volumen), cada 5 pts: de ahí salen el flip y la convexidad
  const total = (x) => {
    let tt = 0;
    for (const s of strikes) {
      const c = s.call || {}, p = s.put || {};
      tt += gexDe(bsGamma(x, s.strike, (c.iv || 0) / 100, T), c.volume || 0, bsGamma(x, s.strike, (p.iv || 0) / 100, T), p.volume || 0, x);
    }
    return tt;
  };
  const lo = Math.ceil(S * (1 - BANDA_FLIP) / 5) * 5, hi = Math.floor(S * (1 + BANDA_FLIP) / 5) * 5;
  const grilla = [];
  for (let x = lo; x <= hi; x += 5) grilla.push([x, total(x)]);
  const cruces = [];
  for (let i = 1; i < grilla.length; i++) {
    const [a, va] = grilla[i - 1], [b, vb] = grilla[i];
    if (va === 0) cruces.push(a);
    else if ((va < 0) !== (vb < 0)) cruces.push(a + (b - a) * (Math.abs(va) / (Math.abs(va) + Math.abs(vb))));
  }
  const flip = cruces.length ? +cruces.reduce((m, x) => (Math.abs(x - S) < Math.abs(m - S) ? x : m)).toFixed(2) : null;
  const conv = grilla.filter(([x]) => Math.abs(x - S) <= S * BANDA_CONV).map(([x, v]) => [x, +(v / 1e9).toFixed(4)]);

  const mayor = (i, signo) => { let m = null; for (const r of perfil) if (signo * r[i] > 0 && (!m || signo * r[i] > signo * m[i])) m = r; return m ? m[0] : null; };
  // dominantes: más gamma absoluta (volumen + OI), separadas ≥ 10 pts
  const orden = [...perfil].sort((a, b) => (Math.abs(b[1]) + Math.abs(b[2])) - (Math.abs(a[1]) + Math.abs(a[2])));
  const dom = [];
  for (const r of orden) { if (dom.length === 2) break; if (dom.every((k) => Math.abs(k - r[0]) >= 10) && Math.abs(r[1]) + Math.abs(r[2]) > 0) dom.push(r[0]); }

  const mc = {};
  const ahoraVol = new Map(perfil.map((r) => [r[0], r[1]]));
  for (const n of VENTANAS) {
    let prev = null;
    for (const x of previas) if (x.t <= t - n * 60000 + 15000) prev = x; else break;   // 15 s de holgura: el ciclo no es exacto
    if (!prev || t - prev.t > (n + 3) * 60000) continue;   // hueco (servidor reiniciado, sin lecturas): no se inventa
    const antes = new Map(prev.perfil.map((r) => [r[0], r[1]]));
    let mejor = null;
    for (const [k, v] of ahoraVol) { const d = v - (antes.get(k) || 0); if (!mejor || Math.abs(d) > Math.abs(mejor[1])) mejor = [k, +d.toFixed(4)]; }
    if (mejor && mejor[1] !== 0) mc[n] = mejor;
  }

  return {
    spot: +S.toFixed(2), expiry: exp.expiry,
    net: +(net / 1e9).toFixed(3), netOi: +(netOi / 1e9).toFixed(3),
    regimen: net >= 0 ? 'POSITIVO' : 'NEGATIVO',
    flip, pos: mayor(1, 1), neg: mayor(1, -1), posOi: mayor(2, 1), negOi: mayor(2, -1), dom,
    convSpot: +(total(S) / 1e9).toFixed(4),
    mc, perfil, conv,
  };
}

class GammaPropia {
  /**
   * @param {{dataDir:string, puerto:number|string, spotRespaldo?:()=>number|null, log?:Function}} o
   */
  constructor(o) {
    this.dir = path.join(o.dataDir, 'gamma_propia');
    this.puerto = o.puerto;
    this.spotRespaldo = o.spotRespaldo || (() => null);
    this.log = o.log || ((m) => console.log('[gamma-propia] ' + m));
    this.fecha = null; this.lecturas = []; this.timer = null; this.corriendo = false; this.ultimoError = null;
    this._cache = new Map();   // fecha -> {mtime, lecturas} de días cerrados
  }
  archivo(fecha) { return path.join(this.dir, fecha + '.jsonl'); }
  leerDia(fecha) {
    const f = this.archivo(fecha);
    if (!fs.existsSync(f)) return [];
    const mt = fs.statSync(f).mtimeMs, c = this._cache.get(fecha);
    if (c && c.mtime === mt) return c.lecturas;
    const lecturas = [];
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (!l.trim()) continue; try { lecturas.push(JSON.parse(l)); } catch { /* línea cortada: no tumba el día */ } }
    this._cache.set(fecha, { mtime: mt, lecturas });
    return lecturas;
  }
  serie(fecha) { return fecha === this.fecha ? this.lecturas : this.leerDia(fecha); }

  start() {
    if (this.timer) return;
    const tic = () => { this.ciclo().catch((e) => { this.ultimoError = e.message; }); };
    this.timer = setInterval(tic, 60000);
    setTimeout(tic, 5000);
  }

  async ciclo(forzar = false) {
    if (this.corriendo) return null;
    if (!forzar && !calendario.enHorarioDeMercado()) return null;
    this.corriendo = true;
    try {
      const ahora = new Date(), fecha = calendario.fechaET(ahora);
      if (this.fecha !== fecha) { this.fecha = fecha; this.lecturas = this.leerDia(fecha).slice(); }
      const r = await fetch(`http://localhost:${this.puerto}/api/option-chain/SPX?expiry=${fecha}&cerca=250`);
      const j = await r.json();
      const exp = (j.expirations || []).find((e) => e.expiry === fecha);
      if (!exp || !(exp.strikes || []).length) { this.ultimoError = 'sin vencimiento 0DTE en la cadena'; return null; }
      let S = +j.underlyingPrice;
      if (!(S > 1000)) S = +this.spotRespaldo();
      if (!(S > 1000)) { this.ultimoError = 'sin spot del SPX'; return null; }
      const t = ahora.getTime();
      const lec = calcular(exp, S, aniosAlCierre(ahora), this.lecturas, t);
      if (!lec.perfil.length) { this.ultimoError = 'cadena sin strikes cerca del spot'; return null; }
      const hm = `${String(Math.floor(calendario.minutosET(ahora) / 60)).padStart(2, '0')}:${String(calendario.minutosET(ahora) % 60).padStart(2, '0')}`;
      const reg = { t, at: `${fecha}T${hm}`, ...lec };
      this.lecturas.push(reg);
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(this.archivo(fecha), JSON.stringify(reg) + '\n');
      this.ultimoError = null;
      return reg;
    } finally { this.corriendo = false; }
  }
}

module.exports = { GammaPropia, calcular, bsGamma, aniosAlCierre };
