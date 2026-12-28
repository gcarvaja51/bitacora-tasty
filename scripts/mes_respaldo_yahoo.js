'use strict';
// ── Respaldo del MES y el MNQ desde Yahoo (2026-12-27) ───────────────────────────────────────────────────────────────────────────
// Guillermo: "creo que habías planteado un backup desde yahoo... hagámoslo". El 27-dic a las 18:48 ET la API de TastyTrade se cayó
// (503 en todo) y el colector de la Bitácora quedó sin velas: Discord data, /mes.html y las cuentas de fondeo, congelados.
// Este script corre en el PC y, mientras el colector de Railway NO esté conectado a dxLink, cada 60 s toma de Yahoo las velas de
// 1 min de MES=F y MNQ=F y se las manda al servidor por la entrada de respaldo que ya existía (POST /api/mes/velas, firma HMAC con
// TT_CLIENT_SECRET, la misma de scripts/mes_respaldo.js). Solo manda velas posteriores a la última que tenía el servidor al
// arrancar: nunca pisa las de dxLink.
// ⚠️ Yahoo da los futuros de CME con ~10 min de atraso y sin volumen por minuto (el panel de volumen y el VWAP quedan en cero en
// esos minutos). Cuando el colector vuelve a conectar, dxLink vuelve a pedir 2 días de velas y reemplaza las del respaldo.
// ── 28-dic (mañana): primero TradingView, y también el SPX ──
// Guillermo: "porque no tomamos la informacion demo de trading view....ahi los datos estan en linea" · "hazlo ya". TradingView
// Desktop (el mismo del clic maestro, CDP en el puerto 9223) tiene el MES y el MNQ de CME en tiempo real. El SPX va a
// POST /api/hiro/velas: sus velas de 1 min salían solo de dxLink, y sin ellas A y B no tienen señales de día ni Discord data el
// gráfico del SPX. En Yahoo el SPX (^GSPC) va casi al segundo; los futuros, ~10 min atrasados.
// ── 28-dic (tarde): siempre prendido, y velas armadas leyendo TradingView ──
// Guillermo: "cuando tasty se caiga, tu haces lo necesario para que mes y mnq te traigan informacion de 1 minuto...cierras trading
// view o cambias lo que debas cambiar, que no dependa de mi" · "configura el respaldo". Con --vigilar el script no termina nunca: lo
// arranca la Tarea Bitacora_RespaldoVelas al iniciar sesión y cada 10 min si se cayó (un candado evita dos copias). Pregunta cada
// minuto a /api/mes/ultimo si el colector está conectado y solo manda velas cuando lleva 2 minutos sin estarlo. Mientras tanto LEE
// todo el tiempo la vela en curso de un gráfico del MES y del MNQ de TradingView y arma las de 1 minuto (scripts/velas_muestreo.js),
// así, al caerse TastyTrade, ya tiene los minutos desde la última vela de dxLink. Fuentes, en orden: un gráfico a 1 minuto del
// contrato vigente (exacto) → velas armadas leyendo el gráfico de ese contrato con la resolución más chica → Yahoo (~10 min
// atrasado), solo para los minutos que falten. El SPX se manda cuando HIRO lleva 2 minutos sin conectar en horario de bolsa.
// Si con TastyTrade caído TradingView está cerrado, lo abre con el puerto 9223; si está abierto sin ese puerto, lo reinicia solo si
// C no tiene operaciones abiertas (reiniciarlo no cierra nada en Tradovate, pero hay que volver a conectar Tradovate en la pestaña
// del MES) y avisa por ntfy. NUNCA hace clic ni cambia nada dentro de TradingView: el 28-dic, al probar una pestaña propia, la
// página «New tab» cargó la plantilla en la pestaña activa y reemplazó la del MES (se perdió la conexión de Tradovate).
// Uso: node scripts/mes_respaldo_yahoo.js [--vigilar] [--prueba] [--forzar] [--volcar archivo.json]
//   --vigilar: siempre prendido (lo usa la Tarea) · --prueba: muestra lo que mandaría y no manda nada (con --vigilar dura
//   RESPALDO_PRUEBA_MIN minutos, 5 por defecto) · --forzar: actúa como si TastyTrade estuviera caído (solo con --prueba) ·
//   --volcar: con --prueba, guarda en ese archivo las velas que mandaría
// Parar: crear scripts/mes_respaldo_yahoo.STOP (con --vigilar el archivo se queda y las copias que lance la Tarea salen solas:
// borrarlo para que vuelva) · Log: scripts/mes_respaldo_yahoo.log
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env'), quiet: true });
let WS = null; try { WS = require('ws'); } catch { /* sin el módulo ws: solo Yahoo */ }
const { crearAgregador, pausaMs, simboloTV, minutosRes } = require('./velas_muestreo');
let cal = null; try { cal = require('../src/calendario_nyse'); } catch { /* sin calendario: de lunes a viernes */ }

