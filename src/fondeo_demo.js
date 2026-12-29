'use strict';
// ── Prueba de fondeo DEMO (29-nov-2026, Guillermo: "organizar una plataforma similar a la de la prueba de fondeo y empezar a
// ejecutar trades... con los mismos parámetros, sin pagar la prueba por ahora") ──────────────────────────────────────────────
// Replica una evaluación MyFundedFutures Rapid EOD 50K con trades VIRTUALES de MES (5 USD por punto) sobre el precio del SPX:
// no manda órdenes a ningún bróker. Las entradas son las de la señal 15m/2m de la hoja Discord data, con la MISMA función
// (public/senal_alejandro.js). Dos cuentas en paralelo: A = señal principal 15m/2m; B = regla de la sombra (rango 9:30–10:00
// ≥ 40 pts → 15m/2m, si no 5m/2m).
// Reglas (oficiales MFFU + plan de la carpeta "prueba de fondeo"):
//   meta +3.000 · drawdown 2.000 EOD (el piso se fija al cierre y se rompe en cualquier momento del día) · consistencia 30 %
//   (mejor día ≤ 30 % de la ganancia) · 4 días mínimos · todo plano a las 3:55 pm (media jornada 12:55) · inactividad 7 días · límite diario 1.000
//   (add-on recomendado) · nuestro tope diario de ganancia +800 en evaluación · una posición a la vez (C: varias del mismo lado hasta 30 MES, 1-dic) · stop 20 / meta 11 pts.
// Diseño: cada día se RECALCULA entero desde las velas de 1 min (idempotente: un reinicio del servidor no pierde nada). Los días
// terminados se guardan en DATA_DIR/fondeo_demo.json; el día en curso se calcula en vivo para la página.
const { agruparPiernas, claveOperacion } = require('./agrupar_trades');
const fs = require('fs');
const path = require('path');
const { senalAlejandro, esMaduraTT } = require('../public/senal_alejandro.js');
const { sesionDe, msDeReal, realDeMs, contratoDe } = require('./mes');

