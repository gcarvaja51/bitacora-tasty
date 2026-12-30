'use strict';
// Fallos de la API de Anthropic del servidor y su aviso (30-dic-2026).
//
// Origen: el 29-dic se agotó el saldo prepago de la API (la concesión única de USD 5 de marzo) y todas las lecturas con IA del servidor
// —el mapa de Pipe, las fotos de Alejandro, sus niveles, los rolls de Sigma— empezaron a fallar con «400 Your credit balance is too low».
// Nadie se enteró: la foto del mapa de esa noche se dio por «ilegible» a los 3 intentos (6 minutos) y se perdió, y el mapa de la sesión
// del 30-dic no estuvo hasta que Guillermo preguntó. Este módulo arregla dos cosas:
//   1. clasificar(e): separa lo que es culpa del SERVICIO (sin saldo, cuenta, llave, modelo, límite, caída, red) de lo que es culpa del
//      CONTENIDO (la imagen no se pudo leer, el modelo se negó, la respuesta no era JSON). Lo del servicio no es culpa de la foto: no se
//      cuenta como «ilegible», se reintenta.
//   2. crearAvisador(...): ntfy cuando el servicio falla y cuando vuelve, sin repetirse a cada intento.
// Solo avisa y clasifica: no reintenta nada por sí mismo (el reintento de cada lectura es de quien la hace).
const fs = require('fs');
const path = require('path');
const calendario = require('./calendario_nyse');

/**
 * PURA. ¿El error de una llamada a la API de Anthropic es del SERVICIO o del CONTENIDO?
 * Devuelve { motivo, urgente } si es del servicio, o null si es del contenido (o no se reconoce).
 *   urgente = hay que hacer algo a mano (reponer saldo, cambiar la llave): se avisa de inmediato.
 *   no urgente = puede ser un tropiezo de minutos (límite, caída, red): se avisa solo si dura más de 15 minutos.
 * Un error propio de la lectura (`contenido: true`: la IA se negó, la respuesta no era JSON) es siempre del contenido.
 */
function clasificar(e) {
  if (!e || e.contenido) return null;
  const st = Number(e.status) || 0;
  const msg = `${e.message || ''} ${e.apiMessage || ''}`;
  if (st === 400) {
    if (/credit balance|too low|purchase credits/i.test(msg)) return { motivo: 'sin_credito', urgente: true };
    if (/usage limit|spend limit|(organization|account|workspace).{0,60}(disabled|suspended)|billing/i.test(msg)) return { motivo: 'cuenta', urgente: true };
    return null;   // otro 400 (imagen inválida…): es de la foto
  }
  if (st === 401 || st === 403) return { motivo: 'llave', urgente: true };
  if (st === 404) return { motivo: 'modelo', urgente: true };
  if (st === 429) return { motivo: 'limite', urgente: false };
  if (st === 408 || st === 409 || st >= 500) return { motivo: 'caida', urgente: false };   // 529 = sobrecargada
  if (st) return null;   // 413, 422…: de la foto
  // Sin código HTTP: ¿no hay llave, o falló la conexión?
  if (/Could not resolve authentication/i.test(msg)) return { motivo: 'llave', urgente: true };
  const nombre = String(e.name || (e.constructor && e.constructor.name) || '');
  const causa = `${e.code || ''} ${(e.cause && e.cause.code) || ''} ${(e.cause && e.cause.message) || ''}`;
  if (/APIConnection|APIUserAbort/i.test(nombre) || /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|UND_ERR|fetch failed|socket hang up/i.test(`${msg} ${causa}`)) {
    return { motivo: 'red', urgente: false };
  }
  return null;
}

const ESPERA_TRANSITORIO_MS = 15 * 60 * 1000;   // un límite, una caída o la red caída avisan solo pasados 15 min
const CADA_MS = 4 * 3600 * 1000;                // y mientras siga, se repite cada 4 h, solo de día
const diurnoET = (t) => { const m = calendario.minutosET(new Date(t)); return m >= 7 * 60 && m < 22 * 60; };