const URL_SERVIDOR = process.env.MES_RESPALDO_URL || 'https://web-production-23473.up.railway.app';
const SECRETO = process.env.TT_CLIENT_SECRET;
const ARG = process.argv.slice(2);
const PRUEBA = ARG.includes('--prueba'), VIGILAR = ARG.includes('--vigilar'), FORZAR = ARG.includes('--forzar');
const VOLCAR = ARG.includes('--volcar') ? ARG[ARG.indexOf('--volcar') + 1] : null;
const STOP = path.join(__dirname, 'mes_respaldo_yahoo.STOP');
const LOG = path.join(__dirname, 'mes_respaldo_yahoo.log');
const CANDADO = path.join(__dirname, 'mes_respaldo_yahoo.lock');
const NTFY_TOPIC = process.env.NTFY_TOPIC || 'bitacora_gcarvaja51';
const YAHOO = { MES: 'MES=F', MNQ: 'MNQ=F', SPX: '^GSPC' };
const TV_SPX = /^(TVC|SP|CBOE|SPCFD):SPX$/;   // el SPX de contado, no un CFD con base
const TV_PUERTO = +process.env.TV_CDP_PUERTO || 9223;
const RAICES = ['MES', 'MNQ'];
if (!SECRETO) { console.error('falta TT_CLIENT_SECRET en el .env'); process.exit(1); }
if (FORZAR && !PRUEBA) { console.error('--forzar solo va con --prueba: con dxLink conectado pisaría sus velas'); process.exit(1); }

try { if (fs.statSync(LOG).size > 5e6) fs.renameSync(LOG, LOG + '.1'); } catch { /* sin log todavía */ }
const ahoraNY = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/New_York' });
const hm = (t) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'America/New_York' }).slice(0, 5);
const log = (m) => { const l = `${ahoraNY()} ${m}`; console.log(l); try { fs.appendFileSync(LOG, l + '\n'); } catch { /* sin log en disco */ } };
const avisado = new Map();   // el mismo aviso, como mucho cada `ms`
function logCada(clave, m, ms = 10 * 60000) { if (Date.now() - (avisado.get(clave) || 0) < ms) return; avisado.set(clave, Date.now()); log(m); }
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const firmar = (ts, simbolo, velas) => crypto.createHmac('sha256', SECRETO)
  .update(`${ts}|${simbolo}|${velas.length}|${velas.length ? velas[velas.length - 1][0] : 0}`).digest('hex');
