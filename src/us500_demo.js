'use strict';
// ── US500 futuros (señal SPX) — 5.º libro de la Demo Tasty (3-dic-2026) ─────────────────────────────────────────────────────
// Guillermo: "las entradas de SPX llevémoslas a la bitácora que se llama tradier... US500 futuros... tomamos la información de
// Discord, ejecutamos entradas y calculamos ganancias y pérdidas para consolidarlo. La diferencia es que en este caso tendríamos
// entrada en futuros, no en opciones" · "arranquemos ya con esto".
//
// Qué es: la MISMA señal 15m/2m de Discord data (public/senal_alejandro.js) ejecutada sobre el PRECIO DEL SPX, como si fuera un
// futuro de $5 por punto (lo que vale un MES). No manda órdenes a ningún bróker: es teórico (el SPX contado no se compra).
// Para qué: medir la señal sola, sin la base MES−SPX ni las reglas de MFFU. Comparado contra la prueba de fondeo (que ejecuta las
// mismas señales al precio del MES) da lo que cuesta mezclar señal del SPX con ejecución en MES (SUGERENCIAS FONDEO-MES-1).
//
// Reglas (las de A y B del 3-dic, sin MFFU):
//   · dos sub-cuentas en el mismo libro: "15m" toma las señales de 15m y "5m" las de 5m (cada una, una posición a la vez)
//   · solo de 9:30 a 4 pm (la señal y Discord solo existen ahí); todo plano a las 3:55 pm (medio día: 5 min antes del cierre)
//   · 6 contratos, stop 20 pts que sigue al mejor precio a 20 pts; la mitad (3) se cierra a +8 (15m) / +5 (5m) y el resto a
//     +12 (15m) / +10 (5m). Comisión $1,90 por contrato ida y vuelta (la del MES en MFFU)
//   · sin límite diario, sin drawdown, sin consistencia, sin ventanas de apertura: nada de MFFU
//   · capital $10.000, como los otros libros; los saldos nunca se suman entre libros
// Diseño: idéntico al de la prueba de fondeo. Cada día se RECALCULA entero desde las velas de 1 min del SPX (idempotente); los días
// terminados se guardan en DATA_DIR/us500_demo.json y el de hoy se calcula en vivo.
const fs = require('fs');
const path = require('path');
const { agruparPiernas, claveOperacion } = require('./agrupar_trades');
const { senalAlejandro, esMaduraTT } = require('../public/senal_alejandro.js');

const CONFIG = {
  capital: 10000, inicio: '2026-12-04', usdPunto: 5, comision: 1.9, contratos: 6, stopPts: 20, trailingPts: 20,
  mitadPorTT: { 5: 5, 15: 8 }, metaPorTT: { 5: 10, 15: 12 }, plano: '15:55', cierreAntesMin: 5,
  // 6-dic: un "15 +1" con la entrada de 15m todavía abierta suma 2 contratos con su propio stop 20 que sigue y take profit +6 (los
  // dos juntos, sin mitad). Solo 15m, una vez por posición. Estudio scripts/estudio_extra_reentrada.js (19 días: 5 de 5, +$280).
  extraReentrada: { TT: 15, contratos: 2, metaPts: 6, desde: '2026-12-07' },
};
const SUBCUENTAS = [{ id: '15m', TT: 15 }, { id: '5m', TT: 5 }];

const mm = (h) => +String(h).slice(0, 2) * 60 + +String(h).slice(3, 5);
const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const r2 = (x) => Math.round(x * 100) / 100;
const planoMin = (cierreMin) => (cierreMin >= 960 ? mm(CONFIG.plano) : cierreMin - CONFIG.cierreAntesMin);
// fecha + hora de Nueva York → ISO (UTC), con el horario de verano que corresponda a ese día
function isoNY(fecha, hora) {
  const [y, mo, d] = fecha.split('-').map(Number), m = mm(hora);
  let t = Date.UTC(y, mo - 1, d, Math.floor(m / 60), m % 60);
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t));
  const g = (k) => +p.find((x) => x.type === k).value;
  t -= Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - t;
  return new Date(t).toISOString();
}

