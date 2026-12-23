// Cuenta REAL de MFFU en Tradovate (20-dic-2026, Guillermo: "tenemos que abrir un espacio en la bitácora de futuros para la prueba
// real de tradovate"). Solo registro: no manda órdenes ni lee la cuenta por API. Los datos entran con los reportes CSV de
// Tradovate (Informes de cuenta): «Desempeño» (Performance: operaciones cerradas con su G/P bruto) y «Cash History» (comisiones y
// costos reales). Sin Cash History de un día, la comisión se estima con COMISION_LADO por contrato y lado (medida el 20-dic:
// $22,56 / 24 lados = $0,94) y se marca como estimada.
// Nada se mezcla con las cuentas simuladas de fondeo_demo.js. Estado en DATA_DIR/mffu_real.json.
const fs = require('fs');
const path = require('path');

const REGLAS = { saldoInicial: 50000, meta: 3000, drawdown: 2000, consistencia: 0.30, diasMin: 4, cuenta: 'MFFUEVREOD775382001', limiteDiario: 1000 };
const COMISION_LADO = 0.94;
const r2 = (x) => Math.round(x * 100) / 100;

function archivo(dataDir) { return path.join(dataDir, 'mffu_real.json'); }
function leer(dataDir) {
  try { return JSON.parse(fs.readFileSync(archivo(dataDir), 'utf8')); } catch (e) { return { trades: [], comisiones: {}, cargas: [] }; }
}
function guardar(dataDir, est) { fs.writeFileSync(archivo(dataDir), JSON.stringify(est, null, 1)); }

