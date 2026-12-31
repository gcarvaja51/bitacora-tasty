// La Bola 8 de las capas de Discord (31-dic-2026).
//
// La Bola 8 (el informe de GexBot / Iron Balls que llega al canal cada 15 min) se guarda dentro de cada lectura de
// DATA_DIR/capas/<día>.jsonl. Dos cosas viven acá para que el POST que la agrega y el que la completa digan lo mismo:
//
//  · limpiarBola8: la forma que se guarda (nada de lo que llega de Discord o del OCR entra crudo).
//  · completarCurvas: rellena la CURVA de informes ya guardados que quedaron sin ella. Caso real: el 29-dic se recuperaron
//    del canal 89 informes perdidos y 38 subieron sin curva, porque las dos imágenes de cada informe (los paneles y el
//    Sonar) no llegan siempre en el mismo orden y el lector buscó la curva en la imagen equivocada. El servidor no tenía
//    cómo corregir solo la curva de un registro: sumar otro registro duplicaba el informe y `limpiar` borra el día entero.
//
// Puro: no toca el disco. El endpoint (POST /api/capas/bola8, server.js) lee el día, llama a completarCurvas, guarda una
// copia de respaldo y escribe.
'use strict';

const SENTIMIENTOS = ['bullish', 'bearish', 'neutral'];
const MAX_PUNTOS_CURVA = 120;
// Lo que identifica a un informe: sale del TEXTO que publica el bot (no de las imágenes), así que dos lecturas del mismo
// informe coinciden siempre. Si no coinciden, la hora apuntó a otro informe y no se toca nada.
const CLAVES_DEL_INFORME = ['sesgo', 'objetivo1', 'objetivo2', 'precio'];

const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);

// Bola 8 tal como la manda el lector de la PC → forma guardada. null si no trae ni sesgo ni objetivo.
function limpiarBola8(b8) {
  b8 = b8 && typeof b8 === 'object' ? b8 : {};
  if (b8.sesgo == null && b8.objetivo1 == null) return null;
  return {
    sesgo: SENTIMIENTOS.includes(b8.sesgo) ? b8.sesgo : null,
    fuerza: num(b8.fuerza), objetivo1: num(b8.objetivo1), objetivo2: num(b8.objetivo2),
    calls: num(b8.calls), puts: num(b8.puts), precio: num(b8.precio),
    curva: Array.isArray(b8.curva)
      ? b8.curva.slice(0, MAX_PUNTOS_CURVA).map((x) => [num(x && x[0]), num(x && x[1])]).filter((x) => x[0] !== null && x[1] !== null) : [],
  };
}

const mismoInforme = (guardada, nueva) => CLAVES_DEL_INFORME.every((k) => (guardada[k] ?? null) === (nueva[k] ?? null));

// registros: las lecturas del día (como las guarda el servidor). lecturas: [{at, bola8}] releídas.
// Cada lectura se busca por su hora (`at` hasta los segundos, sin la zona) y SOLO completa el registro si:
//   · trae informe y curva, · el registro ya tiene esa Bola 8 pero SIN curva, · es el mismo informe (CLAVES_DEL_INFORME).
// Nunca agrega registros ni pisa una curva que ya existe (por eso repetir la misma llamada no cambia nada).
// Devuelve { registros (nuevos, sin mutar los de entrada), completadas: [hora], descartadas: [{at, motivo}] }.
function completarCurvas(registros, lecturas) {
  const lista = Array.isArray(registros) ? registros : [];
  const porHora = new Map();   // si una hora viene repetida vale la última
  for (const l of Array.isArray(lecturas) ? lecturas : []) {
    if (l && typeof l.at === 'string' && l.at.length >= 19) porHora.set(l.at.slice(0, 19), l);   // «AAAA-MM-DDThh:mm:ss» como mínimo
  }
  const completadas = [], descartadas = [], vistas = new Set();
  const nuevos = lista.map((r) => {
    if (!r || typeof r !== 'object') return r;
    const hora = String(r.at || '').slice(0, 19);
    const l = porHora.get(hora);
    if (!l) return r;
    vistas.add(hora);
    const nueva = limpiarBola8(l.bola8);
    const motivo = !nueva ? 'la lectura no trae el informe'
      : !nueva.curva.length ? 'la lectura no trae curva'
      : !r.bola8 ? 'el registro guardado no tiene Bola 8'
      : (r.bola8.curva || []).length ? 'ya tiene curva'
      : !mismoInforme(r.bola8, nueva) ? 'no es el mismo informe (sesgo, objetivos o precio distintos)'
      : null;
    if (motivo) { descartadas.push({ at: hora, motivo }); return r; }
    completadas.push(hora);
    return { ...r, bola8: { ...r.bola8, curva: nueva.curva } };
  });
  for (const hora of porHora.keys()) if (!vistas.has(hora)) descartadas.push({ at: hora, motivo: 'no hay ningún registro con esa hora' });
  return { registros: nuevos, completadas, descartadas };
}

module.exports = { limpiarBola8, completarCurvas, mismoInforme, CLAVES_DEL_INFORME };