// Un día de una sub-cuenta. Minutos = hora real de Nueva York (570 = 9:30). PURA.
function simularDia(TT, fecha, previas, velasDia, { completo, cierreMin }) {
  const C = CONFIG;
  const velas = velasDia.map((v) => ({ ...v, m: mm(v.hora) })).filter((v) => v.m >= 570 && v.m < cierreMin).sort((a, b) => a.m - b.m);
  const res = { fecha, TT, trades: [], saltadas: [], pnl: 0, abiertas: [] };
  if (!velas.length) return res;
  const ult = velas[velas.length - 1].m, flat = planoMin(cierreMin);
  const vel = [...previas, ...velasDia.map((v) => ({ ...v, dia: fecha, hora: String(v.hora).slice(0, 5) }))];
  const lista = senalAlejandro(vel, { dia: fecha, TT, cerrada: (x) => x.fin <= ult + (completo ? 1 : 0) })
    .filter((s) => !esMaduraTT(s, TT)).sort((a, b) => a.fin - b.fin);
  let pos = [];   // la posición de la señal y, si llegó un +1 de 15m con ella abierta, los 2 extra (6-dic)
  const dir = (p) => (p.lado === 'C' ? 1 : -1);
  const cerrar = (p, precio, m, motivo, n = p.contratos) => {
    const pts = dir(p) * (precio - p.entrada), usd = r2(pts * C.usdPunto * n - C.comision * n);
    res.trades.push({ ...p, contratos: n, salida: r2(precio), horaSalida: hm(m), motivo, pts: r2(pts), usd, ...(n < p.contratos ? { parcial: true } : {}) });
    res.pnl = r2(res.pnl + usd);
    if (n < p.contratos) p.contratos -= n; else pos = pos.filter((x) => x !== p);
  };
  // avanza lo abierto por las velas de 1 min [p.desde, hasta). Mismo orden que la prueba de fondeo: el stop vigente al
  // empezar la vela primero (conservador), después la meta, después la mitad; al final de la vela el stop sigue al mejor precio.
  const avanzar = (hasta) => {
    for (const v of velas) {
      if (!pos.length || v.m >= hasta) return;
      for (const p of [...pos]) {
        if (v.m < p.desde) continue;
        const d = dir(p);
        if (v.m >= flat) { cerrar(p, v.o, v.m, 'cierre ' + hm(flat)); continue; }
        if (d > 0 ? v.l <= p.stop : v.h >= p.stop) { cerrar(p, p.stop, v.m, p.stop === p.stop0 ? 'stop' : 'stop móvil'); continue; }
        if (d > 0 ? v.h >= p.meta : v.l <= p.meta) { cerrar(p, p.meta, v.m, 'meta +' + r2(d * (p.meta - p.entrada))); continue; }
        if (!p.parcialHecho && (d > 0 ? v.h >= p.mitad : v.l <= p.mitad)) {
          const n = p.contratos > 1 ? Math.ceil(p.contratos / 2) : 0;
          if (n >= 1) cerrar(p, p.mitad, v.m, 'mitad +' + r2(d * (p.mitad - p.entrada)), n);
          p.parcialHecho = true;
        }
        p.mejor = d > 0 ? Math.max(p.mejor, v.h) : Math.min(p.mejor, v.l);
        const nuevo = r2(p.mejor - d * C.trailingPts);
        if (d > 0 ? nuevo > p.stop : nuevo < p.stop) p.stop = nuevo;
      }
    }
  };
  for (const s of lista) {
    avanzar(s.fin);
    const key = { hora: hm(s.fin), senal: s.hm, lado: s.lado, orden: s.orden, reentrada: !!s.reentrada, tt: TT };
    if (s.fin >= flat) { res.saltadas.push({ ...key, precio: r2(s.c), motivo: 'después de las ' + hm(flat) }); continue; }
    const d = s.lado === 'C' ? 1 : -1, e = r2(s.c);
    if (pos.length) {
      // 6-dic (Guillermo: "si tenemos un 15 +1 ... vamos a meter contratos adicionales aunque ya esté abierta la señal anterior";
      // "2 contratos más pero con un take profit más corto"; "hagámoslo solo en 15 min"): igual que A en la prueba de fondeo
      const X = C.extraReentrada;
      if (TT === X.TT && fecha >= X.desde && s.orden === 2 && pos[0].lado === s.lado && !pos.some((p) => p.extra)) {
        pos.push({ ...key, entrada: e, stop: r2(e - d * C.stopPts), stop0: r2(e - d * C.stopPts), mejor: e, mitad: null, parcialHecho: true, meta: r2(e + d * X.metaPts), desde: s.fin, contratos: X.contratos, contratos0: X.contratos, extra: true });
        continue;
      }
      res.saltadas.push({ ...key, precio: r2(s.c), motivo: 'posición abierta' }); continue;
    }
    pos.push({ ...key, entrada: e, stop: r2(e - d * C.stopPts), stop0: r2(e - d * C.stopPts), mejor: e, mitad: r2(e + d * C.mitadPorTT[TT]), meta: r2(e + d * C.metaPorTT[TT]), desde: s.fin, contratos: C.contratos, contratos0: C.contratos });
  }
  avanzar(24 * 60);
  if (pos.length && completo) { const u = velas.filter((v) => v.m < flat).pop() || velas[velas.length - 1]; for (const p of [...pos]) cerrar(p, u.c, u.m, 'cierre del día'); }
  if (pos.length) { const u = velas[velas.length - 1]; res.abiertas = pos.map((p) => { const pts = dir(p) * (u.c - p.entrada); return { ...p, actual: r2(u.c), pts: r2(pts), usd: r2(pts * C.usdPunto * p.contratos) }; }); }
  return res;
}