const CONFIG = {
  saldoInicial: 50000, meta: 3000, drawdown: 2000, consistencia: 0.30, diasMin: 4,
  limiteDiario: 1000, topeDiario: 800, contratos: 2, usdPunto: 5, stopPts: 20, metaPts: null, comision: 1.9,   // MFFU, Futures Instrument List: MES "Total Cost Round Trip" $1,90 (1-dic; antes 1,5 estimada)
  colchon: 2100, retiroMin: 500, rangoSombra: 40,
  // 28-dic (Guillermo: "simulemos los retiros también"): ya fondeada, al cierre de cada día se retira todo lo que pase del colchón
  // si llega al mínimo de $500 (la escala de la clase de Emerson: ganancia 2.600 → retira 500 · 3.100 → 1.000 · 5.100 → 3.000), uno
  // por día (MFFU: cada 24 h); a Guillermo le llega el 90 %. No retroactivo: desde la sesión del 28-dic.
  retiros: { desde: '2026-12-28', reparto: 0.9 },
  // 1-dic (Guillermo: "el cierre de las posiciones debe ser a las 3:55 pm más tardar, para que no haya lío con la plataforma"):
  // plano a las 3:55 pm (MFFU liquida a las 4:10). En media jornada MFFU NO liquida y quema la cuenta: plano 5 min antes del cierre
  // de la bolsa (12:55). El día de MFFU va de 6 pm de la víspera a 4:10 pm (ahí se mide el saldo de cierre).
  planoNormal: '15:55', cierreAntesMin: 5, finDiaMFFU: '16:10',
  inactividadDias: 7,   // MFFU: al menos un trade cada 7 días calendario, en evaluación y fondeada
  // Noticias T1 (MFFU, News Trading Policy, calendario oficial 2026): en FONDEADA nada abierto ni órdenes de 2 min antes a 2 min
  // después. En evaluación están permitidas. Las de las 8:30 caen antes de nuestra primera entrada; las de las 2 pm no.
  // 28-dic: 2027 completo (Guillermo: "ok" a cargarlas; sin esto la regla dejaba de aplicar el 1-ene). Empleo y CPI del calendario
  // oficial del BLS (8:30, bls.gov/schedule/news_release/empSit.htm y cpi.htm); FOMC del calendario revisado de la Fed del 12-nov-2026
  // (decisión a las 2 pm del segundo día; el 26–27 de octubre es una reunión de estrategia sin decisión: no va); minutas FOMC a las
  // 2 pm, tres semanas después de cada decisión (la Fed no las publica por adelantado: confirmarlas al acercarse). Cuando se acerque
  // `noticiasT1Hasta`, la batería de pruebas se pone roja: hay que cargar el año siguiente.
  noticiasT1: { '2026-12-04': ['08:30'], '2026-12-09': ['14:00'], '2026-12-10': ['08:30'], '2026-12-30': ['14:00'],
    '2027-01-08': ['08:30'], '2027-01-13': ['08:30'], '2027-01-27': ['14:00'],
    '2027-02-05': ['08:30'], '2027-02-11': ['08:30'], '2027-02-17': ['14:00'],
    '2027-03-05': ['08:30'], '2027-03-10': ['08:30'], '2027-03-17': ['14:00'],
    '2027-04-02': ['08:30'], '2027-04-07': ['14:00'], '2027-04-13': ['08:30'], '2027-04-28': ['14:00'],
    '2027-05-07': ['08:30'], '2027-05-12': ['08:30'], '2027-05-19': ['14:00'],
    '2027-06-04': ['08:30'], '2027-06-09': ['14:00'], '2027-06-10': ['08:30'], '2027-06-30': ['14:00'],
    '2027-07-02': ['08:30'], '2027-07-14': ['08:30'], '2027-07-28': ['14:00'],
    '2027-08-06': ['08:30'], '2027-08-11': ['08:30'], '2027-08-18': ['14:00'],
    '2027-09-03': ['08:30'], '2027-09-14': ['08:30'], '2027-09-15': ['14:00'],
    '2027-10-06': ['14:00'], '2027-10-08': ['08:30'], '2027-10-14': ['08:30'],
    '2027-11-05': ['08:30'], '2027-11-10': ['08:30'], '2027-11-17': ['14:00'],
    '2027-12-03': ['08:30'], '2027-12-08': ['14:00'], '2027-12-10': ['08:30'] },
  noticiasT1Hasta: '2027-12-31',
  maxContratos: 30,   // MFFU Rapid 50K: 3 ES / 30 MES de posición máxima
  // 1-dic (Guillermo: "sin meta, pero cuando encontremos un resultado de 100 dólares por contrato cerramos la mitad y la otra
  // mitad la dejamos correr — el runner"; y "si el precio sube +10 el stop también sube 10"): SIN meta fija. El stop arranca a 20
  // pts y sigue al mejor precio a 20 pts (trailing 1 a 1). A +20 pts (= $100 por MES) se cierra la mitad de los contratos
  // (redondeando hacia arriba: con 3 cierra 2 y deja 1; con 1 contrato no hay mitad y todo sigue de runner); en ese momento el stop del runner queda en la
  // entrada, así que ya no puede perder. Estudio de 8 días: noche A +2.179 (antes +1.105), B +1.565 (antes +1.831).
  trailingPts: 20, parcialPts: 20, parcialFrac: 0.5,
  // 1-dic (Guillermo: "las cuentas A y B después de las 4 pm deberían hacer entradas también... filtrar el ruido de esas horas"):
  // de noche (6:30 pm – 9:30 am) A y B toman las señales de precio y EMAs calculadas sobre el propio MES, con el filtro que salió del
  // estudio de 8 noches (19-nov → 1-dic, 1 MES, stop 20 / meta 11, una a la vez): la VOLATILIDAD es lo que separa (5m: 62 % de
  // aciertos con ATR bajo contra 78 % con ATR alto); las horas muertas 20–02 y la previa 08–09:30 pierden en 5m; el volumen no
  // separa. A: 15m con ATR 15m ≥ 12 → 25 trades, 80 %, +553 · B: 5m con ATR 5m ≥ 6, sin 20–02 ni 08–09:30 → 26 trades, 88 %, +916.
  // OJO: umbrales sacados de esa misma muestra; revisar con 2–3 semanas de datos nuevos.
  noche: { desde: '18:30', hasta: '09:30',
    A: { TT: 15, atrMin: 12, excluir: [] },
    B: { TT: 5, atrMin: 6, excluir: [['20:00', '02:00'], ['08:00', '09:30']],
      // 19-dic-2026 (Guillermo: "si, aplica el bloqueo amplio desde el domingo"): de noche B solo entra de 6:30 a 6:55 pm (antes de
      // Asia). Desde la sesión que abre el domingo 20 a las 6 pm (día MFFU 21-dic); no retroactivo. Backtest 30-nov → 18-dic con
      // simularDia: total +2.763 → +3.444, noche −531 (20 ops, 65 %) → +279 (5 ops, 80 %), factor de ganancia 1,54 → 2,03, peor
      // día −1.000 → −365. Las pérdidas grandes de noche venían de 7:00–8:00 pm (abre Asia) y 7:00–8:00 am. Muestra de 15 días.
      excluirDesde: { fecha: '2026-12-21', excluir: [['18:55', '09:30']] } } },
  // 30-nov (Guillermo): "gestionémoslas como scalping, profit muy corto y salimos" · "solo por hoy, después ajustamos" → meta 7 pts SOLO ese día
  metaPorDia: { '2026-11-30': 7 },
  // 3-dic (Guillermo: "hagamos entradas por default de 6 contratos y 10 puntos de tp, mantenemos 20 puntos de stop loss... esto para
  // cuenta A y B, la C yo defino la cantidad de contratos"): A y B entran con 6 MES y take profit a +10 pts (6 × 10 × $5 = $300
  // brutos); el stop sigue en 20 pts que siguen al mejor precio. Rige desde el minuto de sesión 700 (5:40 am ET) del 3-dic: lo que
  // A y B ya habían abierto esa madrugada sigue con la regla anterior (2 MES, sin meta, mitad a +20 y runner). C no cambia.
  // 3-dic, 6:10 am (Guillermo: "en entradas de 5 minutos pongamos un profit de 150 dólares y en entradas de 15 minutos un profit de
  // 300 dólares en A y en B"): con 6 MES ($30 por punto) son +5 pts en las de 5m y +10 pts en las de 15m. Ninguna entrada de A ni
  // de B había nacido todavía con la regla de las 5:40, así que se cambia sin corte nuevo.
  // 3-dic, más tarde (Guillermo: "5 minutos, profit a 5 puntos, se cierra la mitad de contratos, los otros buscan un cierre a 10
  // puntos. 15 minutos profit a 8 puntos, se cierra la mitad, los otros buscan cierre a 12"): la mitad (redondeo hacia arriba, 3 de 6)
  // se cierra en mitadPorTT y el resto en metaPorTT. 5m: +5 / +10 ($75 + $150 = $225 con 6 MES) · 15m: +8 / +12 ($120 + $180 = $300).
  // El stop sigue igual (20 pts que siguen al mejor precio). Ninguna entrada de A ni B había nacido con las reglas previas del día.
  // 3-dic (Guillermo: "cierra la b5+1" · "solo esta vez"): cierre a mano ÚNICO de la venta B5 +1 de B (entrada 5:34, minuto de
  // sesión 694), al cierre de la vela de 1 min del MES de las 6:25 am ET (7.363). No es una función: A y B no tienen cierre manual.
  cierresUnicosAB: [{ cuenta: 'B', fecha: '2026-12-03', desde: 694, at: 385, precio: 7363 }],
  // 16-dic (Guillermo: "ajusta la estadística del día de hoy y pon a contar el trade de 1027"): la compra de C de las 12:47 (6 MES a
  // 7.016,25, minuto ET 767) la cerró el tope diario de −$890 a las 13:00, pero ese cierre no llegó a TradingView: allí siguió, se le
  // sumaron 6 MES a mano a las 13:11:41 (7.008,75) y se cerraron los 12 a las 13:47:45 a 7.030 (+$1.027,20 con comisión). Estas
  // correcciones ponen en C los fills REALES de TV: `fija` = la posición no la cierran ni el tope, ni el stop, ni la meta, solo su
  // `cierre` real. `agregar` crea la pata que C nunca recibió. Solo para ese día; el arreglo de fondo va en el vigilante.
  correccionesTv: [
    { fecha: '2026-12-16', fin: 767, suma: '12:47', fija: true, cierre: { at: 827, precio: 7030 } },
    { fecha: '2026-12-16', agregar: { lado: 'C', at: 791, precio: 7008.75, contratos: 6, suma: '12:47' }, fija: true, cierre: { at: 827, precio: 7030 } },
    // 17-dic (Guillermo: "hice un par de trades en el celular, en MES... inclúyela como resultado de la prueba de fondeo y en el 3 en 1"):
    // dos compras de 6 MES en Paper Trading desde el celular con el PC apagado (el vigilante no las vio). Fills reales leídos del
    // historial de TV: 10:44:56 a 7.196,75 → 10:50:57 a 7.201,50 y 11:14:56 a 7.212,25 → 11:28:31 a 7.217,50.
    { fecha: '2026-12-17', agregar: { lado: 'C', at: 644, precio: 7196.75, contratos: 6 }, fija: true, cierre: { at: 650, precio: 7201.5 } },
    { fecha: '2026-12-17', agregar: { lado: 'C', at: 674, precio: 7212.25, contratos: 6 }, fija: true, cierre: { at: 688, precio: 7217.5 } },
    // 17-dic (Guillermo: "corrige, que esto esté alineado"): la compra del clic maestro de las 13:00 (6 MES a 7.244). La orden de la
    // mitad nunca entró en TradingView («orden None») y C cerró 3 a 7.252,25 que en TV no existieron; en TV se cerraron los 6 a 7.247
    // a las 13:37. C queda con el fill real: sin mitad, los 6 a 7.247 (+$78,60).
    { fecha: '2026-12-17', fin: 780, sinMitad: true, fija: true, cierre: { at: 817, precio: 7247 } },
    // 17-dic, tarde (Guillermo: "abrí la posición en TV y la cerré en Discord data... ¿sí la tomó?"): las compras de las 14:42 y
    // las 14:58 con los fills reales de TV. En las dos C había cerrado la mitad al TOCAR el nivel y en TV la limit no se llenó;
    // la de las 14:58 se cerró desde Discord data y C tomó 7.257,25 (precio del clic) en vez del fill de TV, 7.257,75.
    { fecha: '2026-12-17', fin: 882, sinMitad: true, fija: true, cierre: { at: 888, precio: 7249 } },
    { fecha: '2026-12-17', fin: 898, sinMitad: true, fija: true, cierre: { at: 906, precio: 7257.75 } },
    // 18-dic (Guillermo: "hice cierre en discord data... pero siguió abierta la posición en trading view"): la compra del clic
    // maestro de las 10:22 (6 MES a 7.302,50) se cerró entera en TV a las 10:25:02 a 7.310; la mitad no alcanzó a llenarse antes
    // (C había tomado 7.310,50). La limit de la mitad se llenó después (corto 3, excluido aparte como error del sistema).
    { fecha: '2026-12-18', fin: 622, sinMitad: true, fija: true, cierre: { at: 625, precio: 7310 } },
    // 21-dic (Guillermo: "entré en TV en una posición alcista con Tradovate... no la refleja la bitácora"; "sí", anotarla en C): el
    // destino del clic maestro estaba en PAPER desde las 9:48 y el vigilante no miró la pestaña de Tradovate. Fills reales de TV
    // (Tradovate D76273686): compra 6 MES 10:42:33 a 7.413 → venta 10:43:37 a 7.414,50.
    { fecha: '2026-12-21', agregar: { lado: 'C', at: 642, precio: 7413, contratos: 6 }, fija: true, cierre: { at: 643, precio: 7414.5 } },
    // 21-dic (Guillermo: "me parece que hice una compra de 12 contratos"): la compra de 10:58 (6 MES a 7.429,25 en Paper) convivió en C
    // con una fantasma de 10:48 (excluida aparte) y el tope de −$890 cerró las dos a 7.420,32; en TV se cerró a 7.423,75 a las 11:01:21.
    { fecha: '2026-12-21', fin: 658, sinMitad: true, fija: true, cierre: { at: 661, precio: 7423.75 } },
    // 21-dic, 7:13 pm (sesión del 22-dic; Guillermo: "me faltó el registro en C del último trade ejecutado"): venta del clic maestro en
    // MFFU real (Tradovate D76273686) que C rechazó por caer en los primeros 15 min de Asia. Fills reales: venta 6 MES 19:13:17 a 7.418,50
    // → compra 6 a 7.415 a las 19:22:52 (cierre manual en Tradovate; la mitad no se llenó y quedó cancelada).
    { fecha: '2026-12-22', agregar: { lado: 'V', at: 1153, precio: 7418.5, contratos: 6 }, fija: true, cierre: { at: 1162, precio: 7415 } },
    // 23-dic, noche (sesión del 24-dic; Guillermo: "me marca posiciones abiertas en C, no tengo nada abierto"): las dos ventas del
    // clic maestro en MFFU real se cerraron en Tradovate mientras TastyTrade estaba sin acceso (grant desactivado, sin MES): el
    // vigilante no pudo emparejar los cierres y C las dejó abiertas. Fills reales (mffu_real): venta 3 MES 19:29:03 a 7.448 →
    // compra 3 a 7.443,50 a las 19:48:06; venta 6 MES 20:29:20 a 7.443,58 → compra 6 a 7.446,50 a las 20:33:51. Sin mitad.
    { fecha: '2026-12-24', fin: 1169, sinMitad: true, fija: true, cierre: { at: 1188, precio: 7443.5 } },
    { fecha: '2026-12-24', fin: 1229, sinMitad: true, fija: true, cierre: { at: 1233, precio: 7446.5 } },
    // 24-dic (Guillermo: "busca las entradas en trading view paper MES y las replicas"): tres operaciones de 6 MES en Paper Trading
    // que C no vio porque el vigilante quedó colgado desde las 10:25 (sin latido). Fills reales leídos del historial de TV:
    // compra 10:26:49 a 7.491 → venta 10:48:03 a 7.494; venta 11:09:07 a 7.489,25 → compra 11:11:47 a 7.493,25;
    // compra 11:13:32 a 7.496 → venta 11:27:07 a 7.496,50. El día ya estaba cerrado: se rehace una vez (REHACER_DIAS).
    { fecha: '2026-12-24', agregar: { lado: 'C', at: 626, precio: 7491, contratos: 6 }, fija: true, cierre: { at: 648, precio: 7494 } },
    { fecha: '2026-12-24', agregar: { lado: 'V', at: 669, precio: 7489.25, contratos: 6 }, fija: true, cierre: { at: 671, precio: 7493.25 } },
    { fecha: '2026-12-24', agregar: { lado: 'C', at: 673, precio: 7496, contratos: 6 }, fija: true, cierre: { at: 687, precio: 7496.5 } },
  ],
  reglaAB: { desdeDia: '2026-12-03', desdeMs: 700, contratos: 6, metaPts: 10, metaPorTT: { 5: 10, 15: 12 }, mitadPorTT: { 5: 5, 15: 8 } },
  // 3-dic, más tarde (Guillermo: "ponme en caso C lo mismo, por default 6 contratos"): las entradas NUEVAS de C (aprobadas y
  // manuales) nacen con 6 MES (se puede cambiar en cada una) y take profit a +10 pts; stop 20 igual. La meta se congela en cada
  // decisión (d.metaPts), así las anteriores siguen con su regla (sin meta, mitad a +20 y runner). La línea de TP se puede arrastrar.
  // 3-dic, noche (Guillermo: "CM MITAD Y CM TAKE PROFIT ESTÁN MAL CONFIGURADAS... ¿no debería ser al revés?"): la mitad nacía a +20
  // (parcialPts, regla vieja) con el TP a +10, así que el TP cerraba todo antes y la mitad nunca servía. Las entradas nuevas de C
  // nacen con la mitad a +5 (como A y B en 5m: mitad +5, resto +10), congelada en la decisión (d.mitadPts): no es retroactivo.
  cuentaC: { contratos: 6, metaPts: 10, mitadPts: 5 },
  // 10-dic, 4:10 pm (Guillermo: "cuenta C: topes de +900 y -900"; jueves, excepción a la norma 2 autorizada por él): desde la
  // sesión del 11-dic, C deja de operar el día al llegar a −$950 o a +$950 (lo cerrado + lo abierto), como D2 (900 → 950 a pedido de Guillermo, 10-dic). Reemplazan el límite
  // de 1.000 de MFFU y el tope de +800 por consistencia. No retroactivo.
  topesC: { desdeDia: '2026-12-11', limiteDiario: 950, gananciaDiaria: 950 },
  // 12-dic (sábado; Guillermo: "cambia el tope diario maximo a 890 dolares en todas las entradas que tenemos actualmente de cuentas
  // de fondeo"): desde la sesión del lunes 14-dic (arranca el domingo 6 pm), TODAS las cuentas (A, B, C, D1 y D2) dejan de operar el
  // día al llegar a −$890 o +$890 (lo cerrado + lo abierto): cierran lo abierto y no abren más. Reemplaza al límite de 1.000 de
  // MFFU, al tope de +800 por consistencia, a los ±950 de C y a los ±900 de D2. No retroactivo.
  topesTodas: { desdeDia: '2026-12-14', limiteDiario: 890, gananciaDiaria: 890 },
  // 6-dic (domingo, excepción a la norma 2 autorizada por Guillermo): re-entrada "15 +1" con la posición abierta → 2 MES extra, stop
  // 20 propio que sigue, take profit +6. Estudio scripts/estudio_extra_reentrada.js (19 días de día, SPX): con la meta normal el
  // extra no sumaba (+$29 en 15m, −$96 en 5m); con TP +6 en 15m, 5 de 5 y +$280. En 5m no sirve (una pérdida de ~$180 se come 4–6
  // aciertos): solo 15m. Rige desde el día 2026-12-07 entero (la sesión que arrancó a las 6 pm del 6-dic; A no había entrado aún).
  extraReentrada: { TT: 15, contratos: 2, metaPts: 6, desdeDia: '2026-12-07', desdeMs: 0 },
  // 3-dic, 9:26 am (Guillermo: "si hay una posición abierta antes de la apertura de NY, Asia o Londres, debemos cerrar la posición
  // unos 5 minutos antes de esa apertura, para evitarnos ese impacto de volatilidad" · "empecemos desde ya"): las tres cuentas
  // cierran todo a apertura − 5 min (al precio de apertura de esa vela de 1 min) y no abren nada nuevo hasta la apertura. Aperturas
  // en su propia zona (el horario de verano se ajusta solo): Tokio 9:00 (7 pm de NY en invierno, la víspera), Londres 8:00 (3 am)
  // y NY 9:30. Rige desde la apertura de NY del 3-dic (minuto de sesión 925 = 9:25 am).
  aperturas: { antesMin: 5, desdeDia: '2026-12-03', desdeMs: 925,
    bolsas: [['Asia', 'Asia/Tokyo', '09:00', -1], ['Londres', 'Europe/London', '08:00', 0], ['NY', 'America/New_York', '09:30', 0]],
    // 6-dic, 7:20 pm (Guillermo: "anexemos una norma de esperar 15 minutos en asia y en londres antes de entrar"): las tres cuentas
    // no abren nada en los primeros 15 min después de la apertura de Asia y de Londres (NY no cambia). No cierra nada: lo abierto ya
    // quedó plano 5 min antes de la apertura. Rige desde el minuto de sesión 100 (7:40 pm) del día 2026-12-07: la venta B5 de las
    // 7:04 pm de esa noche, abierta antes de la norma, no se toca. Datos previos: 1 entrada de B (Londres 4-dic, −$154) y 1 de C
    // (Asia 4-dic, +$64) cayeron en esos 15 min.
    // 6-dic, 11:30 pm (Guillermo: "en NY hay que esperar hasta las 10 am para abrir posiciones"): NY entra a la espera con 30 min
    // (9:30–10:00) desde el día 2026-12-07 (su primera apertura de NY es la mañana del lunes 7-dic). A, B y el libro US500 ya no
    // tenían señales en esa media hora (las de noche llegan hasta las 9:30 y las de día empiezan a las 10:00, `desde` 600); lo que
    // cambia es la cuenta C: ya no se puede aprobar ni entrar a mano de 9:30 a 10:00.
    espera: { min: 15, minPor: { NY: 30 }, bolsas: ['Asia', 'Londres', 'NY'], desdeDia: '2026-12-07', desdeMs: 100 } },
  // 7-dic (lunes; Guillermo: "temporalidad mayor 15 minutos... menor 5 minutos... solo a favor de la tendencia" · "sí"; cuenta de
  // seguimiento nueva, excepción a la norma 2 autorizada por él): cuenta D = señal Buy/Sell del CIAR v3 original de Alejandro
  // (Chandelier Exit con cierres, ATR 1 × 2,5, como en su gráfico) en velas de 5m del MES, solo si va a favor de la tendencia de 15m
  // (EMA10 sobre / bajo la EMA20 en la última vela de 15m cerrada). 6 MES, take profit +15 los seis juntos, stop FIJO 20 (no sigue
  // al precio, sin mitad). Una posición a la vez; la señal contraria cierra la abierta y abre otra solo si pasa el filtro. Día y
  // noche, con los mismos horarios de A y B (3:55 pm, 5 min antes de cada apertura y la espera después). Backtest (velas de 5m del
  // MES, 7-oct → 7-dic): +$2.066 (oct→nov −$2.566, nov→dic +$4.632), 199 operaciones, 46 % de aciertos, peor racha −$3.885.
  // Rige desde las 10:15 am del día 2026-12-07 (no retroactivo).
  // 7-dic, 9:50 am, antes de la primera entrada (Guillermo: "salir de la mitad de los contratos a mitad del camino"): la mitad (3 MES)
  // se cierra a +7,5 y el resto sigue a +15; el stop fijo de 20 no cambia. Backtest de 2 meses: +$1.980 (sin mitad +$2.066),
  // aciertos 55 % (antes 46 %), peor racha −$2.650 (antes −$3.885); oct→nov −$1.197 (antes −$2.566). Con el stop a la entrada
  // después de la mitad daba solo +$491: no se usa.
  cuentaD: { tfSenal: 5, tfTendencia: 15, atrLen: 1, atrMult: 2.5, contratos: 6, metaPts: 15, mitadPts: 7.5, desdeDia: '2026-12-07', desdeMs: 975 },
  // 10-dic, 1:10 pm (Guillermo: "hagamos un esquema D1 y D2, este se llamará D2 y empecemos a ejecutarla desde ya"; excepción a la
  // norma 2 autorizada por él): cuenta D2 = CIAR (Chandelier) 50 × 4 con MECHAS (máximo y mínimo de las mechas, no de los cierres)
  // en velas de 2m del MES, solo a favor de la tendencia de 15m (EMA10 vs EMA20), solo NY (entradas de 10:00 am al plano; la
  // primera media hora ya la cierra la espera de NY), 6 MES, todo a +12, stop fijo 20, la señal contraria cierra la abierta, y
  // TOPE DIARIO de $900 (lo cerrado + lo abierto del día): cierra la posición y no abre más ese día (`limiteDiario` de la cuenta).
  // Estudio (velas de Yahoo 2m, 4-nov → 10-dic, ~18.800 combinaciones): zona estable CIAR 40–60 × 3,5–4,5 con mechas en NY; con
  // el tope, 70 operaciones, 57 %, +$5.345, peor día −$900, peor caída −$1.620. Sin tope: +$3.994, peor día −$1.617.
  // 17-dic, 1:35 pm (Guillermo: "haz el cambio ya en D2, empecemos... no hagamos el filtro de gamma"; jueves, excepción a la norma 2
  // autorizada por él): D2 suma dos entradas a favor de la tendencia, además de la vuelta del Chandelier: «alinear» (el 2m ya va en
  // una dirección y la de 15m pasa a coincidir) y «retroceso» (2m y 15m van juntos, la vela de 2m anterior tocó la EMA20 de 2m y
  // esta cierra por encima de su máximo; debajo del mínimo en corto). Nació del 17-dic: la única vuelta del 2m fue a las 9:28, cayó
  // en la espera de NY, y D2 no entró en un rally de ~125 pts. Backtest MES 1–17 dic: +$6.162 / 64 trades contra +$3.065 / 30, peor
  // día −$900 contra −$176 (con filtro de gamma propia positiva daba menos: +$5.337). Rige desde `nuevasDesde`; no es retroactivo.
  // 27-dic (domingo; Guillermo: "si, prográmalo y súbelo", excepción a la norma 2: el SPX llevaba una semana lateral y las entradas
  // salían por stop una tras otra): D2 y D4 llevan `frenoPerdidas`: tras 2 operaciones cerradas en pérdida seguidas en el día no abren
  // nada más ese día; lo abierto sigue con su stop y su meta (ver simularDia). Desde la sesión del lunes 28-dic; no es retroactivo.
  // 28-dic (lunes; autopsia de D2, quemada ese día; Guillermo: "si a todo", plan § 7b): la D2 reabierta no abre entradas de 11:00 a
  // 11:59 ni desde las 15:00 (hora de NY de la entrada, `sinEntradas.horas`); como en el freno y en los filtros de D4, la señal que no
  // pasa cierra la contraria pero no abre (motivo en `saltadas`). Backtest 2 años con datos de CME (Databento), cuenta MFFU completa
  // con freno de 2 pérdidas: −$1.120 → +$5.953 sin deslizamiento y −$22.462 → −$8.557 con $1 por contrato y lado (con costos reales
  // sigue perdiendo: se opera para seguir midiendo). Rige desde la sesión del 29-dic (la de la cuenta nueva); no es retroactivo.
  cuentaD2: { tfSenal: 2, tfTendencia: 15, atrLen: 50, atrMult: 4, mechas: true, contratos: 6, metaPts: 12, mitadPts: null, soloNY: true, limiteDiario: 900, gananciaDiaria: 900, desdeDia: '2026-12-10', desdeMs: 1150,
    alinear: true, retroceso: true, nuevasDesde: { dia: '2026-12-17', ms: 1205 }, frenoPerdidas: { seguidas: 2, desdeDia: '2026-12-28' },
    sinEntradas: { horas: [11, 15], desdeDia: '2026-12-29' } },
  // 16-dic (Guillermo: "hagamos un D3 en sombra con esta regla... dejemos D2 igual"): D2 + «entrada al alinearse» (si el 2m ya va
  // en una dirección y la tendencia de 15m pasa a coincidir, entra sin esperar otra vuelta del Chandelier). Backtest 1–16 dic:
  // +$4.341,90 contra +$3.064,80 de D2, 38 trades contra 30, pero peor día −$900 contra −$176. Arranca la sesión del 17-dic.
  cuentaD3: { tfSenal: 2, tfTendencia: 15, atrLen: 50, atrMult: 4, mechas: true, contratos: 6, metaPts: 12, mitadPts: null, soloNY: true, limiteDiario: 900, gananciaDiaria: 900, alinear: true, desdeDia: '2026-12-17', desdeMs: 0 },
  // 19-dic (sábado; Guillermo: "sí, arma la D4 y deja la D3 en sombra"): D4 = D2 tal cual (CIAR 2m 50×4 con mechas a favor de 15m,
  // alinear y retroceso, 6 MES, stop 20, meta 12, topes ±890, solo NY) + dos filtros de entrada sobre velas de 5 min del MES:
  // «reloj» (las EMA 10/20 de 5m se cruzaron en los últimos `relojMin` minutos: no entrar tarde en una tendencia vieja) y ADX 14 de
  // 5m mayor que `adxMin` (no entrar en serrucho). Una señal que no pasa igual cierra la posición contraria (como en el backtest),
  // solo no abre. Backtest 2 años (Dukascopy USA500 1 min, 19-dic-2024 → 18-dic-2026): D2 −$20.572 → D4 +$19.003, los 4 semestres
  // en positivo, peor caída −$6.570 (D2 −$25.889), 52 entradas/mes. Detalle: `01. prueba de fondeo/backtesting/
  // INFORME_D2_RELOJ90_ADX15_2026-12-19.pdf`. Visible; arranca la sesión del lunes 21-dic (no retroactivo).
  // 28-dic (lunes; Guillermo: "si a todo" a protegerla ya, excepción a la norma 2; el colchón de D4 era $499,10, menos que un stop
  // completo de 6 MES, $611,40): `topeColchon` baja el límite diario de PÉRDIDA a mín(890, máx(100, ½ × colchón al empezar el día)),
  // con el colchón = saldo − piso. La ganancia diaria (+890) no cambia. Al tocarlo se cierra todo y no se abre más ese día (pausa, no
  // quema, mientras el colchón sea mayor que $100). Backtest 2 años (Databento), D4 + freno: −$1.414 → +$3.331 con $1 por contrato y
  // lado y +$12.431 → +$10.404 sin deslizamiento. Rige desde la sesión del 29-dic; no es retroactivo.
  cuentaD4: { tfSenal: 2, tfTendencia: 15, atrLen: 50, atrMult: 4, mechas: true, contratos: 6, metaPts: 12, mitadPts: null, soloNY: true, limiteDiario: 900, gananciaDiaria: 900,
    alinear: true, retroceso: true, relojMin: 90, adxMin: 15, desdeDia: '2026-12-21', desdeMs: 0, frenoPerdidas: { seguidas: 2, desdeDia: '2026-12-28' },
    topeColchon: { fraccion: 0.5, minimo: 100, desdeDia: '2026-12-29' } },
  // 26-dic (sábado; Guillermo: "programa solo la D1 en MNQ en cuenta demo a ver como nos va"): D1 MNQ = D1 (CIAR-5) tal cual, pero
  // sobre las velas de 1 min del Micro Nasdaq (MNQ, src/mes.js) y con 3 contratos ($2 por punto). Los puntos del MES van ×5 (el rango
  // de 5m del NQ es ~5,45 veces el del ES): stop fijo 100, mitad +37,5 (cierra 2 de 3), resto +75 → $600 de riesgo, el mismo de 6 MES
  // con stop 20. Comisión $1,90 ida y vuelta (lista de MFFU). Mismos horarios, noticias, topes ±890 y reglas de MFFU que las demás.
  // Backtest Databento 2 años (19-dic-2024 → 18-dic-2026, este mismo simulador, sin deslizamiento): +$11.485, 2.170 operaciones, 52 %,
  // 8 de 26 evaluaciones aprobadas; con $1 de deslizamiento por contrato y lado, −$8.318 (la ventaja es del tamaño del costo).
  // Detalle: `01. prueba de fondeo/backtesting/BACKTEST_D4MES_D1MNQ_MINUTO_2026-12-26.md`. Visible; arranca la sesión del lunes 28-dic.
  cuentaD1MNQ: { tfSenal: 5, tfTendencia: 15, atrLen: 1, atrMult: 2.5, contratos: 3, metaPts: 75, mitadPts: 37.5, desdeDia: '2026-12-28', desdeMs: 0 },
  // 26-dic: lo que cambia por instrumento. simularDia lo pone encima de CONFIG solo para la cuenta que lo usa (`instr` en CUENTAS);
  // el MES sigue con lo de arriba. MFFU Rapid 50K: 30 micros de máximo también en MNQ.
  instrumentos: { MNQ: { usdPunto: 2, comision: 1.9, stopPts: 100, trailingPts: 100, parcialPts: 100 } },
  // 10-dic, 1:25 pm (Guillermo: "mantén la ganancia diaria máxima de 900 dólares y pérdida máxima de 900"): D2 también cierra y
  // deja de operar el día cuando lo cerrado + lo abierto llega a +$900 (`gananciaDiaria`; reemplaza en D2 al tope de +800 de A–D1).
};
// minuto de NY (0–1439) en que abre una bolsa (hora local hhmm en su zona) el día de calendario fechaISO
function minNYDe(zona, hhmm, fechaISO) {
  const [y, mo, d] = fechaISO.split('-').map(Number);
  const reloj = (tz, ms) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)); const g = (k) => +p.find((x) => x.type === k).value; return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')); };
  let t = Date.UTC(y, mo - 1, d, +hhmm.slice(0, 2), +hhmm.slice(3, 5));
  t -= reloj(zona, t) - t;
  const ny = new Date(reloj('America/New_York', t));
  return ny.getUTCHours() * 60 + ny.getUTCMinutes();
}
// ventanas [apertura − 5, apertura) en minutos de sesión del día de MFFU `fecha` (Asia abre la víspera a la noche)
function ventanasApertura(fecha) {
  const A = CONFIG.aperturas; if (fecha < A.desdeDia) return [];
  const dia = (k) => new Date(Date.parse(fecha + 'T12:00:00Z') + k * 86400000).toISOString().slice(0, 10);
  return A.bolsas.map(([nombre, zona, h, k]) => { const ab = msDeReal(minNYDe(zona, h, dia(k))); return [ab - A.antesMin, ab, nombre]; })
    .filter(([a]) => fecha > A.desdeDia || a >= A.desdeMs);
}
// ventanas [apertura, apertura + 15) de Asia y Londres y [apertura, apertura + 30) de NY en minutos de sesión: no se abre nada (6-dic)
function esperasApertura(fecha) {
  const E = CONFIG.aperturas.espera; if (fecha < E.desdeDia) return [];
  const dia = (k) => new Date(Date.parse(fecha + 'T12:00:00Z') + k * 86400000).toISOString().slice(0, 10);
  return CONFIG.aperturas.bolsas.filter(([n]) => E.bolsas.includes(n)).map(([nombre, zona, h, k]) => { const ab = msDeReal(minNYDe(zona, h, dia(k))); return [ab, ab + ((E.minPor || {})[nombre] ?? E.min), nombre]; })
    .filter(([a]) => fecha > E.desdeDia || a >= E.desdeMs);
}
const rigeReglaAB = (fecha, ms) => fecha > CONFIG.reglaAB.desdeDia || (fecha === CONFIG.reglaAB.desdeDia && ms >= CONFIG.reglaAB.desdeMs);
const metaDe = (fecha) => CONFIG.metaPorDia[fecha] ?? CONFIG.metaPts;   // null = sin meta (runner)
const CUENTAS = [
  // 20-dic (Guillermo: "cambia los nombres así"): nombres por familia. Padre Pullback de EMAs (PB): A = PB-15, B = PB-15+5, C = PB-Manual.
  // Padre CIAR: D1 = CIAR-5, D2 = CIAR-2, D3 = CIAR-2 Alinear, D4 = CIAR-2 Filtro. Solo cambia lo que se ve: los id internos siguen. Se muestran los dos ("ponle los dos nombres"): «A · PB-15».
  { id: 'A', etiqueta: 'A · PB-15', nombre: 'Pullback EMAs · señal 15m / 2m', modo: 'principal' },
  { id: 'B', etiqueta: 'B · PB-15+5', nombre: 'Pullback EMAs · señales 15/2 y 5/2', modo: 'sombra' },
  // 30-nov (Guillermo: "gestionar las entradas con una validación mía... clic sobre la señal y un panel de aprobación; ejecutar en
  // la sombra todas las señales y después comparamos quién es más asertivo"): C solo opera lo que él aprueba, al precio del
  // minuto en que aprueba; la aprobación vence a los 10 min de la señal. A y B siguen tomando todo.
  { id: 'C', etiqueta: 'C · PB-Manual', nombre: 'Pullback EMAs · validada por Guillermo', modo: 'validada', multiples: true },
  { id: 'D', etiqueta: 'D1 · CIAR-5', nombre: 'CIAR 5m a favor de la tendencia de 15m', modo: 'ciar', cfg: 'cuentaD' },
  { id: 'D2', etiqueta: 'D2 · CIAR-2', nombre: 'CIAR 2m 50×4 a favor de 15m · solo NY', modo: 'ciar', cfg: 'cuentaD2' },
  // 16-dic (Guillermo: "no quiero que haya nada de D3 en la bitácora, dejémosla en la sombra"): sombra = se simula, pero info() no
  // la entrega (ni pantallas, ni libros, ni IA); solo GET /api/fondeo-demo/sombra
  { id: 'D3', etiqueta: 'D3 · CIAR-2 Alinear', nombre: 'CIAR-2 + entrada al alinearse con 15m (sombra)', modo: 'ciar', cfg: 'cuentaD3', sombra: true },
  { id: 'D4', etiqueta: 'D4 · CIAR-2 Filtro', nombre: 'CIAR-2 + reloj 90 + ADX 5m > 15 · solo NY', modo: 'ciar', cfg: 'cuentaD4', inicio: '2026-12-21' },
  // 26-dic: D1 en el Micro Nasdaq. `instr` = de qué velas sale su precio (src/mes.js) y qué cambia de CONFIG (CONFIG.instrumentos)
  { id: 'D1MNQ', etiqueta: 'D1 MNQ · CIAR-5', nombre: 'CIAR 5m a favor de 15m en el MNQ · 3 contratos', modo: 'ciar', cfg: 'cuentaD1MNQ', inicio: '2026-12-28', instr: 'MNQ' },
];
// 26-dic: instrumento de una cuenta (MES salvo D1 MNQ) y la CONFIG con lo de ese instrumento encima ($ por punto, comisión, stop)
const instrDe = (id) => (CUENTAS.find((c) => c.id === id) || {}).instr || 'MES';
const cfgInstr = (instr) => (instr && instr !== 'MES' && CONFIG.instrumentos[instr] ? { ...CONFIG, ...CONFIG.instrumentos[instr] } : CONFIG);
const VENCE_MIN = 10;
// ¿una señal de noche (minuto de sesión s.fin, ATR de su temporalidad en s.det.a15) pasa el filtro de la cuenta A o B?
function pasaFiltroNoche(id, s, fecha) {
  const N = CONFIG.noche, f = N[id]; if (!f) return false;
  const msH = (h) => msDeReal(mm(h));
  if (s.fin < msH(N.desde) || s.fin > msH(N.hasta)) return false;
  if (!(s.det && s.det.a15 >= f.atrMin)) return false;
  const dia = fecha || s.dia;   // día de sesión de MFFU (la noche del domingo es del lunes)
  const excl = f.excluirDesde && dia && dia >= f.excluirDesde.fecha ? f.excluirDesde.excluir : f.excluir;
  return !excl.some(([a, b]) => s.fin > msH(a) && s.fin <= msH(b));
}
// señales de noche de una cuenta sobre las velas del MES (reloj de sesión: minutos desde las 6 pm)
function senalesNoche(id, fecha, mesPrev, mes, cerrada) {
  const f = CONFIG.noche[id]; if (!f || !mes || !mes.length) return [];
  const reloj = (v) => ({ dia: v.dia, hora: hm(v.ms), o: v.o, h: v.h, l: v.l, c: v.c });
  const N = CONFIG.noche, desde = msDeReal(mm(N.desde)), hasta = msDeReal(mm(N.hasta));
  return senalAlejandro([...(mesPrev || []), ...mes].map(reloj), { dia: fecha, TT: f.TT, ini: 0, fin: 1380, desde, hasta, cerrada })
    .filter(visible(f.TT)).filter((s) => pasaFiltroNoche(id, s, fecha))
    .map((s) => ({ ...s, ses: true, noche: true, tt: f.TT, hm: hm(realDeMs(s.fin - 2)) }));
}
// 28-dic (autopsia de D2): ¿esta cuenta NO abre entradas a esa hora de NY? `D.sinEntradas = {horas, desdeDia}`: las horas son del reloj
// de NY (11 = de 11:00 a 11:59; la última, 15 = desde las 15:00), se mide en el minuto de sesión `finMs` en que ejecuta la entrada.
// Devuelve el motivo (para `saltadas`) o null si sí abre. Sin la regla, o antes de su fecha, siempre null (no es retroactivo).
function motivoHorario(D, fecha, finMs) {
  const SE = D && D.sinEntradas;
  if (!SE || fecha < SE.desdeDia) return null;
  const h = Math.floor(realDeMs(finMs) / 60);
  return SE.horas.includes(h) ? `horario: sin entradas a las ${h} h` : null;
}
// 7-dic: señales de la cuenta D sobre las velas de 1 min del MES (las previas calientan las EMAs y el Chandelier). Las velas de 5m y
// 15m se arman por reloj (t), como en TradingView. fin = minuto de sesión en que cierra la vela de 5m; se entra a su cierre.
function senalesCiar(fecha, mesPrev, mes, cerrada, D = CONFIG.cuentaD) {
  if (!mes || !mes.length) return [];
  const todas = [...(mesPrev || []), ...mes].sort((a, b) => a.t - b.t);
  const barras = (tf) => { const g = [], L = tf * 60000; for (const v of todas) { const k = Math.floor(v.t / L), u = g[g.length - 1];
    if (u && u.k === k) { u.h = Math.max(u.h, v.h); u.l = Math.min(u.l, v.l); u.c = v.c; } else g.push({ k, tFin: (k + 1) * L, dia: v.dia, fin: v.ms - (v.t - k * L) / 60000 + tf, o: v.o, h: v.h, l: v.l, c: v.c }); } return g; };
  const b5 = barras(D.tfSenal).filter((b) => b.dia !== fecha || cerrada(b)), b15 = barras(D.tfTendencia);
  const a10 = 2 / 11, a20 = 2 / 21; let e10 = null, e20 = null, j = 0, tend = 0, q20 = null, q20p = null;   // q20: EMA20 del 2m (retroceso)
  const out = []; let atr = null, ls = null, ss = null, dir = 1;
  // 19-dic, D4: reloj (cruces de la EMA 10/20 de 5m, 24 h) y ADX 14 de 5m (solo velas de 9:30 a 4 pm, encadenadas entre días, como
  // en el backtest), sobre velas de 5m cerradas antes de la señal
  let f5 = null, k5 = 0;
  if (D.relojMin || D.adxMin) {
    f5 = barras(5); let p10 = null, p20 = null, sg = 0, prev = null, trs = 0, pdm = 0, ndm = 0, adx = null;
    for (const y of f5) {
      p10 = p10 == null ? y.c : p10 + a10 * (y.c - p10); p20 = p20 == null ? y.c : p20 + a20 * (y.c - p20);
      const s2 = Math.sign(p10 - p20); y.cruce = !!(sg && s2 && s2 !== sg); if (s2) sg = s2;
      const rth = y.fin - 5 >= msDeReal(570) && y.fin - 5 < msDeReal(960);
      if (rth && prev) { const tr = Math.max(y.h - y.l, Math.abs(y.h - prev.c), Math.abs(y.l - prev.c)), up = y.h - prev.h, dn = prev.l - y.l;
        trs = trs - trs / 14 + tr; pdm = pdm - pdm / 14 + (up > dn && up > 0 ? up : 0); ndm = ndm - ndm / 14 + (dn > up && dn > 0 ? dn : 0);
        const pdi = trs ? 100 * pdm / trs : 0, ndi = trs ? 100 * ndm / trs : 0, dx = pdi + ndi ? 100 * Math.abs(pdi - ndi) / (pdi + ndi) : 0;
        adx = adx == null ? dx : adx + (dx - adx) / 14; }
      y.adx = adx; if (rth) prev = y;
    }
  }
  for (let i = 0; i < b5.length; i++) {
    const x = b5[i], pc = i ? b5[i - 1].c : null, tendAntes = tend;
    while (j < b15.length && b15[j].tFin <= x.tFin) { const c = b15[j++].c; e10 = e10 == null ? c : e10 + a10 * (c - e10); e20 = e20 == null ? c : e20 + a20 * (c - e20); tend = Math.sign(e10 - e20); }
    q20p = q20; q20 = q20 == null ? x.c : q20 + a20 * (x.c - q20);
    const tr = pc == null ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - pc), Math.abs(x.l - pc));
    atr = atr == null ? tr : atr + (tr - atr) / D.atrLen;
    const win = b5.slice(Math.max(0, i - D.atrLen + 1), i + 1);   // 10-dic: D2 toma máximo y mínimo de las mechas (D.mechas)
    let L = Math.max(...win.map((y) => (D.mechas ? y.h : y.c))) - D.atrMult * atr, S = Math.min(...win.map((y) => (D.mechas ? y.l : y.c))) + D.atrMult * atr;
    const lp = ls ?? L, sp = ss ?? S;
    if (pc != null && pc > lp) L = Math.max(L, lp);
    if (pc != null && pc < sp) S = Math.min(S, sp);
    const antes = dir; dir = x.c > sp ? 1 : x.c < lp ? -1 : dir; ls = L; ss = S;
    // 16-dic (Guillermo, a estudio): «entrada al alinearse» — si el 2m ya va en una dirección y la tendencia de 15m pasa a coincidir,
    // se entra en ese momento aunque no haya vuelta del Chandelier. Apagado (D.alinear) hasta que se decida con el backtest.
    // 17-dic: las reglas nuevas de D2 (alinear y retroceso) solo desde D.nuevasDesde, para no reescribir los días anteriores
    const nd = D.nuevasDesde, nuevas = !nd || fecha > nd.dia || (fecha === nd.dia && x.fin >= nd.ms);
    const alinea = D.alinear && nuevas && dir === antes && tend !== tendAntes && tend === dir;
    // 17-dic, D2: «retroceso» — 2m y 15m juntos, la vela anterior tocó la EMA20 del 2m y esta retoma (cierra sobre su máximo / bajo su mínimo)
    const pv = i ? b5[i - 1] : null;
    const retro = D.retroceso && nuevas && pv && dir === antes && dir === tend && q20p != null && (dir > 0 ? pv.l <= q20p && x.c > pv.h : pv.h >= q20p && x.c < pv.l);
    if (i < 30 || (dir === antes && !alinea && !retro) || x.dia !== fecha) continue;
    if (fecha < D.desdeDia || (fecha === D.desdeDia && x.fin < D.desdeMs)) continue;
    if (D.soloNY && x.fin < msDeReal(570)) continue;   // 10-dic, D2: solo entradas en NY (el plano de las 3:55 corta el final)
    let filtro = null;
    if (f5) {   // 19-dic, D4: última vela de 5m cerrada a la hora de la señal
      while (k5 < f5.length && f5[k5].tFin <= x.tFin) k5++;
      const u = k5 - 1, W = Math.round((D.relojMin || 0) / 5);
      if (u < 30) filtro = 'sin historia de 5m';
      else if (D.relojMin && !f5.slice(Math.max(0, u - W + 1), u + 1).some((y) => y.cruce)) filtro = `reloj: sin cruce de EMA 10/20 de 5m en ${D.relojMin} min`;
      else if (D.adxMin && !(f5[u].adx > D.adxMin)) filtro = `ADX 5m ${r2(f5[u].adx)} ≤ ${D.adxMin}`;
    }
    // 28-dic, D2 reabierta: sin entradas en esas horas de NY; la contraria igual cierra lo abierto (la señal que no pasa no abre)
    if (!filtro) filtro = motivoHorario(D, fecha, x.fin);
    out.push({ fin: x.fin, c: x.c, lado: dir > 0 ? 'C' : 'V', abre: tend === dir, tend, ...(filtro ? { filtro } : {}), hm: hm(realDeMs(x.fin - D.tfSenal)), tt: D.tfSenal, ...(alinea ? { alinea: true } : {}), ...(retro && !alinea ? { retroceso: true } : {}), orden: 1, reentrada: false, ses: true, noche: false, ciar: true, contratos: D.contratos, metaPts: D.metaPts, ...(D.mitadPts != null ? { mitadPts: D.mitadPts } : {}) });
  }
  return out;
}
const mm = (h) => +String(h).slice(0, 2) * 60 + +String(h).slice(3, 5);
const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const r2 = (x) => Math.round(x * 100) / 100;
const hmS = (ms) => hm(realDeMs(ms));   // minuto de sesión (desde las 6 pm) → hora de NY
// minuto real de plano y de fin del día de MFFU, según la hora de cierre de la bolsa ese día (960 normal, 780 media jornada)
const planoReal = (cierreMin) => (cierreMin >= 960 ? mm(CONFIG.planoNormal) : cierreMin - CONFIG.cierreAntesMin);
const finDiaReal = (cierreMin) => (cierreMin >= 960 ? mm(CONFIG.finDiaMFFU) : cierreMin + 10);
const visible = (tt) => (s) => !esMaduraTT(s, tt);   // 15m: hasta 3 por fase; 5m: hasta 5 (2-dic)

