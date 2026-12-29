'use strict';
// Mapa institucional de Pipe (27-dic-2026, Guillermo: "pipe envia en el grupo de operaciones iron balls un mapa institucional en
// SPX, traducelo a MES tambien y pintemoslo en discord data... ponlo como rutina"). Pipe Andrade manda en «Operaciones by Iron
// Balls» la víspera de cada sesión (medido del 31-oct al 27-dic: entre ~20:00 y ~00:50 NY; el domingo para el lunes) el link del
// «Informe diario Iron Balls» y de 1 a 4 imágenes: una es el «MAPA INSTITUCIONAL – <DÍA> – SPX» (resistencias, zona de decisión,
// soportes y pivotes) y otra el calendario económico. Desde mediados de noviembre las manda sin texto.
// El lector del PC (ironballs/lector.js, fuente «mapa», todos los días de 18:00 a 9:30 NY) manda cada foto de Pipe a
// POST /api/ironballs/pipe-mapa; este módulo la lee con Claude, descarta lo que no es el mapa y guarda los niveles por la sesión
// a la que se refiere el título, en DATA_DIR/mapa_pipe/<AAAA-MM-DD>.json. SOLO SE DIBUJAN en Discord data (SPX y MES 24h):
// no abren ni cierran nada.
const fs = require('fs');
const path = require('path');
const calendario = require('./calendario_nyse');

const MODELO = process.env.MAPA_PIPE_MODELO_VISION || process.env.IRONBALLS_MODELO_VISION || 'claude-opus-5-5';
const TIPOS = ['resistencia', 'soporte', 'pivote'];

// Sin campos nulos: lo que no aparece va como "" o 0 (más fácil de validar que un null).
const ESQUEMA = {
  type: 'object',
  properties: {
    es_mapa: { type: 'boolean' },
    fecha: { type: 'string' },
    cierre: { type: 'number' },
    zona_desde: { type: 'number' },
    zona_hasta: { type: 'number' },
    niveles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          desde: { type: 'number' },
          hasta: { type: 'number' },
          tipo: { type: 'string', enum: TIPOS },
          etiqueta: { type: 'string' },
        },
        required: ['desde', 'hasta', 'tipo', 'etiqueta'],
        additionalProperties: false,
      },
    },
  },
  required: ['es_mapa', 'fecha', 'cierre', 'zona_desde', 'zona_hasta', 'niveles'],
  additionalProperties: false,
};

const PROMPT = `Es una imagen que un mentor de trading manda a su grupo. Devuelve es_mapa=true SOLO si es su «MAPA INSTITUCIONAL» del
SPX (S&P 500): una lámina con ese título, la fecha de la sesión y listas de niveles de precio del SPX (resistencias, zona de
decisión, soportes, pivotes). Si es otra cosa (calendario económico, noticias, resultados, un gráfico suelto, una captura de
operaciones) o el mapa de otro índice (Nasdaq/NDX, Dow), devuelve es_mapa=false, fecha "", ceros y niveles [].
Si es el mapa del SPX:
- fecha: la sesión del título, como AAAA-MM-DD («LUNES 28 DE DICIEMBRE DE 2026» → 2026-12-28). "" si no aparece.
- cierre: el cierre del SPX que muestra (7.430,93 → 7430.93). 0 si no aparece.
- zona_desde y zona_hasta: los extremos de la «zona de decisión» (7.400–7.450 → 7400 y 7450). 0 y 0 si no hay.
- niveles: UNA entrada por cada precio o rango del SPX que el mapa lista como resistencia, soporte o pivote, de arriba abajo.
  · desde y hasta: el precio con punto decimal (en el mapa el punto separa los miles: 7.317 → 7317). Para un rango
    («7.304–7.300») pon los dos extremos; para un solo precio, hasta = desde.
  · tipo: "pivote" si su texto dice pivote; si no, "resistencia" o "soporte" según la lista en la que está.
  · etiqueta: el texto corto que lo acompaña, tal cual («Barrera psicológica superior», «Cambio de polaridad»).
No incluyas el VIX, el VOLD, el Nasdaq ni otros índices, ni nada del calendario.`;

let cliente = null;
function anthropic() {
  if (!cliente) {
    const Anthropic = require('@anthropic-ai/sdk');
    cliente = new (Anthropic.default || Anthropic)({ timeout: 90000, maxRetries: 1 });
  }
  return cliente;
}

