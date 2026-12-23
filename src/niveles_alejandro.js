'use strict';
// Niveles de Alejandro (22-dic-2026, Guillermo: "pintemoslos en el grafico...pongamos un label que diga niveles alejandro").
// Alejandro manda en el grupo «Operaciones by Iron Balls» una foto «Los Niveles estructurales para el día de hoy + Posibles zonas
// de entrada» (SPX 5m con líneas horizontales y su precio en el eje) y, durante el día, textos como «Nivel de control alrededor
// del 7346» o «Atentos al Nivel 7304.10». Este módulo los lee (la foto con Claude, el texto con una expresión) y los guarda por día
// en DATA_DIR/niveles_alejandro/<AAAA-MM-DD>.json. SOLO SE DIBUJAN en Discord data: no abren ni cierran nada.
const fs = require('fs');
const path = require('path');

const MODELO = process.env.NIVELES_MODELO_VISION || process.env.IRONBALLS_MODELO_VISION || 'claude-opus-5-5';
const esFotoNiveles = (texto) => /niveles\s+estructurales/i.test(String(texto || ''));

const ESQUEMA = {
  type: 'object',
  properties: {
    es_niveles: { type: 'boolean' },
    niveles: {
      type: 'array',
      items: {
        type: 'object',
        properties: { precio: { type: 'number' }, etiqueta: { type: 'string' } },
        required: ['precio', 'etiqueta'],
        additionalProperties: false,
      },
    },
  },
  required: ['es_niveles', 'niveles'],
  additionalProperties: false,
};

const PROMPT = `Es una captura de TradingView del SPX con niveles horizontales trazados a mano por un mentor de trading.
Devuelve es_niveles=true si la imagen es un gráfico de precio con líneas horizontales de niveles.
En "niveles" pon UNA entrada por cada línea HORIZONTAL trazada que tenga su precio en una etiqueta del eje derecho:
- precio: el número exacto de la etiqueta del eje (por ejemplo 7.317,13 → 7317.13; usa punto decimal).
- etiqueta: el texto que la acompaña en el gráfico, tal cual (por ejemplo "Evalue Entrada", "Nivel Diario", "P. W. High", "P.D.H",
  "P.D.L", "P. W. Low", "Nivel 1 Hora", "ORH", "ORL"). Si no tiene texto, pon "".
NO incluyas: el precio actual (la etiqueta con la hora debajo), las etiquetas «Máximo» y «Mínimo» que no tengan una línea trazada,
las medias móviles (curvas), ni los valores del oscilador de abajo. Si dos etiquetas del eje son la misma línea, ponla una vez.`;

let cliente = null;
function anthropic() {
  if (!cliente) {
    const Anthropic = require('@anthropic-ai/sdk');
    cliente = new (Anthropic.default || Anthropic)({ timeout: 60000, maxRetries: 1 });
  }
  return cliente;
}