async function json(url, opt = {}) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${url.split('?')[0]}`);
  return r.json();
}
async function ntfy(titulo, mensaje, prioridad = 4) {
  if (PRUEBA) { log(`[prueba] ntfy (${prioridad}): ${titulo} — ${mensaje}`); return; }
  try {
    await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ topic: NTFY_TOPIC, title: titulo, message: mensaje, priority: prioridad, tags: ['bar_chart'] }) });
  } catch (e) { log('ntfy: ' + e.message); }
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

// ── TradingView por CDP: solo Runtime.evaluate de expresiones que LEEN (símbolo, resolución y velas de cada gráfico) ──
async function paginasTV() {   // null = TradingView cerrado o abierto sin el puerto
  try { const l = await json(`http://127.0.0.1:${TV_PUERTO}/json/list`); return (l || []).filter((t) => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || '')); }
  catch { return null; }
}
function conexionCDP(url) {
  let ws = null, n = 0, abierto = false; const pend = new Map();
  try { ws = new WS(url); } catch { ws = null; }
  const fin = () => { abierto = false; for (const p of pend.values()) p(null); pend.clear(); };
  if (ws) {
    ws.on('open', () => { abierto = true; });
    ws.on('message', (m) => { let j; try { j = JSON.parse(m); } catch { return; } const p = pend.get(j.id); if (p) { pend.delete(j.id); p(j.result && j.result.result ? j.result.result.value : null); } });
    ws.on('close', fin); ws.on('error', fin);
  }
  const listo = !ws ? Promise.resolve(false) : new Promise((ok) => { ws.once('open', () => ok(true)); ws.once('error', () => ok(false)); setTimeout(() => ok(abierto), 5000); });
  return {
    listo,
    vivo: () => abierto && ws && ws.readyState === 1,
    cerrar: () => { abierto = false; try { if (ws) ws.close(); } catch { /* ya cerrado */ } },
    ev: (expr, ms = 3000) => new Promise((ok) => {
      if (!(abierto && ws && ws.readyState === 1)) return ok(null);
      const id = ++n; pend.set(id, ok);
      try { ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } })); } catch { pend.delete(id); return ok(null); }
      setTimeout(() => { if (pend.has(id)) { pend.delete(id); ok(null); } }, ms);
    }),
  };
}
async function evaluarUnaVez(url, expr, ms = 5000) { const c = conexionCDP(url); const ok = await c.listo; const r = ok ? await c.ev(expr, ms) : null; c.cerrar(); return r; }
const EXPR_GRAFICOS = `(() => { try { const A = window.TradingViewApi; if (!A || !A.chartsCount) return []; const out = [];
  for (let i = 0; i < A.chartsCount(); i++) { const c = A.chart(i); out.push({ i, s: c.symbol(), r: String(c.resolution()) }); } return out; } catch (e) { return []; } })()`;
// las últimas ~450 velas del gráfico i, si sigue siendo ese símbolo a esa resolución ('cambio' si no)
const EXPR_BARRAS = (i, sim, res) => `(() => { try { const c = TradingViewApi.chart(${i}); if (c.symbol() !== ${JSON.stringify(sim)} || String(c.resolution()) !== ${JSON.stringify(res)}) return 'cambio';
  const b = c._chartWidget.model().mainSeries().bars(), fin = b.lastIndex(), v = []; if (fin == null) return [];
  for (let k = Math.max(b.firstIndex(), fin - 450); k <= fin; k++) { const x = b.valueAt(k); if (x) v.push([x[0], x[1], x[2], x[3], x[4], x[5] || 0]); } return v; } catch (e) { return null; } })()`;
// la vela en curso del gráfico i (para armar las de 1 minuto)
const EXPR_ULT = (i, sim, res) => `(() => { try { const c = TradingViewApi.chart(${i}); if (c.symbol() !== ${JSON.stringify(sim)} || String(c.resolution()) !== ${JSON.stringify(res)}) return 'cambio';
  const b = c._chartWidget.model().mainSeries().bars(), k = b.lastIndex(); if (k == null) return null; const x = b.valueAt(k);
  return x ? [x[0], x[1], x[2], x[3], x[4], x[5] || 0] : null; } catch (e) { return null; } })()`;
// velas cerradas de 1 min de un gráfico a 1 minuto → [t ms, o, h, l, c, vol]
const minutosCerrados = (v) => v.filter(([t, o, h, l, c]) => t % 60 === 0 && (t + 60) * 1000 <= Date.now() && [o, h, l, c].every((x) => x != null && x > 0))
  .map(([t, o, h, l, c, vol]) => [t * 1000, o, h, l, c, vol > 0 ? vol : 0]);

let graficosTV = [], ultimoEscaneo = 0, pedirEscaneo = true, parar = false;
async function escanearTV() {
  const pags = await paginasTV();
  if (!pags) { graficosTV = []; ultimoEscaneo = Date.now(); return false; }
  const out = [];
  for (const p of pags) { const g = await evaluarUnaVez(p.webSocketDebuggerUrl, EXPR_GRAFICOS); if (Array.isArray(g)) for (const x of g) out.push({ url: p.webSocketDebuggerUrl, id: p.id, ...x }); }
  graficosTV = out; ultimoEscaneo = Date.now();
  return true;
}

