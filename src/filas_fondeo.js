'use strict';
// 8-dic-2026 (Guillermo: "quiero que toda la información de futuros viaje por todas las hojas de trabajo de la bitácora,
// que pueda ver arriba en cada hoja cualquiera de las 4 estrategias para analizarlas en conjunto o separadas"):
// la prueba de fondeo (cuentas A, B, C y D, MES) convertida en las filas de los libros de la Demo Tasty
// (src/informe_diario.js armarLibros) → Calendario, Posiciones, Historial, Reportes, Curvas y Hoy de /tradier.html.
// PURO: lee lo que ya entrega FondeoDemo.info(); no cambia la simulación ni el saldo de ninguna cuenta.
//
// El día de cada fila es el DÍA DE SESIÓN de MFFU (6 pm de la víspera → 5 pm), no la fecha del reloj: una operación de
// las 8 pm del lunes cuenta para el martes, igual que en /fondeo.html.

const { agruparPiernas, claveOperacion } = require('./agrupar_trades');

const r2 = (x) => Math.round(x * 100) / 100;
const CORTO = { A: 'A · PB-15', B: 'B · PB-15+5', C: 'C · PB-Manual', D: 'D1 · CIAR-5', D2: 'D2 · CIAR-2', D4: 'D4 · CIAR-2 Filtro', D1MNQ: 'D1 MNQ · CIAR-5' };   // 10-dic: D se llama D1 en pantalla · 26-dic: D1 MNQ
const grupoDe = (c) => CORTO[c.id] || `${c.id} · ${c.nombre || ''}`.trim();

const mm = (h) => { const [a, b] = String(h || '0:0').split(':').map(Number); return a * 60 + (b || 0); };
function diaAnterior(fecha) { const t = new Date(fecha + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); }
// hora ET de la sesión `fecha` → ISO. Desde las 18:00 la hora es del día anterior del reloj.
function isoSesion(fecha, hora) {
  if (!fecha || !hora) return null;
  const f = mm(hora) >= 18 * 60 ? diaAnterior(fecha) : fecha;
  const [y, mo, d] = f.split('-').map(Number), m = mm(hora);
  let t = Date.UTC(y, mo - 1, d, Math.floor(m / 60), m % 60);
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t));
  const g = (k) => +p.find((x) => x.type === k).value;
  t -= Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - t;
  return new Date(t).toISOString();
}

// 26-dic: `instr` = MES o MNQ (la cuenta D1 MNQ)
function descripcion(o, n, instr = 'MES') {
  const tt = o.manual || o.tt === 0 ? 'manual' : o.tt ? `${o.tt}m` : '';
  return `${o.lado === 'C' ? 'Compra' : 'Venta'} ${tt}${o.reentrada ? ' +' + ((o.orden || 1) - 1) : ''}${o.extra ? ' (extra)' : ''} · ${n} ${instr}`.replace(/\s+/g, ' ');
}

// 8-dic (Guillermo: "en el historial pones el resultado del trade, no las particiones de 50% y 50%"): solo cómo terminó
// la operación (el cierre de la última parte); el resultado, la salida promedio y los contratos ya son de la operación entera.
const motivoFinal = (o) => (o.piernas && o.piernas.length ? o.piernas[o.piernas.length - 1].motivo : o.motivo) || '';

// 8-dic: datos de futuros para Reportes: contratos, puntos por contrato, riesgo inicial (distancia al stop de entrada; 20 si no se
// sabe) y el resultado en R (neto ÷ lo que se arriesgaba). MFE/MAE si la simulación los guardó.
// 26-dic: `k` = escala de los puntos del instrumento contra el MES (D1 MNQ: stop 100 = 20 × 5, a $2 por punto)
function futuro(o, usdPunto, k = 1) {
  const n = o.contratos || 0, dist = Math.abs((o.entrada || 0) - (o.stop0 ?? o.stop ?? 0));
  const riesgoPts = dist >= 5 * k && dist <= 60 * k ? dist : 20 * k;
  return { contratos: n, pts: o.pts ?? null, riesgoPts, r: n && o.usd != null ? Math.round(100 * o.usd / (riesgoPts * usdPunto * n)) / 100 : null,
    mfe: o.mfe ?? null, mae: o.mae ?? null, ...(k !== 1 ? { k } : {}) };   // k: Reportes pasa a puntos del MES al juntar cuentas
}

// 26-dic: cada cuenta trae su instrumento, su $ por punto, su comisión y su stop (FondeoDemo.info → resumen)
const escala = (c) => (c.stopPts && c.instr && c.instr !== 'MES' ? c.stopPts / 20 : 1);
function filaCerrada(c, fecha, o, comision) {
  comision = c.comision ?? comision;
  return {
    grupo: grupoDe(c), dia: fecha, diaApertura: fecha, descripcion: descripcion(o, o.contratos, c.instr),
    abiertaAt: isoSesion(fecha, o.hora), cerradaAt: isoSesion(fecha, o.horaSalida),
    entrada: o.entrada, salida: o.salida, comisiones: r2(comision * (o.contratosCerrados || o.contratos || 0)),
    neto: o.usd, latente: null, estado: 'cerrado', motivo: motivoFinal(o),
    nota: o.senal ? `señal ${o.senal}` : null, extra: null, futuro: futuro(o, c.usdPunto || 5, escala(c)),
  };
}