/** Lee la foto de niveles con Claude. Devuelve { es_niveles, niveles:[{precio, etiqueta}], ms, modelo } o lanza error. */
async function leerFotoNiveles({ b64, mime = 'image/jpeg' }) {
  const t0 = Date.now();
  const r = await anthropic().beta.messages.create({
    model: MODELO,
    max_tokens: 4000,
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
  try { j = JSON.parse(txt); } catch { throw new Error(`respuesta no es JSON: ${txt.slice(0, 120)}`); }
  return { ...j, ms: Date.now() - t0, modelo: r.model };
}

/** "7.317,13" / "7317,13" / "7304.10" / "7.350" → número; null si no parece un precio del SPX. */
function aNumero(s) {
  let t = String(s).trim();
  if (/^\d\.\d{3}(,\d{1,2})?$/.test(t)) t = t.replace('.', '').replace(',', '.');   // 7.317,13 · 7.350
  else t = t.replace(',', '.');                                                     // 7317,13 · 7304.10
  const n = Number(t);
  return n >= 3000 && n <= 20000 ? +n.toFixed(2) : null;
}

/**
 * PURA. Niveles del texto de Alejandro. [] si el mensaje no habla de niveles.
 *   «Nivel de control alrededor del 7346 ( No debe traspasar al alza )» → [{precio:7346, tipo:'control', direccion:'BEARISH'}]
 *   «Atentos al Nivel 7304.10» / «zona del 7317,13; que tambien es un Nivel Diario» → [{precio, tipo:'texto'}]
 */
function nivelesDeTexto(texto) {
  const t = String(texto || '').replace(/[*_~]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/nivel|zona/i.test(t)) return [];
  const out = [];
  const ctl = t.match(/nivel de control[^\d]{0,30}(\d\.\d{3}(?:,\d{1,2})?|\d{4,5}(?:[.,]\d{1,2})?)/i);
  if (ctl) {
    const p = aNumero(ctl[1]);
    const direccion = /entrada\s+bajista|al\s+alza/i.test(t) ? 'BEARISH' : /entrada\s+alcista|a\s+la\s+baja/i.test(t) ? 'BULLISH' : null;
    if (p) out.push({ precio: p, tipo: 'control', direccion, etiqueta: 'Nivel de control' });
  }
  const re = /(\d\.\d{3}(?:,\d{1,2})?|\b\d{4}(?:[.,]\d{1,2})?)\b/g;
  let m;
  while ((m = re.exec(t))) {
    const p = aNumero(m[1]);
    if (!p || out.some((o) => Math.abs(o.precio - p) < 0.01)) continue;
    const ventana = t.slice(Math.max(0, m.index - 40), m.index + m[1].length + 40);
    if (!/nivel|zona/i.test(ventana)) continue;   // «+60 x contrato» u otros números sueltos no son niveles
    const etiqueta = /nivel\s+diario/i.test(ventana) ? 'Nivel Diario' : /nivel\s+horario/i.test(ventana) ? 'Nivel horario'
      : /semanal/i.test(ventana) ? 'Nivel semanal' : 'Nivel';
    out.push({ precio: p, tipo: 'texto', etiqueta });
  }
  return out;
}

const dir = (DATA_DIR) => path.join(DATA_DIR, 'niveles_alejandro');
const archivo = (DATA_DIR, fecha) => path.join(dir(DATA_DIR), `${fecha}.json`);
function leerDia(DATA_DIR, fecha) {
  try { return JSON.parse(fs.readFileSync(archivo(DATA_DIR, fecha), 'utf8')); } catch { return { fecha, items: [] }; }
}

/**
 * Agrega niveles a un día. origen = {alertId, mensajeAt, texto, fuente:'foto'|'texto'}. Una foto nueva del mismo día reemplaza
 * los niveles de la foto anterior (Alejandro a veces la reenvía corregida). Un alertId ya guardado no se repite.
 */
function guardar(DATA_DIR, fecha, niveles, origen = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) throw new Error('fecha inválida');
  const d = leerDia(DATA_DIR, fecha);
  if (origen.alertId && d.items.some((i) => i.alertId === origen.alertId)) return { fecha, agregados: 0, repetido: true };
  if (origen.fuente === 'foto') d.items = d.items.filter((i) => i.tipo !== 'foto');
  const hora = origen.mensajeAt ? new Date(origen.mensajeAt).toLocaleTimeString('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }) : null;
  let agregados = 0;
  for (const n of niveles || []) {
    const precio = Number(n.precio);
    if (!(precio >= 3000 && precio <= 20000)) continue;
    const tipo = origen.fuente === 'foto' ? 'foto' : n.tipo || 'texto';
    const igual = d.items.find((i) => Math.abs(i.precio - precio) < 0.01 && i.tipo === tipo);
    if (igual) continue;
    d.items.push({ precio: +precio.toFixed(2), etiqueta: String(n.etiqueta || '').slice(0, 40), tipo, direccion: n.direccion || null,
                   hora, alertId: origen.alertId || null, texto: String(origen.texto || '').slice(0, 300) });
    agregados++;
  }
  d.items.sort((a, b) => b.precio - a.precio);
  d.actualizado = new Date().toISOString();
  fs.mkdirSync(dir(DATA_DIR), { recursive: true });
  fs.writeFileSync(archivo(DATA_DIR, fecha), JSON.stringify(d, null, 2));
  return { fecha, agregados, total: d.items.length };
}

/**
 * Lo que dibuja Discord data para `fecha`: los niveles de ese día; si ese día Alejandro no mandó foto, los de su última foto
 * (hasta 7 días atrás), marcados con `deFecha` («recuerden los Niveles», 22-dic: se refería a los del lunes).
 */
function estado(DATA_DIR, fecha) {
  const d = leerDia(DATA_DIR, fecha);
  let items = d.items.map((i) => ({ ...i, deFecha: fecha }));
  if (!items.some((i) => i.tipo === 'foto')) {
    let dias = [];
    try { dias = fs.readdirSync(dir(DATA_DIR)).map((f) => f.slice(0, 10)).filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f) && f < fecha).sort().reverse(); } catch {}
    for (const f of dias) {
      if ((new Date(fecha) - new Date(f)) / 86400000 > 7) break;
      const fotos = leerDia(DATA_DIR, f).items.filter((i) => i.tipo === 'foto');
      if (fotos.length) { items = items.concat(fotos.map((i) => ({ ...i, deFecha: f }))); break; }
    }
  }
  return { fecha, items };
}

module.exports = { MODELO, esFotoNiveles, leerFotoNiveles, nivelesDeTexto, guardar, estado, _aNumero: aNumero };