// Señales del día para una cuenta (mismo filtro de visibilidad que la hoja)
function senales(modo, fecha, previas, velasDia, cerrada, decisiones = []) {
  if (modo === 'ciar') return { lista: [], tt: null, r30: null };   // 7-dic: D solo mira el MES (senalesCiar)
  if (modo === 'validada') {
    // minutos guardados en hora real de NY; se pasan a minutos de sesión (la noche, desde las 6 pm, va primero)
    // 1-dic (Guillermo: "era más para saber que todo estuviera bien, esa no cuenta"): una entrada excluida no se simula ni cuenta
    const lista = decisiones.filter((d) => d.fecha === fecha && d.decision === 'aprobar' && !d.excluida && msDeReal(d.at) - msDeReal(d.fin) <= VENCE_MIN && d.precio)
      .map((d) => ({ fin: msDeReal(d.at) + 1, horaClic: hm(d.at), hm: hm(d.fin), c: d.precio, ajustes: (d.ajustes || []).map((a) => ({ fin: msDeReal(a.at) + 1, stop: a.stop, meta: a.meta, tieneMeta: 'meta' in a, mitad: a.mitad, ...(a.fijo ? { fijo: true } : {}), ...(a.quitarMitad ? { quitarMitad: true } : {}) })), lado: d.lado, orden: 1, reentrada: false, tt: d.tt, ...(d.origen ? { origen: d.origen } : {}), contratos: d.contratos || CONFIG.contratos, ...(d.metaPts != null ? { metaPts: d.metaPts } : {}), ...(d.mitadPts != null ? { mitadPts: d.mitadPts } : {}), ses: true,
        ...(d.suma ? { suma: d.suma } : {}), ...(d.sinMitad ? { sinMitad: true } : {}),
        manual: d.cierre && Number.isFinite(d.cierre.precio) ? { fin: msDeReal(d.cierre.at) + (d.cierre.inmediato ? 0 : 1), m: msDeReal(d.cierre.at), precio: d.cierre.precio } : null }));
    // 16-dic: correcciones con los fills reales de TradingView (CONFIG.correccionesTv)
    const real = (k) => ({ fija: true, manual: { fin: msDeReal(k.cierre.at), m: msDeReal(k.cierre.at), precio: k.cierre.precio, motivo: 'cierre en TV (fill real)' } });
    for (const k of CONFIG.correccionesTv.filter((x) => x.fecha === fecha)) {
      if (k.fin != null) { const s = lista.find((x) => x.tt === 0 && x.hm === hm(k.fin)); if (s) Object.assign(s, real(k), k.suma ? { suma: k.suma } : {}, k.sinMitad ? { sinMitad: true } : {}); }
      if (k.agregar) { const a = k.agregar; lista.push({ fin: msDeReal(a.at) + 1, horaClic: hm(a.at), hm: hm(a.at), c: a.precio, ajustes: [], lado: a.lado, orden: 1, reentrada: false, tt: 0, origen: 'tv', contratos: a.contratos, ses: true, suma: a.suma, sinMitad: true, ...real(k) }); }
    }
    lista.sort((a, b) => a.fin - b.fin);
    return { lista, tt: null, r30: null };
  }
  const vel = [...previas, ...velasDia.map((v) => ({ ...v, dia: fecha, hora: String(v.hora).slice(0, 5) }))];
  let tt = 15, r30 = null;
  if (modo === 'sombra') {
    const ap = velasDia.filter((v) => String(v.hora).slice(0, 5) < '10:00');
    const ya = velasDia.some((v) => String(v.hora).slice(0, 5) >= '10:00');
    if (ap.length && ya) { r30 = Math.max(...ap.map((v) => v.h)) - Math.min(...ap.map((v) => v.l)); tt = r30 >= CONFIG.rangoSombra ? 15 : 5; }
    else return { lista: [], tt: null, r30: null };
  }
  const lista = senalAlejandro(vel, { dia: fecha, cerrada, TT: tt }).filter(visible(tt)).sort((a, b) => a.fin - b.fin);
  return { lista, tt, r30 };
}

