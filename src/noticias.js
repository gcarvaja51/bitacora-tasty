'use strict';
// Noticias de 3 estrellas de Investing (22-dic-2026, Guillermo: "trae las noticias de investing de 3 estrellas, si tenemos una
// posible entrada cerca de una noticia vamos a esperar. congelamos la entrada 2 minutos antes y hasta 2 minutos despues...
// esto para todas las estrategias... ojo, solo noticias 3 estrellas").
//
// Fuente: los `catalizadores` del premercado, que se leen del calendario de Investing en el Chrome de Guillermo (EE.UU., 3
// estrellas, hora ET confirmada). Investing bloquea las consultas automáticas (403 / Cloudflare), por eso no se piden desde acá.
// Llegan con scripts/enviar_premercado.ps1 (POST /api/premercado) o a mano con POST /api/noticias.
//
// Regla: de T−2 min a T+2 min de cada noticia NO se abre nada (las salidas siguen). Una señal que cae ahí espera y entra a
// T+2 si sigue valiendo. Rige desde DESDE (no es retroactiva).
const fs = require('fs');
const path = require('path');

const DESDE = '2026-12-23';
const MARGEN_MIN = 2;

const carpeta = (dataDir) => path.join(dataDir, 'noticias');
const archivoDe = (dataDir, fecha) => path.join(carpeta(dataDir), `${fecha}.json`);
const aMin = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);

// Deja solo EE.UU. 3 estrellas con hora HH:MM; acepta la forma del premercado ({hora_et, evento, toros}) o {hora, evento}
function limpiar(eventos) {
  const out = [];
  // PowerShell 5.1 puede mandar una lista de un solo evento como objeto suelto
  for (const e of Array.isArray(eventos) ? eventos : (eventos && typeof eventos === 'object' ? [eventos] : [])) {
    if (!e) continue;
    const toros = e.toros != null ? Number(e.toros) : 3;
    const hora = String(e.hora_et || e.hora || '').trim().slice(0, 5);
    if (toros !== 3 || !/^\d{2}:\d{2}$/.test(hora)) continue;
    if (e.hora_confirmada === false) continue;   // "nunca inventar la hora": sin hora confirmada no congela
    out.push({ hora, evento: String(e.evento || e.nombre || 'Noticia').replace(/[<>&"]/g, '').slice(0, 90) });
  }
  // una sola entrada por hora (varias noticias a la misma hora congelan la misma ventana)
  const porHora = {};
  for (const e of out) porHora[e.hora] = porHora[e.hora] ? { hora: e.hora, evento: porHora[e.hora].evento + ' · ' + e.evento } : e;
  return Object.values(porHora).sort((a, b) => aMin(a.hora) - aMin(b.hora));
}

const cache = {};
// opts.unir (23-dic): conserva las horas ya cargadas ese día que la carga nueva no trae (el premercado de las 9:05 ya no borra
// las noticias de las 8:30 que dejó la lectura temprana de las 7:45 de scripts/noticias_temprano.ps1)
function guardar(dataDir, fecha, eventos, fuente, opts = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) throw new Error('falta fecha AAAA-MM-DD');
  let lista = limpiar(eventos);
  if (opts.unir) {
    const prev = delDia(dataDir, fecha);
    const horas = new Set(lista.map((e) => e.hora));
    for (const e of (prev && prev.eventos) || []) if (!horas.has(e.hora)) lista.push(e);
    lista.sort((a, b) => aMin(a.hora) - aMin(b.hora));
  }
  const reg = { fecha, eventos: lista, fuente: String(fuente || 'manual').slice(0, 40), recibidoEn: new Date().toISOString() };
  fs.mkdirSync(carpeta(dataDir), { recursive: true });
  fs.writeFileSync(archivoDe(dataDir, fecha), JSON.stringify(reg, null, 2), 'utf8');
  if (/^prueba/.test(reg.fuente)) delete cache[fecha]; else cache[fecha] = reg;
  return reg;
}

// null = no se cargó el calendario de ese día (distinto de eventos: [] = cargado y sin noticias)
function delDia(dataDir, fecha) {
  if (cache[fecha]) return cache[fecha];
  // un registro de prueba (fuente «prueba…») cuenta como no cargado
  try { const r = JSON.parse(fs.readFileSync(archivoDe(dataDir, fecha), 'utf8')); if (/^prueba/.test(r.fuente || '')) return null; cache[fecha] = r; return r; } catch { return null; }
}
const horasDelDia = (dataDir, fecha) => (fecha >= DESDE ? (delDia(dataDir, fecha)?.eventos || []).map((e) => e.hora) : []);

// minuto ET con fracción (10:01:30 → 601.5)
function minutoET(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return (+p.hour % 24) * 60 + +p.minute + +p.second / 60;
}

// Ventana activa: [T−2, T+2)
function ventana(eventos, minuto) {
  for (const e of eventos || []) {
    const t = aMin(e.hora);
    if (minuto >= t - MARGEN_MIN && minuto < t + MARGEN_MIN) return { ...e, desde: t - MARGEN_MIN, hasta: t + MARGEN_MIN };
  }
  return null;
}

const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(Math.floor(m % 60)).padStart(2, '0');

// ¿Está congelada la entrada ahora? → { evento, hora, hastaHM } o null
function congelado(dataDir, fecha, d = new Date()) {
  if (fecha < DESDE) return null;
  const reg = delDia(dataDir, fecha);
  if (!reg) return null;
  const v = ventana(reg.eventos, minutoET(d));
  return v ? { evento: v.evento, hora: v.hora, hastaHM: hm(v.hasta), hasta: v.hasta } : null;
}

// ¿Cayó un instante (ms) dentro de una ventana de ese día? → minuto ET en que termina, o null
function finVentanaDe(dataDir, fecha, ms) {
  if (fecha < DESDE) return null;
  const reg = delDia(dataDir, fecha);
  const v = reg && ventana(reg.eventos, minutoET(new Date(ms)));
  return v ? v.hasta : null;
}

function estado(dataDir, fecha, d = new Date()) {
  const reg = delDia(dataDir, fecha), m = minutoET(d);
  const eventos = reg?.eventos || [];
  const prox = eventos.find((e) => aMin(e.hora) + MARGEN_MIN > m) || null;
  return {
    fecha, rige: fecha >= DESDE, desde: DESDE, margenMin: MARGEN_MIN, cargado: !!reg, fuente: reg?.fuente || null, recibidoEn: reg?.recibidoEn || null,
    eventos, activa: congelado(dataDir, fecha, d), proxima: prox ? { ...prox, enMin: Math.round(aMin(prox.hora) - m) } : null,
  };
}

module.exports = { DESDE, MARGEN_MIN, limpiar, guardar, delDia, horasDelDia, minutoET, ventana, congelado, finVentanaDe, estado };