class Us500Demo {
  // velasDe(fecha): velas de 1 min del SPX de ese día; previas(fecha): días anteriores para calentar las EMA (las mismas que usa
  // la prueba de fondeo)
  constructor({ calendario, dataDir, velasDe, previas, log = console.log }) {
    this.cal = calendario; this.velasDe = velasDe; this.previas = previas; this.log = log;
    this.file = path.join(dataDir, 'us500_demo.json');
    this.estado = this.leer(); this.vivo = null; this._ocupado = false;
  }
  leer() {
    // si CONFIG.inicio cambia, el libro arranca de cero (4-dic-2026: Guillermo reinició los $10.000 tras el −$550 del 3-dic)
    try { const e = JSON.parse(fs.readFileSync(this.file, 'utf8')); e.dias = e.dias || []; if (e.inicio === CONFIG.inicio) return e; } catch { /* primera vez */ }
    return { creado: new Date().toISOString(), inicio: CONFIG.inicio, dias: [] };
  }
  guardar() { try { fs.writeFileSync(this.file, JSON.stringify(this.estado)); } catch (e) { this.log('[us500] no se pudo guardar: ' + e.message); } }
  diasMercado(desde, hasta) {
    const out = [];
    for (let t = Date.parse(desde + 'T17:00:00Z'); t <= Date.parse(hasta + 'T17:00:00Z'); t += 86400000) { const d = new Date(t); if (this.cal.esDiaDeMercado(d)) out.push(d.toISOString().slice(0, 10)); }
    return out;
  }
  cierreDe(fecha) { return this.cal.horaCierreMin(new Date(fecha + 'T17:00:00Z')); }
  simularTodo(fecha, velas, previas, completo) {
    const cierreMin = this.cierreDe(fecha);
    return Object.fromEntries(SUBCUENTAS.map((s) => [s.id, simularDia(s.TT, fecha, previas, velas, { completo, cierreMin })]));
  }
  // un tick por minuto: cierra los días terminados y recalcula el de hoy
  async tick() {
    if (this._ocupado) return; this._ocupado = true;
    try {
      const hoy = this.cal.fechaET(), ahora = this.cal.minutosET();
      const ult = this.estado.dias.length ? this.estado.dias[this.estado.dias.length - 1].fecha : null;
      let cambio = false;
      for (const f of this.diasMercado(ult ? ult : this.estado.inicio, hoy).filter((d) => !ult || d > ult)) {
        const terminado = f < hoy || ahora >= this.cierreDe(f) + 5;
        if (!terminado) break;
        const [velas, previas] = [await this.velasDe(f), await this.previas(f)];
        if (!velas.length || !previas) break;   // sin datos todavía: se reintenta en el próximo tick
        this.estado.dias.push({ fecha: f, sub: this.simularTodo(f, velas, previas, true) });
        cambio = true;
      }
      if (cambio) this.guardar();
      this.vivo = null;
      if (this.cal.esDiaDeMercado(new Date(hoy + 'T17:00:00Z')) && hoy >= this.estado.inicio && !this.estado.dias.some((d) => d.fecha === hoy) && ahora >= 570) {
        const velas = await this.velasDe(hoy), previas = velas.length ? await this.previas(hoy) : null;
        if (velas.length && previas) this.vivo = { fecha: hoy, sub: this.simularTodo(hoy, velas, previas, false) };
      }
    } catch (e) { this.log('[us500] ' + e.message); } finally { this._ocupado = false; }
  }
  // todos los trades (cerrados y abiertos) como lista plana, el día de hoy incluido
  lista() {
    const out = [];
    for (const d of [...this.estado.dias, ...(this.vivo ? [this.vivo] : [])]) for (const s of SUBCUENTAS) {
      const r = d.sub[s.id]; if (!r) continue;
      for (const t of r.trades) out.push({ ...t, fecha: d.fecha, sub: s.id, estado: 'cerrada' });
      for (const t of r.abiertas || []) out.push({ ...t, fecha: d.fecha, sub: s.id, estado: 'abierta' });
    }
    return out;
  }
  resumen() {
    const L = this.lista(), cerr = L.filter((t) => t.estado === 'cerrada'), ab = L.filter((t) => t.estado === 'abierta');
    // una entrada = una operación aunque haya salido en dos partes (mitad y resto)
    const ops = new Map();
    for (const t of cerr) { const k = [t.fecha, t.sub, t.hora, t.lado, t.entrada, t.extra ? 'x' : ''].join('|'); ops.set(k, r2((ops.get(k) || 0) + t.usd)); }
    const realizado = r2(cerr.reduce((a, t) => a + t.usd, 0)), latente = r2(ab.reduce((a, t) => a + t.usd, 0));
    const hoy = this.cal.fechaET(), pnlHoy = r2(cerr.filter((t) => t.fecha === hoy).reduce((a, t) => a + t.usd, 0));
    const porSub = Object.fromEntries(SUBCUENTAS.map((s) => { const c = cerr.filter((t) => t.sub === s.id), o = [...ops].filter(([k]) => k.split('|')[1] === s.id); return [s.id, { realizado: r2(c.reduce((a, t) => a + t.usd, 0)), operaciones: o.length, ganadas: o.filter(([, v]) => v > 0).length }]; }));
    const ganadas = [...ops.values()].filter((v) => v > 0).length;
    return {
      ok: true, libro: 'US500 futuros', descripcion: 'Señal 15m/2m de Discord data sobre el precio del SPX, $5 por punto (como un MES), sin reglas de MFFU',
      config: CONFIG, inicio: this.estado.inicio, capital: CONFIG.capital, saldo: r2(CONFIG.capital + realizado), saldoVivo: r2(CONFIG.capital + realizado + latente),
      disponible: r2(CONFIG.capital + realizado + latente), realizado, latente, pnlHoy, operaciones: ops.size, ganadas, winRate: ops.size ? Math.round((100 * ganadas) / ops.size) : null,
      abiertas: ab, porSub, lista: L, saltadasHoy: this.vivo ? SUBCUENTAS.flatMap((s) => (this.vivo.sub[s.id]?.saltadas || []).map((x) => ({ ...x, sub: s.id }))) : [],
    };
  }
}