// ── velas armadas: una lectura de la vela en curso cada 0,5 s (0,1 s junto al cambio de minuto) ──
const contratoTV = { MES: null, MNQ: null };   // símbolo de TradingView del contrato que usa el servidor
const muestreo = Object.fromEntries(RAICES.map((r) => [r, { agg: crearAgregador(), con: null, fuente: null }]));
// ¿le falta a esta raíz una fuente de TradingView lista? (el gráfico a 1 minuto no necesita conexión: lo lee entero mandar())
const faltaFuente = (m) => !m.fuente || (m.fuente.r !== '1' && !(m.con && m.con.vivo()));
function actualizarMuestreo(raiz) {
  const m = muestreo[raiz], sim = contratoTV[raiz];
  const f = !sim ? null : graficosTV.filter((g) => g.s === sim && minutosRes(g.r) != null).sort((a, b) => minutosRes(a.r) - minutosRes(b.r))[0] || null;
  const igual = f && m.fuente && f.url === m.fuente.url && f.i === m.fuente.i && f.r === m.fuente.r && f.s === m.fuente.s;
  if (igual && !faltaFuente(m)) return;
  if (m.con) m.con.cerrar();
  m.con = null;
  if (!f) { if (m.fuente) log(`${raiz}: ya no hay gráfico de ${sim} en TradingView`); m.fuente = null; m.agg.reiniciar(); return; }
  if (!igual) {
    m.agg.reiniciar();
    log(f.r === '1' ? `${raiz}: TradingView tiene ${f.s} a 1 min (pestaña ${f.id.slice(0, 8)}): velas exactas, sin armar`
      : `${raiz}: armo velas de 1 min leyendo ${f.s} a ${f.r} min (pestaña ${f.id.slice(0, 8)})`);
  }
  m.fuente = f;
  if (f.r !== '1') m.con = conexionCDP(f.url);
}
async function bucleMuestreo(raiz) {
  const m = muestreo[raiz];
  while (!parar) {
    try {
    if (m.fuente && m.fuente.r !== '1' && m.con && m.con.vivo()) {
      const f = m.fuente, r = await m.con.ev(EXPR_ULT(f.i, f.s, f.r), 1500), ahora = Date.now();
      if (r === 'cambio') { log(`${raiz}: el gráfico ${f.s} a ${f.r} min cambió; busco otro`); m.con.cerrar(); m.con = null; m.fuente = null; m.agg.reiniciar(); pedirEscaneo = true; await dormir(2000); }
      // al empezar cada vela grande TradingView sigue mostrando la anterior hasta la primera operación: se sigue leyendo. Pero si la
      // última vela terminó hace más de 90 s (mercado parado: pausa de las 5 pm, fin de semana; o datos atrasados) no se arman
      // velas y se lee cada 2 s
      else if (Array.isArray(r) && ahora < r[0] * 1000 + minutosRes(f.r) * 60000 + 90000) { m.agg.muestra(ahora, r); await dormir(pausaMs()); }
      else await dormir(2000);
    } else await dormir(2000);
    } catch (e) { logCada('muestreo' + raiz, `${raiz}: error armando velas: ${e.message}`); await dormir(2000); }
  }
}

