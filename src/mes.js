'use strict';
// ── MES minuto a minuto (2026-12-01) ─────────────────────────────────────────────────────────────────────────────────────────────
// Guillermo: "no quiero tomar decisiones en el gráfico y que cuando lo pasemos a la prueba de fondeo real me aparezcan resultados
// raros". La prueba de fondeo opera MES en MyFundedFutures, así que el gráfico y la simulación usan el precio del MES (el contrato
// que se opera), no el del SPX. Medido del 21-oct al 1-dic: los dos se mueven casi igual (mediana 0,48 pts de diferencia en 15 min)
// pero el MES va por encima (base de 41 pts en octubre, 10 el 1-dic) y salta al cambiar de contrato.
//
// Conexión de DATOS de TastyTrade (dxLink, solo lectura, la misma de src/hiro.js). Velas de 1 min del contrato vigente, de día y
// de noche, guardadas en DATA_DIR/mes/<CONTRATO>.json (dxLink solo guarda ~6 días de 1 min: lo que no se guarda se pierde).
//
// Día de sesión = el de MFFU: de las 6 pm ET del día anterior a las 5 pm (MFFU corta a las 4:10). "Minuto de sesión" (ms) =
// minutos desde las 6 pm de la víspera: 0 = 18:00, 930 = 9:30, 1320 = 16:00, 1330 = 16:10.
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const cal = require('./calendario_nyse');

const MESES = [[3, 'H'], [6, 'M'], [9, 'U'], [12, 'Z']];
const CAMPOS = ['eventType', 'eventSymbol', 'time', 'open', 'high', 'low', 'close', 'volume'];   // 1-dic: + volumen (VWAP y perfil)
const num = (x) => { const n = +x; return Number.isFinite(n) && n > 0 ? n : null; };
const sumarDias = (f, n) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const hm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

// tercer viernes del mes (vencimiento de los índices de CME)
function tercerViernes(anio, mes) {
  const d = new Date(Date.UTC(anio, mes - 1, 1, 12));
  const primero = (5 - d.getUTCDay() + 7) % 7;   // días hasta el primer viernes
  return new Date(Date.UTC(anio, mes - 1, 1 + primero + 14, 12)).toISOString().slice(0, 10);
}
// Contrato que se opera un día de sesión: el trimestral más cercano cuyo cambio (roll de CME = jueves, 8 días antes del
// vencimiento) todavía no llegó. Dic-2026 vence el 18-dic; desde el 10-dic se opera marzo (MESH2027).
// 26-dic: `raiz` = MES (por defecto) o MNQ (Micro Nasdaq, la cuenta D1 MNQ de la prueba de fondeo): mismo calendario de CME.
function contratoDe(dia, raiz = 'MES') {
  const anio = +dia.slice(0, 4);
  for (let a = anio; a <= anio + 1; a++) for (const [mes, letra] of MESES) {
    const vto = tercerViernes(a, mes), roll = sumarDias(vto, -8);
    if (dia < roll) return { simbolo: `/${raiz}${letra}${String(a).slice(2)}:XCME`, nombre: `${raiz}${letra}${a}`, vencimiento: vto, roll };
  }
  return null;
}
// 26-dic (Guillermo: "programa solo la D1 en MNQ en cuenta demo"): raíces que sigue el colector. El MES va primero (es el que leen
// todas las pantallas por defecto); el MNQ solo lo usa la cuenta D1 MNQ. Las dos van por la misma conexión de dxLink.
const RAICES = ['MES', 'MNQ'];
// 27-dic (Guillermo: "si"): la clave de cotizaciones de TastyTrade (dxLink) dura 24 h; la anterior se usa hasta 23 h (una de margen).
const VIDA_CLAVE_MS = 23 * 3600000;

