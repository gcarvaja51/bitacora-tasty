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
// ── 28-dic: primero TradingView, y también el SPX ──
// Guillermo: "porque no tomamos la informacion demo de trading view....ahi los datos estan en linea" · "hazlo ya". TradingView
// Desktop (el mismo del clic maestro, CDP en el puerto 9223) tiene el MES y el MNQ de CME en tiempo real. Cada vuelta el script LEE
// (solo lee: no cambia símbolo, temporalidad ni nada del gráfico) las velas de todo gráfico a 1 minuto de MES, MNQ o SPX que haya en
// las pestañas abiertas, y usa esas; si no hay gráfico a 1 minuto de ese símbolo, Yahoo como antes. El SPX va a POST /api/hiro/velas:
// sus velas de 1 min salían solo de dxLink, y sin ellas A y B no tienen señales de día ni Discord data el gráfico del SPX. En Yahoo el
// SPX (^GSPC) va casi al segundo; los futuros, ~10 min atrasados.
// Uso: node scripts/mes_respaldo_yahoo.js [--prueba]      --prueba: muestra lo que mandaría y no manda nada
// Parar: crear scripts/mes_respaldo_yahoo.STOP · Log: scripts/mes_respaldo_yahoo.log
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });
let WS = null; try { WS = require('ws'); } catch { /* sin el módulo ws: solo Yahoo */ }

const URL_SERVIDOR = process.env.MES_RESPALDO_URL || 'https://web-production-23473.up.railway.app';
const SECRETO = process.env.TT_CLIENT_SECRET;
const PRUEBA = process.argv.includes('--prueba');
const STOP = path.join(__dirname, 'mes_respaldo_yahoo.STOP');
const LOG = path.join(__dirname, 'mes_respaldo_yahoo.log');
const YAHOO = { MES: 'MES=F', MNQ: 'MNQ=F', SPX: '^GSPC' };
// símbolos de TradingView que valen para cada uno (el contrato vigente o el continuo; el SPX de contado, no un CFD con base)
const TV = { MES: /^CME_MINI:MES(1!|[FGHJKMNQUVXZ]\d{4})$/, MNQ: /^CME_MINI:MNQ(1!|[FGHJKMNQUVXZ]\d{4})$/, SPX: /^(TVC|SP|CBOE|SPCFD):SPX$/ };
const TV_PUERTO = +process.env.TV_CDP_PUERTO || 9223;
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