/** Lee la imagen con Claude. Devuelve la lectura cruda {es_mapa, fecha, cierre, zona_desde, zona_hasta, niveles, ms, modelo}. */
async function leerMapa({ b64, mime = 'image/jpeg' }) {
  const t0 = Date.now();
  const r = await anthropic().beta.messages.create({
    model: MODELO,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } },
      { type: 'text', text: PROMPT },
    ] }],
  });
  if (r.stop_reason === 'refusal') throw new Error('el modelo rechazó la imagen');
  const txt = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let j;
  try { j = JSON.parse(txt); } catch { throw new Error(`respuesta no es JSON (${r.stop_reason}): ${txt.slice(0, 120)}`); }
  return { ...j, ms: Date.now() - t0, modelo: r.model };
}

/**
 * PURA. La sesión a la que va un mensaje de Pipe si el título no se lee: la de ese mismo día si llega antes del cierre de un día
 * de mercado (un mapa de las 00:25 del lunes es del lunes); si no, la próxima sesión (el del domingo 21:16 es del lunes).
 */
function sesionDe(mensajeAt) {
  const d = new Date(mensajeAt);
  const f = calendario.fechaET(d);
  if (calendario.esDiaDeMercado(f) && calendario.minutosET(d) < calendario.horaCierreMin(f)) return f;
  return calendario.siguienteDiaDeMercado(f);
}

const precioSpx = (x) => { const n = Number(x); return n >= 3000 && n <= 20000 ? +n.toFixed(2) : null; };

/**
 * PURA. Limpia la lectura: precios del SPX válidos, rangos como {alto, bajo}, sin repetidos, de arriba abajo. La fecha del título
 * manda si cae a ±3 días de la sesión esperada (`sesion`); si no (otro año, mal leída), la sesión esperada.
 * Devuelve {esMapa, fecha, fechaLeida, cierre, zona, niveles}.
 */
function normalizar(j, sesion) {
  const leida = /^\d{4}-\d{2}-\d{2}$/.test(String(j.fecha || '')) ? j.fecha : null;
  const fecha = leida && (!sesion || Math.abs(new Date(leida) - new Date(sesion)) / 86400000 <= 3) ? leida : sesion;
  const niveles = [];
  for (const n of j.niveles || []) {
    let a = precioSpx(n.desde), b = precioSpx(n.hasta);
    if (a == null && b == null) continue;
    if (a == null) a = b;
    if (b == null) b = a;
    const alto = Math.max(a, b), bajo = Math.min(a, b);
    if (alto - bajo > 60) continue;   // un «rango» de más de 60 puntos no es un nivel: lectura rara
    if (niveles.some((o) => o.alto === alto && o.bajo === bajo)) continue;
    niveles.push({ alto, bajo, tipo: TIPOS.includes(n.tipo) ? n.tipo : 'soporte', etiqueta: String(n.etiqueta || '').trim().slice(0, 60) });
  }
  niveles.sort((x, y) => y.alto - x.alto);
  const za = precioSpx(j.zona_desde), zb = precioSpx(j.zona_hasta);
  const zona = za != null && zb != null && Math.abs(za - zb) <= 150 ? { alto: Math.max(za, zb), bajo: Math.min(za, zb) } : null;
  return { esMapa: !!j.es_mapa && niveles.length > 0, fecha, fechaLeida: j.fecha || null, cierre: precioSpx(j.cierre), zona, niveles };
}

const dir = (DATA_DIR) => path.join(DATA_DIR, 'mapa_pipe');
const archivo = (DATA_DIR, fecha) => path.join(dir(DATA_DIR), `${fecha}.json`);
const archivoVistos = (DATA_DIR) => path.join(dir(DATA_DIR), '_vistos.json');
function leer(DATA_DIR, fecha) {
  try { return JSON.parse(fs.readFileSync(archivo(DATA_DIR, fecha), 'utf8')); } catch { return null; }
}
function leerVistos(DATA_DIR) {
  try { return JSON.parse(fs.readFileSync(archivoVistos(DATA_DIR), 'utf8')); } catch { return {}; }
}

/** ¿Esta foto ya se leyó? (sea o no el mapa: el calendario económico tampoco se vuelve a leer). */
function visto(DATA_DIR, alertId) { return !!(alertId && leerVistos(DATA_DIR)[alertId]); }
function marcarVisto(DATA_DIR, alertId, info) {
  if (!alertId) return;
  const v = leerVistos(DATA_DIR);
  v[alertId] = { ...info, at: new Date().toISOString() };
  const ids = Object.keys(v);
  for (const k of ids.slice(0, Math.max(0, ids.length - 300))) delete v[k];
  fs.mkdirSync(dir(DATA_DIR), { recursive: true });
  fs.writeFileSync(archivoVistos(DATA_DIR), JSON.stringify(v, null, 2));
}