// ¿A qué día de sesión y minuto de sesión pertenece un instante? (null si cae fuera de una sesión de MFFU)
function sesionDe(t) {
  const d = new Date(t), fecha = cal.fechaET(d), m = cal.minutosET(d);
  if (m >= 1080) return { dia: cal.siguienteDiaDeMercado(fecha), ms: m - 1080 };   // la noche es del día de mercado siguiente (domingo 6 pm → lunes)
  if (!cal.esDiaDeMercado(fecha)) return null;
  const ms = m + 360;
  return ms < 1380 ? { dia: fecha, ms } : null;
}
// minuto real (0..1439, hora de NY) ↔ minuto de sesión
const msDeReal = (m) => (m >= 1080 ? m - 1080 : m + 360);
const realDeMs = (ms) => (ms + 1080) % 1440;

class Mes {
  constructor({ tt, dataDir, log = console.log, raices = RAICES }) {
    this.tt = tt; this.log = log; this.dir = path.join(dataDir, 'mes'); this.raices = raices;   // 26-dic: también el MNQ (DATA_DIR/mes/MNQ….json)
    this.velas = new Map();   // simbolo -> Map(t -> [t, o, h, l, c])
    this.ws = null; this.vivo = false; this.subs = [];
    this.ses = new Map();   // caché t -> {dia, ms}
    this.diag = { intentos: 0, ultimoError: null, ultimoCierre: null, autorizado: false, conectadoEn: null, respaldo: null };   // 1-dic: para ver desde /api/mes por qué no conecta
    this.clave = null; this._usarClave = false; this._tRenovar = null; this._renovando = false;   // 27-dic: última clave de dxLink {token, url, en} (nunca sale en /api/mes)
  }
  archivo(sim) { return path.join(this.dir, sim.replace(/[/:]/g, '').replace('XCME', '') + '.json'); }
  mapa(sim) {
    if (!this.velas.has(sim)) {
      const m = new Map();
      try { for (const v of JSON.parse(fs.readFileSync(this.archivo(sim), 'utf8'))) m.set(v[0], v); } catch { /* primera vez */ }
      // 27-dic: toda vela va en minuto exacto (dxLink siempre). El respaldo de Yahoo mandó el minuto a medio formar con la hora del
      // último trade (58 por serie entre 19:58 y 20:50): se descartan al leer el archivo y se guarda limpio.
      for (const t of [...m.keys()]) if (t % 60000) { m.delete(t); m._cambio = true; }
      this.velas.set(sim, m);
    }
    return this.velas.get(sim);
  }
  guardar() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const [sim, m] of this.velas) if (m._cambio) { fs.writeFileSync(this.archivo(sim), JSON.stringify([...m.values()].sort((a, b) => a[0] - b[0]))); m._cambio = false; }
    } catch (e) { this.log('[mes] no se pudo guardar: ' + e.message); }
  }
  // contratos a seguir: el vigente y, en los 10 días previos al cambio, también el siguiente (para que tenga historia)
  contratosVivos() {
    const hoy = cal.fechaET(), out = [];
    for (const raiz of this.raices) {
      const c = contratoDe(hoy, raiz); out.push(c.simbolo);
      const sig = contratoDe(c.roll, raiz);
      if (sig && sumarDias(hoy, 10) >= c.roll) out.push(sig.simbolo);
    }
    return out;
  }
  start() {
    this.vivo = true;
    this.conectar();
    setInterval(() => this.guardar(), 60000);
    setInterval(() => { if (this.contratosVivos().join() !== this.subs.join()) { this.log('[mes] cambio de contrato: reconecto'); try { this.ws && this.ws.close(); } catch {} } }, 600000);
    setInterval(() => this.renovar(), 12 * 3600000);   // clave de cotizaciones nueva dos veces al día (27-dic: se pide ANTES de cortar)
  }
  // ── Clave de dxLink (27-dic) ─────────────────────────────────────────────────────────────────────────────────────────────────────
  // El 27-dic a las 18:48 ET la renovación de cada 12 h cortó una conexión que andaba bien, con TastyTrade caído (503 en toda su API):
  // el colector cerraba primero y pedía la clave después, así que quedó ciego (Discord data y los bots sin precio) hasta que TastyTrade
  // volvió. Ahora la clave nueva se pide ANTES de cortar; si TastyTrade no responde, se sigue con la conexión que hay y se reintenta cada
  // 5 min. Si la conexión se cae sola con TastyTrade caído, se reconecta con la última clave mientras no tenga 23 h (dura 24).
  async pedirClave() {
    const q = (await this.tt._req('/api-quote-tokens')).data;
    if (!q || !q.token || !q['dxlink-url']) throw new Error('respuesta sin clave de dxLink');
    this.clave = { token: q.token, url: q['dxlink-url'], en: Date.now() };
    this.diag.renovacionPendiente = null; this.diag.claveAnterior = null;
    return this.clave;
  }
  claveVigente() { return this.clave && Date.now() - this.clave.en < VIDA_CLAVE_MS ? this.clave : null; }
  // la clave con que conectar: la recién renovada, una nueva, o (TastyTrade caído) la anterior todavía vigente; si no hay ninguna, lanza
  async claveParaConectar() {
    if (this._usarClave && this.claveVigente()) { this._usarClave = false; return { q: this.clave, origen: 'renovada' }; }
    this._usarClave = false;
    try { return { q: await this.pedirClave(), origen: 'nueva' }; }
    catch (e) { const q = this.claveVigente(); if (!q) throw e; return { q, origen: 'anterior', error: e.message }; }
  }
  reintentarRenovar() { clearTimeout(this._tRenovar); this._tRenovar = setTimeout(() => this.renovar(), 5 * 60000); if (this._tRenovar.unref) this._tRenovar.unref(); }
  async renovar() {
    if (!this.vivo || this._renovando) return;
    this._renovando = true; clearTimeout(this._tRenovar); this._tRenovar = null;
    try {
      await this.pedirClave();
      this._usarClave = true;   // conectar() la usa sin pedir otra
      if (this.ws) { this.log('[mes] clave nueva: reconecto con ella'); try { this.ws.close(); } catch {} }
    } catch (e) {
      this.diag.ultimoError = 'renovar: ' + e.message + ' · ' + new Date().toISOString();
      this.diag.renovacionPendiente = this.diag.renovacionPendiente || new Date().toISOString();
      this.log('[mes] sin clave nueva (' + e.message + '): sigo con la conexión que hay y reintento en 5 min');
      this.reintentarRenovar();
    } finally { this._renovando = false; }
  }
  async conectar() {
    if (!this.vivo) return;
    this.diag.intentos++; this.diag.autorizado = false;
    let q;
    try {
      const r = await this.claveParaConectar(); q = r.q;
      if (r.origen === 'anterior') {
        this.diag.ultimoError = 'token: ' + r.error + ' · ' + new Date().toISOString();
        this.diag.claveAnterior = new Date().toISOString();
        this.log(`[mes] sin token nuevo (${r.error}): reconecto con la clave anterior, de hace ${Math.round((Date.now() - q.en) / 60000)} min`);
        if (!this._tRenovar) this.reintentarRenovar();   // apenas TastyTrade vuelva, pasa a una clave nueva
      }
    } catch (e) { this.diag.ultimoError = 'token: ' + e.message + ' · ' + new Date().toISOString(); this.log('[mes] sin token: ' + e.message); setTimeout(() => this.conectar(), 30000); return; }
    const subs = this.contratosVivos(); this.subs = subs;
    const ws = new WebSocket(q.url); this.ws = ws;
    const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    let ka = null, auths = 0;
    ws.on('open', () => { send({ type: 'SETUP', channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60, version: '0.1-bitacora-mes' }); ka = setInterval(() => send({ type: 'KEEPALIVE', channel: 0 }), 30000); });
    ws.on('message', (raw) => {
      try {
        const d = JSON.parse(raw.toString());
        if (d.type === 'AUTH_STATE' && d.state === 'UNAUTHORIZED') {
          // 27-dic: una clave rechazada (p. ej. la anterior ya vencida) se descarta y se reconecta, en vez de mandarla sin fin
          if (++auths > 3) { if (this.clave && this.clave.token === q.token) this.clave = null; this.diag.ultimoError = 'dxLink: clave rechazada · ' + new Date().toISOString(); this.log('[mes] dxLink rechazó la clave: la descarto y reconecto'); try { ws.close(); } catch {} }
          else send({ type: 'AUTH', channel: 0, token: q.token });
        }
        else if (d.type === 'AUTH_STATE' && d.state === 'AUTHORIZED') { this.diag.autorizado = true; this.diag.conectadoEn = new Date().toISOString(); send({ type: 'CHANNEL_REQUEST', channel: 9, service: 'FEED', parameters: { contract: 'AUTO' } }); }
        else if (d.type === 'ERROR') { this.diag.ultimoError = 'dxLink: ' + (d.error || '') + ' ' + (d.message || '') + ' · ' + new Date().toISOString(); this.log('[mes] ' + this.diag.ultimoError); }
        else if (d.type === 'CHANNEL_OPENED') {
          send({ type: 'FEED_SETUP', channel: 9, acceptAggregationPeriod: 1, acceptDataFormat: 'COMPACT', acceptEventFields: { Candle: CAMPOS } });
          send({ type: 'FEED_SUBSCRIPTION', channel: 9, reset: true, add: subs.map((s) => {
            const m = this.mapa(s), ult = m.size ? Math.max(...m.keys()) : 0;
            return { type: 'Candle', symbol: s + '{=1m}', fromTime: ult ? Math.max(Date.now() - 2 * 86400000, Math.min(ult - 3600000, Date.now() - 2 * 86400000)) : Date.now() - 7 * 86400000 };   // al reconectar se piden 2 días: completa huecos y el volumen
          }) });
        } else if (d.type === 'FEED_DATA') {
          for (let i = 0; i < d.data.length; i += 2) {
            if (d.data[i] !== 'Candle') continue;
            const v = d.data[i + 1], n = CAMPOS.length;
            for (let j = 0; j + n <= v.length; j += n) {
              const sim = String(v[j + 1]).replace(/\{.*\}$/, ''), t = +v[j + 2], o = num(v[j + 3]), c = num(v[j + 6]);
              if (!t || !o || !c) continue;
              const h = num(v[j + 4]) ?? Math.max(o, c), l = num(v[j + 5]) ?? Math.min(o, c);
              const vol = Number(v[j + 7]); const m = this.mapa(sim); m.set(t, [t, o, h, l, c, Number.isFinite(vol) && vol > 0 ? vol : 0]); m._cambio = true;
              // 26-dic: `ultimaVela` sigue siendo la del MES; cada raíz lleva la suya en `ultimaPor` (para ver si llega el MNQ)
              if (sim.startsWith('/MES')) this.ultimaVela = Date.now();
              (this.ultimaPor = this.ultimaPor || {})[sim.slice(1, 4)] = Date.now();
            }
          }
        }
      } catch (e) { this.log('[mes] ' + e.message); }
    });
    const cerrar = (code, reason) => { clearInterval(ka); this.diag.ultimoCierre = `${code || ''} ${reason ? String(reason).slice(0, 120) : ''} · ${new Date().toISOString()}`; if (this.ws === ws) { this.ws = null; setTimeout(() => this.conectar(), 15000); } };
    ws.on('close', cerrar);
    ws.on('error', (e) => { this.diag.ultimoError = 'ws: ' + (e && e.message) + ' · ' + new Date().toISOString(); try { ws.close(); } catch {} });
  }
  // 1-dic: velas que llegan del respaldo del PC (scripts/mes_respaldo.js) cuando dxLink no acepta la conexión desde Railway.
  // Se juntan con las propias; se descarta lo que no parezca una vela del MES (precio a más de 5 % de la última guardada).
  ingerir(sim, velas) {
    if (!/^\/(MES|MNQ)[HMUZ]\d{2}:XCME$/.test(sim) || !Array.isArray(velas)) return { ok: false, error: 'datos inválidos' };
    const m = this.mapa(sim), ultT = m.size ? Math.max(...m.keys()) : 0, ref = ultT ? m.get(ultT)[4] : null;
    let nuevas = 0;
    for (const v of velas.slice(-400)) {
      if (!Array.isArray(v) || v.length < 5) continue;
      const [t, o, h, l, c, vol = 0] = v.map(Number);
      if (!(t > 1.7e12) || t > Date.now() + 120000 || ![o, h, l, c].every((x) => x > 0) || h < l) continue;
      if (t % 60000) continue;   // 27-dic: solo minutos en punto (ver mapa)
      if (ref && Math.abs(c / ref - 1) > 0.05) continue;
      if (!m.has(t)) nuevas++;
      m.set(t, [t, o, h, l, c, vol > 0 ? vol : 0]); m._cambio = true;
    }
    if (nuevas || velas.length) { this.ultimaVela = Date.now(); this.diag.respaldo = { ultimo: new Date().toISOString(), nuevas, recibidas: velas.length }; }
    const u = m.size ? Math.max(...m.keys()) : null;
    return { ok: true, nuevas, ultima: u ? new Date(u).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour12: false }).slice(0, 5) : null };
  }
  // velas de 1 min de un día de sesión (contrato de ese día), con su minuto de sesión y la hora real de NY
  sesion(dia, sim = contratoDe(dia).simbolo) {
    const out = [], t0 = Date.parse(dia + 'T00:00:00Z') - 3 * 3600000, t1 = Date.parse(dia + 'T23:00:00Z');   // 6 pm ET de la víspera → 5 pm ET
    for (const [t, o, h, l, c, vol = 0] of this.mapa(sim).values()) {
      if (t < t0 || t > t1) continue;
      let s = this.ses.get(t); if (s === undefined) { s = sesionDe(t); this.ses.set(t, s); }
      if (s && s.dia === dia) out.push({ t, dia, ms: s.ms, hora: hm(realDeMs(s.ms)), o, h, l, c, vol });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  // días de sesión anteriores (mismo contrato) para calentar las EMA
  previas(dia, n = 3, raiz = 'MES') {
    const sim = contratoDe(dia, raiz).simbolo, out = [];
    let d = dia;
    for (let i = 0; i < n + 4 && out.length < n; i++) {
      d = sumarDias(d, -1);
      if (!cal.esDiaDeMercado(d)) continue;
      const s = this.sesion(d, sim); if (s.length) out.unshift(s);
    }
    return out.flat();
  }
  ultima(sim = contratoDe(cal.fechaET()).simbolo) {
    const m = this.mapa(sim); if (!m.size) return null;
    const t = Math.max(...m.keys()), [, o, h, l, c] = m.get(t);
    return { t, o, h, l, c, simbolo: sim };
  }
  // 1-dic (Guillermo: "pon las temporalidades completas desde 1 m hasta 1 mes"): velas de 30m / 1h / 4h del contrato vigente y
  // diarias / semanales / mensuales del MES continuo (el contrato trimestral solo existe unos meses). Pedido puntual a dxLink
  // (máx. 8.000 velas por pedido) con caché: 1 min para las intradía, 15 min para las largas.
  async historia(tf, raiz = 'MES') {   // 27-dic: raiz 'MNQ' para la vista MNQ 24h de Discord data
    const P = { '30m': ['30m', 90], '1h': ['h', 200], '4h': ['4h', 400], '1D': ['d', 365 * 4], '1W': ['w', 365 * 12], '1M': ['mo', 365 * 12] }[tf];
    if (!P) throw new Error('temporalidad no válida');
    const continuo = ['1D', '1W', '1M'].includes(tf), sim = continuo ? `/${raiz}:XCME` : contratoDe(cal.fechaET(), raiz).simbolo;
    return this.velasPeriodo(sim, P[0], P[1], continuo ? 900000 : 60000);
  }
  // velas de un período de dxLink ('2m', '15m', 'h', '2h', '4h', 'd', 'w', 'mo'...) desde hace 'dias' días; caché de 'ttl' ms
  async velasPeriodo(sim, periodo, dias, ttl = 60000) {
    this._hist = this._hist || new Map();
    const P = [periodo, dias], continuo = /^\/(MES|MNQ):XCME$/.test(sim);
    const k = sim + '|' + periodo + '|' + dias, c = this._hist.get(k);
    if (c && Date.now() - c.t < ttl) return c.r;
    let q; try { q = await this.pedirClave(); } catch (e) { q = this.claveVigente(); if (!q) throw e; }   // 27-dic: con TastyTrade caído, la última clave vigente
    const velas = new Map();
    await new Promise((ok) => {
      const ws = new WebSocket(q.url); const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
      let quieto = null; const fin = () => { clearTimeout(quieto); clearTimeout(tope); try { ws.close(); } catch {} ok(); };
      const tope = setTimeout(fin, 20000);
      ws.on('open', () => send({ type: 'SETUP', channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60, version: '0.1-bitacora-mes-hist' }));
      ws.on('message', (raw) => {
        try {
          const d = JSON.parse(raw.toString());
          if (d.type === 'AUTH_STATE' && d.state === 'UNAUTHORIZED') send({ type: 'AUTH', channel: 0, token: q.token });
          else if (d.type === 'AUTH_STATE' && d.state === 'AUTHORIZED') send({ type: 'CHANNEL_REQUEST', channel: 11, service: 'FEED', parameters: { contract: 'AUTO' } });
          else if (d.type === 'CHANNEL_OPENED') {
            send({ type: 'FEED_SETUP', channel: 11, acceptAggregationPeriod: 1, acceptDataFormat: 'COMPACT', acceptEventFields: { Candle: CAMPOS } });
            send({ type: 'FEED_SUBSCRIPTION', channel: 11, reset: true, add: [{ type: 'Candle', symbol: `${sim}{=${P[0]}}`, fromTime: Date.now() - P[1] * 86400000 }] });
          } else if (d.type === 'FEED_DATA') {
            for (let i = 0; i < d.data.length; i += 2) {
              if (d.data[i] !== 'Candle') continue;
              const v = d.data[i + 1], n = CAMPOS.length;
              for (let j = 0; j + n <= v.length; j += n) {
                const t = +v[j + 2], o = num(v[j + 3]), cc = num(v[j + 6]); if (!t || !o || !cc) continue;
                velas.set(t, [t, o, num(v[j + 4]) ?? Math.max(o, cc), num(v[j + 5]) ?? Math.min(o, cc), cc]);
              }
            }
            clearTimeout(quieto); quieto = setTimeout(fin, 3000);
          }
        } catch { /* un mensaje raro no corta el pedido */ }
      });
      ws.on('error', fin); ws.on('close', fin);
    });
    const r = { simbolo: sim, continuo, velas: [...velas.values()].sort((a, b) => a[0] - b[0]) };
    if (r.velas.length) this._hist.set(k, { t: Date.now(), r });
    return r;
  }
  estado() { return { conectado: !!(this.ws && this.ws.readyState === 1), vivo: this.vivo, contratos: this.subs, ultimaVela: this.ultimaVela ? new Date(this.ultimaVela).toISOString() : null,
    claveDe: this.clave ? new Date(this.clave.en).toISOString() : null,
    ultimaPorRaiz: Object.fromEntries(Object.entries(this.ultimaPor || {}).map(([k, t]) => [k, new Date(t).toISOString()])), ...this.diag }; }
}

module.exports = { Mes, contratoDe, sesionDe, msDeReal, realDeMs, tercerViernes, RAICES };