function filaAbierta(c, fecha, o, viva) {
  const parcial = o.contratosCerrados ? o.usd : 0;
  return {
    grupo: grupoDe(c), cuenta: c.id, dia: null, diaApertura: fecha, descripcion: descripcion(o, viva ? viva.contratos : o.contratos, c.instr),
    abiertaAt: isoSesion(fecha, o.hora), cerradaAt: null,
    entrada: o.entrada, salida: null, comisiones: null, neto: null,
    latente: r2((viva ? viva.usd || 0 : 0) + parcial), estado: 'abierto',
    motivo: `${o.contratosCerrados ? `mitad cobrada ${parcial >= 0 ? '+' : '-'}$${Math.abs(parcial)} (${o.contratosCerrados}) · ` : ''}stop ${viva ? viva.stop : '—'}${viva && viva.meta != null ? ' · take profit ' + viva.meta : ''}`,
    nota: o.senal ? `señal ${o.senal}` : null, extra: null,
  };
}

// 21-dic (Guillermo: "en todas las hojas de la prueba de fondeo, debemos poner como variable la cuenta de fondeo real"):
// las operaciones de la cuenta REAL de MFFU en Tradovate (src/mffu_real.js, cargadas con los CSV) como un grupo más,
// «R · MFFU real». NO entran al capital ni al saldo del libro, y en pantalla tampoco a «Todos» ni al Acumulado (ver GRUPO_REAL
// en tradier.html): es dinero real y no se mezcla con las simulaciones. Se ve con su propio botón.
const GRUPO_REAL = 'R · MFFU real';
function filasMffuReal(real) {
  const { diaSesion } = require('./mffu_real');
  return ((real && real.trades) || []).map((t) => {
    const ent = (t.horaEntrada || '').slice(0, 5), sal = (t.horaSalida || '').slice(0, 5), n = t.contratos || 0;
    return {
      grupo: GRUPO_REAL, dia: t.dia, diaApertura: diaSesion(t.fechaEntrada, t.horaEntrada) || t.dia,
      descripcion: `${t.lado === 'C' ? 'Compra' : 'Venta'} · ${n} ${t.simbolo || 'MES'} (Tradovate)`,
      abiertaAt: isoSesion(diaSesion(t.fechaEntrada, t.horaEntrada), ent), cerradaAt: isoSesion(t.dia, sal),
      entrada: t.entrada, salida: t.salida, comisiones: r2(-(t.comision || 0)), neto: t.neto, latente: null, estado: 'cerrado',
      motivo: `cuenta real MFFU${t.comisionEstimada ? ' · comisión estimada ≈' : ''}`, nota: null, extra: null,
      futuro: { contratos: n, pts: t.puntos ?? null, riesgoPts: 20, r: n ? Math.round(100 * t.neto / (20 * 5 * n)) / 100 : null, mfe: null, mae: null },
    };
  });
}

// info = FondeoDemo.info(). Devuelve { capital, saldo, filas } con las cuatro cuentas juntas (grupo = cuenta).
// real (opcional) = mffu_real.resumen(): sus filas se agregan al final, fuera del capital y del saldo.
function filasFondeo(info, real) {
  const C = (info && info.config) || {};
  // 16-dic (Guillermo: "en cuenta de fondeo hablar de 50.000 no es tan cierto... es como si tuviéramos una cuenta con 2000"):
  // el capital de cada cuenta es lo que de verdad se arriesga, el drawdown de MFFU ($2.000), y la rentabilidad se mide sobre eso
  const inicial = C.drawdown || 2000, comision = C.comision ?? 1.9;
  const cuentas = (info && info.cuentas) || [];
  const filas = [];
  for (const c of cuentas) {
    for (const d of c.dias || []) for (const o of d.operaciones || agruparPiernas(d.trades)) filas.push(filaCerrada(c, d.fecha, o, comision));
    const h = c.hoy;
    if (!h) continue;
    const abiertas = h.abiertas || (h.abierta ? [h.abierta] : []);
    const vivas = new Map(abiertas.map((a) => [claveOperacion(a), a]));
    const ops = h.operaciones || agruparPiernas(h.trades, abiertas);
    const conPierna = new Set(ops.map((o) => claveOperacion(o)));
    for (const o of ops) filas.push(o.abierta ? filaAbierta(c, h.fecha, o, vivas.get(claveOperacion(o))) : filaCerrada(c, h.fecha, o, comision));
    for (const a of abiertas) if (!conPierna.has(claveOperacion(a))) filas.push(filaAbierta(c, h.fecha, { ...a, contratosCerrados: 0, usd: 0 }, a));
  }
  // 27-dic: una operación abierta con un cierre manual pedido después de su entrada (en la última media hora, info.cierres) dice
  // «Cerrando…» en la hoja Posiciones; `cerrando` = la hora de la vela con la que se cierra
  const cierres = (info && info.cierres) || [];
  for (const f of filas) {
    if (f.estado !== 'abierto' || !f.cuenta) continue;
    const ci = cierres.filter((x) => x.cuenta === f.cuenta && Date.parse(x.cuando) >= Date.parse(f.abiertaAt)).pop();
    if (ci) f.cerrando = ci.hora;
  }
  const capital = inicial * cuentas.length;
  const realizado = filas.reduce((x, f) => x + (f.estado === 'cerrado' ? f.neto || 0 : 0), 0);
  if (real) filas.push(...filasMffuReal(real));
  return { capital, capitalCuenta: inicial, saldo: r2(capital + realizado), filas };
}

module.exports = { filasFondeo, filasMffuReal, isoSesion, grupoDe, GRUPO_REAL };
