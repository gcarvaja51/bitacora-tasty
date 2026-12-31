#!/usr/bin/env node
'use strict';

// Bateria de pruebas — lo que la Torre de Control corre antes de desplegar.
//
//   node scripts/pruebas.js                    unidad (rapido, sin red)
//   node scripts/pruebas.js --humo             unidad + todos los endpoints contra produccion
//   node scripts/pruebas.js --humo --base http://localhost:3000
//
// POR QUE EXISTE, con nombre y fecha: el 2026-08-22 se desplego un cambio que
// tumbaba /api/spx/reversion-sombra con un 500 en cada request. Uso `spxConfig`,
// que no es global sino un const local en otras cuatro funciones.
//
// Ni `node -c` ni el optional chaining lo habrian visto: no es error de sintaxis
// —es de ejecucion— y `a?.b` sigue fallando si `a` no esta declarada. Estuvo
// caido ~20 minutos y se descubrio de casualidad, corriendo el Auditor. NINGUN
// chequeo tocaba ese endpoint.
//
// La prueba de humo de abajo lo habria cazado en dos segundos. Ese es todo el
// argumento.
//
// PRIORIDAD: los calculos de DINERO primero, las pantallas despues. Un color mal
// puesto se ve; un P&L mal calculado se cree.

const { resultadoOficial, agregar } = require('../src/pnl_oficial');
const { evaluarCircuitoDiario, frenosDeclarados } = require('../src/frenos');

const args = process.argv.slice(2);
const HUMO = args.includes('--humo');
// --local levanta el servidor en MODO_PRUEBAS y le hace el humo ANTES de
// desplegar. Es la diferencia entre cazar un ReferenceError en dos segundos o
// veinte minutos despues, con produccion caida.
const LOCAL = args.includes('--local');
const BASE = (args[args.indexOf('--base') + 1] || '').startsWith('http')
  ? args[args.indexOf('--base') + 1]
  : 'https://web-production-23473.up.railway.app';

let ok = 0, fail = 0;
const fallos = [];

function chequear(nombre, condicion, detalle) {
  if (condicion) { ok++; return; }
  fail++; fallos.push(`${nombre}${detalle ? ' — ' + detalle : ''}`);
  console.log(`  FALLA  ${nombre}${detalle ? ' — ' + detalle : ''}`);
}

function seccion(t) { console.log(`\n--- ${t} ---`); }
// Promesas de pruebas de unidad asincronas: el resumen final las espera.
const pruebasAsync = [];

// ── 1. El dinero: la unica puerta a "cuanto gano este trade" ────────────────
seccion('El numero oficial (src/pnl_oficial.js)');

const conLibro = { status: 'closed', closedAt: '2026-08-20T18:00:00Z', pnl: -90,
                   paperPnl: { bruto: 105, neto: 100.8, confiable: true } };
let r = resultadoOficial(conLibro);
chequear('con libro propio manda la cadena real', r.pnl === 105, `dio ${r.pnl}`);
chequear('con libro es comparable', r.comparable === true);
chequear('con libro conserva el numero del broker', r.pnlBroker === -90);
// El caso que motivo toda la Fase 0: mismo trade, dos signos.
chequear('la diferencia se calcula y es la del caso real', r.diferencia === 195, `dio ${r.diferencia}`);

// Un libro marcado NO confiable no es libro. Si esto se rompe, entran al
// promedio trades que nadie valido — y sin ruido, en silencio.
r = resultadoOficial({ ...conLibro, paperPnl: { bruto: 105, confiable: false } });
chequear('un libro no confiable NO manda', r.fuente !== 'cadena_real', `dio ${r.fuente}`);
chequear('sin libro confiable no es comparable', r.comparable === false);

r = resultadoOficial({ status: 'closed', closedAt: '2026-08-20T18:00:00Z', pnl: 40,
                       pnlSource: 'ordenes_reales' });
chequear('sin libro cae al broker', r.fuente === 'broker' && r.pnl === 40);
chequear('el broker NO es comparable', r.comparable === false);

r = resultadoOficial({ status: 'closed', closedAt: '2026-07-20T18:00:00Z', pnl: 40,
                       pnlSource: 'gainloss' });
chequear('gainloss queda como dudoso', r.fuente === 'broker_dudoso', `dio ${r.fuente}`);

r = resultadoOficial({ status: 'closed', closedAt: '2026-08-20T18:00:00Z', pnl: 0,
                       pnlSource: 'sandbox_orden_fantasma',
                       closeReason: 'SANDBOX_GLITCH_SIN_POSICION' });
chequear('la orden fantasma no es una operacion', r.fuente === 'no_operacion');
chequear('la orden fantasma no aporta P&L', r.pnl === null);

r = resultadoOficial({ status: 'filled', pnl: null });
chequear('una posicion abierta queda pendiente', r.pendiente === true);
chequear('resultadoOficial tolera null', resultadoOficial(null).pendiente === true);

// Agregacion: comparables y legado NUNCA se suman.
const mezcla = [conLibro,
  { status: 'closed', closedAt: '2026-08-20T18:00:00Z', pnl: 40, pnlSource: 'ordenes_reales' },
  { status: 'closed', closedAt: '2026-08-20T18:00:00Z', pnl: 0,
    pnlSource: 'sandbox_orden_fantasma', closeReason: 'SANDBOX_GLITCH_SIN_POSICION' }];
const ag = agregar(mezcla);
chequear('agregar separa comparable de legado', ag.comparable.trades === 1 && ag.legado.trades === 1,
  `comp=${ag.comparable.trades} legado=${ag.legado.trades}`);
chequear('agregar excluye lo que no fue operacion', ag.excluidas === 1);
chequear('agregar no suma legado con comparable', ag.comparable.pnl === 105);
chequear('con 1 trade la muestra NO es suficiente', ag.comparable.muestraSuficiente === false);

// ── 1b. El calendario: cada dolar acaba realizado o en una pata viva ────────
// POR QUE EXISTE, con nombre y fecha: el 2026-09-05 el usuario reporto que el
// 15-abr-2026 el calendario decia +$6.258,21 en un dia que en caja fue -$77,59.
// Dos fallos silenciosos, ninguno con prueba que los tapara:
//   (a) las Expiration a net-value=0 se botaban del ledger, asi que la prima de
//       una pata larga vencida sin valor nunca se realizaba ($6.335,80 ese dia);
//   (b) un ROLL emitia fila propia con `pnl = order.netValue`, inventando
//       resultado y contando dos veces el credito de la pata nueva.
// La invariante que los caza a los dos: **caja = P&L realizado + patas vivas**.
seccion('El calendario (src/metrics.js)');

const { buildMetrics, getAmPm, fechaET } = require('../src/metrics');

const tx = (o) => Object.assign({
  'transaction-type': 'Trade', 'transaction-sub-type': '', 'order-id': 1,
  'net-value': '0', 'net-value-effect': 'Credit', quantity: '1',
  'underlying-symbol': 'SPX', commission: '0', 'clearing-fees': '0',
}, o);

// (a) Un cono: pata corta que se liquida en efectivo + pata larga que vence a
//     cero. La larga costo $200 y no volvio: tiene que aparecer en el P&L.
const libroExpira = [
  tx({ id: 1, 'transaction-date': '2026-04-15T14:00:00Z', 'executed-at': '2026-04-15T14:00:00Z',
       symbol: 'SPXW  260415C06915000', action: 'Sell to Open', 'net-value': '500', 'net-value-effect': 'Credit' }),
  tx({ id: 2, 'transaction-date': '2026-04-15T14:00:00Z', 'executed-at': '2026-04-15T14:00:00Z',
       symbol: 'SPXW  260415C07030000', action: 'Buy to Open',  'net-value': '200', 'net-value-effect': 'Debit' }),
  tx({ id: 3, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Cash Settled Assignment',
       'transaction-date': '2026-04-15T21:00:00Z', 'executed-at': '2026-04-15T21:00:00Z', 'order-id': null,
       symbol: 'SPXW  260415C06915000', 'net-value': '300', 'net-value-effect': 'Debit' }),
  tx({ id: 4, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Expiration',
       'transaction-date': '2026-04-15T21:00:00Z', 'executed-at': '2026-04-15T21:00:00Z', 'order-id': null,
       symbol: 'SPXW  260415C07030000', action: 'Sell to Close', 'net-value': '0', 'net-value-effect': 'None' }),
];
const mExp = buildMetrics(libroExpira, { limit: 0 });
chequear('una Expiration a $0 cierra la pata larga',
  Math.abs((mExp.stratByDay['2026-04-15'] || 0) - 0) < 0.01,
  `dio ${mExp.stratByDay['2026-04-15']}, la caja del dia es 0 (+500 -200 -300)`);

// (b) STO -> ROLL -> cierre real. El roll no es un cierre: no puede dejar
//     resultado en su propio dia, y el P&L completo aflora el dia del cierre.
const libroRoll = [
  tx({ id: 10, 'order-id': 100, 'transaction-date': '2026-06-10T14:00:00Z', 'executed-at': '2026-06-10T14:00:00Z',
       symbol: 'NU    260618C00012000', action: 'Sell to Open', 'net-value': '30', 'net-value-effect': 'Credit',
       'underlying-symbol': 'NU' }),
  tx({ id: 11, 'order-id': 200, 'transaction-date': '2026-06-15T14:00:00Z', 'executed-at': '2026-06-15T14:00:00Z',
       symbol: 'NU    260618C00012000', action: 'Buy to Close', 'net-value': '10', 'net-value-effect': 'Debit',
       'underlying-symbol': 'NU' }),
  tx({ id: 12, 'order-id': 200, 'transaction-date': '2026-06-15T14:00:00Z', 'executed-at': '2026-06-15T14:00:00Z',
       symbol: 'NU    260702C00012000', action: 'Sell to Open', 'net-value': '40', 'net-value-effect': 'Credit',
       'underlying-symbol': 'NU' }),
  tx({ id: 13, 'order-id': 300, 'transaction-date': '2026-06-29T14:00:00Z', 'executed-at': '2026-06-29T14:00:00Z',
       symbol: 'NU    260702C00012000', action: 'Buy to Close', 'net-value': '5', 'net-value-effect': 'Debit',
       'underlying-symbol': 'NU' }),
];
const mRoll = buildMetrics(libroRoll, { limit: 0 });
chequear('un ROLL no deja resultado en su dia',
  mRoll.stratByDay['2026-06-15'] === undefined,
  `dio ${mRoll.stratByDay['2026-06-15']}`);
chequear('el P&L de la cadena aflora entero el dia del cierre',
  Math.abs((mRoll.stratByDay['2026-06-29'] || 0) - 55) < 0.01,
  `dio ${mRoll.stratByDay['2026-06-29']}, la cadena vale +30 -10 +40 -5 = 55`);
chequear('un ROLL no genera fila propia',
  mRoll.strategies.filter(x => x.stratType === 'Roll').length === 0);
chequear('la operacion conserva su fecha de apertura original',
  mRoll.strategies[0]?.openDate === '2026-06-10',
  `dio ${mRoll.strategies[0]?.openDate}`);

// (c-bis) La caja del dia: el "+N" del calendario sumaba SOLO las ordenes de
//     apertura con neto positivo, asi que una apertura de debito o un roll que
//     se paga eran invisibles. 22 dias de 127 inflados, $14.088,50 de exceso; el
//     peor el 2026-05-29, que decia +$187 en un dia donde salieron $2.518.
const libroCaja = [
  tx({ id: 20, 'order-id': 400, 'transaction-date': '2026-07-01T14:00:00Z', 'executed-at': '2026-07-01T14:00:00Z',
       symbol: 'NU    260918P00013000', action: 'Sell to Open', 'net-value': '50', 'net-value-effect': 'Credit',
       'underlying-symbol': 'NU' }),
  tx({ id: 21, 'order-id': 401, 'transaction-date': '2026-07-01T15:00:00Z', 'executed-at': '2026-07-01T15:00:00Z',
       symbol: 'NU    260918C00015000', action: 'Buy to Open', 'net-value': '80', 'net-value-effect': 'Debit',
       'underlying-symbol': 'NU' }),
];
const mCaja = buildMetrics(libroCaja, { limit: 0 });
chequear('la caja del dia resta las aperturas de debito',
  Math.abs((mCaja.openByDay['2026-07-01'] || 0) + 30) < 0.01,
  `dio ${mCaja.openByDay['2026-07-01']}, deberia ser -30 (+50 de credito, -80 de debito)`);

// (c-quater) Un intradia NO deja caja en juego. Reportado por el usuario el
//     2026-09-05 mirando el 4-sep: "aparece una apertura de un bear call spread
//     en spx, es errado, porque ese trade se cerro intradia". Su prima ya esta
//     contada en la fila de cierre con su P&L; volver a enseñarla como caja
//     nueva lo mostraba dos veces, en los dos bloques del mismo dia.
const libroIntradia = [
  tx({ id: 30, 'order-id': 500, 'transaction-date': '2026-07-02T14:00:00Z', 'executed-at': '2026-07-02T14:00:00Z',
       symbol: 'SPXW  260702C07730000', action: 'Sell to Open', 'net-value': '100', 'net-value-effect': 'Credit' }),
  tx({ id: 31, 'order-id': 501, 'transaction-date': '2026-07-02T18:00:00Z', 'executed-at': '2026-07-02T18:00:00Z',
       symbol: 'SPXW  260702C07730000', action: 'Buy to Close', 'net-value': '40', 'net-value-effect': 'Debit' }),
];
const mIntra = buildMetrics(libroIntradia, { limit: 0 });
chequear('el intradia si deja resultado',
  Math.abs((mIntra.stratByDay['2026-07-02'] || 0) - 60) < 0.01,
  `dio ${mIntra.stratByDay['2026-07-02']}, deberia ser 60`);
chequear('el intradia NO deja caja en juego',
  mIntra.openByDay['2026-07-02'] === undefined,
  `dio ${mIntra.openByDay['2026-07-02']}, su prima ya esta en la fila de cierre`);
chequear('su apertura queda con vivo = 0, para que el detalle no la repita',
  (mIntra.movimientos.find(x => x.tipo === 'Apertura') || {}).vivo === 0);

// Cerrar solo una parte deja viva la otra: abrir 2 y cerrar 1 el mismo dia.
const libroParcial = [
  tx({ id: 32, 'order-id': 510, 'transaction-date': '2026-07-03T14:00:00Z', 'executed-at': '2026-07-03T14:00:00Z',
       symbol: 'SPXW  260710C07730000', action: 'Sell to Open', 'net-value': '100', 'net-value-effect': 'Credit',
       quantity: '2' }),
  tx({ id: 33, 'order-id': 511, 'transaction-date': '2026-07-03T18:00:00Z', 'executed-at': '2026-07-03T18:00:00Z',
       symbol: 'SPXW  260710C07730000', action: 'Buy to Close', 'net-value': '30', 'net-value-effect': 'Debit',
       quantity: '1' }),
];
const mParcial = buildMetrics(libroParcial, { limit: 0 });
chequear('un cierre parcial deja viva la parte que no se cerro',
  Math.abs((mParcial.openByDay['2026-07-03'] || 0) - 50) < 0.01,
  `dio ${mParcial.openByDay['2026-07-03']}, se cerro 1 de 2 contratos: quedan 50 de los 100`);

// (c-ter) El detalle del dia tiene que enseñar lo que PASO, no solo lo que
//     cerro. El 2026-09-04 hubo cinco ordenes y la pantalla mostraba dos filas,
//     porque las aperturas vivas y los rolls no existian para `strategies`.
const movs = mRoll.movimientos || [];
chequear('cada orden deja un movimiento, tambien las que no cierran nada',
  movs.length === 3, `dio ${movs.length} de 3 (apertura, roll, cierre)`);
chequear('el roll se marca como Roll, no como cierre',
  movs.find(x => x.date === '2026-06-15')?.tipo === 'Roll',
  `dio ${movs.find(x => x.date === '2026-06-15')?.tipo}`);
chequear('la apertura de un trade que sigue vivo tambien deja movimiento',
  movs.find(x => x.date === '2026-06-10')?.tipo === 'Apertura');
chequear('el movimiento lleva el neto de caja con su signo',
  Math.abs((movs.find(x => x.date === '2026-06-15')?.net || 0) - 30) < 0.01,
  `dio ${movs.find(x => x.date === '2026-06-15')?.net}, el roll fue -10 +40 = 30`);

// (d) Un roll cuya pata NUEVA muere el mismo dia tampoco deja caja. Encontrado
//     el 2026-09-05 auditando hacia atras: JBLU el 18-ago rolo a la put $6 09/18
//     y la recompro esa misma tarde; el roll seguia enseñando +$46,75 de caja
//     viva. La proporcion se mide en CONTRATOS y no en dinero: el valor de una
//     pata nacida de un roll viene arrastrado de dias anteriores, y restarlo del
//     neto daba disparates (COIN 31-jul: `vivo` 192,12 sobre un neto de 19,75).
const libroRollMuerto = [
  tx({ id: 40, 'order-id': 600, 'transaction-date': '2026-08-03T14:00:00Z', 'executed-at': '2026-08-03T14:00:00Z',
       symbol: 'JBLU  260904P00005500', action: 'Sell to Open', 'net-value': '15', 'net-value-effect': 'Credit',
       'underlying-symbol': 'JBLU' }),
  tx({ id: 41, 'order-id': 601, 'transaction-date': '2026-08-18T14:00:00Z', 'executed-at': '2026-08-18T14:00:00Z',
       symbol: 'JBLU  260904P00005500', action: 'Buy to Close', 'net-value': '48', 'net-value-effect': 'Debit',
       'underlying-symbol': 'JBLU' }),
  tx({ id: 42, 'order-id': 601, 'transaction-date': '2026-08-18T14:00:00Z', 'executed-at': '2026-08-18T14:00:00Z',
       symbol: 'JBLU  260918P00006000', action: 'Sell to Open', 'net-value': '95', 'net-value-effect': 'Credit',
       'underlying-symbol': 'JBLU' }),
  tx({ id: 43, 'order-id': 602, 'transaction-date': '2026-08-18T18:00:00Z', 'executed-at': '2026-08-18T18:00:00Z',
       symbol: 'JBLU  260918P00006000', action: 'Buy to Close', 'net-value': '94', 'net-value-effect': 'Debit',
       'underlying-symbol': 'JBLU' }),
];
const mRM = buildMetrics(libroRollMuerto, { limit: 0 });
chequear('un roll que muere el mismo dia no deja caja viva',
  mRM.openByDay['2026-08-18'] === undefined,
  `dio ${mRM.openByDay['2026-08-18']}`);
chequear('y la cadena entera aflora el dia del cierre',
  Math.abs((mRM.stratByDay['2026-08-18'] || 0) + 32) < 0.01,
  `dio ${mRM.stratByDay['2026-08-18']}, la cadena vale +15 -48 +95 -94 = -32`);

// (e) Una asignacion que entrega ACCIONES cierra la opcion corta. Es el unico
//     evento que lo registra —no hay fila "Cash Settled"— y botarlo dejaba la
//     corta viva para siempre con su prima sin realizar. Encontrado el
//     2026-09-05: la put de GAP $27 (+$279,87) y la de NU $13 (+$55,73) seguian
//     abiertas meses despues de haber sido asignadas.
const libroAsignacion = [
  tx({ id: 50, 'order-id': 700, 'transaction-date': '2026-05-28T14:00:00Z', 'executed-at': '2026-05-28T14:00:00Z',
       symbol: 'GAP   260618P00027000', action: 'Sell to Open', 'net-value': '279.87', 'net-value-effect': 'Credit',
       'underlying-symbol': 'GAP' }),
  tx({ id: 51, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Assignment', 'order-id': null,
       'transaction-date': '2026-05-29T21:00:00Z', 'executed-at': '2026-05-29T21:00:00Z',
       symbol: 'GAP   260618P00027000', 'net-value': '0', 'net-value-effect': 'None',
       'underlying-symbol': 'GAP' }),
  tx({ id: 52, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Buy to Open', 'order-id': null,
       'transaction-date': '2026-05-29T21:00:00Z', 'executed-at': '2026-05-29T21:00:00Z',
       symbol: 'GAP', action: 'Buy to Open', quantity: '100',
       'net-value': '2705', 'net-value-effect': 'Debit', 'underlying-symbol': 'GAP' }),
];
const mAs = buildMetrics(libroAsignacion, { limit: 0 });
chequear('una asignacion en acciones cierra la opcion y realiza su prima',
  Math.abs((mAs.stratByDay['2026-05-29'] || 0) - 279.87) < 0.01,
  `dio ${mAs.stratByDay['2026-05-29']}, la prima cobrada fue 279,87`);

// Pero cuando SI hay "Cash Settled", el Removal a $0 es su acompanante y no
// puede cerrar la pata otra vez.
const libroDoble = [
  tx({ id: 60, 'transaction-date': '2026-04-15T14:00:00Z', 'executed-at': '2026-04-15T14:00:00Z',
       symbol: 'SPXW  260415C06915000', action: 'Sell to Open', 'net-value': '500', 'net-value-effect': 'Credit' }),
  tx({ id: 61, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Assignment', 'order-id': null,
       'transaction-date': '2026-04-15T21:00:00Z', 'executed-at': '2026-04-15T21:00:00Z',
       symbol: 'SPXW  260415C06915000', 'net-value': '0', 'net-value-effect': 'None' }),
  tx({ id: 62, 'transaction-type': 'Receive Deliver', 'transaction-sub-type': 'Cash Settled Assignment', 'order-id': null,
       'transaction-date': '2026-04-15T21:00:00Z', 'executed-at': '2026-04-15T21:00:00Z',
       symbol: 'SPXW  260415C06915000', 'net-value': '300', 'net-value-effect': 'Debit' }),
];
const mDob = buildMetrics(libroDoble, { limit: 0 });
chequear('con Cash Settled, el Removal a $0 no cierra la pata dos veces',
  Math.abs((mDob.stratByDay['2026-04-15'] || 0) - 200) < 0.01,
  `dio ${mDob.stratByDay['2026-04-15']}, deberia ser 200 (+500 -300)`);

// (f) El resumen del mes: "Abierto" es lo que de ese mes SIGUE abierto hoy, no
//     la suma de la caja diaria. La caja diaria solo descuenta los cierres del
//     mismo dia, asi que sumada por mes cuenta entera la prima de una posicion
//     abierta y cerrada dentro del mes: febrero daba +$3.158 de "abierto" sin
//     tener ni una pata viva. Pedido del usuario el 2026-09-05, "para saber como
//     vamos". La invariante que lo ata: realizado + abierto = la caja real.
const libroMes = [
  // abre y cierra dentro del mes: no puede dejar nada "abierto"
  tx({ id: 70, 'order-id': 800, 'transaction-date': '2026-03-03T14:00:00Z', 'executed-at': '2026-03-03T14:00:00Z',
       symbol: 'NU    260320P00013000', action: 'Sell to Open', 'net-value': '100', 'net-value-effect': 'Credit',
       'underlying-symbol': 'NU' }),
  tx({ id: 71, 'order-id': 801, 'transaction-date': '2026-03-10T14:00:00Z', 'executed-at': '2026-03-10T14:00:00Z',
       symbol: 'NU    260320P00013000', action: 'Buy to Close', 'net-value': '40', 'net-value-effect': 'Debit',
       'underlying-symbol': 'NU' }),
  // abre y sigue viva
  tx({ id: 72, 'order-id': 802, 'transaction-date': '2026-03-20T14:00:00Z', 'executed-at': '2026-03-20T14:00:00Z',
       symbol: 'NU    271217P00013000', action: 'Sell to Open', 'net-value': '250', 'net-value-effect': 'Credit',
       'underlying-symbol': 'NU' }),
];
const mMes = buildMetrics(libroMes, { limit: 0 });
const sumaMes = (o) => Object.entries(o).reduce((a, [d, v]) => a + (d.startsWith('2026-03') ? v : 0), 0);
chequear('lo abierto y cerrado dentro del mes no cuenta como "abierto"',
  Math.abs(sumaMes(mMes.abiertoByDay) - 250) < 0.01,
  `dio ${sumaMes(mMes.abiertoByDay)}, solo la de dic-2027 sigue viva (250)`);
chequear('la suma de la caja diaria SI la contaria (por eso no se usa)',
  Math.abs(sumaMes(mMes.openByDay) - 350) < 0.01,
  `dio ${sumaMes(mMes.openByDay)}`);
chequear('realizado + abierto = la caja real del libro',
  Math.abs((sumaMes(mMes.stratByDay) + sumaMes(mMes.abiertoByDay)) - 310) < 0.01,
  `dio ${sumaMes(mMes.stratByDay) + sumaMes(mMes.abiertoByDay)}, la caja fue +100 -40 +250 = 310`);

// (g) La franja horaria va en hora de NUEVA YORK, no UTC. Reportado por el
//     usuario el 2026-09-05: "en la hoja reportes solo veo cierres pm, no am".
//     `getUTCHours() < 13` no se cumple nunca —el mercado abre 9:30 ET, que son
//     las 13:30 UTC en verano y las 14:30 en invierno— asi que el cubo AM salia
//     vacio: 164 de 266 cierres (62%) eran de la manana y se contaban como PM.
//     Se prueban las dos mitades del ano, que es donde el bug se escondia.
chequear('verano: 13:45 UTC son las 9:45 de Nueva York -> AM',
  getAmPm('2026-07-15T13:45:00Z') === 'AM (9-12h)', `dio ${getAmPm('2026-07-15T13:45:00Z')}`);
chequear('invierno: 15:00 UTC son las 10:00 de Nueva York -> AM',
  getAmPm('2026-02-17T15:00:00Z') === 'AM (9-12h)', `dio ${getAmPm('2026-02-17T15:00:00Z')}`);
chequear('verano: 18:00 UTC son las 14:00 -> PM',
  getAmPm('2026-07-15T18:00:00Z') === 'PM (12-16h)', `dio ${getAmPm('2026-07-15T18:00:00Z')}`);
chequear('invierno: 18:00 UTC son las 13:00 -> PM',
  getAmPm('2026-02-17T18:00:00Z') === 'PM (12-16h)', `dio ${getAmPm('2026-02-17T18:00:00Z')}`);
chequear('la liquidacion de vencimiento (21:00 UTC = 17:00 ET) no ensucia el PM',
  getAmPm('2026-04-15T21:00:00Z') === 'After-hours', `dio ${getAmPm('2026-04-15T21:00:00Z')}`);
chequear('antes de la apertura es Pre-market, no AM',
  getAmPm('2026-07-15T13:00:00Z') === 'Pre-market', `dio ${getAmPm('2026-07-15T13:00:00Z')}`);
chequear('las 9:30 en punto ya son AM',
  getAmPm('2026-07-15T13:30:00Z') === 'AM (9-12h)', `dio ${getAmPm('2026-07-15T13:30:00Z')}`);

// (g-bis) Y la FECHA tambien es la de Nueva York, no la de UTC. Norma del
//     usuario: "todo el informe de bitacora tasty es con hora nueva york".
//     `toISOString()` da la fecha UTC, que a partir de las 8pm ET ya es MANANA.
chequear('las 9pm de Nueva York siguen siendo el mismo dia, no el siguiente',
  fechaET('2026-04-16T01:00:00Z') === '2026-04-15', `dio ${fechaET('2026-04-16T01:00:00Z')}`);
chequear('en invierno igual (10pm ET del 17-feb)',
  fechaET('2026-02-18T03:00:00Z') === '2026-02-17', `dio ${fechaET('2026-02-18T03:00:00Z')}`);
chequear('en horario de mercado la fecha no cambia',
  fechaET('2026-04-15T18:00:00Z') === '2026-04-15', `dio ${fechaET('2026-04-15T18:00:00Z')}`);

// (c) El detalle de un dia sale de `metrics.strategies`: si viene recortado, los
//     meses viejos quedan mudos aunque la casilla muestre P&L. El 2026-09-05
//     habia 304 round-trips y 56 de 127 dias en blanco por el tope de 200, por
//     eso /api/transactions pide `limit: 0`. La prueba de humo comprueba que el
//     endpoint devuelve TODOS los round-trips que dice tener.

// ── 1c. Posiciones Tradier: una fila por trade, aunque compartan pata ───────
// Caso real del 2026-10-01: MEDIODIA y TENDENCIA compraron las dos la 7635P y
// la fila del IB salia con la entrada de la otra (premium $470 en vez de $1.200).
seccion('Posiciones Tradier por ejecucion (src/positions_tradier_adapter.js)');
{
  const { groupPositionsTradierPorEjecucion } = require('../src/positions_tradier_adapter');
  const S = k => `SPXW261001${k}000`;
  const ib = { id: 'ib', status: 'filled', timestamp: '2026-10-01T16:30:25Z', contracts: 1,
    strategy: 'IRON_CONDOR', strategyFamily: 'MEDIODIA',
    legs: { putShortSym: S('P07650'), putLongSym: S('P07635'), callShortSym: S('C07650'), callLongSym: S('C07665') },
    paperEntry: { confiable: true, patas: [
      { shortSym: S('P07650'), longSym: S('P07635'), shortBid: 15.9, longAsk: 8.6 },
      { shortSym: S('C07650'), longSym: S('C07665'), shortBid: 8.6, longAsk: 3.9 }] } };
  const bear = { id: 'bear', status: 'filled', timestamp: '2026-10-01T14:30:36Z', contracts: 1,
    strategy: 'BEAR_PUT_SPREAD', strategyFamily: 'TENDENCIA',
    legs: { shortSym: S('P07625'), longSym: S('P07635') },
    paperEntry: { confiable: true, patas: [{ shortSym: S('P07625'), longSym: S('P07635'), shortBid: 11.1, longAsk: 15.9 }] } };
  const q = { [S('P07650')]: { mark: 1 }, [S('P07635')]: { mark: 0.3 }, [S('C07650')]: { mark: 24.9 },
              [S('C07665')]: { mark: 12.2 }, [S('P07625')]: { mark: 0.1 } };
  const base = [
    { symbol: S('P07650'), quantity: -1, cost_basis: -2220 },
    { symbol: S('C07650'), quantity: -1, cost_basis: -610 },
    { symbol: S('C07665'), quantity: 1,  cost_basis: 275 },
  ];
  // Las dos vivas: la 7635P aparece fundida (cantidad 2) en el broker.
  let g = groupPositionsTradierPorEjecucion(base.concat([
    { symbol: S('P07635'), quantity: 2, cost_basis: 2840 },
    { symbol: S('P07625'), quantity: -1, cost_basis: -1190 }]), q, {}, [bear, ib]);
  const fIb = g.find(x => x.execId === 'ib'), fBear = g.find(x => x.execId === 'bear');
  chequear('pata compartida: dos filas, una por trade', g.length === 2 && fIb && fBear, `dio ${g.length}`);
  chequear('el IB cobra su propia prima ($1.200)', fIb && Math.round(fIb.premiumNet) === 1200, `dio ${fIb && fIb.premiumNet}`);
  chequear('el IB se reconoce como mariposa', fIb && fIb.esButterfly === true);
  chequear('la vertical se queda con su entrada', fBear && Math.round(fBear.premiumNet) === -480, `dio ${fBear && fBear.premiumNet}`);
  // TENDENCIA ya cerro en el broker pero el registro sigue 'filled': no reclama nada.
  g = groupPositionsTradierPorEjecucion(base.concat([{ symbol: S('P07635'), quantity: 1, cost_basis: 1420 }]), q, {}, [bear, ib]);
  chequear('un registro sin patas en el broker no inventa fila', g.length === 1 && g[0].execId === 'ib', `dio ${g.length}`);
  chequear('y el IB no hereda la entrada de la otra', Math.round(g[0].premiumNet) === 1200, `dio ${g[0].premiumNet}`);
  // Lo que no tiene registro (La Rueda) sigue saliendo como antes.
  g = groupPositionsTradierPorEjecucion([{ symbol: 'ANET260904P00160000', quantity: -1, cost_basis: -300 }], {}, {}, [ib]);
  chequear('sin registro se agrupa como antes', g.length === 1 && !g[0].execId);
}

seccion('La Rueda manual: asignaciones (src/wheel.js)');
{
  const { buildWheelData } = require('../src/wheel');
  // Caso real NU 2026-11-20: STO put $14 → roll → asignada antes del vencimiento.
  // TastyTrade la manda en dos filas: la opcion (Assignment, $0) y el Buy to Open
  // de equity con el desembolso. La compra suelta de JBLU no debe cambiar.
  const OPT = 'NU    261204P00014000';
  const tx = [
    { 'transaction-type':'Trade', 'instrument-type':'Equity Option', 'underlying-symbol':'NU', symbol:OPT,
      action:'Sell to Open', quantity:'1', 'net-value':'209.87', 'net-value-effect':'Credit', value:'211', 'value-effect':'Credit',
      'transaction-date':'2026-11-12', 'executed-at':'2026-11-12T19:12:28Z', 'order-id':1 },
    { 'transaction-type':'Receive Deliver', 'transaction-sub-type':'Buy to Open', 'instrument-type':'Equity', 'underlying-symbol':'NU', symbol:'NU',
      action:'Buy to Open', quantity:'100', price:'14.0', 'net-value':'1405.0', 'net-value-effect':'Debit', value:'1400', 'value-effect':'Debit',
      'transaction-date':'2026-11-20', 'executed-at':'2026-11-20T22:00:00Z' },
    { 'transaction-type':'Receive Deliver', 'transaction-sub-type':'Assignment', 'instrument-type':'Equity Option', 'underlying-symbol':'NU', symbol:OPT,
      quantity:'1', 'net-value':'0.0', 'net-value-effect':'None', value:'0.0', 'value-effect':'None',
      'transaction-date':'2026-11-20', 'executed-at':'2026-11-20T22:00:00Z' },
    { 'transaction-type':'Trade', 'instrument-type':'Equity', 'underlying-symbol':'JBLU', symbol:'JBLU',
      action:'Buy to Open', quantity:'10', price:'5', 'net-value':'50.0', 'net-value-effect':'Debit', value:'50', 'value-effect':'Debit',
      'transaction-date':'2026-11-20', 'executed-at':'2026-11-20T15:00:00Z' },
  ];
  const [nu, jblu] = buildWheelData(tx, [], ['NU', 'JBLU']);
  const asig = nu.events.find(e => e.type === 'ASSIGNED');
  const cierre = nu.events.find(e => e.type === 'BTC_PUT');
  chequear('la compra que acompaña la asignacion sale como ASSIGNED', asig && asig.qty === 100 && asig.price === 14 && asig.fees === 5,
           JSON.stringify(asig));
  chequear('ASSIGNED lleva la caja real (-1405)', asig && asig.amount === -1405);
  chequear('la put asignada se cierra a $0 (cierra la cadena)', cierre && cierre.asignada === true && cierre.amount === 0 && cierre.expiry === '2026-12-04');
  chequear('no queda ninguna STOCK_BUY en NU', !nu.events.some(e => e.type === 'STOCK_BUY'));
  chequear('costo base = 14,05 - 209,87/100', Math.abs(nu.costBasis - (14.05 - 2.0987)) < 1e-9, `dio ${nu.costBasis}`);
  chequear('una compra sin asignacion sigue siendo STOCK_BUY', jblu.events.length === 1 && jblu.events[0].type === 'STOCK_BUY');
}

// ── 2. Los frenos ───────────────────────────────────────────────────────────
seccion('El circuito diario (src/frenos.js)');

const t = (p) => ({ strategyFamily: 'REVERSION', status: 'closed',
                    closedAt: '2026-08-22T18:00:00Z', pnl: p,
                    paperPnl: { bruto: p, confiable: true } });
const opt = { familia: 'REVERSION', fecha: '2026-08-22', capital: 100000, maxDrawdownPct: 3.5 };

chequear('no frena por debajo del limite', evaluarCircuitoDiario([t(-3400)], opt).bloquea === false);
// El borde exacto: la condicion es <=, asi que -3.5% DEBE frenar. Caza el dia
// que alguien lo cambie a < por accidente.
chequear('frena EXACTO en el limite', evaluarCircuitoDiario([t(-3500)], opt).bloquea === true);
chequear('frena pasado el limite', evaluarCircuitoDiario([t(-4000)], opt).bloquea === true);
const sinCap = evaluarCircuitoDiario([t(-3500)], { ...opt, capital: 0 });
chequear('sin capital frena por precaucion', sinCap.bloquea === true);
chequear('y lo dice con motivo propio', sinCap.fuente === 'sin_capital', `dio ${sinCap.fuente}`);

const declarados = frenosDeclarados({ maxDailyDrawdownPct: 3.5, riskPctPerTrade: 1, maxStopsPerDay: 2 });
const activos = declarados.filter(f => f.activo);
chequear('solo UN freno esta activo', activos.length === 1, `hay ${activos.length}`);
chequear('el activo es el drawdown diario', activos[0]?.clave === 'maxDailyDrawdownPct');
chequear('los decorativos vienen marcados',
  declarados.filter(f => !f.activo).every(f => (f.nota || '').includes('DECORATIVO')));

// ── 2b. El gate de posicion ────────────────────────────────────────────────
seccion('El gate de posicion (hasLocalOpenSPXWPosition)');

// Se prueba la REGLA, no la funcion: la funcion lee del disco. Si la regla
// cambia, estas expectativas tienen que cambiar con ella a proposito.
const GRACIA_MS = 90 * 1000;
function bloquea(e) {
  if (e.status !== 'submitted' && e.status !== 'filled') return false;
  if (e.strategyFamily === 'REVERSION') return false;
  if (e.expType === '1DTE') return false;
  if (e.strategyFamily === 'MEDIODIA') return false;
  if (e.closeOrderSentAt && (Date.now() - new Date(e.closeOrderSentAt).getTime()) > GRACIA_MS) return false;
  return true;
}
const haceRato = new Date(Date.now() - 5 * 60 * 1000).toISOString();
const reciente = new Date(Date.now() - 10 * 1000).toISOString();

chequear('una direccional abierta bloquea',
  bloquea({ status: 'filled', strategyFamily: 'TENDENCIA' }) === true);
chequear('una Reversion abierta NO bloquea a la direccional',
  bloquea({ status: 'filled', strategyFamily: 'REVERSION' }) === false);
chequear('una cerrada no bloquea',
  bloquea({ status: 'closed', strategyFamily: 'TENDENCIA' }) === false);
// El IC 1DTE no se cruza con nadie (bug del 2026-09-10): vivo hasta las 10:30 del
// dia siguiente frenaba al direccional y al IC 0DTE en la primera hora.
chequear('un IC 1DTE abierto NO bloquea',
  bloquea({ status: 'filled', strategyFamily: 'NEUTRAL', strategy: 'IRON_CONDOR', expType: '1DTE' }) === false);
// ...pero el 0DTE si: neutral y direccional del mismo dia no conviven.
chequear('un IC 0DTE abierto SI bloquea',
  bloquea({ status: 'filled', strategyFamily: 'NEUTRAL', strategy: 'IRON_CONDOR', expType: '0DTE' }) === true);
// MEDIODIA no bloquea a nadie (decision del usuario, 2026-09-28), aunque sea un
// IRON_CONDOR 0DTE para el monitor.
chequear('un MEDIODIA abierto NO bloquea',
  bloquea({ status: 'filled', strategyFamily: 'MEDIODIA', strategy: 'IRON_CONDOR', expType: '0DTE' }) === false);
// El caso de los 61 bloqueos en 10 dias: el cierre ya se mando y la
// reconciliacion (cada 5 min) todavia no cambio la etiqueta.
chequear('con el cierre ya mandado hace rato, deja de bloquear',
  bloquea({ status: 'filled', strategyFamily: 'TENDENCIA', closeOrderSentAt: haceRato }) === false);
// Pero no de inmediato: si no, se apilarian dos posiciones por un cierre que
// todavia no llena.
chequear('con el cierre recien mandado sigue bloqueando (gracia de 90s)',
  bloquea({ status: 'filled', strategyFamily: 'TENDENCIA', closeOrderSentAt: reciente }) === true);

// ── 2b-ter. El liston tras perdida ─────────────────────────────────────────
seccion('El liston tras perdida (evaluarListonTrasPerdida)');

const { evaluarListonTrasPerdida } = require('../src/frenos');
// El caso real del 09-sep 13:06: SL de -$210 contra la cadena real que el
// sandbox anotaba +$50. Con la regla vieja entro un score 85; tenia que pedir 90.
let lt = evaluarListonTrasPerdida([{ status: 'closed', closedAt: '2026-09-09T17:00:00Z', pnl: 50,
  paperPnl: { bruto: -210, neto: -214.2, confiable: true } }]);
chequear('perdida real con el sandbox en verde: sube el liston', lt.alto === true && lt.pnl === -210, JSON.stringify(lt));
// El reves: el sandbox marca perdida y la cadena real gano. No debe frenar.
lt = evaluarListonTrasPerdida([{ status: 'closed', closedAt: '2026-09-09T17:00:00Z', pnl: -40,
  paperPnl: { bruto: 95, neto: 90.8, confiable: true } }]);
chequear('ganancia real con el sandbox en rojo: NO sube el liston', lt.alto === false, JSON.stringify(lt));
chequear('solo mira el ULTIMO cierre del dia',
  evaluarListonTrasPerdida([{ status: 'closed', closedAt: '2026-09-09T18:00:00Z', paperPnl: { bruto: 60, confiable: true } },
                            { status: 'closed', closedAt: '2026-09-09T17:00:00Z', paperPnl: { bruto: -200, confiable: true } }]).alto === false);
// Sin resultado todavia: ante la duda frena, igual que antes.
lt = evaluarListonTrasPerdida([{ status: 'closed', closedAt: '2026-09-09T17:00:00Z' }]);
chequear('sin resultado asentado: frena por precaucion', lt.alto === true && lt.pendiente === true);
chequear('sin cierres hoy: liston base', evaluarListonTrasPerdida([]).alto === false);

// ── 2b-bis. Los apagones del broker ────────────────────────────────────────
seccion('Apagones del broker (src/apagon_broker.js)');

const ab = require('../src/apagon_broker');

// LO QUE MAS IMPORTA: no confundir un bug nuestro con una caida de Tradier. Si un
// 400 de "precio invalido" contara como apagon, el sistema se auto-absolveria y el
// bug quedaria tapado detras de un aviso de "el broker esta caido".
chequear('un 5xx es del broker',
  ab.esFalloDelBroker('Tradier API 500 /accounts/X/orders: An error occurred while communicating with the backend.'));
// El 400 con cuerpo de error de servidor, medido en vivo el 2026-09-03.
chequear('un 400 que dice "Unexpected server error" tambien es del broker',
  ab.esFalloDelBroker('Tradier API 400 /accounts/X/orders: {"message":"An error occurred while processing your request","error":"Unexpected server error"}'));
chequear('un 400 de precio invalido NO es del broker',
  ab.esFalloDelBroker('Tradier API 400 /accounts/X/orders: price must be greater than 0') === false);
chequear('un 400 de decimales NO es del broker',
  ab.esFalloDelBroker('Tradier API 400 /accounts/X/orders: price must use up to 2 decimal place(s)') === false);

const T0 = Date.parse('2026-09-03T13:46:00Z');
const minAp = n => T0 + n * 60000;

ab._reset();
const ap1 = ab.registrarFallo({ familia: 'REVERSION', mensaje: 'Tradier API 500 x: backend', ahora: minAp(0) });
chequear('un rechazo suelto todavia no declara apagon', ap1.enApagon === false && ap1.recienDeclarado === false);
const ap2 = ab.registrarFallo({ familia: 'REVERSION', mensaje: 'Tradier API 500 x: backend', ahora: minAp(1) });
chequear('el segundo seguido declara el apagon', ap2.recienDeclarado === true && ap2.enApagon === true);
const ap3 = ab.registrarFallo({ familia: 'TENDENCIA', mensaje: 'Tradier API 500 x: backend', ahora: minAp(2) });
chequear('dentro del apagon ya no se vuelve a avisar', ap3.enApagon === true && ap3.recienDeclarado === false);

// La duracion se cuenta desde el PRIMER fallo, no desde el que lo declara — si no,
// todo apagon saldria reportado mas corto de lo que fue.
const finAp = ab.registrarExito({ ahora: minAp(39) });
chequear('el exito cierra el apagon', finAp.seRecupero === true);
chequear('la duracion se mide desde el primer fallo', finAp.duracionMin === 39, `dio ${finAp.duracionMin}`);
chequear('cuenta los setups perdidos', finAp.setupsPerdidos === 3, `dio ${finAp.setupsPerdidos}`);
chequear('recuerda que familias golpeo', finAp.familias.length === 2);
chequear('tras recuperarse no hay apagon', ab.estado({ ahora: minAp(40) }).enApagon === false);

// Un bug nuestro en medio corta la racha: no puede sostener un apagon ajeno.
ab._reset();
ab.registrarFallo({ familia: 'REVERSION', mensaje: 'Tradier API 500 x: backend', ahora: minAp(0) });
ab.registrarFallo({ familia: 'REVERSION', mensaje: 'Tradier API 400 x: price must be greater than 0', ahora: minAp(1) });
const trasBug = ab.registrarFallo({ familia: 'REVERSION', mensaje: 'Tradier API 500 x: backend', ahora: minAp(2) });
chequear('un fallo nuestro corta la racha del broker', trasBug.recienDeclarado === false && trasBug.fallos === 1);

// Dos fallos separados por horas no son el mismo apagon (el ultimo de un martes y
// el primero de un miercoles no pueden encadenarse en uno de 18 horas).
ab._reset();
ab.registrarFallo({ familia: 'NEUTRAL', mensaje: 'Tradier API 500 x: backend', ahora: minAp(0) });
const lejano = ab.registrarFallo({ familia: 'NEUTRAL', mensaje: 'Tradier API 500 x: backend', ahora: minAp(120) });
chequear('dos fallos lejanos no son el mismo apagon', lejano.recienDeclarado === false && lejano.fallos === 1);

// Un exito sin apagon previo no inventa una recuperacion.
ab._reset();
chequear('exito sin apagon previo no reporta nada', ab.registrarExito({ ahora: minAp(0) }).seRecupero === false);
ab._reset();

// ── 2c. El conteo de impulsos de 15m ───────────────────────────────────────
seccion('El conteo de impulsos (src/impulsos.js)');

const { contarImpulsos, evaluarImpulso, tpPctPorImpulso, MIN_SCORE_IMPULSO_TARDIO } = require('../src/impulsos');

// Velas sinteticas, no una serie real: se prueba la REGLA. Cada vela es {h,l,c}
// y el umbral del dia sale de la mediana de (h-l), que aca vale 2 -> piso de 4.
const v = (h, l) => ({ h, l, c: (h + l) / 2 });

// Tres tramos al alza separados por retrocesos de mas de 4 puntos.
const tresImpulsos = [
  v(7600, 7598), v(7612, 7610), v(7604, 7602),   // impulso 1, retroceso
  v(7620, 7618), v(7612, 7610),                  // impulso 2, retroceso
  v(7628, 7626),                                 // impulso 3, en curso
];
chequear('tres tramos al alza cuentan como impulso 3',
  contarImpulsos({ velas: tresImpulsos, direction: 'BULLISH' }).impulso === 3);

// Un tramo limpio sin retroceso que llegue al umbral sigue siendo el impulso 1,
// por larga que sea la subida: lo que abre un impulso nuevo es el retroceso.
const unSoloTramo = [v(7600, 7598), v(7606, 7604), v(7612, 7610), v(7640, 7638)];
chequear('una subida sin retroceso sigue siendo impulso 1',
  contarImpulsos({ velas: unSoloTramo, direction: 'BULLISH' }).impulso === 1);

// El origen es el extremo del dia, no la primera vela: si el precio primero cae
// y despues sube, los impulsos se cuentan desde el minimo.
const cayoYSubio = [
  v(7620, 7618), v(7606, 7590), v(7600, 7598),   // el minimo real es 7590
  v(7612, 7610), v(7604, 7602),                  // impulso 1 desde el minimo, retroceso
  v(7622, 7620),                                 // impulso 2
];
const cys = contarImpulsos({ velas: cayoYSubio, direction: 'BULLISH' });
chequear('el origen es el minimo del dia, no la primera vela', cys.origenPrecio === 7590);
chequear('tras caer y rebotar dos tramos, va el impulso 2', cys.impulso === 2);

// Sin velas suficientes NO se inventa un numero: aplica=false.
chequear('con menos de 4 velas no aplica',
  contarImpulsos({ velas: [v(7600, 7598)], direction: 'BULLISH' }).aplica === false);
chequear('sin direccion valida no aplica',
  contarImpulsos({ velas: tresImpulsos, direction: 'LATERAL' }).aplica === false);

// La asimetria es el punto delicado de esta regla y por eso se prueba: el
// backtest del 27-ago dice que en BAJISTA el impulso 3+ es el que GANA (8/10),
// asi que encarecer la entrada ahi romperia la mitad bajista del sistema.
chequear('en alcista, el impulso 3 exige score alto',
  evaluarImpulso({ velas: tresImpulsos, direction: 'BULLISH' }).impulsoTardio === true);
chequear('en bajista NUNCA exige score alto, por mas impulsos que lleve',
  evaluarImpulso({ velas: tresImpulsos, direction: 'BEARISH' }).impulsoTardio === false);
chequear('en alcista, los impulsos 1-2 no exigen score alto',
  evaluarImpulso({ velas: unSoloTramo, direction: 'BULLISH' }).impulsoTardio === false);

// El liston exacto. Si alguien lo mueve, que sea a proposito y actualizando esto.
chequear('el impulso tardio pide exactamente 90',
  evaluarImpulso({ velas: tresImpulsos, direction: 'BULLISH' }).minScoreExigido === 90
  && MIN_SCORE_IMPULSO_TARDIO === 90);
chequear('sin impulso tardio no se pide nada extra',
  evaluarImpulso({ velas: unSoloTramo, direction: 'BULLISH' }).minScoreExigido === null);

// FALLA ABIERTA: sin velas suficientes NO se encarece la entrada. Una entrada de
// los primeros 45 min es impulso 1 o 2 por definicion, que es lo que hay que
// dejar pasar barato; subir el liston "por las dudas" castigaria el tramo bueno.
chequear('sin velas suficientes NO se sube el liston',
  evaluarImpulso({ velas: [v(7600, 7598)], direction: 'BULLISH' }).minScoreExigido === null);

// ── La escalera de TP (35 / config / 15) ──
// Son los tres numeros que decidio Guillermo. Quedan clavados aca a proposito:
// mover cualquiera obliga a tocar esta prueba, que es justo lo que se quiere.
chequear('impulso 1 alcista cobra al 35%', tpPctPorImpulso('BULLISH', 1) === 35);
chequear('impulso 2 alcista deja el TP de config', tpPctPorImpulso('BULLISH', 2) === null);
chequear('impulso 3 alcista cobra al 15%', tpPctPorImpulso('BULLISH', 3) === 15);
chequear('impulso 4+ tambien cobra al 15% (el 3 es piso, no igualdad)',
  tpPctPorImpulso('BULLISH', 4) === 15 && tpPctPorImpulso('BULLISH', 9) === 15);
chequear('en bajista el TP NUNCA se toca, en ningun impulso',
  [1, 2, 3, 4, 9].every(i => tpPctPorImpulso('BEARISH', i) === null));

// Y que la escalera llegue de verdad a la lectura que consume el server.
chequear('la lectura de un impulso 1 alcista trae tpPctExigido 35',
  evaluarImpulso({ velas: unSoloTramo, direction: 'BULLISH' }).tpPctExigido === 35);
chequear('la lectura de un impulso 3 alcista trae tpPctExigido 15',
  evaluarImpulso({ velas: tresImpulsos, direction: 'BULLISH' }).tpPctExigido === 15);
chequear('sin velas suficientes no se toca el TP',
  evaluarImpulso({ velas: [v(7600, 7598)], direction: 'BULLISH' }).tpPctExigido === null);

// ── 2c-bis. La reversion de apertura ───────────────────────────────────────
seccion('La reversion de apertura (src/reversion_apertura.js)');
{
  const RA = require('../src/reversion_apertura');
  // Viernes 25-sep plano en 7700; lunes 28-sep abre 7680 (gap -0,26%, EDT = UTC-4).
  const T = (dia, hh, mm) => Date.parse(`2026-09-${dia}T${String(hh + 4).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  const v15 = [];
  for (let m = 570; m < 960; m += 15) v15.push({ t: T(25, Math.floor(m / 60), m % 60), o: 7700, h: 7701, l: 7699, c: 7700 });
  v15.push({ t: T(28, 9, 30), o: 7680, h: 7682, l: 7668, c: 7672 });
  const ahora = T(28, 9, 31);
  const dia = RA.evaluarDia(v15, ahora, {});
  chequear('gap abajo de 0,26% a 20 pts de las EMAs: dia apto', dia.apto === true && dia.direccionGap === 'ABAJO', JSON.stringify(dia));
  chequear('gap de 0,1%: no apto', RA.evaluarDia(v15.map((v, i) => i === v15.length - 1 ? { ...v, o: 7692 } : v), ahora, {}).apto === false);

  // 2m: viernes plano en 7700 (60 velas) y el lunes cae hasta 7672 y gira.
  const v2 = [];
  for (let m = 840; m < 960; m += 2) v2.push({ t: T(25, Math.floor(m / 60), m % 60), o: 7700, h: 7701, l: 7699, c: 7700 });
  const hoy = [[7680, 7681, 7676, 7677], [7677, 7678, 7672, 7673], [7673, 7674, 7671, 7672], [7672, 7679, 7671, 7678]];
  hoy.forEach(([o, h, l, c], i) => v2.push({ t: T(28, 9, 30 + 2 * i), o, h, l, c }));
  const cierreGiro = T(28, 9, 38);   // la vela de las 9:36 (la del giro) cierra a las 9:38
  const e = RA.evaluarEntrada(v2, dia, cierreGiro, {});
  chequear('alejamiento >=15 + cierre sobre el maximo anterior: entra LARGO', e.entra === true && e.lado === 'LARGO', JSON.stringify(e));
  chequear('stop en el extremo menos 2', e.entra && e.stop === 7669);
  chequear('la vela en formacion NO cuenta', RA.evaluarEntrada(v2, dia, cierreGiro - 1000, {}).entra === false);
  chequear('con gap ARRIBA no se opera el largo', RA.evaluarEntrada(v2, { ...dia, direccionGap: 'ARRIBA' }, cierreGiro, {}).entra === false);
  chequear('fuera de la ventana no entra', RA.evaluarEntrada(v2, dia, cierreGiro, { ventanaHastaMin: 9 * 60 + 34 }).entra === false);
  chequear('alejamiento insuficiente no entra', RA.evaluarEntrada(v2, dia, cierreGiro, { alejamientoMinPts: 40 }).entra === false);
  chequear('la EMA con semilla en el primer valor (como pandas adjust=False)',
    Math.abs(RA.ema([1, 2, 3], 3).at(-1) - 2.25) < 1e-9);

  // El precio en vivo manda sobre la vela cerrada. Caso real del 2-oct-2026: corto
  // de la vela de las 9:52 (EMA10 7734,41, stop 7752,08) mandado con el SPX en 7725.
  const oct2 = { lado: 'CORTO', ema10: 7734.41, stop: 7752.08 };
  chequear('2-oct: con el spot ya bajo la EMA, el corto NO entra',
    RA.validarPrecioVivo(oct2, 7725).ok === false);
  chequear('el mismo corto con el spot todavia sobre la EMA si entra',
    RA.validarPrecioVivo(oct2, 7740).ok === true && RA.validarPrecioVivo(oct2, 7740).restantePts === 5.59);
  chequear('spot justo en la EMA: objetivo alcanzado, no entra', RA.validarPrecioVivo(oct2, 7734.41).ok === false);
  chequear('spot mas alla del stop del corto: no entra', RA.validarPrecioVivo(oct2, 7753).ok === false);
  chequear('largo: spot sobre la EMA no entra', RA.validarPrecioVivo({ lado: 'LARGO', ema10: 7680, stop: 7669 }, 7681).ok === false);
  chequear('largo: spot bajo el stop no entra', RA.validarPrecioVivo({ lado: 'LARGO', ema10: 7680, stop: 7669 }, 7668).ok === false);
  chequear('largo: spot entre el stop y la EMA entra', RA.validarPrecioVivo({ lado: 'LARGO', ema10: 7680, stop: 7669 }, 7675).ok === true);
  chequear('sin spot no se entra a ciegas', RA.validarPrecioVivo(oct2, null).ok === false && RA.validarPrecioVivo(oct2, NaN).ok === false);
  chequear('la entrada real del backtest (largo 7678 vs EMA ~7690) sigue entrando con su propio cierre como spot',
    e.entra && RA.validarPrecioVivo(e, e.entrada).ok === true, JSON.stringify(e));
  // 21-dic: gatillo en velas de 1m (la primera de 1m que rompe a la anterior), objetivo la EMA 10 de 2m, spread 15.
  chequear('la apertura opera con gatillo de 1m y spread de 15 por defecto', RA.DEFAULTS.gatilloTfMin === 1 && RA.DEFAULTS.spreadWidth === 15);
  const v1 = [[7680, 7681, 7676, 7677], [7677, 7678, 7672, 7673], [7673, 7674, 7671, 7672], [7672, 7676, 7671, 7675]]
    .map(([o, h, l, c], i) => ({ t: T(28, 9, 30 + i), o, h, l, c }));
  const a1 = T(28, 9, 34);   // la vela de 1m de las 9:33 cierra a las 9:34
  const e1 = RA.evaluarEntrada(v2, dia, a1, {}, v1);
  chequear('1m: cierre sobre el maximo de la vela de 1m anterior: entra LARGO al minuto', e1.entra === true && e1.lado === 'LARGO' && e1.gatilloTf === '1m' && e1.entrada === 7675, JSON.stringify(e1));
  chequear('1m: stop en el extremo de las ultimas 10 velas de 1m menos 2', e1.entra && e1.stop === 7669);
  chequear('1m: la vela de 1m en formacion NO cuenta', RA.evaluarEntrada(v2, dia, a1 - 1000, {}, v1).entra === false);
  chequear('con gatilloTfMin 2 se ignoran las velas de 1m', RA.evaluarEntrada(v2, dia, a1, { gatilloTfMin: 2 }, v1).gatilloTf === '2m');
}

// 21-dic-2026: el IC 1DTE está apagado salvo que la config diga apagado1DTE === false.
{
  const fuente = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  chequear('el IC 1DTE no abre mientras ironCondor.apagado1DTE no sea false',
    /if \(dte === '1DTE' && \(\(loadSPXConfig\(\)\.trading \|\| \{\}\)\.ironCondor \|\| \{\}\)\.apagado1DTE !== false\)/.test(fuente));
}

// El candado de una-vuelta-a-la-vez de la apertura. No se puede importar
// server.js sin arrancarlo, asi que se lee la fuente: si alguien quita el candado,
// vuelve el apilamiento del 2-oct-2026 (3 entradas en 1 minuto).
{
  const fuente = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  chequear('checkReversionApertura no corre si la vuelta anterior sigue viva',
    /async function checkReversionApertura\(\) \{\s*if \(aperturaEnCurso\) return;\s*aperturaEnCurso = true;\s*try \{ await checkReversionAperturaVuelta\(\); \} finally \{ aperturaEnCurso = false; \}/.test(fuente));
  const iVuelta = fuente.indexOf('async function checkReversionAperturaVuelta()');
  const iVivo = fuente.indexOf('reversionApertura.validarPrecioVivo(ent, ctx.spxPrice)');
  const iOrden = fuente.indexOf('[Tradier-REV-AP] ');
  chequear('y la apertura confirma el spot en vivo antes de mandar la orden',
    iVuelta > 0 && iVivo > iVuelta && iOrden > iVivo, `vuelta ${iVuelta} vivo ${iVivo} orden ${iOrden}`);
}

// ── 2d. La figura de cada posicion abierta ─────────────────────────────────
seccion('Las figuras de OptionStrat (src/optionstrat.js)');

// POR QUE EXISTE, con nombre y fecha: el 2026-09-02 se abrio un PMCC de F
// (compra call 10 dic-27 / venta call 14.5 sep-26). El agrupado por
// SUBYACENTE|VENCIMIENTO lo partio en dos, y la mitad corta salio etiquetada
// `short-call`: la hoja de posiciones dibujaba una call DESNUDA, de perdida
// ilimitada, para una pata que estaba cubierta por la LEAPS. Un dibujo de riesgo
// equivocado sobre cuenta real es exactamente lo que esta bateria debe frenar.
const { agruparPosiciones } = require('../src/optionstrat');

const opc = (und, exp, sym, dir, q = 1, precio) => ({
  'instrument-type': 'Equity Option', 'underlying-symbol': und,
  'expires-at': exp + 'T20:00:00.000Z', 'streamer-symbol': sym,
  'quantity-direction': dir, quantity: String(q),
  ...(precio === undefined ? {} : { 'average-open-price': String(precio) }),
});
const acc = (und, q) => ({ 'instrument-type': 'Equity', 'underlying-symbol': und, quantity: String(q) });
const figuras = pos => agruparPosiciones(pos).map(g => g.figura);

const PMCC_F = [
  opc('F', '2026-09-18', '.F260918C14.5', 'Short'),
  opc('F', '2027-12-17', '.F271217C10',   'Long'),
];
const fPmcc = agruparPosiciones(PMCC_F);
chequear('el PMCC de F sale en UNA figura, no partido en dos', fPmcc.length === 1, `dio ${fPmcc.length}`);
chequear('y se llama PMCC', fPmcc[0]?.figura === 'PMCC', `dio ${fPmcc[0]?.figura}`);
// El slug NO es 'poor-mans-covered-call': esa ruta da "Error 404 Strategy type
// not found" en OptionStrat (comprobado en vivo el 2026-09-02).
chequear('se dibuja como diagonal-call-spread, que es lo unico que OptionStrat entiende',
  fPmcc[0]?.url === 'https://optionstrat.com/build/diagonal-call-spread/F/.F271217C10,-.F260918C14.5',
  `dio ${fPmcc[0]?.url}`);
chequear('NUNCA vuelve a salir una call desnuda en un PMCC',
  !figuras(PMCC_F).includes('Short Call'));

// Comprar la CERCANA y vender la lejana tambien es diagonal, pero no es un PMCC
// y llamarlo asi mentiria sobre el riesgo: se prefiere dejarlo en dos mitades.
chequear('la diagonal invertida no se llama PMCC',
  !figuras([opc('F', '2026-09-18', '.F260918C10', 'Long'),
            opc('F', '2027-12-17', '.F271217C14.5', 'Short')]).includes('PMCC'));

chequear('mismo strike y dos vencimientos = calendario',
  figuras([opc('F', '2026-09-18', '.F260918C14', 'Short'),
           opc('F', '2027-12-17', '.F271217C14', 'Long')])[0] === 'Calendar Call Spread');

// Las guardas de la fusion. Con 100 acciones detras la call corta es una covered
// call de verdad y la LEAPS es OTRO trade: fundirlas seria inventar una figura.
chequear('con 100 acciones no se fusiona nada',
  JSON.stringify(figuras([acc('JBLU', 100),
    opc('JBLU', '2026-09-25', '.JBLU260925C5', 'Short'),
    opc('JBLU', '2027-01-15', '.JBLU270115C4', 'Long')])) === '["Covered Call","Long Call"]');
chequear('con dos cortas candidatas la pareja es ambigua y no se fusiona',
  agruparPosiciones([
    opc('F', '2026-09-18', '.F260918C14.5', 'Short'),
    opc('F', '2026-10-16', '.F261016C15',   'Short'),
    opc('F', '2027-12-17', '.F271217C10',   'Long')]).length === 3);

// No regresion: lo que ya funcionaba el 2026-08-31 sigue igual.
chequear('GAP mantiene sus dos figuras separadas por vencimiento',
  JSON.stringify(figuras([acc('GAP', 100),
    opc('GAP', '2026-09-25', '.GAP260925C25', 'Short'),
    opc('GAP', '2026-09-04', '.GAP260904P20', 'Short'),
    opc('GAP', '2026-09-04', '.GAP260904P18', 'Long')])) === '["Bull Put Spread","Covered Call"]');
chequear('la vertical de calls sigue siendo vertical',
  figuras([opc('F', '2026-09-18', '.F260918C14', 'Long'),
           opc('F', '2026-09-18', '.F260918C16', 'Short')])[0] === 'Bull Call Spread');
chequear('el CSP suelto de la rueda no cambia',
  figuras([opc('SOFI', '2026-09-25', '.SOFI260925P17.5', 'Short')])[0] === 'Cash-Secured Put');
chequear('el iron condor de 4 patas no cambia',
  figuras([opc('SPX', '2026-09-18', '.SPX260918P6400', 'Long'),
           opc('SPX', '2026-09-18', '.SPX260918P6500', 'Short'),
           opc('SPX', '2026-09-18', '.SPX260918C7800', 'Short'),
           opc('SPX', '2026-09-18', '.SPX260918C7900', 'Long')])[0] === 'Iron Condor');

// Las mariposas (2026-09-15). POR QUE EXISTE: ese dia habia cuatro mariposas de
// puts abiertas en TastyTrade (PFE, PG, SPX, SPY) y las cuatro salian "figura no
// reconocida (3 patas)", sin link. OptionStrat no tiene slug de mariposa que
// funcione por URL: `put-butterfly` da "Error 404 Strategy type not found" y
// `long-put-butterfly` redirige a `/build/custom/` — y ahi SI dibuja la figura
// bien (SPY 752/755/758: debito $30, perdida max $30, ganancia max $270,
// breakevens 752.30-757.70). Comprobado en vivo el 2026-09-15. Por eso se dibuja
// por `custom` y el NOMBRE se pone aqui.
const FLY_SPY = [
  opc('SPY', '2026-09-18', '.SPY260918P752', 'Long',  1, 3.83),
  opc('SPY', '2026-09-18', '.SPY260918P755', 'Short', 2, 4.95),
  opc('SPY', '2026-09-18', '.SPY260918P758', 'Long',  1, 6.36),
];
const flySpy = agruparPosiciones(FLY_SPY);
chequear('la mariposa de puts ya tiene link (antes: figura no reconocida)', !!flySpy[0]?.url, `motivo ${flySpy[0]?.motivoSinUrl}`);
chequear('y se llama Long Put Butterfly', flySpy[0]?.figura === 'Long Put Butterfly', `dio ${flySpy[0]?.figura}`);
chequear('se dibuja por custom, la ruta que OptionStrat acepta, con el precio de cada pata',
  flySpy[0]?.url === 'https://optionstrat.com/build/custom/SPY/.SPY260918P752@3.83,-.SPY260918P755@4.95,-.SPY260918P755@4.95,.SPY260918P758@6.36',
  `dio ${flySpy[0]?.url}`);
chequear('la mariposa de calls tambien se reconoce',
  figuras([opc('X', '2026-09-18', '.X260918C10', 'Long'),
           opc('X', '2026-09-18', '.X260918C11', 'Short', 2),
           opc('X', '2026-09-18', '.X260918C12', 'Long')])[0] === 'Long Call Butterfly');
// Lo que NO es mariposa no se bautiza: una figura inventada es peor que ninguna.
// Desde el mismo dia esas figuras llevan link por custom, pero con el nombre
// neutro "Personalizada", nunca "Butterfly".
chequear('alas desiguales no se llaman mariposa',
  figuras([opc('X', '2026-09-18', '.X260918P10', 'Long'),
           opc('X', '2026-09-18', '.X260918P11', 'Short', 2),
           opc('X', '2026-09-18', '.X260918P13', 'Long')])[0] === 'Personalizada (3 patas)');
chequear('1 / -1 / 1 no es mariposa (la corta tiene que ser el doble)',
  figuras([opc('X', '2026-09-18', '.X260918P10', 'Long'),
           opc('X', '2026-09-18', '.X260918P11', 'Short'),
           opc('X', '2026-09-18', '.X260918P12', 'Long')])[0] === 'Personalizada (3 patas)');

// Tradier (2026-09-15). POR QUE EXISTE: la vista de Tradier guardaba el link a
// mano en el localStorage del navegador, uno por ticker, y ninguno de los 11
// trades abiertos del sandbox tenia link. Ahora sale de las posiciones reales
// con el mismo agrupado que TastyTrade. El precio es el del FILL (cost_basis):
// es lo que de verdad se cobro o pago en esa cuenta.
const { posicionesTradierAOptionStrat } = require('../src/optionstrat');
const hoodTr = agruparPosiciones(posicionesTradierAOptionStrat([
  { symbol: 'HOOD260918C00110000', quantity: -1, cost_basis: -345 },
  { symbol: 'HOOD260918C00112000', quantity: 1,  cost_basis: 258 },
]));
chequear('Tradier: el bear call de HOOD sale con link y el precio del fill',
  hoodTr[0]?.url === 'https://optionstrat.com/build/bear-call-spread/HOOD/-.HOOD260918C110@3.45,.HOOD260918C112@2.58',
  `dio ${hoodTr[0]?.url}`);
const spxTr = agruparPosiciones(posicionesTradierAOptionStrat([
  { symbol: 'SPXW260918P07485000', quantity: 2,  cost_basis: 4180 },
  { symbol: 'SPXW260918P07500000', quantity: -4, cost_basis: -9480 },
  { symbol: 'SPXW260918P07515000', quantity: 2,  cost_basis: 5440 },
]));
chequear('Tradier: la mariposa SPXW va bajo SPX con patas .SPXW, como en TastyTrade',
  spxTr[0]?.url === 'https://optionstrat.com/build/custom/SPX/.SPXW260918P7485@20.9,.SPXW260918P7485@20.9,-.SPXW260918P7500@23.7,-.SPXW260918P7500@23.7,-.SPXW260918P7500@23.7,-.SPXW260918P7500@23.7,.SPXW260918P7515@27.2,.SPXW260918P7515@27.2',
  `dio ${spxTr[0]?.url}`);
// Una figura que no reconocemos (dos verticales de puts del mismo dia, como la
// posicion 0DTE del robot SPX el 2026-09-15) igual lleva link: por custom, con sus
// patas exactas, y SIN nombre inventado.
const rara = agruparPosiciones([
  opc('SPX', '2026-09-15', '.SPXW260915P7570', 'Short', 1, 6.3),
  opc('SPX', '2026-09-15', '.SPXW260915P7580', 'Long',  1, 11.7),
  opc('SPX', '2026-09-15', '.SPXW260915P7600', 'Short', 1, 25.3),
  opc('SPX', '2026-09-15', '.SPXW260915P7610', 'Long',  1, 34),
]);
chequear('una figura desconocida tiene link por custom con sus patas exactas',
  rara[0]?.url === 'https://optionstrat.com/build/custom/SPX/-.SPXW260915P7570@6.3,.SPXW260915P7580@11.7,-.SPXW260915P7600@25.3,.SPXW260915P7610@34',
  `dio ${rara[0]?.url}`);
chequear('y se llama Personalizada, no una figura inventada',
  rara[0]?.figura === 'Personalizada (4 patas)', `dio ${rara[0]?.figura}`);
chequear('Tradier: una accion suelta no rompe el agrupado',
  agruparPosiciones(posicionesTradierAOptionStrat([{ symbol: 'JBLU', quantity: 100, cost_basis: 500 }])).length === 0);

// ── 2d-bis. El precio de apertura en la URL de OptionStrat ─────────────────

// POR QUE EXISTE, con nombre y fecha: el 2026-09-04 Guillermo detecto que las
// primas que muestra OptionStrat no coincidian con las que cobro al abrir. La
// URL solo llevaba los CONTRATOS, asi que OptionStrat valoraba la figura a
// precio de mercado de HOY. En el bull put de ADBE decia "NET CREDIT $59.50"
// cuando la prima real fueron $58.00; en la covered call de GAP la desviacion
// era de $117.
//
// La sintaxis `@precio` por pata lo arregla y ademas hace aparecer el
// "Unrealized gain/loss". Verificado en vivo con las cuatro formas que
// manejamos (ADBE, SPX, NU x2 y F).
const conPrecio = agruparPosiciones([
  opc('ADBE', '2026-10-02', '.ADBE261002P240', 'Long',  1, 2.03),
  opc('ADBE', '2026-10-02', '.ADBE261002P245', 'Short', 1, 2.61),
]);
chequear('la URL lleva el precio de apertura de cada pata',
  conPrecio[0]?.url === 'https://optionstrat.com/build/bull-put-spread/ADBE/.ADBE261002P240@2.03,-.ADBE261002P245@2.61',
  `dio ${conPrecio[0]?.url}`);

// Con cantidad 2 el precio va en las DOS copias de la pata.
chequear('la pata repetida por cantidad lleva precio en cada copia',
  agruparPosiciones([opc('NU', '2026-11-20', '.NU261120C14', 'Short', 2, 2.11)])[0]?.url
    === 'https://optionstrat.com/build/covered-call/NU/-.NU261120C14@2.11,-.NU261120C14@2.11'
  || agruparPosiciones([opc('NU', '2026-11-20', '.NU261120C14', 'Short', 2, 2.11)])[0]?.url
    === 'https://optionstrat.com/build/short-call/NU/-.NU261120C14@2.11,-.NU261120C14@2.11');

// Sin precio no se inventa uno: se emite la pata pelada y OptionStrat valora a
// mercado. Es peor que con precio, pero mejor que un grafico equivocado.
chequear('sin average-open-price la URL sale sin @, no con @0 ni @NaN',
  !/@/.test(agruparPosiciones([opc('SOFI', '2026-09-25', '.SOFI260925P17.5', 'Short')])[0]?.url || ''));
chequear('un precio invalido tampoco ensucia la URL',
  !/@/.test(agruparPosiciones([opc('SOFI', '2026-09-25', '.SOFI260925P17.5', 'Short', 1, 0)])[0]?.url || ''));

// El decimal se normaliza: 55.70 -> 55.7, como hace la propia OptionStrat.
chequear('el precio se normaliza sin ceros de relleno',
  /@55\.7,/.test(agruparPosiciones([
    opc('SPX', '2026-10-16', '.SPXW261016P7310', 'Long',  1, 55.70),
    opc('SPX', '2026-10-16', '.SPXW261016P7320', 'Short', 1, 57.10),
  ])[0]?.url || ''));

// ── 2e. Indices: sector propio y simbolo correcto en Yahoo ─────────────────
seccion('Los indices (src/indices.js)');

// POR QUE EXISTE: el 2026-09-02 SPX y VIX salian en el donut de sectores como
// "Sin sector". Yahoo solo devuelve `sector` para quoteType EQUITY, asi que un
// indice nunca lo va a traer; la categoria la tenemos que poner nosotros.
const { esIndice, sectorDe, simboloYahoo, SECTOR_INDICES } = require('../src/indices');

chequear('SPX y VIX son indices', esIndice('SPX') && esIndice('VIX'));
chequear('los ETF de indice tambien (SPY, QQQ, IWM, DIA)',
  ['SPY','QQQ','IWM','DIA'].every(esIndice));
chequear('todos caen en el sector Indices',
  ['SPX','VIX','SPY','QQQ','NDX','RUT'].every(s => sectorDe(s) === SECTOR_INDICES));
chequear('una accion NO es indice y sigue preguntandole a Yahoo',
  !esIndice('F') && !esIndice('NU') && sectorDe('ADBE') === null);
chequear('da igual mayusculas o minusculas', esIndice('spx') && esIndice('vix'));

// Los simbolos, verificados contra Yahoo en vivo el 2026-09-02. Estos numeros
// estan clavados a proposito: si alguien cambia un mapeo, esta prueba lo canta.
chequear('SPX -> ^GSPC (S&P 500)',       simboloYahoo('SPX') === '^GSPC');
// `VIX` pelado devuelve una respuesta SIN precio. Este era el bug: VIX no estaba
// mapeado, asi que /api/market-data/VIX venia vacio.
chequear('VIX -> ^VIX, no `VIX`',        simboloYahoo('VIX') === '^VIX');
// ^IXIC es el NASDAQ Composite (26.217); NDX es el NASDAQ-100 (29.143). Eran dos
// indices distintos con un 11% de diferencia.
chequear('NDX -> ^NDX (NASDAQ-100), no ^IXIC (Composite)',
  simboloYahoo('NDX') === '^NDX');
chequear('RUT -> ^RUT (Russell 2000)',   simboloYahoo('RUT') === '^RUT');
chequear('las semanales del SPX cuelgan del mismo indice',
  simboloYahoo('SPXW') === '^GSPC');
chequear('un ETF se pide por su propio ticker, sin ^',
  simboloYahoo('SPY') === 'SPY' && simboloYahoo('QQQ') === 'QQQ');
chequear('una accion se pide tal cual', simboloYahoo('F') === 'F');

// ── 2f. El calendario de la NYSE ───────────────────────────────────────────
//
// Por que existe: el 2026-09-06 el usuario vio que el bot trabajaba un domingo y
// pregunto por el lunes. Habia siete guards de "hay mercado hoy?" en el repo y
// solo uno —el de server.js— conocia los feriados; los demas solo miraban sabado
// y domingo, asi que el lunes 2026-09-07 (Labor Day) iban a correr todos. La
// tabla se extrajo a src/calendario_nyse.json y estas pruebas son lo que impide
// que alguien vuelva a escribir la suya.
seccion('La rejilla absoluta por strike (src/spx.js)');

const { gexAbsPorStrike, dominanciaRejilla } = require('../src/spx');

// El caso que motivo la funcion: un strike con las DOS patas cargadas. Neteado
// desaparece; en absoluto es el mayor de la rejilla. Cifras del 0DTE del
// 8-sep-2026, redondeadas (spot 7690.92): 7700 llevaba 3,74B de calls y 5,88B
// de puts. gexPorStrike lo daba en -2,14B, uno mas del monton.
const rejPrueba = [
  { strike: 7675, call: { gamma: 0.004, oi: 200 }, put: { gamma: 0.004, oi: 200 } },
  { strike: 7700, call: { gamma: 0.010, oi: 500 }, put: { gamma: 0.010, oi: 800 } },
  { strike: 7695, call: { gamma: 0.006, oi: 400 }, put: { gamma: 0.002, oi: 300 } },
];
const abs = gexAbsPorStrike(rejPrueba, 7690.92);
chequear('devuelve un strike por fila, ordenado de menor a mayor',
         abs.length === 3 && abs[0].strike === 7675 && abs[2].strike === 7700,
         `dio ${abs.map(x => x.strike).join(',')}`);
chequear('calls y puts van SEPARADOS, no neteados',
         abs[2].calls > 0 && abs[2].puts > 0 && abs[2].puts > abs[2].calls);
chequear('total es la suma de los dos lados',
         Math.abs(abs[2].total - (abs[2].calls + abs[2].puts)) < 1);
// La razon de ser: un strike simetrico netea cero pero NO desaparece.
const simetrico = gexAbsPorStrike(
  [{ strike: 7700, call: { gamma: 0.01, oi: 500 }, put: { gamma: 0.01, oi: 500 } }], 7700);
chequear('un strike que netea CERO sigue estando, con su gamma bruta',
         simetrico.length === 1 && simetrico[0].total > 0,
         `dio ${JSON.stringify(simetrico)}`);
// Strikes sin gamma ni OI no ensucian la rejilla.
chequear('los strikes vacios se descartan',
         gexAbsPorStrike([{ strike: 5000, call: { gamma: 0, oi: 0 }, put: { gamma: 0, oi: 0 } }], 7700).length === 0);

const dom = dominanciaRejilla(abs);
chequear('la dominancia senala el strike mayor', dom.strike === 7700, `dio ${dom && dom.strike}`);
chequear('dominancia = mayor / segundo', Math.abs(dom.dominancia - abs[2].total / abs[1].total) < 0.01);
chequear('la concentracion es una fraccion del total', dom.concentracion > 0 && dom.concentracion < 1);
// La distincion que evita leer un racimo como un pico: el segundo mayor esta a
// 5 puntos (7695), asi que la relacion "de zona" tiene que mirar mas lejos.
// El segundo mayor (7695) esta pegado al dominante: eso es un racimo, no un
// pico. La relacion "de zona" tiene que saltarselo y medir contra 7675.
chequear('dominanciaZona ignora al vecino contiguo y mira a >10 pts',
         dom.segundo === 7695 && dom.segundoLejano === 7675,
         `segundo ${dom.segundo}, lejano ${dom.segundoLejano}`);
chequear('...y la relacion de zona sale mayor que la del vecino',
         dom.dominanciaZona > dom.dominancia,
         `zona ${dom.dominanciaZona}, vecino ${dom.dominancia}`);
chequear('con menos de dos strikes no inventa dominancia',
         dominanciaRejilla([{ strike: 7700, calls: 1, puts: 1, total: 2 }]) === null);
chequear('con la rejilla vacia devuelve null', dominanciaRejilla([]) === null);

// Muros propios con la regla de Sigma (2026-11-05). El caso que la destapo: el
// 19-ago, spot 7717, habia 12B de puts en 7720 y 2B en 7700, y Sigma marcaba el
// put wall en 7700 — el mayor POR DEBAJO del spot, no el mayor a secas.
seccion('Muros propios, regla de Sigma (src/spx.js murosReglaSigma)');
const { murosReglaSigma } = require('../src/spx');
const cad19ago = [
  { strike: 7700, call: { gamma: 0.010, oi: 300,  delta: 0.6 }, put: { gamma: 0.010, oi: 200,  delta: -0.4 } },
  { strike: 7720, call: { gamma: 0.010, oi: 400,  delta: 0.5 }, put: { gamma: 0.010, oi: 1200, delta: -0.5 } },
  { strike: 7750, call: { gamma: 0.008, oi: 900,  delta: 0.3 }, put: { gamma: 0.004, oi: 100,  delta: -0.7 } },
];
const m19 = murosReglaSigma(cad19ago, 7717, '2026-08-19');
chequear('el put wall es el mayor de puts POR DEBAJO del spot (7700), no el mayor a secas (7720)',
         m19 && m19.putWall === 7700, `dio ${m19 && m19.putWall}`);
chequear('el call wall es el mayor de calls POR ENCIMA del spot',
         m19 && m19.callWall === 7750, `dio ${m19 && m19.callWall}`);
chequear('el MVS es el de mas gamma absoluta, sin importar el lado (7720)',
         m19 && m19.mvs === 7720, `dio ${m19 && m19.mvs}`);
chequear('el regimen sale del signo del GEX neto (aqui puts > calls: NEGATIVO)',
         m19 && m19.regime === 'NEGATIVO' && m19.netGex < 0);
chequear('sin spot no inventa muros', murosReglaSigma(cad19ago, 0) === null);
chequear('con la cadena vacia devuelve null', murosReglaSigma([], 7700) === null);

// El PIN por strike dominante (2026-09-10), en MODO SOMBRA. No opera, pero lo que
// apunta es la muestra con la que se va a decidir si algun dia opera: si la regla
// o el P&L salen mal aqui, la muestra entera nace torcida. Casos con las cifras
// reales del 9 y el 10-sep-2026 (estudio: 07_pinning/README.md §6).
seccion('El PIN por strike dominante, sombra (src/pin_dominante.js)');

const pinD = require('../src/pin_dominante');
const pata = (mark, bid, ask) => ({ mark, bid, ask });
const cadenaFly = [
  { strike: 7585, call: pata(20, 19.8, 20.2), put: pata(3.10, 3.0, 3.2) },
  { strike: 7600, call: pata(10, 9.9, 10.1),  put: pata(8.00, 7.9, 8.1) },
  { strike: 7615, call: pata(3.20, 3.1, 3.3), put: pata(21, 20.8, 21.2) },
];
const fp = pinD.precioMariposa(cadenaFly, 7600, 15);
chequear('mariposa: mid = cortas del centro menos alas', fp && fp.mid === 11.7, `dio ${fp && fp.mid}`);
chequear('mariposa: se cobra MENOS que el mid al abrir cruzando',
         fp.aperturaNatural === 11.3 && fp.aperturaNatural < fp.mid, `dio ${fp.aperturaNatural}`);   // 9,9+7,9-3,3-3,2
chequear('mariposa: se paga MAS que el mid al cerrar cruzando',
         fp.cierreNatural === 12.1 && fp.cierreNatural > fp.mid, `dio ${fp.cierreNatural}`);        // 10,1+8,1-3,1-3,0
chequear('mariposa: sin un ala no se inventa precio', pinD.precioMariposa(cadenaFly, 7600, 20) === null);
const sinPuntas = cadenaFly.map((s) => ({ strike: s.strike, call: { mark: s.call.mark }, put: { mark: s.put.mark } }));
chequear('mariposa: sin bid/ask sale el mid y el natural queda null',
         pinD.precioMariposa(sinPuntas, 7600, 15).mid === 11.7 && pinD.precioMariposa(sinPuntas, 7600, 15).cierreNatural === null);

// 10-sep 10:20 ET: el caso que origino la regla. Tiene que entrar. Desde v0.1 el
// ala principal es 20: credito de la toma real de las 10:40, 14,75 (74% del ala).
chequear('PIN: el ala principal es 20 y se siguen 10, 15 y 20',
         pinD.REGLA.ala === 20 && pinD.REGLA.alasSeguimiento.join() === '10,15,20');
const dom10 = { strike: 7600, dominancia: 1.82, dominanciaZona: 2.65 };
let evp = pinD.evaluarEntrada({ dom: dom10, minEstable: 42, spot: 7596.59, minET: 10 * 60 + 20, fly: { mid: 14.75 } });
chequear('PIN: el 10-sep a las 10:20 entra', evp.ok, evp.motivo);
// El filtro de credito mira el ala PRINCIPAL: el credito del ala 15 (11,81) es
// solo el 59% de 20 y no puede colarse como si fuera el de 20.
evp = pinD.evaluarEntrada({ dom: dom10, minEstable: 42, spot: 7596.59, minET: 10 * 60 + 20, fly: { mid: 11.81 } });
chequear('PIN: un credito de ala 15 no pasa el filtro del ala 20', !evp.ok && !evp.checks.credito, evp.motivo);
// 9-sep manana: el dominante no dominaba (1,04x).
evp = pinD.evaluarEntrada({ dom: { strike: 7650, dominancia: 1.04, dominanciaZona: 1.04 }, minEstable: 60,
                            spot: 7649.7, minET: 10 * 60 + 34, fly: { mid: 13.35 } });
chequear('PIN: el 9-sep por la manana NO entra (sin dominancia)', !evp.ok && !evp.checks.dominancia, evp.motivo);
// 9-sep 15:18: dominaba 1,80x pero la mariposa ya era gamma de ultima hora (ala 20: 6,68 = 33%).
evp = pinD.evaluarEntrada({ dom: { strike: 7650, dominancia: 1.8, dominanciaZona: 2.71 }, minEstable: 32,
                            spot: 7646.18, minET: 15 * 60 + 18, fly: { mid: 6.68 } });
chequear('PIN: el 9-sep a las 15:18 NO entra (tarde y credito del 33%)',
         !evp.ok && !evp.checks.ventana && !evp.checks.credito, evp.motivo);
evp = pinD.evaluarEntrada({ dom: dom10, minEstable: 42, spot: 7606.2, minET: 10 * 60 + 40, fly: { mid: 14.75 } });
chequear('PIN: a 6 pts del dominante NO entra (credito con intrinseco)', !evp.ok && !evp.checks.cerca, evp.motivo);
evp = pinD.evaluarEntrada({ dom: dom10, minEstable: 20, spot: 7600, minET: 10 * 60 + 20, fly: { mid: 14.75 } });
chequear('PIN: con el dominante recien cambiado NO entra', !evp.ok && !evp.checks.estable, evp.motivo);
chequear('PIN: sin rejilla no entra ni revienta', pinD.evaluarEntrada({ dom: null, spot: 7600, minET: 620 }).ok === false);

// Salidas, en dolares por contrato (gotcha 3: el credito va por accion).
const tp = { creditoMid: 11.81, ...pinD.nivelesDeSalida(11.81) };
chequear('PIN: el objetivo es el 10% del credito en dolares', tp.objetivoUSD === 118.1, `dio ${tp.objetivoUSD}`);
let sal = pinD.evaluarSalida(tp, { flyMid: 10.6, minET: 12 * 60 });
chequear('PIN: recomprar a 10,60 toca el objetivo', sal.salir && sal.motivo === 'OBJETIVO' && sal.pnlMid === 121, `dio ${sal.motivo} ${sal.pnlMid}`);
sal = pinD.evaluarSalida(tp, { flyMid: 13.4, minET: 12 * 60 });
chequear('PIN: recomprar a 13,40 salta el stop de $150', sal.salir && sal.motivo === 'STOP', `dio ${sal.motivo} ${sal.pnlMid}`);
sal = pinD.evaluarSalida(tp, { flyMid: 11.5, minET: 15 * 60 });
chequear('PIN: a las 15:00 sale por tiempo', sal.salir && sal.motivo === 'TIEMPO');
sal = pinD.evaluarSalida(tp, { flyMid: 11.5, minET: 12 * 60 });
chequear('PIN: entre medias sigue abierta', !sal.salir && sal.pnlMid === 31, `dio ${sal.pnlMid}`);
chequear('PIN: sin precio de la mariposa no se cierra a ciegas', !pinD.evaluarSalida(tp, { flyMid: null, minET: 15 * 60 }).salir);
chequear('PIN: al vencimiento se paga la distancia al centro',
         Math.abs(pinD.valorAlVencimiento(7636.36, 7650, 15) - 13.64) < 1e-9);
chequear('PIN: ...y nunca mas que el ala', pinD.valorAlVencimiento(7600, 7650, 15) === 15);

// Alas en ATR (2026-09-19). Un ala de 20 puntos valia 0,50 ATR en agosto y 0,31 el
// 17-sep sin que nadie tocara nada: el ATR existe para que la apuesta sea la misma
// en los dos regimenes. Lo que se prueba es que el ATR no se invente con dos dias
// y que el ala caiga siempre en la rejilla de strikes.
const sesATR = [
  { alto: 7700, bajo: 7650, cierre: 7680 },   // sin cierre anterior: su rango no cuenta
  { alto: 7710, bajo: 7660, cierre: 7700 },   // TR = 50
  { alto: 7730, bajo: 7690, cierre: 7720 },   // TR = 40
  { alto: 7740, bajo: 7700, cierre: 7710 },   // TR = 40
  { alto: 7760, bajo: 7730, cierre: 7750 },   // TR = 50
  { alto: 7770, bajo: 7740, cierre: 7760 },   // TR = 30
];
chequear('ATR: promedia los rangos verdaderos y descarta el primer dia',
         pinD.calcularATR(sesATR) === 42, `dio ${pinD.calcularATR(sesATR)}`);
chequear('ATR: con menos de 5 rangos devuelve null, no un ATR de dos dias',
         pinD.calcularATR(sesATR.slice(0, 4)) === null);
chequear('ATR: sin sesiones no revienta', pinD.calcularATR([]) === null && pinD.calcularATR(null) === null);
// El hueco manda cuando es mayor que el rango del dia: cierre 7500 y al dia
// siguiente 7600/7580 -> TR = |7600-7500| = 100, no los 20 del rango.
chequear('ATR: el hueco contra el cierre anterior manda sobre el rango del dia',
         pinD.calcularATR([{ alto: 7510, bajo: 7490, cierre: 7500 },
                           { alto: 7600, bajo: 7580, cierre: 7590 }], 14, 1) === 100);
chequear('ATR: el ala de 0,5x con ATR 50 son 25 puntos', pinD.alaDesdeATR(50, 0.5) === 25);
chequear('ATR: el ala se redondea a la rejilla de 5', pinD.alaDesdeATR(47, 0.25) === 10,
         `dio ${pinD.alaDesdeATR(47, 0.25)}`);   // 11,75 -> 10
chequear('ATR: sin ATR no hay ala dinamica', pinD.alaDesdeATR(null, 0.5) === null && pinD.alaDesdeATR(0, 0.5) === null);
chequear('ATR: un ala que se redondea a 0 no se publica', pinD.alaDesdeATR(4, 0.25) === null);
chequear('PIN: las alas en ATR se siguen ADEMAS de las fijas',
         pinD.REGLA.alasATR.join() === '0.25,0.5' && pinD.REGLA.alasSeguimiento.length === 3);

seccion('Iron Butterfly ATM de mediodia, sombra (src/ib_atm_sombra.js)');

// Estudio del 25-sep (07_pinning, scripts 15-19). Lo que se prueba: que la entrada
// no se abra fuera de su hora, que el objetivo al NATURAL sea mas dificil que en el
// mid (es justo lo que se quiere medir), y que las unidades no se crucen (gotcha 3).
const ibA = require('../src/ib_atm_sombra');
chequear('IB-ATM: entradas a las 12:00, 12:30, 13:00 y 13:30',
         ibA.REGLA.entradasET.join() === '720,750,780,810' && ibA.REGLA.alas.join() === '10,15,20');
chequear('IB-ATM: el centro es el strike de 5 mas cercano', ibA.centroATM(7597.4) === 7595 && ibA.centroATM(7597.6) === 7600);
chequear('IB-ATM: la entrada de las 12:30 se abre a las 12:31', ibA.tocaAbrir(750, 751, []));
chequear('IB-ATM: ...no dos veces', !ibA.tocaAbrir(750, 752, [750]));
chequear('IB-ATM: ...ni antes de su hora', !ibA.tocaAbrir(750, 749, []));
chequear('IB-ATM: ...ni tarde: con el servidor caido se pierde, no se falsea', !ibA.tocaAbrir(750, 766, []));

// Cadena de juguete: la de las pruebas del PIN (ala 15, mid 11,70, cierre natural 12,10).
const mA = ibA.abrirMariposa(pinD.precioMariposa(cadenaFly, 7600, 15));
chequear('IB-ATM: abre con el credito mid y el riesgo en dolares',
         mA.creditoMid === 11.7 && mA.riesgoMaxUSD === 330 && mA.creditoNatural === 11.3, JSON.stringify(mA));
chequear('IB-ATM: sin precio no abre', ibA.abrirMariposa(null) === null);
// A las 14:00 la mariposa vale 9,90 al mid y 10,30 al natural. El 15% de 11,70 son
// 1,755: el mid ya lo toca (11,70-9,90 = 1,80) pero recomprando al natural no (1,40).
ibA.actualizarMariposa(mA, { mid: 9.9, cierreNatural: 10.3 }, { minET: 840, at: 't1', spot: 7601 });
chequear('IB-ATM: el 15% se toca en el mid...', mA.toques['0.15'].mid?.minET === 840);
chequear('IB-ATM: ...pero NO al natural (la salida que no se da)', mA.toques['0.15'].natural === null);
chequear('IB-ATM: el 10% si se toca al natural', mA.toques['0.1'].natural?.cierreNatural === 10.3);
ibA.actualizarMariposa(mA, { mid: 9.0, cierreNatural: 9.4 }, { minET: 900, at: 't2', spot: 7600 });
chequear('IB-ATM: el primer toque no se pisa con uno posterior', mA.toques['0.15'].mid.minET === 840 && mA.toques['0.15'].natural.minET === 900);
chequear('IB-ATM: antes de las 15:30 no hay foto de las 15:30', mA.en1530 === null);
ibA.actualizarMariposa(mA, { mid: 6.0, cierreNatural: 6.5 }, { minET: 931, at: 't3', spot: 7604 });
ibA.actualizarMariposa(mA, { mid: 3.0, cierreNatural: 3.4 }, { minET: 957, at: 't4', spot: 7603 });
chequear('IB-ATM: la foto de las 15:30 es la primera lectura desde esa hora', mA.en1530.minET === 931 && mA.en1530.mid === 6);
const resA = ibA.resultados(mA, 7600);
chequear('IB-ATM: salir a las 15:30 al natural = (11,70 - 6,50) x 100', resA.a1530 === 520, `dio ${resA.a1530}`);
chequear('IB-ATM: al vencimiento paga la distancia al centro = (11,70 - 3) x 100', resA.vencimiento === 870, `dio ${resA.vencimiento}`);
chequear('IB-ATM: el objetivo del 10% cobra lo del natural = (11,70 - 10,30) x 100', resA.objetivo['0.1'] === 140, `dio ${resA.objetivo['0.1']}`);
// A ultima hora el ala lejana queda en bid 0: la mariposa se cierra igual (se vende
// el ala a 0). El precio del PIN exige bid > 0 y dejaba el natural en null.
const cadenaTarde = cadenaFly.map((s) => s.strike === 7600 ? s
  : { strike: s.strike, call: { ...s.call, bid: s.strike > 7600 ? 0 : s.call.bid }, put: { ...s.put, bid: s.strike < 7600 ? 0 : s.put.bid } });
chequear('IB-ATM: con el ala en bid 0 el cierre natural existe (el del PIN no)',
         ibA.precioMariposa(cadenaTarde, 7600, 15).cierreNatural === 18.2 && pinD.precioMariposa(cadenaTarde, 7600, 15).cierreNatural === null,
         `dio ${ibA.precioMariposa(cadenaTarde, 7600, 15).cierreNatural}`);   // 10,1 + 8,1 - 0 - 0
chequear('IB-ATM: sin lectura de las 15:55 no se inventa el vencimiento',
         ibA.resultados({ ...mA, ultimo: { ...mA.ultimo, minET: 940 } }, 7600).vencimiento === null);

seccion('MEDIODIA: IB de las 12:30 en el MVS (src/mediodia.js)');

// Regla del usuario (28-sep): centro = PROMEDIO del MVS de 12:00-12:30, alas 15,
// TP 20% o 15:30, sin stop. Lecturas en UTC como las guarda el historial de Sigma
// (EDT = UTC-4: 16:00Z son las 12:00 ET).
const md = require('../src/mediodia');
chequear('MEDIODIA v2: entra a las 12:30 con alas 20, TP 20% y cierre 15:30, centro ATM',
         md.REGLA.version === 'v2' && md.REGLA.entradaET === 750 && md.REGLA.ala === 20 && md.REGLA.tpPct === 20 && md.REGLA.cierreForzadoET === '15:30' && md.REGLA.centro === 'ATM');
chequear('MEDIODIA v2: centro ATM redondeado a 5', md.centroAtm(7012.4) === 7010 && md.centroAtm(7013) === 7015 && md.centroAtm(null) === null);
{
  const gp = (hm, spot, dom) => ({ at: `2026-12-22T${hm}`, spot, dom });
  const cerca = Array.from({ length: 10 }, (_, i) => gp(`12:${String(i * 3).padStart(2, '0')}`, 7010, [7000, 7100]));
  const f1 = md.filtroDominante(cerca, 7008);
  chequear('MEDIODIA v2: dominante 7000 a 8 pts del precio: entra', f1.pasa === true && f1.dominante === 7000 && f1.distancia === 8, JSON.stringify(f1));
  chequear('MEDIODIA v2: dominante a 15 pts: no entra', md.filtroDominante(cerca, 7015).pasa === false);
  chequear('MEDIODIA v2: toma el dominante mas cercano al precio', md.filtroDominante(cerca.map((l) => ({ ...l, spot: 7090 })), 7095).dominante === 7100);
  chequear('MEDIODIA v2: lecturas fuera de 12:00-12:30 no cuentan', md.filtroDominante(cerca.map((l) => ({ ...l, at: '2026-12-22T11:' + l.at.slice(14) })), 7008).pasa === false);
  chequear('MEDIODIA v2: sin gamma propia no entra', md.filtroDominante([], 7008).pasa === false);
}
const lect = (hhmm, mvs, campo = 'capturadoEn') => ({ [campo]: `2026-09-28T${hhmm}:00.000Z`, mvs });
// El 28-sep real: 39 lecturas en 7700 y una en 7675 dan 7699,4 -> 7700.
const dia28 = [...Array.from({ length: 39 }, (_, i) => lect(`16:${String(i % 30).padStart(2, '0')}`, 7700)), lect('16:06', 7675)];
const c28 = md.centroPorMvs(dia28, '2026-09-28');
chequear('MEDIODIA: el 28-sep el centro es 7700 (promedio 7699,4)', c28.centro === 7700 && c28.n === 40 && c28.promedio === 7699.38, JSON.stringify(c28));
// Es el PROMEDIO, no la moda: 3 en 7700 y 3 en 7725 dan 7712,5 -> 7715.
const mitad = [lect('16:01', 7700), lect('16:05', 7700), lect('16:09', 7700), lect('16:13', 7725), lect('16:17', 7725), lect('16:21', 7725)];
chequear('MEDIODIA: promedia, no toma la moda', md.centroPorMvs(mitad, '2026-09-28').centro === 7715);
chequear('MEDIODIA: la ventana es [12:00, 12:30): fuera no cuenta',
         md.centroPorMvs([...mitad, lect('15:59', 9000), lect('16:30', 9000)], '2026-09-28').centro === 7715);
chequear('MEDIODIA: otro dia no cuenta', md.centroPorMvs(mitad, '2026-09-29').centro === null);
chequear('MEDIODIA: con menos de 5 lecturas no abre', md.centroPorMvs(mitad.slice(0, 4), '2026-09-28').centro === null);
chequear('MEDIODIA: sin capturadoEn usa updatedAt', md.centroPorMvs(mitad.map((l) => ({ updatedAt: l.capturadoEn, mvs: l.mvs })), '2026-09-28').centro === 7715);
chequear('MEDIODIA: la ventana de entrada es 12:30-12:45', md.enVentana(750) && md.enVentana(765) && !md.enVentana(749) && !md.enVentana(766));
const sk = md.strikesMariposa(7700, '2026-09-29');
chequear('MEDIODIA: las dos cortas en el centro y las alas a 20',
         sk.shortStrike === 7700 && sk.callShortStrike === 7700 && sk.longStrike === 7680 && sk.callLongStrike === 7720);

seccion('IRONBALLS: las alertas de Pipe (src/ironballs.js)');

// Mensajes REALES del Canal Oficial de Iron Balls (WhatsApp), copiados tal cual.
const ibm = require('../src/ironballs');
const IB_BPS = '🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Bull Put Spread*\n\n──────────\n🟢 Buy 1× Put 7640 (Oct 26, 2026) @ $6.57\n🔴 Sell 1× Put 7645 (Oct 26, 2026) @ $7.77\n\n💰 *Net Credit:* $120.00\n\n──────────\n💵 *Premium per contract:* $1.20 (credit)\n\n🏆 *Max profit:* $120.00\n\n📉 *Max loss (risk):* $380.00\n\n⚖️ *Breakeven:* $7658.70\n\n📊 *Probability of profit:* 96.47%\n\n⏳ *DTE:* 0\n\n──────────\n🔗 View on Sigma Trade:\nhttps://web.sigma.trade/share/5IG8v9E9VQ/\n\n🏷️ *Current price of SPX:* $7692.72';
const IB_ES = '🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Bear Call Spread*\n\n──────────\n🟢 Compra 1× Call 7710 (Sep 14, 2026) @ $4.70\n🔴 Venta 1× Call 7700 (Sep 14, 2026) @ $6.15\n\n💰 *Net Credit:* $145.00\n\n──────────\n💵 *Premium per contract:* $1.45 (credit)\n\n⏳ *DTE:* 4';
const IB_IC = '🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Iron Condor*\n\n──────────\n🟢 Compra 1× Put 7575 (Sep 10, 2026) @ $1.83\n🔴 Venta 1× Put 7585 (Sep 10, 2026) @ $3.02\n🔴 Venta 1× Call 7625 (Sep 10, 2026) @ $2.58\n🟢 Compra 1× Call 7635 (Sep 10, 2026) @ $1.12\n\n💰 *Net Credit:* $265.00\n\n⏳ *DTE:* 0';
const IB_CLOSED = '⚠️ CLOSED\n(Shared on Oct 26)\n\n✅ SPX October 26 7640/7645 Bull Put Spread @ 83.33%\n\nGain of $100 per position';
const a1 = ibm.parsearAlerta(IB_BPS);
chequear('IRONBALLS: Bull Put 7645/7640 del 26-oct — vende 7645, compra 7640, credito 1.20, 0DTE',
         a1.ok && a1.vertical.strategy === 'BULL_PUT_SPREAD' && a1.vertical.shortStrike === 7645 && a1.vertical.longStrike === 7640 &&
         a1.expiry === '2026-10-26' && a1.prima === 1.2 && a1.netoDolares === 120 && a1.isCredit === true && a1.dte === 0, JSON.stringify(a1));
// 10-dic: formato nuevo de Sigma con la raíz y la sesión en el paréntesis (Chat VIP, 7-dic; antes salía NO_SOPORTADA)
const aN = ibm.parsearAlerta(IB_BPS.replace(/\(Oct 26, 2026\)/g, '(Oct 26, 2026 · SPXW PM)'));
chequear('IRONBALLS: formato nuevo "(Oct 26, 2026 · SPXW PM)" se lee igual que el viejo',
         aN.ok && aN.vertical.shortStrike === 7645 && aN.vertical.longStrike === 7640 && aN.expiry === '2026-10-26' && aN.prima === 1.2, JSON.stringify(aN));
const a2 = ibm.parsearAlerta(IB_ES);
chequear('IRONBALLS: la alerta en espanol (Compra/Venta) se lee igual — Bear Call vende 7700',
         a2.ok && a2.vertical.strategy === 'BEAR_CALL_SPREAD' && a2.vertical.shortStrike === 7700 && a2.vertical.longStrike === 7710 && a2.expiry === '2026-09-14');
const a3 = ibm.parsearAlerta(IB_IC);
// 21-dic (Guillermo: "abramos las posiciones de pipe"): las de 4 patas se copian, mismos strikes, 1 contrato
chequear('IRONBALLS: el Iron Condor se copia como estructura de 4 patas', a3 && a3.ok && a3.estructura === 'IRON_CONDOR' && a3.multi && a3.multi.patas.length === 4 && !a3.vertical);
{
  const tres = ibm.parsearAlerta('🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Bull Put Spread*\n\n🟢 Buy 3× Put 7095 (Dec 17, 2026 · SPXW PM) @ $6.37\n🔴 Sell 3× Put 7110 (Dec 17, 2026 · SPXW PM) @ $9.32\n\n💰 *Net Credit:* $885.00\n\n⏳ *DTE:* 0');
  chequear('IRONBALLS: 3 contratos de Pipe → tomamos 1 (vertical de 15 pts, prima por contrato 2.95)',
    tres && tres.ok && tres.cantidadSenal === 3 && tres.vertical && tres.vertical.ancho === 15 && tres.prima === 2.95, JSON.stringify(tres && { ok: tres.ok, c: tres.cantidadSenal, prima: tres.prima, m: tres.motivo }));
  const ib = ibm.parsearAlerta('🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Iron Butterfly*\n\n🟢 Buy 1× Put 7170 (Dec 31, 2026 · SPXW PM) @ $10.00\n🔴 Sell 1× Call 7200 (Dec 31, 2026 · SPXW PM) @ $20.00\n🔴 Sell 1× Put 7200 (Dec 31, 2026 · SPXW PM) @ $20.00\n🟢 Buy 1× Call 7230 (Dec 31, 2026 · SPXW PM) @ $10.00\n\n💰 *Net Credit:* $2000.00');
  const cIb = ibm.parsearCierre('⚠️ CLOSED\n(Shared on Dec 22)\n\n✅ SPX December 31 7170/7200/7200/7230 Iron Butterfly @ 40%\nGain of $800 per position', '2026-12-22T15:00:00Z');
  chequear('IRONBALLS: el Iron Butterfly se copia y su CLOSED lo encuentra (el strike del centro repetido no cambia la clave)',
    ib && ib.ok && ib.estructura === 'IRON_BUTTERFLY' && cIb && cIb.clave === ib.clave, `${ib && ib.clave} vs ${cIb && cIb.clave}`);
}
const c1 = ibm.parsearCierre(IB_CLOSED, '2026-10-26T14:58:41Z');
chequear('IRONBALLS: el CLOSED trae vencimiento (con el año del mensaje), strikes, % y ganancia',
         c1.ok && c1.expiry === '2026-10-26' && c1.pct === 83.33 && c1.resultadoDolares === 100 && c1.gano === true, JSON.stringify(c1));
chequear('IRONBALLS: la apertura y su CLOSED tienen la MISMA clave (asi se emparejan)', a1.clave === c1.clave && a1.clave === 'BULL_PUT_SPREAD|2026-10-26|7640/7645');
{ // CLOSED real del 2-nov-2026: "Closed at 0.96 debit" + "Profit of $124 per position"
  const c2 = ibm.parsearCierre('⚠️ CLOSED\n(Shared on Nov 2)\n\n✅ SPX November 2 7635/7645 Bear Call Spread @ 56.36%\nClosed at 0.96 debit\n\nProfit of $124 per position', '2026-11-02T17:40:00Z');
  chequear('IRONBALLS: el CLOSED con "Profit of" (2-nov) trae la ganancia', c2.ok && c2.resultadoDolares === 124 && c2.gano === true && c2.clave === 'BEAR_CALL_SPREAD|2026-11-02|7635/7645', JSON.stringify(c2));
}
chequear('IRONBALLS: una perdida sale negativa',ibm.parsearCierre(IB_CLOSED.replace('✅', '❌').replace('Gain of $100', 'Loss of $380'), '2026-10-26T15:00:00Z').resultadoDolares === -380);
chequear('IRONBALLS: un CLOSED de diciembre que nombra enero es del año siguiente',
         ibm.parsearCierre(IB_CLOSED.replace('October 26', 'January 4'), '2026-12-31T15:00:00Z').expiry === '2027-01-04');
chequear('IRONBALLS: mapas, capsulas y enlaces de Zoom no son nada', ibm.parsearMensaje('MAPA INSTITUCIONAL IRON BALLS LUNES 26 DE OCTUBRE, 2026.') === null &&
         ibm.parsearMensaje('Join Zoom Meeting https://us06web.zoom.us/j/868') === null);
chequear('IRONBALLS: si el titulo contradice las patas, no se opera',
         ibm.parsearAlerta(IB_BPS.replace('Bull Put Spread', 'Bear Put Spread')).ok === false);

seccion('IRONBALLS: las entradas de Alejandro (src/ironballs_ale.js, foto OptionStrat)');
{
  const iba = require('../src/ironballs_ale');
  // Lecturas como las devolvio Claude sobre las fotos reales del 10-nov-2026 (13:11 y 13:32 NY)
  const L1 = { es_optionstrat: true, etiquetas: [{ strike: 7495, tipo: 'C', posicion: 'arriba' }, { strike: 7490, tipo: 'C', posicion: 'abajo' }],
               dia_resaltado: 10, mes_resaltado: 'Nov', net_credit: 195, net_debit: null, max_loss: 305, max_profit: 195, chance_of_profit: 63, breakeven: 'Below 7,491.95' };
  const L2 = { ...L1, etiquetas: [{ strike: 7485, tipo: 'P', posicion: 'arriba' }, { strike: 7490, tipo: 'P', posicion: 'abajo' }], net_credit: 205 };
  const f1 = iba.armarDesdeFoto(L1, '2026-11-10');
  chequear('IRONBALLS ALE: 7495C arriba / 7490C abajo = Bear Call que VENDE 7490 y compra 7495, crédito 1.95, vence hoy',
           f1.ok && f1.vertical.strategy === 'BEAR_CALL_SPREAD' && f1.vertical.shortStrike === 7490 && f1.vertical.longStrike === 7495 &&
           f1.expiry === '2026-11-10' && f1.prima === 1.95 && f1.dte === 0 && f1.vertical.direction === 'BEARISH', JSON.stringify(f1));
  const f2 = iba.armarDesdeFoto(L2, '2026-11-10');
  chequear('IRONBALLS ALE: 7485P arriba / 7490P abajo = Bull Put que VENDE 7490 y compra 7485',
           f2.ok && f2.vertical.strategy === 'BULL_PUT_SPREAD' && f2.vertical.shortStrike === 7490 && f2.vertical.longStrike === 7485 && f2.prima === 2.05, JSON.stringify(f2));
  chequear('IRONBALLS ALE: la clave lleva el prefijo ALE| (no se cruza con las de Pipe)', f1.clave === 'ALE|BEAR_CALL_SPREAD|2026-11-10|7490/7495');
  chequear('IRONBALLS ALE: un gráfico de velas no es tarjeta', iba.armarDesdeFoto({ es_optionstrat: false, etiquetas: [] }, '2026-11-10').noEsTarjeta === true);
  chequear('IRONBALLS ALE: si dice NET DEBIT pero las patas arman un crédito, no se opera',
           iba.armarDesdeFoto({ ...L1, net_credit: null, net_debit: 195 }, '2026-11-10').ok === false);
  chequear('IRONBALLS ALE: 3 etiquetas (mariposa) no se opera en la v1',
           iba.armarDesdeFoto({ ...L1, etiquetas: [...L1.etiquetas, { strike: 7500, tipo: 'C', posicion: 'arriba' }] }, '2026-11-10').ok === false);
  chequear('IRONBALLS ALE: un día resaltado de ayer no se opera', iba.armarDesdeFoto({ ...L1, dia_resaltado: 9 }, '2026-11-10').ok === false);
  { const f3 = iba.armarDesdeFoto({ es_optionstrat: true, etiquetas: [{ strike: 7350, tipo: 'C', posicion: 'arriba' }, { strike: 7345, tipo: 'C', posicion: 'abajo' }], dia_resaltado: null, mes_resaltado: null, net_credit: 240, net_debit: null, max_loss: 260, max_profit: 240, chance_of_profit: 56, breakeven: 'Below 7,347.40' }, '2026-11-17');
    chequear('IRONBALLS ALE: captura recortada sin fecha (17-nov) -> 0DTE asumido, Bear Call 7345/7350 a 2.40', f3.ok === true && f3.vencimientoAsumido === true && f3.expiry === '2026-11-17' && f3.dte === 0 && f3.estructura === 'BEAR_CALL_SPREAD' && f3.prima === 2.4); }
  // Textos REALES de Alejandro en el grupo Operaciones
  const t1 = iba.parsearTextoAle('_Fuera +40 x contrato_');
  chequear('IRONBALLS ALE: "Fuera +40 x contrato" es salida de +$40', t1?.salida?.usd === 40 && t1.salida.runners === false, JSON.stringify(t1));
  chequear('IRONBALLS ALE: "Fuera runners +90" es salida de runners', iba.parsearTextoAle('_Fuera runners +90 x contrato_')?.salida?.runners === true);
  const t3 = iba.parsearTextoAle('_*Evalue entrada bajista, sino esta segur@ no entre, controle su riesgo*_\n_Cambie sus strikes como les mencionamos siempre acorde a su operativa; su profit y stoploss lo define usted mismo, debe saberlo gestionar acorde a su cuenta_\n*Nivel de control alrededor del 7486.37 ( No debe traspasar al alza )*');
  chequear('IRONBALLS ALE: "Evalúe entrada bajista… Nivel de control 7486.37" da el nivel y la dirección (y NO es salida)',
           t3?.control?.nivel === 7486.37 && t3.control.direccion === 'BEARISH' && !t3.salida, JSON.stringify(t3));
  chequear('IRONBALLS ALE: "DEntro con 2.05" da el crédito', iba.parsearTextoAle('_DEntro con 2.05_')?.dentro?.credito === 2.05);
  const t5 = iba.parsearTextoAle('_Credito 2.50. Fuera +40 x contrato_');
  chequear('IRONBALLS ALE: "Credito 2.50. Fuera +40" trae crédito y salida', t5?.dentro?.credito === 2.5 && t5?.salida?.usd === 40, JSON.stringify(t5));
  chequear('IRONBALLS ALE: la charla no es nada', iba.parsearTextoAle('Flia como estan todos?') === null &&
           iba.parsearTextoAle('fuera de horario no opero') === null && iba.parsearTextoAle('_Rondando +60 x contrato_') === null);
}

seccion('IRONBALLS: demo propia en TastyTrade (src/ironballs_demo.js, TastyTrade falso)');
{
  let d = {};
  try {
    const out = require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'prueba_ironballs_demo.js')], { encoding: 'utf8', timeout: 30000 });
    d = JSON.parse(out.trim().split('\n').pop());
  } catch (e) { d = { error: e.message }; }
  chequear('IRONBALLS demo: NUNCA llama a /orders sin dry-run (no puede mandar una orden real)', d.soloDryRun === true, JSON.stringify(d));
  chequear('IRONBALLS demo: abre al medio - 0.05 en un crédito (2.15) con riesgo de $785', d.abrio && d.precioEntrada === 2.15 && d.riesgo === 785, JSON.stringify(d));
  chequear('IRONBALLS demo: no abre dos veces los mismos strikes', d.duplicada === 'DUPLICADA');
  chequear('IRONBALLS demo: el CLOSED la cierra al medio + 0.05 (1.05), neto de comisiones del dry-run', d.cerro && d.precioSalida === 1.05 && d.pnlBruto === 110 && d.pnlNeto === 106.56, JSON.stringify(d));
  chequear('IRONBALLS demo: un segundo CLOSED no encuentra nada', d.segundoCierre === 'SIN_DEMO');
  chequear('IRONBALLS demo: el saldo arranca en $2.000 y suma el neto', d.saldo === 2106.56, JSON.stringify(d));
  chequear('IRONBALLS demo: ntfy al abrir y al cerrar (2 avisos)', d.avisos === 2, JSON.stringify(d));
  chequear('IRONBALLS demo: un spread de 5 pts se amplía a 10 corriendo la larga (call hacia arriba, put hacia abajo)', d.ampliaCall === true && d.ampliaPut === true, JSON.stringify(d));
  chequear('IRONBALLS demo: ampliado a 10 pts el stop pasa a $300 y el riesgo sale del ancho nuevo ($785)', d.anchoStop === 300 && d.anchoRiesgo === 785, JSON.stringify(d));
  chequear('IRONBALLS demo: ampliado, no se compara la prima contra el profe pero se guarda la suya', d.anchoSinComparar === true, JSON.stringify(d));
  chequear('IRONBALLS demo: ampliado, el CLOSED del profe (con sus strikes de 5 pts) la sigue cerrando', d.anchoCierraConClaveDelProfe === true, JSON.stringify(d));
}
const fuente = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
chequear('IRONBALLS: el servidor cierra la demo con el CLOSED y la abre antes del kill-switch de Tradier',
         /ironBallsDemo\.cerrar\(\{ clave: p\.clave/.test(fuente) && fuente.indexOf('ironBallsDemo.abrir(') < fuente.indexOf("cfg.tradierAutoExecute === false || tradier.apagado) {"));

seccion('IRONBALLS: salidas de la demo de Alejandro (TP 50%, stop -$150, "Fuera" solo en positivo)');
{
  let d = {};
  try {
    const out = require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'prueba_ironballs_ale_demo.js')], { encoding: 'utf8', timeout: 30000 });
    d = JSON.parse(out.trim().split('\n').pop());
  } catch (e) { d = { error: e.message }; }
  chequear('IRONBALLS ALE: con +$55 (menos del 50% de $205) sigue abierta', d.entrada === 2.05 && d.sigueAbierta === true, JSON.stringify(d));
  chequear('IRONBALLS ALE: al llegar al 50% del crédito cierra por TP aunque Alejandro no diga nada', d.motivoTP === 'TP_50PCT' && d.estadoTP === 'cerrada', JSON.stringify(d));
  chequear('IRONBALLS ALE: con -$155 cierra por stop de $150', d.motivoStop === 'STOP_150', JSON.stringify(d));
  chequear('IRONBALLS: spread de 10 pts → stop proporcional de $300 (con -$165 sigue, con -$305 cierra)',
           d.stop10 === 300 && d.sigue10con165 === true && d.motivoStop10 === 'STOP_300', JSON.stringify(d));
  chequear('IRONBALLS ALE: "Fuera" de Alejandro con nosotros en negativo NO cierra (sigue a TP/stop/15:30)', d.fueraNegativo === 'SIGUE_ABIERTA' && d.siguioAbierta === true, JSON.stringify(d));
  chequear('IRONBALLS ALE: "Fuera" con nosotros en positivo cierra, sin importar el valor', d.fueraPositivo === 'DEMO_CERRADA' && d.netoFuera > 0, JSON.stringify(d));
  chequear('IRONBALLS ALE: el servidor pasa soloSiGana en el "Fuera" y TP 0.5 a la demo de Alejandro',
           /ironBallsAleDemo\.cerrar\(\{ ultima: true, soloSiGana: true/.test(fuente) && /IRONBALLS_ALE_TP_PCT\) \|\| 0\.5/.test(fuente));
  chequear('IRONBALLS PIPE: mismas reglas — TP 50%, stop $150 y el CLOSED solo cierra en positivo',
           /ironBallsDemo\.cerrar\(\{ clave: p\.clave, soloSiGana: true/.test(fuente) && /IRONBALLS_PIPE_TP_PCT\) \|\| 0\.5/.test(fuente) &&
           /IRONBALLS_PIPE_STOP_USD\) \|\| 150/.test(fuente) && /'CLOSED_EN_NEGATIVO'/.test(fuente));
}

seccion('El calendario de la NYSE (src/calendario_nyse.js)');

const cal = require('../src/calendario_nyse');

// El caso que origino todo. Labor Day 2026 cae lunes: dia habil y sin campana.
chequear('Labor Day 2026-09-07 NO es dia de mercado', cal.esDiaDeMercado('2026-09-07') === false);
chequear('...y dice que el motivo es el feriado, no el fin de semana',
         cal.motivoCierre('2026-09-07') === 'feriado', `dio ${cal.motivoCierre('2026-09-07')}`);
chequear('el domingo se distingue del feriado',
         cal.motivoCierre('2026-09-06') === 'fin_de_semana', `dio ${cal.motivoCierre('2026-09-06')}`);
chequear('el martes siguiente si es dia de mercado', cal.esDiaDeMercado('2026-09-08') === true);

// Lo que necesita el 1DTE: el viernes previo a Labor Day apunta al MARTES.
// Con el salto de solo-fin-de-semana apuntaba al lunes, una expiracion que no
// existe en la cadena, y findStrikesByDelta caia al fallback.
{
  const en = (iso) => cal.fechaHojaHiro(new Date(iso));
  chequear('fechaHojaHiro: sábado → viernes anterior', en('2026-11-21T20:00:00-05:00') === '2026-11-20', en('2026-11-21T20:00:00-05:00'));
  chequear('fechaHojaHiro: lunes 9:00 (antes de abrir) → viernes', en('2026-11-23T09:00:00-05:00') === '2026-11-20', en('2026-11-23T09:00:00-05:00'));
  chequear('fechaHojaHiro: lunes 9:30 → lunes', en('2026-11-23T09:30:00-05:00') === '2026-11-23', en('2026-11-23T09:30:00-05:00'));
  chequear('fechaHojaHiro: feriado (Thanksgiving 26-nov) → miércoles 25', en('2026-11-26T12:00:00-05:00') === '2026-11-25', en('2026-11-26T12:00:00-05:00'));
}
chequear('siguienteDiaDeMercado salta fin de semana Y feriado',
         cal.siguienteDiaDeMercado('2026-09-04') === '2026-09-08',
         `dio ${cal.siguienteDiaDeMercado('2026-09-04')}`);

// La trampa que ya estaba documentada y no hay que perder: el 1-ene-2028 cae
// sabado, asi que la NYSE cierra el viernes 31-dic-2027.
chequear('2027-12-31 esta en el calendario (Año Nuevo 2028 cae sabado)',
         cal.esFeriado('2027-12-31') === true);
chequear('...y 2028-01-01 no hace falta que este (es sabado)',
         cal.esDiaDeMercado('2028-01-01') === false);

// Ningun feriado observado puede caer en fin de semana: si pasa es un tipeo.
const feriadoEnFinde = [...cal.FERIADOS].filter(f => cal.esFinDeSemana(f));
chequear('ningun feriado de la tabla cae en sabado o domingo',
         feriadoEnFinde.length === 0, `caen en finde: ${feriadoEnFinde.join(', ')}`);
const mediosDuplicados = [...cal.MEDIOS_DIAS].filter(d => cal.FERIADOS.has(d));
chequear('ningun medio dia esta ademas como feriado (son cosas distintas)',
         mediosDuplicados.length === 0, `duplicados: ${mediosDuplicados.join(', ')}`);

// El borde exacto de la campana. Caza el dia que alguien cambie un < por un <=.
const enET = (fecha, hhmm) => {
  // Construye un instante que en Nueva York sea exactamente esa hora.
  const [h, m] = hhmm.split(':').map(Number);
  for (let offset = 0; offset <= 26; offset++) {
    const d = new Date(`${fecha}T${String(offset).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
    if (cal.fechaET(d) === fecha && cal.minutosET(d) === h * 60 + m) return d;
  }
  throw new Error(`no se pudo construir ${fecha} ${hhmm} ET`);
};
chequear('9:29 ET todavia no es horario de mercado', cal.enHorarioDeMercado(enET('2026-09-08', '9:29')) === false);
chequear('9:30 ET ya lo es',                          cal.enHorarioDeMercado(enET('2026-09-08', '9:30')) === true);
chequear('15:59 ET sigue siendolo',                   cal.enHorarioDeMercado(enET('2026-09-08', '15:59')) === true);
chequear('16:00 ET ya no',                            cal.enHorarioDeMercado(enET('2026-09-08', '16:00')) === false);
chequear('a las 12:00 de Labor Day no hay mercado',   cal.enHorarioDeMercado(enET('2026-09-07', '12:00')) === false);

// Medio dia: la campana suena a la 1pm, no a las 4. Es un dia ABIERTO.
chequear('2026-11-27 es medio dia y si es dia de mercado',
         cal.esMedioDia('2026-11-27') === true && cal.esDiaDeMercado('2026-11-27') === true);
chequear('en medio dia a las 12:00 hay mercado',  cal.enHorarioDeMercado(enET('2026-11-27', '12:00')) === true);
chequear('en medio dia a las 13:00 ya cerro',     cal.enHorarioDeMercado(enET('2026-11-27', '13:00')) === false);
chequear('en un dia normal a las 13:00 no cerro', cal.enHorarioDeMercado(enET('2026-09-08', '13:00')) === true);

// La ventana propia del gamma_daemon (9:00-16:05 ET) tampoco corre un feriado.
chequear('la ventana del daemon no abre en Labor Day',
         cal.enVentanaET(9 * 60, 16 * 60 + 5, { ahora: enET('2026-09-07', '10:00') }) === false);
chequear('la ventana del daemon abre a las 9:00 de un dia normal',
         cal.enVentanaET(9 * 60, 16 * 60 + 5, { ahora: enET('2026-09-08', '9:00') }) === true);
chequear('la ventana del daemon se recorta sola en medio dia',
         cal.enVentanaET(9 * 60, 16 * 60 + 5, { ahora: enET('2026-11-27', '14:00') }) === false);

// El calendario tiene fecha de caducidad y tiene que fallar RUIDOSAMENTE cuando
// se le acabe, no degradarse a "todos los dias son habiles". Esta prueba se
// pone roja el dia que haya que extender el JSON, que es exactamente el aviso
// que hace falta — no un console.warn que nadie lee.
chequear(`el calendario NYSE todavia cubre hoy (llega a ${cal.HASTA})`,
         cal.fechaET() <= cal.HASTA,
         'hay que extender src/calendario_nyse.json con el año siguiente');

// Nadie puede volver a escribir su propia lista. El gemelo de PowerShell tiene
// que LEER el JSON, no copiarlo: si aparece una fecha suelta ahi dentro, es que
// alguien empezo a duplicar el calendario otra vez.
{
  const fs = require('fs'), path = require('path');
  const ps = fs.readFileSync(path.join(__dirname, 'calendario_nyse.ps1'), 'utf8');
  const fechasSueltas = (ps.match(/"\d{4}-\d{2}-\d{2}"/g) || []);
  chequear('scripts/calendario_nyse.ps1 no tiene fechas escritas a mano',
           fechasSueltas.length === 0, `encontradas: ${fechasSueltas.join(', ')}`);
  chequear('scripts/calendario_nyse.ps1 lee el mismo JSON que Node',
           ps.includes('calendario_nyse.json'));
}

// ── 2b. Ejecutor del direccional en TastyTrade (2026-11-09) ─────────────────
//
// El direccional deja de mandar ordenes al sandbox de Tradier: valida con el dry-run de TastyTrade y llena cruzando
// el spread con la marca del libro propio. Lo que NO puede romperse: (1) que nunca salga una orden de verdad, (2) que
// el P&L sea el mismo numero que ya mide el libro (serie historica comparable), (3) que con el interruptor en
// 'tradier' nada cambie, y (4) que la conciliacion de Tradier no "cierre" un trade demo por no verlo en el broker.
seccion('Ejecutor del direccional en TastyTrade (src/ejecutor_tasty.js)');
{
  const ejT = require('../src/ejecutor_tasty');
  const { calcularHuella } = require('../src/algo_version');

  chequear('simbolo Tradier -> TastyTrade (raiz padeada a 6)',
    ejT.aSimboloTasty('SPXW261109P07545000') === 'SPXW  261109P07545000');
  chequear('simbolo invalido -> null', ejT.aSimboloTasty('basura') === null);
  chequear('modo desconocido cae al demo de TastyTrade (Tradier apagado, 13-dic)', ejT.modoValido('loquesea') === 'tasty_demo' && ejT.modoValido(undefined) === 'tasty_demo');

  const legsBP = { shortSym: 'SPXW261109P07545000', longSym: 'SPXW261109P07535000' };
  const abreCred = ejT.cuerpoOrden({ legs: legsBP, contratos: 1, credito: true }, 1.55, true);
  chequear('abrir un credito cobra (Credit)', abreCred['price-effect'] === 'Credit' && abreCred.price === '1.55');
  chequear('abrir: vende la corta y compra la larga',
    abreCred.legs[0].action === 'Sell to Open' && abreCred.legs[1].action === 'Buy to Open'
    && abreCred.legs[0].symbol === 'SPXW  261109P07545000');
  {
    const sy = (t, k) => `SPXW261211${t}0${k}000`;
    const ic = ejT.cuerpoOrden({ legs: { putShortSym: sy('P', 7000), putLongSym: sy('P', 6985), callShortSym: sy('C', 7000), callLongSym: sy('C', 7015) },
      contratos: 1, credito: true }, 9.8, true);
    chequear('ejecutor demo: una mariposa/condor arma 4 patas, 2 vendidas y 2 compradas, a crédito',
      ic.legs.length === 4 && ic.legs.filter((l) => l.action === 'Sell to Open').length === 2 && ic['price-effect'] === 'Credit');
    const dc = ejT.cuerpoOrden({ legs: { outerHighSym: sy('P', 7010), innerHighSym: sy('P', 7000), innerLowSym: sy('P', 6990), outerLowSym: sy('P', 6980) },
      contratos: 1, credito: false }, 2.1, true);
    chequear('ejecutor demo: el condor de débito abre pagando (Debit) con las internas vendidas',
      dc['price-effect'] === 'Debit' && dc.legs.filter((l) => l.action === 'Sell to Open').map((l) => l.symbol.replace(/ /g, '')).join() === [sy('P', 7000), sy('P', 6990)].join());
  }
  {
    // estimado del vertical del clic maestro en la línea de TP / stop (10-dic): anclado a lo de ahora y topado al ancho
    const ev = require('../src/estimar_vertical'), ahora = new Date('2026-12-11T17:00:00Z');
    const t = { estructura: 'Bear Put Spread', strikes: '7060/7070', primaPts: 7.5, credito: false, contratos: 1, pnl: 3.12, spxAhora: 7065, ivAhora: 0.16, vence: '2026-12-11', estado: 'filled' };
    chequear('estimado del vertical: en el precio de ahora da el P&L de ahora', ev.pnlEnNivel(t, 7065, ahora) === 3.12);
    const lejos = ev.pnlEnNivel(t, 6900, ahora), contra = ev.pnlEnNivel(t, 7200, ahora);
    chequear('estimado del vertical: un Bear Put gana si baja y nunca pasa del ancho', lejos > 0 && lejos <= 250 - 6.88 + 0.01 && contra < 0 && contra >= -750 - 6.88 - 0.01,
      `dio ${lejos} / ${contra}`);
    chequear('estimado del vertical: un iron butterfly no se estima', ev.pnlEnNivel({ ...t, estructura: 'Iron Butterfly' }, 7065, ahora) === null);
  }
  const cierraCred = ejT.cuerpoOrden({ legs: legsBP, contratos: 1, credito: true }, 2.30, false);
  chequear('cerrar un credito paga (Debit)', cierraCred['price-effect'] === 'Debit');
  chequear('cerrar: recompra la corta y vende la larga',
    cierraCred.legs[0].action === 'Buy to Close' && cierraCred.legs[1].action === 'Sell to Close');
  chequear('abrir un debito paga (Debit)',
    ejT.cuerpoOrden({ legs: legsBP, contratos: 1, credito: false }, 4.2, true)['price-effect'] === 'Debit');

  // Cliente falso de TastyTrade: registra cada ruta pedida. El ejecutor solo puede tocar /orders/dry-run.
  const fakeTT = (respuesta) => {
    const rutas = [];
    return { rutas, accountNumber: 'CTA', _req: async (ruta) => { rutas.push(ruta); return respuesta(ruta); } };
  };
  const marca = (neto, confiable = true) => async (legs, lado) =>
    ({ lado, confiable, neto, netoAlMedio: neto, costoCruce: 0.08, fuente: 'tasty', at: '2026-11-09T18:49:44.850Z',
       motivo: confiable ? undefined : 'pata vieja' });
  const okFees = () => ({ data: { 'fee-calculation': { 'total-fees': '2.28' }, warnings: [] } });
  const silencioso = { warn: () => {} };

  pruebasAsync.push((async () => {
    const tt1 = fakeTT(okFees);
    let a = await ejT.crearEjecutorTasty({ tt: tt1, marcar: marca(1.55) }).abrirDemo({ legs: legsBP, contratos: 1, credito: true });
    chequear('demo abre un credito al precio cruzando de la marca', a.ok && a.precio === 1.55, JSON.stringify(a).slice(0, 120));
    chequear('demo toma las comisiones reales del dry-run', a.fees === 2.28, `dio ${a.fees}`);
    chequear('demo SOLO usa /orders/dry-run (nunca manda una orden)',
      tt1.rutas.length === 1 && /\/orders\/dry-run$/.test(tt1.rutas[0]), tt1.rutas.join(','));

    a = await ejT.crearEjecutorTasty({ tt: fakeTT(okFees), marcar: marca(1.55, false) })
      .abrirDemo({ legs: legsBP, credito: true });
    chequear('sin marca confiable NO abre', !a.ok && a.etapa === 'marca');
    a = await ejT.crearEjecutorTasty({ tt: fakeTT(okFees), marcar: marca(-0.40) })
      .abrirDemo({ legs: legsBP, credito: true });
    chequear('un credito que pagaria al abrir NO abre (cadena rota)', !a.ok && a.etapa === 'marca');

    const rechazo = () => { throw new Error('TT API 422 /accounts/CTA/orders/dry-run: {"error":{"message":"Insufficient buying power"}}'); };
    a = await ejT.crearEjecutorTasty({ tt: fakeTT(rechazo), marcar: marca(1.55) }).abrirDemo({ legs: legsBP, credito: true });
    chequear('dry-run rechazado -> NO abre (decision de Guillermo)', !a.ok && a.etapa === 'dry-run');
    chequear('el motivo del rechazo llega legible', /Insufficient buying power/.test(a.motivo || ''), a.motivo);
    const caido = () => { throw new Error('TT API 503 /accounts/CTA/orders/dry-run: '); };
    a = await ejT.crearEjecutorTasty({ tt: fakeTT(caido), marcar: marca(1.55) }).abrirDemo({ legs: legsBP, credito: true });
    chequear('TastyTrade caido -> tampoco abre', !a.ok && a.dryRun?.tipo === 'red');

    // Cierre: un dry-run fallido NUNCA deja el trade colgado
    let c = await ejT.crearEjecutorTasty({ tt: fakeTT(rechazo), marcar: marca(-2.30), log: silencioso })
      .cerrarDemo({ legs: legsBP, contratos: 1, credito: true, feesApertura: 2.28 });
    chequear('dry-run de cierre fallido: cierra igual', c.ok === true && c.precio === 2.30);
    chequear('...con la comision de la apertura como estimado', c.fees === 2.28 && c.feesEstimadas === true);
    c = await ejT.crearEjecutorTasty({ tt: fakeTT(okFees), marcar: async () => ({ confiable: false, motivo: 'sin cotizacion' }) })
      .cerrarDemo({ legs: legsBP, credito: true });
    chequear('sin ningun precio de salida no cierra (reintenta)', c.ok === false);

    // El caso real del 9-nov (tex-1794250185147): Bull Put 7545/7535, libro 1.55 -> -2.30 = -$75 en la cadena real.
    const exReal = { broker: 'tasty_demo', status: 'filled', contracts: 1, isCredit: true,
      feesApertura: 2.28, paperEntry: { confiable: true, neto: 1.55, costoCruce: 0.08 },
      strikes: { shortStrike: 7545, longStrike: 7535 }, timestamp: '2026-11-09T18:49:42Z' };
    c = await ejT.crearEjecutorTasty({ tt: fakeTT(okFees), marcar: marca(-2.30) })
      .cerrarDemo({ legs: legsBP, contratos: 1, credito: true, feesApertura: 2.28 });
    Object.assign(exReal, ejT.asentarCierreDemo(exReal, c, '2026-11-09T19:18:47Z'));
    chequear('cierre demo: P&L bruto identico al del libro (-$75)', exReal.paperPnl.bruto === -75, `dio ${exReal.paperPnl.bruto}`);
    chequear('cierre demo: neto con comisiones REALES (2.28 + 2.28)', exReal.paperPnl.neto === -79.56, `dio ${exReal.paperPnl.neto}`);
    chequear('cierre demo: queda cerrado en el acto', exReal.status === 'closed' && exReal.pnlSource === 'tasty_demo');
    const ro = resultadoOficial(exReal);
    chequear('el P&L oficial lo cuenta como cadena real y comparable',
      ro.fuente === 'cadena_real' && ro.comparable && ro.pnl === -75, JSON.stringify(ro));

    const exDeb = { broker: 'tasty_demo', contracts: 1, isCredit: false, feesApertura: 2.28,
      paperEntry: { confiable: true, neto: -4.20, costoCruce: 0.1 } };
    Object.assign(exDeb, ejT.asentarCierreDemo(exDeb, { marca: { confiable: true, neto: 5.45, costoCruce: 0.1 }, fees: 2.28 }));
    chequear('debito: -4.20 -> +5.45 = +$125', exDeb.paperPnl.bruto === 125, `dio ${exDeb.paperPnl.bruto}`);

    // Cuenta demo: $10.000 + netos de los trades de la demo; los de Tradier no cuentan
    const cta = ejT.cuentaDemoTendencia([
      exReal,
      { ...exDeb, closedAt: '2026-11-10T15:00:00Z' },
      { status: 'closed', pnl: 999, paperPnl: { bruto: 999, confiable: true } },                // Tradier
      { broker: 'tasty_demo', status: 'filled', isCredit: true, contracts: 1,
        strikes: { shortStrike: 7600, longStrike: 7590 }, paperEntry: { neto: 1.90 } },        // abierta
    ], { capital: 10000, pnlDe: (e) => resultadoOficial(e).pnl });
    chequear('cuenta demo: saldo = 10000 - 79.56 + 120.44', cta.saldo === 10040.88, `dio ${cta.saldo}`);
    chequear('cuenta demo: ignora los trades de Tradier', cta.cerrados === 2, `dio ${cta.cerrados}`);
    chequear('cuenta demo: reserva el riesgo de la abierta (10 - 1.90)', cta.reservado === 810, `dio ${cta.reservado}`);
    // Fase 2 (2026-11-16): P&L del día, meta de $200 y desglose por estrategia del libro Robot SPX
    const mk = (fam, neto, closedAt) => ({ broker: 'tasty_demo', status: 'closed', strategyFamily: fam, closedAt,
      feesApertura: 1, feesCierre: 1, _bruto: neto + 2 });
    const libro = (lista, extra = {}) => ejT.cuentaDemoTendencia(lista, { capital: 10000, pnlDe: (e) => e._bruto, hoy: '2026-11-17', metaDia: 200, ...extra });
    const l1 = libro([mk('TENDENCIA', 150, '2026-11-17T15:00:00Z'), mk('MEDIODIA', 60, '2026-11-17T17:00:00Z'), mk('TENDENCIA', 500, '2026-11-16T15:00:00Z')]);
    chequear('libro robot: P&L de hoy solo cuenta lo cerrado hoy (150 + 60)', l1.pnlHoy === 210 && l1.cerradosHoy === 2, `dio ${l1.pnlHoy} / ${l1.cerradosHoy}`);
    chequear('libro robot: con $210 cerrados la meta de $200 queda alcanzada', l1.metaAlcanzada === true);
    const l2 = libro([mk('TENDENCIA', 199.99, '2026-11-17T15:00:00Z'), mk('TENDENCIA', 900, '2026-11-16T20:59:00Z')]);
    chequear('libro robot: $199.99 hoy no alcanza la meta (lo de ayer no cuenta)', l2.metaAlcanzada === false && l2.pnlHoy === 199.99, `dio ${l2.pnlHoy}`);
    const l3 = libro([mk('TENDENCIA', 300, '2026-11-18T03:30:00Z')]);
    chequear('libro robot: el día se corta en hora de Nueva York (22:30 ET del 17 cuenta para el 17)', l3.pnlHoy === 300, `dio ${l3.pnlHoy}`);
    const l4 = libro([mk('TENDENCIA', 250, '2026-11-17T15:00:00Z'),
      { broker: 'tasty_demo', status: 'filled', strategyFamily: 'IRON_CONDOR', isCredit: true, contracts: 1, strikes: { shortStrike: 7600, longStrike: 7595 }, paperEntry: { neto: 1.5 } }]);
    chequear('libro robot: lo abierto no suma a la meta, solo lo cerrado', l4.pnlHoy === 250 && l4.abiertos === 1);
    const pe = Object.fromEntries(l1.porEstrategia.map((x) => [x.estrategia, x]));
    chequear('libro robot: desglose por estrategia', pe.TENDENCIA.cerrados === 2 && pe.TENDENCIA.neto === 650 && pe.TENDENCIA.netoHoy === 150 && pe.MEDIODIA.neto === 60,
      JSON.stringify(l1.porEstrategia));
    chequear('libro robot: sin meta configurada nunca frena', libro([mk('TENDENCIA', 5000, '2026-11-17T15:00:00Z')], { metaDia: null }).metaAlcanzada === false);
  })().catch(e => chequear('pruebas del ejecutor sin excepciones', false, e.stack)));

  // Huella: con el interruptor en 'tradier' la version vigente no cambia
  const cfgProd = { entryMode: 'pullback', minScore: 80, minScoreTrasPerdida: 90,
    weights: { fase_weinstein: 45, regimen_institucional: 10, patrones_estructurales: 20, ema_10_20_alineadas: 10,
               volumen_rompimiento: 0, macd_cruce_pendiente: 15, confirmacion_algoritmica: 0 },
    trading: { targetDelta: 0.3, tpPct: 30, slMult: 1.5, debit: { tpPct: 30, slPct: 50 } } };
  const hBase = calcularHuella(cfgProd, 'TENDENCIA');
  chequear('huella vigente intacta (f85c9f8e)', hBase === 'f85c9f8e', `dio ${hBase}`);
  chequear('interruptor en tradier no mueve la huella',
    calcularHuella({ ...cfgProd, trading: { ...cfgProd.trading, ejecutorTendencia: 'tradier' } }, 'TENDENCIA') === hBase);
  chequear('la demo de TastyTrade nace con huella propia',
    calcularHuella({ ...cfgProd, trading: { ...cfgProd.trading, ejecutorTendencia: 'tasty_demo' } }, 'TENDENCIA') !== hBase);

  // Fase 2: el freno del libro (meta y poder de compra) se mira ANTES de abrir en la demo; los clics van sobre $10.000
  {
    const fsF = require('fs'), pathF = require('path');
    const srv = fsF.readFileSync(pathF.join(__dirname, '..', 'server.js'), 'utf8');
    const iFreno = srv.indexOf("frenoLibro = { etapa: 'meta_dia'"), iAbrir = srv.indexOf('await ejecutorTasty.abrirDemo({ legs: legsDemo');
    chequear('direccional demo: la meta del día se revisa antes de abrir', iFreno > 0 && iAbrir > iFreno);
    chequear('direccional demo: el poder de compra del libro se revisa antes de abrir', srv.indexOf("etapa: 'sin_bp'") > 0 && srv.indexOf("etapa: 'sin_bp'") < iAbrir);
    const clic = fsF.readFileSync(pathF.join(__dirname, '..', 'src', 'clic_real.js'), 'utf8');
    chequear('entradas manuales: capital de $10.000 aunque Railway conserve el de $2.000', /Math\.max\(10000, Number\(process\.env\.CLIC_DEMO_CAPITAL \|\| 10000\)\)/.test(clic));
    chequear('entradas manuales: el preview avisa la meta del día (no frena)', (clic.match(/metaDia: metaDia\(\)/g) || []).length === 3);
  }

  // Estaticas sobre el codigo: las puertas por donde un trade demo podia terminar en Tradier
  const fsE = require('fs'), pathE = require('path');
  // Se normalizan los saltos de linea: en Windows git puede dejar el archivo en CRLF al cambiar de rama, y las
  // busquedas de varias lineas fallarian sin que el codigo haya cambiado (paso en el primer push, 2026-11-09).
  const srcS = fsE.readFileSync(pathE.join(__dirname, '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  const srcE = fsE.readFileSync(pathE.join(__dirname, '..', 'src', 'ejecutor_tasty.js'), 'utf8').replace(/\r\n/g, '\n');
  chequear('el ejecutor no tiene ninguna ruta de orden real', !/\/orders(?!\/dry-run)[`'"/]/.test(srcE));
  chequear('la conciliacion de Tradier excluye los trades demo',
    srcS.includes("executions.filter(e => (e.status === 'submitted' || e.status === 'filled') && !esDemoTasty(e))"));
  chequear('la apertura demo no le pregunta a Tradier por la posicion',
    srcS.includes("const tradierDiceAbierto = viaTasty ? false : await tradier.hasOpenPosition('SPXW');"));
  const iDemo = srcS.indexOf('const rc = await ejecutorTasty.cerrarDemo({ legs: ex.legs, contratos: ex.contracts,\n            credito: esCredito');
  chequear('el monitor cierra la demo antes de llegar a Tradier',
    iDemo > 0 && iDemo < srcS.indexOf('const closeResultDir = await tradier.closeSpreadOrder('));
  chequear('cada trade nuevo sella el gamma de entrada', srcS.includes('entryGamma: {'));
}

// ── 2c. Archivo permanente (2026-11-09) ─────────────────────────────────────
// Las lecturas de gamma/muros y el log de decisiones se recortaban solos (10.000 / 5.000 entradas). El archivo
// guarda una copia por dia que nunca se recorta. Lo que no puede romperse: que un dia cerrado se comprima sin
// perder lineas, que se lea igual comprimido o no, y que una ruta maliciosa no escape de la carpeta.
seccion('Archivo permanente (src/archivo.js)');
{
  const osA = require('os'), fsA = require('fs'), pathA = require('path');
  const dirA = fsA.mkdtempSync(pathA.join(osA.tmpdir(), 'archivo-prueba-'));
  const { crearArchivo } = require('../src/archivo');
  const a = crearArchivo({ dataDir: dirA, log: { warn: () => {} } });
  a.archivar('gamma', { n: 1 }, new Date('2026-11-09T15:00:00Z'));
  a.archivar('gamma', { n: 2 }, new Date('2026-11-09T20:59:00Z'));
  a.archivar('gamma', { n: 3 }, new Date('2026-11-10T03:00:00Z'));   // 22:00 ET del 9-nov: sigue siendo el 9
  a.archivar('gamma', { n: 4 }, new Date('2026-11-10T15:00:00Z'));   // dia nuevo: el 9 se comprime
  const inv = a.listar().gamma || [];
  chequear('el dia cerrado queda comprimido', inv.some(f => f.fecha === '2026-11-09' && f.comprimido));
  chequear('el dia en curso queda sin comprimir', inv.some(f => f.fecha === '2026-11-10' && !f.comprimido));
  const dia9 = (a.leerDia('gamma', '2026-11-09') || '').trim().split('\n');
  chequear('comprimir no pierde lineas (y la fecha es la de Nueva York)', dia9.length === 3, `dio ${dia9.length}`);
  chequear('se lee el dia en curso', (a.leerDia('gamma', '2026-11-10') || '').includes('"n":4'));
  chequear('un tipo con ruta maliciosa no se archiva', a.archivar('../fuera', { x: 1 }) === false);
  chequear('una fecha maliciosa no se lee', a.leerDia('gamma', '../../server') === null);
  const srcA = fsA.readFileSync(pathA.join(__dirname, '..', 'server.js'), 'utf8');
  chequear('las lecturas de gamma se archivan', srcA.includes("archivo.archivar('gamma', entry)"));
  chequear('el log de decisiones se archiva', srcA.includes("archivo.archivar('estrategia', fila)"));
}

// ── 2d. Direccional v2: freno del premercado + DIR-5 + salida TP75/SL75 (2026-11-09) ──
seccion('Direccional v2 (src/filtros_v2.js)');
{
  const f = require('../src/filtros_v2');
  const { calcularHuella } = require('../src/algo_version');
  const prem = { fecha: '2026-11-10', probabilidades: { alcista: 27, neutral: 29, bajista: 44 } };
  chequear('frena un alcista cuando el favorito es bajista', f.evaluarFrenoPremercado('BULLISH', prem).bloquea === true);
  chequear('deja pasar un bajista a favor del favorito', f.evaluarFrenoPremercado('BEARISH', prem).bloquea === false);
  chequear('favorito neutral no frena a nadie',
    !f.evaluarFrenoPremercado('BULLISH', { probabilidades: { alcista: 32, neutral: 35, bajista: 33 } }).bloquea);
  chequear('un empate en el favorito no frena',
    !f.evaluarFrenoPremercado('BULLISH', { probabilidades: { alcista: 30, neutral: 25, bajista: 30 } }).bloquea);
  const s30 = f.evaluarFrenoPremercado('BULLISH', { probabilidades: { alcista: 30, neutral: 40, bajista: 30 } });
  chequear('el 30% o menos se anota pero NO frena (decision de Guillermo)', s30.bajo30 === true && s30.bloquea === false);
  chequear('sin premercado cargado deja pasar', f.evaluarFrenoPremercado('BULLISH', null).bloquea === false);
  const sal = f.parametrosSalidaV2(f.configV2({}));
  chequear('salida v2: TP 75% y SL 1.75x en credito', sal.tpPct === 75 && sal.slMult === 1.75);
  chequear('salida v2: TP 75% / SL 75% en debito', sal.debitTpPct === 75 && sal.debitSlPct === 75);
  chequear('v2 nace apagado', f.configV2({}).activo === false && f.configV2({ trading: { direccionalV2: { activo: 'si' } } }).activo === false);
  const veto = { vetaria: true, nota: 'TP del otro lado del Put Wall' };
  let d = f.decidirV2({ v2: f.configV2({}), direction: 'BEARISH', prem, vetoDir5: veto });
  chequear('apagado: DIR-5 queda en sombra, no bloquea', d.bloquea === false && d.bloquearia === true);
  d = f.decidirV2({ v2: f.configV2({ trading: { direccionalV2: { activo: true } } }), direction: 'BEARISH', prem, vetoDir5: veto });
  chequear('encendido: DIR-5 bloquea al bajista', d.bloquea === true && d.motivos.some(m => /DIR-5/.test(m)));
  d = f.decidirV2({ v2: f.configV2({ trading: { direccionalV2: { activo: true } } }), direction: 'BULLISH', prem, vetoDir5: veto });
  chequear('DIR-5 nunca aplica a un alcista', d.dir5.vetaria === false);
  const base = { entryMode: 'pullback', minScore: 80, minScoreTrasPerdida: 90,
    weights: { fase_weinstein: 45, regimen_institucional: 10, patrones_estructurales: 20, ema_10_20_alineadas: 10,
               volumen_rompimiento: 0, macd_cruce_pendiente: 15, confirmacion_algoritmica: 0 },
    trading: { targetDelta: 0.3, tpPct: 30, slMult: 1.5, debit: { tpPct: 30, slPct: 50 } } };
  const h = (t) => calcularHuella({ ...base, trading: { ...base.trading, ...t } }, 'TENDENCIA');
  chequear('v2 apagado no mueve la huella', h({ direccionalV2: { activo: false } }) === 'f85c9f8e');
  chequear('v2 encendido nace con huella propia', h({ direccionalV2: { activo: true } }) !== 'f85c9f8e');
  const srcV = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  chequear('DIR-5 v2 mide contra el TP de referencia, no contra el TP nuevo', srcV.includes('tpPctDebito: v2cfg.dir5TpReferenciaPct'));
  chequear('el bloqueo v2 va antes de abrir', srcV.indexOf('signal.v2?.bloquea') > 0
    && srcV.indexOf('signal.v2?.bloquea') < srcV.indexOf("const tradierDiceAbierto = viaTasty ? false : await tradier.hasOpenPosition('SPXW');"));
  chequear('cada trade guarda lo que dijo cada filtro', srcV.includes('filtrosV2:     signal.v2 ?? null'));
}

// ── 3. Humo: que TODOS los endpoints respondan ──────────────────────────────
//
// Excluidos a proposito, con su razon. Un GET no deberia tener efectos, pero
// este si los tiene y la prueba no puede spamear notificaciones cada vez.
const EXCLUIDOS = {
  '/api/test-extrinsic': 'dispara checkExtrinsicAndNotify(): manda una notificacion real',
};

// Roturas YA CONOCIDAS, con fecha y diagnostico. No hacen fallar la corrida —el
// trabajo de esta bateria es cazar lo NUEVO— pero se imprimen fuerte en cada
// pasada para que sean deuda visible y no un test silenciado.
//
// Si una entrada lleva semanas aca, el problema ya no es el endpoint: es que
// nadie decidio que hacer con el.
const CONOCIDOS = {
  // Vacio a proposito. La unica entrada que hubo —/api/margin-raw— duro un dia:
  // la bateria la encontro el 2026-08-22 y el endpoint se borro el mismo dia por
  // ser codigo muerto. Que esta lista este vacia es el estado correcto; si algo
  // entra aca, tiene que salir pronto o deja de ser deuda y pasa a ser costumbre.
  '/api/bp-dashboard-tradier': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
  '/api/curve-tradier': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
  '/api/optionstrat-tradier': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
  '/api/positions-tradier': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
  '/api/tradier/orders-raw': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
  '/api/transactions-tradier': "Tradier sandbox responde 401 'Unauthorized Account: VA6540433' en todos los /accounts/* desde el 1-dic-2026 (el token sigue valido para /user/profile y /markets). Es acceso a la cuenta en Tradier, no codigo: sale cuando Guillermo restablezca la cuenta/token.",
};

const conocidosVistos = [];

async function humo(base = BASE) {
  seccion(`Humo: todos los GET contra ${base}`);
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const rutas = [...new Set(
    [...src.matchAll(/app\.get\('(\/api\/[^']+)'/g)].map(m => m[1]),
  )].filter(r => !r.includes(':')).sort();

  console.log(`  ${rutas.length} rutas sin parametros` +
              `  (${Object.keys(EXCLUIDOS).length} excluida por efectos secundarios)`);

  for (const ruta of rutas) {
    if (EXCLUIDOS[ruta]) { console.log(`  SALTA  ${ruta} — ${EXCLUIDOS[ruta]}`); continue; }
    let estado = null, err = null;
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 45000);
      const res = await fetch(base + ruta, { signal: ctrl.signal });
      clearTimeout(to);
      estado = res.status;
    } catch (e) { err = e.message; }
    // Un 4xx puede ser legitimo (falta un parametro de query, no hay datos aun).
    // Un 5xx NUNCA lo es: significa que el endpoint se cayo solo.
    const bien = estado !== null && estado < 500;
    if (!bien && CONOCIDOS[ruta]) {
      conocidosVistos.push(ruta);
      console.log(`  DEUDA  ${ruta} -> ${err || 'HTTP ' + estado}`);
      console.log(`         ${CONOCIDOS[ruta]}`);
      continue;
    }
    chequear(`GET ${ruta}`, bien, err ? `sin respuesta: ${err}` : `HTTP ${estado}`);
    if (bien && estado >= 400) console.log(`  aviso  ${ruta} -> HTTP ${estado} (no es 5xx, se acepta)`);
    // Una rotura conocida que se arreglo sola deja de ser conocida: hay que
    // sacarla de la lista o tapara una regresion futura.
    if (bien && CONOCIDOS[ruta]) {
      console.log(`  OJO    ${ruta} ya responde bien: sacalo de CONOCIDOS en scripts/pruebas.js`);
    }
  }

  // El calendario no se rompe con un 500: se rompe callado. Si /api/transactions
  // vuelve a recortar `strategies`, las casillas siguen mostrando P&L y el
  // detalle del dia sale "Sin trades este dia" para todos los meses viejos. Solo
  // se ve contando. (2026-09-05: 304 round-trips, 200 devueltos, 56 dias mudos.)
  try {
    const res = await fetch(base + '/api/transactions');
    const j   = await res.json();
    const m   = j.metrics || {};
    chequear('/api/transactions devuelve TODOS los round-trips, sin recortar',
      m.totalStrategies > 0 && (m.strategies || []).length === m.totalStrategies,
      `dice tener ${m.totalStrategies} y devuelve ${(m.strategies || []).length}`);

    // El sintoma exacto que reporto el usuario: la casilla muestra un numero y al
    // hacer click sale "Sin trades este dia". Pasa cuando un dia tiene P&L en
    // `stratByDay` pero ninguna fila en `strategies`, que es de donde el
    // frontend saca el detalle. Las dos cosas salen del mismo calculo: si se
    // separan, es que algo recorto una y no la otra.
    const conDetalle = new Set((m.strategies || []).map(x => x.closeDate).filter(Boolean));
    const mudos = Object.keys(m.stratByDay || {}).filter(d => !conDetalle.has(d));
    chequear('ningun dia del calendario se queda sin su detalle',
      mudos.length === 0,
      `${mudos.length} dias con P&L y sin trades: ${mudos.slice(0, 5).join(', ')}${mudos.length > 5 ? '...' : ''}`);

    // La curva arrancaba de un 10644 escrito a mano cuando lo depositado eran
    // $10.676,03: $32,03 de desfase en el punto de partida y en el pico contra
    // el que se mide el drawdown. Un numero de capital a mano se queda viejo al
    // primer deposito nuevo, asi que se compara contra el ledger.
    const cur = await (await fetch(base + '/api/curve')).json();
    const primerDia = (cur.curve?.labels || [])[0] || '';
    const aporteHasta = (j.items || [])
      .filter(t => t['transaction-type'] === 'Money Movement' &&
                   /Deposit|Withdrawal/i.test(t['transaction-sub-type'] || '') &&
                   (t['transaction-date'] || '').slice(0, 10) <= primerDia)
      .reduce((a, t) => a + parseFloat(t['net-value'] || t.value || 0) *
              ((t['net-value-effect'] || t['value-effect']) === 'Credit' ? 1 : -1), 0);
    chequear('la curva arranca del capital realmente depositado',
      aporteHasta > 0 && Math.abs((cur.curve?.initial || 0) - aporteHasta) < 0.02,
      `la curva dice ${cur.curve?.initial} y el ledger ${aporteHasta.toFixed(2)}`);

    // /report no empieza por /api/, asi que el barrido de rutas de arriba no lo
    // toca — y es el PDF que el usuario manda para afuera. Tenia el capital
    // escrito a mano; que responda es lo minimo.
    const rep = await fetch(base + '/report');
    chequear('GET /report responde', rep.status < 500, `HTTP ${rep.status}`);
  } catch (e) {
    chequear('/api/transactions se puede leer para revisar el calendario', false, e.message);
  }
}

async function conServidorLocal(fn) {
  const { spawn } = require('child_process');
  // Puerto libre pedido al sistema, no uno fijo. Con 3999 fijo el hook fallo una
  // vez por colision con una corrida anterior que todavia soltaba el puerto, y
  // un guardian que falla al azar es peor que ninguno: enseña a saltarselo con
  // SKIP_PRUEBAS y deja de guardar nada.
  const puerto = await new Promise((resolve, reject) => {
    const srv = require('net').createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
  console.log(`\n  levantando servidor local en MODO_PRUEBAS (puerto ${puerto})...`);
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: require('path').join(__dirname, '..'),
    env: { ...process.env, MODO_PRUEBAS: '1', PORT: String(puerto) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let salida = '';
  let murio = null;
  srv.stdout.on('data', d => { salida += d; });
  srv.stderr.on('data', d => { salida += d; });
  // Si el proceso se cae al arrancar, fallar YA con su salida en vez de esperar
  // el minuto completo: un arranque roto y un arranque lento son diagnosticos
  // distintos y no deberian verse igual.
  srv.on('exit', (code) => { murio = code; });
  try {
    // Esperar a que responda, no dormir un rato fijo: si arranca lento la
    // prueba fallaria por impaciencia y no por un defecto.
    const limite = Date.now() + 90000;
    let vivo = false;
    while (Date.now() < limite && murio === null) {
      try {
        const r = await fetch(`http://localhost:${puerto}/api/health`);
        if (r.ok) { vivo = true; break; }
      } catch { /* todavia no levanta */ }
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!vivo) {
      console.log(murio !== null
        ? `  FALLA  el servidor local murio al arrancar (codigo ${murio})`
        : '  FALLA  el servidor local no respondio en 90s');
      console.log(salida.split('\n').slice(-15).join('\n'));
      fail++; fallos.push(murio !== null ? `el servidor local murio al arrancar (codigo ${murio})` : 'el servidor local no arranco en 90s');
      return;
    }
    await fn(`http://localhost:${puerto}`);
  } finally {
    srv.kill();
  }
}

// 27-dic: la vista MNQ 24h de Discord data pide /api/mes?raiz=MNQ. El humo de arriba solo llama rutas sin parámetros, así que esta
// no la tocaría nunca: se prueba aparte que responda, que sea del MNQ y que no traiga la base MES−SPX ni señales del MES.
async function humoMnq(base) {
  seccion('Humo: la vista MNQ 24h (/api/mes?raiz=MNQ)');
  let j = null, err = null;
  try { const r = await fetch(base + '/api/mes?raiz=MNQ', { signal: AbortSignal.timeout(45000) }); j = await r.json(); } catch (e) { err = e.message; }
  chequear('/api/mes?raiz=MNQ responde con las velas del MNQ', !!(j && j.ok && j.raiz === 'MNQ' && /^\/MNQ/.test((j.contrato || {}).simbolo || '')), err || JSON.stringify(j && { ok: j.ok, raiz: j.raiz, contrato: j.contrato }));
  chequear('...sin la base MES−SPX ni señales (va a su propio precio)', !!(j && j.base === null && Array.isArray(j.senales) && j.senales.length === 0));
  let k = null; try { k = await fetch(base + '/api/mes').then((r) => r.json()); } catch { /* lo dice el chequeo */ }
  chequear('/api/mes sin raíz sigue siendo el MES', !!(k && k.ok && k.raiz === 'MES'));
  // 28-dic: las dos entradas de respaldo comparten la firma (firmaRespaldo): sin firma se rechazan, nunca 500
  for (const ruta of ['/api/mes/velas', '/api/hiro/velas']) {
    let st = null;
    try { st = (await fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: Date.now(), simbolo: 'SPX', velas: [] }), signal: AbortSignal.timeout(20000) })).status; } catch { /* lo dice el chequeo */ }
    chequear(`POST ${ruta} sin firma se rechaza (401, o 503 sin TT_CLIENT_SECRET), no se cae`, st === 401 || st === 503, String(st));
  }
}

// ── Humo de POST (2026-09-06) ───────────────────────────────────────────────
//
// POR QUE EXISTE, con caso y fecha. Esta bateria nacio el 2026-08-22 para cazar
// un ReferenceError que devolvia 500 y que `node -c` no veia. El 2026-09-06 paso
// EXACTAMENTE lo mismo —una funcion a nivel de modulo leyendo `netGex` del cierre
// del handler, 500 en cada request— y la bateria lo dejo pasar: `humo()` enumera
// `app.get(` y nada mas. Ningun POST se probaba nunca.
//
// Y el que se rompio no es uno cualquiera: POST /api/spx/sigma-levels es la UNICA
// puerta por la que el gamma_daemon entrega muros, GEX, DEX y el spot. Con eso en
// 500 el servidor entra a la sesion ciego, cayendo al calculo interno sin que
// nada lo diga. Se descubrio verificando a mano contra produccion un domingo; el
// lunes a las 9:30 lo habria descubierto el mercado.
//
// Los POST no se pueden barrer a ciegas como los GET: escriben. Por eso van uno
// por uno, con su carga minima y su limpieza. Lo que NO se cubre se lista al
// final, para que el hueco se vea en vez de suponerse tapado.
async function humoPost(base = BASE) {
  seccion(`Humo: POST con efectos, contra ${base}`);
  const cubiertos = new Set(['/api/spx/sigma-levels', '/api/capas/discord', '/api/capas/bola8']);

  // Valores realistas a proposito: con basura, el filtro de cordura la rechaza
  // antes de llegar al codigo que se quiere probar y la prueba pasaria en falso.
  const lectura = {
    netGex: -14.81e9, netDex: 7.69e9, netVanna: 64.7e9, regime: 'NEGATIVO',
    callWall: 7825, putWall: 7675, gammaFlip: 7727, mvs: 7720,
    spxPrice: 7718.6, totalGamma: 89.23e9, maxPain: 7705,
    expiry: '2026-09-08', capturadoEn: new Date().toISOString(),
  };
  let estado = null, cuerpo = null, err = null;
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 45000);
    const res = await fetch(base + '/api/spx/sigma-levels', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lectura), signal: ctrl.signal,
    });
    clearTimeout(to);
    estado = res.status;
    try { cuerpo = await res.json(); } catch { /* no era JSON */ }
  } catch (e) { err = e.message; }

  chequear('POST /api/spx/sigma-levels no se cae (es la unica entrada del daemon)',
    estado !== null && estado < 500,
    err ? `sin respuesta: ${err}` : `HTTP ${estado}`);

  // El contrato con el daemon: la respuesta trae fuerzaMuros con los dos muros.
  // Si esto se rompe, el daemon empuja 0 y los muros pierden la tercera palabra
  // sin que nadie se entere — un fallo callado, que es el peor de todos.
  if (estado !== null && estado < 500) {
    chequear('la respuesta trae fuerzaMuros con call y put (contrato con el daemon)',
      !!(cuerpo && cuerpo.fuerzaMuros && cuerpo.fuerzaMuros.call && cuerpo.fuerzaMuros.put),
      `fuerzaMuros = ${JSON.stringify(cuerpo && cuerpo.fuerzaMuros)}`);

    // maxPainGrafico es lo que el daemon escribe en in_31. Si llega vacio, el
    // grafico se queda SIN linea de max pain (el guard del Pine es
    // max_pain_G > 0) — y es un fallo callado. No puede ser null nunca: el
    // respaldo es el max pain de Sigma, que viene en el mismo POST.
    chequear('la respuesta trae maxPainGrafico (lo que se dibuja en in_31)',
      !!(cuerpo && cuerpo.maxPainGrafico > 0),
      `maxPainGrafico = ${cuerpo && cuerpo.maxPainGrafico}, fuente = ${cuerpo && cuerpo.maxPainFuenteGrafico}`);
  }

  // Limpieza: la lectura de prueba NO puede quedarse en el historial, que es de
  // donde salen las calibraciones.
  const guardada = cuerpo && cuerpo.saved && cuerpo.saved.updatedAt;
  if (guardada) {
    try {
      const del = await fetch(`${base}/api/spx/sigma-levels?updatedAt=${encodeURIComponent(guardada)}`,
                              { method: 'DELETE' });
      const dj = await del.json();
      chequear('la lectura de prueba se borro del historial',
        Number(dj.borradas) >= 1,
        `borradas: ${dj.borradas}`);
    } catch (e) {
      chequear('la lectura de prueba se borro del historial', false, e.message);
    }
  }

  // 31-dic: completar la curva de la Bola 8 guardada (POST /api/capas/bola8). Día inventado (2001-02-03): se escribe, se lee y se borra. La
  // misma ruta que usa el capturador en vivo para guardar la Bola 8 (limpiarBola8) y la puerta nueva: si alguna devolviera 500 se vería aquí.
  {
    const dia = '2001-02-03', at = `${dia}T10:01:00-05:00`;
    const fsH = require('fs'), pathH = require('path');
    const rutaDia = (x) => pathH.join(__dirname, '..', 'capas', dia + x);
    const borrar = () => ['.jsonl', '.jsonl.bola8.bak', '.jsonl.tmp'].forEach((x) => { try { fsH.rmSync(rutaDia(x), { force: true }); } catch { /* no estaba */ } });
    const pj = async (ruta, cuerpo) => {
      try {
        const r = await fetch(base + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(20000) });
        return { st: r.status, j: await r.json().catch(() => null) };
      } catch (e) { return { st: null, j: null, err: e.message }; }
    };
    const leer = async () => { try { return (await (await fetch(`${base}/api/capas?fecha=${dia}`, { signal: AbortSignal.timeout(20000) })).json()).registros || []; } catch { return null; } };
    const informe = { sesgo: 'bearish', fuerza: 0.47, objetivo1: 7350, objetivo2: 7400, calls: 7350, puts: 7350, precio: 7355.83 };
    const curva = [[7285, 0.1], [7300, 0.4], [7315, 0.7], [7330, 0.9], [7345, 1], [7360, 0.8]];
    borrar();
    try {
      const a = await pj('/api/capas/discord', { at, spx: 7355.16, bola8: informe });
      chequear('POST /api/capas/discord guarda una Bola 8 sin curva', a.st === 200 && !!(a.j && a.j.ok), `HTTP ${a.st} ${a.err || ''}`);
      const mal = await pj('/api/capas/bola8', { fecha: 'x' });
      chequear('POST /api/capas/bola8 sin fecha ni lecturas responde 400', mal.st === 400, `HTTP ${mal.st}`);
      const sinDia = await pj('/api/capas/bola8', { fecha: '2001-02-04', lecturas: [] });
      chequear('...y de un día sin capas responde 404', sinDia.st === 404, `HTTP ${sinDia.st}`);
      const seco = await pj('/api/capas/bola8', { fecha: dia, probar: true, lecturas: [{ at, bola8: { ...informe, curva } }] });
      const tras = await leer();
      chequear('con probar:true dice lo que haría (1 curva) y no escribe nada',
        seco.st === 200 && seco.j.completadas.length === 1 && !!tras && tras.length === 1 && !((tras[0].bola8 || {}).curva || []).length, `HTTP ${seco.st} ${JSON.stringify(seco.j)}`);
      const real = await pj('/api/capas/bola8', { fecha: dia, lecturas: [{ at, bola8: { ...informe, curva } }] });
      const fin = await leer();
      chequear('completa la curva del informe guardado, sin agregar registros y sin cambiar el resto',
        real.st === 200 && real.j.completadas.length === 1 && !!fin && fin.length === 1 && fin[0].bola8.curva.length === curva.length && fin[0].bola8.objetivo1 === 7350 && fin[0].spx === 7355.16,
        `HTTP ${real.st} ${JSON.stringify(real.j)}`);
      const otra = await pj('/api/capas/bola8', { fecha: dia, lecturas: [{ at, bola8: { ...informe, curva: [[1, 0.5], [2, 0.5]] } }] });
      const fin2 = await leer();
      chequear('repetirla con otra curva no pisa la que ya está guardada',
        otra.st === 200 && otra.j.completadas.length === 0 && !!fin2 && fin2[0].bola8.curva.length === curva.length, `HTTP ${otra.st} ${JSON.stringify(otra.j)}`);
      chequear('dejó la copia del día de antes de tocarlo (.bola8.bak), sin la curva',
        fsH.existsSync(rutaDia('.jsonl.bola8.bak')) && !((JSON.parse(fsH.readFileSync(rutaDia('.jsonl.bola8.bak'), 'utf8').split('\n')[0]).bola8 || {}).curva || []).length);
    } finally { borrar(); }
  }

  // Censo de lo que sigue sin cubrir. No falla el push: solo lo hace visible,
  // para que manana se sepa cuanto falta en vez de suponer que esta tapado.
  const fs2 = require('fs');
  const src2 = fs2.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const posts = [...new Set([...src2.matchAll(/app\.post\('(\/api\/[^']+)'/g)].map(m => m[1]))]
    .filter(r => !r.includes(':') && !cubiertos.has(r)).sort();
  console.log(`  ${cubiertos.size} POST cubierto(s); ${posts.length} sin cubrir todavia:`);
  for (const p of posts) console.log(`    - ${p}`);
}

// ── Libro Señales Sigma de la Demo Tasty (2026-11-16) ───────────────────────
// ── Espejo del Robot SPX (src/espejo_robot.js, TastyTrade falso) — fase 2, 2026-11-16 ──
seccion('Espejo del Robot SPX: Tradier → Demo Tasty (src/espejo_robot.js)');
{
  const fsX = require('fs'), osX = require('os'), pathX = require('path');
  const { crearEspejoRobot, patasDesdeEjecucion, riesgoMaximo } = require('../src/espejo_robot');
  const IC = { putShortSym: 'SPXW261117P07400000', putLongSym: 'SPXW261117P07385000', callShortSym: 'SPXW261117C07450000', callLongSym: 'SPXW261117C07465000' };
  const pIC = patasDesdeEjecucion({ contracts: 1, legs: IC });
  chequear('espejo: lee las 4 patas del iron condor con su signo', pIC.length === 4 && pIC.filter((p) => p.q < 0).length === 2 && pIC[0].strike === 7400);
  chequear('espejo: riesgo máximo de un IC de 15 de ancho con 4.20 de crédito = $1.080', riesgoMaximo(pIC, 4.2) === 1080, `dio ${riesgoMaximo(pIC, 4.2)}`);
  const pV2 = patasDesdeEjecucion({ contracts: 2, legs: { shortSym: 'SPXW261117P07400000', longSym: 'SPXW261117P07395000' } });
  chequear('espejo: vertical x2 de 5 de ancho con 1.50 c/u arriesga $700', riesgoMaximo(pV2, 3.0) === 700, `dio ${riesgoMaximo(pV2, 3.0)}`);
  chequear('espejo: una call vendida sin cubrir es riesgo ilimitado', riesgoMaximo([{ sym: 'X', q: -1, tipo: 'C', strike: 100 }, { sym: 'Y', q: 1, tipo: 'P', strike: 90 }], 1) === Infinity);
  chequear('espejo: sin patas legibles no arma nada', patasDesdeEjecucion({ legs: { shortSym: 'basura' } }) === null);

  pruebasAsync.push((async () => {
    const dir = fsX.mkdtempSync(pathX.join(osX.tmpdir(), 'espejo-'));
    let reloj = new Date('2026-11-17T15:00:00Z');
    let ejec = [], precios = {}, libro = { metaAlcanzada: false, disponible: 10000, pnlHoy: 0, metaDia: 200 }, dryOk = { ok: true, fees: 5.2 };
    const pedidos = [];
    const E = crearEspejoRobot({
      dataDir: dir, ahora: () => reloj, leerEjecuciones: () => ejec, libro: () => libro, pnlTradier: (ex) => ex.pnl ?? null,
      cotizar: async (syms) => (syms.every((s) => precios[s]) ? { q: precios } : null),
      dryRun: async (c) => { pedidos.push(c); return dryOk; },
    });
    const pone = (bidAsk) => { precios = {}; for (const [s, [b, a]] of Object.entries(bidAsk)) precios[s] = { bid: b, ask: a, mark: (b + a) / 2 }; };
    const mk = (id, extra = {}) => ({ id, strategyFamily: 'MEDIODIA', strategy: 'IRON_CONDOR', contracts: 1, legs: IC, status: 'submitted',
      timestamp: reloj.toISOString(), entryFillPrice: -4.4, ...extra });
    E._estado();                                            // el espejo se enciende a las 15:00:00Z
    ejec = [mk('viejo', { timestamp: '2026-11-17T14:00:00Z', status: 'filled', filledAt: '2026-11-17T14:00:30Z' })];
    chequear('espejo: no copia lo que Tradier abrió antes de encenderse', (await E.tick()).length === 0 && E.registros().length === 0);

    reloj = new Date('2026-11-17T16:30:00Z');
    ejec.push(mk('a'));
    pone({ [IC.putShortSym]: [3.0, 3.2], [IC.putLongSym]: [1.0, 1.1], [IC.callShortSym]: [2.8, 3.0], [IC.callLongSym]: [0.9, 1.0] });
    await E.tick();
    chequear('espejo: una orden que Tradier todavía no llena no se copia', E.registros().length === 0);
    reloj = new Date('2026-11-17T16:30:40Z');
    ejec[1] = { ...ejec[1], status: 'filled', filledAt: '2026-11-17T16:30:35Z' };
    const h1 = await E.tick();
    const g = E.registros()[0];
    // cruzando: vende al bid 3.0 y 2.8, compra al ask 1.1 y 1.0 = +3.70
    chequear('espejo: al llenar Tradier abre el gemelo cruzando el spread (3.0+2.8-1.1-1.0 = 3.70)', g && g.entrada.precio === 3.7 && g.status === 'filled', JSON.stringify(g?.entrada));
    chequear('espejo: el gemelo queda como demo de TastyTrade, con su familia y el retraso', g.broker === 'tasty_demo' && g.espejo === true && g.strategyFamily === 'MEDIODIA' && g.retrasoSeg === 5 && g.tradierEntrada === 4.4);
    chequear('espejo: riesgo del gemelo = (15 - 3.70) x 100', g.riesgoUsd === 1130, `dio ${g.riesgoUsd}`);
    chequear('espejo: valida con dry-run (nunca orden real) a crédito 3.70 y 4 patas', pedidos.length === 1 && pedidos[0]['price-effect'] === 'Credit' && pedidos[0].price === '3.70' && pedidos[0].legs.length === 4 && pedidos[0].legs[0].action === 'Sell to Open');
    chequear('espejo: avisa lo que hizo', h1.length === 1 && /ABIERTA/.test(h1[0]));
    await E.tick();
    chequear('espejo: no abre dos veces el mismo trade', E.registros().length === 1 && pedidos.length === 1);

    // Tradier cierra por TP → el gemelo cierra cruzando: recompra al ask 1.6 y 1.4, vende al bid 0.4 y 0.3 = -2.30
    reloj = new Date('2026-11-17T17:10:00Z');
    ejec[1] = { ...ejec[1], status: 'closed', closeReason: 'TP', pnl: 180 };
    pone({ [IC.putShortSym]: [1.4, 1.6], [IC.putLongSym]: [0.4, 0.5], [IC.callShortSym]: [1.2, 1.4], [IC.callLongSym]: [0.3, 0.4] });
    await E.tick();
    const c = E.registros()[0];
    chequear('espejo: cuando Tradier cierra, el gemelo cierra con el mismo motivo', c.status === 'closed' && c.closeReason === 'TP');
    chequear('espejo: P&L del gemelo = (3.70 - 2.30) x 100 = $140 bruto, $129.60 neto', c.pnlBruto === 140 && c.pnlNeto === 129.6, `dio ${c.pnlBruto} / ${c.pnlNeto}`);
    chequear('espejo: guarda el resultado de Tradier para comparar', c.tradierPnl === 180);
    const rs = E.resumen().porEstrategia[0];
    chequear('espejo: el resumen compara demo contra Tradier', rs.cerrados === 1 && rs.demoNeto === 129.6 && rs.tradierBruto === 180 && rs.comparables === 1);

    // Reglas del libro
    reloj = new Date('2026-11-17T17:30:00Z');
    libro = { metaAlcanzada: true, disponible: 10000, pnlHoy: 230, metaDia: 200 };
    ejec.push(mk('b', { status: 'filled', filledAt: '2026-11-17T17:29:55Z' }));
    await E.tick();
    const nb = E.resumen().registros.find((x) => x.espejoDe === 'b');
    chequear('espejo: con la meta del día alcanzada no copia más entradas', nb.status === 'no_abierta' && /meta del día/.test(nb.motivo));
    libro = { metaAlcanzada: false, disponible: 500, pnlHoy: 0, metaDia: 200 };
    ejec.push(mk('c', { status: 'filled', filledAt: '2026-11-17T17:29:58Z' }));
    pone({ [IC.putShortSym]: [3.0, 3.2], [IC.putLongSym]: [1.0, 1.1], [IC.callShortSym]: [2.8, 3.0], [IC.callLongSym]: [0.9, 1.0] });
    await E.tick();
    chequear('espejo: sin poder de compra en el libro no abre', /sin poder de compra/.test(E.resumen().registros.find((x) => x.espejoDe === 'c').motivo));
    libro = { metaAlcanzada: false, disponible: 10000, pnlHoy: 0, metaDia: 200 };
    dryOk = { ok: false, tipo: 'rechazo', detalle: 'margen insuficiente' };
    ejec.push(mk('d', { status: 'filled', filledAt: '2026-11-17T17:29:59Z' }));
    await E.tick();
    chequear('espejo: si TastyTrade rechaza el dry-run, no hay trade', /rechazó el dry-run: margen insuficiente/.test(E.resumen().registros.find((x) => x.espejoDe === 'd').motivo));
    dryOk = { ok: true, fees: 5.2 };
    reloj = new Date('2026-11-17T17:40:00Z');
    ejec.push(mk('e', { status: 'filled', filledAt: '2026-11-17T17:35:00Z' }));
    await E.tick();
    chequear('espejo: si llega más de 3 minutos tarde, no copia la entrada', /demasiado tarde/.test(E.resumen().registros.find((x) => x.espejoDe === 'e').motivo));
    ejec.push(mk('f', { strategyFamily: 'TENDENCIA', status: 'filled', filledAt: '2026-11-17T17:39:58Z' }));
    await E.tick();
    chequear('espejo: el Direccional no se copia (ya corre nativo en la demo)', !E.resumen().registros.some((x) => x.espejoDe === 'f'));

    // Cierre sin cotización (0DTE vencido): espera y luego asienta con el resultado de Tradier, marcado
    ejec.push(mk('g', { status: 'filled', filledAt: '2026-11-17T17:39:59Z' }));
    await E.tick();
    reloj = new Date('2026-11-17T21:05:00Z'); precios = {};
    ejec[ejec.length - 1] = { ...ejec[ejec.length - 1], status: 'closed', closeReason: 'EXPIRED', pnl: 370 };
    await E.tick();
    chequear('espejo: sin precio para cerrar, espera (no inventa)', E.registros().find((x) => x.espejoDe === 'g').status === 'filled');
    reloj = new Date('2026-11-17T21:30:00Z');
    await E.tick();
    const v = E.registros().find((x) => x.espejoDe === 'g');
    chequear('espejo: tras 20 min sin precio asienta con el resultado de Tradier y lo deja marcado', v.status === 'closed' && v.salidaDeTradier === true && v.pnlBruto === 370);
    chequear('espejo: lo asentado con Tradier no cuenta como comparable', E.resumen().porEstrategia[0].comparables === 1);

    // El libro Robot SPX suma los gemelos
    const ejT2 = require('../src/ejecutor_tasty');
    const cta = ejT2.cuentaDemoTendencia(E.registros(), { capital: 10000, pnlDe: (e) => e.pnlBruto ?? null, hoy: '2026-11-17', metaDia: 200 });
    chequear('libro robot: suma los gemelos por estrategia', cta.cerrados === 2 && cta.porEstrategia[0].estrategia === 'MEDIODIA', JSON.stringify(cta.porEstrategia));
    fsX.rmSync(dir, { recursive: true, force: true });
  })().catch((e) => chequear('pruebas del espejo sin excepciones', false, e.stack)));
}

// ── Informe diario de los 4 libros (src/informe_diario.js) — fase 2 paso 3, 2026-11-16 ──
seccion('Informe diario de los cuatro libros (src/informe_diario.js)');
{
  const { armarDia, textoPatas, fechaET: fET } = require('../src/informe_diario');
  chequear('diario: el día es el de Nueva York (01:30Z del 18 todavía es 17)', fET('2026-11-18T01:30:00Z') === '2026-11-17');
  chequear('diario: resume las patas', textoPatas([{ sym: 'SPXW261117P07400000', q: -1 }, { sym: 'SPXW261117P07385000', q: 1 }]) === '-1 7400P / +1 7385P');
  const F = '2026-11-17';
  const dia = armarDia({
    fecha: F, hoy: F, diaDeMercado: true,
    manual: { capital: 10000, saldo: 9700, pnlAbierto: 12.5, metaDia: { meta: 200, pnlHoy: 100, superada: false }, lista: [
      { abiertaEn: '2026-11-17T15:00:00Z', cerradaEn: '2026-11-17T15:30:00Z', nombre: 'Bull Put', strikes: '7400/7395', entrada: 1.5, salida: 0.5, comisiones: 6.88, pnlNeto: 93.12, estado: 'cerrada', motivo: 'TP' },
      { abiertaEn: '2026-11-17T18:00:00Z', nombre: 'Bear Call', strikes: '7500/7505', entrada: 1.2, comisiones: 3.44, pnlNeto: null, estado: 'abierta' },
      { abiertaEn: '2026-11-16T15:00:00Z', cerradaEn: '2026-11-16T16:00:00Z', nombre: 'Viejo', strikes: '1/2', pnlNeto: 500, estado: 'cerrada' },
    ] },
    senales: { capital: 10000, saldo: 9810, pnlHoy: 20, alertas: [],
      abiertas: [{ profe: 'Luis', activo: 'SPY', estrategia: 'BPS', patas: [], mensajeAt: '2026-11-17T15:00:00Z', entrada: { at: '2026-11-17T15:02:00Z', precio: 0.8, fees: 2 }, estado: 'abierta', latenteCruzando: -15 }],
      pendientes: [],
      historial: [
        { profe: 'Rocío', activo: 'IWM', estrategia: 'Calendario', mensajeAt: '2026-11-10T15:00:00Z', entrada: { at: '2026-11-10T15:01:00Z', precio: 0.6, fees: 1 }, salida: { precio: 0.9, fees: 1 }, estado: 'cerrada', pnlRealizado: 20, cerradaAt: '2026-11-17T17:00:00Z' },
        { profe: 'Facu', activo: 'XSP', estrategia: 'Calendario', mensajeAt: '2026-11-17T16:00:00Z', entrada: null, estado: 'rechazada', motivo: 'Dry-run rechazado', cerradaAt: '2026-11-17T16:00:30Z' },
      ] },
    ejecuciones: [
      { broker: 'tasty_demo', strategyFamily: 'TENDENCIA', strategy: 'BEAR_PUT_SPREAD', strikes: { longStrike: 7495, shortStrike: 7485 }, contracts: 1, status: 'closed',
        timestamp: '2026-11-17T16:00:00Z', closedAt: '2026-11-17T16:40:00Z', entryFillPrice: 3.7, feesApertura: 3.44, feesCierre: 3.44, closeReason: 'TP', bruto: 250 },
      { broker: 'tradier', strategyFamily: 'MEDIODIA', status: 'closed', timestamp: '2026-11-17T16:00:00Z', closedAt: '2026-11-17T17:00:00Z', bruto: 999 },
    ],
    pnlDe: (e) => e.bruto ?? null,
    gemelos: [
      { espejo: true, broker: 'tasty_demo', strategyFamily: 'MEDIODIA', status: 'closed', patas: [{ sym: 'SPXW261117P07400000', q: -1 }], filledAt: '2026-11-17T16:30:40Z', timestamp: '2026-11-17T16:30:40Z',
        closedAt: '2026-11-17T17:10:00Z', closeReason: 'TP', entrada: { precio: 3.7 }, salida: { precio: 2.3 }, feesApertura: 5.2, feesCierre: 5.2, pnlNeto: 129.6, tradierPnl: 180, retrasoSeg: 5 },
      { espejo: true, broker: 'tasty_demo', strategyFamily: 'REVERSION', status: 'no_abierta', motivo: 'meta del día alcanzada', timestamp: '2026-11-17T18:00:00Z', patas: [] },
      { espejo: true, broker: 'tasty_demo', strategyFamily: 'NEUTRAL', status: 'closed', patas: [], filledAt: '2026-11-17T17:00:00Z', timestamp: '2026-11-17T17:00:00Z', closedAt: '2026-11-17T21:30:00Z',
        feesApertura: 5, feesCierre: 5, pnlNeto: 360, tradierPnl: 370, salidaDeTradier: true, retrasoSeg: 9 },
    ],
    robot: { capital: 10000, saldo: 10500, pnlHoy: 732.72, metaDia: 200, metaAlcanzada: true },
    espejo: { desde: '2026-11-17T14:30:00Z' }, espejoActivo: true,
    ironPipe: { lista: [{ prueba: true, estado: 'cerrada', abiertaEn: '2026-11-17T15:00:00Z', cerradaEn: '2026-11-17T15:10:00Z', pnlUsd: -11.88 }] },
    ironAle: { lista: [{ prueba: false, fuenteSenal: 'Alejandro', nombre: 'Bear Call Spread', corto: 7605, largo: 7610, estado: 'cerrada', abiertaEn: '2026-11-17T16:01:00Z', cerradaEn: '2026-11-17T16:10:00Z',
      precioEntrada: 2.8, precioSalida: 2.25, feesApertura: 3.44, feesCierre: 3.44, pnlUsd: 48.12, motivoCierre: 'FUERA_ALEJANDRO' }] },
    ironLibro: { capital: 10000, saldo: 10180.6 },
  });
  const L = Object.fromEntries(dia.libros.map((x) => [x.libro, x]));
  chequear('diario: trae los cuatro libros, en orden y sin sumar saldos', dia.libros.map((x) => x.libro).join('|') === 'Entradas Manuales|Señales Sigma|Robot SPX|Iron Balls' && !('saldoTotal' in dia));
  const m = L['Entradas Manuales'];
  chequear('diario manual: solo cuenta lo cerrado hoy ($93.12), no lo de ayer', m.resultadoHoy === 93.12 && m.cerradosHoy === 1 && m.abiertosHoy === 2 && m.abiertasAhora === 1);
  chequear('diario manual: avisa si el libro reporta otro número del día (cierres parciales)', m.avisos.some((a) => /El libro reporta \$100/.test(a)) && m.latente === 12.5);
  const sg = L['Señales Sigma'];
  chequear('diario señales: cierre de hoy de una posición vieja cuenta; lo abierto hoy aparece', sg.resultadoHoy === 20 && sg.cerradosHoy === 1 && sg.abiertosHoy === 1 && sg.movimientos.length === 2 && sg.avisos.length === 0);
  chequear('diario señales: la rechazada sale en "no entraron" con su motivo y el latente de lo abierto', sg.noEntraron.length === 1 && /rechazado/.test(sg.noEntraron[0].motivo) && sg.latente === -15);
  const rb = L['Robot SPX'];
  chequear('diario robot: Direccional neto de comisiones (250 - 6.88) + gemelos; Tradier puro no entra', rb.resultadoHoy === +(243.12 + 129.6 + 360).toFixed(2) && rb.cerradosHoy === 3, `dio ${rb.resultadoHoy}`);
  chequear('diario robot: separa por estrategia', rb.porEstrategiaHoy.length === 3 && rb.porEstrategiaHoy.find((x) => x.estrategia === 'Mediodía').neto === 129.6);
  chequear('diario robot: espejo compara solo lo comparable (no lo asentado con Tradier)', rb.espejo.comparables === 1 && rb.espejo.demoNeto === 129.6 && rb.espejo.tradierBruto === 180 && rb.espejo.retrasoProm === 7 && rb.espejo.noCopiadosHoy === 1);
  chequear('diario robot: avisa la meta alcanzada', rb.avisos.some((a) => /Meta del día alcanzada/.test(a)));
  const ib = L['Iron Balls'];
  chequear('diario iron balls: ignora las pruebas y trae la fuente', ib.resultadoHoy === 48.12 && ib.movimientos.length === 1 && ib.movimientos[0].grupo === 'Alejandro' && ib.saldo === 10180.6);
  const vacio = armarDia({ fecha: '2026-11-18', hoy: '2026-11-18', errores: { 'Iron Balls': 'caído' } });
  chequear('diario: un día sin trades sale en ceros, y un libro caído no tumba a los otros', vacio.libros[0].resultadoHoy === 0 && vacio.libros[0].movimientos.length === 0 && vacio.libros[3].error === 'caído' && vacio.libros.length === 4);
  const pend = armarDia({ fecha: F, hoy: F, gemelos: [{ espejo: true, strategyFamily: 'NEUTRAL', status: 'closed', patas: [], filledAt: '2026-11-17T17:00:00Z', closedAt: '2026-11-17T21:01:00Z', pnlNeto: null }] });
  chequear('diario: un cierre sin resultado asentado se avisa y no se inventa', pend.libros[2].resultadoHoy === 0 && pend.libros[2].avisos.some((a) => /sin resultado asentado/.test(a)));
  // armarLibros (2026-11-17): todos los trades por libro para las hojas del menú
  const { armarLibros } = require('../src/informe_diario');
  const tl = armarLibros({ hoy: F, errores: { 'Señales Sigma': 'caído' },
    manual: { capital: 10000, saldo: 10050, lista: [
      { nombre: 'Bull Put', strikes: '7400/7395', estado: 'cerrada', abiertaEn: '2026-11-16T15:03:00Z', cerradaEn: '2026-11-16T15:07:00Z', entrada: 2.75, salida: 3, comisiones: 4.88, pnlNeto: 20.12 },
      { nombre: 'Bear Call', strikes: '7485/7490', estado: 'abierta', abiertaEn: '2026-11-17T16:11:00Z' }] },
    ironPipe: { lista: [{ nombre: 'IC', estado: 'cerrada', abiertaEn: '2026-11-17T15:00:00Z', cerradaEn: '2026-11-18T01:30:00Z', pnlUsd: 30 }, { prueba: true, estado: 'cerrada', pnlUsd: 999 }] },
    ironAle: { lista: [] }, ironLibro: { capital: 10000, saldo: 10030 } });
  const TL = Object.fromEntries(tl.libros.map((l) => [l.clave, l]));
  chequear('libros/filas: los cuatro libros con su clave, y uno caído no tumba a los otros', tl.ok && tl.libros.length === 4 && TL.senales.error === 'caído' && TL.manual.filas.length === 2 && TL.robot.filas.length === 0);
  chequear('libros/filas: cada fila trae el día de Nueva York del cierre y de la apertura', TL.manual.filas[0].dia === '2026-11-16' && TL.manual.filas[0].neto === 20.12 && TL.manual.filas[1].dia === null && TL.manual.filas[1].diaApertura === '2026-11-17' && TL.manual.filas[1].estado === 'abierto');
  chequear('libros/filas: el día es el de Nueva York (un cierre a las 01:30 UTC cuenta para el día anterior) y las pruebas no entran', TL.ironballs.filas.length === 1 && TL.ironballs.filas[0].dia === '2026-11-17' && TL.ironballs.saldo === 10030);
}

// ── Red de seguridad global (src/red_seguridad.js) — 2026-11-21 ──
seccion('Red de seguridad: un error no atrapado no apaga el robot (src/red_seguridad.js)');
{
  const { EventEmitter } = require('events');
  const { instalar } = require('../src/red_seguridad');
  const proc = new EventEmitter(); let salida = null; proc.exit = (c) => { salida = c; };
  let t = 0;
  const R = instalar({ proceso: proc, log: () => {}, limite: 3, ventanaMs: 60000, ahora: () => t });
  proc.emit('unhandledRejection', new Error('promesa rota'));
  chequear('red: una promesa sin catch se anota y el proceso sigue', R.resumen().total === 1 && R.resumen().ultimo.tipo === 'promesa sin catch' && salida === null);
  proc.emit('uncaughtException', new Error('uno')); proc.emit('uncaughtException', new Error('dos')); proc.emit('uncaughtException', 'tres (no es Error)');
  chequear('red: hasta el límite de excepciones por minuto el proceso sigue', salida === null && R.resumen().total === 4 && R.resumen().ultimo.mensaje.includes('tres'));
  t = 120000; proc.emit('uncaughtException', new Error('dos minutos después'));
  chequear('red: las excepciones viejas salen de la ventana (no reinicia por errores espaciados)', salida === null);
  proc.emit('uncaughtException', new Error('a')); proc.emit('uncaughtException', new Error('b')); proc.emit('uncaughtException', new Error('c'));
  chequear('red: más de `limite` excepciones en la ventana → sale con código 1 para que Railway reinicie limpio', salida === 1);
  R.desinstalar();
  chequear('red: desinstalar quita los manejadores', proc.listenerCount('uncaughtException') === 0 && proc.listenerCount('unhandledRejection') === 0);
}

// ── Puerta de escritura (src/puerta.js) — 2026-11-16 ──
seccion('Puerta de escritura: clave para todo lo que escribe (src/puerta.js)');
{
  const { crearPuerta, patron } = require('../src/puerta');
  const pasa = (P, req) => { let sig = false, cod = 200; P.middleware({ headers: {}, query: {}, ...req }, { status: (c) => { cod = c; return { json: () => {} }; } }, () => { sig = true; }); return { sig, cod }; };
  const env = {};
  const P = crearPuerta({ env });
  chequear('puerta: sin BITACORA_TOKEN está apagada y todo pasa como antes', P.estado() === 'apagada' && pasa(P, { method: 'POST', path: '/api/spx/panic' }).sig && P.lista().length === 0);
  env.BITACORA_TOKEN = 'clave-de-prueba-123';
  chequear('puerta: con token queda en aviso — deja pasar y anota', P.estado() === 'aviso' && pasa(P, { method: 'POST', path: '/api/spx/panic', headers: { 'user-agent': 'curl/8' } }).sig && P.lista().length === 1 && P.lista()[0].ruta === '/api/spx/panic' && P.lista()[0].bloqueado === false);
  chequear('puerta: las lecturas no se anotan ni se frenan', pasa(P, { method: 'GET', path: '/api/spx/config' }).sig && P.lista().length === 1);
  chequear('puerta: quien trae la clave en la cabecera no se anota', pasa(P, { method: 'POST', path: '/api/spx/config', headers: { 'x-bitacora-token': 'clave-de-prueba-123' } }).sig && P.lista().length === 1);
  env.BITACORA_PUERTA = 'cerrada';
  const r = pasa(P, { method: 'DELETE', path: '/api/tradier/executions/tex-1794326510797' });
  chequear('puerta cerrada: sin clave responde 401 y no sigue', P.estado() === 'cerrada' && !r.sig && r.cod === 401);
  chequear('puerta cerrada: clave equivocada o vacía no pasa', !pasa(P, { method: 'POST', path: '/api/spx/panic', headers: { 'x-bitacora-token': 'otra' } }).sig && !pasa(P, { method: 'POST', path: '/api/spx/panic', headers: { 'x-bitacora-token': '' } }).sig);
  chequear('puerta cerrada: pasa con cabecera, con cookie o con ?k= (TradingView)',
    pasa(P, { method: 'POST', path: '/api/spx/panic', headers: { 'x-bitacora-token': 'clave-de-prueba-123' } }).sig
    && pasa(P, { method: 'POST', path: '/api/spx/panic', headers: { cookie: 'a=1; bitacora_token=clave-de-prueba-123' } }).sig
    && pasa(P, { method: 'POST', path: '/api/spx/webhook', query: { k: 'clave-de-prueba-123' } }).sig);
  chequear('puerta cerrada: las direcciones con clave propia siguen con la suya', pasa(P, { method: 'POST', path: '/api/ironballs/alerta' }).sig && pasa(P, { method: 'POST', path: '/api/spx/clic-real' }).sig);
  chequear('puerta cerrada: lo que no es /api y las lecturas siguen abiertas', pasa(P, { method: 'GET', path: '/api/libros' }).sig && pasa(P, { method: 'POST', path: '/otra' }).sig);
  chequear('puerta: agrupa los avisos por dirección sin el identificador', patron('/api/tradier/executions/tex-1794326510797/patch') === '/api/tradier/executions/:x/patch' && patron('/api/spx/strategies/TENDENCIA') === '/api/spx/strategies/TENDENCIA');
  // Ninguna dirección de escritura de server.js queda por fuera: todas viven bajo /api
  const rutasW = [...require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8').matchAll(/^app\.(post|put|delete|patch)\('([^']+)'/gm)].map((m) => m[2]);
  chequear('puerta: todas las direcciones de escritura del servidor están bajo /api (la puerta las cubre)', rutasW.length > 50 && rutasW.every((x) => x.startsWith('/api/')), rutasW.filter((x) => !x.startsWith('/api/')).join(','));
}

seccion('Señales Sigma: lectura de las alertas (src/sigma_senales.js)');
{
  const sg = require('../src/sigma_senales');
  const calS = require('../src/calendario_nyse');
  const ALERTA_FACU = '🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Bull Put Spread*\n\n──────────\n🔴 Sell 1× Put 7500 (Dec 18, 2026) @ $132.45\n🟢 Buy 1× Put 7490 (Dec 18, 2026) @ $129.00\n\n💰 *Net Credit:* $345.00\n\n📉 *Max loss (risk):* $655.00\n\n📊 *Probability of profit:* 51.96%';
  let p = sg.parsearSenalSigma(ALERTA_FACU, { mensajeAt: '2026-11-13T16:25:19Z', autorJid: '5491125371038@s.whatsapp.net' });
  chequear('la alerta en inglés se lee como apertura', p.tipo === 'apertura' && p.ok);
  chequear('el número 5491125371038 es Facu (no Gonza)', p.profe === 'Facu', `dio ${p.profe}`);
  chequear('tercer viernes de dic = raíz SPX (mensual)', p.patas[0].sym === 'SPX261218P07500000', p.patas[0].sym);
  chequear('vende la de 7500 y compra la de 7490', p.patas[0].q === -1 && p.patas[1].q === 1);
  chequear('crédito publicado por acción 3.45, riesgo $655, POP 51.96', p.netoPublicado === 3.45 && p.riesgoUsd === 655 && p.pop === 51.96,
    `${p.netoPublicado} ${p.riesgoUsd} ${p.pop}`);
  p = sg.parsearSenalSigma('🚨📢 NUEVA OPERACIÓN DE ROCÍO\n\n🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *IWM — Double Calendar Spread*\n\n🟢 Compra 1× Put 269 (nov 23, 2026) @ $1.34\n🔴 Venta 1× Put 269 (nov 20, 2026) @ $1.035\n\n💰 *Débito Neto:* $30.50', { autorJid: '34605855722@s.whatsapp.net' });
  chequear('en español, con el profe en el encabezado (Rocío)', p.ok && p.profe === 'Rocío' && p.patas.length === 2, JSON.stringify(p).slice(0, 120));
  chequear('un débito sale negativo', p.netoPublicado === -0.305, `dio ${p.netoPublicado}`);
  chequear('SPX que no es tercer viernes = SPXW', sg.simbolo('SPX', 2026, 11, 16, 'P', 7400) === 'SPXW261116P07400000');
  const c = sg.parsearSenalSigma('⚠️ CLOSED\n(Shared on Nov 13)\n\n✅ SPX December 18 7490/7500 Bull Put Spread @ 14.49%\nClosed at 2.95 debit\n\nProfit of $50 per position', { autorJid: '5491125371038@s.whatsapp.net' });
  chequear('el cierre se lee: activo, strikes, fecha, precio y P&L', c.tipo === 'cierre' && c.ok && c.strikes.join('/') === '7490/7500'
    && c.mes === 12 && c.dia === 18 && c.precioCierre === 2.95 && c.pnlPublicadoUsd === 50, JSON.stringify(c).slice(0, 160));
  const trade = { activo: 'SPX', patas: [{ strike: 7500, vto: '2026-12-18' }, { strike: 7490, vto: '2026-12-18' }] };
  chequear('el cierre encuentra su posición', sg.coincideCierre(trade, c));
  chequear('otro vencimiento no coincide', !sg.coincideCierre({ ...trade, patas: trade.patas.map((x) => ({ ...x, vto: '2026-11-20' })) }, c));
  const perd = sg.parsearSenalSigma('⚠️ CERRADO\n\n❌ SPY October 19 772/772/785/785 Double Calendar Spread @ -29.41%\n\nPérdida de $22 por posición');
  chequear('una pérdida publicada sale negativa', perd.pnlPublicadoUsd === -22 && perd.strikes.join('/') === '772/785');
  chequear('30 min: en horario cuentan desde la publicación',
    sg.venceVentana('2026-11-13T16:25:19Z', calS).toISOString() === '2026-11-13T16:55:19.000Z');
  chequear('30 min: antes de la apertura cuentan desde las 9:30 ET',
    sg.venceVentana('2026-11-16T13:00:00Z', calS).toISOString() === '2026-11-16T15:00:00.000Z');
  chequear('30 min: después del cierre cuentan desde la próxima apertura (vie 16:04 → lun 10:00)',
    sg.venceVentana('2026-11-13T21:04:00Z', calS).toISOString() === '2026-11-16T15:00:00.000Z');
}

seccion('Señales Sigma: límite al precio del profe (21-dic)');
{
  const ls = require('../src/libro_senales');
  const L = ls.llenadoLimite;
  chequear('crédito: el natural no llega pero el medio sí → llena al precio del profe', JSON.stringify(L(1.69, 1.60, 1.70)) === '{"precio":1.69,"como":"limite"}');
  chequear('crédito: el natural ya paga más que el profe → llena al natural', JSON.stringify(L(1.69, 1.75, 1.80)) === '{"precio":1.75,"como":"natural"}');
  chequear('débito: ni el medio llega al precio del profe → no llena', L(-1.05, -1.12, -1.08) === null);
  chequear('cierre a débito: medio −1,15 alcanza el −1,18 del profe → llena a −1,18', JSON.stringify(L(-1.18, -1.25, -1.15)) === '{"precio":-1.18,"como":"limite"}');
  chequear('sin precio del profe → no hay límite', L(null, 1, 1) === null);
  chequear('la ventana del límite es de 20 minutos', ls.VENTANA_LIMITE_MIN === 20);
}

seccion('Señales Sigma: el libro demo (src/libro_senales.js, TastyTrade falso)');
{
  const ls = require('../src/libro_senales');
  const calS = require('../src/calendario_nyse');
  const fsS = require('fs'), osS = require('os'), pathS = require('path');
  const dir = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'libro-senales-'));
  const q0 = { SPX261218P07500000: { bid: 132.0, ask: 132.9, mark: 132.45 }, SPX261218P07490000: { bid: 128.6, ask: 129.4, mark: 129.0 } };
  const bp = [{ sym: 'SPX261218P07500000', q: -1 }, { sym: 'SPX261218P07490000', q: 1 }];
  chequear('abrir cruzando: vende al bid, compra al ask', ls.netoCruzando(bp, q0, 'abrir') === 2.6, `dio ${ls.netoCruzando(bp, q0, 'abrir')}`);
  chequear('cerrar cruzando: recompra al ask, vende al bid', ls.netoCruzando(bp, q0, 'cerrar') === -4.3, `dio ${ls.netoCruzando(bp, q0, 'cerrar')}`);
  const body = ls.cuerpoOrden(bp, 2.6, true);
  chequear('la orden del dry-run lleva el símbolo de Tasty y el efecto correcto',
    body.legs[0].symbol === 'SPX   261218P07500000' && body.legs[0].action === 'Sell to Open' && body['price-effect'] === 'Credit');
  let reloj = new Date('2026-11-13T16:27:00Z');                 // 2 min después de la señal de Facu
  const rutas = [];
  const libro = ls.crearLibroSenales({ ventanaLimiteMin: 0,
    dataDir: dir, calendario: calS, ahora: () => reloj,
    cotizar: async () => ({ q: q0 }),
    dryRun: async (b) => { rutas.push(b['price-effect']); return { ok: true, fees: 2.28 }; },
  });
  const ALERTA = '🔔 *Options Alert — Sigma Trade*\n\n📌 *SPX — Bull Put Spread*\n\n🔴 Sell 1× Put 7500 (Dec 18, 2026) @ $132.45\n🟢 Buy 1× Put 7490 (Dec 18, 2026) @ $129.00\n\n💰 *Net Credit:* $345.00\n\n📉 *Max loss (risk):* $655.00';
  pruebasAsync.push((async () => {
    let r = await libro.procesarAlerta({ alertId: 'A1', mensajeAt: '2026-11-13T16:25:19Z', texto: ALERTA, autorJid: '5491125371038@s.whatsapp.net' });
    chequear('señal dentro de los 30 min: abre en el demo', r.estado === 'ABIERTA', JSON.stringify(r));
    r = await libro.procesarAlerta({ alertId: 'A1', mensajeAt: '2026-11-13T16:25:19Z', texto: ALERTA });
    chequear('el mismo mensaje dos veces no duplica', r.repetida === true);
    reloj = new Date('2026-11-13T17:30:00Z');
    r = await libro.procesarAlerta({ alertId: 'A2', mensajeAt: '2026-11-13T16:50:00Z',
      texto: ALERTA.replace(/7500/g, '7400').replace(/7490/g, '7390'), autorJid: '13213201370@s.whatsapp.net' });
    chequear('señal recibida pasados los 30 min: VENCIDA, no se toma', r.estado === 'VENCIDA', JSON.stringify(r));
    reloj = new Date('2026-11-13T18:53:00Z');
    r = await libro.procesarAlerta({ alertId: 'A3', mensajeAt: '2026-11-13T18:52:14Z',
      texto: '⚠️ CLOSED\n\n✅ SPX December 18 7490/7500 Bull Put Spread @ 14.49%\nClosed at 4.00 debit\n\nLoss of $55 per position' });   // 4.30 nuestro vs 4.00: 7.5%, cierra solo
    chequear('el CLOSED del profe cierra la posición del demo', r.estado === 'CIERRE_DEMO', JSON.stringify(r));
    const res = await libro.resumen({ marcar: false });
    // entrada 2.60 crédito, salida -4.30 → (2.60 - 4.30) * 100 - 2.28 - 2.28 = -174.56
    chequear('P&L = (entrada + salida) × 100 − comisiones reales', res.realizado === -174.56, `dio ${res.realizado}`);
    chequear('saldo del libro = $10.000 + realizado', res.saldo === 9825.44, `dio ${res.saldo}`);
    chequear('el libro solo pidió dry-runs (abrir crédito, cerrar débito)', rutas.join(',') === 'Credit,Debit', rutas.join(','));
    chequear('la vencida cuenta en el historial por profe', res.porProfe.some((x) => x.profe === 'Luis' && x.vencidas === 1));
    reloj = new Date('2026-11-14T15:00:00Z');                    // sábado
    r = await libro.procesarAlerta({ alertId: 'A4', mensajeAt: '2026-11-14T15:00:00Z',
      texto: ALERTA.replace(/7500/g, '7600').replace(/7490/g, '7590') });
    chequear('fin de semana: queda pendiente (no abre con mercado cerrado)', r.estado === 'ESPERA', JSON.stringify(r));
    fsS.rmSync(dir, { recursive: true, force: true });
  })());
}

seccion('Señales Sigma: margen, rolls y ajustes (2026-11-18)');
{
  const sg = require('../src/sigma_senales');
  const ls = require('../src/libro_senales');
  const sgG = require('../src/sigma_gestion');
  const calS = require('../src/calendario_nyse');
  const fsS = require('fs'), osS = require('os'), pathS = require('path');

  // Lectura
  const IC = '🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *SPX — SPX Dec 18 AM 7090/7100/7770/7780 Iron Condor*\n\n🟢 Compra 1× Put 7090 (dic 18 AM, 2026) @ $90.40\n🔴 Venta 1× Put 7100 (dic 18 AM, 2026) @ $92.00\n🔴 Venta 1× Call 7770 (dic 18 AM, 2026) @ $25.10\n🟢 Compra 1× Call 7780 (dic 18 AM, 2026) @ $22.50';
  let p = sg.parsearSenalSigma(IC, { autorJid: '13213201370@s.whatsapp.net' });
  chequear('"(dic 18 AM, 2026)" se lee: 4 patas SPX mensual (el IC de Luis del 18-nov)', p.ok && p.patas.length === 4 && p.patas[0].sym === 'SPX261218P07090000', JSON.stringify(p.patas.map((x) => x.sym)));
  const RUEDA = '📊 Roll CSP – AGNC\n\n🔁  Roll Short Put strike 8:\n\n📅 18 diciembre → 15 enero\n🎯 Mantengo strike 8\n💰 Crédito recibido: $12';
  p = sg.parsearSenalSigma(RUEDA, { mensajeAt: '2026-12-10T16:00:00Z', autorJid: '34605855722@s.whatsapp.net' });
  chequear('roll de rueda de Tarri: cierra la put de dic y abre la de enero del año siguiente',
    p.tipo === 'roll' && p.activo === 'AGNC' && p.cerrar[0].strike === 8 && p.cerrar[0].anio === 2026 && p.abrir[0].mes === 1 && p.abrir[0].anio === 2027 && p.netoPublicadoUsd === 12, JSON.stringify(p));
  p = sg.parsearSenalSigma('📊 Roll CC sobre Futuro Sintético – PFE\n\n🔁  Roll Short Call strike 26.5:\n\n📅 25 septiembre → 16 octubre\n🎯 Subo al strike 27\n💰 Débito pagado: $22', { mensajeAt: '2026-09-23T15:06:00Z' });
  chequear('roll de rueda con cambio de strike y débito', p.abrir[0].strike === 27 && p.netoPublicadoUsd === -22);
  p = sg.parsearSenalSigma('🚨📢 GESTIÓN, POSICIÓN DE HENRY\n\n🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *TSM — Bull Put Spread*\nES UN ROLL, NO ES UNA POSICIÓN NUEVA. \n🟢 Compra 1× Put 430 (ene 15, 2027) @ $46.30\n🔴 Venta 1× Put 440 (ene 15, 2027) @ $53.35');
  chequear('alerta con "ES UN ROLL" no es una entrada nueva: roll que cierra todo y abre 2 patas', p.tipo === 'roll' && p.cerrar === null && p.abrir.length === 2 && p.profe === 'Henry');
  chequear('"♻️ Roll de META" sin patas = gestión a interpretar', sg.parsearSenalSigma('♻️ Roll de META').tipo === 'gestion');
  const ag = sgG.aGestion({ es_gestion: true, activo: 'META', accion: 'roll', neto_usd: 153,
    cerrar: [{ tipo: 'P', strike: 640, dia: 20, mes: 11, anio: 2026, cantidad: 1, lado: 'comprada', precio: 24.83 },
             { tipo: 'P', strike: 650, dia: 20, mes: 11, anio: 2026, cantidad: 1, lado: 'vendida', precio: 32.4 }],
    abrir: [{ tipo: 'P', strike: 640, dia: 18, mes: 12, anio: 2026, cantidad: 1, lado: 'comprada', precio: 41.2 },
            { tipo: 'P', strike: 655, dia: 18, mes: 12, anio: 2026, cantidad: 1, lado: 'vendida', precio: 50.3 }] });
  chequear('lectura de la foto de Luis → patas con signo (vendida = -1)', ag.ok && ag.cerrar[1].q === -1 && ag.abrir[0].q === 1 && ag.netoPublicadoUsd === 153);

  // Libro con TastyTrade falso
  const dir = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'libro-senales-g-'));
  let reloj = new Date('2026-12-10T15:00:00Z');   // jueves 10:00 ET
  const Q = {
    AGNC261218P00008000: { bid: 0.22, ask: 0.24, mark: 0.23 },
    AGNC270115P00008000: { bid: 0.33, ask: 0.36, mark: 0.345 },
    SOFI261218P00016000: { bid: 0.50, ask: 0.54, mark: 0.52 },
  };
  let margenPorOrden = 250;
  const libro = ls.crearLibroSenales({ ventanaLimiteMin: 0,
    dataDir: dir, calendario: calS, ahora: () => reloj, capital: 1000,
    cotizar: async () => ({ q: Q }),
    dryRun: async (b) => ({ ok: true, fees: b.legs.length * 1.13, margen: margenPorOrden }),
    interpretar: async () => ({ ok: true, activo: 'SOFI', accion: 'cierre_parcial', netoPublicadoUsd: null,
                                cerrar: [{ tipo: 'P', strike: 16, dia: 18, mes: 12, anio: 2026, q: -1 }], abrir: [] }),
  });
  const SP = (tk, k, cred, riesgo) => `🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *${tk} — Short Put*\n\n🔴 Venta 1× Put ${k} (dic 18, 2026) @ $${cred}\n\n💰 *Crédito Neto:* $${Math.round(cred * 100)}\n\n📉 *Pérdida máx (riesgo):* $${riesgo}`;
  pruebasAsync.push((async () => {
    let r = await libro.procesarAlerta({ alertId: 'G1', mensajeAt: '2026-12-10T14:59:00Z', texto: SP('AGNC', 8, 0.23, 773), autorJid: '34605855722@s.whatsapp.net' });
    let res = await libro.resumen({ marcar: false });
    chequear('margin: el put vendido aparta el margen de TastyTrade ($250), no la pérdida máxima ($773)',
      r.estado === 'ABIERTA' && res.reservado === 250 && res.abiertas[0].margenFuente === 'tastytrade', `${r.estado} reservado ${res.reservado}`);
    chequear('tope 75%: con $1.000 de saldo se pueden comprometer $750', res.topeMargen === 750 && res.disponible === 500, `${res.topeMargen} ${res.disponible}`);
    margenPorOrden = 600;
    r = await libro.procesarAlerta({ alertId: 'G2', mensajeAt: '2026-12-10T14:59:30Z', texto: SP('SOFI', 16, 0.46, 1554), autorJid: '5491125371038@s.whatsapp.net' });
    chequear('señal que no cabe en el tope: rechazada por poder de compra', r.estado === 'RECHAZADA' && /poder de compra/.test(r.motivo), JSON.stringify(r));
    margenPorOrden = 300;
    r = await libro.procesarAlerta({ alertId: 'G3', mensajeAt: '2026-12-10T15:00:00Z', texto: SP('SOFI', 16, 0.46, 1554), autorJid: '5491125371038@s.whatsapp.net' });
    chequear('la misma señal con margen menor sí entra', r.estado === 'ABIERTA', JSON.stringify(r));

    // Roll de rueda sobre AGNC: cierra la de dic (recompra al ask 0.24) y abre la de ene (vende al bid 0.33)
    reloj = new Date('2026-12-10T16:00:00Z');
    margenPorOrden = 260;
    r = await libro.procesarAlerta({ alertId: 'G4', mensajeAt: '2026-12-10T16:00:00Z', texto: RUEDA, autorJid: '34605855722@s.whatsapp.net' });
    let L = libro._cargar();
    let t = L.trades.find((x) => x.activo === 'AGNC');
    chequear('el roll de Tarri se replica en el demo sobre la misma posición', r.estado === 'AJUSTE_DEMO' && t.patas.length === 1 && t.patas[0].sym === 'AGNC270115P00008000', JSON.stringify(r));
    // entrada 0.22 (bid) - 1.13; ajuste: (-0.24 + 0.33) * 100 - 1.13 - 1.13 = 6.74
    chequear('el ajuste guarda su efectivo (cruzando el spread, con comisiones)', t.ajustes[0].caja === 6.74 && ls.cajaDe(t) === 27.61, `${t.ajustes[0].caja} ${ls.cajaDe(t)}`);
    chequear('después del roll, el margen es el de la estructura nueva', t.margen === 260, `${t.margen}`);

    r = await libro.procesarAlerta({ alertId: 'G5', mensajeAt: '2026-12-10T16:05:00Z', texto: RUEDA.replace(/AGNC/g, 'UBER'), autorJid: '34605855722@s.whatsapp.net' });
    chequear('roll de una posición que no tenemos: se anota y no abre nada (decisión de Guillermo)', r.estado === 'ROLL_SIN_BASE', JSON.stringify(r));
    r = await libro.procesarAlerta({ alertId: 'G6', mensajeAt: '2026-12-10T16:06:00Z', texto: '♻️ Roll de META', imagenB64: 'AAAA', autorJid: '13213201370@s.whatsapp.net' });
    chequear('foto de roll de un activo que no tenemos: no gasta una lectura de Claude', r.estado === 'IGNORADA' || r.estado === 'ROLL_SIN_BASE', JSON.stringify(r));
    r = await libro.procesarAlerta({ alertId: 'G7', mensajeAt: '2026-12-10T16:10:00Z', texto: 'Cerré la put vendida de SOFI 16, ajuste de la posición', autorJid: '5491125371038@s.whatsapp.net' });
    L = libro._cargar();
    t = L.trades.find((x) => x.activo === 'SOFI' && x.estado !== 'rechazada');
    chequear('gestión en texto libre leída por Claude: cierre parcial que deja la posición sin patas = cerrada', r.estado === 'AJUSTE_CIERRA' && t.estado === 'cerrada', JSON.stringify(r));

    // Cierre final de AGNC con el CLOSED del profe: P&L = caja + cierre
    reloj = new Date('2026-12-11T16:00:00Z');
    r = await libro.procesarAlerta({ alertId: 'G8', mensajeAt: '2026-12-11T16:00:00Z', texto: '⚠️ CERRADO\n\n✅ AGNC 15 de enero 8 Short Put @ 50%\nCerrado a 0.30 de débito', autorJid: '34605855722@s.whatsapp.net' });
    L = libro._cargar();
    t = L.trades.find((x) => x.activo === 'AGNC');
    // cierre: recompra al ask 0.36 → 27.61 - 36 - 1.13 = -9.52
    chequear('el CLOSED cierra la posición rolada y el P&L suma entrada + roll + cierre', r.estado === 'CIERRE_DEMO' && t.pnlRealizado === -9.52, `${r.estado} ${t.pnlRealizado}`);

    // Llamada de margen: el margen usado supera el valor de la cuenta
    r = await libro.procesarAlerta({ alertId: 'G9', mensajeAt: '2026-12-11T16:01:00Z', texto: SP('AGNC', 8, 0.23, 773), autorJid: '34605855722@s.whatsapp.net' });
    margenPorOrden = 5000;
    const m = await libro.recalcularMargen();
    chequear('recalcular: si el margen de lo abierto supera el valor de la cuenta hay llamada de margen', m.llamada === true && m.usado === 5000, JSON.stringify(m));
    margenPorOrden = 10;
    r = await libro.procesarAlerta({ alertId: 'G10', mensajeAt: '2026-12-11T16:02:00Z', texto: SP('SOFI', 16, 0.46, 1554), autorJid: '5491125371038@s.whatsapp.net' });
    chequear('con llamada de margen no se abren señales nuevas', r.estado === 'RECHAZADA' && /llamada de margen/.test(r.motivo), JSON.stringify(r));

    // Rolls solo desde las 10:00 ET (cadena estable): uno publicado a las 9:45 espera y lo hace el tick de las 10:01
    reloj = new Date('2026-12-14T14:45:00Z');   // lunes 9:45 ET
    r = await libro.procesarAlerta({ alertId: 'G11', mensajeAt: '2026-12-14T14:45:00Z', texto: RUEDA, autorJid: '34605855722@s.whatsapp.net' });
    chequear('roll antes de las 10:00 ET: queda pendiente', r.estado === 'AJUSTE_PENDIENTE' && /10:00/.test(r.motivo), JSON.stringify(r));
    reloj = new Date('2026-12-14T15:01:00Z');   // 10:01 ET
    await libro.tick();
    L = libro._cargar();
    t = L.trades.find((x) => x.alertId === 'G9');
    chequear('a las 10:01 ET el tick ejecuta el roll pendiente', t.estado === 'abierta' && t.ajustes?.length === 1 && t.patas[0].sym === 'AGNC270115P00008000', `${t.estado} ${JSON.stringify(t.patas)}`);

    // Reprogramar una señal pendiente (el IC de Luis: después de las 10:00 ET)
    reloj = new Date('2026-12-14T22:00:00Z');   // lunes después del cierre
    r = await libro.procesarAlerta({ alertId: 'G12', mensajeAt: '2026-12-14T22:00:00Z', texto: SP('SOFI', 16, 0.46, 1554), autorJid: '5491125371038@s.whatsapp.net' });
    const rp = await libro.reprogramar(r.id, '2026-12-15T15:00:00Z', 'cadena estable');
    chequear('reprogramar: la pendiente queda desde las 10:00 y vence a las 10:30 ET', rp.ok && rp.venceAt === '2026-12-15T15:30:00.000Z', JSON.stringify(rp));
    reloj = new Date('2026-12-15T14:31:00Z');   // 9:31 ET
    await libro.tick();
    chequear('a las 9:31 ET la reprogramada todavía no entra', libro._cargar().trades.find((x) => x.id === r.id).estado === 'pendiente_entrada');
    reloj = new Date('2026-12-15T15:01:00Z');   // 10:01 ET
    await libro.tick();
    chequear('a las 10:01 ET la reprogramada entra', libro._cargar().trades.find((x) => x.id === r.id).estado === 'abierta');
    fsS.rmSync(dir, { recursive: true, force: true });
  })());
}

seccion('Señales Sigma: una foto con varios rolls (2026-11-19, "Gestion SOFI y MARA")');
{
  const sgG = require('../src/sigma_gestion');
  const ls = require('../src/libro_senales');
  const calS = require('../src/calendario_nyse');
  const fsS = require('fs'), osS = require('os'), pathS = require('path');
  const pata = (k, d, m, lado) => ({ tipo: 'P', strike: k, dia: d, mes: m, anio: 2026, cantidad: 1, lado, precio: null });
  const lectura = { gestiones: [
    { es_gestion: true, activo: 'SOFI', accion: 'roll', cerrar: [pata(16, 20, 11, 'vendida')], abrir: [pata(16, 18, 12, 'vendida')], neto_usd: 12 },
    { es_gestion: true, activo: 'MARA', accion: 'roll', cerrar: [pata(7, 20, 11, 'vendida')], abrir: [pata(7, 18, 12, 'vendida')], neto_usd: 41 },
  ] };
  const g = sgG.aGestiones(lectura);
  chequear('el intérprete devuelve las dos gestiones de la foto (SOFI y MARA)', g.ok && g.gestiones.length === 2 && g.gestiones[1].activo === 'MARA' && g.gestiones[1].netoPublicadoUsd === 41, JSON.stringify(g));
  chequear('el esquema pide una lista de gestiones', sgG.ESQUEMA.properties.gestiones.type === 'array');
  chequear('lectura sin gestiones = no es gestión', sgG.aGestiones({ gestiones: [] }).ok === false);
  chequear('la forma vieja (una sola gestión) se sigue aceptando', sgG.aGestiones(lectura.gestiones[0]).gestiones.length === 1);

  const dir = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'libro-senales-m-'));
  let reloj = new Date('2026-11-12T17:00:00Z');
  const Q = {
    SOFI261120P00016000: { bid: 2.30, ask: 2.36 }, SOFI261218P00016000: { bid: 2.48, ask: 2.52 },
    MARA261120P00007000: { bid: 0.70, ask: 0.72 }, MARA261218P00007000: { bid: 1.13, ask: 1.16 },
  };
  const libro = ls.crearLibroSenales({ ventanaLimiteMin: 0,
    dataDir: dir, calendario: calS, ahora: () => reloj, capital: 10000,
    cotizar: async () => ({ q: Q }),
    dryRun: async (b) => ({ ok: true, fees: b.legs.length * 1.13, margen: 300 }),
    interpretar: async () => sgG.aGestiones(lectura),
  });
  const SP = (tk, k, cred, riesgo) => `🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *${tk} — Short Put*\n\n🔴 Venta 1× Put ${k} (nov 20, 2026) @ $${cred}\n\n💰 *Crédito Neto:* $${Math.round(cred * 100)}\n\n📉 *Pérdida máx (riesgo):* $${riesgo}`;
  pruebasAsync.push((async () => {
    await libro.procesarAlerta({ alertId: 'M1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('SOFI', 16, 2.30, 1370), autorJid: '5491125371038@s.whatsapp.net' });
    await libro.procesarAlerta({ alertId: 'M2', mensajeAt: '2026-11-12T16:59:30Z', texto: SP('MARA', 7, 0.70, 630), autorJid: '5491125371038@s.whatsapp.net' });
    reloj = new Date('2026-11-19T20:58:00Z');   // jueves 15:58 ET
    const r = await libro.procesarAlerta({ alertId: 'M3', mensajeAt: '2026-11-19T20:57:00Z', texto: 'Gestion SOFI y MARA', imagenB64: 'AAAA', autorJid: '5491125371038@s.whatsapp.net' });
    const res = await libro.resumen({ marcar: false });
    const sofi = res.abiertas.find((t) => t.activo === 'SOFI'), mara = res.abiertas.find((t) => t.activo === 'MARA');
    chequear('foto con dos rolls: se aplican los dos (SOFI y MARA pasan a dic-18)',
      sofi?.patas[0].sym === 'SOFI261218P00016000' && mara?.patas[0].sym === 'MARA261218P00007000', `${r.motivo} | ${sofi?.patas[0].sym} ${mara?.patas[0].sym}`);
    chequear('el resultado detalla cada gestión', Array.isArray(r.gestiones) && r.gestiones.length === 2 && /MARA/.test(r.motivo), JSON.stringify(r));
    chequear('cada roll guarda el neto que publicó el profe', mara?.ajustes?.[0]?.netoPublicadoUsd === 41 && sofi?.ajustes?.[0]?.netoPublicadoUsd === 12);
  })());
}

seccion('Señales Sigma: vencimientos (liquidación al intrínseco, 2026-11-19)');
{
  const ls = require('../src/libro_senales');
  const calS = require('../src/calendario_nyse');
  const fsS = require('fs'), osS = require('os'), pathS = require('path');
  const nuevoLibro = (precios, avisos) => {
    const dir = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'libro-senales-v-'));
    const st = { reloj: new Date('2026-11-12T17:00:00Z'), pedidos: [] };
    const Q = {
      MARA261120P00007000: { bid: 0.70, ask: 0.72 }, MARA261218P00007000: { bid: 1.13, ask: 1.16 },
      SOFI261120P00016000: { bid: 1.00, ask: 1.04 },
      SPXW261120C07385000: { bid: 2.90, ask: 3.00 }, SPXW261120C07395000: { bid: 2.35, ask: 2.45 },
      SPXW261120P07035000: { bid: 9.30, ask: 9.40 }, SPXW261120P07025000: { bid: 8.40, ask: 8.50 },
    };
    st.libro = ls.crearLibroSenales({ ventanaLimiteMin: 0,
      dataDir: dir, calendario: calS, ahora: () => st.reloj, capital: 10000,
      cotizar: async () => ({ q: Q }),
      dryRun: async (b) => ({ ok: true, fees: b.legs.length * 1.13, margen: 300 }),
      avisar: (m, t) => avisos.push({ m, t }),
      precioSubyacente: async (activo, o) => { st.pedidos.push({ activo, ...o }); return precios[`${activo}|${o.fuente}`] != null ? { precio: precios[`${activo}|${o.fuente}`] } : null; },
    });
    return st;
  };
  const SP = (tk, k, cred, riesgo, vto = 'nov 20, 2026') => `🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *${tk} — Short Put*\n\n🔴 Venta 1× Put ${k} (${vto}) @ $${cred}\n\n💰 *Crédito Neto:* $${Math.round(cred * 100)}\n\n📉 *Pérdida máx (riesgo):* $${riesgo}`;
  const IC_PM = '🔔 *Alerta de Opción — Sigma Trade*\n*Vencimiento PM*\n\n📌 *SPX — SPX Nov 20 7385/7395/7035/7025 Iron Condor*\n\n🔴 Venta 1× Call 7385 (nov 20, 2026) @ $2.95\n🟢 Compra 1× Call 7395 (nov 20, 2026) @ $2.40\n🔴 Venta 1× Put 7035 (nov 20, 2026) @ $9.35\n🟢 Compra 1× Put 7025 (nov 20, 2026) @ $8.45\n\n💰 *Crédito Neto:* $145.00\n\n📉 *Pérdida máx (riesgo):* $855.00';
  const FACU = '5491125371038@s.whatsapp.net', LUIS = '13213201370@s.whatsapp.net';

  pruebasAsync.push((async () => {
    // 1) Short puts: MARA fuera del dinero, SOFI dentro (asignación en real); IC SPXW fuera del dinero
    const avisos = [];
    const v = nuevoLibro({ 'MARA|last': 9.10, 'SOFI|last': 15.00, 'SPX|last': 7200 }, avisos);
    await v.libro.procesarAlerta({ alertId: 'V1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('MARA', 7, 0.70, 630), autorJid: FACU });
    await v.libro.procesarAlerta({ alertId: 'V2', mensajeAt: '2026-11-12T16:59:10Z', texto: SP('SOFI', 16, 1.00, 1500), autorJid: FACU });
    await v.libro.procesarAlerta({ alertId: 'V3', mensajeAt: '2026-11-12T16:59:20Z', texto: IC_PM, autorJid: LUIS });
    let res = await v.libro.resumen({ marcar: false });
    chequear('vencimientos: entran las tres posiciones de prueba', res.abiertas.length === 3, String(res.abiertas.length));

    v.reloj = new Date('2026-11-20T20:59:00Z');   // viernes 15:59 ET: todavía no
    let r = await v.libro.liquidarVencimientos();
    chequear('antes de las 16:05 ET del vencimiento no se liquida nada', r.length === 0, JSON.stringify(r));

    v.reloj = new Date('2026-11-20T21:06:00Z');   // viernes 16:06 ET
    r = await v.libro.liquidarVencimientos();
    res = await v.libro.resumen({ marcar: false });
    const h = (a) => res.historial.find((t) => t.activo === a);
    chequear('a las 16:05 ET se liquidan las tres (todas vencían hoy)', r.length === 3 && res.abiertas.length === 0, JSON.stringify(r));
    chequear('se pide el precio de cierre (last) del mismo día', v.pedidos.every((x) => x.fuente === 'last' && x.fecha === '2026-11-20'), JSON.stringify(v.pedidos));
    const mara = h('MARA');
    chequear('MARA put 7 con MARA en 9.10: vence en 0 y se queda con todo el crédito menos comisiones',
      mara.estado === 'cerrada' && mara.salida.porVencimiento && mara.pnlRealizado === Math.round((mara.entrada.precio * 100 - mara.entrada.fees) * 100) / 100, JSON.stringify(mara.salida) + ' ' + mara.pnlRealizado);
    const sofi = h('SOFI'), ajS = sofi.ajustes.find((a) => a.accion === 'vencimiento');
    chequear('SOFI put 16 con SOFI en 15: dentro del dinero, vale 1.00 → la caja baja $100',
      ajS.caja === -100 && ajS.vencimiento[0].intrinseco === 1 && ajS.vencimiento[0].asignacion === true, JSON.stringify(ajS));
    chequear('SOFI: el P&L = crédito − comisiones − $100 de intrínseco', sofi.pnlRealizado === Math.round((sofi.entrada.precio * 100 - sofi.entrada.fees - 100) * 100) / 100, String(sofi.pnlRealizado));
    chequear('el aviso de SOFI advierte la asignación de 100 acciones', avisos.some((a) => /SOFI/.test(a.m) && /ASIGNACIÓN de 100 acciones/.test(a.m)));
    const ic = h('SPX'), ajI = ic.ajustes.find((a) => a.accion === 'vencimiento');
    chequear('IC SPXW con SPX en 7200 (entre los cortos): las 4 patas vencen en 0, sin asignación (efectivo)',
      ajI.vencimiento.length === 4 && ajI.vencimiento.every((d) => d.intrinseco === 0 && !d.asignacion) && ic.estado === 'cerrada', JSON.stringify(ajI.vencimiento));
    r = await v.libro.liquidarVencimientos();
    chequear('liquidar dos veces no hace nada la segunda', r.length === 0);

    // 2) IC dentro del dinero por el lado put: SPX en 7030 → put 7035 vale 5, put 7025 vale 0 → −$500
    const a2 = [];
    const v2 = nuevoLibro({ 'SPX|last': 7030 }, a2);
    await v2.libro.procesarAlerta({ alertId: 'W1', mensajeAt: '2026-11-12T16:59:20Z', texto: IC_PM, autorJid: LUIS });
    v2.reloj = new Date('2026-11-20T21:06:00Z');
    await v2.libro.liquidarVencimientos();
    let res2 = await v2.libro.resumen({ marcar: false });
    const aj2 = res2.historial[0].ajustes.find((a) => a.accion === 'vencimiento');
    chequear('IC con SPX en 7030: la put corta 7035 vale 5 → caja −$500, la larga 7025 vence en 0', aj2.caja === -500 && aj2.netoCierre === -5, JSON.stringify(aj2));

    // 3) Roll pendiente que no alcanzó a hacerse: se cancela y la pata se liquida
    const a3 = [];
    const v3 = nuevoLibro({ 'MARA|last': 6.50 }, a3);
    await v3.libro.procesarAlerta({ alertId: 'X1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('MARA', 7, 0.70, 630), autorJid: FACU });
    v3.reloj = new Date('2026-11-20T01:00:00Z');   // jueves de noche: mercado cerrado, el roll queda pendiente
    await v3.libro.procesarAlerta({ alertId: 'X2', mensajeAt: '2026-11-19T20:57:00Z', autorJid: FACU,
      texto: 'Roll CSP – MARA\nRoll Short Put strike 7\n📅 20 de noviembre → 18 de diciembre\nCrédito recibido: $41' });
    let res3 = await v3.libro.resumen({ marcar: false });
    chequear('el roll de MARA queda pendiente con el mercado cerrado', res3.abiertas[0].estado === 'pendiente_ajuste');
    v3.reloj = new Date('2026-11-20T21:06:00Z');
    await v3.libro.liquidarVencimientos();
    res3 = await v3.libro.resumen({ marcar: false });
    const t3 = res3.historial[0];
    chequear('vencimiento con roll pendiente: el roll se anota como no ejecutado y la put 7 (MARA 6.50) se liquida a 0.50',
      t3.estado === 'cerrada' && t3.ajustes.some((a) => a.estado === 'no_ejecutado') && t3.ajustes.find((a) => a.accion === 'vencimiento').caja === -50,
      JSON.stringify(t3.ajustes));

    // 4) Qué precio usa según cuándo corre
    const a4 = [];
    const v4 = nuevoLibro({ 'MARA|prev-close': 9, 'MARA|last': 9 }, a4);
    await v4.libro.procesarAlerta({ alertId: 'Y1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('MARA', 7, 0.70, 630), autorJid: FACU });
    v4.reloj = new Date('2026-11-23T15:00:00Z');   // lunes 10:00 ET: hubo una sesión desde el viernes
    await v4.libro.liquidarVencimientos();
    chequear('el lunes (una sesión después) se usa el cierre anterior (prev-close)', v4.pedidos[0]?.fuente === 'prev-close', JSON.stringify(v4.pedidos));
    const a5 = [];
    const v5 = nuevoLibro({ 'MARA|last': 9 }, a5);
    await v5.libro.procesarAlerta({ alertId: 'Z1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('MARA', 7, 0.70, 630), autorJid: FACU });
    v5.reloj = new Date('2026-11-21T15:00:00Z');   // sábado: no ha habido otra sesión
    await v5.libro.liquidarVencimientos();
    chequear('el sábado se usa el último precio (no hubo sesión desde el viernes)', v5.pedidos[0]?.fuente === 'last', JSON.stringify(v5.pedidos));
    const a6 = [];
    const v6 = nuevoLibro({}, a6);
    await v6.libro.procesarAlerta({ alertId: 'Q1', mensajeAt: '2026-11-12T16:59:00Z', texto: SP('MARA', 7, 0.70, 630), autorJid: FACU });
    v6.reloj = new Date('2026-11-24T15:00:00Z');   // martes: dos sesiones después, sin dato confiable
    let r6 = await v6.libro.liquidarVencimientos();
    let res6 = await v6.libro.resumen({ marcar: false });
    chequear('dos sesiones después no se adivina: queda abierta y avisa para revisar a mano',
      r6.length === 0 && res6.abiertas.length === 1 && a6.some((a) => /no se pudo liquidar sola/.test(a.m)), JSON.stringify(a6));
  })());
}

seccion('Señales Sigma: SPX PM y cierres a decisión de Guillermo (2026-11-19)');
{
  const sg = require('../src/sigma_senales');
  const ls = require('../src/libro_senales');
  const dc = require('../src/decision_cierre');
  const calS = require('../src/calendario_nyse');
  const fsS = require('fs'), osS = require('os'), pathS = require('path');

  // La alerta real del IC de Luis del 19-nov: "Vencimiento PM" y fecha del tercer viernes (nov 20) → SPXW, no SPX AM.
  const IC_PM = '🔔 *Alerta de Opción — Sigma Trade*\n*Vencimiento PM* *Overnight*\n\n📌 *SPX — SPX Nov 20 7385/7395/7035/7025 Iron Condor*\n\n──────────\n🔴 Venta 1× Call 7385 (nov 20, 2026) @ $2.95\n🟢 Compra 1× Call 7395 (nov 20, 2026) @ $2.40\n🔴 Venta 1× Put 7035 (nov 20, 2026) @ $9.35\n🟢 Compra 1× Put 7025 (nov 20, 2026) @ $8.45\n\n💰 *Crédito Neto:* $145.00\n\n📉 *Pérdida máx (riesgo):* $855.00';
  let p = sg.parsearSenalSigma(IC_PM, { autorJid: '13213201370@s.whatsapp.net' });
  chequear('"Vencimiento PM" en el tercer viernes = SPXW (el IC de Luis del 19-nov)', p.ok && p.patas.every((x) => x.sym.startsWith('SPXW261120')), JSON.stringify(p.patas.map((x) => x.sym)));
  chequear('el precio de cada pata se sigue leyendo con el grupo AM/PM nuevo', p.patas[0].precio === 2.95 && p.patas[3].precio === 8.45, JSON.stringify(p.patas.map((x) => x.precio)));
  chequear('"(dic 18 AM, 2026)" sigue siendo SPX mensual', sg.parsearSenalSigma(IC_PM.replace('*Vencimiento PM* *Overnight*\n', '').replace(/\(nov 20, 2026\)/g, '(dic 18 AM, 2026)')).patas[0].sym === 'SPX261218C07385000');
  chequear('"(nov 20 PM, 2026)" en la pata = SPXW', sg.parsearSenalSigma(IC_PM.replace('*Vencimiento PM* *Overnight*\n', '').replace(/\(nov 20, 2026\)/g, '(nov 20 PM, 2026)')).patas[0].sym === 'SPXW261120C07385000');

  // Regla del 30%: solo cuando el nuestro es PEOR que el del profe
  let ev = ls.compararConProfe({ precio: 0.60, efecto: 'debito' }, -1.15);
  chequear('IC SPX: profe débito 0.60, nosotros 1.15 → 92% peor', ev.pct === 0.917 && ev.peor === 0.55, JSON.stringify(ev));
  ev = ls.compararConProfe({ precio: 0.10, efecto: 'debito' }, -0.12);
  chequear('SPY: profe 0.10, nosotros 0.12 → 20%, no llega al 30%', ev.pct === 0.2, JSON.stringify(ev));
  ev = ls.compararConProfe({ precio: 0.58, efecto: 'credito' }, 0.38);
  chequear('WMT: profe cobró 0.58, nosotros 0.38 → 34% peor', ev.pct === 0.345, JSON.stringify(ev));
  chequear('si nuestro cierre es mejor que el del profe, 0%', ls.compararConProfe({ precio: 0.71, efecto: 'credito' }, 0.80).pct === 0);

  const dir = fsS.mkdtempSync(pathS.join(osS.tmpdir(), 'libro-senales-d-'));
  let reloj = new Date('2026-11-19T19:57:54Z');   // jueves 14:57 ET
  const S = (k, t) => `SPXW261120${t}0${k}000`;
  const Q = {
    [S(7385, 'C')]: { bid: 2.90, ask: 3.00 }, [S(7395, 'C')]: { bid: 2.35, ask: 2.45 },
    [S(7035, 'P')]: { bid: 9.30, ask: 9.40 }, [S(7025, 'P')]: { bid: 8.40, ask: 8.50 },
  };
  const pedidas = [];
  const libro = ls.crearLibroSenales({ ventanaLimiteMin: 0,
    dataDir: dir, calendario: calS, ahora: () => reloj,
    cotizar: async () => ({ q: Q }),
    dryRun: async () => ({ ok: true, fees: 6.88, margen: 1000 }),
    pedirDecision: async (t, o) => { pedidas.push({ t, ...o }); },
  });
  pruebasAsync.push((async () => {
    let r = await libro.procesarAlerta({ alertId: 'D1', mensajeAt: '2026-11-19T19:57:22Z', texto: IC_PM, autorJid: '13213201370@s.whatsapp.net' });
    chequear('el IC PM entra al demo con las patas SPXW', r.estado === 'ABIERTA', JSON.stringify(r));
    // Al cierre del profe la cadena se abrió: recomprar cuesta 1.15 (el profe cerró a 0.60)
    Object.assign(Q[S(7385, 'C')], { bid: 0.50, ask: 0.70 }); Object.assign(Q[S(7395, 'C')], { bid: 0.15, ask: 0.20 });
    Object.assign(Q[S(7035, 'P')], { bid: 0.60, ask: 0.90 }); Object.assign(Q[S(7025, 'P')], { bid: 0.30, ask: 0.40 });
    reloj = new Date('2026-11-19T20:59:13Z');
    const CIERRE = '⚠️ CERRADO\n(Compartido en 19 nov)\n\n✅ SPX Nov 20 7385/7395/7035/7025 Iron Condor @ 58.62%\nCerrado a 0.60 de débito\n\nGanancia de $85 por posición';
    r = await libro.procesarAlerta({ alertId: 'D2', mensajeAt: '2026-11-19T20:58:52Z', texto: CIERRE, autorJid: '13213201370@s.whatsapp.net' });
    let t = libro._cargar().trades[0];
    chequear('cierre 92% peor que el del profe: NO cierra, queda a decisión de Guillermo', r.estado === 'CIERRE_A_DECISION' && t.estado === 'pendiente_decision', JSON.stringify(r));
    chequear('se pide la decisión una vez, con la clave del link', pedidas.length === 1 && /^[0-9a-f]{32}$/.test(pedidas[0].clave) && !pedidas[0].t.decision.clave);
    chequear('la decisión guarda los dos precios y el P&L de cada uno', t.decision.profe === -0.6 && t.decision.nuestro === -1.15 && t.decision.pnlProfeUsd === 85, JSON.stringify(t.decision));
    const res = await libro.resumen({ marcar: false });
    chequear('la pantalla pública no muestra la clave del link', !JSON.stringify(res).includes(pedidas[0].clave) && res.decisiones.length === 1);
    chequear('el link mal firmado no ve nada', !(await libro.verDecision(t.id, 'f'.repeat(32))).ok);
    let w = await libro.tomarAvisosWs();
    chequear('la cola de WhatsApp entrega el aviso una sola vez', w.length === 1 && w[0].tipo === 'decision' && (await libro.tomarAvisosWs()).length === 0);
    const txt = dc.textoDecision(w[0].trade, dc.linkDecision('https://x.app', t.id, w[0].clave));
    chequear('el WhatsApp dice profe vs nosotros y lleva el link', /0\.60 de débito/.test(txt) && /1\.15 de débito/.test(txt) && txt.includes(`/api/libros/senales/decidir/${t.id}?c=${w[0].clave}`), txt);
    const pg = dc.paginaDecision(await libro.verDecision(t.id, pedidas[0].clave), { id: t.id, clave: pedidas[0].clave });
    chequear('la página del link trae los botones Cerrar ahora y Mantener (POST)', /method="post"/.test(pg) && /Cerrar ahora/.test(pg) && /Mantener abierta/.test(pg));
    // Tick sin decisión: no cierra solo
    reloj = new Date('2026-11-19T21:00:00Z');
    await libro.tick();
    chequear('sin clic, el tick no la cierra', libro._cargar().trades[0].estado === 'pendiente_decision');
    // Recordatorio: al día siguiente a las 15:30 ET
    reloj = new Date('2026-11-20T15:00:00Z'); await libro.tick();
    chequear('a las 10:00 ET del día siguiente todavía no recuerda', pedidas.length === 1);
    reloj = new Date('2026-11-20T20:31:00Z'); await libro.tick(); await libro.tick();
    chequear('a las 15:31 ET recuerda una sola vez (correo + WhatsApp)', pedidas.length === 2 && pedidas[1].recordatorio === true && (await libro.tomarAvisosWs()).length === 1);
    // Mantener y luego cerrar con el mismo link
    r = await libro.decidir(t.id, pedidas[0].clave, 'mantener');
    chequear('Mantener: la posición vuelve a abierta', r.ok && libro._cargar().trades[0].estado === 'abierta', JSON.stringify(r));
    r = await libro.decidir(t.id, 'a'.repeat(32), 'cerrar');
    chequear('cerrar con otra clave: rechazado', !r.ok);
    r = await libro.decidir(t.id, pedidas[0].clave, 'cerrar');
    t = libro._cargar().trades[0];
    chequear('Cerrar ahora (aunque sea peor): cierra al precio del momento', r.ok && r.estado === 'CERRADA' && t.estado === 'cerrada' && t.salida.precio === -1.15, JSON.stringify(r));
    r = await libro.decidir(t.id, pedidas[0].clave, 'cerrar');
    chequear('el link ya usado no cierra dos veces', !r.ok);

    // SPY: diferencia del 20% → cierra solo, sin preguntar
    const BPS = '🔔 *Alerta de Opción — Sigma Trade*\n\n📌 *SPY — SPY Nov 23 719/718 Bull Put Spread*\n\n🔴 Venta 1× Put 719 (nov 23, 2026) @ $3.285\n🟢 Compra 1× Put 718 (nov 23, 2026) @ $3.065\n\n💰 *Crédito Neto:* $22.00\n\n📉 *Pérdida máx (riesgo):* $78.00';
    Q.SPY261123P00719000 = { bid: 3.25, ask: 3.30 }; Q.SPY261123P00718000 = { bid: 3.05, ask: 3.07 };
    reloj = new Date('2026-11-20T15:10:00Z');
    await libro.procesarAlerta({ alertId: 'D3', mensajeAt: '2026-11-20T15:09:00Z', texto: BPS, autorJid: '13213201370@s.whatsapp.net' });
    Q.SPY261123P00719000 = { bid: 0.20, ask: 0.22 }; Q.SPY261123P00718000 = { bid: 0.10, ask: 0.12 };
    r = await libro.procesarAlerta({ alertId: 'D4', mensajeAt: '2026-11-20T16:00:00Z', texto: '⚠️ CERRADO\n\n✅ SPY Nov 23 719/718 Bull Put Spread @ 54.55%\nCerrado a 0.10 de débito\n\nGanancia de $12 por posición', autorJid: '13213201370@s.whatsapp.net' });
    chequear('diferencia de 20% (SPY): cierra solo, sin pedir decisión', r.estado === 'CIERRE_DEMO' && pedidas.length === 2, JSON.stringify(r));
    fsS.rmSync(dir, { recursive: true, force: true });
  })());
}

seccion('Gamma propia minuto a minuto (src/gamma_propia.js, 2026-11-28)');
{
  const { calcular } = require('../src/gamma_propia');
  // cadena sintética: calls con volumen arriba del spot, puts abajo → gamma positiva arriba, negativa abajo
  const mk = (k, vc, vp) => ({ strike: k, call: { gamma: 0.004, iv: 16, volume: vc, oi: vc }, put: { gamma: 0.004, iv: 16, volume: vp, oi: vp } });
  const exp = { expiry: '2026-11-30', strikes: [] };
  for (let k = 6950; k <= 7450; k += 5) exp.strikes.push(mk(k, k >= 7200 ? (k === 7300 ? 9000 : 1500) : 200, k < 7200 ? (k === 7100 ? 9000 : 1500) : 200));
  const T = 390 / (365 * 24 * 60), t = Date.UTC(2026, 10, 30, 16, 0);
  const r = calcular(exp, 7200, T, [], t);
  chequear('el flip cae cerca del cambio de calls a puts (7200)', r.flip != null && Math.abs(r.flip - 7200) <= 15, String(r.flip));
  chequear('Mayor + = 7300 y Mayor − = 7100', r.pos === 7300 && r.neg === 7100, `${r.pos} / ${r.neg}`);
  chequear('dominantes = los dos imanes, separados ≥ 10 pts', r.dom.length === 2 && r.dom.includes(7300) && r.dom.includes(7100), JSON.stringify(r.dom));
  const c = new Map(r.conv);
  chequear('convexidad: resorte arriba del flip, tobogán abajo', c.get(7300) > 0 && c.get(7100) < 0, `${c.get(7300)} / ${c.get(7100)}`);
  const prev = { t: t - 5 * 60000, perfil: r.perfil.map(([k, v, o]) => [k, k === 7250 ? v - 0.3 : v, o]) };
  const r2 = calcular(exp, 7200, T, [prev], t);
  chequear('max change de 5 min detecta el strike que cambió', r2.mc[5] && r2.mc[5][0] === 7250 && Math.abs(r2.mc[5][1] - 0.3) < 1e-6, JSON.stringify(r2.mc));
  chequear('sin lectura de hace 1 min no inventa el max change de 1 min', !r2.mc[1], JSON.stringify(r2.mc));
  const viejo = { t: t - 40 * 60000, perfil: prev.perfil };
  chequear('un hueco largo (servidor reiniciado) no se usa como "hace 15 min"', !calcular(exp, 7200, T, [viejo], t).mc[15]);
}

seccion('Libro Futuros fondeo en la Demo Tasty (src/filas_fondeo.js, 2026-12-08)');
{
  const { filasFondeo, isoSesion } = require('../src/filas_fondeo');
  chequear('Fondeo: desde las 6 pm la hora es del día anterior del reloj', isoSesion('2026-12-08', '18:35') === '2026-12-07T23:35:00.000Z' && isoSesion('2026-12-08', '10:00') === '2026-12-08T15:00:00.000Z');
  const x = filasFondeo({ config: { saldoInicial: 50000, comision: 1.9 }, cuentas: [
    { id: 'A', dias: [{ fecha: '2026-12-07', operaciones: [{ hora: '19:00', horaSalida: '19:20', lado: 'V', tt: 15, orden: 1, entrada: 7300, salida: 7290, contratos: 6, contratosCerrados: 6, usd: 288.6, motivo: 'meta' }] }],
      hoy: { fecha: '2026-12-08', operaciones: [], abiertas: [{ hora: '10:30', lado: 'C', tt: 5, orden: 1, entrada: 7250, contratos: 6, usd: 45, stop: 7230, meta: 7260 }] } },
    { id: 'D', dias: [], hoy: null }] });
  chequear('Fondeo: una fila por operación, grupo = cuenta, día de sesión y capital 2.000 por cuenta (el drawdown, 16-dic)',
    x.filas.length === 2 && x.filas[0].grupo === 'A · PB-15' && x.filas[0].dia === '2026-12-07' && x.filas[0].comisiones === 11.4 && x.capital === 4000 && x.capitalCuenta === 2000 && x.saldo === 4288.6);
  chequear('Fondeo: la posición abierta sale con latente y sin neto', x.filas[1].estado === 'abierto' && x.filas[1].latente === 45 && x.filas[1].neto === null);
}

seccion('Libro US500 futuros (src/us500_demo.js, 2026-12-03)');
{
  const { simularDia, filasUs500, isoNY, CONFIG } = require('../src/us500_demo');
  chequear('US500: hora de NY a UTC en invierno (EST, +5 h)', isoNY('2026-12-03', '10:46') === '2026-12-03T15:46:00.000Z');
  chequear('US500: hora de NY a UTC en verano (EDT, +4 h)', isoNY('2026-07-06', '10:46') === '2026-07-06T14:46:00.000Z');
  chequear('US500: un día sin velas no inventa trades', simularDia(15, '2026-12-03', [], [], { completo: true, cierreMin: 960 }).trades.length === 0);
  chequear('US500: reglas de A y B (6 contratos, stop 20, mitad +8/+5, resto +12/+10, $5/pt, comisión 1,90)',
    CONFIG.contratos === 6 && CONFIG.stopPts === 20 && CONFIG.mitadPorTT[15] === 8 && CONFIG.mitadPorTT[5] === 5 && CONFIG.metaPorTT[15] === 12 && CONFIG.metaPorTT[5] === 10 && CONFIG.usdPunto === 5 && CONFIG.comision === 1.9);
  const f = filasUs500({ lista: [
    { fecha: '2026-12-03', sub: '15m', hora: '10:46', horaSalida: '11:00', lado: 'V', entrada: 7370.88, salida: 7386.28, contratos: 6, usd: -473.4, motivo: 'stop móvil', senal: '10:44', estado: 'cerrada' },
    { fecha: '2026-12-03', sub: '5m', hora: '11:20', lado: 'C', entrada: 7390, contratos: 6, usd: 30, stop: 7370, mitad: 7395, meta: 7400, senal: '11:18', estado: 'abierta' }] });
  chequear('US500: filas para las hojas (cerrada con neto y comisión; abierta con latente y sin neto)',
    f[0].estado === 'cerrado' && f[0].neto === -473.4 && f[0].comisiones === 11.4 && f[0].cerradaAt === '2026-12-03T16:00:00.000Z' && f[1].estado === 'abierto' && f[1].neto === null && f[1].latente === 30);
  // 4-dic: reiniciado de cero. Un archivo guardado con otro inicio se descarta
  const fs2 = require('fs'), os2 = require('os'), path2 = require('path');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'us500-'));
  fs2.writeFileSync(path2.join(dir, 'us500_demo.json'), JSON.stringify({ inicio: '2026-12-03', dias: [{ fecha: '2026-12-03', sub: {} }] }));
  const { Us500Demo } = require('../src/us500_demo');
  const u = new Us500Demo({ calendario: {}, dataDir: dir, velasDe: async () => [], previas: async () => null, log: () => {} });
  chequear('US500: arranca de cero el 4-dic con $10.000 (lo guardado con otro inicio se descarta)', CONFIG.inicio === '2026-12-04' && CONFIG.capital === 10000 && u.estado.dias.length === 0 && u.estado.inicio === '2026-12-04');
}

seccion('Niveles de Alejandro para Discord data (src/niveles_alejandro.js, 22-dic)');
{
  const na = require('../src/niveles_alejandro');
  const fsN = require('fs'), osN = require('os'), pathN = require('path');
  const c = na.nivelesDeTexto('*Nivel de control alrededor del 7346 ( No debe traspasar al alza )*');
  chequear('NIVELES ALE: «Nivel de control 7346 … al alza» es control bajista', c.length === 1 && c[0].precio === 7346 && c[0].tipo === 'control' && c[0].direccion === 'BEARISH');
  chequear('NIVELES ALE: «zona del 7317,13 … Nivel Diario» lee 7317.13 Nivel Diario', JSON.stringify(na.nivelesDeTexto('_Aguardando que info muestre el precio en la zona del 7317,13; que tambien es un Nivel Diario_').map((n) => [n.precio, n.etiqueta])) === '[[7317.13,"Nivel Diario"]]');
  chequear('NIVELES ALE: «7.317» con punto de miles es 7317', na.nivelesDeTexto('zona de decisión entre los 7.317 y los 7.350').map((n) => n.precio).join() === '7317,7350');
  chequear('NIVELES ALE: un mensaje sin número no da niveles', na.nivelesDeTexto('Familia recuerden los Niveles').length === 0);
  chequear('NIVELES ALE: la foto se reconoce por «Niveles estructurales»', na.esFotoNiveles('*_Los Niveles estructurales para el día de hoy_*') && !na.esFotoNiveles('Entrada alcista en Nivel'));
  const tmp = fsN.mkdtempSync(pathN.join(osN.tmpdir(), 'nivale-'));
  na.guardar(tmp, '2026-12-21', [{ precio: 7317.13, etiqueta: 'Evalue Entrada' }], { fuente: 'foto', alertId: 'a1', mensajeAt: '2026-12-21T17:01:27Z' });
  na.guardar(tmp, '2026-12-21', [{ precio: 7317.13, etiqueta: 'Evalue Entrada' }], { fuente: 'foto', alertId: 'a1' });
  const e = na.estado(tmp, '2026-12-22');
  chequear('NIVELES ALE: el día sin foto muestra los de la última foto, con su fecha', e.items.length === 1 && e.items[0].deFecha === '2026-12-21');
  chequear('NIVELES ALE: el mismo mensaje no se guarda dos veces', na.estado(tmp, '2026-12-21').items.length === 1);
}
seccion('Avisos de las señales de noche de Asia y Londres (src/avisos_noche.js, 28-dic)');
{
  const an = require('../src/avisos_noche');
  const fsA = require('fs'), pathA = require('path');
  chequear('SEÑALES NOCHE: Asia de 7 pm a 3 am NY, Londres de 3 a 9:30 am; fuera de eso, nada',
    an.sesionDe('19:00') === 'Asia' && an.sesionDe('23:59') === 'Asia' && an.sesionDe('02:58') === 'Asia' && an.sesionDe('03:00') === 'Londres'
    && an.sesionDe('09:28') === 'Londres' && an.sesionDe('09:30') === null && an.sesionDe('18:42') === null && an.sesionDe('12:00') === null && an.sesionDe('x') === null);
  const s = (o) => ({ tt: 5, lado: 'V', ms: 110, hm: '19:48', c: 7476.25, orden: 1, reentrada: false, noche: true, madura: false, ...o });
  const lista = [
    s({}),                                                                   // primera de 5 min en Asia → se avisa
    s({ tt: 15, lado: 'C', ms: 586, hm: '03:46', c: 7480 }),                 // primera de 15 min en Londres → se avisa
    s({ ms: 124, hm: '20:02', orden: 2, reentrada: true }),                  // reentrada → no
    s({ ms: 44, hm: '18:42' }),                                              // antes de Asia (la previa) → no
    s({ ms: 68, hm: '19:06', ventana: { bolsa: 'Asia', tipo: 'espera' } }),  // ventana de apertura → no
    s({ ms: 300, hm: '23:00', madura: true }),                               // madura → no
    s({ ms: 940, hm: '09:40', noche: false }),                               // de día → no
    s({ tt: 2, ms: 200, hm: '21:20' }),                                      // otra temporalidad → no
    s({ ms: 210, hm: '21:30', c: null }),                                    // sin precio → no
  ];
  const r = an.senalesAsiaLondres(lista, '2026-12-29');
  chequear('SEÑALES NOCHE: solo la primera de 15 y de 5 min en Asia y Londres (sin reentradas, previa, ventanas, maduras ni día)',
    r.length === 2 && r[0].hora === '19:48' && r[1].hora === '03:46', JSON.stringify(r.map((x) => x.hora)));
  chequear('SEÑALES NOCHE: la frase y el aviso dicen el activo (MES) y la sesión',
    r[0].frase === 'Trade bajista en MES, señal cinco dos' && r[0].sesion === 'Asia' && r[0].activo === 'MES' && /^Señal MES · ▼ VENTA 5\/2 \(Asia\)/.test(r[0].texto)
    && r[1].frase === 'Trade alcista en MES, señal quince dos' && r[1].sesion === 'Londres', JSON.stringify(r));
  chequear('SEÑALES NOCHE: cada aviso tiene su audio en scripts/avisos/ (nombre solo con letras, números y _)',
    r.length && r.every((x) => /^[a-z0-9_]+$/.test(x.audio) && fsA.existsSync(pathA.join(__dirname, 'avisos', x.audio + '.wav'))), r.map((x) => x.audio).join(', '));
  chequear('SEÑALES NOCHE: están los 4 audios de señal del MES, los 4 del MNQ y los 4 de entrada de B',
    ['alcista', 'bajista'].every((l) => ['quince', 'cinco'].every((t) => ['senal_mes_', 'senal_mnq_', 'entrada_'].every((p) => fsA.existsSync(pathA.join(__dirname, 'avisos', `${p}${l}_${t}.wav`))))));
  // 28-dic (Guillermo: "si a todo" a avisar también las del MNQ): mismo aviso con «MNQ» en la frase, el texto, la clave y el audio
  const rn = an.senalesAsiaLondres(lista, '2026-12-29', 'MNQ');
  chequear('SEÑALES NOCHE MNQ: misma regla, con «MNQ» en la frase, el texto, la clave y el nombre del audio (y existe cada audio)',
    rn.length === 2 && rn[0].frase === 'Trade bajista en MNQ, señal cinco dos' && rn[0].activo === 'MNQ' && /^Señal MNQ · ▼ VENTA 5\/2 \(Asia\)/.test(rn[0].texto)
    && rn[0].clave === '2026-12-29|noche|MNQ|5|V|110' && rn[0].audio === 'senal_mnq_bajista_cinco' && rn[1].audio === 'senal_mnq_alcista_quince'
    && rn.every((x) => fsA.existsSync(pathA.join(__dirname, 'avisos', x.audio + '.wav'))), JSON.stringify(rn));
  chequear('SEÑALES NOCHE MNQ: la clave del MES y la del MNQ no se pisan (la misma señal en los dos activos avisa dos veces)',
    new Set([...r, ...rn].map((x) => x.clave)).size === r.length + rn.length);
  chequear('SEÑALES NOCHE: la clave lleva la sesión de MFFU, el activo y el minuto (el aviso no se repite)',
    r[0].clave === '2026-12-29|noche|MES|5|V|110' && new Set(r.map((x) => x.clave)).size === r.length, r[0] && r[0].clave);
  const fuenteA = fsA.readFileSync(pathA.join(__dirname, '..', 'server.js'), 'utf8');
  chequear('SEÑALES NOCHE: /api/fondeo-demo/entradas-b las entrega con `reciente` y el ciclo de 20 s las avisa por ntfy',
    /senalesNocheAviso\.senales\.map\(\(s\) => \(\{ \.\.\.s, reciente:/.test(fuenteA) && /setInterval\(cicloSenalesNoche, 20000\)/.test(fuenteA) && /avisosNtfy\.senalesNoche/.test(fuenteA));
  chequear('SEÑALES NOCHE MNQ: el ciclo calcula MES y MNQ por separado (una falla no calla al otro) y el MNQ no mira el SPX ni los filtros de A y B',
    /for \(const raiz of \['MES', 'MNQ'\]\)/.test(fuenteA) && /senalesSesionMes\(null, raiz\)/.test(fuenteA)
    && /async function senalesSesionMes\(fechaPedida, raiz = 'MES'\)/.test(fuenteA) && /const spx = esMnq \? \[\]/.test(fuenteA) && /pasaA: !esMnq && !madura/.test(fuenteA));
  chequear('ENTRADAS DE B: la frase y el título del ntfy dicen MES (28-dic, «aplica también para NY»)',
    /frase = `Trade \$\{t\.lado === 'C' \? 'alcista' : 'bajista'\} en MES, bot entrando en señal/.test(fuenteA) && fuenteA.includes("'ALCISTA MES 🟢' : 'BAJISTA MES 🔴'"));
}

seccion('Mapa institucional de Pipe para Discord data (src/mapa_pipe.js, 27-dic)');
{
  const mp = require('../src/mapa_pipe');
  const fsM = require('fs'), osM = require('os'), pathM = require('path');
  chequear('MAPA PIPE: el del domingo 21:16 NY y el de las 00:25 del lunes son de la sesión del lunes',
    mp.sesionDe('2026-12-28T02:16:00Z') === '2026-12-28' && mp.sesionDe('2026-12-28T05:25:00Z') === '2026-12-28');
  chequear('MAPA PIPE: el del jueves 24 a las 3 pm (medio día, ya cerró) es del lunes 28: el 25 es feriado',
    mp.sesionDe('2026-12-24T20:00:00Z') === '2026-12-28' && mp.sesionDe('2026-12-24T02:00:00Z') === '2026-12-24');
  chequear('MAPA PIPE: el esquema pide todos los campos y no admite otros (salida estructurada)',
    mp.ESQUEMA.additionalProperties === false && mp.ESQUEMA.required.length === Object.keys(mp.ESQUEMA.properties).length);
  const lect = { es_mapa: true, fecha: '2026-12-28', cierre: 7430.93, zona_desde: 7400, zona_hasta: 7450, niveles: [
    { desde: 7304, hasta: 7300, tipo: 'soporte', etiqueta: 'Defensa de la recuperación' }, { desde: 7500, hasta: 7500, tipo: 'resistencia', etiqueta: 'Barrera' },
    { desde: 7500, hasta: 7500, tipo: 'resistencia', etiqueta: 'Repetido' }, { desde: 28003.51, hasta: 28003.51, tipo: 'soporte', etiqueta: 'NDX' },
    { desde: 7317, hasta: 7317, tipo: 'otro', etiqueta: 'Pivote' }] };
  const n = mp.normalizar(lect, '2026-12-28');
  chequear('MAPA PIPE: rangos como bajo/alto, sin repetidos ni el Nasdaq, de arriba abajo, con su zona de decisión',
    n.esMapa && JSON.stringify(n.niveles.map((x) => [x.bajo, x.alto])) === '[[7500,7500],[7317,7317],[7300,7304]]' && n.zona.bajo === 7400 && n.zona.alto === 7450 && n.cierre === 7430.93,
    JSON.stringify(n));
  chequear('MAPA PIPE: una fecha mal leída (otro año) no manda: queda la sesión esperada',
    mp.normalizar({ ...lect, fecha: '2025-12-28' }, '2026-12-28').fecha === '2026-12-28' && mp.normalizar({ ...lect, fecha: '2026-12-29' }, '2026-12-28').fecha === '2026-12-29');
  chequear('MAPA PIPE: el calendario económico (es_mapa false) no es mapa',
    !mp.normalizar({ es_mapa: false, fecha: '', cierre: 0, zona_desde: 0, zona_hasta: 0, niveles: [] }, '2026-12-28').esMapa);
  const tmp = fsM.mkdtempSync(pathM.join(osM.tmpdir(), 'mapapipe-'));
  mp.guardar(tmp, n, { alertId: 'p1', mensajeAt: '2026-12-28T02:16:00Z' });
  chequear('MAPA PIPE: el mismo mensaje no se guarda dos veces', mp.guardar(tmp, n, { alertId: 'p1' }).repetido === true);
  const e1 = mp.estado(tmp, '2026-12-28', '2026-12-27');
  chequear('MAPA PIPE: la sesión del mapa lo muestra como suyo, con la hora NY del mensaje',
    e1.relacion === 'del_dia' && e1.mapa.hora === '21:16' && e1.mapa.diaMensaje === '2026-12-27', JSON.stringify(e1));
  chequear('MAPA PIPE: la víspera (gráfico del jueves 24, domingo 27) ya trae el del lunes; pasado el lunes, ya no',
    mp.estado(tmp, '2026-12-24', '2026-12-27').relacion === 'proxima' && mp.estado(tmp, '2026-12-24', '2027-01-05').mapa === null);
  chequear('MAPA PIPE: el martes sin mapa nuevo muestra el del lunes como anterior', mp.estado(tmp, '2026-12-29', '2026-12-29').relacion === 'anterior');
  chequear('MAPA PIPE: un mapa corregido de la misma sesión reemplaza al anterior', mp.guardar(tmp, n, { alertId: 'p2', mensajeAt: '2026-12-28T02:40:00Z' }).reemplazo === true
    && mp.estado(tmp, '2026-12-28', '2026-12-27').mapa.alertId === 'p2');
  mp.marcarVisto(tmp, 'cal1', { esMapa: false });
  chequear('MAPA PIPE: una foto ya leída (aunque no fuera el mapa) no se vuelve a leer', mp.visto(tmp, 'cal1') && !mp.visto(tmp, 'otra'));
  // 28-dic: el último mapa que mandó Pipe sigue vigente hasta que llegue el siguiente
  const eV = mp.estado(tmp, '2026-12-29', '2026-12-28');
  chequear('MAPA PIPE: el lunes 28 a las 7 pm (MES 24h ya pide la sesión del martes) el del lunes sigue vigente hasta que llegue el nuevo',
    eV.relacion === 'anterior' && eV.vigente === true && eV.mapa.fecha === '2026-12-28', JSON.stringify({ relacion: eV.relacion, vigente: eV.vigente }));
  chequear('MAPA PIPE: viendo un día pasado (reproducción) el mapa anterior no es vigente', mp.estado(tmp, '2026-12-29', '2026-12-30').vigente === false);
  mp.guardar(tmp, mp.normalizar({ ...lect, fecha: '2027-01-04' }, '2027-01-04'), { alertId: 'p3', mensajeAt: '2027-01-04T02:00:00Z' });
  chequear('MAPA PIPE: si ya hay uno más nuevo, el viejo deja de ser vigente', mp.estado(tmp, '2026-12-30', '2026-12-30').vigente === false
    && mp.estado(tmp, '2027-01-04', '2027-01-03').relacion === 'del_dia');
}
// 30-dic: se acabó el saldo de la API de Anthropic y la foto del mapa de esa noche se dio por «ilegible» a los 3 intentos (6 minutos);
// nadie se enteró. Ahora un fallo del SERVICIO deja la foto pendiente (no ilegible), se reintenta sola y avisa por ntfy.
seccion('La API de IA del servidor: fallos del servicio, fotos pendientes y avisos (src/api_ia.js + src/mapa_pipe.js, 30-dic)');
{
  const ia = require('../src/api_ia');
  const mp = require('../src/mapa_pipe');
  const fsA = require('fs'), osA = require('os'), pathA = require('path');
  const tmpA = (p) => fsA.mkdtempSync(pathA.join(osA.tmpdir(), p));
  const err = (status, message, extra = {}) => Object.assign(new Error(message), { status }, extra);
  const motivo = (e) => { const c = ia.clasificar(e); return c ? c.motivo : null; };

  // — clasificar: ¿culpa del servicio o de la foto? —
  const cSaldo = ia.clasificar(err(400, '400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'));
  chequear('API IA: «credit balance is too low» (400) es falta de saldo y es urgente', cSaldo && cSaldo.motivo === 'sin_credito' && cSaldo.urgente === true, JSON.stringify(cSaldo));
  chequear('API IA: un límite de uso de la cuenta (400) es de la cuenta, no de la foto', motivo(err(400, '400 You have reached your specified API usage limits.')) === 'cuenta');
  chequear('API IA: otro 400 (imagen inválida), 413 y 422 son de la foto: no se tratan como falla del servicio',
    motivo(err(400, '400 Could not process image')) === null && motivo(err(413, '413 too large')) === null && motivo(err(422, '422 x')) === null);
  chequear('API IA: 401 y 403 son la llave, 404 es el modelo (todos urgentes)',
    motivo(err(401, '401 invalid x-api-key')) === 'llave' && motivo(err(403, '403 x')) === 'llave' && motivo(err(404, '404 model')) === 'modelo'
    && ia.clasificar(err(401, 'x')).urgente && ia.clasificar(err(404, 'x')).urgente);
  chequear('API IA: 429 es límite y 500/529 son caída, y esos no son urgentes (pueden ser un tropiezo de minutos)',
    motivo(err(429, '429 rate')) === 'limite' && motivo(err(529, '529 overloaded')) === 'caida' && motivo(err(500, '500 x')) === 'caida'
    && !ia.clasificar(err(429, 'x')).urgente && !ia.clasificar(err(529, 'x')).urgente);
  chequear('API IA: sin código HTTP, una conexión caída es red; sin llave configurada es la llave',
    motivo(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })) === 'red'
    && motivo(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' })) === 'red'
    && motivo(new Error('Could not resolve authentication method. Expected either apiKey or authToken to be set.')) === 'llave');
  chequear('API IA: un error propio de la lectura (la IA se negó, no era JSON) y un TypeError NO son del servicio',
    motivo(Object.assign(new Error('respuesta no es JSON'), { contenido: true })) === null && motivo(new TypeError('Cannot read properties of undefined')) === null && motivo(null) === null);

  // — avisador: una vez, sin repetirse a cada intento —
  let t = Date.parse('2026-12-30T15:00:00Z');   // 10:00 NY
  const sal = [];
  const archivoA = pathA.join(tmpA('apiia-'), 'a.json');
  const av = ia.crearAvisador({ archivo: archivoA, enviar: (m) => sal.push(m), ahora: () => t });
  av.falla(err(400, '400 Your credit balance is too low'), 'mapa de Pipe');
  chequear('API IA: sin saldo avisa al primer fallo, con el origen', sal.length === 1 && /saldo/i.test(sal[0].title) && /mapa de Pipe/.test(sal[0].message), JSON.stringify(sal));
  t += 2 * 60000; av.falla(err(400, '400 Your credit balance is too low'), 'fotos de Alejandro');
  chequear('API IA: el fallo de 2 minutos después NO repite el aviso (pero suma el origen al incidente)', sal.length === 1 && av.incidente().origenes.length === 2);
  t += 4 * 3600000; av.falla(err(400, '400 Your credit balance is too low'), 'mapa de Pipe');   // 14:02 NY
  chequear('API IA: a las 4 horas, de día, lo recuerda', sal.length === 2);
  t = Date.parse('2026-12-31T08:00:00Z'); av.falla(err(400, '400 Your credit balance is too low'), 'mapa de Pipe');   // 3:00 NY
  chequear('API IA: de madrugada (3:00 NY) no recuerda aunque hayan pasado más de 4 horas', sal.length === 2);
  av.recuperado('mapa de Pipe', 'Mapa de Pipe cargado para el 2026-12-31: 13 niveles.');
  chequear('API IA: al volver manda un solo «✅» con el detalle y cierra el incidente', sal.length === 3 && /✅/.test(sal[2].title) && /13 niveles/.test(sal[2].message) && av.incidente() === null);
  chequear('API IA: sin incidente, una lectura buena no manda nada', (av.recuperado('x'), sal.length === 3));

  const sal2 = [], t0 = Date.parse('2026-12-30T15:00:00Z'); let t2 = t0;
  const av2 = ia.crearAvisador({ archivo: pathA.join(tmpA('apiia-'), 'b.json'), enviar: (m) => sal2.push(m), ahora: () => t2 });
  av2.falla(err(529, '529 overloaded'), 'fotos de Alejandro');
  t2 = t0 + 10 * 60000; av2.falla(err(529, '529 overloaded'), 'fotos de Alejandro');
  chequear('API IA: una caída del servicio NO avisa en los primeros 15 minutos (puede ser un tropiezo)', sal2.length === 0);
  t2 = t0 + 16 * 60000; av2.falla(err(529, '529 overloaded'), 'fotos de Alejandro');
  chequear('API IA: pasados 15 minutos sí avisa', sal2.length === 1 && /no responde/i.test(sal2[0].title));
  const sal3 = [];
  const av3 = ia.crearAvisador({ archivo: pathA.join(tmpA('apiia-'), 'c.json'), enviar: (m) => sal3.push(m), ahora: () => t0 });
  av3.falla(err(529, '529 overloaded'), 'x'); av3.recuperado('x');
  chequear('API IA: un tropiezo corto (cayó y volvió sin avisar) tampoco avisa al volver', sal3.length === 0 && av3.incidente() === null);
  // un despliegue a media falla no vuelve a avisar lo ya avisado: el estado está en disco
  const salP = [], archivoP = pathA.join(tmpA('apiia-'), 'p.json');
  const avA = ia.crearAvisador({ archivo: archivoP, enviar: (m) => salP.push(m), ahora: () => t0 });
  avA.falla(err(400, '400 Your credit balance is too low'), 'mapa de Pipe');
  const avB = ia.crearAvisador({ archivo: archivoP, enviar: (m) => salP.push(m), ahora: () => t0 + 120000 });
  avB.falla(err(400, '400 Your credit balance is too low'), 'mapa de Pipe');
  chequear('API IA: tras un reinicio no repite el aviso (el incidente vive en disco)', salP.length === 1, JSON.stringify(salP.map((m) => m.title)));
  avB.recuperado('mapa de Pipe');
  chequear('API IA: y tras el reinicio, al volver la API manda su «✅»', salP.length === 2 && /✅/.test(salP[1].title));
  const avX = ia.crearAvisador({ archivo: pathA.join(tmpA('apiia-'), 'x.json'), enviar: () => { throw new Error('ntfy caído'); }, ahora: () => t0 });
  let lanzo = false; try { avX.falla(err(400, '400 Your credit balance is too low'), 'x'); } catch { lanzo = true; }
  chequear('API IA: si el ntfy falla, el aviso nunca tumba a quien lo llama', lanzo === false);

  // — la foto del mapa: un fallo del servicio la deja PENDIENTE, no ilegible —
  pruebasAsync.push((async () => {
    const lectOk = (niv = 2) => ({ es_mapa: true, fecha: '2026-12-30', cierre: 7393.4, zona_desde: 7376.74, zona_hasta: 7400, ms: 5, modelo: 'm',
      niveles: [7450, 7400, 7350, 7300].slice(0, niv).map((p) => ({ desde: p, hasta: p, tipo: p >= 7400 ? 'resistencia' : 'soporte', etiqueta: `n${p}` })) });
    const sinSaldo = async () => { throw err(400, '400 Your credit balance is too low'); };
    const foto = (id, mensajeAt) => ({ id, mensajeAt, texto: '', b64: 'AAAA', mime: 'image/jpeg' });
    const DIA = '2026-12-30T01:15:00Z';   // el martes 29 a las 20:15 NY: es del miércoles 30

    const d1 = tmpA('mapapipe-a-');
    let r; for (let i = 0; i < 5; i++) r = await mp.procesar(d1, foto('F1', DIA), { leer: sinSaldo });
    chequear('MAPA PIPE: sin saldo la foto queda PENDIENTE — 5 intentos seguidos y nunca ILEGIBLE (antes lo era al tercero)',
      r.estado === 'PENDIENTE' && r.servicio.motivo === 'sin_credito' && !mp.visto(d1, 'F1'), JSON.stringify(r).slice(0, 160));
    chequear('MAPA PIPE: la pendiente queda guardada con sus intentos, y el listado no trae la imagen',
      mp.pendientes(d1).length === 1 && mp.pendientes(d1)[0].intentos === 5 && !('b64' in mp.pendientes(d1)[0]) && mp.pendientes(d1, { conImagen: true })[0].b64 === 'AAAA');
    let rr = await mp.reintentarPendientes(d1, { leer: async () => lectOk(), ahora: Date.parse('2026-12-30T14:00:00Z') });
    chequear('MAPA PIPE: al volver el saldo la pendiente se lee sola y el mapa queda como el de la sesión',
      rr.resultados.length === 1 && rr.resultados[0].estado === 'MAPA' && rr.quedan === 0 && mp.visto(d1, 'F1') && mp.estado(d1, '2026-12-30', '2026-12-30').relacion === 'del_dia', JSON.stringify(rr).slice(0, 200));
    chequear('MAPA PIPE: leída una vez, la misma foto ya no se vuelve a leer (REPETIDA)', (await mp.procesar(d1, foto('F1', DIA), { leer: sinSaldo })).estado === 'REPETIDA');

    // varias pendientes: de la más vieja a la más nueva, y la última (el mapa corregido) es la que queda
    const d2 = tmpA('mapapipe-b-');
    await mp.procesar(d2, foto('P2', '2026-12-30T01:20:57Z'), { leer: sinSaldo });
    await mp.procesar(d2, foto('P1', '2026-12-30T01:15:58Z'), { leer: sinSaldo });
    chequear('MAPA PIPE: las pendientes salen de la más vieja a la más nueva', mp.pendientes(d2).map((p) => p.id).join() === 'P1,P2');
    let n = 0;
    rr = await mp.reintentarPendientes(d2, { leer: async () => lectOk(++n === 1 ? 4 : 2), ahora: Date.parse('2026-12-30T14:00:00Z') });
    const e2 = mp.estado(d2, '2026-12-30', '2026-12-30');
    chequear('MAPA PIPE: el mapa que queda es el de la foto más nueva (reemplaza al anterior)',
      rr.resultados.length === 2 && e2.mapa.alertId === 'P2' && e2.mapa.niveles.length === 2 && e2.mapa.reemplazo && e2.mapa.reemplazo.alertId === 'P1', JSON.stringify(e2.mapa && e2.mapa.reemplazo));

    // el servicio sigue caído: se prueba una sola vez por ciclo y las demás esperan
    const d3 = tmpA('mapapipe-c-');
    for (const id of ['Q1', 'Q2', 'Q3']) await mp.procesar(d3, foto(id, DIA), { leer: sinSaldo });
    let llamadas = 0;
    rr = await mp.reintentarPendientes(d3, { leer: async () => { llamadas++; throw err(400, '400 Your credit balance is too low'); }, ahora: Date.parse('2026-12-30T14:00:00Z') });
    chequear('MAPA PIPE: con el servicio caído se prueba UNA vez por ciclo (no insiste con cada foto) y todas siguen pendientes',
      llamadas === 1 && rr.quedan === 3 && rr.servicio && rr.servicio.motivo === 'sin_credito', `llamadas ${llamadas}, quedan ${rr.quedan}`);

    // una pendiente de más de 36 horas ya no sirve
    rr = await mp.reintentarPendientes(d3, { leer: async () => lectOk(), ahora: Date.parse('2026-12-31T20:00:00Z') });
    chequear('MAPA PIPE: una pendiente de más de 36 h se descarta (ya no sirve para la sesión)', rr.descartadas.length === 3 && rr.resultados.length === 0 && mp.pendientes(d3).length === 0, JSON.stringify(rr).slice(0, 160));

    // fallos de la FOTO: 3 y ya es ilegible
    const d4 = tmpA('mapapipe-d-');
    const mala = async () => { throw Object.assign(new Error('respuesta no es JSON'), { contenido: true }); };
    const a1 = await mp.procesar(d4, foto('X1', DIA), { leer: mala }), a2 = await mp.procesar(d4, foto('X1', DIA), { leer: mala }), a3 = await mp.procesar(d4, foto('X1', DIA), { leer: mala });
    chequear('MAPA PIPE: una foto que de verdad no se lee falla dos veces (ERROR) y a la tercera es ILEGIBLE y queda vista',
      a1.estado === 'ERROR' && a1.intentos === 1 && a2.estado === 'ERROR' && a2.intentos === 2 && a3.estado === 'ILEGIBLE' && mp.visto(d4, 'X1'), `${a1.estado} ${a2.estado} ${a3.estado}`);
    chequear('MAPA PIPE: un error de la imagen (400 que no es de saldo) cuenta como foto ilegible, no como falla del servicio',
      (await mp.procesar(d4, foto('X2', DIA), { leer: async () => { throw err(400, '400 Could not process image'); } })).estado === 'ERROR');
    const nm = await mp.procesar(d4, foto('C1', DIA), { leer: async () => ({ es_mapa: false, fecha: '', cierre: 0, zona_desde: 0, zona_hasta: 0, niveles: [], ms: 3 }) });
    chequear('MAPA PIPE: el calendario económico (no es el mapa) queda leído y visto: NO_ES_MAPA', nm.estado === 'NO_ES_MAPA' && mp.visto(d4, 'C1') && mp.pendientes(d4).length === 0);

    // dos veces la misma foto a la vez
    const d5 = tmpA('mapapipe-e-');
    let soltar; const lenta = () => new Promise((ok) => { soltar = () => ok(lectOk()); });
    const p1 = mp.procesar(d5, foto('L1', DIA), { leer: lenta });
    const p2 = await mp.procesar(d5, foto('L1', DIA), { leer: lenta });
    soltar();
    chequear('MAPA PIPE: la misma foto no se lee dos veces a la vez (EN_CURSO) y la primera termina bien', p2.estado === 'EN_CURSO' && (await p1).estado === 'MAPA');
  })());

  // — aviso de las 9:00 am: ¿hay mapa de hoy? —
  pruebasAsync.push((async () => {
    const d = tmpA('mapapipe-f-');
    const lect = { es_mapa: true, fecha: '2026-12-29', cierre: 7400, zona_desde: 7376, zona_hasta: 7400, niveles: [{ desde: 7450, hasta: 7450, tipo: 'resistencia', etiqueta: 'a' }] };
    mp.guardar(d, mp.normalizar(lect, '2026-12-29'), { alertId: 'ayer', mensajeAt: '2026-12-29T02:00:00Z' });
    const base = { hoy: '2026-12-30', min: 9 * 60 + 5, mercado: true };
    const a = mp.avisoFaltante(d, base);
    chequear('MAPA PIPE 9 am: sin mapa de hoy en un día de mercado avisa que no llegó, y dice cuál sigue a la vista',
      a && /No llegó/.test(a.titulo) && /29-dic/.test(a.mensaje), JSON.stringify(a));
    chequear('MAPA PIPE 9 am: no avisa antes de las 9:00 ni desde las 11:00', mp.avisoFaltante(d, { ...base, min: 8 * 60 + 59 }) === null && mp.avisoFaltante(d, { ...base, min: 11 * 60 }) === null);
    chequear('MAPA PIPE 9 am: ni en un día sin mercado (fin de semana o feriado), ni si ya se avisó hoy',
      mp.avisoFaltante(d, { ...base, mercado: false }) === null && mp.avisoFaltante(d, { ...base, yaAvisado: true }) === null);
    await mp.procesar(d, { id: 'pend1', mensajeAt: '2026-12-30T01:15:00Z', texto: '', b64: 'AAAA' }, { leer: async () => { throw err(400, '400 Your credit balance is too low'); } });
    const b = mp.avisoFaltante(d, base);
    chequear('MAPA PIPE 9 am: si hay fotos esperando a la IA lo dice (y por qué), en vez de «no llegó»',
      b && /sigue sin leerse/.test(b.titulo) && /1 foto/.test(b.mensaje) && /sin_credito/.test(b.mensaje), JSON.stringify(b));
    mp.guardar(d, mp.normalizar({ ...lect, fecha: '2026-12-30' }, '2026-12-30'), { alertId: 'hoy', mensajeAt: '2026-12-30T01:30:00Z' });
    chequear('MAPA PIPE 9 am: con el mapa de hoy cargado no avisa', mp.avisoFaltante(d, base) === null);
    mp.marcarAvisoFaltante(d, '2026-12-30');
    chequear('MAPA PIPE 9 am: el aviso de hoy queda anotado (una vez por día)', !!mp.leerAvisos(d).faltante['2026-12-30']);
  })());

  // — el servidor lo usa —
  const srvIA = fsA.readFileSync(pathA.join(__dirname, '..', 'server.js'), 'utf8');
  chequear('API IA: el endpoint del mapa lee con procesar(), contesta 202 si queda pendiente y ya no lleva el contador viejo de fallos',
    /mapaPipe\.procesar\(DATA_DIR/.test(srvIA) && /r\.estado === 'PENDIENTE' \? 202 : 200/.test(srvIA) && !srvIA.includes('mapaPipeFallos'));
  chequear('API IA: el ciclo de reintento y del aviso de las 9:00 corre cada 2 minutos y no en MODO_PRUEBAS',
    /if \(!MODO_PRUEBAS\) \{ setTimeout\(cicloMapaPipe, 45000\); setInterval\(cicloMapaPipe, 120000\); \}/.test(srvIA));
  chequear('API IA: las otras tres lecturas con IA (fotos y niveles de Alejandro, rolls de Sigma) avisan cuando falla el servicio',
    srvIA.includes("avisoIA.falla(e, 'fotos de Alejandro')") && srvIA.includes("avisoIA.falla(e, 'niveles de Alejandro')") && srvIA.includes("avisoIA.falla(e, 'rolls y ajustes de Sigma')"));
}
seccion('Noticias de 3 estrellas: entradas congeladas de T-2 a T+2 (src/noticias.js, 22-dic)');
{
  const nt = require('../src/noticias');
  const ev = nt.limpiar([{ hora_et: '10:00', evento: 'Confianza', toros: 3 }, { hora_et: '08:30', evento: 'Otra', toros: 2 },
    { hora_et: '14:00', evento: 'Fed', toros: 3, hora_confirmada: false }, { hora: '10:00', evento: 'Segunda' }]);
  chequear('Noticias: solo 3 estrellas con hora confirmada; dos a la misma hora son una ventana',
    ev.length === 1 && ev[0].hora === '10:00' && /Confianza · Segunda/.test(ev[0].evento), JSON.stringify(ev));
  chequear('Noticias: la ventana es [T-2, T+2): 9:58 y 10:01:59 congelan; 9:57:59 y 10:02 no',
    !!nt.ventana(ev, 598) && !!nt.ventana(ev, 601.99) && !nt.ventana(ev, 597.99) && !nt.ventana(ev, 602));
  const os = require('os'), dd = require('fs').mkdtempSync(require('path').join(os.tmpdir(), 'not-'));
  nt.guardar(dd, '2026-12-22', [{ hora_et: '10:00', evento: 'X', toros: 3 }], 'premercado'); nt.guardar(dd, '2026-12-23', [{ hora_et: '10:00', evento: 'X', toros: 3 }], 'premercado');
  chequear('Noticias: rige desde el 23-dic (no es retroactiva) y "sin calendario" no congela nada',
    nt.horasDelDia(dd, '2026-12-22').length === 0 && nt.horasDelDia(dd, '2026-12-23')[0] === '10:00' && nt.delDia(dd, '2026-12-24') === null && nt.horasDelDia(dd, '2026-12-24').length === 0);

  nt.guardar(dd, '2026-12-28', [{ hora_et: '08:30', evento: 'PIB', toros: 3 }, { hora_et: '10:00', evento: 'Viviendas', toros: 3 }], 'investing_chrome_745');
  nt.guardar(dd, '2026-12-28', [{ hora_et: '10:00', evento: 'Viviendas nuevas', toros: 3 }, { hora_et: '10:30', evento: 'Crudo', toros: 3 }], 'premercado', { unir: true });
  chequear('Noticias: el premercado suma a la lectura temprana sin borrar la de las 8:30',
    nt.horasDelDia(dd, '2026-12-28').join(',') === '08:30,10:00,10:30' && /nuevas/.test(nt.delDia(dd, '2026-12-28').eventos[1].evento), JSON.stringify(nt.delDia(dd, '2026-12-28').eventos));

  const fd = require('../src/fondeo_demo');
  const T = { ...fd.CUENTAS.find((c) => c.id === 'C'), id: 'T' };   // una cuenta automática con las señales a mano (C es manual: no se congela)
  const velas = []; for (let m = 570; m <= 640; m++) { const p = m < 600 ? 7000 : 7000 + (m - 600); velas.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  const dec = (fin, lado) => ({ fecha: '2026-12-23', tt: 15, lado, fin, decision: 'aprobar', at: fin + 1, precio: 7000 });
  const est = { saldo: 50000, piso: 48000, fase: 'EVALUACION' }, op = (d) => ({ completo: true, cierreMin: 960, decisiones: d });
  fd.ponerFuenteNoticias((f) => (f === '2026-12-23' ? ['10:00'] : []));
  let r = fd.simularDia(T, '2026-12-23', [], velas, est, op([dec(598, 'C')]));
  chequear('Futuros: la señal de las 9:59 (noticia 10:00) espera y entra a las 10:02 al precio de ese momento',
    r.trades.length > 0 && r.trades[0].hora === '10:02' && r.trades[0].entrada === 7001 && /10:00/.test(r.trades[0].noticia || ''), JSON.stringify(r.trades.map((t) => [t.hora, t.entrada, t.noticia]).slice(0, 2)));
  r = fd.simularDia(T, '2026-12-23', [], velas, est, op([dec(598, 'C'), dec(599, 'V')]));
  chequear('Futuros: si antes de T+2 llega la contraria, la primera se anula',
    r.saltadas.some((x) => /anulada/.test(x.motivo)) && r.trades[0]?.lado === 'V' && r.trades[0]?.hora === '10:02', JSON.stringify({ s: r.saltadas, t: r.trades.map((t) => [t.hora, t.lado]) }));
  r = fd.simularDia({ ...T, id: 'C' }, '2026-12-23', [], velas, est, op([dec(598, 'C')]));
  chequear('Futuros: C (manual) no se congela', r.trades[0]?.hora === '09:59' && !r.trades[0]?.noticia, JSON.stringify(r.trades.map((t) => t.hora)));
  r = fd.simularDia(T, '2026-12-23', [], velas.filter((v) => v.hora <= '10:00'), est, { ...op([dec(598, 'C')]), completo: false });
  chequear('Futuros en vivo: dentro de la ventana la señal queda en espera, sin entrar', !r.trades.length && /congelada/.test(r.saltadas[0]?.motivo || ''), JSON.stringify(r.saltadas));
  fd.ponerFuenteNoticias(() => []);
}

seccion('Prueba de fondeo: D1 MNQ, el CIAR-5 en el Micro Nasdaq (src/fondeo_demo.js + src/mes.js, 2026-12-26)');
{
  const fd = require('../src/fondeo_demo'), ff = require('../src/filas_fondeo'), { contratoDe, realDeMs, RAICES } = require('../src/mes');
  const r2 = (x) => Math.round(x * 100) / 100;
  chequear('MNQ: mismo calendario de CME que el MES (marzo 2027 desde el 10-dic) y el MES sigue por defecto',
    contratoDe('2026-12-28', 'MNQ').simbolo === '/MNQH27:XCME' && contratoDe('2026-12-28').simbolo === '/MESH27:XCME' && RAICES.join() === 'MES,MNQ',
    JSON.stringify([contratoDe('2026-12-28', 'MNQ'), RAICES]));
  chequear('MNQ: $2 por punto, stop 100 y comisión 1,90 solo para D1 MNQ; las demás cuentas siguen en MES',
    fd.instrDe('D1MNQ') === 'MNQ' && fd.instrDe('D') === 'MES' && fd.cfgInstr('MNQ').usdPunto === 2 && fd.cfgInstr('MNQ').stopPts === 100 && fd.cfgInstr('MES') === fd.CONFIG && fd.CONFIG.usdPunto === 5 && fd.CONFIG.stopPts === 20);
  // velas de 1 min: sube 0,1 pt/min desde la víspera; a las 11:00 cae 18 pts en 6 min y vuelve a subir 1 pt/min
  const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const sesion = (dia, base, hasta, px) => { const out = []; let o = px(0);
    for (let ms = 0; ms <= hasta; ms++) { const c = px(ms); out.push({ t: base + ms * 60000, dia, ms, hora: hm(realDeMs(ms)), o, h: Math.max(o, c) + 0.25, l: Math.min(o, c) - 0.25, c }); o = c; }
    return out; };
  const ayer = sesion('2026-12-28', Date.UTC(2026, 11, 27, 23), 1379, (ms) => 21000 + 0.1 * ms);
  const P0 = 21000 + 0.1 * 1439, DIP = 1020;
  const hoy = sesion('2026-12-29', Date.UTC(2026, 11, 28, 23), 1300, (ms) => (ms < DIP ? P0 + 0.1 * ms : ms < DIP + 6 ? P0 + 0.1 * DIP - 3 * (ms - DIP) : P0 + 0.1 * DIP - 18 + (ms - DIP - 5)));
  fd.ponerFuenteNoticias(() => []);
  const est = { saldo: 50000, piso: 48000, fase: 'EVALUACION' }, op = { completo: true, cierreMin: 960, decisiones: [], mes: hoy, mesPrevias: ayer, stops: [] };
  const cta = fd.CUENTAS.find((c) => c.id === 'D1MNQ');
  const r = fd.simularDia(cta, '2026-12-29', [], [], est, op);
  const [m1, m2] = r.trades;
  chequear('D1 MNQ: la compra del CIAR a favor de 15m entra con 3 MNQ, stop fijo a 100 pts; la mitad (2) a +37,5 y el resto a +75, a $2 por punto',
    r.precio === 'MNQ' && r.trades.length === 2 && m1.contratos === 2 && m2.contratos === 1 && m1.stop0 === r2(m1.entrada - 100)
      && m1.usd === r2(37.5 * 2 * 2 - 1.9 * 2) && m2.usd === r2(75 * 2 - 1.9) && /contra la tendencia/.test(r.saltadas[0]?.motivo || ''),
    JSON.stringify({ precio: r.precio, t: r.trades.map((t) => [t.hora, t.contratos, t.entrada, t.stop0, t.motivo, t.usd]), s: r.saltadas }));
  const rD = fd.simularDia(fd.CUENTAS.find((c) => c.id === 'D'), '2026-12-29', [], [], est, op);
  chequear('D1 (MES) con las mismas velas no cambia: 6 MES, stop 20, $5 por punto',
    rD.precio === 'MES' && rD.trades[0]?.stop0 === r2(rD.trades[0].entrada - 20) && rD.trades[0]?.usd === r2(7.5 * 5 * 3 - 1.9 * 3), JSON.stringify(rD.trades.map((t) => [t.contratos, t.stop0, t.usd])));
  const fila = ff.filasFondeo({ config: { drawdown: 2000, comision: 1.9 }, cuentas: [{ ...cta, instr: 'MNQ', usdPunto: 2, comision: 1.9, stopPts: 100, dias: [{ fecha: '2026-12-29', trades: r.trades }] }] }).filas[0];
  chequear('Futuros fondeo: la operación de D1 MNQ dice «3 MNQ» y su R se mide contra 100 pts × $2',
    fila && fila.grupo === 'D1 MNQ · CIAR-5' && /· 3 MNQ$/.test(fila.descripcion) && fila.futuro.riesgoPts === 100 && fila.futuro.r === 0.49 && fila.futuro.k === 5 && fila.comisiones === 5.7, JSON.stringify(fila));
}

seccion('MES: la clave de dxLink no se suelta con TastyTrade caído (src/mes.js, 27-dic)');
{
  // El 27-dic a las 18:48 ET la renovación de cada 12 h cortó la conexión con TastyTrade caído (503) y el colector quedó ciego.
  const { Mes } = require('../src/mes');
  pruebasAsync.push((async () => {
    let caido = true;
    const ttFalso = { _req: async () => { if (caido) throw new Error('OAuth refresh falló 503'); return { data: { token: 'CLAVE-NUEVA-456', 'dxlink-url': 'wss://dxlink.prueba' } }; } };
    const m = new Mes({ tt: ttFalso, dataDir: require('os').tmpdir(), log: () => {} });
    m.vivo = true; let cortes = 0; m.ws = { close: () => { cortes++; } };
    m.clave = { token: 'CLAVE-VIEJA-123', url: 'wss://dxlink.prueba', en: Date.now() - 12 * 3600000 };
    await m.renovar();
    chequear('renovar con TastyTrade caído NO corta la conexión que anda', cortes === 0 && m.clave.token === 'CLAVE-VIEJA-123' && !!m.diag.renovacionPendiente, JSON.stringify({ cortes, clave: m.clave.token }));
    chequear('...y deja programado el reintento de la renovación', !!m._tRenovar);
    let r = await m.claveParaConectar();
    chequear('si la conexión se cae con TastyTrade caído, reconecta con la clave anterior (de hace 12 h)', r.origen === 'anterior' && r.q.token === 'CLAVE-VIEJA-123', JSON.stringify({ origen: r.origen }));
    m.clave.en = Date.now() - 23.5 * 3600000;
    let lanzo = false; try { await m.claveParaConectar(); } catch { lanzo = true; }
    chequear('una clave de más de 23 h no se usa (dura 24)', lanzo);
    caido = false; m.clave = { token: 'CLAVE-VIEJA-123', url: 'wss://dxlink.prueba', en: Date.now() - 12 * 3600000 };
    await m.renovar();
    chequear('con TastyTrade de vuelta: primero la clave nueva y recién ahí corta para reconectar', cortes === 1 && m.clave.token === 'CLAVE-NUEVA-456' && m._usarClave === true && !m.diag.renovacionPendiente && !m._tRenovar, JSON.stringify({ cortes, clave: m.clave.token, usar: m._usarClave }));
    r = await m.claveParaConectar();
    chequear('la reconexión usa la clave recién pedida, sin pedir otra', r.origen === 'renovada' && r.q.token === 'CLAVE-NUEVA-456');
    const est = JSON.stringify(m.estado());
    chequear('/api/mes no muestra la clave, solo de cuándo es', !/CLAVE-/.test(est) && /"claveDe":"20/.test(est));
    clearTimeout(m._tRenovar);
  })());
}

// 27-dic (Guillermo: "dibujemos ese gráfico [del Nasdaq] en Discord data también"): la vista MNQ 24h pide las velas largas
// del Micro Nasdaq; sin esto el gráfico diario / semanal / mensual del MNQ mostraría el del MES.
seccion('Discord data MNQ 24h: las velas largas salen del MNQ (src/mes.js, 27-dic)');
{
  const { Mes } = require('../src/mes');
  pruebasAsync.push((async () => {
    const m = new Mes({ tt: { _req: async () => { throw new Error('sin red en la prueba'); } }, dataDir: require('os').tmpdir(), log: () => {} });
    const pedidos = []; m.velasPeriodo = async (sim, periodo) => { pedidos.push([sim, periodo]); return { simbolo: sim, velas: [] }; };
    await m.historia('1D', 'MNQ'); await m.historia('1h', 'MNQ'); await m.historia('1D');
    chequear('el diario del MNQ sale del MNQ continuo', pedidos[0][0] === '/MNQ:XCME', JSON.stringify(pedidos[0]));
    chequear('el de 1 h del MNQ sale del contrato vigente del MNQ', /^\/MNQ[HMUZ]\d{2}:XCME$/.test(pedidos[1][0]), JSON.stringify(pedidos[1]));
    chequear('sin raíz sigue siendo el MES (la vista MES 24h no cambia)', pedidos[2][0] === '/MES:XCME', JSON.stringify(pedidos[2]));
  })());
}

seccion('Bitácora Futuros: las filas de los bots llevan su cuenta (src/informe_diario.js, 27-dic: sin eso Posiciones no dibujaba «✕ Cerrar»)');
{
  const { armarLibros } = require('../src/informe_diario');
  const r = armarLibros({ hoy: '2026-12-28', fondeo: {}, filasFondeo: () => ({ capital: 2000, saldo: 0, filas: [
    { grupo: 'D1 MNQ · CIAR-5', cuenta: 'D1MNQ', estado: 'abierto', descripcion: 'Venta 5m · 1 MNQ', abiertaAt: '2026-12-28T01:25:00Z', diaApertura: '2026-12-28' },
    { grupo: 'R · MFFU real', estado: 'cerrado', descripcion: 'Venta · 3 MES', abiertaAt: '2026-12-28T01:14:00Z', cerradaAt: '2026-12-28T01:19:00Z', dia: '2026-12-28' }] }) });
  const lb = r.libros.find((l) => l.clave === 'fondeo');
  chequear('la fila abierta de D1 MNQ lleva su cuenta', lb && lb.filas && lb.filas[0].cuenta === 'D1MNQ', JSON.stringify(lb && (lb.filas || lb.error)));
  chequear('la de MFFU real no lleva cuenta (no se cierra desde la bitácora)', lb && lb.filas && !lb.filas[1].cuenta, JSON.stringify(lb && lb.filas && lb.filas[1]));
  // 27-dic: el «Cerrando…» de la hoja Posiciones viaja hasta el libro
  const r2 = armarLibros({ hoy: '2026-12-28', fondeo: {}, filasFondeo: () => ({ capital: 2000, saldo: 0, filas: [
    { grupo: 'D1 · CIAR-5', cuenta: 'D', cerrando: '22:41', estado: 'abierto', descripcion: 'Venta 5m · 6 MES', abiertaAt: '2026-12-28T03:15:00Z', diaApertura: '2026-12-28' }] }) });
  const lb2 = r2.libros.find((l) => l.clave === 'fondeo');
  chequear('la fila abierta con cierre manual en proceso lleva «cerrando» y su hora', lb2 && lb2.filas && lb2.filas[0].cerrando === '22:41', JSON.stringify(lb2 && (lb2.filas || lb2.error)));
}

seccion('Posiciones: «Cerrando…» mientras un cierre manual está en proceso (src/filas_fondeo.js, 27-dic)');
{
  const { filasFondeo } = require('../src/filas_fondeo');
  const abierta = { hora: '22:15', lado: 'V', tt: 5, orden: 1, entrada: 7469.25, contratos: 6, usd: -30, stop: 7489.25, meta: 7449.25 };
  const info = (cierres) => ({ config: { comision: 1.9 }, cierres, cuentas: [
    { id: 'D', dias: [], hoy: { fecha: '2026-12-28', operaciones: [], abiertas: [abierta] } },
    { id: 'B', dias: [], hoy: { fecha: '2026-12-28', operaciones: [], abiertas: [{ ...abierta, hora: '22:20' }] } }] });
  const de = (x, id) => x.filas.find((f) => f.cuenta === id);
  const x1 = filasFondeo(info([{ cuenta: 'D', hora: '22:41', cuando: '2026-12-28T03:41:20Z', pendiente: true }]));
  chequear('cierre pedido después de la entrada: la operación dice «Cerrando…» con la hora de la vela', de(x1, 'D').cerrando === '22:41', JSON.stringify(de(x1, 'D')));
  chequear('el cierre de una cuenta no toca a las otras', !de(x1, 'B').cerrando, JSON.stringify(de(x1, 'B')));
  const x2 = filasFondeo(info([{ cuenta: 'D', hora: '22:10', cuando: '2026-12-28T03:10:05Z', pendiente: false }]));
  chequear('un cierre pedido antes de la entrada no la marca (la operación es nueva)', !de(x2, 'D').cerrando, JSON.stringify(de(x2, 'D')));
  chequear('sin cierres no cambia nada', !de(filasFondeo(info([])), 'D').cerrando && !de(filasFondeo(info(undefined)), 'D').cerrando);
}

seccion('MES: las velas van en minuto exacto (src/mes.js, 27-dic: el respaldo de Yahoo metía el minuto a medio formar)');
{
  const { Mes } = require('../src/mes');
  const fs = require('fs'), os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-prueba-'));
  fs.mkdirSync(path.join(dir, 'mes'));
  const t0 = Date.parse('2026-12-28T01:44:00Z');
  fs.writeFileSync(path.join(dir, 'mes', 'MESH27.json'), JSON.stringify([[t0, 7470, 7471, 7469, 7470.5, 10], [t0 + 37000, 7470, 7470, 7470, 7470, 0], [t0 + 60000, 7470.5, 7472, 7470, 7471, 12]]));
  const m = new Mes({ tt: { _req: async () => { throw new Error('sin red en la prueba'); } }, dataDir: dir, log: () => {} });
  const mapa = m.mapa('/MESH27:XCME');
  chequear('al leer el archivo se borra la vela a medio minuto y quedan las dos en punto', mapa.size === 2 && !mapa.has(t0 + 37000) && mapa._cambio === true, String([...mapa.keys()]));
  const r = m.ingerir('/MESH27:XCME', [[t0 + 135000, 7471, 7471, 7471, 7471, 0], [t0 + 120000, 7471, 7473, 7470, 7472, 8]]);
  chequear('ingerir descarta la que no cae en minuto exacto', r.ok && r.nuevas === 1 && !mapa.has(t0 + 135000) && mapa.has(t0 + 120000), JSON.stringify(r));
  fs.rmSync(dir, { recursive: true, force: true });
}

seccion('Prueba de fondeo: cuenta C con varias entradas (src/fondeo_demo.js, 2026-12-01)');
{
  const { simularDia, CUENTAS } = require('../src/fondeo_demo');
  const C = CUENTAS.find((c) => c.id === 'C'), A = CUENTAS.find((c) => c.id === 'A');
  // velas planas en 7000 y luego sube: 09:30..10:30
  const velas = []; for (let m = 570; m <= 630; m++) { const p = m < 600 ? 7000 : 7000 + (m - 600); velas.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  const dec = (fin, at, lado, precio, tt = 15) => ({ fecha: '2026-12-01', tt, lado, fin, decision: 'aprobar', at, precio });
  const est = { saldo: 50000, piso: 48000, fase: 'EVALUACION' }, op = (d) => ({ completo: true, cierreMin: 960, decisiones: d });
  let r = simularDia(C, '2026-12-01', [], velas, est, op([dec(585, 586, 'C', 7000), dec(588, 589, 'C', 7000, 5)]));
  chequear('C: dos aprobaciones del mismo lado entran las dos; cada una cierra la mitad a +20 y el runner sigue', r.trades.filter((t) => /mitad/.test(t.motivo)).length === 2 && !r.saltadas.length, JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.contratos]), s: r.saltadas }));
  { // 12-dic: desde la sesión del 14-dic, topes de ±$890 en todas las cuentas (lo cerrado + lo abierto)
    const d14 = (fin, at, lado, n) => ({ ...dec(fin, at, lado, 7000), fecha: '2026-12-14', contratos: n });
    const rg = simularDia(C, '2026-12-14', [], velas, est, op([{ ...d14(605, 606, 'C', 10), precio: 7005 }]));
    const rp = simularDia(C, '2026-12-14', [], baja14(), est, op([{ ...d14(605, 606, 'C', 10), precio: 6997.5 }, d14(670, 671, 'C', 2)]));
    const rv = simularDia(C, '2026-12-01', [], velas, est, op([{ ...dec(585, 586, 'C', 7000), contratos: 10 }]));
    chequear('Topes ±890 desde el 14-dic: +890 cierra todo y para el día; −890 también; antes del 14-dic no hay techo',
      !!rg.techo && rg.trades.at(-1).motivo === 'tope ganancia $890' && Math.abs(rg.pnl - 890) < 1
      && !!rp.pausa && rp.trades.at(-1).motivo === 'tope diario $890' && Math.abs(rp.pnl + 890) < 1 && /tope diario \$890/.test(rp.saltadas[0]?.motivo || '')
      && !rv.techo, JSON.stringify({ g: [rg.pnl, rg.trades.map((t) => t.motivo)], p: [rp.pnl, rp.trades.map((t) => t.motivo), rp.saltadas], v: rv.pnl }));
    function baja14() { const b = []; for (let m = 570; m <= 690; m++) { const p = m < 600 ? 7000 : 7000 - (m - 600) / 2; b.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: p, h: p + 0.25, l: p - 0.25, c: p }); } return b; }
    // 16-dic: contratos agregados a mano en TV (`suma`) = una sola operación con entrada promedio, y los topes del día siguen rigiendo
    const { agruparPiernas } = require('../src/agrupar_trades');
    const base = { ...d14(605, 606, 'C', 6), precio: 7005, suma: '10:05', metaPts: 10, mitadPts: null };
    const extra = { ...d14(610, 611, 'C', 6), precio: 7010, tt: 0, suma: '10:05', sinMitad: true, metaPts: null };
    const rs = simularDia(C, '2026-12-14', [], velas, est, op([base, extra]));
    const ops = agruparPiernas(rs.trades, rs.abiertas), o = ops.find((x) => x.suma === '10:05');
    chequear('Contratos agregados en TV: una operación de 12 MES con la entrada promedio; el tope de +$890 sigue cerrando el día',
      ops.length === 1 && o && o.contratos === 12 && o.entrada === 7007.5 && !!rs.techo && Math.abs(rs.pnl - 890) < 1, JSON.stringify({ ops: ops.map((x) => [x.contratos, x.entrada, x.motivo, x.usd]), pnl: rs.pnl, techo: rs.techo }));
    // la pata MES del «3 en 1» se mide con los fills reales: entrada promedio de las compras, solo fills desde la apertura de la fila
    const fu = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8'), iM = fu.indexOf('function resultadoMesTv');
    const resultadoMesTv = new Function('CONFIG_FONDEO', 'return (' + fu.slice(iM, fu.indexOf('\n}', iM) + 2) + ')')({ comision: 1.9 });
    const mt = resultadoMesTv({ lado: 'C', precio: 7016.25, abierto: new Date(1797443242000).toISOString(), mes: { fills: [   // abierto 31 s después del fill, como pasó
      { precio: 7000, qty: 6, side: 1, time: 1797440000000 },
      { precio: 7000, qty: 6, side: -1, time: 1797441000000 }, { precio: 7016.25, qty: 6, side: 1, time: 1797443211000 },
      { precio: 7008.75, qty: 6, side: 1, time: 1797444701000 }, { precio: 7030, qty: 12, side: -1, time: 1797446865000 }] } });
    chequear('3 en 1: la compra del 16-dic (6 + 6 agregados, 12 vendidos a 7.030) da +$1.027,20 con entrada promedio 7.012,50',
      mt.pnl === 1027.2 && mt.entradaProm === 7012.5 && mt.contratosTv === 12, JSON.stringify(mt));
  }
  r = simularDia(C, '2026-12-01', [], velas, est, op([dec(585, 586, 'C', 7000), dec(588, 589, 'V', 7000)]));
  chequear('C: la contraria a la abierta se salta (MFFU no permite cobertura)', r.saltadas.length === 1 && /cobertura/.test(r.saltadas[0].motivo));
  const muchas = Array.from({ length: 16 }, (_, i) => dec(575 + i, 576 + i, 'C', 7000));
  r = simularDia(C, '2026-12-01', [], velas, est, op(muchas));
  chequear('C: tope de 30 MES (15 entradas de 2), la 16.ª se salta', r.trades.filter((t) => t.parcial).length === 15 && r.saltadas.length === 1 && /30 MES/.test(r.saltadas[0].motivo), `${r.trades.length} / ${JSON.stringify(r.saltadas)}`);
  // drawdown con varias: saldo a $150 del piso, dos compras de 2 MES (20 USD/pt) -> el piso se toca a 7.5 pts, antes del stop de 20
  const baja = []; for (let m = 570; m <= 620; m++) { const p = m < 600 ? 7000 : 7000 - (m - 600); baja.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  r = simularDia(C, '2026-12-01', [], baja, { saldo: 48150, piso: 48000, fase: 'EVALUACION' }, op([dec(585, 586, 'C', 7000), dec(588, 589, 'C', 7000)]));
  chequear('C: con varias abiertas el piso se mide con todas juntas', !!r.quemada && r.trades.length === 2 && r.trades.every((t) => t.motivo === 'drawdown máximo' && t.salida === 6992.88), /* el piso descuenta la comisión de salida (4 MES × 1,90 = 7,60 USD = 0,38 pts) */ JSON.stringify(r.trades.map((t) => [t.motivo, t.salida])));
  { const d1 = dec(585, 586, 'C', 7000); d1.cierre = { at: 605, precio: 7005 };
    r = simularDia(C, '2026-12-01', [], velas, est, op([d1, dec(588, 589, 'C', 7000)]));
    const man = r.trades.find((t) => t.motivo === 'cierre manual');
    chequear('C: cierre manual al precio y minuto pedidos; la otra sigue (mitad a +20 y runner)', man && man.salida === 7005 && man.horaSalida === '10:05' && r.trades.some((t) => /mitad/.test(t.motivo)), JSON.stringify(r.trades.map((t) => [t.motivo, t.salida, t.horaSalida]))); }
  { // 11-dic: STOP manual por cuenta — cierra lo abierto al precio del clic y salta las entradas mientras dure (minutos de sesión = real + 360)
    const op2 = (d, stops) => ({ completo: true, cierreMin: 960, decisiones: d, stops });
    r = simularDia(C, '2026-12-01', [], velas, est, op2([dec(585, 586, 'C', 7000), dec(612, 613, 'C', 7012)], [[605 + 360, 615 + 360, 7004]]));
    const stp = r.trades.find((t) => t.motivo === 'STOP manual');
    chequear('STOP: cierra la abierta al precio y minuto del clic y salta la que llega en STOP', stp && stp.salida === 7004 && stp.horaSalida === '10:05' && r.saltadas.length === 1 && /STOP manual/.test(r.saltadas[0].motivo), JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.salida, t.horaSalida]), s: r.saltadas }));
    r = simularDia(C, '2026-12-01', [], velas, est, op2([dec(620, 621, 'C', 7020)], [[605 + 360, 615 + 360, 7004]]));
    chequear('STOP: después de reanudar vuelve a entrar', r.trades.length > 0 && !r.saltadas.length, JSON.stringify({ t: r.trades.length, s: r.saltadas }));
    r = simularDia(C, '2026-12-01', [], velas, est, op2([dec(580, 581, 'C', 7000)], [[-Infinity, Infinity, null]]));
    chequear('STOP de un día anterior que sigue: no abre nada en todo el día', !r.trades.length && r.saltadas.length === 1, JSON.stringify(r.saltadas));
    // 24-dic: STOP solo de entradas (4.º elemento false): la abierta sigue y la nueva se salta
    r = simularDia(C, '2026-12-01', [], velas, est, op2([dec(585, 586, 'C', 7000), dec(612, 613, 'C', 7012)], [[605 + 360, 615 + 360, 7004, false]]));
    chequear('STOP soloEntradas: no cierra la abierta y salta la nueva', !r.trades.some((t) => t.motivo === 'STOP manual') && r.trades.length > 0 && r.saltadas.length === 1 && /STOP manual/.test(r.saltadas[0].motivo), JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.salida, t.horaSalida]), s: r.saltadas }));
    // 27-dic: cierre manual sin precio fresco (precio null, ventana de 3 min): cierra al abrir la primera vela desde el minuto del clic
    r = simularDia(C, '2026-12-01', [], velas, est, op2([dec(585, 586, 'C', 7000)], [[605 + 360, 608 + 360, null]]));
    const sinP = r.trades.find((t) => t.motivo === 'STOP manual'), v1005 = velas.find((v) => v.hora === '10:05');
    chequear('cierre manual sin precio: cierra al abrir la vela del minuto del clic', sinP && v1005 && sinP.salida === v1005.o && sinP.horaSalida === '10:05', JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.salida, t.horaSalida]), o: v1005 && v1005.o })); }
  { // 23-dic: STOP general — todas las visibles (no D3 en sombra ni las quemadas); las que ya estaban se saltan
    const { FondeoDemo } = require('../src/fondeo_demo');
    const stops = new Set(['A']);
    const fake = { estado: { cuentas: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D3' }, { id: 'D4', estado: 'QUEMADA' }] },
      enStop: (id) => stops.has(id), stopCuenta: ({ cuenta, accion }) => { accion === 'stop' ? stops.add(cuenta) : stops.delete(cuenta); return { ok: true }; }, stopsActivos: () => [...stops] };
    let g = FondeoDemo.prototype.stopTodas.call(fake, 'stop');
    chequear('STOP general: detiene B y C (A ya estaba), no toca D3 (sombra) ni la quemada', g.ok && g.hechas.join() === 'B,C' && [...stops].sort().join() === 'A,B,C', JSON.stringify(g));
    g = FondeoDemo.prototype.stopTodas.call(fake, 'reanudar');
    chequear('STOP general: reanudar libera todas', g.ok && stops.size === 0 && g.hechas.join() === 'A,B,C', JSON.stringify(g)); }
  // 1-dic: reglas estrictas de MFFU
  { const d1 = dec(585, 586, 'C', 7000); d1.contratos = 6;
    r = simularDia(C, '2026-12-01', [], velas, est, op([d1]));
    chequear('C: contratos elegidos al aprobar (6 MES): cierra 3 a +20 ($100 c/u menos comisión) y 3 siguen', r.trades.length === 2 && r.trades[0].contratos === 3 && r.trades[1].contratos === 3 && r.trades[0].usd === Math.round((20 * 5 * 3 - 1.9 * 3) * 100) / 100, JSON.stringify(r.trades.map((t) => [t.contratos, t.usd]))); }
  { // límite diario 1.000 con lo no realizado: 30 MES (150 USD/pt) caen; la pérdida toca −1.000 antes del stop de 20 pts → pausa, no quema
    const d1 = dec(585, 586, 'C', 7000); d1.contratos = 30;
    r = simularDia(C, '2026-12-01', [], baja, est, op([d1, dec(615, 616, 'C', 6985)]));
    chequear('C: límite diario de 1.000 contando lo no realizado = pausa del día, no quema', !r.quemada && r.pausa && r.trades[0].motivo === 'límite diario' && r.saltadas.some((x) => /límite diario/.test(x.motivo)), JSON.stringify({ q: r.quemada, p: r.pausa, t: r.trades.map((t) => [t.motivo, t.salida, t.usd]), s: r.saltadas })); }
  { // 1-dic: con velas del MES, todo plano a las 3:55 pm (MFFU liquida a las 4:10)
    const hh = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const mesT = []; for (let m = 900; m <= 975; m++) mesT.push({ ms: m + 360, hora: hh(m), o: 7010, h: 7010.5, l: 7009.5, c: 7010 });
    const spxT = []; for (let m = 900; m <= 959; m++) spxT.push({ hora: hh(m), o: 7000, h: 7000.5, l: 6999.5, c: 7000 });
    const d1 = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 940, decision: 'aprobar', at: 941, precio: 7010 };
    r = simularDia(C, '2026-12-01', [], spxT, est, { completo: true, cierreMin: 960, decisiones: [d1], mes: mesT });
    chequear('MES: todo plano a las 15:55 (Guillermo: a más tardar 3:55 pm)', r.precio === 'MES' && r.trades.length === 1 && r.trades[0].horaSalida === '15:55' && /15:55/.test(r.trades[0].motivo), JSON.stringify(r.trades.map((t) => [t.horaSalida, t.motivo])));
    // media jornada (cierre 13:00): plano a las 12:58
    const mesM = []; for (let m = 740; m <= 800; m++) mesM.push({ ms: m + 360, hora: hh(m), o: 7010, h: 7010.5, l: 7009.5, c: 7010 });
    const d2 = { fecha: '2026-11-27', tt: 15, lado: 'C', fin: 750, decision: 'aprobar', at: 751, precio: 7010 };
    r = simularDia(C, '2026-11-27', [], [], est, { completo: true, cierreMin: 780, decisiones: [d2], mes: mesM });
    chequear('MES en media jornada: plano a las 12:55 (MFFU no liquida solo)', r.trades.length === 1 && r.trades[0].horaSalida === '12:55', JSON.stringify(r.trades.map((t) => [t.horaSalida, t.motivo])));
    // de noche: una aprobación a las 20:00 (de la víspera) entra y llega a su meta sobre el MES
    const noche = []; for (let m = 1190; m <= 1260; m++) { const p = 7000 + Math.max(0, m - 1205); noche.push({ ms: m - 1080, hora: hh(m), o: p, h: p + 0.5, l: p - 0.5, c: p }); }
    const d3 = { fecha: '2026-12-02', tt: 15, lado: 'C', fin: 1198, decision: 'aprobar', at: 1200, precio: 7000 };
    r = simularDia(C, '2026-12-02', [], [], est, { completo: false, cierreMin: 960, decisiones: [d3], mes: noche });
    chequear('MES de noche: la entrada aprobada a las 20:00 corre y cierra la mitad a +20', r.trades.length === 1 && r.trades[0].motivo === 'mitad +20' && r.trades[0].hora === '20:00', JSON.stringify(r.trades.map((t) => [t.hora, t.motivo, t.horaSalida])));
    // la señal del SPX se ejecuta al precio del MES del mismo minuto (no al del SPX)
    const { sesionDe, contratoDe } = require('../src/mes');
    // 1-dic: filtro de noche de A y B (minutos de sesión: 30 = 18:30, 120 = 20:00, 480 = 02:00, 840 = 08:00, 930 = 09:30)
    const { pasaFiltroNoche } = require('../src/fondeo_demo');
    const sn = (fin, a15) => ({ fin, det: { a15 } });
    chequear('Noche A: 15m con ATR ≥ 12 pasa a cualquier hora de la noche; con ATR 11,9 no', pasaFiltroNoche('A', sn(300, 12)) && !pasaFiltroNoche('A', sn(300, 11.9)));
    { const { esMaduraTT } = require('../public/senal_alejandro.js'), r = (o) => ({ reentrada: o > 1, orden: o });
      chequear('Madura (2-dic): 15m desde la 4.ª señal de la fase o el 4.º impulso; 5m desde la 6.ª', !esMaduraTT(r(3), 15) && esMaduraTT(r(4), 15) && esMaduraTT({ maduro: true, orden: 1 }, 15) && !esMaduraTT(r(5), 5) && esMaduraTT(r(6), 5) && !esMaduraTT({ maduro: true, orden: 1 }, 5));
      // 3-dic: desde la sesión de día del 3-dic, solo impulsos de la propia temporalidad (5m: hasta el 5.º; 15m: hasta el 3.º)
      const q = (nTT, o, dia = '2026-12-04', reloj = 'mes') => ({ nTT, reentrada: o > 1, orden: o, dia, reloj });
      chequear('Madura (3-dic): 5m desde el 6.º impulso de 5m y 15m desde el 4.º de 15m, sin importar el número de señal', !esMaduraTT(q(5, 9), 5) && esMaduraTT(q(6, 1), 5) && !esMaduraTT(q(3, 7), 15) && esMaduraTT(q(4, 1), 15) && !esMaduraTT(q(1, 7, '2026-12-03', 'spx'), 15) && esMaduraTT(q(1, 7, '2026-12-03', 'mes'), 15)); }
    { const { ventanasApertura } = require('../src/fondeo_demo'); const w = (d) => ventanasApertura(d).map(([a, b, n]) => n + ':' + a + '-' + b).join(' ');
      chequear('Fondeo: plano 5 min antes de Asia (18:55 NY), Londres (2:55) y NY (9:25); el 3-dic solo NY; el horario de verano se ajusta solo', w('2026-12-02') === '' && w('2026-12-03') === 'NY:925-930' && w('2026-12-04') === 'Asia:55-60 Londres:535-540 NY:925-930' && w('2027-04-01') === 'Asia:115-120 Londres:535-540 NY:925-930'); }
    chequear('Noche B: ATR ≥ 6 y fuera de 20:00–02:00 y 08:00–09:30', pasaFiltroNoche('B', sn(60, 6)) && !pasaFiltroNoche('B', sn(300, 9)) && pasaFiltroNoche('B', sn(600, 7)) && !pasaFiltroNoche('B', sn(900, 7)) && !pasaFiltroNoche('B', sn(600, 5.9)));
    // 19-dic: bloqueo amplio de B desde la sesión del 21-dic (abre el domingo 20, 6 pm): de noche solo 18:30–18:55; antes, igual que siempre
    chequear('Noche B (21-dic): solo 18:30–18:55; antes del 21-dic sigue el horario viejo', pasaFiltroNoche('B', sn(40, 7), '2026-12-21') && !pasaFiltroNoche('B', sn(60, 7), '2026-12-21') && !pasaFiltroNoche('B', sn(600, 7), '2026-12-21') && pasaFiltroNoche('B', sn(600, 7), '2026-12-18') && pasaFiltroNoche('B', sn(60, 7), '2026-12-18'));
    chequear('Noche: fuera de 18:30–09:30 no hay señales de noche', !pasaFiltroNoche('A', sn(20, 20)) && !pasaFiltroNoche('A', sn(1000, 20)));
    chequear('MES: contrato vigente y cambio de CME (dic → mar el 10-dic)', contratoDe('2026-12-09').nombre === 'MESZ2026' && contratoDe('2026-12-10').nombre === 'MESH2027');
    chequear('MES: la sesión de las 6 pm pertenece al día de mercado siguiente (viernes noche → lunes)', sesionDe(Date.parse('2026-12-01T23:30:00Z')).dia === '2026-12-02' && sesionDe(Date.parse('2026-12-06T23:30:00Z')).dia === '2026-12-07' && sesionDe(Date.parse('2026-12-01T14:30:00Z')).ms === 930);
  }
  { const { cerrarDia, cuentaNueva } = require('../src/fondeo_demo');
    const cta = cuentaNueva(C, '2026-12-01');
    for (const f of ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']) cerrarDia(cta, { fecha: f, pnl: 0, trades: [], saltadas: [] });
    const viva = cta.estado;
    cerrarDia(cta, { fecha: '2026-12-08', pnl: 0, trades: [], saltadas: [] });
    chequear('Inactividad: 7 días sin un trade = cuenta perdida', viva === 'ACTIVA' && cta.estado === 'QUEMADA' && /inactividad/.test(cta.motivoEstado), cta.estado + ' ' + cta.motivoEstado); }
  { // noticia T1 en fondeada: plano a las 13:58 y sin entradas hasta las 14:02 (FOMC 9-dic 2:00 pm); en evaluación no aplica
    const v2 = []; for (let m = 830; m <= 850; m++) v2.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: 7000, h: 7000.5, l: 6999.5, c: 7000 });
    const dd = (fin, at) => ({ fecha: '2026-12-09', tt: 15, lado: 'C', fin, decision: 'aprobar', at, precio: 7000 });
    const opc = { completo: true, cierreMin: 960, decisiones: [dd(831, 832), dd(839, 840)] };
    const rf = simularDia(C, '2026-12-09', [], v2, { saldo: 50000, piso: 48000, fase: 'FONDEADA' }, opc);
    const re = simularDia(C, '2026-12-09', [], v2, { saldo: 50000, piso: 48000, fase: 'EVALUACION' }, opc);
    chequear('Noticia T1 en fondeada: cierra a las 13:58 y salta la entrada de las 14:00', rf.trades[0] && rf.trades[0].motivo === 'noticia T1' && rf.trades[0].horaSalida === '13:58' && rf.saltadas.some((x) => /noticia/.test(x.motivo)) && !re.trades.some((t) => t.motivo === 'noticia T1'), JSON.stringify({ f: rf.trades.map((t) => [t.motivo, t.horaSalida]), s: rf.saltadas })); }
  { // 1-dic: runner — sube +25 y se devuelve: la mitad cerró en +20 y el runner sale por el stop móvil en +5 (25 − 20), nunca en pérdida
    const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const vr = []; for (let m = 600; m <= 680; m++) { const p = m <= 625 ? 7000 + (m - 600) : 7025 - (m - 625); vr.push({ hora: hh(m), o: p, h: p + 0.25, l: p - 0.25, c: p }); }
    const dr = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 600, decision: 'aprobar', at: 601, precio: 7000 };
    r = simularDia(C, '2026-12-01', [], vr, est, { completo: true, cierreMin: 960, decisiones: [dr] });
    const mi = r.trades.find((t) => /mitad/.test(t.motivo)), ru = r.trades.find((t) => t.motivo === 'stop móvil');
    chequear('Runner: mitad a +20 y el resto sale por el stop móvil en ganancia', mi && mi.salida === 7020 && mi.contratos === 1 && ru && ru.contratos === 1 && ru.salida > 7000, JSON.stringify(r.trades.map((t) => [t.motivo, t.contratos, t.salida]))); }
  { // con 1 contrato no hay mitad: todo sigue de runner
    const dr = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 585, decision: 'aprobar', at: 586, precio: 7000, contratos: 1 };
    r = simularDia(C, '2026-12-01', [], velas, est, op([dr]));
    { const d3 = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 585, decision: 'aprobar', at: 586, precio: 7000, contratos: 3 };
      const r3 = simularDia(C, '2026-12-01', [], velas, est, op([d3]));
      chequear('Runner con 3 contratos: cierra 2 a +20 y deja 1', r3.trades[0] && r3.trades[0].contratos === 2 && /mitad/.test(r3.trades[0].motivo) && r3.trades[1] && r3.trades[1].contratos === 1, JSON.stringify(r3.trades.map((t) => [t.motivo, t.contratos]))); }
    chequear('Runner con 1 contrato: no hay mitad, corre entero', r.trades.length === 1 && r.trades[0].contratos === 1 && !/mitad/.test(r.trades[0].motivo), JSON.stringify(r.trades.map((t) => [t.motivo, t.contratos]))); }
  { // 1-dic: stop y take profit movidos a mano (cuenta C). Precio sube +10 hasta las 10:10 y se devuelve.
    const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const va = []; for (let m = 600; m <= 660; m++) { const p = m <= 610 ? 7000 + (m - 600) : 7010 - (m - 610); va.push({ hora: hh(m), o: p, h: p + 0.25, l: p - 0.25, c: p }); }
    const base = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 600, decision: 'aprobar', at: 600, precio: 7000 };
    r = simularDia(C, '2026-12-01', [], va, est, { completo: true, cierreMin: 960, decisiones: [{ ...base, ajustes: [{ at: 610, stop: 7000 }] }] });
    chequear('Stop movido a empate: al devolverse sale en la entrada, marcado "stop movido"', r.trades.length === 1 && r.trades[0].motivo === 'stop movido' && r.trades[0].salida === 7000 && r.trades[0].contratos === 2, JSON.stringify(r.trades.map((t) => [t.motivo, t.salida, t.contratos])));
    r = simularDia(C, '2026-12-01', [], va, est, { completo: true, cierreMin: 960, decisiones: [{ ...base, ajustes: [{ at: 602, meta: 7008 }] }] });
    chequear('Take profit a mano: cierra TODO lo que queda al tocarlo', r.trades.length === 1 && r.trades[0].motivo === 'take profit' && r.trades[0].salida === 7008 && r.trades[0].contratos === 2, JSON.stringify(r.trades.map((t) => [t.motivo, t.salida, t.contratos]))); }
  { const dx = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 585, decision: 'aprobar', at: 586, precio: 7000, excluida: { nota: 'prueba' } };
    r = simularDia(C, '2026-12-01', [], velas, est, op([dx]));
    chequear('Una entrada excluida (prueba) no se simula: ni saldo ni estadística', r.trades.length === 0 && !r.abiertas.length); }
  { const hh2 = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const vp = []; for (let m = 600; m <= 610; m++) vp.push({ hora: hh2(m), o: 7000, h: 7000.5, l: 6999.5, c: 7000 });
    const dp = { fecha: '2026-12-01', tt: 15, lado: 'V', fin: 600, decision: 'aprobar', at: 600, precio: 7000, ajustes: [{ at: 610, stop: 7010 }] };
    r = simularDia(C, '2026-12-01', [], vp, est, { completo: false, cierreMin: 960, decisiones: [dp] });
    chequear('Stop movido en el último minuto: la posición en vivo ya lo muestra (pendiente)', r.abiertas[0] && r.abiertas[0].stop === 7010 && r.abiertas[0].ajustePendiente === true, JSON.stringify(r.abiertas.map((x) => [x.stop, x.ajustePendiente]))); }
  { const hh3 = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const vm = []; for (let m = 600; m <= 640; m++) { const p = 7000 + (m - 600); vm.push({ hora: hh3(m), o: p, h: p + 0.25, l: p - 0.25, c: p }); }
    const dm = { fecha: '2026-12-01', tt: 15, lado: 'C', fin: 600, decision: 'aprobar', at: 600, precio: 7000, ajustes: [{ at: 602, mitad: 7012 }] };
    r = simularDia(C, '2026-12-01', [], vm, est, { completo: true, cierreMin: 960, decisiones: [dm] });
    chequear('Mitad movida a mano a +12: cierra la mitad en 7.012 y el resto sigue', r.trades[0] && r.trades[0].motivo === 'mitad +12' && r.trades[0].salida === 7012 && r.trades[0].contratos === 1 && r.trades[1] && r.trades[1].contratos === 1, JSON.stringify(r.trades.map((t) => [t.motivo, t.contratos, t.salida]))); }
  { const hh4 = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const vq = []; for (let m = 600; m <= 640; m++) { const p = 7000 + (m - 600); vq.push({ hora: hh4(m), o: p, h: p + 0.25, l: p - 0.25, c: p }); }
    const dq = { fecha: '2026-12-01', tt: 0, lado: 'C', fin: 600, decision: 'aprobar', manualEntrada: true, at: 600, precio: 7000, contratos: 2 };
    r = simularDia(C, '2026-12-01', [], vq, est, { completo: false, cierreMin: 960, decisiones: [dq] });
    chequear('Entrada manual (sin señal, tt 0): conserva tt 0, cierra la mitad a +20 y sigue el runner', r.trades[0] && r.trades[0].tt === 0 && /mitad/.test(r.trades[0].motivo) && r.abiertas[0] && r.abiertas[0].tt === 0, JSON.stringify({ t: r.trades.map((t) => [t.tt, t.motivo]), a: r.abiertas.map((x) => x.tt) })); }
  r = simularDia(A, '2026-12-01', [], velas, est, op([]));
  chequear('A sigue con una posición a la vez (no es "multiples")', !A.multiples && C.multiples === true);
}

seccion('Prueba de fondeo: freno de 2 pérdidas seguidas en D2 y D4 (src/fondeo_demo.js, 2026-12-27)');
{
  // Guillermo (27-dic): "si, prográmalo y súbelo". Tras 2 operaciones cerradas en pérdida seguidas en el día, D2 y D4 no abren nada
  // más ese día; lo abierto sigue. Desde la sesión del lunes 28-dic, no retroactivo. Se prueba con una cuenta de decisiones a mano
  // (copia de C) que lee la configuración de D2, porque las señales del CIAR salen de las velas.
  const fd = require('../src/fondeo_demo');
  fd.ponerFuenteNoticias(() => []);
  chequear('Freno: D2 y D4 lo tienen (2 pérdidas, desde el 28-dic); las demás cuentas no',
    ['cuentaD2', 'cuentaD4'].every((k) => fd.CONFIG[k].frenoPerdidas && fd.CONFIG[k].frenoPerdidas.seguidas === 2 && fd.CONFIG[k].frenoPerdidas.desdeDia === '2026-12-28')
      && ['cuentaD', 'cuentaD3', 'cuentaD1MNQ', 'cuentaC'].every((k) => !(fd.CONFIG[k] || {}).frenoPerdidas));
  const T = { ...fd.CUENTAS.find((c) => c.id === 'C'), id: 'T', cfg: 'cuentaD2' };
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  // 10:00–10:30 baja 1 pt por minuto, 10:30–11:30 sube, desde las 11:30 baja
  const precio = (m) => (m <= 600 ? 7100 : m <= 630 ? 7100 - (m - 600) : m <= 690 ? 7070 + (m - 630) : 7130 - (m - 690));
  const velas = []; for (let m = 570; m <= 760; m++) { const p = precio(m); velas.push({ hora: hh(m), o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  const est = { saldo: 50000, piso: 48000, fase: 'EVALUACION' };
  const dec = (fecha, fin, contratos = 1) => ({ fecha, tt: 15, lado: 'C', fin, decision: 'aprobar', at: fin + 1, precio: precio(fin + 1), contratos });
  const dia = (fecha, fines) => fd.simularDia(T, fecha, [], velas, est, { completo: true, cierreMin: 960, decisiones: fines.map((x) => dec(fecha, ...[].concat(x))) });
  let r = dia('2026-12-28', [605, 608, 630]);
  chequear('Freno: tras 2 stops seguidos la tercera entrada no abre («freno: 2 pérdidas seguidas»)',
    r.trades.length === 2 && r.trades.every((t) => t.usd < 0) && r.saltadas.length === 1 && r.saltadas[0].hora === '10:31' && /freno: 2 pérdidas seguidas/.test(r.saltadas[0].motivo),
    JSON.stringify({ t: r.trades.map((t) => [t.hora, t.motivo, t.usd]), s: r.saltadas }));
  r = dia('2026-12-23', [605, 608, 630]);
  chequear('Freno: no es retroactivo (el 23-dic la tercera sí abre)', r.trades.length === 3 && !r.saltadas.length, JSON.stringify({ t: r.trades.map((t) => [t.hora, t.motivo]), s: r.saltadas }));
  r = dia('2026-12-28', [605, [635, 2], 695, 720, 744]);
  const horas = r.trades.map((t) => t.hora);
  chequear('Freno: una ganancia en medio reinicia la cuenta (la de mitad y resto cuenta como una) y frena tras otras 2 pérdidas',
    horas.includes('12:01') && r.trades.filter((t) => t.hora === '10:36').length === 2 && r.saltadas.length === 1 && r.saltadas[0].hora === '12:25' && /freno/.test(r.saltadas[0].motivo),
    JSON.stringify({ t: r.trades.map((t) => [t.hora, t.motivo, t.usd]), s: r.saltadas }));
}

seccion('Prueba de fondeo: tras las quemas del 28-dic — D2 sin 11 h ni 15 h, D4 con tope de ½ colchón y reiniciar por sesión (src/fondeo_demo.js)');
{
  // Guillermo (28-dic, autopsia de A y D2 quemadas; "si a todo"): D2 se reabre sin entradas de 11:00 a 11:59 ni desde las 15:00 (hora de NY);
  // D4 baja su tope diario de pérdida a la mitad del colchón (mín. $100) porque su colchón ($499,10) era menor que un stop de 6 MES ($611,40);
  // y `reiniciar` abre la cuenta nueva en la SESIÓN en curso, no en la fecha de calendario. Todo rige desde la sesión del 29-dic.
  const fd = require('../src/fondeo_demo');
  const { msDeReal } = require('../src/mes');
  fd.ponerFuenteNoticias(() => []);
  const D2c = fd.CONFIG.cuentaD2, D4c = fd.CONFIG.cuentaD4;
  chequear('D2: sin entradas a las 11 h y desde las 15 h, desde la sesión del 29-dic; D4: tope de ½ colchón (mín. $100) desde el 29-dic; ninguna otra cuenta las tiene',
    D2c.sinEntradas && D2c.sinEntradas.desdeDia === '2026-12-29' && D2c.sinEntradas.horas.join() === '11,15'
    && D4c.topeColchon && D4c.topeColchon.fraccion === 0.5 && D4c.topeColchon.minimo === 100 && D4c.topeColchon.desdeDia === '2026-12-29'
    && ['cuentaD', 'cuentaD3', 'cuentaD1MNQ', 'cuentaC'].every((k) => !(fd.CONFIG[k] || {}).sinEntradas && !(fd.CONFIG[k] || {}).topeColchon)
    && !D2c.topeColchon && !D4c.sinEntradas);
  // el horario: minuto de sesión de cada hora de NY (0 = 6 pm de la víspera)
  const ms = (h, m = 0) => msDeReal(h * 60 + m), mh = (f, h, m, D = D2c) => fd.motivoHorario(D, f, ms(h, m));
  chequear('Horario D2: bloquea de 11:00 a 11:59 y desde las 15:00 con su motivo; 10:59, 12:00, 14:59 pasan',
    /sin entradas a las 11 h/.test(mh('2026-12-29', 11, 0)) && /sin entradas a las 11 h/.test(mh('2026-12-29', 11, 59)) && /sin entradas a las 15 h/.test(mh('2026-12-29', 15, 0)) && /sin entradas a las 15 h/.test(mh('2026-12-30', 15, 55))
    && mh('2026-12-29', 10, 59) === null && mh('2026-12-29', 12, 0) === null && mh('2026-12-29', 14, 59) === null && mh('2026-12-29', 10, 0) === null,
    JSON.stringify([mh('2026-12-29', 11, 0), mh('2026-12-29', 10, 59), mh('2026-12-29', 12, 0), mh('2026-12-29', 14, 59), mh('2026-12-29', 15, 0)]));
  chequear('Horario D2: no es retroactivo (el 28-dic y antes, las 11 h y las 15 h sí abren) y las cuentas sin la regla nunca se frenan',
    mh('2026-12-28', 11, 30) === null && mh('2026-12-23', 15, 10) === null && mh('2026-12-29', 11, 30, fd.CONFIG.cuentaD) === null && mh('2026-12-29', 11, 30, D4c) === null && fd.motivoHorario(null, '2026-12-29', ms(11, 30)) === null);
  const fuenteF = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'fondeo_demo.js'), 'utf8');
  chequear('Horario D2: la señal que no pasa se anota como filtro (cierra la contraria, no abre) por el mismo camino de los filtros de D4',
    /if \(!filtro\) filtro = motivoHorario\(D, fecha, x\.fin\);/.test(fuenteF) && /if \(s\.filtro\) \{ res\.saltadas\.push\(\{ \.\.\.key, motivo: s\.filtro \}\); continue; \}/.test(fuenteF));
  // tope de ½ colchón: la cuenta de decisiones lee la configuración de D4; 6 MES comprados a las 10:06 con el precio bajando 1 pt por minuto
  const T = { ...fd.CUENTAS.find((c) => c.id === 'C'), id: 'T', cfg: 'cuentaD4' };
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const precio = (m) => (m <= 600 ? 7100 : 7100 - (m - 600));
  const velas = []; for (let m = 570; m <= 760; m++) { const p = precio(m); velas.push({ hora: hh(m), o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  const corre = (fecha, est) => fd.simularDia(T, fecha, [], velas, est, { completo: true, cierreMin: 960, decisiones: [{ fecha, tt: 15, lado: 'C', fin: 605, decision: 'aprobar', at: 606, precio: precio(606), contratos: 6 }] });
  let r = corre('2026-12-29', { saldo: 48554, piso: 48054.9, fase: 'EVALUACION' });
  chequear('Tope ½ colchón: D4 con colchón $499,10 cierra en −$249,55 («tope diario $249.55») y se pausa en vez de quemarse',
    r.trades.length === 1 && r.trades[0].usd === -249.55 && /tope diario \$249\.55 \(½ del colchón\)/.test(r.trades[0].motivo) && !!r.pausa && !r.quemada, JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.usd]), p: r.pausa, q: r.quemada }));
  r = corre('2026-12-28', { saldo: 48554, piso: 48054.9, fase: 'EVALUACION' });
  chequear('Tope ½ colchón: no es retroactivo (el 28-dic la misma operación quema la cuenta, −$499,10)',
    r.trades.length === 1 && r.trades[0].usd === -499.1 && r.trades[0].motivo === 'drawdown máximo' && !!r.quemada && !r.pausa, JSON.stringify({ t: r.trades.map((t) => [t.motivo, t.usd]), q: r.quemada }));
  r = corre('2026-12-29', { saldo: 48204.9, piso: 48054.9, fase: 'EVALUACION' });
  chequear('Tope ½ colchón: con colchón $150 el tope no baja de $100 (mínimo) y se pausa', r.trades[0] && r.trades[0].usd === -100 && /tope diario \$100/.test(r.trades[0].motivo) && !!r.pausa && !r.quemada, JSON.stringify(r.trades.map((t) => [t.motivo, t.usd])));
  r = corre('2026-12-29', { saldo: 48100, piso: 48054.9, fase: 'EVALUACION' });
  chequear('Tope ½ colchón: con colchón menor al mínimo ($45,10) manda el piso de MFFU: es una quema, no una pausa', r.trades[0] && r.trades[0].usd === -45.1 && r.trades[0].motivo === 'drawdown máximo' && !!r.quemada && !r.pausa, JSON.stringify(r.trades.map((t) => [t.motivo, t.usd])));
  r = corre('2026-12-29', { saldo: 52000, piso: 50000, fase: 'EVALUACION' });
  chequear('Tope ½ colchón: con colchón holgado ($2.000, la mitad pasa de $890) rige el tope de siempre y la operación sale por su stop (−$611,40)',
    r.trades[0] && r.trades[0].usd === -611.4 && r.trades[0].motivo === 'stop' && !r.pausa && !r.quemada, JSON.stringify(r.trades.map((t) => [t.motivo, t.usd])));
  // reiniciar: la cuenta nueva empieza en la sesión en curso (de noche, la del día de mercado siguiente), no en la fecha de calendario
  const vieja = { ...fd.cuentaNueva(fd.CUENTAS.find((c) => c.id === 'D2'), '2026-12-10'), estado: 'QUEMADA', fechaEstado: '2026-12-28', saldo: 49627.8 };
  const fake = { estado: { cuentas: [vieja, { id: 'B', estado: 'ACTIVA' }] }, vivo: { D2: { x: 1 } }, cal: { fechaET: () => '2026-12-28' }, sesionAhora: () => ({ dia: '2026-12-29', ms: 215 }), guardado: 0, guardar() { this.guardado++; } };
  const okR = fd.FondeoDemo.prototype.reiniciar.call(fake, 'D2'), nueva = fake.estado.cuentas[0];
  chequear('Reiniciar: la cuenta nueva abre en la SESIÓN (29-dic, no el 28 de calendario: no se repite el día que la quemó), ACTIVA y a $50.000',
    okR === true && nueva.inicio === '2026-12-29' && nueva.estado === 'ACTIVA' && nueva.saldo === 50000 && nueva.dias.length === 0 && !nueva.fechaEstado, JSON.stringify({ inicio: nueva.inicio, estado: nueva.estado, saldo: nueva.saldo }));
  chequear('Reiniciar: archiva la vieja entera, borra su estado en vivo, guarda y no toca las demás cuentas; un id inexistente devuelve false',
    fake.estado.archivo.length === 1 && fake.estado.archivo[0].estado === 'QUEMADA' && fake.estado.archivo[0].saldo === 49627.8 && !fake.vivo.D2 && fake.guardado === 1 && fake.estado.cuentas[1].id === 'B'
    && fd.FondeoDemo.prototype.reiniciar.call(fake, 'ZZ') === false);
}

seccion('Prueba de fondeo: la fondeada simula los retiros y las noticias T1 de 2027 (src/fondeo_demo.js, 2026-12-28)');
{
  const { cerrarDia, cuentaNueva, CONFIG: CF, CUENTAS } = require('../src/fondeo_demo');
  const calR = require('../src/calendario_nyse');
  const B = CUENTAS.find((c) => c.id === 'B');
  const dia = (fecha, pnl) => ({ fecha, pnl, trades: pnl ? [{ usd: pnl }] : [], saltadas: [], tt: null, r30: null, quemada: false });
  const fondeada = (saldo) => ({ ...cuentaNueva(B, '2026-12-01'), fase: 'FONDEADA', aprobada: '2026-12-22', saldo, maxEOD: saldo, piso: 50100, ultimoTrade: '2026-12-24' });
  let c = fondeada(52000); cerrarDia(c, dia('2026-12-28', 800));
  chequear('Retiro: 52.000 + 800 al cierre → retira 700 (lo que pasa del colchón de 2.100), te llegan 630 y el piso sigue en 50.100',
    c.saldo === 52100 && c.retiros?.length === 1 && c.retiros[0].monto === 700 && c.retiros[0].neto === 630 && c.piso === 50100 && c.dias.at(-1).retiro === 700,
    JSON.stringify({ saldo: c.saldo, retiros: c.retiros, piso: c.piso }));
  c = fondeada(52000); cerrarDia(c, dia('2026-12-28', 400));
  chequear('Retiro: si lo que pasa del colchón no llega a $500, no se retira', c.saldo === 52400 && !c.retiros, JSON.stringify({ saldo: c.saldo, retiros: c.retiros }));
  c = fondeada(52000); cerrarDia(c, dia('2026-12-24', 800));
  chequear('Retiro: no retroactivo (antes del 28-dic no se retira)', c.saldo === 52800 && !c.retiros, JSON.stringify({ saldo: c.saldo, retiros: c.retiros }));
  c = { ...cuentaNueva(B, '2026-12-01'), saldo: 52500, maxEOD: 52500, ultimoTrade: '2026-12-24' }; cerrarDia(c, dia('2026-12-28', 700));
  chequear('Retiro: en evaluación no se retira', c.fase === 'EVALUACION' && c.saldo === 53200 && !c.retiros, JSON.stringify({ fase: c.fase, saldo: c.saldo, retiros: c.retiros }));
  c = { ...cuentaNueva(B, '2026-12-01'), saldo: 52400, maxEOD: 52400, ultimoTrade: '2026-12-24',
        dias: ['2026-12-21', '2026-12-22', '2026-12-23'].map((f) => ({ fecha: f, pnl: 800, n: 1, fase: 'EVALUACION' })) };
  cerrarDia(c, dia('2026-12-28', 800));
  chequear('Retiro: el día que aprueba tampoco (el saldo vuelve a $50.000)', c.aprobada === '2026-12-28' && c.fase === 'FONDEADA' && c.saldo === 50000 && !c.retiros, JSON.stringify({ aprobada: c.aprobada, saldo: c.saldo, retiros: c.retiros }));
  const fechasT1 = Object.keys(CF.noticiasT1), malas = fechasT1.filter((f) => !calR.esDiaDeMercado(f));
  chequear('Noticias T1: todas caen en día de mercado', !malas.length, malas.join());
  const en30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  chequear('Noticias T1: el calendario cubre al menos 30 días más (si se pone rojo, cargar el año siguiente)', CF.noticiasT1Hasta >= en30 && fechasT1.every((f) => f <= CF.noticiasT1Hasta), `hasta ${CF.noticiasT1Hasta}`);
  chequear('Noticias T1 de 2027: empleo del 8-ene a las 8:30 y FOMC del 27-ene a las 2:00 pm', (CF.noticiasT1['2027-01-08'] || []).includes('08:30') && (CF.noticiasT1['2027-01-27'] || []).includes('14:00'),
    JSON.stringify({ e: CF.noticiasT1['2027-01-08'], f: CF.noticiasT1['2027-01-27'] }));
}

seccion('Clic maestro: la mitad o el TP borrados en TradingView también se quitan en C (src/fondeo_demo.js + scripts/clic_maestro.py, 2026-12-28)');
{
  const { simularDia, CUENTAS, FondeoDemo, CONFIG: CF } = require('../src/fondeo_demo');
  const C = CUENTAS.find((c) => c.id === 'C');
  const velas = []; for (let m = 570; m <= 630; m++) { const p = m < 600 ? 7000 : 7000 + (m - 600); velas.push({ hora: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, o: p, h: p + 0.5, l: p - 0.5, c: p }); }
  const est = { saldo: 50000, piso: 48000, fase: 'EVALUACION' }, op = (d) => ({ completo: true, cierreMin: 960, decisiones: d });
  // desde el 3-dic C no abre en los primeros 30 min de NY: la entrada va a las 10:05 (7.005; mitad 7.010, TP 7.015)
  const tv = (ajustes) => ({ fecha: '2026-12-28', tt: 0, lado: 'C', fin: 604, decision: 'aprobar', at: 605, precio: 7005, contratos: 3, metaPts: 10, mitadPts: 5, origen: 'tv', ajustes });
  const ver = (r) => JSON.stringify(r.trades.map((t) => [t.motivo, t.contratos, t.salida]));
  let r = simularDia(C, '2026-12-28', [], velas, est, op([tv([])]));
  chequear('C con 3 MES de TV: cierra 2 en la mitad (+5) y 1 en el TP (+10)', r.trades.length === 2 && r.trades[0].contratos === 2 && /mitad/.test(r.trades[0].motivo) && r.trades[1].contratos === 1 && r.trades[1].salida === 7015, ver(r));
  r = simularDia(C, '2026-12-28', [], velas, est, op([tv([{ at: 606, quitarMitad: true }])]));
  chequear('Mitad borrada en TV: C ya no la cierra y el TP saca los 3', r.trades.length === 1 && r.trades[0].contratos === 3 && r.trades[0].salida === 7015 && !/mitad/.test(r.trades[0].motivo), ver(r));
  r = simularDia(C, '2026-12-28', [], velas, est, op([tv([{ at: 606, meta: null }])]));
  chequear('TP borrado en TV: C no cierra en el TP viejo (la mitad sí, el resto sigue)', r.trades.length === 2 && /mitad/.test(r.trades[0].motivo) && r.trades[1].salida !== 7015, ver(r));
  const fakeA = { sesionAhora: () => ({ dia: '2026-12-28' }), cal: { minutosET: () => 600 }, guardar() {}, tick() {}, ultimoPrecio: () => ({ precio: 7466 }),
    estado: { decisiones: [{ fecha: '2026-12-28', tt: 0, lado: 'C', fin: 733, decision: 'aprobar' }] },
    vivo: { C: { abiertas: [{ lado: 'C', senal: '12:13', parcialHecho: false, mitad: 7473.25 }] } } };
  let a = FondeoDemo.prototype.ajustar.call(fakeA, { fecha: '2026-12-28', tt: 0, lado: 'C', fin: 733, quitarMitad: true });
  chequear('ajustar con quitarMitad: guarda el ajuste', a.ok && a.ajuste.quitarMitad === true && fakeA.estado.decisiones[0].ajustes.length === 1, JSON.stringify(a));
  fakeA.vivo.C.abiertas[0] = { lado: 'C', senal: '12:13', parcialHecho: true, sinMitad: true, mitad: null };
  a = FondeoDemo.prototype.ajustar.call(fakeA, { fecha: '2026-12-28', tt: 0, lado: 'C', fin: 733, quitarMitad: true });
  chequear('ajustar con quitarMitad: una entrada que ya no tiene mitad no se ajusta otra vez', !a.ok && /ya no tiene mitad/.test(a.error), JSON.stringify(a));
  const srv = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  chequear('Servidor: la mitad que se pone en TV es del tamaño de la de C (hacia arriba: 2 de 3)', srv.includes('Math.ceil(contratos * CONFIG_FONDEO.parcialFrac)') && !srv.includes('Math.floor(contratos / 2)') && Math.ceil(3 * CF.parcialFrac) === 2);
  chequear('Servidor: el ajuste del vigilante le pasa quitarMitad a C', srv.includes("mitad: b.mitad, ...(b.quitarMitad ? { quitarMitad: true } : {}) });"));
  const py = 'C:/Users/gcarv/AppData/Local/Programs/Python/Python314/python.exe', pyTest = require('path').join(__dirname, 'pruebas_clic_maestro.py');
  if (require('fs').existsSync(py) && require('fs').existsSync(pyTest)) {
    const rr = require('child_process').spawnSync(py, [pyTest], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60000 });
    const fallasPy = String(rr.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('FALLA'));
    chequear('Vigilante (scripts/pruebas_clic_maestro.py): mitad y TP borrados, TP por todos y etiquetas de ganancia / pérdida', rr.status === 0 && !fallasPy.length, fallasPy.join(' | ') || String(rr.stderr || '').slice(-300));
  } else console.log('  (vigilante: este equipo no tiene el Python del clic maestro; se salta)');
}

seccion('HIRO: velas de 1 min del SPX de respaldo (src/hiro.js, 2026-12-28)');
{
  // Guillermo (28-dic): "porque no tomamos la informacion demo de trading view....ahi los datos estan en linea"; "hazlo ya". Con
  // TastyTrade caído el SPX no tenía velas: el PC las manda (TradingView o Yahoo) y HIRO las guarda solo sin dxLink.
  const { Hiro, msET } = require('../src/hiro');
  const fs = require('fs'), path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hiro-'));
  const h = new Hiro({ tt: null, dataDir: dir, log: () => {} });
  const F = '2026-12-24';
  h.fecha = F; h.velas = {}; h.cierrePrevio = null;   // un día pasado, para que ninguna vela quede "en el futuro"
  const v = (hm, c, fecha = F) => [msET(fecha, hm), c - 1, c + 1, c - 2, c];
  let r = h.ingerirRespaldo([v('09:31', 7000), v('09:32', 7001), [msET(F, '09:33') + 30000, 7000, 7001, 6999, 7000], v('08:00', 7000), v('09:34', 7000, '2026-12-23'), v('09:35', 9000)]);
  chequear('HIRO respaldo: guarda solo minutos en punto del día, 9:30–16:15, con precio de SPX',
    r.ok && r.recibidas === 2 && r.nuevas === 2 && Object.keys(h.velas).sort().join(',') === '09:31,09:32' && h.velas['09:32'].c === 7001, JSON.stringify({ r, k: Object.keys(h.velas) }));
  r = h.ingerirRespaldo([v('09:32', 7003), v('09:33', 7004)]);
  chequear('HIRO respaldo: suma lo nuevo y actualiza un minuto que ya vino de respaldo', r.nuevas === 1 && h.velas['09:32'].c === 7003 && h.serie(F).velas.length === 3 && !!h.serie(F).estado.respaldo, JSON.stringify(r));
  h.ws = {}; h.autorizado = true;
  r = h.ingerirRespaldo([v('09:34', 7005)]);
  chequear('HIRO respaldo: con dxLink conectado no se toca nada (dxLink manda)', r.ok && r.recibidas === 0 && !h.velas['09:34'] && /dxLink/.test(r.aviso || ''), JSON.stringify(r));
  h.ws = null;
  fs.rmSync(dir, { recursive: true, force: true });
}

seccion('Respaldo de velas: las de 1 min armadas leyendo un gráfico de 2 min (scripts/velas_muestreo.js, 2026-12-28)');
{
  // Guillermo (28-dic): "cuando tasty se caiga, tu haces lo necesario para que mes y mnq te traigan informacion de 1 minuto". El
  // MES no está a 1 minuto en TradingView: se lee la vela en curso del de 2 min y se arman las de 1 min. Con precios que cambian
  // solo entre lecturas (cada lectura ve todos), las velas armadas tienen que dar exactas.
  const { crearAgregador, pausaMs, simboloTV, minutosRes } = require('./velas_muestreo');
  chequear('Respaldo de velas: contrato del servidor → símbolo de TradingView',
    simboloTV('/MESH27:XCME') === 'CME_MINI:MESH2027' && simboloTV('/MNQZ26:XCME') === 'CME_MINI:MNQZ2026' && simboloTV('ESH27') === null && simboloTV(null) === null);
  chequear('Respaldo de velas: resolución de TradingView en minutos',
    minutosRes('1') === 1 && minutosRes('2') === 2 && minutosRes('1D') === 1440 && minutosRes('D') === 1440 && minutosRes('1S') === null && minutosRes('') === null);
  chequear('Respaldo de velas: lecturas cada 0,1 s junto al cambio de minuto y cada 0,25 s el resto',
    pausaMs(59000) === 100 && pausaMs(60100) === 100 && pausaMs(30000) === 250);
  const T = 1798464000000;                                           // minuto par (las velas de 2 min empiezan aquí)
  const precio = (k) => 7000 + Math.round(8 * Math.sin(k / 7) + 4 * Math.cos(k / 13)) * 0.25;   // cambia cada 250 ms
  const barra2m = (k) => {                                           // la vela de 2 min en curso tras la lectura k
    const k0 = Math.floor(k / 480) * 480; let h = -Infinity, l = Infinity;
    for (let i = k0; i <= k; i++) { h = Math.max(h, precio(i)); l = Math.min(l, precio(i)); }
    return [(T + k0 * 250) / 1000, precio(k0), h, l, precio(k), k - k0 + 1];
  };
  const real = (j) => { const p = []; for (let k = j * 240; k < (j + 1) * 240; k++) p.push(precio(k)); return [T + j * 60000, p[0], Math.max(...p), Math.min(...p), p[p.length - 1], 240]; };
  const armar = (desdeK, saltar = () => false) => {
    const a = crearAgregador();
    for (let k = desdeK; k < 960; k++) if (!saltar(k)) a.muestra(T + k * 250 + 10, barra2m(k));
    return a.completas(0, T + 3 * 60000 + 62001);
  };
  const v = armar(0);
  chequear('Respaldo de velas: 4 minutos completos, idénticos a las velas reales de 1 min (apertura, máximo, mínimo, cierre y volumen)',
    v.length === 4 && v.every((x, j) => JSON.stringify(x) === JSON.stringify(real(j))), JSON.stringify({ armadas: v, reales: [0, 1, 2, 3].map(real) }));
  const d = armar(240);
  chequear('Respaldo de velas: si empieza a leer con la vela de 2 min ya empezada, ese primer minuto no se entrega (sus extremos podrían ser del anterior)',
    d.length === 2 && d[0][0] === T + 2 * 60000 && JSON.stringify(d[1]) === JSON.stringify(real(3)), JSON.stringify(d.map((x) => x[0] - T)));
  const g = armar(0, (k) => k >= 240 + 80 && k < 240 + 100);       // 5 s sin lecturas en el minuto 1
  chequear('Respaldo de velas: un minuto con un hueco de más de 3 s entre lecturas no se entrega (lo completa Yahoo)',
    g.length === 3 && !g.some((x) => x[0] === T + 60000), JSON.stringify(g.map((x) => x[0] - T)));
  chequear('Respaldo de velas: solo las posteriores a la última vela que tenía el servidor', armar(0).length === 4 && crearAgregador().completas(0).length === 0
    && (() => { const a = crearAgregador(); for (let k = 0; k < 960; k++) a.muestra(T + k * 250 + 10, barra2m(k)); return a.completas(T + 60000, T + 3 * 60000 + 62001).map((x) => x[0] - T).join(',') === '120000,180000'; })());
  // al empezar la vela de 2 min, TradingView sigue mostrando la anterior hasta la primera operación (aquí 0,25 s): la apertura es la
  // de la vela nueva (7003), no el cierre de la anterior (7002)
  {
    const a = crearAgregador(), t0 = T + 120000, vieja = [T / 1000, 7000, 7005, 6995, 7002, 100];
    a.muestra(t0 - 100, vieja); a.muestra(t0 + 50, vieja); a.muestra(t0 + 150, vieja);
    let h = 7003, l = 7003, c = 7003, vol = 2;
    for (let ms = 250; ms <= 59900; ms += 250) {
      if (ms > 250) { c = 7003 + Math.round(6 * Math.sin(ms / 4000)) * 0.25; h = Math.max(h, c); l = Math.min(l, c); vol++; }
      a.muestra(t0 + ms, [t0 / 1000, 7003, h, l, c, vol]);
    }
    const r = a.completas(0, t0 + 62001);
    chequear('Respaldo de velas: la apertura del minuto en que empieza la vela grande es la suya, aunque llegue después del cambio de minuto',
      r.length === 1 && JSON.stringify(r[0]) === JSON.stringify([t0, 7003, h, l, c, vol]), JSON.stringify(r));
  }
  // un minuto sin operaciones no tiene vela (como en dxLink)
  {
    const a = crearAgregador(), b = [T / 1000, 7000, 7005, 6995, 7002, 100];
    for (let ms = 0; ms < 120000; ms += 250) a.muestra(T + ms + 10, b);
    chequear('Respaldo de velas: un minuto sin operaciones no se entrega', JSON.stringify(a.completas(0, T + 182001).map((x) => x[0] - T)) === '[0]',
      JSON.stringify(a.completas(0, T + 182001)));
  }
}

seccion('Capas de Discord: la curva de la Bola 8 guardada sin curva se completa sin duplicar ni pisar (src/capas_bola8.js, 31-dic)');
{
  const cb = require('../src/capas_bola8');
  const fsB = require('fs'), pathB = require('path');
  const informe = (extra = {}) => ({ sesgo: 'bearish', fuerza: 0.47, objetivo1: 7350, objetivo2: 7400, calls: 7350, puts: 7350, precio: 7355.83, ...extra });
  const curva = [[7285, 0.1], [7300, 0.4], [7315, 0.7], [7330, 0.9], [7345, 1], [7360, 0.8]];
  const H1 = '2026-12-29T10:01:00-05:00', H2 = '2026-12-29T10:17:00-05:00', H3 = '2026-12-29T10:32:00-05:00';
  const reg = (at, bola8) => ({ at, spx: 7400, bola8, tradytics: { sentimiento: 'bullish' } });

  // la forma guardada (la usa también el POST de siempre)
  chequear('Bola 8 guardada: sin sesgo ni objetivo no hay informe',
    cb.limpiarBola8(null) === null && cb.limpiarBola8({}) === null && cb.limpiarBola8({ fuerza: 0.5 }) === null && cb.limpiarBola8('texto') === null);
  const lim = cb.limpiarBola8({ ...informe({ sesgo: 'raro' }), fuerza: 'x', curva: [[7300, 0.5], [null, 1], ['a', 2], null, [7310]] });
  chequear('Bola 8 guardada: un sesgo fuera de la lista y un texto donde va un número quedan en null; la curva solo conserva los puntos válidos',
    lim.sesgo === null && lim.fuerza === null && lim.objetivo1 === 7350 && JSON.stringify(lim.curva) === '[[7300,0.5]]', JSON.stringify(lim));
  chequear('Bola 8 guardada: la curva se corta en 120 puntos y sin curva queda []',
    cb.limpiarBola8({ ...informe(), curva: Array.from({ length: 300 }, (_, i) => [7000 + i, 0.5]) }).curva.length === 120 && cb.limpiarBola8(informe()).curva.length === 0);

  // completar
  const dia = [reg(H1, informe({ curva: [] })), reg(H2, informe({ objetivo1: 7360, curva })), reg(H3, null)];
  const copia = JSON.stringify(dia);
  const r = cb.completarCurvas(dia, [{ at: H1, bola8: informe({ curva }) }]);
  chequear('Completar curva: el informe sin curva la recibe, y el registro conserva todo lo demás (SPX, Tradytics, objetivos)',
    r.completadas.length === 1 && r.completadas[0] === '2026-12-29T10:01:00' && JSON.stringify(r.registros[0].bola8.curva) === JSON.stringify(curva)
    && r.registros[0].spx === 7400 && r.registros[0].tradytics.sentimiento === 'bullish' && r.registros[0].bola8.objetivo1 === 7350 && r.registros.length === 3, JSON.stringify(r.completadas));
  chequear('Completar curva: no toca los otros registros (mismos objetos) ni muta los de entrada', r.registros[1] === dia[1] && r.registros[2] === dia[2] && JSON.stringify(dia) === copia);
  const otra = cb.completarCurvas(r.registros, [{ at: H1, bola8: informe({ curva }) }]);
  chequear('Completar curva: repetir la misma lectura no cambia nada (queda como «ya tiene curva»)',
    otra.completadas.length === 0 && otra.descartadas.length === 1 && otra.descartadas[0].motivo === 'ya tiene curva' && otra.registros[0] === r.registros[0]);
  const pisa = cb.completarCurvas(dia, [{ at: H2, bola8: informe({ objetivo1: 7360, curva: [[1, 0.5], [2, 0.5]] }) }]);
  chequear('Completar curva: nunca pisa una curva que ya existe, aunque la lectura nueva sea otra',
    pisa.completadas.length === 0 && pisa.descartadas[0].motivo === 'ya tiene curva' && JSON.stringify(pisa.registros[1].bola8.curva) === JSON.stringify(curva));
  const otroInforme = cb.completarCurvas(dia, [{ at: H1, bola8: informe({ objetivo1: 7000, curva }) }]);
  chequear('Completar curva: si la hora apunta a OTRO informe (objetivo, sesgo o precio distintos) no se toca',
    otroInforme.completadas.length === 0 && /no es el mismo informe/.test(otroInforme.descartadas[0].motivo) && otroInforme.registros[0].bola8.curva.length === 0
    && cb.completarCurvas(dia, [{ at: H1, bola8: informe({ sesgo: 'bullish', curva }) }]).completadas.length === 0
    && cb.completarCurvas(dia, [{ at: H1, bola8: informe({ precio: 7300, curva }) }]).completadas.length === 0);
  const sinCurva = cb.completarCurvas(dia, [{ at: H1, bola8: informe() }]);
  const sinInforme = cb.completarCurvas(dia, [{ at: H1, bola8: null }]);
  const sinHora = cb.completarCurvas(dia, [{ at: '2026-12-29T10:02:00-05:00', bola8: informe({ curva }) }]);
  const sinBola = cb.completarCurvas(dia, [{ at: H3, bola8: informe({ curva }) }]);
  chequear('Completar curva: sin curva en la lectura, sin informe, hora sin registro y registro sin Bola 8 se descartan con su motivo y no cambian nada',
    [sinCurva, sinInforme, sinHora, sinBola].every((x) => x.completadas.length === 0 && x.descartadas.length === 1 && JSON.stringify(x.registros) === copia)
    && /no trae curva/.test(sinCurva.descartadas[0].motivo) && /no trae el informe/.test(sinInforme.descartadas[0].motivo)
    && /ningún registro con esa hora/.test(sinHora.descartadas[0].motivo) && /no tiene Bola 8/.test(sinBola.descartadas[0].motivo),
    [sinCurva, sinInforme, sinHora, sinBola].map((x) => (x.descartadas[0] || {}).motivo).join(' | '));
  chequear('Completar curva: la hora se compara hasta los segundos y sin la zona (con o sin «-05:00»)',
    cb.completarCurvas(dia, [{ at: '2026-12-29T10:01:00', bola8: informe({ curva }) }]).completadas.length === 1
    && cb.completarCurvas(dia, [{ at: '2026-12-29T10:01:00-04:00', bola8: informe({ curva }) }]).completadas.length === 1
    && cb.completarCurvas(dia, [{ at: '2026-12-29T10:01:30-05:00', bola8: informe({ curva }) }]).completadas.length === 0);
  const nada = cb.completarCurvas(null, null);
  chequear('Completar curva: con datos vacíos o rotos no se cae', nada.registros.length === 0 && nada.completadas.length === 0 && nada.descartadas.length === 0
    && cb.completarCurvas([{ spx: 1 }, null, { at: '' }], [null, {}, { at: 5 }, { at: '' }]).completadas.length === 0);

  // el servidor lo usa: la puerta pide la clave, guarda copia antes de escribir y no deja el archivo a medias; el POST de siempre usa la misma forma
  const srvCapas = fsB.readFileSync(pathB.join(__dirname, '..', 'server.js'), 'utf8');
  chequear('Capas: POST /api/capas/bola8 pide la clave, guarda la copia .bola8.bak antes de escribir y renombra un temporal; el POST de siempre usa la misma forma guardada',
    /app\.post\('\/api\/capas\/bola8', \(req, res\) => \{\s+if \(capasSinClave\(req, res\)\) return;/.test(srvCapas) && srvCapas.includes("'.bola8.bak'")
    && /fs\.renameSync\(f \+ '\.tmp', f\)/.test(srvCapas) && srvCapas.includes('bola8: capasBola8.limpiarBola8(b8)'));
}
(async () => {
  // Pruebas de unidad asincronas (2026-11-09, ejecutor de TastyTrade): se esperan antes del resumen.
  await Promise.all(pruebasAsync);
  if (LOCAL) await conServidorLocal(async (base) => { await humo(base); await humoPost(base); await humoMnq(base); });
  if (HUMO) await humo();
  console.log('\n' + '='.repeat(70));
  if (fail) {
    console.log(` ${ok} pasaron, ${fail} FALLARON`);
    console.log(' No desplegar hasta resolverlas:');
    for (const f of fallos) console.log(`   - ${f}`);
  } else {
    console.log(` ${ok} pruebas pasaron` + (HUMO ? ' (incluido el humo de endpoints)' : ' (unidad; falta --humo)'));
  }
  if (conocidosVistos.length) {
    console.log(`
 ${conocidosVistos.length} rotura(s) CONOCIDA(S) sin resolver: ${conocidosVistos.join(', ')}`);
    console.log(' No frenan el despliegue, pero siguen rotas. Ver CONOCIDOS en scripts/pruebas.js.');
  }
  console.log('='.repeat(70));
  process.exit(fail ? 1 : 0);
})();