// Filas para las hojas de la Demo Tasty (src/informe_diario.js → armarLibros). Una fila por OPERACIÓN (8-dic, Guillermo: "un mismo
// trade en un solo resultado, aunque salgamos con la mitad y luego la otra mitad"): la mitad y el resto van juntos
// (src/agrupar_trades.js); si el resto sigue abierto, la fila queda abierta con lo cobrado de la mitad en el motivo.
function filasUs500(res) {
  const L = res?.lista || [], grupos = new Map();
  for (const t of L) { const k = t.fecha + '|' + t.sub; if (!grupos.has(k)) grupos.set(k, { fecha: t.fecha, sub: t.sub, cerr: [], ab: [] }); grupos.get(k)[t.estado === 'cerrada' ? 'cerr' : 'ab'].push(t); }
  const ops = [];
  for (const g of grupos.values()) {
    const juntas = agruparPiernas(g.cerr, g.ab);
    const conCierre = new Set(juntas.map((o) => claveOperacion(o)));
    ops.push(...juntas.map((o) => ({ ...o, fecha: g.fecha, sub: g.sub, estado: o.abierta ? 'abierta' : 'cerrada', viva: o.abierta ? g.ab.find((a) => claveOperacion(a) === claveOperacion(o)) : null })));
    ops.push(...g.ab.filter((a) => !conCierre.has(claveOperacion(a))).map((a) => ({ ...a, fecha: g.fecha, sub: g.sub, estado: 'abierta', viva: a, contratosCerrados: 0, usd: 0 })));
  }
  return ops.map((t) => {
    const v = t.viva, cerrada = t.estado === 'cerrada';
    const piernas = t.piernas && t.piernas.length > 1 ? ` (${t.piernas.map((q) => `${q.contratos} a ${q.salida}`).join(' + ')})` : '';
    return {
      grupo: t.sub, descripcion: `${t.lado === 'C' ? 'Compra' : 'Venta'} ${t.sub}${t.reentrada ? ' +' + (t.orden - 1) : ''}${t.extra ? ' (extra, TP +' + CONFIG.extraReentrada.metaPts + ')' : ''} · ${t.contratos} × $5/pt`,
      abiertaAt: isoNY(t.fecha, t.hora), cerradaAt: cerrada ? isoNY(t.fecha, t.horaSalida) : null,
      entrada: t.entrada, salida: cerrada ? t.salida : null, comisiones: cerrada ? r2(CONFIG.comision * t.contratos) : null,
      neto: cerrada ? t.usd : null, latente: cerrada ? null : r2((v ? v.usd : 0) + (t.contratosCerrados ? t.usd : 0)),
      estado: cerrada ? 'cerrado' : 'abierto',
      motivo: cerrada ? t.motivo + piernas : `${t.contratosCerrados ? `mitad cobrada ${t.usd >= 0 ? '+' : '-'}$${Math.abs(t.usd)} (${t.contratosCerrados}) · ` : ''}stop ${v.stop} · ${v.extra ? 'take profit ' + v.meta : v.parcialHecho ? 'resto a ' + v.meta : 'mitad a ' + v.mitad}`,
      nota: `señal SPX ${t.senal}`, extra: null,
    };
  });
}

module.exports = { Us500Demo, simularDia, filasUs500, isoNY, CONFIG, SUBCUENTAS };