const TEXTOS = {
  sin_credito: ['⚠️ Se acabó el saldo de la API de Anthropic', 'Las lecturas con IA están paradas ({o}). Hay que reponer saldo en la consola de Anthropic (Facturación). Lo que quedó pendiente se lee solo apenas haya saldo.'],
  cuenta: ['⚠️ La cuenta de la API de Anthropic no deja usarla', 'Llegó a su límite de uso o está suspendida ({o}). Revisar la consola de Anthropic. Lo pendiente se lee solo cuando se arregle.'],
  llave: ['⚠️ La API de Anthropic rechazó la llave del servidor', 'La clave ANTHROPIC_API_KEY de Railway está vencida, borrada o sin permiso ({o}). Hay que revisarla.'],
  modelo: ['⚠️ La API de Anthropic no encuentra el modelo', 'El modelo configurado ya no existe o no está disponible ({o}). Hay que cambiarlo.'],
  limite: ['⚠️ La API de Anthropic está limitando las peticiones', 'Lleva más de 15 minutos respondiendo «demasiadas peticiones» ({o}). Se reintenta sola.'],
  caida: ['⚠️ La API de Anthropic no responde', 'Lleva más de 15 minutos con errores del servicio de Anthropic ({o}). Se reintenta sola.'],
  red: ['⚠️ El servidor no logra conectar con la API de Anthropic', 'Lleva más de 15 minutos sin conexión ({o}). Se reintenta sola.'],
};

/**
 * Avisador con memoria en disco (sobrevive a un despliegue). `enviar({title, message})` manda el ntfy (lo pone el servidor; un error ahí
 * nunca sube). Un INCIDENTE es una racha de fallos del mismo motivo; el aviso sale una vez al empezar (los urgentes de inmediato, los
 * demás a los 15 min), se repite cada 4 h solo entre las 7:00 y las 22:00 ET, y al volver la API sale un «✅» una sola vez.
 */
function crearAvisador({ archivo, enviar, ahora = () => Date.now(), diurno = diurnoET, log = () => {} }) {
  let st = null;
  const cargar = () => { if (!st) { try { st = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { st = {}; } } return st; };
  const guardar = () => {
    try { fs.mkdirSync(path.dirname(archivo), { recursive: true }); fs.writeFileSync(archivo, JSON.stringify(st, null, 2)); }
    catch (e) { log(`no se pudo guardar ${archivo}: ${e.message}`); }
  };
  const mandar = (m) => { try { const p = enviar(m); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { log(`ntfy falló: ${e.message}`); } };
  const lista = (inc) => (inc.origenes && inc.origenes.length ? inc.origenes.join(', ') : 'lecturas con IA');

  /** Un fallo del servicio ya clasificado (`c` = salida de clasificar). Devuelve true si mandó el aviso. */
  function fallaClasificada(c, origen) {
    const s = cargar(), t = ahora();
    let cambio = false;
    if (!s.incidente || s.incidente.motivo !== c.motivo) { s.incidente = { motivo: c.motivo, desde: t, ultimoAviso: 0, avisos: 0, origenes: [] }; cambio = true; }
    const inc = s.incidente;
    if (origen && !inc.origenes.includes(origen)) { inc.origenes.push(origen); cambio = true; }
    const espera = c.urgente ? 0 : ESPERA_TRANSITORIO_MS;
    let manda = false;
    if (t - inc.desde >= espera) manda = !inc.ultimoAviso || (t - inc.ultimoAviso >= CADA_MS && diurno(t));
    if (manda) {
      inc.ultimoAviso = t; inc.avisos += 1; cambio = true;
      const [titulo, cuerpo] = TEXTOS[c.motivo] || TEXTOS.caida;
      mandar({ title: titulo, message: cuerpo.replace('{o}', lista(inc)) });
    }
    if (cambio) guardar();
    return manda;
  }

  /** Un error crudo de la API: lo clasifica y, si es del servicio, lo anota y avisa. Devuelve la clasificación o null. */
  function falla(e, origen) {
    const c = clasificar(e);
    if (c) fallaClasificada(c, origen);
    return c;
  }

  /** Una llamada a la API salió bien: si había un incidente lo cierra (y, si se había avisado, manda el «✅»). */
  function recuperado(origen, detalle = '') {
    const s = cargar();
    if (!s.incidente) return false;
    const inc = s.incidente;
    s.incidente = null; guardar();
    if (inc.ultimoAviso) mandar({ title: '✅ La API de Anthropic volvió a responder', message: `${origen ? `Ya se pudo leer de nuevo con IA (${origen}).` : 'Ya responde de nuevo.'}${detalle ? `\n${detalle}` : ''}` });
    return true;
  }

  return { falla, fallaClasificada, recuperado, suelto: mandar, incidente: () => { const i = cargar().incidente; return i ? { ...i, origenes: [...i.origenes] } : null; } };
}

module.exports = { clasificar, crearAvisador, ESPERA_TRANSITORIO_MS, CADA_MS };
