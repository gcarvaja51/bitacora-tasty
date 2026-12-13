'use strict';
// ── Tradier APAGADO (13-dic-2026) ─────────────────────────────────────────────────────────────
//
// Guillermo: "que la cadena de opciones y la entrada en demo de opciones la hagamos sobre tasty...
// lo demas podria ser de sigma o yahoo. tradier nada".
//
// La cuenta sandbox VA6540433 dejo de estar autorizada el 1-dic (401 "Unauthorized Account" /
// "Access Token not approved") y desde entonces cada llamada que quedaba suelta reventaba un ciclo:
// el Iron Condor murio 36 veces por dia en tradier.hasOpenPosition() aunque ya ejecutaba en el demo.
//
// Este cliente reemplaza a TradierClient con la MISMA forma, para que ningun rincon del servidor
// vuelva a pegarle a Tradier sin tener que tocar las ~150 llamadas una por una:
//   - cotizaciones  -> TastyTrade /market-data (mismo mapeo que getQuotes, con tradeDate del updated-at)
//   - velas         -> Yahoo (^GSPC para SPX), mismo formato que /markets/timesales
//   - posiciones, ordenes, gainloss, historial -> vacios (no hay cuenta en Tradier)
//   - saldo         -> null (los que lo leen ya caen a su default de $10.000)
//   - cualquier orden (abrir, cerrar, cancelar, roll) -> error "Tradier apagado": nunca sale nada
//   - cualquier otra llamada que se haya escapado -> _req lanza el mismo error
//
// Se vuelve al cliente real solo con TRADIER_ACTIVO=1 en Railway.
const { TradierClient } = require('./tradier');

const MOTIVO = 'Tradier apagado (13-dic-2026): la cadena y el demo van por TastyTrade';

function aSimboloTasty(sim) {
  const m = String(sim || '').match(/^([A-Z]+)(\d{6}[CP]\d{8})$/);
  return m ? m[1].padEnd(6, ' ') + m[2] : sim;   // opcion OCC -> formato Tasty; indice/accion tal cual
}

// Yahoo: simbolo e intervalo
const SIM_YAHOO = { SPX: '^GSPC', VIX: '^VIX', NDX: '^NDX', RUT: '^RUT' };
const IV_YAHOO = { '1min': '1m', '2min': '2m', '5min': '5m', '15min': '15m', '30min': '30m', '60min': '60m' };

// 'YYYY-MM-DD HH:MM' en hora ET -> epoch segundos. Se resuelve el desfase ET contra UTC del propio dia.
function etASeg(txt) {
  if (!txt) return null;
  const [d, h = '00:00'] = String(txt).trim().split(/\s+/);
  const comoUTC = Date.parse(`${d}T${h}:00Z`);
  if (!Number.isFinite(comoUTC)) return null;
  const vistoEnNY = new Date(new Date(comoUTC).toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const vistoEnUTC = new Date(new Date(comoUTC).toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((comoUTC + (vistoEnUTC - vistoEnNY)) / 1000);
}

class TradierApagado extends TradierClient {
  constructor({ tt, fetchImpl } = {}) {
    super({});
    this.apagado = true;
    this.tt = tt;
    this.fetch = fetchImpl || fetch;
  }

  // Red de seguridad: si algun metodo heredado no esta sobreescrito abajo, termina aca y no sale nada.
  async _req() { throw new Error(MOTIVO); }

  // ── Lecturas que tienen reemplazo ──────────────────────────────────────────────────────────────
  async getQuotes(symbols) {
    if (!symbols || !symbols.length) return [];
    if (!this.tt) throw new Error(`${MOTIVO} (sin cliente de TastyTrade para cotizar)`);
    const porTasty = {};
    const LOTE = 50;
    for (let i = 0; i < symbols.length; i += LOTE) {
      const params = symbols.slice(i, i + LOTE)
        .map(s => `symbols[]=${encodeURIComponent(aSimboloTasty(s))}`).join('&');
      const d = await this.tt._req(`/market-data?${params}`);
      for (const it of (d?.data?.items || [])) porTasty[it.symbol] = it;
    }
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    const out = [];
    for (const s of symbols) {
      const it = porTasty[aSimboloTasty(s)];
      if (!it) continue;
      const bid = num(it.bid), ask = num(it.ask), last = num(it.last);
      const mark = num(it.mark) ?? num(it.mid) ?? (bid != null && ask != null ? (bid + ask) / 2 : last);
      const ts = it['updated-at'] ? Date.parse(it['updated-at']) : NaN;
      out.push({
        symbol: s,                       // se devuelve con el simbolo que se pidio (formato Tradier/OCC)
        mark: mark ?? 0, bid: bid ?? 0, ask: ask ?? 0, last: last ?? mark ?? 0,
        tradeDate: Number.isFinite(ts) ? ts : null,
        delta: null, theta: null, gamma: null, vega: null, iv: null,
        fuente: 'tasty',
      });
    }
    return out;
  }

  async getTimesales(symbol, interval, start, end) {
    const sim = SIM_YAHOO[symbol] || symbol;
    const iv = IV_YAHOO[interval] || '5m';
    const p1 = etASeg(start), p2 = etASeg(end);
    const rango = (p1 && p2) ? `period1=${p1}&period2=${p2}` : 'range=5d';
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sim)}?interval=${iv}&${rango}`;
    const r = await this.fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const res = (await r.json())?.chart?.result?.[0];
    const q = res?.indicators?.quote?.[0] || {};
    return (res?.timestamp || []).map((ts, i) => ({
      timestamp: ts,
      open: q.open?.[i] ?? null, high: q.high?.[i] ?? null, low: q.low?.[i] ?? null, close: q.close?.[i] ?? null,
      volume: q.volume?.[i] ?? 0,
    }));
  }

  // ── Cuenta: no existe ──────────────────────────────────────────────────────────────────────────
  async getBalances() { return null; }
  async getPositions() { return []; }
  async getOrders() { return []; }
  async hasOpenPosition() { return false; }
  async getClosedPnl() { return []; }
  async getAccountHistory() { return []; }
  async checkOrderCapability() { return { ok: false, apagado: true, error: MOTIVO }; }
  async getOrder() { throw new Error(MOTIVO); }

  // ── Escrituras: nunca ──────────────────────────────────────────────────────────────────────────
  async cancelOrder() { throw new Error(MOTIVO); }
  async placeSpreadOrder() { throw new Error(MOTIVO); }
  async closeSpreadOrder() { throw new Error(MOTIVO); }
  async closeSingleLeg() { throw new Error(MOTIVO); }
  async placeSingleLegOrder() { throw new Error(MOTIVO); }
  async placeRollOrder() { throw new Error(MOTIVO); }
  async placeIronCondorOrder() { throw new Error(MOTIVO); }
  async closeAnyPosition() { throw new Error(MOTIVO); }
  async closeIronCondorOrder() { throw new Error(MOTIVO); }
  async placeDebitCondorOrder() { throw new Error(MOTIVO); }
  async closeDebitCondorOrder() { throw new Error(MOTIVO); }
}

module.exports = { TradierApagado, MOTIVO, etASeg };
