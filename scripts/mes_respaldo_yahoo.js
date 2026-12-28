'use strict';
// ── Respaldo del MES y el MNQ desde Yahoo (2026-12-27) ───────────────────────────────────────────────────────────────────────────
// Guillermo: "creo que habías planteado un backup desde yahoo... hagámoslo". El 27-dic a las 18:48 ET la API de TastyTrade se cayó
// (503 en todo) y el colector de la Bitácora quedó sin velas: Discord data, /mes.html y las cuentas de fondeo, congelados.
// Este script corre en el PC y, mientras el colector de Railway NO esté conectado a dxLink, cada 60 s toma de Yahoo las velas de
// 1 min de MES=F y MNQ=F y se las manda al servidor por la entrada de respaldo que ya existía (POST /api/mes/velas, firma HMAC con
// TT_CLIENT_SECRET, la misma de scripts/mes_respaldo.js). Solo manda velas posteriores a la última que tenía el servidor al
// arrancar: nunca pisa las de dxLink.
// ⚠️ Yahoo da los futuros de CME con ~10 min de atraso y sin volumen por minuto (el panel de volumen y el VWAP quedan en cero en
// esos minutos). Cuando el colector vuelve a conectar, el script se detiene solo: al reconectar, dxLink vuelve a pedir 2 días de
// velas y reemplaza las de Yahoo (con su volumen).
// Uso: node scripts/mes_respaldo_yahoo.js [--prueba]      --prueba: muestra lo que mandaría y no manda nada
// Parar: crear scripts/mes_respaldo_yahoo.STOP · Log: scripts/mes_respaldo_yahoo.log
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });

const URL_SERVIDOR = process.env.MES_RESPALDO_URL || 'https://web-production-23473.up.railway.app';
const SECRETO = process.env.TT_CLIENT_SECRET;
const PRUEBA = process.argv.includes('--prueba');
const STOP = path.join(__dirname, 'mes_respaldo_yahoo.STOP');
const LOG = path.join(__dirname, 'mes_respaldo_yahoo.log');
const YAHOO = { MES: 'MES=F', MNQ: 'MNQ=F' };
if (!SECRETO) { console.error('falta TT_CLIENT_SECRET en el .env'); process.exit(1); }

const ahoraNY = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/New_York' });
const hm = (t) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'America/New_York' }).slice(0, 5);
const log = (m) => { const l = `${ahoraNY()} ${m}`; console.log(l); try { fs.appendFileSync(LOG, l + '\n'); } catch { /* sin log en disco */ } };
const firmar = (ts, simbolo, velas) => crypto.createHmac('sha256', SECRETO)
  .update(`${ts}|${simbolo}|${velas.length}|${velas.length ? velas[velas.length - 1][0] : 0}`).digest('hex');
async function json(url, opt = {}) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${url.split('?')[0]}`);
  return r.json();
}

// velas de 1 min de Yahoo [t ms, o, h, l, c, vol] (solo las completas en precio)
async function yahoo(raiz) {
  const d = await json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(YAHOO[raiz])}?interval=1m&range=1d&includePrePost=true`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const r = d && d.chart && d.chart.result && d.chart.result[0];
  if (!r || !r.timestamp) return [];
  const q = r.indicators.quote[0], out = [];
  r.timestamp.forEach((t, i) => {
    // 27-dic: solo minutos cerrados y en punto. El último punto de Yahoo es el minuto a medio formar con la hora del último trade
    // (p. ej. 20:44:37, apertura = máximo = mínimo = cierre): mandado tal cual, el servidor lo guardaba como una vela más del minuto.
    if (t % 60 !== 0 || (t + 60) * 1000 > Date.now()) return;
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if ([o, h, l, c].every((x) => x != null && x > 0)) out.push([t * 1000, o, h, l, c, q.volume[i] || 0]);
  });
  return out;
}

const desde = {};   // raíz → última vela que tenía el servidor al arrancar (solo se manda lo posterior)
let conectadoSeguidas = 0;
async function vuelta() {
  const m = await json(URL_SERVIDOR + '/api/mes');
  const e = m.estado || {};
  if (e.conectado && e.autorizado) {
    conectadoSeguidas++;
    log(`el colector volvió a conectar con TastyTrade (${conectadoSeguidas}/2)`);
    return conectadoSeguidas >= 2 ? 'fin' : null;
  }
  conectadoSeguidas = 0;
  for (const raiz of ['MES', 'MNQ']) {
    const u = await json(URL_SERVIDOR + '/api/mes/ultimo?raiz=' + raiz);
    const sim = u.contrato;
    if (!sim) { log(`${raiz}: el servidor no dio el contrato`); continue; }
    if (desde[raiz] == null) {
      desde[raiz] = u.t || 0;
      log(`${raiz}: el servidor tiene velas hasta las ${u.t ? hm(u.t) : '—'}; desde ahí mando las de Yahoo (${YAHOO[raiz]} → ${sim})`);
    }
    const velas = (await yahoo(raiz)).filter((v) => v[0] > desde[raiz]).slice(-400);
    if (!velas.length) { log(`${raiz}: Yahoo todavía no tiene velas nuevas`); continue; }
    const ult = velas[velas.length - 1];
    if (PRUEBA) { log(`${raiz}: [prueba] mandaría ${velas.length} velas, de las ${hm(velas[0][0])} a las ${hm(ult[0])} (última ${ult[4]})`); continue; }
    const ts = Date.now();
    const r = await json(URL_SERVIDOR + '/api/mes/velas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-mes-firma': firmar(ts, sim, velas) },
      body: JSON.stringify({ ts, simbolo: sim, velas }),
    });
    log(`${raiz}: ${r.ok ? `${velas.length} velas (nuevas ${r.nuevas}), hasta las ${r.ultima} (última ${ult[4]})` : 'rechazado: ' + r.error}`);
  }
  return null;
}

(async () => {
  log(`respaldo Yahoo ${PRUEBA ? '(prueba: no manda nada) ' : ''}→ ${URL_SERVIDOR}`);
  while (!fs.existsSync(STOP)) {
    try {
      if (await vuelta() === 'fin') { log('TastyTrade volvió: dejo de mandar velas de Yahoo (dxLink repone las suyas)'); break; }
    } catch (e) { log('error: ' + e.message); }
    if (PRUEBA) break;
    await new Promise((r) => setTimeout(r, 60000));
  }
  if (fs.existsSync(STOP)) { log('detenido (mes_respaldo_yahoo.STOP)'); try { fs.unlinkSync(STOP); } catch { /* ya no está */ } }
})();