// Un día completo (o hasta la última vela) para una cuenta. estado = {saldo, piso, fase} al abrir el día.
// 1-dic (Guillermo: "quiero que se permita tener una o dos o más entradas, a no ser que la plataforma de la cuenta de fondeo no me
// lo permita"): la cuenta C (multiples) acumula entradas del MISMO lado hasta el máximo de MFFU Rapid 50K (30 MES). Una entrada del
// lado contrario se salta: en la plataforma se netearía contra la abierta y MFFU prohíbe la cobertura. A y B: una posición a la vez.
// 1-dic (Guillermo: "no quiero... resultados raros o no esperados" al pasar a la prueba real): las señales de Discord data se
// calculan sobre el SPX (velasDia), pero la entrada, el stop, la meta y los cierres se miden sobre el MES (opts.mes, velas de 1 min
// con su minuto de sesión ms), que es lo que se opera en MFFU. Todos los minutos internos son de SESIÓN (0 = 6 pm de la víspera).
// Sin velas del MES (días viejos, pruebas) se ejecuta sobre el SPX, como antes.
// 22-dic: de dónde salen las horas de las noticias de 3 estrellas de un día (server.js la conecta a src/noticias.js)
let fuenteNoticias = () => [];
const ponerFuenteNoticias = (fn) => { fuenteNoticias = typeof fn === 'function' ? fn : () => []; };