// 28-dic: las velas de todo gráfico a 1 minuto de las pestañas de TradingView (CDP). Solo lectura: Runtime.evaluate de una expresión
// que recorre los gráficos de la pestaña y devuelve [t s, o, h, l, c, vol] de las últimas ~450 velas de los que están a 1 minuto.
const EXPR_TV = `(() => { try {
  const api = window.TradingViewApi; if (!api) return [];
  const n = api.chartsCount ? api.chartsCount() : 1, out = [];
  for (let i = 0; i < n; i++) {
    const ch = api.chart ? api.chart(i) : api.activeChart();
    if (String(ch.resolution()) !== '1') continue;
    const b = ch._chartWidget.model().mainSeries().bars(), fin = b.lastIndex(), v = [];
    if (fin == null) continue;
    for (let k = Math.max(b.firstIndex(), fin - 450); k <= fin; k++) { const x = b.valueAt(k); if (x) v.push(x.slice(0, 6)); }
    out.push({ s: ch.symbol(), v });
  }
  return out;
} catch (e) { return []; } })()`;
async function graficosTV() {
  if (!WS) return [];
  let lista; try { lista = await json(`http://127.0.0.1:${TV_PUERTO}/json/list`); } catch { return []; }   // TradingView cerrado o sin el puerto
  const out = [];
  for (const t of (lista || []).filter((x) => x.type === 'page' && /tradingview\.com\/chart/.test(x.url || ''))) {
    out.push(...await new Promise((ok) => {
      let ws; try { ws = new WS(t.webSocketDebuggerUrl); } catch { return ok([]); }
      const to = setTimeout(() => { try { ws.terminate(); } catch { /* ya cerrado */ } ok([]); }, 5000);
      ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: EXPR_TV, returnByValue: true } })));
      ws.on('message', (m) => {
        let r = null; try { const j = JSON.parse(m); if (j.id !== 1) return; r = j.result && j.result.result && j.result.result.value; } catch { /* respuesta rara */ }
        clearTimeout(to); try { ws.close(); } catch { /* ya cerrado */ } ok(Array.isArray(r) ? r : []);
      });
      ws.on('error', () => { clearTimeout(to); ok([]); });
    }));
  }
  return out;
}
// el gráfico a 1 minuto más al día de ese símbolo → { simbolo, velas: [t ms, o, h, l, c, vol] } solo con minutos cerrados
function deTV(graficos, raiz) {
  const g = graficos.filter((x) => TV[raiz].test(x.s) && Array.isArray(x.v) && x.v.length)
    .sort((a, b) => b.v[b.v.length - 1][0] - a.v[a.v.length - 1][0])[0];
  if (!g) return null;
  const velas = [];
  for (const [t, o, h, l, c, vol] of g.v) {
    if (t % 60 !== 0 || (t + 60) * 1000 > Date.now()) continue;   // el minuto en curso todavía no cerró
    if ([o, h, l, c].every((x) => x != null && x > 0)) velas.push([t * 1000, o, h, l, c, vol > 0 ? vol : 0]);
  }
  return velas.length ? { simbolo: g.s, velas } : null;
}
const usada = {};   // raíz → última fuente anotada en el log (solo se avisa cuando cambia)
function anotarFuente(raiz, fuente) { if (usada[raiz] !== fuente) { log(`${raiz}: fuente ${fuente}`); usada[raiz] = fuente; } }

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
  const graficos = await graficosTV();
  for (const raiz of ['MES', 'MNQ']) {
    const u = await json(URL_SERVIDOR + '/api/mes/ultimo?raiz=' + raiz);
    const sim = u.contrato;
    if (!sim) { log(`${raiz}: el servidor no dio el contrato`); continue; }
    if (desde[raiz] == null) {
      desde[raiz] = u.t || 0;
      log(`${raiz}: el servidor tiene velas hasta las ${u.t ? hm(u.t) : '—'}; desde ahí mando las de TradingView o Yahoo (→ ${sim})`);
    }
    // 28-dic: TradingView si hay un gráfico a 1 minuto (tiempo real); si no, Yahoo, y en ese caso solo lo posterior a la última vela
    // del servidor, para no pisar con Yahoo (sin volumen) minutos que ya llegaron de TradingView
    const tv = deTV(graficos, raiz);
    anotarFuente(raiz, tv ? `TradingView ${tv.simbolo}` : `Yahoo ${YAHOO[raiz]} (~10 min atrasado)`);
    const piso = tv ? desde[raiz] : Math.max(desde[raiz], u.t || 0);
    const velas = (tv ? tv.velas : await yahoo(raiz)).filter((v) => v[0] > piso).slice(-400);
    if (!velas.length) { log(`${raiz}: ${tv ? 'TradingView' : 'Yahoo'} todavía no tiene velas nuevas`); continue; }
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
  // 28-dic: el SPX de hoy (9:30–16:15 NY) para HIRO, solo en horario; el servidor lo guarda solo si HIRO no está conectado a dxLink
  const mNY = (() => { const [h, mi] = hm(Date.now()).split(':').map(Number); return h * 60 + mi; })();
  const finde = ['Sat', 'Sun'].includes(new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }));
  if (!finde && mNY >= 9 * 60 + 31 && mNY <= 16 * 60 + 20) {
    try {
      const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const deHoy = (v) => new Date(v[0]).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === hoy && hm(v[0]) >= '09:30' && hm(v[0]) <= '16:15';
      const tv = deTV(graficos, 'SPX');
      anotarFuente('SPX', tv ? `TradingView ${tv.simbolo}` : `Yahoo ${YAHOO.SPX}`);
      const velas = (tv ? tv.velas : await yahoo('SPX')).filter(deHoy).slice(-420);
      if (!velas.length) log('SPX: todavía no hay velas de hoy');
      else if (PRUEBA) log(`SPX: [prueba] mandaría ${velas.length} velas, de las ${hm(velas[0][0])} a las ${hm(velas[velas.length - 1][0])} (última ${velas[velas.length - 1][4]})`);
      else {
        const ts = Date.now();
        const r = await json(URL_SERVIDOR + '/api/hiro/velas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-mes-firma': firmar(ts, 'SPX', velas) },
          body: JSON.stringify({ ts, simbolo: 'SPX', velas }),
        });
        log(`SPX: ${r.ok ? (r.aviso || `${velas.length} velas (nuevas ${r.nuevas}), hasta las ${r.ultima} (última ${velas[velas.length - 1][4]})`) : 'rechazado: ' + r.error}`);
      }
    } catch (e) { log('SPX: ' + e.message); }
  }
  return null;
}

(async () => {
  log(`respaldo de velas (TradingView, si no Yahoo) ${PRUEBA ? '(prueba: no manda nada) ' : ''}→ ${URL_SERVIDOR}`);
  while (!fs.existsSync(STOP)) {
    try {
      if (await vuelta() === 'fin') { log('TastyTrade volvió: dejo de mandar velas de Yahoo (dxLink repone las suyas)'); break; }
    } catch (e) { log('error: ' + e.message); }
    if (PRUEBA) break;
    await new Promise((r) => setTimeout(r, 60000));
  }
  if (fs.existsSync(STOP)) { log('detenido (mes_respaldo_yahoo.STOP)'); try { fs.unlinkSync(STOP); } catch { /* ya no está */ } }
})();
