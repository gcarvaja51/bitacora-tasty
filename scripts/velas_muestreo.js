'use strict';
// ── Velas de 1 minuto armadas leyendo un gráfico de resolución mayor (2026-12-28) ─────────────────────────────────────────────
// Guillermo: "cuando tasty se caiga, tu haces lo necesario para que mes y mnq te traigan informacion de 1 minuto... que no dependa
// de mi". TradingView tiene el MES y el MNQ de CME en tiempo real, pero el MES no está a 1 minuto en ningún gráfico (lo tiene a 2 y
// 5). Abrir una pestaña propia salió mal el 28-dic: la página «New tab» de TradingView Desktop cargó la plantilla elegida en la
// pestaña ACTIVA y reemplazó la del MES (se perdió la conexión de Tradovate). Así que no se toca nada de TradingView: se LEE cuatro
// veces por segundo (diez veces por segundo en el segundo alrededor de cada cambio de minuto) la vela en curso del gráfico del
// mismo contrato con la resolución más chica, y con eso se arman las velas de 1 minuto:
//   · el minuto en que EMPIEZA una vela grande es exacto: todo lo operado en ese minuto está en ella (apertura, máximo, mínimo y
//     volumen de la vela grande). Ojo: al empezar el minuto TradingView sigue mostrando la vela anterior hasta que entra la
//     primera operación; la vela nueva se toma en cuanto aparece.
//   · en los demás minutos: la apertura es el precio de la primera lectura en que hubo operaciones (más volumen, otro precio u otro
//     extremo); el máximo y el mínimo, cada precio leído y cada vez que el máximo (o el mínimo) de la vela grande sube (o baja) entre
//     dos lecturas; el volumen, lo que creció el de la vela grande. Un máximo que no supera al de la vela grande solo se ve si cayó
//     en una lectura. Medido el 28-dic con lecturas cada 0,5 s contra las velas de dxLink: MES desde su gráfico de 2 min, todo a
//     1 tick o menos; MNQ desde el de 5 min, hasta 5 ticks (se mueve más rápido).
//   · cierre: el último precio leído en el minuto.
// Solo se entregan velas «completas»: con operaciones (un minuto sin operaciones no tiene vela, como en dxLink), última lectura en el
// último 1,5 s y, salvo el minuto exacto, primera lectura en el primer 1,5 s, sin huecos de más de 3 s entre lecturas y sin una
// vela grande que haya empezado sin verla (sus extremos podrían ser de otro minuto).
function crearAgregador({ guardarMs = 12 * 3600e3 } = {}) {
  const velas = new Map();   // t (ms) → { t, o, h, l, c, v, n, primera, ultima, hueco, dudosa, opero, exacto }, en orden de t
  let cur = null, ult = null, ultAhora = 0;
  function cerrar() {
    if (!cur) return;
    velas.set(cur.t, cur);
    const corte = cur.t - guardarMs;
    for (const k of velas.keys()) { if (k < corte) velas.delete(k); else break; }
    cur = null;
  }
  // ahora: ms de la lectura · b: [t seg, apertura, máximo, mínimo, cierre, volumen] de la vela en curso del gráfico
  function muestra(ahora, b) {
    if (!Array.isArray(b) || b.length < 5 || ![b[1], b[2], b[3], b[4]].every((x) => typeof x === 'number' && x > 0)) return;
    const tb = b[0] * 1000, vol = +b[5] || 0;
    // si el reloj del PC va un poco atrás, la vela nueva puede llegar «antes» de que empiece el minuto: manda la vela
    const m0 = Math.max(Math.floor(ahora / 60000) * 60000, tb);
    if (cur && cur.t !== m0) cerrar();
    const nueva = !ult || ult.t !== b[0];   // primera lectura de esta vela grande
    if (!cur) {
      cur = { t: m0, o: b[4], h: b[4], l: b[4], c: b[4], v: 0, n: 0, primera: ahora - m0, ultima: ahora - m0, hueco: 0, opero: false, exacto: false,
        // la lectura anterior fue hace más de 1,5 s: lo que pasó desde entonces pudo ser del minuto anterior
        dudosa: !!ult && ahora - ultAhora > 1500 };
    } else cur.hueco = Math.max(cur.hueco, ahora - ultAhora);
    if (tb === m0) {   // la vela grande empezó en este minuto: exacto
      cur.o = b[1]; cur.h = b[2]; cur.l = b[3]; cur.v = vol; cur.opero = true; cur.exacto = true;
    } else if (nueva) cur.dudosa = true;   // una vela grande que empezó antes de este minuto y no la vi empezar
    else if (vol > ult.v || b[4] !== ult.c || b[2] > ult.h || b[3] < ult.l) {   // hubo operaciones desde la lectura anterior
      if (!cur.opero) { cur.o = b[4]; cur.h = b[4]; cur.l = b[4]; cur.opero = true; }
      if (b[2] > ult.h) cur.h = Math.max(cur.h, b[2]);
      if (b[3] < ult.l) cur.l = Math.min(cur.l, b[3]);
      cur.v += Math.max(0, vol - ult.v);
    }
    if (cur.opero) { cur.h = Math.max(cur.h, b[4]); cur.l = Math.min(cur.l, b[4]); cur.c = b[4]; }
    cur.n++; cur.ultima = ahora - m0;
    ult = { t: b[0], h: b[2], l: b[3], c: b[4], v: vol }; ultAhora = ahora;
  }
  // [t ms, o, h, l, c, vol] de las velas completas posteriores a `desde`
  function completas(desde = 0, ahora = Date.now()) {
    if (cur && ahora >= cur.t + 62000) cerrar();   // dejó de haber lecturas: el minuto en curso ya no se completa
    const out = [];
    for (const x of velas.values()) {
      if (x.t > desde && x.opero && !x.dudosa && x.ultima >= 58500 && (x.exacto || (x.primera <= 1500 && x.hueco <= 3000))) out.push([x.t, x.o, x.h, x.l, x.c, x.v]);
    }
    return out;
  }
  // otra fuente (otro gráfico): no se mezclan lecturas de dos gráficos en el mismo minuto
  function reiniciar() { cerrar(); ult = null; }
  return { muestra, completas, reiniciar, velas };
}

// segundos de pausa entre lecturas: 0,1 s en el segundo y medio alrededor del cambio de minuto, 0,25 s el resto
function pausaMs(ahora = Date.now()) { const s = ahora % 60000; return s > 58800 || s < 400 ? 100 : 250; }

// '/MESH27:XCME' (contrato del servidor) → 'CME_MINI:MESH2027' (símbolo de TradingView)
function simboloTV(contrato) {
  const m = /^\/?(MES|MNQ)([FGHJKMNQUVXZ])(\d{2})(?::|$)/.exec(String(contrato || ''));
  return m ? `CME_MINI:${m[1]}${m[2]}20${m[3]}` : null;
}
// resolución de TradingView → minutos ('2' → 2, '1D' → 1440); segundos, ticks o rangos → null
function minutosRes(r) {
  const s = String(r || ''), m = /^(\d*)([DWM]?)$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const n = m[1] ? +m[1] : 1;
  return m[2] === 'D' ? n * 1440 : m[2] === 'W' ? n * 10080 : m[2] === 'M' ? n * 43200 : n;
}

module.exports = { crearAgregador, pausaMs, simboloTV, minutosRes };