// CSV con comillas
function parseCSV(texto) {
  const filas = []; let fila = [], campo = '', q = false;
  const t = String(texto || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { campo += '"'; i++; } else q = false; } else campo += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ',') { fila.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; fila.push(campo); campo = ''; if (fila.some((x) => x.trim() !== '')) filas.push(fila); fila = []; }
    else campo += ch;
  }
  fila.push(campo); if (fila.some((x) => x.trim() !== '')) filas.push(fila);
  if (!filas.length) return [];
  const cab = filas[0].map((h) => h.trim());
  return filas.slice(1).map((f) => Object.fromEntries(cab.map((h, i) => [h, (f[i] || '').trim()])));
}
// "$15.00" · "$(7.50)" · "-7.5" · "(22.56)"
function dinero(s) {
  if (s == null || s === '') return null;
  const neg = /\(.*\)/.test(s) || /^-/.test(String(s).replace(/\$/g, '').trim());
  const n = parseFloat(String(s).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
// "12/20/2026 21:18:07" o ISO → { fecha 'AAAA-MM-DD', hora 'hh:mm:ss' } (hora de Nueva York, como la muestra Tradovate)
function fechaHora(s) {
  s = String(s || '').trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(s);
  if (m) {
    let h = +m[4]; if (m[7]) { const pm = /pm/i.test(m[7]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    return { fecha: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, hora: `${String(h).padStart(2, '0')}:${m[5]}:${m[6] || '00'}` };
  }
  m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (m) return { fecha: `${m[1]}-${m[2]}-${m[3]}`, hora: `${m[4]}:${m[5]}:${m[6] || '00'}` };
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return { fecha: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, hora: null };
  return null;
}
// Día de sesión de MFFU: de 6 pm a 5 pm. Desde las 18:00 cuenta para el día siguiente (el viernes de noche no hay mercado;
// el domingo 6 pm abre la sesión del lunes)
function diaSesion(fecha, hora) {
  if (!hora || +hora.slice(0, 2) < 18) return fecha;
  const d = new Date(fecha + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 6 || d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const col = (o, ...nombres) => { for (const n of nombres) { const k = Object.keys(o).find((x) => x.toLowerCase() === n.toLowerCase()); if (k && o[k] !== '') return o[k]; } return null; };

function tipoReporte(filas) {
  const c = filas.length ? Object.keys(filas[0]).map((x) => x.toLowerCase()) : [];
  if (c.includes('buyprice') && c.includes('sellprice') && c.includes('pnl')) return 'desempeno';
  if (c.some((x) => x.includes('cash change type')) || (c.includes('amount') && c.some((x) => x.includes('type')))) return 'caja';
  return null;
}

// Carga un CSV de Tradovate. Devuelve { tipo, nuevos, repetidos, dias }
function cargar(dataDir, texto, nombre) {
  const filas = parseCSV(texto), tipo = tipoReporte(filas);
  if (!tipo) throw new Error('no reconozco el reporte: sube el CSV de «Desempeño» (Performance) o de «Cash History» de Tradovate');
  const est = leer(dataDir);
  let nuevos = 0, repetidos = 0; const dias = new Set();
  if (tipo === 'desempeno') {
    for (const f of filas) {
      const qty = +col(f, 'qty'), bp = +col(f, 'buyPrice'), sp = +col(f, 'sellPrice'), pnl = dinero(col(f, 'pnl'));
      const comp = fechaHora(col(f, 'boughtTimestamp')), vend = fechaHora(col(f, 'soldTimestamp'));
      if (!qty || !comp || !vend || pnl == null) continue;
      const largo = `${comp.fecha} ${comp.hora}` <= `${vend.fecha} ${vend.hora}`, ent = largo ? comp : vend, sal = largo ? vend : comp;
      const t = { simbolo: col(f, 'symbol') || '', lado: largo ? 'C' : 'V', contratos: qty, entrada: largo ? bp : sp, salida: largo ? sp : bp,
        fechaEntrada: ent.fecha, horaEntrada: ent.hora, fechaSalida: sal.fecha, horaSalida: sal.hora, bruto: r2(pnl),
        dia: diaSesion(sal.fecha, sal.hora), idCompra: col(f, 'buyFillId'), idVenta: col(f, 'sellFillId') };
      t.id = `${t.simbolo}|${t.contratos}|${t.entrada}|${t.salida}|${t.fechaEntrada} ${t.horaEntrada.slice(0, 5)}|${t.horaSalida.slice(0, 5)}`;
      if (est.trades.some((x) => x.id === t.id)) { repetidos++; continue; }
      est.trades.push(t); nuevos++; dias.add(t.dia);
    }
  } else {
    // Cash History: suma por día de sesión todo lo que no es resultado de operaciones (comisión, clearing, exchange, NFA…)
    const porDia = {};
    for (const f of filas) {
      const tipoMov = String(col(f, 'Cash Change Type', 'Type', 'Transaction Type') || '');
      const monto = dinero(col(f, 'Delta', 'Amount'));
      if (monto == null || !/commission|fee/i.test(tipoMov)) continue;
      const fh = fechaHora(col(f, 'Timestamp', 'Date')); if (!fh) continue;
      const dia = fh.hora ? diaSesion(fh.fecha, fh.hora) : fh.fecha;
      porDia[dia] = r2((porDia[dia] || 0) + monto);
    }
    for (const [d, m] of Object.entries(porDia)) { est.comisiones[d] = r2(-Math.abs(m)); dias.add(d); nuevos++; }
  }
  est.trades.sort((a, b) => `${a.fechaSalida} ${a.horaSalida}`.localeCompare(`${b.fechaSalida} ${b.horaSalida}`));
  est.cargas.push({ cuando: new Date().toISOString(), nombre: String(nombre || '').slice(0, 120), tipo, nuevos, repetidos, dias: [...dias].sort() });
  guardar(dataDir, est);
  return { tipo, nuevos, repetidos, dias: [...dias].sort() };
}

// 21-dic-2026 (Guillermo: "haz tú todo el proceso de cargar desde tradovate"): el vigilante del clic maestro lee las ejecuciones
// de la pestaña de TradingView conectada a Tradovate (TradingViewApi broker.executions) y las manda aquí cada minuto. Se guardan por
// id y se emparejan FIFO como el reporte «Desempeño» de Tradovate (una fila por cada par compra/venta, con la cantidad emparejada);
// el id de la operación es el mismo del CSV, así que cargar después el CSV no duplica. Comisión estimada salvo Cash History.
const horaET = (ms) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}:${p.second}` };
};
function cargarFills(dataDir, fills, cuenta) {
  const est = leer(dataDir);
  est.fills = est.fills || {}; est.quitados = est.quitados || [];
  let nuevosF = 0;
  for (const f of fills || []) {
    const id = String(f.id || ''), qty = +f.qty, precio = +f.precio, side = +f.side, time = +f.time;
    if (!id || !(qty > 0) || !Number.isFinite(precio) || ![1, -1].includes(side) || !(time > 0) || est.fills[id]) continue;
    est.fills[id] = { id, sim: String(f.sim || 'MES'), qty, precio, side, time, cuenta: cuenta || null }; nuevosF++;
  }
  // FIFO por símbolo sobre todos los fills guardados
  const porSim = {};
  for (const f of Object.values(est.fills).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))) (porSim[f.sim] = porSim[f.sim] || []).push(f);
  let nuevos = 0; const dias = new Set();
  for (const [sim, lista] of Object.entries(porSim)) {
    const lotes = [];   // abiertos: { f, q }
    for (const f of lista) {
      let q = f.qty;
      while (q > 0 && lotes.length && lotes[0].f.side !== f.side) {
        const l = lotes[0], m = Math.min(q, l.q), ent = l.f, sal = f;
        const largo = ent.side === 1, e = horaET(ent.time), x = horaET(sal.time);
        const t = { simbolo: sim, lado: largo ? 'C' : 'V', contratos: m, entrada: ent.precio, salida: sal.precio,
          fechaEntrada: e.fecha, horaEntrada: e.hora, fechaSalida: x.fecha, horaSalida: x.hora,
          bruto: r2((sal.precio - ent.precio) * (largo ? 1 : -1) * m * 5), dia: diaSesion(x.fecha, x.hora),
          idCompra: largo ? ent.id : sal.id, idVenta: largo ? sal.id : ent.id, origen: 'tv' };
        t.id = `${t.simbolo}|${t.contratos}|${t.entrada}|${t.salida}|${t.fechaEntrada} ${t.horaEntrada.slice(0, 5)}|${t.horaSalida.slice(0, 5)}`;
        if (!est.trades.some((y) => y.id === t.id || (y.idCompra && y.idCompra === t.idCompra && y.idVenta === t.idVenta)) && !est.quitados.includes(t.id)) { est.trades.push(t); nuevos++; dias.add(t.dia); }
        l.q -= m; q -= m; if (l.q <= 0) lotes.shift();
      }
      if (q > 0) lotes.push({ f, q });
    }
  }
  if (nuevosF || nuevos) {
    est.trades.sort((a, b) => `${a.fechaSalida} ${a.horaSalida}`.localeCompare(`${b.fechaSalida} ${b.horaSalida}`));
    if (nuevos) est.cargas.push({ cuando: new Date().toISOString(), nombre: 'TradingView (Tradovate) · automático', tipo: 'fills', nuevos, repetidos: 0, dias: [...dias].sort() });
    guardar(dataDir, est);
  }
  return { nuevosFills: nuevosF, nuevos, dias: [...dias].sort() };
}

function quitar(dataDir, id) {
  const est = leer(dataDir), antes = est.trades.length;
  est.quitados = [...(est.quitados || []), id].slice(-500);   // 21-dic: que los fills automáticos no la vuelvan a meter
  est.trades = est.trades.filter((t) => t.id !== id);
  if (est.trades.length === antes) throw new Error('no existe esa operación');
  guardar(dataDir, est);
}

// Tablero con las reglas de MFFU Rapid EOD 50K (evaluación): drawdown EOD 2.000 sobre el máximo de cierre, meta +3.000,
// consistencia 30 % (ningún día > 30 % de la ganancia), mínimo 4 días
function resumen(dataDir) {
  const est = leer(dataDir), R = REGLAS, porDia = {};
  for (const t of est.trades) (porDia[t.dia] = porDia[t.dia] || []).push(t);
  for (const d of Object.keys(est.comisiones)) porDia[d] = porDia[d] || [];
  let saldo = R.saldoInicial, maxEOD = R.saldoInicial;
  const dias = Object.keys(porDia).sort().map((d) => {
    const ts = porDia[d], bruto = r2(ts.reduce((s, t) => s + t.bruto, 0)), lados = ts.reduce((s, t) => s + 2 * t.contratos, 0);
    const real = est.comisiones[d] != null, comision = real ? est.comisiones[d] : r2(-lados * COMISION_LADO), neto = r2(bruto + comision);
    saldo = r2(saldo + neto); const piso = r2(maxEOD - R.drawdown); maxEOD = Math.max(maxEOD, saldo);
    return { dia: d, n: ts.length, contratos: ts.reduce((s, t) => s + t.contratos, 0), ganadas: ts.filter((t) => t.bruto > 0).length, bruto, comision, comisionEstimada: !real, neto, saldo, piso };
  });
  const gan = r2(saldo - R.saldoInicial), mejor = dias.reduce((m, d) => Math.max(m, d.neto), 0), operados = dias.filter((d) => d.n > 0).length;
  const piso = r2(maxEOD - R.drawdown);
  const trades = est.trades.map((t) => {
    const dd = dias.find((x) => x.dia === t.dia), lados = 2 * t.contratos;
    const ladosDia = porDia[t.dia].reduce((s, x) => s + 2 * x.contratos, 0) || 1;
    const comision = r2(dd.comision * lados / ladosDia);
    return { ...t, puntos: r2((t.salida - t.entrada) * (t.lado === 'C' ? 1 : -1)), comision, comisionEstimada: dd.comisionEstimada, neto: r2(t.bruto + comision) };
  });
  return {
    reglas: R, comisionLado: COMISION_LADO, saldo, ganancia: gan, maxEOD, piso, aPiso: r2(saldo - piso),
    faltaMeta: r2(Math.max(0, R.meta - gan)), mejorDia: mejor, maxDiaPermitido: r2(R.consistencia * Math.max(gan, R.meta)),
    consistenciaOk: gan <= 0 || mejor <= R.consistencia * gan, minimoParaConsistencia: r2(mejor / R.consistencia),
    diasOperados: operados, aprobada: gan >= R.meta && operados >= R.diasMin && mejor <= R.consistencia * gan,
    quemada: dias.some((d) => d.saldo <= d.piso),
    operaciones: trades.length, ganadas: trades.filter((t) => t.neto > 0).length,
    dias, trades: trades.reverse(), cargas: est.cargas.slice(-10).reverse(), quitados: est.quitados || [],
  };
}

module.exports = { cargar, cargarFills, resumen, quitar, parseCSV, dinero, fechaHora, diaSesion, REGLAS, COMISION_LADO };