// ── ¿TradingView está abierto con el puerto? Si no, y TastyTrade está caído, abrirlo (o reiniciarlo, sin operaciones en C) ──
const ps = (cmd, ms = 60000) => new Promise((ok) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: ms, windowsHide: true }, (e, out) => ok(e ? null : String(out || ''))));
// milisegundos desde el último uso de teclado o mouse en esta sesión de Windows (null si no se pudo saber)
async function inactivoMs() {
  const r = await ps("Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class InactivoPC { [StructLayout(LayoutKind.Sequential)] struct LII { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] static extern bool GetLastInputInfo(ref LII p); public static long Ms() { LII l = new LII(); l.cbSize = (uint)Marshal.SizeOf(l); if (!GetLastInputInfo(ref l)) return -1; return (long)(uint)(Environment.TickCount - (int)l.dwTime); } }'; [InactivoPC]::Ms()");
  const n = r == null ? NaN : +String(r).trim();
  return Number.isFinite(n) && n >= 0 ? n : null;
}
async function tvCorriendo() { const r = await ps("@(Get-Process -Name TradingView -ErrorAction SilentlyContinue).Count"); return r == null ? null : +r.trim() > 0; }
const abrirTV = () => ps(`$p = Get-AppxPackage -Name '*TradingView*' | Select-Object -First 1; if ($p) { Start-Process -FilePath (Join-Path $p.InstallLocation 'TradingView.exe') -ArgumentList '--remote-debugging-port=${TV_PUERTO}' }`);
const cerrarTV = () => ps("Get-Process -Name TradingView -ErrorAction SilentlyContinue | ForEach-Object { [void]$_.CloseMainWindow() }; Start-Sleep -Seconds 8; Get-Process -Name TradingView -ErrorAction SilentlyContinue | Stop-Process -Force", 90000);
const estado = { activo: false, caidas: 0, conectadas: 0, desde: {}, enviadasTV: {}, spxCaidas: 0, spxActivo: false, hiroVisto: 0, tvAccion: 0, avisoSinTV: false };
async function asegurarTV() {
  if (Date.now() - estado.tvAccion < 30 * 60000) return;   // como mucho una acción cada 30 min
  const corriendo = await tvCorriendo();
  if (corriendo === null) return;
  if (!corriendo) {
    estado.tvAccion = Date.now();
    log(`TradingView está cerrado: lo abro con el puerto ${TV_PUERTO}`);
    if (!PRUEBA) await abrirTV();
    pedirEscaneo = true;
    await ntfy('Respaldo de velas: abrí TradingView', 'TastyTrade está caído y TradingView estaba cerrado: lo abrí para sacar de ahí el MES y el MNQ. Si vas a operar, conecta Tradovate en la pestaña del MES.', 4);
    return;
  }
  let abiertas = null;
  try { const e = await json(URL_SERVIDOR + '/api/maestro/estado'); abiertas = Array.isArray(e.abiertas) ? e.abiertas.length : null; } catch { /* sin dato: no se reinicia */ }
  // sin el puerto el vigilante del clic maestro tampoco ve TradingView: lo que se haya abierto a mano en Tradovate no está en C. Por
  // eso, además de C sin abiertas, hace falta que nadie esté usando el PC hace 10 min (reiniciar TradingView no cierra nada en
  // Tradovate: las órdenes y posiciones siguen en el bróker; solo hay que volver a conectarlo)
  const quieto = await inactivoMs();
  const motivo = abiertas ? 'C tiene operaciones abiertas' : abiertas == null ? 'no pude ver las operaciones de C'
    : quieto == null ? 'no pude saber si estás usando el PC' : quieto < 10 * 60000 ? 'estás usando el PC' : null;
  if (motivo) {
    logCada('tvSinPuerto', `TradingView está abierto sin el puerto ${TV_PUERTO} y ${motivo}: no lo reinicio; sigo con Yahoo`, 30 * 60000);
    if (!estado.avisoSinTV) {
      estado.avisoSinTV = true;
      await ntfy('Respaldo de velas: TradingView sin conexión', `TastyTrade está caído y TradingView está abierto sin el puerto ${TV_PUERTO} (${motivo}), así que no lo reinicio: el MES y el MNQ siguen saliendo de Yahoo (~10 min atrasados). Cuando no tengas nada abierto, cierra TradingView: el respaldo lo vuelve a abrir solo con la conexión.`, 4);
    }
    return;
  }
  estado.tvAccion = Date.now();
  log(`TradingView está abierto sin el puerto ${TV_PUERTO}, C no tiene operaciones abiertas y nadie usa el PC hace ${Math.round(quieto / 60000)} min: lo reinicio con el puerto`);
  if (!PRUEBA) { await cerrarTV(); await dormir(5000); await abrirTV(); }
  pedirEscaneo = true;
  await ntfy('Respaldo de velas: reinicié TradingView', `TastyTrade está caído y TradingView estaba abierto sin la conexión que usa el respaldo (C no tenía operaciones abiertas). Lo reinicié con el puerto ${TV_PUERTO}. Reconecta Tradovate en la pestaña del MES: sin eso el clic maestro no opera en REAL.`, 5);
}