const horaNY = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });

/**
 * Guarda el mapa ya normalizado (esMapa true). Un mapa nuevo de la misma sesión reemplaza al anterior (Pipe puede reenviarlo
 * corregido); el anterior queda anotado en `reemplazo`. origen = {alertId, mensajeAt, texto, ms, modelo}.
 */
function guardar(DATA_DIR, mapa, origen = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(mapa.fecha))) throw new Error('fecha inválida');
  const previo = leer(DATA_DIR, mapa.fecha);
  if (previo && origen.alertId && previo.alertId === origen.alertId) return { fecha: mapa.fecha, repetido: true, niveles: previo.niveles.length };
  const d = {
    fecha: mapa.fecha, fechaLeida: mapa.fechaLeida, cierre: mapa.cierre, zona: mapa.zona, niveles: mapa.niveles,
    alertId: origen.alertId || null, mensajeAt: origen.mensajeAt || null,
    diaMensaje: origen.mensajeAt ? calendario.fechaET(new Date(origen.mensajeAt)) : null,
    hora: origen.mensajeAt ? horaNY(origen.mensajeAt) : null,
    texto: String(origen.texto || '').slice(0, 300), modelo: origen.modelo || null, ms: origen.ms || null,
    guardado: new Date().toISOString(),
    ...(previo ? { reemplazo: { alertId: previo.alertId, hora: previo.hora, niveles: previo.niveles.length } } : {}),
  };
  fs.mkdirSync(dir(DATA_DIR), { recursive: true });
  fs.writeFileSync(archivo(DATA_DIR, mapa.fecha), JSON.stringify(d, null, 2));
  return { fecha: mapa.fecha, niveles: d.niveles.length, reemplazo: !!previo };
}

function dias(DATA_DIR) {
  try { return fs.readdirSync(dir(DATA_DIR)).map((f) => f.slice(0, 10)).filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f)).sort(); } catch { return []; }
}

/**
 * Lo que dibuja Discord data para `fecha` (`hoy` = fecha NY de ahora):
 *  - el mapa de esa sesión (relacion 'del_dia');
 *  - si no hay, el de la PRÓXIMA sesión mientras todavía no pasó (relacion 'proxima'): el domingo en la noche el gráfico del SPX
 *    (que muestra el jueves o el viernes) ya trae el mapa del lunes;
 *  - si tampoco, el último mapa anterior de hasta 7 días (relacion 'anterior', se dibuja tenue con su fecha), salvo que sea el
 *    último que mandó Pipe y se pida la sesión de hoy o una que viene (`vigente: true`, se dibuja normal: 28-dic).
 */
function estado(DATA_DIR, fecha, hoy = calendario.fechaET()) {
  const propio = leer(DATA_DIR, fecha);
  if (propio) return { fecha, relacion: 'del_dia', mapa: propio };
  const hay = dias(DATA_DIR);
  let sig = null;
  try { sig = calendario.siguienteDiaDeMercado(fecha); } catch { /* calendario vencido: sin próxima */ }
  if (sig && sig >= hoy && hay.includes(sig)) return { fecha, relacion: 'proxima', mapa: leer(DATA_DIR, sig) };
  const prev = hay.filter((f) => f < fecha && (new Date(fecha) - new Date(f)) / 86400000 <= 7).pop();
  // 28-dic (Guillermo: "en MES, en este momento, no veo los niveles de pipe... mantengámoslos hasta que él entregue los nuevos
  // niveles... déjamelos visibles en la sesión de asia"): si es el último mapa que mandó (no hay uno más nuevo) y se pide la sesión
  // de hoy o una que viene, sigue VIGENTE: Discord data lo dibuja normal y sin la casilla «Incluir los de días anteriores» hasta que
  // llegue el siguiente. Viendo un día pasado (reproducción) sigue siendo un mapa anterior, tenue y solo con la casilla.
  if (prev) return { fecha, relacion: 'anterior', vigente: prev === hay[hay.length - 1] && fecha >= hoy, mapa: leer(DATA_DIR, prev) };
  return { fecha, relacion: null, mapa: null };
}

module.exports = { MODELO, ESQUEMA, leerMapa, sesionDe, normalizar, visto, marcarVisto, guardar, estado };