function simularDia(cuenta, fecha, previas, velasDia, estado, { completo, cierreMin, decisiones, mes, mesPrevias, stops }) {
  const defCuenta = CUENTAS.find((c) => c.id === cuenta.id) || cuenta;
  // 26-dic: la cuenta de otro instrumento (D1 MNQ) recibe sus velas en `mes` y usa su $ por punto, comisión y stop (CONFIG.instrumentos)
  const instr = defCuenta.instr || 'MES', C = cfgInstr(instr);
  // 11-dic (Guillermo: "programa un botón de stop en la bitácora, por estrategia, para usarla a discreción"): tramos [desde, hasta,
  // precio] en minutos de sesión en que la cuenta está en STOP. En el minuto del clic se cierra lo abierto al precio del clic y,
  // mientras dure, no se abre nada (las señales salen como «no se tomó: STOP manual»).
  const STOPS = stops || [];
  const enStop = (m) => STOPS.find(([a, b]) => m >= a && m < b);
  // 10-dic: D2 tiene su propio tope diario ($900); las demás, el límite diario de MFFU
  const topesC = fecha >= C.topesTodas.desdeDia ? C.topesTodas   // 12-dic: ±890 en todas las cuentas desde el 14-dic
    : cuenta.id === 'C' && fecha >= C.topesC.desdeDia ? C.topesC : null;   // 10-dic: C con topes ±950 desde el 11-dic
  const LIM0 = (topesC && topesC.limiteDiario) || (C[defCuenta.cfg] && C[defCuenta.cfg].limiteDiario) || C.limiteDiario;
  // 28-dic (D4): el límite diario de pérdida baja a mín(el de siempre, máx(mínimo, fracción × colchón al empezar el día)); mismo cálculo
  // que el backtest (`topeFrac` de sim_quema.js). El colchón es el saldo menos el piso de MFFU al abrir el día. Solo cuentas con `topeColchon`.
  const TCOL = C[defCuenta.cfg] && C[defCuenta.cfg].topeColchon, conTopeColchon = !!(TCOL && fecha >= TCOL.desdeDia);
  const LIM = conTopeColchon ? Math.min(LIM0, r2(Math.max(TCOL.minimo, TCOL.fraccion * (estado.saldo - estado.piso)))) : LIM0;
  const topeTxt = LIM !== C.limiteDiario ? 'tope diario $' + LIM + (conTopeColchon && LIM < LIM0 ? ' (½ del colchón)' : '') : null;
  const TECHO = (topesC && topesC.gananciaDiaria) || (C[defCuenta.cfg] && C[defCuenta.cfg].gananciaDiaria) || null;   // 10-dic, D2: +$900 cierra y para el día
  // 27-dic (Guillermo: "si, prográmalo y súbelo"): freno de pérdidas seguidas (D2 y D4, `frenoPerdidas` en su config). Tras N operaciones
  // cerradas en pérdida seguidas en el día no se abre nada más ese día; lo abierto sigue con su stop y su meta. Semana del 21 al 28-dic
  // con el freno: D2 −$1.071 → −$485, D4 −$688 → −$290 (las demás cuentas no tuvieron 2 pérdidas seguidas en un mismo día). Backtest
  // del 26-dic, D4 sola, 2 años con $1 de deslizamiento: −$6.563 → −$1.414. Rige desde `desdeDia` (no es retroactivo).
  const FRENO = C[defCuenta.cfg] && C[defCuenta.cfg].frenoPerdidas;
  const conFreno = !!(FRENO && fecha >= FRENO.desdeDia);
  const spx = velasDia.map((v) => ({ ...v, m: mm(v.hora) })).filter((v) => v.m >= 570).sort((a, b) => a.m - b.m);
  const velas = (mes && mes.length ? mes.map((v) => ({ ...v, m: v.ms })) : spx.map((v) => ({ ...v, m: v.m + 360 }))).sort((a, b) => a.m - b.m);
  const res = { fecha, trades: [], saltadas: [], pnl: 0, quemada: null, pausa: null, abierta: null, abiertas: [], tt: null, r30: null, precio: mes && mes.length ? instr : 'SPX' };
  if (!velas.length) return res;
  const ultMin = velas[velas.length - 1].m;
  const ultSpx = spx.length ? spx[spx.length - 1].m : -1;
  const cerrada = (x) => x.fin <= ultSpx + (completo ? 1 : 0);
  const sen = senales(cuenta.modo, fecha, previas, velasDia, cerrada, decisiones);
  const { tt, r30 } = sen;
  // señales del SPX (minuto real) → minuto de sesión y precio del MES al cierre de su vela
  const precioEn = (ms) => { let u = null; for (const v of velas) { if (v.m >= ms) break; u = v; } return u ? u.c : null; };
  const lista = sen.lista.map((x) => (x.ses ? x : { ...x, fin: msDeReal(x.fin), c: res.precio !== 'SPX' ? (precioEn(msDeReal(x.fin)) ?? x.c) : x.c, cSpx: x.c }));
  // de noche, A y B: señales del propio MES con su filtro (solo si hay velas del MES). 26-dic: el CIAR de D1 MNQ, sobre las del MNQ
  if (res.precio !== 'SPX' && cuenta.modo === 'ciar') lista.push(...senalesCiar(fecha, mesPrevias, mes, (x) => x.fin <= ultMin + (completo ? 1 : 0), C[defCuenta.cfg || 'cuentaD']));
  if (res.precio !== 'SPX' && cuenta.modo !== 'validada' && cuenta.modo !== 'ciar') {
    const id = cuenta.modo === 'principal' ? 'A' : 'B';
    lista.push(...senalesNoche(id, fecha, mesPrevias, mes, (x) => x.fin <= ultMin + (completo ? 1 : 0)));
    lista.sort((a, b) => a.fin - b.fin);
  }
  res.tt = tt; res.r30 = r30 != null ? r2(r30) : null;
  // 22-dic (Guillermo: "si tenemos una posible entrada cerca de una noticia vamos a esperar... 2 minutos antes y hasta 2 minutos
  // despues... para todas las estrategias... solo noticias 3 estrellas"): desde el 23-dic, una señal que cae entre T−2 y T+2 de una
  // noticia de 3 estrellas de Investing no abre en su minuto: espera y entra a T+2 al precio de ese momento, salvo que antes llegue
  // una señal contraria. La señal contraria del CIAR igual CIERRA en su minuto (las salidas no se congelan). C es manual: no aplica.
  const congela = cuenta.id === 'C' ? [] : fuenteNoticias(fecha).map((h) => [msDeReal(mm(h)) - 2, msDeReal(mm(h)) + 2, h]);
  if (congela.length) {
    const enCongela = (m) => congela.find(([a, b]) => m >= a && m < b);
    const nueva = [];
    for (const s of lista) {
      const w = !s.fija && enCongela(s.fin);
      if (!w) { nueva.push(s); continue; }
      if (s.ciar) nueva.push({ ...s, soloCierra: true });
      const [, fin, h] = w, motivo = `noticia 3★ de las ${h}`;
      const key = { hora: s.horaClic || hmS(s.fin), senal: s.hm, lado: s.lado, orden: s.orden, precio: r2(s.c), tt: s.tt ?? tt };
      if (s.ciar && !s.abre) continue;   // no iba a abrir: solo cierra
      if (lista.some((x) => x !== s && x.fin > s.fin && x.fin <= fin && x.lado !== s.lado)) { res.saltadas.push({ ...key, motivo: `${motivo}: anulada por una señal contraria antes de ${hmS(fin)}` }); continue; }
      if (fin - 1 > ultMin) { res.saltadas.push({ ...key, motivo: `${motivo}: congelada, entra a las ${hmS(fin)} si sigue valiendo` }); continue; }
      const c = precioEn(fin);
      if (c == null) { res.saltadas.push({ ...key, motivo }); continue; }
      nueva.push({ ...s, fin, c, horaClic: undefined, noticia: `${h} (señal ${s.horaClic || hmS(s.fin)})` });
    }
    lista.length = 0; lista.push(...nueva.sort((a, b) => a.fin - b.fin));
  }
  const flat = msDeReal(planoReal(cierreMin));
  const enFondeada = estado.fase === 'FONDEADA';
  const noticias = enFondeada ? (C.noticiasT1[fecha] || []).map((h) => [msDeReal(mm(h)) - 2, msDeReal(mm(h)) + 2]) : [];
  const enNoticia = (m) => noticias.find(([a, b]) => m >= a && m <= b);
  const aperturas = ventanasApertura(fecha);
  const enApertura = (m) => aperturas.find(([a, b]) => m >= a && m < b);
  const esperas = esperasApertura(fecha);
  const enEspera = (m) => esperas.find(([a, b]) => m >= a && m < b);
  const multiples = !!(cuenta.multiples ?? CUENTAS.find((c) => c.id === cuenta.id)?.multiples);
  let pos = [], saldo = estado.saldo;
  const enEval = estado.fase === 'EVALUACION';
  const dir = (p) => (p.lado === 'C' ? 1 : -1);
  // cierra n contratos de una posición (por defecto todos). Un cierre parcial deja el resto vivo como runner.
  const cerrar = (p, precio, m, motivo, n = p.contratos) => {
    const pts = dir(p) * (precio - p.entrada);
    const usd = r2(pts * C.usdPunto * n - C.comision * n);
    res.trades.push({ ...p, contratos: n, salida: r2(precio), horaSalida: hmS(m), motivo, pts: r2(pts), usd, ...(n < p.contratos ? { parcial: true } : {}) });
    res.pnl = r2(res.pnl + usd); saldo = r2(saldo + usd);
    if (n < p.contratos) p.contratos -= n; else pos = pos.filter((x) => x !== p);
  };
  // 27-dic, freno: cuántas operaciones seguidas cerró en pérdida hasta ahora, contando desde la última (la mitad y el resto son una
  // sola operación; la que sigue abierta todavía no cuenta; pérdida = neto con la comisión por debajo de 0)
  const perdidasSeguidas = () => {
    const vivas = new Set(pos.map(claveOperacion)), ops = new Map();
    for (const t of res.trades) { const k = claveOperacion(t); if (vivas.has(k)) continue; const u = (ops.get(k) || 0) + t.usd; ops.delete(k); ops.set(k, u); }
    let n = 0;
    for (const u of [...ops.values()].reverse()) { if (u < 0) n++; else break; }
    return n;
  };
  // precio al que el saldo de las abiertas (todas del mismo lado) toca el piso
  // 1-dic (Guillermo: "no estamos siendo estrictos"): el piso del día es el más alto entre el drawdown EOD y el límite diario de
  // 1.000 (add-on DLL: "soft pause" hasta el día siguiente). Los dos cuentan lo NO realizado y la comisión de salida: MFFU no
  // publica si su DLL mira solo lo realizado, así que se toma la lectura más dura.
  const pisoDLL = LIM ? r2(estado.saldo - LIM) : -Infinity;
  const pisoDia = () => Math.max(estado.piso, pisoDLL);
  const esDLL = () => pisoDLL > estado.piso;
  const precioPiso = (ps) => {
    const k = ps.reduce((a, p) => a + p.contratos * C.usdPunto, 0), d = dir(ps[0]);
    const ctr = ps.reduce((a, p) => a + p.contratos, 0);
    const prom = ps.reduce((a, p) => a + p.entrada * p.contratos, 0) / ctr;
    return prom + (pisoDia() - saldo + C.comision * ctr) / (d * k);
  };
  // precio al que lo cerrado + lo abierto del día llega a `objetivo` (saldo), con la comisión de salida (mismo cálculo que el piso)
  const precioSaldo = (ps, objetivo) => {
    const k = ps.reduce((a, p) => a + p.contratos * C.usdPunto, 0), d = dir(ps[0]);
    const ctr = ps.reduce((a, p) => a + p.contratos, 0);
    const prom = ps.reduce((a, p) => a + p.entrada * p.contratos, 0) / ctr;
    return prom + (objetivo - saldo + C.comision * ctr) / (d * k);
  };
  const tocarPiso = (ps, pp, m) => {
    if (esDLL()) { for (const x of ps) cerrar(x, pp, m, topeTxt || 'límite diario'); res.pausa = hmS(m); }
    else { for (const x of ps) cerrar(x, pp, m, 'drawdown máximo'); res.quemada = hmS(m); }
  };
  // avanza las posiciones abiertas por las velas de 1 min [desde, hasta)
  const avanzar = (hasta) => {
    for (const v of velas) {
      if (!pos.length || res.quemada || res.pausa || res.techo) return;
      if (v.m >= hasta) return;
      const vivas = pos.filter((p) => v.m >= p.desde);
      if (!vivas.length) continue;
      // 1-dic (Guillermo: "cerremos la que está abierta en profit"): cierre a mano al precio del minuto en que lo pidió
      for (const p of vivas) if (p.manual && v.m >= p.manual.fin) cerrar(p, p.manual.precio, p.manual.m ?? p.manual.fin - 1, p.manual.motivo || 'cierre manual');
      if (!pos.some((p) => v.m >= p.desde)) continue;
      // 16-dic: una posición `fija` (corrección con los fills reales de TV) solo la cierra su cierre real: ni topes, ni stop, ni meta
      const vivas2 = pos.filter((p) => v.m >= p.desde && !p.fija); vivas.length = 0; vivas.push(...vivas2);
      if (!vivas.length) continue;
      // 24-dic: un STOP con soloEntradas (sp[3] false) no cierra lo abierto: solo impide abrir
      { const sp = enStop(v.m); if (sp && sp[3] !== false) { for (const p of vivas) cerrar(p, v.m === sp[0] && sp[2] != null ? sp[2] : v.o, v.m, 'STOP manual'); continue; } }
      if (v.m >= flat) { for (const p of vivas) cerrar(p, v.o, v.m, 'cierre ' + hmS(flat)); continue; }
      if (enNoticia(v.m)) { for (const p of vivas) cerrar(p, v.o, v.m, 'noticia T1'); continue; }   // plano a T−2 min
      { const ap = enApertura(v.m); if (ap) { for (const p of vivas) cerrar(p, v.o, v.m, 'antes de la apertura de ' + ap[2]); continue; } }   // 3-dic: plano 5 min antes de Asia, Londres y NY
      // 1-dic (Guillermo: "dame la opción de mover la línea de stop loss y take profit"): ajustes manuales de la cuenta C, desde el
      // minuto siguiente al cambio. Un stop movido a mano fija la nueva distancia del stop móvil; un TP cierra todo lo que quede.
      for (const p of vivas) for (const aj of p.ajustes || []) {
        if (aj.hecho || v.m < aj.fin) continue;
        aj.hecho = true;
        if (aj.stop != null) { p.stop = aj.stop; p.stopManual = true; p.trailDist = Math.max(0, dir(p) * (p.mejor - aj.stop)); if (aj.fijo) p.stopFijo = true; }
        if (aj.tieneMeta) p.meta = aj.meta;
        if (aj.mitad != null && !p.parcialHecho) p.mitad = aj.mitad;   // 1-dic: la línea de la mitad también se mueve
        if (aj.quitarMitad && !p.parcialHecho) { p.mitad = null; p.parcialHecho = true; p.sinMitad = true; }   // 28-dic: mitad borrada en TV
      }
      const d = dir(vivas[0]), extremo = d > 0 ? v.l : v.h;
      // 8-dic (Guillermo, informe de futuros): recorrido máximo a favor (MFE) y en contra (MAE) en puntos, solo para medir; no decide
      // nada. Topes: en contra, hasta el stop si está del lado de la pérdida (ahí se sale); a favor, hasta la meta si hay meta.
      for (const p of vivas) {
        let f = d > 0 ? v.h - p.entrada : p.entrada - v.l, a = d > 0 ? p.entrada - v.l : v.h - p.entrada;
        const dStop = d * (p.entrada - p.stop); if (dStop > 0) a = Math.min(a, dStop);
        if (p.meta != null) f = Math.min(f, d * (p.meta - p.entrada));
        p.mfe = r2(Math.max(p.mfe || 0, f)); p.mae = r2(Math.max(p.mae || 0, a));
      }
      // stops en orden de cercanía (el más cercano al precio primero); antes de cada uno se mira si el piso llega antes
      const porStop = [...vivas].sort((a, b) => d * (b.stop - a.stop));
      const paradas = new Set();
      for (const p of porStop) {
        const resto = vivas.filter((x) => !paradas.has(x));
        const pp = precioPiso(resto);
        const alcanzaPiso = d > 0 ? extremo <= pp : extremo >= pp;
        if (alcanzaPiso && (d > 0 ? pp >= p.stop : pp <= p.stop)) { tocarPiso(resto, pp, v.m); return; }
        if (d > 0 ? v.l <= p.stop : v.h >= p.stop) { cerrar(p, p.stop, v.m, p.stopManual ? 'stop movido' : p.stop === p.stop0 ? 'stop' : 'stop móvil'); paradas.add(p); }   // el stop vigente al empezar la vela, antes que la meta o la mitad (conservador)
        else break;
      }
      const resto = vivas.filter((x) => !paradas.has(x));
      if (resto.length) {   // ¿el piso se toca sin que salte ningún stop más?
        const pp = precioPiso(resto);
        if (d > 0 ? extremo <= pp : extremo >= pp) { tocarPiso(resto, pp, v.m); return; }
      }
      if (TECHO && resto.length) {   // 10-dic, D2: ¿el día llega a +$900 antes que la meta?
        const pt = precioSaldo(resto, r2(estado.saldo + TECHO));
        const metaAntes = resto.some((p) => p.meta != null && d * (p.meta - pt) < 0 && (d > 0 ? v.h >= p.meta : v.l <= p.meta));
        if (!metaAntes && (d > 0 ? v.h >= pt : v.l <= pt)) { for (const x of [...resto]) cerrar(x, r2(pt), v.m, 'tope ganancia $' + TECHO); res.techo = hmS(v.m); return; }
      }
      for (const p of resto) {
        if (p.meta != null && (d > 0 ? v.h >= p.meta : v.l <= p.meta)) { cerrar(p, p.meta, v.m, p.ajustes && p.ajustes.some((a) => a.tieneMeta) ? 'take profit' : 'meta'); continue; }
        // a +20 pts ($100 por MES) se cierra la mitad; el resto sigue de runner
        const nivel = p.mitad != null ? p.mitad : p.entrada + d * C.parcialPts;
        if (C.parcialPts && !p.parcialHecho && (d > 0 ? v.h >= nivel : v.l <= nivel)) {
          // 1-dic (Guillermo: "con 3 contratos cierra 2 y deja 1 runner"): la mitad redondea hacia ARRIBA; con 1 contrato no hay mitad
          const n = p.contratos > 1 ? Math.ceil(p.contratos * C.parcialFrac) : 0;
          if (n >= 1) cerrar(p, r2(nivel), v.m, `mitad +${r2(d * (nivel - p.entrada))}`, n);
          p.parcialHecho = true;
        }
      }
      // la vela terminó: el stop de lo que sigue abierto sube con el mejor precio (vale desde la vela siguiente)
      if (C.trailingPts) for (const p of resto) if (pos.includes(p) && !p.stopFijo) {
        p.mejor = d > 0 ? Math.max(p.mejor, v.h) : Math.min(p.mejor, v.l);
        const nuevo = r2(p.mejor - d * (p.trailDist ?? C.trailingPts));
        if (d > 0 ? nuevo > p.stop : nuevo < p.stop) p.stop = nuevo;
      }
      if (v.m === ultMin && !completo) return;
    }
  };
  for (let s of lista) {   // let: el cierre único de B le cuelga "manual"
    if (res.quemada) break;
    avanzar(s.fin);
    if (res.quemada) break;
    // 1-dic (Guillermo: "la entrada se demoró mucho"): en C la hora es la del CLIC; la simulación vigila desde el minuto siguiente
    const key = { hora: s.horaClic || hmS(s.fin), senal: s.hm, lado: s.lado, orden: s.orden, precio: r2(s.c), ...(s.cSpx != null && s.cSpx !== s.c ? { precioSpx: r2(s.cSpx) } : {}), ...(s.noche ? { noche: true } : {}), ...(s.origen ? { origen: s.origen } : {}), ...(s.suma ? { suma: s.suma } : {}), ...(s.noticia ? { noticia: s.noticia } : {}), tt: s.tt ?? tt };   // ?? y no ||: la entrada manual tiene tt 0
    if (s.soloCierra) { if (pos.length && pos[0].lado !== s.lado && s.fin < flat) for (const p of [...pos]) cerrar(p, r2(s.c), s.fin, 'señal contraria'); continue; }   // 22-dic: noticia
    if (enStop(s.fin)) { res.saltadas.push({ ...key, motivo: 'STOP manual' }); continue; }   // 11-dic: la cuenta está en STOP
    // 7-dic, cuenta D: la señal contraria cierra la abierta (al cierre de su vela de 5m); abre solo si va a favor de la tendencia de 15m
    if (s.ciar) {
      if (pos.length && pos[0].lado !== s.lado && s.fin < flat) for (const p of [...pos]) cerrar(p, r2(s.c), s.fin, 'señal contraria');
      if (!s.abre) { res.saltadas.push({ ...key, motivo: 'contra la tendencia de 15m' }); continue; }
    }
    if (s.fin >= flat) { res.saltadas.push({ ...key, motivo: 'después del cierre' }); continue; }
    if (enNoticia(s.fin)) { res.saltadas.push({ ...key, motivo: 'noticia T1 (±2 min, fondeada)' }); continue; }
    { const ap = enApertura(s.fin); if (ap) { res.saltadas.push({ ...key, motivo: `5 min antes de la apertura de ${ap[2]}` }); continue; } }
    // 21-dic (Guillermo: "me faltó el registro en C del último trade"): una corrección `fija` ya ocurrió en la cuenta real: la espera de
    // los primeros minutos de una apertura no la borra
    { const ep = !s.fija && enEspera(s.fin); if (ep) { res.saltadas.push({ ...key, motivo: `primeros ${ep[1] - ep[0]} min de ${ep[2]}` }); continue; } }
    if (s.filtro) { res.saltadas.push({ ...key, motivo: s.filtro }); continue; }   // 19-dic, D4: reloj / ADX (la contraria ya cerró)
    if (pos.length && !multiples) {
      // 6-dic (Guillermo: "si tenemos un 15 +1 ... vamos a meter contratos adicionales aunque ya esté abierta la señal anterior,
      // porque la tendencia inicial se mantiene"; "2 contratos más pero con un take profit más corto"; "hagámoslo solo en 15 min"):
      // A y B, una re-entrada +1 de 15m del mismo lado con la posición todavía abierta suma 2 MES con su propio stop 20 que sigue
      // al mejor precio y take profit +6 (los dos juntos, sin mitad). Una sola vez por posición; los mismos topes de siempre.
      const X = C.extraReentrada, tx = s.tt ?? tt;
      if (cuenta.modo !== 'validada' && !s.ciar && tx === X.TT && s.orden === 2 && pos[0].lado === s.lado && !pos.some((p) => p.extra) && (fecha > X.desdeDia || (fecha === X.desdeDia && s.fin >= X.desdeMs))) {
        const enUsoX = pos.reduce((a, p) => a + p.contratos, 0);
        if (enUsoX + X.contratos > C.maxContratos) { res.saltadas.push({ ...key, motivo: `extra +1: máximo de MFFU (${C.maxContratos} MES)` }); continue; }
        if (res.pausa || (LIM && res.pnl <= -LIM)) { res.saltadas.push({ ...key, motivo: 'extra +1: límite diario de pérdida' }); continue; }
        if (TECHO && (res.techo || res.pnl >= TECHO)) { res.saltadas.push({ ...key, motivo: 'extra +1: tope ganancia $' + TECHO }); continue; }
        if (!TECHO && enEval && C.topeDiario && res.pnl >= C.topeDiario) { res.saltadas.push({ ...key, motivo: 'extra +1: tope diario +800 (consistencia)' }); continue; }
        const dx = s.lado === 'C' ? 1 : -1, e = r2(s.c);
        pos.push({ ...key, entrada: e, stop: r2(e - dx * C.stopPts), stop0: r2(e - dx * C.stopPts), mejor: e, meta: r2(e + dx * X.metaPts), mitad: null, parcialHecho: true, desde: s.fin, contratos: X.contratos, reentrada: true, extra: true });
        continue;
      }
      res.saltadas.push({ ...key, motivo: 'posición abierta' }); continue;
    }
    if (pos.length && pos[0].lado !== s.lado) { res.saltadas.push({ ...key, motivo: 'contraria a la abierta (MFFU no permite cobertura)' }); continue; }
    const enUso = pos.reduce((a, p) => a + p.contratos, 0);
    const reglaAB = cuenta.modo !== 'validada' && !s.ciar && rigeReglaAB(fecha, s.fin);   // 3-dic: A y B → 6 MES y meta +10
    const ctr = s.contratos || (reglaAB ? C.reglaAB.contratos : C.contratos);
    if (enUso + ctr > C.maxContratos) { res.saltadas.push({ ...key, motivo: `máximo de MFFU (${C.maxContratos} MES)` }); continue; }
    if (res.pausa || (LIM && res.pnl <= -LIM)) { res.saltadas.push({ ...key, motivo: topeTxt ? topeTxt + ' (no se opera más hoy)' : 'límite diario de pérdida (pausa hasta mañana)' }); continue; }
    if (TECHO && (res.techo || res.pnl >= TECHO)) { res.saltadas.push({ ...key, motivo: 'tope ganancia $' + TECHO + ' (no se opera más hoy)' }); continue; }
    if (!TECHO && enEval && C.topeDiario && res.pnl >= C.topeDiario) { res.saltadas.push({ ...key, motivo: 'tope diario +800 (consistencia)' }); continue; }
    if (conFreno && perdidasSeguidas() >= FRENO.seguidas) { res.saltadas.push({ ...key, motivo: `freno: ${FRENO.seguidas} pérdidas seguidas (no se abre más hoy)` }); continue; }   // 27-dic, D2 y D4
    const d = s.lado === 'C' ? 1 : -1;
    const tts = s.tt ?? tt;
    const cu = cuenta.modo !== 'validada' && C.cierresUnicosAB.find((x) => x.cuenta === cuenta.id && x.fecha === fecha && x.desde === s.fin);
    if (cu) s = { ...s, manual: { fin: msDeReal(cu.at) + 1, precio: cu.precio } };
    const mt = reglaAB ? (C.reglaAB.metaPorTT[tts] ?? C.reglaAB.metaPts) : s.metaPts != null ? s.metaPts : metaDe(fecha);   // C: meta congelada en la decisión
    pos.push({ ...key, entrada: r2(s.c), stop: r2(s.c - d * C.stopPts), stop0: r2(s.c - d * C.stopPts), mejor: r2(s.c), meta: mt != null ? r2(s.c + d * mt) : null, mitad: reglaAB && C.reglaAB.mitadPorTT[tts] != null ? r2(s.c + d * C.reglaAB.mitadPorTT[tts]) : s.mitadPts != null ? r2(s.c + d * s.mitadPts) : C.parcialPts ? r2(s.c + d * C.parcialPts) : null, desde: s.fin, contratos: ctr, reentrada: !!s.reentrada, ...(s.manual ? { manual: s.manual } : {}), ...(s.ajustes && s.ajustes.length ? { ajustes: s.ajustes } : {}), ...(s.ciar ? { stopFijo: true, ...(s.mitadPts == null ? { mitad: null, parcialHecho: true } : {}) } : {}), ...(s.sinMitad ? { mitad: null, parcialHecho: true, sinMitad: true } : {}), ...(s.fija ? { fija: true } : {}) });
  }
  avanzar(24 * 60);
  // 3-dic: un cierre manual ya pedido se asienta en el acto, aunque la vela de su minuto todavía no haya llegado
  for (const p of [...pos]) if (p.manual && p.manual.m != null && p.manual.fin === p.manual.m && !res.quemada && !res.pausa && !res.techo) cerrar(p, p.manual.precio, p.manual.m, p.manual.motivo || 'cierre manual');
  // 11-dic: un STOP pedido en un minuto cuya vela todavía no llegó se asienta en el acto, al precio del clic (como el cierre manual)
  if (pos.length && !res.quemada && !res.pausa && !res.techo) { const sp = STOPS.find(([a, b, pr, cierra]) => cierra !== false && pr != null && a > ultMin && a < b); if (sp) for (const p of [...pos]) if (p.desde <= sp[0]) cerrar(p, sp[2], sp[0], 'STOP manual'); }
  if (pos.length && completo) { const u = velas.filter((v) => v.m < flat).pop() || velas[velas.length - 1]; for (const p of [...pos]) cerrar(p, u.c, u.m, 'cierre del día'); }
  // 1-dic (Guillermo: "muevo el stop pero no se queda, vuelve a donde estaba"): en vivo, un ajuste que todavía no rige (rige desde
  // el minuto siguiente al cambio) ya se muestra en la posición abierta, marcado pendiente. Solo presentación: cada minuto la
  // simulación se recalcula desde cero y el ajuste entra en su minuto, como antes.
  if (!completo) for (const p of pos) for (const aj of p.ajustes || []) {
    if (aj.hecho) continue;
    if (aj.stop != null) { p.stop = aj.stop; p.stopManual = true; p.trailDist = Math.max(0, dir(p) * (p.mejor - aj.stop)); p.ajustePendiente = true; }
    if (aj.tieneMeta) { p.meta = aj.meta; p.ajustePendiente = true; }
    if (aj.mitad != null && !p.parcialHecho) { p.mitad = aj.mitad; p.ajustePendiente = true; }
    if (aj.quitarMitad && !p.parcialHecho) { p.mitad = null; p.parcialHecho = true; p.sinMitad = true; p.ajustePendiente = true; }
  }
  if (pos.length) {   // en vivo: posiciones abiertas con su resultado flotante
    const u = velas[velas.length - 1];
    res.abiertas = pos.map((p) => { const pts = dir(p) * (u.c - p.entrada); return { ...p, actual: r2(u.c), pts: r2(pts), usd: r2(pts * C.usdPunto * p.contratos) }; });
    res.abierta = res.abiertas[0];
  }
  return res;
}

