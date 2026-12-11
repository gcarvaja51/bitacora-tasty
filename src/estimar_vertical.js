'use strict';
// ── ¿Cuánto valdría el vertical si el SPX llega a tal nivel? (10-dic-2026) ─────────────────────────────────────────────
//
// Guillermo: "en octubre, la línea de TP y SL me mostraba el valor traído desde opciones para saber cómo íbamos... cerrar en
// profit en futuros no garantiza que el cierre en opciones se dé, por las griegas, theta, etc.". Es el mismo modelo que usaba
// el bot del US500 en octubre (polymarket-bot/pmbot/tv_spx.py, _pnl_modelo): Black-Scholes con la IV media de las patas y el
// tiempo que falta hasta las 16:00 ET del vencimiento, ANCLADO al valor que el vertical tiene ahora (la IV de las patas trae
// sesgo: el modelo solo daba 2,52 en la entrada de un Bear Put que valía 2,15). Solo estima: no decide nada.
//
// trade: lo que devuelve clicReal.estado().trade — estructura ("Bear Put Spread"), strikes ("7060/7070"), primaPts, credito,
// contratos, pnl (neto al medio, con comisiones de ida y vuelta), spxAhora, ivAhora (decimal), vence (AAAA-MM-DD), estado.

const COMISION_IDA_VUELTA = 6.88;   // USD por contrato (TastyTrade, SPX: $3,44 por lado)

function ncdf(x) {
  // Abramowitz-Stegun 7.1.26 (error < 1,5e-7)
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function bs(tipo, s, k, sig, anos) {
  if (!(anos > 0) || !(sig > 0)) return Math.max(0, tipo === 'P' ? k - s : s - k);
  const r = sig * Math.sqrt(anos), d1 = (Math.log(s / k) + r * r / 2) / r, d2 = d1 - r;
  return tipo === 'P' ? k * ncdf(-d2) - s * ncdf(-d1) : s * ncdf(d1) - k * ncdf(d2);
}

function anosAlVto(vence, ahora = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(vence || ''));
  if (!m) return 0;
  // 16:00 de Nueva York: 21:00 UTC en invierno (EST), 20:00 UTC en verano (EDT)
  let fin = Date.UTC(+m[1], +m[2] - 1, +m[3], 21, 0);
  const h = Number(new Date(fin).toLocaleString('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }));
  if (h === 17) fin -= 3600000;
  return Math.max(0, (fin - ahora.getTime()) / 1000) / (365 * 86400);
}

// (tipo, strike bajo, strike alto, prima, crédito, contratos) de un vertical de 2 strikes; null si no lo es
function vertical(t) {
  const est = String(t?.estructura || '');
  const ks = (String(t?.strikes || '').match(/\d+(?:\.\d+)?/g) || []).map(Number).sort((a, b) => a - b);
  if (ks.length !== 2 || /Butterfly|Condor/i.test(est) || t?.primaPts == null) return null;
  const tipo = /Put/i.test(est) ? 'P' : /Call/i.test(est) ? 'C' : null;
  return tipo ? { tipo, kb: ks[0], ka: ks[1], prima: Number(t.primaPts), credito: !!t.credito, n: t.contratos || 1 } : null;
}

function valorBs(v, sig, anos, s) {
  return v.tipo === 'P' ? bs('P', s, v.ka, sig, anos) - bs('P', s, v.kb, sig, anos)
                        : bs('C', s, v.kb, sig, anos) - bs('C', s, v.ka, sig, anos);
}

// P&L neto estimado (USD, con comisiones de ida y vuelta) si el SPX llega a `nivelSpx`. null si no se puede.
function pnlEnNivel(t, nivelSpx, ahora = new Date()) {
  const v = vertical(t);
  if (!v || !(nivelSpx > 0)) return null;
  const sig = Number(t.ivAhora) || null, anos = anosAlVto(t.vence, ahora), ancho = v.ka - v.kb;
  let valor = valorBs(v, sig, anos, nivelSpx);
  if (t.pnl != null && t.spxAhora > 0 && t.estado !== 'closed') {
    // valor observado ahora, despejado del P&L neto al medio
    let obs = (Number(t.pnl) + COMISION_IDA_VUELTA * v.n) / (100 * v.n);
    obs = v.credito ? v.prima - obs : v.prima + obs;
    const off = obs - valorBs(v, sig, anos, t.spxAhora);
    valor += Math.max(-ancho / 2, Math.min(ancho / 2, off));
  }
  valor = Math.min(ancho, Math.max(0, valor));
  return +(((v.credito ? v.prima - valor : valor - v.prima) * 100 * v.n) - COMISION_IDA_VUELTA * v.n).toFixed(2);
}

// % sobre la prima (débito: lo pagado; crédito: el riesgo máximo), como en la tabla de octubre
function pctSobre(t, pnl) {
  const v = vertical(t);
  if (!v || pnl == null) return null;
  const base = v.credito ? (v.ka - v.kb - v.prima) * 100 * v.n : v.prima * 100 * v.n;
  return base > 0 ? Math.round(100 * pnl / base) : null;
}

module.exports = { pnlEnNivel, pctSobre, vertical, anosAlVto, _bs: bs, COMISION_IDA_VUELTA };
