// Señal 15m / 2m (Alejandro): función ÚNICA compartida por la hoja Discord data (navegador) y el servidor (prueba de fondeo demo).
// 29-nov: se sacó de hiro.html para que el servidor ejecute exactamente la misma fórmula. Cualquier cambio de la señal va AQUÍ.
const MARGEN20_ATR = 0.3, MARGEN20_DESDE = '2026-12-04';   // margen del toque de la EMA20 de 2m (ver Paso 3)
const CRUCE2M_DESDE = '2026-12-07';   // desde este día el gatillo exige las EMAs de 2m cruzadas a favor (ver Paso 4)
function senalAlejandro(velas, opts = {}) {
  const { gammaEn = () => null, desde = 600, hasta = 900, cerrada = null, MAX_IMP = 3, TOQUE15 = 3, TOL15 = 0.25, EXT15 = 1, filtro15 = true, ANULA = 2, ini = 570, fin: finSes = 960 } = opts;
  // 1-dic: ini / fin = sesión en minutos del reloj de las velas (por defecto 9:30–16:00 del SPX). El MES de noche usa un reloj de
  // sesión propio (minutos desde las 6 pm) con ini 0 y fin 1380; para el SPX nada cambia.
  const mm = (h) => +h.slice(0, 2) * 60 + +h.slice(3, 5);
  const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const agrupa = (p) => {
    const out = [];
    for (const v of velas) {
      const m = mm(v.hora); if (m < ini || m >= finSes) continue;
      const k = ini + Math.floor((m - ini) / p) * p, u = out[out.length - 1];
      if (u && u.dia === v.dia && u.k === k) { u.h = Math.max(u.h, v.h); u.l = Math.min(u.l, v.l); u.c = v.c; u.ult = m; }
      else out.push({ dia: v.dia, k, fin: k + p, o: v.o, h: v.h, l: v.l, c: v.c, ult: m });
    }
    return out;
  };
  const emas = (arr) => {   // EMA 10 / 20 continuas entre días, como ta.ema de TradingView
    let a = null, b = null;
    for (const x of arr) { a = a == null ? x.c : (2 / 11) * x.c + (9 / 11) * a; b = b == null ? x.c : (2 / 21) * x.c + (19 / 21) * b; x.e10 = a; x.e20 = b; }
  };
  const TT = opts.TT || 15; const v15 = agrupa(TT), v2 = agrupa(2), vI = TT === 15 ? v15 : agrupa(15);   // vI: velas de 15 min para contar impulsos
  emas(v15); emas(v2); if (vI !== v15) emas(vI);
  // ATR 14 de 2m (Wilder)
  { let atr = null; v2.forEach((x, i) => { const pc = i ? v2[i - 1].c : x.c, tr = Math.max(x.h - x.l, Math.abs(x.h - pc), Math.abs(x.l - pc)); atr = atr == null ? tr : (atr * 13 + tr) / 14; x.atr = atr; }); }
  { let atr = null; v15.forEach((x, i) => { const pc = i ? v15[i - 1].c : x.c, tr = Math.max(x.h - x.l, Math.abs(x.h - pc), Math.abs(x.l - pc)); atr = atr == null ? tr : (atr * 13 + tr) / 14; x.atr = atr; }); }
  // fase de 15m de cada vela (definición exacta del documento)
  v15.forEach((x, i) => {
    const p = v15[i - 1];
    x.fase = !p ? 0 : x.c > x.e20 && x.e10 > x.e20 && x.e20 > p.e20 ? 2 : x.c < x.e20 && x.e10 < x.e20 && x.e20 < p.e20 ? 4 : 1;
  });
  // fractales de 15m (2 velas a cada lado); se conocen recién cuando cierran las 2 de la derecha
  const fr = [];
  for (let i = 2; i < v15.length - 2; i++) {
    const x = v15[i], a = [v15[i - 2], v15[i - 1], v15[i + 1], v15[i + 2]];
    if (a.every((y) => x.l < y.l)) fr.push({ tipo: 'bajo', p: x.l, conf: v15[i + 2] });
    if (a.every((y) => x.h > y.h)) fr.push({ tipo: 'alto', p: x.h, conf: v15[i + 2] });
  }
  const dias = [...new Set(velas.map((v) => v.dia))], hoy = opts.dia || dias[dias.length - 1];
  const orden = (x) => dias.indexOf(x.dia) * 1440 + x.fin;   // minuto absoluto de cierre
  const b15 = (x) => dias.indexOf(x.dia) * 1440 + ini + Math.floor((x.k - ini) / TT) * TT;   // vela de 15m (absoluta) a la que pertenece una vela de 2m
  const out = [];
  let estado = null, armC = null, armV = null, nC = 0, nV = 0, faseAnt = null, j = -1, jI = -1, inicioFase = null, impC = null, impV = null, okC = false, okV = false, ultC = null, ultV = null;
  for (let i = 1; i < v2.length; i++) {
    const x = v2[i], p = v2[i - 1];
    if (x.dia !== hoy) continue;
    if (cerrada && !cerrada(x)) break;   // la vela de 2m que todavía se está formando no cuenta
    const t = orden(x);
    while (j + 1 < v15.length && orden(v15[j + 1]) <= t) j++;
    const m15 = v15[j], m15p = v15[j - 1]; if (!m15 || !m15p) continue;
    const fase = m15.fase;
    x.r15 = m15.e10;   // EMA10 de la última vela CERRADA de 15m cuando cerró esta vela de 2m (para ver toques de 15m vela a vela)
    if (fase !== faseAnt) { nC = 0; nV = 0; armC = null; armV = null; impC = null; impV = null; ultC = null; ultV = null; faseAnt = fase; inicioFase = orden(m15); }   // el impulso de 2m (okC/okV) NO se borra: puede venir de antes de que 15m confirme la fase (19-nov 10:40–11:00)
    const atr = x.atr || 1, zona = 0.8 * atr;
    // 3-dic, noche (Guillermo: "pongámoslo a 0.3 ATR"): el retroceso cuenta como toque de la EMA20 de 2m si llega a 0,3 ATR o menos
    // de ella (20:12 del 3-dic: le faltaron 0,94 pts y no hubo compra). Desde el día 2026-12-04 (en el MES, la sesión que arranca a
    // las 6 pm del 3-dic); los días anteriores conservan el toque exacto para no reescribir lo ya simulado.
    const m20 = x.dia >= MARGEN20_DESDE ? MARGEN20_ATR * atr : 0;
    // Paso 3: el retroceso (compra) / rebote (venta) hasta la EMA10 de 2m arma el gatillo
    // 29-nov (Guillermo: "sin pullback no hay entrada"): retroceso = la vela ya NO hace máximos nuevos (su máximo queda bajo
    // el de las 5 velas anteriores) y llega a la zona de la EMA10 (a menos de 0,8 ATR). Espejo para la venta.
    const prev5 = v2.slice(Math.max(0, i - 5), i).filter((y) => y.dia === x.dia);
    const maxP = prev5.length ? Math.max(...prev5.map((y) => y.h)) : Infinity, minP = prev5.length ? Math.min(...prev5.map((y) => y.l)) : -Infinity;
    const retrocede = prev5.length >= 2 && x.h < maxP, rebota = prev5.length >= 2 && x.l > minP;
    // 29-nov (Guillermo, 23-nov 11:48 → "la entrada sería a las 12:04"; documento: "impulso, retroceso para tomar liquidez, impulso"):
    // el pullback se arma SOLO después de un IMPULSO de 2m = vela que cierra fuera de las dos EMAs con máximo (mínimo) nuevo de 5 velas
    // (tras una señal, además, sobre el máximo de esa señal). Una vela que cierra a más de ANULA (2) ATR del otro lado de la EMA20 no es
    // pullback sino ruptura (23-nov 11:40: 3,3 ATR); el 20-nov 9:58 el rebote llegó a 1,5 ATR y fue un pullback profundo válido.
    // el impulso se compara contra las 5 velas anteriores AUNQUE sean del día previo: un gap de apertura también es impulso (20-nov 9:30)
    const ant5 = v2.slice(Math.max(0, i - 5), i), maxA = Math.max(...ant5.map((y) => y.h)), minA = Math.min(...ant5.map((y) => y.l));
    if (ant5.length >= 2 && x.c > Math.max(x.e10, x.e20) && x.h > maxA && (impC == null || x.h > impC)) { okC = true; impC = null; }
    if (ant5.length >= 2 && x.c < Math.min(x.e10, x.e20) && x.l < minA && (impV == null || x.l < impV)) { okV = true; impV = null; }
    if (fase === 2 && okC) { if (retrocede && x.l <= x.e10 + zona) armC = armC || { desde: x.k, cruzo: false, min: x.l, kMin: x.k }; if (armC) { armC.cruzo = armC.cruzo || x.c < x.e10; armC.t20 = armC.t20 || x.l <= x.e20 + m20; if (x.l < armC.min) { armC.min = x.l; armC.kMin = x.k; } } }
    if (fase === 4 && okV) { if (rebota && x.h >= x.e10 - zona) armV = armV || { desde: x.k, cruzo: false, max: x.h, kMax: x.k }; if (armV) { armV.cruzo = armV.cruzo || x.c > x.e10; armV.t20 = armV.t20 || x.h >= x.e20 - m20; if (x.h > armV.max) { armV.max = x.h; armV.kMax = x.k; } } }
    // 2-dic (Guillermo, MES 8:00–8:12: "a las 8:15 hubo una entrada clarísima"): la caída de 8:00 cerró a más de 2 ATR bajo la EMA20 de
    // 2m pero rebotó justo en la EMA10 de 15 min (retroceso de libro) y la regla borró la entrada. Ahora el quiebre solo anula si el cierre
    // queda TAMBIÉN del otro lado de la EMA10 de la última vela cerrada de 15 min.
    while (jI + 1 < vI.length && orden(vI[jI + 1]) <= t) jI++;
    const e10I = vI[jI] ? vI[jI].e10 : null;
    if (x.c < x.e20 - ANULA * atr && (e10I == null || x.c < e10I)) { armC = null; okC = false; }
    if (x.c > x.e20 + ANULA * atr && (e10I == null || x.c > e10I)) { armV = null; okV = false; }
    // Paso 4: el gatillo, con la vela de 2m CERRADA saliendo de las EMAs hacia el lado de 15m
    // 29-nov (Guillermo, 16-nov 11:36: "ahí no ha hecho pullback"): la vela del gatillo cierra a no más de 1 ATR de la EMA10. Una vela
    // que cruza las EMAs y cierra más lejos (16-nov 11:36: 1,2 ATR, rango 1,9 ATR) es el IMPULSO, no el gatillo: se espera su pullback.
    // 29-nov (Guillermo, 17-nov 12:46): también vale la vela de RECHAZO: su mecha tocó la EMA10 y cerró fuera de las DOS EMAs
    // (del lado de la tendencia), aunque sea de otro color. Se entra a su cierre = inicio de la vela siguiente.
    if (x.dia === hoy) estado = { hm: hm(x.k), fin: x.fin, fase, c: x.c, e10: x.e10, e20: x.e20, atr, ph: x.h, pl: x.l,
      armC: armC && { ...armC }, armV: armV && { ...armV }, impC, impV, okC, okV, n15: m15, nC, nV };
    let lado = null, gat = null;
    // 2-dic (Guillermo, venta 5m de las 10:38: "el precio no ha superado las dos EMAs"): el retroceso tiene que TOCAR la EMA20 de 2m
    // (compra: mínimo ≤ EMA20; venta: máximo ≥ EMA20). Antes bastaba acercarse a la EMA10 y un rebote corto contaba como pullback.
    // 4-dic (Guillermo: "hay que exigir que las EMAs se crucen"; viernes, norma 2): desde el día 2026-12-07 (en el MES, la sesión que
    // arranca a las 6 pm del domingo 6-dic) el gatillo exige además la EMA10 de 2m del lado de la señal (compra: EMA10 > EMA20; venta:
    // EMA10 < EMA20) en la vela del gatillo; si no, el pullback sigue armado y se espera el cruce. Los días anteriores no cambian.
    // Estudio previo (scripts/estudio_cruce_2m.js, 20-nov a 4-dic): las señales sin cruce dieron mejor resultado; decisión de Guillermo.
    const cruce = x.dia >= CRUCE2M_DESDE;
    if (fase === 2 && armC && armC.t20 && armC.desde < x.k && (!cruce || x.e10 > x.e20) && x.c > x.e10 && ((x.c > x.o && x.c > p.c) || (x.l <= x.e10 && x.c > Math.max(x.e10, x.e20))) && x.c - x.e10 <= 1 * atr) { lado = 'C'; gat = p.c < p.e10 ? 'cruce' : 'rechazo'; }
    if (fase === 4 && armV && armV.t20 && armV.desde < x.k && (!cruce || x.e10 < x.e20) && x.c < x.e10 && ((x.c < x.o && x.c < p.c) || (x.h >= x.e10 && x.c < Math.min(x.e10, x.e20))) && x.e10 - x.c <= 1 * atr) { lado = 'V'; gat = p.c > p.e10 ? 'cruce' : 'rechazo'; }
    if (!lado) continue;
    // 29-nov (Guillermo: "en 15 minutos la salida debe ser también saliendo de la EMA para así evitar que se devuelva"):
    // 15m también tiene que venir de su EMA10: alguna de las últimas TOQUE15 velas cerradas de 15m, o la que se está formando,
    // la tocó (± TOL15 ATR de 15m), y el cierre del gatillo queda del lado de la tendencia a no más de EXT15 ATR de 15m de esa EMA.
    // Si no, el precio va extendido en 15m (suele devolverse) y no hay señal; el pullback de 2m sigue armado.
    const a15 = m15.atr || atr, tol15 = TOL15 * a15;
    let toca15 = false;
    const ult = lado === 'C' ? ultC : ultV;
    if (ult == null) {   // primera entrada de la fase
      // 29-nov (Guillermo, 18-nov 13:48: "la vela de 15 min no está saliendo de EMAs"): el toque cuenta solo si esa vela de 15m ya
      // estaba en la fase de la señal. El cruce que recién cambia la tendencia (13:00 abajo, 13:15 cruza) no es un pullback.
      for (let q = Math.max(0, j - TOQUE15 + 1); q <= j; q++) { const y = v15[q]; if (y.dia === x.dia && y.fase === fase && (lado === 'C' ? y.l <= y.e10 + tol15 : y.h >= y.e10 - tol15)) toca15 = true; }
      if (!toca15) for (const y of v2) { if (y.dia !== x.dia || y.k < m15.fin || y.k > x.k) continue; if (lado === 'C' ? y.l <= m15.e10 + tol15 : y.h >= m15.e10 - tol15) { toca15 = true; break; } }
    } else {
      // 29-nov (Guillermo, 18-nov +1 10:44: "en 15 minutos no sale de las EMAs"): cada re-entrada necesita SU PROPIO toque de la
      // EMA10 de 15m DESPUÉS de la entrada anterior. Un toque de 15m da para una sola entrada.
      // el toque nuevo tiene que estar en una vela de 15m POSTERIOR a la de la entrada anterior (si no, la vela de 2m que sigue a una
      // entrada pegada a la EMA ya contaba como "toque": 18-nov 10:30 → 10:44)
      for (let q = i; q >= 0; q--) { const y = v2[q]; if (b15(y) <= ult) break; if (y.r15 != null && (lado === 'C' ? y.l <= y.r15 + tol15 : y.h >= y.r15 - tol15)) { toca15 = true; break; } }
    }
    const dist15 = lado === 'C' ? x.c - m15.e10 : m15.e10 - x.c, sale15 = dist15 > 0 && dist15 <= EXT15 * a15;
    const aplica15 = filtro15 === true || (filtro15 === 'reentradas' && (lado === 'C' ? nC : nV) > 0 && x.fin >= desde && x.fin <= hasta);
    if (aplica15 && !(toca15 && sale15)) { if (estado) estado.bloq15 = { lado, toca15, dist15, a15, e10: m15.e10 }; continue; }
    const arm = lado === 'C' ? armC : armV;
    if (lado === 'C') { armC = null; impC = x.h; okC = false; ultC = b15(x); } else { armV = null; impV = x.l; okV = false; ultV = b15(x); }
    // impulso en que va la tendencia (2-dic, Guillermo: "la terminación del impulso es cuando en 5 minutos el precio toca la EMA 10,
    // ahí se lee un retroceso; si el precio continúa en ese esquema empieza un segundo impulso hasta que haga pullback a la EMA 10
    // nuevamente, y así sucesivamente"; luego: "usa la de 15 minutos": con la de 5 min una noche en escalera daba 9 impulsos): sobre
    // las velas de 15 min CERRADAS desde que empezó la fase, cada toque de la EMA10 de 15m (mínimo ≤ EMA10 en compra, máximo ≥ EMA10
    // en venta) que llega después de al menos una vela despegada cierra un impulso y abre el siguiente. Antes: fractales de 15m.
    let n = 1, lejos = false;
    for (const y of vI) { const o = orden(y); if (o <= inicioFase - TT) continue; if (o > t) break; if (lado === 'C' ? y.l <= y.e10 : y.h >= y.e10) { if (lejos) { n++; lejos = false; } } else lejos = true; }
    // 3-dic (Guillermo: "5 impulsos en 5 minutos, contados en temporalidad de 5 minutos, y 3 impulsos en temporalidad de 15 minutos
    // contados en 15 minutos; en esos impulsos entramos con A y B de manera automática"): nTT = el mismo conteo sobre las velas de la
    // PROPIA temporalidad de la señal (toques de su EMA10). En 15m da lo mismo que n; en 5m se cuenta en 5m.
    let nTT = 1; lejos = false;
    for (const y of v15) { const o = orden(y); if (o <= inicioFase - TT) continue; if (o > t) break; if (lado === 'C' ? y.l <= y.e10 : y.h >= y.e10) { if (lejos) { nTT++; lejos = false; } } else lejos = true; }
    if (x.fin < desde || x.fin > hasta) continue;   // 30 min después de la apertura y nada nuevo después de las 3 pm (29-nov, Guillermo: "ampliemos hasta las 3 pm como la última entrada viable"; antes 2 pm)
    const orden_ = lado === 'C' ? ++nC : ++nV;   // 1 = entrada; 2, 3… = re-entradas (piramidar) en pullbacks nuevos
    // puntaje SOLO de acción de precio (29-nov, Guillermo: "quitemos la gamma de la acción de precio"):
    // fase 60 · estructura 20 · EMAs alineadas y no extendidas 20. La gamma queda informativa y pasa a la confirmación con Discord.
    const g = gammaEn(x.dia, x.fin);
    let ptsG = 0, txtG = 'sin dato de gamma';
    if (g && g.flip) {
      const sobre = (g.spot ?? x.c) >= g.flip;
      ptsG = lado === 'C' ? (g.regimen === 'POSITIVO' || sobre ? 1 : 0) : (!sobre ? 1 : 0);   // 1 = a favor (no suma al puntaje)
      txtG = `${g.fuente || ''} gamma ${g.regimen === 'NEGATIVO' ? '−' : '+'} · precio ${sobre ? 'sobre' : 'bajo'} el flip ${Math.round(g.flip)}`;
    }
    const conf = fr.filter((f) => orden(f.conf) <= t);
    const bajos = conf.filter((f) => f.tipo === 'bajo').slice(-2), altos = conf.filter((f) => f.tipo === 'alto').slice(-2);
    const hl = bajos.length === 2 && bajos[1].p > bajos[0].p, lh = altos.length === 2 && altos[1].p < altos[0].p;
    const ptsE = (lado === 'C' ? hl : lh) ? 20 : 0;
    const ext = Math.max(Math.abs(m15.c - m15.e10), Math.abs(m15.c - m15.e20)) / m15.c;
    const pend = lado === 'C' ? m15.e10 > m15p.e10 : m15.e10 < m15p.e10;
    const ptsA = pend && ext <= 0.015 ? 20 : 0;
    const pts = 60 + ptsE + ptsA;
    const stop = lado === 'C' ? (bajos[1] ? bajos[1].p : null) : (altos[1] ? altos[1].p : null);
    out.push({ dia: x.dia, hm: hm(x.k), fin: x.fin, lado, gatillo: gat, n, nTT, reloj: ini === 0 ? 'mes' : 'spx', pts, fuerte: pts > 80, maduro: n > MAX_IMP, reentrada: orden_ > 1, orden: orden_,
      c: x.c, det: { e10_2: x.e10, e20_2: x.e20, atr, e10_15: m15.e10, e20_15: m15.e20, vela15: hm(m15.k), ptsG, txtG, ptsE, hl: lado === 'C' ? hl : lh, ptsA, ext, pend, stop, retroceso: lado === 'C' ? arm.min : arm.max, hmRetroceso: hm(lado === 'C' ? arm.kMin : arm.kMax), hmDesde: hm(arm.desde), cruzo: arm.cruzo, dist15, a15 } });
  }
  out.estado = estado;
  return out;
}
// ¿señal de tendencia madura? (la regla no la cuenta: se ve en gris, A y B no la toman, C puede aprobarla)
// 15 min: desde la 4.ª señal de la fase o desde el 4.º impulso. 5 min (2-dic, Guillermo: "en 5 minutos hablemos de 5 entradas en la
// misma dirección, la sexta la marcamos como madura; en 15 minutos mantenemos 3 impulsos"): desde la 6.ª señal de la fase.
// 3-dic: desde la sesión de día del 3-dic (señales del SPX desde las 9:30; las de noche desde la noche siguiente) la madurez se mide
// SOLO por impulsos de la propia temporalidad: 5m madura desde el 6.º impulso de 5m, 15m desde el 4.º impulso de 15m. Lo anterior
// (por número de señal) queda para las señales previas, para no reescribir lo ya operado.
const IMP_MAX_TT = { 5: 5, 15: 3 };
const reglaImpulsosTT = (s) => s.nTT != null && (s.dia > '2026-12-03' || (s.dia === '2026-12-03' && s.reloj === 'spx'));
function esMaduraTT(s, tt) {
  if (reglaImpulsosTT(s)) return s.nTT > (IMP_MAX_TT[tt] || 3);
  return tt === 5 ? !!(s.reentrada && s.orden > 5) : !!(s.maduro || (s.reentrada && s.orden > 3));
}
if (typeof module !== 'undefined' && module.exports) module.exports = { senalAlejandro, esMaduraTT };