// Qué habría pasado con UNA señal sola (sin las reglas de la cuenta): entra al cierre de su vela, stop/meta del día
// Con la regla de la mitad + runner, pts = promedio por contrato de las dos mitades.
function resultadoAislado(velasDia, fecha, s, cierreMin) {
  const C = CONFIG, d = s.lado === 'C' ? 1 : -1, entrada = s.precio, mt = metaDe(fecha);
  let stop = entrada - d * C.stopPts, mejor = entrada, mitad = null;
  const fin = (x) => r2(mitad != null ? (mitad + x) / 2 : x);
  const flat = planoReal(cierreMin);
  const vs = velasDia.map((x) => ({ ...x, m: mm(x.hora) })).filter((x) => x.m >= s.desde).sort((a, b) => a.m - b.m);
  for (const v of vs) {
    if (v.m >= flat) return { motivo: 'cierre', pts: fin(d * (v.o - entrada)) };
    if (d > 0 ? v.l <= stop : v.h >= stop) return { motivo: mitad != null ? 'mitad + stop móvil' : 'stop', pts: fin(d * (stop - entrada)), hora: hm(v.m) };
    if (mt != null && (d > 0 ? v.h >= entrada + d * mt : v.l <= entrada + d * mt)) return { motivo: 'meta', pts: mt, hora: hm(v.m) };
    if (C.parcialPts && mitad == null && (d > 0 ? v.h >= entrada + d * C.parcialPts : v.l <= entrada + d * C.parcialPts)) mitad = C.parcialPts;
    if (C.trailingPts) { mejor = d > 0 ? Math.max(mejor, v.h) : Math.min(mejor, v.l); const n = mejor - d * C.trailingPts; if (d > 0 ? n > stop : n < stop) stop = n; }
  }
  const u = vs[vs.length - 1];
  return u && u.m >= cierreMin - 1 ? { motivo: 'cierre del día', pts: fin(d * (u.c - entrada)) } : { motivo: 'abierta', pts: u ? fin(d * (u.c - entrada)) : null };
}

// Aplica un día cerrado al estado de la cuenta (drawdown EOD, consistencia, aprobación).
function cerrarDia(cta, dia) {
  const C = CONFIG;
  cta.dias.push({ fecha: dia.fecha, pnl: dia.pnl, n: dia.trades.length, trades: dia.trades, saltadas: dia.saltadas, tt: dia.tt, r30: dia.r30, quemada: dia.quemada, pausa: dia.pausa || null, fase: cta.fase });
  cta.saldo = r2(cta.saldo + dia.pnl);
  if (dia.quemada) { cta.estado = 'QUEMADA'; cta.fechaEstado = dia.fecha; cta.motivoEstado = 'drawdown máximo'; return; }
  // MFFU: al menos un trade cada 7 días (evaluación y fondeada)
  if (dia.trades.length) cta.ultimoTrade = dia.fecha;
  const ref = cta.ultimoTrade || cta.inicio;
  if ((Date.parse(dia.fecha) - Date.parse(ref)) / 86400000 >= C.inactividadDias) { cta.estado = 'QUEMADA'; cta.fechaEstado = dia.fecha; cta.motivoEstado = 'inactividad (7 días sin operar)'; return; }
  cta.maxEOD = Math.max(cta.maxEOD, cta.saldo);
  const piso = cta.maxEOD - C.drawdown;
  cta.piso = cta.fase === 'FONDEADA' ? Math.min(piso, C.saldoInicial + 100) : piso;   // fondeada: se bloquea en inicial + 100
  if (cta.saldo <= cta.piso) { cta.estado = 'QUEMADA'; cta.fechaEstado = dia.fecha; cta.motivoEstado = 'drawdown máximo'; return; }
  if (cta.fase === 'EVALUACION') {
    const deFase = cta.dias.filter((d) => d.fase === 'EVALUACION');
    const gan = r2(cta.saldo - C.saldoInicial), operados = deFase.filter((d) => d.n > 0).length;
    const mejor = Math.max(0, ...deFase.map((d) => d.pnl));
    if (gan >= C.meta && operados >= C.diasMin && mejor <= C.consistencia * gan) {
      cta.aprobada = dia.fecha; cta.fase = 'FONDEADA'; cta.saldo = C.saldoInicial; cta.maxEOD = C.saldoInicial; cta.piso = C.saldoInicial - C.drawdown;
    }
  } else if (C.retiros && dia.fecha >= C.retiros.desde) {
    // 28-dic: retiro simulado (ver CONFIG.retiros). Solo es posible con el saldo en 52.600 o más, y desde 52.100 el piso ya está
    // congelado en inicial + 100: el retiro baja el saldo pero no mueve el piso. Un día de aprobación no llega acá (saldo recién reiniciado).
    const disp = r2(cta.saldo - C.saldoInicial - C.colchon);
    if (disp >= C.retiroMin) {
      cta.saldo = r2(cta.saldo - disp);
      (cta.retiros = cta.retiros || []).push({ fecha: dia.fecha, monto: disp, neto: r2(disp * C.retiros.reparto), saldo: cta.saldo });
      cta.dias[cta.dias.length - 1].retiro = disp;
    }
  }
}

const REHACER_DIAS = [{ cuenta: 'C', fecha: '2026-12-24' }];

function cuentaNueva(c, inicio) {
  return { ...c, inicio, fase: 'EVALUACION', estado: 'ACTIVA', saldo: CONFIG.saldoInicial, maxEOD: CONFIG.saldoInicial, piso: CONFIG.saldoInicial - CONFIG.drawdown, dias: [] };
}

// Resumen para la página
function resumen(cta, hoy) {
  const C = CONFIG, deFase = cta.dias.filter((d) => d.fase === cta.fase);
  const saldoVivo = r2(cta.saldo + (hoy ? hoy.pnl + (hoy.abiertas || (hoy.abierta ? [hoy.abierta] : [])).reduce((x, p) => x + p.usd, 0) : 0));
  const gan = r2(cta.saldo - C.saldoInicial);
  const mejor = Math.max(0, ...deFase.map((d) => d.pnl));
  const operados = deFase.filter((d) => d.n > 0).length;
  // 1-dic (Guillermo: "no reporta lo ejecutado hoy"): trades y acierto incluyen los trades ya cerrados de hoy
  // 8-dic (Guillermo: "un mismo trade en un solo resultado, aunque salgamos con la mitad y luego la otra mitad"): se cuentan
  // OPERACIONES (la mitad y el resto juntos, src/agrupar_trades.js), no piernas; una con el resto todavía abierto no cuenta aún
  const opsHoy = hoy ? agruparPiernas(hoy.trades, hoy.abiertas || (hoy.abierta ? [hoy.abierta] : [])) : [];
  const opsDias = cta.dias.map((d) => agruparPiernas(d.trades));
  const todas = [...opsDias.flat(), ...opsHoy.filter((o) => !o.abierta)];
  const ganadas = todas.filter((t) => t.usd > 0).length;
  const instr = instrDe(cta.id), CI = cfgInstr(instr);   // 26-dic: las pantallas rotulan los contratos y calculan el R con esto
  return {
    id: cta.id, etiqueta: (CUENTAS.find((c) => c.id === cta.id) || {}).etiqueta || cta.id, nombre: (CUENTAS.find((c) => c.id === cta.id) || cta).nombre, modo: cta.modo, inicio: cta.inicio, fase: cta.fase, estado: cta.estado, fechaEstado: cta.fechaEstado || null, motivoEstado: cta.motivoEstado || null, aprobada: cta.aprobada || null,
    instr, usdPunto: CI.usdPunto, comision: CI.comision, stopPts: CI.stopPts,
    saldo: cta.saldo, saldoVivo, gananciaViva: r2(saldoVivo - C.saldoInicial), piso: cta.piso, aPiso: r2(saldoVivo - cta.piso), ganancia: gan,
    faltaMeta: cta.fase === 'EVALUACION' ? r2(Math.max(0, C.meta - gan)) : null,
    mejorDia: mejor, maxDiaPermitido: cta.fase === 'EVALUACION' ? r2(Math.max(C.consistencia * Math.max(gan, C.meta), 0)) : null,
    consistenciaOk: cta.fase !== 'EVALUACION' || gan <= 0 || mejor <= C.consistencia * gan,
    diasOperados: operados, diasMin: C.diasMin,
    retiroDisponible: cta.fase === 'FONDEADA' ? r2(Math.max(0, cta.saldo - C.saldoInicial - C.colchon)) : null,
    // 28-dic: retiros simulados de la fondeada (CONFIG.retiros); la ganancia de la fondeada se muestra con lo retirado sumado
    retiros: cta.retiros || [], retirado: r2((cta.retiros || []).reduce((x, r) => x + r.monto, 0)), retiradoNeto: r2((cta.retiros || []).reduce((x, r) => x + r.neto, 0)),
    trades: todas.length, ganadas, aciertoPct: todas.length ? Math.round((100 * ganadas) / todas.length) : null,
    dias: cta.dias.map((d, i) => ({ fecha: d.fecha, pnl: d.pnl, n: opsDias[i].length, piernas: d.n, tt: d.tt, r30: d.r30, fase: d.fase, quemada: d.quemada, pausa: d.pausa || null, retiro: d.retiro || null, trades: d.trades, operaciones: opsDias[i], saltadas: d.saltadas })),
    hoy: hoy ? { ...hoy, operaciones: opsHoy } : null,
  };
}