const usada = {};   // raíz → última fuente anotada en el log (solo se avisa cuando cambia)
function anotarFuente(raiz, fuente) { if (usada[raiz] !== fuente) { log(`${raiz}: fuente ${fuente}`); usada[raiz] = fuente; } }
const volcado = {};
async function mandarVelas(ruta, simbolo, velas) {
  const ts = Date.now();
  return json(URL_SERVIDOR + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-mes-firma': firmar(ts, simbolo, velas) }, body: JSON.stringify({ ts, simbolo, velas }) });
}

async function mandar(raiz, u) {
  const sim = u.contrato;
  if (!sim) { logCada('sinContrato' + raiz, `${raiz}: el servidor no dio el contrato`); return; }
  if (estado.desde[raiz] == null) {
    estado.desde[raiz] = u.t || 0; estado.enviadasTV[raiz] = new Set();
    log(`${raiz}: el servidor tiene velas hasta las ${u.t ? hm(u.t) : '—'}; desde ahí mando las de TradingView (o Yahoo) → ${sim}`);
  }
  const desde = estado.desde[raiz];
  let velas = [], fuente = null;
  // a) un gráfico a 1 minuto del contrato vigente: exacto
  const g1 = graficosTV.find((g) => g.s === contratoTV[raiz] && g.r === '1');
  if (g1) {
    const b = await evaluarUnaVez(g1.url, EXPR_BARRAS(g1.i, g1.s, '1'));
    if (b === 'cambio') pedirEscaneo = true;
    else if (Array.isArray(b)) { velas = minutosCerrados(b).filter((v) => v[0] > desde); fuente = `TradingView ${g1.s} a 1 min`; }
  }
  // b) velas armadas leyendo el gráfico del contrato con la resolución más chica
  const m = muestreo[raiz];
  if (!fuente && m.fuente) { velas = m.agg.completas(desde); fuente = `velas armadas leyendo ${m.fuente.s} a ${m.fuente.r} min`; }
  // c) Yahoo solo para los minutos que falten (y nunca encima de uno que ya salió de TradingView)
  let y = [];
  try { y = await yahoo(raiz); } catch (e) { logCada('yahoo' + raiz, `${raiz}: Yahoo ${e.message}`); }
  const tiene = new Set(velas.map((v) => v[0]));
  const pisoY = fuente ? desde : Math.max(desde, u.t || 0);
  const relleno = y.filter((v) => v[0] > pisoY && !tiene.has(v[0]) && !estado.enviadasTV[raiz].has(v[0]));
  const todas = [...velas, ...relleno].sort((a, b) => a[0] - b[0]).slice(-500);
  anotarFuente(raiz, fuente ? fuente + (relleno.length ? ' (+ Yahoo en los minutos que faltan)' : '') : `Yahoo ${YAHOO[raiz]} (~10 min atrasado)`);
  if (!todas.length) { logCada('nada' + raiz, `${raiz}: todavía no hay velas nuevas`, 5 * 60000); return; }
  const ult = todas[todas.length - 1];
  if (PRUEBA) {
    log(`${raiz}: [prueba] mandaría ${todas.length} velas (${velas.length} de TradingView, ${relleno.length} de Yahoo), de las ${hm(todas[0][0])} a las ${hm(ult[0])} (última ${ult[4]})`);
    if (VOLCAR) { volcado[raiz] = { velas, relleno }; try { fs.writeFileSync(VOLCAR, JSON.stringify(volcado)); } catch { /* sin volcado */ } }
    return;
  }
  const r = await mandarVelas('/api/mes/velas', sim, todas);
  if (r.ok) for (const v of velas) estado.enviadasTV[raiz].add(v[0]);
  logCada(`envio${raiz}${r.ok}`, `${raiz}: ${r.ok ? `${todas.length} velas (nuevas ${r.nuevas}), hasta las ${r.ultima} (última ${ult[4]})` : 'rechazado: ' + r.error}`, r.ok ? 5 * 60000 : 60000);
}

// el SPX de hoy para HIRO, solo en horario de bolsa y cuando HIRO lleva 2 minutos sin conectar
async function spx() {
  const ventana = cal && cal.enVentanaET ? cal.enVentanaET(9 * 60 + 31, 16 * 60 + 20)
    : (() => { const d = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short' }); const [h, mi] = hm(Date.now()).split(':').map(Number); return !['Sat', 'Sun'].includes(d) && h * 60 + mi >= 571 && h * 60 + mi <= 980; })();
  if (!ventana) { estado.spxCaidas = 0; estado.spxActivo = false; return; }
  if (!estado.activo && !estado.spxActivo && !estado.spxCaidas && !FORZAR && Date.now() - estado.hiroVisto < 5 * 60000) return;
  estado.hiroVisto = Date.now();
  let conectado;
  try { const h = await json(URL_SERVIDOR + '/api/hiro'); conectado = !!(h.estado && h.estado.conectado); } catch (e) { logCada('hiro', 'SPX: no pude leer /api/hiro: ' + e.message); return; }
  if (FORZAR) conectado = false;
  if (conectado) { if (estado.spxActivo) log('SPX: HIRO volvió a conectar; dejo de mandar'); estado.spxCaidas = 0; estado.spxActivo = false; return; }
  if (++estado.spxCaidas >= 2 && !estado.spxActivo) { estado.spxActivo = true; log('SPX: HIRO no está conectado: mando las velas del SPX de hoy'); }
  if (!estado.spxActivo) return;
  try {
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const deHoy = (v) => new Date(v[0]).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === hoy && hm(v[0]) >= '09:30' && hm(v[0]) <= '16:15';
    const g = graficosTV.find((x) => TV_SPX.test(x.s) && x.r === '1');
    let velas = null, fuente = `Yahoo ${YAHOO.SPX}`;
    if (g) { const b = await evaluarUnaVez(g.url, EXPR_BARRAS(g.i, g.s, '1')); if (Array.isArray(b)) { velas = minutosCerrados(b); fuente = `TradingView ${g.s} a 1 min`; } }
    if (!velas) velas = await yahoo('SPX');
    anotarFuente('SPX', fuente);
    velas = velas.filter(deHoy).slice(-420);
    if (!velas.length) { logCada('spxNada', 'SPX: todavía no hay velas de hoy', 5 * 60000); return; }
    const u = velas[velas.length - 1];
    if (PRUEBA) { log(`SPX: [prueba] mandaría ${velas.length} velas, de las ${hm(velas[0][0])} a las ${hm(u[0])} (última ${u[4]})`); return; }
    const r = await mandarVelas('/api/hiro/velas', 'SPX', velas);
    logCada(`spx${r.ok}`, `SPX: ${r.ok ? (r.aviso || `${velas.length} velas (nuevas ${r.nuevas}), hasta las ${r.ultima} (última ${u[4]})`) : 'rechazado: ' + r.error}`, r.ok ? 5 * 60000 : 60000);
  } catch (e) { logCada('spxError', 'SPX: ' + e.message); }
}

async function vuelta() {
  // 1) ¿está conectado el colector? (liviano) y el contrato vigente de cada raíz
  const ult = {};
  for (const raiz of RAICES) {
    ult[raiz] = await json(URL_SERVIDOR + '/api/mes/ultimo?raiz=' + raiz);
    const s = simboloTV(ult[raiz].contrato);
    if (s && s !== contratoTV[raiz]) { if (contratoTV[raiz]) log(`${raiz}: contrato nuevo ${s}`); contratoTV[raiz] = s; pedirEscaneo = true; }
  }
  let conectado = ult.MES.conectado;
  if (conectado === undefined) { const m = await json(URL_SERVIDOR + '/api/mes'); conectado = !!(m.estado && m.estado.conectado && m.estado.autorizado); }   // servidor sin el campo
  if (FORZAR) conectado = false;
  if (conectado) { estado.conectadas++; estado.caidas = 0; } else { estado.caidas++; estado.conectadas = 0; }
  const antes = estado.activo;
  if (VIGILAR) {
    if (!estado.activo && estado.caidas >= 2) estado.activo = true;
    else if (estado.activo && estado.conectadas >= 2) estado.activo = false;
  } else {
    if (conectado) log(`el colector está conectado con TastyTrade (${estado.conectadas}/2)`);
    if (estado.conectadas >= 2) return 'fin';
    estado.activo = !conectado;
  }
  if (estado.activo && !antes) {
    log('TastyTrade caído (el colector de la Bitácora no está conectado): empiezo a mandar velas');
    estado.desde = {}; estado.avisoSinTV = false;
    if (VIGILAR) await ntfy('Respaldo de velas activo', 'TastyTrade no responde: el MES y el MNQ de la Bitácora salen de TradingView mientras tanto.', 2);
  }
  if (!estado.activo && antes) { log('TastyTrade volvió: dejo de mandar velas (dxLink repone las suyas)'); estado.desde = {}; }
  // 2) gráficos de TradingView: cada 5 min, o ya si falta una fuente o algo cambió
  const falta = RAICES.some((r) => faltaFuente(muestreo[r]));
  if (WS && (pedirEscaneo || falta || Date.now() - ultimoEscaneo > 5 * 60000)) {
    pedirEscaneo = false;
    const ok = await escanearTV();
    for (const r of RAICES) actualizarMuestreo(r);
    if (!ok) { logCada('sinTV', `TradingView no responde en el puerto ${TV_PUERTO}`, 60 * 60000); if (estado.activo) await asegurarTV(); }
  }
  // 3) mandar
  if (estado.activo) for (const raiz of RAICES) { try { await mandar(raiz, ult[raiz]); } catch (e) { logCada('mandar' + raiz, `${raiz}: ${e.message}`); } }
  await spx();
  return null;
}

// ── candado: una sola copia con --vigilar (la Tarea lo relanza cada 10 min por si se cayó) ──
function vive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function tomarCandado() {
  try {
    const c = JSON.parse(fs.readFileSync(CANDADO, 'utf8'));
    if (c.pid !== process.pid && Date.now() - fs.statSync(CANDADO).mtimeMs < 3 * 60000 && vive(c.pid)) return false;
  } catch { /* sin candado, o roto */ }
  fs.writeFileSync(CANDADO, JSON.stringify({ pid: process.pid, desde: new Date().toISOString() }));
  return true;
}
function latido() { try { const t = new Date(); fs.utimesSync(CANDADO, t, t); } catch { /* sin candado */ } }
function soltarCandado() { try { if (JSON.parse(fs.readFileSync(CANDADO, 'utf8')).pid === process.pid) fs.unlinkSync(CANDADO); } catch { /* ya no está */ } }

(async () => {
  if (VIGILAR && fs.existsSync(STOP)) return;   // detenido a propósito: la Tarea lo intenta cada 10 min y sale sin hacer nada
  const conCandado = VIGILAR && !PRUEBA;
  if (conCandado && !tomarCandado()) return;    // ya hay otra copia vigilando
  if (conCandado) { process.on('exit', soltarCandado); process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0)); }
  // siempre prendido: un error suelto no tumba el proceso (se anota y sigue)
  process.on('unhandledRejection', (e) => logCada('rechazo:' + (e && e.message), 'error sin atrapar: ' + (e && e.message ? e.message : e)));
  log(`respaldo de velas${VIGILAR ? ' (siempre prendido)' : ''} (TradingView, si no Yahoo)${PRUEBA ? ' (prueba: no manda nada)' : ''}${FORZAR ? ' (forzado: como si TastyTrade estuviera caído)' : ''} → ${URL_SERVIDOR}`);
  if (WS) for (const r of RAICES) bucleMuestreo(r);
  const inicio = Date.now(), durPrueba = (+process.env.RESPALDO_PRUEBA_MIN || 5) * 60000;
  while (!fs.existsSync(STOP)) {
    if (conCandado) latido();
    try { if (await vuelta() === 'fin') { log('TastyTrade volvió: dejo de mandar velas (dxLink repone las suyas)'); break; } }
    catch (e) { logCada('error:' + e.message, 'error: ' + e.message); }
    if (PRUEBA && !VIGILAR) break;
    if (PRUEBA && VIGILAR && Date.now() - inicio > durPrueba) break;
    await dormir(60000 - (Date.now() % 60000) + 2500);   // 2,5 s después de cada minuto: la vela del minuto que cerró ya está completa
  }
  parar = true;
  for (const m of Object.values(muestreo)) if (m.con) m.con.cerrar();
  if (fs.existsSync(STOP)) { log('detenido (mes_respaldo_yahoo.STOP)'); if (!VIGILAR) { try { fs.unlinkSync(STOP); } catch { /* ya no está */ } } }
  if (conCandado) soltarCandado();
  process.exit(0);
})();