class FondeoDemo {
  constructor({ hiro, calendario, dataDir, log = console.log, mes = null }) {
    this.hiro = hiro; this.cal = calendario; this.log = log; this.mes = mes;   // 1-dic: precio del MES (src/mes.js)
    this.file = path.join(dataDir, 'fondeo_demo.json');
    this.estado = this.leer();
    this.vivo = {}; this.sim = null; this._ocupado = false;
    this.rehacerDias(REHACER_DIAS);
  }
  // 24-dic: un día ya cerrado al que se le agregaron correcciones de fills reales (CONFIG.correccionesTv) se rehace UNA vez: se
  // saca el día (si es el último de la cuenta), se recalculan saldo, máximo EOD, piso y último trade con los días que quedan, y el
  // tick siguiente lo vuelve a simular y cerrar con las correcciones. Queda anotado en estado.rehechos para no repetirlo.
  rehacerDias(lista) {
    if (!this.estado || !Array.isArray(this.estado.cuentas)) return;
    this.estado.rehechos = this.estado.rehechos || [];
    let cambio = false;
    for (const { cuenta, fecha } of lista) {
      const k = cuenta + '|' + fecha;
      if (this.estado.rehechos.includes(k)) continue;
      this.estado.rehechos.push(k); cambio = true;
      const cta = this.estado.cuentas.find((c) => c.id === cuenta);
      const ult = cta && cta.dias[cta.dias.length - 1];
      if (!cta || cta.estado === 'QUEMADA' || cta.aprobada || !ult || ult.fecha !== fecha) { this.log(`[fondeo-demo] rehacer ${k}: no aplica`); continue; }
      cta.dias.pop();
      let saldo = CONFIG.saldoInicial, maxEOD = saldo, ultTrade = null;
      for (const d of cta.dias) { saldo = r2(saldo + d.pnl); maxEOD = Math.max(maxEOD, saldo); if (d.n) ultTrade = d.fecha; }
      Object.assign(cta, { saldo, maxEOD, piso: maxEOD - CONFIG.drawdown });
      if (ultTrade) cta.ultimoTrade = ultTrade; else delete cta.ultimoTrade;
      this.log(`[fondeo-demo] rehacer ${k}: día sacado (pnl ${ult.pnl}), saldo ${saldo}`);
    }
    if (cambio) this.guardar();
  }
  leer() {
    try {
      const e = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const c of CUENTAS) if (!e.cuentas.some((x) => x.id === c.id)) e.cuentas.push(cuentaNueva(c, c.inicio || this.cal.fechaET()));   // 30-nov: C
      e.decisiones = e.decisiones || [];
      return e;
    } catch { /* primera vez */ }
    const inicio = this.cal.fechaET();
    return { creado: new Date().toISOString(), cuentas: CUENTAS.map((c) => cuentaNueva(c, inicio)), decisiones: [] };
  }
  guardar() { try { fs.writeFileSync(this.file, JSON.stringify(this.estado)); } catch (e) { this.log('[fondeo-demo] no se pudo guardar: ' + e.message); } }
  diasMercado(desde, hasta) {
    const out = [];
    for (let t = Date.parse(desde + 'T17:00:00Z'); t <= Date.parse(hasta + 'T17:00:00Z'); t += 86400000) {
      const d = new Date(t); if (this.cal.esDiaDeMercado(d)) out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }
  async velasDe(fecha) {
    let v = this.hiro.serie(fecha).velas;
    if (!v.length) { const x = await this.hiro.cargarVelas(fecha); v = x ? Object.keys(x).sort().map((h) => ({ hora: h, ...x[h] })) : []; }
    return v;
  }
  cierreDe(fecha) { return this.cal.horaCierreMin(new Date(fecha + 'T17:00:00Z')); }
  // día de sesión de MFFU en curso (desde las 6 pm es el del día de mercado siguiente) y minuto de sesión
  sesionAhora() {
    const s = sesionDe(Date.now());
    if (s) return s;
    return { dia: this.cal.fechaET(), ms: msDeReal(this.cal.minutosET()) };   // fuera de sesión (fin de semana, 5–6 pm): el día de calendario
  }
  // 26-dic: `instr` = MES (por defecto) o MNQ (la cuenta D1 MNQ); las velas salen del mismo colector (src/mes.js)
  mesPrevias(fecha, instr = 'MES') { try { return this.mes ? this.mes.previas(fecha, 3, instr) : []; } catch { return []; } }
  velasMes(fecha, instr = 'MES') { try { return this.mes ? this.mes.sesion(fecha, contratoDe(fecha, instr).simbolo) : []; } catch (e) { this.log(`[fondeo-demo] ${instr}: ` + e.message); return []; } }
  ultimaVela(instr = 'MES') { return this.mes ? this.mes.ultima(contratoDe(this.cal.fechaET(), instr).simbolo) : null; }
  // último precio para una aprobación / cierre manual: el del MES si está fresco, si no el del SPX
  // 26-dic: para el MNQ solo su propio precio (el SPX no sirve): sin vela fresca, sin precio
  ultimoPrecio(fecha, instr = 'MES') {
    const m = this.velasMes(fecha, instr), um = m[m.length - 1];
    if (um && Date.now() - um.t < 5 * 60000) return { precio: r2(um.c), fuente: instr };
    if (instr !== 'MES') return { precio: null, fuente: null };
    const v = this.hiro.serie(this.cal.fechaET()).velas, u = v[v.length - 1];
    return u ? { precio: r2(u.c), fuente: 'SPX' } : { precio: null, fuente: null };
  }
  // base = MES − SPX en el último minuto que tienen los dos (para dibujar las posiciones del MES sobre el gráfico del SPX)
  // 1-dic: de noche el SPX no cotiza y no hay base en vivo: se usa la última medida (la del cierre), guardada en el estado
  baseConFuente() {
    const b = this.base();
    if (b != null) {
      const u = this.estado.ultimaBase;
      if (!u || Math.abs(u.valor - b) >= 0.25 || u.fecha !== this.cal.fechaET()) { this.estado.ultimaBase = { valor: b, fecha: this.cal.fechaET(), cuando: new Date().toISOString() }; if (!u || u.fecha !== this.cal.fechaET()) this.guardar(); }
      return { base: b, fuente: 'vivo' };
    }
    const u = this.estado.ultimaBase;
    return u ? { base: u.valor, fuente: 'cierre', fecha: u.fecha } : { base: null, fuente: null };
  }
  base() {
    const hoy = this.cal.fechaET(), v = this.hiro.serie(hoy).velas.filter((x) => String(x.hora).slice(0, 5) < '16:00'), m = this.velasMes(hoy);   // después de las 4 pm el SPX queda quieto y el MES no
    if (!v.length || !m.length) return null;
    const porHora = new Map(m.map((x) => [x.hora, x.c]));
    for (let i = v.length - 1; i >= Math.max(0, v.length - 10); i--) { const c = porHora.get(String(v[i].hora).slice(0, 5)); if (c) return r2(c - v[i].c); }
    return null;
  }
  // un tick por minuto: cierra los días pendientes y recalcula el de hoy
  // 3-dic (Guillermo: "después que le doy click para el cierre... se demora mucho... que sea automático e inmediato"): si llega una
  // decisión mientras otro recálculo está corriendo, antes se perdía y esperaba al ciclo siguiente (60 s). Ahora se encadena otro
  // recálculo al terminar, y quien lo pide puede esperarlo (la API responde con la cuenta ya recalculada).
  // 8-dic (Guillermo: "cuando el precio cruza el tp el cierre se demora demasiado en mostrarse"): el recálculo corría cada 60 s,
  // así que un take profit tocado podía tardar hasta un minuto en asentarse. Cada 2 s se mira la última vela del MES contra los
  // niveles de las posiciones abiertas (stop, take profit, mitad) y, si alguno se cruzó, se recalcula en el acto (máx. 1 cada 3 s).
  // Con posiciones abiertas también se recalcula cada 15 s, para que el flotante esté al día. No cambia ninguna regla: la
  // simulación es la misma, solo corre antes.
  vigilarNiveles() {
    try {
      // 26-dic: cada cuenta contra la última vela de SU instrumento (las del MNQ no se comparan con el MES)
      const porInstr = {};
      for (const [id, r] of Object.entries(this.vivo || {})) for (const p of (r && r.abiertas) || []) (porInstr[instrDe(id)] = porInstr[instrDe(id)] || []).push(p);
      if (!Object.keys(porInstr).length || !this.mes || this._ocupado) return;
      const cruza = Object.entries(porInstr).some(([instr, vivas]) => {
        const u = this.ultimaVela(instr); if (!u) return false;
        return vivas.some((p) => {
          const d = p.lado === 'C' ? 1 : -1, toca = (n) => n != null && (d > 0 ? u.h >= n : u.l <= n);
          return (d > 0 ? u.l <= p.stop : u.h >= p.stop) || toca(p.meta) || (!p.parcialHecho && toca(p.mitad));
        });
      });
      const ahora = Date.now();
      if ((cruza && ahora - (this._ultTick || 0) > 3000) || ahora - (this._ultTick || 0) > 15000) this.tick();
    } catch (e) { this.log('[fondeo-demo] vigilarNiveles: ' + e.message); }
  }
  // 11-dic (Guillermo: "programa un botón de stop en la bitácora, por estrategia, para usarla a discreción"): STOP por cuenta.
  // estado.stops = [{cuenta, dia, m, precio, fuente, cuando, fin: null | {dia, m, cuando}}] (día y minuto de SESIÓN). Al poner el STOP
  // se cierra lo abierto de esa cuenta al precio del clic y no abre nada hasta reanudar (aunque pasen días). No toca las demás.
  // Desde el 24-dic (soloEntradas) ya no cierra lo abierto.
  stopsDe(id, fecha) {
    const out = [];
    for (const s of this.estado.stops || []) {
      if (s.cuenta !== id || s.dia > fecha || (s.fin && s.fin.dia < fecha)) continue;
      const a = s.dia === fecha ? s.m : -Infinity;
      const b = !s.fin || s.fin.dia > fecha ? Infinity : Math.max(s.fin.m, s.dia === fecha ? s.m + 1 : -Infinity);
      out.push([a, b, s.dia === fecha ? s.precio : null, !s.soloEntradas]);
    }
    return out;
  }
  enStop(id) { return (this.estado.stops || []).find((s) => s.cuenta === id && !s.fin) || null; }
  stopsActivos() { return (this.estado.stops || []).filter((s) => !s.fin).map((s) => ({ cuenta: s.cuenta, dia: s.dia, hora: hmS(s.m), precio: s.precio, cuando: s.cuando, soloEntradas: !!s.soloEntradas })); }
  // 27-dic (Guillermo: "en donde dice posiciones, cuando marque manualmente para cerrar, y que este en proceso, pasar la palabra cerrar
  // a cerrando"): los cierres manuales de la hoja Posiciones pedidos en la última media hora. Mientras la operación siga abierta, su
  // botón dice «Cerrando…» (filas_fondeo.js); pasada la media hora vuelve a «✕ Cerrar», por si el cierre no llegó y hay que pedirlo otra vez.
  cierresManuales() {
    const desde = Date.now() - 30 * 60000;
    return (this.estado.stops || []).filter((s) => s.cierreManual && Date.parse(s.cuando) >= desde)
      .map((s) => ({ cuenta: s.cuenta, dia: s.dia, hora: hmS(s.m), cuando: s.cuando, pendiente: s.precio == null }));
  }
  stopCuenta({ cuenta, accion, cerrar }) {
    if (!this.estado.cuentas.some((c) => c.id === cuenta)) return { ok: false, error: 'cuenta inválida' };
    const { dia, ms } = this.sesionAhora(), activo = this.enStop(cuenta);
    this.estado.stops = this.estado.stops || [];
    if (accion === 'stop') {
      if (activo) return { ok: false, error: `ya estaba en STOP desde las ${hmS(activo.m)}` };
      const { precio, fuente } = this.ultimoPrecio(dia, instrDe(cuenta));   // 26-dic: el precio de SU instrumento (D1 MNQ: el MNQ)
      // 24-dic (Guillermo: "que el stop no cierre las abiertas"): desde ahora el STOP solo impide abrir; lo abierto sigue con su
      // stop y su meta. Los STOP anteriores conservan su cierre (no retroactivo).
      // 24-dic (Guillermo: "cierralas"): con `cerrar: true` el STOP cierra lo abierto de esa cuenta al precio del momento (cierre manual
      // de A/B/D, que no tienen botón propio); se reanuda aparte si no se quiere dejar la cuenta frenada.
      this.estado.stops.push({ cuenta, dia, m: ms, precio, fuente, cuando: new Date().toISOString(), fin: null, soloEntradas: !cerrar });
    } else if (accion === 'reanudar') {
      if (!activo) return { ok: false, error: 'no estaba en STOP' };
      activo.fin = { dia, m: ms, cuando: new Date().toISOString() };
    } else return { ok: false, error: 'accion: stop | reanudar' };
    this.guardar();
    return { ok: true, cuenta, accion, stops: this.stopsActivos() };
  }
  // 24-dic (Guillermo: "podemos hacer un cierre manual? en la hoja de posiciones no tengo esa opción"): botón «Cerrar» de A/B/D
  // en la hoja Posiciones. Es un STOP que cierra lo abierto y se reanuda en el mismo minuto: cierra al precio del momento (motivo
  // «STOP manual») y la cuenta sigue operando. No toca un STOP que la cuenta ya tuviera. C tiene su propio cierre (también en TV).
  cerrarCuenta(cuenta) {
    if (cuenta === 'C') return { ok: false, error: 'la cuenta C se cierra con su propio botón (también cierra en TradingView)' };
    if (!this.estado.cuentas.some((c) => c.id === cuenta)) return { ok: false, error: 'cuenta inválida' };
    const v = this.vivo && this.vivo[cuenta], abiertas = (v && (v.abiertas || (v.abierta ? [v.abierta] : []))) || [];
    const { dia, ms } = this.sesionAhora(), { precio, fuente } = this.ultimoPrecio(dia, instrDe(cuenta));
    // 27-dic (Guillermo: "si"): sin precio fresco (TastyTrade caído y velas de Yahoo ~10 min atrasadas) el cierre igual se anota con
    // precio null: la simulación cierra al abrir la primera vela desde el minuto del clic (ventana de 3 min por si ese minuto no
    // tiene vela). Antes respondía «sin precio» y no cerraba.
    this.estado.stops = this.estado.stops || [];
    const cuando = new Date().toISOString();
    this.estado.stops.push({ cuenta, dia, m: ms, precio, fuente, cuando, fin: { dia, m: precio == null ? ms + 3 : ms, cuando }, soloEntradas: false, cierreManual: true });
    this.guardar();
    return { ok: true, cuenta, precio, hora: hmS(ms), pendiente: precio == null, abiertasAntes: abiertas.length };
  }
  // 23-dic (Guillermo: "un botón que ponga en stop todas las cuentas de fondeo... cuando vea que el precio está muy horizontal"):
  // STOP / REANUDAR de todas las cuentas visibles (no D3 en sombra ni las quemadas), con el mismo STOP de cada cuenta. Las que ya
  // estaban como se pide se saltan sin error.
  stopTodas(accion) {
    if (accion !== 'stop' && accion !== 'reanudar') return { ok: false, error: 'accion: stop | reanudar' };
    const ids = this.estado.cuentas.filter((c) => c.estado !== 'QUEMADA' && !(CUENTAS.find((x) => x.id === c.id) || {}).sombra).map((c) => c.id);
    const hechas = [];
    for (const id of ids) if (accion === 'stop' ? !this.enStop(id) : this.enStop(id)) { const r = this.stopCuenta({ cuenta: id, accion }); if (r.ok) hechas.push(id); }
    return { ok: true, cuenta: 'todas', accion, hechas, stops: this.stopsActivos() };
  }
  tick() { if (this._ocupado) { this._otra = true; return this._promesa; } this._promesa = this._tick(); return this._promesa; }
  async _tick() {
    this._ocupado = true; this._otra = false; this._ultTick = Date.now();
    try {
      const { dia: hoy, ms: ahoraS } = this.sesionAhora();
      let cambio = false;
      for (const cta of this.estado.cuentas) {
        if (cta.estado === 'QUEMADA') continue;
        const ult = cta.dias.length ? cta.dias[cta.dias.length - 1].fecha : null;
        const desde = ult ? this.diasMercado(ult, hoy).filter((d) => d > ult)[0] : cta.inicio;
        if (!desde) continue;
        for (const f of this.diasMercado(desde, hoy)) {
          const terminado = f < hoy || ahoraS >= msDeReal(finDiaReal(this.cierreDe(f)));   // el día de MFFU termina a las 4:10 pm ET (saldo EOD)
          if (!terminado) break;
          const [velas, previas] = [await this.velasDe(f), await this.hiro.velasPrevias(f)];
          if (!velas.length || !previas) break;   // sin datos todavía: se reintenta en el próximo tick
          const instr = instrDe(cta.id);   // 26-dic: D1 MNQ se simula sobre las velas del MNQ
          cerrarDia(cta, simularDia(cta, f, previas, velas, { saldo: cta.saldo, piso: cta.piso, fase: cta.fase }, { completo: true, cierreMin: this.cierreDe(f), decisiones: this.estado.decisiones, mes: this.velasMes(f, instr), mesPrevias: this.mesPrevias(f, instr), stops: this.stopsDe(cta.id, f) }));
          cambio = true;
          if (cta.estado === 'QUEMADA') break;
        }
      }
      if (cambio) this.guardar();
      try { this.baseConFuente(); } catch { /* sin base no pasa nada */ }
      // día en curso (en vivo)
      this.vivo = {};
      // 1-dic: el día en curso empieza a las 6 pm de la víspera (MFFU); de noche solo hay MES y las entradas que apruebe Guillermo
      if (this.cal.esDiaDeMercado(new Date(hoy + 'T17:00:00Z')) && ahoraS < msDeReal(finDiaReal(this.cierreDe(hoy)))) {
        const mes = this.velasMes(hoy);
        const velas = hoy === this.cal.fechaET() ? this.hiro.serie(hoy).velas : [];
        const previas = velas.length ? await this.hiro.velasPrevias(hoy) : [];
        const porInstr = { MES: { mes, previas: null } };   // 26-dic: velas de cada instrumento una vez por tick (D1 MNQ: las del MNQ)
        const delInstr = (instr) => { const x = porInstr[instr] = porInstr[instr] || { mes: this.velasMes(hoy, instr), previas: null }; if (!x.previas) x.previas = this.mesPrevias(hoy, instr); return x; };
        if ((velas.length && previas) || mes.length) for (const cta of this.estado.cuentas) {
          if (cta.estado === 'QUEMADA' || cta.dias.some((d) => d.fecha === hoy)) continue;
          const px = delInstr(instrDe(cta.id));
          this.vivo[cta.id] = simularDia(cta, hoy, previas || [], velas, { saldo: cta.saldo, piso: cta.piso, fase: cta.fase }, { completo: false, cierreMin: this.cierreDe(hoy), decisiones: this.estado.decisiones, mes: px.mes, mesPrevias: px.previas, stops: this.stopsDe(cta.id, hoy) });
        }
      }
    } catch (e) { this.log('[fondeo-demo] ' + e.message); } finally { this._ocupado = false; }
    if (this._otra) return this._tick();
  }
  // Simulación de un rango ya cerrado (p. ej. noviembre), en memoria, para ver cómo habría ido.
  async simular(desde, hasta) {
    const clave = desde + '|' + hasta;
    if (this.sim && this.sim.clave === clave && Date.now() - this.sim.t < 6 * 3600000) return this.sim.res;
    const ctas = CUENTAS.filter((c) => c.modo !== 'validada' && !c.sombra).map((c) => cuentaNueva(c, desde)), faltan = [];   // C no tiene decisiones pasadas
    for (const f of this.diasMercado(desde, hasta)) {
      const [velas, previas] = [await this.velasDe(f), await this.hiro.velasPrevias(f)];
      if (!velas.length || !previas) { faltan.push(f); continue; }
      for (const cta of ctas) {
        if (cta.estado === 'QUEMADA') continue;
        cerrarDia(cta, simularDia(cta, f, previas, velas, { saldo: cta.saldo, piso: cta.piso, fase: cta.fase }, { completo: true, cierreMin: this.cierreDe(f) }));
      }
    }
    const res = { desde, hasta, faltan, cuentas: ctas.map((c) => resumen(c, null)) };
    this.sim = { clave, t: Date.now(), res };
    return res;
  }
  // para la página: si la simulación no está lista, se calcula en segundo plano (la primera vez puede pedir velas a dxLink)
  simulacionLista(desde, hasta) {
    const clave = desde + '|' + hasta;
    if (this.sim && this.sim.clave === clave && Date.now() - this.sim.t < 6 * 3600000) return this.sim.res;
    if (!this._simEnCurso) this._simEnCurso = this.simular(desde, hasta).catch((e) => this.log('[fondeo-demo] simulación: ' + e.message)).finally(() => { this._simEnCurso = null; });
    return null;
  }
  info({ sombra = false } = {}) {
    const esSombra = (c) => !!(CUENTAS.find((x) => x.id === c.id) || {}).sombra;
    const { cuentaD3, ...cfgVisible } = CONFIG;
    return { config: sombra ? { ...CONFIG, venceMin: VENCE_MIN } : { ...cfgVisible, venceMin: VENCE_MIN }, creado: this.estado.creado, sesion: this.sesionAhora(), base: this.baseConFuente().base, mes: this.mes ? this.mes.estado() : null, cuentas: this.estado.cuentas.filter((c) => esSombra(c) === sombra).map((c) => resumen(c, this.vivo[c.id])), decisiones: this.decisionesConResultado(), stops: this.stopsActivos(), cierres: this.cierresManuales() };
  }
  // 30-nov: decisión de Guillermo sobre una señal (panel de la hoja Discord data). Se guarda el precio y el minuto del CLIC.
  // 1-dic (Guillermo: "dejemos esa opción libre para meter más contratos cuando yo lo vea viable"): contratos por entrada, 1 a 30 MES
  decidir({ fecha, tt, lado, fin, decision, nota, precioSenal, contratos, precioTv, origen }) {
    // minutos en hora real de NY; el día es el de sesión de MFFU (desde las 6 pm, el del día siguiente)
    const hoy = this.sesionAhora().dia, ahora = this.cal.minutosET();
    if (fecha !== hoy) return { ok: false, error: 'solo se decide sobre señales de la sesión en curso' };
    if (decision === 'cerrar') return this.cerrarManual({ fecha, tt, lado, fin, precioTv });
    if ((decision === 'aprobar' || decision === 'manual') && this.enStop('C')) return { ok: false, error: `la cuenta C está en STOP desde las ${hmS(this.enStop('C').m)} (reanúdala en Prueba de fondeo)` };
    if (decision === 'excluir') return this.excluir({ fecha, tt, lado, fin, nota });
    if (decision === 'manual') return this.entradaManual({ fecha, lado, contratos, nota, precioTv, origen });
    if (decision === 'ajustar') return this.ajustar({ fecha, tt, lado, fin, stop: arguments[0].stop, meta: arguments[0].meta, mitad: arguments[0].mitad, fijo: arguments[0].fijo, quitarMitad: arguments[0].quitarMitad });
    if (!['aprobar', 'rechazar'].includes(decision) || !['C', 'V'].includes(lado) || ![5, 15].includes(+tt) || !Number.isFinite(+fin)) return { ok: false, error: 'datos inválidos' };   // tt 0 = manual: solo por decision 'manual'
    // 10-dic (clic maestro): si la aprobación se ejecutó en TradingView, la entrada va al precio del fill de TV
    const tv = Number.isFinite(+precioTv) && +precioTv > 0 ? { precio: r2(+precioTv), fuente: 'tv' } : null;
    const { precio, fuente } = tv || this.ultimoPrecio(hoy), at = ahora;
    const pasaron = msDeReal(at) - msDeReal(+fin);
    if (decision === 'aprobar' && pasaron > VENCE_MIN) return { ok: false, error: `pasaron ${pasaron} min desde la señal (vence a los ${VENCE_MIN})` };
    if (decision === 'aprobar' && msDeReal(at) >= msDeReal(planoReal(this.cierreDe(hoy)))) return { ok: false, error: 'pasada la hora de cierre de la prueba' };
    { const ap = ventanasApertura(hoy).find(([a, b]) => msDeReal(at) >= a && msDeReal(at) < b); if (decision === 'aprobar' && ap) return { ok: false, error: `no se abre en los 5 min antes de la apertura de ${ap[2]}` }; }
    { const ep = esperasApertura(hoy).find(([a, b]) => msDeReal(at) >= a && msDeReal(at) < b); if (decision === 'aprobar' && ep) return { ok: false, error: `no se abre en los primeros ${ep[1] - ep[0]} min de ${ep[2]}` }; }
    const ctr = Math.round(+contratos);
    if (contratos != null && contratos !== '' && !(ctr >= 1 && ctr <= CONFIG.maxContratos)) return { ok: false, error: `contratos entre 1 y ${CONFIG.maxContratos}` };
    const d = { fecha, tt: +tt, lado, fin: +fin, decision, contratos: ctr >= 1 ? ctr : CONFIG.cuentaC.contratos, ...(decision === 'aprobar' ? { metaPts: CONFIG.cuentaC.metaPts, mitadPts: CONFIG.cuentaC.mitadPts } : {}), ...(origen ? { origen: String(origen).slice(0, 10) } : {}), nota: String(nota || '').slice(0, 300), at, precio, fuente, precioSenal: Number.isFinite(+precioSenal) ? r2(+precioSenal) : null, cuando: new Date().toISOString() };
    const i = this.estado.decisiones.findIndex((x) => x.fecha === fecha && x.tt === d.tt && x.lado === lado && x.fin === d.fin);
    if (i >= 0) { if (this.estado.decisiones[i].decision === 'aprobar') return { ok: false, error: 'ya estaba aprobada' }; this.estado.decisiones[i] = d; }
    else this.estado.decisiones.push(d);
    this.guardar(); this.tick();
    return { ok: true, decision: d };
  }
  // 1-dic: cierre a mano de una entrada aprobada de la cuenta C, al precio del minuto actual
  cerrarManual({ fecha, tt, lado, fin, precioTv }) {
    const hoy = this.sesionAhora().dia, at = this.cal.minutosET();
    if (fecha !== hoy) return { ok: false, error: 'solo se cierra lo de la sesión en curso' };
    const d = this.estado.decisiones.find((x) => x.fecha === fecha && x.tt === +tt && x.lado === lado && x.fin === +fin && x.decision === 'aprobar');
    if (!d) return { ok: false, error: 'no hay una entrada aprobada con esos datos' };
    if (d.cierre) return { ok: false, error: 'ya tenía cierre manual' };
    // 11-dic (Guillermo: "tomar las decisiones que se acerquen más a la realidad... de cara a cuando la cuenta sea real"): un cierre
    // hecho en TradingView se asienta al precio REAL de su ejecución (precioTv), no al último precio que tenga la bitácora
    const tv = +precioTv > 0 ? { precio: r2(+precioTv), fuente: 'TV' } : null;
    const { precio, fuente } = tv || this.ultimoPrecio(hoy);
    if (precio == null) return { ok: false, error: 'sin precio' };
    d.cierre = { at, precio, fuente, inmediato: true, cuando: new Date().toISOString() };   // 3-dic: se asienta en su propio minuto, sin esperar la vela siguiente
    this.guardar(); this.tick();
    return { ok: true, decision: d };
  }
  // 1-dic (Guillermo: "posibilidad de que yo genere una entrada sin esperar la señal"): entrada MANUAL de la cuenta C, al precio del
  // MES de este momento, con las mismas reglas (stop que sigue al precio, mitad a +20, runner, plano 3:55). tt 0 = sin señal.
  entradaManual({ fecha, lado, contratos, nota, precioTv, origen }) {
    const hoy = this.sesionAhora().dia, at = this.cal.minutosET();
    if (fecha !== hoy) return { ok: false, error: 'solo en la sesión en curso' };
    if (!['C', 'V'].includes(lado)) return { ok: false, error: 'lado inválido' };
    if (msDeReal(at) >= msDeReal(planoReal(this.cierreDe(hoy)))) return { ok: false, error: 'pasada la hora de cierre de la prueba' };
    if (!this.cal.esDiaDeMercado(new Date(hoy + 'T17:00:00Z'))) return { ok: false, error: 'no hay sesión hoy' };
    { const ap = ventanasApertura(hoy).find(([a, b]) => msDeReal(at) >= a && msDeReal(at) < b); if (ap) return { ok: false, error: `no se abre en los 5 min antes de la apertura de ${ap[2]}` }; }
    { const ep = esperasApertura(hoy).find(([a, b]) => msDeReal(at) >= a && msDeReal(at) < b); if (ep) return { ok: false, error: `no se abre en los primeros ${ep[1] - ep[0]} min de ${ep[2]}` }; }
    const ctr = Math.round(+contratos);
    if (!(ctr >= 1 && ctr <= CONFIG.maxContratos)) return { ok: false, error: `contratos entre 1 y ${CONFIG.maxContratos}` };
    const tv = Number.isFinite(+precioTv) && +precioTv > 0 ? { precio: r2(+precioTv), fuente: 'tv' } : null;   // 10-dic: fill de TradingView
    const { precio, fuente } = tv || this.ultimoPrecio(hoy);
    if (precio == null) return { ok: false, error: 'sin precio en este momento' };
    if (this.estado.decisiones.some((x) => x.fecha === fecha && x.tt === 0 && x.lado === lado && x.fin === at)) return { ok: false, error: 'ya hay una entrada manual de ese lado en este minuto' };
    const d = { fecha, tt: 0, lado, fin: at, decision: 'aprobar', manualEntrada: true, ...(origen ? { origen: String(origen).slice(0, 10) } : {}), contratos: ctr, metaPts: CONFIG.cuentaC.metaPts, mitadPts: CONFIG.cuentaC.mitadPts, nota: String(nota || '').slice(0, 300), at, precio, fuente, precioSenal: precio, cuando: new Date().toISOString() };
    this.estado.decisiones.push(d);
    this.guardar(); this.tick();
    return { ok: true, decision: d };
  }
  // 1-dic: sacar una entrada de prueba de la cuenta C (no se simula: ni saldo ni estadística). Solo de días que no se han cerrado.
  excluir({ fecha, tt, lado, fin, nota }) {
    const d = this.estado.decisiones.find((x) => x.fecha === fecha && x.tt === +tt && x.lado === lado && x.fin === +fin && x.decision === 'aprobar');
    if (!d) return { ok: false, error: 'no hay una entrada aprobada con esos datos' };
    const cta = this.estado.cuentas.find((c) => c.id === 'C');
    if (cta && cta.dias.some((x) => x.fecha === fecha)) return { ok: false, error: 'ese día ya está cerrado en la cuenta C' };
    d.excluida = { cuando: new Date().toISOString(), nota: String(nota || 'prueba').slice(0, 200) };
    this.guardar(); this.tick();
    return { ok: true, decision: d };
  }
  // 1-dic: mover el stop y/o el take profit de una entrada abierta de la cuenta C. meta: número = TP, null/'' = quitar el TP.
  ajustar({ fecha, tt, lado, fin, stop, meta, mitad, fijo, quitarMitad }) {
    const hoy = this.sesionAhora().dia, at = this.cal.minutosET();
    if (fecha !== hoy) return { ok: false, error: 'solo se ajusta lo de la sesión en curso' };
    const d = this.estado.decisiones.find((x) => x.fecha === fecha && x.tt === +tt && x.lado === lado && x.fin === +fin && x.decision === 'aprobar');
    if (!d) return { ok: false, error: 'no hay una entrada aprobada con esos datos' };
    if (d.cierre) return { ok: false, error: 'esa entrada ya se cerró a mano' };
    const abierta = (this.vivo.C && (this.vivo.C.abiertas || []).find((a) => a.lado === lado && a.senal === hm(+fin)));
    if (!abierta) return { ok: false, error: 'esa entrada ya no está abierta' };
    const { precio } = this.ultimoPrecio(hoy); if (precio == null) return { ok: false, error: 'sin precio' };
    const tick = (x) => Math.round(x * 4) / 4, dd = lado === 'C' ? 1 : -1, aj = { at, cuando: new Date().toISOString() };
    if (stop != null && stop !== '') {
      const s = tick(+stop);
      if (!Number.isFinite(s) || dd * (precio - s) <= 0) return { ok: false, error: `el stop tiene que quedar ${lado === 'C' ? 'por debajo' : 'por encima'} del precio actual (${precio})` };
      aj.stop = s;
      // 21-dic (Guillermo: "movi el stop loss y en tv se bloquea"): un stop movido a mano en TradingView manda — C deja de seguir el precio
      if (fijo) aj.fijo = true;
    }
    if (meta !== undefined) {
      if (meta === null || meta === '') aj.meta = null;
      else { const m = tick(+meta); if (!Number.isFinite(m) || dd * (m - precio) <= 0) return { ok: false, error: `el take profit tiene que quedar ${lado === 'C' ? 'por encima' : 'por debajo'} del precio actual (${precio})` }; aj.meta = m; }
    }
    if (mitad != null && mitad !== '') {
      if (abierta.parcialHecho) return { ok: false, error: 'la mitad ya se cerró' };
      const mi = tick(+mitad);
      if (!Number.isFinite(mi) || dd * (mi - precio) <= 0) return { ok: false, error: `la mitad tiene que quedar ${lado === 'C' ? 'por encima' : 'por debajo'} del precio actual (${precio})` };
      aj.mitad = mi;
    }
    // 28-dic (Guillermo: "borro el tp de mitad de contratos en tv y en discord data siguen apareciendo"): la mitad que se borra en
    // TradingView también se quita en C (la pide el vigilante al ver la orden cancelada). Desde el minuto siguiente el TP o el stop
    // cierran todos los contratos, como en TradingView, donde el vigilante pone el TP por todos.
    if (quitarMitad) {
      if (abierta.parcialHecho) return { ok: false, error: abierta.sinMitad ? 'esa entrada ya no tiene mitad' : 'la mitad ya se cerró' };
      aj.quitarMitad = true;
    }
    if (!('stop' in aj) && !('meta' in aj) && !('mitad' in aj) && !aj.quitarMitad) return { ok: false, error: 'nada que ajustar' };
    (d.ajustes = d.ajustes || []).push(aj);
    this.guardar(); this.tick();   // la página vuelve a pedir el estado al instante; el ajuste ya se ve como pendiente
    return { ok: true, ajuste: aj, precio };
  }
  // 13-dic-2026 (Guillermo: "la entrada manual fue a las 19:28, en tv la está marcando más tarde"): la entrada de C nacida en
  // TradingView se fecha con la hora del FILL de TV, no con la hora en que el vigilante la vio (ese día estaba ciego y la vio a las
  // 19:34). Mueve el minuto de entrada de la más reciente de ese lado; en una manual (tt 0) también su clave `fin`.
  corregirHoraTv({ lado, tMs }) {
    const hoy = this.sesionAhora().dia, t = +tMs;
    if (!Number.isFinite(t) || t > Date.now() + 5000) return { ok: false, error: 'hora inválida' };
    const s = sesionDe(t);
    if (!s || s.dia !== hoy) return { ok: false, error: 'el fill no es de la sesión en curso' };
    const at = this.cal.minutosET(new Date(t));
    const ab = this.abiertasTv().find((a) => a.lado === lado);
    if (!ab) return { ok: false, error: 'no hay entrada de TV abierta en C de ese lado' };
    const d = this.estado.decisiones.find((x) => x.fecha === hoy && x.tt === ab.tt && x.lado === lado && x.fin === ab.fin && x.decision === 'aprobar');
    if (!d) return { ok: false, error: 'no se encontró la decisión' };
    if (d.at === at) return { ok: true, sinCambio: true, decision: d };
    if (d.tt === 0 && this.estado.decisiones.some((x) => x !== d && x.fecha === hoy && x.tt === 0 && x.lado === lado && x.fin === at)) return { ok: false, error: 'ya hay otra entrada manual de ese lado en ese minuto' };
    d.horaCorregida = { de: d.at, cuando: new Date().toISOString(), fuente: 'fill TV' };
    d.at = at; if (d.tt === 0) d.fin = at;
    this.guardar(); this.tick();
    return { ok: true, decision: d };
  }
  // 16-dic (Guillermo sumó 6 MES a mano en TV a la compra de las 12:47 y C nunca se enteró): contratos agregados en TradingView a la
  // posición abierta → entran a C como una pata más de la MISMA operación (`suma` = hora de la entrada base), al precio del fill de
  // TV, sin mitad propia y con el stop y el TP vigentes de la base (en TV el bracket es uno solo para toda la posición).
  agregarTv({ lado, contratos, precioTv }) {
    const base = this.abiertasTv().filter((a) => a.lado === lado).pop();   // la más vieja de ese lado: la entrada original
    if (!base) return { ok: false, error: 'no hay entrada de TV abierta en C de ese lado' };
    const dBase = this.estado.decisiones.find((x) => x.fecha === base.fecha && x.tt === base.tt && x.lado === lado && x.fin === base.fin && x.decision === 'aprobar');
    const suma = (dBase && dBase.suma) || hm(+base.fin);
    const r = this.entradaManual({ fecha: base.fecha, lado, contratos, precioTv, origen: 'tv', nota: `TV · ${contratos} MES agregados a mano a la entrada de las ${suma}` });
    if (!r.ok) return r;
    if (dBase && !dBase.suma) dBase.suma = suma;
    Object.assign(r.decision, { suma, sinMitad: true, mitadPts: null, ajustes: [{ at: r.decision.at, cuando: new Date().toISOString(), stop: base.stop, meta: base.meta }] });
    this.guardar(); this.tick();
    return { ok: true, decision: r.decision, base: { fin: base.fin, stop: base.stop, meta: base.meta } };
  }
  // 10-dic (clic maestro): las entradas de C nacidas en TradingView que siguen abiertas, con sus niveles de ahora
  // (stop que sigue al precio, mitad y TP, ya con los ajustes). El vigilante del PC los copia a las órdenes de TradingView.
  abiertasTv() {
    const hoy = this.sesionAhora().dia;
    const ds = this.estado.decisiones.filter((d) => d.fecha === hoy && d.origen === 'tv' && d.decision === 'aprobar' && !d.cierre && !d.excluida);
    const vivas = (this.vivo.C && this.vivo.C.abiertas) || [];
    return ds.map((d) => {
      const a = vivas.find((x) => x.lado === d.lado && x.senal === hm(+d.fin));
      return a ? { fecha: d.fecha, tt: d.tt, lado: d.lado, fin: d.fin, entrada: a.entrada, contratos: a.contratos, stop: a.stop, meta: a.meta ?? null,
                   mitad: a.parcialHecho ? null : (a.mitad ?? null), parcialHecho: !!a.parcialHecho } : null;
    }).filter(Boolean).sort((a, b) => b.fin - a.fin);   // la más reciente primero: es la que está viva en TradingView
  }
  decisionesConResultado() {
    const hoy = this.cal.fechaET(), velas = this.hiro.serie(hoy).velas;
    return this.estado.decisiones.slice(-200).map((d) => {
      if (d.fecha !== hoy || !velas.length || d.precioSenal == null || d.fin < 570 || d.fin >= 960) return d;
      return { ...d, bot: resultadoAislado(velas, hoy, { lado: d.lado, precio: d.precioSenal, desde: d.fin }, this.cierreDe(hoy)) };
    });
  }
  reiniciar(id) {
    const i = this.estado.cuentas.findIndex((c) => c.id === id); if (i < 0) return false;
    (this.estado.archivo = this.estado.archivo || []).push({ ...this.estado.cuentas[i], archivada: new Date().toISOString() });
    // 28-dic: la cuenta nueva empieza en la SESIÓN en curso (desde las 6 pm es la del día de mercado siguiente), no en la fecha de
    // calendario: reiniciar de noche con la fecha de calendario la hacía «empezar» en una sesión ya cerrada y el simulador le repetía
    // el día entero (en D2, la misma venta de las 10:02 que la había quemado). Nunca se había usado en producción.
    this.estado.cuentas[i] = cuentaNueva(CUENTAS.find((c) => c.id === id), this.sesionAhora().dia);
    delete this.vivo[id]; this.guardar(); return true;
  }
}

module.exports = { FondeoDemo, ponerFuenteNoticias, ventanasApertura, esperasApertura, simularDia, pasaFiltroNoche, cerrarDia, cuentaNueva, resultadoAislado, CONFIG, CUENTAS, instrDe, cfgInstr, motivoHorario };
