'use strict';
require('dotenv').config();
const express = require('express');
const path    = require('path');
const fs      = require('fs');
const { TastytradeClient }                              = require('./src/tastytrade');
const { TradierClient }                                 = require('./src/tradier');
const { buildMetrics, buildEquityCurve, buildCalendar } = require('./src/metrics');
const { agruparPosiciones, posicionesTradierAOptionStrat } = require('./src/optionstrat');
const { esIndice, sectorDe, simboloYahoo }              = require('./src/indices');
// El calendario de la NYSE — feriados, medios dias y "hay mercado hoy?". Vive en
// un modulo propio desde el 2026-09-06 porque esta tabla estaba SOLO aca y los
// otros seis guards del repo (gamma_daemon, su vigilante, los dos collectors
// del premercado, el collector de muros y el viejo isWeekdayET) solo
// sabian de sabados y domingos. Ver la cabecera de src/calendario_nyse.js.
const calendario = require('./src/calendario_nyse');
const pinDominante = require('./src/pin_dominante');   // MODO SOMBRA: no opera, ver vigilarPinSombra
const ibAtmSombra = require('./src/ib_atm_sombra');    // MODO SOMBRA: no opera, ver vigilarIbAtmSombra
const mediodia = require('./src/mediodia');            // IB de las 12:30 en el MVS — OPERA en el sandbox, ver checkMediodia
const ironballs = require('./src/ironballs');
const ironballsAle = require('./src/ironballs_ale');  // Entradas de Alejandro (foto OptionStrat) — ver POST /api/ironballs/ale          // Alertas de Pipe (Iron Balls) leidas de WhatsApp — ver POST /api/ironballs/alerta
const isMarketHours     = calendario.enHorarioDeMercado;   // 9:30-16:00 ET (13:00 en medio dia), sin fines de semana ni feriados
const esDiaDeMercadoET  = calendario.esDiaDeMercado;       // solo el dia: habil y no feriado
const esMedioDiaNYSE    = calendario.esMedioDia;
const fechaET           = calendario.fechaET;

const app  = express();
const PORT = process.env.PORT || 3000;

// ── MODO_PRUEBAS: levantar el servidor SIN que opere (2026-08-22) ───────────
//
// Con MODO_PRUEBAS=1 no se programa ni un solo ciclo periodico. Las rutas
// siguen respondiendo igual, que es lo unico que la prueba de humo necesita.
//
// Por que hacia falta: hasta hoy la unica forma de comprobar que un endpoint no
// se cae era desplegarlo y pedirselo a produccion — o sea, DESPUES. El 2026-08-22
// se subio un ReferenceError que tumbo /api/spx/reversion-sombra con un 500 en
// cada request y se descubrio 20 minutos mas tarde, de casualidad. `node -c` no
// lo ve porque no es un error de sintaxis.
//
// Aclaracion, para no exagerar el riesgo: local YA no operaba — hay una guarda
// que deshabilita la auto-ejecucion fuera de Railway ("Entorno LOCAL detectado").
// Lo que MODO_PRUEBAS agrega es que los 19 ciclos ni siquiera se programen: el
// arranque queda rapido y determinista, no consulta al broker ni a Yahoo cada 30
// segundos y no dispara el monitor de notificaciones. Una prueba de humo tiene
// que medir las rutas, no competir con doce temporizadores.
//
// Sin la variable, el comportamiento es identico al de siempre: cicloDeTrading
// es setInterval y ya.
const MODO_PRUEBAS = process.env.MODO_PRUEBAS === '1';
function cicloDeTrading(fn, ms) {
  if (MODO_PRUEBAS) return null;
  return setInterval(fn, ms);
}
if (MODO_PRUEBAS) console.log('[MODO_PRUEBAS] ciclos periodicos APAGADOS — solo se sirven rutas');

// ── NLV History ────────────────────────────────────────────────
// Snapshots históricos obtenidos de TastyTrade (fin de mes)
// ── Directorio de datos persistentes ────────────────────────
// En Railway: agrega un volumen montado en /data para persistencia entre deploys
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
// Red de seguridad global (2026-11-21, ver src/red_seguridad.js): un error no atrapado en cualquier parte ya no apaga
// el robot; se anota y se ve en /api/health. Si hay más de 10 excepciones en 1 min, reinicia limpio.
const redSeguridad = require('./src/red_seguridad').instalar({ dataDir: DATA_DIR });
if (DATA_DIR !== __dirname) {
  try { require('fs').mkdirSync(DATA_DIR, { recursive: true }); } catch(e) {}
  console.log('[DATA] Usando volumen persistente:', DATA_DIR);
}

// Timestamp ISO con offset real de America/New_York (2026-07-23, a pedido del
// usuario: toda la bitacora debe referenciarse a hora Nueva York, no Bogota).
// A diferencia del viejo helper de Bogota (offset fijo -05:00, valido siempre
// porque Colombia no tiene horario de verano), Nueva York SI observa DST
// (EDT UTC-4 / EST UTC-5) -- un offset fijo quedaria mal la mitad del ano, asi
// que el offset se calcula en vivo con Intl en vez de hardcodearlo.
function nowETIso() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now).reduce((a, p) => { a[p.type] = p.value; return a; }, {});
  const offsetName = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', timeZoneName: 'shortOffset',
  }).formatToParts(now).find(p => p.type === 'timeZoneName').value; // "GMT-4" o "GMT-5"
  const offsetHours = parseInt(offsetName.replace('GMT', ''), 10) || 0;
  const offsetStr = (offsetHours <= 0 ? '-' : '+') + String(Math.abs(offsetHours)).padStart(2, '0') + ':00';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offsetStr}`;
}

// ── Local vs produccion — evitar doble ejecucion real ───────
// El servidor local (npm run dev) y el de Railway corren el mismo codigo de
// forma independiente contra la MISMA cuenta de Tradier. Si ambos estan
// activos a la vez durante horario de mercado, los dos vigilan y pueden
// intentar operar por su cuenta sin saberlo el uno del otro (2026-07-07:
// el local ejecuto un Iron Condor real que quedo huerfano de seguimiento
// al caerse el proceso antes de confirmar el fill). Desde ahora, solo
// Railway (donde SI existe RAILWAY_VOLUME_MOUNT_PATH) ejecuta ordenes
// reales en Tradier — el local sigue generando/mostrando señales y
// corriendo el resto del sistema normalmente, solo sin tocar la cuenta.
const IS_PRODUCTION = !!process.env.RAILWAY_VOLUME_MOUNT_PATH;
if (!IS_PRODUCTION) {
  console.log('[SPX] Entorno LOCAL detectado — auto-ejecucion en Tradier deshabilitada (solo produccion/Railway opera la cuenta real).');
}

// Fecha de HOY en hora del Este, no en UTC. Bug real (2026-08-04, a partir de
// un reporte del usuario: "el dato de julio y agosto lo veo raro"): los
// snapshots de NLV se guardaban con todayStr() (fecha UTC) pero el guard de
// dia habil usa esDiaDeMercadoET() (dia ET). Despues de las 8pm ET (7pm en
// invierno) la fecha UTC ya es la del dia siguiente, asi que un arranque o
// redeploy un viernes de noche pasaba el guard (ET dice viernes) y escribia el
// snapshot bajo la fecha del SABADO -- de ahi salio el "2026-08-01" que quedo
// en el historial de produccion. Si eso cae en la ultima noche habil de un
// mes, corre la frontera del mes y le acredita a un mes dias del otro, que es
// exactamente el sintoma reportado. Todo lo que fecha un dia de MERCADO usa
// esta funcion; todayStr() (UTC) queda solo para rangos de consulta a la API,
// donde adelantarse un dia es inofensivo.
const todayStrET = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

// Sabado/domingo de una fecha 'YYYY-MM-DD'. Mediodia UTC al parsear para que
// ninguna zona horaria corra la fecha a la vispera.
function isWeekendDate(dateStr) {
  const day = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  return day === 0 || day === 6;
}

// Descarta snapshots fechados en fin de semana. Se aplica al LEER, no al
// escribir, para que tambien limpie los que ya quedaron guardados en el
// volumen de Railway (ese archivo no se puede editar a mano desde aca) y para
// que cualquier fuga futura quede neutralizada sola. NO toca NLV_SEED: esos
// son valores de cierre de mes cargados a mano -- 2026-02-28 es un sabado a
// proposito -- y se vuelven a aplicar encima al construir el historial.
function dropWeekendSnapshots(history) {
  const out = {};
  for (const [d, v] of Object.entries(history)) if (!isWeekendDate(d)) out[d] = v;
  return out;
}

// ms hasta la proxima ocurrencia de HH:MM hora del Este. No se puede usar un
// offset UTC fijo: 20:35 UTC son las 4:35pm ET solo en horario de verano; en
// EST (nov-mar) son las 3:35pm, 25 minutos ANTES del cierre, asi que el
// snapshot "de cierre" de todo el invierno se tomaba con el mercado abierto.
// Mismo error de offset fijo que ya se corrigio en getETHour() (src/spx.js).
function msUntilET(hour, minute) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour12: false,
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date()).reduce((a, x) => (a[x.type] = x.value, a), {});
  const nowMs = ((+p.hour % 24) * 60 + +p.minute) * 60000 + (+p.second) * 1000;
  let delta = (hour * 60 + minute) * 60000 - nowMs;
  if (delta <= 0) delta += 24 * 3600 * 1000;
  return delta;
}

const NLV_FILE = path.join(DATA_DIR, 'nlv_history.json');
/* Snapshots de Net Liq cargados A MANO, para los meses anteriores a que el
   sistema empezara a guardarlos solo. NO son el capital aportado: eso se lee del
   ledger con `sumaAportes()` y da $10.676,03 (tres depositos, 9 y 12 de feb).
   ⚠️ El 13-feb decia "deposito inicial" y no lo es — es un Net Liq aproximado,
   $32 por debajo de lo depositado, metido a mano. No se corrige porque no hay
   dato del broker de esa fecha con que reemplazarlo; inventarlo seria peor. */
const NLV_SEED = {
  '2026-02-13': 10644.00,   // Net Liq aproximado del primer dia operado
  '2026-02-28': 11328.69,
  '2026-03-30': 9730.48,
  '2026-04-30': 9208.64,
};

function loadNlvHistory() {
  try {
    if (fs.existsSync(NLV_FILE)) {
      return { ...NLV_SEED, ...dropWeekendSnapshots(JSON.parse(fs.readFileSync(NLV_FILE, 'utf8'))) };
    }
  } catch(e) { /* ignorar */ }
  return { ...NLV_SEED };
}

// overwrite:false -- no pisar un snapshot que ya exista para esa fecha. Lo usa
// el guardado del ARRANQUE: el valor bueno del dia es el de las 4:35pm ET
// (scheduleDaily), y un restart a media manana no debe reemplazarlo por un NLV
// intradia. Bug real (2026-08-04): asi es como la misma fecha terminaba con
// valores distintos segun el server -- 2026-07-28 valia 8493.04 en local y
// 8472.80 en produccion. El guardado programado si pisa: ese es el cierre.
function saveNlvSnapshot(dateStr, nlv, { overwrite = true } = {}) {
  const history = loadNlvHistory();
  if (!overwrite && history[dateStr] != null) return false;
  history[dateStr] = nlv;
  fs.writeFileSync(NLV_FILE, JSON.stringify(history, null, 2), 'utf8');
  return true;
}

// Bug real (2026-08-01, encontrado a partir de un reporte del usuario: "la curva
// semanal de Tradier solo muestra la ultima semana"): el loop anterior arrancaba en
// i=1 y solo acumulaba el CAMBIO entre snapshots consecutivos en el bucket de la
// semana del snapshot MAS RECIENTE del par -- la semana del primer snapshot nunca
// recibia su propio bucket (no hay "anterior" con el que restar), asi que
// desaparecia por completo del resultado. computeMonthlyNlv (debajo) ya tenia el
// patron correcto (cada entrada recibe su propio mes, comparado contra el ultimo
// valor del mes anterior) desde antes -- se porta el mismo patron aca, solo
// cambiando mes por semana.
function computeWeeklyNlv(nlvHistory, currentNlv) {
  const entries = Object.entries(nlvHistory).sort((a,b) => a[0].localeCompare(b[0]));
  const today = todayStrET();
  const allEntries = (esDiaDeMercadoET() ? [...entries, [today, currentNlv]] : entries).map(([d, v]) => [d, v, weekKey(d)]);

  const weeklyMap = {};
  const prevNlvByWeek = {};
  for (let i = 0; i < allEntries.length; i++) {
    const [, nlv, wk] = allEntries[i];
    if (!(wk in prevNlvByWeek)) {
      // Primer dato de esta semana: el punto de partida es el ULTIMO valor
      // conocido de una semana anterior (o el propio valor, si es la primera
      // semana con datos -- esa primera entrada queda en 0, igual que
      // computeMonthlyNlv para el primer mes).
      const prevWkEntries = allEntries.filter(([, , w]) => w < wk);
      prevNlvByWeek[wk] = prevWkEntries.length ? prevWkEntries[prevWkEntries.length-1][1] : nlv;
    }
    weeklyMap[wk] = +(nlv - prevNlvByWeek[wk]).toFixed(2);
  }
  return weeklyMap;
}

// Mes = ultimo NLV del mes menos el ultimo NLV anterior al mes. Los buckets
// asi calculados suman el cambio total de la cuenta -- verificado contra el
// historial real: 10644 + suma(feb..ago) da el NLV actual con menos de 1
// centavo de deriva (cada mes va redondeado a 2 decimales). Esa es la
// propiedad que hace util a esta metrica frente al P&L realizado, que no
// tiene por que cuadrar con el saldo.
//
// Limitacion que queda en pie: si un mes se queda sin snapshot en sus ultimos
// dias de mercado, el resultado de esos dias se le acredita al mes siguiente
// (no se pierde ni se duplica, pero se corre de mes). No hay forma de repartirlo
// sin el dato; lo que se ataca es la causa -- que no falten snapshots -- via
// todayStrET/msUntilET/overwrite arriba.
function computeMonthlyNlv(nlvHistory, currentNlv) {
  const entries = Object.entries(nlvHistory).sort((a,b) => a[0].localeCompare(b[0]));
  // Agregar snapshot de hoy -- solo si hoy es dia habil (ver esDiaDeMercadoET),
  // mismo criterio que computeWeeklyNlv.
  const today = todayStrET();
  const allEntries = esDiaDeMercadoET() ? [...entries, [today, currentNlv]] : entries;

  const monthlyMap = {};
  const prevNlvByMonth = {};
  for (let i = 0; i < allEntries.length; i++) {
    const [date, nlv] = allEntries[i];
    const mo = date.slice(0, 7);
    // `in` y no un chequeo de verdad: un mes anterior que cerro exactamente en
    // 0 es falsy y volveria a recalcular la base en cada iteracion.
    if (!(mo in prevNlvByMonth)) {
      // Primer dato de este mes: start = último valor del mes anterior
      const prevMoEntries = allEntries.filter(([d]) => d.slice(0,7) < mo);
      const prevVal = prevMoEntries.length ? prevMoEntries[prevMoEntries.length-1][1] : nlv;
      prevNlvByMonth[mo] = prevVal;
    }
    monthlyMap[mo] = +(nlv - prevNlvByMonth[mo]).toFixed(2);
  }
  return monthlyMap;
}

// ── Cliente TastyTrade ─────────────────────────────────────────
const tt = new TastytradeClient({
  clientSecret:  process.env.TT_CLIENT_SECRET,
  refreshToken:  process.env.TT_REFRESH_TOKEN,
  // legacy fallback por si acaso
  sessionToken:  process.env.TT_SESSION_TOKEN,
  accountNumber: process.env.TT_ACCOUNT_NUMBER,
});
tt.startAutoRefresh();

// ── HIRO propio (2026-11-20) — ver src/hiro.js. Conexión de DATOS aparte (dxLink, solo lectura), no toca órdenes.
// Arranca solo en horario de mercado; con MODO_PRUEBAS no se enciende.
const { Hiro } = require('./src/hiro');
const hiro = new Hiro({ tt, dataDir: DATA_DIR });
if (!MODO_PRUEBAS && process.env.HIRO_APAGADO !== '1') hiro.start();

// ── Prueba de fondeo DEMO (2026-11-29) — ver src/fondeo_demo.js. Evaluación MyFundedFutures Rapid EOD 50K SIMULADA con trades
// virtuales de MES sobre el precio del SPX, con las entradas de la señal 15m/2m de Discord data. No manda órdenes a ningún bróker.
// ── MES minuto a minuto (2026-12-01) — ver src/mes.js. Velas de 1 min del futuro MES (contrato vigente), de día y de noche, por la
// conexión de datos de TastyTrade. La prueba de fondeo se mide con este precio (es lo que se opera en MFFU). Apagar con MES_APAGADO=1.
const { Mes, contratoDe: contratoMes, realDeMs, sesionDe: sesionMesDe } = require('./src/mes');
const mes = new Mes({ tt, dataDir: DATA_DIR, log: (m) => console.log(m) });
if (!MODO_PRUEBAS && process.env.MES_APAGADO !== '1') mes.start();
const { FondeoDemo, pasaFiltroNoche } = require('./src/fondeo_demo');
const fondeoDemo = new FondeoDemo({ hiro, calendario, dataDir: DATA_DIR, log: (m) => console.log(m), mes });
if (!MODO_PRUEBAS && process.env.FONDEO_DEMO_APAGADO !== '1') { setTimeout(() => fondeoDemo.tick(), 20000); setInterval(() => fondeoDemo.tick(), 60000); }
// 3-dic-2026: 5.º libro de la Demo Tasty, US500 futuros (señal 15m/2m de Discord data sobre el precio del SPX, $5/pt). Usa las
// mismas velas del SPX que la prueba de fondeo. Apagar con US500_APAGADO=1.
const { Us500Demo, filasUs500 } = require('./src/us500_demo');
const us500Demo = new Us500Demo({ calendario, dataDir: DATA_DIR, log: (m) => console.log(m), velasDe: (f) => fondeoDemo.velasDe(f), previas: (f) => hiro.velasPrevias(f) });
if (!MODO_PRUEBAS && process.env.US500_APAGADO !== '1') { setTimeout(() => us500Demo.tick(), 25000); setInterval(() => us500Demo.tick(), 60000); }

// ── Gamma propia minuto a minuto (2026-11-28) — ver src/gamma_propia.js. Cadena 0DTE del SPX cada 60 s en horario de
// mercado → GEX por strike, flip, mayores, dominantes, max change y convexidad para la hoja "Discord data" (estilo
// GAMMAlito). Solo lee la cadena; no decide nada. Apagar con GAMMA_PROPIA_APAGADO=1.
const { GammaPropia } = require('./src/gamma_propia');
const gammaPropia = new GammaPropia({ dataDir: DATA_DIR, puerto: process.env.PORT || 3000,
  spotRespaldo: () => { try { return getFreshSigmaLevels()?.spxPrice || null; } catch { return null; } } });
if (!MODO_PRUEBAS && process.env.GAMMA_PROPIA_APAGADO !== '1') gammaPropia.start();

// ── Cliente Tradier (sandbox) — ejecución automática de spreads SPX ──
const tradier = new TradierClient({});

// ── Ejecutor del direccional en TastyTrade (2026-11-09) — ver src/ejecutor_tasty.js ──
// Interruptor: spxConfig.trading.ejecutorTendencia = 'tradier' (default, como siempre) | 'tasty_demo' | 'tasty_real'.
// En 'tasty_demo' el direccional NO toca Tradier: valida la orden con /orders/dry-run de TastyTrade, llena cruzando
// el spread con la misma marca del libro propio (marcarPaper) y lleva su cuenta demo de $10.000. 'tasty_real' todavia
// no esta implementado: con ese valor el direccional no abre nada y lo deja en el log (nunca cae a otro modo solo).
const { crearEjecutorTasty, cuentaDemoTendencia, asentarCierreDemo, modoValido: modoEjecutorValido } = require('./src/ejecutor_tasty');
const ejecutorTasty = crearEjecutorTasty({
  tt,
  cuenta: () => process.env.CLIC_REAL_CUENTA || tt.accountNumber,
  marcar: (legs, lado) => marcarPaper(legs, lado),   // declarada mas abajo (hoisting de funcion)
});
const CAPITAL_DEMO_TENDENCIA = Number(process.env.TENDENCIA_DEMO_CAPITAL || 10000);
// Meta diaria por libro (Guillermo 2026-11-16): con $200 de ganancia CERRADA en el día, el libro no abre más trades.
// Aplica a Robot SPX y a Entradas Manuales (allí pregunta en vez de frenar); NO a Señales Sigma ni a Iron Balls.
const META_DIA_LIBRO = Number(process.env.LIBRO_META_DIA || 200);

// ── Archivo permanente (2026-11-09) — ver src/archivo.js ──
// Copia por dia, sin tope, de las lecturas de gamma/muros y del log de decisiones, que en sus archivos
// de siempre se recortan (10.000 y 5.000 entradas). GET /api/archivo y /api/archivo/:tipo/:fecha.
const archivo = require('./src/archivo').crearArchivo({ dataDir: DATA_DIR });

// ── Direccional v2 (2026-11-09) — ver src/filtros_v2.js ──
const { configV2, parametrosSalidaV2, decidirV2 } = require('./src/filtros_v2');

const _cache = new Map();
function cached(k, s, fn) {
  const h = _cache.get(k);
  if (h && Date.now() < h.exp) return Promise.resolve(h.v);
  return fn().then(v => { _cache.set(k, { v, exp: Date.now() + s * 1000 }); return v; });
}
function bustCache() { _cache.clear(); }

// ⚠️ FECHA UTC. Solo para RANGOS de consulta a la API (un rango que se pasa un
// dia por arriba no rompe nada). Cualquier cosa que feche un DIA DE MERCADO —el
// informe entero de la Bitacora: calendario, reportes, asignaciones, ano
// gravable— usa todayStrET(). Norma del usuario, 2026-09-05: "todo el informe de
// bitacora tasty es con hora nueva york". A partir de las 8pm ET, esta funcion
// ya devuelve MANANA.
const todayStr = () => new Date().toISOString().slice(0, 10);

/* El capital aportado se LEE del ledger, NUNCA se escribe a mano. Estuvo fijo en
   `10644` en cuatro sitios (la curva, el PDF y las dos entradas del chat de IA)
   cuando lo realmente depositado son $10.676,03 — y un numero a mano se queda
   viejo al primer deposito nuevo, en silencio. */
function aportesDe(items = []) {
  return items
    .filter(t => t['transaction-type'] === 'Money Movement' &&
                 /Deposit|Withdrawal/i.test(t['transaction-sub-type'] || ''))
    .map(t => ({
      date: (t['transaction-date'] || '').slice(0, 10),
      val:  parseFloat(t['net-value'] || t.value || 0) *
            ((t['net-value-effect'] || t['value-effect']) === 'Credit' ? 1 : -1),
    }))
    .filter(a => a.date);
}
function sumaAportes(items = []) {
  return +aportesDe(items).reduce((a, x) => a + x.val, 0).toFixed(2);
}
/* Version cacheada para los sitios que NO tienen el historial completo a mano:
   el chat de IA puede pedir un sub-periodo, donde el deposito inicial ni aparece. */
function capitalAportado() {
  return cached('capital-aportado', 3600, async () =>
    sumaAportes(await tt.getAllTransactions('2026-02-01', todayStr())));
}
// Bug real (2026-08-01, encontrado por el usuario: "hay reportes de agosto,
// algo esta mal" -- un sabado, sin mercado abierto, ya aparecia un bucket de
// agosto en la curva de capital de Tradier): ni el snapshot programado
// (scheduleDaily/scheduleDailyTradier) ni el snapshot que se guarda AL
// ARRANCAR el servidor tenian un chequeo de dia habil -- cada reinicio del
// proceso (nodemon, redeploy de Railway, o simplemente un fin de semana
// donde igual corre el timer diario) escribia un snapshot con la fecha de
// HOY, incluso sabado/domingo, ensuciando computeWeeklyNlv/computeMonthlyNlv
// con un "cambio" que en realidad no corresponde a ningun dia de mercado
// real. Se usa la fecha ET (no la del servidor) para decidir, mismo criterio
// que el resto del sistema (ver src/calendario_nyse.js).
// (2026-09-06) Aqui vivia isWeekdayET(), que solo miraba sabado/domingo. El
// nombre era honesto y el chequeo insuficiente: un feriado NYSE es tan poco un
// dia de mercado como un domingo, y el 2026-09-07 —Labor Day— este guard iba a
// dejar pasar un snapshot de Net Liq fechado en un dia sin campana, que es el
// MISMO bug del bucket de agosto en sabado que el usuario cazo el 2026-08-01,
// entrando por la otra puerta. Se reemplazo por esDiaDeMercadoET (importado
// arriba desde src/calendario_nyse), que valida fin de semana Y feriado.
//
// Los snapshots de feriado que ya esten guardados NO se limpian al leer, a
// diferencia de los de fin de semana (dropWeekendSnapshots): NLV_SEED tiene un
// sabado a proposito (2026-02-28, cierre de mes cargado a mano) y borrar por
// calendario podria llevarse un valor legitimo puesto a mano. Se corta la
// entrada de datos nuevos, no el historial.
const daysAgo  = n  => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

app.use(express.json({ limit: '25mb', type: ['application/json', 'text/plain'] }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Puerta de escritura (2026-11-16) — ver src/puerta.js ──
// Cubre TODA dirección /api que escribe. Sin BITACORA_TOKEN en Railway está apagada (todo como antes); con el token
// queda en AVISO (deja pasar y anota quién escribió sin clave); con BITACORA_PUERTA=cerrada responde 401.
const puerta = require('./src/puerta').crearPuerta({ dataDir: DATA_DIR });
app.use(puerta.middleware);
if (process.env.MODO_PRUEBAS !== '1') setInterval(() => puerta.guardar(), 30000).unref();
// La lista de avisos solo se entrega a quien trae la clave (lleva direcciones IP y navegadores).
app.get('/api/puerta/avisos', (req, res) => {
  if (puerta.estado() !== 'apagada' && !puerta.traeClave(req)) return res.status(401).json({ ok: false, puerta: true, error: 'pide la clave' });
  res.json({ ok: true, estado: puerta.estado(), avisos: puerta.lista() });
});
app.get('/api/puerta/estado', (req, res) => res.json({ ok: true, estado: puerta.estado() }));

// Balance + posiciones + Greeks
app.get('/api/overview', async (req, res) => {
  try {
    const data = await cached('overview', 60, async () => {
      const [balances, positions] = await Promise.all([tt.getBalances(), tt.getPositions()]);
      // Obtener Greeks + mark en tiempo real para posiciones de opciones
      const optionSymbols = positions
        .filter(p => p['instrument-type'] === 'Equity Option')
        .map(p => p.symbol);
      const greeks = await tt.getGreeks(optionSymbols);

      // Obtener mark-price en tiempo real via /market-data
      const markMap = {};
      try {
        const BATCH = 50;
        for (let i = 0; i < optionSymbols.length; i += BATCH) {
          const batch = optionSymbols.slice(i, i + BATCH);
          const params = batch.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
          const d = await tt._req(`/market-data?${params}`);
          for (const item of (d.data?.items || [])) {
            const mk = parseFloat(item.mark || item.mid || 0);
            if (mk > 0) markMap[item.symbol] = mk;
          }
        }
      } catch(e) { /* si falla, usará average-daily como fallback */ }

      // Adjuntar Greeks y mark-price a cada posición
      const posWithGreeks = positions.map(p => ({
        ...p,
        greeks: greeks[p.symbol] || null,
        'mark-price': markMap[p.symbol] || null,
      }));
      return { balances, positions: posWithGreeks, ts: new Date().toISOString() };
    });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Curva de capital desde transacciones
// Solo incluye trades reales (excluye Money Movement = depósitos/retiros)
function weekKey(dateStr) {
  if (!dateStr) return '';
  const d    = new Date(dateStr + 'T12:00:00Z');
  const jan1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - jan1) / 86400000) + jan1.getUTCDay() + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

app.get('/api/curve', async (req, res) => {
  try {
    const data = await cached('curve', 300, async () => {
      const allItems = await tt.getAllTransactions('2026-02-01', todayStr());

      // Excluir depósitos, retiros y movimientos de dinero
      // Curva mensual: Trade + Receive Deliver (incluye liquidaciones de asignaciones)
      const curveItems = allItems.filter(tx =>
        tx['transaction-type'] === 'Trade' ||
        tx['transaction-type'] === 'Receive Deliver' ||
        tx['transaction-type'] === 'Fee'
      );
      // Calendario diario: solo Trade (evita ruido de settlements en días sueltos)
      const calItems = allItems.filter(tx => tx['transaction-type'] === 'Trade');

      const byDay = {};
      curveItems.forEach(tx => {
        const d = (tx['transaction-date'] || '').slice(0, 10);
        if (!d) return;
        const val    = parseFloat(tx['net-value'] || tx['value'] || 0);
        const effect = tx['net-value-effect'] || tx['value-effect'] || 'Debit';
        byDay[d] = (byDay[d] || 0) + val * (effect === 'Credit' ? 1 : -1);
      });

      const calByDay = {};
      calItems.forEach(tx => {
        const d = (tx['transaction-date'] || '').slice(0, 10);
        if (!d) return;
        const v = parseFloat(tx['net-value'] || 0) * (tx['net-value-effect'] === 'Credit' ? 1 : -1);
        calByDay[d] = (calByDay[d] || 0) + v;
      });

      // NLV real (fuente de verdad) — obtener primero
      const currentNlv = await tt.getBalances().then(b => parseFloat(b?.['net-liquidating-value']||0)).catch(()=>0);
      const nlvHistory = loadNlvHistory();

      /* El capital aportado se LEE del ledger, no se escribe a mano. Estaba fijo
         en 10644 y los depositos reales suman $10.676,03 (tres: $1,00 el 9-feb y
         $10.666,04 + $8,99 el 12-feb), asi que la curva arrancaba $32,03 por
         debajo y el drawdown se medía contra un pico falso.
         Lo aportado ANTES del primer dia operado es el punto de partida; un
         deposito o retiro posterior mueve la curva su propio dia, o la curva se
         despegaria del Net Liq real. Se mantiene fuera de `byDay` a proposito:
         byMonth/byWeek son P&L, y un deposito no es un resultado. */
      const aportes = aportesDe(allItems);

      const primerDiaOperado = Object.keys(byDay).sort()[0] || '';
      const aportePorDia = {};
      let initial = 0;
      for (const a of aportes) {
        if (!primerDiaOperado || a.date <= primerDiaOperado) initial += a.val;
        else aportePorDia[a.date] = (aportePorDia[a.date] || 0) + a.val;
      }
      initial = +initial.toFixed(2);

      const labels  = [...new Set([...Object.keys(byDay), ...Object.keys(aportePorDia)])].sort();
      let running   = initial;
      const values  = labels.map(d => {
        running += (byDay[d] || 0) + (aportePorDia[d] || 0);
        return +running.toFixed(2);
      });
      if (values.length > 0 && currentNlv > 0) {
        values[values.length - 1] = +currentNlv.toFixed(2);
      }

      const calendar = {};
      Object.keys(calByDay).forEach(d => { calendar[d] = +calByDay[d].toFixed(2); });

      // Calcular drawdown sobre Net Liq real (snapshots), no sobre P&L acumulado
      let peak = initial, maxDD = 0, maxDDPct = 0;
      const nlvPoints = Object.entries(nlvHistory).sort((a,b)=>a[0].localeCompare(b[0])).map(([,v])=>v);
      if (currentNlv > 0) nlvPoints.push(currentNlv);
      const ddSource = nlvPoints.length >= 2 ? nlvPoints : values;
      ddSource.forEach(v => {
        if (v > peak) peak = v;
        const dd = peak - v;
        if (dd > maxDD) { maxDD = dd; maxDDPct = dd / peak * 100; }
      });

      // byMonth y byWeek desde datos completos (Trade + Receive Deliver)
      const byMonth = {};
      const byWeek  = {};
      Object.keys(byDay).forEach(d => {
        const mo = d.slice(0, 7);
        byMonth[mo] = (byMonth[mo] || 0) + byDay[d];
        const wk = weekKey(d);
        byWeek[wk]  = (byWeek[wk]  || 0) + byDay[d];
      });

      // NLV-based monthly P&L (fuente de verdad = Net Liq real)
      const nlvByMonth = computeMonthlyNlv(nlvHistory, currentNlv);

      const nlvByWeek = computeWeeklyNlv(nlvHistory, currentNlv);

      return {
        curve: { labels, values, initial, maxDD: +maxDD.toFixed(2), maxDDPct: +maxDDPct.toFixed(2) },
        calendar, byMonth, byWeek,
        nlvByMonth, nlvByWeek,
        nlvSnapshots: Object.entries(nlvHistory).sort((a,b)=>a[0].localeCompare(b[0])).concat([[todayStrET(), currentNlv]]),
        ts: new Date().toISOString()
      };
    });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Transacciones + métricas (solo Trade para métricas)
app.get('/api/transactions', async (req, res) => {
  try {
    const sd = req.query.startDate || '2026-02-01';
    const ed = req.query.endDate   || todayStr();
    const ck = `txns_${sd}_${ed}`;
    const data = await cached(ck, 120, async () => {
      const allItems = await tt.getAllTransactions(sd, ed);
      // Pasar Trade + Receive Deliver al metrics (cash settlements, assignments, exercises)
      const tradeItems = allItems.filter(tx =>
        tx['transaction-type'] === 'Trade' ||
        tx['transaction-type'] === 'Receive Deliver'
      );
      // `limit: 0` — sin recorte. El calendario resuelve el detalle de un dia
      // filtrando `metrics.strategies` por fecha; con el tope de 200 round-trips
      // los meses viejos quedaban MUDOS (feb y mar 2026: el 100% de los dias
      // salian "Sin trades este dia" aunque la casilla mostrara P&L). Medido el
      // 2026-09-05: 304 round-trips en el rango, 56 de 127 dias en blanco.
      const metrics = buildMetrics(tradeItems, { limit: 0 });
      return { items: allItems, metrics, ts: new Date().toISOString() };
    });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Operaciones de hoy
app.get('/api/today', async (req, res) => {
  try {
    const data = await cached('today', 30, async () => {
      // Fecha ET: "hoy" es un dia de mercado, no un dia UTC. Con todayStr()
      // esta tarjeta se vaciaba sola despues de las 8pm ET (7pm en invierno),
      // porque pedia las transacciones de MANANA.
      const d = todayStrET();
      return { items: await tt.getAllTransactions(d, d), ts: new Date().toISOString() };
    });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/refresh', (req, res) => { bustCache(); res.json({ ok: true }); });

// La Rueda — configuración de activos
const WHEEL_CFG = path.join(DATA_DIR, 'wheel_config.json');

function loadWheelConfig() {
  try {
    if (fs.existsSync(WHEEL_CFG)) return JSON.parse(fs.readFileSync(WHEEL_CFG,'utf8'));
  } catch(e) {}
  return { underlyings: ['JBLU','NU'] };
}
function saveWheelConfig(cfg) {
  fs.writeFileSync(WHEEL_CFG, JSON.stringify(cfg, null, 2), 'utf8');
}

app.get('/api/wheel-config', (req, res) => res.json(loadWheelConfig()));

app.post('/api/wheel-config', (req, res) => {
  const { action, underlying, startDate } = req.body;
  const cfg = loadWheelConfig();
  const sym = (underlying||'').toUpperCase().trim();
  if (!sym) return res.status(400).json({ error: 'Ticker requerido' });
  if (action === 'add') {
    const exists = cfg.underlyings.find(u => (typeof u === 'string' ? u : u.symbol) === sym);
    if (!exists) cfg.underlyings.push(startDate ? { symbol: sym, startDate } : sym);
    else if (startDate && typeof exists === 'string') {
      const idx = cfg.underlyings.indexOf(exists);
      cfg.underlyings[idx] = { symbol: sym, startDate };
    }
  }
  if (action === 'remove') cfg.underlyings = cfg.underlyings.filter(u => (typeof u === 'string' ? u : u.symbol) !== sym);
  if (action === 'setStartDate') {
    const idx = cfg.underlyings.findIndex(u => (typeof u === 'string' ? u : u.symbol) === sym);
    if (idx >= 0) cfg.underlyings[idx] = { symbol: sym, startDate: startDate || null };
  }
  saveWheelConfig(cfg);
  bustCache();
  res.json(cfg);
});

// Buying Power Dashboard
app.get('/api/bp-dashboard', async (req, res) => {
  try {
    const data = await cached('bp-dashboard', 60, async () => {
      const [balances, positions] = await Promise.all([tt.getBalances(), tt.getPositions()]);
      const cfg = loadWheelConfig();
      const wheelSymbols = new Set(cfg.underlyings.map(u => typeof u === 'string' ? u : u.symbol));

      const derivAvail  = parseFloat(balances['derivative-buying-power'] || 0);
      const equityAvail = parseFloat(balances['equity-buying-power'] || 0);
      const nlv         = parseFloat(balances['net-liquidating-value'] || 0);

      function parseSym(sym) {
        const m = (sym||'').trim().match(/([A-Z/ ]+?)\s*(\d{6})([CP])(\d{8})$/);
        if (!m) return {};
        return {
          optType: m[3],
          strike:  parseInt(m[4]) / 1000,
          expiry:  `20${m[2].slice(0,2)}-${m[2].slice(2,4)}-${m[2].slice(4,6)}`,
        };
      }

      // Separar equity (acciones) de opciones
      const equityPos = positions.filter(p => p['instrument-type'] === 'Equity');
      const optPos    = positions.filter(p => p['instrument-type'] === 'Equity Option');

      // Underlyings con acciones (para saber qué calls son CCs cubiertas)
      const stockUnds = new Set(equityPos.map(p => p['underlying-symbol']));

      // Agrupar opciones por (underlying, expiry, optType) para detectar spreads
      const optGroups = {};
      for (const p of optPos) {
        const und   = p['underlying-symbol'] || '';
        const parsed = parseSym(p.symbol || '');
        const key   = `${und}|${parsed.expiry}|${parsed.optType}`;
        if (!optGroups[key]) optGroups[key] = { und, expiry: parsed.expiry, optType: parsed.optType, shorts: [], longs: [] };
        const isShort = (p['quantity-direction'] || '').toLowerCase() === 'short';
        const entry = {
          sym: (p.symbol||'').trim(), strike: parsed.strike,
          qty: Math.abs(parseFloat(p.quantity || 0)),
          avgP: parseFloat(p['average-open-price'] || 0),
        };
        if (isShort) optGroups[key].shorts.push(entry);
        else          optGroups[key].longs.push(entry);
      }

      // Calcular BP de cada grupo de opciones (detectando spreads)
      const ruedaOptPos = [];
      const specOptPos  = [];

      for (const g of Object.values(optGroups)) {
        const isWheel = wheelSymbols.has(g.und);
        const arr = isWheel ? ruedaOptPos : specOptPos;
        const { shorts, longs, und, expiry, optType } = g;

        if (shorts.length > 0 && longs.length > 0) {
          // SPREAD: calcular ancho máximo de spread × 100 × qty mínima
          const shortStrikes = shorts.map(s => s.strike);
          const longStrikes  = longs.map(s => s.strike);
          const qty = Math.min(
            shorts.reduce((s,x) => s + x.qty, 0),
            longs.reduce((s,x)  => s + x.qty, 0)
          );
          let width;
          if (optType === 'P') {
            width = Math.max(...shortStrikes) - Math.min(...longStrikes);
          } else {
            width = Math.max(...longStrikes) - Math.min(...shortStrikes);
          }
          const bpUsed = Math.max(0, width) * 100 * qty;
          const sS = optType === 'P' ? Math.min(...shortStrikes) : Math.min(...shortStrikes);
          const lS = optType === 'P' ? Math.min(...longStrikes)  : Math.max(...longStrikes);
          arr.push({ underlying: und, type: 'Spread', qty, bpUsed: +bpUsed.toFixed(2),
            label: `${optType === 'P' ? 'Put' : 'Call'} spread $${lS}/$${Math.max(...shortStrikes)} (${expiry})` });

        } else if (shorts.length > 0) {
          // SHORT sin long: CSP/CC naked
          for (const s of shorts) {
            let bpUsed, label;
            if (optType === 'C' && (isWheel || stockUnds.has(und))) {
              bpUsed = 0;
              label  = `CC $${s.strike} cubierta (${expiry})`;
            } else {
              bpUsed = s.strike * 100 * s.qty;
              label  = `${optType === 'P' ? 'CSP' : 'Short Call'} $${s.strike} (${expiry})`;
            }
            arr.push({ underlying: und, type: 'Short Option', qty: s.qty, bpUsed: +bpUsed.toFixed(2), label });
          }
        }
        // Longs sin short: no consumen BP adicional (prima ya pagada)
      }

      // Acciones: avgPrice × qty (usan equity BP, no derivative)
      const ruedaStockPos = [];
      const specStockPos  = [];
      for (const p of equityPos) {
        const und  = p['underlying-symbol'] || p.symbol || '';
        const qty  = Math.abs(parseFloat(p.quantity || 0));
        const avgP = parseFloat(p['average-open-price'] || 0);
        const entry = { underlying: und, type: 'Equity', qty,
          bpUsed: +(avgP * qty).toFixed(2), label: `${qty} acc @ $${avgP.toFixed(2)}` };
        if (wheelSymbols.has(und)) ruedaStockPos.push(entry);
        else                       specStockPos.push(entry);
      }

      const ruedaOptBP   = ruedaOptPos.reduce((s, p)   => s + p.bpUsed, 0);
      const specOptBP    = specOptPos.reduce((s, p)    => s + p.bpUsed, 0);
      const ruedaStockBP = ruedaStockPos.reduce((s, p) => s + p.bpUsed, 0);
      const specStockBP  = specStockPos.reduce((s, p)  => s + p.bpUsed, 0);

      // ── BP usado: el dato REAL del broker, no la estimacion ────────────
      // Hasta el 2026-08-06 la base era `ruedaOptBP + specOptBP + derivAvail`,
      // donde los dos primeros salen de estimar cada posicion (naked =
      // strike x 100, spread = ancho x 100). Eso asume que todo esta asegurado
      // al 100% en efectivo, pero la cuenta es de MARGEN: el requisito real es
      // una fraccion. Resultado el 2026-08-06: la hoja decia 10.250 usados
      // cuando Tastytrade reportaba 5.181,37 — casi el doble — y la base salia
      // 13.698 en vez de 8.630.
      //
      // Ademas parecia "congelado": la estimacion solo depende de strikes y
      // anchos, que no se mueven, asi que el numero no cambiaba en todo el dia
      // aunque el BP real si fluctuara.
      //
      // `used-derivative-buying-power` viene en /balances y es el consumo real.
      // (El endpoint por posicion, /margin-requirements, da 404 — ver CLAUDE.md.)
      const usedReal = parseFloat(balances['used-derivative-buying-power'] || 0);
      const estimado = ruedaOptBP + specOptBP;

      // Tastytrade no desglosa el BP por estrategia, asi que el total real se
      // reparte entre Rueda y Especulacion con la MISMA proporcion que daba la
      // estimacion. El total y el % libre quedan exactos (que es lo que decide
      // si se puede abrir otra posicion); el reparto interno sigue siendo
      // aproximado y esta documentado como tal.
      const usarReal   = usedReal > 0;
      const factor     = usarReal && estimado > 0 ? usedReal / estimado : 1;
      const ruedaOptBPReal = usarReal ? ruedaOptBP * factor : ruedaOptBP;
      const specOptBPReal  = usarReal ? specOptBP  * factor : specOptBP;
      const usadoTotal     = usarReal ? usedReal : estimado;

      const optionsBase = usadoTotal + derivAvail || 1;
      const ruedaBP = ruedaOptBPReal + ruedaStockBP;
      const specBP  = specOptBPReal  + specStockBP;
      const libreBP = derivAvail;
      const base    = optionsBase;

      // Reparto = BP de derivados (solo opciones): usado_rueda + usado_spec + libre
      // Los stocks van aparte (pool de equity BP distinto)
      const pctRueda = +(ruedaOptBPReal / base * 100).toFixed(1);
      const pctSpec  = +(specOptBPReal  / base * 100).toFixed(1);
      const pctLibre = +(libreBP        / base * 100).toFixed(1);

      return {
        base:        +base.toFixed(2),          // usado real + disponible
        ruedaBP:     +ruedaOptBPReal.toFixed(2), // opciones Rueda (BP real repartido)
        specBP:      +specOptBPReal.toFixed(2),  // opciones Spec  (BP real repartido)
        libreBP:     +libreBP.toFixed(2),        // derivative BP disponible
        ruedaStockBP: +ruedaStockBP.toFixed(2), // info adicional: stocks Rueda
        specStockBP:  +specStockBP.toFixed(2),  // info adicional: stocks Spec
        nlv,
        pctRueda, pctSpec, pctLibre,
        derivAvail:  +derivAvail.toFixed(2),
        equityAvail: +equityAvail.toFixed(2),
        // Trazabilidad del cambio del 2026-08-06: que dice el broker y que decia
        // la estimacion vieja, para poder auditar la diferencia desde la UI.
        usedReal:      +usedReal.toFixed(2),
        usedEstimado:  +estimado.toFixed(2),
        bpFuente:      usarReal ? 'broker' : 'estimado',
        targets:  { rueda: 50, spec: 25, libre: 25 },
        ruedaPos:  [...ruedaOptPos, ...ruedaStockPos],
        specPos:   [...specOptPos,  ...specStockPos],
        ts: new Date().toISOString(),
      };
    });
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// La Rueda — datos
app.get('/api/wheel', async (req, res) => {
  try {
    const data = await cached('wheel', 120, async () => {
      const { buildWheelData } = require('./src/wheel');
      const cfg = loadWheelConfig();
      const [items, positions] = await Promise.all([
        tt.getAllTransactions('2026-02-01', todayStr()),
        tt.getPositions(),
      ]);
      const underlyingSymbols = cfg.underlyings.map(u => typeof u === 'string' ? u : u.symbol);
      return { wheels: buildWheelData(items, positions, cfg.underlyings), underlyings: underlyingSymbols, ts: new Date().toISOString() };
    });
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// NLV History — snapshots diarios
app.get('/api/nlv-history', (req, res) => {
  try {
    const history = loadNlvHistory();
    res.json({ history });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
//  IMPUESTOS — hoja de trabajo fiscal (Colombia)
// ══════════════════════════════════════════════════════════════════
// Ver src/impuestos.js para el marco normativo y la lógica de cálculo.
// La documentación de respaldo vive fuera del repo, en
// "01_Sigma/reporte impuestos financiero legal/".

const { buildImpuestos } = require('./src/impuestos');

const IMP_GASTOS_FILE   = path.join(DATA_DIR, 'impuestos_gastos.json');
const IMP_CONFIG_FILE   = path.join(DATA_DIR, 'impuestos_config.json');
const IMP_PERDIDAS_FILE = path.join(DATA_DIR, 'impuestos_perdidas.json');
const TRM_CACHE_FILE    = path.join(DATA_DIR, 'trm_cache.json');

function loadJsonSafe(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch(e) {}
  return fallback;
}
function saveJsonSafe(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

const loadImpGastos   = () => loadJsonSafe(IMP_GASTOS_FILE, []);
const loadImpPerdidas = () => loadJsonSafe(IMP_PERDIDAS_FILE, []);
const loadImpConfig   = () => ({
  otrosIngresosCOP: 0,          // salario, honorarios, arriendos — fuera de la bitácora
  deduccionesEspecialesCOP: 0,  // AFC, pensión voluntaria, medicina prepagada, vivienda
  dependientes: 0,              // 72 UVT c/u, máx 4 — fuera del límite del 40%
  anticipoPct: 75,              // art. 807 ET: 25% 1er año, 50% 2do, 75% 3ro+
  ...loadJsonSafe(IMP_CONFIG_FILE, {}),
});

/**
 * Serie de TRM desde datos.gov.co (Superfinanciera).
 *
 * Se cachea en disco por año: la TRM de un año cerrado no cambia nunca, y
 * la del año en curso se refresca si el cache quedó viejo. Sin esto habría
 * que pegarle al portal en cada carga de la pestaña.
 */
async function getTrmMap(year, { force = false } = {}) {
  const cache = loadJsonSafe(TRM_CACHE_FILE, {});
  const entry = cache[year];
  const hoy   = todayStr();
  const anioEnCurso = Number(hoy.slice(0, 4)) === Number(year);

  // Un año cerrado con datos ya no se vuelve a pedir. El año en curso se
  // refresca si el cache no se actualizó hoy.
  if (!force && entry?.map && Object.keys(entry.map).length) {
    if (!anioEnCurso || entry.updatedAt?.slice(0, 10) === hoy) return entry.map;
  }

  try {
    const url = `https://www.datos.gov.co/resource/32sa-8pi3.json`
              + `?$limit=1000&$where=vigenciadesde>='${year}-01-01T00:00:00.000'`
              + ` and vigenciadesde<='${year}-12-31T23:59:59.000'`;
    const r = await fetch(encodeURI(url), { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`datos.gov.co HTTP ${r.status}`);
    const rows = await r.json();

    const map = {};
    for (const row of rows) {
      const d = (row.vigenciadesde || '').slice(0, 10);
      const v = parseFloat(row.valor);
      if (d && Number.isFinite(v)) map[d] = v;
    }
    if (!Object.keys(map).length) throw new Error('serie de TRM vacía');

    cache[year] = { map, updatedAt: new Date().toISOString(), fuente: 'datos.gov.co/32sa-8pi3' };
    saveJsonSafe(TRM_CACHE_FILE, cache);
    return map;
  } catch (e) {
    // Degradar al cache viejo antes que romper la pestaña: una TRM
    // desactualizada por unos días es mucho menos malo que no mostrar nada.
    console.error('[impuestos] TRM:', e.message);
    if (entry?.map) return entry.map;
    return {};
  }
}

// ── SOLO LOCAL (2026-08-14) ────────────────────────────────────────────────
// Los 10 endpoints de impuestos NO se registran en Railway. La app no tiene
// ninguna autenticacion (0 coincidencias de auth en todo server.js) y la URL
// de produccion es publica, asi que exponerlos ahi significa dejar abiertos
// 3 POST y 3 DELETE sobre gastos deducibles, otros ingresos, dependientes y
// perdidas compensables — datos fiscales personales.
//
// Los archivos de datos ya estaban protegidos por .gitignore y el volumen de
// produccion se verifico vacio ({"gastos":[]}) el 2026-08-14, asi que no hubo
// filtracion. Esto evita que la haya el dia que alguien use el dashboard
// desplegado en vez del local.
//
// El guard va sobre el registro de rutas, no sobre el require ni los helpers:
// asi el modulo sigue cargando igual y no cambia nada mas. Se deja el bloque
// sin re-indentar a proposito, para que el diff sean dos lineas y no 150.
//
// Si algun dia hace falta en produccion, lo que falta es autenticacion, no
// quitar este guard.
if (!process.env.RAILWAY_VOLUME_MOUNT_PATH) {

// Hoja fiscal de un año gravable
app.get('/api/impuestos', async (req, res) => {
  try {
    const year = Number(req.query.year) || Number(todayStrET().slice(0, 4));

    const [trmMap, txData] = await Promise.all([
      getTrmMap(year, { force: req.query.refreshTrm === '1' }),
      (async () => {
        // El rango cubre el año completo. Se acota al inicio real de la
        // cuenta para no pedirle a Tastytrade meses que no existen.
        const sd = `${year}-01-01`;
        // El ano gravable se decide en ET: a las 8pm del 31-dic en Nueva York, UTC
        // ya es 1-ene y la hoja fiscal se cambiaba sola de ano.
        const ed = Number(todayStrET().slice(0, 4)) === year ? todayStrET() : `${year}-12-31`;
        return cached(`imp_txns_${year}`, 300, async () => {
          const allItems = await tt.getAllTransactions(sd, ed);
          const tradeItems = allItems.filter(tx =>
            tx['transaction-type'] === 'Trade' ||
            tx['transaction-type'] === 'Receive Deliver'
          );
          // limit:0 — sin recorte. El default de 200 sirve para las pestañas
          // de análisis, pero un año gravable tiene que entrar completo o el
          // total declarado queda por debajo del real.
          return { items: allItems, metrics: buildMetrics(tradeItems, { limit: 0 }) };
        });
      })(),
    ]);

    const strategies = txData.metrics.strategies || [];

    const nlvObj = loadNlvHistory();
    const nlvHistory = Object.entries(nlvObj)
      .map(([date, nlv]) => ({ date, nlv: Number(nlv) || 0 }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const hoja = buildImpuestos({
      strategies,
      items:    txData.items,
      nlvHistory,
      trmMap,
      year,
      config:   loadImpConfig(),
      gastos:   loadImpGastos(),
      perdidas: loadImpPerdidas(),
    });

    hoja.trmInfo = {
      dias:    Object.keys(trmMap).length,
      ultima:  Object.keys(trmMap).sort().pop() || null,
      valor:   trmMap[Object.keys(trmMap).sort().pop()] || null,
      fuente:  'datos.gov.co · Superfinanciera (32sa-8pi3)',
    };

    res.json(hoja);
  } catch (e) {
    console.error('[impuestos]', e);
    res.status(500).json({ error: e.message });
  }
});

// Años con movimiento, para el selector de la pestaña
app.get('/api/impuestos/years', (req, res) => {
  try {
    const nlv   = Object.keys(loadNlvHistory()).map(d => Number(d.slice(0, 4)));
    const gast  = loadImpGastos().map(g => Number((g.fecha || '').slice(0, 4)));
    const anios = [...new Set([...nlv, ...gast, Number(todayStr().slice(0, 4))])]
      .filter(y => Number.isFinite(y) && y > 2000)
      .sort((a, b) => b - a);
    res.json({ years: anios });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Gastos deducibles (art. 107 ET) ────────────────────────────────
app.get('/api/impuestos/gastos', (req, res) => res.json({ gastos: loadImpGastos() }));

app.post('/api/impuestos/gastos', (req, res) => {
  try {
    const gastos = loadImpGastos();
    const g = {
      id:            `g_${Date.now()}`,
      fecha:         req.body.fecha || todayStr(),
      proveedor:     req.body.proveedor || '',
      paisProveedor: req.body.paisProveedor || 'USA',
      concepto:      req.body.concepto || '',
      categoria:     req.body.categoria || 'Otros',
      moneda:        req.body.moneda || 'USD',
      valorOriginal: Number(req.body.valorOriginal) || 0,
      trm:           Number(req.body.trm) || 0,
      valorCOP:      Number(req.body.valorCOP) || 0,
      medioPago:     req.body.medioPago || '',
      tipoSoporte:   req.body.tipoSoporte || '',
      numeroSoporte: req.body.numeroSoporte || '',
      deducible:     req.body.deducible !== false,
      notas:         req.body.notas || '',
      createdAt:     new Date().toISOString(),
    };
    // Si vino en USD con TRM pero sin COP, se calcula acá y no en el front:
    // así el valor guardado siempre es coherente con su propia TRM.
    if (!g.valorCOP && g.valorOriginal && g.trm) g.valorCOP = Math.round(g.valorOriginal * g.trm);
    gastos.push(g);
    saveJsonSafe(IMP_GASTOS_FILE, gastos);
    res.json(g);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/impuestos/gastos/:id', (req, res) => {
  try {
    const gastos = loadImpGastos().filter(g => g.id !== req.params.id);
    saveJsonSafe(IMP_GASTOS_FILE, gastos);
    res.json({ ok: true, restantes: gastos.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Pérdidas fiscales compensables (arts. 147, 330 ET) ─────────────
app.get('/api/impuestos/perdidas', (req, res) => res.json({ perdidas: loadImpPerdidas() }));

app.post('/api/impuestos/perdidas', (req, res) => {
  try {
    const perdidas = loadImpPerdidas();
    const p = {
      id:                `p_${Date.now()}`,
      anoOrigen:         Number(req.body.anoOrigen) || 0,
      cedula:            req.body.cedula || 'Rentas no laborales',
      perdidaOriginalCOP: Number(req.body.perdidaOriginalCOP) || 0,
      saldoPendienteCOP: Number(req.body.saldoPendienteCOP ?? req.body.perdidaOriginalCOP) || 0,
      // Art. 147 ET: 12 años contados desde el año siguiente al de origen
      anoVencimiento:    (Number(req.body.anoOrigen) || 0) + 12,
      notas:             req.body.notas || '',
      createdAt:         new Date().toISOString(),
    };
    perdidas.push(p);
    saveJsonSafe(IMP_PERDIDAS_FILE, perdidas);
    res.json(p);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/impuestos/perdidas/:id', (req, res) => {
  try {
    const perdidas = loadImpPerdidas().filter(p => p.id !== req.params.id);
    saveJsonSafe(IMP_PERDIDAS_FILE, perdidas);
    res.json({ ok: true, restantes: perdidas.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Supuestos del contribuyente ────────────────────────────────────
app.get('/api/impuestos/config', (req, res) => res.json(loadImpConfig()));

app.post('/api/impuestos/config', (req, res) => {
  try {
    const cfg = { ...loadImpConfig(), ...req.body, updatedAt: new Date().toISOString() };
    saveJsonSafe(IMP_CONFIG_FILE, cfg);
    res.json(cfg);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

} // ── fin del bloque SOLO LOCAL de impuestos ────────────────────────────────

app.get('/api/debug-today-strategies', async (req, res) => {
  try {
    // ET, no UTC: "hoy" es un dia de mercado. Con todayStr() esto pedia las
    // operaciones de MANANA a partir de las 8pm de Nueva York — el mismo fallo
    // que vacio la tarjeta de /api/today.
    const today = todayStrET();
    const txData = await tt.getAllTransactions(today, today);
    const { buildMetrics } = require('./src/metrics');
    const m = buildMetrics(txData);
    res.json({
      total: (m.strategies||[]).length,
      strategies: (m.strategies||[]).map(s => ({
        key:          s.key,
        underlying:   s.underlying,
        openDate:     s.openDate,
        closeDate:    s.closeDate,
        stratType:    s.stratType,
        pnl:          s.pnl,
        closeOrderId: s.closeOrderId,
      }))
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// /api/margin-raw se borro el 2026-08-22. Devolvia 500 en cada request porque
// TastyTrade responde 404 a /accounts/<acct>/margin-requirements, no lo llamaba
// nadie —ni el frontend ni los scripts— y getMarginRequirements() (src/tastytrade.js)
// solo existia para servirlo. Lo encontro la primera corrida de la bateria de
// pruebas. Si algun dia hace falta el margen por API, se vuelve a escribir con
// la ruta que TastyTrade tenga entonces; resucitar esta no ahorraria nada.

// `commit` / `arrancadoEn` (2026-08-20): hasta hoy no habia forma de saber, desde
// afuera, QUE version esta corriendo en produccion. Cada despliegue se verificaba
// buscando algun campo nuevo en alguna respuesta, y un cambio que solo toca logica
// interna —como el del Iron Condor midiendo contra la cadena real— no deja ninguno:
// quedaba sin confirmar. Railway inyecta RAILWAY_GIT_COMMIT_SHA en el entorno, asi
// que basta con exponerlo. `arrancadoEn` distingue "ya redesplego" de "sigue el
// proceso viejo" cuando el SHA no esta disponible.
const ARRANCADO_EN = new Date().toISOString();
app.get('/api/health', (req, res) => res.json({
  ok: true, auth: !!tt.accessToken,
  tokenLen: (tt.accessToken || '').length,
  account: tt.accountNumber,
  commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || null,
  arrancadoEn: ARRANCADO_EN,
  uptimeSeg: Math.round(process.uptime()),
  erroresGlobales: (({ total, ultimo }) => ({ total, ultimo: ultimo && { tipo: ultimo.tipo, ts: ultimo.ts, mensaje: ultimo.mensaje } }))(redSeguridad.resumen()),
  ts: new Date().toISOString()
}));

// ── Reporte PDF ───────────────────────────────────────────────
app.get('/report', async (req, res) => {
  try {
    const [bal, positions, txData] = await Promise.all([
      tt.getBalances(),
      tt.getPositions(),
      tt.getAllTransactions('2026-02-01', todayStr()),
    ]);
    const { buildMetrics } = require('./src/metrics');
    const m        = buildMetrics(txData);
    const nlv      = parseFloat(bal?.['net-liquidating-value'] || 0);
    const initial  = await capitalAportado();
    const totalRet = initial ? ((nlv - initial) / initial * 100).toFixed(2) : '0.00';
    const nlvHist  = loadNlvHistory();
    const nlvByMonth = computeMonthlyNlv(nlvHist, nlv);
    const today    = todayStrET();

    // Consolidar estrategias
    const allLegs  = m.strategies || [];
    const spreadMap = new Map();
    for (const leg of allLegs) {
      const isSpread = /Spread|Condor|Strangle/i.test(leg.stratType||'');
      const key = isSpread
        ? (leg.key || `${leg.underlying}_${leg.openDate}_${leg.closeDate}_${leg.stratType}`)
        : (leg.key || leg.symbol || Math.random().toString());
      if (!spreadMap.has(key)) spreadMap.set(key, { ...leg, pnl: 0, openValue: 0, closeValue: 0 });
      const s = spreadMap.get(key);
      s.pnl        += leg.pnl        || 0;
      s.openValue  += leg.openValue  || 0;
      s.closeValue += leg.closeValue || 0;
    }
    const trades = [...spreadMap.values()].sort((a,b) => new Date(b.closeDate)-new Date(a.closeDate));
    const recentTrades = trades.slice(0, 10);

    // Stats por estrategia
    const byStrat = {};
    trades.forEach(t => {
      const k = t.stratType || 'Otro';
      if (!byStrat[k]) byStrat[k] = { trades:0, wins:0, pnl:0 };
      byStrat[k].trades++;
      if (t.pnl > 0) byStrat[k].wins++;
      byStrat[k].pnl += t.pnl;
    });

    // Posiciones consolidadas
    const posMap = new Map();
    positions.filter(p => p['instrument-type'] !== 'Unknown').forEach(p => {
      const und = p['underlying-symbol'];
      if (!posMap.has(und)) posMap.set(und, { underlying:und, legs:[], pnlNoReal:0 });
      const op  = parseFloat(p['average-open-price']||0);
      const cp  = parseFloat(p['mark-price'] || p['average-daily-market-close-price'] || p['close-price']||0);
      const qty = parseFloat(p.quantity||0);
      const mul = parseFloat(p.multiplier||1);
      const dir = p['quantity-direction']==='Short' ? -1 : 1;
      const pnl = dir*(cp-op)*qty*mul;
      posMap.get(und).pnlNoReal += pnl;
      posMap.get(und).legs.push(p);
    });
    const openPositions = [...posMap.values()];
    const totalPnlNoReal = openPositions.reduce((a,b)=>a+b.pnlNoReal,0);

    const fa$ = n => '$' + Math.abs(parseFloat(n)||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
    const f$  = n => { const v=parseFloat(n)||0; return (v>=0?'+':'')+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); };
    const cc  = n => parseFloat(n)>=0?'pos':'neg';

    const monthRows = Object.entries(nlvByMonth).sort().map(([mo,pnl]) => {
      const label = new Date(+mo.slice(0,4), +mo.slice(5,7)-1).toLocaleDateString('es-CO',{month:'long',year:'numeric'});
      return `<tr>
        <td>${label.charAt(0).toUpperCase()+label.slice(1)}</td>
        <td class="${cc(pnl)}">${f$(pnl)}</td>
        <td class="${cc(pnl)}">${initial?(pnl/initial*100).toFixed(2)+'%':'—'}</td>
      </tr>`;
    }).join('');

    const stratRows = Object.entries(byStrat)
      .sort((a,b)=>b[1].pnl-a[1].pnl)
      .map(([k,v]) => `<tr>
        <td>${k}</td>
        <td>${v.trades}</td>
        <td>${v.trades?Math.round(v.wins/v.trades*100):0}%</td>
        <td class="${cc(v.pnl)}">${f$(v.pnl)}</td>
      </tr>`).join('');

    const tradeRows = recentTrades.map(t => `<tr>
      <td>${t.closeDate}</td>
      <td><strong>${t.underlying}</strong></td>
      <td>${t.stratType||'—'}</td>
      <td>${t.durationDays===0?'Intradía':t.durationDays+'d'}</td>
      <td class="pos">${t.openValue?'+'+fa$(Math.abs(t.openValue)):'—'}</td>
      <td class="${cc(t.pnl)}"><strong>${f$(t.pnl)}</strong></td>
    </tr>`).join('');

    const posRows = openPositions.map(p => {
      const mainLeg = p.legs[0];
      return `<tr>
        <td><strong>${p.underlying}</strong></td>
        <td>${p.legs.length > 1 ? 'Spread/Multi' : mainLeg['instrument-type']==='Equity'?'Acciones':'Opción'}</td>
        <td>${p.legs.length}</td>
        <td class="${cc(p.pnlNoReal)}">${f$(p.pnlNoReal)}</td>
      </tr>`;
    }).join('');

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Bitácora Tasty — Informe ${today}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color:#1a1a2e; background:#fff; font-size:13px; }

  /* PORTADA */
  .cover { height:100vh; display:flex; flex-direction:column; justify-content:center; align-items:center;
    background:linear-gradient(135deg,#0d1117 0%,#161b27 50%,#0d1117 100%); color:#fff; text-align:center; page-break-after:always; }
  .cover-logo { font-size:48px; margin-bottom:20px; }
  .cover-title { font-size:36px; font-weight:700; letter-spacing:2px; color:#13d68f; margin-bottom:8px; }
  .cover-sub { font-size:18px; color:#8892a4; margin-bottom:40px; }
  .cover-trader { font-size:22px; font-weight:600; color:#f5c842; margin-bottom:8px; }
  .cover-date { font-size:14px; color:#4e5a70; }
  .cover-divider { width:80px; height:3px; background:linear-gradient(90deg,#13d68f,#5b82e6); margin:24px auto; border-radius:2px; }

  /* CONTENIDO */
  .page { padding:40px 48px; page-break-after:always; }
  .page:last-child { page-break-after:auto; }

  h1 { font-size:22px; color:#0d1117; border-bottom:2px solid #13d68f; padding-bottom:8px; margin-bottom:24px; }
  h2 { font-size:16px; color:#161b27; margin:24px 0 12px; font-weight:600; }

  /* KPI CARDS */
  .kpi-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:16px; margin-bottom:32px; }
  .kpi-card { background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:18px; text-align:center; }
  .kpi-label { font-size:10px; color:#64748b; text-transform:uppercase; letter-spacing:.08em; margin-bottom:6px; }
  .kpi-value { font-size:24px; font-weight:700; color:#0d1117; }
  .kpi-sub { font-size:11px; color:#94a3b8; margin-top:4px; }
  .kpi-card.green .kpi-value { color:#059669; }
  .kpi-card.red .kpi-value { color:#dc2626; }
  .kpi-card.blue .kpi-value { color:#2563eb; }
  .kpi-card.gold .kpi-value { color:#d97706; }

  /* TABLAS */
  table { width:100%; border-collapse:collapse; margin-bottom:24px; font-size:12px; }
  th { background:#0d1117; color:#fff; padding:10px 12px; text-align:left; font-size:11px; font-weight:600; letter-spacing:.05em; }
  td { padding:9px 12px; border-bottom:1px solid #f1f5f9; }
  tr:hover td { background:#f8fafc; }
  .pos { color:#059669; font-weight:600; }
  .neg { color:#dc2626; font-weight:600; }

  /* FIRMA */
  .footer { margin-top:40px; padding-top:16px; border-top:1px solid #e2e8f0; display:flex; justify-content:space-between;
    font-size:10px; color:#94a3b8; }

  @media print {
    .cover { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    .kpi-card { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    th { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  }
</style>
</head>
<body>

<!-- PORTADA -->
<div class="cover">
  <div class="cover-logo">📊</div>
  <div class="cover-title">BITÁCORA TASTY</div>
  <div class="cover-sub">Informe de Trading — Opciones sobre Acciones</div>
  <div class="cover-divider"></div>
  <div class="cover-trader">Guillermo Carvajal</div>
  <div class="cover-date">Generado: ${today} · Período: Feb 2026 — ${today}</div>
</div>

<!-- PAG 1: RESUMEN EJECUTIVO -->
<div class="page">
  <h1>📈 Resumen Ejecutivo</h1>
  <div class="kpi-grid">
    <div class="kpi-card ${nlv>=initial?'green':'red'}">
      <div class="kpi-label">Net Liquidating Value</div>
      <div class="kpi-value">${fa$(nlv)}</div>
      <div class="kpi-sub">Capital actual</div>
    </div>
    <div class="kpi-card ${parseFloat(totalRet)>=0?'green':'red'}">
      <div class="kpi-label">Retorno Total</div>
      <div class="kpi-value">${totalRet}%</div>
      <div class="kpi-sub">vs capital inicial ${fa$(initial)}</div>
    </div>
    <div class="kpi-card ${m.totalPnL>=0?'green':'red'}">
      <div class="kpi-label">P&L Realizado</div>
      <div class="kpi-value">${f$(m.totalPnL)}</div>
      <div class="kpi-sub">Trades cerrados</div>
    </div>
    <div class="kpi-card blue">
      <div class="kpi-label">Win Rate</div>
      <div class="kpi-value">${m.winRate}%</div>
      <div class="kpi-sub">${m.totalStrategies} trades totales</div>
    </div>
    <div class="kpi-card gold">
      <div class="kpi-label">Profit Factor</div>
      <div class="kpi-value">${m.profitFactor}x</div>
      <div class="kpi-sub">Ganancia/Pérdida ratio</div>
    </div>
    <div class="kpi-card red">
      <div class="kpi-label">Comisiones Pagadas</div>
      <div class="kpi-value">-${fa$(m.totalComm)}</div>
      <div class="kpi-sub">Al broker</div>
    </div>
  </div>

  <h2>Resultados Mensuales (Net Liq Real)</h2>
  <table>
    <thead><tr><th>Mes</th><th>P&L</th><th>% Retorno</th></tr></thead>
    <tbody>${monthRows}</tbody>
  </table>

  <div class="footer">
    <span>Bitácora Tasty — Guillermo Carvajal</span>
    <span>Generado ${today}</span>
  </div>
</div>

<!-- PAG 2: ESTRATEGIAS -->
<div class="page">
  <h1>🎯 Análisis por Estrategia</h1>
  <table>
    <thead><tr><th>Estrategia</th><th>Trades</th><th>Win Rate</th><th>P&L</th></tr></thead>
    <tbody>${stratRows}</tbody>
  </table>

  <h2>Últimos 10 Trades Cerrados</h2>
  <table>
    <thead><tr><th>Cierre</th><th>Símbolo</th><th>Estrategia</th><th>Duración</th><th>Prima</th><th>P&L</th></tr></thead>
    <tbody>${tradeRows}</tbody>
  </table>

  <div class="footer">
    <span>Bitácora Tasty — Guillermo Carvajal</span>
    <span>Generado ${today}</span>
  </div>
</div>

<!-- PAG 3: POSICIONES ABIERTAS -->
<div class="page">
  <h1>📋 Posiciones Abiertas</h1>
  <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr);margin-bottom:24px;">
    <div class="kpi-card ${totalPnlNoReal>=0?'green':'red'}">
      <div class="kpi-label">P&L No Realizado Total</div>
      <div class="kpi-value">${f$(totalPnlNoReal)}</div>
      <div class="kpi-sub">${openPositions.length} subyacentes</div>
    </div>
    <div class="kpi-card blue">
      <div class="kpi-label">Posiciones Abiertas</div>
      <div class="kpi-value">${positions.length}</div>
      <div class="kpi-sub">patas individuales</div>
    </div>
  </div>
  <table>
    <thead><tr><th>Subyacente</th><th>Tipo</th><th>Patas</th><th>P&L No Real</th></tr></thead>
    <tbody>${posRows}</tbody>
  </table>

  <div class="footer">
    <span>Bitácora Tasty — Guillermo Carvajal</span>
    <span>Confidencial · Generado ${today}</span>
  </div>
</div>

</body>
</html>`;

    res.send(html);
  } catch(e) {
    res.status(500).send(`<pre>Error generando reporte: ${e.message}</pre>`);
  }
});
// ── Trade Journal ─────────────────────────────────────────────
const TN_FILE = path.join(DATA_DIR, 'trade_notes.json');
const WL_FILE = path.join(DATA_DIR, 'watchlist.json');
// Copiar archivos base al DATA_DIR si no existen (primera vez)
if (DATA_DIR !== __dirname) {
  const baseFiles = ['watchlist.json','trade_notes.json','playbooks.json',
    'alejandro_checklists.json','spx_config.json','algo_signals.json','wheel_config.json','nlv_history.json'];
  baseFiles.forEach(f => {
    const dest = path.join(DATA_DIR, f);
    const src  = path.join(__dirname, f);
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      try { fs.copyFileSync(src, dest); console.log('[DATA] Copiado:', f); } catch(e) {}
    }
  });
}
function loadNotes()  { try { return JSON.parse(fs.readFileSync(TN_FILE,'utf8')); } catch(e) { return {}; } }
function saveNotes(d) { fs.writeFileSync(TN_FILE, JSON.stringify(d,null,2),'utf8'); }

app.get('/api/trade-notes', (req, res) => res.json(loadNotes()));

app.post('/api/trade-notes/:key', (req, res) => {
  const notes = loadNotes();
  const key   = decodeURIComponent(req.params.key);
  notes[key]  = { ...(notes[key]||{}), ...req.body, updatedAt: new Date().toISOString() };
  saveNotes(notes);
  res.json(notes[key]);
});

app.delete('/api/trade-notes/:key', (req, res) => {
  const notes = loadNotes();
  delete notes[decodeURIComponent(req.params.key)];
  saveNotes(notes);
  res.json({ ok:true });
});

/* ── OptionStrat: link por posicion abierta ───────────────────
 *
 * Hasta el 2026-08-31 esto era manual y vivia en el `localStorage` del
 * navegador, con UNA entrada por ticker. Dos problemas que arregla esto:
 *
 *   - Un link por ticker no alcanza. GAP tiene hoy una covered call a 25-sep y
 *     un bull put spread a 4-sep: son dos figuras distintas y el esquema viejo
 *     solo podia guardar una. La clave pasa a ser `SUBYACENTE|VENCIMIENTO`.
 *   - En `localStorage` no lo ve ni el servidor ni el celular, y se pierde al
 *     limpiar los datos del sitio.
 *
 * El link AUTOMATICO se calcula al vuelo desde las posiciones reales y NO se
 * guarda: asi no puede quedar desincronizado de la posicion. Lo unico que se
 * persiste es lo que el usuario pone A MANO, que SIEMPRE gana — normalmente una
 * estrategia guardada en su cuenta de OptionStrat (`optionstrat.com/<code>`),
 * con su nombre y su descripcion, que el automata no puede crear sin
 * credenciales.
 */
const OS_FILE = path.join(DATA_DIR, 'optionstrat_links.json');
function loadOsLinks()  { try { return JSON.parse(fs.readFileSync(OS_FILE,'utf8')); } catch(e) { return {}; } }
function saveOsLinks(d) { fs.writeFileSync(OS_FILE, JSON.stringify(d,null,2),'utf8'); }

app.get('/api/optionstrat', async (req, res) => {
  try {
    const manual = loadOsLinks();
    // Cache propia de 60s, la misma ventana que /api/overview: el popup se abre
    // varias veces seguidas y no hay motivo para pegarle a TastyTrade cada vez.
    const positions = await cached('os-positions', 60, () => tt.getPositions());
    const grupos = agruparPosiciones(positions).map(g => ({
      ...g,
      urlAuto:   g.url,
      urlManual: manual[g.clave]?.url || null,
      // Lo que abre el boton: el de la mano si existe, si no el generado.
      url:       manual[g.clave]?.url || g.url,
      origen:    manual[g.clave]?.url ? 'manual' : (g.url ? 'auto' : 'ninguno'),
    }));
    res.json({ grupos, ts: new Date().toISOString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Guardar/borrar el link manual de un grupo. Body: { url }. Cadena vacia =
// borrar el manual y volver al automatico.
app.post('/api/optionstrat/:clave', (req, res) => {
  const links = loadOsLinks();
  const clave = decodeURIComponent(req.params.clave);
  const url   = String(req.body?.url || '').trim();
  if (url) links[clave] = { url, updatedAt: new Date().toISOString() };
  else delete links[clave];
  saveOsLinks(links);
  res.json({ ok: true, clave, url: url || null });
});

/* ── OptionStrat para Tradier (2026-09-15) ──────────────────────
 *
 * Hasta hoy la vista de Tradier guardaba el link a mano en el `localStorage` del
 * navegador, uno por ticker: ninguno de los 11 trades abiertos del sandbox tenia
 * link, y lo que se pegara no se veia desde el celular. Es el mismo problema que
 * el de TastyTrade del 2026-08-31, con la misma solucion: el link se calcula al
 * vuelo desde las posiciones reales y solo se persiste lo que se pone a mano.
 *
 * Archivo aparte de `optionstrat_links.json` a proposito: las claves son
 * `SUBYACENTE|VENCIMIENTO` en los dos brokers y un mismo trade puede estar en
 * ambos con strikes distintos (el OPEX del 18-sep lo estaba).
 */
const OS_FILE_TRADIER = path.join(DATA_DIR, 'optionstrat_links_tradier.json');
function loadOsLinksTradier()  { try { return JSON.parse(fs.readFileSync(OS_FILE_TRADIER,'utf8')); } catch(e) { return {}; } }
function saveOsLinksTradier(d) { fs.writeFileSync(OS_FILE_TRADIER, JSON.stringify(d,null,2),'utf8'); }

app.get('/api/optionstrat-tradier', async (req, res) => {
  try {
    const manual = loadOsLinksTradier();
    const positions = await cached('os-positions-tradier', 60, () => tradier.getPositions());
    const grupos = agruparPosiciones(posicionesTradierAOptionStrat(positions)).map(g => ({
      ...g,
      urlAuto:   g.url,
      urlManual: manual[g.clave]?.url || null,
      url:       manual[g.clave]?.url || g.url,
      origen:    manual[g.clave]?.url ? 'manual' : (g.url ? 'auto' : 'ninguno'),
    }));
    res.json({ grupos, ts: new Date().toISOString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/optionstrat-tradier/:clave', (req, res) => {
  const links = loadOsLinksTradier();
  const clave = decodeURIComponent(req.params.clave);
  const url   = String(req.body?.url || '').trim();
  if (url) links[clave] = { url, updatedAt: new Date().toISOString() };
  else delete links[clave];
  saveOsLinksTradier(links);
  res.json({ ok: true, clave, url: url || null });
});

// ── TradingView Screenshot via CDP ────────────────────────────
app.post('/api/tv-screenshot', async (req, res) => {
  try {
    const CDP_PORT = 9223;
    const listResp = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const targets  = await listResp.json();
    const tv = targets.find(t => t.type==='page' && t.url.includes('tradingview.com/chart'));
    if (!tv) return res.status(404).json({ error:'TradingView no está abierto en Edge (puerto 9223). Ábrelo con el bot.' });

    const WebSocket = require('ws');
    const screenshot = await new Promise((resolve, reject) => {
      const ws = new WebSocket(tv.webSocketDebuggerUrl);
      let done = false;
      ws.on('open', () => {
        ws.send(JSON.stringify({ id:1, method:'Page.enable' }));
        ws.send(JSON.stringify({ id:2, method:'Page.captureScreenshot',
          params:{ format:'jpeg', quality:80 } }));
      });
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.id===2 && msg.result?.data && !done) {
          done = true; ws.close(); resolve(msg.result.data);
        }
      });
      ws.on('error', reject);
      setTimeout(() => { if(!done){ ws.close(); reject(new Error('Timeout')); } }, 10000);
    });

    res.json({ screenshot:`data:image/jpeg;base64,${screenshot}`, symbol:tv.title });
  } catch(e) { res.status(500).json({ error:e.message }); }
});

// ── Watchlist ─────────────────────────────────────────────────
function loadWatchlist() {
  try {
    let raw = fs.readFileSync(WL_FILE,'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1); // strip BOM
    return JSON.parse(raw); }
  catch(e) { return { stocks:[] }; }
}
function saveWatchlist(d) { fs.writeFileSync(WL_FILE, JSON.stringify(d,null,2),'utf8'); }


// ── Evaluar todos los tickers del watchlist con Playbook Auto ─
app.post('/api/watchlist/eval-all', async (req, res) => {
  try {
    const wl = loadWatchlist();
    const tickers = wl.stocks.map(s => s.symbol);
    if (!tickers.length) return res.json({ ok: true, evaluated: 0 });

    const calcEMA = (data, period) => {
      const k = 2/(period+1); let e = null;
      for (let i = 0; i < data.length; i++) {
        if (i < period-1) continue;
        if (i === period-1) e = data.slice(0, period).reduce((a,b) => a+b, 0) / period;
        else e = data[i]*k + e*(1-k);
      }
      return e ? +e.toFixed(4) : null;
    };
    const calcMACD = (data) => {
      const k12=2/13, k26=2/27, k9=2/10;
      let e12=null, e26=null, sig=null;
      for (let i = 0; i < data.length; i++) {
        const c = data[i];
        e12 = e12===null ? c : c*k12 + e12*(1-k12);
        e26 = e26===null ? c : c*k26 + e26*(1-k26);
        if (i < 25) continue;
        const m = e12-e26; sig = sig===null ? m : m*k9 + sig*(1-k9);
      }
      return { line: e12-e26, signal: sig, hist: (e12-e26)-sig };
    };
    const calcRSILocal = (data, period=14) => {
      if (data.length < period+1) return 50;
      let gains=0, losses=0;
      for (let i=1; i<=period; i++) { const d=data[i]-data[i-1]; if(d>0) gains+=d; else losses+=Math.abs(d); }
      let ag=gains/period, al=losses/period;
      for (let i=period+1; i<data.length; i++) { const d=data[i]-data[i-1]; ag=(ag*(period-1)+(d>0?d:0))/period; al=(al*(period-1)+(d<0?Math.abs(d):0))/period; }
      return al===0 ? 100 : +( 100 - 100/(1+ag/al) ).toFixed(1);
    };

    const today = todayStrET();
    const signals = loadSignals ? loadSignals() : {};
    const results = [];

    for (const sym of tickers) {
      try {
        const yhSym = encodeURIComponent(sym);
        const r = await fetch(
          `https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=1d&range=6mo`,
          { headers: { 'User-Agent': 'Mozilla/5.0' } }
        );
        const j = await r.json();
        const result = j.chart?.result?.[0];
        if (!result) { results.push({ sym, error: 'Sin datos' }); continue; }

        const closes = result.indicators.quote[0].close.filter(v => v != null);
        const vols   = result.indicators.quote[0].volume.filter(v => v != null);
        if (closes.length < 30) { results.push({ sym, error: 'Insuficientes' }); continue; }

        const precio = closes.at(-1);
        const ema10  = calcEMA(closes, 10);
        const ema20  = calcEMA(closes, 20);
        const ema50  = calcEMA(closes, 50);
        const ema200 = closes.length >= 200 ? calcEMA(closes, 200) : null;
        const macd   = calcMACD(closes);
        const rsi    = calcRSILocal(closes);
        const volReciente = vols.slice(-5).reduce((a,b)=>a+b,0)/5;
        const volMedia20  = vols.slice(-20).reduce((a,b)=>a+b,0)/20;
        const relVol = volMedia20 > 0 ? +(volReciente/volMedia20).toFixed(2) : 1;

        const sobreEma20  = precio > ema20;
        const sobreEma50  = precio > (ema50||ema20);
        const sobreEma200 = ema200 ? precio > ema200 : null;
        const ema10Alc    = ema10 > ema20;
        const ema20Alc    = ema50 ? ema20 > ema50 : null;
        const ema50Alc    = ema200 ? ema50 > ema200 : null;
        const emasAlc = [ema10Alc, ema20Alc, ema50Alc].filter(v=>v===true).length;
        const emasBaj = [!ema10Alc, ema20Alc===false, ema50Alc===false].filter(v=>v===true).length;
        const macdAlc = macd.line > 0 && macd.hist > 0;
        const macdBaj = macd.line < 0 && macd.hist < 0;

        const ciar = signals[sym];
        const ciarAge = ciar ? Math.floor((Date.now()-new Date(ciar.receivedAt).getTime())/60000) : null;
        const ciarFresh = ciarAge !== null && ciarAge < 1440;

        // Score alcista
        const dir_alc = ((sobreEma20?0.4:0)+(sobreEma50?0.3:0)+(sobreEma200===true?0.3:sobreEma200===null?0.15:0))*30/100
                      + (emasAlc>=2?1.0:emasAlc===1?0.5:0)*40/100
                      + ((sobreEma20?0.5:0)+(rsi>=50&&rsi<=70?0.5:rsi>30&&rsi<50?0.25:0))*30/100;
        const trig_alc = (ema10Alc?1.0:0)*60/100 + (relVol>=1.5?1.0:relVol>=1?0.5:0)*20/100
                       + ((ciarFresh&&ciar.signal==='BUY')?1.0:relVol>1.2&&sobreEma20?0.5:0)*20/100;
        const fuerz_alc = (macdAlc?1.0:macd.hist>0?0.5:0)*45/100
                        + ((ciarFresh&&ciar.signal==='BUY')?1.0:macdAlc?0.4:0)*45/100 + 0.5*10/100;
        const scoreAlc = Math.round((dir_alc+trig_alc+fuerz_alc)/3*100);

        // Score bajista
        const dir_baj = ((!sobreEma20?0.4:0)+(!sobreEma50?0.3:0)+(sobreEma200===false?0.3:sobreEma200===null?0.15:0))*30/100
                      + (emasBaj>=2?1.0:emasBaj===1?0.5:0)*40/100
                      + ((!sobreEma20?0.5:0)+(rsi>=30&&rsi<=50?0.5:rsi>50&&rsi<70?0.25:0))*30/100;
        const trig_baj = (!ema10Alc?1.0:0)*60/100 + (relVol>=1.5?1.0:relVol>=1?0.5:0)*20/100
                       + ((ciarFresh&&ciar.signal==='SELL')?1.0:relVol>1.2&&!sobreEma20?0.5:0)*20/100;
        const fuerz_baj = (macdBaj?1.0:macd.hist<0?0.5:0)*45/100
                        + ((ciarFresh&&ciar.signal==='SELL')?1.0:macdBaj?0.4:0)*45/100 + 0.5*10/100;
        const scoreBaj = Math.round((dir_baj+trig_baj+fuerz_baj)/3*100);

        const scoreMejor = Math.max(scoreAlc, scoreBaj);
        const tesis = scoreAlc >= scoreBaj ? 'alcista' : 'bajista';

        let fase = 'F1';
        if (emasAlc >= 2 && sobreEma20) fase = emasAlc === 3 ? 'F2' : 'F2~';
        else if (emasBaj >= 2 && !sobreEma20) fase = emasBaj === 3 ? 'F4' : 'F4~';
        else if (sobreEma20 && !ema10Alc) fase = 'F3';

        // Guardar en scoreHistory del stock
        const stock = wl.stocks.find(s => s.symbol === sym);
        if (stock) {
          if (!stock.scoreHistory) stock.scoreHistory = [];
          // Sobreescribir si ya hay entrada de hoy
          const idx = stock.scoreHistory.findIndex(e => e.date === today);
          const entry = {
            date: today,
            scoreAlc, scoreBaj, scoreMejor, tesis, fase,
            modulos: {
              alc: { dir: Math.round(dir_alc*100), trig: Math.round(trig_alc*100), fuerz: Math.round(fuerz_alc*100) },
              baj: { dir: Math.round(dir_baj*100), trig: Math.round(trig_baj*100), fuerz: Math.round(fuerz_baj*100) },
            },
            precio: +precio.toFixed(2), rsi, relVol,
          };
          if (idx >= 0) stock.scoreHistory[idx] = entry;
          else stock.scoreHistory.push(entry);
          // Actualizar también scoreAuto y tesisAuto del stock
          stock.scoreAuto = scoreMejor;
          stock.tesisAuto = tesis;
        }
        results.push({ sym, scoreMejor, tesis, fase });
        await new Promise(r => setTimeout(r, 100));
      } catch(e) {
        results.push({ sym, error: e.message });
      }
    }

    saveWatchlist(wl);
    res.json({ ok: true, evaluated: results.length, date: today, results });
  } catch(e) {
    console.error('[eval-all]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Score History por ticker ──────────────────────────────────
app.get('/api/watchlist/:symbol/score-history', (req, res) => {
  const wl = loadWatchlist();
  const stock = wl.stocks.find(s => s.symbol === req.params.symbol.toUpperCase());
  if (!stock) return res.status(404).json({ error: 'No encontrado' });
  res.json(stock.scoreHistory || []);
});

app.get('/api/watchlist', (req, res) => res.json(loadWatchlist()));

app.post('/api/watchlist', (req, res) => {
  try {
    const wl = loadWatchlist();
    const { symbol, name, status, screener, scoreAuto, tesisAuto } = req.body;
    if (!symbol) return res.status(400).json({ error:'Symbol requerido' });
    const sym = symbol.toUpperCase();
    if (wl.stocks.find(s => s.symbol === sym)) return res.status(409).json({ error:'Ya existe' });
    const stock = { symbol:sym, name:name||sym, status:status||'orange', screener:screener||'', addedDate:todayStr(), notes:[], scoreAuto:scoreAuto||null, tesisAuto:tesisAuto||null };
    wl.stocks.push(stock);
    saveWatchlist(wl);
    res.json(stock);
  } catch(e) { res.status(500).json({ error:e.message }); }
});

app.put('/api/watchlist/:symbol', (req, res) => {
  const wl = loadWatchlist();
  const s  = wl.stocks.find(s => s.symbol === req.params.symbol.toUpperCase());
  if (!s) return res.status(404).json({ error:'No encontrado' });
  if (req.body.status)  s.status  = req.body.status;
  if (req.body.name)    s.name    = req.body.name;
  if (req.body.screener !== undefined) s.screener = req.body.screener;
  saveWatchlist(wl);
  res.json(s);
});

app.delete('/api/watchlist/:symbol', (req, res) => {
  const wl = loadWatchlist();
  wl.stocks = wl.stocks.filter(s => s.symbol !== req.params.symbol.toUpperCase());
  saveWatchlist(wl);
  res.json({ ok:true });
});

app.post('/api/watchlist/:symbol/note', (req, res) => {
  const wl  = loadWatchlist();
  const s   = wl.stocks.find(s => s.symbol === req.params.symbol.toUpperCase());
  if (!s) return res.status(404).json({ error:'No encontrado' });
  const note = {
    id:     `n${Date.now()}`,
    date:   todayStr(),
    status: req.body.status || s.status,
    text:   req.body.text   || '',
    image:  req.body.image  || null,
  };
  s.notes.unshift(note);
  if (req.body.status) s.status = req.body.status;
  saveWatchlist(wl);
  res.json(note);
});

app.delete('/api/watchlist/:symbol/note/:noteId', (req, res) => {
  const wl = loadWatchlist();
  const s  = wl.stocks.find(s => s.symbol === req.params.symbol.toUpperCase());
  if (!s) return res.status(404).json({ error:'No encontrado' });
  s.notes  = s.notes.filter(n => n.id !== req.params.noteId);
  saveWatchlist(wl);
  res.json({ ok:true });
});

app.get('/api/watchlist/:symbol/fundamentals', async (req, res) => {
  try {
    const sym   = req.params.symbol.toUpperCase();
    const yhSym = sym === 'SPX' ? '%5EGSPC' : encodeURIComponent(sym);

    // Precio + datos básicos de Yahoo Finance
    const [prR, earR, vixR] = await Promise.all([
      fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=1d&range=45d`, { headers:{'User-Agent':'Mozilla/5.0'} }),
      fetch(`https://query1.finance.yahoo.com/v10/finance/quoteSummary/${yhSym}?modules=summaryDetail,defaultKeyStatistics,calendarEvents,assetProfile`, { headers:{'User-Agent':'Mozilla/5.0'} }),
      fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?interval=1d&range=1y', { headers:{'User-Agent':'Mozilla/5.0'} }),
    ]);

    const prJ  = await prR.json();
    const earJ = await earR.json();
    const vixJ = await vixR.json();

    // Precio e histórico
    const closes = prJ.chart.result[0].indicators.quote[0].close.filter(v=>v!=null);
    const price  = Math.round(closes.at(-1) * 100) / 100;
    const prev   = closes.at(-2) || price;
    const chg    = Math.round((price - prev) * 100) / 100;
    const chgPct = Math.round((chg/prev)*10000)/100;
    const rsi    = calcRSI(closes);
    const hi52   = Math.round(Math.max(...closes) * 100) / 100;
    const lo52   = Math.round(Math.min(...closes) * 100) / 100;

    // Fundamentales
    const sd  = earJ.quoteSummary?.result?.[0]?.summaryDetail || {};
    const ap  = earJ.quoteSummary?.result?.[0]?.assetProfile || {};
    const ks  = earJ.quoteSummary?.result?.[0]?.defaultKeyStatistics || {};
    const cal = earJ.quoteSummary?.result?.[0]?.calendarEvents || {};
    const pe       = sd.trailingPE?.raw  || sd.forwardPE?.raw  || null;
    const mktCap   = sd.marketCap?.raw   || null;
    const divYield = sd.dividendYield?.raw || null;
    const beta     = sd.beta?.raw || null;
    const shortFloat = ks.shortPercentOfFloat?.raw || null;

    // Earnings
    let earningsDays = 999;
    const eTs = cal.earnings?.earningsDate?.[0]?.raw;
    if (eTs) earningsDays = Math.round((eTs*1000 - Date.now()) / 86400000);

    // IV Rank via VIX
    const vixPrices = vixJ.chart.result[0].indicators.quote[0].close.filter(v=>v!=null);
    const vix    = Math.round(vixPrices.at(-1) * 100) / 100;
    const ivRank = Math.round((vix - Math.min(...vixPrices)) / (Math.max(...vixPrices) - Math.min(...vixPrices)) * 100);

    // Opción Sigma FMP (fundamentales adicionales)
    let fmp = {};
    try {
      const fmpR = await fetch(
        `https://jrcdslfwrasitrvjboho.supabase.co/functions/v1/proxy/fmp/quote?symbol=${sym}`,
        { headers:{'origin':'https://www.opcionsigma.com','referer':'https://www.opcionsigma.com/'} }
      );
      const fmpJ = await fmpR.json();
      if (Array.isArray(fmpJ) && fmpJ[0]) fmp = fmpJ[0];
    } catch(e) {}

    res.json({
      symbol: sym, price, chg, chgPct, rsi, vix, ivRank,
      sector: ap.sector||null, industry: ap.industry||null,
      hi52, lo52, earningsDays,
      pe:        pe        ? Math.round(pe*10)/10   : null,
      mktCap:    mktCap    ? (mktCap/1e9).toFixed(1)+'B' : null,
      beta:      beta      ? Math.round(beta*100)/100 : null,
      divYield:  divYield  ? Math.round(divYield*1000)/10+'%' : null,
      shortFloat:shortFloat? Math.round(shortFloat*1000)/10+'%' : null,
      fmpPrice:  fmp.price || null,
      fmpAvg50:  fmp.priceAvg50 || null,
      fmpAvg200: fmp.priceAvg200 || null,
      fmpYearHigh: fmp.yearHigh || null,
      fmpYearLow:  fmp.yearLow  || null,
    });
  } catch(e) { res.status(500).json({ error:e.message }); }
});
function calcEMA(closes, period) {
  if (closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a,b)=>a+b,0) / period;
  for (let i = period; i < closes.length; i++) ema = closes[i]*k + ema*(1-k);
  return +ema.toFixed(4);
}

// start/end para tradier.getTimesales() — "YYYY-MM-DD HH:MM" en hora ET (formato que
// espera /markets/timesales). daysBack en dias calendario (no de mercado), para cubrir
// fines de semana con margen y siempre traer suficientes barras para el warmup de EMA20.
function tradierRangeParams(daysBack) {
  const now = new Date();
  const past = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const fmt = (d) => d.toLocaleString('en-CA', { timeZone: 'America/New_York', hour12: false })
    .replace(',', '').slice(0, 16);
  return { start: fmt(past), end: fmt(now) };
}

// ── Velas frescas de SPX: historial de Tradier + cola en vivo de Yahoo ───────
// (2026-08-04, fix real)
//
// El sandbox de Tradier entrega los datos con ~15 min de retraso. Verificado en
// vivo: a las 10:38 ET su ultima vela de 2m era la de las 10:22 — le faltaban 8
// velas — y donde ambas fuentes tenian dato los cierres coincidian al centavo.
// O sea que Tradier no esta mal: esta atrasado.
//
// Eso importaba mucho mas de lo que parece, porque las dos estrategias deciden
// con estas velas: el direccional desde 2026-07-27 (fetchCaminoBBars, cuando
// paso a calcular Camino B por su cuenta en vez de esperar el webhook de
// TradingView) y la reversion desde 2026-08-02 (buildSPXContext). Las dos
// venian evaluando un mercado de 15 minutos atras — en un sistema que opera
// velas de 2 minutos, eso es operar a ciegas. Detectado porque el usuario veia
// un pullback claro en pantalla que el sistema no registraba.
//
// No se vuelve a Yahoo a secas porque el cambio del 2026-08-02 arreglaba un bug
// real: la ULTIMA vela que devuelve Yahoo es la que todavia se esta formando y
// viene con Open=High=Low=Close identicos, lo que dejaba entryCandleLow/High de
// la reversion fijados en un solo precio en vez de un rango (afectaba al 100%
// de las ejecuciones reales). Por eso se combinan las dos: el historial ya
// liquidado de Tradier, mas las velas que le faltan desde Yahoo, descartando
// siempre la que esta en curso.
const BAR_SEG      = { '2min': 120, '15min': 900 };
const BAR_YAHOO_IV = { '2min': '2m', '15min': '15m' };

// ── Precio spot del SPX: se elige por ANTIGUEDAD MEDIDA, no por confianza ───
//
// Las dos fuentes mintieron, cada una a su manera, y las dos veces el sistema
// les creyo porque el valor "parecia" un precio de SPX:
//
//   · Yahoo (2026-07-24): sirvio 7411.02 congelado durante 2h44min mientras el
//     indice se movia 54 puntos. Por eso se cambio a Tradier.
//   · Tradier sandbox (medido el 2026-08-08 sobre los 267 snapshots del dia
//     anterior): entrega el precio con ~16 min de atraso, TODO el dia. El
//     minimo del error contra las velas reales de 1m cae limpio en 16 min
//     (0.72 pts de error mediano, contra 5.10 si se asume que es de ahora).
//     El sintoma que ya estaba documentado como "precio congelado en la
//     apertura" (9:31-9:41) no era una ventana rara: es el mismo atraso, que a
//     esa hora muestra premercado y por eso no se mueve.
//
// La leccion no es "Yahoo si / Tradier no" — es que un precio sin sello de
// tiempo no se puede auditar. Las dos APIs SI traen ese sello
// (`regularMarketTime` y `trade_date`), y nadie lo estaba mirando. Ahora se
// pide a las dos, se mide la antiguedad de cada una y gana la mas fresca.
// Cualquiera de los dos modos de falla se detecta solo: una fuente atrasada o
// congelada delata su propio timestamp.
//
// Devuelve { price, fuente, edadSeg } — la fuente y la edad se registran en el
// contexto y en el snapshot del strategy log, para que un analisis posterior
// vea con que precio se decidio sin tener que reconstruirlo.
const MAX_EDAD_SPOT_SEG = 180;

// Un monitor de salida sin precio fiable esta CIEGO para su gatillo por nivel:
// no cierra de mas (eso seria peor), pero tampoco cierra cuando deberia. Es una
// degradacion silenciosa, del mismo tipo que el atraso de 16 min que nadie noto
// durante semanas — asi que avisa. Una sola vez por episodio, no en cada ciclo.
// Contador POR monitor: si fuera compartido, un ciclo bueno de la Reversion
// resetearia los fallos del Direccional y la alerta no llegaria nunca.
const spotMonitorFallos = {};
function spotOk(quien) { spotMonitorFallos[quien] = 0; }
function avisarSpotNoFiable(quien, spot) {
  const n = (spotMonitorFallos[quien] = (spotMonitorFallos[quien] || 0) + 1);
  const detalle = spot ? `la fuente mas fresca (${spot.fuente}) tiene ${spot.edadSeg}s` : 'ninguna fuente respondio';
  console.error(`[${quien}] ⚠️ Sin precio fiable del SPX — ${detalle}. Gatillo por nivel salteado este ciclo.`);
  if (n === 4) {                          // ~1-2 min segun el monitor
    fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': '⚠️ SPX sin precio fiable — monitores de salida a ciegas', 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
      body: `${quien}: ${detalle}. Los cierres por nivel (stop tecnico / objetivo) no se estan evaluando. El stop economico sigue activo.`,
    }).catch(() => {});
  }
}

// Sigma Terminal es la fuente POR DEFECTO desde el 2026-08-08, por decisión
// explícita del usuario: es el dato que paga, y medido contra las velas reales
// del 07-ago da 1 min de desfase y 0.33 pts de error mediano — practicamente
// tiempo real, muy por encima de los 16 min / 5.10 pts del sandbox de Tradier.
//
// Dos ventajas que no son obvias:
//   · No cuesta ninguna llamada de red. El dato ya esta en el servidor, lo
//     empuja el daemon cada 2 min (POST /api/spx/sigma-levels).
//   · El precio queda COHERENTE con los muros. callWall/putWall/gammaFlip que
//     usan las estrategias salen de Sigma; tomar el spot de otra fuente hacia
//     que "distancia al muro" mezclara dos mediciones distintas.
//
// Su limite es la CADENCIA, no la exactitud: entre push y push el valor
// envejece. Medido el 07-ago: mediana 123s entre lecturas, maximo 317s. Por eso
// el umbral propio de 180s — cubre el ciclo normal y descarta los huecos, donde
// Yahoo (segundos) pasa a ser mejor. Y si el daemon se cae, Sigma desaparece
// sola y el plan B entra sin que nadie tenga que darse cuenta.
const MAX_EDAD_SIGMA_SPOT_SEG = 180;

// Con Sigma como fuente por defecto, que el daemon se caiga deja de ser un
// detalle: el sistema sigue operando (cae a Yahoo) pero sobre otra medicion, y
// los muros de gamma se congelan al mismo tiempo. Hasta ahora esa caida NO
// tenia alerta — el 2026-08-05 estuvo ~50 min muerto en pleno mercado y se
// descubrio de casualidad. Se avisa por TIEMPO, no por ciclos, porque a esta
// funcion la llaman monitores con cadencias distintas (15s, 30s, 60s, 5min).
let sigmaSpotAusenteDesde = null;
let sigmaSpotAvisado = false;
const SIGMA_SPOT_AVISO_MS = 6 * 60 * 1000;   // 3 ciclos del daemon

function sigmaSpotOk() {
  if (sigmaSpotAvisado) console.log('[SPX-SPOT] ✅ Sigma Terminal volvió — vuelve a ser la fuente por defecto.');
  sigmaSpotAusenteDesde = null;
  sigmaSpotAvisado = false;
}

function avisarSigmaSpotAusente(s) {
  if (!isMarketHours()) return;            // fuera de mercado el daemon no corre: no es una falla
  if (!sigmaSpotAusenteDesde) sigmaSpotAusenteDesde = Date.now();
  const llevaMs = Date.now() - sigmaSpotAusenteDesde;
  if (sigmaSpotAvisado || llevaMs < SIGMA_SPOT_AVISO_MS) return;
  sigmaSpotAvisado = true;
  const detalle = s ? `su última lectura tiene ${s.edadSeg}s` : 'no hay ninguna lectura guardada';
  console.error(`[SPX-SPOT] ⚠️ Sigma Terminal sin dato fresco hace ${Math.round(llevaMs / 60000)} min — ${detalle}.`);
  fetch('https://ntfy.sh/bitacora_gcarvaja51', {
    method: 'POST',
    headers: { 'Title': '⚠️ Sigma Terminal sin precio — revisar el Daemon Muros y Gamma', 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
    body: `Hace ${Math.round(llevaMs / 60000)} min que no llega precio de Sigma (${detalle}). El sistema sigue con Yahoo, pero los muros de gamma también están congelados. Revisar el daemon.`,
  }).catch(() => {});
}

function leerSpotSigma() {
  try {
    const d = loadSigmaLevelsHistory()[0];
    // Se mide contra el momento de CAPTURA, no contra el de recepcion — ver la
    // nota larga en selloDeLectura. Con el sello viejo, un spot de horas atras
    // se reportaba con 0 segundos y pasaba el filtro de MAX_EDAD_SPOT_SEG.
    const sello = selloDeLectura(d);
    if (!d?.spxPrice || !sello) return null;
    return {
      price: d.spxPrice,
      fuente: 'sigma',
      edadSeg: Math.round((Date.now() - new Date(sello).getTime()) / 1000),
      selloFuente: d.capturadoEn ? 'captura' : 'recepcion',
    };
  } catch (e) { console.error('[SPX-SPOT] Sigma falló:', e.message); return null; }
}

async function leerSpotYahoo() {
  try {
    const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=1d&range=1d',
      { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const meta = (await r.json()).chart?.result?.[0]?.meta;
    const p = parseFloat(meta?.regularMarketPrice);
    if (p > 1000 && meta?.regularMarketTime) {
      return { price: p, fuente: 'yahoo', edadSeg: Math.round(Date.now() / 1000 - meta.regularMarketTime) };
    }
  } catch (e) { console.error('[SPX-SPOT] Yahoo falló:', e.message); }
  return null;
}

async function leerSpotTradier() {
  try {
    const q = await tradier.getQuotes(['SPX']);
    const s = q[0];
    const t = s?.tradeDate;          // agregado al mapeo de getQuotes — antes se descartaba
    if (s?.last > 1000 && t) {
      return { price: s.last, fuente: 'tradier', edadSeg: Math.round((Date.now() - t) / 1000) };
    }
  } catch (e) { console.error('[SPX-SPOT] Tradier falló:', e.message); }
  return null;
}

// `rapido`: para los monitores de salida, que corren cada 15-30s. Yahoo manda
// su sello de tiempo en la MISMA respuesta, asi que comprobar que esta fresco
// no cuesta ninguna llamada extra; solo si resulta viejo se paga la segunda
// consulta a Tradier. En el caso normal es exactamente el mismo costo que el
// fetch suelto que hacian antes, con la diferencia de que ahora se sabe si el
// numero sirve.
async function precioSPXFresco({ rapido = false } = {}) {
  // PLAN A — Sigma Terminal. Lectura local, sin red.
  const s = leerSpotSigma();
  if (s && s.edadSeg <= MAX_EDAD_SIGMA_SPOT_SEG) { sigmaSpotOk(); return s; }
  avisarSigmaSpotAusente(s);

  // PLAN B — Yahoo.
  const y = await leerSpotYahoo();
  if (rapido && y && y.edadSeg <= MAX_EDAD_SPOT_SEG) return y;

  // PLAN C — Tradier (sandbox: ~16 min, es el ultimo recurso a proposito).
  const t = await leerSpotTradier();
  const candidatos = [s, y, t].filter(Boolean);
  if (!candidatos.length) return null;
  candidatos.sort((a, b) => a.edadSeg - b.edadSeg);
  const elegido = candidatos[0];

  if (candidatos.length > 1) {
    const otro = candidatos[1];
    const dif = Math.abs(elegido.price - otro.price);
    if (dif >= 3) {
      console.log(`[SPX-SPOT] ${elegido.fuente} ${elegido.price} (${elegido.edadSeg}s) vs ` +
        `${otro.fuente} ${otro.price} (${otro.edadSeg}s) — difieren ${dif.toFixed(2)} pts.`);
    }
  }
  if (elegido.edadSeg > MAX_EDAD_SPOT_SEG) {
    console.error(`[SPX-SPOT] ⚠️ La fuente más fresca (${elegido.fuente}) tiene ${elegido.edadSeg}s ` +
      `de antigüedad, por encima del máximo de ${MAX_EDAD_SPOT_SEG}s. Se usa igual, marcada.`);
  }
  return elegido;
}

async function fetchBarsSPXFrescas(intervalo, daysBack = 7) {
  let barsT = [];
  try {
    const { start, end } = tradierRangeParams(daysBack);
    barsT = (await tradier.getTimesales('SPX', intervalo, start, end))
      .filter(b => b.close != null && b.high != null && b.low != null);
  } catch (e) {
    console.error(`[SPX-BARS] Tradier ${intervalo} falló:`, e.message);
  }

  let barsY = [];
  try {
    const r = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=${BAR_YAHOO_IV[intervalo]}&range=5d`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const res = (await r.json()).chart?.result?.[0];
    const q = res?.indicators?.quote?.[0] || {};
    const ahoraSeg = Date.now() / 1000;
    const dur = BAR_SEG[intervalo];
    barsY = (res?.timestamp || [])
      .map((ts, i) => ({ timestamp: ts, open: q.open?.[i], high: q.high?.[i], low: q.low?.[i], close: q.close?.[i] }))
      // El corte por antiguedad es lo que descarta la vela en curso: una vela ya
      // cerrada arranco hace al menos su propia duracion.
      .filter(b => b.close != null && b.high != null && b.low != null && (ahoraSeg - b.timestamp) >= dur);
  } catch (e) {
    console.error(`[SPX-BARS] Yahoo ${intervalo} falló:`, e.message);
  }

  // Si una de las dos fuentes no respondio, se usa la otra tal cual — nunca se
  // devuelve vacio por tener media fuente caida.
  if (!barsT.length) return barsY;
  if (!barsY.length) return barsT;

  const ultimoT = barsT[barsT.length - 1].timestamp;
  const cola = barsY.filter(b => b.timestamp > ultimoT);
  if (cola.length) {
    const hh = ts => new Date(ts * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false }).slice(0, 5);
    console.log(`[SPX-BARS] ${intervalo}: Tradier llega a ${hh(ultimoT)}, +${cola.length} velas de Yahoo hasta ${hh(cola[cola.length-1].timestamp)}.`);
  }
  return barsT.concat(cola);
}

function calcMACD(closes) {
  if (closes.length < 35) return { line: null, signal: null, hist: null, histPrev: null, bullish: false, bearish: false, slope: 0 };
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const line  = +(ema12 - ema26).toFixed(4);
  // Signal: EMA9 de los últimos valores MACD
  const macdSeries = [];
  for (let i = 25; i < closes.length; i++) {
    const e12 = calcEMA(closes.slice(0, i+1), 12);
    const e26 = calcEMA(closes.slice(0, i+1), 26);
    macdSeries.push(e12 - e26);
  }
  const signal = macdSeries.length >= 9 ? +calcEMA(macdSeries, 9).toFixed(4) : null;
  const hist   = signal !== null ? +(line - signal).toFixed(4) : null;

  // Pendiente del histograma (vs. la barra anterior) — hacía falta para el
  // check "cruce y pendiente" del score (bullish/bearish/slope no existían
  // acá, aunque el calcMACD de src/spx_indicators.js sí los calculaba — como
  // este es el que realmente arma indicators.daily/m15/m2.macd en producción,
  // el check de MACD del playbook nunca tuvo bullish/bearish reales para leer).
  let histPrev = null;
  if (macdSeries.length >= 10) {
    const prevSeries  = macdSeries.slice(0, -1);
    const linePrev    = +prevSeries[prevSeries.length - 1].toFixed(4);
    const signalPrev  = +calcEMA(prevSeries, 9).toFixed(4);
    histPrev = +(linePrev - signalPrev).toFixed(4);
  }

  // Linea MACD de 3 velas atras — usada en vez de "slope" (delta del histograma
  // en 1 sola vela, muy ruidoso: puede bajar un poco en una vela suelta aunque
  // la linea siga claramente en ascenso, confirmado 2026-07-08 contra un caso
  // real donde el MACD se veia alcista en el grafico pero slope daba negativo).
  // La linea (EMA12-EMA26) es mas suave que el histograma, y mirarla en una
  // ventana de 3 velas filtra el ruido de una sola vela.
  const linePrev3 = macdSeries.length >= 4 ? +macdSeries[macdSeries.length - 4].toFixed(4) : null;

  return {
    line, signal, hist, histPrev, linePrev3,
    bullish: signal !== null ? line > signal : false,
    bearish: signal !== null ? line < signal : false,
    slope:   hist !== null && histPrev !== null ? +(hist - histPrev).toFixed(4) : 0,
  };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) gains += d; else losses -= d;
  }
  let ag = gains / period, al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag * (period-1) + Math.max(d, 0)) / period;
    al = (al * (period-1) + Math.max(-d, 0)) / period;
  }
  if (al === 0) return 100;
  return Math.round((100 - 100 / (1 + ag/al)) * 10) / 10;
}

app.get('/api/market-data/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    // La lista vive en src/indices.js, no aqui: estaba escrita a mano y le
    // faltaba VIX, y NDX apuntaba al NASDAQ Composite en vez de al 100.
    const isIndex = esIndice(symbol);
    const yhSym = encodeURIComponent(simboloYahoo(symbol));

    // VIX actual + historial 1 año (para IV Rank)
    const vixR = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?interval=1d&range=1y',
      { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const vixJ = await vixR.json();
    const vixPrices = vixJ.chart.result[0].indicators.quote[0].close.filter(v => v != null);
    const vix      = Math.round(vixPrices.at(-1) * 100) / 100;
    const vix52H   = Math.round(Math.max(...vixPrices) * 100) / 100;
    const vix52L   = Math.round(Math.min(...vixPrices) * 100) / 100;
    const ivRank   = Math.round((vix - vix52L) / (vix52H - vix52L) * 100);

    // RSI, EMA, MACD — 90 días para tener suficiente historia
    const prR = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=1d&range=6mo`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const prJ = await prR.json();
    const result0    = prJ.chart.result[0];
    const timestamps = result0.timestamp;
    const quote      = result0.indicators.quote[0];
    const rawCloses  = quote.close;
    const closes     = rawCloses.filter(v => v != null);
    // OHLC para candlestick chart
    const priceHistory = timestamps.map((t, i) => ({
      time:  t,
      open:  quote.open[i]  ? +quote.open[i].toFixed(2)  : null,
      high:  quote.high[i]  ? +quote.high[i].toFixed(2)  : null,
      low:   quote.low[i]   ? +quote.low[i].toFixed(2)   : null,
      close: quote.close[i] ? +quote.close[i].toFixed(2) : null,
    })).filter(d => d.close !== null);
    const rsi       = calcRSI(closes);
    const price     = Math.round(closes.at(-1) * 100) / 100;
    const prev      = closes.at(-2) || price;
    const chg       = Math.round((price - prev) * 100) / 100;
    const chgPct    = Math.round((chg / prev) * 10000) / 100;
    const ema10     = calcEMA(closes, 10);
    const ema20     = calcEMA(closes, 20);
    const macd      = calcMACD(closes);

    // Earnings + Sector — solo acciones individuales
    let earningsDays = 999;
    // Un indice no tiene sector en Yahoo (solo lo trae quoteType EQUITY) y
    // preguntarselo no sirve de nada. La categoria la ponemos nosotros, que si
    // no el donut de sectores los amontona todos en "Sin sector".
    let sector = sectorDe(symbol), industry = null;
    if (!isIndex) {
      try {
        // Earnings desde calendarEvents
        const eR = await fetch(
          `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${yhSym}?modules=calendarEvents`,
          { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const eJ  = await eR.json();
        const eTs = eJ.quoteSummary?.result?.[0]?.calendarEvents?.earnings?.earningsDate?.[0]?.raw;
        if (eTs) earningsDays = Math.round((eTs * 1000 - Date.now()) / 86400000);
      } catch(e) {}
      try {
        // Sector e Industry desde search endpoint (más confiable)
        const sR = await fetch(
          `https://query1.finance.yahoo.com/v1/finance/search?q=${yhSym}&quotesCount=1&newsCount=0`,
          { headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.yahoo.com' } });
        const sJ = await sR.json();
        const sq = sJ.quotes?.[0];
        if (sq?.quoteType === 'EQUITY') {
          sector   = sq.sector   || null;
          industry = sq.industry || null;
        }
      } catch(e) {}
    }

    res.json({
      symbol, price, chg, chgPct, vix, ivRank, rsi, earningsDays,
      ema10, ema20, priceHistory, sector, industry,
      macdLine: macd.line, macdSignal: macd.signal, macdHist: macd.hist,
    });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Playbooks ────────────────────────────────────────────────
const PB_FILE2 = path.join(DATA_DIR, 'playbooks.json');
function loadPlaybooksData() {
  try { return JSON.parse(fs.readFileSync(PB_FILE2,'utf8')); }
  catch(e) { return { playbooks:[] }; }
}
function savePlaybooksData(data) { fs.writeFileSync(PB_FILE2, JSON.stringify(data,null,2),'utf8'); }

app.get('/api/playbooks', (req, res) => res.json(loadPlaybooksData()));
app.post('/api/playbooks', (req, res) => {
  const data = loadPlaybooksData();
  const pb = req.body;
  pb.id = pb.id || `pb-${Date.now()}`;
  const idx = data.playbooks.findIndex(p=>p.id===pb.id);
  if (idx>=0) data.playbooks[idx]=pb; else data.playbooks.push(pb);
  savePlaybooksData(data);
  res.json(pb);
});
app.delete('/api/playbooks/:id', (req, res) => {
  const data = loadPlaybooksData();
  data.playbooks = data.playbooks.filter(p=>p.id!==req.params.id);
  savePlaybooksData(data);
  res.json({ok:true});
});

// ── Screeners Paradigma ──────────────────────────────────────
// Fuente: escáner público de TradingView (`tv`). Desde nov-2026 Finviz responde 403
// (Cloudflare) a cualquier consulta del servidor; `url` queda solo para el botón
// "↗ Finviz" (abrirlo a mano). Un screener SIN `tv` sigue yendo a Finviz (hoy ninguno;
// `rueda` fue el último, migrado el 2026-11-09).
// Aproximaciones declaradas (TradingView no tiene el campo exacto):
//  - "tiene opciones / shortable" (Finviz sh_opt_option, op_option_optionshort)
//    → capitalización > 500M.
//  - "analistas Compra o mejor" (Finviz an_recom_buybetter, escala 1–5)
//    → recommendation_mark ≤ 1.5 (escala TV: 1 compra, 2 mantener, 3 venta).
// Volumen relativo: `relative_volume_intraday|5` (ajustado a la hora del día). El
// `relative_volume_10d_calc` compara el acumulado contra un día ENTERO y a las 10am da
// ~0.1 en todo el mercado, dejando vacíos Volumazo/Gapeadoras/Cerca EMAs.
const TV_F = (left, operation, right) => ({ left, operation, right });
const TV_OPCIONABLE = TV_F('market_cap_basic', 'greater', 500e6);
const SCREENERS = {
  fuerza: {
    label: '💪 Fuerza',
    desc:  'Mercado baja pero estos suben hoy',
    url:   'https://finviz.com/screener.ashx?v=111&f=an_recom_buybetter,sh_avgvol_o500,sh_price_o20,ta_perf2_dp&ft=4',
    tv: { sort: 'change', filter: [
      TV_F('recommendation_mark', 'eless', 1.5),
      TV_F('average_volume_30d_calc', 'greater', 500e3),
      TV_F('close', 'greater', 20),
      TV_F('change', 'greater', 0),
    ]},
  },
  x2: {
    label: '🚀 X2',
    desc:  'Doblan en el año (+100% YTD)',
    url:   'https://finviz.com/screener.ashx?v=111&f=sh_avgvol_o500,sh_price_o20,ta_perf_ytd100o&ft=4',
    tv: { sort: 'Perf.YTD', filter: [
      TV_F('average_volume_30d_calc', 'greater', 500e3),
      TV_F('close', 'greater', 20),
      TV_F('Perf.YTD', 'greater', 100),
    ]},
  },
  maximos: {
    label: '📈 Máximos Anuales',
    desc:  'Nuevos máximos de 52 semanas',
    url:   'https://finviz.com/screener.ashx?v=111&f=sh_avgvol_o500,sh_price_o20,ta_highlow52w_nh&ft=4',
    tv: { sort: 'market_cap_basic', filter: [
      TV_F('average_volume_30d_calc', 'greater', 500e3),
      TV_F('close', 'greater', 20),
      TV_F('high', 'egreater', 'price_52_week_high'),
    ]},
  },
  gangas: {
    label: '🎯 Gangas',
    desc:  'P/E bajo, dividendo, oversold',
    url:   'https://finviz.com/screener.ashx?v=111&f=fa_div_o1,fa_pe_u25,op_option_optionshort,sh_opt_option,sh_price_u30,ta_beta_u1,ta_rsi_os40&ft=4',
    tv: { sort: 'RSI', asc: true, filter: [
      TV_F('dividends_yield_current', 'greater', 1),
      TV_F('price_earnings_ttm', 'in_range', [0, 25]),
      TV_OPCIONABLE,
      TV_F('close', 'less', 30),
      TV_F('beta_1_year', 'less', 1),
      TV_F('RSI', 'less', 40),
    ]},
  },
  volumazo: {
    label: '💥 Volumazo',
    desc:  'Volumen relativo +5x en alza',
    url:   'https://finviz.com/screener.ashx?v=111&f=sh_avgvol_o1000,sh_price_o10,sh_relvol_o5,ta_perf2_dp&ft=4',
    tv: { sort: 'relative_volume_intraday|5', filter: [
      TV_F('average_volume_30d_calc', 'greater', 1e6),
      TV_F('close', 'greater', 10),
      TV_F('relative_volume_intraday|5', 'greater', 5),
      TV_F('change', 'greater', 0),
    ]},
  },
  gapeadoras: {
    label: '⚡ Gapeadoras',
    desc:  'Gap up +3% con volumen',
    url:   'https://finviz.com/screener.ashx?v=111&f=sh_avgvol_o500,sh_gap_u3,sh_price_o20,sh_relvol_o3,ta_perf2_dp&ft=4',
    tv: { sort: 'gap', filter: [
      TV_F('average_volume_30d_calc', 'greater', 500e3),
      TV_F('gap', 'greater', 3),
      TV_F('close', 'greater', 20),
      TV_F('relative_volume_intraday|5', 'greater', 3),
      TV_F('change', 'greater', 0),
    ]},
  },
  cercaemas: {
    label: '📍 Cerca EMAs',
    desc:  'Precio cruzando SMA20 | Beta >1.5 | Vol >1M | RelVol >1',
    url:   'https://finviz.com/screener.ashx?v=111&f=op_option_optionshort,sh_avgvol_o1000,sh_relvol_o1,ta_beta_o1.5,ta_sma20_cross&ft=4',
    tv: { sort: 'relative_volume_intraday|5', filter: [
      TV_OPCIONABLE,
      TV_F('average_volume_30d_calc', 'greater', 1e6),
      TV_F('relative_volume_intraday|5', 'greater', 1),
      TV_F('beta_1_year', 'greater', 1.5),
      TV_F('close', 'crosses', 'SMA20'),
    ]},
  },
  rueda: {
    label: '🔄 La Rueda',
    desc:  'Candidatos para CSP: opciones, precio $15-$200, Beta <1.3, sobre SMA200, volumen >500k',
    url:   'https://finviz.com/screener.ashx?v=111&f=cap_midover,fa_curratio_o1,fa_div_o1,fa_pe_u28,sh_avgvol_o500,sh_opt_option,sh_price_o15,sh_price_u200,ta_beta_u1.3,ta_sma200_pa,ta_rsi_nob65&ft=4',
    // Alimenta la Rueda automatizada (wheel_trading.js, finvizScreenerId: 'rueda').
    // Migrado 2026-11-09 por pedido explícito de Guillermo (fuera de la ventana vie/sáb).
    // sh_opt_option queda cubierto por cap_midover (> 2B): todas tienen opciones listadas.
    tv: { sort: 'market_cap_basic', filter: [
      TV_F('market_cap_basic', 'greater', 2e9),          // cap_midover
      TV_F('current_ratio', 'greater', 1),               // fa_curratio_o1
      TV_F('dividends_yield_current', 'greater', 1),     // fa_div_o1
      TV_F('price_earnings_ttm', 'in_range', [0, 28]),   // fa_pe_u28
      TV_F('average_volume_30d_calc', 'greater', 500e3), // sh_avgvol_o500
      TV_F('close', 'in_range', [15, 200]),              // sh_price_o15 + sh_price_u200
      TV_F('beta_1_year', 'less', 1.3),                  // ta_beta_u1.3
      TV_F('close', 'greater', 'SMA200'),                // ta_sma200_pa
      TV_F('RSI', 'less', 65),                           // ta_rsi_nob65
    ]},
  },
};

const TICKER_OK = /^[A-Z]{1,6}$/; // mismo criterio que el scraping de Finviz (sin BRK.B y similares)

async function fetchTradingViewTickers(sc, limit = 100) {
  const body = {
    filter: [
      TV_F('type', 'equal', 'stock'),
      TV_F('is_primary', 'equal', true),
      TV_F('exchange', 'in_range', ['NASDAQ', 'NYSE', 'AMEX']), // Finviz no incluye OTC
      ...sc.tv.filter,
    ],
    columns: ['name'],
    sort: { sortBy: sc.tv.sort || 'market_cap_basic', sortOrder: sc.tv.asc ? 'asc' : 'desc' },
    range: [0, limit],
    markets: ['america'],
  };
  const r = await fetch('https://scanner.tradingview.com/america/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`TradingView respondió ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j?.data)) throw new Error('TradingView: respuesta sin "data"');
  return [...new Set(j.data.map(x => x.d?.[0]).filter(t => TICKER_OK.test(t || '')))];
}

async function fetchFinvizTickers(sc, maxPages = 5) {
  const tickers = [];
  for (let page = 1; page <= maxPages; page++) {
    const pageUrl = sc.url + `&r=${(page-1)*20+1}`;
    const r = await fetch(pageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      }
    });
    const html = await r.text();
    if (!r.ok || /<title>Just a moment/i.test(html)) {
      if (tickers.length) break; // lo ya leído de páginas anteriores sigue sirviendo
      throw new Error(`Finviz respondió ${r.status}${/Just a moment/i.test(html) ? ' (bloqueo Cloudflare)' : ''}`);
    }
    // Múltiples patrones para capturar tickers en distintas versiones del HTML de Finviz
    const m1 = [...html.matchAll(/data-boxover-ticker="([A-Z]{1,6})"/g)].map(m => m[1]);
    const m2 = [...html.matchAll(/ticker=([A-Z]{1,6})&/g)].map(m => m[1]);
    const m3 = [...html.matchAll(/quote\.ashx\?t=([A-Z]{1,6})"/g)].map(m => m[1]);
    const pageTickers = [...new Set([...m1, ...m2, ...m3])];
    if (!pageTickers.length) break;
    tickers.push(...pageTickers);
    if (pageTickers.length < 20) break; // última página
  }
  return [...new Set(tickers)];
}

// La única puerta para "dame los tickers del screener X". Un fallo de la fuente se
// LANZA (nunca se devuelve [] ni se guarda en caché): una lista vacía tiene que
// significar "hoy no hay candidatos", no "la fuente está caída".
async function obtenerTickersScreener(id) {
  const sc = SCREENERS[id];
  if (_screenerCache[id] && Date.now() - _screenerCache[id].ts < CACHE_TTL) return _screenerCache[id].data;
  const data = sc.tv ? await fetchTradingViewTickers(sc) : await fetchFinvizTickers(sc);
  _screenerCache[id] = { ts: Date.now(), data };
  return data;
}

const _screenerCache = {};
const CACHE_TTL = 15 * 60 * 1000; // 15 min


// ── Playbook Auto Score — evalúa todos los tickers de un screener ──────────
app.get('/api/screener-eval/:id', async (req, res) => {
  try {
  const id = req.params.id;
  const sc = SCREENERS[id];
  if (!sc) return res.status(404).json({ error: 'Screener no encontrado' });

  // Obtener tickers del screener (usa la caché compartida)
  let tickers = [];
  try {
    tickers = (await obtenerTickersScreener(id)).slice(0, 60);
  } catch(e) {
    return res.status(500).json({ error: 'Error cargando screener: ' + e.message });
  }

  // Helpers
  const calcEMA = (data, period) => {
    const k = 2/(period+1); let e = null;
    for (let i = 0; i < data.length; i++) {
      if (i < period-1) continue;
      if (i === period-1) e = data.slice(0, period).reduce((a,b) => a+b, 0) / period;
      else e = data[i]*k + e*(1-k);
    }
    return e ? +e.toFixed(4) : null;
  };

  const calcMACD = (data) => {
    const k12=2/13, k26=2/27, k9=2/10;
    let e12=null, e26=null, sig=null;
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      e12 = e12===null ? c : c*k12 + e12*(1-k12);
      e26 = e26===null ? c : c*k26 + e26*(1-k26);
      if (i < 25) continue;
      const m = e12-e26;
      sig = sig===null ? m : m*k9 + sig*(1-k9);
    }
    return { line: e12-e26, signal: sig, hist: (e12-e26)-sig };
  };

  const calcRSI = (data, period=14) => {
    if (data.length < period+1) return 50;
    let gains=0, losses=0;
    for (let i=1; i<=period; i++) {
      const d = data[i] - data[i-1];
      if (d>0) gains+=d; else losses+=Math.abs(d);
    }
    let ag=gains/period, al=losses/period;
    for (let i=period+1; i<data.length; i++) {
      const d = data[i]-data[i-1];
      ag = (ag*(period-1)+(d>0?d:0))/period;
      al = (al*(period-1)+(d<0?Math.abs(d):0))/period;
    }
    return al===0 ? 100 : +( 100 - 100/(1+ag/al) ).toFixed(1);
  };

  // Evaluar cada ticker
  const results = [];
  const signals = loadSignals ? loadSignals() : {};

  for (const sym of tickers) {
    try {
      const yhSym = encodeURIComponent(sym);
      // Yahoo Finance — 6 meses diario para EMA200
      const r = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=1d&range=6mo`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } }
      );
      const j = await r.json();
      const result = j.chart?.result?.[0];
      if (!result) { results.push({ sym, error: 'Sin datos' }); continue; }

      const closes = result.indicators.quote[0].close.filter(v => v != null);
      const vols   = result.indicators.quote[0].volume.filter(v => v != null);
      if (closes.length < 30) { results.push({ sym, error: 'Datos insuficientes' }); continue; }

      const precio  = closes.at(-1);
      const ema10   = calcEMA(closes, 10);
      const ema20   = calcEMA(closes, 20);
      const ema50   = calcEMA(closes, 50);
      const ema200  = closes.length >= 200 ? calcEMA(closes, 200) : null;
      const macd    = calcMACD(closes);
      const rsi     = calcRSI(closes);

      // Volumen relativo (últimos 5 días vs media 20 días)
      const volReciente = vols.slice(-5).reduce((a,b)=>a+b,0)/5;
      const volMedia20  = vols.slice(-20).reduce((a,b)=>a+b,0)/20;
      const relVol      = volMedia20 > 0 ? +(volReciente/volMedia20).toFixed(2) : 1;

      // Earnings
      let earningsDays = 999;
      try {
        const eq = await fetch(
          `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${yhSym}?modules=calendarEvents`,
          { headers: { 'User-Agent': 'Mozilla/5.0' } }
        );
        const ej = await eq.json();
        const eTs = ej.quoteSummary?.result?.[0]?.calendarEvents?.earnings?.earningsDate?.[0]?.raw;
        if (eTs) earningsDays = Math.round((eTs*1000 - Date.now()) / 86400000);
      } catch(e) {}

      // IV Rank desde TastyTrade
      let ivRank = null;
      try {
        const mktData = await tt._req(`/market-data/volatility?symbols[]=${sym}`);
        const raw = mktData.data?.items?.[0]?.['iv-rank'];
        if (raw != null) ivRank = Math.round(parseFloat(raw) * 100);
      } catch(e) {}

      // CIAR v3 señal fresca
      const ciar = signals[sym];
      const ciarAge = ciar ? Math.floor((Date.now()-new Date(ciar.receivedAt).getTime())/60000) : null;
      const ciarFresh = ciarAge !== null && ciarAge < 1440;

      // ── Score Playbook Alejandro automático ──────────────────────────────
      // MÓDULO 1 — DIRECCIÓN (peso 33%)
      //   Tendencia (30): precio vs EMAs
      //   Ciclo (40): fase Weinstein inferida
      //   Estructura (30): posición relativa
      const sobreEma20  = precio > ema20;
      const sobreEma50  = precio > (ema50||ema20);
      const sobreEma200 = ema200 ? precio > ema200 : null;
      const ema10Alc    = ema10 > ema20;
      const ema20Alc    = ema50 ? ema20 > ema50 : null;
      const ema50Alc    = ema200 ? ema50 > ema200 : null;

      // Fase Weinstein
      const emasAlcistas = [ema10Alc, ema20Alc, ema50Alc].filter(v=>v===true).length;
      const emasBajistas = [!ema10Alc, ema20Alc===false, ema50Alc===false].filter(v=>v===true).length;

      // Para alcista:
      const dir_tend_alc = (sobreEma20?0.4:0) + (sobreEma50?0.3:0) + (sobreEma200===true?0.3:sobreEma200===null?0.15:0);
      const dir_ciclo_alc = emasAlcistas >= 2 ? 1.0 : emasAlcistas === 1 ? 0.5 : 0;
      const dir_struct_alc = (sobreEma20?0.5:0) + (rsi >= 50 && rsi <= 70 ? 0.5 : rsi > 30 && rsi < 50 ? 0.25 : 0);
      const dir_alc = (dir_tend_alc*30 + dir_ciclo_alc*40 + dir_struct_alc*30) / 100;

      // Para bajista:
      const dir_tend_baj = (!sobreEma20?0.4:0) + (!sobreEma50?0.3:0) + (sobreEma200===false?0.3:sobreEma200===null?0.15:0);
      const dir_ciclo_baj = emasBajistas >= 2 ? 1.0 : emasBajistas === 1 ? 0.5 : 0;
      const dir_struct_baj = (!sobreEma20?0.5:0) + (rsi >= 30 && rsi <= 50 ? 0.5 : rsi > 50 && rsi < 70 ? 0.25 : 0);
      const dir_baj = (dir_tend_baj*30 + dir_ciclo_baj*40 + dir_struct_baj*30) / 100;

      // MÓDULO 2 — TRIGGER (peso 33%)
      //   EMAs cruce (60): cruce EMA10/20
      //   Romp niveles (20): relVol
      //   Validación (20): CIAR / momentum
      const trig_ema_alc  = ema10Alc ? 1.0 : 0;
      const trig_ema_baj  = !ema10Alc ? 1.0 : 0;
      const trig_romp     = relVol >= 1.5 ? 1.0 : relVol >= 1.0 ? 0.5 : 0;
      const trig_val_alc  = (ciarFresh && ciar.signal==='BUY') ? 1.0 : relVol > 1.2 && sobreEma20 ? 0.5 : 0;
      const trig_val_baj  = (ciarFresh && ciar.signal==='SELL') ? 1.0 : relVol > 1.2 && !sobreEma20 ? 0.5 : 0;
      const trig_alc = (trig_ema_alc*60 + trig_romp*20 + trig_val_alc*20) / 100;
      const trig_baj = (trig_ema_baj*60 + trig_romp*20 + trig_val_baj*20) / 100;

      // MÓDULO 3 — FUERZA (peso 33%)
      //   MACD (45): línea + histograma
      //   Algoritmo CIAR (45): señal fresca
      //   Ingresarios (10): IV Rank
      const macdAlc = macd.line > 0 && macd.hist > 0;
      const macdBaj = macd.line < 0 && macd.hist < 0;
      const macdPendAlc = macd.hist > 0;
      const macdPendBaj = macd.hist < 0;

      const fuerz_macd_alc  = macdAlc ? 1.0 : macdPendAlc ? 0.5 : 0;
      const fuerz_macd_baj  = macdBaj ? 1.0 : macdPendBaj ? 0.5 : 0;
      const fuerz_algo_alc  = (ciarFresh && ciar.signal==='BUY') ? 1.0 : macdAlc ? 0.4 : 0;
      const fuerz_algo_baj  = (ciarFresh && ciar.signal==='SELL') ? 1.0 : macdBaj ? 0.4 : 0;
      const fuerz_iv        = ivRank != null ? (ivRank >= 30 ? 1.0 : ivRank >= 20 ? 0.5 : 0) : 0.5; // neutral si no hay datos
      const fuerz_alc = (fuerz_macd_alc*45 + fuerz_algo_alc*45 + fuerz_iv*10) / 100;
      const fuerz_baj = (fuerz_macd_baj*45 + fuerz_algo_baj*45 + fuerz_iv*10) / 100;

      // Score final por módulo y global
      const scoreAlc = Math.round((dir_alc + trig_alc + fuerz_alc) / 3 * 100);
      const scoreBaj = Math.round((dir_baj + trig_baj + fuerz_baj) / 3 * 100);
      const scoreMejor = Math.max(scoreAlc, scoreBaj);
      const tesisMejor = scoreAlc >= scoreBaj ? 'alcista' : 'bajista';
      const estrategia = tesisMejor === 'alcista' ? 'Bull Put Spread' : 'Bear Call Spread';

      // Determinar fase Weinstein
      let fase = 'F1';
      if (emasAlcistas >= 2 && sobreEma20) fase = emasAlcistas === 3 ? 'F2' : 'F2~';
      else if (emasBajistas >= 2 && !sobreEma20) fase = emasBajistas === 3 ? 'F4' : 'F4~';
      else if (sobreEma20 && !ema10Alc) fase = 'F3';

      results.push({
        sym,
        precio:   +precio.toFixed(2),
        scoreAlc,
        scoreBaj,
        scoreMejor,
        tesis:    tesisMejor,
        estrategia,
        fase,
        rsi,
        relVol,
        ivRank,
        earningsDays,
        macdAlc,
        macdBaj,
        ciar:     ciarFresh ? ciar.signal : null,
        modulos: {
          alc: { dir: Math.round(dir_alc*100), trig: Math.round(trig_alc*100), fuerz: Math.round(fuerz_alc*100) },
          baj: { dir: Math.round(dir_baj*100), trig: Math.round(trig_baj*100), fuerz: Math.round(fuerz_baj*100) },
        },
        riesgo: earningsDays <= 14 ? 'earnings' : ivRank != null && ivRank < 15 ? 'iv-bajo' : 'ok',
      });

      // Pausa entre requests para no saturar Yahoo
      await new Promise(r => setTimeout(r, 80));

    } catch(e) {
      results.push({ sym, error: e.message });
    }
  }

  // Ordenar por scoreMejor descendente
  results.sort((a,b) => (b.scoreMejor||0) - (a.scoreMejor||0));
  res.json({ screener: id, total: results.length, results });
  } catch(e) {
    console.error('[screener-eval]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/screeners', (req, res) => {
  const info = Object.entries(SCREENERS).map(([id, s]) => ({
    id, label: s.label, desc: s.desc, url: s.url, fuente: s.tv ? 'TradingView' : 'Finviz',
    cached: !!(_screenerCache[id] && Date.now() - _screenerCache[id].ts < CACHE_TTL),
  }));
  res.json(info);
});

app.get('/api/screener/:id', async (req, res) => {
  const id = req.params.id;
  if (!SCREENERS[id]) return res.status(404).json({ error: 'Screener no encontrado' });
  try {
    res.json(await obtenerTickersScreener(id));
  } catch(e) {
    console.error(`[Screener ${id}] FUENTE CAÍDA:`, e.message);
    res.status(502).json({ error: e.message, fuenteCaida: true });
  }
});

// ── Fase preliminar por ticker ───────────────────────────────
app.get('/api/watchlist/:symbol/fase-preliminar', async (req, res) => {
  try {
    const sym   = req.params.symbol.toUpperCase();
    const yhSym = sym === 'SPX' ? '%5EGSPC' : encodeURIComponent(sym);

    // Precio + EMAs + MACD desde Yahoo Finance (90 días)
    const r = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=1d&range=90d`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } }
    );
    const j = await r.json();
    const result = j.chart?.result?.[0];
    if (!result) return res.json({ fase: null, razon: 'Sin datos' });

    const closes = result.indicators.quote[0].close.filter(v => v != null);
    if (closes.length < 30) return res.json({ fase: null, razon: 'Insuficientes datos' });

    // Calcular EMA
    const ema = (data, period) => {
      const k = 2/(period+1); let e = null;
      for (let i=0;i<data.length;i++) {
        if (i<period-1) continue;
        if (i===period-1) e=data.slice(0,period).reduce((a,b)=>a+b,0)/period;
        else e=data[i]*k+e*(1-k);
      }
      return +e.toFixed(4);
    };

    // Calcular MACD
    const macdCalc = (data) => {
      const k12=2/13, k26=2/27, k9=2/10;
      let e12=null,e26=null,sig=null;
      for (let i=0;i<data.length;i++) {
        const c=data[i];
        e12=e12===null?c:c*k12+e12*(1-k12);
        e26=e26===null?c:c*k26+e26*(1-k26);
        if (i<25) continue;
        const m=e12-e26;
        sig=sig===null?m:m*k9+sig*(1-k9);
      }
      return { line: e12-e26, signal: sig, hist: (e12-e26)-sig };
    };

    const precio = closes.at(-1);
    const ema10  = ema(closes, 10);
    const ema20  = ema(closes, 20);
    const macd   = macdCalc(closes);

    // CIAR v3 — señal activa para este ticker
    const signals = loadSignals();
    const ciar    = signals[sym];
    const ciarAge = ciar ? Math.floor((Date.now() - new Date(ciar.receivedAt).getTime()) / 60000) : null;
    const ciarFresh = ciarAge !== null && ciarAge < 1440; // señal del día (24h)

    // Determinar fase
    const sobreEma20  = precio > ema20;
    const bajoEma20   = precio < ema20;
    const ema10Alc    = ema10 > ema20;
    const ema10Baj    = ema10 < ema20;
    const macdAlc     = macd.line > 0 && macd.hist > 0;
    const macdBaj     = macd.line < 0 && macd.hist < 0;
    const macdNeutro  = Math.abs(macd.line) < Math.abs(precio) * 0.003;
    const ciarBuy     = ciarFresh && ciar.signal === 'BUY';
    const ciarSell    = ciarFresh && ciar.signal === 'SELL';

    let fase, color, icono, razon, confirmado;

    // Score de confirmaciones: EMA cruce, Precio vs EMA20, MACD, CIAR
    const scores = {
      emaCruce:  ema10Alc ? 'alc' : ema10Baj ? 'baj' : 'neu',
      precioEma: sobreEma20 ? 'alc' : bajoEma20 ? 'baj' : 'neu',
      macd:      macdAlc ? 'alc' : macdBaj ? 'baj' : 'neu',
      ciar:      ciarFresh ? ciar.signal : null,
    };

    const alcCount = [
      scores.emaCruce==='alc', scores.precioEma==='alc',
      scores.macd==='alc',     scores.ciar==='BUY'
    ].filter(Boolean).length;

    const bajCount = [
      scores.emaCruce==='baj', scores.precioEma==='baj',
      scores.macd==='baj',     scores.ciar==='SELL'
    ].filter(Boolean).length;

    // Determinar fase
    if (alcCount >= 2) {
      fase = alcCount === 4 ? 'F2' : 'F2~';
      color = '#13d68f';
    } else if (bajCount >= 2) {
      fase = bajCount === 4 ? 'F4' : 'F4~';
      color = '#f04f5a';
    } else if (alcCount === 1 && bajCount === 0) {
      fase = 'F1'; color = '#6b7280'; // saliendo hacia F2
    } else if (bajCount === 1 && alcCount === 0) {
      fase = 'F3'; color = '#6b7280'; // saliendo hacia F4
    } else {
      fase = 'F1'; color = '#6b7280';
    }

    // Razon
    const tags = [
      scores.emaCruce==='alc'?'EMA✓':scores.emaCruce==='baj'?'EMA✗':'EMA~',
      scores.precioEma==='alc'?'P>EMA20':scores.precioEma==='baj'?'P<EMA20':'P≈EMA20',
      scores.macd==='alc'?'MACD+':scores.macd==='baj'?'MACD-':'MACD~',
      scores.ciar ? `CIAR ${scores.ciar}✅` : 'CIAR—',
    ];
    razon = tags.join(' · ');
    confirmado = ciarFresh;

    // Confirmaciones para los dots (4 dots = EMA cruce, Precio, MACD, CIAR)
    const dots = [
      { ok: scores.emaCruce!=='neu',  alc: scores.emaCruce==='alc',  label:'EMA' },
      { ok: scores.precioEma!=='neu', alc: scores.precioEma==='alc', label:'Precio' },
      { ok: scores.macd!=='neu',      alc: scores.macd==='alc',      label:'MACD' },
      { ok: !!scores.ciar,            alc: scores.ciar==='BUY',      label:'CIAR' },
    ];

    res.json({
      fase, color, razon, confirmado, dots,
      datos: { precio, ema10, ema20, macdLine: +macd.line.toFixed(4), macdHist: +macd.hist.toFixed(4) },
      ciar: ciarFresh ? { signal: ciar.signal, age: ciarAge } : null,
    });
  } catch(e) {
    res.json({ fase: null, razon: e.message });
  }
});

// ── Playbook score por ticker ─────────────────────────────────
// playbook-score movido después de loadChecklists

// ── Price History para chart de evaluaciones ────────────────
app.get('/api/price-history/:symbol', async (req, res) => {
  try {
    const sym      = req.params.symbol.toUpperCase();
    const interval = req.query.interval || '1d';
    const range    = req.query.range    || '6mo';
    const yhSym    = sym === 'SPX' ? '%5EGSPC' : encodeURIComponent(sym);
    const r = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${yhSym}?interval=${interval}&range=${range}`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } }
    );
    const j      = await r.json();
    const result = j.chart?.result?.[0];
    if (!result) return res.json([]);
    const ts    = result.timestamp;
    const quote = result.indicators.quote[0];
    const data  = ts.map((t, i) => ({
      time:  t,
      open:  quote.open[i]  ? +quote.open[i].toFixed(2)  : null,
      high:  quote.high[i]  ? +quote.high[i].toFixed(2)  : null,
      low:   quote.low[i]   ? +quote.low[i].toFixed(2)   : null,
      close: quote.close[i] ? +quote.close[i].toFixed(2) : null,
    })).filter(d => d.close !== null);
    res.json(data);
  } catch(e) {
    res.json([]);
  }
});

// ── Algo Signals (CIAR v3 webhook) ───────────────────────────
const ALGO_FILE = path.join(DATA_DIR, 'algo_signals.json');
function loadSignals() {
  try { return JSON.parse(fs.readFileSync(ALGO_FILE,'utf8')); } catch(e) { return {}; }
}
function saveSignals(data) { fs.writeFileSync(ALGO_FILE, JSON.stringify(data,null,2),'utf8'); }

app.post('/api/algo-signal', (req, res) => {
  const { ticker, signal, price, time } = req.body;
  if (!ticker || !signal) return res.status(400).json({ error: 'ticker y signal requeridos' });
  const signals = loadSignals();
  signals[ticker.toUpperCase()] = { signal, price, time, receivedAt: new Date().toISOString() };
  saveSignals(signals);
  console.log(`[CIAR v3] ${ticker} ${signal} @ $${price}`);
  res.json({ ok: true, ticker, signal });
});

app.get('/api/algo-signals', (req, res) => res.json(loadSignals()));

// ── Alejandro Checklists ──────────────────────────────────────
const CL_FILE = path.join(DATA_DIR, 'alejandro_checklists.json');
function loadChecklists() {
  try { return JSON.parse(fs.readFileSync(CL_FILE,'utf8')); } catch(e) { return []; }
}
function saveChecklists(data) { fs.writeFileSync(CL_FILE, JSON.stringify(data,null,2),'utf8'); }

app.get('/api/watchlist/:symbol/playbook-score', (req, res) => {
  const sym = req.params.symbol.toUpperCase();
  const checklists = loadChecklists();
  const entries = checklists.filter(c => c.ticker === sym);
  if (!entries.length) return res.json(null);
  const parseDate = d => {
    if (!d) return 0;
    const p = d.split('/');
    return p.length===3 ? new Date(+p[2],+p[1]-1,+p[0]).getTime() : new Date(d).getTime();
  };
  entries.sort((a,b) => parseDate(b.date) - parseDate(a.date));
  const last = entries[0];
  const fase = last.checks?.['ciclo_tm']
    ? last.checks['ciclo_tm'].toUpperCase()
    : (['ciclo_f1','ciclo_f2','ciclo_f3','ciclo_f4']
        .find(f => last.checks?.[f]==='si')?.replace('ciclo_f','F') || '—');
  // Devolver checks al frontend para que calcule el score con su lógica actual
  res.json({
    score:     last.score,  // score original guardado (referencia)
    checks:    last.checks || {},
    fase,
    direction: last.direction || last.tesis || '',
    date:      last.date,
  });
});

app.get('/api/alejandro-checklists', (req, res) => res.json(loadChecklists()));

app.post('/api/alejandro-checklists', (req, res) => {
  const checklists = loadChecklists();
  const item = { ...req.body, id: `cl-${Date.now()}`, createdAt: nowETIso() };
  checklists.unshift(item);
  saveChecklists(checklists.slice(0, 200));
  res.json(item);
});

app.put('/api/alejandro-checklists/:id', (req, res) => {
  const checklists = loadChecklists();
  const idx = checklists.findIndex(c => c.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'No encontrado' });
  checklists[idx] = { ...checklists[idx], ...req.body, updatedAt: nowETIso() };
  saveChecklists(checklists);
  res.json(checklists[idx]);
});

app.delete('/api/alejandro-checklists/:id', (req, res) => {
  const checklists = loadChecklists();
  saveChecklists(checklists.filter(c => c.id !== req.params.id));
  res.json({ ok: true });
});


// ── Cadena de Opciones ────────────────────────────────────────
app.get('/api/option-chain/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const expiry = req.query.expiry || null;
    // Tickers con muchos vencimientos semanales (ej. IBIT, AAPL) pueden no llegar a la
    // ventana 30-45 DTE con el default de 6 — permite pedir más explícitamente (tope 15
    // para no disparar demasiadas llamadas de /market-data en lotes de 50).
    const limit = Math.min(parseInt(req.query.limit) || 6, 15);

    // 1. Cadena de strikes/vencimientos desde TastyTrade
    const chainData = await tt._req(`/option-chains/${symbol}/nested`);
    const expirations = chainData.data?.items?.[0]?.expirations || [];
    if (!expirations.length) return res.status(404).json({ error: 'No se encontró cadena de opciones' });

    const expList = expiry
      ? expirations.filter(e => e['expiration-date'] === expiry)
      : expirations.slice(0, limit);

    // 2. Precio actual del subyacente desde Yahoo Finance (v8 no requiere crumb)
    let underlyingPrice = 0;
    let ivBase = 0.40;
    // ?cerca (cadena del clic): el subyacente de TastyTrade, en vivo (2026-11-05, "todo o la mayoria por tastytrade")
    if (parseFloat(req.query.cerca) > 0) {
      try {
        const q = await tt._req(`/market-data?symbols[]=${encodeURIComponent(symbol)}`);
        underlyingPrice = parseFloat(q?.data?.items?.[0]?.last || 0);
      } catch (e) { /* cae a Yahoo */ }
    }
    if (!(underlyingPrice > 0)) try {
      const qR = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const qJ = await qR.json();
      underlyingPrice = parseFloat(qJ.chart?.result?.[0]?.meta?.regularMarketPrice || 0);
    } catch(e) {}

    // ?cerca=N (2026-10-19): solo strikes a +-N pts del subyacente. Lo usa el clic para no cotizar ~6000 contratos.
    const cerca = parseFloat(req.query.cerca) || 0;
    if (cerca > 0 && underlyingPrice > 0) {
      for (let i = 0; i < expList.length; i++) {
        expList[i] = { ...expList[i], strikes: (expList[i].strikes || []).filter(s => Math.abs(parseFloat(s['strike-price']) - underlyingPrice) <= cerca) };
      }
    }

    // 3. Precios/Greeks reales desde TastyTrade /market-data en lotes de 50
    const pricingMap = {};
    const allSymbols = [];
    for (const exp of expList) {
      for (const s of (exp.strikes || [])) {
        if (s.call) allSymbols.push(s.call);
        if (s.put)  allSymbols.push(s.put);
      }
    }

    const BATCH = 50;
    for (let i = 0; i < allSymbols.length; i += BATCH) {
      try {
        const batch = allSymbols.slice(i, i + BATCH);
        const params = batch.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
        const d = await tt._req(`/market-data?${params}`);
        for (const item of (d.data?.items || [])) {
          const iv = parseFloat(item.volatility || 0) * 100;
          if (iv > 0) ivBase = Math.max(ivBase, iv / 100);
          pricingMap[item.symbol] = {
            iv:     +iv.toFixed(1),
            mark:   parseFloat(item.mark   || item.mid || 0),
            bid:    parseFloat(item.bid    || 0),
            ask:    parseFloat(item.ask    || 0),
            volume: parseInt(item.volume   || 0),
            oi:     parseInt(item['open-interest'] || 0),
            delta:  parseFloat(item.delta  || 0),
            theta:  parseFloat(item.theta  || 0),
            gamma:  parseFloat(item.gamma  || 0),
            vega:   parseFloat(item.vega   || 0),
          };
        }
      } catch(e) {}
    }

    try {

      // 4. Construir respuesta con Black-Scholes para strikes sin datos de Yahoo
      const R = 0.0525;
      function bsN(x) {
        const a1=0.254829592,a2=-0.284496736,a3=1.421413741,a4=-1.453152027,a5=1.061405429,p=0.3275911;
        const sign=x<0?-1:1; x=Math.abs(x)/Math.sqrt(2);
        const t=1/(1+p*x);
        return 0.5*(1+sign*(1-(((((a5*t+a4)*t+a3)*t+a2)*t+a1)*t)*Math.exp(-x*x)));
      }
      function bsPDF(x){return Math.exp(-0.5*x*x)/Math.sqrt(2*Math.PI);}
      function calcGreeks(S,K,T,sigma,isCall){
        if(!S||!K||T<=0||!sigma) return {};
        const d1=(Math.log(S/K)+(R+sigma*sigma/2)*T)/(sigma*Math.sqrt(T));
        const d2=d1-sigma*Math.sqrt(T);
        const Nd1=bsN(d1),Nd2=bsN(d2),nd1=bsPDF(d1);
        const delta=isCall?Nd1:Nd1-1;
        const gamma=nd1/(S*sigma*Math.sqrt(T));
        const theta=isCall
          ?(-(S*nd1*sigma)/(2*Math.sqrt(T))-R*K*Math.exp(-R*T)*Nd2)/365
          :(-(S*nd1*sigma)/(2*Math.sqrt(T))+R*K*Math.exp(-R*T)*bsN(-d2))/365;
        return {
          delta: +delta.toFixed(3),
          gamma: +gamma.toFixed(4),
          theta: +theta.toFixed(4),
        };
      }

      const result = expList.map(exp => {
        const expDate = exp['expiration-date'];
        const T = Math.max((new Date(expDate) - Date.now()) / (365.25*86400000), 0.001);

        return {
          expiry: expDate,
          dte:    exp['days-to-expiration'],
          type:   exp['expiration-type'],
          strikes: (exp.strikes || []).map(s => {
            const strike = parseFloat(s['strike-price']);
            const atm = underlyingPrice > 0 && Math.abs(strike - underlyingPrice) / underlyingPrice < 0.03;

            // Buscar datos directamente por símbolo TastyTrade
            const cData = pricingMap[s.call] || {};
            const pData = pricingMap[s.put]  || {};

            const cIv = (cData.iv||0) > 0 ? cData.iv/100 : ivBase;
            const pIv = (pData.iv||0) > 0 ? pData.iv/100 : ivBase;

            // Greeks: usar reales de TastyTrade si disponibles, sino Black-Scholes
            const cGreeksBS = calcGreeks(underlyingPrice, strike, T, cIv, true);
            const pGreeksBS = calcGreeks(underlyingPrice, strike, T, pIv, false);

            return {
              strike,
              atm,
              call: {
                symbol: s.call,
                iv:     +((cData.iv||0) > 0 ? cData.iv : ivBase*100).toFixed(1),
                mark:   cData.mark   || 0,
                bid:    cData.bid    || 0,
                ask:    cData.ask    || 0,
                volume: cData.volume || 0,
                oi:     cData.oi     || 0,
                // ?? en vez de || — un delta/theta/gamma real de TastyTrade que sea
                // exactamente 0 (comun en strikes muy OTM, justo la zona que se busca
                // para creditos) no debe descartarse a favor de la estimacion Black-Scholes.
                delta:  cData.delta  ?? cGreeksBS.delta ?? 0,
                theta:  cData.theta  ?? cGreeksBS.theta ?? 0,
                gamma:  cData.gamma  ?? cGreeksBS.gamma ?? 0,
                vega:   cData.vega   || 0,
              },
              put: {
                symbol: s.put,
                iv:     +((pData.iv||0) > 0 ? pData.iv : ivBase*100).toFixed(1),
                mark:   pData.mark   || 0,
                bid:    pData.bid    || 0,
                ask:    pData.ask    || 0,
                volume: pData.volume || 0,
                oi:     pData.oi     || 0,
                delta:  pData.delta  ?? pGreeksBS.delta ?? 0,
                theta:  pData.theta  ?? pGreeksBS.theta ?? 0,
                gamma:  pData.gamma  ?? pGreeksBS.gamma ?? 0,
                vega:   pData.vega   || 0,
              },
            };
          }),
        };
      });

      return res.json({ symbol, underlyingPrice, expirations: result });
    } catch(e2) {
      return res.status(500).json({ error: e2.message });
    }
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ══════════════════════════════════════════════════════════════
// ── Rueda Automatizada — Fase 1: Screener + Señales ───────────
// ══════════════════════════════════════════════════════════════
// Motor de sugerencias para la Rueda automatizada en Tradier (ver CLAUDE.md,
// sección "Rueda automatizada"). Esta fase SOLO genera señales — no coloca
// ninguna orden real. Universo de candidatos: `cfg.screener.tickers` si está
// poblada (lista propia, arrancó 2026-07-10 con SOFI/NU/JBLU a pedido del
// usuario), sino cae al watchlist general (loadWatchlist()). El screener
// evalúa liquidez + IV Rank + el gate técnico "3 Mundos" (Fase Weinstein
// diario+semanal, GEX, EMA10/20/fractal, MACD) y sugiere el mejor Put
// (strike+fecha por crédito/día) para iniciar un ciclo. La aprobación manual
// del trader coloca la orden real (ver Fase 2, checkWheelExecutionFills).
const wheelTrading = require('./src/wheel_trading');

const WHEEL_TRADING_CONFIG_FILE = path.join(DATA_DIR, 'wheel_trading_config.json');
function loadWheelTradingConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(WHEEL_TRADING_CONFIG_FILE, 'utf8'));
    // Migración no-destructiva (mismo patrón que loadSPXConfig): un config ya
    // guardado en producción no debe perder claves nuevas agregadas después.
    if (saved?.screener && saved.screener.tickers === undefined) {
      saved.screener.tickers = wheelTrading.WHEEL_TRADING_CONFIG_DEFAULTS.screener.tickers;
      saveWheelTradingConfig(saved);
    }
    if (saved?.screener && saved.screener.finvizScreenerId === undefined) {
      saved.screener.finvizScreenerId = wheelTrading.WHEEL_TRADING_CONFIG_DEFAULTS.screener.finvizScreenerId;
      saveWheelTradingConfig(saved);
    }
    return saved;
  } catch(e) {
    return wheelTrading.WHEEL_TRADING_CONFIG_DEFAULTS;
  }
}
function saveWheelTradingConfig(cfg) {
  fs.writeFileSync(WHEEL_TRADING_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

app.get('/api/wheel-trading/config', (req, res) => res.json(loadWheelTradingConfig()));

app.post('/api/wheel-trading/config', (req, res) => {
  const cfg = loadWheelTradingConfig();
  const { minScore, weights, screener } = req.body;
  if (minScore !== undefined) cfg.minScore = minScore;
  if (weights)  cfg.weights  = { ...cfg.weights,  ...weights  };
  if (screener) cfg.screener = { ...cfg.screener, ...screener };
  saveWheelTradingConfig(cfg);
  res.json(cfg);
});

const WHEEL_TRADING_SIGNALS_FILE = path.join(DATA_DIR, 'wheel_trading_signals.json');
function loadWheelTradingSignals() {
  try { return JSON.parse(fs.readFileSync(WHEEL_TRADING_SIGNALS_FILE, 'utf8')); } catch(e) { return []; }
}
function saveWheelTradingSignals(signals) {
  fs.writeFileSync(WHEEL_TRADING_SIGNALS_FILE, JSON.stringify(signals, null, 2), 'utf8');
}

app.get('/api/wheel-trading/signals', (req, res) => res.json(loadWheelTradingSignals()));

// Yahoo Finance OHLCV genérico (mismo patrón ya usado en /api/watchlist/eval-all
// y demás endpoints por-ticker) — daily = 1d/1y, weekly = 1wk/5y.
async function fetchYahooOHLC(symbol, interval, range) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j = await r.json();
  const q = j.chart?.result?.[0]?.indicators?.quote?.[0] || {};
  return {
    closes: (q.close || []).filter(v => v != null),
    highs:  (q.high  || []).filter(v => v != null),
    lows:   (q.low   || []).filter(v => v != null),
  };
}

// ── Fair Value (DCF) — mismo proxy FMP ya usado en /api/watchlist/:symbol/fundamentals
// (jrcdslfwrasitrvjboho.supabase.co, sin auth nueva). Filtro de sanidad (decidido con
// el usuario 2026-07-10): un DCF negativo, o que se desvíe más del 65% del spot, no es
// un ancla confiable (limitación conocida del modelo DCF genérico en financieras/
// aerolíneas con estructura de capital atípica — confirmado con NU/JBLU reales).
const FAIR_VALUE_MAX_DEVIATION_PCT = 65;
async function fetchFairValue(symbol, spotPrice) {
  try {
    const r = await fetch(`https://jrcdslfwrasitrvjboho.supabase.co/functions/v1/proxy/fmp/discounted-cash-flow?symbol=${symbol}`);
    const j = await r.json();
    const dcf = j?.[0]?.dcf;
    if (dcf == null || dcf <= 0) return { valid: false, value: null, reason: 'DCF negativo o no disponible' };
    if (spotPrice > 0) {
      const devPct = Math.abs(dcf - spotPrice) / spotPrice * 100;
      if (devPct > FAIR_VALUE_MAX_DEVIATION_PCT) {
        return { valid: false, value: dcf, reason: `DCF se desvía ${devPct.toFixed(0)}% del spot (>${FAIR_VALUE_MAX_DEVIATION_PCT}%)` };
      }
    }
    return { valid: true, value: +dcf.toFixed(2), reason: null };
  } catch(e) {
    return { valid: false, value: null, reason: 'Error consultando DCF: ' + e.message };
  }
}

async function checkWheelCandidates() {
  try {
    const cfg = loadWheelTradingConfig();
    // Universo de candidatos = union de Finviz (screener "🔄 La Rueda", el mismo
    // checklist que el usuario ya usaba a mano) + la lista manual del trader —
    // ver comentario de screener.finvizScreenerId en src/wheel_trading.js. Un
    // fallo puntual de Finviz no debe tumbar el resto del screener.
    let tickers = [];
    if (cfg.screener?.finvizScreenerId) {
      try {
        const finvizRes = await fetch(`http://localhost:${process.env.PORT || 3000}/api/screener/${cfg.screener.finvizScreenerId}`);
        const finvizTickers = await finvizRes.json();
        if (!finvizRes.ok || !Array.isArray(finvizTickers)) {
          console.error(`[WHEEL] ⚠️ Screener "${cfg.screener.finvizScreenerId}" CAÍDO (${finvizRes.status}: ${finvizTickers?.error || 'respuesta inválida'}) — hoy el universo sale solo de la lista manual/watchlist`);
        } else {
          if (!finvizTickers.length) console.warn(`[WHEEL] Screener "${cfg.screener.finvizScreenerId}" devolvió 0 tickers`);
          tickers.push(...finvizTickers);
        }
      } catch(e) {
        console.error('[WHEEL] Error obteniendo screener Finviz:', e.message);
      }
    }
    if (cfg.screener?.tickers?.length) tickers.push(...cfg.screener.tickers);
    tickers = [...new Set(tickers)];
    if (!tickers.length) tickers = (loadWatchlist().stocks || []).map(s => s.symbol);
    if (!tickers.length) return;

    const signals = loadWheelTradingSignals();
    let nuevas = 0;

    for (const symbol of tickers) {
      try {
        // 1. OHLCV diario y semanal
        const [daily, weekly] = await Promise.all([
          fetchYahooOHLC(symbol, '1d', '1y'),
          fetchYahooOHLC(symbol, '1wk', '5y'),
        ]);
        if (daily.closes.length < 30 || weekly.closes.length < 30) continue;

        // 2. IV Rank real (TastyTrade). NOTA: /market-data/volatility?symbols[]=X
        // (el patrón que usa buildSPXContext para SPX) devuelve 404 — confirmado
        // en vivo 2026-07-10, ver hallazgo en CLAUDE.md. El endpoint real es
        // /market-metrics?symbols=X (coma, no array) con el campo
        // implied-volatility-index-rank (decimal 0-1, no 0-100).
        let ivRank = null;
        try {
          const mktData = await tt._req(`/market-metrics?symbols=${symbol}`);
          const raw = mktData.data?.items?.[0]?.['implied-volatility-index-rank'];
          if (raw != null) ivRank = Math.round(parseFloat(raw) * 100);
        } catch(e) {}
        if (ivRank == null || ivRank < cfg.screener.ivRankMin || ivRank > cfg.screener.ivRankMax) continue;

        // 3. Cadena de opciones — mismo self-fetch al endpoint interno que ya
        // usa buildSPXContext para SPX, reutilizado aquí para cualquier ticker.
        const chainRes = await fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/${symbol}`);
        const chainJson = await chainRes.json();
        const expirations = chainJson.expirations || [];
        const spotPrice = chainJson.underlyingPrice || daily.closes[daily.closes.length - 1];
        if (!expirations.length || !spotPrice) continue;

        // 4. GEX del subyacente
        const gex = wheelTrading.calcGEX(expirations, spotPrice);

        // 5. Gate técnico "3 Mundos" (diario + semanal)
        const scoreResult = wheelTrading.calcWheelEntryScore({ daily, weekly, gex }, cfg);
        if (!scoreResult.passed) continue;

        // 6. Fair Value (DCF) — ancla el strike si es confiable; si no, cae al
        // método por delta de la Fase 1 (sin romper el comportamiento actual).
        const fv = await fetchFairValue(symbol, spotPrice);
        const best = fv.valid
          ? wheelTrading.findAnchoredCSPStrike(expirations, spotPrice, fv.value, cfg.screener)
          : wheelTrading.findBestCSPStrike(expirations, cfg.screener);
        if (!best) continue;

        // Evitar duplicar la misma señal si ya hay una pendiente idéntica
        const yaExiste = signals.some(s => s.symbol === symbol && s.strike === best.strike && s.expiry === best.expiry && s.status === 'PENDING');
        if (yaExiste) continue;

        const signal = {
          id: `wheel-${Date.now()}-${symbol}`,
          timestamp: new Date().toISOString(),
          symbol,
          strategy: 'CSP_WHEEL',
          spotPrice,
          fairValue: fv.valid ? fv.value : null,
          fairValueReason: fv.reason,
          strike: best.strike,
          delta: best.delta,
          expiry: best.expiry,
          dte: best.dte,
          premium: best.premium,
          creditPerDay: best.creditPerDay,
          ivRank,
          gexRegime: gex.regime,
          score: scoreResult.score,
          minScore: scoreResult.minScore,
          checks: scoreResult.checks,
          status: 'PENDING',
        };
        signals.unshift(signal);
        nuevas++;

        console.log(`[WHEEL] Nueva señal: ${symbol} Put ${best.strike} ${best.expiry} (score ${scoreResult.score}%, crédito/día $${best.creditPerDay})`);

        try {
          await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
            method: 'POST',
            headers: { 'Title': '🎯 Nueva señal Rueda Automatizada', 'Priority': 'default', 'Tags': 'moneybag', 'Content-Type': 'text/plain' },
            body: `${symbol}: vender Put $${best.strike} venc. ${best.expiry} (${best.dte} DTE) — score ${scoreResult.score}%, crédito/día $${best.creditPerDay}`,
          });
        } catch(e) {}
      } catch(e) {
        console.error(`[WHEEL] Error evaluando ${symbol}:`, e.message);
      }
    }

    if (nuevas > 0) {
      saveWheelTradingSignals(signals.slice(0, 50));
      console.log(`[WHEEL] Screener: ${nuevas} señal(es) nueva(s).`);
    }
  } catch(e) {
    console.error('[WHEEL] Error en checkWheelCandidates:', e.message);
  }
}

// Disparo manual — para probar sin esperar el ciclo diario (mismo espíritu
// que POST /api/refresh).
app.post('/api/wheel-trading/scan', async (req, res) => {
  try {
    await checkWheelCandidates();
    res.json({ ok: true, signals: loadWheelTradingSignals() });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

cicloDeTrading(checkWheelCandidates, 24 * 60 * 60 * 1000); // una vez al dia — horizonte de semanas, no minutos

// ── Rueda Automatizada — Fase 2: aprobar señal → colocar el CSP ──
// El único checkpoint manual del ciclo (ver CLAUDE.md/memoria del proyecto): aprobar
// una señal PENDING coloca la orden real de venta del Put en Tradier y la deja
// trackeada como un ciclo abierto. Deliberadamente NO incluye todavia roll/asignación/
// Covered Call/reinicio — eso es la Fase 3+, una vez este tramo se valide con
// ejecuciones reales. No existe un precedente idéntico en SPX para copiar: el único
// endpoint manual de SPX (POST /api/spx/signals/:id/action) solo cambia el status,
// nunca coloca una orden — todo el auto-trading de SPX es 100% automático sin
// aprobación manual.
const WHEEL_TRADING_EXECUTIONS_FILE = path.join(DATA_DIR, 'wheel_trading_executions.json');
function loadWheelTradingExecutions() {
  try { return JSON.parse(fs.readFileSync(WHEEL_TRADING_EXECUTIONS_FILE, 'utf8')); } catch(e) { return []; }
}
function saveWheelTradingExecutions(execs) {
  fs.writeFileSync(WHEEL_TRADING_EXECUTIONS_FILE, JSON.stringify(execs, null, 2), 'utf8');
}

// Mutex propio para wheel_trading_executions.json — a partir de la Fase 3 hay DOS
// escritores periódicos (checkWheelExecutionFills + el nuevo checkWheelPutManagement)
// más el endpoint de aprobación; mismo patrón que withExecutionsLock de SPX, pero
// separado (archivo distinto, no tiene sentido compartir el lock con SPX).
let wheelExecutionsLock = Promise.resolve();
function withWheelExecutionsLock(fn) {
  const run = wheelExecutionsLock.then(fn, fn);
  wheelExecutionsLock = run.catch(() => {});
  return run;
}

// P&L en vivo del ciclo activo de la Rueda (2026-07-16, a pedido del usuario) —
// mismo patron ya usado para SPX (ex.livePnl, calcLivePnl mas abajo): de solo
// lectura, no cierra ni toca nada, separado de ex.pnl (que sigue null hasta el
// cierre real del ciclo). La posicion vendida (sell_to_open, CSP_ACTIVA o
// CC_ACTIVA) gana si cuesta menos recomprarla ahora que lo acumulado en creditos
// a lo largo de los rolls (ex.totalCreditAccumulated, no solo la entrada inicial).
// ASIGNADO (solo acciones, sin opcion vendida en ese momento) no calcula — el
// costo base contra el precio de la accion es un calculo distinto, fuera de
// alcance de este pedido puntual.
function calcWheelLivePnl(ex, quotesMap) {
  try {
    if (!ex.leg?.optionSymbol) return null;
    const mark = quotesMap[ex.leg.optionSymbol];
    if (mark == null) return null;
    const creditBase = ex.totalCreditAccumulated ?? ex.creditReceived ?? 0;
    const contracts = ex.leg.contracts || 1;
    return +((creditBase - mark) * 100 * contracts).toFixed(2);
  } catch(e) { return null; }
}

app.get('/api/wheel-trading/executions', async (req, res) => {
  const executions = loadWheelTradingExecutions();
  try {
    const abiertas = executions.filter(e => e.status === 'filled' && e.leg?.optionSymbol);
    if (abiertas.length) {
      const simbolos = [...new Set(abiertas.map(e => e.leg.optionSymbol))];
      const quotes = await tradier.getQuotes(simbolos);
      const q = {};
      quotes.forEach(x => { q[x.symbol] = x.mark; });
      for (const ex of abiertas) {
        ex.liveValuePerContract = q[ex.leg.optionSymbol] ?? null;
        ex.livePnl = calcWheelLivePnl(ex, q);
      }
    }
  } catch(e) {
    console.error('[WHEEL] Error calculando P&L en vivo:', e.message);
  }
  // Comision estimada (2026-07-28) — Tradier no la expone via API, se calcula
  // sobre la tarifa publicada (ver src/broker_fees.js). Solo aplica a ciclos
  // que ya tuvieron al menos una transaccion real (CSP_ACTIVA en adelante).
  const { estimateWheelCommission } = require('./src/broker_fees');
  for (const ex of executions) {
    if (ex.status === 'filled' || ex.status === 'closed') {
      ex.commissionEstimate = estimateWheelCommission(ex);
    }
  }
  res.json(executions);
});

app.post('/api/wheel-trading/signals/:id/approve', async (req, res) => {
  try {
    const signals = loadWheelTradingSignals();
    const idx = signals.findIndex(s => s.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Señal no encontrada' });
    const signal = signals[idx];
    if (signal.status !== 'PENDING') return res.status(400).json({ error: `La señal ya está en estado ${signal.status}` });

    // Mismo guard anti-duplicado que force-entry (2026-08-04). Que la señal este
    // en PENDING solo garantiza que ESA señal no se aprobo antes — dos señales
    // distintas del mismo simbolo podian aprobarse las dos y abrir dos ciclos.
    const yaAbierto = loadWheelTradingExecutions().find(e =>
      e.symbol === signal.symbol && e.phase !== 'CERRADO' &&
      ['submitted', 'filled'].includes(e.status));
    if (yaAbierto) {
      return res.status(409).json({
        error: `${signal.symbol} ya tiene un ciclo en curso (${yaAbierto.phase}, ${yaAbierto.status}).`,
        existente: { id: yaAbierto.id, phase: yaAbierto.phase, status: yaAbierto.status },
      });
    }

    const optionSymbol = tradier.buildOccSymbol(signal.symbol, signal.expiry, 'P', signal.strike);

    // Mismo criterio de seguridad que el resto del sistema (SPX): local nunca coloca
    // órdenes reales en Tradier, comparte el mismo sandbox que producción/Railway.
    if (!IS_PRODUCTION) {
      console.log(`[WHEEL-APPROVE] (dry-run local) Colocaría sell_to_open ${optionSymbol} qty=1 en ${signal.symbol}.`);
      return res.json({ ok: false, reason: 'local', message: 'En local no se ejecutan órdenes reales en Tradier (mismo sandbox que producción) — este flujo solo se ejecuta desde Railway.' });
    }

    // Cotización fresca del Put justo antes de colocar la orden — no se coloca a
    // ciegas contra el precio (posiblemente viejo) de la señal.
    const quotes = await tradier.getQuotes([optionSymbol]);
    const quote = quotes[0];
    if (!quote || !quote.bid) return res.status(500).json({ error: 'No se pudo cotizar el Put en vivo' });

    const order = await tradier.placeSingleLegOrder({
      underlyingRoot: signal.symbol, optionSymbol, side: 'sell_to_open', quantity: 1, limitPrice: quote.bid,
    });

    // Spot actual del subyacente — ancla fija del ciclo (costBasisTarget = entryPrice * 0.80,
    // regla ya decidida con el usuario, ver memoria del proyecto).
    let entryPrice = signal.spotPrice;
    try {
      const daily = await fetchYahooOHLC(signal.symbol, '1d', '5d');
      if (daily.closes.length) entryPrice = daily.closes[daily.closes.length - 1];
    } catch(e) {}

    const execution = {
      id: `wtex-${Date.now()}`,
      signalId: signal.id,
      symbol: signal.symbol,
      timestamp: new Date().toISOString(),
      phase: 'CSP_ACTIVA',
      entryPrice,
      // costBasisTarget histórico (20% fijo) reemplazado por fairValue real como
      // ancla de asignación — ver memoria del proyecto, punto 5c (2026-07-10).
      // Se mantiene el campo por compatibilidad con ejecuciones viejas, pero el
      // monitor de gestión (Fase 3) usa fairValue, no este valor, cuando existe.
      costBasisTarget: +(entryPrice * 0.80).toFixed(4),
      fairValue: signal.fairValue ?? null,
      leg: { optionSymbol, strike: signal.strike, expiry: signal.expiry, side: 'sell_to_open', contracts: 1 },
      orderId: order.orderId,
      status: 'submitted',
      entryFillPrice: null,
      creditReceived: null,
      totalCreditAccumulated: null, // se fija = creditReceived al llenar; cada roll neto se le suma
      rollCount: 0,
      readyForAssignment: false,
      events: [],
      filledAt: null,
      notes: null,
    };
    const executions = loadWheelTradingExecutions();
    executions.unshift(execution);
    saveWheelTradingExecutions(executions);

    signals[idx].status = 'APPROVED';
    signals[idx].executionId = execution.id;
    signals[idx].actionAt = new Date().toISOString();
    saveWheelTradingSignals(signals);

    console.log(`[WHEEL-APPROVE] ${signal.symbol}: orden ${order.orderId} colocada (sell_to_open ${optionSymbol} @ limit ${quote.bid}).`);
    res.json({ ok: true, execution });
  } catch(e) {
    console.error('[WHEEL-APPROVE] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Entrada forzada (2026-07-10, a pedido explícito del usuario) — demo del ciclo
// completo sobre los activos de la lista de Alejandro, sin exigir que pasen el gate
// técnico/IV Rank/fair value ("algunos de estos activos puede que no pasen los filtros
// que tenemos, pero son los que mi mentor usa, así que vamos a entrar"). Reutiliza la
// MISMA cascada de selección de strike que el screener normal, agregando un último
// nivel de respaldo (sin exigir liquidez/delta ideal) para cuando ni siquiera eso
// encuentra algo — pero SIGUE respetando el gate `IS_PRODUCTION` (nunca coloca una
// orden real desde local) y sigue siendo siempre por crédito (nunca se fuerza un
// strike con prima negativa/nula).
app.post('/api/wheel-trading/force-entry', async (req, res) => {
  try {
    const symbol = (req.body.symbol || '').toUpperCase().trim();
    if (!symbol) return res.status(400).json({ error: 'symbol requerido' });

    // Guard anti-duplicado (2026-08-04). Este endpoint no revisaba si el simbolo
    // ya tenia un ciclo en curso, asi que dos llamadas seguidas colocaban DOS
    // ordenes identicas y creaban DOS registros — caso real: ANET 160P 4-sep,
    // ordenes 36442314 y 36442315 con 6 segundos de diferencia, las dos vivas al
    // mismo limite. Si las dos se llenan, la exposicion real es el doble de la
    // que se pidio. La Rueda es una posicion por simbolo por diseño.
    const yaAbierto = loadWheelTradingExecutions().find(e =>
      e.symbol === symbol && e.phase !== 'CERRADO' &&
      ['submitted', 'filled'].includes(e.status));
    if (yaAbierto && !req.body.permitirDuplicado) {
      return res.status(409).json({
        error: `${symbol} ya tiene un ciclo en curso (${yaAbierto.phase}, ${yaAbierto.status}). ` +
               `Usá permitirDuplicado:true si de verdad querés una segunda posición.`,
        existente: { id: yaAbierto.id, phase: yaAbierto.phase, status: yaAbierto.status, orderId: yaAbierto.orderId },
      });
    }

    // limit=12 (en vez del default 6) — tickers con muchos vencimientos semanales
    // (ej. IBIT) no llegan a la ventana 30-45 DTE con el default.
    const chainRes = await fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/${symbol}?limit=12`);
    const chainJson = await chainRes.json();
    const expirations = chainJson.expirations || [];
    const spotPrice = chainJson.underlyingPrice;
    if (!expirations.length || !spotPrice) return res.status(500).json({ error: `Sin cadena de opciones para ${symbol}` });

    const cfg = loadWheelTradingConfig();
    const fv = await fetchFairValue(symbol, spotPrice);
    let best = fv.valid ? wheelTrading.findAnchoredCSPStrike(expirations, spotPrice, fv.value, cfg.screener) : null;
    let metodo = best ? 'fair_value' : null;
    if (!best) { best = wheelTrading.findBestCSPStrike(expirations, cfg.screener); metodo = best ? 'delta' : null; }
    if (!best) {
      // Último respaldo — sin exigir bid/ask%/OI/ventana de delta, solo dentro de la
      // misma ventana 30-45 DTE y con prima positiva (nunca se entra a débito).
      for (const exp of expirations) {
        if (exp.dte == null || exp.dte < cfg.screener.dteMin || exp.dte > cfg.screener.dteMax) continue;
        const candidates = (exp.strikes || []).filter(s => s.put && s.strike < spotPrice && (s.put.mark || 0) > 0);
        const s = candidates.sort((a, b) => Math.abs(Math.abs(a.put.delta||0) - 0.20) - Math.abs(Math.abs(b.put.delta||0) - 0.20))[0];
        if (!s) continue;
        const premium = s.put.mark || 0;
        const cand = { expiry: exp.expiry, dte: exp.dte, strike: s.strike, delta: s.put.delta, premium, creditPerDay: +(premium/exp.dte).toFixed(4), forzado_sin_liquidez: true };
        if (!best || cand.creditPerDay > best.creditPerDay) best = cand;
      }
      metodo = best ? 'ultimo_respaldo' : null;
    }
    if (!best) return res.status(500).json({ error: `${symbol}: ningún strike con prima positiva en la ventana 30-45 DTE.` });

    const optionSymbol = tradier.buildOccSymbol(symbol, best.expiry, 'P', best.strike);

    if (!IS_PRODUCTION) {
      console.log(`[WHEEL-FORCE] (dry-run local) Colocaría sell_to_open ${optionSymbol} qty=1 en ${symbol} (método: ${metodo}).`);
      return res.json({ ok: false, reason: 'local', message: 'En local no se ejecutan órdenes reales en Tradier — este flujo solo se ejecuta desde Railway.', preview: { symbol, best, metodo } });
    }

    const quotes = await tradier.getQuotes([optionSymbol]);
    const quote = quotes[0];
    if (!quote || !quote.bid) return res.status(500).json({ error: `${symbol}: no se pudo cotizar el Put en vivo` });

    const order = await tradier.placeSingleLegOrder({
      underlyingRoot: symbol, optionSymbol, side: 'sell_to_open', quantity: 1, limitPrice: quote.bid,
    });

    let entryPrice = spotPrice;
    try {
      const daily = await fetchYahooOHLC(symbol, '1d', '5d');
      if (daily.closes.length) entryPrice = daily.closes[daily.closes.length - 1];
    } catch(e) {}

    const execution = {
      id: `wtex-${Date.now()}`,
      signalId: null,
      symbol,
      timestamp: new Date().toISOString(),
      phase: 'CSP_ACTIVA',
      entryPrice,
      costBasisTarget: +(entryPrice * 0.80).toFixed(4),
      fairValue: fv.valid ? fv.value : null,
      leg: { optionSymbol, strike: best.strike, expiry: best.expiry, side: 'sell_to_open', contracts: 1 },
      orderId: order.orderId,
      status: 'submitted',
      entryFillPrice: null,
      creditReceived: null,
      totalCreditAccumulated: null,
      rollCount: 0,
      readyForAssignment: false,
      events: [],
      filledAt: null,
      forced: true,
      notes: `Entrada forzada (demo del proceso, filtros de gate omitidos) — método: ${metodo}.`,
    };
    const executions = loadWheelTradingExecutions();
    executions.unshift(execution);
    saveWheelTradingExecutions(executions);

    console.log(`[WHEEL-FORCE] ${symbol}: orden ${order.orderId} colocada (sell_to_open ${optionSymbol} @ limit ${quote.bid}, método ${metodo}).`);
    res.json({ ok: true, execution });
  } catch(e) {
    console.error('[WHEEL-FORCE] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

async function checkWheelExecutionFillsImpl() {
  if (!isMarketHours()) return;
  try {
    const executions = loadWheelTradingExecutions();
    const pendientes = executions.filter(e => e.status === 'submitted');
    // Ciclos cerrados a mano cuyo P&L todavia no se pudo calcular: la orden de
    // cierre se manda a mercado y casi nunca esta llena en el mismo instante en
    // que el boton responde, asi que el costo real se resuelve aca, despues
    // (2026-08-05). Sin esta pasada el ciclo se quedaba con el P&L por defecto
    // de mapWheelExecution — la prima entera, como si el put hubiera expirado
    // sin valor.
    const cierresSinPnl = executions.filter(e =>
      e.phase === 'CERRADO' && e.closeOrderId && e.pnl == null);
    if (!pendientes.length && !cierresSinPnl.length) return;
    let cambios = false;

    for (const ex of cierresSinPnl) {
      try {
        const orden = await tradier.getOrder(ex.closeOrderId);
        const costo = parseFloat(orden?.avg_fill_price);
        if (orden?.status !== 'filled' || !(costo >= 0)) continue;
        const contratos = (ex.leg && ex.leg.contracts) || 1;
        const primaCobrada = ex.totalCreditAccumulated ?? ex.creditReceived ?? 0;
        ex.pnl = +(((primaCobrada - costo) * 100 * contratos).toFixed(2));
        ex.closeCost  = costo;
        ex.pnlSource  = 'cierre_manual_orden_real';
        ex.notes = (ex.notes ? ex.notes + ' | ' : '') +
          `P&L resuelto con el fill real del cierre (orden ${ex.closeOrderId}, $${costo}): prima ${primaCobrada} - costo ${costo} = $${ex.pnl}.`;
        cambios = true;
        console.log(`[WHEEL-FILL] 💵 ${ex.symbol}: cierre manual resuelto — $${ex.pnl}`);
      } catch(e) {
        console.error(`[WHEEL-FILL] ${ex.symbol}: no se pudo resolver el P&L del cierre ${ex.closeOrderId}:`, e.message);
      }
    }
    if (!pendientes.length) {
      if (cambios) saveWheelTradingExecutions(executions);
      return;
    }

    // Posiciones reales, para poder reconciliar una orden que NO lleno. Se pide
    // una sola vez por ciclo, y solo si hace falta.
    let simbolosEnCuenta = null;
    try {
      simbolosEnCuenta = new Set((await tradier.getPositions() || []).map(p => p.symbol));
    } catch(e) {
      console.error('[WHEEL-FILL] No se pudieron leer posiciones para reconciliar:', e.message);
    }

    for (const ex of pendientes) {
      try {
        // Una orden vieja puede no existir ya para Tradier y la consulta tira
        // error (caso real: JBLU, orden 35216369 de julio). Si eso cayera al
        // catch de abajo, el registro seguiria atascado justo por ser el mas
        // viejo — o sea el que mas necesita reconciliarse. Se trata como
        // "sin rastro", que la logica de abajo ya sabe resolver.
        let order = null;
        try { order = await tradier.getOrder(ex.orderId); }
        catch(e) { console.log(`[WHEEL-FILL] ${ex.symbol}: orden ${ex.orderId} no consultable (${e.message}) — se reconcilia contra las posiciones.`); }
        const fillCheck = order ? verificarFillPorPata(order, ex.leg.contracts) : { completo: false };

        // Punto ciego cerrado (2026-08-03). Antes esta funcion SOLO actuaba si
        // la orden llenaba: si se rechazaba, se cancelaba o expiraba sin llenar,
        // el registro se quedaba en 'submitted' PARA SIEMPRE — y el monitor de
        // gestion (incluida la limpieza de huerfanos) solo mira registros
        // 'filled', asi que tampoco los veia. Resultado: quedaban invisibles
        // para todo el sistema. JBLU llevaba asi desde julio, con el
        // vencimiento ya pasado; KO y BAC cayeron ahi el mismo dia, cuando la
        // reapertura de sus rolls no lleno y la orden del dia expiro al cierre.
        const ESTADOS_MUERTOS = ['rejected', 'canceled', 'expired', 'error'];
        const ordenMuerta = !order || ESTADOS_MUERTOS.includes(order.status);
        if (!fillCheck.completo && ordenMuerta && simbolosEnCuenta) {
          const tienePosicion = simbolosEnCuenta.has(ex.leg?.optionSymbol);
          if (tienePosicion) {
            // Raro pero posible: la orden figura muerta y la posicion existe
            // igual (glitch del sandbox, ver "Orden fantasma" en CLAUDE.md).
            // Se cree a la CUENTA, no a la orden.
            ex.status = 'filled';
            ex.filledAt = ex.filledAt || new Date().toISOString();
            ex.notes = `Orden ${ex.orderId} figura ${order?.status || 'inexistente'} pero la pata SI esta en la cuenta — se toma la posicion real como verdad.`;
          } else {
            const eraRoll = (ex.rollCount || 0) > 0 || (ex.events || []).length > 0;

            // Antes de declarar la posicion "flat" hay que preguntar por la pata
            // VIEJA, no solo por la nueva (2026-08-05). Un roll son dos ordenes:
            // cerrar la vieja y reabrir la nueva. `ex.leg` se sobreescribe con la
            // nueva al mandarlas, asi que si la reapertura se rechaza, mirar solo
            // `ex.leg.optionSymbol` da "no esta en la cuenta" y se concluye que el
            // ciclo quedo flat — cuando puede haber fallado TAMBIEN el cierre y la
            // pata vieja seguir perfectamente abierta. Caso real: SOFI, la cuenta
            // tenia SOFI260821P00018000 (-1) sin interrupcion mientras el sistema
            // cerraba el registro 19 veces seguidas diciendo que estaba flat.
            let legVieja = null;
            let evRollFallido = null;
            if (eraRoll && simbolosEnCuenta) {
              const evRoll = [...(ex.events || [])].reverse()
                .find(e => e.fromExpiry && e.fromStrike != null);
              if (evRoll) {
                evRollFallido = evRoll;
                // El optType no se guarda en el evento: se prueban los dos y manda
                // la cuenta. Un ciclo de la Rueda no puede tener abiertas a la vez
                // la put y la call del mismo strike/vencimiento, asi que no hay
                // ambiguedad real.
                for (const optType of ['P', 'C']) {
                  const sym = tradier.buildOccSymbol(ex.symbol, evRoll.fromExpiry, optType, evRoll.fromStrike);
                  if (simbolosEnCuenta.has(sym)) {
                    legVieja = { optionSymbol: sym, strike: evRoll.fromStrike, expiry: evRoll.fromExpiry, optType };
                    break;
                  }
                }
              }
            }

            if (legVieja) {
              // El roll no se concreto en ninguna de sus dos patas: la posicion
              // sigue siendo la de antes. Se devuelve el registro a esa pata y se
              // deja vivo para que la gestion lo vuelva a intentar, en vez de
              // cerrarlo en falso y dejar la posicion real sin registro (que es
              // lo que alimentaba la re-adopcion en bucle).
              ex.leg = { ...ex.leg, optionSymbol: legVieja.optionSymbol, strike: legVieja.strike, expiry: legVieja.expiry };
              ex.status = 'filled';
              ex.rollCount = Math.max(0, (ex.rollCount || 1) - 1);
              // El credito del roll se suma a totalCreditAccumulated al MANDAR la
              // orden, no al llenarla — si la orden no llego a llenar, ese credito
              // nunca se cobro y hay que devolverlo, o el costo base y el P&L del
              // ciclo quedan inflados por plata que no entro. Caso real: SOFI
              // acumulaba 1.43 con 1.27 realmente cobrado (0.16 de un roll que
              // fallo). El evento se deja en el historial, marcado, en vez de
              // borrarlo — el intento existio.
              if (evRollFallido && evRollFallido.netCredit) {
                ex.totalCreditAccumulated = +((ex.totalCreditAccumulated || 0) - evRollFallido.netCredit).toFixed(2);
                evRollFallido.fallido = true;
              }
              // Alimenta el freno de reintentos de checkWheelPutManagementImpl.
              ex.rollFailCount = (ex.rollFailCount || 0) + 1;
              ex.rollFailedAt  = new Date().toISOString();
              ex.notes = `El roll no se concreto: la reapertura ${ex.orderId} quedo ${order?.status || 'sin rastro'} y la pata vieja ${legVieja.optionSymbol} SIGUE en la cuenta — el cierre tampoco lleno. Registro devuelto a la pata original; la posicion nunca estuvo flat.`;
              console.log(`[WHEEL-FILL] ↩️  ${ex.symbol}: roll revertido, sigue en ${legVieja.optionSymbol}`);
              cambios = true;
              continue;
            }

            // Ni orden viva ni posicion (ni la nueva ni la vieja): no hay nada
            // que gestionar.
            ex.phase  = 'CERRADO';
            ex.status = 'closed';
            ex.closedAt = new Date().toISOString();
            ex.closeReason = eraRoll ? 'ROLL_REAPERTURA_NO_LLENO' : 'ENTRADA_NO_LLENO';
            ex.notes = eraRoll
              ? `La reapertura del roll (orden ${ex.orderId}) quedo ${order?.status || 'sin rastro'} y la pata ${ex.leg?.optionSymbol} no esta en la cuenta: la posicion quedo flat. Ciclo cerrado, se deja de evaluar.`
              : `La orden de entrada ${ex.orderId} quedo ${order?.status || 'sin rastro'} y nunca hubo posicion. Registro cerrado.`;
            console.log(`[WHEEL-FILL] 🧹 ${ex.symbol}: ${ex.closeReason} — ${ex.leg?.optionSymbol}`);
          }
          cambios = true;
          continue;
        }

        if (fillCheck.completo) {
          ex.status = 'filled';
          // Un fill real limpia el freno de reintentos: los 3 fallos son
          // CONSECUTIVOS, un roll exitoso en el medio reinicia la cuenta.
          ex.rollFailCount = 0;
          ex.rollFailedAt = null;
          ex.rollFailNotified = false;
          ex.entryFillPrice = order.avg_fill_price || null;
          ex.creditReceived = ex.entryFillPrice != null ? Math.abs(parseFloat(ex.entryFillPrice)) : null;
          // Bug real encontrado en la Fase 4: esto sobreescribía totalCreditAccumulated en
          // CADA fill confirmado (rolls de Put/Call, venta de la Call inicial), borrando el
          // acumulado que checkWheelPutManagementImpl/checkWheelCallManagementImpl ya habían
          // incrementado al decidir el roll. Solo debe inicializarse la primera vez (entrada
          // del CSP inicial, cuando todavia es null) — los rolls se encargan de incrementarlo
          // ellos mismos antes de volver a poner status='submitted'.
          if (ex.totalCreditAccumulated == null) ex.totalCreditAccumulated = ex.creditReceived;
          ex.filledAt = new Date().toISOString();
          cambios = true;
          console.log(`[WHEEL-FILL] ${ex.symbol}: orden ${ex.orderId} llenada — crédito recibido: $${ex.creditReceived}`);
        }
        // Parcial no aplica a una pata suelta de 1 contrato (todo o nada) — sin
        // rama de emergencia como en los multileg de SPX.
      } catch(e) {
        console.error(`[WHEEL-FILL] Error verificando orden ${ex.orderId}:`, e.message);
      }
    }
    if (cambios) saveWheelTradingExecutions(executions);
  } catch(e) {
    console.error('[WHEEL-FILL] Error en checkWheelExecutionFillsImpl:', e.message);
  }
}
function checkWheelExecutionFills() { return withWheelExecutionsLock(checkWheelExecutionFillsImpl); }
cicloDeTrading(checkWheelExecutionFills, 30 * 1000);

// ══════════════════════════════════════════════════════════════
// ── Rueda Automatizada — Fase 3: gestión activa del Put ───────
// ══════════════════════════════════════════════════════════════
// Roll (caminando el strike hacia el Fair Value) o dejar asignar — ver memoria
// del proyecto (wheel_automation_project.md, puntos 5c-5f) para el diseño
// completo ya acordado con el usuario. NO vende Covered Call ni reinicia el
// ciclo — eso es la Fase 4, deliberadamente fuera de esta.
const WHEEL_ROLL_MIN_DELTA   = 0.35; // trigger de defensa por delta (hasta 0.50 = ATM)
// Norma explicita del usuario (2026-08-03), al mismo nivel que la del 60% de
// ganancia: "si el valor extrinseco tiene un valor menor al 5% de la prima,
// [debe rolarse] para evitar que me asignen sin mi consentimiento". Sin
// extrinseco no queda nada que compense el riesgo de ejercicio temprano.
const WHEEL_ROLL_EXTR_PCT    = 5;    // mismo % relativo que la alerta pasiva existente
const WHEEL_ROLL_DTE_MAX     = 21;   // regla 50/21
// Norma explicita del usuario (2026-08-03): "si tengo abierto un put o una call
// y estan valorizados por arriba del 60%, deben ser rolleados". Aplica IGUAL a
// las dos patas — esta constante la comparten checkWheelPutManagementImpl y
// checkWheelCallManagementImpl. Historial: arranco en 0.50, subio a 0.70 mas
// temprano el mismo dia, y quedo en 0.60 con esta norma. Racional: a ese nivel
// ya casi no queda prima por capturar pero el riesgo de cola sigue vivo entero,
// asi que conviene cerrar y reabrir en un plazo nuevo.
const WHEEL_ROLL_PROFIT_MIN  = 0.60; // 60% del crédito capturado
// Ventana de vencimientos para el roll POR GANANCIA (1 a 3 semanas). Distinta
// del roll defensivo, que sigue comparando TODOS los vencimientos disponibles
// (ver findBestRollDate): ahi la prioridad es salvar la posicion, no la
// eficiencia del credito/dia.
const WHEEL_PROFIT_ROLL_DTE_MIN = 5;
const WHEEL_PROFIT_ROLL_DTE_MAX = 23;
const WHEEL_EMA_FAR_PCT      = 4;    // "lejos de las EMAs" para el caso defensivo

async function checkWheelPutManagementImpl() {
  if (!isMarketHours()) return;
  try {
    const executions = loadWheelTradingExecutions();
    // readyForAssignment YA NO excluye del monitor (2026-08-03, a pedido del
    // usuario). Ese flag significa "dejar de DEFENDER" (costo base ya llegó al
    // fair value), no "dejar de cosechar": KO llegó a 90% de ganancia con el
    // put profundamente OTM — se iba a expirar sin valor, y el monitor ni lo
    // miraba. Ahora entran al loop, pero abajo solo se les permite actuar por
    // el trigger de ganancia, nunca por los defensivos.
    const abiertas = executions.filter(e => e.phase === 'CSP_ACTIVA' && e.status === 'filled');
    let cambios = false;
    // OJO: el corte por lista vacia va DESPUES de la adopcion automatica de
    // abajo, no aca — si no, una cuenta con posiciones reales pero sin ningun
    // registro local nunca llegaria a adoptarlas.

    // Posiciones REALES en la cuenta — para detectar registros huerfanos.
    // Bug real 2026-08-03: el registro de PDD quedo en CSP_ACTIVA con la nota
    // "Roll abortado", pero esa put ya no existia en Tradier. El monitor
    // intentaba cerrarla 3 veces cada 5 min, TODO el dia: 122 de las 130
    // ordenes de la jornada fueron ese rechazo ("Buy To Cover order cannot be
    // placed unless closing a short position"). Ahora se detecta antes de
    // intentar nada y el registro se cierra solo.
    let simbolosEnCuenta = null;
    try {
      const posiciones = await tradier.getPositions();
      simbolosEnCuenta = new Set((posiciones || []).map(p => p.symbol));

      // Huerfano en la direccion inversa: la posicion existe en la cuenta pero
      // no tiene registro local, asi que ningun monitor la ve. Se adopta sola
      // (decision del usuario, 2026-08-03: "automatico") y entra a gestionarse
      // en este mismo ciclo, no en el siguiente. Caso real que lo motivo: BAC
      // (put 55, 21-ago) al 90% de ganancia, invisible para el sistema.
      for (const { p, parsed } of detectarPutsHuerfanas(posiciones, executions)) {
        const nuevo = construirRegistroAdoptado(p, parsed);
        executions.push(nuevo);
        abiertas.push(nuevo);
        cambios = true;
        console.log(`[WHEEL-MGMT] ➕ ${nuevo.symbol}: posicion sin registro local, adoptada automaticamente (${p.symbol}, credito $${nuevo.creditReceived}).`);
      }
    } catch(e) {
      console.error('[WHEEL-MGMT] No se pudieron leer posiciones para detectar/adoptar huerfanos:', e.message);
    }

    if (!abiertas.length) return;

    for (const ex of abiertas) {
      try {
        // Huerfano: el registro dice CSP_ACTIVA pero la pata no esta en la
        // cuenta. Solo se actua si la lectura de posiciones fue exitosa (un
        // error de red no debe cerrar registros validos).
        if (simbolosEnCuenta && !simbolosEnCuenta.has(ex.leg?.optionSymbol)) {
          ex.phase  = 'CERRADO';
          ex.status = 'closed';
          ex.closedAt = new Date().toISOString();
          ex.closeReason = 'HUERFANO_SIN_POSICION';
          ex.notes = `Cerrado automaticamente ${todayStrET()}: la pata ${ex.leg?.optionSymbol} no existe en la cuenta de Tradier (cerrada/vencida fuera de nuestros monitores). Se deja de reintentar. P&L no verificable desde aca — revisar a mano si hace falta.`;
          cambios = true;
          console.log(`[WHEEL-MGMT] 🧹 ${ex.symbol}: registro huerfano cerrado (${ex.leg?.optionSymbol} no esta en la cuenta).`);
          continue;
        }
        // 1. Datos en vivo: spot, cotización del leg, cadena (delta actual), barras diarias.
        // SIN filtro de expiry — a diferencia de la entrada, el roll compara TODOS los
        // vencimientos disponibles (decisión del usuario, ver findBestRollDate); filtrar
        // acá dejaría un solo vencimiento y el roll terminaría comparándose contra sí mismo.
        const [daily, quotes, chainRes] = await Promise.all([
          fetchYahooOHLC(ex.symbol, '1d', '3mo'),
          tradier.getQuotes([ex.leg.optionSymbol]),
          fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/${ex.symbol}`),
        ]);
        const chainJson = await chainRes.json();
        const expirations = chainJson.expirations || [];
        const spot = chainJson.underlyingPrice || daily.closes[daily.closes.length - 1];
        const quote = quotes[0];
        if (!spot || !quote) { console.error(`[WHEEL-MGMT] ${ex.symbol}: sin spot/cotización, salteando`); continue; }

        const currentExp = expirations.find(e => e.expiry === ex.leg.expiry) || expirations[0];
        const currentStrikeData = (currentExp?.strikes || []).find(s => s.strike === ex.leg.strike);
        const liveDelta = Math.abs(currentStrikeData?.put?.delta ?? 0);
        const dte = currentExp?.dte ?? null;

        // 2. Extrínseco (misma fórmula que checkExtrinsicAndNotify)
        const intrinsic = Math.max(0, ex.leg.strike - spot);
        const extrinsic = Math.max(0, (quote.mark || 0) - intrinsic);
        const extrPct = ex.creditReceived > 0 ? (extrinsic / ex.creditReceived * 100) : 100;

        // 3. Ganancia actual sobre el crédito recibido
        const pnlPct = ex.creditReceived > 0 ? (1 - quote.mark / ex.creditReceived) : 0;

        // 4. Triggers
        const triggerExtr   = extrPct <= WHEEL_ROLL_EXTR_PCT;
        const triggerDelta  = liveDelta >= WHEEL_ROLL_MIN_DELTA;
        const triggerDte    = dte != null && dte <= WHEEL_ROLL_DTE_MAX;
        const triggerProfit = pnlPct >= WHEEL_ROLL_PROFIT_MIN;
        if (!triggerExtr && !triggerDelta && !triggerDte && !triggerProfit) continue;

        // Las dos NORMAS del usuario (ver WHEEL_ROLL_PROFIT_MIN y
        // WHEEL_ROLL_EXTR_PCT): 60%+ capturado, o extrinseco por debajo del 5%
        // de la prima. Cualquiera de las dos obliga a rolar y tiene prioridad
        // sobre los cortes que llevan a la asignacion — la del extrinseco
        // existe justamente para "evitar que me asignen sin mi consentimiento",
        // asi que seria contradictorio dejar que readyForAssignment la anule.
        const rollObligatorio = triggerProfit || triggerExtr;

        // readyForAssignment = "dejar de defender", no "dejar de cosechar":
        // estas posiciones entran al monitor pero solo pueden actuar por una de
        // las dos normas. Si el unico trigger es defensivo (delta/DTE), se
        // respeta la decision previa de permitir la asignacion.
        if (ex.readyForAssignment && !rollObligatorio) continue;

        // 5. Costo base real tras primas acumuladas
        const costoBaseReal = ex.leg.strike - (ex.totalCreditAccumulated || ex.creditReceived || 0);

        // 5a. ¿Ya llegó al Fair Value? → dejar de defender, no rolar más
        // (nunca para posiciones neverAssign=true — esas son especulación pura sobre la
        // prima, no se permite la asignación aunque el costo base ya sea atractivo)
        // Las dos normas tienen prioridad sobre este corte (2026-08-03): con
        // 60%+ capturado lo correcto es cosechar y reabrir, no quedarse
        // esperando una asignacion que probablemente ni llegue; y con el
        // extrinseco agotado el objetivo declarado es NO ser asignado. Caso
        // real: KO al 91% con el put a $79 y la accion en $86.98 —
        // profundamente OTM, se iba a expirar sin valor, y este `continue`
        // hacia que el monitor nunca lo mirara.
        if (!rollObligatorio && !ex.neverAssign && ex.fairValue != null && costoBaseReal <= ex.fairValue) {
          ex.readyForAssignment = true;
          ex.notes = `Costo base real ($${costoBaseReal.toFixed(2)}) alcanzó el Fair Value ($${ex.fairValue}) — se deja de defender, se permite la asignación.`;
          cambios = true;
          console.log(`[WHEEL-MGMT] ${ex.symbol}: ${ex.notes}`);
          continue;
        }

        // 5b. Caso defensivo — Fractal roto y precio lejos de las EMAs → mismo strike, sin piso de prima
        const fractales = wheelTrading.calcFractals(daily.highs, daily.lows);
        const ema20 = wheelTrading.calcEMA(daily.closes, 20);
        const lejosDeEMA = ema20 ? Math.abs(spot - ema20) / ema20 * 100 > WHEEL_EMA_FAR_PCT : false;
        const soporteRoto = fractales.low != null && spot < fractales.low;
        const esDefensivo = soporteRoto && lejosDeEMA;

        let targetStrike = ex.leg.strike;
        let rollDate = null;
        // Un roll SIEMPRE lleva la posicion hacia ADELANTE en el tiempo. El
        // filtro existia solo dentro de la rama `porNorma` (agregado 2026-08-03
        // por el BAC que rolo del 21-ago al 14-ago); las ramas defensiva y de
        // respaldo seguian mirando TODOS los vencimientos y podian elegir uno
        // mas cercano, que es exactamente lo que volvio a pasar el 2026-08-07
        // con SOFI (260821 -> 260814). Se filtra una sola vez, para las tres.
        const expsAdelante = expirations.filter(e => e.expiry > ex.leg.expiry);
        // Roll POR GANANCIA (>=70%): cerrar y reabrir, eligiendo entre 1 y 3
        // semanas el vencimiento de mejor beneficio (credito/dia), a pedido
        // explicito del usuario. Tiene prioridad sobre la caminata de strike:
        // acá la posición ya ganó, no hay nada que defender ni que "caminar" —
        // lo que se busca es reciclar la prima en el plazo mas eficiente.
        // Si en esa ventana no hay ningun vencimiento con prima, se cae a la
        // logica de siempre (todos los vencimientos) en vez de no rolar.
        const porNorma = rollObligatorio && !esDefensivo && !triggerDelta;
        if (porNorma) {
          // La ventana es 1-3 semanas PERO nunca hacia atras: un roll lleva la
          // posicion hacia ADELANTE en el tiempo. Bug real 2026-08-03: BAC rolo
          // del 21-ago al 14-ago porque el vencimiento mas corto daba mejor
          // credito/dia — matematicamente cierto, conceptualmente al reves.
          const ventana = expsAdelante.filter(e => e.dte != null
            && e.dte >= WHEEL_PROFIT_ROLL_DTE_MIN && e.dte <= WHEEL_PROFIT_ROLL_DTE_MAX);
          rollDate = wheelTrading.findBestRollDate(ventana, ex.leg.strike);
          const motivo = triggerProfit ? `${(pnlPct*100).toFixed(0)}% capturado` : `extrinseco ${extrPct.toFixed(1)}% de la prima`;
          if (rollDate) console.log(`[WHEEL-MGMT] ${ex.symbol}: roll por norma (${motivo}) — mejor vencimiento entre 1-3 semanas: ${rollDate.expiry} (${rollDate.dte} DTE, $${rollDate.premium}, ${rollDate.creditPerDay}/dia).`);
          // Si en 1-3 semanas no hay nada rolable, NO se abandona: cae a la
          // logica de siempre (todos los vencimientos), que es la que tiene mas
          // chance de encontrar credito neto en una posicion ya ITM.
        }
        if (rollDate) {
          // Ya resuelto por el roll de ganancia — no se evalua defensa ni caminata.
        } else if (esDefensivo) {
          rollDate = wheelTrading.findBestRollDate(expsAdelante, ex.leg.strike);
        } else {
          // 5c. Caminata — ¿un strike más bajo (hacia el fair value) sigue superando el piso de 2%?
          const cfg = loadWheelTradingConfig();
          const minMonthlyPct = cfg.screener?.riskPctPorActivo ?? 2;
          if (ex.fairValue != null) {
            const candidatosMenores = (currentExp?.strikes || [])
              .filter(s => s.strike < ex.leg.strike && s.strike >= ex.fairValue)
              .sort((a, b) => b.strike - a.strike);
            for (const cand of candidatosMenores) {
              const rd = wheelTrading.findBestRollDate(expsAdelante, cand.strike);
              if (rd && rd.premium >= wheelTrading.minPremiumFor(cand.strike, rd.dte, minMonthlyPct) / 100) {
                targetStrike = cand.strike;
                rollDate = rd;
                break;
              }
            }
          }
          if (!rollDate) rollDate = wheelTrading.findBestRollDate(expsAdelante, ex.leg.strike);
        }

        // El piso de un roll es el CREDITO NETO (prima de la pata nueva menos lo
        // que cuesta recomprar la vieja), no la prima de la pata nueva sola. Este
        // gate miraba `rollDate.premium`, asi que un roll a DEBITO lo pasaba
        // igual: mas abajo `netCreditMin` lo aplanaba con Math.max(0, ...) y la
        // orden salia pidiendo credito 0. La orden hace lo correcto y no llena
        // (nunca se paga por rolar), pero `ex.leg` YA quedo sobreescrito con la
        // pata nueva — y un registro apuntando a un contrato inexistente es
        // justo lo que vuelve huerfana a la posicion real y dispara la
        // re-adopcion. Caso real 2026-08-07: SOFI, orden 36637660, netCredit 0.
        const costoCerrarAhora = quote.mark || 0;
        const creditoNetoRoll  = rollDate ? +(rollDate.premium - costoCerrarAhora).toFixed(2) : 0;
        if (!rollDate || creditoNetoRoll <= 0) {
          // neverAssign=true: esta posición es especulación sobre la prima, nunca debe
          // llegar a asignación — si no hay roll por crédito neto disponible, se cierra
          // el put a mercado (aceptando el débito si hace falta) en vez de dejarla
          // esperando "atención manual" con riesgo real de asignación al vencer.
          if (ex.neverAssign) {
            if (!IS_PRODUCTION) {
              ex.notes = '[DRY-RUN] neverAssign=true y sin roll por crédito neto — cerraría el put a mercado para garantizar que no se asigne.';
              cambios = true;
              console.log(`[WHEEL-MGMT] (dry-run local) ${ex.symbol}: ${ex.notes}`);
              continue;
            }
            try {
              const closeOrder = await tradier.closeSingleLeg({
                underlyingRoot: ex.symbol, optionSymbol: ex.leg.optionSymbol, side: 'buy_to_close', quantity: ex.leg.contracts,
              });
              ex.phase = 'CERRADO';
              ex.status = 'closed';
              ex.closeReason = 'FORZADO_SIN_ASIGNACION';
              ex.notes = `Cerrado a mercado (orden ${closeOrder.orderId}) — neverAssign=true, sin roll disponible por crédito neto; se prioriza evitar la asignación sobre el costo del cierre.`;
              cambios = true;
              console.log(`[WHEEL-MGMT] ${ex.symbol}: ${ex.notes}`);
              try {
                await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
                  method: 'POST',
                  headers: { 'Title': `⚠️ ${ex.symbol}: cerrado a mercado (evitar asignación)`, 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
                  body: `${ex.symbol}: sin roll por crédito neto, cerrado a mercado para garantizar que NO se asigne (neverAssign=true).`,
                });
              } catch(e) {}
            } catch(e) {
              console.error(`[WHEEL-MGMT] ${ex.symbol}: error forzando cierre (neverAssign):`, e.message);
            }
            continue;
          }
          ex.notes = 'Ningún strike/fecha ofrece crédito neto para rolar — requiere atención manual.';
          cambios = true;
          console.error(`[WHEEL-MGMT] ${ex.symbol}: ${ex.notes}`);
          try {
            await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
              method: 'POST',
              headers: { 'Title': '⚠️ Rueda Automatizada — atención manual', 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
              body: `${ex.symbol}: no se encontró roll por crédito neto para el Put ${ex.leg.strike} ${ex.leg.expiry}. Revisar manualmente.`,
            });
          } catch(e) {}
          continue;
        }

        // 6. Ejecutar el roll — SOLO en producción (mismo gate que el resto del sistema).
        // En local no se toca la ejecución real, pero se deja una nota informativa (no
        // confundir con una acción tomada) — sin esto no había forma de verificar la
        // decisión sin ver la consola del proceso.
        if (!IS_PRODUCTION) {
          ex.notes = `[DRY-RUN] Rolaría ${ex.leg.strike}→${targetStrike} ${ex.leg.expiry}→${rollDate.expiry} (crédito/día $${rollDate.creditPerDay}, ${esDefensivo ? 'defensivo' : 'caminata/mismo strike'}).`;
          cambios = true;
          console.log(`[WHEEL-MGMT] (dry-run local) ${ex.symbol}: ${ex.notes}`);
          continue;
        }

        // Freno de reintentos (2026-08-05). El roll atomico protege la posicion
        // cuando se rechaza, pero nada impedia volver a intentarlo en el ciclo
        // siguiente — y el siguiente. Con la gestion corriendo cada 5 min, una
        // reapertura que se rechaza sistematicamente se convierte en una orden
        // real cada 5 minutos por tiempo indefinido (SOFI: 19 ordenes en 1h40).
        // Se espera 30 min entre intentos y se abandona tras 3 fallos seguidos,
        // avisando una sola vez — un roll que fallo 3 veces no se arregla
        // reintentando, necesita que alguien mire.
        const fallos = ex.rollFailCount || 0;
        if (fallos >= 3) {
          if (!ex.rollFailNotified) {
            ex.rollFailNotified = true;
            cambios = true;
            console.error(`[WHEEL-MGMT] ${ex.symbol}: ${fallos} rolls fallidos seguidos — se deja de reintentar.`);
            try {
              await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
                method: 'POST',
                headers: { 'Title': `⚠️ ${ex.symbol}: roll fallido ${fallos} veces`, 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
                body: `${ex.symbol} ${ex.leg?.optionSymbol}: la reapertura del roll se rechazo ${fallos} veces seguidas. Se dejo de reintentar — requiere atencion manual. La posicion vieja sigue abierta e intacta.`,
              });
            } catch(e) {}
          }
          continue;
        }
        if (ex.rollFailedAt && (Date.now() - new Date(ex.rollFailedAt).getTime()) < 30 * 60 * 1000) {
          continue; // en enfriamiento tras un roll fallido
        }

        const newOptionSymbol = tradier.buildOccSymbol(ex.symbol, rollDate.expiry, 'P', targetStrike);

        // Roll ATOMICO en UNA sola orden multileg (2026-08-03) — antes eran dos
        // ordenes separadas: cerrar y despues abrir. Cuando la segunda fallaba o
        // no llenaba, la posicion quedaba FLAT y sin proteccion. Le paso a 7
        // posiciones (RIO, NBIS, HOOD, RKLB, BE, IBIT, ANET): era el modo de
        // falla dominante del pipeline, no un caso raro. Con multileg, o llenan
        // las dos patas o no llena ninguna y la posicion vieja sigue intacta.
        // El credito neto ya se calculo y valido (> 0) en el gate de arriba: el
        // Math.max(0, ...) que habia aca enmascaraba los rolls a debito en vez
        // de impedirlos, que es lo que dejaba el registro huerfano.
        const netCreditMin = creditoNetoRoll;
        let rollOrder;
        try {
          rollOrder = await tradier.placeRollOrder({
            underlyingRoot: ex.symbol,
            oldOptionSymbol: ex.leg.optionSymbol,
            newOptionSymbol,
            quantity: ex.leg.contracts,
            optType: 'P',
            netCreditMin,
          });
        } catch (rollError) {
          // Nada se ejecuto: la posicion vieja sigue viva y protegida. Se anota y
          // se reintenta en el proximo ciclo, sin marcar el registro como roto.
          ex.notes = `Roll no enviado (${rollError.message}) — la posición vieja sigue intacta, se reintenta en el próximo ciclo.`;
          cambios = true;
          console.error(`[WHEEL-MGMT] ${ex.symbol}: ${ex.notes}`);
          continue;
        }

        // El credito neto real se confirma cuando la orden llene
        // (checkWheelExecutionFills); aca se registra el minimo exigido, que es
        // el piso garantizado por el tipo de orden 'credit'.
        const netCredit = netCreditMin;
        ex.events.push({
          date: new Date().toISOString(), type: esDefensivo ? 'ROLL_DEFENSIVO' : 'ROLL',
          fromStrike: ex.leg.strike, fromExpiry: ex.leg.expiry,
          toStrike: targetStrike, toExpiry: rollDate.expiry, netCredit: +netCredit.toFixed(2),
          orderId: rollOrder.orderId, atomico: true,
        });
        ex.leg = { optionSymbol: newOptionSymbol, strike: targetStrike, expiry: rollDate.expiry, side: 'sell_to_open', contracts: ex.leg.contracts };
        ex.orderId = rollOrder.orderId;
        ex.status = 'submitted'; // checkWheelExecutionFills confirma el fill de la pata nueva
        ex.rollCount = (ex.rollCount || 0) + 1;
        ex.totalCreditAccumulated = (ex.totalCreditAccumulated || 0) + netCredit;
        cambios = true;
        console.log(`[WHEEL-MGMT] ${ex.symbol}: roll #${ex.rollCount} ejecutado ${targetStrike}@${rollDate.expiry} (crédito neto $${netCredit.toFixed(2)}).`);
      } catch(e) {
        console.error(`[WHEEL-MGMT] Error gestionando ${ex.symbol}:`, e.message);
      }
    }
    if (cambios) saveWheelTradingExecutions(executions);
  } catch(e) {
    console.error('[WHEEL-MGMT] Error en checkWheelPutManagementImpl:', e.message);
  }
}
function checkWheelPutManagement() { return withWheelExecutionsLock(checkWheelPutManagementImpl); }
cicloDeTrading(checkWheelPutManagement, 5 * 60 * 1000);

// Chequeo pasivo de vencimiento/asignación/reinicio — Fase 4: además de transicionar
// CSP_ACTIVA→ASIGNADO/CERRADO, ahora también resuelve CC_ACTIVA→CERRADO/ASIGNADO (el
// reinicio del ciclo ES esta transición) y dispara la venta de la Covered Call inicial
// en cuanto detecta ASIGNADO sin una Call activa — todo sin ningún checkpoint manual
// nuevo (el único checkpoint sigue siendo la aprobación inicial de la Fase 2).
async function checkWheelExpiryImpl() {
  try {
    const executions = loadWheelTradingExecutions();
    let cambios = false;
    const positions = await tradier.getPositions();

    // A. CSP_ACTIVA vencido → ASIGNADO (acciones reales) o CERRADO (expiró OTM)
    const csps = executions.filter(e => e.phase === 'CSP_ACTIVA' && e.status === 'filled' && new Date(e.leg.expiry) <= new Date());
    for (const ex of csps) {
      const opcionAbierta = positions.some(p => p.symbol === ex.leg.optionSymbol);
      if (opcionAbierta) continue;
      const acciones = positions.find(p => p.symbol === ex.symbol && parseFloat(p.quantity || 0) > 0);
      if (acciones) {
        ex.phase = 'ASIGNADO';
        // Costo REAL de las acciones (2026-08-03): cost_basis de Tradier viene en
        // dolares totales y ya incluye los fees de asignacion, igual que el
        // net-value de Tastytrade. Antes la Rueda usaba el strike pelado como
        // avgCost y los fees se perdian -- el mismo hueco que en GAP costaba $5.
        // Se guardan los dos: el desembolso real y el strike nominal, para poder
        // mostrar la diferencia como `fees` en el timeline.
        ex.stockCostBasis = Math.abs(parseFloat(acciones.cost_basis ?? 0)) || null;
        ex.shares         = Math.abs(parseFloat(acciones.quantity || 0)) || null;
        ex.assignedStrike = ex.leg?.strike ?? null;
        ex.assignedAt     = todayStrET();
        ex.notes = `Asignado el ${ex.assignedAt} — ${acciones.quantity} acciones.`;
        console.log(`[WHEEL-EXPIRY] ${ex.symbol}: ${ex.notes}${ex.stockCostBasis ? ` (costo real $${ex.stockCostBasis})` : ''}`);
      } else {
        ex.phase = 'CERRADO';
        ex.status = 'closed';
        ex.notes = 'Expiró sin valor (OTM) — ciclo cerrado sin asignación.';
        console.log(`[WHEEL-EXPIRY] ${ex.symbol}: ${ex.notes}`);
      }
      cambios = true;
    }

    // B. CC_ACTIVA vencida → CERRADO (ejercida, acciones ya no están = ciclo completo con
    // ganancia) o ASIGNADO de nuevo (expiró sin valor, acciones siguen — vender otra Call).
    // Este ES el reinicio del ciclo: no hace falta codigo aparte, la transicion a ASIGNADO
    // dispara la rama C mas abajo en el proximo paso de este mismo loop.
    const ccs = executions.filter(e => e.phase === 'CC_ACTIVA' && e.status === 'filled' && new Date(e.leg.expiry) <= new Date());
    for (const ex of ccs) {
      const opcionAbierta = positions.some(p => p.symbol === ex.leg.optionSymbol);
      if (opcionAbierta) continue;
      const acciones = positions.find(p => p.symbol === ex.symbol && parseFloat(p.quantity || 0) > 0);
      if (!acciones) {
        ex.phase = 'CERRADO';
        ex.status = 'closed';
        ex.notes = `Call ejercida el ${todayStrET()} — ciclo completo, acciones entregadas.`;
        console.log(`[WHEEL-EXPIRY] ${ex.symbol}: ${ex.notes}`);
      } else {
        ex.phase = 'ASIGNADO';
        ex.notes = 'Call expiró sin valor (OTM) — se conservan las acciones, se vende otra Call.';
        console.log(`[WHEEL-EXPIRY] ${ex.symbol}: ${ex.notes}`);
      }
      cambios = true;
    }

    // C. ASIGNADO sin Call activa todavia → vender la Covered Call inicial (o la siguiente,
    // tras un ciclo de la rama B) — condicional a la Fase Weinstein (playbook Alejandro).
    const asignados = executions.filter(e => e.phase === 'ASIGNADO');
    for (const ex of asignados) {
      try {
        const costBasis = ex.leg.strike - (ex.totalCreditAccumulated || ex.creditReceived || 0);
        const [daily, chainRes] = await Promise.all([
          fetchYahooOHLC(ex.symbol, '1d', '3mo'),
          fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/${ex.symbol}`),
        ]);
        const chainJson = await chainRes.json();
        const expirations = chainJson.expirations || [];
        if (!expirations.length) { console.error(`[WHEEL-CC] ${ex.symbol}: sin cadena, se reintenta despues.`); continue; }

        // Fase Weinstein diaria (decisión primaria, más rápida de reaccionar que exigir
        // confluencia semanal también — a diferencia del gate de entrada de la Fase 1).
        const weinsteinD = wheelTrading.calcWeinstein(daily.closes);
        const cfg = loadWheelTradingConfig();
        const best = wheelTrading.findCoveredCallStrike(expirations, chainJson.underlyingPrice, costBasis, weinsteinD.fase, cfg.screener);

        if (!best) {
          ex.notes = `Sin strike de Call válido por encima del costo base ($${costBasis.toFixed(2)}) — requiere atención manual.`;
          console.error(`[WHEEL-CC] ${ex.symbol}: ${ex.notes}`);
          try {
            await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
              method: 'POST',
              headers: { 'Title': '⚠️ Rueda Automatizada — Covered Call', 'Priority': 'high', 'Tags': 'warning', 'Content-Type': 'text/plain' },
              body: `${ex.symbol}: no se encontró ningún strike de Call por encima del costo base ($${costBasis.toFixed(2)}). Revisar manualmente.`,
            });
          } catch(e) {}
          cambios = true;
          continue;
        }

        const optionSymbol = tradier.buildOccSymbol(ex.symbol, best.expiry, 'C', best.strike);
        if (!IS_PRODUCTION) {
          ex.notes = `[DRY-RUN] Vendería Call ${best.strike}@${best.expiry} (delta ${best.delta}, Fase ${weinsteinD.fase}, costo base $${costBasis.toFixed(2)}).`;
          console.log(`[WHEEL-CC] (dry-run local) ${ex.symbol}: ${ex.notes}`);
          cambios = true;
          continue;
        }

        const quotes = await tradier.getQuotes([optionSymbol]);
        const quote = quotes[0];
        if (!quote || !quote.bid) { console.error(`[WHEEL-CC] ${ex.symbol}: no se pudo cotizar la Call en vivo.`); continue; }

        const order = await tradier.placeSingleLegOrder({
          underlyingRoot: ex.symbol, optionSymbol, side: 'sell_to_open', quantity: ex.leg.contracts, limitPrice: quote.bid,
        });
        // `credit` (2026-08-03): la prima de esta venta inicial de Call solo vivia
        // en ex.totalCreditAccumulated — el evento iba sin monto, asi que la Rueda
        // de la bitacora la reconstruia con amount:0 y no la sumaba a totalPremium.
        // Se guarda aca, en las mismas unidades que netCredit de los rolls (precio
        // por accion), para que wheel_tradier_adapter la pueda contar.
        ex.events.push({ date: new Date().toISOString(), type: 'STO_CALL', strike: best.strike, expiry: best.expiry, fase: weinsteinD.fase, credit: quote.bid });
        ex.leg = { optionSymbol, strike: best.strike, expiry: best.expiry, side: 'sell_to_open', contracts: ex.leg.contracts };
        ex.orderId = order.orderId;
        ex.status = 'submitted';
        ex.phase = 'CC_ACTIVA';
        ex.entryFillPrice = null;
        ex.creditReceived = null;
        // Suma la prima (estimada al bid, mismo criterio que ya usan los rolls) al
        // acumulado — checkWheelExecutionFillsImpl ya no lo hace por defecto (fix de la
        // Fase 4: antes sobreescribía el acumulado en cada fill en vez de solo inicializar
        // la primera vez), así que cada venta/roll debe sumarse a sí misma explícitamente.
        ex.totalCreditAccumulated = (ex.totalCreditAccumulated || 0) + quote.bid;
        console.log(`[WHEEL-CC] ${ex.symbol}: Call vendida ${best.strike}@${best.expiry} (orden ${order.orderId}).`);
        cambios = true;
      } catch(e) {
        console.error(`[WHEEL-CC] Error vendiendo Call para ${ex.symbol}:`, e.message);
      }
    }

    if (cambios) saveWheelTradingExecutions(executions);
  } catch(e) {
    console.error('[WHEEL-EXPIRY] Error en checkWheelExpiryImpl:', e.message);
  }
}
function checkWheelExpiry() { return withWheelExecutionsLock(checkWheelExpiryImpl); }
cicloDeTrading(checkWheelExpiry, 30 * 60 * 1000); // cada 30 min — solo importa el dia del vencimiento

// ── Dividendos de las acciones en mano (2026-08-03) ─────────────────────
// Un dividendo cobrado mientras se tienen las acciones entre el CSP y la Covered
// Call BAJA el costo base, exactamente igual que en la bitacora de Tasty. Hasta
// ahora la Rueda de Tradier no los miraba: no habia de donde sacarlos (gainloss
// solo trae cierres de posicion) y el costo base los ignoraba por completo.
//
// Normalizacion tolerante — el shape NO esta verificado contra un caso real (la
// cuenta sandbox devuelve el historial vacio, ver getAccountHistory en
// src/tradier.js). Se aceptan varias formas posibles del payload en vez de
// asumir una: `amount` puede venir en la raiz o dentro de `dividend`, y el
// simbolo en `symbol` o embebido en la descripcion. Mismo criterio que se uso
// para los dividendos de Tastytrade, que resultaron traer DOS asientos por pago
// (bruto y retencion de impuesto) -- por eso se guarda el neto por fecha, no
// evento suelto.
function parseDividendEvent(ev) {
  if (!ev || String(ev.type || '').toLowerCase() !== 'dividend') return null;
  const det   = ev.dividend || {};
  const monto = parseFloat(ev.amount ?? det.amount ?? 0);
  if (!Number.isFinite(monto) || monto === 0) return null;
  const fecha = String(ev.date || det.date || '').slice(0, 10);
  if (!fecha) return null;
  const desc  = String(det.description || ev.description || '');
  const sym   = (ev.symbol || det.symbol || '').toUpperCase() || null;
  return { fecha, monto, desc, sym };
}

// Devuelve true si el evento corresponde al subyacente dado. Con `symbol` es
// directo; si no viene, se cae a buscar el ticker como palabra suelta en la
// descripcion (evita que "BE" matchee dentro de "BERKSHIRE").
function dividendoEsDe(div, symbol) {
  if (div.sym) return div.sym === symbol;
  return new RegExp(`\\b${symbol}\\b`, 'i').test(div.desc);
}

async function checkWheelDividendsImpl() {
  try {
    const executions = loadWheelTradingExecutions();
    // Solo interesan los ciclos con acciones en mano: entre la asignacion y la
    // entrega de la Call. Antes de asignar no hay acciones que cobren dividendo.
    const conAcciones = executions.filter(e => e.phase === 'ASIGNADO' || e.phase === 'CC_ACTIVA');
    if (!conAcciones.length) return;

    const desde = conAcciones
      .map(e => e.assignedAt || (e.filledAt || e.timestamp || '').slice(0, 10))
      .filter(Boolean).sort()[0];
    const eventos = await tradier.getAccountHistory(desde);
    if (!eventos) return; // null = fallo la consulta; no se toca nada

    const dividendos = eventos.map(parseDividendEvent).filter(Boolean);
    if (!dividendos.length) return;

    let cambios = false;
    for (const ex of conAcciones) {
      const mios = dividendos.filter(d => dividendoEsDe(d, ex.symbol) &&
        (!ex.assignedAt || d.fecha >= ex.assignedAt));
      if (!mios.length) continue;
      ex.dividends = ex.dividends || [];
      // Neto por fecha: si el broker manda bruto y retencion por separado (como
      // hace Tastytrade), las dos filas caen en la misma fecha y se netean solas.
      const porFecha = {};
      for (const d of mios) {
        porFecha[d.fecha] = porFecha[d.fecha] || { date: d.fecha, bruto: 0, retencion: 0 };
        if (d.monto >= 0) porFecha[d.fecha].bruto     += d.monto;
        else              porFecha[d.fecha].retencion += Math.abs(d.monto);
      }
      for (const reg of Object.values(porFecha)) {
        const neto = +(reg.bruto - reg.retencion).toFixed(2);
        const ya = ex.dividends.find(x => x.date === reg.date);
        const nuevo = { date: reg.date, bruto: +reg.bruto.toFixed(2), retencion: +reg.retencion.toFixed(2), neto };
        if (!ya) { ex.dividends.push(nuevo); cambios = true; console.log(`[WHEEL-DIV] ${ex.symbol}: dividendo ${reg.date} neto $${neto}`); }
        else if (ya.neto !== neto) { Object.assign(ya, nuevo); cambios = true; }
      }
    }
    if (cambios) saveWheelTradingExecutions(executions);
  } catch(e) {
    console.error('[WHEEL-DIV] Error en checkWheelDividendsImpl:', e.message);
  }
}
function checkWheelDividends() { return withWheelExecutionsLock(checkWheelDividendsImpl); }
cicloDeTrading(checkWheelDividends, 6 * 60 * 60 * 1000); // 4 veces al dia — un dividendo se acredita una vez, no hay apuro

// ── Monitor de gestión de la Covered Call (Fase 4) — mismos 4 triggers que el Put
// (extrínseco, delta, DTE, ganancia), pero la decisión es distinta: ser asignado en
// una Call SIEMPRE es favorable (regla del break-even), así que no hay "defensa contra
// la asignación" — si se puede rolar hacia arriba/adelante por crédito neto, se hace
// (para capturar más ganancia); si no, simplemente se deja expirar (ambos resultados,
// asignación o vencimiento sin valor, son aceptables — sin ntfy de atención manual acá,
// a diferencia del Put, porque no es un problema).
async function checkWheelCallManagementImpl() {
  if (!isMarketHours()) return;
  try {
    const executions = loadWheelTradingExecutions();
    const abiertas = executions.filter(e => e.phase === 'CC_ACTIVA' && e.status === 'filled');
    if (!abiertas.length) return;
    let cambios = false;

    for (const ex of abiertas) {
      try {
        const [quotes, chainRes] = await Promise.all([
          tradier.getQuotes([ex.leg.optionSymbol]),
          fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/${ex.symbol}`),
        ]);
        const chainJson = await chainRes.json();
        const expirations = chainJson.expirations || [];
        const spot = chainJson.underlyingPrice;
        const quote = quotes[0];
        if (!spot || !quote) { console.error(`[WHEEL-CC-MGMT] ${ex.symbol}: sin spot/cotización, salteando`); continue; }

        const currentExp = expirations.find(e => e.expiry === ex.leg.expiry) || expirations[0];
        const currentStrikeData = (currentExp?.strikes || []).find(s => s.strike === ex.leg.strike);
        const liveDelta = Math.abs(currentStrikeData?.call?.delta ?? 0);
        const dte = currentExp?.dte ?? null;

        const intrinsic = Math.max(0, spot - ex.leg.strike); // Call: intrinsico si spot > strike
        const extrinsic = Math.max(0, (quote.mark || 0) - intrinsic);
        const extrPct = ex.creditReceived > 0 ? (extrinsic / ex.creditReceived * 100) : 100;
        const pnlPct = ex.creditReceived > 0 ? (1 - quote.mark / ex.creditReceived) : 0;

        const triggerExtr   = extrPct <= WHEEL_ROLL_EXTR_PCT;
        const triggerDelta  = liveDelta >= WHEEL_ROLL_MIN_DELTA;
        const triggerDte    = dte != null && dte <= WHEEL_ROLL_DTE_MAX;
        const triggerProfit = pnlPct >= WHEEL_ROLL_PROFIT_MIN;
        if (!triggerExtr && !triggerDelta && !triggerDte && !triggerProfit) continue;

        // Buscar un strike MAS ALTO (mas OTM, mas lejos del riesgo de asignacion) que
        // todavia de credito neto — nunca hacia abajo (bajar el strike de una Call violaria
        // la regla del break-even mas facilmente). Sin piso de prima minima aca: cualquier
        // credito, aunque sea chico, ya es mejor que dejar la posicion como esta si esta
        // amenazada — a diferencia del Put, donde el piso de 2% decide si vale la pena
        // caminar el strike; acá el objetivo es solo capturar mas ganancia, no alcanzar un
        // target de rentabilidad.
        let targetStrike = null, rollDate = null;

        // Roll POR GANANCIA (>=60%) — misma norma que el Put (ver
        // WHEEL_ROLL_PROFIT_MIN): la posicion ya capturo casi toda la prima, se
        // cosecha y se reabre en el plazo mas eficiente entre 1 y 3 semanas.
        // A diferencia del caso defensivo de abajo, aca SI se admite el MISMO
        // strike (no solo uno mas alto): con la call ya muy OTM, subir el strike
        // deja una prima insignificante. El mismo strike nunca viola el
        // break-even, porque el original ya estaba por encima del costo base.
        const porNorma = triggerProfit || triggerExtr;
        if (porNorma && !triggerDelta) {
          const ventana = expirations.filter(e => e.dte != null
            && e.dte >= WHEEL_PROFIT_ROLL_DTE_MIN && e.dte <= WHEEL_PROFIT_ROLL_DTE_MAX
            && e.expiry > ex.leg.expiry); // nunca hacia un vencimiento mas cercano
          const candidatos = (currentExp?.strikes || [])
            .filter(s => s.strike >= ex.leg.strike && s.call)
            .sort((a, b) => a.strike - b.strike);
          let mejor = null;
          for (const cand of candidatos) {
            const rd = wheelTrading.findBestRollDate(ventana, cand.strike, 'C');
            if (!rd || rd.premium <= 0) continue;
            if (rd.premium - (quote.mark || 0) < 0) continue; // nunca pagar por rolar
            if (!mejor || rd.creditPerDay > mejor.rd.creditPerDay) mejor = { strike: cand.strike, rd };
          }
          if (mejor) {
            targetStrike = mejor.strike; rollDate = mejor.rd;
            console.log(`[WHEEL-CC-MGMT] ${ex.symbol}: roll por norma (${triggerProfit ? `${(pnlPct*100).toFixed(0)}% capturado` : `extrinseco ${extrPct.toFixed(1)}%`}) — Call ${ex.leg.strike}→${targetStrike}, mejor vencimiento 1-3 semanas: ${rollDate.expiry} (${rollDate.dte} DTE, $${rollDate.premium}, ${rollDate.creditPerDay}/dia).`);
          }
        }

        const candidatosMayores = rollDate ? [] : (currentExp?.strikes || [])
          .filter(s => s.strike > ex.leg.strike && s.call)
          .sort((a, b) => a.strike - b.strike);
        // Mismo criterio que el Put (2026-08-07): el respaldo miraba TODOS los
        // vencimientos, asi que podia rolar hacia uno mas cercano; y aceptaba
        // credito neto exactamente 0, que manda una orden que no va a llenar
        // pero igual sobreescribe ex.leg. Esta rama nunca corrio en produccion
        // (no hubo ningun ciclo en CC_ACTIVA todavia) — se alinea para que no
        // estrene el mismo bug el dia que corra.
        const expsAdelanteCall = expirations.filter(e => e.expiry > ex.leg.expiry);
        for (const cand of candidatosMayores) {
          const rd = wheelTrading.findBestRollDate(expsAdelanteCall, cand.strike, 'C');
          if (rd && rd.premium > 0) {
            // Credito neto = prima de la call nueva - costo de cerrar la actual (aprox. por
            // la cotizacion viva, ya que esto solo decide SI vale la pena, no el pnl final).
            const creditoNeto = rd.premium - (quote.mark || 0);
            if (creditoNeto > 0) { targetStrike = cand.strike; rollDate = rd; break; }
          }
        }

        if (!rollDate) {
          // No hay roll por credito neto disponible — se deja expirar (asignacion o
          // vencimiento sin valor, ambos resultados aceptables). Sin accion, sin ntfy.
          continue;
        }

        if (!IS_PRODUCTION) {
          console.log(`[WHEEL-CC-MGMT] (dry-run local) Rolaría ${ex.symbol} Call ${ex.leg.strike}→${targetStrike} ${ex.leg.expiry}→${rollDate.expiry} (crédito/día $${rollDate.creditPerDay}).`);
          ex.notes = `[DRY-RUN] Rolaría Call ${ex.leg.strike}→${targetStrike} ${ex.leg.expiry}→${rollDate.expiry}.`;
          cambios = true;
          continue;
        }

        const newOptionSymbol = tradier.buildOccSymbol(ex.symbol, rollDate.expiry, 'C', targetStrike);

        // Roll ATOMICO en una sola orden multileg — mismo cambio que en el Put
        // (ver placeRollOrder, src/tradier.js): si la reapertura no llena, las
        // acciones quedarian descubiertas. Con multileg, o llenan las dos patas
        // o no llena ninguna y la Call vieja sigue cubriendo.
        const costoCerrar = quote.mark || 0;
        const netCreditMin = Math.max(0, +(rollDate.premium - costoCerrar).toFixed(2));
        let rollOrder;
        try {
          rollOrder = await tradier.placeRollOrder({
            underlyingRoot: ex.symbol,
            oldOptionSymbol: ex.leg.optionSymbol,
            newOptionSymbol,
            quantity: ex.leg.contracts,
            optType: 'C',
            netCreditMin,
          });
        } catch (rollError) {
          ex.notes = `Roll de Call no enviado (${rollError.message}) — la Call vieja sigue intacta, se reintenta en el próximo ciclo.`;
          cambios = true;
          console.error(`[WHEEL-CC-MGMT] ${ex.symbol}: ${ex.notes}`);
          continue;
        }

        const netCredit = netCreditMin; // piso garantizado por el tipo de orden 'credit'
        ex.events.push({ date: new Date().toISOString(), type: 'ROLL_CALL', fromStrike: ex.leg.strike, fromExpiry: ex.leg.expiry, toStrike: targetStrike, toExpiry: rollDate.expiry, netCredit: +netCredit.toFixed(2), orderId: rollOrder.orderId, atomico: true });
        ex.leg = { optionSymbol: newOptionSymbol, strike: targetStrike, expiry: rollDate.expiry, side: 'sell_to_open', contracts: ex.leg.contracts };
        ex.orderId = rollOrder.orderId;
        ex.status = 'submitted';
        ex.rollCount = (ex.rollCount || 0) + 1;
        cambios = true;
        console.log(`[WHEEL-CC-MGMT] ${ex.symbol}: Call rolada ${targetStrike}@${rollDate.expiry} (crédito neto $${netCredit.toFixed(2)}).`);
      } catch(e) {
        console.error(`[WHEEL-CC-MGMT] Error gestionando ${ex.symbol}:`, e.message);
      }
    }
    if (cambios) saveWheelTradingExecutions(executions);
  } catch(e) {
    console.error('[WHEEL-CC-MGMT] Error en checkWheelCallManagementImpl:', e.message);
  }
}
function checkWheelCallManagement() { return withWheelExecutionsLock(checkWheelCallManagementImpl); }
cicloDeTrading(checkWheelCallManagement, 5 * 60 * 1000);

// Disparo manual del monitor de gestión — mismo espíritu que POST /api/wheel-trading/scan,
// para poder probar sin esperar el ciclo de 5 minutos.
app.post('/api/wheel-trading/executions/check-management', async (req, res) => {
  try {
    await checkWheelPutManagement();
    res.json({ ok: true, executions: loadWheelTradingExecutions() });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Fase 4 — disparo manual de la gestión de la Call y del chequeo de vencimiento/reinicio.
app.post('/api/wheel-trading/executions/check-call-management', async (req, res) => {
  try {
    await checkWheelCallManagement();
    res.json({ ok: true, executions: loadWheelTradingExecutions() });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});
app.post('/api/wheel-trading/executions/check-expiry', async (req, res) => {
  try {
    await checkWheelExpiry();
    res.json({ ok: true, executions: loadWheelTradingExecutions() });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Sella cuando se marca un trade como error de implementacion.
//
// 2026-08-08: Guillermo pregunto si habia marcado algo esta semana y no habia
// forma de responderlo mirando el dato — el patch hacia un merge superficial y
// no dejaba rastro de cuando. Habia ademas un marcado del 2026-07-31 con la nota
// vacia, imposible de justificar despues.
//
// Solo sella la TRANSICION a marcado: editar la nota de un marcado viejo no le
// pone fecha de hoy, que seria una fecha falsa. Si el body trae flaggedAt
// explicito, se respeta (sirve para reconstruir marcados historicos).
function sellarFlag(previo, body) {
  const parche = { ...body };
  if (body.flaggedError === true && !previo.flaggedError && !body.flaggedAt) {
    parche.flaggedAt = new Date().toISOString();
  }
  if (body.flaggedError === false) parche.flaggedAt = null;
  return parche;
}

// POST /api/wheel-trading/executions/:id/patch — correccion/flag manual puntual de un
// registro existente (mismo patron que POST /api/tradier/executions/:id/patch de SPX).
// Uso principal hoy: marcar neverAssign=true en una posicion (ver checkWheelPutManagementImpl)
// para que esa posicion especifica jamas llegue a asignacion — si no hay roll por credito
// neto disponible, se cierra el put a mercado en vez de arriesgar la asignacion.
app.post('/api/wheel-trading/executions/:id/patch', async (req, res) => {
  const result = await withWheelExecutionsLock(() => {
    const executions = loadWheelTradingExecutions();
    const idx = executions.findIndex(e => e.id === req.params.id);
    if (idx === -1) return { ok: false, error: 'not_found' };
    executions[idx] = { ...executions[idx], ...sellarFlag(executions[idx], req.body) };
    saveWheelTradingExecutions(executions);
    return { ok: true, execution: executions[idx] };
  });
  if (!result.ok) return res.status(404).json(result);
  res.json(result);
});

// Construye el registro local de una put corta que ya existe en la cuenta.
// Compartido por la adopcion automatica (checkWheelPutManagementImpl) y por el
// endpoint manual, para que no puedan divergir.
//
// Bug real 2026-08-03, encontrado a los pocos minutos de adoptar las dos
// primeras: la version inicial omitia `events`, y el roll hace
// `ex.events.push(...)` DESPUES de mandar las ordenes a Tradier -- la posicion
// se habria rolado de verdad y el registro habria quedado apuntando a la pata
// vieja. De ahi que esta funcion arranque de una plantilla explicita con todos
// los campos que el pipeline asume, no solo los que hacian falta para listar.
function construirRegistroAdoptado(p, parsed) {
  const contracts = Math.abs(parseFloat(p.quantity)) || 1;
  // cost_basis de una pata corta viene negativo y es el TOTAL: el credito por
  // contrato/accion es |cost_basis| / (contratos * 100).
  const credito = +(Math.abs(parseFloat(p.cost_basis) || 0) / (contracts * 100)).toFixed(2);
  const ahora = new Date().toISOString();
  return {
    id: `wtex-adopt-${Date.now()}-${parsed.root}`,
    signalId: null,
    symbol: parsed.root,
    timestamp: p.date_acquired || ahora,
    phase: 'CSP_ACTIVA',
    entryPrice: null,
    costBasisTarget: null,
    fairValue: null,
    leg: { optionSymbol: p.symbol, strike: parsed.strike, expiry: parsed.expiry, side: 'sell_to_open', contracts },
    // Marca INMUTABLE de que esta posicion ya fue adoptada alguna vez. `leg`
    // NO sirve para esto: un roll lo sobreescribe con la pata nueva, asi que
    // despues del primer roll ya no queda rastro de que symbol se adopto.
    // Ver el loop del 2026-08-05 en detectarPutsHuerfanas.
    adoptedSymbol: p.symbol,
    orderId: null,
    status: 'filled',
    entryFillPrice: credito,
    creditReceived: credito,
    totalCreditAccumulated: credito,
    filledAt: p.date_acquired || ahora,
    rollCount: 0,
    readyForAssignment: false,
    forced: false,
    events: [],
    adopted: true,
    notes: `Adoptada ${ahora.slice(0,10)}: la posicion existia en Tradier sin registro local, quedaba sin gestionar. Credito reconstruido del cost_basis ($${credito}); fairValue/costBasisTarget quedan en null (no se inventan) — el roll defensivo por fair value no aplica hasta completarlos, el roll por las normas de 60%/extrinseco si funciona sin ellos.`,
  };
}

// Puts cortas presentes en la cuenta que no tienen registro CSP_ACTIVA.
function detectarPutsHuerfanas(posiciones, executions) {
  const { parseOccSymbol } = require('./src/bp_tradier_adapter');
  const yaRegistradas = new Set(
    executions.filter(e => e.phase === 'CSP_ACTIVA').map(e => e.leg?.optionSymbol).filter(Boolean)
  );
  // Loop real de ordenes en produccion (2026-08-05). Filtrar solo por
  // CSP_ACTIVA deja la adopcion SIN MEMORIA: si una posicion se adopta y su
  // registro despues se cierra mientras la posicion sigue en la cuenta, vuelve
  // a contar como huerfana en el ciclo siguiente. Con el roll fallando
  // (ver ROLL_REAPERTURA_NO_LLENO abajo) eso se realimenta:
  //   adoptar -> rolar -> la reapertura se rechaza -> cerrar -> re-adoptar...
  // SOFI260821P00018000 (una sola put, -1 contrato) genero asi 19 registros
  // CERRADO y **19 ordenes reales** en Tradier, una cada 5 min durante 1h40.
  // De paso inflaba la bitacora: cada registro aporta su totalCreditAccumulated
  // como ciclo cerrado, ~$2.400 de ganancia fantasma de una posicion de $127.
  // Ahora un symbol adoptado no se vuelve a adoptar nunca, sin importar en que
  // fase quedo su registro.
  for (const e of executions) if (e.adoptedSymbol) yaRegistradas.add(e.adoptedSymbol);
  // Patas que pertenecen a las estrategias de SPX, no a la Rueda (2026-08-05).
  // Este filtro no existia y la adopcion se llevaba cualquier put corta de la
  // cuenta: el 05-ago adopto SPXW260805P07730000 — una pata 0DTE del pipeline
  // direccional — la registro como ciclo de la Rueda y la cerro al instante,
  // inventando $700 de P&L (credito 7 x 100). El riesgo real no es contable:
  // checkWheelPutManagementImpl podria haber intentado ROLAR una posicion que
  // otra estrategia esta gestionando en paralelo, con dos monitores peleando
  // por la misma pata.
  const legsDeSPX = new Set();
  try {
    for (const e of (loadTradierExecutions() || [])) {
      for (const s of (e.legSymbols || [])) legsDeSPX.add(s);
      if (e.leg?.optionSymbol) legsDeSPX.add(e.leg.optionSymbol);
    }
  } catch(e) { /* si no se puede leer, el corte por root de abajo igual protege */ }

  const out = [];
  for (const p of (posiciones || [])) {
    const parsed = parseOccSymbol(p.symbol || '');
    if (!parsed || parsed.optType !== 'P') continue;
    if (parseFloat(p.quantity) >= 0) continue;
    if (yaRegistradas.has(p.symbol)) continue;
    // La Rueda opera acciones, nunca el indice. SPX/SPXW son siempre de las
    // estrategias de SPX — corte duro, no depende de leer ningun archivo.
    if (parsed.root === 'SPX' || parsed.root === 'SPXW') continue;
    if (legsDeSPX.has(p.symbol)) continue;
    out.push({ p, parsed });
  }
  return out;
}

// POST /api/wheel-trading/adopt — "adopta" una put corta que YA existe en la
// cuenta de Tradier pero no tiene registro local, creandole uno en CSP_ACTIVA
// para que los monitores (gestion, roll, vencimiento) la vean.
//
// Por que existe (2026-08-03): el huerfano tiene dos direcciones. La de
// registro-sin-posicion la resuelve el cleanup de checkWheelPutManagementImpl.
// La inversa — posicion real sin registro — dejaba la posicion completamente
// sin gestionar, y no habia forma de arreglarlo salvo editando el JSON a mano.
// Caso real: BAC (put 55, 21-ago) estaba al 90% de ganancia y el sistema ni
// sabia que existia, justo el escenario que el usuario queria que se rolara.
//
// Sin body: devuelve la lista de candidatas (puts cortas en la cuenta sin
// registro CSP_ACTIVA) sin crear nada — para poder mirar antes de decidir.
// Con {symbols:["BAC260821P00055000"]}: crea el registro de esas.
app.post('/api/wheel-trading/adopt', async (req, res) => {
  try {
    const posiciones = await tradier.getPositions();
    const candidatas = detectarPutsHuerfanas(posiciones, loadWheelTradingExecutions());

    const pedidos = Array.isArray(req.body?.symbols) ? req.body.symbols : null;
    if (!pedidos) {
      return res.json({ ok: true, dryRun: true, candidatas: candidatas.map(({ p, parsed }) => ({
        optionSymbol: p.symbol, symbol: parsed.root, strike: parsed.strike, expiry: parsed.expiry,
        contracts: Math.abs(parseFloat(p.quantity)), costBasis: p.cost_basis, dateAcquired: p.date_acquired,
      })) });
    }

    const creadas = await withWheelExecutionsLock(() => {
      const exs = loadWheelTradingExecutions();
      const nuevas = candidatas
        .filter(({ p }) => pedidos.includes(p.symbol))
        .map(({ p, parsed }) => construirRegistroAdoptado(p, parsed));
      if (nuevas.length) { exs.push(...nuevas); saveWheelTradingExecutions(exs); }
      return nuevas;
    });
    res.json({ ok: true, adoptadas: creadas.length, executions: creadas });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ── SPX Signal Center ────────────────────────────────────────
// ══════════════════════════════════════════════════════════════
const { murosReglaSigma, VALIDACION_MUROS_SIGMA, calcGEX, calcMaxPain, selectStrategy, evaluateIronCondorGate, evaluateReversionGate, findStrikesByDelta, buildSignalSummary, getETHour, classifyWindow, clasificarFuerzaMuro, gexPorStrike, gexAbsPorStrike, dominanciaRejilla, medirMuro, bandaAlejandro, UMBRALES_MURO } = require('./src/spx');
const { calcPlaybookScore, calcReversionScore, calcRelativeVolume, priceExtension, calcSMAArray, calcEMAArray, calcCompasMedias5m, calcPOC } = require('./src/spx_indicators');
// Nota: calcRSI ya existe como funcion local en este archivo (linea ~1243, usada por el
// screener de acciones) — se reusa esa misma funcion para Alejamiento de SMA en vez de
// importar la copia de src/spx_indicators.js, para no chocar el nombre.
const { calcCaminoA, calcATR } = require('./src/camino_a');
const { calcCaminoB, calcPullbackEntry } = require('./src/camino_b');
const { sellarVersion } = require('./src/algo_version');
const { evaluarSalidasAlternativas } = require('./src/salidas_alternativas');
const { evaluarImpulso } = require('./src/impulsos');
const { evaluateReversionPattern } = require('./src/sma_reversion');
const apagonBroker = require('./src/apagon_broker');

// ── SPX Config (pesos ajustables) ─────────────────────────────
const SPX_CONFIG_FILE = path.join(DATA_DIR, 'spx_config.json');
const SPX_CONFIG_DEFAULTS = {
  minScore: 80, // regla de Alejandro: los 3 Mundos alineados -> score > 80/100
  // Umbral MAS ALTO para el trade siguiente a una perdida del mismo dia
  // (2026-08-03, a pedido del usuario). Razon: los 4 trades de un dia no son 4
  // apuestas independientes — si el marco de 15m esta mal leido, los 4 heredan
  // el mismo error. Tras una perdida se exige mas evidencia para volver a
  // entrar. Se aplica solo al SIGUIENTE trade: si ese gana, vuelve a 80.
  minScoreTrasPerdida: 90,
  // 'pullback' = gatillo nuevo (calcPullbackEntry, ver src/camino_b.js).
  // 'camino_b' = alineacion activa de 2m, el de siempre. Cambiar este valor
  // revierte el comportamiento por completo, sin tocar codigo.
  entryMode: 'pullback',
  weights: {
    // Modelo "Peso de la Evidencia" (playbook Alejandro, Framework 3 Mundos).
    // fase_weinstein a todo-o-nada: si 2m y 15m coinciden (2-2 o 4-4) son los
    // puntos completos de este check, si no cero — no hace falta gradiente, la
    // Dirección sola no alcanza para pasar minScore, son los otros 55 (Trigger+
    // Fuerza) los que deciden si la señal cruza el umbral.
    //
    // Ajuste 2026-07-21 (a pedido del usuario, tras el análisis de winrate del
    // 2026-07-16 re-cruzado con 6 trades nuevos, ver CLAUDE.md): volumen_rompimiento
    // nunca paso ni una sola vez en 44 señales — 10% de peso desperdiciado que
    // castigaba a todos por igual sin distinguir ganadores de perdedores. Se retira
    // del score (mismo patron que confirmacion_algoritmica: peso 0%, el check se
    // sigue calculando y mostrando, solo deja de puntuar — no hace falta tocar
    // calcPlaybookScore, w5 ya lee el peso desde config). Los 10 puntos liberados
    // se repartieron 5/5 entre fase_weinstein (el check de mayor peso, decisión
    // explícita del usuario) y macd_cruce_pendiente (el único de los checks
    // "menores" con evidencia real de discriminar: 33% vs 62% win rate cuando
    // falla junto con volumen, según el mismo análisis).
    //
    // Ajuste 2026-11-29 (Guillermo, esquema de entrada 15m/2m de la mentoría con
    // Alejandro): "el MACD es solo un apoyo visual, no es relevante en la decisión".
    // macd_cruce_pendiente 15->0 y los pesos quedan 55/15/15/15. Replay sobre los 28
    // trades del 10 al 27-nov: ninguno se habría bloqueado; los 4 con el MACD en contra
    // ganaron 3 (+$392) contra 13 de 24 (+$105) con el MACD a favor. Detalle en
    // docs/decisiones_estrategia.json. El check se sigue calculando y mostrando.
    fase_weinstein:           55, // 40->45 (2026-07-21) -> 55 (2026-11-29)
    regimen_institucional:    15, // GEX + DEX (tabla 4 cuadrantes, 2026-07-28) -- 10->15 (2026-11-29)
    patrones_estructurales:   15, // Higher-Low / Lower-High via fractales 15m -- 20->15 (2026-11-29)
    ema_10_20_alineadas:      15, // EMAs alineadas 15m y precio no extendido -- 10->15 (2026-11-29)
    volumen_rompimiento:       0, // 10->0 (2026-07-21) — retirado del score, ver nota arriba. Check sigue visible.
    macd_cruce_pendiente:      0, // 10->15 (2026-07-21) -> 0 (2026-11-29): solo apoyo visual, no decide
    confirmacion_algoritmica:  0, // Camino A (Trend Magic + SlingShot + MACD) — apoyo, no gatillo
    macd_doble_marco:          0, // 2026-07-28 (nuevo, en observación) — alerta informativa cuando NI 15m NI 2m
                                  // confirman el MACD; validado contra 42 trades reales (mediana -$340, 1/7
                                  // ganadoras en ese caso) pero con muestra chica (7 casos) para bloquear
                                  // operaciones — se deja en 0% a pedido explícito del usuario, solo registra.
  },
  // Parámetros de trading (compartidos con backtester)
  trading: {
    capital:     10000,   // Solo default para un slider de simulacion en el frontend
                          // (SPX Señales) — el sizing REAL de posiciones ya no lee este
                          // valor, usa el balance real de Tradier (tradier.getBalances()).
    experiencia: 'intermedio', // principiante / intermedio / avanzado
    riesgoPct:   2,       // % máximo de riesgo por operación
    // De donde sale el IV Rank (2026-08-09, directriz del usuario de concentrar
    // todo en Sigma). 'sigma' = rank del VIX contra sus 252 ruedas, del mismo
    // proxy que las velas. 'tastytrade' = el de la cadena del SPX, que ademas
    // obliga a preguntarle a la cuenta REAL para decidir en el sandbox.
    // OJO: las dos escalas NO coinciden (~20 puntos de desfase medido). Si se
    // vuelve a 'tastytrade' hay que devolver ivRankCredito a 30 y
    // ironCondor.ivRankThreshold a 25.
    // Hay DOS umbrales porque hay dos escalas, y el que se aplica lo decide la
    // fuente que de verdad respondio — no la preferencia de config. Si Sigma se
    // cae, el ivRank vuelve a la escala de Tasty y tiene que compararse contra
    // el umbral de Tasty, o el respaldo invierte la decision en silencio.
    ivRankFuente:       'sigma',
    ivRankCredito:      10,   // escala Sigma (rank del VIX)
    ivRankCreditoTasty: 30,   // escala TastyTrade (rank de la cadena del SPX)
    targetDelta: 0.40,    // Delta objetivo para el strike short
    tpPct:       25,      // Take Profit % del crédito (25% → 94% prob. éxito, playbook Alejandro)
    slMult:      2.0,     // Stop Loss multiplicador del crédito (rango playbook: 1.5x-2x)
    spreadWidth: 10,      // Puntos del spread (calculado automático)
    clicSpreadWidth: 10,  // Ancho de los spreads abiertos con clic en TradingView (CLIC_TV, 2026-10-18; 5 -> 10 el 2026-11-20, decisión de Guillermo)
    clicCreditoMin:  2.40, // CLIC_TV en credito: minimo $2.40/contrato (1.20 -> 2.40 el 2026-11-20, con el ancho de 10); si no, se acerca el delta hasta clicDeltaMax
    clicDeltaMax:    0.50, // o no se entra
    clicDebitoMax:   7.60, // CLIC_TV en debito: maximo $7.60/contrato (espejo del credito $2.40/10; 3.80 -> 7.60 el 2026-11-20); si no, se corre fuera del dinero
    clicDeltaMinDebito: 0.30, // mientras la pata comprada conserve este delta, o no se entra
    // Tolerancia de deslizamiento al ABRIR (2026-08-13). Cuanto se acepta
    // perder contra el premium que estimo la señal: en credito el piso es
    // premium*(1-tol), en debito el techo es premium*(1+tol). Ver
    // limiteDeAperturaVertical. Poner 0 exige el premium exacto (casi nunca
    // llena); poner 100 o mas desactiva el limite y vuelve al 'market' de antes.
    //
    // El 25 sale de lo medido sobre 167 ejecuciones (jul-ago 2026): el lado de
    // credito cobraba 34% menos de lo estimado —BULL_PUT 47.8%, BEAR_CALL
    // 24.5%— porque todas las verticales salian a mercado y cruzaban el spread.
    // Con 25% aquella entrada que esperaba 1.95 y cobro 0.50 se habria
    // rechazado. OJO: un piso mas exigente = menos operaciones. Si el volumen
    // cae mucho, subir este numero antes que volver a market.
    toleranciaDeslizamientoPct: 25,
    tradierAutoExecute: true, // kill-switch: false pausa la ejecucion automatica en Tradier
    // Proteccion de precio al CERRAR un spread direccional (2026-07-20, ver caso real
    // documentado junto a closeSpreadOrder en src/tradier.js) — antes el cierre iba
    // siempre a mercado sin piso/techo, exponiendo a slippage de patas cruzadas en
    // movimientos rapidos de 0DTE. Este buffer (en puntos de prima, no dolares) se resta
    // del valor neto observado justo antes de cerrar, para no aceptar un fill peor que
    // "lo que se veia menos este colchon". 1.0 = hasta $100/contrato peor que lo
    // observado — protege contra el tipo de deslizamiento extremo que motivo el fix
    // sin ser tan ajustado que el cierre de un stop no llegue a llenarse nunca.
    closeSlippageBufferPts: 1.0,
    // ── Cierre a MERCADO en vez de limite (2026-08-28, decision de Guillermo) ──
    //
    // El colchon de arriba supone que el limite se manda al MISMO libro donde se
    // midio el valor. En Tradier eso no se cumple: el sandbox cotiza ~15-16 min
    // atrasado (medido el 2026-08-08 sobre 267 snapshots) mientras el valor sale
    // de la cadena fresca via cotizarPatasFresco. Son dos libros distintos, y 1.0
    // pt de colchon no cubre la brecha entre ellos.
    //
    // Caso que lo motivo (28-ago, TENDENCIA 7735/7745): cuatro limites seguidos
    // —5.40, 5.65, 5.95, 6.65— cancelados sin llenar en diez minutos, contra un
    // libro de Tradier que daba 5.30. Y como el limite se recotiza en cada intento
    // sobre la cadena fresca, que iba subiendo, cada reintento se ALEJABA del fill
    // en vez de acercarse: cuanto mas ganaba el trade, menos se podia salir.
    // Termino cerrandose por intervencion manual.
    //
    // La decision es aceptar que en sandbox el fill es ficcion: se DECIDE con la
    // cadena fresca (que es lo que dice si la estrategia sirve) y se EJECUTA a
    // mercado, sin pretender controlar un precio en un libro que no se ve. Es el
    // mismo criterio que ya aplica la Reversion cuando no logra cotizar ("mejor
    // salir sin colchon que no salir") y el que usa el Iron Condor por las dos
    // verticales — el camino con mejor registro de llenado del sistema.
    //
    // Lo que se PIERDE y hay que vigilar: sin limite no hay piso de precio, asi
    // que un libro atrasado puede llenar peor de lo visto. Se mide con la sombra
    // de cadena que ya se graba al cerrar (valorRealAlCerrar). Si el deslizamiento
    // medido resulta peor que los ~2.4 pts de brecha entre libros que motivaron
    // esto, poner en false y volver al limite con un buffer mas grande.
    //
    // NO afecta a la cuenta real de TastyTrade: este camino es solo de Tradier.
    cierreAMercado: true,
    // Debitos direccionales (Bull Call/Bear Put) — parametros propios, separados de los
    // de credito de arriba. El TP/SL de credito (tpPct% del credito, slMult x credito) no
    // aplica conceptualmente a un debito: el riesgo maximo de un debito ya es el 100% de
    // lo pagado, no tiene sentido un multiplicador — se expresa como % de la prima pagada
    // que se esta dispuesto a ganar/perder.
    debit: {
      tpPct: 30, // 50->30 (2026-07-09, a pedido del usuario): mismo TP% que credito, sin importar isCredit
      slPct: 50, // cerrar al perder 50% de lo pagado
    },
    // Iron Condor — playbook profesor Alejandro. Parametros propios, separados de los
    // de las direccionales de arriba (no comparten targetDelta/spreadWidth/tpPct/slMult).
    ironCondor: {
      targetDelta: 0.10,        // 0.12 -> 0.10 (2026-08-08, decision del usuario con el setup por PIN)
      spreadWidth: 5,           // 10 -> 5 (2026-08-08, decision del usuario): riesgo maximo $500/contrato
                                // en vez de $1000. Ojo: el ancho tambien es el denominador del gate
                                // credito/ancho, ver minCreditoAnchoPct abajo.
      tpPct:       30,          // 25 -> 30 (2026-08-08, decision del usuario). Mismo TP que ya usa
                                // el direccional de credito (trading.tpPct), asi el sistema queda
                                // coherente. Barrido sobre las 3 señales del backtest: 25%->+$62,
                                // 30%->+$75, 35%->+$86, 40%->+$82 (a partir de 40 el objetivo no se
                                // alcanza dentro de los 90 min y corta el stop de tiempo). NO se
                                // eligio el maximo (35): optimizar sobre 3 observaciones es como se
                                // construye un backtest que despues no funciona.
      slMult:      1.5,         // 1.5x o 2x el credito recibido
      gammaFlipBufferPts: 10,   // 20 -> 10 (2026-08-11, decision del usuario). No operar si el
                                // precio esta a menos de esto del Gamma Flip.
                                //
                                // Con 20 el gate rechazo las 5 evaluaciones de la manana del 11-ago
                                // (distancias 11.3 a 14.5 pts) y no dejo abrir nada en todo el dia.
                                // El usuario decidio bajarlo tras revisar el contexto: gamma positivo
                                // +2.74B, VIX 15.4, precio encajonado entre muros.
                                //
                                // Lo que se le advirtio y decidio igual: el colchon a la baja pasa a
                                // ser de 10 puntos: si el SPX cae eso, entra en gamma NEGATIVO, donde
                                // los dealers dejan de amortiguar y aceleran el movimiento — o sea la
                                // premisa del Iron Condor se invierte justo del lado que duele. Con 20
                                // el margen era el doble.
                                //
                                // La distancia real al flip ya viaja en cond.distFlipPts de cada señal
                                // (src/spx.js), asi que en cada trade queda registrado con cuanto
                                // colchon se entro. Eso es lo que despues permite responder si los
                                // perdedores fueron los de entre 10 y 20 pts, que es exactamente la
                                // franja que este cambio abre.
      tradierAutoExecute: true, // kill-switch propio del IC, separado del de las direccionales
      // ── Setup por PIN (2026-08-08) — ver calcPinState en src/spx.js ──
      pinMaxDistPts:      5,    // "pegado al muro": distancia maxima al call/put wall
      pinMaxRange30mPts: 10,    // "quieto": rango de las ultimas 15 velas de 2m
      pinVelas:          15,    // 15 velas de 2m = 30 min
      // Sin ventana horaria (2026-08-08): el PIN decide CUANDO entrar. Lo unico
      // que queda son dos topes de fin de dia, pedidos por el usuario:
      noAbrirDespuesET: '14:30', // pasada esa hora no se abre nada, haya pin o no
      cierreForzadoET:  '15:30', // decision del usuario: MISMA hora para las tres
                                 // estrategias. Queda parametrizado igual (y
                                 // congelado en cada registro) para poder
                                 // apretarlo solo al IC sin tocar codigo.
      // Hora tope del 1DTE al DIA SIGUIENTE (2026-08-09, decision del usuario).
      // Si a esa hora no alcanzo el TP del 30%, se cierra al precio que haya.
      // Solo aplica al 1DTE; el 0DTE sale por maxHoldMin/cierreForzadoET.
      cierre1DTE_ET:     '10:30',
      // Modo captura del 1DTE (2026-08-09): la unica condicion de mercado que
      // bloquea es el gamma positivo. Distancia al flip, VIX y calendario
      // economico se evaluan y se REGISTRAN, pero no impiden entrar — la idea es
      // juntar una muestra limpia para analizar despues si esas condiciones
      // aportaban. Poner en false para volver al gate completo.
      soloGammaPositivo1DTE: true,
      // Sin stop hasta la hora tope (2026-08-09, decision del usuario). El 1DTE
      // sale por TP 30% o por cierre1DTE_ET, nunca por SL. OJO: sin stop, la
      // perdida maxima de una pata es el ancho menos el credito.
      sinStop1DTE:       true,
      minShortDistPts:   25,    // piso de distancia de las cortas al spot. Con PIN la
                                // contencion a 90 min fue 100% a +-25 pts y 84% a +-20.
      maxHoldMin:        90,    // stop de TIEMPO. La contencion se midio a 90 min; un
                                // 0DTE abierto a las 11 vive hasta las 16, y para ese
                                // horizonte NO hay medicion. Se cierra dentro de la
                                // ventana que si se midio, en vez de extrapolar.
      // 25 -> 0 (2026-08-08, decision explicita del usuario: "no le pongamos limite
      // a la prima recibida por ahora"). Con delta 0.10 y ancho 5 el piso del 25%
      // exigia 1.25 pts de credito sobre 5 de ancho, que un short tan OTM casi nunca
      // paga — habria bloqueado las 3 señales del backtest y el IC seguiria en cero.
      //
      // ⚠️ Consecuencia a vigilar: TP y SL son PORCENTAJES del credito recibido
      // (tpPct 25%, slMult 1.5x). Con un credito chico esos umbrales quedan en
      // centavos y la posicion cierra por ruido. Y el perfil queda feo: arriesgar
      // ~$500 para cobrar poco. Es el precio de ver si el setup dispara; revisar
      // en cuanto haya 5-10 operaciones reales.
      minCreditoAnchoPct: 0,
      ivRankThresholdTasty: 25, // el mismo umbral en la escala de TastyTrade, para cuando Sigma se cae
      ivRankThreshold: 5,       // 2026-07-09: IV Rank por debajo de esto -> Condor de DEBITO (Long Put Condor,
                                // Vega positiva) en vez de Iron Condor de credito — vender prima barata "es
                                // operar sin ventaja" segun el playbook. IV Rank >= esto sigue siendo credito.
                                // 2026-08-09: era 25, calibrado contra el IV Rank de TastyTrade. Al pasar la
                                // fuente a Sigma (rank del VIX, no de la cadena) la escala cambia ~20 puntos
                                // hacia abajo; con 25 TODO seria debito. Ver la medicion de 3 dias en
                                // buildSPXContext. Si se vuelve a 'tastytrade', hay que volver este a 25.
      debitCondor: {
        targetDelta: 0.12,      // delta de las patas internas (vendidas) — mismo criterio que el IC de credito
        spreadWidth: 10,        // ancho ala externa (comprada) a interna (vendida), cada lado
        bodyWidth:   10,        // separacion entre las dos patas internas vendidas (el "techo plano" de ganancia)
        tpPct:       50,        // % del debito pagado — igual criterio que los debitos direccionales
        slPct:       50,
      },
    },
    // MEDIODIA (2026-09-28): Iron Butterfly de las 12:30 centrado en el promedio del
    // MVS de 12:00-12:30, alas 15, TP 20% o cierre 15:30, sin stop. La regla vive en
    // src/mediodia.js (REGLA); aca solo el interruptor.
    mediodia: {
      tradierAutoExecute: true,
    },
    // IRONBALLS (2026-11-01): copia en el sandbox las alertas de Pipe del Canal
    // Oficial de Iron Balls (WhatsApp). NACE APAGADA (en sombra: registra cada
    // alerta y su cotizacion en vivo, no opera) — norma 2, se enciende con
    // autorizacion de Guillermo. Ver POST /api/ironballs/alerta.
    ironballs: {
      tradierAutoExecute: false,
      maxEdadAlertaMin:   5,        // una alerta con mas de 5 min ya no se copia (0DTE de minutos)
      maxAbiertas:        3,        // posiciones IRONBALLS vivas a la vez
      demoTasty:          true,     // 2026-11-03: copia en la demo propia de TastyTrade (dry-run) + ntfy al abrir y cerrar
      ventanaDesdeET:     '09:31',
      ventanaHastaET:     '15:15',  // el seguro cierra a las 15:30 el dia del vencimiento
      // 2026-11-10: entradas de ALEJANDRO (foto OptionStrat del grupo Operaciones). Decisiones de Guillermo:
      // entra con la foto, 1 contrato, stop de $150 por contrato, sale con el primer "Fuera". Solo demo Tasty.
      ale: { activo: true, maxEdadFotoMin: 5 },
    },
    // Alejamiento de SMA — reversion a la media (playbook Luis Silva, Sigma Trade).
    // Pipeline independiente, parametros propios (puede ajustarse tras el curso del
    // usuario con Luis Silva, por eso todo vive en config y no hardcodeado).
    smaReversion: {
      weights: {
        // v3/v4 (2026-08-01/02): se probo un repesaje completo (alejamiento 45->35,
        // fase_weinstein/regimen_gex_dex 10->20, RSI reactivado en 15%, patron_confirmacion
        // y compas_medias_5m recortados) mas un veto angosto GEX Negativo+Alcista, tras
        // cruzar 300 reglas inductivas de videos de Luis Silva contra los 63 trades reales.
        // v5 (2026-08-02, mismo dia, a pedido explicito del usuario tras revisar todo en
        // detalle) — REVERTIDO a los porcentajes originales ("como estabamos"). RSI vuelve
        // a 0% (se sigue calculando y guardando por cada señal, para medir su correlacion
        // real con el resultado antes de decidir si algun dia debe puntuar) y el veto
        // angosto se quita del todo (regimen_gex vuelve a ser solo señal suave, nunca
        // bloquea). Los UNICOS 3 cambios que se mantienen de toda esa ronda de analisis:
        // (1) fase_weinstein se sigue midiendo en 5m, no 15m (ver mas abajo, mismo peso
        // 10% de antes); (2) la salida sigue siendo anticipada al 60% del recorrido hacia
        // la SMA8 (earlyExitPct, no cambia con este revert); (3) el fix real de la vela de
        // entrada degenerada (Tradier en vez de Yahoo para bars2m) tampoco se toca, es un
        // bug corregido, no un criterio de scoring.
        alejamiento_sma8:    45, // vuelve a 45 (2026-08-02) — revert completo del repesaje
        patron_confirmacion: 20, // vuelve a 20 (2026-08-02) — revert completo
        rsi:                 0,  // vuelve a 0 (2026-08-02) — se mide y se guarda, no puntua
        fase_weinstein:      10, // vuelve a 10 (2026-08-02) — el peso revierte, la temporalidad 5m SI se mantiene (ver calcReversionScore)
        regimen_gex:         10, // vuelve a 10 y al nombre original (2026-08-02) — sin DEX, sin veto, solo señal suave GEX+muro
        compas_medias_5m:    15, // vuelve a 15 (2026-08-02) — revert completo
      },
      minScore:    75,   // 70->80 (2026-07-08), luego 80->75 (2026-07-09) tras revisar caso real 8-jul: con tabla escalonada llegaba a 75, se bajo el piso para no perder ese tipo de entrada
      targetDelta: 0.30,
      spreadWidth: 5,    // credit spread mas angosto, acorde al hold corto (2-10 min)
      maxCandlesTimeStop: 5,  // tope duro: 5 velas de 2m (10 min) sin excepcion
      maxDailyDrawdownPct: 3.5, // circuito diario restante -- 2026-07-27: se quito el freno de 2 perdidas consecutivas (maxStopsPerDay) a pedido del usuario, para poder acumular ~100 trades reales por estrategia y medir el win rate real
      wallProximityPts:   15,  // "cerca" de un muro de gamma para la confluencia del score
      // riskPctPerTrade se quito de aca (2026-08-09): la reversion usa
      // `const contracts = 1` fijo desde el 2026-07-27, asi que este porcentaje no
      // sizeaba nada. Igual que maxStopsPerDay, que anunciaba un freno de 2 stops
      // diarios que no existe en el codigo desde esa misma fecha. Una config que
      // dice cosas que el robot no hace es peor que una incompleta: se toman
      // decisiones creyendo que hay protecciones puestas.
      tradierAutoExecute: true, // kill-switch propio, independiente de IC y direccionales
      earlyExitPct: 0.9, // 0.6->0.9 (2026-08-02, a pedido explicito del usuario -- deja solo
                         // un 10% de la distancia sin cubrir, en vez de un 40%). Originalmente
                         // (2026-08-01, citando a Luis Sigma: "salgo antecitos de que me toque
                         // la media movil 8, a la mitad de la vela") — antes el TP exigia que
                         // el precio TOQUE/CRUCE la SMA8 objetivo (100% de la distancia); ahora
                         // cierra al alcanzar este % de la distancia recorrida entre el precio
                         // de entrada y la SMA8 objetivo, sin esperar el toque completo. Caso
                         // real que lo motivo originalmente: un trade cerro en -$30 pese a "tocar"
                         // el objetivo, porque el spread ya habia
                         // perdido valor en el camino antes de que el cierre se ejecutara.
      // Piso de distancia del stop, en puntos de SPX (2026-08-08). 0 = extremo de
      // la vela, el comportamiento historico. Ver la nota larga en
      // checkAlejamientoSMA, donde se arma entryCandleLow/High.
      stopMinPts: 0,
      // Puerta de gamma (2026-08-09). Si esta en true, no se abre reversion con
      // gamma negativo, sin importar el score. Ver la nota en checkAlejamientoSMA.
      requiereGammaPositivo: false,
      // Puerta del alejamiento (2026-08-09). El estiramiento ES el setup: fuera
      // de la banda no hay trade, tenga el score que tenga. Los limites son los
      // mismos que ya usaba la banda "optimo" del check (ver spx_indicators.js).
      alejamientoEsPuerta: false,
      // Frescura de las velas de 5m con las que se decide el alejamiento
      // (2026-08-09). 420s = 7 min: una vela de 5m recien cerrada tiene hasta
      // 5 min de antiguedad por definicion, mas dos de margen. Falla CERRADA.
      maxEdadVela5Seg: 420,
      maxDesfaseVsSigmaPts: 8,
      extBandMinPct: 0.07,
      extBandMaxPct: 0.14,
      // Reversion de APERTURA (2026-09-28) — ver checkReversionApertura y
      // src/reversion_apertura.js. Apagada por defecto: si el volumen pierde el
      // config, no se enciende sola. Los valores vigentes van por POST.
      apertura: { activo: false, tradierAutoExecute: false },
    },
  }
};
function loadSPXConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(SPX_CONFIG_FILE, 'utf8'));
    // Si los pesos son los viejos (precio_ema200=15), usar defaults actualizados
    if (saved?.weights?.precio_ema200 === 15) {
      console.log('[SPX] Config antigua detectada, usando defaults Propuesta C');
      saveSPXConfig(SPX_CONFIG_DEFAULTS);
      return SPX_CONFIG_DEFAULTS;
    }
    // Migración a pesos "Peso de la Evidencia" — acotada solo a weights, para no
    // pisar trading (targetDelta/tpPct/slMult ya ajustados a mano en producción).
    if (saved?.weights && saved.weights.fase_weinstein === undefined) {
      console.log('[SPX] Pesos viejos detectados, migrando a pesos Peso de la Evidencia (minScore -> 80)');
      saved.weights = SPX_CONFIG_DEFAULTS.weights;
      saved.minScore = SPX_CONFIG_DEFAULTS.minScore; // regla de Alejandro: 3 Mundos alineados -> >80/100
      saveSPXConfig(saved);
    }
    // MACD fuera del score (2026-11-29, Guillermo: "el MACD es solo un apoyo visual"): los pesos por defecto pasaron a
    // 55/15/15/15 y MACD 0, pero producción lee los pesos GUARDADOS y seguía con 45/10/20/10/15. Se migran solo si son
    // exactamente los anteriores (un ajuste manual hecho desde "Ajustar" no se pisa).
    { const w = saved?.weights, K = ['fase_weinstein', 'regimen_institucional', 'patrones_estructurales', 'ema_10_20_alineadas', 'macd_cruce_pendiente'];
      if (w && w.fase_weinstein === 45 && w.regimen_institucional === 10 && w.patrones_estructurales === 20 && w.ema_10_20_alineadas === 10 && w.macd_cruce_pendiente === 15) {
        console.log('[SPX] Pesos 45/10/20/10 + MACD 15 -> 55/15/15/15 + MACD 0 (MACD fuera del score, 29-nov)');
        for (const k of K) w[k] = SPX_CONFIG_DEFAULTS.weights[k];
        saveSPXConfig(saved);
      } }
    // MEDIODIA (2026-09-28): misma migracion no destructiva, acotada a su clave.
    if (saved?.trading && saved.trading.mediodia === undefined) {
      console.log('[SPX] Sumando config de MEDIODIA (no existia)');
      saved.trading.mediodia = SPX_CONFIG_DEFAULTS.trading.mediodia;
      saveSPXConfig(saved);
    }
    // IRONBALLS (2026-11-01): mismo patron, acotado a su clave. Nace apagada.
    if (saved?.trading && saved.trading.ironballs === undefined) {
      console.log('[SPX] Sumando config de IRONBALLS (no existia, nace en sombra)');
      saved.trading.ironballs = { ...SPX_CONFIG_DEFAULTS.trading.ironballs };
      saveSPXConfig(saved);
    }
    // REVERSION de apertura (2026-09-28): el bloque nace APAGADO. Sin el, el
    // interruptor individual REVERSION_APERTURA respondia 500 ("no existe el
    // bloque") y el panico no tenia nada que apagar. Acotado a esa clave.
    if (saved?.trading?.smaReversion && saved.trading.smaReversion.apertura === undefined) {
      console.log('[SPX] Sumando config de la Reversion de apertura (no existia, nace apagada)');
      saved.trading.smaReversion.apertura = { ...SPX_CONFIG_DEFAULTS.trading.smaReversion.apertura };
      saveSPXConfig(saved);
    }
    // Suma el bloque de Alejamiento de SMA si no existe todavia — acotado a esa
    // sola clave, no toca ironCondor/direccionales ya ajustados en produccion.
    if (saved?.trading && saved.trading.smaReversion === undefined) {
      console.log('[SPX] Sumando config de Alejamiento de SMA (no existia)');
      saved.trading.smaReversion = SPX_CONFIG_DEFAULTS.trading.smaReversion;
      saveSPXConfig(saved);
    }
    // Suma parametros de riesgo diario (consecutivas + drawdown %) y proximidad de
    // muro a un smaReversion ya guardado que no los tenga (ajuste post-curso Luis Silva).
    // Migracion 2026-08-03: entryMode + minScoreTrasPerdida. Mismo patron no
    // destructivo que las anteriores — solo agrega las claves si faltan, sin
    // tocar el resto de la config guardada en el volumen.
    if (saved && saved.entryMode === undefined) {
      console.log('[SPX] Sumando entryMode (pullback) y minScoreTrasPerdida (90) — no existían');
      saved.entryMode = SPX_CONFIG_DEFAULTS.entryMode;
      saved.minScoreTrasPerdida = SPX_CONFIG_DEFAULTS.minScoreTrasPerdida;
    }

    if (saved?.trading?.smaReversion && saved.trading.smaReversion.maxDailyDrawdownPct === undefined) {
      console.log('[SPX] Sumando maxDailyDrawdownPct/wallProximityPts a smaReversion (no existían)');
      saved.trading.smaReversion.maxDailyDrawdownPct = SPX_CONFIG_DEFAULTS.trading.smaReversion.maxDailyDrawdownPct;
      saved.trading.smaReversion.wallProximityPts = SPX_CONFIG_DEFAULTS.trading.smaReversion.wallProximityPts;
      saveSPXConfig(saved);
    }
    // Suma minCreditoAnchoPct/ivRankThreshold/debitCondor a un ironCondor ya guardado
    // que no los tenga (Long Put Condor de debito con IV Rank bajo, 2026-07-09).
    if (saved?.trading?.ironCondor && saved.trading.ironCondor.ivRankThreshold === undefined) {
      console.log('[SPX] Sumando ivRankThreshold/minCreditoAnchoPct/debitCondor a ironCondor (no existían)');
      saved.trading.ironCondor.ivRankThreshold   = SPX_CONFIG_DEFAULTS.trading.ironCondor.ivRankThreshold;
      saved.trading.ironCondor.minCreditoAnchoPct = SPX_CONFIG_DEFAULTS.trading.ironCondor.minCreditoAnchoPct;
      saved.trading.ironCondor.debitCondor       = SPX_CONFIG_DEFAULTS.trading.ironCondor.debitCondor;
      saveSPXConfig(saved);
    }
    // Fuente del IV Rank (2026-08-09). Mismo patron no-destructivo. Se migra el
    // TRIO junto —fuente, umbral de credito y umbral del Condor— porque cambiar
    // la fuente sin mover los umbrales deja la escala descalibrada ~20 puntos y
    // vuelve todo debito en silencio, que es peor que no haber cambiado nada.
    if (saved?.trading && saved.trading.ivRankFuente === undefined) {
      console.log('[SPX] Migrando IV Rank a Sigma (umbrales 30->10 y 25->5 por el cambio de escala)');
      saved.trading.ivRankFuente       = SPX_CONFIG_DEFAULTS.trading.ivRankFuente;
      saved.trading.ivRankCredito      = SPX_CONFIG_DEFAULTS.trading.ivRankCredito;
      saved.trading.ivRankCreditoTasty = SPX_CONFIG_DEFAULTS.trading.ivRankCreditoTasty;
      if (saved.trading.ironCondor) {
        saved.trading.ironCondor.ivRankThreshold      = SPX_CONFIG_DEFAULTS.trading.ironCondor.ivRankThreshold;
        saved.trading.ironCondor.ivRankThresholdTasty = SPX_CONFIG_DEFAULTS.trading.ironCondor.ivRankThresholdTasty;
      }
      saveSPXConfig(saved);
    }
    // La config ya migrada el 2026-08-09 antes de este arreglo se quedo sin los
    // umbrales de la escala de Tasty. Sin esto, esa config queda con el respaldo
    // roto y el `??` del codigo la salva solo por casualidad.
    if (saved?.trading && saved.trading.ivRankCreditoTasty === undefined) {
      saved.trading.ivRankCreditoTasty = SPX_CONFIG_DEFAULTS.trading.ivRankCreditoTasty;
      if (saved.trading.ironCondor) {
        saved.trading.ironCondor.ivRankThresholdTasty = SPX_CONFIG_DEFAULTS.trading.ironCondor.ivRankThresholdTasty;
      }
      saveSPXConfig(saved);
    }
    // Setup por PIN (2026-08-08). Migracion no-destructiva, mismo patron: solo
    // agrega las claves nuevas si no estan, sin tocar lo que ya haya guardado en
    // el volumen de produccion (que es el que manda, no los defaults del codigo).
    // Guard POR CLAVE, no por una sola centinela. Con `if (pinMaxDistPts ===
    // undefined)` el bloque solo corria la primera vez: al agregar despues
    // minVidaMin, la centinela ya existia y la clave nueva nunca entraba al
    // volumen (el codigo caia a su default con ?? y nadie se enteraba). Mismo
    // tipo de fallo silencioso que el ATR: funciona, pero no es lo que dice.
    if (saved?.trading?.ironCondor) {
      const faltan = ['pinMaxDistPts', 'pinMaxRange30mPts', 'pinVelas', 'noAbrirDespuesET', 'cierreForzadoET', 'minShortDistPts', 'maxHoldMin', 'cierre1DTE_ET', 'soloGammaPositivo1DTE', 'sinStop1DTE']
        .filter(k => saved.trading.ironCondor[k] === undefined);
      if (faltan.length) {
        console.log(`[SPX] Sumando a ironCondor claves que faltaban: ${faltan.join(', ')}`);
        faltan.forEach(k => { saved.trading.ironCondor[k] = SPX_CONFIG_DEFAULTS.trading.ironCondor[k]; });
        saveSPXConfig(saved);
      }
    }
    // Suma los parametros de debito (Bull Call/Bear Put) si no existen todavia.
    if (saved?.trading && saved.trading.debit === undefined) {
      console.log('[SPX] Sumando config de débito direccional (no existía)');
      saved.trading.debit = SPX_CONFIG_DEFAULTS.trading.debit;
      saveSPXConfig(saved);
    }
    // Migra los pesos de smaReversion a v2 (2026-07-14): agrega compas_medias_5m
    // sin pisar el resto de la config ya ajustada en produccion (targetDelta,
    // maxStopsPerDay, etc.) — solo toca la clave `weights` de smaReversion.
    if (saved?.trading?.smaReversion && saved.trading.smaReversion.weights?.compas_medias_5m === undefined) {
      console.log('[SPX] Migrando pesos de Alejamiento de SMA a v2 (agregando compas_medias_5m)');
      saved.trading.smaReversion.weights = SPX_CONFIG_DEFAULTS.trading.smaReversion.weights;
      saveSPXConfig(saved);
    }
    // Suma riskPctPerTrade a un smaReversion ya guardado que no lo tenga (sizing
    // por riesgo real en dolares, 2026-07-14, reemplaza sizeContractsByScore).
    if (saved?.trading?.smaReversion && saved.trading.smaReversion.riskPctPerTrade === undefined) {
      console.log('[SPX] Sumando riskPctPerTrade a Alejamiento de SMA (no existía)');
      saved.trading.smaReversion.riskPctPerTrade = SPX_CONFIG_DEFAULTS.trading.smaReversion.riskPctPerTrade;
      saveSPXConfig(saved);
    }
    // Suma closeSlippageBufferPts si no existe todavia (proteccion de precio al
    // cerrar spreads direccionales, 2026-07-20 — ver nota junto a closeSpreadOrder).
    if (saved?.trading && saved.trading.closeSlippageBufferPts === undefined) {
      console.log('[SPX] Sumando closeSlippageBufferPts (no existía)');
      saved.trading.closeSlippageBufferPts = SPX_CONFIG_DEFAULTS.trading.closeSlippageBufferPts;
      saveSPXConfig(saved);
    }
    // Suma earlyExitPct a un smaReversion ya guardado que no lo tenga (salida
    // anticipada antes de tocar la SMA8 objetivo, 2026-08-01).
    if (saved?.trading?.smaReversion && saved.trading.smaReversion.earlyExitPct === undefined) {
      console.log('[SPX] Sumando earlyExitPct a Alejamiento de SMA (no existía)');
      saved.trading.smaReversion.earlyExitPct = SPX_CONFIG_DEFAULTS.trading.smaReversion.earlyExitPct;
      saveSPXConfig(saved);
    }
    // 2026-08-09: aca vivia una migracion que subia earlyExitPct de 0.6 a 0.9
    // "por unica vez" (2026-08-02). Nunca se apago: corria en CADA carga de
    // config, detectando el valor por igualdad, asi que 0.6 quedo convertido en
    // un valor imposible de fijar. Hoy el usuario pidio 0.60 y el POST se
    // aplicaba y se revertia solo, en silencio.
    //
    // Se elimina. El valor lo decide la config, no el arranque. Si en el futuro
    // hace falta otra migracion por valor, tiene que llevar un sello (una clave
    // tipo migradoEarlyExit_20260802) para no repetirse eternamente.
    // La migracion v3 vivia aca y SE ELIMINA (2026-08-24). Detectaba la AUSENCIA
    // de regimen_gex_dex para repesar a v3; la v5 de mas abajo detecta su
    // PRESENCIA para revertir. Son condiciones exactamente opuestas y entre las
    // dos cubren TODO el espacio, asi que en cada carga disparaba una u otra y
    // los pesos de la Reversion volvian a los defaults SIEMPRE.
    //
    // Fue invisible durante tres semanas porque las dos escriben los MISMOS
    // defaults: el efecto solo se nota si alguien intenta cambiar un peso. Hoy
    // se noto — POST /api/spx/config con weights devolvia 200 y los valores
    // nuevos (el endpoint responde el objeto que acaba de armar en memoria), y
    // la lectura siguiente los descartaba. Los pesos del score de la Reversion
    // eran inmodificables por API desde el 2026-08-02 y nada lo decia.
    //
    // Es exactamente lo que advierte el comentario de doce lineas mas arriba,
    // escrito el mismo dia para earlyExitPct: "si en el futuro hace falta otra
    // migracion por valor, tiene que llevar un sello para no repetirse
    // eternamente". La leccion se escribio y no se aplico a los weights.
    //
    // Quitarla es seguro: un volumen que todavia tenga el esquema v3/v4 (con
    // regimen_gex_dex) lo sigue agarrando la v5. Un volumen ya migrado no
    // necesita que nadie le toque los pesos.
    // Migra los pesos de smaReversion a v4 (2026-08-02): RSI reactivado en
    // 15%, tomado de patron_confirmacion y compas_medias_5m (ver nota v4 en
    // SPX_CONFIG_DEFAULTS). Se detecta por el valor viejo de patron_confirmacion
    // (15, el de v3) en vez de la ausencia de una clave nueva, porque v4 no
    // agrega ninguna clave -- solo reajusta valores ya existentes.
    // NOTA: esta migracion ya no puede dispararse en instalaciones nuevas (v5
    // revirtio regimen_gex_dex -> regimen_gex, ver migracion de abajo, que
    // corre primero en la practica si el volumen todavia tiene v3/v4 guardado)
    // -- se deja documentada, no se borra, por si hace falta reconstruir el
    // historial de versiones.
    if (saved?.trading?.smaReversion?.weights?.patron_confirmacion === 15 && saved.trading.smaReversion.weights?.rsi === 0) {
      console.log('[SPX] Migrando pesos de Alejamiento de SMA a v4 (RSI reactivado en 15%)');
      saved.trading.smaReversion.weights = SPX_CONFIG_DEFAULTS.trading.smaReversion.weights;
      saveSPXConfig(saved);
    }
    // Migra los pesos de smaReversion a v5 (2026-08-02, mismo dia) — REVERT
    // completo del repesaje v3/v4 a los porcentajes originales, a pedido
    // explicito del usuario tras revisar todo en detalle (ver nota completa
    // junto a SPX_CONFIG_DEFAULTS.trading.smaReversion.weights). Se detecta
    // por la PRESENCIA de regimen_gex_dex (la clave de v3/v4, que ya no existe
    // en los defaults nuevos) -- si un volumen todavia la tiene, esta en v3/v4
    // y hay que revertirlo.
    if (saved?.trading?.smaReversion?.weights?.regimen_gex_dex !== undefined) {
      console.log('[SPX] Migrando pesos de Alejamiento de SMA a v5 (revert a porcentajes originales, sin veto GEX)');
      saved.trading.smaReversion.weights = SPX_CONFIG_DEFAULTS.trading.smaReversion.weights;
      saveSPXConfig(saved);
    }
    // Migra volumen_rompimiento -> 0% (2026-07-21, ver nota junto a SPX_CONFIG_DEFAULTS.weights)
    // — acotado a esa sola clave y a fase_weinstein/macd_cruce_pendiente, no toca el resto
    // de weights ya ajustado en producción (regimen_institucional, patrones_estructurales, etc.)
    if (saved?.weights && saved.weights.volumen_rompimiento !== 0) {
      console.log('[SPX] Retirando volumen_rompimiento del score (10% -> fase_weinstein +5 / macd_cruce_pendiente +5)');
      saved.weights.volumen_rompimiento = 0;
      saved.weights.fase_weinstein = SPX_CONFIG_DEFAULTS.weights.fase_weinstein;
      saved.weights.macd_cruce_pendiente = SPX_CONFIG_DEFAULTS.weights.macd_cruce_pendiente;
      saveSPXConfig(saved);
    }
    return saved;
  } catch(e) {
    return SPX_CONFIG_DEFAULTS;
  }
}
function saveSPXConfig(cfg) { fs.writeFileSync(SPX_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8'); }

// GET /api/spx/config
app.get('/api/spx/config', (req, res) => res.json(loadSPXConfig()));

// POST /api/spx/config
app.post('/api/spx/config', (req, res) => {
  const cfg = loadSPXConfig();
  const { minScore, weights, trading } = req.body;
  if (minScore !== undefined) cfg.minScore = minScore;
  if (weights)  cfg.weights  = { ...cfg.weights,  ...weights  };
  if (trading)  cfg.trading  = { ...(cfg.trading||{}), ...trading };
  saveSPXConfig(cfg);
  res.json(cfg);
});

// ── Botón de pánico (2026-07-29, a pedido del usuario tras pausar a mano las
// 3 estrategias tras un discurso de la Fed) — pausa/reactiva TODA la
// ejecución automática en Tradier (Direccional, Iron Condor + Long Put Condor
// de débito, Alejamiento de SMA) con un solo toggle. A diferencia de
// POST /api/spx/config (merge superficial — mandar un objeto `trading`
// parcial puede borrar campos anidados que no se incluyan, ej. `ironCondor`
// completo si solo se manda `{tradierAutoExecute}`), este endpoint carga la
// config real, modifica los 3 flags in-place sobre el objeto ya completo, y
// guarda — no hay forma de que el caller pise algo por accidente, el body
// solo acepta `{enabled: true|false}`. No toca posiciones ya abiertas (esas
// siguen protegidas por sus propios monitores de TP/SL) — solo bloquea
// entradas nuevas.
// Encendido/apagado INDIVIDUAL por estrategia (2026-08-08). El boton de panico
// mueve las tres a la vez, que es lo correcto para una emergencia; esto es para
// lo otro: correr varias en paralelo y ir apagando la que no rinde.
// Los tres kill-switches ya existian, solo faltaba una superficie para tocarlos
// de a uno sin pasar por POST /api/spx/config, que hace merge superficial y
// puede borrar el resto del objeto `trading` si se manda incompleto.
const KILL_SWITCH = {
  DIRECCIONAL: cfg => cfg.trading,
  NEUTRAL:     cfg => cfg.trading.ironCondor,      // cubre 0DTE y 1DTE (comparten motor)
  REVERSION:   cfg => cfg.trading.smaReversion,
  // PREMERCADO (2026-08-25): interruptor propio a proposito. Decide una sola vez
  // al dia, entre las 10 y las 11 ET, leyendo los escenarios que el premercado
  // ya escribio esa manana -- no comparte motor con ninguna de las otras, asi
  // que apagarla no debe apagar nada mas.
  PREMERCADO:  cfg => cfg.trading.premercado,
  // MEDIODIA (2026-09-28): una entrada al dia a las 12:30, motor propio.
  MEDIODIA:    cfg => cfg.trading.mediodia,
  // REVERSION_APERTURA (2026-09-28): la reversion de apertura con gap. Su
  // interruptor vive DENTRO de smaReversion pero es independiente del de media
  // manana (REVERSION, hoy en sombra). Apagado = evalua y registra, no opera.
  REVERSION_APERTURA: cfg => cfg.trading.smaReversion?.apertura,
  // IRONBALLS (2026-11-01): las alertas de Pipe. Apagado = registra en sombra, no opera.
  IRONBALLS:   cfg => cfg.trading.ironballs,
};
app.get('/api/spx/strategies', (req, res) => {
  const cfg = loadSPXConfig();
  const out = {};
  for (const [k, sel] of Object.entries(KILL_SWITCH)) {
    const o = sel(cfg) || {};
    out[k] = o.tradierAutoExecute !== false;       // ausente = habilitado
  }
  res.json({ ok: true, estrategias: out });
});
// Estado del apagon del broker — lo lee la Torre de Control (scripts/vigilancia.py).
// Es en MEMORIA a proposito: un apagon vive minutos y el proceso que manda las
// ordenes es el mismo que lo detecta. Persistirlo obligaria a un archivo mas en el
// volumen para un dato que no sobrevive util a un reinicio.
app.get('/api/spx/apagon-broker', (req, res) => {
  res.json({ ok: true, ...apagonBroker.estado() });
});
app.post('/api/spx/strategies/:nombre', (req, res) => {
  const nombre = String(req.params.nombre || '').toUpperCase();
  const { enabled } = req.body || {};
  if (!KILL_SWITCH[nombre]) return res.status(404).json({ error: `estrategia desconocida: ${nombre}` });
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled debe ser true o false' });
  const cfg = loadSPXConfig();
  const destino = KILL_SWITCH[nombre](cfg);
  if (!destino) return res.status(500).json({ error: `no existe el bloque de config de ${nombre}` });
  destino.tradierAutoExecute = enabled;
  saveSPXConfig(cfg);
  console.log(`[SPX] ${nombre}: ejecución automática ${enabled ? 'ACTIVADA' : 'PAUSADA'}`);
  res.json({ ok: true, estrategia: nombre, enabled });
});

// ── Ejecutor del direccional: interruptor y cuenta demo (2026-11-09, ver src/ejecutor_tasty.js) ──
// GET  /api/tendencia/ejecutor            -> { modo, cuentaDemo }
// POST /api/tendencia/ejecutor {modo}     -> 'tradier' | 'tasty_demo'. 'tasty_real' se rechaza: no existe todavia.
// Cambiar de ejecutor con un trade abierto es seguro: cada registro se gestiona por SU broker (campo `broker`),
// asi que un trade de Tradier abierto antes del cambio sigue cerrandose por Tradier.
app.get('/api/tendencia/ejecutor', (req, res) => {
  try {
    res.json({ ok: true, modo: ejecutorTendencia(), cuentaDemo: cuentaDemoTendenciaActual() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/tendencia/ejecutor', (req, res) => {
  const modo = String(req.body?.modo || '');
  if (!['tradier', 'tasty_demo'].includes(modo)) {
    return res.status(400).json({ ok: false,
      error: modo === 'tasty_real' ? 'tasty_real todavía no está implementado' : 'modo debe ser tradier o tasty_demo' });
  }
  const cfg = loadSPXConfig();
  cfg.trading = cfg.trading || {};
  const antes = modoEjecutorValido(cfg.trading.ejecutorTendencia);
  cfg.trading.ejecutorTendencia = modo;
  saveSPXConfig(cfg);
  console.log(`[SPX] Ejecutor del direccional: ${antes} -> ${modo}`);
  logStrategyEvent({ strategyFamily: 'TENDENCIA', stage: 'EJECUTOR_CAMBIADO', passed: null,
    reason: `Ejecutor del direccional: ${antes} -> ${modo}` });
  res.json({ ok: true, antes, modo });
});
// ── Archivo permanente (2026-11-09, ver src/archivo.js) ──
// GET /api/archivo                    -> inventario { tipo: [{fecha, archivo, bytes, comprimido}] }
// GET /api/archivo/:tipo/:fecha       -> el dia completo en JSONL (una linea por registro), sin comprimir
// Lo usa scripts/respaldo_archivo.ps1 para la copia diaria a la PC y a MEGA.
app.get('/api/archivo', (req, res) => {
  try { res.json({ ok: true, tipos: archivo.listar() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/archivo/:tipo/:fecha', (req, res) => {
  try {
    const txt = archivo.leerDia(req.params.tipo, req.params.fecha);
    if (txt == null) return res.status(404).json({ ok: false, error: 'no hay archivo para ese tipo y fecha' });
    res.type('application/x-ndjson').send(txt);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── El premercado del dia, en el servidor (2026-11-09) ──
// El premercado se escribe en la PC (premercado_hipotesis_log.json). El freno del premercado del direccional v2
// lo necesita aca: scripts/enviar_premercado.ps1 lo sube cada manana (Tarea Bitacora_EnviarPremercado).
// Se guarda en <DATA_DIR>/premercado/<AAAA-MM-DD>.json (sobrescribe: el ultimo envio del dia manda) y en el archivo.
const PREMERCADO_DIR = path.join(DATA_DIR, 'premercado');
function premercadoDelDia(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(PREMERCADO_DIR, `${fecha}.json`), 'utf8')); }
  catch (e) { return null; }
}
app.post('/api/premercado', (req, res) => {
  try {
    const b = req.body || {};
    const pr = b.probabilidades || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || ''))) return res.status(400).json({ ok: false, error: 'falta fecha AAAA-MM-DD' });
    if (!['alcista', 'neutral', 'bajista'].every(k => Number.isFinite(Number(pr[k])))) {
      return res.status(400).json({ ok: false, error: 'probabilidades debe traer alcista, neutral y bajista numericos' });
    }
    const entrada = {
      fecha: b.fecha,
      probabilidades: { alcista: Number(pr.alcista), neutral: Number(pr.neutral), bajista: Number(pr.bajista) },
      escenarios: b.escenarios ?? null,
      niveles_clave: b.niveles_clave ?? null,
      apertura_implicita: b.apertura_implicita ?? null,
      sin_trade_d19: b.sin_trade_d19 ?? null,
      recibidoEn: new Date().toISOString(),
    };
    fs.mkdirSync(PREMERCADO_DIR, { recursive: true });
    fs.writeFileSync(path.join(PREMERCADO_DIR, `${b.fecha}.json`), JSON.stringify(entrada, null, 2), 'utf8');
    archivo.archivar('premercado', entrada);
    res.json({ ok: true, fecha: b.fecha, probabilidades: entrada.probabilidades });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/premercado/hoy', (req, res) => {
  const fecha = calendario.fechaET();
  const p = premercadoDelDia(fecha);
  res.json(p ? { ok: true, fecha, premercado: p } : { ok: false, fecha, error: 'todavia no llego el premercado de hoy' });
});

// ── Interruptor del direccional v2 (2026-11-09): freno del premercado + DIR-5 + salida TP75/SL75 ──
// GET  /api/tendencia/v2                 -> config + que diria hoy el freno del premercado
// POST /api/tendencia/v2 {activo:bool}   -> enciende o apaga los tres juntos (decision de Guillermo)
app.get('/api/tendencia/v2', (req, res) => {
  try {
    const v2 = configV2(loadSPXConfig());
    const fecha = calendario.fechaET();
    res.json({ ok: true, v2, salida: parametrosSalidaV2(v2), premercadoHoy: premercadoDelDia(fecha), fecha });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/tendencia/v2', (req, res) => {
  const { activo } = req.body || {};
  if (typeof activo !== 'boolean') return res.status(400).json({ ok: false, error: 'activo debe ser true o false' });
  const cfg = loadSPXConfig();
  cfg.trading = cfg.trading || {};
  const antes = configV2(cfg).activo;
  cfg.trading.direccionalV2 = { ...(cfg.trading.direccionalV2 || {}), activo };
  saveSPXConfig(cfg);
  console.log(`[SPX] Direccional v2: ${antes ? 'encendido' : 'apagado'} -> ${activo ? 'encendido' : 'apagado'}`);
  logStrategyEvent({ strategyFamily: 'TENDENCIA', stage: 'V2_CAMBIADO', passed: null,
    reason: `Direccional v2 (premercado + DIR-5 + TP75/SL75): ${antes} -> ${activo}` });
  res.json({ ok: true, antes, activo, v2: configV2(cfg) });
});

app.get('/api/tendencia-demo/cuenta', (req, res) => {
  try { res.json({ ok: true, ...cuentaDemoTendenciaActual() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// El boton de panico apaga TODAS las estrategias de KILL_SWITCH (2026-09-28,
// pedido del usuario: "el boton de panico debe apagar todas las estrategias").
//
// Antes tenia su propia lista a mano (direccional, IC, reversion) y cada
// estrategia nueva quedaba afuera sin que nadie lo notara: PREMERCADO nunca se
// apago con el boton, y MEDIODIA y la reversion de apertura nacieron fuera.
// Ahora recorre el mismo registro que los interruptores individuales: sumar
// una estrategia a KILL_SWITCH la mete sola en el panico.
//
// Y REACTIVAR restaura lo que habia, no enciende todo. Con interruptores
// individuales, "todo encendido" ya no es el estado normal: la reversion de
// media manana esta en sombra A PROPOSITO. Encender todo al reactivar la habria
// puesto a operar. Al pausar se guarda la foto de cada interruptor en
// `cfg.panico.estadoPrevio`; al reactivar se devuelve esa foto. Pausar dos
// veces no pisa la foto con todo apagado.
function estadoInterruptores(cfg) {
  const out = {};
  for (const [k, sel] of Object.entries(KILL_SWITCH)) {
    const o = sel(cfg);
    if (o) out[k] = o.tradierAutoExecute !== false;    // ausente = habilitado
  }
  return out;
}
app.post('/api/spx/panic', (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled debe ser true o false' });
  }
  const cfg = loadSPXConfig();
  const antes = estadoInterruptores(cfg);
  let aplicado;
  if (!enabled) {
    if (!cfg.panico?.activo) cfg.panico = { activo: true, pausadoEn: new Date().toISOString(), estadoPrevio: antes };
    aplicado = Object.fromEntries(Object.keys(antes).map(k => [k, false]));
  } else {
    // Sin foto (pausado con el boton viejo, o a mano): se enciende todo MENOS la
    // reversion de media manana, que esta en sombra por decision del 2026-09-28.
    aplicado = cfg.panico?.estadoPrevio
      || Object.fromEntries(Object.keys(antes).map(k => [k, k !== 'REVERSION']));
    delete cfg.panico;
  }
  for (const [k, on] of Object.entries(aplicado)) {
    const destino = KILL_SWITCH[k]?.(cfg);
    if (destino) destino.tradierAutoExecute = on;
  }
  saveSPXConfig(cfg);
  const lista = Object.entries(aplicado).map(([k, on]) => `${k}:${on ? 'on' : 'off'}`).join(' ');
  console.log(`[SPX] Botón de pánico: ${enabled ? 'REACTIVADO' : 'PAUSADO'} — ${lista}`);
  res.json({ ok: true, enabled, estrategias: estadoInterruptores(cfg) });
});

// GET /api/spx/panic — estado actual, para pintar el botón en el dashboard.
// "Pausado" = el boton se apreto (hay foto guardada) o todo esta apagado.
// Ya no hay "MIXTO": con interruptores individuales, tener unas encendidas y
// otras apagadas es lo normal, no una alarma.
app.get('/api/spx/panic', (req, res) => {
  const cfg = loadSPXConfig();
  const flags = estadoInterruptores(cfg);
  const todoApagado = Object.values(flags).every(v => v === false);
  const pausado = !!cfg.panico?.activo || todoApagado;
  res.json({ enabled: !pausado, mixed: false, pausadoEn: cfg.panico?.pausadoEn ?? null, flags });
});

// GET /api/spx/cotizacion-viva — diagnostico de la fuente de precio (2026-08-16).
//
// Responde, para las patas que se le pidan (o las de las posiciones abiertas si
// no se pide nada), que dice TastyTrade EN VIVO y que dice el sandbox de Tradier,
// con la edad de cada cotizacion. Es la forma de comprobar en mercado abierto que
// los monitores de salida estan decidiendo con datos de ahora y no de hace 15 min.
//
//   /api/spx/cotizacion-viva
//   /api/spx/cotizacion-viva?legs=SPXW260817P07690000,SPXW260817P07685000
//
// Solo lee. No toca ninguna posicion ni manda ninguna orden.
app.get('/api/spx/cotizacion-viva', async (req, res) => {
  try {
    let legs = String(req.query.legs || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!legs.length) {
      const abiertas = loadTradierExecutions().filter(e => e.status === 'filled' || e.status === 'submitted');
      legs = [...new Set(abiertas.flatMap(e => Object.values(e.legs || {}).filter(Boolean)))];
    }
    if (!legs.length) return res.json({ legs: [], nota: 'No hay posiciones abiertas ni ?legs= en la consulta.' });

    let vivo = null, errVivo = null;
    try { vivo = await cotizarPatasTasty(legs, { permitirParcial: true }); }
    catch (e) { errVivo = e.message.slice(0, 120); }

    let dif = {}, tr = {};
    try {
      (await tradier.getQuotes(legs)).forEach(x => {
        tr[x.symbol] = { bid: x.bid, ask: x.ask, mark: x.mark,
          edadSeg: x.tradeDate ? Math.round((Date.now() - Number(x.tradeDate)) / 1000) : null };
      });
    } catch (e) { dif.error = e.message.slice(0, 120); }

    res.json({
      at: new Date().toISOString(),
      mercadoAbierto: isMarketHours(),
      umbralEdadSeg: MAX_EDAD_COTIZACION_SEG,
      // Cual ganaria si un monitor decidiera ahora mismo.
      fuenteQueDecidiria: (vivo && vivo.edadSeg <= MAX_EDAD_COTIZACION_SEG) ? 'tasty' : 'la mas fresca de las dos',
      tasty:   vivo ? { edadSeg: vivo.edadSeg, q: vivo.q } : { error: errVivo || 'sin dato' },
      tradier: Object.keys(tr).length ? tr : dif,
      legs,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const SPX_SIGNALS_FILE = path.join(DATA_DIR, 'spx_signals.json');

function loadSPXSignals() {
  try { return JSON.parse(fs.readFileSync(SPX_SIGNALS_FILE, 'utf8')); } catch(e) { return []; }
}
function saveSPXSignals(signals) {
  fs.writeFileSync(SPX_SIGNALS_FILE, JSON.stringify(signals, null, 2), 'utf8');
}

// ── Log unificado de evaluaciones de las 3 estrategias SPX (2026-07-15) ────
// A diferencia de spx_signals.json (solo guarda cuando SI se arma la señal),
// este archivo registra CADA evaluacion de las 3 estrategias (Iron Condor/Condor
// de debito, Direccional, Alejamiento de SMA), pase o no el gate — a pedido
// explicito del usuario: "el algoritmo debe decirme porque no disparo [el trade]
// a esa hora, siempre, todos los dias, independientemente que yo lo pregunte o
// no... igual si lo disparo, porque lo hizo". Antes, un rechazo de gate solo
// dejaba un console.log (se pierde en el log stream de Railway) sin persistir
// nada — el mismo punto ciego que ya causo un bug real en el playbook
// direccional el 2026-07-08 (rechazo silencioso, sin registro). Empezo como
// spx_ic_gate_log.json (solo Iron Condor) y se generalizo el mismo dia a las
// otras 2 estrategias — renombrado antes de que tuviera ningun dato real en
// produccion (desplegado ~20min antes), sin necesidad de migracion.
const SPX_STRATEGY_LOG_FILE = path.join(DATA_DIR, 'spx_strategy_log.json');

function loadStrategyLog() {
  try { return JSON.parse(fs.readFileSync(SPX_STRATEGY_LOG_FILE, 'utf8')); } catch(e) { return []; }
}
function saveStrategyLog(log) {
  fs.writeFileSync(SPX_STRATEGY_LOG_FILE, JSON.stringify(log, null, 2), 'utf8');
}
// Cap generoso — el mas frecuente de los 3 es Alejamiento de SMA (cada 60s en
// su ventana de 4h ⇒ hasta ~240 entradas/dia); 5000 cubre ~3 semanas sin
// crecer sin control.
function logStrategyEvent(entry) {
  try {
    const log = loadStrategyLog();
    const fila = { timestamp: new Date().toISOString(), ...entry };
    log.unshift(fila);
    saveStrategyLog(log.slice(0, 5000));
    archivo.archivar('estrategia', fila);   // copia permanente: el log de arriba se recorta a 5.000
  } catch(e) { console.error('[SPX-Log] Error guardando log de estrategia:', e.message); }
}
// ── Un rechazo del broker, con apagon detras o no (2026-09-03) ─────────────
//
// Las tres estrategias tenian el MISMO catch copiado tres veces. Ahora pasan por
// aca, que ademas de registrar el setup perdido —que es lo que ya se hacia—
// pregunta si esto es un apagon del sandbox (ver src/apagon_broker.js) y avisa
// UNA sola vez por bloque, no una por intento: el 1-sep hubo 20 rechazos en 23
// minutos, y veinte notificaciones iguales se silencian, que es peor que ninguna.
//
// El registro por intento NO cambia. Cada rechazo sigue siendo su propia fila de
// ORDEN_RECHAZADA porque cada uno es un setup que la estrategia acerto y no pudo
// operar; lo unico que se suma es la marca de si cayo dentro de un apagon.
// ── La demo de TastyTrade no abrio (2026-11-09) ─────────────────────────────
// Decision de Guillermo: si el dry-run (o el precio) de TastyTrade no valida la orden, no hay trade y se avisa.
// Cada intento queda en el log (etapa DEMO_TASTY_NO_ABRIO); el ntfy sale como maximo uno cada 15 min, por la misma
// razon que el del apagon: veinte avisos iguales se silencian.
let ultimoAvisoDemoTasty = 0;
async function anotarNoAbrioDemoTasty({ familia, ctx, strikes, motivo, etapa }) {
  try {
    logStrategyEvent({ strategyFamily: familia, etTime: ctx?.etTime, stage: 'DEMO_TASTY_NO_ABRIO', passed: false,
      reason: `La demo de TastyTrade no abrio (${etapa || '?'}): ${motivo}`,
      snapshot: buildStrategySnapshot(ctx, { strikes, motivo, etapa }) });
  } catch { /* registrar el fallo no puede provocar otro */ }
  if (Date.now() - ultimoAvisoDemoTasty < 15 * 60 * 1000) return;
  ultimoAvisoDemoTasty = Date.now();
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': 'Direccional: la demo de TastyTrade no abrio', 'Priority': 'high',
                 'Tags': 'warning', 'Content-Type': 'text/plain' },
      body: `Senal ${familia} ${strikes?.shortStrike ?? '?'}/${strikes?.longStrike ?? '?'} sin abrir. ` +
            `Etapa: ${etapa || '?'}. Motivo: ${String(motivo || '').slice(0, 300)}`,
    });
  } catch (e) { console.error('[DEMO-TASTY] Error enviando ntfy:', e.message); }
}

// Cuenta demo del direccional en TastyTrade: $10.000 + P&L oficial (cadena real) - comisiones reales.
function cuentaDemoTendenciaActual() {
  const { resultadoOficial } = require('./src/pnl_oficial');
  // Fase 2: el libro Robot SPX suma el Direccional (nativo en la demo) y los gemelos del espejo (src/espejo_robot.js).
  let gemelos = [];
  try { gemelos = espejoRobot.registros(); } catch (e) { /* el espejo aún no existe al arrancar: libro sin gemelos */ }
  return cuentaDemoTendencia([...loadTradierExecutions(), ...gemelos], {
    capital: CAPITAL_DEMO_TENDENCIA,
    pnlDe: (ex) => (ex.espejo ? (ex.pnlBruto ?? null) : (resultadoOficial(ex)?.pnl ?? null)),
    hoy: calendario.fechaET(new Date()), metaDia: META_DIA_LIBRO,
  });
}

async function anotarFalloDeOrden({ familia, error, ctx, strikes }) {
  const v = apagonBroker.registrarFallo({ familia, mensaje: error.message });
  try {
    logStrategyEvent({ strategyFamily: familia, etTime: ctx?.etTime,
      stage: 'ORDEN_RECHAZADA', passed: false,
      reason: `El broker rechazo la orden: ${error.message}`,
      snapshot: buildStrategySnapshot(ctx, { strikes, error: error.message,
                                             apagonBroker: v.enApagon || undefined }) });
  } catch { /* registrar el fallo no puede provocar otro */ }

  if (!v.recienDeclarado) return;

  console.error(`[APAGON] 🔌 El sandbox de Tradier dejo de aceptar ordenes — ${v.fallos} seguidas desde ${v.desde}.`);
  try {
    logStrategyEvent({ strategyFamily: familia, etTime: ctx?.etTime,
      stage: 'APAGON_BROKER_INICIO', passed: false,
      reason: `El broker dejo de aceptar ordenes: ${v.fallos} rechazos seguidos. ` +
              'Los setups que caigan en este bloque se pierden.' });
  } catch { /* idem */ }
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': '🔌 Tradier no acepta ordenes', 'Priority': 'high',
                 'Tags': 'warning,electric_plug', 'Content-Type': 'text/plain' },
      body: `El sandbox de Tradier lleva ${v.fallos} ordenes rechazadas seguidas ` +
            `(${familia}). Mientras dure, las señales se generan y NO se ejecutan. ` +
            'Medido el 3-sep: bloques de 10 a 40 min, ~59% del horario de mercado.',
    });
  } catch(e) { console.error('[APAGON] Error enviando ntfy:', e.message); }
}

// Una orden que SI entro — cierra el apagon si habia uno y deja el saldo escrito.
function anotarOrdenAceptada({ familia, ctx }) {
  const v = apagonBroker.registrarExito();
  if (!v.seRecupero) return;
  console.log(`[APAGON] ✔ Tradier volvio a aceptar ordenes tras ${v.duracionMin} min — ${v.setupsPerdidos} setups perdidos.`);
  try {
    logStrategyEvent({ strategyFamily: familia, etTime: ctx?.etTime,
      stage: 'APAGON_BROKER_FIN', passed: true,
      reason: `El broker volvio a aceptar ordenes tras ${v.duracionMin} min. ` +
              `Costo: ${v.setupsPerdidos} setups perdidos (${v.familias.join(', ')}).`,
      snapshot: { desde: v.desde, duracionMin: v.duracionMin,
                  setupsPerdidos: v.setupsPerdidos, familias: v.familias } });
  } catch { /* idem */ }
}

// Snapshot minimo para reconstruir "por que" despues — mismos campos que ya
// usan los gates existentes, no inventa nada nuevo.
function buildStrategySnapshot(ctx, extra = {}) {
  return {
    // spotFuente/spotEdadSeg: con que precio se decidio y cuan viejo era. Sin
    // esto, medir el atraso del 2026-08-07 exigio cruzar 267 snapshots contra
    // las velas de 1m de Yahoo para inferirlo; ahora esta en el registro.
    spxPrice: ctx.spxPrice, spotFuente: ctx.spotFuente, spotEdadSeg: ctx.spotEdadSeg,
    vix: ctx.vix, ivRank: ctx.ivRank,
    // `source` y `maxPainFuente` viajan al snapshot desde el 2026-08-22.
    //
    // Sin ellos, el registro guardaba niveles sin decir de donde salieron, y las
    // dos fuentes pueden discrepar mucho: el 21-ago el max pain interno daba 7425
    // y el de Sigma 7675. Al analizar la semana despues, no habia forma de saber
    // cual se habia guardado — y la respuesta resulto ser "un hibrido": muros de
    // Sigma con max pain propio, sin que nada lo indicara.
    //
    // Un nivel sin procedencia no se puede auditar: se puede leer, creer, y sacar
    // la conclusion equivocada.
    gex: ctx.gex ? { regime: ctx.gex.regime, callWall: ctx.gex.callWall, putWall: ctx.gex.putWall,
                     gammaFlip: ctx.gex.gammaFlip, maxPain: ctx.gex.maxPain,
                     source: ctx.gex.source || null,
                     maxPainFuente: ctx.gex.maxPainFuente || null } : null,
    weinstein15m: ctx.indicators?.m15?.weinstein ? { fase: ctx.indicators.m15.weinstein.fase } : null,
    weinstein2m: ctx.indicators?.m2?.weinstein ? { fase: ctx.indicators.m2.weinstein.fase } : null,
    macd15m: ctx.indicators?.m15?.macd ? { hist: ctx.indicators.m15.macd.hist, bullish: ctx.indicators.m15.macd.bullish, bearish: ctx.indicators.m15.macd.bearish } : null,
    openingRangeRespected: ctx.openingRangeRespected,
    ...extra,
  };
}

// Chequeo de posicion abierta con doble capa (2026-07-16, tras un bug real): antes
// las 2 estrategias que comparten el slot de SPXW (Direccional e Iron Condor) solo
// confiaban en tradier.hasOpenPosition('SPXW') (positions/ordenes EN VIVO via API de
// Tradier) — un caso real mostro que esa consulta puede devolver false con una
// posicion genuinamente abierta (Direccional, ~20min despues de la entrada, sin
// poder explicar la causa exacta desde afuera — posible inconsistencia puntual del
// sandbox). Eso dejo abrir un segundo trade BEARISH mientras el primero seguia
// abierto, con un strike compartido que termino neteandose en la cuenta real y
// atascando el cierre automatico por mas de una hora, con perdida real de dinero
// (sandbox) que pudo haberse evitado. Ahora se cruza tambien contra nuestro propio
// registro local (tradier_executions.json) — no depende de una llamada externa, es
// el mismo dato que nosotros mismos escribimos al abrir cada trade, asi que no
// puede sufrir el mismo tipo de inconsistencia. Se bloquea si CUALQUIERA de las dos
// fuentes indica una posicion en curso (la mas conservadora manda). No incluye
// REVERSION (Alejamiento de SMA) a proposito — esa estrategia ya tiene su propio
// slot de exclusividad separado, ver checkAlejamientoSMA.
// 2026-08-22: si la orden de cierre YA SE MANDO, la posicion deja de bloquear.
//
// Es exactamente el arreglo que la Reversion recibio el 2026-08-09 y que aca
// quedo pendiente (el comentario del ciclo direccional ya decia "es el MISMO
// patron... aca quedo pendiente"). El monitor de salida deja status='filled' a
// proposito para que la reconciliacion pasiva complete el P&L real, y esa
// reconciliacion corre cada 5 minutos: entre el cierre y el cambio de etiqueta
// el registro local sigue diciendo que hay posicion cuando el broker ya no la
// tiene.
//
// Medido sobre el log: 61 evaluaciones en 10 dias con "Tradier dice false,
// registro local dice true". Ese es el unico sentido del desacuerdo que BLOQUEA
// de verdad, y llegaba en rachas — 31 el 11-ago, 22 el 20-ago, 8 el 21-ago.
// Justo despues de cerrar es cuando el precio suele seguir extendido, asi que el
// bloqueo caia en el peor momento.
//
// La gracia corta evita el problema opuesto: que se apilen dos posiciones por un
// cierre que todavia no llena.
const CIERRE_ENVIADO_GRACIA_SPXW_MS = 90 * 1000;

// ¿Por donde ejecuta el direccional automatico? (2026-11-09, ver src/ejecutor_tasty.js). Solo afecta a TENDENCIA:
// el clic (CLIC_TV), la Reversion, el Iron Condor y el Mediodia siguen en Tradier.
function ejecutorTendencia() {
  try { return modoEjecutorValido(loadSPXConfig()?.trading?.ejecutorTendencia); }
  catch (e) { return 'tradier'; }
}
// Un registro abierto y cerrado por la demo de TastyTrade: nunca tuvo orden en Tradier, asi que ningun proceso de
// Tradier (confirmar fill, conciliar, cancelar zombis, cierre manual por simbolos) tiene que tocarlo.
function esDemoTasty(ex) { return ex?.broker === 'tasty_demo'; }

function hasLocalOpenSPXWPosition() {
  const executions = loadTradierExecutions();
  return executions.some(e => {
    if (e.status !== 'submitted' && e.status !== 'filled') return false;
    if (e.strategyFamily === 'REVERSION') return false;
    // El IC 1DTE no se cruza con nadie, en NINGUN sentido (bug, 2026-09-10: "el
    // IC 1DTE no entra en el cruce, puede convivir sin problema"). Desde el 10-ago
    // nadie lo bloqueaba al entrar, pero vivo hasta las 10:30 del dia siguiente
    // seguia frenando al direccional y al IC 0DTE en la primera hora de sesion.
    if (e.expType === '1DTE') return false;
    // MEDIODIA tampoco (2026-09-28, decision del usuario: "no bloquea a nadie").
    if (e.strategyFamily === 'MEDIODIA') return false;
    // CLIC_TV tampoco (2026-10-12): los clics de Guillermo y el robot van por separado.
    if (e.strategyFamily === 'CLIC_TV') return false;
    // IRONBALLS tampoco (2026-11-01): copia las alertas de Pipe, no compite con el robot.
    if (e.strategyFamily === 'IRONBALLS') return false;
    if (e.closeOrderSentAt &&
        (Date.now() - new Date(e.closeOrderSentAt).getTime()) > CIERRE_ENVIADO_GRACIA_SPXW_MS) {
      return false;   // el cierre se mando hace rato: ya no cuenta como abierta
    }
    return true;
  });
}

// ¿TODO lo que Tradier tiene abierto en SPXW se explica como patas de algo que
// NO bloquea? Hoy son dos cosas: una Reversion nuestra (2026-08-09, ver el bloque
// del Iron Condor) y un IC 1DTE nuestro (2026-09-10, ver hasLocalOpenSPXWPosition).
// Se llamaba todoLoAbiertoEsReversion hasta que el 1DTE entro en la lista.
//
// Se compara contra las patas REALES, no contra un conteo: si el broker tiene
// una posicion que no figura como pata de ninguna de esas ejecuciones —una abierta
// a mano, por ejemplo— devuelve false y se bloquea. Un heuristico del tipo
// "todas mis ejecuciones abiertas son reversiones" no cubriria ese caso, porque
// una posicion manual no esta en nuestro registro.
//
// Ante cualquier fallo devuelve false: sin poder verificar, se bloquea.
async function todoLoAbiertoConvive() {
  try {
    const posList = await tradier.getPositions();
    const spxw = (posList || []).filter(p => (p.symbol || '').startsWith('SPXW'));
    if (!spxw.length) return true;                 // el broker no tiene nada que explicar

    const patasLibres = new Set();
    for (const e of loadTradierExecutions()) {
      if (e.strategyFamily !== 'REVERSION' && e.strategyFamily !== 'MEDIODIA' && e.strategyFamily !== 'CLIC_TV' &&
          e.strategyFamily !== 'IRONBALLS' && e.expType !== '1DTE') continue;
      if (e.status !== 'submitted' && e.status !== 'filled') continue;
      for (const s of Object.values(e.legs || {})) if (typeof s === 'string') patasLibres.add(s);
    }
    const huerfanas = spxw.filter(p => !patasLibres.has(p.symbol));
    if (huerfanas.length) {
      console.log(`[SPX-IC] Posiciones SPXW que no son ni de una Reversión, ni de un IC 1DTE, ni del MEDIODIA: ${huerfanas.map(p => p.symbol).join(', ')}`);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[SPX-IC] No se pudieron leer las posiciones para verificar:', e.message);
    return false;                                   // sin verificacion, se bloquea
  }
}

// ── Historial de ejecuciones en Tradier (dashboard independiente) ──
const TRADIER_EXECUTIONS_FILE = path.join(DATA_DIR, 'tradier_executions.json');
function loadTradierExecutions() {
  try { return JSON.parse(fs.readFileSync(TRADIER_EXECUTIONS_FILE, 'utf8')); } catch(e) { return []; }
}
function saveTradierExecutions(execs) {
  fs.writeFileSync(TRADIER_EXECUTIONS_FILE, JSON.stringify(execs, null, 2), 'utf8');
}

// Mutex simple para serializar el ciclo leer→modificar→guardar de tradier_executions.json.
// checkIronCondorTPSL y checkDirectionalTPSL corren cada 90s CADA UNO, de forma
// independiente, y ambos hacen varios `await` (llamadas reales a Tradier) entre su
// propia lectura y su propia escritura del archivo — si se solapan, el que termina
// segundo sobreescribe el archivo con SU copia en memoria (cargada antes de que el
// otro guardara), revirtiendo silenciosamente el cambio que el otro acababa de hacer.
// Este mutex asegura que solo una funcion este a mitad de ese ciclo a la vez.
let executionsLock = Promise.resolve();
function withExecutionsLock(fn) {
  const run = executionsLock.then(fn, fn);
  executionsLock = run.catch(() => {});
  return run;
}

// Última rejilla de GEX por strike calculada por buildSPXContext, en memoria.
// { at: epoch_ms, spxPrice, byStrike: [{strike, gex}] }. La usa el POST de
// sigma-levels para clasificar la fuerza de los muros — ver clasificarFuerzaMuro
// (src/spx.js) y FUERZA_MURO_MAX_EDAD_MS abajo. En memoria a propósito: si el
// servidor se reinicia, el primer buildSPXContext (≤30s después) la repuebla, y
// mientras tanto la fuerza sale null, que es lo correcto — nunca un valor viejo.
let ultimoGexPorStrike = null;

// Rellena la caché de arriba. La llaman DOS sitios: buildSPXContext (que ya
// arma la cadena para su propio GEX) y refrescarRejillasGex (abajo).
//
// Se guarda la rejilla de CADA vencimiento por separado porque los muros de
// Sigma son de UNO solo: el agregado de 4 le sumaría al muro la gamma de
// vencimientos que no son el suyo. El agregado queda como respaldo.
// maxPainPorVencimiento permite dar el max pain del 0DTE — el del día — en vez
// del "más cercano" a secas. calcMaxPain es O(n²) sobre ~250 strikes; por 4
// vencimientos son ~250k sumas, unos pocos ms.
function guardarRejillasGex(enrichedExps, spxPrice, byStrike, fuenteSpot = 'cadena') {
  if (!byStrike?.length) return false;
  const porVencimiento = {};
  const maxPainPorVencimiento = {};
  for (const exp of (enrichedExps || [])) {
    if (!exp.expiry) continue;
    const rejilla = gexPorStrike(exp.strikes, spxPrice);
    if (rejilla.length) porVencimiento[exp.expiry] = rejilla;
    const mp = calcMaxPain(exp.strikes || []);
    if (mp) maxPainPorVencimiento[exp.expiry] = mp;
  }
  ultimoGexPorStrike = { at: Date.now(), spxPrice, byStrike, porVencimiento, maxPainPorVencimiento };
  anotarRejillaAbs(enrichedExps, spxPrice, fuenteSpot);
  vigilarPinSombra(enrichedExps, spxPrice, fuenteSpot);
  vigilarIbAtmSombra(enrichedExps, spxPrice, fuenteSpot);
  return true;
}

// ── Registro historico de la rejilla ABSOLUTA (2026-09-08) ─────────────────
//
// POR QUE EXISTE. `ultimoGexPorStrike` es una variable en memoria que se
// sobreescribe cada 3 minutos: la rejilla por strike NUNCA se guardaba. El 8-sep
// se quiso contrastar una hipotesis del usuario —"si un strike concentra mucha
// mas gamma que los demas, el precio lo busca en el 0DTE"— y no se pudo: no habia
// ni un dia de historico. Hubo que medir con el MVS y los muros como sustitutos,
// que no es lo mismo.
//
// QUE SE GUARDA Y QUE NO. No la rejilla entera: son ~250 strikes x 4 vencimientos
// y cada 3 min serian decenas de MB al mes. Se guardan los 12 mayores por gamma
// absoluta mas los agregados, que es lo que la hipotesis necesita. Las cifras van
// en MILLONES de dolares (sufijo M en el nombre del campo) redondeadas a un
// decimal: guardar el dolar exacto triplica el fichero y ningun analisis lo pide.
//
// CADA 30 MIN, no cada 3. El open interest —de donde sale todo esto— se actualiza
// UNA VEZ AL DIA. Lo unico que se mueve intradia es el spot (entra al cuadrado) y
// la gamma por contrato. Para una relacion ENTRE strikes eso casi se cancela.
//
// LA CONFLUENCIA es la otra mitad de la hipotesis ("mas si tenemos confluencias de
// otros niveles cercanos"): cuantos de los cinco niveles de Sigma —MVS, Call Wall,
// Put Wall, Gamma Flip, Max Pain— caen a menos de 10 puntos del strike dominante.
// Se anota AQUI y no se calcula despues porque los niveles de Sigma tambien se
// mueven: reconstruirla a posteriori daria la confluencia de otro momento.
//
// BEST-EFFORT ESTRICTO. Va dentro de guardarRejillasGex, que esta en la ruta que
// decide la FUERZA de los muros que se dibujan en el grafico. Si esto falla, no
// puede tumbar eso: todo el cuerpo va en try/catch y no propaga nunca.
// Una degradacion real tiene que verse en los logs, pero el ciclo corre cada 60
// segundos: sin freno serian 400 lineas iguales por tarde y nadie las lee.
const AVISO_SPOT_RESPALDO_CADA_MS = 15 * 60 * 1000;
let ultimoAvisoSpotRespaldo = 0;
function avisarSpotDeRespaldo() {
  if (Date.now() - ultimoAvisoSpotRespaldo < AVISO_SPOT_RESPALDO_CADA_MS) return;
  ultimoAvisoSpotRespaldo = Date.now();
  console.warn('[rejilla] /api/option-chain/SPX devolvio underlyingPrice=0 —'
    + ' se usa el spot de Sigma como respaldo. La rejilla sigue viva.');
}

const REJILLA_HIST_FILE = path.join(DATA_DIR, 'rejilla_abs_historica.json');
const REJILLA_HIST_MAX_ENTRIES = 6000;      // ~14 tomas/dia x 4 vtos = ~100 dias
const REJILLA_SNAPSHOT_CADA_MS = 30 * 60 * 1000;
const REJILLA_HIST_TOP = 12;                // strikes guardados por vencimiento
const REJILLA_CONFLUENCIA_PTS = 10;         // que es "cerca" del strike dominante
let ultimaAnotacionRejilla = 0;

function loadRejillaHist() {
  try {
    const parsed = JSON.parse(fs.readFileSync(REJILLA_HIST_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
}

// Prima (al mid) de un Iron Butterfly centrado en `centro`, para varios anchos de
// ala: vende call y put del centro, compra las alas. Devuelve credito y riesgo
// maximo por contrato en dolares. null si a la cadena le falta alguna pata.
function mariposaEnStrike(strikes, centro, alas = [10, 15, 20]) {
  const en = (k) => strikes.find((s) => s.strike === k);
  const c0 = en(centro);
  if (!c0 || !(c0.call?.mark >= 0) || !(c0.put?.mark >= 0)) return null;
  const out = {};
  for (const ala of alas) {
    const arriba = en(centro + ala), abajo = en(centro - ala);
    if (!arriba || !abajo) continue;
    const credito = (c0.call.mark + c0.put.mark) - (arriba.call.mark + abajo.put.mark);
    if (!(credito > 0)) continue;
    out['a' + ala] = {
      credito: Math.round(credito * 100) / 100,          // por accion
      riesgo:  Math.round((ala - credito) * 100) / 100,   // por accion
    };
  }
  return Object.keys(out).length ? { centro, ...out } : null;
}

function anotarRejillaAbs(enrichedExps, spxPrice, fuenteSpot = 'cadena') {
  try {
    if (!(spxPrice > 1000)) return;                                  // fuera de rueda la cadena da 0
    if (!calendario.enVentanaET(9 * 60 + 30, 16 * 60)) return;       // solo sesion regular
    if (Date.now() - ultimaAnotacionRejilla < REJILLA_SNAPSHOT_CADA_MS) return;

    const niveles = loadSigmaLevelsHistory()[0] || {};
    const frescos = niveles.updatedAt
      && Date.now() - new Date(niveles.updatedAt).getTime() <= SIGMA_LEVELS_MAX_AGE_MS;
    const M = (x) => Math.round(x / 1e6 * 10) / 10;                  // dolares -> millones, 1 decimal

    const nuevas = [];
    for (const exp of (enrichedExps || [])) {
      if (!exp.expiry) continue;
      const rejilla = gexAbsPorStrike(exp.strikes, spxPrice);
      const dom = dominanciaRejilla(rejilla);
      if (!dom) continue;

      // Confluencia: niveles de Sigma pegados al strike dominante. Solo si el
      // dato de Sigma esta fresco — si no, no se inventa un cero que luego
      // pareceria "no habia confluencia" en vez de "no se sabia".
      let confluencia = null;
      if (frescos) {
        const cerca = [];
        for (const [nombre, v] of [['mvs', niveles.mvs], ['callWall', niveles.callWall],
                                   ['putWall', niveles.putWall], ['gammaFlip', niveles.gammaFlip],
                                   ['maxPain', niveles.maxPain]]) {
          if (v > 0 && Math.abs(v - dom.strike) <= REJILLA_CONFLUENCIA_PTS) cerca.push(nombre);
        }
        confluencia = cerca;
      }

      nuevas.push({
        at: new Date().toISOString(),
        expiry: exp.expiry,
        dte: exp.dte,
        spot: Math.round(spxPrice * 100) / 100,
        fuenteSpot,   // 'cadena' o 'sigma': de donde salio el precio de esta toma
        strike: dom.strike,
        totalM: M(dom.total),
        dominancia:     Math.round(dom.dominancia * 100) / 100,
        dominanciaZona: dom.dominanciaZona == null ? null : Math.round(dom.dominanciaZona * 100) / 100,
        concentracion:  Math.round(dom.concentracion * 10000) / 10000,
        segundo:        dom.segundo,
        segundoLejano:  dom.segundoLejano,
        nStrikes:       rejilla.length,
        confluencia,
        regime: frescos ? (niveles.regime || null) : null,
        top: rejilla.slice().sort((a, b) => b.total - a.total).slice(0, REJILLA_HIST_TOP)
               .map(x => ({ k: x.strike, cM: M(x.calls), pM: M(x.puts) })),
        // Prima de la mariposa centrada en el strike dominante — solo 0DTE, que
        // es donde vive la idea. Sin esto la hipotesis NO se puede backtestear:
        // el precio dice si el trade habria ido bien de direccion, pero no cuanto
        // se cobraba ni cuanto se arriesgaba, que es lo que decide si el setup
        // gana dinero. Se guardan tres anchos para no atarse a uno.
        //
        // OJO: son MARKS (medios), no bid/ask — la cadena enriquecida no trae las
        // dos puntas. Cruzar los cuatro spreads costo 15 USD el 8-sep-2026 sobre
        // 970 de credito; al leer estos datos hay que descontarlo a mano.
        fly: exp.dte === 0 ? mariposaEnStrike(exp.strikes, dom.strike) : null,
      });
    }
    if (!nuevas.length) return;

    ultimaAnotacionRejilla = Date.now();
    const hist = loadRejillaHist();
    hist.unshift(...nuevas);                                          // mas reciente primero, como sigma-levels
    fs.writeFileSync(REJILLA_HIST_FILE,
      JSON.stringify(hist.slice(0, REJILLA_HIST_MAX_ENTRIES), null, 1), 'utf8');
  } catch (e) {
    console.error('[rejilla-hist] no se pudo anotar:', e.message);
  }
}

// ── PIN por strike dominante, en MODO SOMBRA (2026-09-10) ──────────────────
//
// NO OPERA. Ver src/pin_dominante.js para la regla y el porque. Corre cada vez
// que se refresca la rejilla (≥ cada 3 min en sesion) sobre el 0DTE: apunta si
// el setup habria entrado y, desde ese momento, el precio REAL de la mariposa
// —mid y natural— hasta la salida. El registro cada 30 min de anotarRejillaAbs
// no alcanza para eso: entre toma y toma habia que interpolar con un modelo.
//
// El estado del dia (desde cuando manda el strike, la mariposa abierta) vive en
// el FICHERO y no en memoria: un despliegue a media sesion reinicia el servidor,
// y con el estado en memoria se perderia la estabilidad del dominante —la regla
// pide 30 min— o, peor, una mariposa a medio seguir.
const PIN_SOMBRA_FILE = path.join(DATA_DIR, 'pin_dominante_sombra.json');
const PIN_SOMBRA_MAX_DIAS = 250;
const PIN_SOMBRA_CADA_MS = 150 * 1000;
let ultimaVigiliaPin = 0;

function loadPinSombra() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PIN_SOMBRA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
}

// ── Sesiones para el ATR, de la propia serie de Sigma ──────────────────────
//
// No hace falta pedirle barras diarias a nadie: el historial de Sigma
// (SIGMA_LEVELS_FILE, ~10.000 lecturas de 1-2 min ≈ 16 sesiones) ya trae el spot,
// y de ahi salen maximo, minimo y cierre de cada dia. Es una aproximacion de la
// barra diaria — no la barra oficial— pero es la MISMA fuente con la que se midio
// el estudio, y no anade ninguna dependencia de red al ciclo.
//
// El dia de HOY se excluye a proposito: un ATR que incluye el rango del propio dia
// mira al futuro dentro de la sesion.
function sesionesSpxParaATR(fechaHoy) {
  const porDia = new Map();
  for (const e of loadSigmaLevelsHistory()) {
    const sello = e?.capturadoEn || e?.updatedAt;
    const spot = Number(e?.spxPrice);
    if (!sello || !(spot > 1000)) continue;
    const fecha = calendario.fechaET(new Date(sello));
    if (fecha >= fechaHoy) continue;
    const m = calendario.minutosET(new Date(sello));
    if (m < 9 * 60 + 30 || m > 16 * 60) continue;
    const d = porDia.get(fecha);
    if (!d) porDia.set(fecha, { fecha, alto: spot, bajo: spot, cierre: spot, ultimo: m });
    else {
      if (spot > d.alto) d.alto = spot;
      if (spot < d.bajo) d.bajo = spot;
      if (m >= d.ultimo) { d.cierre = spot; d.ultimo = m; }
    }
  }
  return [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
}

function vigilarPinSombra(enrichedExps, spxPrice, fuenteSpot = 'cadena') {
  try {
    if (!(spxPrice > 1000)) return;
    if (!calendario.enHorarioDeMercado()) return;
    if (Date.now() - ultimaVigiliaPin < PIN_SOMBRA_CADA_MS) return;
    const exp = (enrichedExps || []).find((e) => e.dte === 0);
    if (!exp) return;
    ultimaVigiliaPin = Date.now();

    const ahora = new Date();
    const nowIso = ahora.toISOString();
    const fecha = calendario.fechaET(ahora);
    const minET = calendario.minutosET(ahora);
    const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
    const spot = r2(spxPrice);

    const dias = loadPinSombra();
    let dia = dias.find((d) => d.fecha === fecha);
    if (!dia) {
      dia = { fecha, regla: pinDominante.REGLA, evaluaciones: 0, dominante: null,
              mejorIntento: null, ultima: null, trade: null };
      dias.unshift(dia);
    }

    const dom = dominanciaRejilla(gexAbsPorStrike(exp.strikes, spxPrice));
    if (dom && (!dia.dominante || dia.dominante.strike !== dom.strike)) {
      dia.dominante = { strike: dom.strike, desde: nowIso };
    }
    const minEstable = dia.dominante ? (Date.now() - Date.parse(dia.dominante.desde)) / 60000 : 0;
    // El ATR del dia no cambia dentro de la sesion (solo usa dias cerrados): se
    // calcula una vez y se guarda en el dia para no rehacerlo en cada evaluacion.
    if (dia.atr14 === undefined) dia.atr14 = pinDominante.calcularATR(sesionesSpxParaATR(fecha));
    const atr = dia.atr14;
    const t = dia.trade;

    if (!t) {
      const fly = dom ? pinDominante.precioMariposa(exp.strikes, dom.strike) : null;
      const ev = pinDominante.evaluarEntrada({ dom, minEstable, spot, minET, fly });
      dia.evaluaciones++;
      const lectura = {
        at: nowIso, spot, fuenteSpot, strike: dom?.strike ?? null,
        dominancia: r2(dom?.dominancia), dominanciaZona: r2(dom?.dominanciaZona),
        concentracion: dom ? Math.round(dom.concentracion * 10000) / 10000 : null,
        minEstable: Math.round(minEstable), flyMid: fly?.mid ?? null,
        // El ala principal expresada en ATR: es el numero que dice si 20 puntos hoy
        // son una apuesta ancha o estrecha. Sin ATR queda null, no un valor inventado.
        alaPrincipalEnATR: atr > 0 ? Math.round((pinDominante.REGLA.ala / atr) * 100) / 100 : null,
        checks: ev.checks, motivo: ev.motivo,
      };
      dia.ultima = lectura;
      const n = ev.checks ? Object.values(ev.checks).filter(Boolean).length : 0;
      if (!dia.mejorIntento || n > dia.mejorIntento.n) dia.mejorIntento = { n, ...lectura };

      if (ev.ok) {
        // Confluencia y regimen, como en anotarRejillaAbs: solo con Sigma fresco.
        // Se registran, no filtran — el 10-sep el regimen fue NEGATIVO.
        const niveles = getFreshSigmaLevels();
        const confluencia = niveles
          ? [['mvs', niveles.mvs], ['callWall', niveles.callWall], ['putWall', niveles.putWall],
             ['gammaFlip', niveles.gammaFlip], ['maxPain', niveles.maxPain]]
              .filter(([, v]) => v > 0 && Math.abs(v - dom.strike) <= REJILLA_CONFLUENCIA_PTS).map(([k]) => k)
          : null;
        // Una mariposa por ala: misma entrada, cada una con su credito, su objetivo
        // y su salida. La principal (REGLA.ala) es la que paso el filtro. Van las
        // FIJAS (10/15/20, v0.1) y las de ATR (0,25x y 0,5x, 2026-09-19); estas
        // ultimas no se pueden reconstruir despues —no se archiva la cadena— asi
        // que si no se piden aqui, ese dato no existe nunca.
        const aSeguir = pinDominante.REGLA.alasSeguimiento.map((a) => ({ clave: 'a' + a, ala: a, kATR: null }));
        for (const k of pinDominante.REGLA.alasATR) {
          const a = pinDominante.alaDesdeATR(atr, k);
          if (a) aSeguir.push({ clave: 'atr' + String(k).replace('.', ''), ala: a, kATR: k });
        }
        const alas = {};
        for (const { clave, ala: a, kATR } of aSeguir) {
          const f = pinDominante.precioMariposa(exp.strikes, dom.strike, a);
          if (!f) continue;
          alas[clave] = {
            ala: a, kATR, estado: 'ABIERTA', creditoMid: f.mid, creditoNatural: f.aperturaNatural,
            riesgoMaxUSD: Math.round((a - f.mid) * 100),
            ...pinDominante.nivelesDeSalida(f.mid), salida: null,
          };
        }
        dia.trade = {
          estado: 'ABIERTA', abiertoEn: nowIso, centro: dom.strike, alaPrincipal: fly.ala, spot, fuenteSpot,
          dominancia: lectura.dominancia, dominanciaZona: lectura.dominanciaZona,
          concentracion: lectura.concentracion, minEstable: lectura.minEstable,
          atr14: atr, alaPrincipalEnATR: lectura.alaPrincipalEnATR,
          regime: niveles?.regime ?? null, confluencia,
          alas, camino: [],
        };
        console.log(`[PIN-SOMBRA] ${fecha} ENTRARIA: iron fly ${dom.strike} (alas ${Object.keys(alas).join('/')}), ` +
          `spot ${spot}, dominancia ${lectura.dominancia}x, credito ala ${fly.ala} ${fly.mid}. No se opera.`);
      }
    } else if (t.estado === 'ABIERTA') {
      const punto = { at: nowIso, spot };
      for (const [k, m] of Object.entries(t.alas || {})) {
        if (m.estado !== 'ABIERTA') continue;
        const fly = pinDominante.precioMariposa(exp.strikes, t.centro, m.ala);
        const ev = pinDominante.evaluarSalida(m, { flyMid: fly?.mid ?? null, minET });
        const pnlNatural = m.creditoNatural != null && fly?.cierreNatural != null
          ? Math.round((m.creditoNatural - fly.cierreNatural) * 100) : null;
        punto[k] = { mid: fly?.mid ?? null, cierreNatural: fly?.cierreNatural ?? null, pnlMid: ev.pnlMid, pnlNatural };
        if (ev.salir) {
          m.estado = 'CERRADA';
          m.salida = { at: nowIso, motivo: ev.motivo, spot, flyMid: fly.mid, flyCierreNatural: fly.cierreNatural,
                       pnlMid: ev.pnlMid, pnlNatural };
          console.log(`[PIN-SOMBRA] ${fecha} ala ${m.ala} SALDRIA por ${ev.motivo}: P&L mid $${ev.pnlMid}, natural $${pnlNatural}.`);
        }
      }
      t.camino.push(punto);
      if (Object.values(t.alas || {}).every((m) => m.estado !== 'ABIERTA')) t.estado = 'CERRADA';
    }

    fs.writeFileSync(PIN_SOMBRA_FILE, JSON.stringify(dias.slice(0, PIN_SOMBRA_MAX_DIAS), null, 1), 'utf8');
  } catch (e) {
    console.error('[pin-sombra] no se pudo evaluar:', e.message);
  }
}

// ── Iron Butterfly ATM de mediodia, en MODO SOMBRA (2026-09-25) ────────────
//
// NO OPERA. Ver src/ib_atm_sombra.js para el porque. En cada hora candidata
// (12:00, 12:30, 13:00, 13:30 ET) abre en sombra una mariposa ATM de alas 10/15/20
// y desde ahi apunta, cada <=2,5 min, el mid y el natural de recompra hasta el
// cierre. Independiente del PIN: otra regla, otro fichero.
//
// El camino se guarda UNA vez por (centro, ala) y no por entrada: dos entradas con
// el mismo centro comparten precios, y el fichero se reescribe entero en cada
// lectura. Estado en fichero, no en memoria, por la misma razon que el PIN.
const IB_ATM_FILE = path.join(DATA_DIR, 'ib_atm_sombra.json');
const IB_ATM_MAX_DIAS = 120;
const IB_ATM_CADA_MS = 150 * 1000;
let ultimaVigiliaIbAtm = 0;

function loadIbAtmSombra() {
  try {
    const parsed = JSON.parse(fs.readFileSync(IB_ATM_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) { return []; }
}

function vigilarIbAtmSombra(enrichedExps, spxPrice, fuenteSpot = 'cadena') {
  try {
    if (!(spxPrice > 1000)) return;
    if (!calendario.enHorarioDeMercado()) return;
    if (Date.now() - ultimaVigiliaIbAtm < IB_ATM_CADA_MS) return;
    const exp = (enrichedExps || []).find((e) => e.dte === 0);
    if (!exp) return;
    const R = ibAtmSombra.REGLA;
    const ahora = new Date();
    const minET = calendario.minutosET(ahora);
    if (minET < R.entradasET[0]) return;   // antes de la primera entrada no hay nada que seguir
    ultimaVigiliaIbAtm = Date.now();

    const at = ahora.toISOString();
    const fecha = calendario.fechaET(ahora);
    const spot = Math.round(spxPrice * 100) / 100;
    const dias = loadIbAtmSombra();
    let dia = dias.find((d) => d.fecha === fecha);
    const nuevo = !dia;
    if (nuevo) dia = { fecha, regla: R, vencimiento: exp.expiry || null, entradas: [], camino: [] };

    // Abrir la(s) entrada(s) que tocan ahora
    for (const e of R.entradasET) {
      if (!ibAtmSombra.tocaAbrir(e, minET, dia.entradas.map((x) => x.entradaET))) continue;
      const centro = ibAtmSombra.centroATM(spxPrice);
      const alas = {};
      for (const a of R.alas) {
        const m = ibAtmSombra.abrirMariposa(ibAtmSombra.precioMariposa(exp.strikes, centro, a));
        if (m) alas['a' + a] = m;
      }
      // El simbolo dice si el 0DTE es el semanal (SPXW, PM) o el mensual (SPX, AM) del
      // tercer viernes, que a esta hora ya esta liquidado (README 07_pinning §7c).
      const simbolo = (exp.strikes || []).find((s) => s.strike === centro)?.call?.symbol || null;
      dia.entradas.push({ entradaET: e, abiertaEn: at, minET, spot, fuenteSpot, centro, simbolo, alas });
      console.log(`[IB-ATM-SOMBRA] ${fecha} entrada ${Math.floor(e / 60)}:${String(e % 60).padStart(2, '0')}: ` +
        `iron fly ${centro} (spot ${spot}), credito ala 15 ${alas.a15?.creditoMid ?? '—'}. No se opera.`);
    }
    // Un dia sin ninguna entrada abierta (servidor levantado despues de las 13:45) no se
    // registra: seria un camino de precios de nada.
    if (!dia.entradas.length) return;
    if (nuevo) dias.unshift(dia);

    // Precio de cada (centro, ala) abierto, una vez por lectura
    const precios = {};
    for (const en of dia.entradas) {
      for (const m of Object.values(en.alas)) {
        const clave = `${en.centro}_${m.ala}`;
        if (!(clave in precios)) precios[clave] = ibAtmSombra.precioMariposa(exp.strikes, en.centro, m.ala);
        ibAtmSombra.actualizarMariposa(m, precios[clave], { minET, at, spot });
      }
    }
    const fl = {};
    for (const [k, f] of Object.entries(precios)) fl[k] = f ? [f.mid, f.cierreNatural] : null;
    dia.camino.push([minET, spot, fl]);

    fs.writeFileSync(IB_ATM_FILE, JSON.stringify(dias.slice(0, IB_ATM_MAX_DIAS)), 'utf8');
  } catch (e) {
    console.error('[ib-atm-sombra] no se pudo evaluar:', e.message);
  }
}

// ── Ciclo propio de la rejilla (2026-09-06) ────────────────────────────────
//
// POR QUE EXISTE. La caché la llenaba SOLO buildSPXContext, y buildSPXContext lo
// llaman las estrategias dentro de SUS ventanas: el direccional 9:45-14:00 ET, la
// Reversión igual, el Iron Condor a ratos. Pero el gamma_daemon empuja al gráfico
// desde las 9:00 hasta las 16:05, y la caché caduca a los 6 minutos.
//
// O sea que entre las 9:00 y las 9:45, y otra vez desde las ~14:00 hasta el
// cierre, la caché estaba fría: el max pain caía al de Sigma y los muros salían
// SIN palabra de fuerza — casi tres horas de sesión, degradándose en silencio y
// justo en los dos tramos que más se miran, la apertura y el cierre.
//
// Se descubrió el mismo día de escribirlo, revisando de dónde salía el dato tras
// la pregunta del usuario ("max pain se dibuja con el dato calculado, ¿correcto?").
//
// Cada 3 min y no cada 30s: la rejilla sale del open interest, que se actualiza
// UNA VEZ AL DÍA. Lo único que se mueve intradía es el spot (entra al GEX al
// cuadrado), y para decidir una banda de fuerza o un strike de max pain eso no
// cambia nada en 3 minutos. Si buildSPXContext ya refrescó hace poco, no se hace
// nada: esto solo cubre los huecos, no duplica trabajo.
const REJILLA_REFRESCO_MS = 3 * 60 * 1000;

async function refrescarRejillasGex() {
  try {
    // Misma ventana que el gamma_daemon (9:00-16:05 ET, media hora antes de la
    // campana y cinco minutos despues del cierre), no la de las estrategias: lo
    // que hay que cubrir es exactamente el rango en que el daemon empuja.
    if (!calendario.enVentanaET(9 * 60, 16 * 60 + 5)) return;
    if (ultimoGexPorStrike && Date.now() - ultimoGexPorStrike.at < REJILLA_REFRESCO_MS) return;

    const r = await fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/SPX`);
    const chainJson = await r.json();
    // El spot: de la cadena si viene, y si no, del ultimo dato de Sigma.
    //
    // POR QUE HAY RESPALDO (2026-09-08). El guard era `if (!spot || spot < 1000)
    // return;` con el comentario "fuera de rueda la cadena devuelve 0". Cierto,
    // pero incompleto: /api/option-chain/SPX devuelve `underlyingPrice: 0`
    // TAMBIEN en plena sesion —medido hoy a las 15:30 ET, tres de tres, con la
    // cadena por lo demas perfecta (6 vencimientos, 250 strikes)— y SOLO para
    // SPX: NU y JBLU traian su precio en la misma llamada.
    //
    // Con el 0, esta funcion se salia en cada ciclo y la rejilla se quedaba fria
    // toda la tarde. Lo que cuelga de eso no es poco: los muros del grafico se
    // quedan SIN palabra de fuerza, el max pain dibujado cae al de Sigma en vez
    // del propio, y el registro historico de la rejilla no escribe una linea.
    //
    // Aparecio al reiniciar el servidor en un despliegue —la rejilla estaba
    // caliente a las 13:59Z y fria despues—, asi que probablemente sea una
    // suscripcion de precio que no reconecta. Da igual la causa: esto no puede
    // depender de un campo que se cae teniendo el precio bueno al lado.
    //
    // El respaldo es el spot que el daemon de gamma publica cada 2 minutos: es el
    // MISMO SPX y trae su propio sello (getFreshSigmaLevels exige <5 min, medido
    // contra `capturadoEn`, que es cuando el daemon LEYO la pantalla y no cuando
    // llego el POST — ver la nota del 2026-08-17). Si tampoco hay, ahi si se sale:
    // sin precio fiable no hay gamma en dolares que valga, y un spot viejo al
    // cuadrado es peor que no tener nada.
    let spot = chainJson.underlyingPrice;
    let fuenteSpot = 'cadena';
    if (!(spot > 1000)) {
      const nivelesSigma = getFreshSigmaLevels();
      if (nivelesSigma && nivelesSigma.spxPrice > 1000) {
        spot = nivelesSigma.spxPrice;
        fuenteSpot = 'sigma';
      }
    }
    if (!(spot > 1000)) return;
    if (fuenteSpot === 'sigma') avisarSpotDeRespaldo();

    const enrichedExps = (chainJson.expirations || []).slice(0, 4).map(exp => ({
      expiry: exp.expiry,
      dte: exp.dte,
      strikes: (exp.strikes || []).map(s => ({
        strike: s.strike,
        // bid/ask (2026-09-10): solo para el precio NATURAL de la mariposa del PIN en sombra.
        call: { delta: s.call?.delta || 0, gamma: s.call?.gamma || 0, oi: s.call?.oi || 0, mark: s.call?.mark || 0, iv: s.call?.iv || 0, bid: s.call?.bid || 0, ask: s.call?.ask || 0 },
        put:  { delta: s.put?.delta  || 0, gamma: s.put?.gamma  || 0, oi: s.put?.oi  || 0, mark: s.put?.mark  || 0, iv: s.put?.iv  || 0, bid: s.put?.bid  || 0, ask: s.put?.ask  || 0 },
      })),
    }));
    if (!enrichedExps.length) return;

    // calcGEX aquí es solo para obtener byStrike; el netGex/gammaFlip de esta
    // llamada no se usa ni se publica — de eso sigue encargándose buildSPXContext.
    const gex = calcGEX(enrichedExps, spot);
    guardarRejillasGex(enrichedExps, spot, gex.byStrike, fuenteSpot);
  } catch (e) {
    // Best-effort puro: si falla, la caché envejece y el POST de sigma-levels cae
    // a sus respaldos (max pain de Sigma, muros sin palabra). Nada que dependa de
    // dinero pasa por acá.
    console.error('[rejilla] no se pudo refrescar:', e.message);
  }
}

// GET /api/spx/context — contexto completo del mercado
// Construye el contexto de mercado completo para SPX (precio, VIX, IV Rank, GEX,
// indicadores 2m/15m/diario, rango de apertura, confluencia Weinstein). Usado tanto
// por GET /api/spx/context como por el chequeo periódico de Iron Condor.
// Ultimo contexto armado (2026-10-19). El robot lo reconstruye cada ~30 s y cuesta ~50 s armarlo; el clic (CLIC_TV /
// CLIC_REAL) lo reusa si tiene menos de 60 s, refrescando solo el precio, para que la ventana de validacion de
// Guillermo no tarde 2 minutos en aparecer.
let ultimoCtxSPX = { ts: 0, ctx: null };
let cadenaClic = { ts: 0, data: null };   // cadena 0DTE/1DTE +-250 del clic, rearmada cada 20 s (2026-10-20)
async function buildSPXContext() {
  const c = await buildSPXContextImpl();
  if (c && c.spxPrice) ultimoCtxSPX = { ts: Date.now(), ctx: c };
  return c;
}
async function buildSPXContextImpl() {
    // 1. Cadena SPX para GEX y precio
    const chainData = await tt._req('/option-chains/SPX/nested');
    const expirations = chainData.data?.items?.[0]?.expirations || [];

    // 2. Precio SPX — la fuente mas FRESCA de las dos, medida por su propio
    // sello de tiempo (ver precioSPXFresco arriba). Antes se tomaba el de
    // Tradier a ciegas, que en el sandbox llega ~16 min atrasado: con eso se
    // elegian los strikes de las tres estrategias, se evaluaba el rango de
    // apertura del Iron Condor y se congelaba entrySpx.
    const spot = await precioSPXFresco();
    // Sin fuente usable se deja en 0, NO en el 5530 de antes: 5530 es un numero
    // que parece un nivel de indice y se colaba entero hasta la seleccion de
    // strikes. Con 0 se dispara el rescate de mas abajo (underlyingPrice de la
    // cadena) y, si eso tampoco esta, no hay strike posible y la señal muere
    // sola — que es el modo de falla correcto.
    let spxPrice = spot?.price ?? 0;
    const spotFuente = spot?.fuente ?? null;
    const spotEdadSeg = spot?.edadSeg ?? null;
    // ¿El precio sirve para ABRIR? (2026-08-16). precioSPXFresco devuelve la
    // fuente mas fresca AUNQUE todas esten viejas ("se usa igual, marcada") —
    // pensado para no quedarse sin dato. Los monitores de SALIDA ya lo filtran
    // por su cuenta (spot.edadSeg <= MAX_EDAD_SPOT_SEG ? price : null) y saltean
    // el gatillo por nivel; el camino de ENTRADA no filtraba nada, asi que en el
    // escenario degradado (Sigma caida Y Yahoo caido a la vez) un precio de
    // Tradier de ~16 min podia llegar a la seleccion de strikes, a entrySpx y al
    // "aire al muro" del veto. Raro, pero es la misma clase de degradacion
    // silenciosa que ya pasó tres veces acá. Ahora viaja un flag explicito y
    // cada familia decide; no se toca spxPrice para no romper el dashboard ni
    // los calculos informativos.
    const spotFiable = spotEdadSeg != null && spotEdadSeg <= MAX_EDAD_SPOT_SEG;

    // 3. VIX — Sigma primero (2026-08-09, directriz del usuario: "creamosle a
    // sigma terminal y tomemos ese dato como opcion 1").
    //
    // No cambia el numero: el VIX de Sigma y el de Yahoo son el mismo dato del
    // CBOE. Verificado el 2026-08-09 — 14.9 y 14.9, misma marca de tiempo al
    // segundo. Lo que cambia es el modo de falla. Antes, si Yahoo no respondia,
    // el catch vacio dejaba `vix` en el 20 de la inicializacion y NADIE se
    // enteraba: 20 es exactamente el umbral de `isCredit = ... || vix > 20`, o
    // sea el peor valor posible para un respaldo mudo (mismo error que ya nos
    // costo semanas con el IV Rank clavado en 30).
    let vix = null, vixFuente = null;
    const nivelesVix = getFreshSigmaLevels();
    if (nivelesVix?.vix != null) { vix = nivelesVix.vix; vixFuente = 'sigma'; }
    if (vix == null) {
      try {
        const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?interval=1d&range=1d',
          { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const j = await r.json();
        const p = parseFloat(j.chart?.result?.[0]?.meta?.regularMarketPrice);
        if (p > 0) { vix = p; vixFuente = 'yahoo'; }
      } catch(e) { console.error('[SPX] VIX de Yahoo fallo:', e.message); }
    }
    if (vix == null) {
      vix = 20; vixFuente = 'respaldo_fijo';
      console.error('[SPX] ⚠️ Sin VIX de ninguna fuente — se usa 20, que es el umbral de decision. Revisar.');
    }

    // 4. IV Rank SPX desde TastyTrade
    //
    // Fix 2026-08-04 (bug conocido desde el 2026-07-10, ya documentado en
    // CLAUDE.md, corregido recien ahora a pedido del usuario: "el iv rank es una
    // variable fundamental").
    //
    // El endpoint viejo (/market-data/volatility?symbols[]=) devuelve 404 —
    // confirmado en vivo otra vez hoy. El catch vacio lo tapaba y caia SIEMPRE al
    // 30 fijo, asi que `ctx.ivRank` valia exactamente 30 desde que existe. Dos
    // consecuencias reales, no teoricas:
    //   - `isCredit = ivRank > 30 || vix > 20` (src/spx.js): 30 > 30 es FALSO
    //     siempre, o sea que la decision credito/debito venia gobernada solo por
    //     el VIX. Caso real de hoy: IV Rank real 33.5% (daba credito) y el
    //     sistema armo un DEBITO porque el VIX estaba en 16.
    //   - `useDebit = ivRank < 25` (Iron Condor): 30 < 25 es FALSO siempre, o sea
    //     que el Long Put Condor de debito nunca se disparo por esta via.
    // Que el valor de respaldo fuera 30 — exactamente el umbral de decision — es
    // lo peor que podia ser: no "neutral", sino justo el borde.
    //
    // Bonus del mismo bloque: `parseFloat(x || 30) * 100` habria dado 3000 si el
    // campo faltaba, porque multiplicaba el respaldo tambien.
    //
    // Endpoint correcto: /market-metrics?symbols=X (coma, no array), campo
    // implied-volatility-index-rank (decimal 0-1). Mismo que ya usaba bien el
    // screener de la Rueda desde el 2026-07-10.
    //
    // Ante fallo queda en null, no en un numero inventado: los dos consumidores
    // ya tratan null como "sin dato" (useDebit exige != null; `null > 30` es
    // falso y cae al VIX). Y el error se loguea — el catch mudo es la razon por
    // la que esto paso semanas sin que nadie lo notara.
    let ivRankTasty = null;
    try {
      const mktData = await tt._req('/market-metrics?symbols=SPX');
      const raw = mktData.data?.items?.[0]?.['implied-volatility-index-rank'];
      if (raw != null) ivRankTasty = Math.round(parseFloat(raw) * 100);
      else console.error('[SPX] market-metrics respondió sin implied-volatility-index-rank para SPX');
    } catch(e) {
      console.error('[SPX] No se pudo leer el IV Rank de SPX:', e.message);
    }

    // IV Rank de Sigma — rank del VIX contra su rango de 252 ruedas.
    //
    // OJO, y esta es la parte que hay que mirar: NO es el mismo numero que el de
    // TastyTrade y no hay forma de que lo sea. Tasty rankea el IV index de la
    // CADENA del SPX; esto rankea el VIX. Medido contra los unicos 3 dias con
    // dato valido de Tasty (del 30-jul al 4-ago el IV Rank estaba clavado en 30
    // por el bug ya documentado, asi que esos dias no sirven para comparar):
    //
    //     2026-08-05   Tasty 35   Sigma 13   dif -22
    //     2026-08-06   Tasty 30   Sigma 10   dif -20
    //     2026-08-07   Tasty 28   Sigma  8   dif -20
    //
    // El desfase es consistente (~20 puntos) pero son TRES DIAS. Por eso los
    // umbrales se mudan a la escala de Sigma en vez de dejarse en 25/30, que en
    // la escala nueva no se alcanzarian nunca y volverian todo debito en silencio.
    // Con 5 y 10 los tres dias se reproducen exactos. Revisar cuando haya mas.
    let ivRankSigma = null;
    if (nivelesVix?.vix != null && nivelesVix.vix52High != null && nivelesVix.vix52Low != null
        && nivelesVix.vix52High > nivelesVix.vix52Low) {
      ivRankSigma = Math.round(
        (nivelesVix.vix - nivelesVix.vix52Low) / (nivelesVix.vix52High - nivelesVix.vix52Low) * 100);
    }

    // Interruptor de vuelta atras sin deploy: si el IV Rank de Sigma resulta no
    // servir, se pone 'tastytrade' en la config y listo.
    const cfgIv = loadSPXConfig()?.trading || {};
    const ivRankFuenteCfg = cfgIv.ivRankFuente ?? 'sigma';
    let ivRank, ivRankFuente;
    if (ivRankFuenteCfg === 'sigma' && ivRankSigma != null) { ivRank = ivRankSigma; ivRankFuente = 'sigma'; }
    else if (ivRankTasty != null) { ivRank = ivRankTasty; ivRankFuente = 'tastytrade'; }
    else { ivRank = ivRankSigma; ivRankFuente = ivRankSigma != null ? 'sigma' : null; }
    // EL UMBRAL SIGUE A LA FUENTE, no a la config (2026-08-09, encontrado en la
    // auditoria previa a la apertura). Antes el umbral era un valor fijo de
    // config y eso rompia el respaldo: con Sigma caido el IV Rank vuelve a
    // TastyTrade —bien— pero se comparaba contra 10, que es la escala de Sigma.
    // Caso real medido contra produccion: Tasty 27 contra 10 daba CREDITO,
    // cuando con la calibracion correcta (27 contra 30) daba DEBITO. O sea que
    // el respaldo invertia la decision en silencio, que es justo el modo de
    // falla que este cambio venia a eliminar.
    const ivRankCredito = ivRankFuente === 'tastytrade'
      ? (cfgIv.ivRankCreditoTasty ?? 30)
      : (cfgIv.ivRankCredito ?? 10);
    console.log(`[SPX] IV Rank ${ivRank ?? 'sin dato'} (fuente: ${ivRankFuente || 'ninguna'}, ` +
      `umbral credito ${ivRankCredito}) — sigma ${ivRankSigma ?? '—'} / tasty ${ivRankTasty ?? '—'} ` +
      `· VIX ${vix} (${vixFuente})`);

    // 5. Calcular GEX
    // Necesitamos precios/greeks de la cadena — usar los que ya vienen en nested
    const allStrikes = [];
    for (const exp of expirations.slice(0, 4)) {
      for (const s of (exp.strikes || [])) {
        allStrikes.push(s.call, s.put);
      }
    }

    // Usar cadena interna /api/option-chain/SPX que ya tiene gamma/oi correctos
    let enrichedExps = [];
    try {
      const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX`);
      const chainJson = await chainRes.json();
      // Actualizar spxPrice si vino como 0
      if (!spxPrice || spxPrice < 1000) spxPrice = chainJson.underlyingPrice || spxPrice;
      enrichedExps = (chainJson.expirations || []).slice(0, 4).map(exp => ({
        expiry: exp.expiry,
        dte:    exp.dte,
        strikes: (exp.strikes || []).map(s => ({
          strike: s.strike,
          call: {
            delta: s.call?.delta || 0,
            gamma: s.call?.gamma || 0,
            oi:    s.call?.oi    || 0,
            mark:  s.call?.mark  || 0,
            iv:    s.call?.iv    || 0, // necesario para el sweep de Gamma Flip (calcGammaFlipSweep)
            bid:   s.call?.bid   || 0, // bid/ask: precio NATURAL de la mariposa del PIN en sombra
            ask:   s.call?.ask   || 0,
          },
          put: {
            delta: s.put?.delta || 0,
            gamma: s.put?.gamma || 0,
            oi:    s.put?.oi    || 0,
            mark:  s.put?.mark  || 0,
            iv:    s.put?.iv    || 0,
            bid:   s.put?.bid   || 0,
            ask:   s.put?.ask   || 0,
          },
        }))
      }));
    } catch(e) {
      console.error('[SPX] Error obteniendo cadena para GEX:', e.message);
    }

    // 6. GEX
    const gex = calcGEX(enrichedExps, spxPrice);
    // Max Pain — se calcula por vencimiento (no agregado como el GEX), usamos el más cercano (0DTE)
    gex.maxPain = calcMaxPain(enrichedExps[0]?.strikes || []);

    // Rejilla de GEX por strike, guardada aparte para que POST /api/spx/sigma-levels
    // pueda decir cuántos dólares de gamma hay en los muros que manda el daemon
    // (2026-09-06, ver clasificarFuerzaMuro en src/spx.js). Se cachea en vez de
    // recalcularse en el POST porque el POST entra cada 2 min y armar la cadena
    // cuesta una llamada a /api/option-chain/SPX — buildSPXContext ya corre cada
    // 30s durante el mercado, así que el dato nunca está viejo cuando importa.
    // NO va dentro del objeto de respuesta de /api/spx/context: son ~250 strikes
    // por lectura y ese endpoint lo consume el frontend.
    // Se guarda además la rejilla de CADA vencimiento por separado: los muros de
    // Sigma son de UNO solo (el campo `expiry` que manda el daemon) y el
    // agregado de 4 le sumaría al muro la gamma de vencimientos que no son el
    // suyo — ver gexPorStrike en src/spx.js. El agregado queda como respaldo
    // para cuando el daemon no manda expiry o el vencimiento no está en la
    // cadena (feriado, cadena corta).
    // maxPainPorVencimiento (2026-09-06): el max pain calculado POR VENCIMIENTO,
    // para poder dar el del MISMO vencimiento que reporta Sigma en vez del del
    // más cercano a secas. Ver el bloque de max pain propio en el POST de
    // sigma-levels para el porqué. calcMaxPain es O(n²) sobre ~250 strikes; por
    // 4 vencimientos son ~250k operaciones de suma cada 30s, medido en unos
    // pocos ms — no justifica cachearlo aparte ni recortarlo.
    guardarRejillasGex(enrichedExps, spxPrice, gex.byStrike);
    delete gex.byStrike;

    // 7. Indicadores técnicos — diario y 15m
    let indicators = { daily: {}, m15: {}, spy: {} };
    try {
      // Diario SPX
      const rD = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=1d&range=1y',
        { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const jD = await rD.json();
      const closesD = jD.chart?.result?.[0]?.indicators?.quote?.[0]?.close?.filter(v => v != null) || [];
      if (closesD.length >= 50) {
        const price = closesD[closesD.length - 1];
        const ema10D  = calcEMA(closesD, 10);
        const ema20D  = calcEMA(closesD, 20);
        const ema50D  = calcEMA(closesD, 50);
        const ema200D = calcEMA(closesD, 200);
        indicators.daily = {
          price, ema10: ema10D, ema20: ema20D, ema50: ema50D, ema200: ema200D,
          ext10:  priceExtension(price, ema10D),
          ext20:  priceExtension(price, ema20D),
          ext50:  priceExtension(price, ema50D),
          ext200: priceExtension(price, ema200D),
          macd:   calcMACD(closesD),
        };
      }

      // Función Weinstein: Fase 2 (alcista) o Fase 4 (bajista) o indeterminado
      function calcWeinstein(closes) {
        if (!closes || closes.length < 30) return { fase: null, label: '—' };
        const price = closes[closes.length - 1];
        const ema10 = calcEMA(closes, 10);
        const ema20 = calcEMA(closes, 20);
        const ema30 = calcEMA(closes, Math.min(30, closes.length));
        // Fase 2: precio > EMA20, EMA10 > EMA20, EMAs subiendo
        const ema10prev = calcEMA(closes.slice(0, -1), 10);
        const ema20prev = calcEMA(closes.slice(0, -1), 20);
        const ema10Rising = ema10 > ema10prev;
        const ema20Rising = ema20 > ema20prev;
        if (price > ema20 && ema10 > ema20 && ema20Rising) return { fase: 2, label: 'Fase 2 ▲', price, ema10, ema20 };
        // Fase 4: precio < EMA20, EMA10 < EMA20, EMAs bajando
        if (price < ema20 && ema10 < ema20 && !ema20Rising) return { fase: 4, label: 'Fase 4 ▼', price, ema10, ema20 };
        // Fase 1: precio cerca EMA20, EMAs planas (acumulación)
        if (price >= ema20 * 0.99 && price <= ema20 * 1.01) return { fase: 1, label: 'Fase 1 ◆', price, ema10, ema20 };
        // Fase 3: precio sobre EMA20 pero EMAs divergiendo (distribución)
        return { fase: 3, label: 'Fase 3 ●', price, ema10, ema20 };
      }

      // 15m SPX (últimos 5 días). Yahoo se mantiene para fractal15m/POC/ATR (necesitan
      // volumen, que Tradier no reporta para el índice SPX — siempre 0) — pero el array
      // de cierres que alimenta calcWeinstein/calcMACD ahora sale de Tradier primero
      // (2026-07-24, ver nota en la sección de spxPrice de arriba), con Yahoo como
      // respaldo si Tradier falla o no trae suficientes barras.
      // SIGMA PRIMERO (2026-08-09) — de aca salen MACD, Weinstein, ATR, fractales
      // y el rango de apertura del marco de 15m. Yahoo queda de respaldo.
      let j15 = serieComoYahoo(SIGMA_VELAS15M_FILE, 15 * 60 * 1000, { minVelas: 60, maxEdadSeg: 1800 });
      let fuente15 = 'sigma';
      if (!j15) {
        fuente15 = 'yahoo';
        const r15 = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=15m&range=5d',
          { headers: { 'User-Agent': 'Mozilla/5.0' } });
        j15 = await r15.json();
      }
      const q15 = j15.chart?.result?.[0]?.indicators?.quote?.[0] || {};
      let closes15 = (q15.close || []).filter(v => v != null);
      try {
        // Tradier + cola de Yahoo (2026-08-04) — antes era solo Tradier, que en
        // sandbox llega ~15 min atrasado. Ver fetchBarsSPXFrescas.
        const tCloses15 = (await fetchBarsSPXFrescas('15min')).map(b => b.close).filter(v => v != null);
        // Solo si la serie NO vino de Sigma: pisarla con la mezcla Tradier+Yahoo
        // dejaria los cierres de una fuente y los high/low de otra, dentro del
        // mismo calculo. Es justo el cruce que este cambio viene a eliminar.
        if (fuente15 !== 'sigma' && tCloses15.length >= 30) closes15 = tCloses15;
      } catch(eT15) { console.error('[SPX] Tradier 15m error, usando Yahoo:', eT15.message); }
      if (closes15.length >= 30) {
        const price15 = closes15[closes15.length - 1];
        const ema10_15  = calcEMA(closes15, 10);
        const ema20_15  = calcEMA(closes15, 20);
        indicators.m15 = {
          price: price15, ema10: ema10_15, ema20: ema20_15,
          ext10: priceExtension(price15, ema10_15),
          ext20: priceExtension(price15, ema20_15),
          macd:  calcMACD(closes15),
          weinstein: calcWeinstein(closes15),
        };
      }

      // Fractal (Williams, 5 barras) sobre 15m — el nivel que realmente invalida
      // la tesis direccional segun el playbook (el de 2m es solo para timing de
      // entrada, tiene mucho ruido para usarse como stop). Mismo array de la
      // llamada 15m de arriba, solo que aca usamos high/low en vez de close.
      {
        const highs15 = q15.high || [], lows15 = q15.low || [];
        let lastFractalLow15 = null, lastFractalHigh15 = null;
        // Historial de fractales confirmados (no solo el ultimo) — necesario para
        // detectar patrones Higher-Low/Lower-High (patrones_estructurales del score)
        const fractalLowsHistory15 = [], fractalHighsHistory15 = [];
        for (let i = 2; i < highs15.length - 2; i++) {
          if (highs15[i] == null || lows15[i] == null) continue;
          const isHigh = highs15[i] > highs15[i-1] && highs15[i] > highs15[i-2] && highs15[i] > highs15[i+1] && highs15[i] > highs15[i+2];
          const isLow  = lows15[i]  < lows15[i-1]  && lows15[i]  < lows15[i-2]  && lows15[i]  < lows15[i+1]  && lows15[i]  < lows15[i+2];
          if (isHigh) { lastFractalHigh15 = highs15[i]; fractalHighsHistory15.push(+highs15[i].toFixed(2)); }
          if (isLow)  { lastFractalLow15  = lows15[i];  fractalLowsHistory15.push(+lows15[i].toFixed(2)); }
        }
        indicators.fractal15m = {
          low:  lastFractalLow15  != null ? +lastFractalLow15.toFixed(2)  : null,
          high: lastFractalHigh15 != null ? +lastFractalHigh15.toFixed(2) : null,
          lowsHistory:  fractalLowsHistory15.slice(-3),
          highsHistory: fractalHighsHistory15.slice(-3),
        };
      }

      // POC (Point of Control) de sesion en 15m — playbook Alejandro, ancla
      // estructural de salida junto al Fractal 15m. Sesion completa de HOY
      // (ET), reinicia cada dia — NO usa closes15 (filtrado, indices
      // desalineados con ts15/highs15/vols15), usa q15.close crudo alineado.
      {
        const ts15 = j15.chart?.result?.[0]?.timestamp || [];
        const rawHighs15 = q15.high || [], rawLows15 = q15.low || [];
        const vols15 = q15.volume || [];
        const rawCloses15 = q15.close || [];
        const todayET15 = new Date().toLocaleString('en-CA', { timeZone: 'America/New_York' }).slice(0, 10);
        const bars15hoy = [];
        for (let i = 0; i < ts15.length; i++) {
          if (rawHighs15[i] == null || rawLows15[i] == null || rawCloses15[i] == null) continue;
          const barET = new Date(ts15[i] * 1000).toLocaleString('en-CA', { timeZone: 'America/New_York' }).slice(0, 10);
          if (barET !== todayET15) continue;
          bars15hoy.push({ high: rawHighs15[i], low: rawLows15[i], close: rawCloses15[i], volume: vols15[i] });
        }
        indicators.poc15m = calcPOC(bars15hoy);

        // ATR(15m) — usado para exigir una distancia minima entre la entrada y el
        // Fractal/POC que actua de stop tecnico (ver mas abajo, donde se congelan
        // signal.fractalLevel/pocLevel). Caso real que lo origino (2026-07-23): 5
        // trades del mismo dia con el Fractal a 0.65x-1.14x ATR de la entrada --
        // una sola vela de retroceso bastaba para tocar el stop.
        //
        // ⚠️ VENTANA RODANTE, NO LA SESION DE HOY (corregido 2026-08-08). Se
        // calculaba sobre `bars15hoy`, y un ATR de 14 periodos necesita 15 velas
        // de 15 min: no existia hasta las ~13:15 ET. La ventana del direccional es
        // 9:45-14:00 ET, asi que durante casi toda la franja operable `atr15m`
        // valia null — y el guard de abajo es `if (atr15m != null && ...)`, o sea
        // que el piso NUNCA se aplico. Medido: los 10 stops tecnicos de la muestra
        // fiable dispararon todos antes de las 13:00 ET, con el POC a 2.6-5.4 pts
        // de la entrada; realizaron -$295 donde mantenerlos daba +$990.
        //
        // El POC sigue usando bars15hoy a proposito: es un concepto de SESION y
        // debe reiniciar cada dia. El ATR no — mide volatilidad, y la de ayer
        // sigue siendo informativa a las 9:45 de hoy.
        const bars15rolling = [];
        for (let i = 0; i < ts15.length; i++) {
          if (rawHighs15[i] == null || rawLows15[i] == null || rawCloses15[i] == null) continue;
          bars15rolling.push({ high: rawHighs15[i], low: rawLows15[i], close: rawCloses15[i] });
        }
        const atr15arr = calcATR(bars15rolling, 14);
        indicators.atr15m = atr15arr.length ? atr15arr[atr15arr.length - 1] : null;
      }

      // 2m SPX (últimos 5 dias, no solo hoy) — marco de ejecución fina.
      // range=1d se quedaba corto: calcWeinstein necesita 30 barras y con
      // solo el dia de hoy no hay suficientes hasta ~60 min despues de abrir
      // (9:30-10:30am ET), justo dentro de la ventana operativa (9:45am+) —
      // el gate quedaba en null/false las primeras horas de cada sesion sin
      // que hubiera realmente falta de confluencia, solo falta de historia.
      try {
        // SIGMA PRIMERO (2026-08-09), mismo criterio que el bloque de 15m.
        let j2 = serieComoYahoo(SIGMA_VELAS2M_FILE, 2 * 60 * 1000, { minVelas: 80, maxEdadSeg: 300 });
        let fuente2 = 'sigma';
        if (!j2) {
          fuente2 = 'yahoo';
          const r2 = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=2m&range=5d',
            { headers: { 'User-Agent': 'Mozilla/5.0' } });
          j2 = await r2.json();
        }
        const result2 = j2.chart?.result?.[0];
        // Yahoo se mantiene para rango de apertura/fractal2m (necesitan highs2/
        // lows2/opens2 alineados con result2) — pero el array de cierres que
        // alimenta calcWeinstein/calcMACD sale de Tradier primero (2026-07-24,
        // misma razon que el bloque 15m de arriba).
        let closes2 = result2?.indicators?.quote?.[0]?.close?.filter(v => v != null) || [];
        // bars2mTradier (2026-08-02, fix real): antes bars2m (Camino A + TODO lo
        // que usa Alejamiento de SMA -- alejamiento_sma8, RSI, patrones, y
        // entryCandleLow/High, el nivel del stop) se armaba siempre desde Yahoo.
        // Bug encontrado analizando graficamente los 63 trades reales: la ULTIMA
        // vela que devuelve Yahoo (la que todavia se esta formando en el momento
        // del fetch) viene con Open=High=Low=Close IDENTICOS -- confirmado en
        // vivo, y confirmado que afectaba al 100% (63/63) de las ejecuciones
        // reales. Eso dejaba entryCandleLow/entryCandleHigh fijado en un solo
        // precio en vez de un rango real, haciendo que PRECIO_INVALIDACION
        // disparara con cualquier micro-movimiento en contra -- stop mucho mas
        // sensible de lo que el diseño (base de la vela de entrada) pretendia.
        // Fix: reusar el mismo fetch de Tradier (bróker real donde se ejecutan
        // los trades, ya se llamaba para closes2) trayendo Open/High/Low
        // completos, no solo Close -- una fuente menos (Yahoo solo queda de
        // respaldo si Tradier no responde), y son velas ya liquidadas por el
        // propio bróker, no un placeholder de la vela en curso.
        let bars2mTradier = null;
        // Velas 2m OHLC de Sigma — se resuelven UNA sola vez por ciclo y las
        // consumen los dos bloques de abajo (el ATR de 2m y bars2m). Pedirlas
        // dos veces podria devolver series distintas si el daemon escribe el
        // archivo en el medio, y dejaria el ATR y el patron de entrada de la
        // Reversion mirando velas diferentes. 50 velas: Camino A exige 35 y la
        // Reversion 25, asi que deja margen real sobre el mas exigente.
        const s2ohlc = velas2mDeSigma({ minVelas: 50 });
        try {
          // Tradier + cola de Yahoo (2026-08-04) — antes era solo Tradier, que en
          // sandbox llega ~15 min atrasado. El filtro `high !== low` de abajo
          // sigue cubriendo la vela en curso de Yahoo (O=H=L=C), aunque
          // fetchBarsSPXFrescas ya la descarta por antigüedad.
          const tBars2 = await fetchBarsSPXFrescas('2min');
          const tCloses2 = tBars2.map(b => b.close).filter(v => v != null);
          if (fuente2 !== 'sigma' && tCloses2.length >= 20) closes2 = tCloses2;
          const tBarsOhlc = tBars2.filter(b => b.high != null && b.low != null && b.close != null && b.high !== b.low);
          if (tBarsOhlc.length >= 20) {
            bars2mTradier = tBarsOhlc.map(b => ({ high: b.high, low: b.low, close: b.close, open: b.open ?? null }));
          }
        } catch(eT2) { console.error('[SPX] Tradier 2m error, usando Yahoo:', eT2.message); }
        if (closes2.length >= 20) {
          const price2 = closes2[closes2.length - 1];
          const ema10_2 = calcEMA(closes2, 10);
          const ema20_2 = calcEMA(closes2, 20);
          indicators.m2 = {
            price: price2, ema10: ema10_2, ema20: ema20_2,
            ext10: priceExtension(price2, ema10_2),
            ext20: priceExtension(price2, ema20_2),
            macd:  calcMACD(closes2),
            weinstein: calcWeinstein(closes2),
          };
          // ATR de 2m (2026-08-04) — lo necesita el trailing por puntos de SPX,
          // que congela este valor al entrar (ver entryAtr2m). Necesita velas
          // OHLC reales: el camino de respaldo de Yahoo solo trae cierres.
          //
          // Sigma primero (2026-08-16), igual que bars2m mas abajo — si no,
          // quedaba el unico indicador de 2m calculado sobre otra fuente que el
          // resto de la serie (ver s2ohlc, resuelto una sola vez arriba).
          const barsOhlc2m = s2ohlc?.bars || bars2mTradier;
          if (barsOhlc2m && barsOhlc2m.length >= 20) {
            const atr2arr = calcATR(barsOhlc2m, 14);
            indicators.atr2m = atr2arr.length ? atr2arr[atr2arr.length - 1] : null;
          }
        }

        // Rango de apertura 9:30-10:00 ET — para la ventana Iron Condor de las 10am.
        // IMPORTANTE: ahora que el fetch trae 5 dias (no solo hoy), hay que filtrar
        // tambien por fecha ET de HOY — si no, se mezclaria el rango de apertura
        // de hoy con el de dias anteriores.
        const ts2    = result2?.timestamp || [];
        const highs2 = result2?.indicators?.quote?.[0]?.high || [];
        const lows2  = result2?.indicators?.quote?.[0]?.low  || [];
        // Open2 (2026-07-23): Yahoo ya lo trae en el mismo objeto, antes se descartaba --
        // hace falta para medir el cuerpo real de una vela (Vela Tiburon, ver sma_reversion.js).
        const opens2 = result2?.indicators?.quote?.[0]?.open || [];
        const todayET = new Date().toLocaleString('en-CA', { timeZone: 'America/New_York' }).slice(0, 10);
        let orHigh = -Infinity, orLow = Infinity;
        for (let i = 0; i < ts2.length; i++) {
          if (highs2[i] == null || lows2[i] == null) continue;
          const d = new Date(ts2[i] * 1000);
          const dateET = d.toLocaleString('en-CA', { timeZone: 'America/New_York' }).slice(0, 10);
          if (dateET !== todayET) continue;
          const etStr = d.toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit' });
          const [hh, mm] = etStr.split(':').map(Number);
          const mins = hh * 60 + mm;
          if (mins >= 9 * 60 + 30 && mins < 10 * 60) {
            if (highs2[i] > orHigh) orHigh = highs2[i];
            if (lows2[i]  < orLow)  orLow  = lows2[i];
          }
        }
        if (orHigh > -Infinity && orLow < Infinity) {
          indicators.openingRange = { high: +orHigh.toFixed(2), low: +orLow.toFixed(2) };
        }

        // Fractal (Williams, 5 barras) sobre 2m — último swing low/high confirmado,
        // candidato a stop técnico junto al Muro Gamma
        let lastFractalLow = null, lastFractalHigh = null;
        for (let i = 2; i < highs2.length - 2; i++) {
          if (highs2[i] == null || lows2[i] == null) continue;
          const isHigh = highs2[i] > highs2[i-1] && highs2[i] > highs2[i-2] && highs2[i] > highs2[i+1] && highs2[i] > highs2[i+2];
          const isLow  = lows2[i]  < lows2[i-1]  && lows2[i]  < lows2[i-2]  && lows2[i]  < lows2[i+1]  && lows2[i]  < lows2[i+2];
          if (isHigh) lastFractalHigh = highs2[i];
          if (isLow)  lastFractalLow  = lows2[i];
        }
        indicators.fractal = {
          low:  lastFractalLow  != null ? +lastFractalLow.toFixed(2)  : null,
          high: lastFractalHigh != null ? +lastFractalHigh.toFixed(2) : null,
        };

        // Confirmación Algorítmica (Camino A) + bars2m para Alejamiento de SMA.
        //
        // SIGMA PRIMERO (2026-08-16). Esta era la ULTIMA serie del sistema que
        // no miraba a Sigma, y no por decision sino por cronologia: el fix del
        // 2026-08-02 que puso a Tradier por delante de Yahoo se hizo cuando la
        // eleccion era entre el placeholder degenerado de Yahoo (ultima vela con
        // Open=High=Low=Close identicos, que clavaba el stop de la Reversion en
        // un solo precio -- confirmado en 63 de 63 ejecuciones) y las velas
        // reales del broker. Tradier era el mal menor. Las velas 2m de Sigma
        // llegaron el 2026-08-09 y nadie volvio a mirar esta linea.
        //
        // El sintoma era una inconsistencia dentro de la MISMA serie: closes2 ya
        // respetaba Sigma (`fuente2 !== 'sigma'` mas arriba) pero el OHLC no, asi
        // que los cierres podian venir de un reloj y los high/low de otro dentro
        // del mismo calculo -- justo el cruce que el resto del codigo dice
        // explicitamente que quiere evitar.
        //
        // A que afecta: patron de entrada y ancla del stop de la Reversion
        // (entryCandleLow/High, via indicators.m2.bars), Camino A y el ATR de 2m
        // del trailing. Se piden 40 velas, el mismo numero que ya usa
        // fetchCaminoBBars -- alcanza para el minimo de 25 de la Reversion y para
        // el ATR(14), y esta probado en produccion.
        //
        // velas2mDeSigma ya valida por su cuenta huecos dentro de la sesion y
        // frescura, y devuelve null si algo no cierra -- asi que la cascada de
        // abajo (Tradier, despues Yahoo) sigue intacta como respaldo. Si devuelve
        // null no hay regresion: se cae exactamente al comportamiento de antes.
        let bars2m, fuenteBars2m;
        if (s2ohlc) {
          bars2m = s2ohlc.bars;
          fuenteBars2m = 'sigma';
        } else if (bars2mTradier) {
          bars2m = bars2mTradier;
          fuenteBars2m = 'tradier+yahoo';
        } else {
          fuenteBars2m = 'yahoo';
          // necesita high/low/close alineados por indice (closes2 de arriba
          // viene filtrado de nulls, highs2/lows2 no, asi que se arma un array
          // propio filtrando las 3 series juntas para no desalinear las barras).
          // Filtro defensivo high!==low: descarta la vela en formacion de Yahoo
          // (Open=High=Low=Close identicos), ver nota del fix arriba.
          const rawCloses2 = result2?.indicators?.quote?.[0]?.close || [];
          bars2m = [];
          for (let i = 0; i < rawCloses2.length; i++) {
            if (rawCloses2[i] == null || highs2[i] == null || lows2[i] == null) continue;
            if (highs2[i] === lows2[i]) continue;
            // open puede faltar en alguna barra puntual sin que el resto (high/low/close)
            // este afectado -- se deja null en vez de descartar la barra completa, los
            // consumidores (Vela Tiburon) ya saben tratar open==null como "sin cuerpo medible".
            bars2m.push({ high: highs2[i], low: lows2[i], close: rawCloses2[i], open: opens2[i] ?? null });
          }
        }
        if (indicators.m2) {
          indicators.m2.caminoA = calcCaminoA(bars2m);
          // Velas 2m crudas {high,low,close} — reusadas por Alejamiento de SMA
          // (SMA8/20, RSI, patrones García/Tiburón/9, entryCandleLow/High).
          indicators.m2.bars = bars2m;
          // De donde salieron. Va al contexto y al snapshot del strategy log por
          // la misma razon que spotFuente/spotEdadSeg: si un dia la Reversion
          // decide raro, el registro tiene que decir con que velas lo hizo.
          indicators.m2.barsFuente = fuenteBars2m;
          indicators.m2.barsEdadSeg = s2ohlc ? s2ohlc.edadSeg : null;
          if (fuenteBars2m !== 'sigma') {
            console.warn(`[SPX] Velas 2m OHLC desde ${fuenteBars2m} — Sigma no las tenia usables este ciclo.`);
          }
        }
      } catch(e2) { console.error('[SPX] 2m error:', e2.message); }

      // Volumen SPY — intraday vs promedio 20d
      try {
        // 1. Promedio diario histórico (20 días)
        const rSPYd = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&range=3mo',
          { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const jSPYd = await rSPYd.json();
        const volsD = jSPYd.chart?.result?.[0]?.indicators?.quote?.[0]?.volume?.filter(v => v != null) || [];
        const avg20d = volsD.length >= 20
          ? volsD.slice(-20).reduce((a, b) => a + b, 0) / 20
          : 0;

        // 2. Volumen acumulado del día actual (velas 1m)
        const rSPY1m = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1m&range=1d',
          { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const jSPY1m = await rSPY1m.json();
        const vols1m  = jSPY1m.chart?.result?.[0]?.indicators?.quote?.[0]?.volume || [];
        const volHoy  = vols1m.filter(v => v != null).reduce((a, b) => a + b, 0);

        if (avg20d > 0 && volHoy > 0) {
          indicators.spy = {
            volume:         volHoy,
            avg20d:         Math.round(avg20d),
            relativeVolume: +( volHoy / avg20d ).toFixed(2),
          };
        }
      } catch(eSpy) { console.error('[SPX] volumen SPY error:', eSpy.message); }
    } catch(e) { console.error('[SPX] indicators error:', e.message); }

    // 7. Hora ET
    const et = getETHour();

    // 8. EMAs SPX (20 y 50 periodos diarios)
    let ema20 = null, ema50 = null;
    try {
      const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=1d&range=3mo',
        { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const j = await r.json();
      const closes = j.chart?.result?.[0]?.indicators?.quote?.[0]?.close || [];
      if (closes.length >= 50) {
        const calcEMA = (prices, period) => {
          const k = 2 / (period + 1);
          let ema = prices.slice(0, period).reduce((a,b) => a+b, 0) / period;
          for (let i = period; i < prices.length; i++) ema = prices[i] * k + ema * (1 - k);
          return +ema.toFixed(2);
        };
        ema20 = calcEMA(closes, 20);
        ema50 = calcEMA(closes, 50);
      }
    } catch(e) {}

    // Score del playbook (dirección neutral por defecto en contexto)
    const spxConfig = loadSPXConfig();

    // Confluencia Weinstein: GATE OBLIGATORIO
    const fase2m  = indicators.m2?.weinstein?.fase  || null;
    const fase15m = indicators.m15?.weinstein?.fase || null;
    const weinsteinConfluence = fase2m !== null && fase15m !== null && fase2m === fase15m && (fase2m === 2 || fase2m === 4);
    const weinsteinDirection  = fase2m === 2 ? 'BULLISH' : fase2m === 4 ? 'BEARISH' : null;

    // Rango de apertura respetado — precondición del playbook para Iron Condor a las 10am
    const openingRange = indicators.openingRange || null;
    const openingRangeRespected = openingRange
      ? (spxPrice >= openingRange.low && spxPrice <= openingRange.high)
      : null;

    return {
      spxPrice: +spxPrice.toFixed(2),
      // De donde salio ese precio y cuan viejo era. Se arrastra hasta el
      // snapshot del strategy log a proposito: cuando un analisis posterior
      // pregunte "¿con que precio decidio?", la respuesta tiene que estar en el
      // registro, no reconstruida a mano. Mismo criterio que effectiveGex.
      spotFuente, spotEdadSeg, spotFiable,
      vix:      +vix.toFixed(2),
      vixFuente,
      // ivRank es nullable desde el fix del 2026-08-04, pero esta linea seguia
      // haciendo `+ivRank.toFixed(1)` a secas: con ivRank null eso tira
      // TypeError y se lleva puesta la construccion entera del contexto. No
      // habia saltado porque TastyTrade venia respondiendo siempre.
      ivRank:   ivRank != null ? +ivRank.toFixed(1) : null,
      ivRankFuente, ivRankSigma, ivRankTasty,
      // El umbral viaja EN EL CONTEXTO, junto al ivRank que le corresponde. Si
      // se recalcula aparte, se vuelve a abrir la puerta a compararlo contra la
      // escala equivocada cuando la fuente cambia por respaldo.
      ivRankCredito,
      isCredit: (ivRank != null && ivRank > ivRankCredito) || vix > 20,
      gex,
      ema20,
      ema50,
      indicators,
      openingRange,
      openingRangeRespected,
      weinstein: {
        fase2m,
        fase15m,
        label2m:    indicators.m2?.weinstein?.label  || '—',
        label15m:   indicators.m15?.weinstein?.label || '—',
        confluence: weinsteinConfluence,
        direction:  weinsteinDirection,
        gateOK:     weinsteinConfluence,
        reason:     weinsteinConfluence
          ? `✅ Confluencia ${fase2m === 2 ? 'Fase 2 ▲ (alcista)' : 'Fase 4 ▼ (bajista)'} en 2m y 15m`
          : fase2m === fase15m && fase2m !== null
            ? `⏳ Confluencia ${fase2m === 1 ? 'Fase 1' : 'Fase 3'} — no operable`
            : `❌ Sin confluencia: 2m=${indicators.m2?.weinstein?.label||'—'} vs 15m=${indicators.m15?.weinstein?.label||'—'}`,
      },
      config:   spxConfig,
      etTime:   et.time,
      etHour:   et.hour,
      etMin:    et.min,
      windowOK: (et.hour > 9 || (et.hour === 9 && et.min >= 0)) && et.hour < 16,
      ts:       new Date().toISOString(),
    };
}

app.get('/api/spx/context', async (req, res) => {
  try {
    const ctx = await buildSPXContext();
    res.json(ctx);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/spx/webhook — recibe la alerta de Pine (CIARG_V1). Desde 2026-07-27
// ya NO decide nada por si sola: solo sirve de "empujoncito" para correr de
// inmediato el mismo chequeo compartido que ya corre solo cada 30s (ver
// checkDirectionalAutonomous mas abajo) — sin esperar hasta el proximo ciclo.
app.post('/api/spx/webhook', async (req, res) => {
  try {
    let { direction, timeframe = '2m', source = 'TradingView', playbook_score = null, price, time } = req.body;

    // Normalizar direction (TradingView manda 'buy'/'sell' en strategies)
    if (direction === 'buy'  || direction === 'long')  direction = 'BULLISH';
    if (direction === 'sell' || direction === 'short') direction = 'BEARISH';
    direction = (direction || '').toUpperCase();
    if (!['BULLISH','BEARISH','NEUTRAL'].includes(direction))
      return res.status(400).json({ error: `direction inválido: ${direction}. Usar BULLISH|BEARISH|NEUTRAL` });

    // ── FILTRO DE FUENTE (2026-07-24) ──
    // Se encontraron 4 alertas "zombie" activas en TradingView, creadas el
    // 16 de junio contra una version vieja del script (source:"CIAR_v3",
    // pine_version 1.0, parametros distintos a los actuales — ej. multiplicador
    // ATR 2.5 en vez de 1) — 2 corriendo en 2m y 2 en 15m (timeframe equivocado
    // para el direccional). Seguian activas y disparando el mismo dia, mezclando
    // senales viejas/de otro timeframe con las reales sin que el servidor lo
    // notara (nunca se validaba el campo 'source'). Se intento borrarlas desde
    // TradingView (alert_delete via MCP) sin poder confirmar si el borrado se
    // aplico del lado del servidor — este filtro bloquea el efecto en el origen,
    // sin depender de eso: solo se acepta la fuente real que manda el Pine
    // actual (alert() con source:"CIARG_V1" literal, ver CIARG_V1.pine).
    if (source !== 'CIARG_V1') {
      console.log(`[SPX] Webhook rechazado — fuente no reconocida: "${source}"`);
      logStrategyEvent({ strategyFamily: 'TENDENCIA', stage: 'REJECTED_SOURCE', passed: false, reason: `Fuente no reconocida: "${source}" (se esperaba CIARG_V1) — posible alerta zombie/vieja`, snapshot: { direction, source, timeframe, price } });
      return res.status(200).json({ signal: 'rejected', reason: 'unrecognized_source' });
    }

    // ── RESPONDER INMEDIATAMENTE para evitar timeout en TradingView ──
    res.json({ signal: 'processing', message: 'Señal recibida, procesando en background...' });

    // ── YA NO SE USA calcWeinstein PARA LA DECISION (2026-07-27) ──
    // El gate viejo de confluencia 2m+15m via calcWeinstein tenia un bug real:
    // la banda de "neutral" (±1% de la EMA20) esta mal calibrada para 2 minutos
    // (el precio casi nunca se aleja 1% de su propia EMA20 de 40min, tienda o
    // no) — dejaba el direccional ciego a tendencias reales (caso real
    // 2026-07-24, ~54pts de rally invisible para el gate). Se reemplaza por
    // Camino B (src/camino_b.js), puerto fiel de la logica real de Pine (Trend
    // Magic + SlingShot sin retroceso + estado MACD + marco 15m, sin bandas de
    // porcentaje) — la MISMA funcion que corre de forma autonoma cada 30s. El
    // webhook ya no decide nada por si solo; la alerta de Pine solo dispara
    // ese chequeo compartido de inmediato en vez de esperar el proximo ciclo.
    console.log(`[SPX] Alerta Pine recibida (direction=${direction}, source=${source}) — disparando chequeo Camino B compartido`);
    await checkDirectionalAutonomous();

  } catch(e) {
    console.error('[SPX] webhook error:', e.message);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// 2026-07-28 (a pedido explicito del usuario, segunda vuelta sobre el mismo
// tema): se elimino el throttle de gapMinutes de Camino B (calcCaminoB ya no
// recibe state/gapMinutes, ver src/camino_b.js) en favor de un gate mas
// honesto: la unica razon real para no evaluar de nuevo es que YA hay una
// posicion SPXW abierta/en curso -- ver el chequeo al inicio de
// checkDirectionalAutonomous(). El throttle de tiempo fijo (pensado
// originalmente para Pine, donde no habia forma de saber si una alerta se
// habia convertido en operacion real) quedaba corriendo en paralelo a ese
// chequeo de posicion y podia bloquear minutos de mas incluso cuando NINGUNA
// posicion real estaba abierta (score insuficiente, error al enviar la orden,
// o una orden que nunca llego a llenarse) -- el mismo tipo de bug encontrado
// unas horas antes ese mismo dia, un nivel mas profundo.

// Trae velas 2m (7 dias, warmup real de EMA/MACD/CCI/ATR) y cierres 15m desde
// Tradier — misma fuente que ya usa buildSPXContext() desde el fix del
// 2026-07-24 (ver tradierRangeParams, mas arriba en este archivo).
async function fetchCaminoBBars() {
  // fetchBarsSPXFrescas: Tradier (historial liquidado) + la cola que le falta
  // desde Yahoo. Antes esto leia SOLO de Tradier y por lo tanto decidia la
  // entrada sobre un mercado de ~15 min atras — ver la nota larga en la
  // definicion de esa funcion.
  // SIGMA PRIMERO (2026-08-09, misma directriz que ya se aplico a Reversion y al
  // PIN del Iron Condor: "menos fuentes, menos errores").
  //
  // Lo que habia antes era lo contrario de una sola linea de tiempo: la serie de
  // 2m salia de Tradier (historial liquidado) con la cola pegada de Yahoo — una
  // costura de DOS fuentes dentro de la misma serie — mientras el spot y el gamma
  // ya venian de Sigma. Tres relojes para una sola decision.
  //
  // Se exige que las DOS series esten disponibles a la vez: si solo una viene de
  // Sigma, se cae entero al respaldo. Mezclar 2m de Sigma con 15m de Yahoo seria
  // reintroducir el problema en otro lado.
  const s2  = velas2mDeSigma({ minVelas: 40, maxEdadSeg: 300 });
  const s15 = velas15mDeSigma({ minVelas: 25, maxEdadSeg: 1800 });
  if (s2 && s15) {
    return { bars2m: s2.bars, closes15m: s15.closes, fuenteBarras: 'sigma',
             edad2mSeg: s2.edadSeg, edad15mSeg: s15.edadSeg };
  }

  // El respaldo tambien reporta la edad de cada serie (2026-08-16). Antes
  // devolvia edad2mSeg/edad15mSeg en undefined, asi que cuando este camino se
  // activaba —justo cuando algo anda mal— el log de la decision no decia que tan
  // viejas eran las velas con las que se decidio. Mismo criterio que
  // spotFuente/spotEdadSeg: si no se registra la frescura, el analisis posterior
  // no puede separar una mala decision de un mal dato.
  const raw2m  = await fetchBarsSPXFrescas('2min');
  const raw15m = await fetchBarsSPXFrescas('15min');
  const edadDe = (bars, pasoSeg) => {
    const ult = bars[bars.length - 1];
    return ult?.timestamp ? Math.max(0, Math.round(Date.now() / 1000 - (ult.timestamp + pasoSeg))) : null;
  };
  return {
    bars2m:    raw2m.map(b => ({ high: b.high, low: b.low, close: b.close })),
    closes15m: raw15m.map(b => b.close),
    fuenteBarras: 'tradier+yahoo',
    edad2mSeg:  edadDe(raw2m, 120),
    edad15mSeg: edadDe(raw15m, 900),
  };
}

// Chequeo autonomo de Camino B (2026-07-27) — corre solo, sin depender de que
// TradingView mande nada. Reemplaza al gate viejo de calcWeinstein como unica
// fuente de la decision de entrada del direccional.
// POSITION_OPEN de la direccional (2026-09-10, decision de Guillermo sobre la
// revision semanal del Ingeniero de Datos). Este gate hacia `return` sin anotar
// nada, a diferencia de NEUTRAL y REVERSION: el 09-10 una posicion SPXW sin
// dueño dejo 205 min muda a TENDENCIA y el embudo no podia distinguir "no hubo
// pullback" de "ni siquiera evaluo".
//
// A diferencia de las otras dos, NO se anota cada ciclo: la direccional corre
// cada 30s y una posicion de 3h serian ~400 filas en un log topado en 5000 que
// ya se recorta (ver VENTANA RECORTADA en calidad_datos.py). Una fila al
// empezar el bloqueo y otra cada 5 min mientras dure, con los ciclos que se
// saltaron desde la anterior y desde cuando lleva bloqueada.
const posAbiertaDir = { desde: null, ultimaFila: 0, ciclos: 0 };
const POS_ABIERTA_DIR_CADA_MS = 5 * 60 * 1000;
function anotarPosicionAbiertaDireccional(et, motivo) {
  const ahora = Date.now();
  posAbiertaDir.ciclos++;
  if (!posAbiertaDir.desde) { posAbiertaDir.desde = new Date(ahora).toISOString(); posAbiertaDir.ultimaFila = 0; }
  if (ahora - posAbiertaDir.ultimaFila < POS_ABIERTA_DIR_CADA_MS) return;
  logStrategyEvent({ strategyFamily: 'TENDENCIA', etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`,
    stage: 'POSITION_OPEN', passed: false, reason: motivo,
    snapshot: { bloqueadaDesde: posAbiertaDir.desde, ciclosDesdeUltimaFila: posAbiertaDir.ciclos,
                cadaSeg: POS_ABIERTA_DIR_CADA_MS / 1000 } });
  posAbiertaDir.ultimaFila = ahora;
  posAbiertaDir.ciclos = 0;
}

async function checkDirectionalAutonomous() {
  try {
    // Guard de dia habil/feriado (2026-08-05). Antes esta funcion solo miraba la
    // HORA ET, no el dia — asi que corria su ventana completa los sabados y
    // domingos: el fin de semana del 1-2 ago dejo 1.134 evaluaciones de TENDENCIA
    // (mas 414 de REVERSION y 73 de NEUTRAL) contra datos de un mercado cerrado.
    // Ademas de gastar llamadas a Tradier/TastyTrade/Yahoo, inunda
    // spx_strategy_log.json (topado en 5.000 entradas): un solo fin de semana se
    // come un tercio del buffer y desaloja el diagnostico de los dias reales.
    // isMarketHours() ya valida fin de semana Y feriados NYSE, y su rango
    // (9:30-16:00 ET) contiene por completo la ventana de abajo, asi que esto no
    // recorta nada operable.
    if (!isMarketHours()) return;

    const et = getETHour();
    const etMins = et.hour * 60 + et.min;
    // Misma ventana que selectStrategy() (9:45am-2:00pm ET) — evita llamadas
    // inutiles a Tradier fuera del horario operable del direccional. Recortada
    // desde 2:30pm el 2026-08-03 a pedido del usuario; si se toca aca hay que
    // tocar tambien timeOK_0DTE en selectStrategy() (src/spx.js) o el
    // autonomo evalua en una franja que el gate de estrategia despues rechaza.
    if (etMins < 9 * 60 + 45 || etMins >= 14 * 60) return;

    // Gate de posicion real (2026-07-28, a pedido explicito del usuario) —
    // antes de evaluar Camino B siquiera, confirmar que no hay ya una
    // posicion SPXW abierta/en curso. Misma doble capa que ya se usaba mas
    // abajo, justo antes de mandar la orden a Tradier (Tradier en vivo +
    // registro local, gana el mas conservador — hasLocalOpenSPXWPosition ya
    // trata 'submitted' como abierto, no solo 'filled'). Si no hay posicion
    // real abierta, se evalua fresco cada 30s, sin ningun timer artificial de
    // por medio.
    // LA REVERSION NO BLOQUEA A LA DIRECCIONAL (2026-08-11, decision del usuario:
    // "un direccional y uno de reversion si podrian coexistir").
    //
    // hasLocalOpenSPXWPosition() ya excluia REVERSION a proposito, pero el OR con
    // hasOpenPosition('SPXW') la pisaba: el broker no distingue estrategias y las
    // dos operan el mismo subyacente. Es el MISMO patron que tenia el Iron Condor
    // y se corrigio el 2026-08-09; aca quedo pendiente.
    //
    // Lo que SI sigue bloqueando: otra direccional abierta, o un IC 0DTE (que
    // comparte ventana horaria y no debe coexistir con una direccional). Eso lo
    // resuelve todoLoAbiertoConvive(): compara las posiciones reales del
    // broker contra las patas de las Reversiones registradas, asi que una
    // posicion que no sea de Reversion —de cualquier origen, incluso abierta a
    // mano— bloquea igual.
    //
    // Con el ejecutor de TastyTrade (2026-11-09) el direccional no tiene nada en Tradier: preguntarle al broker
    // solo traeria las posiciones de las otras familias (que ya figuran en el registro local) y sus desacuerdos.
    // Manda el libro propio.
    const usaTradierDir = ejecutorTendencia() === 'tradier';
    const tradierDiceAbierto = usaTradierDir ? await tradier.hasOpenPosition('SPXW') : false;
    const localDiceAbierto = hasLocalOpenSPXWPosition();
    if (usaTradierDir && tradierDiceAbierto !== localDiceAbierto) {
      // 2026-08-22: solo se anota el sentido que SORPRENDE.
      //
      // El otro —Tradier si, local no— es lo ESPERADO desde el 2026-08-11: el
      // registro local excluye la Reversion a proposito, asi que cada vez que hay
      // una Reversion abierta salta un desacuerdo que no bloquea nada. Eran 1138
      // de 1199 lineas, el 24% del log entero, y el log guarda 5000 entradas: ese
      // ruido estaba DESALOJANDO diagnostico real de los mismos dias.
      //
      // Y el texto mentia: decia "se usa el mas conservador (bloquear si
      // cualquiera dice true)", que dejo de ser cierto con ese mismo cambio —
      // abajo se ve que una Reversion abierta NO bloquea a la direccional.
      if (localDiceAbierto && !tradierDiceAbierto) {
        logStrategyEvent({ strategyFamily: 'TENDENCIA', stage: 'POSITION_CHECK_MISMATCH', passed: null,
          reason: 'El registro local cree que hay una posicion abierta y Tradier dice que no. ' +
                  'Se bloquea por precaucion. Suele ser un cierre ya mandado que la reconciliacion ' +
                  'todavia no asento (ver la gracia en hasLocalOpenSPXWPosition).' });
      }
    }
    const soloRevAbierta = tradierDiceAbierto ? await todoLoAbiertoConvive() : true;
    if (localDiceAbierto || (tradierDiceAbierto && !soloRevAbierta)) {
      // hay algo abierto que NO es una Reversion ni un IC 1DTE
      anotarPosicionAbiertaDireccional(et, localDiceAbierto
        ? 'Ya hay un trade SPXW abierto/en curso (no es una Reversión ni un IC 1DTE) — se pausa para evitar apilar posiciones.'
        : 'Tradier reporta una posición SPXW que no corresponde a ninguna pata de una Reversión ni de un IC 1DTE abiertos — se bloquea por precaución.');
      return;
    }
    posAbiertaDir.desde = null; posAbiertaDir.ciclos = 0;
    if (tradierDiceAbierto && soloRevAbierta) {
      console.log('[SPX] Lo abierto es una Reversión o un IC 1DTE — no bloquea la direccional.');
    }

    const { bars2m, closes15m, fuenteBarras, edad2mSeg, edad15mSeg } = await fetchCaminoBBars();
    const modo = (loadSPXConfig().entryMode) || 'camino_b';
    const r = modo === 'pullback'
      ? calcPullbackEntry(bars2m, closes15m)
      : calcCaminoB(bars2m, closes15m);

    if (r.bull || r.bear) {
      const direction = r.bull ? 'BULLISH' : 'BEARISH';
      console.log(`[SPX] ✅ Entrada ${direction} (modo ${modo}) — ${r.reason}`);
      await processDirectionalEntry(direction, { source: 'CaminoB_autonomo', timeframe: '2m', caminoB: r, fuenteBarras });
    } else {
      // La etiqueta sigue al MODO (2026-08-09). Antes decia siempre
      // 'NO_CAMINO_B' aunque estuviera corriendo entryMode='pullback', que es lo
      // que hay en produccion desde el 2026-08-03: los mensajes venian de
      // calcPullbackEntry y el log los atribuia a Camino B. Costo una lectura
      // equivocada al revisar el 4-ago ("distancia a la EMA10" es de 2m, no
      // de 15m, pero la etiqueta hacia pensar lo contrario).
      logStrategyEvent({ strategyFamily: 'TENDENCIA',
        stage: modo === 'pullback' ? 'NO_PULLBACK_2M' : 'NO_CAMINO_B',
        passed: false, reason: r.reason,
        snapshot: { entryMode: modo, fuenteBarras, edad2mSeg, edad15mSeg,
                    coreAlignBull: r.coreAlignBull, coreAlignBear: r.coreAlignBear } });
    }
  } catch(e) {
    console.error('[SPX] checkDirectionalAutonomous error:', e.message);
  }
}
cicloDeTrading(checkDirectionalAutonomous, 30 * 1000);

// La rejilla de GEX/max pain por vencimiento, en su PROPIO ciclo. Ver
// refrescarRejillasGex: buildSPXContext solo corre dentro de las ventanas de las
// estrategias (9:45-14:00 ET) y el daemon empuja de 9:00 a 16:05, asi que sin
// esto la caduca quedaba fria casi tres horas de sesion — apertura y cierre.
cicloDeTrading(refrescarRejillasGex, 60 * 1000);

// Genera y (si corresponde) ejecuta la señal direccional una vez que Camino B
// ya decidio la direccion — extraido del webhook el 2026-07-27 para poder
// llamarse tanto desde una alerta real de Pine como desde el chequeo autonomo,
// sin duplicar codigo. meta.source/meta.timeframe son solo metadata para el
// dashboard (columna "Origen"), no afectan la decision.
// Umbral de score efectivo para el proximo trade direccional (2026-08-03).
// Si el ULTIMO trade direccional cerrado de HOY salio negativo, se exige
// minScoreTrasPerdida (90) en vez de minScore (80).
//
// Caso "P&L todavia no asentado": los monitores dejan el registro en 'filled'
// a proposito y la reconciliacion pasiva completa el pnl hasta 5 min despues.
// En esa ventana no sabemos si gano o perdio, y se aplica el umbral ALTO — la
// regla existe para frenar tras una perdida, asi que ante la duda frena. Son
// pocos minutos y los trades estan separados por 20-50.
function minScoreEfectivoDireccional(cfg) {
  const base = cfg.minScore ?? 80;
  const alto = cfg.minScoreTrasPerdida ?? base;
  if (alto <= base) return { valor: base, motivo: null };
  try {
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const cerradosHoy = loadTradierExecutions()
      .filter(e => e.strategyFamily === 'TENDENCIA' && e.status === 'closed'
                && (e.filledAt || '').slice(0, 10) === hoy && e.closedAt)
      .sort((a, b) => b.closedAt.localeCompare(a.closedAt));
    // El resultado sale de la cadena real (resultadoOficial), no de `ultimo.pnl`
    // del sandbox — ver evaluarListonTrasPerdida en src/frenos.js (bug 2026-09-10).
    const { evaluarListonTrasPerdida } = require('./src/frenos');
    const l = evaluarListonTrasPerdida(cerradosHoy);
    if (l.pendiente) {
      return { valor: alto, motivo: `el trade anterior de hoy todavía no tiene P&L confirmado — se exige ${alto}% por precaución` };
    }
    if (l.alto) {
      return { valor: alto, motivo: `el trade anterior de hoy cerró en $${l.pnl} (${l.fuente}) — se exige ${alto}%` };
    }
    return { valor: base, motivo: null };
  } catch(e) {
    console.error('[SPX] minScoreEfectivoDireccional:', e.message);
    return { valor: base, motivo: null };
  }
}

// ── Veto de muro, EN SOMBRA (2026-08-16) ──────────────────────────────────
// Registra —sin bloquear NADA— si la entrada le esta pidiendo al precio que
// ATRAVIESE el muro de Gamma para llegar al TP.
//
// Formulacion mecanica, no un umbral de puntos inventado: el TP de un vertical
// de debito es un % de la prima pagada, asi que los puntos de SPX que hacen
// falta salen de la propia prima y del delta NETO del spread, y se comparan
// contra el aire que hay hasta el muro VIGENTE en ese instante. Los muros se
// mueven ~18 pts (Call) y ~32 pts (Put) DENTRO del mismo dia entre una entrada
// y la siguiente (medido sobre 15 sesiones) — un muro del premercado, o el de
// hace media hora, no sirve para esta cuenta.
//
// Backtest que lo motiva (2026-08-16; 91 trades cerrados, 55 pareados con la
// foto del muro a 10s de desfase mediano, 15 sesiones del 21-jul al 13-ago):
//   - Corte global "el TP cabe antes del muro": 69.2% de acierto y +$2,000
//     contra 51.7% y +$230 del resto. Estable ante el supuesto de delta neto
//     (0.08/0.10/0.12) y ante quitar cualquier dia (brecha +11.5 a +25.2 pp).
//   - Pero es ASIMETRICO: en BEARISH la brecha es de 40 pp (73.3% / +$1,160 con
//     aire, contra 33.3% / -$1,790 sin aire). En BULLISH es de 3.6 pp y ademas
//     el bucket que la regla mataria fue el que MAS gano (+$2,020 vs +$840):
//     los 4 trades abiertos con el precio ya pasado el Call Wall ganaron los 4.
//     Por eso `vetaria` solo se marca en BEARISH — "no vender contra el piso",
//     no "no comprar contra el techo", que era la hipotesis original y no paso.
//
// POR QUE EN SOMBRA y no como gate: la celda que decide son 9 trades y 6 son
// del MISMO dia (23-jul, seis entradas bajistas re-pisandose, tres a -$640).
// Sacando ese dia la brecha de winrate aguanta (+38 pp) pero sobre 3 trades.
// Ademas los 10 bajistas pegados al piso son exactamente los 10 trades de gamma
// NEGATIVO con poco aire: con esta muestra "vender contra el piso" y "gamma
// negativo" son indistinguibles. No se le da poder de veto sobre dinero hasta
// juntar ~25-30 casos limpios. Mismo criterio que shadowTrail en
// checkDirectionalTPSL: medir primero, decidir despues.
function evaluarVetoMuroSombra(datos) {
  try {
    const { direction, spxPrice, callWall, putWall, strikes, primaPts, tpPctDebito,
            isCredit, muroFuente, muroEdadSeg, spotFuente, spotEdadSeg } = datos;

    // El TP de un credito no depende de recorrer puntos de SPX (se cobra por
    // decaimiento), asi que la cuenta de "puntos hasta el TP" no aplica.
    if (isCredit) return { aplica: false, motivo: 'vertical de credito — el TP no exige recorrer puntos' };

    const muro = direction === 'BULLISH' ? callWall : putWall;
    if (muro == null || !(spxPrice > 0)) {
      return { aplica: false, motivo: 'sin muro vigente o sin spot usable' };
    }
    if (!(primaPts > 0)) return { aplica: false, motivo: 'sin prima para estimar los puntos al TP' };

    const aire = +((direction === 'BULLISH' ? muro - spxPrice : spxPrice - muro)).toFixed(2);

    // Delta NETO del spread (long - short). Es el divisor de toda la cuenta, asi
    // que se valida en serio antes de usarlo.
    //
    // Bug real encontrado al probar esta funcion contra los 55 trades historicos
    // ANTES de darla por buena (2026-08-16): con `?? 0`, una pata corta ausente
    // —que es lo que pasa si la cadena no trae ese strike, y lo que pasa en TODAS
    // las ejecuciones anteriores a hoy— dejaba deltaNeto = longDelta (~0.48), o
    // sea trataba el vertical como si fuera una call/put pelada. Con eso el TP
    // "necesitaba" 3.6 pts en vez de 17.4 y la regla no vetaba casi nada: fallaba
    // ABIERTA y en silencio, que es el peor modo de falla para un gate. De 9
    // vetos esperados salia 1.
    //
    // Ahora: la pata corta tiene que venir con delta propio Y el neto tiene que
    // caer en la banda plausible de un vertical de 10 pts cerca del dinero
    // (0.03-0.30). Si no, se usa 0.10 —el valor medido para estos spreads, y el
    // mismo con el que se corrio el backtest— y queda marcado como 'supuesto'
    // para poder separarlos al revisar la sombra.
    const dl = Number(strikes?.longDelta);
    const ds = Number(strikes?.shortDelta);
    let deltaNeto = null, deltaNetoFuente = 'supuesto';
    if (Number.isFinite(dl) && Number.isFinite(ds) && dl > 0 && ds > 0) {
      const bruto = +(Math.abs(dl) - Math.abs(ds)).toFixed(3);
      if (bruto >= 0.03 && bruto <= 0.30) { deltaNeto = bruto; deltaNetoFuente = 'cadena'; }
      else deltaNetoFuente = `supuesto (neto ${bruto} fuera de banda 0.03-0.30)`;
    }
    if (deltaNeto == null) deltaNeto = 0.10;

    const puntosParaTP = +(((tpPctDebito || 30) / 100) * primaPts / deltaNeto).toFixed(2);
    const margen = +(aire - puntosParaTP).toFixed(2);
    const vetaria = direction === 'BEARISH' && margen < 0;

    return {
      aplica: true,
      vetaria,
      direction,
      muro, muroLado: direction === 'BULLISH' ? 'call_wall' : 'put_wall',
      spxPrice, aire, puntosParaTP, margen,
      deltaNeto, deltaNetoFuente, primaPts: +primaPts.toFixed(2), tpPctDebito,
      // Frescura de cada insumo. Va guardado a proposito: el sandbox de Tradier
      // entrega la cadena con ~15-16 min de atraso (ver src/tradier.js), asi que
      // al revisar estos registros hay que poder separar un veto calculado sobre
      // datos frescos de uno calculado sobre datos viejos — si no, la sombra
      // mide el atraso y no la regla.
      frescura: {
        muroFuente: muroFuente ?? null, muroEdadSeg: muroEdadSeg ?? null,
        spotFuente: spotFuente ?? null, spotEdadSeg: spotEdadSeg ?? null,
        cadenaFuente: 'tastytrade', // /api/option-chain/SPX pide precios/greeks a TastyTrade
      },
      nota: vetaria
        ? `El TP (+${tpPctDebito}% de la prima) exige ${puntosParaTP} pts y solo hay ${aire} pts hasta el ${direction === 'BULLISH' ? 'Call' : 'Put'} Wall (${muro}) — el precio tendria que atravesarlo.`
        : `El TP exige ${puntosParaTP} pts y hay ${aire} pts hasta el muro (${muro}) — margen ${margen} pts.`,
    };
  } catch (e) {
    // La sombra jamas puede tumbar una entrada real.
    return { aplica: false, motivo: `error: ${e.message}` };
  }
}

async function processDirectionalEntry(direction, meta = {}) {
  const tStart = Date.now();
  const source = meta.source || 'CaminoB_autonomo';
  const timeframe = meta.timeframe || '2m';
  // Clic de Guillermo en TradingView (2026-10-12): la DIRECCION la decide el, no el score. Se saltan el gate de
  // score, la ventana horaria de selectStrategy y el de credito/riesgo; todo lo demas (spot fiable, estructura
  // segun gamma/IV, strikes por delta, envio y registro) es el mismo camino que el direccional automatico.
  // Queda en su propia familia CLIC_TV para no mezclar sus resultados ni sus logs con TENDENCIA.
  const forzado = !!meta.forzado;
  // CLIC_REAL (2026-10-19): el clic que va a TastyTrade real usa este mismo camino solo para armar el vertical
  // (meta.soloPreview) y no toca Tradier; su orden la manda src/clic_real.js tras la aprobacion de Guillermo.
  const FAM = meta.familia || (forzado ? 'CLIC_TV' : 'TENDENCIA');
  try {
    // Obtener contexto de mercado. Con clic (forzado) se reusa el ultimo contexto si tiene < 60 s y se le pone el
    // precio de ahora (2026-10-19: armarlo de cero tardaba ~50 s y la ventana de validacion llegaba a los 2 min).
    let ctx;
    // diagnostico de tiempos del clic (2026-10-20: una ventana tardo 44 s con el servidor caliente)
    const _t0 = Date.now(), diag = meta.out ? (meta.out.diag = {}) : {};
    diag.ctxEdadSeg = ultimoCtxSPX.ts ? Math.round((Date.now() - ultimoCtxSPX.ts) / 1000) : null;
    if (forzado && ultimoCtxSPX.ctx && Date.now() - ultimoCtxSPX.ts < 90000) {
      diag.ctx = 'reusado';
      ctx = { ...ultimoCtxSPX.ctx };
      const s = await precioSPXFresco({ rapido: true });
      ctx.spxPrice    = s?.price ?? ctx.spxPrice;
      ctx.spotFuente  = s?.fuente ?? null;
      ctx.spotEdadSeg = s?.edadSeg ?? null;
      ctx.spotFiable  = s?.edadSeg != null && s.edadSeg <= MAX_EDAD_SPOT_SEG;
      ctx.ctxReusadoSeg = Math.round((Date.now() - ultimoCtxSPX.ts) / 1000);
    } else {
      diag.ctx = 'rearmado';
      const ctxRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/spx/context`);
      ctx = await ctxRes.json();
    }
    // CLIC_REAL = demo/real de TastyTrade (2026-11-05, Guillermo: "para este demo tasty, vamos con la cadena de
    // tastytrade... todo o la mayoria por tastytrade"). El 5-nov a las 12:22 el clic armo 7440/7435 con el spot de
    // Sigma en 7439.5 cuando el SPX estaba en ~7426 (Sigma empuja cada ~2 min y se acepta hasta 180 s): strikes 13 pts
    // dentro del dinero. Para el clic: SPX y VIX en vivo de TastyTrade, IV Rank de TastyTrade y, mas abajo, el regimen
    // de Gamma y los muros del calculo interno sobre la cadena de TastyTrade. El robot de Tradier no cambia (norma 7).
    const clicTasty = meta.familia === 'CLIC_REAL';
    if (clicTasty) {
      try {
        const d = await tt._req('/market-data?symbols[]=SPX&symbols[]=VIX');
        const it = {}; for (const x of (d?.data?.items || [])) it[x.symbol] = x;
        const spxTt = Number(it.SPX?.last), vixTt = Number(it.VIX?.last);
        if (spxTt > 0) {
          ctx.spxPrice = spxTt; ctx.spotFuente = 'tastytrade'; ctx.spotFiable = true;
          ctx.spotEdadSeg = it.SPX['updated-at'] ? Math.max(0, Math.round((Date.now() - Date.parse(it.SPX['updated-at'])) / 1000)) : 0;
        }
        if (vixTt > 0) { ctx.vix = vixTt; ctx.vixFuente = 'tastytrade'; }
      } catch (e) { console.error('[CLIC] SPX/VIX de TastyTrade fallo, se usa el contexto:', e.message); }
      if (ctx.ivRankTasty != null) {
        ctx.ivRank = ctx.ivRankTasty; ctx.ivRankFuente = 'tastytrade';
        ctx.ivRankCredito = loadSPXConfig()?.trading?.ivRankCreditoTasty ?? 30;
      }
      diag.fuentes = { spx: ctx.spotFuente, vix: ctx.vixFuente, ivRank: ctx.ivRankFuente, gex: ctx.gex?.regime ? 'tasty_interno' : 'sigma' };
    }
    diag.ctxMs = Date.now() - _t0;

    // No abrir con un precio viejo (2026-08-16, ver spotFiable en
    // buildSPXContext). Con el spot degradado, la seleccion de strikes, entrySpx
    // y el "aire al muro" del veto se calcularian sobre un precio que el mercado
    // ya no tiene. No operar no cuesta nada; operar a ciegas si.
    if (ctx.spotFiable === false) {
      const reason = `Spot no fiable: ${ctx.spotFuente || 'sin fuente'} con ${ctx.spotEdadSeg ?? '?'}s ` +
        `(maximo ${MAX_EDAD_SPOT_SEG}s). No se abre con un precio viejo.`;
      console.error(`[SPX] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: FAM, stage: 'SPOT_NO_FIABLE', passed: false, reason,
                         snapshot: buildStrategySnapshot(ctx, { direction }) });
      if (meta.out) meta.out.reason = reason;
      return false;
    }

    // Preferir Sigma Terminal (fresco, <5 min) sobre nuestro calculo interno de GEX
    // (2026-07-21, mismo fix que ya se aplico a Alejamiento de SMA) -- un caso real
    // el mismo dia mostro el direccional atascado en score 70% durante 31 minutos
    // (9:07-9:38am ET) con GEX NEGATIVO segun nuestro calculo, mientras Weinstein/
    // EMAs/MACD ya confirmaban alcista con fuerza -- posible mismo tipo de
    // discrepancia ya documentada (memoria gamma_flip_discrepancy). Afecta el
    // check regimen_institucional del score, la decision credito/debito
    // (selectStrategy) y los niveles de Call/Put Wall usados en el stop tecnico
    // y en la propia señal.
    const sigmaLevelsWebhook = getFreshSigmaLevels();
    // Llave del DEX interno. Se lee aca porque `spxConfig` se carga mas abajo y
    // effectiveGex la necesita antes. Apagada por defecto: ver el comentario en
    // la rama `interno` de effectiveGex.
    const usarDexInterno = loadSPXConfig()?.trading?.usarDexInterno === true;
    // netDex viaja pegado al mismo objeto effectiveGex (mismo origen, misma
    // frescura <5min) en vez de un "effectiveDex" aparte -- si no hay dato de
    // Sigma Terminal fresco, queda undefined y regimen_institucional cae solo
    // al fallback GEX-solo (ver calcPlaybookScore).
    // CLIC_REAL: regimen y muros del calculo interno (calcGEX sobre la cadena de TastyTrade), ver clicTasty arriba
    const effectiveGex = (clicTasty && ctx.gex?.regime)
      ? { regime: ctx.gex.regime, netDex: ctx.gex.netDex, netDexFuente: ctx.gex.netDex != null ? 'interno' : null,
          callWall: ctx.gex.callWall, putWall: ctx.gex.putWall, gammaFlip: ctx.gex.gammaFlip, maxPain: ctx.gex.maxPain,
          maxPainFuente: 'interno', source: 'tasty_interno' }
      : sigmaLevelsWebhook
      ? { regime: sigmaLevelsWebhook.regime, netDex: sigmaLevelsWebhook.netDex, callWall: sigmaLevelsWebhook.callWall, putWall: sigmaLevelsWebhook.putWall, gammaFlip: sigmaLevelsWebhook.gammaFlip,
          // 2026-08-22, a pedido del usuario: EL MAX PAIN SALE DE SIGMA, SIEMPRE.
          //
          // Estaba tomando ctx.gex.maxPain —el calculo interno— aun cuando la
          // fuente declarada era 'sigma_terminal'. O sea que effectiveGex era un
          // HIBRIDO: muros de Sigma con max pain propio, y nada lo decia.
          //
          // El 21-ago la diferencia fue de 250 puntos: el interno daba 7425 y
          // Sigma 7675. Los muros del dia se movieron varias veces (7900/7500,
          // 7700/7640, 7690/7685) y el max pain quedo congelado en 7425 en las
          // 214 evaluaciones. Sigma manda maxPain desde el 2026-08-09; solo
          // faltaba leerlo aca.
          //
          // Se conserva el interno como respaldo por si Sigma no lo trae.
          maxPain: sigmaLevelsWebhook.maxPain ?? ctx.gex?.maxPain,
          maxPainFuente: sigmaLevelsWebhook.maxPain != null ? 'sigma' : 'interno',
          source: 'sigma_terminal' }
      // netDex: hasta el 2026-09-20 esta rama ponia `undefined` a proposito, y
      // el comentario de arriba decia que sin Sigma no habia DEX. No era cierto:
      // calcGEX (src/spx.js:111,124-125) YA calcula el netDex sobre la misma
      // cadena con la que saca el GEX y los muros — delta x OI x 100 x spot,
      // sumado sobre calls y puts. Se estaba tirando un dato que ya existia.
      //
      // Efecto: el cuadrante GEX/DEX de la mentoria (Grind / Short Squeeze /
      // Rango / Panico) pasa a evaluarse tambien cuando Sigma no manda greeks,
      // en vez de caer al respaldo GEX-solo. OJO: eso puede QUITAR puntos, no
      // solo darlos — el cuadrante "Rango lateral" (GEX+/DEX-) da medio puntaje
      // donde el respaldo daba 10 completos. Por eso va detras de una llave de
      // config, apagada por defecto: `trading.usarDexInterno`.
      //
      // Con la llave apagada el comportamiento es EXACTAMENTE el de antes.
      // Prender solo despues de que el Auditor lo corra en sombra: cambia el
      // check en el ~70% de las evaluaciones.
      : { regime: ctx.gex?.regime,
          netDex: usarDexInterno ? ctx.gex?.netDex : undefined,
          netDexFuente: usarDexInterno && ctx.gex?.netDex != null ? "interno" : null,
          callWall: ctx.gex?.callWall, putWall: ctx.gex?.putWall, gammaFlip: ctx.gex?.gammaFlip, maxPain: ctx.gex?.maxPain, maxPainFuente: 'interno', source: 'interno' };
    console.log(`[SPX] Régimen GEX: ${effectiveGex.regime || 'desconocido'} (fuente: ${effectiveGex.source}) DEX: ${effectiveGex.netDex ?? 'sin dato'}`);

    // Capital de la cuenta — DEBE ser el de Tradier (donde de verdad se ejecuta la
    // orden), no el de TastyTrade (una cuenta real completamente distinta y sin
    // relacion). Usaba tt._req a TastyTrade por error, sizeando el riesgo del 2%
    // contra ~$8,300 de la cuenta personal en vez de los ~$100,000 reales de Tradier.
    let capital = 10000;
    // Ejecutor del direccional (2026-11-09): en la demo de TastyTrade el capital es el saldo de SU cuenta demo, no el
    // del sandbox de Tradier. Solo el direccional automatico; el clic (forzado) sigue su camino de siempre.
    const viaTasty = !forzado && FAM === 'TENDENCIA' && ejecutorTendencia() !== 'tradier';
    if (viaTasty) {
      try { capital = cuentaDemoTendenciaActual().saldo; } catch (e) { capital = CAPITAL_DEMO_TENDENCIA; }
    }
    // 2026-10-20 (Guillermo: "no tiene nada que ver Tradier, lo estamos haciendo todo sobre TastyTrade"): el clic de
    // TastyTrade (soloPreview) va siempre a 1 contrato y no usa este capital; no se espera a Tradier (meta de 5 s).
    else if (!meta.soloPreview) try {
      const balances = await tradier.getBalances();
      capital = parseFloat(balances?.total_equity || capital);
    } catch(e) {}

    // Calcular score del playbook
    const spxConfig = loadSPXConfig();
    // Asegurar defaults para evitar undefined en calcPlaybookScore
    const safeDaily = ctx.indicators?.daily || {};
    const safeM15   = ctx.indicators?.m15   || {};
    const safeM2     = ctx.indicators?.m2    || {};
    const safeSpy   = ctx.indicators?.spy   || {};
    if (!safeDaily.macd) safeDaily.macd = { line: null, signal: null, hist: null };
    if (!safeM15.macd)   safeM15.macd   = { line: null, signal: null, hist: null };

    // 2026-07-27, a pedido explicito del usuario: el check "fase_weinstein" del
    // score (calcPlaybookScore) ahora mira el MISMO resultado de Camino B que ya
    // decidio la entrada (coreAlignBull/coreAlignBear, que ya incluye el marco
    // 15m), en vez de recalcular con una funcion distinta (calcWeinstein) que
    // podia discrepar -- para 2m estaba directamente rota (banda +-1%, ver nota
    // en calcPlaybookScore), y para 15m era una segunda funcion separada que
    // igual corria el riesgo de no coincidir con lo que Camino B ya confirmo.
    // Se pasa por meta.caminoB en vez de recalcular aca porque este bloque usa
    // /api/spx/context (bars2m via Yahoo), mientras que Camino B decidio con su
    // propia fuente (Tradier, ver fetchCaminoBBars) -- recalcular con datos de
    // otro origen reintroduciria el mismo problema de fondo que se esta
    // arreglando. Si en el futuro processDirectionalEntry se llamara desde un
    // camino que no sea Camino B, meta.caminoB quedaria undefined y el check
    // simplemente no suma puntos (default seguro: no inventar una confirmacion).
    safeM2.caminoBConfirmed = { bull: !!meta.caminoB?.coreAlignBull, bear: !!meta.caminoB?.coreAlignBear };

    const playbookResult = calcPlaybookScore({
      direction,
      spxPrice:    ctx.spxPrice,
      gammaRegime: effectiveGex.regime,
      gammaFlip:   effectiveGex.gammaFlip,
      netDex:      effectiveGex.netDex,
      daily:       safeDaily,
      m15:         safeM15,
      m2:          safeM2,
      spy:         safeSpy,
      fractal15m:  ctx.indicators?.fractal15m || {},
      // Para la tolerancia de 0.5 ATR de patrones_estructurales (2026-09-20).
      // Si viene null, calcSwingStructure cae sola al criterio estricto de antes.
      atr15m:      ctx.indicators?.atr15m ?? null,
    }, spxConfig);

    // Impulso de 15m (src/impulsos.js). Se calcula ACA, antes del gate de score,
    // porque desde el 27-ago tiene poder sobre el umbral: un impulso alcista
    // tardio (3ro o mas) exige 90 en vez de 80. Ver la cabecera del modulo para
    // la evidencia y para por que NO se aplica en bajista.
    const s15Impulso = velas15mSesionOHLC({ maxEdadSeg: 1800 });
    const lecturaImpulso = s15Impulso
      ? {
          ...evaluarImpulso({
            velas:      s15Impulso.velas,
            direction,
            callWall:   effectiveGex.callWall,
            putWall:    effectiveGex.putWall,
            spxPrice:   ctx.spxPrice,
          }),
          // La edad de las velas va guardada por el mismo motivo que la del muro:
          // si el conteo se hizo con velas viejas, el registro mide el atraso y no
          // la regla, y al revisar hay que poder separarlos.
          velasEdadSeg: s15Impulso.edadSeg,
        }
      : { aplica: false, impulsoTardio: false, minScoreExigido: null,
          motivo: 'sin velas de 15m de la sesion en curso' };

    // Umbral escalado tras una perdida del mismo dia (ver
    // minScoreEfectivoDireccional). Se recalcula 'passed' con el umbral
    // efectivo en vez de tocar calcPlaybookScore, que se usa desde otros lados.
    //
    // Desde el 27-ago hay DOS motivos que pueden elevarlo (perdida previa e
    // impulso tardio) y manda el mas alto, no el ultimo evaluado: son razones
    // independientes y la mas exigente es la que corresponde. Como hoy los dos
    // valen 90 el maximo no cambia nada, pero deja el motivo bien atribuido en el
    // log y no se rompe si manana se separan.
    const umbral = minScoreEfectivoDireccional(spxConfig);
    const candidatos = [
      { valor: umbral.valor, motivo: umbral.motivo },
      lecturaImpulso.minScoreExigido
        ? { valor: lecturaImpulso.minScoreExigido, motivo: lecturaImpulso.nota }
        : null,
    ].filter(Boolean);
    const elegido = candidatos.reduce((a, b) => (b.valor > a.valor ? b : a));
    if (elegido.valor > playbookResult.minScore) {
      playbookResult.minScore = elegido.valor;
      playbookResult.passed = playbookResult.score >= elegido.valor;
      playbookResult.umbralElevadoPor = elegido.motivo;
    }

    if (!playbookResult.passed && !forzado) {
      const reason = `Score insuficiente: ${playbookResult.score}% (mínimo ${playbookResult.minScore}%)`
        + (playbookResult.umbralElevadoPor ? ` — ${playbookResult.umbralElevadoPor}` : '');
      console.log(`[SPX] ❌ ${reason}`);
      console.log(`[SPX] Detalle checks: ${JSON.stringify(playbookResult.checks.map(c => ({ id: c.id, weight: c.weight, ok: c.ok, value: c.value })))}`);
      logStrategyEvent({ strategyFamily: FAM, stage: 'SCORE_FAIL', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, minScore: playbookResult.minScore, checks: playbookResult.checks.map(c => ({ id: c.id, weight: c.weight, ok: c.ok, value: c.value })) }) });
      if (meta.out) meta.out.reason = reason;
      return false; // no se construyo señal
    }

    // Detalle check-por-check (id/peso/ok/value) para los stages POSTERIORES al
    // gate de score (2026-07-28, a pedido del usuario) — antes SCORE_FAIL era el
    // UNICO stage que guardaba esto; STRATEGY_INVALID/NO_STRIKES/SIGNAL_BUILT
    // (las señales que sí pasaron el score, incluidas las que terminan
    // ejecutandose) solo guardaban el score total, sin el desglose. Eso hacia
    // imposible cruzar retroactivamente trades reales contra el voto de un check
    // individual (ej. confirmacion_algoritmica/Camino A) — se intento hacer ese
    // cruce el mismo dia y no se pudo por esto, hubo que reconstruir Camino A
    // desde cero contra velas historicas en vez de leerlo del log.
    const checksSnapshot = playbookResult.checks.map(c => ({ id: c.id, weight: c.weight, ok: c.ok, value: c.value }));

    // Fuerza total (Mundo 3): todos los criterios de fuerza cumplidos.
    // Informativo — el playbook dice que ATM (débito, R:R 1:1) solo aplica
    // cuando la fuerza es total; hoy el switch OTM/ATM sigue decidido por
    // IV Rank/VIX, esto solo lo deja visible en la señal para revisión manual.
    const fuerzaTotal = (playbookResult.mundo3 || []).length > 0 && playbookResult.mundo3.every(c => c.ok);

    // Seleccionar estrategia
    const sel = selectStrategy({
      direction,
      ivRank:      ctx.ivRank,
      ivRankCredito: ctx.ivRankCredito ?? 30,   // el que corresponde a la fuente que de verdad respondio
      vix:         ctx.vix,
      gammaRegime: effectiveGex.regime,
      // con clic, la ventana 9:45-14:00 no aplica (la hora la decide Guillermo; el endpoint ya limita 9:31-15:15):
      // se le pasa una hora dentro de la ventana solo para que elija la estructura igual que el automatico
      etHour:      forzado ? Math.min(13, Math.max(10, ctx.etHour)) : ctx.etHour,
      etMin:       forzado ? 0 : ctx.etMin,
      capital,
      openingRangeRespected: ctx.openingRangeRespected,
    });

    if (!sel.valid) {
      const reason = `Estrategia inválida: ${sel.reason}`;
      console.log(`[SPX] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: FAM, stage: 'STRATEGY_INVALID', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, checks: checksSnapshot }) });
      if (meta.out) meta.out.reason = reason;
      return false; // no se construyo señal
    }

    // Fijo en 1 contrato para todas las entradas (2026-07-27, a pedido explicito
    // del usuario tras el trade de -$980 con 4 contratos) -- reemplaza el sizing
    // por score (sizeContractsByScore, 2026-07-23/27) que llegaba hasta 4
    // contratos con score >=90. La funcion queda sin uso pero no se borra, por si
    // se quiere volver a este esquema mas adelante.
    sel.contracts = 1;
    // CLIC_TV (2026-10-18, decision de Guillermo): ancho fijo del clic, 5 puntos hasta el 2026-11-20 y 10 desde entonces
    // ($1.000 de riesgo maximo). Se fija aca, antes de maxRisk, para que el riesgo registrado y los strikes usen el mismo
    // ancho. El direccional automatico no cambia.
    if (forzado) sel.spreadWidth = (spxConfig.trading || SPX_CONFIG_DEFAULTS.trading).clicSpreadWidth || 10;
    sel.maxRisk   = sel.contracts * sel.spreadWidth * 100;

    // Parámetros de trading desde config
    const tradingCfg = spxConfig.trading || SPX_CONFIG_DEFAULTS.trading;
    const targetDelta = tradingCfg.targetDelta || 0.40;
    // TP acortado en impulso alcista tardio (ver src/impulsos.js). Se aplica ACA,
    // sobre el tpPct que despues viaja a signal.trading y al registro, para que la
    // UI, el tpTarget mostrado y el umbral que de verdad ejecuta el monitor digan
    // todos lo mismo. Si se aplicara solo al grabar la ejecucion, la señal
    // anunciaria un TP de 30% y el monitor cerraria en 15%.
    // Direccional v2 (2026-11-09, src/filtros_v2.js): con el interruptor encendido la salida es TP 75% / SL 75%
    // de la prima y la escalera de TP por impulso deja de aplicar. Solo el direccional automatico (no el clic).
    const v2cfg   = configV2(spxConfig);
    const aplicaV2 = !forzado && FAM === 'TENDENCIA';
    const salidaV2 = aplicaV2 && v2cfg.activo ? parametrosSalidaV2(v2cfg) : null;
    const tpPct       = salidaV2 ? salidaV2.tpPct / 100
                                 : (lecturaImpulso.tpPctExigido ?? (tradingCfg.tpPct || 50)) / 100;
    const slMult      = salidaV2 ? salidaV2.slMult : (tradingCfg.slMult || 1.0);
    const spreadWidth = forzado ? sel.spreadWidth : (tradingCfg.spreadWidth || 10);

    // Buscar strikes con delta configurable
    // Con clic, solo 0DTE/1DTE y +-250 pts (2026-10-19): la cadena entera (6 vencimientos, ~6000 contratos) tarda ~35 s.
    // 2026-10-20 (Guillermo: "después del click la ejecución mucho más rápida, meta 5 s"): bajar esta cadena tardaba
    // ~10 s y era el grueso del preview del clic. Con clic se usa la que se rearma sola cada 20 s (cadenaClic, abajo);
    // los strikes se eligen con ella y las patas elegidas se recotizan en vivo en clic_real antes de mostrar el precio.
    let chainData;
    diag.antesCadenaMs = Date.now() - _t0;
    diag.cadenaEdadSeg = cadenaClic.ts ? Math.round((Date.now() - cadenaClic.ts) / 1000) : null;
    if (forzado && cadenaClic.data && Date.now() - cadenaClic.ts < 45000) {
      diag.cadena = 'cache';
      chainData = cadenaClic.data;
    } else {
      diag.cadena = 'descargada';
      const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX${forzado ? '?limit=2&cerca=250' : ''}`);
      chainData = await chainRes.json();
      if (forzado && chainData?.expirations?.length) cadenaClic = { ts: Date.now(), data: chainData };
    }
    diag.cadenaMs = Date.now() - _t0 - diag.antesCadenaMs;
    let strikes = findStrikesByDelta(chainData.expirations || [], sel.strategy, ctx.spxPrice, sel.expType, targetDelta, spreadWidth);

    // CLIC_TV en credito (2026-10-18, decision de Guillermo): credito minimo de $1.20 por contrato ($120). Si el delta
    // objetivo no lo da, se acerca la pata corta al precio de 0.01 en 0.01 hasta clicDeltaMax; si ni asi alcanza, no
    // se entra. Se mide sobre la cadena real de TastyTrade, la misma que fija el P&L oficial (no sobre el sandbox).
    if (forzado && sel.isCredit) {
      const minCred  = tradingCfg.clicCreditoMin ?? 2.40;
      const deltaMax = tradingCfg.clicDeltaMax ?? 0.50;
      for (let d = targetDelta; (!strikes || strikes.premium < minCred) && d < deltaMax - 1e-9; ) {
        d = +(d + 0.01).toFixed(2);
        const s = findStrikesByDelta(chainData.expirations || [], sel.strategy, ctx.spxPrice, sel.expType, d, spreadWidth);
        if (s) strikes = s;
      }
      if (!strikes || strikes.premium < minCred) {
        const reason = `Crédito insuficiente: ${strikes ? '$' + strikes.premium.toFixed(2) : 'sin strikes'} < $${minCred.toFixed(2)} aun con delta ${deltaMax} — no se entra`;
        console.log(`[CLIC_TV] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: FAM, stage: 'CREDITO_MINIMO', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, strategy: sel.strategy, checks: checksSnapshot }) });
        if (meta.out) meta.out.reason = reason;
        return false;
      }
      console.log(`[CLIC_TV] Crédito $${strikes.premium.toFixed(2)} con delta ${strikes.shortDelta} (${strikes.shortStrike}/${strikes.longStrike})`);
    }
    // CLIC_TV en debito (2026-10-19, decision de Guillermo; era $3.50 desde el 18-oct): pagar maximo $3.80 por contrato
    // ($380), espejo exacto del credito minimo de $1.20 en ancho 5: los dos ganan >= $120 arriesgando <= $380. Si el ATM cuesta mas, el spread se corre
    // fuera del dinero de 5 en 5 puntos mientras la pata comprada conserve delta >= clicDeltaMinDebito; si no, no se entra.
    if (forzado && !sel.isCredit && strikes) {
      const maxDeb   = tradingCfg.clicDebitoMax ?? 7.60;
      const deltaMin = tradingCfg.clicDeltaMinDebito ?? 0.30;
      const esCall   = sel.strategy === 'BULL_CALL_SPREAD';
      const lista    = ((chainData.expirations || []).find(e => e.expiry === strikes.expiry) || {}).strikes || [];
      const pata     = k => (lista.find(s => s.strike === k) || {})[esCall ? 'call' : 'put'];
      let largo = strikes.longStrike;
      while (strikes && -strikes.premium > maxDeb) {
        largo += esCall ? 5 : -5;
        const l = pata(largo), c = pata(esCall ? largo + spreadWidth : largo - spreadWidth);
        if (!l || !c || Math.abs(l.delta || 0) < deltaMin) { strikes = null; break; }
        strikes = { ...strikes, longStrike: largo, shortStrike: esCall ? largo + spreadWidth : largo - spreadWidth,
                    longDelta: +Math.abs(l.delta || 0).toFixed(3), shortDelta: +Math.abs(c.delta || 0).toFixed(3),
                    premium: +(-((l.mark || 0) - (c.mark || 0))).toFixed(2) };
      }
      if (!strikes) {
        const reason = `Débito mayor a $${maxDeb.toFixed(2)} aun corriendo el spread hasta delta ${deltaMin} — no se entra`;
        console.log(`[CLIC_TV] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: FAM, stage: 'DEBITO_MAXIMO', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, strategy: sel.strategy, checks: checksSnapshot }) });
        if (meta.out) meta.out.reason = reason;
        return false;
      }
      console.log(`[CLIC_TV] Débito $${(-strikes.premium).toFixed(2)} (${strikes.longStrike}/${strikes.shortStrike}, delta ${strikes.longDelta})`);
    }

    if (!strikes) {
      const reason = `No se encontraron strikes con delta ${targetDelta}`;
      console.log(`[SPX] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: FAM, stage: 'NO_STRIKES', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, strategy: sel.strategy, checks: checksSnapshot }) });
      if (meta.out) meta.out.reason = reason;
      return false; // no se construyo señal
    }

    // Stop técnico sugerido — el más conservador entre el último Fractal de
    // 15m (el nivel que realmente invalida la tesis direccional segun el
    // playbook; el de 2m es solo para timing de entrada, tiene mucho ruido
    // para usarse como stop) y el Muro Gamma en contra de la dirección.
    // Solo informativo en la señal, sin monitoreo/alertas en vivo.
    const fractal15m = ctx.indicators?.fractal15m || {};
    let technicalStop = null, technicalStopSource = null;
    if (direction === 'BULLISH') {
      const candidates = [fractal15m.low, effectiveGex.putWall].filter(v => v != null && v > 0);
      if (candidates.length) {
        technicalStop = Math.max(...candidates);
        technicalStopSource = technicalStop === fractal15m.low ? 'Fractal 15m' : 'Muro Gamma (Put Wall)';
      }
    } else if (direction === 'BEARISH') {
      const candidates = [fractal15m.high, effectiveGex.callWall].filter(v => v != null && v > 0);
      if (candidates.length) {
        technicalStop = Math.min(...candidates);
        technicalStopSource = technicalStop === fractal15m.high ? 'Fractal 15m' : 'Muro Gamma (Call Wall)';
      }
    }

    // Construir señal
    const signal = buildSignalSummary(sel.strategy, strikes, sel, {
      ...ctx,
      direction,
      gammaRegime: effectiveGex.regime,
      netDex:      effectiveGex.netDex,
      callWall:    effectiveGex.callWall,
      putWall:     effectiveGex.putWall,
      gammaFlip:   effectiveGex.gammaFlip,
      maxPain:     effectiveGex.maxPain,
      technicalStop,
      technicalStopSource,
      etTime:      ctx.etTime,
    });

    // Niveles de invalidacion tecnica para la salida (playbook Alejandro): Fractal
    // 15m del lado que invalida la tesis (low si es alcista, high si es bajista) y
    // POC de sesion en 15m. Separados de technicalStop (que ya combina fractal+muro
    // en un solo numero "el mas conservador") porque el monitor de salida necesita
    // los dos gatillos por separado, no un combinado.
    let fractalLevelRaw = direction === 'BULLISH' ? fractal15m.low : fractal15m.high;
    let pocLevelRaw     = ctx.indicators?.poc15m ?? null;

    // Piso de distancia minima (2026-07-23, a pedido del usuario): un nivel de
    // Fractal/POC a menos de 1.5x ATR(15m) de la entrada esta dentro del ruido
    // normal de una sola vela de 15m -- no hace falta que la tendencia se invalide
    // de verdad para tocarlo. Caso real: 5 trades el mismo dia con el Fractal a
    // 0.65x-1.14x ATR, las 5 habrian llegado al TP economico si el stop tecnico no
    // hubiera disparado antes (simulado con Black-Scholes, ~$2,700 de diferencia).
    // Si no hay ATR calculable todavia (pocas barras de sesion), se deja el nivel
    // activo tal cual (comportamiento previo a este cambio) -- falla segura hacia
    // NO relajar la proteccion cuando falta el dato, no hacia relajarla de mas.
    const atr15m = ctx.indicators?.atr15m;
    if (atr15m != null && ctx.spxPrice != null) {
      const minDist = atr15m * 1.5;
      if (fractalLevelRaw != null && Math.abs(ctx.spxPrice - fractalLevelRaw) < minDist) {
        console.log(`[SPX] Fractal 15m (${fractalLevelRaw}) a menos de 1.5x ATR15m (${atr15m.toFixed(2)}) de la entrada — no se usa como gatillo de TECHNICAL_STOP esta vez`);
        fractalLevelRaw = null;
      }
      if (pocLevelRaw != null && Math.abs(ctx.spxPrice - pocLevelRaw) < minDist) {
        console.log(`[SPX] POC 15m (${pocLevelRaw}) a menos de 1.5x ATR15m (${atr15m.toFixed(2)}) de la entrada — no se usa como gatillo de TECHNICAL_STOP esta vez`);
        pocLevelRaw = null;
      }
    }
    signal.fractalLevel = fractalLevelRaw;
    signal.pocLevel     = pocLevelRaw;

    signal.playbook       = playbookResult;
    signal.fuerzaTotal    = fuerzaTotal;
    signal.source         = source;
    signal.timeframe      = timeframe;
    signal.tf15m          = direction; // Camino B ya exige que el marco 15m confirme la misma direccion
    signal.strategyFamily = FAM;

    // Agregar parámetros de trading y TP/SL calculados
    // Credito/Riesgo minimo 20% (playbook Alejandro). Sin este filtro se podia
    // entrar con primas muy chicas arriesgando mucho por poco.
    //
    // BUG DE UNIDADES, corregido 2026-08-05 — el gate llevaba desde su creacion
    // rechazando el 100% de los direccionales de CREDITO. buildSignalSummary
    // (src/spx.js) devuelve `credit` en DOLARES totales (premium * 100 *
    // contratos), pero la formula vieja lo trataba como PUNTOS por accion:
    //     riesgoPorContrato = (spreadWidth - credito) * 100
    //                       = (15 - 200) * 100 = -18.500   <- negativo
    // y como el resultado se guardaba con `riesgo > 0 ? ... : 0`, el ratio salia
    // SIEMPRE 0%, o sea siempre por debajo del minimo de 20. Los debitos nunca
    // lo notaron porque estan exentos del gate (`!signal.isCredit`). Evidencia:
    // 64 ejecuciones direccionales historicas, las 64 de debito, CERO de credito.
    // El 05-ago se generaron 27 señales de credito validas y las 27 murieron acá.
    //
    // Se usa `maxRisk`, que la misma buildSignalSummary ya calcula bien en
    // dolares y contemplando los contratos — en vez de volver a derivarlo aca y
    // arriesgar que las dos formulas se separen otra vez.
    const primaUsd    = signal.credit || signal.debit || 0;   // dolares totales
    const contratos   = signal.contracts || 1;
    const primaPts    = primaUsd / (100 * contratos);         // puntos por accion
    const riesgoUsd   = signal.maxRisk != null
      ? signal.maxRisk
      : (spreadWidth > 0 ? (spreadWidth * 100 * contratos) - primaUsd : 0);
    const creditoRiesgoPct = riesgoUsd > 0 ? +(primaUsd / riesgoUsd * 100).toFixed(1) : 0;
    const MIN_CREDITO_RIESGO_PCT = 20;
    signal.trading = {
      delta:      targetDelta,
      tpPct:      Math.round(tpPct * 100),
      slMult:     slMult,
      spreadWidth: spreadWidth,
      // Mismo bug de unidades que el gate de arriba, en los 3 valores que se
      // muestran en la UI: la prima ya viene en dolares, no hay que volver a
      // multiplicar por 100. El breakeven, al reves, necesita PUNTOS — sumarle
      // dolares a un strike daba un nivel sin sentido (7750 - 200 = 7550).
      tpTarget:   primaUsd > 0 ? Math.round(primaUsd * tpPct) : null,
      slTarget:   primaUsd > 0 ? Math.round(primaUsd * slMult) : null,
      breakeven:  signal.strikes ? +(
        sel.strategy === 'BEAR_CALL'
          ? signal.strikes.shortStrike + primaPts
          : signal.strikes.shortStrike - primaPts
      ).toFixed(2) : null,
      creditoRiesgoPct,
      minCreditoRiesgoPct: MIN_CREDITO_RIESGO_PCT,
    };

    // Veto de muro EN SOMBRA — ver evaluarVetoMuroSombra() arriba. Solo observa:
    // se cuelga de la señal, se loguea y se congela en el registro de ejecucion,
    // pero NO participa de ninguna decision de abajo.
    signal.vetoMuroSombra = evaluarVetoMuroSombra({
      direction,
      spxPrice:    ctx.spxPrice,
      callWall:    effectiveGex.callWall,
      putWall:     effectiveGex.putWall,
      strikes,
      primaPts,
      // El TP efectivo, no el de config: si el impulso lo acorto a 15%, la cuenta
      // de "puntos que hay que recorrer hasta el TP" cambia con el, y si no la
      // sombra del muro mediria un TP que ya no es el que se va a ejecutar.
      tpPctDebito: lecturaImpulso.tpPctExigido
                   ?? (spxConfig.trading?.debit || SPX_CONFIG_DEFAULTS.trading.debit).tpPct,
      isCredit:    !!signal.isCredit,
      muroFuente:  effectiveGex.source,
      muroEdadSeg: sigmaLevelsWebhook?.updatedAt
        ? Math.round((Date.now() - new Date(sigmaLevelsWebhook.updatedAt).getTime()) / 1000)
        : null,
      spotFuente:  ctx.spotFuente,
      spotEdadSeg: ctx.spotEdadSeg,
    });
    if (signal.vetoMuroSombra?.vetaria) {
      console.log(`[SOMBRA-MURO] ${signal.strategy}: habría vetado — ${signal.vetoMuroSombra.nota}`);
    }

    // ── Direccional v2: freno del premercado + DIR-5 (2026-11-09, src/filtros_v2.js) ──
    // Se calcula SIEMPRE para el direccional automatico (sombra con el interruptor apagado) y se congela en la
    // señal y en el registro. DIR-5 mide el aire contra un TP de referencia de 30% — el que existia cuando se
    // midio —, no contra el TP de 75% de la salida nueva, que lo volveria mucho mas estricto.
    if (aplicaV2) {
      const vetoDir5 = evaluarVetoMuroSombra({
        direction, spxPrice: ctx.spxPrice, callWall: effectiveGex.callWall, putWall: effectiveGex.putWall,
        strikes, primaPts, tpPctDebito: v2cfg.dir5TpReferenciaPct, isCredit: !!signal.isCredit,
        muroFuente: effectiveGex.source, spotFuente: ctx.spotFuente, spotEdadSeg: ctx.spotEdadSeg,
      });
      signal.v2 = decidirV2({ v2: v2cfg, direction, prem: premercadoDelDia(calendario.fechaET()), vetoDir5 });
      logStrategyEvent({
        strategyFamily: FAM, stage: signal.v2.bloquea ? 'V2_BLOQUEA' : 'V2_FILTROS',
        passed: !signal.v2.bloquearia,
        reason: signal.v2.motivos.length
          ? `${signal.v2.activo ? 'Bloquea' : 'Bloquearía (sombra)'}: ${signal.v2.motivos.join(' · ')}`
          : `Pasa los filtros v2 (${signal.v2.premercado.motivo})`,
        snapshot: { direction, strategy: signal.strategy, v2: signal.v2 },
      });
    }

    // Impulso de 15m — se cuelga de la senal la MISMA lectura que ya se uso para
    // el umbral de score arriba, no una nueva: recalcularla aca la haria sobre
    // velas potencialmente distintas y el registro dejaria de explicar la
    // decision que de verdad se tomo.
    //
    // Si la senal llego hasta aca con `impulsoTardio`, es que pasó el liston de
    // 90 — o sea que el registro guarda tanto los casos que la regla encarecio y
    // aun asi entraron como, via el stage SCORE_FAIL, los que freno.
    signal.impulso = { ...lecturaImpulso, margenMuro: signal.vetoMuroSombra?.margen ?? null };
    if (signal.impulso?.impulsoTardio) {
      console.log(`[IMPULSO] ${signal.strategy}: entrada en impulso tardío que superó el 90 — ${signal.impulso.nota}`);
    }
    logStrategyEvent({
      strategyFamily: FAM, stage: 'IMPULSO',
      passed: true,   // si el impulso hubiera frenado la senal, murio en SCORE_FAIL
      reason: signal.impulso?.nota || signal.impulso?.motivo || 'sin evaluar',
      snapshot: buildStrategySnapshot(ctx, {
        direction, gex: effectiveGex, strategy: signal.strategy,
        score: playbookResult.score, impulso: signal.impulso,
      }),
    });
    logStrategyEvent({
      strategyFamily: FAM, stage: 'VETO_MURO_SOMBRA',
      passed: !signal.vetoMuroSombra?.vetaria,
      reason: signal.vetoMuroSombra?.nota || signal.vetoMuroSombra?.motivo || 'sin evaluar',
      snapshot: buildStrategySnapshot(ctx, {
        direction, gex: effectiveGex, strategy: signal.strategy,
        score: playbookResult.score, vetoMuroSombra: signal.vetoMuroSombra,
      }),
    });

    if (meta.soloPreview) {                 // CLIC_REAL: hasta aca, sin Tradier ni registro de señal
      if (meta.out) { meta.out.signal = signal; meta.out.ctx = ctx; }
      return true;
    }

    // ── Ejecución automática en Tradier (sandbox) — las 4 verticales direccionales ──
    // Ampliado 2026-07-08: antes solo credito (Bull Put/Bear Call). Los debitos
    // (Bull Call/Bear Put) — que el sistema empieza a elegir con gamma negativo,
    // ver gammaForcesDebit en selectStrategy — quedaban siempre como sugerencia
    // manual, nunca llegaban a Tradier. Confirmado con un caso real: senal valida
    // (score 80%) en PENDING toda la sesion por este hueco.
    const tradierEligible = ['BULL_PUT_SPREAD', 'BEAR_CALL_SPREAD', 'BULL_CALL_SPREAD', 'BEAR_PUT_SPREAD'].includes(signal.strategy);
    // el interruptor de auto-ejecucion es del robot; un clic es una orden explicita de Guillermo y no depende de el
    const tradierEnabled  = IS_PRODUCTION && (forzado || (spxConfig.trading || SPX_CONFIG_DEFAULTS.trading).tradierAutoExecute !== false);
    // El gate de Credito/Riesgo minimo es conceptualmente solo para credito (compara
    // prima cobrada contra el riesgo del ancho); para debito ademas tenia un bug
    // latente (credito = signal.credit||signal.maxProfit||0 caia a maxProfit, sin
    // relacion real, dando un ratio sin sentido) — se exime a debito de este gate.
    const creditoRiesgoOK = forzado || !signal.isCredit || creditoRiesgoPct >= MIN_CREDITO_RIESGO_PCT;
    if (tradierEligible && tradierEnabled && !creditoRiesgoOK) {
      signal.tradierOrder = { skipped: true, reason: `Crédito/Riesgo ${creditoRiesgoPct}% por debajo del mínimo ${MIN_CREDITO_RIESGO_PCT}% — prima muy chica para el riesgo del spread.` };
      console.log(`[Tradier] ⏳ Señal omitida — crédito/riesgo ${creditoRiesgoPct}% < ${MIN_CREDITO_RIESGO_PCT}%.`);
    } else if (tradierEligible && tradierEnabled && signal.v2?.bloquea) {
      // Direccional v2 (2026-11-09): freno del premercado o DIR-5. Queda la etapa V2_BLOQUEA en el log.
      signal.tradierOrder = { skipped: true, reason: `Direccional v2: ${signal.v2.motivos.join(' · ')}` };
      console.log(`[V2] ⏳ Señal omitida — ${signal.v2.motivos.join(' · ')}`);
    } else if (tradierEligible && tradierEnabled) {
      try {
        // No apilar: si ya hay una posicion abierta o una orden en curso, esta
        // señal se guarda como sugerencia pero NO se ejecuta automaticamente.
        // Doble capa desde el 2026-07-16 (ver hasLocalOpenSPXWPosition) — se
        // registra si las dos fuentes llegan a discrepar, para poder diagnosticar
        // si el problema de Tradier vuelve a ocurrir.
        // Con el ejecutor de TastyTrade (2026-11-09) no se le pregunta a Tradier: ver checkDirectionalAutonomous.
        const tradierDiceAbierto = viaTasty ? false : await tradier.hasOpenPosition('SPXW');
        const localDiceAbierto = hasLocalOpenSPXWPosition();
        if (!viaTasty && tradierDiceAbierto !== localDiceAbierto) {
          // 2026-08-22: solo se anota el sentido que SORPRENDE.
      //
      // El otro —Tradier si, local no— es lo ESPERADO desde el 2026-08-11: el
      // registro local excluye la Reversion a proposito, asi que cada vez que hay
      // una Reversion abierta salta un desacuerdo que no bloquea nada. Eran 1138
      // de 1199 lineas, el 24% del log entero, y el log guarda 5000 entradas: ese
      // ruido estaba DESALOJANDO diagnostico real de los mismos dias.
      //
      // Y el texto mentia: decia "se usa el mas conservador (bloquear si
      // cualquiera dice true)", que dejo de ser cierto con ese mismo cambio —
      // abajo se ve que una Reversion abierta NO bloquea a la direccional.
      if (localDiceAbierto && !tradierDiceAbierto) {
        logStrategyEvent({ strategyFamily: FAM, stage: 'POSITION_CHECK_MISMATCH', passed: null,
          reason: 'El registro local cree que hay una posicion abierta y Tradier dice que no. ' +
                  'Se bloquea por precaucion. Suele ser un cierre ya mandado que la reconciliacion ' +
                  'todavia no asento (ver la gracia en hasLocalOpenSPXWPosition).' });
      }
        }
        // Misma regla que el gate de evaluacion: una Reversion abierta no cuenta.
        const soloRevAbierta = tradierDiceAbierto ? await todoLoAbiertoConvive() : true;
        // Un clic solo choca con otro clic abierto: no compite con el robot (familias independientes).
        const yaHayTradeAbierto = forzado ? hayClicTVAbierto() : (localDiceAbierto || (tradierDiceAbierto && !soloRevAbierta));
        if (yaHayTradeAbierto) {
          signal.tradierOrder = { skipped: true, reason: 'Ya hay un trade abierto en Tradier (no es una Reversión ni un IC 1DTE) — se espera a que cierre.' };
          console.log('[Tradier] ⏳ Señal omitida — hay un trade SPXW abierto que no es una Reversión ni un IC 1DTE.');
        } else if (viaTasty && ejecutorTendencia() === 'tasty_real') {
          // Todavia no existe la ejecucion real del direccional en TastyTrade. Nunca se cae a la demo ni a Tradier
          // en silencio: no se abre y queda escrito.
          signal.tradierOrder = { skipped: true, reason: 'Ejecutor tasty_real todavía no implementado — no se abre (pasar el interruptor a tasty_demo o tradier).' };
          await anotarNoAbrioDemoTasty({ familia: FAM, ctx, strikes: signal.strikes,
            motivo: 'ejecutor tasty_real todavia no implementado', etapa: 'config' });
        } else {
          let order, paperEntry, demo = null;
          // Libro Robot SPX (fase 2, 2026-11-16): antes de abrir se mira la meta del día y el poder de compra del
          // libro, como lo haría el broker. Un error leyendo el libro no frena la entrada (queda como estaba).
          let frenoLibro = null;
          if (viaTasty) {
            try {
              const lb = cuentaDemoTendenciaActual();
              const anchoL = Math.abs((signal.strikes?.shortStrike ?? 0) - (signal.strikes?.longStrike ?? 0));
              const primaL = Math.abs(Number(signal.strikes?.premium) || 0);
              const riesgoL = Math.max(0, (signal.isCredit ? anchoL - primaL : primaL) * 100 * (signal.contracts || 1));
              if (lb.metaAlcanzada) frenoLibro = { etapa: 'meta_dia', motivo: `meta del día alcanzada: el libro Robot SPX lleva $${lb.pnlHoy} cerrados hoy (meta $${lb.metaDia}); no se abren más trades hasta mañana` };
              else if (riesgoL > lb.disponible) frenoLibro = { etapa: 'sin_bp', motivo: `sin poder de compra en el libro Robot SPX: el trade pide $${riesgoL.toFixed(0)} y hay $${lb.disponible} disponibles` };
            } catch (e) { console.error('[LIBRO-ROBOT] no se pudo leer el libro:', e.message); }
          }
          if (frenoLibro) {
            signal.tradierOrder = { skipped: true, reason: `Demo TastyTrade no abrió: ${frenoLibro.motivo}` };
            if (frenoLibro.etapa === 'meta_dia') {
              // Parar por meta no es una falla: queda en el log de decisiones, sin alerta al teléfono.
              try { logStrategyEvent({ strategyFamily: FAM, etTime: ctx?.etTime, stage: 'META_DIA_ALCANZADA', passed: false, reason: frenoLibro.motivo }); } catch {}
              console.log(`[LIBRO-ROBOT] ${frenoLibro.motivo}`);
            } else {
              await anotarNoAbrioDemoTasty({ familia: FAM, ctx, strikes: signal.strikes, motivo: frenoLibro.motivo, etapa: frenoLibro.etapa });
            }
          } else if (viaTasty) {
            // ── Demo de TastyTrade (2026-11-09): dry-run contra la cuenta real + llenado cruzando el spread ──
            const tipoOpc = /CALL/.test(signal.strategy) ? 'C' : 'P';
            const legsDemo = {
              shortSym: tradier.buildOccSymbol('SPXW', signal.strikes.expiry, tipoOpc, signal.strikes.shortStrike),
              longSym:  tradier.buildOccSymbol('SPXW', signal.strikes.expiry, tipoOpc, signal.strikes.longStrike),
            };
            const r = await ejecutorTasty.abrirDemo({ legs: legsDemo, contratos: signal.contracts, credito: !!signal.isCredit });
            if (!r.ok) {
              // Decision de Guillermo: si TastyTrade no valida la orden, no hay trade. Se avisa.
              signal.tradierOrder = { skipped: true, reason: `Demo TastyTrade no abrió: ${r.motivo}` };
              await anotarNoAbrioDemoTasty({ familia: FAM, ctx, strikes: signal.strikes, motivo: r.motivo, etapa: r.etapa });
            } else {
              order = { orderId: `DEMO-${Date.now()}`, status: 'filled', legs: legsDemo };
              paperEntry = r.marca;
              demo = { precio: r.precio, fees: r.fees, dryRun: r.dryRun };
              signal.tradierOrder = { orderId: order.orderId, status: 'filled', legs: legsDemo, broker: 'tasty_demo' };
              signal.status   = 'EXECUTED';
              signal.notes    = 'Auto-ejecutado en la demo de TastyTrade (dry-run + llenado cruzando el spread)';
              signal.actionAt = new Date().toISOString();
              signal.timingMs = Date.now() - tStart;
              console.log(`[DEMO-TASTY] ✅ Abierto ${signal.strategy} ${legsDemo.shortSym}/${legsDemo.longSym} a ${r.precio} ` +
                `(${signal.isCredit ? 'crédito' : 'débito'}, comisiones TastyTrade $${r.fees ?? '?'}) +${signal.timingMs}ms`);
            }
          } else {
            order = await tradier.placeSpreadOrder({
              strategy:       signal.strategy,
              underlyingRoot: 'SPXW',
              expiry:         signal.strikes.expiry,
              shortStrike:    signal.strikes.shortStrike,
              longStrike:     signal.strikes.longStrike,
              quantity:       signal.contracts,
              // Piso de precio en la entrada — ver limiteDeAperturaVertical.
              // Si devuelve null la orden va a mercado, como iba antes.
              netLimitPrice:  limiteDeAperturaVertical(signal.strategy, signal.strikes.premium, spxConfig?.trading),
            });
            signal.tradierOrder = { orderId: order.orderId, status: order.status, legs: order.legs };
            anotarOrdenAceptada({ familia: FAM, ctx });
            signal.status    = 'EXECUTED';
            signal.notes     = 'Auto-ejecutado en Tradier sandbox';
            signal.actionAt  = new Date().toISOString();
            signal.timingMs  = Date.now() - tStart; // desde que Camino B decidio hasta que se envio la orden
            console.log(`[Tradier] ✅ Orden enviada: ${order.orderId} (${order.status}) — ${order.legs?.shortSym} / ${order.legs?.longSym} (+${signal.timingMs}ms desde que llegó la alerta — analisis + envio de orden)`);

            // Marca del libro propio, en el instante en que sale la orden — NO
            // cuando Tradier confirma el fill. Es cuando una orden marketable de
            // verdad se habria ejecutado; el fill del sandbox puede tardar y
            // ademas viene de un libro viejo. Ver marcarPaper().
            paperEntry = await marcarPaper(order.legs, 'apertura');
          }
          if (order) {
          if (paperEntry.confiable) {
            console.log(`[PAPER] Apertura marcada en ${paperEntry.neto} (cruzando; al medio habria sido ` +
              `${paperEntry.netoAlMedio}, cruce ${paperEntry.costoCruce}) — cotizacion de ${paperEntry.edadSeg}s.`);
          } else {
            console.warn(`[PAPER] ⚠️ Apertura SIN marca confiable — ${paperEntry.motivo}. ` +
              `Este trade queda fuera del analisis de resultados.`);
          }

          // Registro dedicado para el dashboard de seguimiento (no comparte
          // el cap de 50 de spx_signals.json). Sin await entre load/save aqui, pero
          // igual pasa por el mutex — si no, un monitor de TP/SL a mitad de su propio
          // ciclo (con una copia vieja en memoria) podria guardar despues y borrar
          // este registro nuevo sin querer.
          await withExecutionsLock(() => {
            const executions = loadTradierExecutions();
            executions.unshift({
              id:            `tex-${Date.now()}`,
              signalId:      signal.id,
              timestamp:     signal.timestamp,
              strategy:      signal.strategy,
              strategyFamily: signal.strategyFamily || FAM,
              // Sello de version (2026-08-04, ver src/algo_version.js). Permite
              // atribuir cada trade a la configuracion bajo la que corrio, sin
              // depender de fechas: un mismo dia puede tener dos versiones. La
              // huella se calcula sola de los parametros que cambian el
              // comportamiento, asi que un ajuste hecho via POST /api/spx/config
              // sin anotarlo en el control de cambios igual queda separado.
              algoVersion:   sellarVersion(spxConfig, signal.strategyFamily || FAM),
              // Sello del MACD de 15m en el instante de la señal (2026-08-22).
              //
              // Es el instrumento de DIR-1, la propuesta mas vieja del backlog:
              // el filtro de direccion de 15m va atrasado y se propone que el
              // MACD pueda vetar cuando lo contradice. Para juzgarla hay que
              // saber que decia el MACD CUANDO se entro, no ahora.
              //
              // Ese dato existia solo en el snapshot del log, que guarda las
              // ultimas 5000 entradas (~10 dias): la muestra tenia techo y no
              // crecia. Sellandolo aca —igual que algoVersion— se acumula para
              // siempre y deja de depender de una retencion.
              macd15mEntrada: ctx?.indicators?.m15?.macd
                ? { hist: ctx.indicators.m15.macd.hist,
                    bullish: !!ctx.indicators.m15.macd.bullish,
                    bearish: !!ctx.indicators.m15.macd.bearish }
                : null,
              isCredit:      !!signal.isCredit, // false = debito, para que checkDirectionalTPSL sepa que formula de P&L usar
              direction:     signal.direction,
              strikes:       signal.strikes,
              expiry:        signal.strikes?.expiry,
              contracts:     signal.contracts,
              orderId:       order.orderId,
              legs:          order.legs,
              // Donde se ejecuto (2026-11-09). Los registros viejos no lo traen: sin este campo = Tradier.
              broker:        demo ? 'tasty_demo' : 'tradier',
              // La demo de TastyTrade llena en el acto, al precio cruzando de la marca. Mismo signo que el
              // avg_fill_price de Tradier: negativo = credito cobrado, positivo = debito pagado.
              status:        demo ? 'filled' : 'submitted',
              entryFillPrice: demo ? +(-paperEntry.neto).toFixed(2) : null,
              creditReceived: demo ? demo.precio : null,
              ...(demo ? { feesApertura: demo.fees, dryRunApertura: demo.dryRun } : {}),
              tpPct:         signal.trading?.tpPct ?? tpPct * 100,
              slMult:        signal.trading?.slMult ?? slMult,
              // Solo se usan si isCredit=false — % de la prima pagada, no un multiplicador.
              // El TP se acorta en impulso alcista tardio; el SL NO se toca: el pedido
              // fue cobrar antes, no arriesgar menos, y mover las dos puntas a la vez
              // dejaria sin saber cual de los dos cambios hizo el efecto.
              debitTpPct:    salidaV2 ? salidaV2.debitTpPct
                             : (lecturaImpulso.tpPctExigido
                                ?? (spxConfig.trading?.debit || SPX_CONFIG_DEFAULTS.trading.debit).tpPct),
              debitSlPct:    salidaV2 ? salidaV2.debitSlPct
                             : (spxConfig.trading?.debit || SPX_CONFIG_DEFAULTS.trading.debit).slPct,
              // Direccional v2 (2026-11-09): que dijo cada filtro y con que salida entro. Con el interruptor
              // apagado es la sombra: permite medir los filtros sobre trades nuevos sin activarlos.
              filtrosV2:     signal.v2 ?? null,
              // Niveles tecnicos de invalidacion (playbook Alejandro) — congelados al
              // momento de entrar, igual que entryCandleLow/High en la reversion.
              fractalLevel:  signal.fractalLevel ?? null,
              pocLevel:      signal.pocLevel ?? null,
              // Congelados para el trailing por PUNTOS de SPX (2026-08-04). Se
              // guardan al entrar en vez de recalcularse cada 30s: el ATR de 2m
              // exigiria traer velas en el loop rapido, y en un hold de minutos
              // no se mueve lo suficiente como para justificar esa llamada.
              // Mismo criterio que fractalLevel/pocLevel de arriba.
              entrySpx:      typeof ctx?.spxPrice === 'number' ? ctx.spxPrice : null,
              entryAtr2m:    typeof ctx?.indicators?.atr2m === 'number' ? ctx.indicators.atr2m : null,
              // Muros vigentes al entrar — para poder evaluar despues la regla
              // "TP al muro" sobre el dato que REALMENTE habia en ese momento,
              // no sobre el de ahora.
              // Gamma del momento de entrar, congelado con el trade (2026-11-09, Guillermo: "tenemos que guardar
              // toda esa data"). Para medir si el veto de muro (DIR-5) y los filtros dependen del regimen sin
              // depender del historial del Monitor, que se recorta a ~3 semanas.
              entryGamma: {
                regime:    effectiveGex?.regime ?? null,
                gammaFlip: effectiveGex?.gammaFlip ?? null,
                netGex:    sigmaLevelsWebhook?.netGex ?? ctx?.gex?.netGex ?? null,
                netDex:    effectiveGex?.netDex ?? null,
                mvs:       sigmaLevelsWebhook?.mvs ?? null,
                maxPain:   effectiveGex?.maxPain ?? null,
                callWall:  effectiveGex?.callWall ?? null,
                putWall:   effectiveGex?.putWall ?? null,
                spx:       typeof ctx?.spxPrice === 'number' ? ctx.spxPrice : null,
                fuente:    effectiveGex?.source ?? null,
              },
              entryCallWall: effectiveGex?.callWall ?? null,
              entryPutWall:  effectiveGex?.putWall  ?? null,
              // Veredicto del veto de muro EN SOMBRA, congelado con el trade
              // (2026-08-16). Va aca ademas de en la señal y en el strategy-log
              // porque este es el unico de los tres registros que NO rota: las
              // señales estan topadas en 50 y el strategy-log en 5.000 (~8
              // sesiones). Es el que permite cruzar el veredicto contra el pnl
              // real dentro de unas semanas, que es el punto del ejercicio.
              vetoMuroSombra: signal.vetoMuroSombra ?? null,
              impulso:        signal.impulso ?? null,
              // Libro paper propio (2026-08-16). `paperEntry.neto` es el precio
              // cruzando el spread segun la cadena EN VIVO de TastyTrade en el
              // instante del envio. Es la base contra la que se miden TP/SL
              // (ver baseDePrecio) y la mitad de entrada del P&L real.
              paperEntry:    paperEntry,
              paperExit:     null,
              paperPnl:      null,
              filledAt:      demo ? paperEntry.at : null,
              closedAt:      null,
              closeReason:   null,
              pnl:           null,
              pnlSource:     null,
            });
            saveTradierExecutions(executions);
          });
          } // if (order)
        }
      } catch(e) {
        // ORDEN RECHAZADA POR EL BROKER — se registra en el strategy log, no solo
        // en consola (2026-08-10).
        //
        // Antes el error vivia unicamente en signal.tradierOrder.error y en los
        // logs de Railway. El 10-ago eso escondio la PRIMERA señal de 1DTE que
        // genero el sistema: gate pasado, strikes elegidos, credito calculado, y
        // la orden rebotada por un "price must be greater than 0". La señal quedo
        // PENDING y en el strategy log no habia absolutamente nada — el mismo
        // sitio donde se mira todo lo demas mostraba un dia sin novedades.
        //
        // Una señal que se genera y no se ejecuta es el evento MAS importante de
        // registrar: significa que la estrategia acerto el setup y perdio el
        // trade por plomeria.
        signal.tradierOrder = { error: e.message };
        if (viaTasty) {
          // Un error de la demo de TastyTrade no es un rechazo de Tradier: no alimenta el detector de apagones.
          console.error('[DEMO-TASTY] ❌ Error abriendo:', e.message);
          await anotarNoAbrioDemoTasty({ familia: FAM, ctx, strikes: signal.strikes, motivo: e.message, etapa: 'error' });
        } else {
          console.error('[Tradier] ❌ Error enviando orden:', e.message);
          await anotarFalloDeOrden({ familia: FAM, error: e, ctx, strikes: signal.strikes });
        }
      }
    } else if (tradierEligible && !tradierEnabled) {
      // Ejecución pausada: se mide en la sombra qué habría pasado con el piso
      // de precio, para poder juzgarlo antes de volver a operar con dinero.
      signal.sombraLimite = await sombraDeLimiteSinEjecutar({
        familia:     FAM,
        strategy:    signal.strategy,
        expiry:      signal.strikes?.expiry,
        shortStrike: signal.strikes?.shortStrike,
        longStrike:  signal.strikes?.longStrike,
        premium:     signal.strikes?.premium,
        tradingCfg:  spxConfig?.trading,
        etTime:      ctx.etTime,
      });
    }

    // Guardar
    const signals = loadSPXSignals();
    signals.unshift(signal);
    saveSPXSignals(signals.slice(0, 50));

    const successReason = `Señal generada: ${signal.strategyName} | ${signal.strikes?.shortStrike}/${signal.strikes?.longStrike}${signal.tradierOrder?.orderId ? ' — auto-ejecutada en Tradier' : (signal.tradierOrder?.skipped ? ` — sugerencia (Tradier omitido: ${signal.tradierOrder.reason})` : '')}`;
    console.log(`[SPX] ✅ ${successReason}`);
    logStrategyEvent({ strategyFamily: FAM, stage: 'SIGNAL_BUILT', passed: true, reason: successReason, snapshot: buildStrategySnapshot(ctx, { direction, gex: effectiveGex, score: playbookResult.score, strategy: sel.strategy, checks: checksSnapshot }) });
    // El gate de Credito/Riesgo decide DESPUES de construir la señal, asi que el
    // embudo la contaba como construida y ahi se acababa el rastro: el 26-ago mato
    // 14 de 16 y no figuraba en ninguna etapa (decision del usuario 2026-09-10:
    // que tenga etapa propia). SIGNAL_BUILT se deja como estaba a proposito — la
    // señal SI se construyo, y sombra_direccion.py (DIR-1) juzga la direccion de
    // todas las construidas, llegaran o no a orden. Esta fila dice cuales no
    // llegaron y por que; misma señal, mismo timestamp de evaluacion.
    if (signal.tradierOrder?.skipped && /^Crédito\/Riesgo/.test(signal.tradierOrder.reason || '')) {
      logStrategyEvent({ strategyFamily: FAM, stage: 'GATE_CREDITO_RIESGO', passed: false,
        reason: signal.tradierOrder.reason,
        snapshot: buildStrategySnapshot(ctx, { direction, strategy: sel.strategy,
          creditoRiesgoPct: signal.trading?.creditoRiesgoPct ?? null,
          minCreditoRiesgoPct: signal.trading?.minCreditoRiesgoPct ?? null }) });
    }
    if (meta.out) meta.out.signal = signal;
    return true; // señal construida de verdad
  } catch(e) {
    console.error('[SPX] processDirectionalEntry error:', e.message);
    return false;
  }
}

// GET /api/spx/signals — lista de señales pendientes/historial
// ── Clic en TradingView → vertical 0DTE en Tradier sandbox (Guillermo 2026-10-12) ──
//
// El bot local de Polymarket vigila la posicion de BLACKBULL:US500 en el Paper Trading de TradingView:
// comprado -> abrir alcista, vendido -> abrir bajista, sin posicion -> cerrar. Aca llega esa orden.
// La estructura y los strikes salen del mismo camino del direccional automatico (selectStrategy +
// findStrikesByDelta), 1 contrato, familia CLIC_TV. Sin TP/SL: se cierra con el clic o 30 min antes del cierre.
//
// Esta API no tiene usuario/contraseña, asi que este endpoint exige su propia clave (CLIC_TOKEN en Railway).
// Sin CLIC_TOKEN configurado queda apagado.
function hayClicTVAbierto() {
  return loadTradierExecutions().some(e => e.strategyFamily === 'CLIC_TV' && (e.status === 'submitted' || e.status === 'filled'));
}
function horaETmin() {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date());
  return +p.find(x => x.type === 'hour').value * 60 + +p.find(x => x.type === 'minute').value;
}
app.post('/api/spx/clic', async (req, res) => {
  const clave = process.env.CLIC_TOKEN;
  if (!clave) return res.status(503).json({ ok: false, error: 'CLIC_TOKEN no configurado: clics apagados' });
  const dada = String(req.get('x-clic-token') || '');
  if (dada.length !== clave.length || !require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(clave))) {
    return res.status(401).json({ ok: false, error: 'clave inválida' });
  }
  const { accion } = req.body || {};
  const direccion = String((req.body || {}).direccion || '').toUpperCase();
  try {
    if (accion === 'cerrar') {
      const marcadas = [];
      await withExecutionsLock(() => {
        const execs = loadTradierExecutions();
        for (const e of execs) {
          if (e.strategyFamily === 'CLIC_TV' && (e.status === 'submitted' || e.status === 'filled') && !e.cierreClicPedido) {
            e.cierreClicPedido = new Date().toISOString();
            marcadas.push(e.id);
          }
        }
        if (marcadas.length) saveTradierExecutions(execs);
      });
      if (!marcadas.length) return res.json({ ok: true, nada: true, mensaje: 'no había posición de clic abierta' });
      await checkDirectionalTPSL();          // cierra ya, sin esperar al ciclo de 30 s
      const ex = loadTradierExecutions().filter(e => marcadas.includes(e.id));
      return res.json({ ok: true, cerradas: ex.map(e => ({ id: e.id, status: e.status,
        closeOrderSentAt: e.closeOrderSentAt || null, closeReason: e.closeReason || null })) });
    }
    if (accion !== 'abrir' || !['BULLISH', 'BEARISH'].includes(direccion)) {
      return res.status(400).json({ ok: false, error: 'accion debe ser abrir (con direccion BULLISH/BEARISH) o cerrar' });
    }
    if (!isMarketHours()) return res.json({ ok: false, error: 'mercado cerrado' });
    const m = horaETmin();
    if (m < 9 * 60 + 31 || m > 15 * 60 + 15) {
      return res.json({ ok: false, error: 'fuera de la ventana de clics (9:31-15:15 ET): el seguro cierra a las 15:30' });
    }
    const abierta = loadTradierExecutions().find(e => e.strategyFamily === 'CLIC_TV' && (e.status === 'submitted' || e.status === 'filled'));
    if (abierta) {
      return res.json({ ok: abierta.direction === direccion, yaAbierta: true, id: abierta.id, direction: abierta.direction,
        error: abierta.direction === direccion ? undefined : 'hay un clic abierto en la otra dirección: hay que cerrarlo primero' });
    }
    const out = {};
    const hecho = await processDirectionalEntry(direccion, { source: 'CLIC_TV', timeframe: 'clic', forzado: true, out });
    const sig = out.signal;
    res.json({ ok: !!(hecho && sig?.tradierOrder?.orderId), local: !IS_PRODUCTION,
      motivo: out.reason || sig?.tradierOrder?.reason || sig?.tradierOrder?.error || null,
      estrategia: sig?.strategy,
      strikes: sig?.strikes ? { corto: sig.strikes.shortStrike, largo: sig.strikes.longStrike, vence: sig.strikes.expiry, prima: sig.strikes.premium } : null,
      orderId: sig?.tradierOrder?.orderId || null, contratos: sig?.contracts });
  } catch (e) {
    console.error('[CLIC_TV] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── IRONBALLS — alertas de Pipe → vertical en Tradier sandbox (Guillermo 2026-11-01) ──
//
// El lector local (ironballs/lector.js, en el PC: GOWA vive en 127.0.0.1) vigila el grupo
// "📈 Canal Oficial - Iron Balls 📈" de la linea USA y manda aca cada "Options Alert" y cada
// "⚠️ CLOSED" con su texto CRUDO. El servidor re-parsea con src/ironballs.js: no confia en lo
// que le diga el lector. Mismo molde que CLIC_TV —clave propia, familia propia que no cruza
// con nadie, cierre por pedido en checkDirectionalTPSL— con dos diferencias: los strikes y el
// vencimiento los pone Pipe (no findStrikesByDelta), y nace en SOMBRA (kill-switch apagado).
//
// Cada alerta queda en ironballs_alertas.json con su desenlace (ABIERTA, SOMBRA, TARDE,
// YA_CERRADA, NO_SOPORTADA...) y, si se pudo, la cotizacion EN VIVO de la cadena de Tasty en
// ese instante, para medir cuanto se pierde por copiar tarde contra lo que publico Pipe.
//
// Sin IRONBALLS_TOKEN en Railway el endpoint queda apagado.
const IRONBALLS_ALERTAS_FILE = path.join(DATA_DIR, 'ironballs_alertas.json');
const IRONBALLS_ALERTAS_MAX = 1000;
function loadIronBallsAlertas() {
  try { return JSON.parse(fs.readFileSync(IRONBALLS_ALERTAS_FILE, 'utf8')); } catch (e) { return []; }
}
function guardarIronBallsAlerta(reg) {
  const lista = loadIronBallsAlertas();
  lista.unshift(reg);
  fs.writeFileSync(IRONBALLS_ALERTAS_FILE, JSON.stringify(lista.slice(0, IRONBALLS_ALERTAS_MAX), null, 2), 'utf8');
}
function ironBallsVivas() {
  return loadTradierExecutions().filter(e => e.strategyFamily === 'IRONBALLS' && (e.status === 'submitted' || e.status === 'filled'));
}
function hhmmAMin(s, porDefecto) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? (+m[1]) * 60 + (+m[2]) : porDefecto;
}
let ironBallsEnCurso = Promise.resolve();   // serializa: dos alertas seguidas no deben pisarse el cupo

// Demo PROPIA de Iron Balls en TastyTrade (Guillermo 2026-11-03): dry-run + llenado simulado, $2.000 aparte de la
// demo del Clic, ntfy al abrir y al cerrar. Nunca manda una orden real (ver src/ironballs_demo.js).
// Se apaga con trading.ironballs.demoTasty = false.
const { crearIronBallsDemo } = require('./src/ironballs_demo');
const ironBallsDemo = crearIronBallsDemo({
  tt, dataDir: DATA_DIR, horaETmin,
  disponibleLibro: () => libroIronBalls().disponible,   // 2026-11-16: libro Iron Balls de $10.000 (Pipe + Alejandro)
  // 2026-11-10 Guillermo: "mismas reglas para pipe" — TP 50% del crédito apenas abre, stop -$150 por contrato,
  // su CLOSED solo cierra si vamos en positivo (si no, sigue a TP/stop/15:30), seguro 15:30 ET.
  stopUsd: Number(process.env.IRONBALLS_PIPE_STOP_USD) || 150,
  tpPct: Number(process.env.IRONBALLS_PIPE_TP_PCT) || 0.5,
  // 2026-11-23 Guillermo: los spreads de crédito de 5 pts se amplían a 10 (stop −$300, TP 50%: stop ≈ 2× TP).
  // IRONBALLS_ANCHO_PTS=0 vuelve a copiar el ancho del profe.
  anchoObjetivo: process.env.IRONBALLS_ANCHO_PTS != null ? Number(process.env.IRONBALLS_ANCHO_PTS) : 10,
  avisar: (texto, titulo, tag = 'bell') => fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: 'bitacora_gcarvaja51', title: titulo, message: texto, priority: 4, tags: [tag] }),
  }).catch(() => {}),
});
ironBallsDemo.vigilar();
app.get('/api/ironballs/demo', (req, res) => res.json(ironBallsDemo.resumen()));

app.post('/api/ironballs/alerta', async (req, res) => {
  const clave = process.env.IRONBALLS_TOKEN;
  if (!clave) return res.status(503).json({ ok: false, error: 'IRONBALLS_TOKEN no configurado: lector apagado' });
  const dada = String(req.get('x-ironballs-token') || '');
  if (dada.length !== clave.length || !require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(clave))) {
    return res.status(401).json({ ok: false, error: 'clave inválida' });
  }
  const { alertId, mensajeAt, texto, yaCerrada, prueba, autor, grupo } = req.body || {};
  if (!alertId || !texto || !mensajeAt || isNaN(new Date(mensajeAt))) {
    return res.status(400).json({ ok: false, error: 'faltan alertId, mensajeAt (ISO) o texto' });
  }
  // prueba:true = prueba forzada de punta a punta (2026-11-03): solo la demo de Tasty, marcada aparte; nunca Tradier
  // autor/grupo (2026-11-10): rastro de quien la mando y en que grupo (Canal Oficial o Chat VIP)
  const trabajo = ironBallsEnCurso.then(() => procesarAlertaIronBalls({ alertId: String(alertId), mensajeAt, texto: String(texto), yaCerrada: !!yaCerrada, prueba: prueba === true,
    autor: String(autor || 'Pipe Andrade').slice(0, 60), grupo: String(grupo || 'Canal Oficial').slice(0, 60) }));
  ironBallsEnCurso = trabajo.catch(() => {});
  try {
    res.json(await trabajo);
  } catch (e) {
    console.error('[IRONBALLS] Error:', e.message);
    logStrategyEvent({ strategyFamily: 'IRONBALLS', stage: 'ERROR', passed: false, reason: `Excepción no manejada: ${e.message}` });
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function procesarAlertaIronBalls({ alertId, mensajeAt, texto, yaCerrada, prueba = false, autor = 'Pipe Andrade', grupo = 'Canal Oficial' }) {
  // Idempotente por id del mensaje de WhatsApp: el lector puede reenviar tras un corte.
  const previa = loadIronBallsAlertas().find(a => a.alertId === alertId);
  if (previa) return { ok: true, repetida: true, estado: previa.estado, motivo: 'ya procesada', id: previa.execId || null };

  const p = ironballs.parsearMensaje(texto, mensajeAt);
  const ahora = new Date();
  const minET = calendario.minutosET(ahora);
  const etTime = `${Math.floor(minET / 60)}:${String(minET % 60).padStart(2, '0')}`;
  const edadMin = +((ahora - new Date(mensajeAt)) / 60000).toFixed(1);
  const base = { alertId, mensajeAt, recibidaAt: ahora.toISOString(), edadMin, version: ironballs.VERSION, fuente: 'PIPE', autor, grupo, ...(prueba ? { prueba: true } : {}) };
  const terminar = (estado, motivo, extra = {}) => {
    const reg = { ...base, tipo: p?.tipo || 'desconocido', estado, motivo, parse: p, ...extra };
    guardarIronBallsAlerta(reg);
    logStrategyEvent({ strategyFamily: 'IRONBALLS', etTime, stage: `IRONBALLS_${estado}`, passed: ['ABIERTA', 'CIERRE_PEDIDO', 'DEMO_ABIERTA', 'CIERRE_DEMO'].includes(estado),
      reason: `${p?.tipo || '?'} ${p?.clave || ''}: ${motivo}`, snapshot: { alertId, edadMin, ...extra } });
    console.log(`[IRONBALLS] ${estado} — ${p?.clave || alertId}: ${motivo}`);
    return { ok: true, estado, motivo, clave: p?.clave || null, ...extra };
  };

  if (!p) return terminar('IGNORADA', 'no es ni una "Options Alert" ni un "CLOSED"');

  // ── CIERRE ──
  if (p.tipo === 'cierre') {
    if (!p.ok) return terminar('CIERRE_ILEGIBLE', p.motivo);
    const pipe = { pct: p.pct, resultadoDolares: p.resultadoDolares };
    // Demo de Tasty primero (2026-11-03): si hay una demo abierta con esa clave, se cierra y avisa por ntfy.
    let demo = null;
    try {
      // 2026-11-10: soloSiGana — el CLOSED de Pipe cierra solo si para nosotros va en positivo neto (mismas reglas que Alejandro)
      const d = await ironBallsDemo.cerrar({ clave: p.clave, soloSiGana: true, motivo: 'CLOSED_PIPE', pipe });
      demo = { estado: d.estado, motivo: d.motivo, pnlUsd: d.registro?.pnlUsd ?? null, id: d.registro?.id || null };
    } catch (e) { demo = { estado: 'DEMO_ERROR', motivo: e.message }; }
    if (prueba) return terminar('CIERRE_DEMO', `prueba: ${demo.motivo}`, { pipe, demo });
    if (demo?.estado === 'SIGUE_ABIERTA') return terminar('CLOSED_EN_NEGATIVO', `demo Tasty: ${demo.motivo}`, { pipe, demo });
    let marcada = null;
    await withExecutionsLock(() => {
      const execs = loadTradierExecutions();
      const ex = execs.find(e => e.strategyFamily === 'IRONBALLS' && (e.status === 'submitted' || e.status === 'filled') &&
                                 !e.cierreIronPedido && e.ironballs?.clave === p.clave);
      if (ex) {
        ex.cierreIronPedido = ahora.toISOString();
        ex.ironballs = { ...ex.ironballs, cierre: { alertId, mensajeAt, ...pipe } };
        marcada = { id: ex.id, status: ex.status, orderId: ex.orderId };
        saveTradierExecutions(execs);
      }
    });
    if (!marcada && demo?.estado === 'DEMO_CERRADA') return terminar('CIERRE_DEMO', `demo Tasty: ${demo.motivo}`, { pipe, demo });
    if (!marcada) return terminar('CIERRE_SIN_POSICION', 'Pipe cerró algo que no tenemos abierto (sombra, tarde o segundo cierre parcial)', { pipe, demo });
    // Si la entrada todavia no lleno, el monitor la cierra apenas llene (o la limpia cleanupStalePendingOrders).
    if (marcada.status === 'filled' && isMarketHours()) await checkDirectionalTPSL();
    const ex = loadTradierExecutions().find(e => e.id === marcada.id) || {};
    return terminar('CIERRE_PEDIDO', marcada.status === 'filled'
      ? `cierre mandado (${ex.closeReason || 'en curso'})` : 'la entrada no había llenado: se cierra apenas llene',
      { pipe, demo, execId: marcada.id, closeOrderSentAt: ex.closeOrderSentAt || null });
  }

  // ── APERTURA ──
  if (!p.ok) return terminar('NO_SOPORTADA', p.motivo);
  const v = p.vertical;
  const cfg = (loadSPXConfig().trading || {}).ironballs || {};
  const fecha = calendario.fechaET(ahora);
  const dte = Math.round((new Date(v.expiry + 'T12:00:00Z') - new Date(fecha + 'T12:00:00Z')) / 86400000);

  if (yaCerrada) return terminar('YA_CERRADA', 'el CLOSED llegó junto con la alerta: Pipe ya había salido');
  if (v.expiry < fecha) return terminar('VENCIDA', `vence ${v.expiry}, hoy es ${fecha}`);
  if (edadMin > (cfg.maxEdadAlertaMin ?? 5)) return terminar('TARDE', `la alerta tiene ${edadMin} min (máximo ${cfg.maxEdadAlertaMin ?? 5})`);
  // la prueba forzada puede correr fuera de horario (2026-11-03, Guillermo desde Madrid: "una prueba ficticia ahora"):
  // de madrugada las opciones del SPX cotizan en la sesion global de Cboe (GTH). Solo toca la demo, nunca Tradier.
  if (!prueba && !isMarketHours()) return terminar('FUERA_DE_HORARIO', 'mercado cerrado');
  if (!prueba && !calendario.enVentanaET(hhmmAMin(cfg.ventanaDesdeET, 571), hhmmAMin(cfg.ventanaHastaET, 915))) {
    return terminar('FUERA_DE_HORARIO', `fuera de la ventana ${cfg.ventanaDesdeET || '09:31'}–${cfg.ventanaHastaET || '15:15'} ET`);
  }

  // Cotizacion EN VIVO (Tasty) — se toma aunque este en sombra: es la medicion.
  const sym = (k) => tradier.buildOccSymbol('SPXW', v.expiry, v.tipo, k);
  const legs = { shortSym: sym(v.shortStrike), longSym: sym(v.longStrike) };
  let vivo = null;
  try {
    const cot = await cotizarPatasFresco([legs.shortSym, legs.longSym], 'IRONBALLS');
    if (cot) {
      const neto = +(Number(cot.q[legs.shortSym].mark) - Number(cot.q[legs.longSym].mark)).toFixed(2);
      vivo = { neto: Math.abs(neto), edadSeg: cot.edadSeg, fuente: cot.fuente,
               diferenciaVsPipe: +(Math.abs(neto) - p.prima).toFixed(2) };   // + = mejor que Pipe en credito
    }
  } catch (e) { /* la medicion nunca bloquea */ }
  const spot = await precioSPXFresco({ rapido: true }).catch(() => null);
  const medicion = { primaPipe: p.prima, vivo, spotPipe: p.spot, spotAhora: spot?.price ?? null };

  // Demo de Iron Balls en TastyTrade (2026-11-03): dry-run + llenado simulado + ntfy. Independiente del kill-switch
  // de Tradier; se apaga con demoTasty: false.
  if (cfg.demoTasty !== false || prueba) {
    try {
      const d = await ironBallsDemo.abrir(p, { alertId, mensajeAt, edadMin, prueba, autor });
      medicion.demo = { estado: d.estado, motivo: d.motivo, id: d.registro?.id || null, precio: d.registro?.precioEntrada ?? null };
    } catch (e) { medicion.demo = { estado: 'DEMO_ERROR', motivo: e.message }; }
  }
  if (prueba) return terminar(medicion.demo?.estado || 'DEMO_ERROR', `prueba: ${medicion.demo?.motivo || ''}`, medicion);

  if (cfg.tradierAutoExecute === false) {
    return terminar(medicion.demo?.estado === 'DEMO_ABIERTA' ? 'DEMO_ABIERTA' : 'SOMBRA',
      `Tradier apagado${medicion.demo ? ` · demo Tasty: ${medicion.demo.motivo}` : ': se registra, no se opera'}`, medicion);
  }
  if (!IS_PRODUCTION) return terminar('LOCAL', 'servidor local: no ejecuta', medicion);

  const vivas = ironBallsVivas();
  if (vivas.some(e => e.ironballs?.clave === p.clave)) return terminar('DUPLICADA', 'ya hay una abierta con esos strikes', medicion);
  if (vivas.length >= (cfg.maxAbiertas ?? 3)) return terminar('CUPO_LLENO', `${vivas.length} abiertas (máximo ${cfg.maxAbiertas ?? 3})`, medicion);

  // Precio limite: sobre el mid EN VIVO si lo hay; si no, sobre la prima que publico Pipe.
  const premiumBase = vivo?.neto > 0 ? vivo.neto : p.prima;
  const ctx = { etTime, spxPrice: spot?.price ?? null };
  const strikes = { shortStrike: v.shortStrike, longStrike: v.longStrike, expiry: v.expiry, premium: premiumBase,
                    spreadWidth: v.ancho, primaPipe: p.prima };
  let order;
  try {
    order = await tradier.placeSpreadOrder({
      strategy: v.strategy, underlyingRoot: 'SPXW', expiry: v.expiry,
      shortStrike: v.shortStrike, longStrike: v.longStrike, quantity: 1,
      netLimitPrice: limiteDeAperturaVertical(v.strategy, premiumBase),
    });
  } catch (e) {
    await anotarFalloDeOrden({ familia: 'IRONBALLS', error: e, ctx, strikes });
    return terminar('RECHAZADA', `el broker rechazó la orden: ${e.message}`, medicion);
  }
  anotarOrdenAceptada({ familia: 'IRONBALLS', ctx });
  const paperEntry = await marcarPaper(order.legs, 'apertura');
  const execId = `tex-${Date.now()}`;
  await withExecutionsLock(() => {
    const executions = loadTradierExecutions();
    executions.unshift({
      id: execId, signalId: null, timestamp: ahora.toISOString(), fechaET: fecha,
      strategy: v.strategy, strategyFamily: 'IRONBALLS', direction: v.direction,
      algoVersion: { huella: ironballs.VERSION, familia: 'IRONBALLS',
                     commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || null,
                     sellado: ahora.toISOString(), parametros: cfg },
      isCredit: v.strategy === 'BULL_PUT_SPREAD' || v.strategy === 'BEAR_CALL_SPREAD',
      expType: `${dte}DTE`, strikes, expiry: v.expiry, contracts: 1,
      orderId: order.orderId, legs: order.legs, status: 'submitted',
      entryFillPrice: null, creditReceived: null,
      tpPct: null, slMult: null, debitTpPct: null, debitSlPct: null,   // SIN TP/SL: sale con el CLOSED de Pipe
      fractalLevel: null, pocLevel: null, entrySpx: ctx.spxPrice, entryAtr2m: null,
      cierreForzadoET: '15:30',
      ironballs: { alertId, mensajeAt, clave: p.clave, primaPipe: p.prima, dtePipe: p.dte, spotPipe: p.spot,
                   enlace: p.enlace, edadMin, vivo },
      paperEntry, paperExit: null, paperPnl: null,
      filledAt: null, closedAt: null, closeReason: null, pnl: null, pnlSource: null,
    });
    saveTradierExecutions(executions);
  });
  return terminar('ABIERTA', `${v.strategy} ${v.shortStrike}/${v.longStrike} ${v.expiry} — límite sobre ${premiumBase} ` +
    `(Pipe ${p.prima}${vivo ? `, vivo ${vivo.neto}` : ''}). Orden ${order.orderId}.`, { ...medicion, execId, orderId: order.orderId });
}

// Lo que llego y que paso con cada alerta — para el informe y para la Torre.
app.get('/api/ironballs/alertas', (req, res) => {
  const lista = loadIronBallsAlertas();
  const limite = Math.min(Number(req.query.limit) || 100, IRONBALLS_ALERTAS_MAX);
  const porEstado = {};
  for (const a of lista) porEstado[a.estado] = (porEstado[a.estado] || 0) + 1;
  const cfg = (loadSPXConfig().trading || {}).ironballs || {};
  res.json({ ok: true, encendida: cfg.tradierAutoExecute !== false, lectorConfigurado: !!process.env.IRONBALLS_TOKEN,
             total: lista.length, porEstado, vivas: ironBallsVivas().map(e => ({ id: e.id, strategy: e.strategy,
             clave: e.ironballs?.clave, status: e.status, cierreIronPedido: e.cierreIronPedido || null })),
             alertas: lista.slice(0, limite) });
});

// ── IRONBALLS — entradas de ALEJANDRO (foto OptionStrat) → demo propia en TastyTrade (Guillermo 2026-11-10) ──
//
// El lector vigila tambien "Operaciones by Iron Balls" (linea Colombia). Cada FOTO de Alejandro o Emerson llega
// aca en base64; Claude la lee (src/ironballs_ale.js) y, si es una captura de OptionStrat con una vertical del SPX,
// se abre en la demo de Alejandro (1 contrato, stop -$150 por contrato). Los TEXTOS de Alejandro tambien llegan:
// "Fuera +40" cierra la demo abierta, "Nivel de control" y "Dentro con X" se anotan. Nunca toca Tradier ni la
// cuenta real (solo /orders/dry-run).
const ironBallsAleDemo = crearIronBallsDemo({
  tt, dataDir: DATA_DIR, horaETmin, archivo: 'ironballs_ale_demo.json', fuente: 'Alejandro',
  disponibleLibro: () => libroIronBalls().disponible,
  stopUsd: Number(process.env.IRONBALLS_ALE_STOP_USD) || 150, maxAbiertas: 2,
  tpPct: Number(process.env.IRONBALLS_ALE_TP_PCT) || 0.5,   // 2026-11-10 Guillermo: TP 50% del crédito apenas abre
  anchoObjetivo: process.env.IRONBALLS_ANCHO_PTS != null ? Number(process.env.IRONBALLS_ANCHO_PTS) : 10,   // 2026-11-23: 5 → 10 pts
  avisar: (texto, titulo, tag = 'bell') => fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: 'bitacora_gcarvaja51', title: titulo, message: texto, priority: 4, tags: [tag] }),
  }).catch(() => {}),
});
ironBallsAleDemo.vigilar();
app.get('/api/ironballs/ale/demo', (req, res) => res.json(ironBallsAleDemo.resumen()));

// ══ DEMO TASTY: los libros (Guillermo 2026-11-16) ═══════════════════════════════════════════════════════════════════
// Cuatro libros de $10.000, cada uno con su saldo, que nunca se suman: Entradas Manuales (tus clics, src/clic_real.js),
// Señales Sigma (src/libro_senales.js), Robot SPX (ejecutor tasty_demo) e Iron Balls (Pipe + Alejandro,
// src/ironballs_demo.js). Todos simulan con la cadena real de TastyTrade y solo piden /orders/dry-run.
const CAPITAL_LIBRO_IRONBALLS = Number(process.env.LIBRO_IRONBALLS_CAPITAL || 10000);
function libroIronBalls() {
  const p = ironBallsDemo.saldo(), a = ironBallsAleDemo.saldo();
  const realizado = +(p.realizado + a.realizado).toFixed(2), reservado = +(p.reservado + a.reservado).toFixed(2);
  const saldo = +(CAPITAL_LIBRO_IRONBALLS + realizado).toFixed(2);
  return { capital: CAPITAL_LIBRO_IRONBALLS, saldo, realizado, reservado, disponible: +(saldo - reservado).toFixed(2) };
}

const { crearLibroSenales } = require('./src/libro_senales');
const decisionCierre = require('./src/decision_cierre');
const URL_PUBLICA = (process.env.URL_PUBLICA || 'https://web-production-23473.up.railway.app').replace(/\/$/, '');
const libroSenales = crearLibroSenales({
  dataDir: DATA_DIR, calendario,
  cotizar: (simbolos, opciones) => cotizarPatasTasty(simbolos, opciones),
  dryRun: (cuerpo) => ejecutorTasty.dryRun(cuerpo),
  // Vencimientos (2026-11-19): precio del subyacente para liquidar las patas vencidas al intrínseco.
  // El libro decide qué dato sirve (`fuente`: last | open | prev-close); aquí solo se lee de /market-data.
  precioSubyacente: async (activo, { fuente }) => {
    const sim = activo === 'SPXW' ? 'SPX' : activo;
    const it = (await tt._req(`/market-data?symbols[]=${encodeURIComponent(sim)}`))?.data?.items?.[0];
    const x = it ? parseFloat(it[fuente]) : NaN;
    return Number.isFinite(x) ? { precio: x, fuente } : null;
  },
  // Cierre a decisión de Guillermo (2026-11-19): diferencia > 30% con el cierre del profe → correo + ntfy con el link.
  // El WhatsApp lo manda el lector del PC desde la cola (/api/libros/senales/avisos-ws).
  pedirDecision: async (t, { clave, recordatorio }) => {
    const link = decisionCierre.linkDecision(URL_PUBLICA, t.id, clave);
    const correo = decisionCierre.correoDecision(t, link, { recordatorio });
    fetch('https://ntfy.sh/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'bitacora_gcarvaja51', title: correo.asunto, priority: 5, tags: ['question'],
                             message: decisionCierre.textoDecision(t, link, { recordatorio }), click: link,
                             actions: [{ action: 'view', label: 'Decidir', url: link }] }),
    }).catch(() => {});
    // Railway bloquea el SMTP (Connection timeout, 2026-11-19): el correo lo manda el lector del PC con el WhatsApp.
    if (process.env.CORREO_DESDE_SERVIDOR !== '1') return;
    try {
      const r = await decisionCierre.enviarCorreo(correo);
      console.log(`[LIBRO_SENALES] decisión ${t.id} ${t.activo}: correo ${r.ok ? 'enviado' : `NO enviado (${r.motivo})`}`);
    } catch (e) { console.error(`[LIBRO_SENALES] decisión ${t.id}: correo falló: ${e.message}`); }
  },
  // Rolls/ajustes en foto o texto libre (2026-11-18): los lee Claude y el libro los aplica a la posición del demo.
  interpretar: async ({ texto, imagenB64, mime }) => {
    const sg = require('./src/sigma_gestion');
    const { lectura, ms } = await sg.interpretarGestion({ texto, imagenB64, mime });
    const g = sg.aGestiones(lectura);
    console.log(`[LIBRO_SENALES] gestión leída por Claude en ${ms} ms: ${g.ok ? g.gestiones.map((x) => `${x.activo} ${x.accion} cierra ${x.cerrar.length} abre ${x.abrir.length}`).join(' | ') : g.motivo}`);
    return g;
  },
});
// La misma clave del lector de Iron Balls: el lector es uno solo y barre los dos canales.
function claveLectorValida(req) {
  const clave = process.env.IRONBALLS_TOKEN;
  if (!clave) return { ok: false, status: 503, error: 'IRONBALLS_TOKEN no configurado: lector apagado' };
  const dada = String(req.get('x-ironballs-token') || '');
  if (dada.length !== clave.length || !require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(clave))) {
    return { ok: false, status: 401, error: 'clave inválida' };
  }
  return { ok: true };
}
app.post('/api/libros/senales/alerta', async (req, res) => {
  const v = claveLectorValida(req);
  if (!v.ok) return res.status(v.status).json({ ok: false, error: v.error });
  const { alertId, mensajeAt, texto, autorJid, imagenB64, mime } = req.body || {};
  if (!alertId || (!texto && !imagenB64) || !mensajeAt || isNaN(new Date(mensajeAt))) {
    return res.status(400).json({ ok: false, error: 'faltan alertId, mensajeAt (ISO) y texto o imagenB64' });
  }
  try {
    res.json(await libroSenales.procesarAlerta({ alertId: String(alertId), mensajeAt, texto: String(texto || '').slice(0, 4000),
                                                 autorJid: String(autorJid || '').slice(0, 60),
                                                 imagenB64: imagenB64 ? String(imagenB64) : null, mime: String(mime || 'image/jpeg') }));
  } catch (e) {
    console.error('[LIBRO_SENALES] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});
// Recalcula a mano el margen de lo abierto (el tick lo hace solo una vez al día desde las 10:00 ET).
app.post('/api/libros/senales/margen', async (req, res) => {
  const v = claveLectorValida(req);
  if (!v.ok) return res.status(v.status).json({ ok: false, error: v.error });
  try { res.json({ ok: true, margenDia: await libroSenales.recalcularMargen() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Reprograma una señal pendiente: { id, desde (ISO), motivo }. No entra antes de `desde`; vence 30 min después.
app.post('/api/libros/senales/reprogramar', async (req, res) => {
  const v = claveLectorValida(req);
  if (!v.ok) return res.status(v.status).json({ ok: false, error: v.error });
  const { id, desde, motivo } = req.body || {};
  if (!id || !desde) return res.status(400).json({ ok: false, error: 'faltan id y desde (ISO)' });
  try { res.json(await libroSenales.reprogramar(String(id), String(desde), String(motivo || ''))); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Carga única del historial de senales-sigma/datos/demo.json (11 trades, "antes de la regla"). No pisa nada.
app.post('/api/libros/senales/importar', async (req, res) => {
  const v = claveLectorValida(req);
  if (!v.ok) return res.status(v.status).json({ ok: false, error: v.error });
  try { res.json(await libroSenales.importarDemoJson(req.body?.demo || {}, req.body?.senales || {})); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// ── Cierres a decisión de Guillermo (2026-11-19) — ver src/decision_cierre.js ──
// El link del correo/WhatsApp: GET muestra la página (nunca ejecuta), POST con la clave del trade ejecuta.
// Fuera de /api/ a propósito: la clave propia de cada trade hace de puerta.
app.get('/api/libros/senales/decidir/:id', async (req, res) => {
  try {
    const v = await libroSenales.verDecision(String(req.params.id), String(req.query.c || ''));
    res.status(v.ok ? 200 : 404).type('html').send(decisionCierre.paginaDecision(v, { id: String(req.params.id), clave: String(req.query.c || '') }));
  } catch (e) { res.status(500).type('html').send(decisionCierre.paginaResultado({ ok: false, motivo: e.message })); }
});
app.post('/api/libros/senales/decidir/:id', async (req, res) => {
  try {
    const r = await libroSenales.decidir(String(req.params.id), String(req.body?.c || ''), String(req.body?.accion || ''));
    console.log(`[LIBRO_SENALES] decisión de Guillermo sobre ${req.params.id}: ${req.body?.accion} → ${r.estado || r.motivo}`);
    res.status(r.ok ? 200 : 400).type('html').send(decisionCierre.paginaResultado(r));
  } catch (e) { res.status(500).type('html').send(decisionCierre.paginaResultado({ ok: false, motivo: e.message })); }
});
// Cola de WhatsApp para el lector del PC: toma los avisos pendientes (ya con el texto y el link) y devuelve los que fallaron.
app.post('/api/libros/senales/avisos-ws', async (req, res) => {
  const v = claveLectorValida(req);
  if (!v.ok) return res.status(v.status).json({ ok: false, error: v.error });
  try {
    if (req.body?.devolver != null) return res.json(await libroSenales.devolverAvisoWs(req.body.devolver));
    const avisos = (await libroSenales.tomarAvisosWs()).map((a) => ({
      seq: a.seq, id: a.trade.id,
      texto: decisionCierre.textoDecision(a.trade, decisionCierre.linkDecision(URL_PUBLICA, a.trade.id, a.clave), { recordatorio: a.tipo === 'recordatorio' }),
      correo: decisionCierre.correoDecision(a.trade, decisionCierre.linkDecision(URL_PUBLICA, a.trade.id, a.clave), { recordatorio: a.tipo === 'recordatorio' }),
    }));
    res.json({ ok: true, avisos });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/libros/senales', async (req, res) => {
  try { res.json(await libroSenales.resumen({ marcar: req.query.marcar !== '0' })); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Vencimientos: cada 5 min se liquidan las patas vencidas (desde las 16:05 ET del día del vencimiento).
setInterval(() => {
  libroSenales.liquidarVencimientos()
    .then((r) => { for (const x of r) console.log(`[LIBRO_SENALES] vencimiento ${x.id} ${x.activo}: ${x.estado} neto ${x.neto}${x.asignacion ? ' (asignación)' : ''}`); })
    .catch((e) => console.error('[LIBRO_SENALES] vencimientos:', e.message));
}, 5 * 60000);
// Reintentos: aperturas dentro de sus 30 min y cierres que no tuvieron precio. Solo con mercado abierto.
setInterval(() => {
  if (!calendario.enHorarioDeMercado()) return;
  libroSenales.tick().catch((e) => console.error('[LIBRO_SENALES] tick:', e.message));
}, 60000);

// ── Espejo del Robot SPX (fase 2, 2026-11-16) — ver src/espejo_robot.js ──
// Mediodía, Iron Condor (NEUTRAL) y Reversión siguen en Tradier; cada trade que Tradier llena se copia en la Demo
// Tasty (dry-run, cruzando el spread). Apagar: ESPEJO_ROBOT=apagado en Railway. No toca ninguna estrategia.
const { crearEspejoRobot } = require('./src/espejo_robot');
const espejoRobot = crearEspejoRobot({
  dataDir: DATA_DIR,
  cotizar: (simbolos) => cotizarPatasTasty(simbolos),
  dryRun: (cuerpo) => ejecutorTasty.dryRun(cuerpo),
  leerEjecuciones: () => loadTradierExecutions(),
  libro: () => { try { return cuentaDemoTendenciaActual(); } catch (e) { return null; } },
  pnlTradier: (ex) => { try { return require('./src/pnl_oficial').resultadoOficial(ex)?.pnl ?? null; } catch (e) { return null; } },
});
const espejoRobotActivo = () => String(process.env.ESPEJO_ROBOT || 'encendido').toLowerCase() !== 'apagado';
// Cada 10 s de 9:30 a 16:30 ET (la media hora extra es para asentar los cierres del final del día).
setInterval(() => {
  if (!espejoRobotActivo() || !calendario.enVentanaET(570, 990)) return;
  espejoRobot.tick().then((h) => { for (const x of h) console.log(`[ESPEJO-ROBOT] ${x}`); })
    .catch((e) => console.error('[ESPEJO-ROBOT] tick:', e.message));
}, 10000);
app.get('/api/libros/robot', (req, res) => {
  try { res.json({ ok: true, espejoActivo: espejoRobotActivo(), cuenta: cuentaDemoTendenciaActual(), espejo: espejoRobot.resumen() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Los cuatro libros lado a lado (selector de libro y "Comparar"). Nunca suma los saldos.
app.get('/api/libros', async (req, res) => {
  const fila = (libro, x, extra = {}) => ({ libro, capital: x?.capital ?? 10000, saldo: x?.saldo ?? null,
    disponible: x?.disponible ?? null, ...extra });
  const out = { ok: true, libros: [] };
  try { const d = await clicReal.demo(); out.libros.push(fila('Entradas Manuales', d, { cerradas: d.trades, ganadas: d.ganados, winRate: d.pctGanados, realizado: d.pnlRealizado, pnlHoy: d.metaDia?.pnlHoy ?? null, metaDia: d.metaDia?.meta ?? null, metaAlcanzada: !!d.metaDia?.superada })); }
  catch (e) { out.libros.push({ libro: 'Entradas Manuales', error: e.message }); }
  try { const s = await libroSenales.resumen({ marcar: false }); out.libros.push(fila('Señales Sigma', s, { cerradas: s.cerradas, ganadas: s.ganadas, winRate: s.winRate, realizado: s.realizado, pnlHoy: s.pnlHoy, pnlMes: s.pnlMes, abiertas: s.abiertas.length })); }
  catch (e) { out.libros.push({ libro: 'Señales Sigma', error: e.message }); }
  try { const r = cuentaDemoTendenciaActual(); out.libros.push(fila('Robot SPX', r, { cerradas: r.cerrados, ganadas: r.ganadores, abiertas: r.abiertos, realizado: +(r.saldo - r.capital).toFixed(2), pnlHoy: r.pnlHoy, metaDia: r.metaDia, metaAlcanzada: r.metaAlcanzada, porEstrategia: r.porEstrategia, nota: 'Direccional nativo en la demo; Mediodía, Iron Condor y Reversión en espejo de Tradier' })); }
  catch (e) { out.libros.push({ libro: 'Robot SPX', error: e.message }); }
  try {
    const ib = libroIronBalls(), p = ironBallsDemo.resumen(), a = ironBallsAleDemo.resumen();
    out.libros.push(fila('Iron Balls', ib, { cerradas: p.trades + a.trades, ganadas: p.ganados + a.ganados, realizado: ib.realizado,
      winRate: (p.trades + a.trades) ? Math.round(100 * (p.ganados + a.ganados) / (p.trades + a.trades)) : null,
      abiertas: p.abiertas.length + a.abiertas.length }));
  } catch (e) { out.libros.push({ libro: 'Iron Balls', error: e.message }); }
  try { const u = us500Demo.resumen(); out.libros.push(fila('US500 futuros', u, { cerradas: u.operaciones, ganadas: u.ganadas, winRate: u.winRate, realizado: u.realizado, abiertas: u.abiertas.length, pnlHoy: u.pnlHoy })); }
  catch (e) { out.libros.push({ libro: 'US500 futuros', error: e.message }); }
  res.json(out);
});
// 3-dic-2026: libro US500 futuros (src/us500_demo.js). SOLO LECTURA. ?tick=1 recalcula antes de responder.
app.get('/api/libros/us500', async (req, res) => {
  try { if (req.query.tick === '1') await us500Demo.tick(); res.json(us500Demo.resumen()); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Todos los trades de cada libro, fila por fila (2026-11-17) — ver armarLibros en src/informe_diario.js. SOLO LECTURA.
// Lo consumen las hojas del menú de la Demo Tasty cuando el libro marcado no es el Robot SPX.
app.get('/api/libros/filas', async (req, res) => {
  try {
    const { armarLibros } = require('./src/informe_diario');
    const { resultadoOficial } = require('./src/pnl_oficial');
    const errores = {}, d = {};
    try { d.manual = await clicReal.demo(); } catch (e) { errores['Entradas Manuales'] = e.message; }
    try { d.senales = await libroSenales.resumen({ marcar: true }); } catch (e) { errores['Señales Sigma'] = e.message; }
    try { d.ejecuciones = loadTradierExecutions(); d.gemelos = espejoRobot.resumen().registros; d.robot = cuentaDemoTendenciaActual(); }
    catch (e) { errores['Robot SPX'] = e.message; }
    try { d.ironPipe = ironBallsDemo.resumen(); d.ironAle = ironBallsAleDemo.resumen(); d.ironLibro = libroIronBalls(); }
    catch (e) { errores['Iron Balls'] = e.message; }
    try { d.us500 = us500Demo.resumen(); d.filasUs500 = filasUs500; } catch (e) { errores['US500 futuros'] = e.message; }
    res.json(armarLibros({ ...d, errores, hoy: calendario.fechaET(new Date()), pnlDe: (ex) => resultadoOficial(ex)?.pnl ?? null }));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Informe diario de los cuatro libros (fase 2 paso 3, 2026-11-16) — ver src/informe_diario.js. SOLO LECTURA.
// ?fecha=AAAA-MM-DD (día de Nueva York; por defecto hoy). Lo consume scripts/informe_libros.py en el PC a las 16:30.
app.get('/api/libros/diario', async (req, res) => {
  try {
    const { armarDia } = require('./src/informe_diario');
    const { resultadoOficial } = require('./src/pnl_oficial');
    const hoy = calendario.fechaET(new Date());
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fecha || '')) ? String(req.query.fecha) : hoy;
    const errores = {}, d = {};
    try { d.manual = await clicReal.demo(); } catch (e) { errores['Entradas Manuales'] = e.message; }
    try { d.senales = await libroSenales.resumen({ marcar: true }); } catch (e) { errores['Señales Sigma'] = e.message; }
    try {
      d.ejecuciones = loadTradierExecutions(); d.gemelos = espejoRobot.resumen().registros;
      d.robot = cuentaDemoTendenciaActual(); d.espejo = espejoRobot.resumen(); d.espejoActivo = espejoRobotActivo();
    } catch (e) { errores['Robot SPX'] = e.message; }
    try { d.ironPipe = ironBallsDemo.resumen(); d.ironAle = ironBallsAleDemo.resumen(); d.ironLibro = libroIronBalls(); }
    catch (e) { errores['Iron Balls'] = e.message; }
    res.json(armarDia({ ...d, fecha, hoy, errores, pnlDe: (ex) => resultadoOficial(ex)?.pnl ?? null,
      diaDeMercado: calendario.esDiaDeMercado(new Date(fecha + 'T17:00:00Z')) }));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/ironballs/ale', async (req, res) => {
  const clave = process.env.IRONBALLS_TOKEN;
  if (!clave) return res.status(503).json({ ok: false, error: 'IRONBALLS_TOKEN no configurado: lector apagado' });
  const dada = String(req.get('x-ironballs-token') || '');
  if (dada.length !== clave.length || !require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(clave))) {
    return res.status(401).json({ ok: false, error: 'clave inválida' });
  }
  const { alertId, mensajeAt, texto, imagenB64, mime, autor, grupo, prueba } = req.body || {};
  if (!alertId || !mensajeAt || isNaN(new Date(mensajeAt)) || (!texto && !imagenB64)) {
    return res.status(400).json({ ok: false, error: 'faltan alertId, mensajeAt (ISO) y texto o imagenB64' });
  }
  const trabajo = ironBallsEnCurso.then(() => procesarAle({ alertId: String(alertId), mensajeAt, texto: String(texto || ''),
    imagenB64: imagenB64 ? String(imagenB64) : null, mime: String(mime || 'image/jpeg'),
    autor: String(autor || 'Alejandro').slice(0, 60), grupo: String(grupo || 'Operaciones').slice(0, 60), prueba: prueba === true }));
  ironBallsEnCurso = trabajo.catch(() => {});
  try {
    res.json(await trabajo);
  } catch (e) {
    console.error('[IRONBALLS_ALE] Error:', e.message);
    logStrategyEvent({ strategyFamily: 'IRONBALLS', stage: 'ERROR', passed: false, reason: `Alejandro: ${e.message}` });
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function procesarAle({ alertId, mensajeAt, texto, imagenB64, mime, autor, grupo, prueba }) {
  const previa = loadIronBallsAlertas().find(a => a.alertId === alertId);
  if (previa) return { ok: true, repetida: true, estado: previa.estado, motivo: 'ya procesada' };
  const ahora = new Date();
  const minET = calendario.minutosET(ahora);
  const etTime = `${Math.floor(minET / 60)}:${String(minET % 60).padStart(2, '0')}`;
  const edadMin = +((ahora - new Date(mensajeAt)) / 60000).toFixed(1);
  const cfg = ((loadSPXConfig().trading || {}).ironballs || {}).ale || {};
  const base = { alertId, mensajeAt, recibidaAt: ahora.toISOString(), edadMin, version: ironballsAle.VERSION, fuente: 'ALEJANDRO',
                 autor, grupo, texto: texto.slice(0, 500), ...(prueba ? { prueba: true } : {}) };
  const textoAle = ironballsAle.parsearTextoAle(texto);
  const terminar = (tipo, estado, motivo, extra = {}) => {
    guardarIronBallsAlerta({ ...base, tipo, estado, motivo, ...extra });
    logStrategyEvent({ strategyFamily: 'IRONBALLS', etTime, stage: `IRONBALLS_ALE_${estado}`, passed: ['DEMO_ABIERTA', 'CIERRE_DEMO'].includes(estado),
      reason: `${autor}: ${motivo}`, snapshot: { alertId, edadMin } });
    console.log(`[IRONBALLS_ALE] ${estado} — ${autor}: ${motivo}`);
    return { ok: true, estado, motivo, ...extra };
  };

  // ── FOTO: ¿es una tarjeta de OptionStrat? → abrir ──
  if (imagenB64) {
    if (cfg.activo === false && !prueba) return terminar('foto', 'APAGADA', 'trading.ironballs.ale.activo = false');
    let leida;
    try { leida = await ironballsAle.leerFoto({ b64: imagenB64, mime }); }
    catch (e) { return terminar('foto', 'FOTO_ILEGIBLE', `no se pudo leer la foto: ${e.message}`); }
    const p = ironballsAle.armarDesdeFoto(leida.lectura, calendario.fechaET(new Date(mensajeAt)));
    const extra = { lectura: leida.lectura, visionMs: leida.ms, modelo: leida.modelo, parse: { ...p, foto: undefined },
                    ...(textoAle?.control ? { nivelControl: textoAle.control.nivel } : {}) };
    if (!p.ok) return terminar('foto', p.noEsTarjeta ? 'IGNORADA' : 'NO_SOPORTADA', p.motivo, extra);
    if (edadMin > (cfg.maxEdadFotoMin ?? 5) && !prueba) return terminar('foto', 'TARDE', `la foto tiene ${edadMin} min (máximo ${cfg.maxEdadFotoMin ?? 5})`, extra);
    if (!prueba && !isMarketHours()) return terminar('foto', 'FUERA_DE_HORARIO', 'mercado cerrado', extra);
    if (!prueba && !calendario.enVentanaET(571, 915)) return terminar('foto', 'FUERA_DE_HORARIO', 'fuera de la ventana 09:31–15:15 ET', extra);
    let d;
    try { d = await ironBallsAleDemo.abrir(p, { alertId, mensajeAt, edadMin, prueba, autor }); }
    catch (e) { return terminar('foto', 'DEMO_ERROR', e.message, extra); }
    if (d.ok && textoAle?.control) await ironBallsAleDemo.anotar({ nivelControl: textoAle.control.nivel });
    return terminar('foto', d.estado, d.motivo, { ...extra, demo: { id: d.registro?.id || null, precio: d.registro?.precioEntrada ?? null } });
  }

  // ── TEXTO ──
  if (!textoAle) return terminar('texto', 'IGNORADA', 'charla');
  if (textoAle.salida) {
    let d;
    try {
      // Guillermo 2026-11-10: el "Fuera" solo cierra si para nosotros va en positivo (neto), sin importar cuanto;
      // si no, sigue abierta con el TP 50%, el stop -$150 y el seguro de las 15:30.
      d = await ironBallsAleDemo.cerrar({ ultima: true, soloSiGana: true, motivo: textoAle.salida.runners ? 'FUERA_RUNNERS_ALEJANDRO' : 'FUERA_ALEJANDRO',
                                         pipe: { pct: null, resultadoDolares: textoAle.salida.usd } });
    } catch (e) { return terminar('salida', 'DEMO_ERROR', e.message, { salida: textoAle.salida }); }
    if (d.estado === 'SIGUE_ABIERTA') return terminar('salida', 'FUERA_EN_NEGATIVO', d.motivo, { salida: textoAle.salida, netoUsd: d.netoUsd });
    return terminar('salida', d.ok ? 'CIERRE_DEMO' : 'CIERRE_SIN_POSICION',
                    d.ok ? d.motivo : 'no hay demo de Alejandro abierta (ya cerró por TP, stop o no se abrió)',
                    { salida: textoAle.salida, demo: d.ok ? { id: d.registro?.id, pnlUsd: d.registro?.pnlUsd } : null });
  }
  const campos = {};
  if (textoAle.control) campos.nivelControl = textoAle.control.nivel;
  if (textoAle.dentro) campos.creditoAlejandro = textoAle.dentro.credito;
  const id = await ironBallsAleDemo.anotar(campos);
  return terminar('nota', 'ANOTADA', `${JSON.stringify(campos)}${id ? ` en ${id}` : ' (sin demo abierta)'}`, { ...textoAle });
}

// ── Clic REAL en TastyTrade (Guillermo 2026-10-19) — ver src/clic_real.js ──
// Dos pasos: preview (arma, cotiza y hace dry-run) -> ejecutar (tras la aprobacion en el PC). Misma clave que CLIC_TV.
// CLIC_REAL_MODO=apagado|dryrun|real en Railway; mientras no diga 'real', nada sale a la cuenta.
const { crearClicReal } = require('./src/clic_real');
const clicReal = crearClicReal({
  tt, dataDir: DATA_DIR, horaETmin, isMarketHours,
  // ancho de los verticales del clic (2026-11-20: 10 pts), el mismo que usa processDirectionalEntry
  anchoClic: () => (loadSPXConfig().trading || SPX_CONFIG_DEFAULTS.trading).clicSpreadWidth || 10,
  obtenerSenal: async (direccion) => {
    const out = {};
    await processDirectionalEntry(direccion, { source: 'CLIC_REAL', timeframe: 'clic', forzado: true, soloPreview: true, familia: 'CLIC_REAL', out });
    return out;
  },
  // publicacion JSON de ntfy: deja titulo con acentos y emojis (en una cabecera HTTP no se puede)
  avisar: (texto, titulo = 'Clic SPX (TastyTrade)', tag = 'moneybag') => fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: 'bitacora_gcarvaja51', title: titulo, message: texto, priority: 4, tags: [tag] }),
  }).catch(() => {}),
});
clicReal.vigilar();
// Contexto siempre listo para el clic (2026-10-19, Guillermo: "OK, procedamos"). Armarlo cuesta ~45 s; si al hacer
// clic el ultimo tenia mas de 90 s, la ventana de validacion tardaba ~40 s en vez de ~15. En horario de mercado se
// rearma solo cada 45 s (nunca dos a la vez).
let rearmandoCtx = false;
setInterval(async () => {
  if (rearmandoCtx || !isMarketHours() || Date.now() - ultimoCtxSPX.ts < 40000) return;
  rearmandoCtx = true;
  try { await buildSPXContext(); } catch (e) { console.error('[CTX] rearmado en segundo plano:', e.message); }
  finally { rearmandoCtx = false; }
}, 45000);
// Cadena del clic siempre lista (2026-10-20, meta de 5 s): 0DTE/1DTE a +-250 pts, rearmada cada 20 s en horario de
// mercado (nunca dos a la vez). processDirectionalEntry la usa si tiene menos de 45 s.
let rearmandoCadena = false;
setInterval(async () => {
  if (rearmandoCadena || !isMarketHours() || Date.now() - cadenaClic.ts < 18000) return;
  rearmandoCadena = true;
  try {
    const d = await (await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX?limit=2&cerca=250`)).json();
    if (d?.expirations?.length) cadenaClic = { ts: Date.now(), data: d };
  } catch (e) { console.error('[CADENA] rearmado en segundo plano:', e.message); }
  finally { rearmandoCadena = false; }
}, 20000);
function claveClicOk(req) {
  const clave = process.env.CLIC_TOKEN;
  const dada = String(req.get('x-clic-token') || '');
  return !!clave && dada.length === clave.length && require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(clave));
}
app.post('/api/spx/clic-real', async (req, res) => {
  if (!claveClicOk(req)) return res.status(401).json({ ok: false, error: 'clave inválida' });
  const { accion, direccion, previewId, estructura, centro, alas, modo, contratos } = req.body || {};
  // ranura: 'principal' (clic de TV) o 'adicional' (IB del botón, Guillermo 2026-10-20)
  const ranura = String((req.body || {}).ranura || '') === 'adicional' ? 'adicional' : 'principal';
  try {
    if (accion === 'preview' && String(estructura || '').toUpperCase() === 'IB') {
      return res.json(await clicReal.previewIB(centro, alas, ranura));
    }
    if (accion === 'preview') {
      const d = String(direccion || '').toUpperCase();
      if (!['BULLISH', 'BEARISH'].includes(d)) return res.status(400).json({ ok: false, error: 'direccion BULLISH/BEARISH' });
      return res.json(await clicReal.preview(d, contratos));
    }
    // modo: 'real' | 'dryrun', el último botón del PC (2026-10-22)
    if (accion === 'ejecutar') return res.json(await clicReal.ejecutar(String(previewId || ''), modo));
    // varios contratos (2026-11-05): cerrar con `contratos` < los abiertos = cierre parcial; agregar = mismos strikes
    if (accion === 'cerrar') {
      const parcial = ranura !== 'adicional' && contratos != null ? contratos : null;
      return res.json(await clicReal.cerrar(ranura === 'adicional' ? 'CIERRE_BOTON_IB' : (parcial ? 'CIERRE_PARCIAL_CLIC' : 'CIERRE_CLIC'), ranura, parcial));
    }
    if (accion === 'cotizar_agregar') return res.json(await clicReal.cotizarAgregar(contratos));
    if (accion === 'agregar') return res.json(await clicReal.agregar(contratos));
    return res.status(400).json({ ok: false, error: 'accion: preview | ejecutar | cerrar | cotizar_agregar | agregar' });
  } catch (e) {
    console.error('[CLIC_REAL] Error:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});
app.get('/api/spx/clic-real/demo', async (req, res) => {
  try { res.json(await clicReal.demo()); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/spx/clic-real/resumen', (req, res) => {
  try { res.json(clicReal.resumen(req.query.modo)); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/spx/clic-real/estado', async (req, res) => {
  try { res.json(await clicReal.estado()); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Tabla del trade en TradingView (Guillermo 2026-10-12) ──
//
// "generemos una tabla similar a la de polymarket con los datos basicos: bull put spread, bear call spread,
// prima recibida o debito pagado, riesgo, delta". El bot local la dibuja en el grafico de BLACKBULL:US500 y
// pregunta aca cada pocos segundos. Solo lectura (lo mismo que ya expone /api/tradier/executions, sin clave).
// Se muestra el clic abierto; si no hay, el ultimo clic cerrado hoy. Solo clics (2026-10-19): el robot no sale aca.
const NOMBRE_ESTRUCTURA = {
  BULL_PUT_SPREAD: 'Bull Put Spread', BEAR_CALL_SPREAD: 'Bear Call Spread',
  BULL_CALL_SPREAD: 'Bull Call Spread', BEAR_PUT_SPREAD: 'Bear Put Spread',
  IRON_CONDOR: 'Iron Condor', DEBIT_PUT_CONDOR: 'Debit Put Condor',
};
const tipoOcc = (s) => { const m = /^[A-Z]+\d{6}([CP])/.exec(s || ''); return m ? m[1] : null; };
let cacheEstadoClic = { ts: 0, data: null };
app.get('/api/spx/clic/estado', async (req, res) => {
  try {
    if (Date.now() - cacheEstadoClic.ts < 3000 && cacheEstadoClic.data) return res.json(cacheEstadoClic.data);
    const hoyET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    const execs = loadTradierExecutions();
    const abierta = (e) => e.status === 'submitted' || e.status === 'filled';
    // los 'submitted' viejos que nunca se asentaron (vencidos) no son un trade abierto de verdad
    const vigente = (e) => abierta(e) && String(e.expiry || e.strikes?.expiry || '') >= hoyET;
    let ex = execs.find(e => e.strategyFamily === 'CLIC_TV' && vigente(e));
    let origen = 'CLIC_TV';
    if (!ex) ex = execs.find(e => e.strategyFamily === 'CLIC_TV' && e.status === 'closed' && e.fechaET === hoyET)
      || execs.find(e => e.strategyFamily === 'CLIC_TV' && e.status === 'closed'
                      && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(e.timestamp)) === hoyET);
    // 2026-10-19 (Guillermo): "que muestre solo mis clics" -- ya no cae al trade abierto del robot.
    if (!ex) {
      cacheEstadoClic = { ts: Date.now(), data: { ok: true, trade: null } };
      return res.json(cacheEstadoClic.data);
    }

    const k = ex.strikes || {};
    const n = ex.contracts || 1;
    const esIC = ex.strategy === 'IRON_CONDOR';
    const ancho = esIC ? Math.max(Math.abs(k.shortStrike - k.longStrike), Math.abs(k.callLongStrike - k.callShortStrike))
                       : Math.abs(k.shortStrike - k.longStrike);
    const credito = ex.isCredit !== false;
    const base = baseDePrecio(ex).valor ?? (Math.abs(k.premium || 0) + (esIC ? Math.abs(k.callPremium || 0) : 0));
    const primaUsd = +(base * 100 * n).toFixed(2);
    const maxUsd = +(ancho * 100 * n).toFixed(2);

    // delta neto de la posicion (por contrato): + gana si sube el SPX, - gana si baja
    const signoPata = (key) => (/short/i.test(key) ? -1 : 1);
    let deltaEntrada = null;
    if (!esIC && k.shortDelta != null && k.longDelta != null) {
      const sgn = tipoOcc(ex.legs?.shortSym) === 'P' ? -1 : 1;
      deltaEntrada = +(sgn * (Math.abs(k.longDelta) - Math.abs(k.shortDelta))).toFixed(3);
    }
    let deltaAhora = null, pnl = null, fuente = null;
    if (abierta(ex) && ex.legs) {
      try {
        const syms = Object.values(ex.legs).filter(Boolean);
        const pares = syms.map(s => [s, aSimboloTasty(s)]).filter(([, t]) => t);
        if (pares.length === syms.length) {
          const d = await tt._req(`/market-data?${pares.map(([, t]) => `symbols[]=${encodeURIComponent(t)}`).join('&')}`);
          const porT = {}; for (const it of (d.data?.items || [])) porT[it.symbol] = it;
          const q = {}; let dl = 0, completo = true;
          for (const [key, s] of Object.entries(ex.legs)) {
            if (!s) continue;
            const it = porT[aSimboloTasty(s)];
            const mark = parseFloat(it?.mark ?? it?.mid), delta = parseFloat(it?.delta);
            if (!Number.isFinite(mark) || !Number.isFinite(delta)) { completo = false; continue; }
            q[s] = mark; dl += signoPata(key) * delta;
          }
          if (completo) { deltaAhora = +dl.toFixed(3); fuente = 'tasty'; }
          if (ex.status === 'filled') pnl = calcLivePnl(ex, q);
        }
      } catch (e) { /* sin cotizacion: la tabla muestra lo de la entrada */ }
    }
    if (ex.status === 'closed') pnl = ex.resultadoOficial?.pnl ?? ex.pnl ?? null;
    if (ex.status === 'closed' && pnl == null) {
      try { pnl = require('./src/pnl_oficial').resultadoOficial(ex)?.pnl ?? ex.pnl; } catch (e) { pnl = ex.pnl; }
    }

    const data = { ok: true, trade: {
      id: ex.id, origen, estado: ex.status, estructura: NOMBRE_ESTRUCTURA[ex.strategy] || ex.strategy,
      direccion: ex.direction, credito, contratos: n, vence: k.expiry || ex.expiry,
      strikes: esIC ? `${k.longStrike}/${k.shortStrike} · ${k.callShortStrike}/${k.callLongStrike}`
                    : `${k.shortStrike}/${k.longStrike}`,
      primaPts: +base.toFixed(2), primaUsd,
      riesgoMaxUsd: +(credito ? maxUsd - primaUsd : primaUsd).toFixed(2),
      gananciaMaxUsd: +(credito ? primaUsd : maxUsd - primaUsd).toFixed(2),
      deltaEntrada, deltaAhora, deltaFuente: fuente,
      spxEntrada: ex.entrySpx ?? null, abiertaEn: ex.filledAt || ex.timestamp,
      cerradaEn: ex.closedAt || null, motivoCierre: ex.closeReason || null,
      cierrePedido: !!ex.cierreClicPedido, pnl,
    } };
    cacheEstadoClic = { ts: Date.now(), data };
    res.json(data);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/spx/signals', (req, res) => {
  res.json(loadSPXSignals());
});

// Log de CADA evaluacion de las 3 estrategias SPX (pase o no el gate) — ver
// nota junto a logStrategyEvent(). ?date=YYYY-MM-DD filtra por dia,
// ?family=NEUTRAL|TENDENCIA|REVERSION filtra por estrategia; sin filtros
// devuelve todo el historial (cap 5000).
// ?resumen=true y ?stage= agregados el 2026-08-19: con 658 entradas en un dia
// (224 solo de POSITION_CHECK_MISMATCH), traerse el log entero para contar donde
// mueren las evaluaciones es incomodo desde el celular y desde curl. El resumen
// responde "donde se esta muriendo esto" en una sola linea.
app.get('/api/spx/strategy-log', (req, res) => {
  let log = loadStrategyLog();
  const { date, family, stage } = req.query;
  if (date)   log = log.filter(e => (e.timestamp || '').slice(0, 10) === date);
  if (family) log = log.filter(e => e.strategyFamily === family);
  if (stage)  log = log.filter(e => e.stage === stage);

  if (req.query.resumen === 'true') {
    const porEtapa = {}, porFamilia = {};
    for (const e of log) {
      porEtapa[e.stage || '?']            = (porEtapa[e.stage || '?'] || 0) + 1;
      porFamilia[e.strategyFamily || '?'] = (porFamilia[e.strategyFamily || '?'] || 0) + 1;
    }
    return res.json({ ok: true, total: log.length, porEtapa, porFamilia,
                      primera: log[log.length - 1]?.timestamp || null, ultima: log[0]?.timestamp || null });
  }
  // Sin limit se devuelve todo, como siempre — no se rompe a ningun consumidor.
  const limit = parseInt(req.query.limit, 10);
  res.json(Number.isFinite(limit) && limit > 0 ? log.slice(0, Math.min(limit, 2000)) : log);
});

// ── Niveles de Sigma Terminal, alimentados en vivo (2026-07-21) ────────────
// Nuestro propio cálculo de GEX (calcGEX, src/spx.js, sobre la cadena de
// TastyTrade) puede discrepar del régimen que muestra Sigma Terminal (fuente
// Polygon) — confirmado en vivo el 2026-07-16 y otra vez el 2026-07-21 (un
// caso real bloqueó Alejamiento de SMA los 4 días 17-20 jul completos por
// esta discrepancia, sin una sola señal). La misma rutina que ya empuja estos
// niveles a CIARG_V1 en TradingView (loop de 2 min, Sigma Terminal vía
// claude-in-chrome) ahora TAMBIÉN los manda aquí, para que el servidor pueda
// usar la fuente que el usuario mira a mano en vez de (o además de) la propia.
const SIGMA_LEVELS_FILE = path.join(DATA_DIR, 'sigma_terminal_levels.json');
const SIGMA_VELAS_FILE = path.join(DATA_DIR, 'sigma_velas_5m.json');
const SIGMA_VELAS2M_FILE = path.join(DATA_DIR, 'sigma_velas_2m.json');
const SIGMA_VELAS15M_FILE = path.join(DATA_DIR, 'sigma_velas_15m.json');
const SIGMA_LEVELS_MAX_AGE_MS = 5 * 60 * 1000; // 5 min — margen sobre el ciclo de 2 min
// Cap generoso — cada 2 min ⇒ ~720/dia, 10000 cubre ~2 semanas sin crecer sin
// control (mismo criterio que SPX_STRATEGY_LOG_FILE, ver logStrategyEvent).
const SIGMA_LEVELS_MAX_ENTRIES = 10000;

// Historial (2026-07-21, a pedido del usuario) — antes este archivo guardaba
// SOLO el ultimo valor (sobreescrito en cada POST), asi que ni retroactivamente
// se podia responder "que marcaba Sigma Terminal a tal hora de tal dia" — ni
// siquiera para incidentes futuros. Ahora es un array, mas reciente primero
// (unshift, mismo patron que logStrategyEvent), para poder cruzar contra
// spx_strategy_log.json mas adelante.
// ── Serie de cierres de 5m construida con el spot de Sigma ────────────────
// Decision del usuario (2026-08-09): "vamos a tomar toda la informacion de sigma
// terminal y dejamos yahoo como soporte si algo pasa... necesitamos una sola
// fuente". El motivo es correcto: hasta hoy la reversion mezclaba Yahoo (velas
// 5m), Tradier (velas 2m) y Sigma (gamma y spot) para decidir una sola cosa, y
// cada fuente es un reloj distinto.
//
// El daemon empuja el spot cada ~2 min, asi que una vela de 5m contiene 2 o 3
// lecturas; se toma la ULTIMA de cada ventana como cierre. Medido sobre el
// 2026-08-07 contra las velas de Yahoo: diferencia mediana 1.16 pts, p90 4.52.
// No es identico —el "cierre" de Sigma puede ser hasta 2 min anterior al cierre
// real de la vela— pero viene del mismo reloj que el gamma, que es lo que se
// buscaba.
//
// Devuelve null si la serie no sirve, y entonces el caller cae a Yahoo. NUNCA se
// mezclan las dos: o toda la serie es de Sigma o toda es de Yahoo. Mezclarlas
// reintroduciria exactamente el problema que esto viene a resolver.
function serie5mDesdeSigma({ minVelas = 9, maxEdadSeg = 420 } = {}) {
  // Las VELAS REALES mandan (2026-08-09). El usuario pregunto como hace Sigma
  // Terminal para mostrar los indicadores completos en la primera hora, si aca
  // hacian falta 45 min de sesion para juntar 8 velas. Resulto que Sigma no
  // acumula nada: le pide el historico a Polygon por su propio proxy. Reconstruir
  // la serie desde el spot era una limitacion que nos habiamos puesto solos.
  // El daemon ahora trae esas mismas velas; esto las usa y deja la
  // reconstruccion desde el spot como segundo intento.
  const porVelas = velas5mDeSigma({ minVelas, maxEdadSeg });
  if (porVelas) return porVelas;

  const hist = loadSigmaLevelsHistory();          // mas reciente primero
  if (!hist.length) return null;
  const ahora = Date.now();

  // Se agrupa por ventana de 5 min en hora de Nueva York, la misma reticula que
  // usan las velas de Yahoo, para que la SMA8 sea comparable entre fuentes.
  const balde = new Map();                        // clave -> { t, precio }
  for (const e of hist) {
    if (!e || e.spxPrice == null || !e.updatedAt) continue;
    const t = new Date(e.updatedAt).getTime();
    if (!Number.isFinite(t)) continue;
    if (ahora - t > 6 * 60 * 60 * 1000) break;    // el historial esta ordenado; medio dia alcanza
    const clave = Math.floor(t / (5 * 60 * 1000));
    // hist viene de mas nuevo a mas viejo, asi que la PRIMERA que se ve de cada
    // ventana es la mas tardia: esa es el cierre.
    if (!balde.has(clave)) balde.set(clave, { t, precio: e.spxPrice });
  }
  const claves = [...balde.keys()].sort((a, b) => a - b);
  if (claves.length < minVelas) return null;

  // Las ultimas `minVelas` ventanas tienen que ser CONSECUTIVAS: un hueco en el
  // medio deforma la SMA8 sin que se note. Medido sobre 5 dias, la cobertura va
  // de 71% a 102%, asi que los huecos existen y hay que detectarlos.
  const ultimas = claves.slice(-minVelas);
  for (let i = 1; i < ultimas.length; i++) {
    if (ultimas[i] !== ultimas[i - 1] + 1) return null;
  }
  const ultima = balde.get(ultimas[ultimas.length - 1]);
  if ((ahora - ultima.t) / 1000 > maxEdadSeg) return null;

  return {
    closes: ultimas.map(k => balde.get(k).precio),
    edadSeg: Math.round((ahora - ultima.t) / 1000),
    velas: ultimas.length,
    modo: 'spot',
  };
}

// Velas de 2m de Sigma para el PIN del Iron Condor (2026-08-09). Era el ultimo
// dato del IC que venia de Yahoo: el precio, el gamma, los muros y el VIX ya
// salian de Sigma, pero la condicion "quieto" —el rango de las ultimas 15 velas
// de 2m— se med:ia con velas de Yahoo. Devuelve barras con high/low/close, que es
// lo que consume calcPinState.
//
// Devuelve null si la serie no sirve y el caller se queda con las de Yahoo.
function velas2mDeSigma({ minVelas = 15, maxEdadSeg = 300 } = {}) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(SIGMA_VELAS2M_FILE, 'utf8')); }
  catch { return null; }
  const velas = doc?.velas;
  if (!Array.isArray(velas) || velas.length < minVelas) return null;

  const ult = velas.slice(-minVelas);
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  for (let i = 1; i < ult.length; i++) {
    const salto = ult[i].t - ult[i - 1].t;
    if (salto === 2 * 60 * 1000) continue;
    if (diaET(ult[i].t) !== diaET(ult[i - 1].t)) continue;   // cambio de sesion
    return null;                                              // hueco dentro de la sesion
  }
  // El PIN mide compresion AHORA: una serie vieja diria "quieto" porque no se
  // actualiza, que es el peor falso positivo posible para este setup.
  const edadSeg = edadDesdeCierre(ult[ult.length - 1], 2 * 60 * 1000);
  if (edadSeg > maxEdadSeg) return null;
  if (ult.some(v => v.h == null || v.l == null || v.c == null)) return null;

  return {
    bars: ult.map(v => ({ high: v.h, low: v.l, close: v.c, open: v.o })),
    edadSeg,
  };
}

// Velas crudas de Sigma con la MISMA FORMA que devuelve Yahoo (2026-08-09).
// Asi el bloque de indicadores de buildSPXContext no se reescribe: se le cambia
// la fuente y todo lo que ya consume ts/high/low/close/volume sigue igual.
// Devuelve null si la serie no sirve y el caller cae a Yahoo.
function serieComoYahoo(archivo, pasoMs, { minVelas, maxEdadSeg }) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { return null; }
  const velas = doc?.velas;
  if (!Array.isArray(velas) || velas.length < minVelas) return null;
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  for (let i = 1; i < velas.length; i++) {
    const salto = velas[i].t - velas[i - 1].t;
    if (salto === pasoMs) continue;
    if (diaET(velas[i].t) !== diaET(velas[i - 1].t)) continue;
    return null;
  }
  if (edadDesdeCierre(velas[velas.length - 1], pasoMs) > maxEdadSeg) return null;
  if (velas.some(v => v.o == null || v.h == null || v.l == null || v.c == null)) return null;
  return {
    chart: { result: [{
      timestamp: velas.map(v => Math.round(v.t / 1000)),
      indicators: { quote: [{
        open:   velas.map(v => v.o),
        high:   velas.map(v => v.h),
        low:    velas.map(v => v.l),
        close:  velas.map(v => v.c),
        // I:SPX es un indice: Polygon no reporta volumen. El check
        // volumen_rompimiento pesa 0 desde hace tiempo, asi que esto no cambia
        // ningun score — pero queda dicho para que nadie lo lea como un cero real.
        volume: velas.map(() => null),
      }] },
    }] },
  };
}

// Antiguedad REAL de una vela: se mide desde su CIERRE, no desde su apertura
// (2026-08-09). Medir desde la apertura hacia que una vela recien cerrada naciera
// ya "vieja" —900s en 15m, 300s en 5m— y obligaba a umbrales inflados que
// confundian "vela normal" con "daemon caido".
//
// Una vela EN FORMACION da 0: es el dato mas fresco que existe. Una cerrada
// envejece desde su cierre, asi que el umbral pasa a significar lo que uno
// espera: "cuanto hace que este dato quedo firme". Si el daemon muere, la edad
// crece sin techo igual que antes y el guardia sigue disparando.
function edadDesdeCierre(vela, pasoMs) {
  return Math.max(0, Math.round((Date.now() - (vela.t + pasoMs)) / 1000));
}

// Velas de 15m de Sigma — el marco maestro del direccional (2026-08-09).
// calcFase15mSimple decide Fase 2 / Fase 4 con estos cierres, y calcPullbackEntry
// ni siquiera evalua el pullback si el 15m no esta en fase.
//
// La tolerancia de frescura es mayor que en 2m/5m por CONSTRUCCION, y el margen
// hay que calcularlo, no estimarlo (2026-08-09, corregido tras simular la
// apertura): la edad se mide desde la APERTURA de la vela, asi que una vela de
// 15m recien cerrada ya nace con 900s. Si el arreglo trae la vela cerrada y no
// la que se esta formando, la edad sube hasta 1799s antes de que cierre la
// siguiente. Con el 1200s que tenia, la serie quedaba rechazada dos tercios del
// tiempo y caia al respaldo sin que nada lo delatara.
//
// 1800s cubre el peor caso legitimo (1799s) y sigue descartando lo que importa:
// una serie de la sesion anterior da ~63.000s.
function velas15mDeSigma({ minVelas = 25, maxEdadSeg = 1800 } = {}) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(SIGMA_VELAS15M_FILE, 'utf8')); }
  catch { return null; }
  const velas = doc?.velas;
  if (!Array.isArray(velas) || velas.length < minVelas) return null;

  const ult = velas.slice(-minVelas);
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  for (let i = 1; i < ult.length; i++) {
    const salto = ult[i].t - ult[i - 1].t;
    if (salto === 15 * 60 * 1000) continue;
    if (diaET(ult[i].t) !== diaET(ult[i - 1].t)) continue;
    return null;
  }
  const edadSeg = edadDesdeCierre(ult[ult.length - 1], 15 * 60 * 1000);
  if (edadSeg > maxEdadSeg) return null;
  if (ult.some(v => v.c == null)) return null;

  return { closes: ult.map(v => v.c), edadSeg, velas: ult.length };
}

// Velas de 15m de la SESION EN CURSO con OHLC completo, para el conteo de
// impulsos (src/impulsos.js). velas15mDeSigma() de arriba devuelve solo `closes`
// porque a sus consumidores les alcanza; el zigzag necesita high/low de verdad —
// un impulso se define por hasta donde llego la mecha, no por donde cerro.
//
// Se recorta a la sesion regular a proposito: el impulso se cuenta desde el
// extremo del DIA, y arrastrar las velas de ayer haria que el "origen" cayera en
// otra sesion y el conteo no significara nada.
function velas15mSesionOHLC({ maxEdadSeg = 1800 } = {}) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(SIGMA_VELAS15M_FILE, 'utf8')); }
  catch { return null; }
  const velas = doc?.velas;
  if (!Array.isArray(velas) || !velas.length) return null;

  const fmt = (t, opts) => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', ...opts });
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const hoy = diaET(Date.now());

  const delDia = velas.filter((v) => {
    if (v?.t == null || v.h == null || v.l == null) return false;
    if (diaET(v.t) !== hoy) return false;
    const hhmm = fmt(v.t, { hour: '2-digit', minute: '2-digit', hour12: false });
    const [hh, mm] = hhmm.split(':').map(Number);
    return hh * 60 + mm >= 9 * 60 + 30;
  });
  if (!delDia.length) return null;

  const edadSeg = edadDesdeCierre(delDia[delDia.length - 1], 15 * 60 * 1000);
  if (edadSeg > maxEdadSeg) return null;

  return { velas: delDia, edadSeg };
}

// Velas de 5m del SPX tal como las sirve Sigma (I:SPX via su proxy de Polygon),
// empujadas por el daemon en cada ciclo. Verificado el 2026-08-09 contra el
// endpoint real: 159 velas del 6-ago 09:30 al 7-ago 16:00, indice de verdad y
// reticula alineada a las 09:30 en punto.
function velas5mDeSigma({ minVelas = 9, maxEdadSeg = 420 } = {}) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(SIGMA_VELAS_FILE, 'utf8')); }
  catch { return null; }                            // todavia no hay archivo
  const velas = doc?.velas;
  if (!Array.isArray(velas) || velas.length < minVelas) return null;

  const ult = velas.slice(-minVelas);
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

  // Un hueco DENTRO de la sesion deforma la SMA8 sin que se note, asi que se
  // rechaza. Pero el salto de un dia a otro NO es un hueco: la SMA8 de un grafico
  // de 5m a las 09:35 se calcula con las ultimas velas de ayer, y asi la lee
  // Luis. Exigir continuidad de reloj aca reintroduciria el agujero de la primera
  // hora, que es justo lo que esto viene a cerrar.
  for (let i = 1; i < ult.length; i++) {
    const salto = ult[i].t - ult[i - 1].t;
    if (salto === 5 * 60 * 1000) continue;
    if (diaET(ult[i].t) !== diaET(ult[i - 1].t)) continue;   // cambio de sesion
    return null;
  }

  // `t` es el arranque de la vela; la ultima puede estar formandose. Misma
  // convencion y misma tolerancia que tenia la serie de Yahoo.
  const edadSeg = edadDesdeCierre(ult[ult.length - 1], 5 * 60 * 1000);
  if (edadSeg > maxEdadSeg) return null;
  if (ult.some(v => v.c == null)) return null;

  return {
    closes: ult.map(v => v.c),
    edadSeg,
    velas: ult.length,
    modo: 'velas',
  };
}

function loadSigmaLevelsHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SIGMA_LEVELS_FILE, 'utf8'));
    // Migracion no-destructiva: el formato viejo era un solo objeto, no un array.
    if (Array.isArray(parsed)) return parsed;
    if (parsed && parsed.updatedAt) return [parsed];
    return [];
  } catch(e) { return []; }
}
function saveSigmaLevelsHistory(history) {
  fs.writeFileSync(SIGMA_LEVELS_FILE, JSON.stringify(history, null, 2), 'utf8');
}

app.post('/api/spx/sigma-levels', (req, res) => {
  // netDex agregado 2026-07-28 (a pedido del usuario, tras el audit de la
  // mentoria de Alejandro sobre GEX+DEX) -- opcional, no rompe a los callers
  // viejos del loop de premercado que todavia no lo manden (queda undefined,
  // getFreshSigmaLevels() lo propaga igual y el consumidor trata "sin dato"
  // como "sin DEX fresco", cae al comportamiento de antes).
  // netVanna agregado 2026-08-03, mismo criterio (opcional, queda undefined si
  // no viene): el daemon ya lo leia de Sigma Terminal y lo empujaba al
  // indicador de TradingView (in_29/in_30), pero este endpoint lo descartaba
  // en el destructuring -- o sea que se veia en el grafico pero NO quedaba
  // registrado del lado del servidor, sin historial para analisis retroactivo
  // (mismo agujero que ya nos obligo a reconstruir el RSI a mano para los 63
  // trades de Reversion). Hoy ninguna estrategia lo usa para decidir; se
  // guarda solo para poder medirlo cuando haga falta.
  // totalGamma / maxPain / putCallOi / ivPromedio agregados 2026-08-09: el panel
  // de Greeks Exposure expone 12 metricas y el daemon solo leia 8. Mismo criterio
  // opcional que netDex y netVanna — si un caller viejo no los manda quedan
  // undefined y nada se rompe. Ninguna estrategia los usa todavia; se guardan
  // para poder medirlos. ivPromedio es el que mas falta hace: hoy los spreads se
  // valuan con el VIX (el indice entero) en vez de la IV ATM de la cadena del SPX,
  // que es la que de verdad se opera.
  // velas5m agregado 2026-08-09. NO entra al historial: son 30 velas por lectura y
  // el historial guarda 10000 entradas, lo inflaria por tres ordenes de magnitud
  // sin ganar nada (solo importan las ultimas). Se escriben aparte, pisando.
  // capturadoEn agregado 2026-08-17: el instante en que el daemon LEYO Sigma
  // Terminal, no el instante en que llego el POST. Opcional, mismo criterio que
  // el resto — un caller viejo que no lo mande queda con capturadoEn = null y
  // los consumidores caen al comportamiento anterior (medir contra updatedAt).
  // expiry agregado 2026-08-22: A QUE VENCIMIENTO pertenecen estos numeros.
  //
  // Hasta hoy se guardaban los 12 valores sin decirlo, y eso hacia inservible el
  // historial para analisis. La serie de max pain de la semana del 17 al 21
  // (7755, 7755, 7725, 7720, 7675) podia ser el del vencimiento del viernes
  // migrando dia a dia, o el 0DTE de cada jornada: dos cosas distintas, y solo
  // una sostiene un setup. No habia forma de distinguirlas.
  //
  // Opcional, como el resto: un daemon viejo que no lo mande deja expiry=null y
  // nada se rompe.
  const { netGex, netDex, netVanna, regime, callWall, putWall, gammaFlip, mvs, spxPrice,
          totalGamma, maxPain, putCallOi, ivPromedio, velas5m, velas2m, velas15m,
          vix, vix52High, vix52Low, capturadoEn, expiry } = req.body || {};
  if (Array.isArray(velas15m) && velas15m.length) {
    try {
      fs.writeFileSync(SIGMA_VELAS15M_FILE,
        JSON.stringify({ velas: velas15m, updatedAt: new Date().toISOString() }), 'utf8');
    } catch (e) { console.error('[SIGMA] no se pudieron guardar las velas 15m:', e.message); }
  }
  if (Array.isArray(velas2m) && velas2m.length) {
    try {
      fs.writeFileSync(SIGMA_VELAS2M_FILE,
        JSON.stringify({ velas: velas2m, updatedAt: new Date().toISOString() }), 'utf8');
    } catch (e) { console.error('[SIGMA] no se pudieron guardar las velas 2m:', e.message); }
  }
  if (Array.isArray(velas5m) && velas5m.length) {
    try {
      fs.writeFileSync(SIGMA_VELAS_FILE,
        JSON.stringify({ velas: velas5m, updatedAt: new Date().toISOString() }), 'utf8');
    } catch (e) { console.error('[SIGMA] no se pudieron guardar las velas 5m:', e.message); }
  }
  if (regime !== 'POSITIVO' && regime !== 'NEGATIVO') {
    return res.status(400).json({ ok: false, error: 'regime debe ser POSITIVO o NEGATIVO' });
  }
  // updatedAt = cuando lo RECIBIMOS.  capturadoEn = cuando el daemon lo LEYO.
  // Guardar los dos permite ademas medir el retraso del propio daemon, que
  // hasta hoy era invisible.
  const recibidoEn = new Date().toISOString();
  // GREEKS QUE NO PISAN AL BUENO (2026-09-20). netDex y netVanna estan marcados
  // `obligatoria: false` en gamma_daemon/sigma.js: si el panel de greeks de Sigma
  // no llego a montarse, el daemon empuja igual —con los muros, que si estan— y
  // hasta hoy ese push machacaba el DEX bueno con un undefined.
  //
  // Lo que se midio: el 2026-09-16, 196 de 197 evaluaciones del dia tuvieron
  // `source: sigma_terminal` (o sea, muros frescos de Sigma) y netDex en null.
  // Sobre el historico entero, el DEX falta en el 87% de las evaluaciones y en
  // el 70% de las que SI traen muros de Sigma. El daemon, en cambio, lee el DEX
  // bien: 60 de 60 en el archivo crudo del 18-sep. La perdida estaba aca.
  //
  // Ahora una lectura sin greeks conserva el ultimo valor conocido y deja dicha
  // su edad. No se inventa nada: si nunca hubo DEX, sigue en null.
  const previo = loadSigmaLevelsHistory()[0] || {};
  const heredar = (nuevo, viejo, campo) => {
    if (nuevo != null) return { valor: nuevo, heredado: false };
    if (viejo == null) return { valor: null, heredado: false };
    const edadSeg = previo.updatedAt
      ? Math.round((Date.parse(recibidoEn) - Date.parse(previo.updatedAt)) / 1000) : null;
    console.warn(`[SIGMA] ${campo} llego vacio — se conserva el anterior (${edadSeg}s de antiguedad)`);
    return { valor: viejo, heredado: true, edadSeg };
  };
  const dex   = heredar(netDex,   previo.netDex,   'netDex');
  const vanna = heredar(netVanna, previo.netVanna, 'netVanna');

  const entry = { netGex, netDex: dex.valor, netVanna: vanna.valor,
                  regime, callWall, putWall, gammaFlip, mvs, spxPrice,
                  totalGamma, maxPain, putCallOi, ivPromedio,
                  vix, vix52High, vix52Low,
                  expiry: expiry || null,
                  updatedAt: recibidoEn,
                  capturadoEn: capturadoEn || null,
                  // Sin estos dos sellos, un DEX heredado es indistinguible de
                  // uno fresco y cualquier medicion posterior queda envenenada.
                  netDexHeredado:   dex.heredado ? (dex.edadSeg ?? true) : false,
                  netVannaHeredado: vanna.heredado ? (vanna.edadSeg ?? true) : false };
  if (capturadoEn) {
    const retrasoSeg = Math.round((Date.parse(recibidoEn) - Date.parse(capturadoEn)) / 1000);
    if (Number.isFinite(retrasoSeg)) {
      entry.retrasoDaemonSeg = retrasoSeg;
      // Un push que tarda mas de un ciclo del daemon (2 min) significa que algo
      // se colgo entre la lectura y el envio. No bloquea nada, pero deja rastro.
      if (retrasoSeg > 120) console.warn(`[SIGMA] ⚠️ El daemon tardo ${retrasoSeg}s entre capturar y publicar.`);
    }
  }
  // ── Fuerza de los muros (2026-09-06) ──────────────────────────────────
  // El STRIKE del muro lo pone Sigma Terminal (es lo que ya se pinta en
  // TradingView); los DÓLARES de gamma que hay en ese strike salen de nuestra
  // cadena (buildSPXContext → ultimoGexPorStrike). Son dos fuentes distintas a
  // propósito: Sigma no expone el GEX por strike por API — su endpoint
  // /gex/snapshot/SPX pide sesión iniciada y devolvió 401 al probarlo.
  //
  // Se calcula ACÁ, antes del filtro de cordura, para que el daemon reciba la
  // fuerza incluso cuando la lectura se descarta del historial: el push a
  // TradingView sale igual, y es mejor que la etiqueta acompañe al muro que se
  // está pintando a que se quede pegada en el valor del ciclo anterior.
  //
  // Si la rejilla está vieja o no existe, fuerza queda null y el daemon empuja 0
  // = SIN DATO. Nunca se recicla una rejilla añeja: un muro etiquetado FUERTE
  // con datos de hace media hora es peor que un muro sin etiqueta.
  const fuerzaMuros = calcularFuerzaMuros(callWall, putWall, expiry, netGex, regime);
  // Al historial va el DATO (dólares y concentración), no la etiqueta: la
  // etiqueta se puede recalcular después con otros umbrales, el dato no se puede
  // reconstruir hacia atrás. Es el mismo agujero que obligó a rehacer a mano el
  // RSI de 63 trades de Reversión — acá se evita desde el primer día.
  // ── Max Pain propio (2026-09-06) ──────────────────────────────────────
  // Lo pidió el usuario: que EL GRÁFICO pinte nuestro cálculo, no el de Sigma.
  //
  // ESTO REVIERTE, SOLO PARA EL GRÁFICO, la decisión del 2026-08-22 ("El max
  // pain sale de Sigma, siempre"), que se tomó porque el 21-ago nuestro cálculo
  // dio 7425 contra los 7675 de Sigma — 250 puntos, y el usuario confirmó que el
  // bueno era el de Sigma. Por eso acá van tres cautelas:
  //
  //   1. SOLO cambia lo que se dibuja. Las estrategias (direccional, Iron
  //      Condor, Reversión) siguen decidiendo con sigma.maxPain y su
  //      maxPainFuente, exactamente como quedó en agosto. No se toca dinero con
  //      un número que todavía no está validado.
  //   2. Se calcula sobre EL VENCIMIENTO DE HOY — el 0DTE — siempre, y no sobre
  //      el que venga en la lectura de Sigma (directriz del usuario, 2026-09-06:
  //      "el max pain que vamos a dibujar es el de hoy, siempre, el del día").
  //      La fecha se resuelve en horario de NUEVA YORK, no en el del portátil:
  //      a las 7pm en Colombia ya es el día siguiente en UTC pero en Nueva York
  //      sigue siendo la misma jornada, y el daemon corre hasta las 16:05 ET.
  //      Si el 0DTE no está en nuestra cadena —fuera de rueda, o ya expirado y
  //      caído de la cadena— no se inventa: se cae al de Sigma y se dice.
  //      Esto es además la explicación más probable del sesgo de 250 puntos de
  //      agosto: comparar dos vencimientos distintos creyendo que eran el mismo.
  //   3. Se guardan LOS DOS en el historial (maxPain de Sigma y maxPainPropio)
  //      más la fuente que se dibujó. Aquel incidente costó caro justamente por
  //      no poder auditar de dónde salía el número: "un nivel sin procedencia se
  //      puede leer, creer, y sacar la conclusión equivocada".
  //
  // Medido el 2026-09-06 sobre la cadena real: 7710 / 7675 / 7720 según
  // vencimiento, todos a menos de 45 pts del spot, y estable — restringir los
  // strikes a ±3% del spot no lo mueve, o sea que el OI lejano NO lo arrastra.
  const mpCache = ultimoGexPorStrike;
  const mpFresco = mpCache && Date.now() - mpCache.at <= FUERZA_MURO_MAX_EDAD_MS;
  const hoyET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const maxPainPropio = (mpFresco && mpCache.maxPainPorVencimiento?.[hoyET]) || null;

  entry.maxPainPropio  = maxPainPropio;
  entry.maxPainGrafico = maxPainPropio ?? (maxPain ?? null);
  entry.maxPainFuenteGrafico = maxPainPropio ? 'propio' : 'sigma_terminal';
  // Qué vencimiento se uso de verdad. Sin esto, un dia en que el 0DTE no este en
  // la cadena se dibuja el de Sigma —que puede ser de OTRO vencimiento— y al
  // revisar la semana no habria forma de notarlo. Es la misma leccion de agosto.
  entry.maxPainVencimiento = maxPainPropio ? hoyET : (expiry || null);

  entry.gexMuroCall  = fuerzaMuros.call.gex;
  entry.gexMuroPut   = fuerzaMuros.put.gex;
  entry.concMuroCall = fuerzaMuros.call.concentracion;
  entry.concMuroPut  = fuerzaMuros.put.concentracion;
  entry.fuerzaMuroBase = fuerzaMuros.base;

  const history = loadSigmaLevelsHistory();

  // Filtro de cordura (2026-08-03, a pedido del usuario tras verlo en el
  // Monitor SPX): el 3-ago a las 12:03 ET entro una lectura con GEX 0.96B
  // cuando las de antes y despues rondaban los 65B, con Call Wall saltando de
  // 7590 a 7700 y volviendo. Fue una lectura sucia de Sigma Terminal que quedo
  // guardada como si fuera real — ensuciaba el grafico y, mas grave, la lee el
  // pipeline de Reversion para decidir el regimen.
  //
  // La regla compara contra la MEDIANA de las ultimas lecturas, no contra la
  // anterior suelta: una mediana no se deja arrastrar por un solo valor raro.
  // Solo se aplica con suficiente historial reciente, asi que en la apertura
  // (cuando el GEX crece rapido y de forma legitima, ej. 5.7B → 14.3B → 19.8B
  // en 4 min) no hay nada contra que comparar y la lectura pasa.
  const rechazo = lecturaSigmaSospechosa(entry, history);
  if (rechazo) {
    console.error(`[SIGMA] ⛔ Lectura descartada: ${rechazo}`);
    archivo.archivar('gamma_descartada', { ...entry, motivoDescarte: rechazo });   // auditable, aparte
    return res.json({ ok: true, saved: null, descartada: true, motivo: rechazo, fuerzaMuros,
                      maxPainPropio, maxPainGrafico: entry.maxPainGrafico,
                      maxPainFuenteGrafico: entry.maxPainFuenteGrafico, maxPainVencimiento: entry.maxPainVencimiento });
  }

  history.unshift(entry);
  saveSigmaLevelsHistory(history.slice(0, SIGMA_LEVELS_MAX_ENTRIES));
  archivo.archivar('gamma', entry);   // copia permanente: el historial de arriba se recorta a SIGMA_LEVELS_MAX_ENTRIES
  res.json({ ok: true, saved: entry, fuerzaMuros,
            maxPainPropio, maxPainGrafico: entry.maxPainGrafico,
                      maxPainFuenteGrafico: entry.maxPainFuenteGrafico, maxPainVencimiento: entry.maxPainVencimiento });
});

// Cuántos dólares de gamma hay en los muros que manda el daemon, y en qué banda
// caen. Ver clasificarFuerzaMuro (src/spx.js) para el porqué de los umbrales y
// para la advertencia de escala (nuestra cadena ≠ los billones del panel de Sigma).
//
// 6 minutos = 3 ciclos del daemon. buildSPXContext repuebla la rejilla cada 30s
// mientras hay mercado, así que en operación normal nunca se llega a ese techo;
// el límite existe para que fuera de mercado, o con el chequeo de Iron Condor
// caído, la etiqueta desaparezca en vez de quedarse congelada.
const FUERZA_MURO_MAX_EDAD_MS = 6 * 60 * 1000;

// netGex y regime SON PARAMETROS, no variables del handler: esta funcion vive a
// nivel de modulo, asi que leerlas del cierre tiraba ReferenceError en CADA POST
// — o sea 500 en el unico endpoint por el que el daemon entrega los niveles, y
// el servidor ciego desde la apertura. Encontrado verificando contra produccion
// el domingo, antes de que abriera el mercado.
function calcularFuerzaMuros(callWall, putWall, expiry, netGex, regime) {
  // La banda se calcula ARRIBA DEL TODO, antes de cualquier salida temprana, por
  // dos razones. La util: sale solo del neto de Sigma, no necesita nuestra
  // cadena, asi que se puede informar aunque la rejilla este fria.
  //
  // La otra es de seguridad, y viene de un caso real del 2026-09-06. La version
  // anterior leia `netGex` recien en el fondo de la funcion; cuando estaba mal
  // cableado (ReferenceError, la funcion es de modulo y lo buscaba en el cierre
  // del handler) la ruta fria salia antes de tocarlo y devolvia 200 tan
  // ricamente. La bateria local corre con MODO_PRUEBAS, o sea SIEMPRE con la
  // rejilla fria: el 500 solo aparecia en produccion, con la rejilla caliente —
  // que es justo donde no se quiere descubrir nada. Tocando los parametros en la
  // primera linea, un error de alcance revienta en TODAS las llamadas y la
  // prueba local lo ve.
  const banda = bandaAlejandro(netGex);
  const esNegativo = regime === 'NEGATIVO';

  const vacio = { gex: null, codigo: 0, etiqueta: null, banda, ajuste: null };
  const g = ultimoGexPorStrike;
  if (!g || Date.now() - g.at > FUERZA_MURO_MAX_EDAD_MS) {
    return { call: { ...vacio }, put: { ...vacio }, base: null, banda, regimenNegativo: esNegativo,
             rejillaEdadSeg: g ? Math.round((Date.now() - g.at) / 1000) : null };
  }
  // El vencimiento de los muros manda: el muro de Sigma es de UN vencimiento y
  // los umbrales están calibrados sobre esa base (ver clasificarFuerzaMuro).
  //
  // Si ese vencimiento no está en nuestra cadena (el daemon no mandó `expiry`,
  // o Sigma está mostrando uno más lejano que los 4 que traemos), se mide contra
  // el agregado PERO NO SE ETIQUETA: los dólares del agregado son los de 4
  // vencimientos juntos y contra umbrales de uno solo dan FUERTE casi siempre —
  // medido el 2026-09-06, los mismos dos muros pasaban de FUERTE/MEDIO (base
  // 09-09) a FUERTE/FUERTE (base agregada). El dato igual se guarda para
  // análisis; lo que no se hace es pintar en el gráfico una etiqueta que no
  // significa lo que parece.
  const rejillaVto = expiry ? g.porVencimiento?.[expiry] : null;
  const rejilla    = rejillaVto || g.byStrike;
  const base       = rejillaVto ? expiry : 'agregado';
  const uno = (strike, esPut) => {
    const { gex, concentracion, dominancia } = medirMuro(rejilla, strike);
    // netGex y regime son los de SIGMA — los que acaba de mandar el daemon en
    // este mismo POST, no los nuestros. Las bandas de Alejandro estan dichas
    // sobre los numeros que el lee en el panel, y nuestra cadena esta en otra
    // escala (ver la advertencia de escala en clasificarFuerzaMuro).
    // OJO al nombrar: destructurar `banda` aca la ensombreceria, y el `else`
    // terminaria referenciandose a si mismo (TDZ). Se usa la de arriba y punto.
    const clas = rejillaVto
      ? clasificarFuerzaMuro(gex, { netGex, regime: esNegativo ? 'NEGATIVO' : 'POSITIVO', esPut })
      : { codigo: 0, etiqueta: null, ajuste: null };
    // concentracion y dominancia NO deciden la etiqueta: viajan para poder
    // recalibrar los umbrales con muestra real (ver clasificarFuerzaMuro).
    return { gex, codigo: clas.codigo, etiqueta: clas.etiqueta, banda,
             ajuste: clas.ajuste, concentracion, dominancia };
  };
  return {
    call: uno(callWall, false),
    put:  uno(putWall, true),
    base,
    banda,
    rejillaEdadSeg: Math.round((Date.now() - g.at) / 1000),
    umbrales: UMBRALES_MURO,
  };
}

// Devuelve el motivo del rechazo, o null si la lectura parece sana.
//
// PRIMER INTENTO DESCARTADO, vale documentarlo: la regla original comparaba
// |netGex| contra la MEDIANA reciente y rechazaba lo que bajara del 15%. Al
// correrla sobre las 613 lecturas reales marco 6, pero al mirar las vecinas de
// cada una resulto que 5 eran LEGITIMAS: el 29 y 31 de julio el GEX venia
// cruzando el flip de gamma (-3.84 → -0.63 → 0.45 → 1.31 → 1.10), una
// progresion suave, con los muros quietos. Una regla por magnitud relativa
// castiga por diseño todo cruce por cero, que es justo el momento que MAS
// importa no perder. Se descarto y se reemplazo por lo de abajo.
//
// La firma real de una lectura rota (3-ago 12:03) es otra: la pagina se leyo a
// medias, asi que TODOS los campos saltan a la vez de forma imposible y vuelven
// en el ciclo siguiente — GEX 76.22B → 0.96B → 76.06B mientras los muros iban
// 7590/7580 → 7700/7475 → 7590/7580. Ningun mercado mueve los muros 100+ puntos
// en 2 minutos y los devuelve. Por eso se exigen las DOS condiciones juntas, y
// solo cuando el GEX previo es lo bastante grande como para que un derrumbe del
// 85% signifique algo (cerca de cero, cualquier cambio es 100% en relativo).
const SIGMA_SANIDAD_GEX_MIN_PREV   = 10e9; // el GEX previo debe ser material
const SIGMA_SANIDAD_GEX_MAX_FRAC   = 0.15; // caer por debajo del 15% del previo
const SIGMA_SANIDAD_MUROS_MAX_SALTO = 100; // pts de cambio en el ancho de muros
const SIGMA_SANIDAD_VENTANA_MS      = 5 * 60 * 1000;
function lecturaSigmaSospechosa(entry, history) {
  const prev = history.find(h => typeof h.netGex === 'number' && Number.isFinite(h.netGex));
  if (!prev) return null;
  if (typeof entry.netGex !== 'number' || !Number.isFinite(entry.netGex)) return null;
  if (Date.parse(entry.updatedAt) - Date.parse(prev.updatedAt) > SIGMA_SANIDAD_VENTANA_MS) return null;
  if (Math.abs(prev.netGex) < SIGMA_SANIDAD_GEX_MIN_PREV) return null;

  const frac = Math.abs(entry.netGex) / Math.abs(prev.netGex);
  if (frac >= SIGMA_SANIDAD_GEX_MAX_FRAC) return null;

  const ancho = x => (typeof x.callWall === 'number' && typeof x.putWall === 'number')
    ? Math.abs(x.callWall - x.putWall) : null;
  const a1 = ancho(prev), a2 = ancho(entry);
  if (a1 == null || a2 == null) return null;
  const salto = Math.abs(a2 - a1);
  if (salto < SIGMA_SANIDAD_MUROS_MAX_SALTO) return null;

  return `GEX ${(entry.netGex / 1e9).toFixed(2)}B es ${(frac * 100).toFixed(0)}% del anterior (${(prev.netGex / 1e9).toFixed(2)}B) y el ancho de muros salto ${salto}pts (${a1}→${a2}) — lectura incompleta de Sigma Terminal`;
}

// Borra lecturas del historial (2026-08-03). Sin filtros no borra nada — hay
// que pedir explicitamente que borrar:
//   ?updatedAt=<iso>  una lectura puntual
//   ?sanidad=true     todas las que no pasen el filtro de cordura de arriba
// Siempre devuelve lo que borro, para poder revisarlo.
app.delete('/api/spx/sigma-levels', (req, res) => {
  const { updatedAt, sanidad } = req.query;
  if (!updatedAt && sanidad !== 'true') {
    return res.status(400).json({ ok: false, error: 'especificar ?updatedAt=<iso> o ?sanidad=true' });
  }
  const history = loadSigmaLevelsHistory();
  const borradas = [];
  const quedan = [];
  // Se recorre de la mas vieja a la mas nueva para que cada lectura se juzgue
  // contra las que REALMENTE la precedieron, igual que en el ingreso.
  const cronologico = [...history].reverse();
  const acumulado = [];
  for (const h of cronologico) {
    const esLaPedida = updatedAt && h.updatedAt === updatedAt;
    const noPasaSanidad = sanidad === 'true' && !!lecturaSigmaSospechosa(h, [...acumulado].reverse());
    if (esLaPedida || noPasaSanidad) { borradas.push(h); continue; }
    acumulado.push(h);
    quedan.push(h);
  }
  if (borradas.length) saveSigmaLevelsHistory(quedan.reverse());
  res.json({ ok: true, borradas: borradas.length, restantes: quedan.length, detalle: borradas });
});

// Por defecto devuelve el ultimo valor (compatibilidad con lo que ya consumia
// esto). ?history=true devuelve el historial completo (opcionalmente
// ?date=YYYY-MM-DD para filtrar un dia) para analisis retroactivo.
// ── Monitor SPX (2026-08-03) ───────────────────────────────────────────────
// Junta en una sola respuesta las velas de SPX y la serie historica de niveles
// de gamma que el daemon viene guardando cada 2 min (Sigma Terminal), para
// poder dibujar la evolucion de Call Wall / Put Wall / Gamma Flip SOBRE el
// precio, en vez de ver solo el valor de este instante.
//
// Es data que ya teniamos entera y no estabamos mirando: el historial de
// sigma-levels cubre ~2 semanas (cap 10000) con netGex/netDex/netVanna/regime
// ademas de los tres niveles.
//
// Nota honesta sobre paridad con la referencia (ORXIAL): NO tenemos un
// "Regimen de volatilidad" tipo FAIR/CHEAP/RICH — eso requeriria IV Rank
// historico, que no se guarda por lectura. Se expone `regime` (signo del GEX),
// que es lo que si tenemos, sin renombrarlo para aparentar otra cosa.
app.get('/api/spx/monitor', async (req, res) => {
  try {
    const interval = ['1m','2m','5m','15m','1d'].includes(req.query.interval) ? req.query.interval : '5m';
    const range    = req.query.range || (interval === '1d' ? '6mo' : '5d');

    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=${interval}&range=${range}`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const j = await r.json();
    const result = j.chart?.result?.[0];
    const ts = result?.timestamp || [];
    const q  = result?.indicators?.quote?.[0] || {};
    const bars = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
      if (o == null || h == null || l == null || c == null) continue;
      // La vela EN FORMACION viene con O=H=L=C (bug ya documentado en el
      // pipeline de Reversion) — se descarta para no dibujar una vela plana.
      if (h === l && o === c && i === ts.length - 1) continue;
      bars.push({ time: ts[i], open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? null });
    }

    const levels = loadSigmaLevelsHistory();
    res.json({ ok: true, interval, bars, levels, barsCount: bars.length, levelsCount: levels.length });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Niveles historicos por SIMBOLO y VENCIMIENTO (2026-08-22) ──────────────
//
// A pedido del usuario: capturar el max pain del dia Y el del viernes siguiente,
// no solo del SPX sino de los activos que tenga abiertos, para poder buscar una
// regla del movimiento esperado. La meta es tener muestra util para la tercera
// semana de septiembre.
//
// ⚠️ VIVE APARTE DEL HISTORIAL DE SIGMA, Y NO ES UN DETALLE.
//
// getFreshSigmaLevels() toma history[0] —la lectura mas reciente— y con eso
// deciden las tres estrategias. Si las lecturas de otros vencimientos u otros
// simbolos entraran a ese mismo historial, la mas reciente podria ser la del
// viernes o la de NVDA, y una estrategia abriria un SPX 0DTE con los muros de
// otra cosa. Por eso: archivo propio, endpoint propio, y ningun consumidor de
// trading lo lee.
//
// Es solo para analisis. Acumula y espera.
const NIVELES_HIST_FILE = path.join(DATA_DIR, 'niveles_historicos.json');
const NIVELES_HIST_MAX = 20000;

function loadNivelesHistoricos() {
  try {
    const d = JSON.parse(fs.readFileSync(NIVELES_HIST_FILE, 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch { return []; }
}

app.post('/api/spx/niveles-historicos', (req, res) => {
  const { symbol, expiry, dte, levels, capturadoEn } = req.body || {};
  if (!symbol || !expiry || !levels) {
    return res.status(400).json({ ok: false, error: 'faltan symbol, expiry o levels' });
  }
  const hist = loadNivelesHistoricos();
  const entrada = {
    symbol: String(symbol).toUpperCase(),
    expiry, dte: dte ?? null,
    maxPain: levels.maxPain ?? null, mvs: levels.mvs ?? null,
    callWall: levels.callWall ?? null, putWall: levels.putWall ?? null,
    gammaFlip: levels.gammaFlip ?? null, spot: levels.spxPrice ?? null,
    netGex: levels.netGex ?? null, netDex: levels.netDex ?? null,
    totalGamma: levels.totalGamma ?? null, putCallOi: levels.putCallOi ?? null,
    ivPromedio: levels.ivPromedio ?? null, regime: levels.regime ?? null,
    capturadoEn: capturadoEn || null,
    guardadoEn: new Date().toISOString(),
  };
  hist.unshift(entrada);
  try {
    fs.writeFileSync(NIVELES_HIST_FILE, JSON.stringify(hist.slice(0, NIVELES_HIST_MAX)), 'utf8');
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
  res.json({ ok: true, guardados: Math.min(hist.length, NIVELES_HIST_MAX) });
});

app.get('/api/spx/niveles-historicos', (req, res) => {
  let hist = loadNivelesHistoricos();
  const { symbol, expiry, desde, hasta } = req.query;
  if (symbol) hist = hist.filter(e => e.symbol === String(symbol).toUpperCase());
  if (expiry) hist = hist.filter(e => e.expiry === expiry);
  if (desde)  hist = hist.filter(e => (e.capturadoEn || e.guardadoEn || '') >= desde);
  if (hasta)  hist = hist.filter(e => (e.capturadoEn || e.guardadoEn || '') <= hasta + 'T23:59:59Z');
  const simbolos = {}, vencimientos = {};
  for (const e of hist) {
    simbolos[e.symbol] = (simbolos[e.symbol] || 0) + 1;
    vencimientos[e.expiry] = (vencimientos[e.expiry] || 0) + 1;
  }
  res.json({
    ok: true, total: hist.length, simbolos, vencimientos,
    nota: 'Solo para analisis. NINGUNA estrategia decide con esto — las decisiones usan /api/spx/sigma-levels, que trae unicamente el vencimiento del dia para SPX.',
    entradas: req.query.resumen === 'true' ? [] : hist.slice(0, 5000),
  });
});

// PURGA DIRIGIDA (2026-08-26). No es un borrado generico, y es a proposito.
//
// El 26-ago la captura guardo los niveles del SPX etiquetados como NFLX, BA,
// GAP, NIO, SOFI, ADBE, JBLU, NU, BE e IBIT: readLevels leia de la pestana
// PRINCIPAL mientras el cambio de simbolo ocurria en la AUXILIAR. Filas
// plausibles y falsas -- el peor tipo de dato, porque despues no se distingue
// del bueno y contamina cualquier comparacion entre activos.
//
// El criterio es el que vuelve la falsedad indiscutible: ninguno de esos
// subyacentes cotiza por encima de 1000 y el SPX si, asi que un simbolo
// distinto de SPX con spot > 1000 solo puede ser una lectura del panel
// equivocado. No borra por fecha ni por simbolo a secas.
//
// Se exige el criterio POR NOMBRE. Este historial no tiene otra copia: un
// endpoint de borrado libre aca es un accidente esperando fecha.
app.delete('/api/spx/niveles-historicos', (req, res) => {
  const { criterio, desde, hasta } = req.query;
  if (criterio !== 'spot_de_spx_en_otro_simbolo') {
    return res.status(400).json({ ok: false,
      error: 'criterio no reconocido; el unico admitido es spot_de_spx_en_otro_simbolo' });
  }
  const hist = loadNivelesHistoricos();
  const enRango = (e) => {
    const t = e.capturadoEn || e.guardadoEn || '';
    if (desde && t < desde) return false;
    if (hasta && t > hasta + 'T23:59:59Z') return false;
    return true;
  };
  const falsa = (e) => e.symbol !== 'SPX' && Number(e.spot) > 1000 && enRango(e);
  const quitadas = hist.filter(falsa);
  if (!quitadas.length) return res.json({ ok: true, quitadas: 0, quedan: hist.length, detalle: [] });
  try {
    fs.writeFileSync(NIVELES_HIST_FILE, JSON.stringify(hist.filter((e) => !falsa(e))), 'utf8');
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
  res.json({ ok: true, quitadas: quitadas.length, quedan: hist.length - quitadas.length,
    detalle: quitadas.map((e) => ({ symbol: e.symbol, spot: e.spot, capturadoEn: e.capturadoEn })) });
});

// GET /api/spx/rejilla-historica — el registro de la rejilla ABSOLUTA por strike.
//
// Solo para analisis: NINGUNA estrategia decide con esto. Existe para poder
// contrastar la hipotesis del pin —strike dominante + confluencia en 0DTE— con
// muestra propia, que el 8-sep-2026 no se pudo por no haberla guardado nunca.
//
// Filtros: ?date=YYYY-MM-DD (dia de la toma), ?expiry=YYYY-MM-DD (vencimiento),
// ?dte=0 (solo el del dia). Sin filtros devuelve todo, mas reciente primero.
app.get('/api/spx/rejilla-historica', (req, res) => {
  let entradas = loadRejillaHist();
  if (req.query.date)   entradas = entradas.filter(e => (e.at || '').slice(0, 10) === req.query.date);
  if (req.query.expiry) entradas = entradas.filter(e => e.expiry === req.query.expiry);
  if (req.query.dte !== undefined) entradas = entradas.filter(e => String(e.dte) === String(req.query.dte));
  res.json({
    ok: true,
    total: entradas.length,
    unidades: 'totalM, cM y pM en MILLONES de dolares de gamma por 1% de movimiento',
    nota: 'Solo para analisis. Ninguna estrategia decide con esto.',
    entradas,
  });
});

// GET /api/spx/pin-sombra — el detector del PIN por strike dominante, en MODO
// SOMBRA: que dia habria entrado, por que no entro los demas, y el precio real de
// la mariposa hasta la salida. ?date=YYYY-MM-DD (dia ET). Ver vigilarPinSombra.
app.get('/api/spx/pin-sombra', (req, res) => {
  let dias = loadPinSombra();
  if (req.query.date) dias = dias.filter((d) => d.fecha === req.query.date);
  res.json({
    ok: true,
    regla: pinDominante.REGLA,
    nota: 'MODO SOMBRA: no se opera. Regla v0 escrita sobre 3 dias (n=1): muestra, no validacion.',
    unidades: 'creditoMid/creditoNatural/mid/cierreNatural en precio por accion; objetivoUSD, stopUSD, riesgoMaxUSD y pnl en dolares por contrato',
    dias,
  });
});

// GET /api/spx/ib-atm-sombra — Iron Butterfly ATM de mediodia en MODO SOMBRA:
// credito real en cada entrada (12:00/12:30/13:00/13:30), cuando toca cada objetivo
// en mid y al natural, la foto de las 15:30 y el vencimiento. ?date=YYYY-MM-DD (ET).
// ?camino=0 omite el camino de precios (pesado). Ver vigilarIbAtmSombra.
app.get('/api/spx/ib-atm-sombra', (req, res) => {
  let dias = loadIbAtmSombra();
  if (req.query.date) dias = dias.filter((d) => d.fecha === req.query.date);
  dias = dias.map((d) => ({
    ...d,
    camino: req.query.camino === '0' ? undefined : d.camino,
    entradas: (d.entradas || []).map((en) => ({
      ...en,
      resultados: Object.fromEntries(Object.entries(en.alas || {}).map(([k, m]) => [k, ibAtmSombra.resultados(m, en.centro)])),
    })),
  }));
  res.json({
    ok: true,
    regla: ibAtmSombra.REGLA,
    nota: 'MODO SOMBRA: no se opera. Centro = strike ATM en la hora de entrada. Objetivo medido contra el credito mid; "natural" = recomprando cruzando los 4 spreads.',
    unidades: 'creditoMid/creditoNatural/mid/cierreNatural en precio por accion; riesgoMaxUSD y resultados en dolares por contrato, SIN comisiones. camino = [minET, spot, {"centro_ala": [mid, cierreNatural]}]',
    dias,
  });
});

// Velas del SPX real (I:SPX de Polygon via Sigma) que empuja el gamma daemon, para el aviso SPX SEMI del bot de
// Polymarket (2026-10-18; EMA 10/20 desde 2026-11-24): fases en 15/5/2 min sobre el SPX de verdad, sin la sesion de Sigma ni el feed
// atrasado de TradingView. Solo lectura de lo ya guardado. ?m=2|5|15
app.get('/api/spx/sigma-velas', (req, res) => {
  const f = { 2: SIGMA_VELAS2M_FILE, 5: SIGMA_VELAS_FILE, 15: SIGMA_VELAS15M_FILE }[Number(req.query.m)];
  if (!f) return res.status(400).json({ ok: false, error: 'm debe ser 2, 5 o 15' });
  try { res.json({ ok: true, ...JSON.parse(fs.readFileSync(f, 'utf8')) }); }
  catch (e) { res.status(404).json({ ok: false, error: 'sin velas guardadas' }); }
});

// ── Muros propios del 0DTE con la regla de Sigma (2026-11-05) ──────────────
// Reemplazo de Sigma Terminal para el PREMERCADO (el usuario lo deja el 5-nov).
// SOLO LECTURA: ninguna estrategia decide con esto; effectiveGex no cambia.
// Calcula en el momento sobre la cadena de TastyTrade (no depende del ciclo de
// la rejilla, que solo corre 9:00-16:05 ET: el premercado lo pide a las 8:30).
//   ?expiry=YYYY-MM-DD  vencimiento (por defecto: el de hoy ET, si no el primero)
//   ?spot=NNNN          fuerza el spot (por defecto precioSPXFresco, y si no hay,
//                       el underlyingPrice de la cadena)
// Regla y validacion: murosReglaSigma en src/spx.js.
app.get('/api/spx/muros-propios', async (req, res) => {
  try {
    const r = await fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/SPX`);
    const chain = await r.json();
    const exps = chain.expirations || [];
    if (!exps.length) return res.status(503).json({ ok: false, error: 'la cadena de SPX vino vacia' });

    const hoyET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const pedido = req.query.expiry ? String(req.query.expiry) : null;
    const exp = pedido ? exps.find(e => e.expiry === pedido)
                       : (exps.find(e => e.expiry === hoyET) || exps.find(e => e.expiry >= hoyET) || exps[0]);
    if (!exp) return res.status(404).json({ ok: false, error: `no hay vencimiento ${pedido} en la cadena`,
      disponibles: exps.map(e => e.expiry) });

    // Spot: nunca crudo (ver precioSPXFresco en CLAUDE.md). Se publica la fuente y
    // la edad para que quien lo use sepa con que precio se partio la rejilla.
    let spot = Number(req.query.spot) || null, spotFuente = spot ? 'parametro' : null, spotEdadSeg = null;
    if (!spot) {
      const f = await precioSPXFresco().catch(() => null);
      if (f && f.price > 1000) { spot = f.price; spotFuente = f.fuente; spotEdadSeg = f.edadSeg; }
    }
    if (!spot && chain.underlyingPrice > 1000) { spot = chain.underlyingPrice; spotFuente = 'cadena'; }
    if (!(spot > 1000)) return res.status(503).json({ ok: false, error: 'sin spot fiable del SPX' });

    const strikes = (exp.strikes || []).map(s => ({
      strike: s.strike,
      call: { delta: s.call?.delta || 0, gamma: s.call?.gamma || 0, oi: s.call?.oi || 0, iv: s.call?.iv || 0 },
      put:  { delta: s.put?.delta  || 0, gamma: s.put?.gamma  || 0, oi: s.put?.oi  || 0, iv: s.put?.iv  || 0 },
    }));
    const m = murosReglaSigma(strikes, spot, exp.expiry);
    if (!m) return res.status(503).json({ ok: false, error: 'la rejilla del vencimiento salio vacia (sin gamma u OI)' });

    res.json({
      ok: true, fuente: 'propio_regla_sigma', symbol: 'SPX',
      expiry: exp.expiry, dte: exp.dte ?? null, esHoy: exp.expiry === hoyET,
      spxPrice: spot, spotFuente, spotEdadSeg,
      ...m,
      calculadoEn: new Date().toISOString(),
      validacion: VALIDACION_MUROS_SIGMA,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/spx/sigma-levels', (req, res) => {
  const history = loadSigmaLevelsHistory();
  if (req.query.history === 'true') {
    let filtered = history;
    if (req.query.date) filtered = filtered.filter(e => (e.updatedAt || '').slice(0, 10) === req.query.date);
    return res.json({ ok: true, count: filtered.length, entries: filtered });
  }
  const data = history[0];
  if (!data) return res.json({ ok: false, reason: 'sin datos todavía' });
  const ageMs = Date.now() - new Date(data.updatedAt).getTime();
  res.json({ ok: true, ...data, ageMs, fresh: ageMs <= SIGMA_LEVELS_MAX_AGE_MS });
});

// Devuelve los niveles de Sigma Terminal solo si están frescos (<5 min) —
// si no hay dato o está stale, null, para que el caller caiga a su propio
// cálculo sin romper nada.
// Instante contra el que se mide la frescura de una lectura de Sigma.
//
// 2026-08-17: hasta hoy se medía contra `updatedAt`, que es cuando el SERVIDOR
// recibió el POST — no cuando el daemon leyó la pantalla. Como el daemon
// republica cada ~2 min, un nivel viejo entraba con sello nuevo y pasaba por
// fresco: el 17-ago el spot reportaba 0 segundos de antigüedad cuando el dato
// tenía 65 horas (el cierre del viernes). Fuera de horario era inofensivo
// porque los monitores no corren, pero en sesión la Reversión —cuyo setup
// entero es medir el % de distancia a la SMA8— habría decidido sobre un precio
// viejo creyéndolo actual, que es justo lo que MAX_EDAD_SPOT_SEG existe para
// impedir.
//
// Se prefiere `capturadoEn` y se cae a `updatedAt` para las entradas viejas del
// historial, que no lo tienen. La ruta de VELAS nunca tuvo este problema: cada
// vela trae su propio timestamp y por eso sí detectaba el dato viejo.
function selloDeLectura(data) {
  return data?.capturadoEn || data?.updatedAt || null;
}

function getFreshSigmaLevels() {
  const data = loadSigmaLevelsHistory()[0];
  const sello = selloDeLectura(data);
  if (!sello) return null;
  const ageMs = Date.now() - new Date(sello).getTime();
  if (ageMs > SIGMA_LEVELS_MAX_AGE_MS) return null;
  return data;
}

// ── Chequeo periódico de Iron Condor (0DTE y 1DTE) ──────────────────────
// A diferencia de las direccionales (disparadas por alerta de Pine), el Iron Condor
// no tiene un "trigger" — se evalúa el régimen de mercado cada 5 min durante las
// ventanas favorables (10am-1pm ET para 0DTE, 3:40-3:50pm ET para 1DTE) y se genera
// la señal si pasa el gate (`evaluateIronCondorGate`, playbook profesor Alejandro).
// Solo sugerencia manual en el Signal Center — NO se ejecuta en Tradier todavía.
// ── Calendario económico EE.UU. (Investing.com) — automatiza el chequeo que antes
// era una nota manual para el Iron Condor 1DTE ("revisar antes de confirmar"). No es
// una API oficial documentada — se descubrió inspeccionando las llamadas de red del
// propio calendario de Investing.com (endpoints.investing.com/pd-instruments/...),
// no tiene auth y responde JSON limpio, pero podría cambiar sin aviso. country_ids=5
// = Estados Unidos (confirmado con datos reales), importance 'high' = 3 estrellas.
// Consulta el PROXIMO DIA DE MERCADO — un IC 1DTE abierto un viernes expira el
// lunes, no el sabado. Desde el 2026-09-06 sale de siguienteDiaDeMercado(), que
// ademas salta los FERIADOS: hasta entonces solo saltaba el fin de semana, asi
// que un IC abierto el viernes 2026-09-04 habria consultado los eventos de
// Labor Day —un dia sin mercado y por tanto sin publicaciones— y habria fechado
// mal el vencimiento que de verdad le toca (el martes 8).
async function checkHighImpactUSEventsTomorrow() {
  try {
    const dateStr = calendario.siguienteDiaDeMercado();
    const url = `https://endpoints.investing.com/pd-instruments/v1/calendars/economic/events/occurrences?domain_id=1&limit=200&start_date=${dateStr}T00:00:00.000Z&end_date=${dateStr}T23:59:59.999Z&country_ids=5`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const metaByEventId = {};
    (j.events || []).forEach(e => { metaByEventId[e.event_id] = { importance: e.importance, name: e.event_translated || e.short_name }; });
    return (j.occurrences || [])
      .filter(o => metaByEventId[o.event_id]?.importance === 'high')
      .map(o => ({ name: metaByEventId[o.event_id].name, time: o.occurrence_time }));
  } catch(e) {
    console.error('[SPX-IC] Error consultando calendario económico (Investing.com):', e.message);
    return null; // null = no se pudo verificar (distinto de [] = verificado, sin eventos)
  }
}

async function checkIronCondor() {
  // dte/ctx declarados afuera del try (con let) para que el catch de abajo
  // pueda seguir registrando en el log de gate incluso si buildSPXContext()
  // u otra llamada revienta a mitad de camino — antes un error asi solo dejaba
  // un console.error (se pierde en Railway) sin ningun rastro persistido.
  let dte, ctx;
  try {
    // Guard de dia habil/feriado — ver nota completa en checkDirectionalAutonomous.
    // Las dos ventanas de abajo (IC_FAVORABLE 10am-1pm y CIERRE_1DTE 3:45-3:50pm ET)
    // caen enteras dentro de 9:30-16:00, asi que esto no recorta nada operable.
    if (!isMarketHours()) return;

    const et = getETHour();
    const etMins = et.hour * 60 + et.min;
    const window0DTE = classifyWindow(etMins) === 'IC_FAVORABLE';
    const window1DTE = classifyWindow(etMins) === 'CIERRE_1DTE';
    if (!window0DTE && !window1DTE) return;

    dte = window1DTE ? '1DTE' : '0DTE';
    const today = new Date().toISOString().slice(0, 10);

    // No duplicar: si ya hay una señal de Iron Condor de esta variante generada
    // hoy, o ya hay un trade SPXW abierto/en curso en Tradier, no generar otra.
    const signals = loadSPXSignals();
    const yaExiste = signals.some(s =>
      ['IRON_CONDOR', 'DEBIT_PUT_CONDOR'].includes(s.strategy) && s.expType === dte && (s.timestamp || '').slice(0, 10) === today
    );
    if (yaExiste) {
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`, stage: 'DEDUP_SIGNAL_EXISTS', passed: false, reason: `Ya existe una señal ${dte} generada hoy — no se re-evalúa.` });
      return;
    }

    // EL 1DTE NO SE CRUZA CON NADIE (2026-08-10, decision del usuario: "nada debe
    // bloquear el IC 1DTE... es una estrategia que no se debe cruzar con ninguna
    // otra").
    //
    // Opera a las 15:45, cuando ya no hay ventana para las demas: la Reversion
    // cierra a las 13:00 y la direccional a las 14:00. Y aunque quedara algo
    // abierto, es un trade de otra naturaleza —neutral, overnight, con su propio
    // tope de las 10:30— que no compite por el mismo movimiento.
    //
    // Medido el 10-ago: el 0DTE se bloqueo 29 veces por posiciones de la
    // direccional. Para el 1DTE ese bloqueo no tiene sentido y le costaria la
    // unica entrada del dia.
    if (dte === '1DTE') {
      // Sin chequeo de posicion: se sigue derecho a evaluar el gate.
    } else {

    // Doble capa desde el 2026-07-16 (ver hasLocalOpenSPXWPosition) — se registra
    // si las dos fuentes discrepan, para diagnosticar si el problema de Tradier
    // (una posicion genuinamente abierta que hasOpenPosition no detecto) reaparece.
    const tradierDiceAbiertoIC = await tradier.hasOpenPosition('SPXW');
    const localDiceAbiertoIC = hasLocalOpenSPXWPosition();
    if (tradierDiceAbiertoIC !== localDiceAbiertoIC) {
      // Mismo criterio que en la direccional: solo se anota el sentido que
      // sorprende (local cree abierto, el broker dice que no).
      if (localDiceAbiertoIC && !tradierDiceAbiertoIC) {
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`,
          stage: 'POSITION_CHECK_MISMATCH', passed: null,
          reason: 'El registro local cree que hay una posicion abierta y Tradier dice que no. ' +
                  'Se bloquea por precaucion; suele ser un cierre ya mandado sin asentar.' });
      }
    }
    // REVERSION E IRON CONDOR NO SON EXCLUYENTES (2026-08-09, aclaracion del
    // usuario: "IC aparece cuando tengo un strike pinneado y un gamma positivo").
    //
    // hasLocalOpenSPXWPosition() ya excluia REVERSION a proposito, pero el OR con
    // el chequeo del broker la pisaba: hasOpenPosition('SPXW') no distingue
    // estrategias y la Reversion opera el mismo subyacente. Resultado medido: 96
    // bloqueos por POSITION_OPEN, y el Iron Condor no llego a operar NUNCA.
    //
    // Se mantiene la proteccion que ese doble chequeo si tenia sentido para
    // (2026-07-16: Tradier no detecto una posicion genuinamente abierta): si el
    // broker ve algo que nuestro registro NO puede explicar como una reversion
    // nuestra —una posicion abierta a mano, por ejemplo— se bloquea igual.
    const soloReversion = tradierDiceAbiertoIC ? await todoLoAbiertoConvive() : true;
    const yaHayTradeAbierto = localDiceAbiertoIC || (tradierDiceAbiertoIC && !soloReversion);
    if (yaHayTradeAbierto) {
      const motivo = localDiceAbiertoIC
        ? 'Ya hay un trade SPXW abierto/en curso (no es una Reversión ni un IC 1DTE) — se pausa para evitar apilar posiciones.'
        : 'Tradier reporta una posición SPXW que no corresponde a ninguna pata de una Reversión ni de un IC 1DTE abiertos — se bloquea por precaución.';
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`, stage: 'POSITION_OPEN', passed: false, reason: motivo });
      return;
    }
    if (tradierDiceAbiertoIC && soloReversion) {
      console.log(`[SPX-IC ${dte}] Lo abierto es una Reversión o un IC 1DTE — no bloquea al IC ${dte}.`);
    }
    }   // fin del bloque de exclusividad, que el 1DTE se saltea entero

    ctx = await buildSPXContext();

    // No abrir con un precio viejo — ver spotFiable en buildSPXContext. Para el
    // Condor pesa doble: los strikes se eligen por distancia al spot y el PIN
    // mide compresion alrededor de ese mismo precio.
    if (ctx.spotFiable === false) {
      const reason = `Spot no fiable: ${ctx.spotFuente || 'sin fuente'} con ${ctx.spotEdadSeg ?? '?'}s ` +
        `(maximo ${MAX_EDAD_SPOT_SEG}s). No se abre con un precio viejo.`;
      console.error(`[SPX-IC] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime,
                         stage: 'SPOT_NO_FIABLE', passed: false, reason });
      return;
    }

    const spxConfig = loadSPXConfig();
    const tradingCfg = spxConfig.trading || SPX_CONFIG_DEFAULTS.trading;
    const icCfg = tradingCfg.ironCondor || SPX_CONFIG_DEFAULTS.trading.ironCondor;

    // Solo se consulta para 1DTE — es la unica variante con riesgo overnight real,
    // no vale la pena la llamada de red extra en cada chequeo de 0DTE.
    const highImpactEventsTomorrow = dte === '1DTE' ? await checkHighImpactUSEventsTomorrow() : undefined;

    // GEX efectivo: Sigma Terminal si esta fresco (<5 min), si no el calculo
    // interno (2026-08-05). El Iron Condor era la UNICA de las tres estrategias
    // que seguia leyendo ctx.gex directo — Reversion y Direccional recibieron
    // este fallback el 2026-07-21 y a esta se le paso por alto, justo la que mas
    // depende del regimen: de 295 evaluaciones en 8 dias, el bloqueo #1 fue
    // "Gamma regimen NEGATIVO" (66 veces) y nunca genero una sola señal. El
    // calculo interno tiene un sesgo negativo ya medido (~-3.7B, memoria
    // gamma_flip_discrepancy), y el gammaFlip diverge fuerte: el 2026-08-05 el
    // interno daba 7600 contra 7753 de Sigma, 153 puntos — con un buffer de
    // 20pts eso decide el gate.
    //
    // 2026-08-22: aca decia "maxPain se mantiene del calculo interno porque Sigma
    // no lo empuja (POST /api/spx/sigma-levels no lo recibe)". Era cierto hasta el
    // 2026-08-09, cuando maxPain se agrego al webhook junto con totalGamma,
    // putCallOi e ivPromedio. El rodeo se quedo y el comentario congelo la verdad
    // vieja: durante dos semanas el sistema uso un max pain propio creyendo que no
    // habia otro.
    //
    // El 21-ago la diferencia fue de 250 puntos (interno 7425, Sigma 7675). Ahora
    // MANDA SIEMPRE EL DE SIGMA, a pedido del usuario, con el interno de respaldo.
    const sigmaIC = getFreshSigmaLevels();
    const effectiveGex = sigmaIC
      ? { regime: sigmaIC.regime, netGex: sigmaIC.netGex, netDex: sigmaIC.netDex,
          callWall: sigmaIC.callWall, putWall: sigmaIC.putWall, gammaFlip: sigmaIC.gammaFlip,
          maxPain: sigmaIC.maxPain ?? ctx.gex?.maxPain,
          maxPainFuente: sigmaIC.maxPain != null ? 'sigma' : 'interno',
          source: 'sigma_terminal' }
      : { ...(ctx.gex || {}), source: 'interno' };
    console.log(`[SPX-IC ${dte}] Régimen GEX: ${effectiveGex.regime || 'desconocido'} flip: ${effectiveGex.gammaFlip ?? 'sin dato'} (fuente: ${effectiveGex.source})`);
    // Se escribe de vuelta en ctx para que buildStrategySnapshot() registre en
    // spx_strategy_log.json el GEX que REALMENTE decidio, no el interno crudo —
    // mismo criterio que ya se aplico al webhook direccional el 2026-07-21.
    ctx.gex = effectiveGex;

    // Velas de 2m para el PIN: Sigma primero, Yahoo de respaldo (2026-08-09).
    // Se sustituyen SOLO para esta evaluacion, no se pisa ctx.indicators, para
    // que el cambio no pueda alterar ninguna otra estrategia que lea las mismas
    // barras (Reversion usa m2.bars para su patron de entrada).
    const pin2m = velas2mDeSigma({ minVelas: icCfg.pinVelas ?? 15 });
    const indicadoresPin = pin2m
      ? { ...ctx.indicators, m2: { ...(ctx.indicators?.m2 || {}), bars: pin2m.bars } }
      : ctx.indicators;
    const fuenteBarsPin = pin2m ? 'sigma' : 'yahoo';
    if (pin2m) console.log(`[SPX-IC ${dte}] PIN con velas de 2m de Sigma (edad ${pin2m.edadSeg}s).`);

    const gate = evaluateIronCondorGate({
      spxPrice: ctx.spxPrice, vix: ctx.vix, gex: effectiveGex, indicators: indicadoresPin,
      openingRangeRespected: ctx.openingRangeRespected, etHour: et.hour, etMin: et.min,
      highImpactEventsTomorrow,
    }, dte, icCfg);

    if (!gate.valid) {
      console.log(`[SPX-IC ${dte}] ❌ ${gate.reason}`);
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'GATE_FAIL', passed: false, reason: gate.reason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined }) });
      return;
    }

    const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX`);
    const chainData = await chainRes.json();

    // Capital real de Tradier (donde se ejecuta) — antes usaba tradingCfg.capital,
    // un valor de config que nunca se configuro y caia en un default fijo de
    // $10,000, sin relacion con el balance real (~$100,000).
    let capital = 10000;
    try {
      const balances = await tradier.getBalances();
      capital = parseFloat(balances?.total_equity || capital);
    } catch(e) {}

    // Credito vs debito segun IV Rank (2026-07-09, a pedido del usuario): con IV Rank
    // bajo, vender prima "es operar sin ventaja" (playbook) — se cambia a Long Put
    // Condor (debito, Vega positiva) en vez de forzar el Iron Condor de credito.
    // Mismo criterio que el umbral de credito: sigue a la FUENTE que respondio,
    // no a un valor fijo. Con Sigma caido el ivRank vuelve a la escala de Tasty
    // y compararlo contra 5 dejaria de disparar el Condor de debito para siempre.
    const ivRankThreshold = ctx.ivRankFuente === 'tastytrade'
      ? (icCfg.ivRankThresholdTasty ?? 25)
      : (icCfg.ivRankThreshold ?? 5);
    const useDebit = ctx.ivRank != null && ctx.ivRank < ivRankThreshold;

    let strategyName, strikes, sel;

    if (useDebit) {
      const dCfg = icCfg.debitCondor || SPX_CONFIG_DEFAULTS.trading.ironCondor.debitCondor;
      strikes = findStrikesByDelta(chainData.expirations || [], 'DEBIT_PUT_CONDOR', ctx.spxPrice, dte, dCfg.targetDelta, dCfg.spreadWidth, dCfg.bodyWidth);
      if (!strikes || !strikes.outerLowStrike) {
        const reason = `No se encontraron strikes completos para el Long Put Condor (débito) con delta ${dCfg.targetDelta}`;
        console.log(`[SPX-IC ${dte}] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'NO_STRIKES_DEBIT', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined }) });
        return;
      }
      if (!(strikes.debit > 0)) {
        const reason = `Long Put Condor sin débito neto positivo (${strikes.debit}) — construcción no válida en este momento, se descarta.`;
        console.log(`[SPX-IC ${dte}] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'DEBIT_INVALID', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined }) });
        return;
      }
      strategyName = 'DEBIT_PUT_CONDOR';
      const maxRiskPerContract = strikes.debit * 100; // el riesgo maximo de un debito ya es el 100% de lo pagado
      // Fijo en 1 contrato (2026-07-09, "mientras afinamos todo") — el Iron Condor y
      // el Condor de debito no tienen un score 0-100 real (son gates booleanos), asi
      // que no aplica la regla de "2 si >=90%" que si usan direccional/reversion.
      const contracts = 1;
      sel = {
        valid: true, strategy: strategyName, isCredit: false, expType: dte,
        window: dte === '0DTE' ? 'IC_FAVORABLE' : 'CIERRE_1DTE',
        spreadWidth: dCfg.spreadWidth, contracts,
        maxRisk: contracts * maxRiskPerContract,
        creditReason: `IV Rank ${ctx.ivRank} < ${ivRankThreshold} — débito (Vega positiva) en vez de crédito`,
      };
    } else {
      strikes = findStrikesByDelta(chainData.expirations || [], 'IRON_CONDOR', ctx.spxPrice, dte, icCfg.targetDelta, gate.spreadWidth);
      if (!strikes || !strikes.callShortStrike) {
        const reason = `No se encontraron strikes completos (put+call) con delta ${icCfg.targetDelta}`;
        console.log(`[SPX-IC ${dte}] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'NO_STRIKES_CREDIT', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined }) });
        return;
      }
      // Piso de distancia de las cortas (2026-08-08, setup por PIN). El delta
      // objetivo puede dejar las cortas muy cerca del spot en un dia comprimido —
      // justo el dia en que el PIN dispara. La medicion dice que con PIN el precio
      // se quedo dentro de +-25 pts en el 100% de los casos y de +-20 en el 84%,
      // asi que 25 es el numero que respalda el dato, no el delta.
      const minShortDist = icCfg.minShortDistPts ?? 25;
      const distPut  = ctx.spxPrice - strikes.shortStrike;         // cortas del lado put, abajo
      const distCall = strikes.callShortStrike - ctx.spxPrice;     // cortas del lado call, arriba
      const distMin  = Math.min(distPut, distCall);
      if (!(distMin >= minShortDist)) {
        const reason = `Cortas a ${distMin.toFixed(1)}pts del spot (put ${distPut.toFixed(1)} / call ${distCall.toFixed(1)}) — el piso con PIN es ${minShortDist}pts.`;
        console.log(`[SPX-IC ${dte}] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'CORTAS_MUY_CERCA', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { pinState: gate.pinState, distMin: +distMin.toFixed(1) }) });
        return;
      }
      // Gate credito/ancho (2026-07-09, a pedido del usuario): distinto del gate
      // credito/riesgo de las direccionales — este es directamente credito/ANCHO,
      // "regla del tercio" del playbook (~33%), el usuario eligio 25% como su piso.
      const minCreditoAnchoPct = icCfg.minCreditoAnchoPct ?? 25;
      const creditoAnchoPct = gate.spreadWidth > 0 ? +(strikes.premium / gate.spreadWidth * 100).toFixed(1) : 0;
      if (creditoAnchoPct < minCreditoAnchoPct) {
        const reason = `Crédito/Ancho ${creditoAnchoPct}% por debajo del mínimo ${minCreditoAnchoPct}% — prima insuficiente para el ancho de las alas.`;
        console.log(`[SPX-IC ${dte}] ❌ ${reason}`);
        logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'CREDIT_WIDTH_FAIL', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined, creditoAnchoPct }) });
        return;
      }
      strategyName = 'IRON_CONDOR';
      // Fijo en 1 contrato (2026-07-09, "mientras afinamos todo") — ver nota igual
      // arriba en la rama de debito, no hay score numerico para aplicar la regla de 2.
      const contracts = 1;
      sel = {
        valid: true, strategy: strategyName, isCredit: true, expType: dte,
        window: dte === '0DTE' ? 'IC_FAVORABLE' : 'CIERRE_1DTE',
        spreadWidth: gate.spreadWidth, contracts,
        maxRisk: contracts * gate.spreadWidth * 100,
        creditReason: `GEX positivo, ${dte === '0DTE' ? 'Fase 1/3 15m + MACD aplanado' : 'ventana overnight 3:50pm'}, crédito/ancho ${creditoAnchoPct}%`,
      };
    }

    const contracts = sel.contracts;
    const signal = buildSignalSummary(strategyName, strikes, sel, {
      direction: 'NEUTRAL',
      spxPrice: ctx.spxPrice, vix: ctx.vix, ivRank: ctx.ivRank,
      gammaRegime: ctx.gex?.regime, callWall: ctx.gex?.callWall, putWall: ctx.gex?.putWall,
      gammaFlip: ctx.gex?.gammaFlip, maxPain: ctx.gex?.maxPain,
      technicalStop: null, technicalStopSource: null, etTime: ctx.etTime,
    });
    signal.trading = useDebit
      ? { debitTpPct: (icCfg.debitCondor||{}).tpPct ?? 50, debitSlPct: (icCfg.debitCondor||{}).slPct ?? 50, spreadWidth: strikes && (strikes.outerHighStrike - strikes.innerHighStrike) }
      : { tpPct: icCfg.tpPct, slMult: icCfg.slMult, spreadWidth: gate.spreadWidth };
    signal.strategyFamily = 'NEUTRAL';
    if (gate.note) signal.notes = gate.note;

    // ── Ejecución automática en Tradier (sandbox) — kill-switch propio del IC ──
    if (IS_PRODUCTION && icCfg.tradierAutoExecute !== false) {
      try {
        // Ordenes limit, no a mercado (2026-07-09, a pedido del usuario): si el fill
        // real no cumple el minimo de calidad, la orden simplemente no llena — evita
        // pagar comision de apertura Y cierre por una posicion que nunca debio entrar
        // (paso justo con el IC de hoy: estimado 28.5% credito/ancho, fill real 16%).
        const order = useDebit
          ? await tradier.placeDebitCondorOrder({
              underlyingRoot: 'SPXW', expiry: strikes.expiry,
              outerHighStrike: strikes.outerHighStrike, innerHighStrike: strikes.innerHighStrike,
              innerLowStrike: strikes.innerLowStrike, outerLowStrike: strikes.outerLowStrike,
              quantity: contracts,
              maxDebitPrice: strikes.debit,
            })
          : await tradier.placeIronCondorOrder({
              underlyingRoot:   'SPXW',
              expiry:           strikes.expiry,
              putShortStrike:   strikes.shortStrike,
              putLongStrike:    strikes.longStrike,
              callShortStrike:  strikes.callShortStrike,
              callLongStrike:   strikes.callLongStrike,
              quantity:         contracts,
              // Piso de precio RELATIVO AL CREDITO ESTIMADO, no a
              // minCreditoAnchoPct (2026-08-13). Antes se reusaba ese gate como
              // piso, y con el valor de produccion en 0 el limite terminaba en
              // $0.01 tras el Math.max de placeIronCondorOrder: un limit que
              // acepta cualquier cosa, o sea un market disfrazado. Los dos
              // condores medidos lo confirman — el del 12-ago estimaba 0.80 y
              // se lleno en 0.65, el del 13-ago estimaba 0.67 y se lleno en
              // 0.50: ambos EXACTAMENTE en el precio de cruzar el spread.
              //
              // minCreditoAnchoPct se deja como lo que es, el gate de ENTRADA
              // (linea ~6873), y sigue en 0 a proposito por el modo captura.
              // Son dos decisiones distintas y mezclarlas ataba el precio de
              // ejecucion a un parametro de estrategia.
              minCreditPrice:   limiteDeAperturaVertical('IRON_CONDOR', strikes.premium, null, true),
            });
        signal.tradierOrder = { orderId: order.orderId, status: order.status, legs: order.legs };
        anotarOrdenAceptada({ familia: 'NEUTRAL', ctx });
        signal.status   = 'EXECUTED';
        signal.notes    = (signal.notes ? signal.notes + ' | ' : '') + 'Auto-ejecutado en Tradier sandbox';
        signal.actionAt = new Date().toISOString();
        console.log(`[Tradier-IC] ✅ Orden enviada (${strategyName}): ${order.orderId} (${order.status})`);

        // Sombra de la cadena tambien para el IC (2026-08-09, a pedido del
        // usuario: "registra toda la informacion en la sombra para que la
        // analicemos despues"). Va DESPUES de mandar la orden y en su propio
        // try: medir no puede retrasar ni tumbar la entrada. Las dos patas
        // cortas son las que llevan la prima, asi que la comparacion se hace
        // sobre ellas.
        let sombraApertura = null;
        try {
          const esCondor4 = !!order.legs?.putShortSym;
          if (esCondor4) {
            const [putS, callS] = [order.legs.putShortSym, order.legs.callShortSym];
            sombraApertura = {
              put:  await capturarSombraCadena({ expiry: strikes.expiry, shortStrike: strikes.shortStrike,
                      longStrike: strikes.longStrike, tipo: 'P',
                      legs: { shortSym: putS, longSym: order.legs.putLongSym } }),
              call: await capturarSombraCadena({ expiry: strikes.expiry, shortStrike: strikes.callShortStrike,
                      longStrike: strikes.callLongStrike, tipo: 'C',
                      legs: { shortSym: callS, longSym: order.legs.callLongSym } }),
            };
            const dr = [sombraApertura.put?.difRetraso, sombraApertura.call?.difRetraso].filter(v => v != null);
            if (dr.length) console.log(`[SOMBRA-IC ${dte}] retraso put/call: ${dr.join(' / ')}`);
          }
        } catch (e) { console.warn('[SOMBRA-IC] no se pudo capturar la apertura:', e.message); }

        // Libro paper (2026-08-16) — ver marcarPaper. En el condor son las 4
        // patas en una sola llamada: el credito es la suma de los dos verticales
        // y cada uno se marca cruzando su propio spread. Si es un condor de 2
        // patas (variante de debito), paresDePatas devuelve un solo par y la
        // cuenta es la misma.
        const paperEntry = await marcarPaper(order.legs, 'apertura');
        if (paperEntry.confiable) {
          console.log(`[PAPER-IC ${dte}] Apertura marcada en ${paperEntry.neto} (cruzando; al medio ` +
            `${paperEntry.netoAlMedio}, cruce ${paperEntry.costoCruce}) — cotizacion de ${paperEntry.edadSeg}s.`);
        } else {
          console.warn(`[PAPER-IC ${dte}] ⚠️ Apertura SIN marca confiable — ${paperEntry.motivo}. ` +
            `Este trade queda fuera del analisis de resultados.`);
        }

        await withExecutionsLock(() => {
          const executions = loadTradierExecutions();
          executions.unshift({
            id:            `tex-${Date.now()}`,
            signalId:      signal.id,
            timestamp:     signal.timestamp,
            strategy:      strategyName,
            strategyFamily: 'NEUTRAL',
            // Sello de version (2026-08-04, ver src/algo_version.js). Permite
            // atribuir cada trade a la configuracion bajo la que corrio, sin
            // depender de fechas: un mismo dia puede tener dos versiones. La
            // huella se calcula sola de los parametros que cambian el
            // comportamiento, asi que un ajuste hecho via POST /api/spx/config
            // sin anotarlo en el control de cambios igual queda separado.
            algoVersion:   sellarVersion(spxConfig, 'NEUTRAL'),
            isCredit:      !useDebit,
            expType:       dte,
            strikes:       signal.strikes,
            expiry:        strikes.expiry,
            contracts,
            orderId:       order.orderId,
            legs:          order.legs,
            status:        'submitted',
            entryFillPrice: null,
            creditReceived: null,
            // Libro paper (2026-08-16) — ver marcarPaper/cerrarLibroPaper.
            paperEntry,
            paperExit:     null,
            paperPnl:      null,
            tpPct:         icCfg.tpPct,
            // slMult null = SIN STOP. El 1DTE sale por TP o por hora tope
            // (decision del usuario 2026-08-09). Se congela en el registro para
            // que un cambio de config no altere una posicion ya abierta.
            slMult:        (dte === '1DTE' && icCfg.sinStop1DTE === true) ? null : icCfg.slMult,
            // Que decia cada condicion al entrar, aunque no bloqueara (modo
            // captura). Es lo que permite preguntarse despues si el gate servia.
            condiciones:   gate.condiciones ?? null,
            fuenteBarsPin,
            sombraApertura,
            debitTpPct:    (icCfg.debitCondor||{}).tpPct ?? 50,
            debitSlPct:    (icCfg.debitCondor||{}).slPct ?? 50,
            // Setup por PIN (2026-08-08). maxHoldMin se CONGELA en el registro,
            // no se lee de la config al cerrar: si mañana se cambia el parametro,
            // las posiciones ya abiertas tienen que salir con la regla con la que
            // entraron (mismo criterio que debitTpPct). pinEntrada queda para
            // poder medir despues si el PIN discriminaba de verdad.
            // maxHoldMin es del 0DTE por PIN: la contencion se midio sobre una
            // ventana de 90 min intradia. Un 1DTE se sostiene A PROPOSITO toda la
            // noche (decision del usuario 2026-08-09), asi que no le aplica — con
            // 90 min se habria cerrado solo en la apertura del dia siguiente.
            maxHoldMin:    dte === '1DTE' ? null : (icCfg.maxHoldMin ?? null),
            // Hora tope del 1DTE al dia siguiente: si a esa hora no llego al TP,
            // se cierra al precio que haya.
            cierre1DTE_ET: dte === '1DTE' ? (icCfg.cierre1DTE_ET ?? '10:30') : null,
            cierreForzadoET: icCfg.cierreForzadoET ?? '15:30',
            pinEntrada:    gate.pinState ?? null,
            filledAt:      null,
            closedAt:      null,
            closeReason:   null,
            pnl:           null,
            pnlSource:     null,
          });
          saveTradierExecutions(executions);
        });
      } catch(e) {
        // ORDEN RECHAZADA POR EL BROKER — se registra en el strategy log, no solo
        // en consola (2026-08-10).
        //
        // Antes el error vivia unicamente en signal.tradierOrder.error y en los
        // logs de Railway. El 10-ago eso escondio la PRIMERA señal de 1DTE que
        // genero el sistema: gate pasado, strikes elegidos, credito calculado, y
        // la orden rebotada por un "price must be greater than 0". La señal quedo
        // PENDING y en el strategy log no habia absolutamente nada — el mismo
        // sitio donde se mira todo lo demas mostraba un dia sin novedades.
        //
        // Una señal que se genera y no se ejecuta es el evento MAS importante de
        // registrar: significa que la estrategia acerto el setup y perdio el
        // trade por plomeria.
        signal.tradierOrder = { error: e.message };
        console.error('[Tradier-IC] ❌ Error enviando orden:', e.message);
        await anotarFalloDeOrden({ familia: 'NEUTRAL', error: e, ctx, strikes: signal.strikes });
      }
    } else if (IS_PRODUCTION && !useDebit) {
      // Ejecución pausada: se mide en la sombra qué habría pasado con el piso
      // de precio. Solo para el condor de CREDITO — el de débito compra las
      // alas y el veredicto usa la convención de crédito.
      signal.sombraLimite = await sombraDeLimiteCondorSinEjecutar({
        strikes:    strikes,
        premium:    strikes.premium,
        tradingCfg: spxConfig?.trading,
        dte,
        etTime:     ctx.etTime,
      });
    }

    signals.unshift(signal);
    saveSPXSignals(signals.slice(0, 50));
    const successReason = useDebit
      ? `Señal generada (Long Put Condor, débito): ${signal.strikes?.outerLowStrike}/${signal.strikes?.innerLowStrike}/${signal.strikes?.innerHighStrike}/${signal.strikes?.outerHighStrike}`
      : `Señal generada: put ${signal.strikes?.shortStrike}/${signal.strikes?.longStrike} — call ${signal.strikes?.callShortStrike}/${signal.strikes?.callLongStrike}`;
    console.log(`[SPX-IC ${dte}] ✅ ${successReason}`);
    logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx.etTime, stage: 'SIGNAL_BUILT', passed: true, reason: successReason, snapshot: buildStrategySnapshot(ctx, { highImpactEventsTomorrow: dte === '1DTE' ? highImpactEventsTomorrow : undefined }) });
  } catch(e) {
    console.error('[SPX-IC] Error:', e.message);
    if (dte) {
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime: ctx?.etTime, stage: 'ERROR', passed: false, reason: `Excepción no manejada: ${e.message}`, snapshot: ctx ? buildStrategySnapshot(ctx) : null });
    }
  }
}
cicloDeTrading(checkIronCondor, 5 * 60 * 1000);

// ── MEDIODIA — Iron Butterfly de las 12:30 en el MVS (2026-09-28) ──────────────
//
// Regla en src/mediodia.js. Aca la plomeria: a las 12:30-12:45 ET, una vez al dia,
// promedia el MVS de Sigma de 12:00-12:30, arma la mariposa de alas 15 en ese
// strike y la manda al SANDBOX de Tradier ("solo demo por ahora").
//
// SE REGISTRA COMO strategy 'IRON_CONDOR' con las dos cortas en el mismo strike, a
// proposito: asi la maneja checkIronCondorTPSL sin una linea nueva —TP sobre la
// marca de la cadena real (baseDePrecio), sin stop porque slMult va en null, y
// cierre forzado a las 15:30 por cierreForzadoET—, se cierra por el camino que si
// llena (cerrarCondorComoDosVerticales) y la bitacora la cuenta igual. Lo que la
// separa del IC es strategyFamily 'MEDIODIA', que ademas la saca del cruce de
// posiciones (hasLocalOpenSPXWPosition / todoLoAbiertoConvive): no bloquea a nadie
// y no la bloquea nadie, porque aca no se mira ninguna posicion abierta.
//
// Sin filtros de mercado: ni GEX, ni VIX, ni calendario economico. La unica
// condicion es tener el MVS (minimo REGLA.minLecturas lecturas en la media hora).
let mediodiaEnCurso = false;
async function checkMediodia() {
  if (!isMarketHours() || mediodiaEnCurso) return;
  const R = mediodia.REGLA;
  const ahora = new Date();
  const minET = calendario.minutosET(ahora);
  if (!mediodia.enVentana(minET, R)) return;
  if (esMedioDiaNYSE()) return;   // cierre a la 1pm: la entrada de las 12:30 no tiene tarde que aguantar
  const cfg = (loadSPXConfig().trading || {}).mediodia || {};
  if (cfg.tradierAutoExecute === false || !IS_PRODUCTION) return;

  const fecha = calendario.fechaET(ahora);
  // Una por dia. Una orden que el sandbox no lleno y se cancelo no gasta el dia:
  // dentro de la ventana se vuelve a intentar en el ciclo siguiente.
  const yaHoy = loadTradierExecutions().some(e => e.strategyFamily === 'MEDIODIA' &&
    e.fechaET === fecha && !['canceled', 'rejected', 'expired'].includes(e.status));
  if (yaHoy) return;

  mediodiaEnCurso = true;
  const etTime = `${Math.floor(minET / 60)}:${String(minET % 60).padStart(2, '0')}`;
  const ctx = { etTime };
  try {
    const c = mediodia.centroPorMvs(loadSigmaLevelsHistory(), fecha, R);
    if (c.centro == null) {
      console.log(`[MEDIODIA] ❌ Sin centro: ${c.motivo}`);
      logStrategyEvent({ strategyFamily: 'MEDIODIA', etTime, stage: 'MEDIODIA_SIN_MVS', passed: false, reason: c.motivo });
      return;
    }
    const strikes = mediodia.strikesMariposa(c.centro, fecha, R);
    const sym = (t, k) => tradier.buildOccSymbol('SPXW', fecha, t, k);
    const legs = { putShortSym: sym('P', c.centro), putLongSym: sym('P', strikes.longStrike),
                   callShortSym: sym('C', c.centro), callLongSym: sym('C', strikes.callLongStrike) };

    // Credito al medio de la CADENA REAL (TastyTrade), no del sandbox, que va ~15 min atrasado.
    const cot = await cotizarPatasFresco(Object.values(legs), 'MEDIODIA');
    if (!cot) {
      logStrategyEvent({ strategyFamily: 'MEDIODIA', etTime, stage: 'SIN_COTIZACION', passed: false,
        reason: `Sin cotizacion en vivo de las 4 patas de la mariposa ${c.centro} — se reintenta en el ciclo siguiente.` });
      return;
    }
    const mk = (s) => Number(cot.q[s]?.mark);
    const credito = +(mk(legs.putShortSym) + mk(legs.callShortSym) - mk(legs.putLongSym) - mk(legs.callLongSym)).toFixed(2);
    if (!(credito > 0)) {
      logStrategyEvent({ strategyFamily: 'MEDIODIA', etTime, stage: 'CREDITO_INVALIDO', passed: false,
        reason: `Credito al medio ${credito} para la mariposa ${c.centro} — no se abre.` });
      return;
    }
    strikes.premium = credito;
    const spot = await precioSPXFresco({ rapido: true }).catch(() => null);
    ctx.spxPrice = spot?.price ?? null;
    const detalle = { centro: c.centro, mvsPromedio: c.promedio, mvsLecturas: c.n, mvsMin: c.min, mvsMax: c.max,
                      spot: ctx.spxPrice, distanciaAlCentro: ctx.spxPrice ? +(ctx.spxPrice - c.centro).toFixed(2) : null,
                      creditoMid: credito, regla: R };

    let order;
    try {
      order = await tradier.placeIronCondorOrder({
        underlyingRoot: 'SPXW', expiry: fecha,
        putShortStrike: c.centro, putLongStrike: strikes.longStrike,
        callShortStrike: c.centro, callLongStrike: strikes.callLongStrike,
        quantity: 1,
        minCreditPrice: limiteDeAperturaVertical('IRON_CONDOR', credito, null, true),
      });
    } catch (e) {
      console.error('[MEDIODIA] ❌ Error enviando orden:', e.message);
      await anotarFalloDeOrden({ familia: 'MEDIODIA', error: e, ctx, strikes });
      return;
    }
    anotarOrdenAceptada({ familia: 'MEDIODIA', ctx });
    const paperEntry = await marcarPaper(order.legs, 'apertura');

    await withExecutionsLock(() => {
      const executions = loadTradierExecutions();
      executions.unshift({
        id:             `tex-${Date.now()}`,
        signalId:       null,
        timestamp:      new Date().toISOString(),
        fechaET:        fecha,
        strategy:       'IRON_CONDOR',          // ver el comentario de arriba: lo maneja el monitor del IC
        strategyFamily: 'MEDIODIA',
        direction:      'NEUTRAL',
        algoVersion:    { huella: `mediodia-${R.version}`, familia: 'MEDIODIA',
                          commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || null,
                          sellado: new Date().toISOString(), parametros: R },
        isCredit:       true,
        expType:        '0DTE',
        strikes,
        expiry:         fecha,
        contracts:      1,
        orderId:        order.orderId,
        legs:           order.legs,
        status:         'submitted',
        entryFillPrice: null,
        creditReceived: null,
        paperEntry,
        paperExit:      null,
        paperPnl:       null,
        tpPct:          R.tpPct,
        slMult:         null,                    // SIN STOP (decision del usuario, 28-sep)
        maxHoldMin:     null,
        cierre1DTE_ET:  null,
        cierreForzadoET: R.cierreForzadoET,
        mediodia:       detalle,
        filledAt:       null,
        closedAt:       null,
        closeReason:    null,
        pnl:            null,
        pnlSource:      null,
      });
      saveTradierExecutions(executions);
    });
    const reason = `Iron Butterfly ${strikes.longStrike}/${c.centro}/${strikes.callLongStrike} — MVS promedio ` +
      `${c.promedio} (${c.n} lecturas), spot ${ctx.spxPrice ?? '?'}, credito mid ${credito}. Orden ${order.orderId}.`;
    console.log(`[MEDIODIA] ✅ ${reason}`);
    logStrategyEvent({ strategyFamily: 'MEDIODIA', etTime, stage: 'SIGNAL_BUILT', passed: true, reason, snapshot: detalle });
  } catch (e) {
    console.error('[MEDIODIA] Error:', e.message);
    logStrategyEvent({ strategyFamily: 'MEDIODIA', etTime, stage: 'ERROR', passed: false, reason: `Excepción no manejada: ${e.message}` });
  } finally {
    mediodiaEnCurso = false;
  }
}
cicloDeTrading(checkMediodia, 60 * 1000);

// Verifica que TODAS las patas de una orden multileg se llenaron completas — no
// solo que el agregado tenga exec_quantity>0. Antes, un fill parcial/desbalanceado
// (ej. la pata corta se llena pero la larga de proteccion no) se trataba igual que
// un fill sano, dejando una posicion "desnuda" mucho mas riesgosa sin que el
// sistema lo notara.
// P&L no realizado de una ejecucion abierta, dado un mapa {symbol: mark} — mismas
// formulas que ya usan checkDirectionalTPSLImpl/checkIronCondorTPSLImpl, factorizadas
// aca para reusarlas tambien en la vista de solo-lectura del historial (ex.livePnl).
// Devuelve null si faltan cotizaciones o la estrategia no se reconoce — nunca inventa
// un numero.
// Tamaño de posicion por score (2026-07-09, a pedido del usuario, "mientras afinamos
// todo"). Reemplaza el sizing por % de capital en las estrategias que SI tienen un score
// 0-100 real (direccional, reversion) — Iron Condor y Condor de debito no tienen un score
// numerico equivalente (son gates booleanos, pasa/no pasa), asi que se quedan fijas
// en 1 contrato por ahora.
// Ajuste 2026-07-23 (a pedido del usuario, tras revisar un dia real con 2 trades de
// score perfecto que ganaron $240/$720 con solo 2 contratos): de binario (1/2) a 3
// escalones (1/2/4) para aprovechar mas las confluencias mas fuertes.
// Ajuste 2026-07-27 (a pedido explicito del usuario, tras el fix de fase_weinstein
// del mismo dia que hizo que los unicos scores ejecutables reales sean 80/85/90/100
// -- el viejo umbral de 95 para 4 contratos nunca se alcanzaba salvo en el 100
// exacto, ver charla de esta sesion): mapeo exacto confirmado con el usuario sobre
// los 4 valores reales -- 80 -> 1, 85 -> 2, 90 y 100 -> 4. <80 nunca llega aca
// (minScore ya lo descarta antes), se deja el fallback de 1 solo por seguridad.
function sizeContractsByScore(score) {
  if (score == null) return 1;
  if (score >= 90) return 4;
  if (score > 80) return 2;
  return 1;
}

// Sizing por riesgo en dólares — método de 5 pasos de Luis Sigma ("la
// configuración del trade se hace del riesgo hacia el tamaño, nunca al revés"),
// usado solo por Alejamiento de SMA (2026-07-14). riskPct: % del capital
// arriesgado en este trade. shortDelta: delta de la pata corta del spread,
// proxy del delta neto (la pata larga pesa poco, esta mas OTM). distancePts:
// puntos de SPX entre el precio actual y el nivel tecnico de invalidez.
// Redondea siempre hacia abajo ("division sagrada"); si ni 1 contrato cabe en
// el riesgo permitido, fuerza 1 de piso (decision explicita del usuario —
// nunca deja de operar solo por esto).
function sizeContractsByRisk(capital, riskPct, shortDelta, distancePts) {
  const riskDollars = capital * (riskPct / 100);
  const lossPerContract = (shortDelta || 0) * Math.abs(distancePts || 0) * 100;
  if (!lossPerContract || lossPerContract <= 0) return 1;
  return Math.max(1, Math.floor(riskDollars / lossPerContract));
}

// ── Liberar las patas antes de cerrar (2026-08-04, fix real) ────────────────
//
// El sandbox de Tradier deja ordenes "fantasma": la orden padre se queda en
// 'open' aunque sus dos patas figuren 'filled' y la posicion nunca se liquide.
// Mientras esa orden vive, el broker considera esas patas comprometidas y
// RECHAZA cualquier intento nuevo de cerrar.
//
// Caso real del 2026-08-04: la orden 36476032 dejo un Bull Call Spread GANADOR
// sin salida durante 15 min — el monitor detecto el TP, mando el cierre, y las
// 4 ordenes siguientes salieron rechazadas una tras otra (36476195, 36476366,
// 36476496, 36476746). Hubo que cancelar la fantasma a mano para desbloquearlo.
// Ese mismo dia habia pasado tambien con la reversion de las 11:14 (36466020 y
// 36466381 rechazadas), y ya se habia visto el 2026-07-22: es un patron del
// sandbox, no un accidente aislado.
//
// cleanupStalePendingOrders tambien lo destraba, pero tarda hasta 20 min (espera
// 10 y corre cada 10) — una eternidad para 0DTE, y peor si lo que quedo trabado
// es un STOP en vez de un objetivo.
//
// 'partially_filled' queda fuera a proposito (cancelar ahi dejaria una pata al
// descubierto), igual que en cleanupStalePendingOrders. La orden de ENTRADA
// tampoco se toca.
async function cancelarOrdenesVivasDeLasPatas(ex) {
  const simbolos = new Set(Object.values(ex.legs || {}).filter(Boolean));
  if (!simbolos.size) return 0;
  let canceladas = 0;
  try {
    for (const o of await tradier.getOrders()) {
      if (!['open', 'pending'].includes((o.status || '').toLowerCase())) continue;
      if (String(o.id) === String(ex.orderId)) continue;
      const legs = Array.isArray(o.leg) ? o.leg : (o.leg ? [o.leg] : []);
      const toca = simbolos.has(o.option_symbol) || legs.some(l => simbolos.has(l.option_symbol));
      if (!toca) continue;
      try {
        await tradier.cancelOrder(o.id);
        canceladas++;
        console.log(`[CIERRE] 🧹 Orden ${o.id} (${o.status}) cancelada — bloqueaba las patas de ${ex.id}.`);
      } catch (e) {
        console.error(`[CIERRE] No se pudo cancelar ${o.id}:`, e.message);
      }
    }
  } catch (e) { console.error('[CIERRE] Error listando órdenes:', e.message); }
  return canceladas;
}

// ── Piso/techo de precio para ABRIR verticales (2026-08-13) ────────────────
//
// Devuelve el precio neto limite que se le pasa a placeSpreadOrder, calculado
// como un % de tolerancia sobre el premium que estimo la señal:
//   credito -> minimo aceptable = premium * (1 - tol)
//   debito  -> maximo aceptable = premium * (1 + tol)
//
// Motivo (medido sobre 167 ejecuciones de jul-ago 2026): las verticales iban
// SIEMPRE a mercado y el lado de credito cobraba en promedio un 34% menos que
// lo estimado — BULL_PUT_SPREAD 47.8%, BEAR_CALL_SPREAD 24.5%, con casos de
// esperar 1.95 y cobrar 0.50. Con la tolerancia por defecto (25%) esa entrada
// habria rechazado todo por debajo de 1.46.
//
// Devuelve null si no hay premium utilizable o la tolerancia esta fuera de
// rango: ahi placeSpreadOrder cae a 'market' igual que siempre, que es el
// comportamiento viejo. Preferir no poner limite antes que poner uno absurdo.
// esCreditoForzado: para estructuras que no son una de las 4 verticales (el
// Iron Condor siempre cobra credito), donde el nombre no alcanza para decidir
// el sentido del limite.
function limiteDeAperturaVertical(strategy, premium, tradingCfg, esCreditoForzado) {
  const prem = Math.abs(Number(premium));
  if (!Number.isFinite(prem) || prem <= 0) return null;
  let cfgT = tradingCfg;
  if (!cfgT) { try { cfgT = loadSPXConfig()?.trading; } catch (e) { cfgT = null; } }
  const tolCruda = Number(cfgT?.toleranciaDeslizamientoPct ?? 25);
  if (!Number.isFinite(tolCruda) || tolCruda < 0) return null;
  const esCredito = esCreditoForzado != null
    ? !!esCreditoForzado
    : (strategy === 'BULL_PUT_SPREAD' || strategy === 'BEAR_CALL_SPREAD');

  // 100 DEJABA LA ORDEN A MERCADO SIN DECIRLO (2026-08-20).
  //
  // El guard era `tol >= 100 -> return null`, y null significa orden A MERCADO.
  // El motivo de excluir el 100 es real, pero vale solo del lado credito: ahi el
  // limite es prem*(1-tol/100), asi que con tol=100 el piso cae a 0 y deja de
  // proteger. En debito es al reves — prem*(1+tol/100) con tol=100 es el doble
  // de la prima: amplio, pero un limite de verdad.
  //
  // El problema es a donde caia. La config esta en 100 desde el 17-ago; quien la
  // puso quiso decir "acepta cualquier deslizamiento" y obtuvo "manda a
  // mercado", que es otra cosa y mas arriesgada, porque sin limite no hay piso
  // ninguno. UN VALOR FUERA DE RANGO DEBE CAER AL DEFAULT, NUNCA A DESACTIVAR LA
  // PROTECCION.
  //
  // Se probo primero capando el credito al 95% y se descarto: sobre una prima de
  // 1.35 dejaba el limite en 0.07, o sea vender el spread por nada. Peor que el
  // bug. El credito fuera de rango vuelve al 25 documentado; el debito respeta
  // lo configurado, que ahi si es sano.
  const TOL_DEFAULT = 25;

  // ── EL SANDBOX NECESITA OTRA TOLERANCIA, Y NO POR CAPRICHO (2026-08-25) ────
  //
  // `prem` sale de la cadena REAL de TastyTrade (/api/option-chain/SPX), como
  // manda la directriz del usuario. Pero la orden se ejecuta contra el libro de
  // sandbox.tradier.com, que en el SPX cotiza con ~15 min de atraso — medido el
  // 25-ago sobre las 34 muestras de sombra_cadenas: edadCotizacionSeg entre 901
  // y 911 segundos, sin una sola excepcion.
  //
  // Cuando ese libro viejo muestra menos credito que el limite, la orden NO PUEDE
  // llenarse y muere a los 5 min. Medido: la Reversion lleno 2 de 4 desde el
  // 24-ago; las tres familias juntas, 5 de 8. Caso concreto de hoy — prima real
  // 4.55 -> limite 3.41, contra un libro que mostraba 2.50.
  //
  // POR QUE AFLOJARLO NO CUESTA NADA *EN EL SANDBOX*: el fill de Tradier no entra
  // en ninguna decision ni en ninguna medicion. El dinero sale de resultadoOficial
  // (src/pnl_oficial.js, "EL DINERO SALE DE LA CADENA REAL DE TASTYTRADE, nunca de
  // los fills de Tradier") y el circuito de drawdown de src/frenos.js usa esa
  // misma puerta desde el 22-ago. El limite que se le manda al sandbox es un
  // gatillo para que la orden entre, no un precio que alguien vaya a cobrar.
  //
  // POR QUE VA CONDICIONADO AL BROKER Y NO A LA CONFIG: esta misma funcion correria
  // contra la cuenta REAL el dia que el SPX se mueva a Tastytrade, y ahi el 25% SI
  // protege dolares de verdad. Dejarlo en un parametro obliga a acordarse de
  // revertirlo, y eso es justo lo que no funciona. Atado al endpoint, la proteccion
  // vuelve sola en cuanto el broker deja de ser el de pruebas.
  //
  // LO QUE NO ARREGLA: las cotizaciones basura. Hoy a las 9:52 Tradier daba -1.53
  // por el mismo spread que Tasty cotizaba en 3.80. Contra eso no hay tolerancia
  // que alcance y esas ordenes van a seguir muriendo.
  const esSandbox = /sandbox\./i.test(String(tradier?.baseUrl || ''));
  const TOL_SANDBOX_CREDITO = 60;

  let tol;
  if (!esCredito)                 tol = tolCruda;                                  // debito: prem*(1+tol) ya es amplio
  else if (esSandbox)             tol = Math.max(tolCruda >= 100 ? 0 : tolCruda, TOL_SANDBOX_CREDITO);
  else                            tol = tolCruda >= 100 ? TOL_DEFAULT : tolCruda;  // cuenta real: se protege

  const limite = esCredito ? prem * (1 - tol / 100) : prem * (1 + tol / 100);
  return +limite.toFixed(2);
}

// ── Verificar el cierre anterior (2026-08-13, bug real) ─────────────────────
//
// Tradier NO rechaza la orden de cierre al enviarla: acepta el POST, devuelve
// un id, y recien 1-2 minutos despues la marca 'rejected'. Los monitores
// mandaban y se olvidaban, asi que el rechazo era invisible — el registro
// guardaba closeOrderId + closeOrderSentAt y se quedaba esperando una
// reconciliacion pasiva que nunca iba a llegar, porque la posicion seguia
// abierta. El cooldown tampoco ayudaba: frena para no pisar una orden VIVA,
// pero reintentaba igual cada 2-3 min sin contar los fallos ni avisar.
//
// Caso real del 2026-08-13: el iron condor 1DTE tex-1786564157055 (7690/7685 -
// 7805/7810, credito 0.65) acumulo SEIS cierres fallidos — 36946515 y 36946923
// 'canceled', y 36947874, 36952103, 36952621 y 36953136 'rejected' con "Buy
// order is for more shares than your current short position" — y quedo abierto
// hasta expirar sin que nadie se enterara. Ese dia SPX toco 7816.70, por encima
// de las DOS patas de call (perdida maxima), y cerro en 7798.99: 6 puntos por
// debajo de la corta. Termino ganando los $65 por casualidad, no por diseño.
//
// Devuelve true si detecto que el cierre anterior fallo (y lo libero para
// reintentar). Ante un error consultando al broker NO concluye nada: deja el
// registro como estaba, porque marcar un fallo inexistente seria peor.
// Margen antes de dar por atascada una orden de cierre A MERCADO que no ejecuto
// ni una unidad (2026-08-17). Generoso a proposito: un market que no llena en dos
// minutos esta roto, pero no queremos declarar fallo por una demora normal.
const CIERRE_ATASCADO_MS = 120 * 1000;
// La deteccion de atasco se limita por ahora a los condors: son los unicos donde
// se observo (0 de 4 cerrados solos). Los cierres de 2 patas llevan 164 de 164 y
// no se tocan hasta tener con que justificarlo. Extenderlo es un cambio aparte.
const FAMILIAS_CON_DETECCION_DE_ATASCO = ['IRON_CONDOR', 'DEBIT_PUT_CONDOR'];

async function verificarCierreAnterior(ex, etiqueta) {
  // El condor manda DOS ordenes (una por vertical) desde el 2026-08-17: hay que
  // vigilar las dos, no solo la primera.
  const ids = (Array.isArray(ex.closeOrderIds) && ex.closeOrderIds.length)
    ? ex.closeOrderIds
    : (ex.closeOrderId ? [ex.closeOrderId] : []);
  if (!ids.length || ex.closedAt) return false;

  const vigilarAtasco = FAMILIAS_CON_DETECCION_DE_ATASCO.includes(ex.strategy);
  const enviadoHaceMs = ex.closeOrderSentAt
    ? Date.now() - new Date(ex.closeOrderSentAt).getTime()
    : 0;

  let consultadas = 0, fallo = false, motivo = null;
  for (const id of ids) {
    let o;
    try {
      o = await tradier.getOrder(id);
    } catch (e) {
      // Sin respuesta del broker NO se concluye nada: marcar un fallo inexistente
      // seria peor que no mirar.
      console.error(`[${etiqueta}] No se pudo consultar el cierre ${id}:`, e.message);
      continue;
    }
    consultadas++;
    const estado    = String(o?.status || '').toLowerCase();
    const ejecutado = Number(o?.exec_quantity || 0);

    if (['rejected', 'error', 'expired', 'canceled'].includes(estado)) {
      fallo  = true;
      motivo = String(o?.reason_description || estado).trim();
      continue;
    }
    // ── Orden ATASCADA (2026-08-17) ──────────────────────────────────────────
    // Tradier acepta el multileg, devuelve un id y lo deja en 'pending' con
    // exec_quantity 0 indefinidamente: ni se llena ni se deja cancelar. Como
    // 'pending' no estaba en la lista de estados de fallo, el sistema la daba por
    // viva y volvia a mandar otra pasado el cooldown. El 2026-08-14 se apilaron
    // OCHO asi, sin un solo aviso, y la posicion la termino cerrando el usuario.
    if (vigilarAtasco && ['pending', 'open'].includes(estado)
        && ejecutado === 0 && enviadoHaceMs > CIERRE_ATASCADO_MS) {
      fallo  = true;
      motivo = `la orden ${id} sigue '${estado}' sin ejecutar tras ${Math.round(enviadoHaceMs / 1000)}s`;
    }
  }

  // Si no se pudo consultar ninguna, o ninguna dio senal de fallo, no se toca nada.
  if (!consultadas || !fallo) return false;

  ex.closeFailCount  = (ex.closeFailCount || 0) + 1;
  ex.closeFailedAt   = new Date().toISOString();
  ex.closeFailReason = motivo || 'cierre fallido';
  // Se liberan las marcas para que el proximo ciclo pueda reintentar de
  // inmediato: el cooldown existe para no pisar una orden viva, y esta ya no
  // lo esta. closeOrderIds tambien, o el ciclo siguiente seguiria vigilando
  // ordenes que ya se dieron por perdidas.
  ex.closeOrderId     = null;
  ex.closeOrderIds    = null;
  ex.closeOrderSentAt = null;
  console.error(`[${etiqueta}] ❌ El cierre de ${ex.id} falló (intento ${ex.closeFailCount}): ${ex.closeFailReason}`);
  return true;
}

// Freno de reintentos, mismo criterio que la gestion de La Rueda: tres rechazos
// seguidos no se arreglan reintentando, necesitan que alguien mire. A diferencia
// del roll de La Rueda —donde abandonar es seguro porque la posicion vieja queda
// intacta y cubierta— aca abandonar deja una posicion ABIERTA sin salida, asi
// que el aviso va con prioridad urgente y dice explicitamente que hay que cerrar
// a mano.
const MAX_CLOSE_FAILS = 3;
// ── Sello de la etiqueta de cierre (2026-08-17) ──────────────────────────────
//
// POR QUE EXISTE. El cierre manual de la bitacora escribe closeReason =
// 'MANUAL_FORZADO' pero a proposito NO marca status='closed' (deja que la
// reconciliacion pasiva traiga el P&L real). O sea que el registro sigue en la
// lista de "abiertas" del monitor, que 90s despues evalua TP/SL contra
// cotizaciones y PISA la etiqueta. Resultado: los cierres del usuario quedan
// archivados como aciertos del sistema.
//
// Caso real que lo destapo: los dos Iron Condor 1DTE del 13 y 14 de agosto
// quedaron con closeReason='TP' y, a la vez, la nota "Cierre manual forzado desde
// la bitacora" -- que solo escribe el endpoint manual. El historial decia 2 TP
// cuando en realidad los cerro el usuario a mano. Es justo el dato que el modo
// captura del 1DTE necesita medir, asi que la estrategia era inevaluable.
//
// Sella ademas CUANDO y QUIEN. Antes solo quedaba el valor final, asi que era
// imposible reconstruir si disparo primero el monitor o el usuario.
//
// Devuelve false si NO se sello (habia una etiqueta manual que se respeta), para
// que el llamador sepa que no debe dar el cierre por suyo.
// ── Apertura ATASCADA (2026-08-18) ───────────────────────────────────────────
//
// Simetrico a la deteccion de CIERRE atascado que ya vive en
// verificarCierreAnterior, que hasta hoy cubria solo la mitad del problema: a las
// ordenes de APERTURA que Tradier acepta, deja en 'pending' con exec_quantity 0 y
// nunca llena, no las miraba nadie. La ejecucion se quedaba en 'submitted' para
// siempre y hasLocalOpenSPXWPosition() —que cuenta 'submitted' como posicion
// abierta— bloqueaba al direccional y al Iron Condor sin decir una palabra.
//
// Caso real que lo motivo: la orden 37165979 del 2026-08-18 (BEAR_PUT_SPREAD
// 7700/7690 0DTE) quedo 'pending' CINCO HORAS con las dos patas en
// exec_quantity 0 y avg_fill_price 0. Resultado: ni una entrada nueva en toda la
// tarde, status.json en verde y cero alertas. Se destrabo a mano.
//
// SE CANCELA PRIMERO EN EL BROKER. Marcar 'canceled' solo en el libro seria
// peligroso al reves: si la orden llenara despues, quedaria una posicion real que
// el sistema ya no vigila. Si el cancel falla se marca igual —el bloqueo es un
// daño cierto y el fill es hipotetico— pero el aviso sube a urgente y lo dice.
//
// Queda en 'canceled', NO en 'closed': nunca hubo posicion, y un closed con pnl 0
// ensuciaria las metricas con un trade que no existio.
// 5 MIN -> 90 SEG (2026-08-20). El umbral se eligio pensando en el caso de las
// CINCO HORAS de arriba, donde cualquier valor servia. Pero el daño real no es
// que la orden muerta se quede: es que mientras respira BLOQUEA a las que vienen
// detras, porque hasLocalOpenSPXWPosition() la cuenta como posicion abierta.
//
// Medido el 20-ago en la direccional: 09:46 señal -> orden que no llena; 09:47
// señal nueva RECHAZADA por "Ya hay un trade abierto"; ~5 min hasta cancelarla;
// 09:53 el ciclo entero otra vez; 10:05 la tercera. Tres señales validas, cero
// trades. Cada orden muerta se comio unos cinco minutos de ventana.
//
// 90 segundos porque el discriminante es exec_quantity === 0: un multileg 0DTE
// que no ejecuto NI UN contrato en minuto y medio no se esta llenando despacio,
// no se esta llenando. Y el costo de equivocarse es barato y simetrico — si la
// orden iba a llenar, se cancela y la proxima evaluacion vuelve a mandarla, con
// precio mas fresco. El costo de esperar de mas ya lo conocemos: son las señales
// que no se mandan.
const APERTURA_ATASCADA_MS = 90 * 1000;

async function verificarAperturaAtascada(ex, order, etiqueta) {
  if (ex.status !== 'submitted') return false;
  const estado    = String(order?.status || '').toLowerCase();
  const ejecutado = Number(order?.exec_quantity || 0);
  const enviado   = order?.create_date || ex.timestamp;
  const haceMs    = enviado ? Date.now() - new Date(enviado).getTime() : 0;

  let motivo = null;
  if (['rejected', 'error', 'expired', 'canceled'].includes(estado)) {
    motivo = `Tradier la dejo en '${estado}'` + (order?.reason_description ? `: ${order.reason_description}` : '');
  } else if (['pending', 'open'].includes(estado) && ejecutado === 0 && haceMs > APERTURA_ATASCADA_MS) {
    motivo = `sigue '${estado}' sin ejecutar tras ${Math.round(haceMs / 60000)} min`;
  }
  if (!motivo) return false;

  let canceladaEnBroker = false, errorCancel = null;
  if (['pending', 'open'].includes(estado)) {
    try { await tradier.cancelOrder(ex.orderId); canceladaEnBroker = true; }
    catch (e) { errorCancel = e.message; }
  } else {
    canceladaEnBroker = true;   // ya venia muerta del broker
  }

  ex.status   = 'canceled';
  ex.pnl      = 0;
  ex.closedAt = new Date().toISOString();
  sellarCierre(ex, 'ORDEN_ATASCADA_SIN_LLENAR', etiqueta);
  ex.notes = (ex.notes ? ex.notes + ' | ' : '') +
    `Apertura descartada: la orden ${ex.orderId} ${motivo}. Nunca se lleno, no hubo posicion. ` +
    (canceladaEnBroker ? 'Cancelada en el broker.' : `NO SE PUDO CANCELAR EN EL BROKER (${errorCancel}) — vigilar por si llena.`);

  console.error(`[${etiqueta}] 🧹 Apertura atascada ${ex.id} (orden ${ex.orderId}): ${motivo} — se libera el gate.`);

  // La gravedad de NO poder cancelar depende de la cuenta (2026-08-19). En el
  // sandbox el cancel falla SIEMPRE —las 21 zombis acumuladas devuelven HTTP 400
  // "order not available to be canceled"— y ademas es inofensivo: esas ordenes
  // tampoco llenan nunca, que es justo la patologia. Mandar 'urgent' por algo
  // que va a pasar en cada atasco entrena a ignorar la alerta, y entonces deja
  // de servir el dia que importe. En cuenta REAL una orden viva que no se pudo
  // cancelar si es urgente: puede llenar y dejar una posicion sin vigilancia.
  const esSandbox = /sandbox/i.test(process.env.TRADIER_BASE_URL || '');
  const grave = !canceladaEnBroker && !esSandbox;
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: {
        'Title':        grave
          ? `🚨 ${ex.strategy || 'Trade'}: apertura atascada SIN cancelar`
          : `🧹 ${ex.strategy || 'Trade'}: apertura atascada descartada`,
        'Priority':     grave ? 'urgent' : 'default',
        'Tags':         grave ? 'rotating_light' : 'broom',
        'Content-Type': 'text/plain',
      },
      body: `${ex.id} (${ex.strategy || '?'}): la orden ${ex.orderId} ${motivo}. Se marco canceled para dejar de bloquear entradas nuevas. ` +
            (canceladaEnBroker
              ? 'Cancelada en Tradier — no hubo posicion.'
              : esSandbox
                ? `No se pudo cancelar (${errorCancel}) — normal en el sandbox, esas ordenes tampoco llenan.`
                : `NO se pudo cancelar en Tradier (${errorCancel}). Si llena, queda una posicion que el sistema NO esta vigilando: revisar a mano.`),
    });
  } catch (e) {
    console.error(`[${etiqueta}] No se pudo enviar el aviso de apertura atascada:`, e.message);
  }
  return true;
}

function sellarCierre(ex, motivo, quien) {
  if (ex.closeReason === 'MANUAL_FORZADO' && quien !== 'manual') {
    console.log(`[${quien}] ${ex.id}: ya venia cerrado a mano — no se pisa la etiqueta con '${motivo}'.`);
    return false;
  }
  ex.closeReason   = motivo;
  ex.closeReasonAt = new Date().toISOString();
  ex.closeReasonBy = quien;
  return true;
}

async function frenoDeCierre(ex, etiqueta) {
  if ((ex.closeFailCount || 0) < MAX_CLOSE_FAILS) return false;
  if (!ex.closeFailNotified) {
    ex.closeFailNotified = true;
    console.error(`[${etiqueta}] 🚨 ${ex.id}: ${ex.closeFailCount} cierres rechazados seguidos — se deja de reintentar.`);
    try {
      await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
        method: 'POST',
        headers: {
          'Title':        `🚨 ${ex.strategy || 'Trade'}: cierre rechazado ${ex.closeFailCount} veces`,
          'Priority':     'urgent',
          'Tags':         'rotating_light',
          'Content-Type': 'text/plain',
        },
        body: `${ex.id} (${ex.strategy || '?'} ${ex.expiry || ''}): la orden de cierre se rechazó ${ex.closeFailCount} veces seguidas. Último motivo: ${ex.closeFailReason || 'sin detalle'}. LA POSICIÓN SIGUE ABIERTA — requiere cierre manual.`,
      });
    } catch (e) {
      console.error(`[${etiqueta}] No se pudo enviar el aviso de cierre fallido:`, e.message);
    }
  }
  return true;
}

// Coloca la orden de cierre que corresponda segun la estrategia. Compartido por
// los 3 monitores de TP/SL y por el cierre manual del dashboard, para que no
// existan dos formas distintas de cerrar lo mismo.
// NO marca status='closed' ni graba pnl: eso lo hace la reconciliacion pasiva
// (checkTradierExecutions) con los fills reales — ver la nota del 2026-07-10
// sobre grabar el P&L con la cotizacion de antes de cerrar.
async function colocarOrdenDeCierre(ex, { worstNetPrice } = {}) {
  const q = ex.contracts;
  if (ex.strategy === 'IRON_CONDOR') {
    // 2026-08-17: NO usar closeIronCondorOrder (4 patas) — nunca se llenó.
    // Esta función hoy no tiene llamadores, pero si alguien la vuelve a cablear
    // tiene que salir por el camino que funciona, no reintroducir el problema.
    return cerrarCondorComoDosVerticales(ex);
  }
  if (ex.strategy === 'DEBIT_PUT_CONDOR') {
    return tradier.closeDebitCondorOrder({
      underlyingRoot: 'SPXW', expiry: ex.expiry,
      outerHighStrike: ex.strikes.outerHighStrike, innerHighStrike: ex.strikes.innerHighStrike,
      innerLowStrike:  ex.strikes.innerLowStrike,  outerLowStrike:  ex.strikes.outerLowStrike,
      quantity: q,
    });
  }
  return tradier.closeSpreadOrder({
    strategy: ex.strategy, underlyingRoot: 'SPXW', expiry: ex.strikes.expiry,
    shortStrike: ex.strikes.shortStrike, longStrike: ex.strikes.longStrike,
    quantity: q, worstNetPrice,
  });
}

// ── Cerrar el Iron Condor como DOS verticales (2026-08-17) ──────────────────
//
// Por que: el cierre multileg de 4 patas NUNCA se lleno. Medido sobre las 169
// ejecuciones del sistema, partidas por numero de patas del cierre:
//
//   REVERSION (2 patas)  73 de 74 cerradas, CERO intervenciones manuales
//   TENDENCIA (2 patas)  91 de 91 cerradas, 81 de ellas limpias
//   NEUTRAL   (4 patas)   3 de  4 cerradas, al menos 2 de las 3 a mano
//
// O sea 164 cierres de 2 patas que funcionan contra 0 de 4 condors que se hayan
// cerrado solos. No es el sandbox en general —llena multileg de 2 patas sin
// fallar—, es la orden de 4 patas: Tradier la acepta, devuelve un id, y la deja
// en 'pending' con exec_quantity 0 para siempre. Ni se llena ni se deja cancelar
// (DELETE devuelve 400 "order not available to be canceled"), que es por lo que
// cleanupStalePendingOrders lleva dias sin poder barrerlas.
//
// Caso testigo, 2026-08-14: el sistema disparo el TP a las 09:46 ET y mando OCHO
// ordenes de cierre entre las 09:46 y las 10:05, todas 'pending', ninguna llena.
// La posicion se cerro recien cuando el usuario apreto el boton de la bitacora.
//
// Que se cambia: en vez de una orden de 4 patas se mandan las dos verticales por
// separado, con la MISMA llamada (closeSpreadOrder) que usan Reversion y
// Direccional. Se cambia una operacion que fallo el 100% de las veces por otra
// con 164 de 164.
//
// Contrapartida asumida: entre la primera y la segunda orden hay una ventana de
// milisegundos con medio condor cerrado. Es un riesgo real pero acotado, y a
// cambio de que el cierre efectivamente ocurra. Si la primera llena y la segunda
// falla, queda registrado en `partes` y el ciclo siguiente reintenta solo lo que
// falta (cerrarPosicionPorSimbolos arma desde las posiciones REALES, asi que no
// vuelve a pedir el cierre de la pata que ya no esta).
async function cerrarCondorComoDosVerticales(ex) {
  const q = ex.contracts;
  const partes = [];

  // Antes de pedir nada: que patas siguen ABIERTAS de verdad en Tradier. En un
  // reintento puede pasar que un lado ya se haya cerrado y el otro no; volver a
  // pedir el cierre del que ya no esta produce el rechazo "Buy order is for more
  // shares than your current short position" (caso real del 2026-08-13, que dejo
  // un condor abierto hasta el vencimiento). Si no se pueden leer las posiciones
  // se intentan los dos lados, que es el comportamiento sin esta comprobacion.
  let abiertas = null;
  try {
    abiertas = new Set((await tradier.getPositions())
      .filter(p => Number(p.quantity) !== 0)
      .map(p => p.symbol));
  } catch (e) {
    console.warn(`[IC-CIERRE-2V] No se pudieron leer las posiciones (${e.message}) — se intentan los dos lados.`);
  }
  const sigueAbierta = sym => abiertas == null || abiertas.has(sym);

  // Lado PUT: corta 7720 / larga 7715 -> 'BULL_PUT_SPREAD' hace que
  // closeSpreadOrder use tipo 'P'. La corta va buy_to_close y la larga
  // sell_to_close, que es exactamente lo que pide cerrar un credit spread.
  if (sigueAbierta(ex.legs?.putShortSym)) {
    partes.push(await tradier.closeSpreadOrder({
      strategy: 'BULL_PUT_SPREAD', underlyingRoot: 'SPXW', expiry: ex.expiry,
      shortStrike: ex.strikes.shortStrike, longStrike: ex.strikes.longStrike,
      quantity: q,
    }).then(r => ({ lado: 'PUT', ok: true, ...r }))
      .catch(e => ({ lado: 'PUT', ok: false, error: e.message })));
  } else {
    console.log('[IC-CIERRE-2V] El lado PUT ya no figura abierto — no se reenvia.');
    partes.push({ lado: 'PUT', ok: true, yaCerrado: true, orderId: null });
  }

  // Lado CALL: corta 7835 / larga 7840 -> 'BEAR_CALL_SPREAD' usa tipo 'C'.
  if (sigueAbierta(ex.legs?.callShortSym)) {
    partes.push(await tradier.closeSpreadOrder({
      strategy: 'BEAR_CALL_SPREAD', underlyingRoot: 'SPXW', expiry: ex.expiry,
      shortStrike: ex.strikes.callShortStrike, longStrike: ex.strikes.callLongStrike,
      quantity: q,
    }).then(r => ({ lado: 'CALL', ok: true, ...r }))
      .catch(e => ({ lado: 'CALL', ok: false, error: e.message })));
  } else {
    console.log('[IC-CIERRE-2V] El lado CALL ya no figura abierto — no se reenvia.');
    partes.push({ lado: 'CALL', ok: true, yaCerrado: true, orderId: null });
  }

  // Los dos lados ya estaban cerrados: no hay nada que mandar y tampoco es un
  // error — la reconciliacion pasiva completara el P&L en su proximo ciclo.
  if (partes.every(p => p.yaCerrado)) {
    console.log('[IC-CIERRE-2V] Las 4 patas ya estan cerradas — no se envia nada.');
    return { orderId: null, orderIds: [], status: 'ya_cerrado', partes };
  }

  const enviadas = partes.filter(p => p.ok && p.orderId);
  partes.filter(p => !p.ok).forEach(p =>
    console.error(`[IC-CIERRE-2V] ❌ El lado ${p.lado} no se pudo enviar: ${p.error}`));

  if (!enviadas.length) {
    throw new Error(`Ningun lado del condor se pudo enviar: ${partes.map(p => `${p.lado}=${p.error || 'sin id'}`).join(', ')}`);
  }
  console.log(`[IC-CIERRE-2V] Enviadas ${enviadas.length}/2 verticales — ${enviadas.map(p => `${p.lado}#${p.orderId}`).join(' ')}`);

  return {
    orderId:  enviadas[0].orderId,            // compatibilidad con lo que ya lee el registro
    orderIds: enviadas.map(p => p.orderId),   // las dos, para verificar el fill de ambas
    status:   enviadas.length === 2 ? 'ok' : 'parcial',
    partes,
  };
}

// ── Sombra de la cadena: Tasty (en vivo) contra Tradier (sandbox, diferido) ──
// A pedido del usuario (2026-08-09): "evaluar en la sombra el cambio de la cadena
// de opciones para entender en el momento que se ejecuta el trade cual fue la
// prima que se ejecuto en tradier vs la prima que debimos tener en tasty".
//
// Hoy el hueco entre lo esperado y lo ejecutado esta MEZCLADO: parte es el
// retraso del sandbox y parte es cruzar el bid/ask con una orden a mercado.
// Midiendo las dos cadenas en el MISMO instante, se separa limpio:
//
//   netTasty - netTradier   -> el retraso, en dolares
//   netTradier - fill real  -> el cruce del bid/ask
//
// Es puramente observacional: no decide nada, no bloquea nada, y va en su propio
// try. Si falla, el trade sigue igual y el campo queda sin dato.
async function capturarSombraCadena({ expiry, shortStrike, longStrike, tipo, legs }) {
  const out = { at: new Date().toISOString(), tasty: null, tradier: null };

  // Lado TASTY — la misma cadena con la que se decide.
  try {
    // 2026-08-16 — dos arreglos en el mismo lugar:
    //
    // a) Antes bajaba la cadena ENTERA del vencimiento (271 strikes = 11 lotes
    //    de /market-data) para leer dos precios, y esta funcion corre cada 5 min
    //    por muestreo mas una vez por apertura y otra por cierre de cada trade.
    //    cotizarPatasTasty pide exactamente las dos patas en UNA llamada.
    //
    // b) Solo se quedaba con el MID. Sin bid/ask de este lado no se podia
    //    calcular el precio CRUZANDO en la cadena en vivo, y por eso
    //    sombraDeLimiteSinEjecutar tenia que juzgar el limite contra el libro
    //    DIFERIDO de Tradier — o sea, contra el mercado equivocado. Un veredicto
    //    de "DEMASIADO_ESTRICTO" contra un libro de hace 15 min no dice nada
    //    sobre si el limite habria llenado en el mercado real.
    //
    // expiry/shortStrike/longStrike/tipo quedan sin uso aca (los simbolos ya
    // vienen resueltos en `legs`); se conservan en la firma porque los seis
    // llamadores los pasan y el lado Tradier los necesitaba historicamente.
    const c = await cotizarPatasTasty([legs.shortSym, legs.longSym]);
    const sT = c?.q?.[legs.shortSym], lT = c?.q?.[legs.longSym];
    if (sT?.mark != null && lT?.mark != null) {
      out.tasty = {
        short: +sT.mark.toFixed(2), long: +lT.mark.toFixed(2),
        net: +(sT.mark - lT.mark).toFixed(2),
        // Credito que daria cruzar EN VIVO: vender la corta al bid, comprar la
        // larga al ask. Es el mismo numero que marca el libro paper.
        netCruzando: (sT.bid != null && lT.ask != null) ? +(sT.bid - lT.ask).toFixed(2) : null,
        anchoCorta: (sT.ask != null && sT.bid != null) ? +(sT.ask - sT.bid).toFixed(2) : null,
        anchoLarga: (lT.ask != null && lT.bid != null) ? +(lT.ask - lT.bid).toFixed(2) : null,
        edadSeg: c.edadSeg,
      };
    }
  } catch (e) { out.tastyError = e.message.slice(0, 80); }

  // Lado TRADIER — el libro contra el que de verdad se ejecuta.
  try {
    const q = await tradier.getQuotes([legs.shortSym, legs.longSym]);
    const m = {};
    q.forEach(x => { m[x.symbol] = x; });
    const s = m[legs.shortSym], l = m[legs.longSym];
    if (s?.mark != null && l?.mark != null) {
      // getQuotes SI trae tradeDate. Con eso el retraso deja de ser un supuesto
      // ("~15 min") y pasa a ser un numero medido en cada trade.
      const edad = (x) => x?.tradeDate ? Math.round((Date.now() - Number(x.tradeDate)) / 1000) : null;
      out.tradier = {
        short: +s.mark.toFixed(2), long: +l.mark.toFixed(2), net: +(s.mark - l.mark).toFixed(2),
        shortBidAsk: [s.bid, s.ask], longBidAsk: [l.bid, l.ask],
        // Credito que daria cruzar: vender la corta al bid, comprar la larga al ask.
        netCruzando: (s.bid != null && l.ask != null) ? +(s.bid - l.ask).toFixed(2) : null,
        anchoCorta: (s.ask != null && s.bid != null) ? +(s.ask - s.bid).toFixed(2) : null,
        anchoLarga: (l.ask != null && l.bid != null) ? +(l.ask - l.bid).toFixed(2) : null,
        edadCotizacionSeg: edad(s) ?? edad(l),
      };
    }
  } catch (e) { out.tradierError = e.message.slice(0, 80); }

  // difRetraso sigue siendo tasty contra tradier: esa comparacion ES la medida
  // del atraso, y necesita los dos lados.
  if (out.tasty && out.tradier) {
    out.difRetraso = +(out.tasty.net - out.tradier.net).toFixed(2);
  }
  // difCruce pasa al lado EN VIVO (2026-08-16). El costo de cruzar el spread es
  // una propiedad del mercado real, no del libro del sandbox: medido sobre
  // Tradier mezclaba el ancho del bid/ask con el desfase de sus cotizaciones.
  // Es el mismo numero que el libro paper guarda como costoCruce, y el insumo
  // para recalibrar toleranciaDeslizamientoPct.
  if (out.tasty?.netCruzando != null) {
    out.difCruce = +(out.tasty.net - out.tasty.netCruzando).toFixed(2);
  }
  if (out.tradier?.netCruzando != null) {
    out.difCruceTradier = +(out.tradier.net - out.tradier.netCruzando).toFixed(2);
  }
  return out;
}

// ── Sombra del precio limite, SIN ejecutar (2026-08-14) ────────────────────
//
// Con tradierAutoExecute en false el sistema sigue generando señales pero no
// manda ordenes, asi que el piso de precio nuevo (limiteDeAperturaVertical)
// nunca se ejercita: no habria forma de saber si es razonable antes de volver
// a operar con dinero real. Esto lo mide sin arriesgar nada.
//
// Captura las tres cifras que hacen falta para juzgarlo:
//   limite      -> lo que mandariamos
//   net (mid)   -> el mejor llenado realista
//   netCruzando -> el peor llenado realista (cruzar el bid/ask)
//
// Y emite un veredicto para el lado de CREDITO, que es donde se midio el
// problema (BULL_PUT 47.8%, BEAR_CALL 24.5% de la prima perdida):
//   limite > mid        -> DEMASIADO_ESTRICTO, no habria llenado nunca
//   limite <= cruzando  -> INUTIL, acepta cualquier cosa como el market viejo
//   entre medio         -> OK, protege sin bloquear
//
// El debito queda en NO_EVALUADO a proposito: netCruzando esta expresado en la
// convencion de credito (bid corta - ask larga) y darle vuelta al signo "a ojo"
// es justo como se construye una metrica que miente. Se guardan igual los
// numeros crudos por si despues se quiere analizar a mano.
//
// Puramente observacional: solo corre cuando la ejecucion esta APAGADA, va en
// su propio try y nunca lanza.
async function sombraDeLimiteSinEjecutar({ familia, strategy, expiry, shortStrike, longStrike, premium, tradingCfg, etTime }) {
  try {
    if (shortStrike == null || longStrike == null || !expiry) return null;
    const limite = limiteDeAperturaVertical(strategy, premium, tradingCfg);
    if (limite == null) return null;

    const esCredito = (strategy === 'BULL_PUT_SPREAD' || strategy === 'BEAR_CALL_SPREAD');
    const tipo      = (strategy === 'BULL_PUT_SPREAD' || strategy === 'BEAR_PUT_SPREAD') ? 'P' : 'C';
    const legs = {
      shortSym: tradier.buildOccSymbol('SPXW', expiry, tipo, shortStrike),
      longSym:  tradier.buildOccSymbol('SPXW', expiry, tipo, longStrike),
    };
    const s    = await capturarSombraCadena({ expiry, shortStrike, longStrike, tipo, legs });
    // EN VIVO, no el sandbox (2026-08-16). El veredicto compara el limite contra
    // el mid y contra el precio cruzando: si esos dos salen del libro diferido de
    // Tradier, "DEMASIADO_ESTRICTO" o "INUTIL" son afirmaciones sobre un mercado
    // de hace 15 minutos. Este analisis existe para calibrar
    // toleranciaDeslizamientoPct, asi que medirlo contra la cadena equivocada
    // calibraba sobre ruido.
    const mid  = s?.tasty?.net ?? null;
    const cruz = s?.tasty?.netCruzando ?? null;

    let veredicto = 'NO_EVALUADO';
    if (esCredito) {
      if (mid == null)              veredicto = 'SIN_DATO';
      else if (limite > mid)        veredicto = 'DEMASIADO_ESTRICTO';
      else if (cruz != null && limite <= cruz) veredicto = 'INUTIL';
      else                          veredicto = 'OK';
    }

    const out = { at: s?.at || new Date().toISOString(), strategy, esCredito,
                  premiumEstimado: premium, limite, mid, cruzando: cruz, veredicto, sombra: s };
    console.log(`[SOMBRA-LIMITE] ${strategy} est=${premium} límite=${limite} ` +
                `mid=${mid ?? '—'} cruzando=${cruz ?? '—'} → ${veredicto}`);
    try {
      logStrategyEvent({ strategyFamily: familia, etTime, stage: 'SOMBRA_LIMITE', passed: null,
        reason: `${strategy}: límite ${limite} vs mid ${mid ?? '—'} vs cruzando ${cruz ?? '—'} → ${veredicto}`,
        snapshot: out });
    } catch { /* registrar la sombra no puede romper nada */ }
    return out;
  } catch (e) {
    console.error('[SOMBRA-LIMITE] falló:', e.message);
    return null;
  }
}

// Variante de 4 patas para el Iron Condor. Mismo proposito y mismo veredicto
// que sombraDeLimiteSinEjecutar, pero el condor cobra por DOS spreads y
// capturarSombraCadena solo sabe de dos patas, asi que se la llama una vez por
// lado y se suman los netos — igual que hace la captura de apertura real
// (ver esCondor4 mas arriba). strikes.premium ya es el credito TOTAL esperado
// del condor, que es lo mismo que compara el gate credito/ancho.
//
// Si falta el neto de cualquiera de los dos lados no se inventa el total: se
// devuelve SIN_DATO. Medio condor no es una medicion.
async function sombraDeLimiteCondorSinEjecutar({ strikes, premium, tradingCfg, dte, etTime }) {
  try {
    const k = strikes || {};
    if ([k.shortStrike, k.longStrike, k.callShortStrike, k.callLongStrike, k.expiry].some(v => v == null)) return null;
    const limite = limiteDeAperturaVertical('IRON_CONDOR', premium, tradingCfg, true);
    if (limite == null) return null;

    const occ = (tipo, strike) => tradier.buildOccSymbol('SPXW', k.expiry, tipo, strike);
    const put = await capturarSombraCadena({
      expiry: k.expiry, shortStrike: k.shortStrike, longStrike: k.longStrike, tipo: 'P',
      legs: { shortSym: occ('P', k.shortStrike), longSym: occ('P', k.longStrike) } });
    const call = await capturarSombraCadena({
      expiry: k.expiry, shortStrike: k.callShortStrike, longStrike: k.callLongStrike, tipo: 'C',
      legs: { shortSym: occ('C', k.callShortStrike), longSym: occ('C', k.callLongStrike) } });

    const sumar = (a, b) => (a != null && b != null) ? +(a + b).toFixed(2) : null;
    // EN VIVO, no el sandbox — misma razon que en sombraDeLimiteSinEjecutar.
    const mid  = sumar(put?.tasty?.net,         call?.tasty?.net);
    const cruz = sumar(put?.tasty?.netCruzando, call?.tasty?.netCruzando);

    let veredicto;
    if (mid == null)                          veredicto = 'SIN_DATO';
    else if (limite > mid)                    veredicto = 'DEMASIADO_ESTRICTO';
    else if (cruz != null && limite <= cruz)  veredicto = 'INUTIL';
    else                                      veredicto = 'OK';

    const out = { at: put?.at || new Date().toISOString(), strategy: 'IRON_CONDOR', dte, esCredito: true,
                  premiumEstimado: premium, limite, mid, cruzando: cruz, veredicto,
                  sombra: { put, call } };
    console.log(`[SOMBRA-LIMITE] IRON_CONDOR ${dte} est=${premium} límite=${limite} ` +
                `mid=${mid ?? '—'} cruzando=${cruz ?? '—'} → ${veredicto}`);
    try {
      logStrategyEvent({ strategyFamily: 'NEUTRAL', dte, etTime, stage: 'SOMBRA_LIMITE', passed: null,
        reason: `IRON_CONDOR ${dte}: límite ${limite} vs mid ${mid ?? '—'} vs cruzando ${cruz ?? '—'} → ${veredicto}`,
        snapshot: out });
    } catch { /* registrar la sombra no puede romper nada */ }
    return out;
  } catch (e) {
    console.error('[SOMBRA-LIMITE] condor falló:', e.message);
    return null;
  }
}

// P&L NO REALIZADO de una posicion abierta — el numero que el usuario mira en la
// bitacora para saber "como va" el trade.
//
// 2026-08-20 — LA BASE ES LA CADENA REAL, NO EL FILL DE TRADIER.
//
// Antes la entrada de esta cuenta era `ex.creditReceived`: el fill del sandbox de
// Tradier, que llena contra un libro de ~15 min de atraso. Las cotizaciones del
// momento ya venian en vivo (ver attachLivePnl), asi que la pantalla mezclaba dos
// mundos — precio de entrada diferido contra valor actual real — y el resultado no
// coincidia con NADA: ni con lo que decide el robot (que usa baseDePrecio), ni con
// el P&L propio que se graba al cerrar (paperPnl).
//
// Caso real que lo destapo (2026-08-20, tex-1787240711305): Tradier habia llenado
// el debito en 2.50 mientras la cadena real marcaba 4.20. Con la posicion valiendo
// ~3.70, la pantalla mostraba +$120 (+48% sobre 2.50) y el usuario la cerro a mano
// creyendo que el robot no reaccionaba. El robot estaba bien: contra los 4.20 de la
// cadena real ese trade iba en -$50, no cerca del TP. La pantalla era la que mentia.
//
// Con baseDePrecio() la pantalla, el gatillo de TP/SL y el P&L final salen los tres
// del mismo precio de entrada. Si no hay marca propia confiable, baseDePrecio cae al
// fill de Tradier igual que antes — no se pierde ninguna fila.
function calcLivePnl(ex, q) {
  try {
    const legs = ex.legs || {};
    const base = baseDePrecio(ex).valor;
    if (base == null) return null;
    if (ex.strategy === 'IRON_CONDOR') {
      const { putShortSym, putLongSym, callShortSym, callLongSym } = legs;
      if ([putShortSym, putLongSym, callShortSym, callLongSym].some(s => !s || q[s] == null)) return null;
      const costoDeCerrar = (q[putShortSym] - q[putLongSym]) + (q[callShortSym] - q[callLongSym]);
      return +((base - costoDeCerrar) * 100 * ex.contracts).toFixed(2);
    }
    if (ex.strategy === 'DEBIT_PUT_CONDOR') {
      const { outerHighSym, innerHighSym, innerLowSym, outerLowSym } = legs;
      if ([outerHighSym, innerHighSym, innerLowSym, outerLowSym].some(s => !s || q[s] == null)) return null;
      const valorActual = (q[outerHighSym] + q[outerLowSym]) - (q[innerHighSym] + q[innerLowSym]);
      return +((valorActual - base) * 100 * ex.contracts).toFixed(2);
    }
    if (['BULL_PUT_SPREAD', 'BEAR_CALL_SPREAD', 'BULL_CALL_SPREAD', 'BEAR_PUT_SPREAD'].includes(ex.strategy)) {
      const { shortSym, longSym } = legs;
      if (!shortSym || !longSym || q[shortSym] == null || q[longSym] == null) return null;
      if (ex.isCredit !== false) {
        const costoDeCerrar = q[shortSym] - q[longSym];
        return +((base - costoDeCerrar) * 100 * ex.contracts).toFixed(2);
      }
      const valorActual = q[longSym] - q[shortSym];
      return +((valorActual - base) * 100 * ex.contracts).toFixed(2);
    }
  } catch(e) {}
  return null;
}

// Reintenta la reapertura de una pata suelta (roll de Put/Call de la Rueda) hasta
// 3 veces antes de rendirse — encontrado 2026-07-11: sin esto, un fallo transitorio
// de placeSingleLegOrder justo DESPUES de que el cierre de la pata vieja ya se
// confirmo dejaba la ejecucion en un estado huerfano (leg apuntando a un contrato
// ya cerrado, reintentado sin exito cada 5 min para siempre — caso real: 5
// posiciones de la Rueda, BE/NBIS/HOOD/RKLB/IBIT, ~4h de reintentos fallidos,
// -$387 reales sin registrar).
async function placeSingleLegOrderWithRetry(params, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await tradier.placeSingleLegOrder(params);
    } catch (e) {
      lastError = e;
      if (attempt < maxAttempts) await new Promise(r => setTimeout(r, 2000));
    }
  }
  throw lastError;
}

function verificarFillPorPata(order, expectedQty) {
  const legs = Array.isArray(order.leg) ? order.leg : (order.leg ? [order.leg] : []);
  if (!legs.length) {
    const execQty = order.exec_quantity || 0;
    return { completo: execQty >= expectedQty, parcial: execQty > 0 && execQty < expectedQty, detalle: [] };
  }
  const detalle = legs.map(l => ({ symbol: l.option_symbol, side: l.side, execQty: l.exec_quantity || 0 }));
  const todasCompletas = detalle.every(d => d.execQty >= expectedQty);
  const algunaLlenada  = detalle.some(d => d.execQty > 0);
  return { completo: todasCompletas, parcial: algunaLlenada && !todasCompletas, detalle };
}

// Cierre de emergencia: aplana individualmente cada pata que SI se llenó (lado
// opuesto al original), para no sostener un riesgo desbalanceado esperando a que
// alguien lo note manualmente.
async function aplanarPatasParciales(detalle, underlyingRoot) {
  const cerradas = [];
  for (const leg of detalle) {
    if (leg.execQty <= 0) continue;
    const sideCierre = leg.side === 'sell_to_open' ? 'buy_to_close' : 'sell_to_close';
    try {
      await tradier.closeSingleLeg({ underlyingRoot, optionSymbol: leg.symbol, side: sideCierre, quantity: leg.execQty });
      cerradas.push(leg.symbol);
      console.error(`[EMERGENCIA-FILL-PARCIAL] Pata ${leg.symbol} (${leg.side}, qty ${leg.execQty}) cerrada de emergencia (${sideCierre}).`);
    } catch(e) {
      console.error(`[EMERGENCIA-FILL-PARCIAL] Error cerrando pata ${leg.symbol}:`, e.message);
    }
  }
  return cerradas;
}

// Fix 2026-07-15 (pedido explícito del usuario): cualquier posición 0DTE que
// siga abierta 30 min antes del cierre (3:30pm ET) se cierra a la fuerza, sin
// esperar a que se cumpla TP/SL — "los últimos 30 minutos son complejos por la
// gamma y el cierre del mercado". Las 1DTE quedan excluidas a propósito (ese es
// justo el diseño: el Iron Condor 1DTE se arma para quedarse abierto sobre la
// noche). No hace falta límite superior de horario porque los tres monitores ya
// dejan de correr a las 4pm ET vía isMarketHours() — con chequeos cada 15-90s
// entre 3:30 y 4:00pm sobra margen para lograr el cierre antes de esa parada.
// En un medio día de la NYSE ese tope baja a la 1:00pm y el corte se adelanta
// en la misma proporción (ver esMedioDiaNYSE más abajo), así que la ventana
// entre el corte y la parada del monitor se mantiene igual de holgada.
function debeForzarCierrePorHorario(ex) {
  if (ex.expType === '1DTE') return false;
  const et = getETHour();
  const mins = et.hour * 60 + et.min;
  // Hora de cierre forzado, congelada en el registro al entrar (2026-08-08).
  // El Iron Condor cierra a las 15:00 por decision del usuario — la ultima hora
  // del 0DTE es la de gamma mas violenta y una neutral no tiene nada que ganar
  // ahi. Las otras dos estrategias siguen con 15:30, que es lo que habia.
  // Se lee del registro y no de la config para que un cambio de parametro no
  // altere la regla de una posicion ya abierta (mismo criterio que maxHoldMin).
  const [hh, mm] = String(ex.cierreForzadoET || '15:30').split(':').map(Number);
  let corte = hh * 60 + (mm || 0);
  // Medio dia (cierre 1:00pm ET): el corte fijo de las 15:30 cae DESPUES de la
  // campana, asi que no se dispararia nunca y la 0DTE se iria a expiracion —
  // justo lo que este cierre forzado existe para evitar. Se adelanta
  // conservando el mismo colchon que el usuario eligio para un dia normal
  // (15:30 = 30 min antes de las 16:00 -> 12:30; el IC, 15:00 = 60 min -> 12:00).
  if (esMedioDiaNYSE()) corte = 13 * 60 - (16 * 60 - corte);
  return mins >= corte;
}

// ── Monitor activo de TP/SL para Iron Condor (primer cierre activo del sistema —
// todo lo demas hoy solo registra P&L despues del hecho, ver checkTradierExecutions) ──
async function checkIronCondorTPSL() {
  if (!isMarketHours()) return;
  return withExecutionsLock(checkIronCondorTPSLImpl);
}
async function checkIronCondorTPSLImpl() {
  try {
    const executions = loadTradierExecutions();
    // UN REGISTRO ROTO APAGABA EL MONITOR ENTERO (2026-09-29). Un IC del 21-sep
    // quedo 'submitted' con orderId null; getOrder(null) tira 400 y el throw caia
    // en el catch de fuera, cortando la vuelta cada 90s ANTES de llegar a los
    // demas. Asi la MEDIODIA del 29-sep (llenada 12:30) seguia 'submitted' sin TP
    // ni cierre de las 15:30. Se saltan los que no tienen orden y los de un
    // vencimiento ya pasado (no hay nada que gestionar; los ve la reconciliacion),
    // y cada confirmacion de fill va en su propio try.
    const hoyET = calendario.fechaET(new Date());
    const abiertas = executions.filter(e => ['IRON_CONDOR', 'DEBIT_PUT_CONDOR'].includes(e.strategy) &&
      (e.status === 'submitted' || e.status === 'filled') &&
      e.orderId != null &&
      !((e.expiry || e.strikes?.expiry) && (e.expiry || e.strikes?.expiry) < hoyET));
    if (!abiertas.length) return;

    let cambios = false;
    for (const ex of abiertas) {
      const esDebito = ex.strategy === 'DEBIT_PUT_CONDOR';

      // 1. Confirmar fill si aun no se confirmo — esperar al siguiente ciclo para
      // evaluar TP/SL una vez que sepamos el credito/debito real.
      if (ex.status === 'submitted') {
        let order;
        try { order = await tradier.getOrder(ex.orderId); }
        catch (e) { console.error(`[Tradier-IC-TPSL] getOrder ${ex.orderId} fallo: ${e.message}`); continue; }
        if (order) {
          const fillCheck = verificarFillPorPata(order, ex.contracts);
          if (fillCheck.completo) {
            ex.status = 'filled';
            ex.entryFillPrice = order.avg_fill_price || null;
            ex.creditReceived = ex.entryFillPrice != null ? Math.abs(parseFloat(ex.entryFillPrice)) : null;
            ex.filledAt = new Date().toISOString();
            cambios = true;
            console.log(`[Tradier-IC-TPSL] Orden ${ex.orderId} llenada — ${esDebito ? 'débito pagado' : 'crédito recibido'}: $${ex.creditReceived}`);
          } else if (fillCheck.parcial) {
            console.error(`[Tradier-IC-TPSL] 🚨 Fill parcial/desbalanceado en orden ${ex.orderId}.`);
            if (IS_PRODUCTION) {
              const cerradas = await aplanarPatasParciales(fillCheck.detalle, 'SPXW');
              ex.status      = 'closed_emergency_partial';
              ex.closedAt    = new Date().toISOString();
              ex.closeReason = 'PARTIAL_FILL_EMERGENCY';
              ex.pnlSource   = 'emergencia_fill_parcial';
              ex.notes       = `Fill parcial — patas cerradas de emergencia: ${cerradas.join(', ') || 'ninguna (fallo el cierre)'}`;
              cambios = true;
            } else {
              console.log(`[Tradier-IC-TPSL] (local, no ejecuta) detectaría fill parcial en orden ${ex.orderId}.`);
            }
          } else if (await verificarAperturaAtascada(ex, order, 'Tradier-IC-TPSL')) {
            cambios = true;
          }
        }
        continue;
      }

      if (ex.creditReceived == null) continue;

      // Un cierre rechazado tiene que detectarse y contarse, no quedar esperando
      // una reconciliación que no va a llegar — ver verificarCierreAnterior para
      // el caso real que motivó esto. Va ANTES del cooldown a propósito: si el
      // rechazo ya está confirmado, no hay orden viva que respetar.
      if (await verificarCierreAnterior(ex, 'Tradier-IC-TPSL')) cambios = true;
      if (await frenoDeCierre(ex, 'Tradier-IC-TPSL')) { cambios = true; continue; }

      // Mismo fix que checkDirectionalTPSLImpl (2026-07-15) — sin este freno, si
      // la orden de cierre no se llena al instante, el siguiente ciclo (90s
      // después) puede seguir viendo la condición de TP/SL cumplida y mandar
      // otra orden de cierre encima de la anterior, repitiendo sin límite.
      const CLOSE_ORDER_COOLDOWN_MS = 2 * 60 * 1000;
      if (ex.closeOrderSentAt && (Date.now() - new Date(ex.closeOrderSentAt).getTime()) < CLOSE_ORDER_COOLDOWN_MS) {
        continue;
      }

      const legSymbols = esDebito
        ? [ex.legs?.outerHighSym, ex.legs?.innerHighSym, ex.legs?.innerLowSym, ex.legs?.outerLowSym].filter(Boolean)
        : [ex.legs?.putShortSym, ex.legs?.putLongSym, ex.legs?.callShortSym, ex.legs?.callLongSym].filter(Boolean);
      if (legSymbols.length < 4) continue;

      // dbgIC: foto del gatillo, mismo patron que triggerCierre en la direccional
      // (2026-08-19). Un cierre que solo deja su etiqueta no se puede auditar —
      // asi fue como un "TP" en -$45 quedo sin explicacion hasta que se agrego
      // esta traza. Queda null en los cierres por tiempo, que no miran precio.
      let pnlActual, cerrarPor = null, dbgIC = null;

      // ── Cierres por TIEMPO primero — NO dependen de cotizaciones ──
      //
      // Bug real encontrado el 2026-08-13: el guard de "cotizaciones incompletas"
      // estaba ARRIBA de estos tres cierres y hacia `continue`, asi que una sola
      // pata sin quote se llevaba puesto tambien el cierre por hora tope — que por
      // diseño es incondicional ("si a las 10:30 no lo ha logrado lo cerramos en el
      // valor que sea", decision del usuario 2026-08-09).
      //
      // Es justo el peor caso posible: a la mañana siguiente las alas de un 1DTE
      // quedan muy OTM (7685/7810 en el caso real) y son las primeras en quedarse
      // sin cotizacion. El Iron Condor del 2026-08-12 cerro a las 11:34 ET en vez
      // de las 10:30 — 64 minutos tarde. Y como el 1DTE corre con sinStop1DTE, el
      // cierre por hora es la UNICA salida ademas del TP: si las cotizaciones no
      // vuelven, la posicion se queda abierta hasta el vencimiento sin que nadie
      // la cierre.
      //
      // La orden de cierre va por strikes (closeIronCondorOrder/closeDebitCondorOrder),
      // no usa cotizaciones para nada — no habia ningun motivo para exigirlas aca.

      // Stop de TIEMPO del setup por PIN (2026-08-08). La contencion del precio
      // con PIN se midio sobre una ventana de 90 min; para un 0DTE sostenido
      // hasta el cierre NO hay medicion. Se sale dentro de la ventana medida en
      // vez de extrapolar a un horizonte del que no sabemos nada. Solo aplica a
      // ejecuciones que traen maxHoldMin (las nuevas): las viejas no lo tienen y
      // siguen exactamente como antes.
      if (ex.maxHoldMin && ex.filledAt) {
        const minutos = (Date.now() - new Date(ex.filledAt).getTime()) / 60000;
        if (minutos >= ex.maxHoldMin) {
          cerrarPor = 'TIME_STOP_PIN';
          console.log(`[Tradier-IC-TPSL] ⏱️ Stop de tiempo: ${Math.round(minutos)} min abiertos (máx ${ex.maxHoldMin}) — orden ${ex.orderId}`);
        }
      }

      // ── Tope del 1DTE al dia siguiente (2026-08-09, decision del usuario:
      // "si a las 10:30 am no lo ha logrado lo cerramos en el valor que sea") ──
      // Solo dispara en un dia POSTERIOR al de la entrada: un 1DTE abierto a las
      // 15:45 no puede cerrarse por esta regla el mismo dia, aunque las 10:30 ya
      // hayan pasado. La hora viaja congelada en el registro, igual que maxHoldMin.
      if (!cerrarPor && ex.expType === '1DTE' && ex.cierre1DTE_ET && ex.filledAt) {
        const etTope = getETHour();
        const diaEntrada = new Date(ex.filledAt).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        const hoyET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        const [ch, cm] = String(ex.cierre1DTE_ET).split(':').map(Number);
        if (hoyET > diaEntrada && (etTope.hour * 60 + etTope.min) >= ch * 60 + (cm || 0)) {
          cerrarPor = 'CIERRE_1DTE_HORA_TOPE';
          console.log(`[Tradier-IC-TPSL] ⏰ 1DTE: son las ${etTope.time} y no llegó al TP — cierre al precio que haya (orden ${ex.orderId}).`);
        }
      }

      if (!cerrarPor && debeForzarCierrePorHorario(ex)) {
        cerrarPor = 'CIERRE_PRE_CLOSE_30MIN';
        console.log(`[Tradier-IC-TPSL] ⏰ Cierre forzado por horario (30 min antes del cierre) — orden ${ex.orderId}`);
      }

      // ── TP/SL por precio — esto SI necesita cotizaciones ──
      // Si faltan, se saltea solo la evaluacion por precio. El cierre por tiempo
      // ya quedo decidido arriba y no puede ser bloqueado por este guard.
      const q = {};
      if (!cerrarPor) {
        // EN VIVO (TastyTrade), no el sandbox diferido — ver cotizarPatasFresco.
        const cot = await cotizarPatasFresco(legSymbols, 'Tradier-IC-TPSL');
        if (!cot) {
          console.warn(`[Tradier-IC-TPSL] Cotizaciones incompletas para ${ex.orderId}, se salta la evaluacion de TP/SL este ciclo.`);
          continue;
        }
        legSymbols.forEach(s => { q[s] = cot.q[s].mark; });
        ex.fuenteCotizacionTPSL = cot.fuente;
        ex.edadCotizacionTPSLSeg = cot.edadSeg;

      // ── LA BASE ES LA CADENA REAL (2026-08-20) ────────────────────────────
      //
      // Hasta hoy este monitor media contra `ex.creditReceived`: el fill del
      // sandbox de Tradier, que llena contra un libro de ~15 min de atraso. Las
      // cotizaciones de arriba ya venian en vivo (cotizarPatasFresco), asi que el
      // gatillo comparaba el valor de AHORA contra una prima de hace un cuarto de
      // hora — exactamente el defecto que la direccional tenia y que produjo, el
      // 19 y 20 de agosto, cierres etiquetados "TP" que en la cadena real eran
      // otra cosa (y un "SL" de -$260 que Tradier reporto como +$10).
      //
      // La direccional se corrigio ese mismo dia con baseDePrecio(); el condor
      // quedo afuera porque no se abrio ninguno en esos dias. Se cierra la brecha
      // ahora, antes de que muerda. Si no hay marca propia confiable,
      // baseDePrecio() cae al fill de Tradier igual que antes — no se bloquea
      // ningun cierre, solo se avisa.
      const baseIC = baseDePrecio(ex);
      const primaIC = baseIC.valor;
      if (primaIC == null) {
        console.warn(`[Tradier-IC-TPSL] ${ex.orderId} sin prima de referencia — se salta la evaluacion por precio.`);
        continue;
      }
      if (baseIC.fuente === 'tradier_fill') {
        console.warn(`[Tradier-IC-TPSL] ${ex.orderId}: TP/SL sobre el fill de Tradier ` +
          `(sin marca confiable de la cadena real al abrir) — este trade no es comparable con el resto.`);
      }
      dbgIC = { base: primaIC, baseFuente: baseIC.fuente, esDebito,
                cotFuente: cot.fuente, cotEdadSeg: cot.edadSeg };

      if (esDebito) {
        // Valor actual = alas compradas (outerHigh+outerLow) - cuerpo vendido (innerHigh+innerLow) —
        // mismo par que la construccion de entrada, restado igual. Riesgo maximo ya es
        // 100% del debito pagado, por eso TP/SL en % de la prima, no un multiplicador.
        const valorActual = (q[ex.legs.outerHighSym] + q[ex.legs.outerLowSym]) - (q[ex.legs.innerHighSym] + q[ex.legs.innerLowSym]);
        pnlActual = valorActual - primaIC;
        const tpUmbral = primaIC * ((ex.debitTpPct ?? 50) / 100);
        const slUmbral = primaIC * ((ex.debitSlPct ?? 50) / 100);
        dbgIC.valorVisto = valorActual; dbgIC.tpUmbral = primaIC + tpUmbral; dbgIC.slUmbral = primaIC - slUmbral;
        if (pnlActual >= tpUmbral) cerrarPor = 'TP';
        else if (pnlActual <= -slUmbral) cerrarPor = 'SL';
      } else {
        // Costo de cerrar ahora = recomprar las cortas + vender las largas
        const costoDeCerrar = (q[ex.legs.putShortSym] - q[ex.legs.putLongSym]) + (q[ex.legs.callShortSym] - q[ex.legs.callLongSym]);
        pnlActual = primaIC - costoDeCerrar;
        // slMult === null significa SIN STOP a proposito (1DTE, decision del
        // usuario 2026-08-09: "dejalo sin stop hasta las 10:30 am"). Se distingue
        // null de ausente: `ex.slMult || 1.5` habria puesto 1.5 en los dos casos
        // y el stop habria seguido vivo sin que nada lo delatara.
        const sinStop1DTE = ex.slMult === null;
        const tpUmbral    = primaIC * ((ex.tpPct || 25) / 100);
        // El multiplicador de SL aplica al COSTO DE CERRAR (bruto), no al P&L neto —
        // a 1.5x credito=$200 el costo de cerrar llega a $300, perdida neta real=200-300=-$100
        // (-0.5x), NO -$300 (-1.5x) como se calculaba antes (bug: comparaba el neto contra
        // -slMult directo, esperando que el neto cayera 1.5x en vez de que el costo SUBIERA 1.5x).
        const slCostoUmbral = primaIC * (ex.slMult ?? 1.5);
        dbgIC.valorVisto = costoDeCerrar; dbgIC.tpUmbral = tpUmbral; dbgIC.slUmbral = slCostoUmbral;
        if (pnlActual >= tpUmbral) cerrarPor = 'TP';
        else if (!sinStop1DTE && costoDeCerrar >= slCostoUmbral) cerrarPor = 'SL';
      }
      dbgIC.pnlVisto = pnlActual;
      }   // fin del bloque de TP/SL por precio

      if (!cerrarPor) continue;

      if (!IS_PRODUCTION) {
        console.log(`[Tradier-IC-TPSL] (local, no ejecuta) tocaría cerrar por ${cerrarPor} — orden ${ex.orderId}.`);
        continue;
      }

      try {
        // Libera las patas antes de reintentar: una orden fantasma del sandbox
        // (padre 'open' con patas 'filled') hace que el broker RECHACE todo
        // cierre nuevo sobre esas mismas patas — ver cancelarOrdenesVivasDeLasPatas.
        await cancelarOrdenesVivasDeLasPatas(ex);
        let closeResult;
        if (esDebito) {
          closeResult = await tradier.closeDebitCondorOrder({
            underlyingRoot: 'SPXW', expiry: ex.expiry,
            outerHighStrike: ex.strikes.outerHighStrike, innerHighStrike: ex.strikes.innerHighStrike,
            innerLowStrike:  ex.strikes.innerLowStrike,  outerLowStrike:  ex.strikes.outerLowStrike,
            quantity: ex.contracts,
          });
        } else {
          // 2026-08-17: se deja de mandar la orden de 4 patas — nunca se lleno
          // (0 de 4 condors) — y se cierra como dos verticales de 2 patas, que
          // llevan 164 de 164. Ver la nota larga en cerrarCondorComoDosVerticales.
          closeResult = await cerrarCondorComoDosVerticales(ex);
        }
        // Guardar el orderId de la orden de CIERRE (2026-07-27) -- permite calcular el
        // P&L real desde los fills reales de las 2 ordenes (entrada+cierre) en vez de
        // depender del endpoint ambiguo /gainloss, que no distingue entre operaciones
        // cuando una misma pata se reutiliza en combinaciones distintas el mismo dia
        // (ver resolverPnlDesdeOrdenes).
        ex.closeOrderId = closeResult?.orderId ?? null;
        // El condor ahora se cierra con DOS ordenes: se guardan las dos para que
        // verificarCierreAnterior pueda comprobar el fill de ambas (2026-08-17).
        ex.closeOrderIds = closeResult?.orderIds ?? (closeResult?.orderId ? [closeResult.orderId] : null);

        // Cierre del libro paper — ver cerrarLibroPaper. En el condor marca las
        // 4 patas y suma los dos verticales, con la misma convencion de signos
        // que las otras dos familias.
        await cerrarLibroPaper(ex, 'PAPER-IC');

        // Bug real encontrado 2026-07-10: acá se grababa pnlActual (calculado con la
        // cotizacion de ANTES de cerrar, solo para decidir si disparar el TP/SL) como si
        // fuera el P&L final — si esa cotizacion venia distorsionada (mercado recien
        // abierto, poca liquidez), quedaba un numero mal grabado para siempre aunque el
        // cierre real fuera casi break-even (caso real: -$1590 grabado vs -$10 real segun
        // getClosedPnl y los fills reales de la orden, confirmado a mano). Fix: NO marcar
        // status='closed' aca ni grabar ningun pnl todavia — se deja 'filled' a proposito
        // para que checkTradierExecutions (reconciliacion pasiva, corre cada 5 min) lo
        // detecte como "posicion que ya no esta" en su proximo ciclo y traiga el P&L REAL
        // desde tradier.getClosedPnl (la logica que ya tiene el fix de doble-conteo del
        // 2026-07-09) — mismo mecanismo que ya usan los cierres puramente manuales, en vez
        // de inventar una confirmacion de fill propia con una convencion de signos incierta.
        // sellarCierre respeta una etiqueta manual previa; la reconciliacion
        // pasiva sigue respetando lo que quede (ex.closeReason || 'MANUAL').
        // Foto del gatillo (2026-08-20) — mismo patron que la direccional. Deja
        // con QUE precio se disparo, contra que base y de donde salio la
        // cotizacion, para que un cierre raro se resuelva mirando en vez de
        // reconstruyendo. `dbgIC` es null en los cierres por tiempo/horario, que
        // no miran precio: ahi solo queda el motivo.
        ex.triggerCierre = { ...(dbgIC || {}), motivo: cerrarPor, at: new Date().toISOString() };
        logStrategyEvent({
          strategyFamily: 'NEUTRAL', stage: 'CIERRE_DISPARADO', passed: true,
          reason: `${cerrarPor} en ${ex.orderId}: ` + (dbgIC
            ? `valor visto ${dbgIC.valorVisto?.toFixed?.(2) ?? '?'} contra base ${dbgIC.base ?? '?'} ` +
              `(${dbgIC.baseFuente ?? '?'}) | P&L estimado $${(pnlActual * 100 * (ex.contracts || 1)).toFixed(2)}`
            : 'cierre por tiempo, sin evaluacion de precio'),
          snapshot: ex.triggerCierre,
        });

        sellarCierre(ex, cerrarPor, 'Tradier-IC-TPSL');
        ex.closeOrderSentAt = new Date().toISOString(); // ver CLOSE_ORDER_COOLDOWN_MS arriba
        cambios = true;
        // pnlActual queda indefinido cuando se cierra por TIEMPO sin cotizaciones
        // (ver el bug del guard de quotes, 2026-08-13) — ahi no hay estimado que
        // reportar, y decir "NaN" seria peor que no decir nada.
        const estimado = typeof pnlActual === 'number'
          ? `estimado pre-cierre habia sido $${(pnlActual*100*ex.contracts).toFixed(2)}`
          : 'sin estimado pre-cierre (cierre por tiempo, sin cotizaciones)';
        console.log(`[Tradier-IC-TPSL] Orden de cierre enviada por ${cerrarPor} — P&L real pendiente (lo completa la reconciliación pasiva en ≤5 min; ${estimado}).`);
      } catch(e) {
        console.error(`[Tradier-IC-TPSL] ❌ Error cerrando ${ex.orderId}:`, e.message);
      }
    }

    if (cambios) saveTradierExecutions(executions);
  } catch(e) {
    console.error('[Tradier-IC-TPSL] Error:', e.message);
  }
}
cicloDeTrading(checkIronCondorTPSL, 90 * 1000); // cada 90s — el TP/SL necesita reaccionar rapido

// ── Monitor activo de TP/SL para direccionales (Bull Put/Bear Call) — mismo
// patron que Iron Condor. Antes de esto, los direccionales solo mostraban el
// objetivo de TP/SL de forma informativa (signal.trading.tpTarget/slTarget)
// pero nadie colocaba la orden de cierre — el usuario tenia que cerrar a mano
// en Tradier siempre. Cierra 2 patas (corta+larga) en vez de las 4 del IC.
async function checkDirectionalTPSL() {
  if (!isMarketHours()) return;
  return withExecutionsLock(checkDirectionalTPSLImpl);
}
// ── Valor del spread segun TASTYTRADE, en vivo (2026-08-11) ──────────────
//
// La direccional decide su salida con las cotizaciones que le pide a Tradier, y
// en el sandbox llegan diferidas. Eso no es un detalle de precision: el 10-ago
// tres de cuatro trades cerraron por "TP" con el SPX ya movido EN CONTRA — el
// spread valia lo del TP segun el broker mientras el indice se habia dado vuelta.
//
// Esto NO cambia ninguna decision. Registra, en cada ciclo del monitor, cuanto
// valia el mismo spread segun TastyTrade (en vivo, la cadena con la que se
// eligieron los strikes). Con eso se puede responder la pregunta que el usuario
// necesita para decidir si pasa a cuenta real: "¿cuanto habria cerrado si la
// cadena estuviera on line?".
//
// Formato del simbolo: Tradier usa SPXW260810C07755000; TastyTrade usa el OCC
// con la raiz padeada a 6 — "SPXW  260810C07755000". Verificado contra
// /option-chains/SPX/nested el 2026-08-11.
// Traduce el OCC de Tradier (SPXW260811C07770000) al de TastyTrade, que pad-ea la
// raiz a 6 (SPXW  260811C07770000). Quedo sin uso al cambiar valorSpreadTasty a la
// cadena de /api/option-chain/SPX, pero se conserva: es el formato que pide
// /market-data/by-type, la ruta correcta para cuando se arregle getGreeks.
function aSimboloTasty(simTradier) {
  const m = String(simTradier || '').match(/^([A-Z]+)(\d{6}[CP]\d{8})$/);
  return m ? m[1].padEnd(6, ' ') + m[2] : null;
}

// Edad maxima de una cotizacion de opcion para considerarla "de ahora". Mas
// holgado que MAX_EDAD_SPOT_SEG (180s) porque un strike muy OTM —justo la zona
// donde se venden los creditos— puede pasar un rato sin que se mueva su quote
// sin que eso signifique que el feed esta caido.
const MAX_EDAD_COTIZACION_SEG = 300;

// ── Cotizaciones de las patas EN VIVO (2026-08-16) ──────────────────────────
//
// El sandbox de Tradier cotiza con ~15 min de atraso (medido: edadCotizacionSeg
// 901-947s en las 5 capturas de sombraApertura). Los monitores de salida decidian
// TP/SL con ESE dato, asi que el robot veia el mercado de hace un cuarto de hora
// tanto al entrar como al salir — imposible saber si sus decisiones son buenas.
//
// TastyTrade es la cuenta real y su /market-data cotiza en vivo. Es la misma
// fuente con la que ya se ELIGEN los strikes, asi que esto no mete una fuente
// nueva: alinea la decision de salida con la de entrada.
//
// Pide solo los simbolos que hacen falta (2 patas, o 4 en el condor) en UNA
// llamada, en vez de bajar la cadena entera del vencimiento como hacia
// valorSpreadTasty (271 strikes = 11 lotes de /market-data por ciclo de monitor).
//
// Devuelve null si falta cualquiera de los simbolos pedidos: medio spread no es
// una cotizacion, y decidir un TP/SL con una pata a mercado y otra estimada es
// peor que no decidir.
// `permitirParcial`: solo para vistas de lectura (el P&L en vivo del historial),
// donde cotizar 9 de 10 patas sigue sirviendo. Para decidir un TP/SL va en false.
async function cotizarPatasTasty(simbolosTradier, { permitirParcial = false } = {}) {
  const pares = simbolosTradier.map(s => [s, aSimboloTasty(s)]).filter(([, t]) => t);
  if (!pares.length) return null;
  if (!permitirParcial && pares.length !== simbolosTradier.length) return null;

  // /market-data acepta lotes; el resto de la cadena usa 50 y no da problemas.
  const LOTE = 50;
  const porTasty = {};
  for (let i = 0; i < pares.length; i += LOTE) {
    const params = pares.slice(i, i + LOTE)
      .map(([, t]) => `symbols[]=${encodeURIComponent(t)}`).join('&');
    const d = await tt._req(`/market-data?${params}`);
    for (const it of (d.data?.items || [])) porTasty[it.symbol] = it;
  }

  const out = {};
  let edadMax = 0, sinSello = false;
  for (const [simTradier, simTasty] of pares) {
    const it = porTasty[simTasty];
    // /market-data devuelve los precios como STRING ("5.8"), no como numero.
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    const bid = num(it?.bid), ask = num(it?.ask);
    const mark = num(it?.mark) ?? num(it?.mid) ?? (bid != null && ask != null ? (bid + ask) / 2 : null);
    if (mark == null) {
      if (permitirParcial) continue;
      return null;
    }
    // Edad POR PATA (2026-08-16). El agregado `edadSeg` es el maximo, y con eso
    // solo se sabe que "algo" esta viejo, no QUE. Importa porque una cotizacion
    // envejece sin que el feed este roto: un strike muy OTM —justo los que vende
    // el Iron Condor, y son 4— puede pasar un rato sin que nadie mueva su
    // bid/ask. Sin el detalle por pata, un condor rechazado por frescura no se
    // puede distinguir entre "una pata dormida" (esperable, se arregla con un
    // criterio por pata) y "el feed entero atrasado" (otro problema).
    const ts = it['updated-at'] ? Date.parse(it['updated-at']) : NaN;
    const edadPata = Number.isFinite(ts) ? Math.round((Date.now() - ts) / 1000) : null;
    if (edadPata != null) edadMax = Math.max(edadMax, edadPata);
    else sinSello = true;
    out[simTradier] = { bid, ask, mark, edadSeg: edadPata };
  }
  if (!Object.keys(out).length) return null;
  // `sinSello`: alguna pata vino sin `updated-at`, asi que su edad no se pudo
  // verificar. Antes eso sumaba CERO al maximo — o sea, una cotizacion sin sello
  // pasaba por fresca. Se expone aparte y NO se toca `edadSeg`: los monitores de
  // salida siguen comportandose igual (para decidir un TP/SL conviene usar el
  // dato aunque no se pueda fechar; no salir es peor). El unico que lo mira es
  // marcarPaper, donde registrar un precio que no se puede fechar si es un
  // problema.
  return { q: out, fuente: 'tasty', edadSeg: edadMax, sinSello };
}

// ── LIBRO PAPER PROPIO (2026-08-16) ──────────────────────────────────────────
//
// Por que existe: el sandbox de Tradier no solo cotiza con ~15 min de atraso,
// LLENA las ordenes contra ese libro viejo. Ninguna fuente de datos que le
// enchufemos por fuera cambia eso — es como esta construido el entorno. Se
// evaluaron las alternativas (cadena de Sigma: solo expone 12 metricas
// agregadas, ni un bid/ask por strike; cuenta real de Tradier: las opciones si
// serian en vivo pero el INDICE sigue diferido 15 min en produccion y los fills
// del sandbox no cambian; Alpaca: OPRA real cuesta USD 99/mes y todavia no
// sirve data de indices; IBKR paper: si da tiempo real pero exige un gateway
// local que debe sostener la sesion en rueda, y esto corre 24/7 en Railway).
//
// Conclusion: el bróker demo que hace falta no existe. La cuenta demo la
// llevamos nosotros. Ya tenemos la pieza cara —cotizaciones SPXW en vivo de la
// cuenta real de TastyTrade— asi que lo unico que faltaba era anotar el precio.
//
// COMO SE MARCA: cruzando el spread. Comprar paga el ask, vender cobra el bid.
// Eso NO es una estimacion de un valor teorico: es el precio al que una orden
// marketable se ejecuta. Y es mas exigente que el paper de IBKR, que llena
// siempre al precio mostrado sin cruzar nada. Marcar al medio seria mentirse.
//
// Convencion de signo (la misma que usa el resto del monitor): positivo = plata
// que entra.
//   apertura -> shortBid - longAsk   (credito: cobra; debito: da negativo, paga)
//   cierre   -> longBid  - shortAsk  (se vende la larga y se recompra la corta)
//   P&L por accion = apertura.neto + cierre.neto
//
// QUE CAPTURA Y QUE NO: captura el costo del spread, que en 1 lote es el grueso
// del deslizamiento. NO captura la latencia entre decidir y que la orden llegue,
// ni el mercado veloz donde la cotizacion que viste ya no esta. Sobre un hold
// mediano de 29 min son categorias chicas — pero no son cero, y por eso esto
// responde "¿el algoritmo funciona?" y no "¿cuanto deslizamiento real voy a
// tener?", que solo lo contesta la plata real.
//
// UMBRAL PROPIO DE FRESCURA: 15s, no los 300s de MAX_EDAD_COTIZACION_SEG. Ese
// umbral es para decidir SI salgo —y 5 min es infinitamente mejor que 15— pero
// para registrar A QUE PRECIO sali, 5 minutos de SPX son puntos. Si no hay
// cotizacion fresca de verdad, la marca sale `confiable: false` y ese trade se
// descarta del analisis. Un trade menos no cuesta nada; un precio falso anotado
// como bueno contamina justo la conclusion que estamos tratando de sacar.
const MAX_EDAD_MARCA_SEG = 15;

// Descompone las patas en verticales {corta, larga}. Una direccional/reversion
// es un solo par; un Iron Condor son dos (el spread de puts y el de calls), y su
// credito es la suma de los dos. Se resuelve aca para que las tres familias
// compartan exactamente la misma convencion de signos.
function paresDePatas(legs) {
  if (legs?.shortSym && legs?.longSym) return [[legs.shortSym, legs.longSym]];
  if (legs?.putShortSym && legs?.putLongSym && legs?.callShortSym && legs?.callLongSym) {
    return [[legs.putShortSym, legs.putLongSym], [legs.callShortSym, legs.callLongSym]];
  }
  // Condor de DEBITO (2026-08-20). Faltaba: sus patas se llaman distinto, asi que
  // paresDePatas devolvia null, marcarPaper fallaba con "faltan las patas" y esta
  // familia quedaba sin marca de la cadena real — la unica de las cuatro.
  // Sides confirmados en placeDebitCondorOrder (src/tradier.js): outerHigh y
  // outerLow se COMPRAN, innerHigh e innerLow se VENDEN. Se arma como dos
  // verticales (corta, larga) para que el signo salga por la misma via que el
  // resto: apertura = corta al bid - larga al ask, o sea negativo = debito pagado,
  // igual que una vertical de debito.
  if (legs?.innerHighSym && legs?.outerHighSym && legs?.innerLowSym && legs?.outerLowSym) {
    return [[legs.innerHighSym, legs.outerHighSym], [legs.innerLowSym, legs.outerLowSym]];
  }
  return null;
}

async function marcarPaper(legs, lado) {
  const base = { at: new Date().toISOString(), lado, fuente: null, confiable: false };
  try {
    const pares = paresDePatas(legs);
    if (!pares) return { ...base, motivo: 'faltan las patas' };

    // Todas las patas en UNA sola llamada (2 en un vertical, 4 en el condor).
    const simbolos = pares.flat();
    const c = await cotizarPatasTasty(simbolos);
    if (!c) return { ...base, motivo: `TastyTrade no cotizo las ${simbolos.length} patas` };

    let neto = 0, netoAlMedio = 0;
    const patas = [];
    for (const [shortSym, longSym] of pares) {
      const s = c.q[shortSym], l = c.q[longSym];
      if (s?.bid == null || s?.ask == null || l?.bid == null || l?.ask == null) {
        return { ...base, fuente: 'tasty', edadSeg: c.edadSeg, motivo: 'cotizacion sin bid/ask completo' };
      }
      // apertura: vendo la corta al bid, compro la larga al ask
      // cierre:   vendo la larga al bid, recompro la corta al ask
      const n   = lado === 'apertura' ? (s.bid - l.ask)   : (l.bid - s.ask);
      const nm  = lado === 'apertura' ? (s.mark - l.mark) : (l.mark - s.mark);
      neto += n; netoAlMedio += nm;
      patas.push({ shortSym, longSym, shortBid: s.bid, shortAsk: s.ask,
                   longBid: l.bid, longAsk: l.ask, neto: +n.toFixed(2),
                   // Edad de cada pata por separado — ver cotizarPatasTasty. Es
                   // lo que permite distinguir "una pata OTM dormida" de "el feed
                   // atrasado" cuando una marca sale rechazada.
                   shortEdadSeg: s.edadSeg ?? null, longEdadSeg: l.edadSeg ?? null });
    }

    const marca = {
      ...base, fuente: 'tasty', edadSeg: c.edadSeg,
      neto: +neto.toFixed(2),
      // Cuanto costo cruzar contra marcar al medio. Es el numero que dice si
      // marcar al mid habria inflado el resultado, y cuanto — y el insumo para
      // recalibrar toleranciaDeslizamientoPct con el cruce ya aislado del atraso.
      netoAlMedio: +netoAlMedio.toFixed(2),
      patas,
    };
    marca.costoCruce = +(Math.abs(marca.netoAlMedio - marca.neto)).toFixed(2);
    // Detalle plano para el caso de un solo vertical — lo que ya leian el log y
    // los analisis previos, se conserva para no romperlos.
    if (patas.length === 1) Object.assign(marca, {
      shortBid: patas[0].shortBid, shortAsk: patas[0].shortAsk,
      longBid: patas[0].longBid, longAsk: patas[0].longAsk,
    });

    // Nombre de la pata mas vieja — para que el motivo del rechazo diga CUAL fue,
    // no solo que "algo" estaba viejo.
    const todas = patas.flatMap(p => [
      { sym: p.shortSym, edad: p.shortEdadSeg }, { sym: p.longSym, edad: p.longEdadSeg }]);
    const vieja = todas.filter(x => x.edad != null).sort((a, b) => b.edad - a.edad)[0];
    marca.pataMasVieja = vieja ? { sym: vieja.sym, edadSeg: vieja.edad } : null;

    // Una cotizacion que no se puede fechar no sirve para registrar un precio,
    // aunque si sirva para decidir una salida (ver la nota en cotizarPatasTasty).
    const sinFecha = todas.filter(x => x.edad == null);
    if (c.sinSello || sinFecha.length) {
      return { ...marca, confiable: false,
               motivo: `${sinFecha.length || 'alguna'} pata(s) sin sello de tiempo — no se puede verificar la frescura` };
    }
    if (c.edadSeg > MAX_EDAD_MARCA_SEG) {
      return { ...marca, confiable: false,
               motivo: `pata mas vieja ${vieja?.sym || '?'} con ${c.edadSeg}s, por encima del maximo ` +
                       `de ${MAX_EDAD_MARCA_SEG}s para marcar` };
    }
    return { ...marca, confiable: true };
  } catch (e) {
    // El libro nunca puede tumbar una orden real.
    return { ...base, motivo: `error: ${e.message.slice(0, 80)}` };
  }
}

// Cierra el libro paper de una ejecucion: marca la salida cruzando el spread y
// calcula el P&L propio contra la marca de apertura. Se extrajo a funcion
// (2026-08-16) porque la usan las tres familias y la logica de signos no puede
// divergir entre ellas — un signo al reves en una sola daria un P&L invertido
// que nadie notaria hasta cruzar los numeros semanas despues.
//
// Nunca lanza: el libro es medicion, no puede bloquear un cierre real.
async function cerrarLibroPaper(ex, tag) {
  try {
    const paperExit = await marcarPaper(ex.legs, 'cierre');
    ex.paperExit = paperExit;
    const entrada = ex.paperEntry;

    if (!paperExit.confiable || !entrada?.confiable) {
      ex.paperPnl = { confiable: false,
        motivo: !entrada?.confiable ? `apertura sin marca: ${entrada?.motivo || 'sin dato'}`
                                    : `cierre sin marca: ${paperExit.motivo}` };
      console.warn(`[${tag}] ⚠️ ${ex.orderId} sin P&L propio — ${ex.paperPnl.motivo}`);
      return;
    }

    const contratos = ex.contracts || 1;
    // Las dos puntas vienen con la convencion "positivo = entra plata", asi que
    // el P&L es la suma, no la resta.
    const brutoUsd = +((entrada.neto + paperExit.neto) * 100 * contratos).toFixed(2);
    // Comision de ida y vuelta, guardada junto al numero: si mañana se opera en
    // otro broker, el P&L se recalcula sin volver a mirar cotizaciones.
    const comisionRT = +((ex.commissionEstimate ?? 2.1) * 2).toFixed(2);
    ex.paperPnl = {
      bruto: brutoUsd,
      neto: +(brutoUsd - comisionRT).toFixed(2),
      comisionAsumida: comisionRT,
      contratos,
      entrada: entrada.neto, salida: paperExit.neto,
      costoCruceTotal: +((entrada.costoCruce ?? 0) + (paperExit.costoCruce ?? 0)).toFixed(2),
      confiable: true,
    };
    console.log(`[${tag}] ${ex.orderId} cerrado — entrada ${entrada.neto} / salida ${paperExit.neto} ` +
      `-> bruto $${brutoUsd}, neto $${ex.paperPnl.neto} (comision asumida $${comisionRT}).`);
  } catch (e) {
    console.warn(`[${tag}] libro paper no pudo cerrar ${ex?.orderId}: ${e.message.slice(0, 80)}`);
  }
}

// Base de precio contra la que se miden TP y SL. El fill de Tradier viene de un
// libro de hace 15 min, asi que usarlo como base hace que los umbrales
// disparen sobre un numero equivocado aunque el precio del momento se mida
// bien — el arreglo quedaria a medias. Si hay marca propia confiable, manda esa.
// Precio de entrada POR PATA segun la cadena real, para todas las posiciones que
// siguen abiertas: { [option_symbol]: precio por accion }.
//
// El libro paper guarda la marca de apertura como un neto por vertical
// (paperEntry.neto) mas el bid/ask de cada pata. La pantalla de Posiciones razona
// pata por pata (Tradier devuelve posiciones sueltas, no estructuras), asi que
// aca se desarma: la corta se VENDIO al bid y la larga se COMPRO al ask — la
// misma convencion de cruce que usa marcarPaper, no el mid.
//
// Solo se incluyen marcas confiables. Una pata sin marca queda fuera del mapa y
// la pantalla cae al cost_basis de Tradier para esa fila, marcandola como tal.
function construirEntradaRealMap() {
  const out = {};
  try {
    for (const ex of loadTradierExecutions()) {
      if (!['filled', 'submitted'].includes(ex.status)) continue;
      const p = ex.paperEntry;
      if (!p?.confiable || !Array.isArray(p.patas)) continue;
      for (const pata of p.patas) {
        if (pata.shortSym && Number.isFinite(pata.shortBid)) out[pata.shortSym] = pata.shortBid;
        if (pata.longSym  && Number.isFinite(pata.longAsk))  out[pata.longSym]  = pata.longAsk;
      }
    }
  } catch (e) {
    console.warn('[POSICIONES] No se pudo armar el mapa de entradas reales:', e.message);
  }
  return out;
}

function baseDePrecio(ex) {
  const p = ex?.paperEntry;
  if (p?.confiable && Number.isFinite(p.neto) && Math.abs(p.neto) > 0) {
    return { valor: Math.abs(p.neto), fuente: 'paper_tasty' };
  }
  if (Number.isFinite(ex?.creditReceived) && Math.abs(ex.creditReceived) > 0) {
    return { valor: Math.abs(ex.creditReceived), fuente: 'tradier_fill' };
  }
  return { valor: null, fuente: null };
}

// Elige la cotizacion mas fresca entre TastyTrade (en vivo) y Tradier (sandbox,
// diferido), con la misma logica que precioSPXFresco usa para el spot: se
// prefiere Tasty, pero si esta frizado se compara contra Tradier y gana el mas
// nuevo. Un feed congelado es exactamente el modo de falla que se quiere evitar
// —Yahoo se quedo quieto 2h44min el 2026-07-24— y no se detecta sin mirar la edad.
//
// SOLO TASTY, SIN RESPALDO (2026-08-25, directriz explicita del usuario: "los
// precios de entrada y de salida deben hacerse con la cadena de opciones reales,
// no con tradier").
//
// Antes caia a tradier.getQuotes() cuando Tasty fallaba o venia frizado, y se
// quedaba con el mas nuevo de los dos. Eso significaba que un hipo de Tasty movia
// la decision de TP/SL al libro del sandbox, que en el SPX cotiza con ~15 min de
// atraso — medido el 2026-08-25: edadCotizacionSeg ~901s en las 34 muestras del
// dia, sin una sola excepcion. Un colchon de precio calculado sobre eso protege
// de un mercado que ya no existe, que es exactamente el bug que se arreglo el
// 16-ago para la fuente principal y que el respaldo dejaba entrar por la ventana.
//
// QUE CUESTA QUITARLO: nada medible. En las 200 ejecuciones del historial hay 18
// con fuente registrada y las 18 son 'tasty', con edad MEDIANA DE 1 SEGUNDO y
// maxima de 3. El respaldo nunca decidio un solo cierre. Se quita antes de que lo
// haga, no despues.
//
// QUE PASA SI TASTY NO COTIZA: devuelve null, y cada monitor ya sabe que hacer —
// la Direccional y el Iron Condor saltean el ciclo (la posicion queda abierta,
// que es lo reversible) y la Reversion cierra a mercado sin colchon, que es su
// decision documentada ("mejor salir sin colchon que no salir": cierra por
// invalidacion de PRECIO del SPX, no por P&L del spread).
//
// Tradier sigue consultandose en otros lados, pero solo para OBSERVAR: la traza
// de checkDirectionalTPSLImpl y capturarSombraCadena comparan vivo contra
// diferido y no deciden nada. Esa distincion es la que hay que mantener.
async function cotizarPatasFresco(simbolosTradier, tag) {
  let vivo = null;
  try {
    vivo = await cotizarPatasTasty(simbolosTradier);
  } catch (e) {
    console.warn(`[${tag}] TastyTrade no cotizo las patas: ${e.message.slice(0, 60)}`);
  }
  if (vivo && vivo.edadSeg <= MAX_EDAD_COTIZACION_SEG) return vivo;

  // Ni frizada ni ausente se sustituyen por el sandbox. Se avisa con el motivo
  // exacto para que un feed congelado se vea en el log en vez de deducirse.
  console.warn(`[${tag}] ⚠️ Sin cotizacion EN VIVO de TastyTrade ` +
    `(${vivo ? `frizada, ${vivo.edadSeg}s > ${MAX_EDAD_COTIZACION_SEG}s` : 'sin dato'}). ` +
    `No se cae a Tradier: el precio se decide con la cadena real o no se decide.`);
  return null;
}

// Devuelve cuanto vale el spread segun la cadena EN VIVO. Es la mitad "verdad"
// de la comparacion contra Tradier, que en el sandbox cotiza con ~15 min de atraso.
//
// 2026-08-11 — POR QUE CAMBIO DE FUENTE:
//
// Esto llamaba a tt.getGreeks(), que pega a `/market-data/options`. Esa ruta NO
// EXISTE en la API de TastyTrade: devuelve 404. Y como getGreeks se traga el
// error con un catch vacio y cae a Black-Scholes, el 404 nunca se vio. Al caer al
// modelo, el src dejaba de ser 'tt' y esta funcion devolvia null — correctamente,
// porque comparar Tradier contra un modelo no responde la pregunta.
//
// Resultado: cierreVivo y trazaCadena quedaron vacios en las 158 ejecuciones. La
// funcion "andaba" (no tiraba error, devolvia null) y por eso nadie lo noto.
//
// La fuente buena ya estaba en casa: /api/option-chain/SPX es la misma cadena de
// TastyTrade que usa capturarSombraCadena, y esa SI viene funcionando — las 30
// muestras del 11-ago en sombra_cadenas.json salieron de ahi. Se usa esa y punto.
//
// A proposito NO se arregla getGreeks en este cambio. Lo usa tambien /api/overview,
// que es la bitacora de la cuenta REAL (La Rueda): hoy muestra griegas modeladas
// creyendo que son de mercado, lo cual es un defecto propio y merece su commit y su
// validacion aparte. Mezclar las dos bitacoras en un mismo cambio es justo lo que
// el usuario pidio evitar.
async function valorSpreadTasty(shortSym, longSym, expiry, tipo, shortStrike, longStrike) {
  // Se aceptan los datos ya desarmados; si no vienen, se sacan del simbolo OCC.
  if (!expiry || !tipo || shortStrike == null || longStrike == null) {
    const desarmar = (sim) => {
      const m = String(sim || '').match(/^[A-Z]+(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
      return m ? { expiry: `20${m[1]}-${m[2]}-${m[3]}`, tipo: m[4], strike: Number(m[5]) / 1000 } : null;
    };
    const s = desarmar(shortSym), l = desarmar(longSym);
    if (!s || !l) return null;
    expiry = s.expiry; tipo = s.tipo; shortStrike = s.strike; longStrike = l.strike;
  }
  // 2026-08-16 — se pedia la cadena ENTERA del vencimiento (271 strikes = 11 lotes
  // de /market-data) para leer dos marks. Corriendo dentro de un monitor cada 15-30s
  // eso es carisimo y sin motivo: cotizarPatasTasty pide los dos simbolos y ya.
  try {
    const sT = tradier.buildOccSymbol('SPXW', expiry, tipo, shortStrike);
    const lT = tradier.buildOccSymbol('SPXW', expiry, tipo, longStrike);
    const r = await cotizarPatasTasty([sT, lT]);
    if (!r) return null;
    const ms = r.q[sT].mark, ml = r.q[lT].mark;
    return { corto: +ms.toFixed(2), largo: +ml.toFixed(2), neto: +(ms - ml).toFixed(2) };
  } catch (e) {
    return null;
  }
}

async function checkDirectionalTPSLImpl() {
  lastDirectionalTPSLRun = Date.now(); // heartbeat para el watchdog — ver checkDirectionalMonitorHealth
  try {
    const executions = loadTradierExecutions();
    // Las 4 verticales direccionales (credito + debito, agregado 2026-07-08) — ver
    // isCredit mas abajo para la bifurcacion de la formula de P&L.
    const abiertas = executions.filter(e =>
      ['BULL_PUT_SPREAD', 'BEAR_CALL_SPREAD', 'BULL_CALL_SPREAD', 'BEAR_PUT_SPREAD'].includes(e.strategy) &&
      e.strategyFamily !== 'REVERSION' && // Alejamiento de SMA tiene su propio monitor (checkAlejamientoSMATPSL) — cierra por precio, no por % de credito
      (e.status === 'submitted' || e.status === 'filled')
    );
    if (!abiertas.length) return;

    // Precio actual del SPX — para el gatillo tecnico (Fractal 15m / POC), igual
    // de liviano que el que usa checkAlejamientoSMATPSLImpl, reusado para todas
    // las ejecuciones abiertas de este ciclo (normalmente solo hay una).
    // Antes se leia Yahoo directo, sin mirar si el dato era de ahora. Con un
    // precio viejo un TECHNICAL_STOP se dispara sobre un nivel que el mercado
    // ya no tiene — y Yahoo demostro congelarse 2h44min el 2026-07-24. Si no
    // hay precio fresco no se inventa uno: queda null y el gatillo tecnico se
    // salta este ciclo (el stop economico, que sale de las cotizaciones de las
    // patas, sigue funcionando igual).
    const spot = await precioSPXFresco({ rapido: true });
    const spxPriceActual = (spot && spot.edadSeg <= MAX_EDAD_SPOT_SEG) ? spot.price : null;
    if (!spxPriceActual) avisarSpotNoFiable('DIR-TPSL', spot);
    else spotOk('DIR-TPSL');

    let cambios = false;
    for (const ex of abiertas) {
      // 1. Confirmar fill si aun no se confirmo
      if (ex.status === 'submitted') {
        const order = await tradier.getOrder(ex.orderId);
        if (order) {
          const fillCheck = verificarFillPorPata(order, ex.contracts);
          if (fillCheck.completo) {
            ex.status = 'filled';
            ex.entryFillPrice = order.avg_fill_price || null;
            ex.creditReceived = ex.entryFillPrice != null ? Math.abs(parseFloat(ex.entryFillPrice)) : null;
            ex.filledAt = new Date().toISOString();
            cambios = true;
            console.log(`[Tradier-DIR-TPSL] Orden ${ex.orderId} llenada — crédito recibido: $${ex.creditReceived}`);
          } else if (fillCheck.parcial) {
            console.error(`[Tradier-DIR-TPSL] 🚨 Fill parcial/desbalanceado en orden ${ex.orderId}.`);
            if (IS_PRODUCTION) {
              const cerradas = await aplanarPatasParciales(fillCheck.detalle, 'SPXW');
              ex.status      = 'closed_emergency_partial';
              ex.closedAt    = new Date().toISOString();
              ex.closeReason = 'PARTIAL_FILL_EMERGENCY';
              ex.pnlSource   = 'emergencia_fill_parcial';
              ex.notes       = `Fill parcial — patas cerradas de emergencia: ${cerradas.join(', ') || 'ninguna (fallo el cierre)'}`;
              cambios = true;
            } else {
              console.log(`[Tradier-DIR-TPSL] (local, no ejecuta) detectaría fill parcial en orden ${ex.orderId}.`);
            }
          } else if (await verificarAperturaAtascada(ex, order, 'Tradier-DIR-TPSL')) {
            cambios = true;
          }
        }
        continue;
      }

      if (ex.creditReceived == null) continue;

      // Fix 2026-07-15 — bug real encontrado ese día (orden 35199549, 12:16pm):
      // este monitor corre cada 30s, y al mandar la orden de cierre NO marca la
      // ejecución de forma que el siguiente ciclo sepa que ya hay un cierre en
      // curso (a propósito se deja 'filled' para que la reconciliación pasiva
      // traiga el P&L real — ver comentario más abajo). Sin este freno, si la
      // orden de cierre no se llena al instante, 30s después las condiciones de
      // TP/SL/stop técnico siguen cumpliéndose y el monitor manda OTRA orden de
      // cierre sin cancelar la anterior — pasó 9 veces seguidas en ~4.5 min ese
      // día, apilando órdenes mientras el precio se movía, y terminó cerrando
      // con solo $20 de P&L real pese a que el estimado antes de cada intento
      // rondaba $280-430. Ahora, si ya se mandó un cierre hace menos de
      // CLOSE_ORDER_COOLDOWN_MS, se salta esta ejecución sin re-evaluar ni
      // reenviar nada — le da tiempo a esa orden de llenarse (o a la
      // reconciliación pasiva de detectar que la posición ya no existe) antes
      // de intentar de nuevo.
      //
      // El cooldown solo espacia los reintentos: no detecta que el cierre haya
      // sido RECHAZADO, y ahi esperar no arregla nada. Eso lo cubre
      // verificarCierreAnterior (2026-08-13) — va antes del cooldown porque un
      // rechazo confirmado ya no es una orden viva que haya que respetar.
      // La demo de TastyTrade (2026-11-09) cierra en el acto: no hay orden de cierre viva que verificar ni rechazos
      // del broker que frenar.
      if (!esDemoTasty(ex)) {
        if (await verificarCierreAnterior(ex, 'Tradier-DIR-TPSL')) cambios = true;
        if (await frenoDeCierre(ex, 'Tradier-DIR-TPSL')) { cambios = true; continue; }
      }

      const CLOSE_ORDER_COOLDOWN_MS = 2 * 60 * 1000;
      if (ex.closeOrderSentAt && (Date.now() - new Date(ex.closeOrderSentAt).getTime()) < CLOSE_ORDER_COOLDOWN_MS) {
        continue;
      }

      const shortSym = ex.legs?.shortSym, longSym = ex.legs?.longSym;
      if (!shortSym || !longSym) continue;

      // EN VIVO (TastyTrade), no el sandbox diferido — ver cotizarPatasFresco.
      const cot = await cotizarPatasFresco([shortSym, longSym], 'Tradier-DIR-TPSL');
      if (!cot) {
        console.warn(`[Tradier-DIR-TPSL] Cotizaciones incompletas para ${ex.orderId}, se salta este ciclo.`);
        continue;
      }
      const q = { [shortSym]: cot.q[shortSym].mark, [longSym]: cot.q[longSym].mark };
      ex.fuenteCotizacionTPSL   = cot.fuente;
      ex.edadCotizacionTPSLSeg  = cot.edadSeg;

      // Traza: lo que decide (arriba) contra lo que ve el sandbox. Se invirtio el
      // sentido el 2026-08-16 — antes decidia Tradier y Tasty era la observacion;
      // ahora decide Tasty y Tradier es la observacion. `d` sigue significando lo
      // mismo (vivo - diferido), asi que las trazas viejas y nuevas son comparables.
      // Puramente observacional: va en su propio try y no decide nada.
      // En la demo de TastyTrade no hay sandbox con el que comparar: no se le pregunta a Tradier.
      if (!esDemoTasty(ex)) try {
        const qt = await tradier.getQuotes([shortSym, longSym]);
        const m = {};
        qt.forEach(x => { m[x.symbol] = x.mark; });
        if (m[shortSym] != null && m[longSym] != null) {
          const netoTradier = +(m[shortSym] - m[longSym]).toFixed(2);
          const netoVivo    = +(q[shortSym] - q[longSym]).toFixed(2);
          if (!Array.isArray(ex.trazaCadena)) ex.trazaCadena = [];
          ex.trazaCadena.push({
            t:  new Date().toISOString(),
            tr: netoTradier,        // el sandbox, diferido
            ty: netoVivo,           // lo mismo, en vivo — y con esto se decide
            d:  +(netoVivo - netoTradier).toFixed(2),
            f:  cot.fuente,
          });
          // Un trade de sesion completa a 30s son ~700 puntos; con 400 alcanza
          // para reconstruir la curva sin inflar el archivo de ejecuciones.
          if (ex.trazaCadena.length > 400) ex.trazaCadena = ex.trazaCadena.slice(-400);
        }
      } catch (eTz) { /* medir nunca puede tumbar el monitor */ }

      // isCredit indefinido (ejecuciones viejas, previas a este campo) = credito,
      // que es lo unico que existia antes del soporte a debito (2026-07-08).
      const esCredito = ex.isCredit !== false;
      let pnlActual, cerrarPor = null;

      // Invalidacion tecnica (playbook Alejandro, agregado 2026-07-09): si el
      // precio rompe el Fractal 15m o el POC de sesion EN CONTRA de la direccion,
      // la razon tecnica por la que se entro deja de existir — se sale de inmediato,
      // incluso si no se tocaron los umbrales economicos de TP/SL. Ambos niveles se
      // congelaron al momento de entrar (ex.fractalLevel/ex.pocLevel); null en
      // ejecuciones previas a este cambio, o si no habia suficiente historial de
      // fractales/volumen en el momento de la senal — en ese caso simplemente no
      // hay gatillo tecnico disponible para esa ejecucion.
      if (spxPriceActual != null) {
        const esAlcista = ex.direction === 'BULLISH';
        const rompioFractal = ex.fractalLevel != null && (esAlcista ? spxPriceActual < ex.fractalLevel : spxPriceActual > ex.fractalLevel);
        const rompioPOC     = ex.pocLevel     != null && (esAlcista ? spxPriceActual < ex.pocLevel     : spxPriceActual > ex.pocLevel);
        if (rompioFractal || rompioPOC) {
          cerrarPor = 'TECHNICAL_STOP';
          console.log(`[Tradier-DIR-TPSL] ⚠️ Invalidación técnica en ${ex.orderId} — precio ${spxPriceActual} rompió ${rompioFractal ? `Fractal 15m (${ex.fractalLevel})` : ''}${rompioFractal && rompioPOC ? ' y ' : ''}${rompioPOC ? `POC (${ex.pocLevel})` : ''}`);
        }
      }

      // Base de precio para TP/SL y P&L (2026-08-16). Antes era siempre
      // ex.creditReceived — el fill de Tradier, que sale de un libro de hace 15
      // min. Medir el valor de AHORA bien (que es lo que ya hace cotizarPatasFresco)
      // contra una base equivocada deja el arreglo a medias: los umbrales siguen
      // disparando sobre un numero que nunca existio. Si hay marca propia
      // confiable, esa manda; si no, se cae al fill de Tradier como antes.
      const base = baseDePrecio(ex);
      const precioBase = base.valor;
      if (base.fuente === 'tradier_fill' && ex.paperEntry && !ex.paperEntry.confiable) {
        console.warn(`[PAPER] ${ex.orderId}: TP/SL sobre el fill de Tradier (sin marca confiable al abrir) — ` +
          `el resultado de este trade no es comparable.`);
      }

      // Foto del gatillo (2026-08-19). El monitor de salida no dejaba NINGUN
      // rastro: cuando disparaba un TP no quedaba con que precio lo hizo, contra
      // que base, ni de donde salio la cotizacion. El 19-ago un cierre etiquetado
      // TP salio en -$45 y no se pudo explicar -- la base era el libro paper
      // (3.15) y no el fill de Tradier (3.90), pero el valor que vio el gatillo se
      // perdio. Esto lo conserva para que el proximo caso se resuelva mirando.
      const dbg = { base: precioBase, baseFuente: base.fuente, esCredito,
                    cotFuente: q?.fuente ?? null, cotEdadSeg: q?.edadSeg ?? null };

      if (cerrarPor) {
        // Ya hay motivo de cierre (tecnico) — igual se necesita pnlActual para el
        // registro, calculado con la misma formula de siempre segun credito/debito.
        const costoDeCerrar = q[shortSym] - q[longSym];
        pnlActual = esCredito ? (precioBase - costoDeCerrar) : ((q[longSym] - q[shortSym]) - precioBase);
        dbg.valorVisto = esCredito ? costoDeCerrar : (q[longSym] - q[shortSym]);
      } else if (esCredito) {
        // Costo de cerrar ahora = recomprar la corta - vender la larga
        const costoDeCerrar = q[shortSym] - q[longSym];
        pnlActual = precioBase - costoDeCerrar;
        const tpUmbral      = precioBase * ((ex.tpPct || 30) / 100);
        const slCostoUmbral = precioBase * (ex.slMult || 1.5);
        dbg.valorVisto = costoDeCerrar; dbg.tpUmbral = tpUmbral; dbg.slUmbral = slCostoUmbral;
        if (pnlActual >= tpUmbral) cerrarPor = 'TP';
        else if (costoDeCerrar >= slCostoUmbral) cerrarPor = 'SL';
      } else {
        // Debito: valor actual de la posicion = vender la larga - recomprar la corta
        // (mismo par de cotizaciones, restado al reves porque acá se es largo la
        // pata "long" y corto la "short", no al reves como en credito). P&L = valor
        // actual menos lo pagado. El riesgo maximo ya es 100% de lo pagado, por eso
        // el SL se expresa como % perdido, no como un multiplicador.
        const valorActual = q[longSym] - q[shortSym];
        pnlActual = valorActual - precioBase; // precioBase duplica aca como "debito pagado"
        const tpUmbral = precioBase * ((ex.debitTpPct ?? 50) / 100);
        const slUmbral = precioBase * ((ex.debitSlPct ?? 50) / 100);
        dbg.valorVisto = valorActual;
        dbg.tpUmbral = precioBase + tpUmbral;   // el valor al que hay que vender
        dbg.slUmbral = precioBase - slUmbral;
        if (pnlActual >= tpUmbral) cerrarPor = 'TP';
        else if (pnlActual <= -slUmbral) cerrarPor = 'SL';
      }
      dbg.pnlVisto = pnlActual;

      // ── Trailing en modo SOMBRA — sobre PUNTOS de SPX ───────────────────
      // Registra que habria hecho un trailing, SIN ejecutarlo.
      //
      // Se mide en PUNTOS DEL SUBYACENTE y no en % de la prima (decision del
      // usuario, 2026-08-04): en 0DTE el theta mueve el valor del spread aunque
      // el SPX no se mueva, asi que un trailing sobre la prima se contamina con
      // el paso del tiempo. El precio del indice es limpio. Ademas todo el
      // analisis que sostiene estos parametros se hizo en puntos.
      //
      // Colchon = 2.5x ATR de 2m. Sale de medir 6 reglas distintas sobre las 9
      // entradas direccionales del mentor: fue la mejor de las que protegen
      // (23.7 pts/trade contra 9.0 del TP actual del 30%). Va en ATR y no en
      // puntos fijos por la misma razon que el umbral del gatillo: la
      // profundidad util cambia con la volatilidad del momento.
      //
      // Por que NO se usa la EMA10 como piso, que seria lo intuitivo: resulto la
      // regla MAS floja de las seis (17.1 pts). Tiene sentido — es justo la
      // linea que el gatillo de entrada considera una visita sana del precio, asi
      // que usarla de salida seria cerrar en cada retroceso normal.
      //
      // Activacion a +10 pts: por debajo de eso el trailing no existe y solo
      // protege el stop de siempre. Evita que el ruido saque una posicion apenas
      // pasa a verde.
      try {
        const atrEntrada = ex.entryAtr2m;
        if (spxPriceActual != null && ex.entrySpx != null && atrEntrada > 0) {
          const esAlcistaTrail = ex.direction === 'BULLISH';
          const favPts = esAlcistaTrail ? (spxPriceActual - ex.entrySpx) : (ex.entrySpx - spxPriceActual);
          const sh = ex.shadowTrail || (ex.shadowTrail = {
            base: 'puntos_spx', activaPts: 10, colchonATR: 2.5,
            atrEntrada: +atrEntrada.toFixed(2), picoPts: -Infinity, disparo: null, ciclos: 0,
          });
          sh.ciclos++;
          if (favPts > sh.picoPts) sh.picoPts = +favPts.toFixed(2);
          const piso = sh.picoPts - sh.colchonATR * atrEntrada;
          if (!sh.disparo && sh.picoPts >= sh.activaPts && favPts <= piso) {
            sh.disparo = {
              ts: new Date().toISOString(),
              picoPts: sh.picoPts,
              favPts: +favPts.toFixed(2),
              pisoPts: +piso.toFixed(2),
              spx: spxPriceActual,
              pnlEstimado: +(pnlActual * 100 * (ex.contracts || 1)).toFixed(2),
            };
            cambios = true;
            console.log(`[SOMBRA-TRAIL] ${ex.orderId}: el trailing habria salido acá — pico +${sh.picoPts} pts, ahora +${favPts.toFixed(1)} pts (piso ${piso.toFixed(1)}), P&L estimado $${sh.disparo.pnlEstimado}`);
          }
        }
      } catch(e) { /* la sombra jamas debe romper el monitor real */ }

      // CLIC_TV (2026-10-12, decision de Guillermo): sin TP/SL ni stop tecnico. Sale cuando el queda sin
      // posicion en TradingView (cierreClicPedido) o, como seguro, 30 min antes del cierre del mercado.
      if (ex.strategyFamily === 'CLIC_TV') cerrarPor = ex.cierreClicPedido ? 'CIERRE_CLIC_TV' : null;
      // IRONBALLS (2026-11-01): mismo criterio que CLIC_TV — las alertas de Pipe no traen TP ni SL,
      // sale cuando llega su "⚠️ CLOSED" (cierreIronPedido). Seguro: 15:30 SOLO el dia del vencimiento
      // (un 1DTE o un swing de varios dias no se cierra a las 15:30 del dia en que entro).
      if (ex.strategyFamily === 'IRONBALLS') {
        cerrarPor = ex.cierreIronPedido ? 'CIERRE_IRONBALLS'
          : (ex.expiry && ex.expiry <= calendario.fechaET() && debeForzarCierrePorHorario({ ...ex, expType: '0DTE' })
              ? 'CIERRE_PRE_CLOSE_30MIN' : null);
      }
      if (!cerrarPor && ex.strategyFamily !== 'IRONBALLS' && debeForzarCierrePorHorario(ex)) {
        cerrarPor = 'CIERRE_PRE_CLOSE_30MIN';
        console.log(`[Tradier-DIR-TPSL] ⏰ Cierre forzado por horario (30 min antes del cierre) — orden ${ex.orderId}`);
      }
      if (!cerrarPor) continue;

      if (!IS_PRODUCTION) {
        console.log(`[Tradier-DIR-TPSL] (local, no ejecuta) tocaría cerrar por ${cerrarPor} — orden ${ex.orderId}.`);
        continue;
      }

      // ── Cierre en la demo de TastyTrade (2026-11-09) ──────────────────────
      // Marca de salida cruzando el spread + dry-run de cierre (comisiones reales). Queda cerrado en el acto, con
      // su P&L: no hay orden en ningun broker que esperar ni conciliar.
      if (esDemoTasty(ex)) {
        try {
          const rc = await ejecutorTasty.cerrarDemo({ legs: ex.legs, contratos: ex.contracts,
            credito: esCredito, feesApertura: ex.feesApertura ?? null });
          if (!rc.ok) {
            console.warn(`[DEMO-TASTY] ${ex.id}: no se pudo cerrar por ${cerrarPor} (${rc.motivo}) — se reintenta en el próximo ciclo.`);
            continue;
          }
          ex.triggerCierre = { ...dbg, motivo: cerrarPor, at: new Date().toISOString() };
          sellarCierre(ex, cerrarPor, 'DEMO-TASTY');
          Object.assign(ex, asentarCierreDemo(ex, rc));
          logStrategyEvent({
            strategyFamily: ex.strategyFamily || 'TENDENCIA', stage: 'CIERRE_DISPARADO', passed: true,
            reason: `${cerrarPor} en ${ex.id} (demo TastyTrade): valor visto ${dbg.valorVisto?.toFixed?.(2) ?? '?'} ` +
                    `contra base ${dbg.base ?? '?'} | salida ${rc.precio} cruzando | P&L $${ex.paperPnl?.bruto ?? '?'} bruto` +
                    `${rc.feesEstimadas ? ' (comision de cierre estimada: el dry-run fallo)' : ''}`,
            snapshot: ex.triggerCierre,
          });
          cambios = true;
          console.log(`[DEMO-TASTY] ✅ ${ex.id} cerrado por ${cerrarPor}: entrada ${ex.paperEntry?.neto} / salida ${rc.marca?.neto} ` +
            `-> bruto $${ex.paperPnl?.bruto ?? '?'}, neto $${ex.paperPnl?.neto ?? '?'} (comisiones $${ex.paperPnl?.comisionAsumida ?? '?'})`);
        } catch (eDemo) {
          console.error(`[DEMO-TASTY] ❌ Error cerrando ${ex.id}:`, eDemo.message);
        }
        continue;
      }

      try {
        // Proteccion de precio al cerrar (2026-07-20, ver nota junto a closeSpreadOrder
        // en src/tradier.js) — netValue usa la misma convencion en credito y debito:
        // q[longSym]-q[shortSym] (positivo = credito, negativo = debito), consistente
        // con costoDeCerrar/valorActual ya calculados arriba para decidir TP/SL.
        //
        // Fix real 2026-07-28 (bug encontrado revisando 4 BEAR_PUT_SPREAD del 2026-07-23
        // que perdieron 1.4x-2x el debito pagado, imposible en un vertical de debito —
        // el valor de una vertical SIEMPRE esta acotado entre 0 y el ancho, cerrarla NUNCA
        // deberia costar mas de lo ya pagado): un vertical de DEBITO cerca de agotarse
        // (ej. tras un TECHNICAL_STOP, tesis invalidada, valor cayendo hacia 0) puede
        // tener netValueAlCerrar positivo pero MENOR que bufferPts (ej. $0.30 de valor,
        // buffer de $1.00) — sin este piso, `netValueAlCerrar - bufferPts` da NEGATIVO
        // (ej. -$0.70), y closeSpreadOrder() interpreta cualquier valor negativo como
        // "estoy dispuesto a PAGAR para cerrar" (type:'debit') en vez de "acepto hasta
        // $0 de credito" — pedirle al mercado un debito adicional para cerrar una
        // posicion que ya deberia cerrar por credito (aunque sea minimo) es exactamente
        // al reves de la proteccion que se queria dar. Ahora, si netValueAlCerrar ya era
        // >=0 (spread de debito cerrando en su regimen normal, credito/breakeven), el
        // piso nunca cruza a debito — se limita a 0 en vez de volverse negativo. Si
        // netValueAlCerrar es negativo (spread de CREDITO que cuesta dinero cerrar, el
        // caso ya bien probado), el comportamiento no cambia.
        const bufferPts = (loadSPXConfig().trading || {}).closeSlippageBufferPts ?? 1.0;
        const netValueAlCerrar = q[longSym] - q[shortSym];
        const worstNetPriceDir = netValueAlCerrar >= 0
          ? Math.max(netValueAlCerrar - bufferPts, 0)
          : netValueAlCerrar - bufferPts;
        // Libera las patas antes de reintentar: una orden fantasma del sandbox
        // (padre 'open' con patas 'filled') hace que el broker RECHACE todo
        // cierre nuevo sobre esas mismas patas — ver cancelarOrdenesVivasDeLasPatas.
        await cancelarOrdenesVivasDeLasPatas(ex);
        const closeResultDir = await tradier.closeSpreadOrder({
          strategy:       ex.strategy,
          underlyingRoot: 'SPXW',
          expiry:         ex.expiry,
          shortStrike:    ex.strikes.shortStrike,
          longStrike:     ex.strikes.longStrike,
          quantity:       ex.contracts,
          worstNetPrice:  worstNetPriceDir,
        });
        // Guardar el orderId de cierre (2026-07-27, ver resolverPnlDesdeOrdenes) —
        // permite calcular el P&L real desde los fills reales en vez de /gainloss.
        ex.closeOrderId = closeResultDir?.orderId ?? null;

        // VALOR REAL AL CERRAR (2026-08-11, pedido del usuario para decidir si
        // pasa a cuenta real). Se congela cuanto valia el spread segun
        // TastyTrade —en vivo— en el mismo instante en que se mando el cierre.
        //
        // El P&L que reporta Tradier es real y no se toca: es el que ocurrio en
        // el sandbox. Este campo responde otra pregunta, la que importa para la
        // decision: "¿cuanto habria cerrado con la cadena on line?". La
        // diferencia entre los dos es, en dolares, lo que cuesta el retraso.
        try {
          const vtCierre = await valorSpreadTasty(ex.legs?.shortSym, ex.legs?.longSym);
          if (vtCierre) {
            const contratos = ex.contracts || 1;
            const esCredito = ex.isCredit !== false;
            const prima = Math.abs(ex.creditReceived ?? ex.entryFillPrice ?? 0);
            // Credito: se gana lo que NO hay que pagar para recomprar.
            // Debito: se gana lo que vale de mas al vender.
            const pnlVivo = esCredito
              ? (prima - vtCierre.neto) * 100 * contratos
              : (Math.abs(vtCierre.neto) - prima) * 100 * contratos;
            ex.cierreVivo = {
              at: new Date().toISOString(),
              netoTasty: vtCierre.neto,
              pnlSiFueraEnVivo: +pnlVivo.toFixed(2),
              fuente: 'tastytrade',
            };
            console.log(`[DIR-TPSL] cierre — Tradier decide con ${ex.legs?.shortSym}; ` +
              `valor en vivo (Tasty) ${vtCierre.neto} -> P&L teorico $${pnlVivo.toFixed(2)}`);
          }
        } catch (eCv) { /* observacional: nunca bloquea el cierre */ }

        // Cierre del libro paper — ver cerrarLibroPaper. Ojo con la diferencia
        // contra `cierreVivo` de arriba: aquel usa MIDs y la prima del fill de
        // Tradier, sirve como referencia optimista. El numero para evaluar el
        // algoritmo es el del libro.
        await cerrarLibroPaper(ex, 'PAPER-DIR');

        // Mismo fix que checkIronCondorTPSLImpl (2026-07-10, ver comentario ahí para el
        // caso real que lo motivó): NO marcar status='closed' ni grabar pnl acá — se deja
        // 'filled' a propósito para que checkTradierExecutions (reconciliación pasiva,
        // cada 5 min) traiga el P&L REAL desde tradier.getClosedPnl en vez de confiar en
        // la cotización de antes de cerrar (que solo sirve para decidir el trigger).
        // Queda la foto del gatillo, en el registro y en el log de estrategia.
        // Sin esto un cierre solo dejaba su etiqueta, y una etiqueta sin el precio
        // que la produjo no se puede auditar (ver el caso del 19-ago).
        ex.triggerCierre = { ...dbg, motivo: cerrarPor, at: new Date().toISOString() };
        logStrategyEvent({
          strategyFamily: 'TENDENCIA', stage: 'CIERRE_DISPARADO', passed: true,
          reason: `${cerrarPor} en ${ex.orderId}: valor visto ${dbg.valorVisto?.toFixed?.(2) ?? '?'} ` +
                  `contra base ${dbg.base ?? '?'} (${dbg.baseFuente ?? '?'})` +
                  (dbg.tpUmbral != null ? ` | umbral TP ${Number(dbg.tpUmbral).toFixed(2)}` : '') +
                  ` | P&L estimado $${(pnlActual * 100 * (ex.contracts || 1)).toFixed(2)}`,
          snapshot: ex.triggerCierre,
        });

        sellarCierre(ex, cerrarPor, 'Tradier-DIR-TPSL');
        ex.closeOrderSentAt = new Date().toISOString(); // ver CLOSE_ORDER_COOLDOWN_MS arriba
        cambios = true;
        console.log(`[Tradier-DIR-TPSL] Orden de cierre enviada por ${cerrarPor} — P&L real pendiente (lo completa la reconciliación pasiva en ≤5 min; estimado pre-cierre habia sido $${(pnlActual*100*ex.contracts).toFixed(2)}).`);
      } catch(e) {
        console.error(`[Tradier-DIR-TPSL] ❌ Error cerrando ${ex.orderId}:`, e.message);
      }
    }

    if (cambios) saveTradierExecutions(executions);
  } catch(e) {
    console.error('[Tradier-DIR-TPSL] Error:', e.message);
  }
}
cicloDeTrading(checkDirectionalTPSL, 30 * 1000); // 90s->30s (2026-07-09): estas son operaciones de scalping 0DTE, reaccionar mas rapido reduce (no elimina) la carrera contra un cierre manual

// ── Watchdog del monitor direccional (2026-07-09) — Tradier no soporta OTOCO/bracket
// nativo sobre spreads multi-pata (el segundo/tercer leg de un OTOCO debe compartir
// el mismo option_symbol, no sirve para una vertical de 2 patas distintas) — asi que
// la unica proteccion real depende de que este proceso siga vivo y corriendo cada 30s.
// Este watchdog no reemplaza esa proteccion, solo avisa si se cayo, para no descubrirlo
// tarde: si hay una posicion direccional abierta y el monitor lleva mas de 3 minutos
// sin correr (deberia correr cada 30s), manda una alerta ntfy — una sola vez por caida,
// se resetea sola cuando el monitor vuelve a correr.
let lastDirectionalTPSLRun = Date.now();
let directionalMonitorAlertSent = false;
const DIRECTIONAL_MONITOR_STALL_MS = 3 * 60 * 1000;
async function checkDirectionalMonitorHealth() {
  if (!isMarketHours()) return;
  const stalled = Date.now() - lastDirectionalTPSLRun > DIRECTIONAL_MONITOR_STALL_MS;
  if (!stalled) { directionalMonitorAlertSent = false; return; }
  if (directionalMonitorAlertSent) return;
  const executions = loadTradierExecutions();
  const hayAbiertaDirectional = executions.some(e =>
    ['BULL_PUT_SPREAD', 'BEAR_CALL_SPREAD', 'BULL_CALL_SPREAD', 'BEAR_PUT_SPREAD'].includes(e.strategy) &&
    e.strategyFamily !== 'REVERSION' &&
    (e.status === 'submitted' || e.status === 'filled')
  );
  if (!hayAbiertaDirectional) return; // sin posicion en riesgo, un monitor caido no es urgente
  directionalMonitorAlertSent = true;
  const minsSinCorrer = Math.round((Date.now() - lastDirectionalTPSLRun) / 60000);
  console.error(`[MONITOR-WATCHDOG] 🚨 checkDirectionalTPSL lleva ${minsSinCorrer} min sin correr, con posicion abierta.`);
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': '🚨 Monitor direccional caído', 'Priority': 'urgent', 'Tags': 'warning,rotating_light', 'Content-Type': 'text/plain' },
      body: `El monitor de TP/SL direccional lleva ${minsSinCorrer} min sin correr, con una posición abierta sin protección activa. Revisar el servidor / Railway.`,
    });
  } catch(e) { console.error('[MONITOR-WATCHDOG] Error enviando ntfy:', e.message); }
}
cicloDeTrading(checkDirectionalMonitorHealth, 60 * 1000);

// ── Vigilante de estrategias inactivas (2026-08-10) ──────────────────────
//
// A pedido del usuario: "si una de las estrategias no esta activa necesito que
// me lo reportes por ntfy".
//
// El 10-ago las tres estrategias corrieron el dia entero con el respaldo de
// Yahoo porque el daemon nunca conecto, y la unica señal fue un campo en un
// JSON. Y el 1DTE genero su primera señal historica y la orden reboto, sin que
// nada en el strategy log lo delatara. Los dos casos comparten la forma: el
// sistema sigue en pie, parece sano, y no esta haciendo lo que uno cree.
//
// Se vigilan tres cosas distintas, porque "inactiva" significa tres cosas:
//   1. APAGADA    — tradierAutoExecute en false: genera señales y no ejecuta
//   2. MUDA       — dentro de su ventana y sin evaluar hace rato: el timer murio
//   3. A CIEGAS   — evaluando, pero con Sigma caido: decide con el respaldo
//
// Un solo aviso por estrategia y por motivo mientras dure; se rearma al volver
// a la normalidad. Sin eso, un problema de tres horas manda 180 notificaciones
// y el usuario las silencia — que es peor que no avisar.
const _vigAvisado = new Map();

// Minuto ET en que empezo la ventana que esta corriendo ahora, retrocediendo
// mientras classifyWindow siga devolviendo la misma etiqueta. Se calcula en vez
// de escribirse para que no vuelva a haber dos copias del mismo horario: la
// unica fuente sigue siendo classifyWindow.
function inicioDeVentana(mins, etiqueta) {
  let i = mins;
  while (i > 0 && classifyWindow(i - 1) === etiqueta) i--;
  return i;
}

async function vigilarEstrategias() {
  try {
    if (!isMarketHours()) { _vigAvisado.clear(); return; }
    const et = getETHour();
    const mins = et.hour * 60 + et.min;
    const cfg = loadSPXConfig();
    const t = cfg.trading || {};

    // LA VENTANA DEL IC NO SE ESCRIBE ACA (2026-08-20, falso positivo diario).
    //
    // Estaba puesta a mano como 9:30-14:30 con el argumento de que "el IC 0DTE no
    // tiene ventana horaria". Lo tiene: checkIronCondor arranca con
    // classifyWindow y solo corre en IC_FAVORABLE (10:00-13:00) y CIERRE_1DTE
    // (15:45-15:52). Medido en el log del 17, 18, 19 y 20 de agosto: la primera
    // evaluacion de NEUTRAL cae a las 10:03 los cuatro dias, y la ultima del
    // tramo 0DTE a las 13:00.
    //
    // O sea que el vigilante reclamaba en dos franjas donde no habia nada roto:
    //   9:42 -> 10:03  (~21 min) la estrategia todavia no abrio su ventana
    //   13:12 -> 14:30 (~78 min) ya la cerro
    // Un "Estrategia inactiva: Iron Condor" cada manana y otro cada tarde, todos
    // los dias. El de la tarde dura 78 minutos, que es exactamente la queja:
    // avisos de inactividad "durante mucho tiempo".
    //
    // El bug de fondo fue escribir la ventana DOS VECES. Ahora se deriva de
    // classifyWindow, que es de donde la lee la estrategia: si alguien mueve la
    // ventana, el vigilante la sigue solo.
    const ventanaIC = classifyWindow(mins);
    const icEnVentana = ventanaIC === 'IC_FAVORABLE' || ventanaIC === 'CIERRE_1DTE';

    const estrategias = [
      { nom: 'Reversión',    fam: 'REVERSION',  activa: mins >= 585 && mins < 780, desde: 585,
        exec: (t.smaReversion || {}).tradierAutoExecute },
      { nom: 'Direccional',  fam: 'TENDENCIA',  activa: mins >= 585 && mins < 840, desde: 585,
        exec: t.tradierAutoExecute },
      { nom: 'Iron Condor',  fam: 'NEUTRAL',    activa: icEnVentana,
        desde: icEnVentana ? inicioDeVentana(mins, ventanaIC) : mins,
        exec: (t.ironCondor || {}).tradierAutoExecute },
    ];

    const log = loadStrategyLog();
    const ahora = Date.now();
    const sigma = getFreshSigmaLevels();

    for (const e of estrategias) {
      if (!e.activa) continue;

      // 1. APAGADA
      if (e.exec === false) {
        await avisarVigilante(e.nom, 'apagada',
          `${e.nom}: la ejecución automática está en OFF. Genera señales pero no manda órdenes.`);
        continue;
      }

      // 2. MUDA — la ultima evaluacion de su familia es vieja. 12 min cubre al
      // mas lento de los tres ciclos (el IC corre cada 5) con margen para un
      // ciclo perdido.
      //
      // GRACIA AL ABRIR LA VENTANA (2026-08-20). La evaluacion "vieja" que se
      // mide recien abierta la ventana es la del dia anterior, asi que sin esto
      // el vigilante gritaba en los primeros minutos de cada franja — el mismo
      // falso positivo, movido de las 9:42 a las 10:00. Se le dan los mismos 12
      // min de margen desde que la ventana abre. Efecto lateral buscado: la
      // franja de 7 minutos del 1DTE (15:45-15:52) nunca llega a los 12 y por lo
      // tanto no se vigila por mudez, que es lo correcto — en una ventana mas
      // corta que el umbral, ese umbral no significa nada.
      const abiertaHaceMin = mins - e.desde;
      const ultimo = log.find(x => x.strategyFamily === e.fam && x.timestamp);
      const edadMin = ultimo ? (ahora - new Date(ultimo.timestamp).getTime()) / 60000 : Infinity;
      if (abiertaHaceMin >= 12 && edadMin > 12) {
        await avisarVigilante(e.nom, 'muda',
          `${e.nom}: lleva ${edadMin === Infinity ? 'todo el día' : Math.round(edadMin) + ' min'} `
          + `sin evaluar dentro de su ventana. El monitor puede estar caído.`);
        continue;
      }

      // 3. A CIEGAS — evalua, pero sin datos de Sigma. No es urgente como las
      // otras dos (el respaldo funciona y da los mismos numeros), pero cambia lo
      // que se puede concluir del dia, asi que tiene que saberse el mismo dia.
      if (!sigma) {
        await avisarVigilante(e.nom, 'sin_sigma',
          `${e.nom}: está operando SIN datos frescos de Sigma — decide con el respaldo de Yahoo. `
          + `Revisar el daemon.`);
        continue;
      }

      _vigAvisado.delete(e.nom);   // todo en orden: se rearma
    }
  } catch (err) {
    console.error('[VIGILANTE] error:', err.message);
  }
}

async function avisarVigilante(nombre, motivo, mensaje) {
  const clave = nombre + ':' + motivo;
  if (_vigAvisado.get(nombre) === motivo) return;   // ya avisado y sigue igual
  _vigAvisado.set(nombre, motivo);
  console.error(`[VIGILANTE] ${clave} — ${mensaje}`);
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': `Estrategia inactiva: ${nombre}`, 'Priority': 'high',
                 'Tags': 'warning', 'Content-Type': 'text/plain' },
      body: mensaje,
    });
  } catch (e) { console.error('[VIGILANTE] no se pudo enviar el ntfy:', e.message); }
}
cicloDeTrading(vigilarEstrategias, 3 * 60 * 1000);

// ── Chequeo PRE-MERCADO de capacidad de ordenar en Tradier (2026-08-03) ──
// Nace de un incidente real del mismo dia: el sandbox de Tradier empezo a
// rechazar TODA orden con "Application key is not defined or does not exist"
// (HTTP 500 en produccion) mientras TODAS las lecturas seguian devolviendo
// 200 -- cotizaciones, balances, posiciones, cadena de opciones. Como nada
// verificaba la capacidad de ESCRIBIR, el problema se descubrio recien con
// el mercado abierto, despues de 50 señales validas que no se pudieron
// ejecutar. Resolverlo con el mercado abierto es mucho peor que hacerlo la
// noche anterior: hay que esperar a soporte de Tradier igual, pero encima se
// pierde la sesion.
//
// Usa tradier.checkOrderCapability(), que valida la ruta completa con
// `preview=true` -- Tradier valida credenciales/permisos/formato y devuelve
// el costo estimado SIN colocar nada en el libro de ordenes. Riesgo cero.
//
// Corre a las 8:00am ET (1h45m antes de la primera ventana operativa, las
// 9:45am) para dejar margen real de reaccion, y de nuevo a las 20:00 ET del
// domingo a viernes -- ese chequeo nocturno es el que habria detectado este
// caso el domingo, con toda la noche por delante en vez de perder el lunes.
let tradierCapabilityAlertedOn = null; // 'YYYY-MM-DD' — una alerta por dia, no spam
async function checkTradierOrderCapability() {
  const et = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false });
  const [fecha, hora] = [new Date().toLocaleString('en-CA', { timeZone: 'America/New_York' }).slice(0, 10), Number(et.split(', ')[1].split(':')[0])];
  const dia = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short' });
  if (dia === 'Sat') return;                      // sabado no: Tradier no responde igual
  if (hora !== 8 && hora !== 20) return;          // 8am (pre-apertura) y 8pm (noche anterior)
  // La de las 8am es la sonda PRE-APERTURA: un dia sin campana no tiene apertura
  // que preparar, y un fallo suyo manda un ntfy urgente por una sesion que no
  // existe. La de las 20:00 se mantiene siempre (menos el sabado): su trabajo es
  // mirar la PROXIMA sesion, y la noche de un feriado es justo cuando mas sirve
  // — es el turno que habria salvado el lunes del caso que motivo este chequeo.
  if (hora === 8 && !esDiaDeMercadoET()) return;
  if (tradierCapabilityAlertedOn === fecha + '-' + hora) return; // ya se corrio en esta franja

  const r = await tradier.checkOrderCapability();
  tradierCapabilityAlertedOn = fecha + '-' + hora;
  if (r.ok) {
    console.log(`[TRADIER-HEALTH] ✅ Capacidad de ordenar OK (${hora}:00 ET)`);
    return;
  }

  console.error(`[TRADIER-HEALTH] 🚨 Tradier NO acepta ordenes: ${r.error}`);
  try {
    await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': '🚨 Tradier no acepta órdenes', 'Priority': 'urgent', 'Tags': 'warning,rotating_light', 'Content-Type': 'text/plain' },
      body: `Chequeo ${hora}:00 ET — Tradier rechaza la orden de prueba (preview, no se colocó nada).\n\n${r.error}\n\nLas lecturas pueden seguir funcionando igual. Si esto no se resuelve, el sistema va a generar señales que NO se van a poder ejecutar.`,
    });
  } catch(e) { console.error('[TRADIER-HEALTH] Error enviando ntfy:', e.message); }
}
cicloDeTrading(checkTradierOrderCapability, 15 * 60 * 1000); // cada 15 min; el guard horario decide si corre

// ══════════════════════════════════════════════════════════════
// ── Alejamiento de SMA — reversión a la media (playbook Luis Silva) ──
// ══════════════════════════════════════════════════════════════
// Pipeline independiente y paralelo al direccional/Iron Condor — no depende de
// una alerta de Pine, se evalúa periódicamente igual que el Iron Condor, pero
// con su propio gate horario, su propio score, y su propio slot de exclusividad
// (NO usa hasOpenPosition('SPXW') a propósito: el hold es de 2-10 min y no debe
// bloquearse por un Iron Condor/direccional ya abierto — decisión del usuario.
// Limitación conocida: al revés sí puede pasar, el hasOpenPosition('SPXW') de
// esos otros dos SÍ va a ver esta posición mientras dure y se van a pausar
// solos — inevitable sin tracking de posición por estrategia a nivel Tradier).
async function checkAlejamientoSMA() {
  try {
    // Guard de dia habil/feriado — ver nota completa en checkDirectionalAutonomous.
    // La ventana de evaluateReversionGate (9:45am-1pm ET desde el 2026-08-09)
    // cae entera dentro de 9:30-16:00, asi que esto no recorta nada operable.
    if (!isMarketHours()) return;

    const et = getETHour();
    const gate = evaluateReversionGate(et.hour, et.min);
    if (!gate.valid) return;

    const spxConfig = loadSPXConfig();
    const cfg = (spxConfig.trading || SPX_CONFIG_DEFAULTS.trading).smaReversion || SPX_CONFIG_DEFAULTS.trading.smaReversion;

    const today = new Date().toISOString().slice(0, 10);
    const executions = loadTradierExecutions();

    // Circuito diario (regla de Luis Silva): drawdown diario de 3-4% de la cuenta.
    // El freno de 2 PERDIDAS CONSECUTIVAS que vivía acá se quitó (2026-07-27, a
    // pedido explícito del usuario) — con muestras tan chicas no se puede medir el
    // win rate real de la estrategia; el objetivo ahora es llegar a ~100 trades
    // reales (Reversión, Direccional e Iron Condor) para poder calcular el average
    // de bateo de cada una. El tope de drawdown % sigue como única red de
    // seguridad diaria — decisión explícita del usuario, no quitar sin que lo pida.
    let capital = 10000;
    try {
      const balances = await tradier.getBalances();
      capital = parseFloat(balances?.total_equity || capital);
    } catch(e) {}

    // 2026-08-22: el circuito se movio a src/frenos.js por dos razones.
    //
    // Una, para poder PROBARLO: aca dentro no habia forma de verificar que
    // frenara sin perder 3.5% en un dia real, o sea sin verificarlo nunca.
    // Ahora hay simulacro (scripts/simulacro_frenos.js).
    //
    // Dos, porque sumaba con la regla equivocada: usaba `e.pnl`, los fills del
    // sandbox. Y la brecha contra la cadena real es DIRECCIONAL — en los 4 stops
    // del 17 al 21 de agosto la cadena real reporto mas perdida que el broker.
    // Para un circuito de perdida eso subestima el drawdown y hace que dispare
    // tarde, o que no dispare: el peor sesgo posible en la unica proteccion que
    // hay.
    const { evaluarCircuitoDiario } = require('./src/frenos');
    const circuito = evaluarCircuitoDiario(executions, {
      familia: 'REVERSION', fecha: today, capital,
      maxDrawdownPct: cfg.maxDailyDrawdownPct ?? 3.5,
    });
    if (circuito.bloquea) {
      console.log(`[SPX-REV] ❌ ${circuito.motivo}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`,
        stage: 'DAILY_CIRCUIT_DRAWDOWN', passed: false, reason: circuito.motivo,
        snapshot: { pnlHoy: circuito.pnlHoy, drawdownPct: circuito.drawdownPct,
                    fuente: circuito.fuente, trades: circuito.trades } });
      return;
    }

    // Exclusividad propia — no comparte hasOpenPosition('SPXW') con las otras dos.
    //
    // 2026-08-09: una posicion YA CERRADA seguia contando como abierta. El monitor
    // de salida deja status='filled' a proposito (para que la reconciliacion pasiva
    // complete el P&L real, ver la nota en checkAlejamientoSMATPSL), y esa
    // reconciliacion corre cada 5 min (TRADIER_TRACK_MS). Entre el cierre y el
    // cambio de etiqueta la estrategia quedaba ciega.
    //
    // Medido sobre el log: 135 evaluaciones (8% del total) rechazadas por
    // POSITION_OPEN, en 23 rachas de mediana 4 min y hasta 31 min — y once de esas
    // rachas duran exactamente 4 minutos, la firma del ciclo de 5. Justo despues de
    // cerrar es cuando el precio suele seguir estirado, asi que el bloqueo caia en
    // el peor momento posible.
    //
    // Ahora: si la orden de cierre ya se mando, la posicion deja de bloquear. Se
    // conserva una gracia corta para que el cierre alcance a llenarse y no se apilen
    // dos posiciones por un cierre que todavia no ejecuto.
    const CIERRE_ENVIADO_GRACIA_MS = 90 * 1000;
    const yaHayReversionAbierta = executions.some(e => {
      if (e.strategyFamily !== 'REVERSION') return false;
      if (e.status !== 'submitted' && e.status !== 'filled') return false;
      if (e.closeOrderSentAt &&
          (Date.now() - new Date(e.closeOrderSentAt).getTime()) > CIERRE_ENVIADO_GRACIA_MS) return false;
      return true;
    });
    if (yaHayReversionAbierta) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`, stage: 'POSITION_OPEN', passed: false, reason: 'Ya hay una Reversión abierta — se pausa para evitar apilar posiciones.' });
      return;
    }

    const ctx = await buildSPXContext();

    // No abrir con un precio viejo — ver spotFiable en buildSPXContext. La
    // Reversion mide alejamiento de la SMA8 en PORCENTAJE del precio: con un
    // spot viejo el estiramiento sale mal calculado en las dos direcciones.
    if (ctx.spotFiable === false) {
      const reason = `Spot no fiable: ${ctx.spotFuente || 'sin fuente'} con ${ctx.spotEdadSeg ?? '?'}s ` +
        `(maximo ${MAX_EDAD_SPOT_SEG}s). No se abre con un precio viejo.`;
      console.error(`[SPX-REV] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime,
                         stage: 'SPOT_NO_FIABLE', passed: false, reason });
      return;
    }

    // Ex-gate duro, suavizado a factor de score (2026-07-21, a pedido del usuario):
    // el bloqueo binario ("fuera de GEX positivo, ni se calcula el score") costó
    // los 4 días completos del 17-20 jul sin una sola señal, porque nuestro propio
    // cálculo (calcGEX, cadena TastyTrade) puede discrepar del régimen real que
    // muestra Sigma Terminal (Polygon) — discrepancia ya documentada el 16 jul.
    // Preferimos el dato de Sigma Terminal cuando está fresco (<5 min, alimentado
    // por el mismo loop de 2 min que ya lo empuja a CIARG_V1 en TradingView) — si
    // no hay dato fresco, cae al cálculo propio sin romper nada. El régimen ya NO
    // bloquea la entrada — solo resta puntos en el check regimen_gex (ver
    // calcReversionScore), permitiendo que el resto del score compense si es
    // muy fuerte.
    // netDex se propaga igual que ya hace el webhook Direccional (2026-08-01,
    // antes se descartaba aca aunque getFreshSigmaLevels() ya lo trae). Se
    // probo un veto angosto (GEX Negativo+Alcista bloqueado del todo) y un
    // check regimen_gex_dex con tabla de 4 cuadrantes el 2026-08-01/02, pero
    // se revirtio el mismo dia 02 a pedido del usuario -- volviendo el score a
    // los porcentajes originales sin veto (ver SPX_CONFIG_DEFAULTS). netDex se
    // sigue guardando aca de todos modos, sin usarse todavia en ningun check,
    // para poder medir su correlacion real con el resultado antes de decidir
    // si algun dia vuelve a pesar en el score.
    // 2026-08-22: se suman gammaFlip y maxPain, que aca no estaban.
    //
    // Este objeto solo traia regime/netDex/callWall/putWall, asi que la señal de
    // Reversion terminaba mezclando fuentes: los muros de Sigma y el flip y el
    // max pain del calculo interno, en el mismo registro y sin decirlo. El max
    // pain llega de Sigma desde el 2026-08-09 y aca nunca se leyo.
    const sigmaLevels = getFreshSigmaLevels();
    const effectiveGex = sigmaLevels
      ? { regime: sigmaLevels.regime, netDex: sigmaLevels.netDex,
          callWall: sigmaLevels.callWall, putWall: sigmaLevels.putWall,
          gammaFlip: sigmaLevels.gammaFlip ?? ctx.gex?.gammaFlip,
          maxPain: sigmaLevels.maxPain ?? ctx.gex?.maxPain,
          maxPainFuente: sigmaLevels.maxPain != null ? 'sigma' : 'interno',
          source: 'sigma_terminal' }
      : { regime: ctx.gex?.regime, netDex: undefined,
          callWall: ctx.gex?.callWall, putWall: ctx.gex?.putWall,
          gammaFlip: ctx.gex?.gammaFlip, maxPain: ctx.gex?.maxPain,
          maxPainFuente: 'interno', source: 'interno' };
    // Se escribe de vuelta en ctx —igual que hace el Iron Condor— para que los
    // snapshots del log registren los niveles que DE VERDAD se usaron. Sin esto,
    // las ~200 evaluaciones diarias de Reversion guardaban los internos mientras
    // la decision se tomaba con los de Sigma, y al analizar la semana despues no
    // habia forma de notarlo.
    ctx.gex = effectiveGex;
    console.log(`[SPX-REV] Régimen GEX: ${effectiveGex.regime || 'desconocido'} (fuente: ${effectiveGex.source}) DEX: ${effectiveGex.netDex ?? 'sin dato'}`);

    // Velas de 5m — el "Juez" (2026-08-02, a pedido explicito del usuario,
    // citando el material completo de Luis Sigma: "5 minutos decide, 2 minutos
    // afina"). ANTES alejamiento_sma8 y RSI se medían en 2m, el mismo marco que
    // Vela García — Luis es explícito en que el marco de 2m NUNCA debe decidir
    // el setup (relación señal/ruido mucho más baja, "te ahogás en falsos
    // positivos"), solo afinar el timing una vez que 5m ya validó que la
    // ineficiencia es real. Mismo fetch que ya se usaba solo para
    // compás_medias_5m/fase_weinstein — ahora también decide alejamiento/RSI/
    // dirección, sin fetch adicional.
    let closes5 = [];
    // bars5: mismas velas de 5m pero con high/low, para anclar el STOP (2026-08-05).
    // Se arma aparte de closes5 a proposito: closes5 alimenta al "Juez"
    // (alejamiento/RSI/direccion/compas) y no se le toca el filtro, para que este
    // cambio no pueda alterar ninguna decision de ENTRADA.
    let bars5 = [];
    // Edad de la ultima vela y contraste contra Sigma. Se mide SIEMPRE, aunque no
    // bloquee, para que quede en el registro de cada señal.
    let edadVela5Seg = null, desfaseVsSigma = null, fuenteContraste = null;
    let fuenteSerie = 'yahoo';

    // SIGMA PRIMERO (2026-08-09). Si la serie sirve, el alejamiento se decide con
    // el mismo reloj y el mismo proveedor que el gamma. Si no, se cae a Yahoo.
    // 9 velas, no 25: la SMA8 necesita 8 consecutivas mas la actual, y exigir 25
    // bajaba la cobertura del 73% al 29% sin aportar nada (el RSI y el compas, que
    // si necesitarian mas historia, hoy no bloquean: el score esta desactivado).
    // Se piden 25 primero y 9 si no alcanzan: con las velas reales del proxy las
    // 25 salen casi siempre (el daemon manda 30), y eso devuelve historia
    // suficiente para el RSI. La reconstruccion desde el spot rara vez llega a 25
    // —de ahi el segundo intento—, pero 9 bastan para la SMA8, que es la puerta.
    //
    // 2026-08-23: se antepone un intento de 40. El escalon de 25 dejaba a
    // calcWeinstein —que exige 30 cierres— devolviendo {fase: null} en el 100%
    // de las evaluaciones (117 de 117, "Fase 5m (—)", 11 al 21 de agosto), o sea
    // 10 de los 55 puntos del score muertos sin que nada lo dijera. El dato
    // sobraba: Polygon manda ~390 velas y el daemon ahora reparte 60.
    //
    // Los escalones viejos se CONSERVAN debajo: si la serie de 40 se cae por un
    // hueco, el comportamiento es identico al de hoy. En el peor caso no se
    // gana nada; nunca se pierde cobertura. Consumidores de esta serie y lo que
    // necesita cada uno: SMA8 9 · RSI ~15 · compas de medias 25 · Weinstein 30.
    const maxEdadSerie = cfg.maxEdadVela5Seg ?? 420;
    const serieSigma = serie5mDesdeSigma({ minVelas: 40, maxEdadSeg: maxEdadSerie })
                    || serie5mDesdeSigma({ minVelas: 25, maxEdadSeg: maxEdadSerie })
                    || serie5mDesdeSigma({ minVelas: 11, maxEdadSeg: maxEdadSerie });   // 24-nov: la EMA10 pide 10 + la actual (antes 9 para la SMA8)
    if (serieSigma) {
      closes5 = serieSigma.closes;
      edadVela5Seg = serieSigma.edadSeg;
      fuenteSerie = serieSigma.modo === 'velas' ? 'sigma-velas' : 'sigma-spot';
    }

    try {
      const r5 = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=5m&range=5d',
        { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const j5 = await r5.json();
      const res5 = j5.chart?.result?.[0];
      const q5 = res5?.indicators?.quote?.[0] || {};
      const ts5 = res5?.timestamp || [];
      // Con la serie de Sigma en mano, Yahoo solo aporta los high/low que hacen
      // falta para anclar el stop cuando stopMinPts es 0. Los cierres NO se pisan:
      // mezclar las dos series es justo lo que se quiere evitar.
      if (!fuenteSerie.startsWith('sigma')) closes5 = (q5.close || []).filter(v => v != null);
      bars5 = (q5.close || [])
        .map((c, i) => ({ high: q5.high?.[i], low: q5.low?.[i], close: c }))
        .filter(b => b.close != null && b.high != null && b.low != null);

      // ── ¿Con que antiguedad estamos decidiendo? (2026-08-09) ──────────────
      // Esta ruta NO tenia ninguna verificacion de tiempo: tomaba lo que Yahoo
      // devolviera. El arreglo del 2026-08-08 (precioSPXFresco con Sigma por
      // defecto) cubrio el SPOT y los monitores de salida, pero no estas velas —
      // y sobre ellas se calcula el alejamiento, que desde hoy es la puerta de
      // entrada. Si el feed llega tarde, la puerta decide sobre un precio viejo
      // y no hay forma de enterarse.
      if (!fuenteSerie.startsWith('sigma') && ts5.length) {
        const ultimo = ts5[ts5.length - 1] * 1000;
        edadVela5Seg = Math.round((Date.now() - ultimo) / 1000);
      }
      const sig = leerSpotSigma();
      if (sig && sig.edadSeg <= MAX_EDAD_SIGMA_SPOT_SEG && closes5.length) {
        desfaseVsSigma = +(closes5[closes5.length - 1] - sig.price).toFixed(2);
        fuenteContraste = 'sigma';
        if (Math.abs(desfaseVsSigma) > (cfg.maxDesfaseVsSigmaPts ?? 8)) {
          console.warn(`[SPX-REV] ⚠️ Las velas de 5m difieren ${desfaseVsSigma} pts de Sigma ` +
                       `(velas ${closes5[closes5.length-1]}, Sigma ${sig.price}) — posible atraso del feed.`);
        }
      }
    } catch(e) {
      console.error('[SPX-REV] Error trayendo velas 5m:', e.message);
    }

    // Falla CERRADA a proposito, al reves que la puerta de gamma: operar el
    // alejamiento sobre un precio viejo es peor que no operar, porque la banda
    // 0.11-0.30% mide justamente distancias de 8 a 23 puntos y el atraso que se
    // midio el 2026-08-07 era de 16 minutos, suficiente para invertir el signo.
    const maxEdad = (cfg.maxEdadVela5Seg ?? 420);
    if (edadVela5Seg != null && edadVela5Seg > maxEdad) {
      const reason = `Velas de 5m con ${edadVela5Seg}s de antigüedad (máximo ${maxEdad}s) — no se decide el alejamiento con precio viejo`;
      console.warn(`[SPX-REV] ⚠️ ${reason}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'VELAS_5M_VIEJAS',
        passed: false, reason, snapshot: buildStrategySnapshot(ctx, { edadVela5Seg, desfaseVsSigma, fuenteSerie }) });
      return;
    }
    // El minimo de 25 aplica al respaldo de Yahoo, que trae 5 dias completos. La
    // serie de Sigma se valida en su propia funcion (9 velas consecutivas y
    // frescas) y es legitimamente mas corta.
    if (!fuenteSerie.startsWith('sigma') && closes5.length < 25) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'INSUFFICIENT_5M_BARS', passed: false, reason: `Solo ${closes5.length} velas de 5m disponibles (mínimo 25) — el "Juez" no tiene suficiente historia`, snapshot: buildStrategySnapshot(ctx) });
      return;
    }

    // 2026-11-24 (Guillermo: "aliniemos todo a ema 10 y 20... vamos con ema 10 y 20", y "Sí, también a EMA 10/20" para la
    // reversión): el "Juez" pasa de SMA8 a EMA10 (5m). La variable conserva el nombre sma8 para no tocar 40 sitios
    // (objetivo de salida, sombra, notas); lo que cambia es el cálculo.
    const sma8Arr5m = calcEMAArray(closes5, 10);
    const sma8 = sma8Arr5m[sma8Arr5m.length - 1]; // EMA10 "Juez" (5m) — tambien el objetivo de salida (smaTarget mas abajo)
    if (sma8 == null) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'SMA8_NULL', passed: false, reason: 'EMA10 (5m) no calculable con las velas disponibles', snapshot: buildStrategySnapshot(ctx) });
      return;
    }
    const price5m = closes5[closes5.length - 1];
    const ext8 = priceExtension(price5m, sma8);
    const rsi  = calcRSI(closes5);
    // Direccion candidata: precio (5m) debajo de SMA8 (5m) -> reversion alcista; arriba -> bajista
    const direction = price5m < sma8 ? 'BULLISH' : 'BEARISH';

    // Veto angosto GEX Negativo + Alcista: probado el 2026-08-01, revertido el
    // 2026-08-02 a pedido explicito del usuario tras revisar todo en detalle
    // (vuelve a ser solo señal suave dentro de calcReversionScore, ver
    // SPX_CONFIG_DEFAULTS). No se borra la evidencia que lo motivo (GEX
    // Negativo+Alcista dio 9.5% WR / -$555 en 21 trades reales, el peor bucket
    // del dataset) por si se retoma mas adelante con mas datos.

    // Velas de 2m — el "Bisturí": SOLO timing de entrada (Vela García/Tiburón/9)
    // y precisión del stop/precio de ejecución real (entryCandleLow/High,
    // entryPrice mas abajo). Nunca decide el setup, solo afina — por eso
    // direction viene del juez (5m) de arriba, no se recalcula aca.
    const bars = ctx.indicators?.m2?.bars || [];
    if (bars.length < 25) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'INSUFFICIENT_BARS', passed: false, reason: `Solo ${bars.length} velas de 2m disponibles (mínimo 25)`, snapshot: buildStrategySnapshot(ctx) });
      return;
    }
    const closes = bars.map(b => b.close);
    const price  = closes[closes.length - 1]; // precio de ejecución real (2m) -- distinto de price5m, que solo decide el setup

    const patronReversion = evaluateReversionPattern(bars, direction);

    // Compás de Medias 8/20 (5m) y Fase Weinstein (5m) — mismas velas closes5
    // ya traidas arriba, sin fetch adicional.
    const compasMedias5m = calcCompasMedias5m(closes5, direction);
    const weinstein5m = wheelTrading.calcWeinstein(closes5);

    // ── PUERTA DEL ALEJAMIENTO (2026-08-09, a pedido del usuario) ─────────
    // El alejamiento ES el setup, no un componente del score. Sin el no hay
    // trade, tenga el score que tenga.
    //
    // Por que hizo falta: `alejamiento_sma8` valia 45 de 100 pero era puntos, no
    // puerta. En banda "leve" daba 22.5, y los otros 55 (patron 20 + Weinstein 10
    // + GEX 10 + Compas 15) alcanzaban para llegar a 75 sin que hubiera setup.
    // Medido sobre las 34 señales reales que dispararon entre el 30/07 y el 7/08:
    // 24 (71%) entraron FUERA de la banda optima, y 10 de ellas con el precio a
    // 0.02-0.03% de la media — o sea, encima de la SMA8, sin ningun estiramiento.
    // Caso testigo, el 2026-08-07 12:49: ext 0.03%, score 77.5, entro; mientras
    // que a las 12:33, con el alejamiento en banda optima y Vela 9 confirmada, el
    // score fue 73 y NO entro. El sistema rechazaba los setups y tomaba el ruido.
    // ── Las dos puertas se evaluan JUNTAS (2026-08-17) ───────────────────────
    //
    // Antes cada puerta hacia `return` apenas fallaba, asi que el log guardaba
    // solo la PRIMERA razon de rechazo. Con eso no se puede saber cuantas
    // puertas hay que abrir para que algo pase.
    //
    // Caso que lo destapo, hoy 17-ago: 195 de 195 evaluaciones quedaron
    // registradas como SIN_ALEJAMIENTO y CERO como GAMMA_NO_POSITIVO. Parecia
    // que el alejamiento era el unico obstaculo — y el gamma estuvo NEGATIVO el
    // 100% del dia (netGex -67.44B al cierre). Nunca se llego a mirarlo. Bajar
    // la banda del alejamiento mirando ese log habria sido inutil: los trades
    // habrian muerto igual en la puerta siguiente.
    //
    // La DECISION no cambia en nada: si alguna puerta falla, no hay trade. Lo
    // unico que cambia es que ahora se anotan todas.
    const puertasFallidas = [];

    if (cfg.alejamientoEsPuerta) {
      const lo = cfg.extBandMinPct ?? 0.07, hi = cfg.extBandMaxPct ?? 0.14;
      const abs = Math.abs(ext8);
      if (!(abs >= lo && abs < hi)) {
        puertasFallidas.push({
          puerta: 'ALEJAMIENTO',
          motivo: `Alejamiento ${ext8}% fuera de la banda ${lo}-${hi}%`,
          valor: ext8, banda: `${lo}-${hi}`,
        });
      }
    }

    // ── PUERTA DE GAMMA (2026-08-09, a pedido del usuario) ────────────────
    // El regimen se lee del gex EFECTIVO en este instante, no del titular del
    // dia: el daemon empuja lecturas de Sigma cada ~2 min y el signo cambia
    // varias veces por sesion (medido: hasta 4 cambios en un mismo dia).
    //
    // Es una PUERTA, no puntos. Hasta ahora `regimen_gex` era un check blando
    // (positivo 0.8-1.0 del peso, negativo 0.5), asi que un trade podia entrar
    // con gamma negativo si el resto compensaba.
    //
    // ⚠️ Lo que NO esta demostrado: que mejore el resultado. Medido sobre los
    // unicos 8 dias con historial de gamma denso (71 setups, 40 en la celda
    // "GEX>0 + sobre el flip"), el aporte cambia de signo segun donde se ponga
    // la salida — 6 configuraciones a favor y 6 en contra. Hace falta llegar a
    // ~500 setups con gamma (unos 55 dias) para poder medirlo. Se implementa
    // porque es la tesis de la metodologia, y se deja el flag para poder
    // separar las muestras despues.
    //
    // FALLA ABIERTA si no hay dato: bloquear por AUSENCIA de gamma es lo que dejo
    // al sistema 4 dias sin generar ni una señal en julio (ver el analisis del
    // 14/07/2026, que por eso quito el bloqueo duro). La puerta solo se cierra
    // cuando el dato existe y dice NEGATIVO. Sin dato, decide el score como antes
    // y queda registrado para poder auditarlo.
    if (cfg.requiereGammaPositivo) {
      const reg = effectiveGex.regime;
      if (!reg) {
        // Solo se registra si ninguna otra puerta ya fallo — antes este aviso
        // no existia cuando el alejamiento rechazaba primero, y no tiene sentido
        // anotar "la puerta de gamma se abre" en una evaluacion que ya murio.
        if (!puertasFallidas.length) {
          console.warn('[SPX-REV] ⚠️ Sin dato de gamma (ni Sigma ni cálculo interno) — la puerta NO bloquea, decide el score.');
          logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'GAMMA_SIN_DATO',
            passed: true, reason: 'Sin régimen de gamma disponible: la puerta se abre para no repetir el bloqueo silencioso del 14/07',
            snapshot: buildStrategySnapshot(ctx, { direction, ext8, rsi }) });
        }
      } else if (reg !== 'POSITIVO') {
        puertasFallidas.push({
          puerta: 'GAMMA',
          motivo: `Gamma ${reg} al momento de entrar (fuente: ${effectiveGex.source})`,
          valor: reg, fuente: effectiveGex.source,
        });
      }
    }

    // Un solo registro con TODAS las puertas que fallaron. `stage` conserva el
    // nombre de la primera para no romper los agregados existentes (porEtapa,
    // la sombra, los analisis viejos), y `puertasFallidas` trae el cuadro
    // completo. Asi se puede preguntar "cuantas veces el alejamiento fue el
    // UNICO obstaculo", que hasta hoy no tenia respuesta.
    if (puertasFallidas.length) {
      const stage = puertasFallidas[0].puerta === 'ALEJAMIENTO' ? 'SIN_ALEJAMIENTO' : 'GAMMA_NO_POSITIVO';
      const reason = puertasFallidas.map(p => p.motivo).join(' | ')
        + (puertasFallidas.length > 1 ? '  [2 puertas cerradas]' : '');
      console.log(`[SPX-REV] ❌ ${reason}`);
      logStrategyEvent({
        strategyFamily: 'REVERSION', etTime: ctx.etTime, stage, passed: false, reason,
        puertasFallidas,
        puertasEvaluadas: [
          ...(cfg.alejamientoEsPuerta   ? ['ALEJAMIENTO'] : []),
          ...(cfg.requiereGammaPositivo ? ['GAMMA'] : []),
        ],
        // fase5m y velas5m (2026-08-23). La fase de 5m se calcula unas lineas
        // mas arriba pero nunca se registraba: solo aparecia dentro de
        // scoreResult.checks, y ahi llegan apenas las evaluaciones que pasan
        // las puertas (117 de 1.725 en diez dias). Con esto queda en TODAS, que
        // es lo que hace falta para contestar con datos si el marco de 5m
        // favorece o no a la reversion — la pregunta que quedo abierta al
        // moverlo de 15m a 5m el 1-ago y que hoy no se puede responder porque
        // el numero no existe en ningun lado.
        //
        // velas5m es el largo real de la serie con la que se decidio. Es el dato
        // que habria delatado este bug en un dia en vez de en dos semanas: 25
        // velas contra las 30 que pide calcWeinstein.
        snapshot: buildStrategySnapshot(ctx, { direction, ext8, rsi, edadVela5Seg, desfaseVsSigma, fuenteSerie,
                                               fase5m: weinstein5m?.fase ?? null, velas5m: closes5.length }),
      });

      // Libro sombra en dolares (2026-08-17). Abre el trade que NO se tomo, con
      // la cadena real de Tasty, para poder responder si las puertas estan
      // dejando plata sobre la mesa. Va en su propio try dentro de la funcion y
      // NO se espera su resultado para nada: la estrategia real ya decidio.
      abrirSombraPaper({ ctx, direction, ext8, sma8, price5m, bars5, cfg, puertasFallidas })
        .catch(e => console.warn('[SOMBRA-LIBRO] error abriendo:', e.message));

      return;
    }

    const scoreResult = calcReversionScore({
      direction, ext8, patronReversion, rsi,
      weinstein5m,
      gammaRegime: effectiveGex.regime,
      netDex: effectiveGex.netDex,
      spxPrice: ctx.spxPrice,
      callWall: effectiveGex.callWall,
      putWall: effectiveGex.putWall,
      wallProximityPts: cfg.wallProximityPts,
      compasMedias5m,
    }, cfg);

    if (!scoreResult.passed) {
      const reason = `Score insuficiente: ${scoreResult.score}% (mínimo ${scoreResult.minScore}%)`;
      console.log(`[SPX-REV] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'SCORE_FAIL', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, ext8, rsi, pattern: patronReversion.pattern, score: scoreResult.score, minScore: scoreResult.minScore, checks: scoreResult.checks, fase5m: weinstein5m?.fase ?? null, velas5m: closes5.length }) });
      return;
    }

    const strategy = direction === 'BULLISH' ? 'BULL_PUT_SPREAD' : 'BEAR_CALL_SPREAD';
    const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX`);
    const chainData = await chainRes.json();
    const strikes = findStrikesByDelta(chainData.expirations || [], strategy, ctx.spxPrice, '0DTE', cfg.targetDelta, cfg.spreadWidth);
    if (!strikes || !strikes.shortStrike) {
      const reason = `No se encontraron strikes con delta ${cfg.targetDelta}`;
      console.log(`[SPX-REV] ❌ ${reason}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'NO_STRIKES', passed: false, reason, snapshot: buildStrategySnapshot(ctx, { direction, score: scoreResult.score, strategy }) });
      return;
    }

    // Defensa extra (2026-08-02): evitar tomar una vela degenerada (high===low,
    // un placeholder de vela en formacion) como base del stop, aunque bars2m ya
    // venga de Tradier -- si por lo que sea la ultima vela real todavia no
    // acumulo rango (recien empezo el periodo de 2min), cae a la anterior en
    // vez de fijar el stop en un solo precio. bars.length>=25 ya esta
    // garantizado mas arriba, asi que retroceder 1-2 posiciones es seguro.
    let entryBarIdx = bars.length - 1;
    while (entryBarIdx > 0 && bars[entryBarIdx].high === bars[entryBarIdx].low) entryBarIdx--;
    const entryBar = bars[entryBarIdx];

    // ── Ancla del STOP: vela de 5m, no de 2m (2026-08-05) ──────────
    // Corrige una desviacion del diseño ya validado. La regla del sistema es
    // "5 minutos DECIDE, 2 minutos AFINA" — el 2m nunca decide el setup. Pero
    // el stop salia del extremo de la vela de 2m, y decidir cuando la tesis
    // quedo invalidada ES una decision de setup, la mas importante despues de
    // la entrada.
    //
    // Medido sobre 30 dias de velas reales, el rango mediano de una vela de 2m
    // es 4.58 pts y la excursion adversa mediana durante el propio hold de
    // 10 min es 4.70 pts: el stop estaba EXACTAMENTE en el nivel del ruido, o
    // sea que se tocaba por movimiento normal del precio y no por invalidacion.
    // Eso explica el 77% de cierres por PRECIO_INVALIDACION contra apenas 22%
    // por objetivo — un perfil de tendencia, invertido respecto de la tesis de
    // reversion, que deberia ganar seguido y poco.
    //
    // Replicando los 69 trades reales con las reglas de salida exactas, el stop
    // en 5m (rango mediano 7.61 pts) lleva los cierres por objetivo de 20% a
    // 36% y los stops de 78% a 59%. La replica reproduce la realidad con el
    // stop actual (20%/78% simulado vs 22%/77% real), asi que el contraste es
    // creible.
    //
    // ⚠️ Lo que NO esta demostrado: que mejore la plata. Un stop 1.66x mas
    // ancho produce perdidas mas grandes; si la perdida media creciera en la
    // misma proporcion, la mejora del win rate se cancela exacto y la
    // esperanza sigue en ~$0. Se espera que crezca MENOS (el delta neto del
    // spread amortigua, no escala lineal con los puntos del indice) pero eso se
    // mide con trades reales, no con precio. La variable a vigilar es la
    // PERDIDA MEDIA, hoy en $39.
    //
    // Si no hay velas de 5m utilizables se cae al comportamiento anterior (2m)
    // en vez de quedarse sin stop; stopTimeframe deja registrado cual se uso,
    // que es lo que permite separar las muestras despues (algoVersion no
    // alcanza: su huella sale de la config, y esto es un cambio de codigo).
    const stopMinPts = cfg.stopMinPts ?? 0;

    let entryBar5 = null;
    if (bars5.length) {
      let i5 = bars5.length - 1;
      while (i5 > 0 && bars5[i5].high === bars5[i5].low) i5--;
      entryBar5 = bars5[i5];
    }
    const stopBar = entryBar5 || entryBar;

    // Fijo en 1 contrato para todas las entradas (2026-07-27, a pedido explicito
    // del usuario) -- reemplaza el sizing por riesgo en dolares ("division sagrada"
    // de Luis Sigma, sizeContractsByRisk, 2026-07-14) que se usaba solo para esta
    // estrategia. La funcion queda sin uso pero no se borra, por si se quiere
    // volver a este esquema mas adelante.
    const contracts = 1;

    const signal = buildSignalSummary(strategy, strikes, {
      valid: true, strategy, isCredit: true, expType: '0DTE', spreadWidth: cfg.spreadWidth, contracts,
    }, {
      // 2026-08-22: sale todo de effectiveGex, no de ctx.gex.
      //
      // Aca convivian las dos fuentes EN EL MISMO OBJETO: unas lineas mas arriba
      // la señal ya tomaba callWall de effectiveGex (Sigma), y estas tomaban
      // regimen, muros, flip y max pain del calculo interno. La Reversion es la
      // unica de las tres que no escribe effectiveGex de vuelta en ctx.gex —el
      // Iron Condor si lo hace (ctx.gex = effectiveGex)— asi que arrastraba los
      // valores internos sin que nada lo dijera.
      direction, spxPrice: ctx.spxPrice, vix: ctx.vix, ivRank: ctx.ivRank,
      gammaRegime: effectiveGex.regime, callWall: effectiveGex.callWall,
      putWall: effectiveGex.putWall, gammaFlip: effectiveGex.gammaFlip,
      maxPain: effectiveGex.maxPain,
      technicalStop: null, technicalStopSource: null, etTime: ctx.etTime,
    });
    signal.strategyFamily = 'REVERSION';
    signal.playbook = scoreResult;
    signal.notes = `Alejamiento de EMA10 — patrón ${patronReversion.pattern || 'ninguno'}, EMA10 ${sma8}`;

    if (IS_PRODUCTION && cfg.tradierAutoExecute !== false) {
      try {
        const order = await tradier.placeSpreadOrder({
          strategy, underlyingRoot: 'SPXW', expiry: strikes.expiry,
          shortStrike: strikes.shortStrike, longStrike: strikes.longStrike, quantity: contracts,
          // Piso de precio en la entrada — ver limiteDeAperturaVertical.
          netLimitPrice: limiteDeAperturaVertical(strategy, strikes.premium, cfg),
        });
        signal.tradierOrder = { orderId: order.orderId, status: order.status, legs: order.legs };
        anotarOrdenAceptada({ familia: 'REVERSION', ctx });
        signal.status   = 'EXECUTED';
        signal.actionAt = new Date().toISOString();
        console.log(`[Tradier-REV] ✅ Orden enviada: ${order.orderId} (${order.status}) — ${strategy} ${strikes.shortStrike}/${strikes.longStrike}`);

        // Sombra de la cadena en el instante de ejecutar. DESPUES de mandar la
        // orden a proposito: medir no puede retrasar la entrada.
        let sombraApertura = null;
        try {
          sombraApertura = await capturarSombraCadena({
            expiry: strikes.expiry, shortStrike: strikes.shortStrike, longStrike: strikes.longStrike,
            tipo: strategy === 'BULL_PUT_SPREAD' ? 'P' : 'C', legs: order.legs,
          });
          if (sombraApertura?.difRetraso != null) {
            console.log(`[SOMBRA-REV] apertura — tasty ${sombraApertura.tasty.net} vs tradier ` +
              `${sombraApertura.tradier.net} (retraso ${sombraApertura.difRetraso}) · ` +
              `cruzando en vivo ${sombraApertura.tasty.netCruzando ?? '—'} (cruce ${sombraApertura.difCruce ?? '—'})`);
          }
        } catch (e) { console.warn('[SOMBRA-REV] no se pudo capturar la apertura:', e.message); }

        // Libro paper (2026-08-16) — ver marcarPaper. Mismo criterio que la
        // Direccional: se marca cruzando el spread contra la cadena en vivo, en
        // el instante del envio. La Reversion NO cierra por precio del spread
        // (sale por objetivo de SMA8, invalidacion o time stop), asi que aca no
        // hay TP/SL que rebasar — solo la medicion honesta del resultado.
        const paperEntry = await marcarPaper(order.legs, 'apertura');
        if (paperEntry.confiable) {
          console.log(`[PAPER-REV] Apertura marcada en ${paperEntry.neto} (cruzando; al medio ` +
            `${paperEntry.netoAlMedio}, cruce ${paperEntry.costoCruce}) — cotizacion de ${paperEntry.edadSeg}s.`);
        } else {
          console.warn(`[PAPER-REV] ⚠️ Apertura SIN marca confiable — ${paperEntry.motivo}. ` +
            `Este trade queda fuera del analisis de resultados.`);
        }

        await withExecutionsLock(() => {
          const execs = loadTradierExecutions();
          execs.unshift({
            id:             `tex-${Date.now()}`,
            signalId:       signal.id,
            timestamp:      signal.timestamp,
            strategy,
            strategyFamily: 'REVERSION',
            // Sello de version (2026-08-04, ver src/algo_version.js). Permite
            // atribuir cada trade a la configuracion bajo la que corrio, sin
            // depender de fechas: un mismo dia puede tener dos versiones. La
            // huella se calcula sola de los parametros que cambian el
            // comportamiento, asi que un ajuste hecho via POST /api/spx/config
            // sin anotarlo en el control de cambios igual queda separado.
            algoVersion:   sellarVersion(spxConfig, 'REVERSION'),
            direction,
            strikes:        signal.strikes,
            expiry:         strikes.expiry,
            contracts,
            orderId:        order.orderId,
            legs:           order.legs,
            status:         'submitted',
            entryFillPrice: null,
            creditReceived: null,
            // Libro paper (2026-08-16) — ver marcarPaper/paperEntry en la
            // Direccional. Se congela con el trade porque es el unico de los
            // registros que no rota.
            paperEntry,
            paperExit:      null,
            paperPnl:       null,
            // Ancla del SL (ruptura de la vela de entrada) y objetivo de TP
            // (SMA8 al momento de entrar — se congela por simplicidad, no se
            // recalcula en vivo cada 15-20s; con un hold de minutos la SMA8
            // no se mueve mucho, revisar si esto necesita ser mas preciso
            // despues del curso con Luis Silva).
            // Nombre historico, pero desde 2026-08-05 el ancla es la vela de 5m
            // (ver la nota larga donde se calcula stopBar). Se conservan los
            // nombres para no romper checkAlejamientoSMATPSL ni los registros ya
            // abiertos; stopTimeframe dice de que marco salio realmente.
            // Piso de distancia del stop (2026-08-08, stopMinPts). Medido sobre
            // 1037 momentos de alejamiento optimo en 60 dias: la distancia
            // mediana del precio de entrada al extremo de la vela es de 1.44
            // pts, contra 6.46 pts hasta el objetivo. En el 93% de los casos el
            // stop queda MAS CERCA que el objetivo, y hay que recorrer 4.5x mas
            // para ganar que para perder — de ahi el 20% de aciertos, que es lo
            // que esa geometria predice, no una anomalia.
            //
            // No alcanzaba con mover el ancla de 2m a 5m (fix del 2026-08-05):
            // lo que importa no es el RANGO de la vela sino la distancia desde
            // la entrada hasta el extremo, y como se entra justo en el extremo
            // esa distancia es ~1.4 pts en cualquier marco temporal.
            //
            // stopMinPts=0 deja el comportamiento anterior intacto.
            entryCandleLow:  stopMinPts > 0 ? Math.min(stopBar.low,  price5m - stopMinPts) : stopBar.low,
            entryCandleHigh: stopMinPts > 0 ? Math.max(stopBar.high, price5m + stopMinPts) : stopBar.high,
            stopMinPts,
            stopTimeframe:   entryBar5 ? '5m' : '2m',
            // 2026-08-09: el ancla pasa a ser price5m, el MISMO precio que decidio
            // la puerta, en vez de `price` (cierre de la ultima vela de 2m ya
            // cerrada). Eran dos relojes distintos: la puerta se evalua con la
            // vela de 5m en curso (el precio de ahora) y el trade se anclaba a un
            // precio de ~1 min atras. Medido sobre 1050 muestras al minuto, solo
            // en los momentos que pasan la banda: mediana 0.18 pts pero p90 3.48 —
            // la mitad del objetivo tipico de 7 pts. El objetivo se calculaba
            // desde un precio que no era el que habia disparado la entrada.
            // `price` (2m) se sigue guardando aparte para poder medir el desfase.
            entryPrice:      price5m,
            entryPrice2m:    price,
            entryDesfase2v5: +(price - price5m).toFixed(2),
            // Con que datos se decidio esta entrada (2026-08-09). fuenteSerie dice
            // si la serie de 5m salio de Sigma o del respaldo de Yahoo, y
            // edadVela5Seg cuan vieja era la ultima lectura. Sin esto, dentro de un
            // mes no habria forma de separar las muestras por fuente ni de detectar
            // que un dia entero corrio con el respaldo sin que nadie se enterara.
            fuenteSerie,
            edadVela5Seg,
            desfaseVsSigma,
            // Y con QUE gamma se abrio la puerta (2026-08-09, de la auditoria
            // previa a la apertura). Mismo motivo que fuenteSerie, pero aca pesa
            // mas: el respaldo del gamma no es equivalente. Medido sobre 1259
            // momentos comparables, Sigma y el calculo interno coinciden el 90%
            // — pero el 2026-08-06 discreparon 120 veces seguidas, un dia
            // entero: Sigma decia NEGATIVO (puerta cerrada, cero trades) y el
            // interno POSITIVO (habilitado). Sin este campo, un dia que corrio
            // con el respaldo se mezcla con los demas y la muestra queda sucia.
            gammaFuente:     effectiveGex.source,
            gammaRegimen:    effectiveGex.regime,
            // Las dos cadenas en el instante de ejecutar (ver capturarSombraCadena).
            // Contra entryFillPrice, cuando llegue, permite repartir el hueco entre
            // lo que cuesta el retraso del sandbox y lo que cuesta cruzar el bid/ask.
            sombraApertura,
            smaTarget:       sma8,
            pattern:         patronReversion.pattern,
            // Checklist completo congelado al momento de entrar (2026-08-02, a
            // pedido del usuario) -- antes esto solo vivia en spx_signals.json,
            // que guarda nada mas las ultimas 50 señales; una vez que una
            // ejecucion envejecia fuera de ese cupo, el detalle de checks (RSI
            // incluido) se perdia para siempre. Confirmado con datos reales: de
            // 63 trades de Reversion, solo 27 tenian el detalle completo al
            // hacer un backtest retroactivo del nuevo esquema de pesos. Guardar
            // esto directo en el registro permanente de la ejecucion evita que
            // vuelva a pasar.
            entryScore:      scoreResult.score,
            entryChecks:     scoreResult.checks,
            filledAt:   null,
            closedAt:   null,
            closeReason: null,
            pnl:        null,
            pnlSource:  null,
          });
          saveTradierExecutions(execs);
        });
      } catch(e) {
        // ORDEN RECHAZADA POR EL BROKER — se registra en el strategy log, no solo
        // en consola (2026-08-10).
        //
        // Antes el error vivia unicamente en signal.tradierOrder.error y en los
        // logs de Railway. El 10-ago eso escondio la PRIMERA señal de 1DTE que
        // genero el sistema: gate pasado, strikes elegidos, credito calculado, y
        // la orden rebotada por un "price must be greater than 0". La señal quedo
        // PENDING y en el strategy log no habia absolutamente nada — el mismo
        // sitio donde se mira todo lo demas mostraba un dia sin novedades.
        //
        // Una señal que se genera y no se ejecuta es el evento MAS importante de
        // registrar: significa que la estrategia acerto el setup y perdio el
        // trade por plomeria.
        signal.tradierOrder = { error: e.message };
        console.error('[Tradier-REV] ❌ Error enviando orden:', e.message);
        await anotarFalloDeOrden({ familia: 'REVERSION', error: e, ctx, strikes: signal.strikes });
      }
    }

    const signals = loadSPXSignals();
    signals.unshift(signal);
    saveSPXSignals(signals.slice(0, 50));
    const successReason = `Señal generada: ${strategy} ${signal.strikes?.shortStrike}/${signal.strikes?.longStrike} (${patronReversion.pattern}, score ${scoreResult.score}%)`;
    console.log(`[SPX-REV] ✅ ${successReason}`);
    // ext8/rsi/checks/fase5m/velas5m se suman aca el 2026-08-23: SIGNAL_BUILT era
    // la UNICA etapa que no guardaba con que alejamiento ni con que checks se
    // habia disparado, justo en las evaluaciones que terminan en trade. Al
    // analizar los 3 trades del 21-ago hubo que deducir el alejamiento de las
    // evaluaciones vecinas porque el de la señal no estaba en ningun lado.
    logStrategyEvent({ strategyFamily: 'REVERSION', etTime: ctx.etTime, stage: 'SIGNAL_BUILT', passed: true, reason: successReason, snapshot: buildStrategySnapshot(ctx, { direction, ext8, rsi, score: scoreResult.score, minScore: scoreResult.minScore, strategy, pattern: patronReversion.pattern, checks: scoreResult.checks, fase5m: weinstein5m?.fase ?? null, velas5m: closes5.length }) });
  } catch(e) {
    console.error('[SPX-REV] Error:', e.message);
  }
}
cicloDeTrading(checkAlejamientoSMA, 60 * 1000); // cada 60s — solo puede confirmar con una vela de 2m ya cerrada

// ── Reversion de APERTURA (2026-09-28, reset de la familia REVERSION) ────────
//
// Decision del usuario: la reversion de media manana (checkAlejamientoSMA) pasa
// a SOMBRA (smaReversion.tradierAutoExecute:false — evalua y registra, no
// opera) y la familia opera solo esto: dias con gap y la apertura lejos de las
// EMAs de 15m; se entra en el giro de 2m y se sale al tocar la EMA10 de 2m.
// Logica pura y su backtest en src/reversion_apertura.js.
//
// Mismo instrumento que la reversion anterior (credit spread 0DTE con
// smaReversion.targetDelta/spreadWidth), mismo monitor de salida
// (checkAlejamientoSMATPSL), que lee de cada ejecucion su objetivo, su stop y
// su time stop. Kill-switch propio: smaReversion.apertura.tradierAutoExecute.
const reversionApertura = require('./src/reversion_apertura');

// Velas CON sello de tiempo — velas2mDeSigma devuelve las barras sin `t`, y aca
// hace falta saber cuales son de hoy y cuales ya cerraron. Sigma primero (norma
// 7); si la serie no esta fresca o tiene huecos, Yahoo.
function velasSigmaConTiempo(archivo, pasoMs, maxEdadSeg) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { return null; }
  const velas = (doc?.velas || []).filter(v => v && Number.isFinite(v.t));
  if (velas.length < 30) return null;
  if (edadDesdeCierre(velas[velas.length - 1], pasoMs) > maxEdadSeg) return null;
  const diaET = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  for (let i = 1; i < velas.length; i++) {
    if (velas[i].t - velas[i - 1].t === pasoMs) continue;
    if (diaET(velas[i].t) !== diaET(velas[i - 1].t)) continue;
    return null;
  }
  return velas.map(v => ({ t: v.t, o: v.o, h: v.h, l: v.l, c: v.c }));
}
async function velasYahooConTiempo(intervalo, rango) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=${intervalo}&range=${rango}`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j = await r.json();
  const res = j.chart?.result?.[0];
  const q = res?.indicators?.quote?.[0] || {};
  return (res?.timestamp || []).map((ts, i) => ({ t: ts * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i] }))
    .filter(v => [v.o, v.h, v.l, v.c].every(x => x != null));
}
async function velasApertura() {
  let v2 = velasSigmaConTiempo(SIGMA_VELAS2M_FILE, 2 * 60 * 1000, 240), f2 = 'sigma';
  if (!v2) { try { v2 = await velasYahooConTiempo('2m', '5d'); f2 = 'yahoo'; } catch (e) { v2 = null; } }
  let v15 = velasSigmaConTiempo(SIGMA_VELAS15M_FILE, 15 * 60 * 1000, 1800), f15 = 'sigma';
  if (!v15) { try { v15 = await velasYahooConTiempo('15m', '10d'); f15 = 'yahoo'; } catch (e) { v15 = null; } }
  return { v2: v2 ? v2.slice(-150) : null, v15: v15 ? v15.slice(-100) : null, fuente2m: f2, fuente15m: f15 };
}

// El filtro del dia se decide una vez (con la primera vela de 15m de hoy) y se
// registra una vez; la ultima vela evaluada se recuerda para no llenar el
// strategy log (tope 5000) con la misma evaluacion cada 30s.
let aperturaDiaMemo = null;
let aperturaUltimaVelaLog = null;

// Una sola vuelta a la vez. cicloDeTrading es un setInterval de 30s y la vuelta
// que entra mira el cupo (maxTradesDia) al PRINCIPIO pero guarda la ejecucion al
// FINAL, despues de la orden, la cadena sombra y el paper. Tras un apagon de
// Tradier eso tarda mas de 30s: el 2-oct-2026 la vuelta siguiente arranco antes
// de que la primera guardara, vio el cupo libre y entraron 3 bear calls en 1
// minuto (9:55:32, 9:55:57, 9:56:29). Si la anterior sigue viva, esta no corre.
let aperturaEnCurso = false;
async function checkReversionApertura() {
  if (aperturaEnCurso) return;
  aperturaEnCurso = true;
  try { await checkReversionAperturaVuelta(); } finally { aperturaEnCurso = false; }
}

async function checkReversionAperturaVuelta() {
  try {
    if (!isMarketHours()) return;
    const et = getETHour();
    const mins = et.hour * 60 + et.min;
    if (mins < 9 * 60 + 32 || mins > 10 * 60 + 20) return;
    const spxConfig = loadSPXConfig();
    const cfg = (spxConfig.trading || SPX_CONFIG_DEFAULTS.trading).smaReversion || SPX_CONFIG_DEFAULTS.trading.smaReversion;
    const ap = reversionApertura.conDefaults(cfg.apertura);
    if (!ap.activo) return;
    const etTime = `${et.hour}:${String(et.min).padStart(2, '0')}`;
    const hoy = todayStrET();

    const hoyYa = loadTradierExecutions().filter(e =>
      e.strategyFamily === 'REVERSION' && e.modo === 'APERTURA' &&
      fechaET(new Date(e.timestamp)) === hoy && e.status !== 'canceled');
    if (hoyYa.length >= ap.maxTradesDia) return;

    const ahora = Date.now();
    const { v2, v15, fuente2m, fuente15m } = await velasApertura();
    if (!v15 || !v2) {
      if (aperturaUltimaVelaLog !== 'sin-velas') {
        aperturaUltimaVelaLog = 'sin-velas';
        logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'APERTURA_SIN_VELAS', passed: false,
          reason: `Sin velas utilizables (2m: ${v2 ? 'ok' : 'no'}, 15m: ${v15 ? 'ok' : 'no'}) ni en Sigma ni en Yahoo` });
      }
      return;
    }

    if (!aperturaDiaMemo || aperturaDiaMemo.fecha !== hoy) {
      const dia = reversionApertura.evaluarDia(v15, ahora, ap);
      if (!dia.fecha) return;  // todavia no hay vela de 15m de hoy: se reintenta
      aperturaDiaMemo = { fecha: hoy, dia, fuente15m };
      console.log(`[SPX-REV-AP] ${dia.apto ? '✅' : '—'} Dia ${dia.apto ? 'APTO' : 'no apto'}: ${dia.motivo}`);
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: dia.apto ? 'APERTURA_DIA_APTO' : 'APERTURA_DIA_NO_APTO',
        passed: dia.apto, reason: dia.motivo, snapshot: { ...dia, fuente15m } });
    }
    const dia = aperturaDiaMemo.dia;
    if (!dia.apto) return;

    const ent = reversionApertura.evaluarEntrada(v2, dia, ahora, ap);
    if (!ent.entra) {
      if (ent.velaT && ent.velaT !== aperturaUltimaVelaLog) {
        aperturaUltimaVelaLog = ent.velaT;
        logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'APERTURA_SIN_GATILLO', passed: false,
          reason: ent.motivo, snapshot: { ...ent, fuente2m } });
      }
      return;
    }

    const ctx = await buildSPXContext();
    if (ctx.spotFiable === false) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'SPOT_NO_FIABLE', passed: false,
        reason: `Spot no fiable: ${ctx.spotFuente || 'sin fuente'} con ${ctx.spotEdadSeg ?? '?'}s — no se abre la reversion de apertura` });
      return;
    }
    // La vela cerrada decide el gatillo; el spot en vivo decide si todavia hay
    // trade. Ver validarPrecioVivo (caso del 2-oct-2026).
    const vivo = reversionApertura.validarPrecioVivo(ent, ctx.spxPrice);
    if (!vivo.ok) {
      const clave = `vivo-${ent.velaT}`;
      if (aperturaUltimaVelaLog !== clave) {
        aperturaUltimaVelaLog = clave;
        logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'APERTURA_PRECIO_VIVO', passed: false,
          reason: vivo.motivo, snapshot: { ...ent, spot: ctx.spxPrice, spotFuente: ctx.spotFuente, restantePts: vivo.restantePts } });
      }
      return;
    }
    ent.restantePtsAlEntrar = vivo.restantePts;
    ent.spotAlEntrar = ctx.spxPrice;
    const direction = ent.direction;
    const strategy = direction === 'BULLISH' ? 'BULL_PUT_SPREAD' : 'BEAR_CALL_SPREAD';
    const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX`);
    const chainData = await chainRes.json();
    const strikes = findStrikesByDelta(chainData.expirations || [], strategy, ctx.spxPrice, '0DTE', cfg.targetDelta, cfg.spreadWidth);
    if (!strikes || !strikes.shortStrike) {
      logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'NO_STRIKES', passed: false,
        reason: `Apertura: no se encontraron strikes con delta ${cfg.targetDelta}`, snapshot: { ...ent } });
      return;
    }
    const contracts = 1;
    const signal = buildSignalSummary(strategy, strikes, {
      valid: true, strategy, isCredit: true, expType: '0DTE', spreadWidth: cfg.spreadWidth, contracts,
    }, {
      direction, spxPrice: ctx.spxPrice, vix: ctx.vix, ivRank: ctx.ivRank,
      gammaRegime: ctx.gex?.regime, callWall: ctx.gex?.callWall, putWall: ctx.gex?.putWall,
      gammaFlip: ctx.gex?.gammaFlip, maxPain: ctx.gex?.maxPain,
      technicalStop: null, technicalStopSource: null, etTime: ctx.etTime,
    });
    signal.strategyFamily = 'REVERSION';
    signal.modo = 'APERTURA';
    signal.notes = `Reversion de apertura — gap ${dia.direccionGap} ${dia.gapPct}%, ${ent.motivo}, objetivo EMA10 2m ${ent.ema10}`;
    const successReason = `Apertura: ${strategy} ${strikes.shortStrike}/${strikes.longStrike} — ${ent.motivo}`;

    if (IS_PRODUCTION && ap.tradierAutoExecute) {
      try {
        const order = await tradier.placeSpreadOrder({
          strategy, underlyingRoot: 'SPXW', expiry: strikes.expiry,
          shortStrike: strikes.shortStrike, longStrike: strikes.longStrike, quantity: contracts,
          netLimitPrice: limiteDeAperturaVertical(strategy, strikes.premium, spxConfig.trading),
        });
        signal.tradierOrder = { orderId: order.orderId, status: order.status, legs: order.legs };
        anotarOrdenAceptada({ familia: 'REVERSION', ctx });
        signal.status = 'EXECUTED';
        signal.actionAt = new Date().toISOString();
        console.log(`[Tradier-REV-AP] ✅ Orden enviada: ${order.orderId} (${order.status}) — ${strategy} ${strikes.shortStrike}/${strikes.longStrike}`);
        let sombraApertura = null;
        try {
          sombraApertura = await capturarSombraCadena({
            expiry: strikes.expiry, shortStrike: strikes.shortStrike, longStrike: strikes.longStrike,
            tipo: strategy === 'BULL_PUT_SPREAD' ? 'P' : 'C', legs: order.legs,
          });
        } catch (e) { console.warn('[SOMBRA-REV-AP] no se pudo capturar la apertura:', e.message); }
        const paperEntry = await marcarPaper(order.legs, 'apertura');
        await withExecutionsLock(() => {
          const execs = loadTradierExecutions();
          execs.unshift({
            id:             `tex-${Date.now()}`,
            signalId:       signal.id,
            timestamp:      signal.timestamp,
            strategy,
            strategyFamily: 'REVERSION',
            modo:           'APERTURA',
            algoVersion:    sellarVersion(spxConfig, 'REVERSION'),
            direction,
            strikes:        signal.strikes,
            expiry:         strikes.expiry,
            contracts,
            orderId:        order.orderId,
            legs:           order.legs,
            status:         'submitted',
            entryFillPrice: null,
            creditReceived: null,
            paperEntry, paperExit: null, paperPnl: null,
            // Lo que lee checkAlejamientoSMATPSL. Los nombres son los historicos
            // de la familia; aca el stop NO sale de una vela ancla sino del
            // extremo de las ultimas velas de 2m +/- stopBufferPts.
            entryPrice:      ent.entrada,
            entryCandleLow:  direction === 'BULLISH' ? ent.stop : null,
            entryCandleHigh: direction === 'BEARISH' ? ent.stop : null,
            stopTimeframe:   '2m',
            smaTarget:       ent.ema10,      // EMA10 de 2m al entrar — respaldo si el objetivo movil no se puede leer
            objetivoMovilEma10_2m: true,     // el monitor recalcula la EMA10 de 2m en cada vuelta
            earlyExitPct:    1.0,            // salida al TOCAR la EMA, no antes
            timeStopVelas:   Math.round(ap.timeStopMin / 2),
            apertura:        { dia, entrada: ent, fuente2m, fuente15m: aperturaDiaMemo.fuente15m },
            gammaFuente:     ctx.gex?.source ?? null,
            gammaRegimen:    ctx.gex?.regime ?? null,
            sombraApertura,
            filledAt:   null,
            closedAt:   null,
            closeReason: null,
            pnl:        null,
            pnlSource:  null,
          });
          saveTradierExecutions(execs);
        });
      } catch (e) {
        signal.tradierOrder = { error: e.message };
        console.error('[Tradier-REV-AP] ❌ Error enviando orden:', e.message);
        await anotarFalloDeOrden({ familia: 'REVERSION', error: e, ctx, strikes: signal.strikes });
      }
    } else {
      console.log(`[SPX-REV-AP] (${IS_PRODUCTION ? 'kill-switch apagado' : 'local'}, no ejecuta) ${successReason}`);
    }
    const signals = loadSPXSignals();
    signals.unshift(signal);
    saveSPXSignals(signals.slice(0, 50));
    console.log(`[SPX-REV-AP] ✅ ${successReason}`);
    logStrategyEvent({ strategyFamily: 'REVERSION', etTime, stage: 'SIGNAL_BUILT', passed: true, reason: successReason,
      snapshot: { modo: 'APERTURA', dia, entrada: ent, fuente2m } });
  } catch (e) {
    console.error('[SPX-REV-AP] Error:', e.message);
  }
}
cicloDeTrading(checkReversionApertura, 30 * 1000); // cada 30s: la vela de 2m cierra y se decide en menos de medio ciclo

// ── Monitor de cierre de Alejamiento de SMA — rapido (15-20s, el hold es de
// minutos) y por PRECIO del SPX, no por % de credito como las otras dos
// estrategias (decision explicita del usuario, fiel al setup de Luis Silva):
// TP = toque de SMA8, SL = ruptura de la vela de entrada, + stop de tiempo.
async function checkAlejamientoSMATPSL() {
  if (!isMarketHours()) return;
  return withExecutionsLock(checkAlejamientoSMATPSLImpl);
}
async function checkAlejamientoSMATPSLImpl() {
  try {
    const executions = loadTradierExecutions();
    const abiertas = executions.filter(e =>
      e.strategyFamily === 'REVERSION' && (e.status === 'submitted' || e.status === 'filled')
    );
    if (!abiertas.length) return;

    let cambios = false;
    for (const ex of abiertas) {
      if (ex.status === 'submitted') {
        const order = await tradier.getOrder(ex.orderId);
        if (order) {
          const fillCheck = verificarFillPorPata(order, ex.contracts);
          if (fillCheck.completo) {
            ex.status = 'filled';
            ex.entryFillPrice = order.avg_fill_price || null;
            ex.creditReceived = ex.entryFillPrice != null ? Math.abs(parseFloat(ex.entryFillPrice)) : null;
            ex.filledAt = new Date().toISOString();
            cambios = true;
            console.log(`[Tradier-REV-TPSL] Orden ${ex.orderId} llenada`);
          } else if (fillCheck.parcial) {
            console.error(`[Tradier-REV-TPSL] 🚨 Fill parcial/desbalanceado en orden ${ex.orderId}.`);
            if (IS_PRODUCTION) {
              const cerradas = await aplanarPatasParciales(fillCheck.detalle, 'SPXW');
              ex.status      = 'closed_emergency_partial';
              ex.closedAt    = new Date().toISOString();
              ex.closeReason = 'PARTIAL_FILL_EMERGENCY';
              ex.pnlSource   = 'emergencia_fill_parcial';
              cambios = true;
            } else {
              console.log(`[Tradier-REV-TPSL] (local, no ejecuta) detectaría fill parcial en orden ${ex.orderId}.`);
            }
          } else if (await verificarAperturaAtascada(ex, order, 'Tradier-REV-TPSL')) {
            cambios = true;
          }
        }
        continue;
      }

      // Mismo fix que checkDirectionalTPSLImpl (2026-07-15) — este monitor corre
      // cada 15s, el más agresivo de los tres, así que sin este freno era el más
      // expuesto a apilar órdenes de cierre repetidas si la primera no se llenaba
      // al instante.
      //
      // Y por lo mismo es el mas expuesto a un cierre RECHAZADO que pase
      // inadvertido: corriendo cada 15s acumula intentos mucho mas rapido que
      // los otros dos. Ver verificarCierreAnterior (2026-08-13).
      if (await verificarCierreAnterior(ex, 'Tradier-REV-TPSL')) cambios = true;
      if (await frenoDeCierre(ex, 'Tradier-REV-TPSL')) { cambios = true; continue; }

      const CLOSE_ORDER_COOLDOWN_MS = 2 * 60 * 1000;
      if (ex.closeOrderSentAt && (Date.now() - new Date(ex.closeOrderSentAt).getTime()) < CLOSE_ORDER_COOLDOWN_MS) {
        continue;
      }

      // Precio actual del SPX, verificando que sea de AHORA. Esta estrategia es
      // la mas expuesta de las tres: TODA su salida es por nivel de precio
      // (toca la SMA8, rompe la vela de entrada), no hay stop economico que la
      // respalde si el numero esta viejo. Con un precio congelado podia tanto
      // no cerrar un objetivo ya tocado como cerrar por una invalidacion que no
      // ocurrio. Sin dato fiable se salta el ciclo, igual que ya hacia cuando
      // el fetch fallaba — la posicion queda abierta, que es lo reversible.
      const spot = await precioSPXFresco({ rapido: true });
      if (!spot || spot.edadSeg > MAX_EDAD_SPOT_SEG) { avisarSpotNoFiable('REV-TPSL', spot); continue; }
      spotOk('REV-TPSL');
      const price = spot.price;

      const isBullish = ex.direction === 'BULLISH';
      const cfg = (loadSPXConfig().trading || {}).smaReversion || SPX_CONFIG_DEFAULTS.trading.smaReversion;
      const candlesElapsed = ex.filledAt ? Math.floor((Date.now() - new Date(ex.filledAt).getTime()) / (2 * 60 * 1000)) : 0;

      // 2026-07-27, a pedido explicito del usuario: esta estrategia cierra por
      // NIVEL DE PRECIO del SPX (toca la SMA8 objetivo / rompe la vela de entrada),
      // no por el P&L real del spread de opciones -- a diferencia de Direccional/
      // Iron Condor, donde "TP"/"SL" SI equivalen a ganancia/perdida real. Usar las
      // mismas etiquetas "TP"/"SL" aca era enganoso: un caso real mostro un cierre
      // "TP" con -$30 (el precio llego al objetivo, pero el spread igual perdio
      // valor en el camino) -- parecia un bug de calculo, pero el numero era
      // correcto, solo la etiqueta prometia algo que el mecanismo de salida nunca
      // garantizo. Renombrado a PRECIO_OBJETIVO/PRECIO_INVALIDACION para que el
      // nombre describa el evento real (nivel de precio tocado), no un resultado
      // de P&L que no controla. La logica de CUANDO cerrar no cambia en nada.
      // Salida anticipada (2026-08-01, a pedido del usuario, citando a Luis Sigma:
      // "salgo antecitos de que me toque la media movil 8") — en vez de exigir que
      // el precio TOQUE la SMA8 objetivo (100% de la distancia desde la entrada),
      // cierra al alcanzar earlyExitPct (default 0.9 = 90%, subido de 0.6 el
      // 2026-08-02 a pedido explicito del usuario) de esa distancia.
      // ex.entryPrice no existe en ejecuciones creadas antes de este cambio -- para
      // esas cae al comportamiento anterior (objetivo = smaTarget completo) en vez
      // de romper con un calculo sin ancla real.
      // Los parametros de salida viajan en la ejecucion cuando la estrategia que
      // la abrio los fija (reversion de APERTURA, 2026-09-28: toca la EMA, time
      // stop de 30 min). Sin ellos, los de config de siempre.
      const earlyExitPct = ex.earlyExitPct ?? cfg.earlyExitPct ?? 1.0;
      let objetivo = ex.smaTarget;
      if (ex.objetivoMovilEma10_2m) {
        // EMA10 de 2m de la ultima vela cerrada, igual que el backtest. Si la
        // serie no esta fresca se queda con la EMA congelada al entrar.
        const v2 = velasSigmaConTiempo(SIGMA_VELAS2M_FILE, 2 * 60 * 1000, 240);
        const e10 = v2 ? reversionApertura.ema10_2m(v2, Date.now()) : null;
        if (e10 != null) objetivo = e10;
      }
      const objetivoAjustado = (ex.entryPrice != null)
        ? ex.entryPrice + (objetivo - ex.entryPrice) * earlyExitPct
        : objetivo;

      let cerrarPor = null;
      if      (isBullish  && price >= objetivoAjustado)  cerrarPor = 'PRECIO_OBJETIVO';
      else if (!isBullish && price <= objetivoAjustado)  cerrarPor = 'PRECIO_OBJETIVO';
      else if (isBullish  && price < ex.entryCandleLow)  cerrarPor = 'PRECIO_INVALIDACION';
      else if (!isBullish && price > ex.entryCandleHigh) cerrarPor = 'PRECIO_INVALIDACION';
      else if (candlesElapsed >= (ex.timeStopVelas || cfg.maxCandlesTimeStop || 5)) cerrarPor = 'TIME_STOP';

      if (!cerrarPor && debeForzarCierrePorHorario(ex)) {
        cerrarPor = 'CIERRE_PRE_CLOSE_30MIN';
        console.log(`[Tradier-REV-TPSL] ⏰ Cierre forzado por horario (30 min antes del cierre) — orden ${ex.orderId}`);
      }
      if (!cerrarPor) continue;

      if (!IS_PRODUCTION) {
        console.log(`[Tradier-REV-TPSL] (local, no ejecuta) tocaría cerrar por ${cerrarPor} — orden ${ex.orderId}.`);
        continue;
      }

      try {
        // Proteccion de precio al cerrar (2026-07-20, ver nota junto a closeSpreadOrder
        // en src/tradier.js) — este monitor no traia cotizaciones de las patas (solo el
        // precio del SPX para decidir TP/SL por nivel), asi que se piden acá recien antes
        // de cerrar. Si no se pueden traer, se cierra a mercado sin proteccion (mejor
        // salir sin colchon que no salir — este monitor cierra por invalidacion de precio,
        // no conviene demorar el cierre esperando una cotizacion que no llega).
        let worstNetPrice;
        try {
          // EN VIVO (2026-08-16): el colchon de precio se calculaba sobre el mark del
          // sandbox, diferido ~15 min. Un colchon construido sobre un precio viejo
          // protege de un mercado que ya no existe.
          const cotCierre = await cotizarPatasFresco([ex.legs.shortSym, ex.legs.longSym], 'Tradier-REV-TPSL');
          const qc = {};
          if (cotCierre) {
            qc[ex.legs.shortSym] = cotCierre.q[ex.legs.shortSym].mark;
            qc[ex.legs.longSym]  = cotCierre.q[ex.legs.longSym].mark;
            ex.fuenteCotizacionCierre = cotCierre.fuente;
          }
          if (qc[ex.legs.shortSym] != null && qc[ex.legs.longSym] != null) {
            // Mismo piso que checkDirectionalTPSLImpl (fix 2026-07-28) — Reversion
            // solo abre credito hoy asi que este caso no se ha visto en la practica,
            // pero deja la funcion correcta si algun dia abre debito tambien.
            const bufferPts = (loadSPXConfig().trading || {}).closeSlippageBufferPts ?? 1.0;
            const netValueAlCerrarRev = qc[ex.legs.longSym] - qc[ex.legs.shortSym];
            worstNetPrice = netValueAlCerrarRev >= 0
              ? Math.max(netValueAlCerrarRev - bufferPts, 0)
              : netValueAlCerrarRev - bufferPts;
          }
        } catch(eq) { console.warn(`[Tradier-REV-TPSL] No se pudo cotizar para proteger el cierre de ${ex.orderId}, cierra a mercado:`, eq.message); }

        // Libera las patas antes de reintentar: una orden fantasma del sandbox
        // (padre 'open' con patas 'filled') hace que el broker RECHACE todo
        // cierre nuevo sobre esas mismas patas — ver cancelarOrdenesVivasDeLasPatas.
        await cancelarOrdenesVivasDeLasPatas(ex);
        const closeResultRev = await tradier.closeSpreadOrder({
          strategy:       ex.strategy,
          underlyingRoot: 'SPXW',
          expiry:         ex.expiry,
          shortStrike:    ex.strikes.shortStrike,
          longStrike:     ex.strikes.longStrike,
          quantity:       ex.contracts,
          worstNetPrice,
        });
        // Guardar el orderId de cierre (2026-07-27, ver resolverPnlDesdeOrdenes) —
        // permite calcular el P&L real desde los fills reales en vez de /gainloss.
        ex.closeOrderId = closeResultRev?.orderId ?? null;

        // Sombra de la cadena tambien al CERRAR: el retraso se paga en las dos
        // puntas y hasta ahora solo se podia estimar en la apertura.
        try {
          ex.sombraCierre = await capturarSombraCadena({
            expiry: ex.expiry, shortStrike: ex.strikes.shortStrike, longStrike: ex.strikes.longStrike,
            tipo: ex.strategy === 'BULL_PUT_SPREAD' ? 'P' : 'C', legs: ex.legs,
          });
          if (ex.sombraCierre?.difRetraso != null) {
            console.log(`[SOMBRA-REV] cierre — tasty ${ex.sombraCierre.tasty.net} vs tradier ` +
              `${ex.sombraCierre.tradier.net} (retraso ${ex.sombraCierre.difRetraso})`);
          }
        } catch (e) { console.warn('[SOMBRA-REV] no se pudo capturar el cierre:', e.message); }

        // Trazabilidad del precio que DECIDIO la salida (2026-09-10, decision del
        // usuario sobre el hallazgo del Ingeniero de Datos del 26-ago: opcion 1).
        // Los otros dos monitores y el cierre manual escriben estos campos; esta
        // rama no pasaba por ninguno, y 33 cierres de Reversion quedaron sin forma
        // de saber si salieron sobre un spot viejo — justo el modo de falla que
        // "Sin precio fiable los monitores NO actuan" existe para evitar. Aca lo
        // que decide es el SPX, no las patas, asi que se sella el spot.
        ex.fuenteCotizacionTPSL  = `spot_${spot.fuente}`;
        ex.edadCotizacionTPSLSeg = spot.edadSeg;

        // Cierre del libro paper — ver cerrarLibroPaper.
        await cerrarLibroPaper(ex, 'PAPER-REV');
        // Bug real encontrado 2026-07-10 (misma familia que el fix de IC/direccional,
        // ver comentario en checkIronCondorTPSLImpl): acá se marcaba status='closed' de
        // inmediato con pnlSource='precio_spx_auto', pero NINGÚN código calculaba el pnl
        // después — checkTradierExecutions (la reconciliación pasiva que sí trae el P&L
        // real de getClosedPnl) solo mira status='filled', nunca 'closed', así que el
        // P&L de esta estrategia se quedaba en null para siempre. Fix: dejar 'filled' a
        // propósito para que la reconciliación pasiva lo complete en su próximo ciclo.
        sellarCierre(ex, cerrarPor, 'Tradier-REV-TPSL');
        ex.closeOrderSentAt = new Date().toISOString(); // ver CLOSE_ORDER_COOLDOWN_MS arriba
        cambios = true;
        console.log(`[Tradier-REV-TPSL] ✅ Cerrado por ${cerrarPor} — orden ${ex.orderId}`);
      } catch(e) {
        console.error(`[Tradier-REV-TPSL] ❌ Error cerrando ${ex.orderId}:`, e.message);
      }
    }

    if (cambios) saveTradierExecutions(executions);
  } catch(e) {
    console.error('[Tradier-REV-TPSL] Error:', e.message);
  }
}
cicloDeTrading(checkAlejamientoSMATPSL, 15 * 1000); // cada 15s — hold de minutos, necesita reaccionar rapido

// ── Muestreo periodico de la sombra Tasty vs Tradier ──────────────────────
// La sombra pegada a cada trade (sombraApertura/sombraCierre) da 2 o 3 muestras
// por dia: para caracterizar cuanto cuesta el retraso del sandbox harian falta
// semanas. Esto muestrea las mismas dos cadenas cada 5 min en la ventana de
// Reversion, sobre los strikes que la estrategia usaria AHORA (ATM delta 0.50,
// ancho 10), haya trade o no. Unas 42 muestras por dia en vez de 3.
//
// Es solo observacional: no decide, no ejecuta, no bloquea. Va entero en un try
// y cualquier fallo se traga sin tocar nada mas.
const SOMBRA_FILE = path.join(DATA_DIR, 'sombra_cadenas.json');
const SOMBRA_MAX = 5000;

async function muestrearSombraCadena() {
  try {
    if (!isMarketHours()) return;
    const et = getETHour();                       // nowET() NO existe — es getETHour()
    const gate = evaluateReversionGate(et.hour, et.min);
    if (!gate.valid) return;                      // misma ventana que la estrategia

    const cfgRev = (loadSPXConfig().trading || {}).smaReversion || {};
    const spot = await precioSPXFresco({ rapido: true });
    if (!spot?.price) return;

    const chainRes = await fetch(`http://localhost:${process.env.PORT||3000}/api/option-chain/SPX`);
    const chainData = await chainRes.json();
    // Se muestrean los dos lados: los strikes que se usarian si la señal fuera
    // alcista y si fuera bajista. Asi la muestra no depende de hacia donde se
    // movio el mercado ese dia.
    for (const estrategia of ['BULL_PUT_SPREAD', 'BEAR_CALL_SPREAD']) {
      const k = findStrikesByDelta(chainData.expirations || [], estrategia, spot.price, '0DTE',
                                   cfgRev.targetDelta ?? 0.50, cfgRev.spreadWidth ?? 10);
      if (!k?.shortStrike || !k?.longStrike) continue;
      const tipo = estrategia === 'BULL_PUT_SPREAD' ? 'P' : 'C';
      const legs = {
        shortSym: tradier.buildOccSymbol('SPXW', k.expiry, tipo, k.shortStrike),
        longSym:  tradier.buildOccSymbol('SPXW', k.expiry, tipo, k.longStrike),
      };
      const s = await capturarSombraCadena({
        expiry: k.expiry, shortStrike: k.shortStrike, longStrike: k.longStrike, tipo, legs,
      });
      if (!s?.tasty || !s?.tradier) continue;

      let hist = [];
      try { hist = JSON.parse(fs.readFileSync(SOMBRA_FILE, 'utf8')); } catch { /* primera vez */ }
      if (!Array.isArray(hist)) hist = [];
      hist.unshift({
        at: s.at, etTime: `${et.hour}:${String(et.min).padStart(2,'0')}`,
        estrategia, spx: spot.price, spotFuente: spot.fuente,
        shortStrike: k.shortStrike, longStrike: k.longStrike,
        tastyNet: s.tasty.net, tradierNet: s.tradier.net,
        tradierCruzando: s.tradier.netCruzando,
        difRetraso: s.difRetraso, difCruce: s.difCruce,
        edadCotizacionSeg: s.tradier.edadCotizacionSeg,
        anchoCorta: s.tradier.anchoCorta, anchoLarga: s.tradier.anchoLarga,
      });
      fs.writeFileSync(SOMBRA_FILE, JSON.stringify(hist.slice(0, SOMBRA_MAX), null, 2), 'utf8');
    }
  } catch (e) {
    console.warn('[SOMBRA] muestreo fallido (no afecta nada):', e.message);
  }
}
cicloDeTrading(muestrearSombraCadena, 5 * 60 * 1000);

// Lectura del muestreo, con el reparto ya calculado.
app.get('/api/spx/sombra-cadenas', (req, res) => {
  let hist = [];
  try { hist = JSON.parse(fs.readFileSync(SOMBRA_FILE, 'utf8')); } catch { /* sin datos aun */ }
  if (!Array.isArray(hist)) hist = [];
  let filtrado = hist;
  if (req.query.date) filtrado = filtrado.filter(e => (e.at || '').slice(0, 10) === req.query.date);

  const med = (a) => { if (!a.length) return null; const s = [...a].sort((x,y)=>x-y); return +s[Math.floor(s.length/2)].toFixed(3); };
  const conDato = filtrado.filter(e => e.difRetraso != null);
  const resumen = {
    muestras: filtrado.length,
    conRetrasoMedido: conDato.length,
    // Lo que cuesta el RETRASO: cuanto se separa la cadena en vivo de la diferida.
    retrasoMedianoPts: med(conDato.map(e => e.difRetraso)),
    retrasoAbsMedianoPts: med(conDato.map(e => Math.abs(e.difRetraso))),
    // Lo que cuesta CRUZAR el bid/ask.
    cruceMedianoPts: med(filtrado.filter(e => e.difCruce != null).map(e => e.difCruce)),
    // Cuan viejo esta de verdad el dato del sandbox.
    edadCotizacionMedianaMin: (() => {
      const m = med(filtrado.filter(e => e.edadCotizacionSeg != null).map(e => e.edadCotizacionSeg));
      return m == null ? null : +(m / 60).toFixed(1);
    })(),
    creditoMedianoTasty: med(filtrado.map(e => e.tastyNet).filter(v => v != null)),
  };
  res.json({ ok: true, resumen, muestras: req.query.full === 'true' ? filtrado : filtrado.slice(0, 50) });
});

// POST /api/tradier/executions/clear — limpieza manual del historial (uso puntual,
// para arrancar en limpio antes de una sesion de mercado real).
app.post('/api/tradier/executions/clear', async (req, res) => {
  await withExecutionsLock(() => saveTradierExecutions([]));
  res.json({ ok: true, cleared: true });
});

// POST /api/tradier/executions/add — insercion manual puntual (uso de emergencia,
// para reconciliar una posicion real en Tradier que por algun motivo no quedo
// registrada por checkIronCondor/webhook, y que el monitor de TP/SL necesita
// conocer para poder gestionarla).
app.post('/api/tradier/executions/add', async (req, res) => {
  const total = await withExecutionsLock(() => {
    const executions = loadTradierExecutions();
    executions.unshift(req.body);
    saveTradierExecutions(executions);
    return executions.length;
  });
  res.json({ ok: true, added: true, total });
});

// POST /api/tradier/executions/:id/patch — correccion manual puntual de un registro
// ya existente (ej. pnl/pnlSource/closeReason que la reconciliacion pasiva dejo en
// 'pendiente_verificar' porque el gain_loss de Tradier todavia no estaba asentado
// en el momento del chequeo). Mezcla superficialmente los campos dados, no reemplaza
// el registro completo.
app.post('/api/tradier/executions/:id/patch', async (req, res) => {
  const result = await withExecutionsLock(() => {
    const executions = loadTradierExecutions();
    const idx = executions.findIndex(e => e.id === req.params.id);
    if (idx === -1) return { ok: false, error: 'not_found' };
    executions[idx] = { ...executions[idx], ...sellarFlag(executions[idx], req.body) };
    saveTradierExecutions(executions);
    return { ok: true, execution: executions[idx] };
  });
  if (!result.ok) return res.status(404).json(result);
  res.json(result);
});

// DELETE /api/tradier/executions/:id — borrado puntual de UN registro (2026-08-14)
//
// Hasta ahora la unica forma de sacar un registro del historial era
// POST /executions/clear, que vacia los 170 de golpe. Para el caso que motivo
// esto —un huerfano que jamas se va a poder reconciliar— eso es una motosierra.
//
// Caso real que lo origino: el Iron Condor 1DTE del 12-ago (orden 36940101,
// put 7690/7685 + call 7805/7810). Cerro por CIERRE_1DTE_HORA_TOPE el 13-ago a
// las 11:31 ET, pero el pnl quedo en null: intentarResolverPnl exige los fills
// reales de las dos ordenes y se niega a caer al /gainloss ambiguo, y el
// sandbox de Tradier despues purgo TODO el historial del 13-ago (getOrders no
// devuelve ni una orden de ese dia, /gainloss devuelve vacio). O sea que el
// "proximo reintento" que espera la reconciliacion pasiva no puede tener exito
// nunca: el dato no existe en ninguna fuente. El registro se quedaba en
// "⏳ Pendiente" para siempre, aparentando ser transitorio.
//
// Devuelve el registro borrado en la respuesta a proposito: es la unica traza
// que queda de lo que se saco, y sin ella un borrado por error seria mudo.
app.delete('/api/tradier/executions/:id', async (req, res) => {
  const result = await withExecutionsLock(() => {
    const executions = loadTradierExecutions();
    const idx = executions.findIndex(e => e.id === req.params.id);
    if (idx === -1) return { ok: false, error: 'not_found' };
    const [borrado] = executions.splice(idx, 1);
    saveTradierExecutions(executions);
    return { ok: true, borrado, total: executions.length };
  });
  if (!result.ok) return res.status(404).json(result);
  console.log(`[TRADIER-TRACK] 🗑️ Registro ${req.params.id} borrado a mano (orden ${result.borrado?.orderId}); quedan ${result.total}.`);
  res.json(result);
});

// POST /api/tradier/executions/:id/close-now — cierre manual forzado (2026-08-04)
//
// A pedido del usuario, despues del caso de la orden fantasma del 04-ago: cuando
// el sandbox deja una posicion trabada, el monitor reintenta y lo rechazan una y
// otra vez, y hasta ahora la unica salida era cancelar la orden a mano por fuera
// del sistema. Este boton hace lo mismo que el monitor pero por decision del
// usuario: libera las patas y coloca el cierre.
//
// Igual que los monitores, NO marca status='closed' ni graba el pnl — deja el
// registro en 'filled' para que la reconciliacion pasiva traiga el P&L real de
// los fills (ver la nota del 2026-07-10). Y respeta IS_PRODUCTION: en local no
// coloca nada, mismo criterio que el resto del sistema.
//
// Por defecto usa la misma proteccion de precio que los monitores (limite con
// colchon, ver el fix del 2026-07-20 que evito un cierre a mercado por encima
// del ancho del spread). `aMercado: true` la saltea, para el caso en que lo que
// se necesita es salir si o si.
// ── Cierre manual forzado — "plan B" cuando el robot se enreda (2026-08-04) ──
//
// A pedido del usuario: tiene que funcionar sobre CUALQUIER trade abierto —1, 2
// o 4 patas, SPX o La Rueda— y sin depender de nuestros propios registros, que
// son justamente lo que puede estar mal cuando hace falta usarlo.
//
// Por eso todo se deriva de la POSICION REAL en Tradier: qué patas hay y en qué
// dirección. Nuestro registro solo se usa DESPUES, para dejar el estado
// coherente; si no lo encuentra, igual cierra.
async function cerrarPosicionPorSimbolos(simbolos, { aMercado = false } = {}) {
  const pedidos = new Set((simbolos || []).filter(Boolean));
  if (!pedidos.size) throw new Error('Sin símbolos que cerrar');

  const posiciones = (await tradier.getPositions()).filter(p => pedidos.has(p.symbol));
  if (!posiciones.length) throw new Error('Esas patas ya no figuran abiertas en Tradier');

  // 1) Liberar las patas: una orden fantasma bloquea cualquier cierre nuevo.
  let canceladas = 0;
  try {
    for (const o of await tradier.getOrders()) {
      if (!['open', 'pending'].includes((o.status || '').toLowerCase())) continue;
      const legs = Array.isArray(o.leg) ? o.leg : (o.leg ? [o.leg] : []);
      const toca = pedidos.has(o.option_symbol) || legs.some(l => pedidos.has(l.option_symbol));
      if (!toca) continue;
      try { await tradier.cancelOrder(o.id); canceladas++;
            console.log(`[CIERRE-MANUAL] 🧹 Orden ${o.id} (${o.status}) cancelada — bloqueaba las patas.`); }
      catch (e) { console.error(`[CIERRE-MANUAL] No se pudo cancelar ${o.id}:`, e.message); }
    }
  } catch (e) { console.error('[CIERRE-MANUAL] Error listando órdenes:', e.message); }

  // 2) Cerrar. A mercado por defecto: acá lo que se busca es salir. La
  //    protección de precio de los monitores existe para cierres automáticos
  //    repetibles; este botón se usa cuando algo ya se torció.
  const root = (posiciones[0].symbol || '').match(/^[A-Z]+/)?.[0] || 'SPXW';
  const orden = await tradier.closeAnyPosition({
    underlyingRoot: root,
    legs: posiciones.map(p => ({ symbol: p.symbol, quantity: p.quantity })),
    type: 'market',
  });

  // 3) Dejar coherente nuestro registro (best-effort, nunca bloquea el cierre).
  const tocados = [];
  try {
    await withExecutionsLock(async () => {
      const all = loadTradierExecutions();
      for (const ex of all) {
        if (!['filled', 'submitted'].includes(ex.status)) continue;
        if (!Object.values(ex.legs || {}).some(sym => pedidos.has(sym))) continue;
        ex.closeOrderId = orden.orderId;
        // closeOrderSentAt engancha el cooldown de 2 min de los monitores
        // (CLOSE_ORDER_COOLDOWN_MS). Antes el cierre manual no lo seteaba, asi que
        // el guard no protegia nada: el monitor podia mandar una SEGUNDA orden de
        // cierre encima de la del usuario, sobre una posicion que ya estaba yendose.
        ex.closeOrderSentAt = new Date().toISOString();
        // Cierre del libro paper (2026-08-20). Los tres monitores automaticos ya
        // llamaban a cerrarLibroPaper al salir; el cierre manual no, asi que un
        // trade cerrado desde la bitacora quedaba con paperExit/paperPnl en null y
        // era el UNICO del dia sin resultado en la cadena real — justo el caso en
        // que el usuario intervino porque la pantalla no le cuadraba
        // (tex-1787240711305, 2026-08-20). Se marca aca, con la posicion recien
        // enviada a cerrar, que es el mismo instante en que marcan los monitores.
        await cerrarLibroPaper(ex, 'PAPER-MANUAL');
        sellarCierre(ex, 'MANUAL_FORZADO', 'manual');
        // 2026-08-22: `edadCotizacionTPSLSeg` quedaba en null y el chequeo de
        // calidad lo marcaba como campo faltante, semana tras semana (3 de cada
        // 4 cierres MANUAL_FORZADO).
        //
        // No era un descuido: en un cierre manual NO HAY decision automatica de
        // TP/SL, asi que no hay cotizacion con la que se haya decidido. El
        // defecto real es que `null` es ambiguo — no distingue "no aplica" de
        // "se nos olvido escribirlo", y esa duda obliga a revisar el caso cada
        // vez.
        //
        // Se marca explicitamente. La frescura que SI importa en un cierre
        // manual es la de la cadena con que se valoro la salida, y esa ya queda
        // en paperExit.edadSeg gracias a cerrarLibroPaper.
        ex.fuenteCotizacionTPSL  = 'cierre_manual';
        ex.edadCotizacionTPSLSeg = null;
        ex.notes = (ex.notes ? ex.notes + ' | ' : '') + 'Cierre manual forzado desde la bitácora.';
        tocados.push(ex.id);
      }
      if (tocados.length) saveTradierExecutions(all);
    });
  } catch (e) { console.error('[CIERRE-MANUAL] No se pudo marcar la ejecución SPX:', e.message); }

  try {
    await withWheelExecutionsLock(() => {
      const all = loadWheelTradingExecutions();
      let cambio = false;
      for (const ex of all) {
        if (ex.phase === 'CERRADO') continue;
        if (!pedidos.has(ex.leg?.optionSymbol)) continue;
        // Cerrar la Call de una Covered Call NO termina el ciclo: las acciones
        // siguen ahí, el ciclo vuelve a ASIGNADO y se venderá otra Call.
        // Cerrar el Put de un CSP sí lo termina.
        ex.phase  = ex.phase === 'CC_ACTIVA' ? 'ASIGNADO' : 'CERRADO';
        ex.status = ex.phase === 'ASIGNADO' ? ex.status : 'closed';
        // Sin esto el ciclo quedaba CERRADO pero SIN fecha de cierre ni P&L
        // (2026-08-05, reportado por el usuario: "envie un cierre manual, se
        // cerro, pero no veo el resultado en la bitacora"). Con closedAt vacio,
        // mapWheelExecution (src/metrics_tradier.js) cae en cascada hasta
        // openDate y archiva el ciclo en su fecha de APERTURA — ANET cerrado el
        // 05-ago aparecia bajo el 03-ago, donde nadie lo busca. Y sin pnl toma
        // totalCreditAccumulated entero, o sea la prima completa como si el put
        // hubiera expirado sin valor, ignorando lo que costo recomprarlo ($495
        // en vez de los ~$214 reales). closeOrderId deja el rastro para que
        // checkWheelExecutionFills resuelva el costo real cuando la orden llene.
        if (ex.phase === 'CERRADO') {
          ex.closedAt     = new Date().toISOString();
          ex.closeReason  = 'MANUAL_FORZADO';
          ex.closeOrderId = orden.orderId;
        }
        ex.notes = (ex.notes ? ex.notes + ' | ' : '') +
          `Pata cerrada manualmente desde la bitácora — ciclo pasa a ${ex.phase}.`;
        tocados.push(ex.id); cambio = true;
      }
      if (cambio) saveWheelTradingExecutions(all);
    });
  } catch (e) { console.error('[CIERRE-MANUAL] No se pudo marcar el ciclo de la Rueda:', e.message); }

  return { orderId: orden.orderId, status: orden.status, patas: orden.patas, canceladas, registros: tocados };
}

// Genérico: cierra por símbolos de pata (lo usa el botón de Posiciones).
app.post('/api/tradier/close-position', async (req, res) => {
  try {
    if (!IS_PRODUCTION) {
      return res.json({ ok: false, reason: 'local',
        message: 'En local no se colocan órdenes reales (mismo sandbox que producción).' });
    }
    const r = await cerrarPosicionPorSimbolos(req.body?.symbols, { aMercado: true });
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error('[CIERRE-MANUAL] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Por id de ejecución (lo usa el botón del Historial) — resuelve las patas y
// delega en la MISMA función, para que no haya dos formas de cerrar lo mismo.
app.post('/api/tradier/executions/:id/close-now', async (req, res) => {
  try {
    const ex = loadTradierExecutions().find(e => e.id === req.params.id);
    if (!ex) return res.status(404).json({ error: 'Ejecución no encontrada' });
    if (['closed', 'canceled'].includes(ex.status)) {
      return res.status(400).json({ error: `La ejecución ya está en estado "${ex.status}".` });
    }
    if (!IS_PRODUCTION) {
      return res.json({ ok: false, reason: 'local',
        message: 'En local no se colocan órdenes reales (mismo sandbox que producción).' });
    }
    // Trade de la demo de TastyTrade (2026-11-09): no hay nada en Tradier que cerrar. Se cierra en la demo al
    // precio cruzando de ahora, con la etiqueta manual.
    if (esDemoTasty(ex)) {
      const rc = await ejecutorTasty.cerrarDemo({ legs: ex.legs, contratos: ex.contracts,
        credito: ex.isCredit !== false, feesApertura: ex.feesApertura ?? null });
      if (!rc.ok) return res.status(502).json({ error: `No se pudo cerrar en la demo de TastyTrade: ${rc.motivo}` });
      let cerrado = null;
      await withExecutionsLock(() => {
        const lista = loadTradierExecutions();
        const e2 = lista.find(e => e.id === ex.id);
        if (!e2 || e2.status === 'closed') return;
        sellarCierre(e2, 'MANUAL_FORZADO', 'manual');
        Object.assign(e2, asentarCierreDemo(e2, rc));
        saveTradierExecutions(lista);
        cerrado = e2;
      });
      if (!cerrado) return res.status(409).json({ error: 'La ejecución ya se había cerrado.' });
      return res.json({ ok: true, broker: 'tasty_demo', salida: rc.precio, pnl: cerrado.paperPnl?.bruto ?? null,
                        neto: cerrado.paperPnl?.neto ?? null });
    }
    const r = await cerrarPosicionPorSimbolos(Object.values(ex.legs || {}), { aMercado: true });
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error('[CIERRE-MANUAL] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/tradier/executions — historial + balance real de la cuenta demo
const TRADIER_STARTING_BALANCE = 100000; // capital inicial de la cuenta sandbox
// Diagnostico crudo del gainloss de Tradier (2026-07-21) — para ver EN VIVO si
// Tradier ya asento el P&L de una fecha, sin esperar al ciclo de reintento de
// 5 min ni adivinar desde los logs. ?date=YYYY-MM-DD, default hoy.
app.get('/api/tradier/gainloss-raw', async (req, res) => {
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  try {
    const list = await tradier.getClosedPnl(date);
    res.json({ ok: true, date, count: (list || []).length, entries: list });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Diagnostico crudo de las ordenes de Tradier (2026-08-03) — contraparte de
// gainloss-raw. Cuando el gainloss reconcilia un P&L sospechoso, la fuente de
// verdad son los fills reales de la orden de apertura y la de cierre; hasta
// ahora habia que reconstruirlos a mano fuera de la app. Solo lectura.
// ?id=36425318 filtra una orden puntual (acepta varias separadas por coma).
// Preview de un roll — valida la estructura multileg contra Tradier SIN colocar
// nada (2026-08-03). Sirve para confirmar que la orden que arma el sistema es la
// misma que arma el boton "Roll" de la interfaz de Tradier.
// ?id=<execId> usa la posicion de un registro de la Rueda; ?expiry=YYYY-MM-DD
// para elegir el vencimiento destino (default: el que elegiria el monitor).
app.post('/api/wheel-trading/roll-preview', async (req, res) => {
  try {
    const { execId, expiry, strike } = req.body || {};
    const ex = loadWheelTradingExecutions().find(e => e.id === execId);
    if (!ex) return res.status(404).json({ ok: false, error: 'execId no encontrado' });
    const optType = ex.phase === 'CC_ACTIVA' ? 'C' : 'P';
    const targetStrike = strike ?? ex.leg.strike;
    if (!expiry) return res.status(400).json({ ok: false, error: 'falta expiry (YYYY-MM-DD)' });
    const newOptionSymbol = tradier.buildOccSymbol(ex.symbol, expiry, optType, targetStrike);
    const preview = await tradier.placeRollOrder({
      underlyingRoot: ex.symbol,
      oldOptionSymbol: ex.leg.optionSymbol,
      newOptionSymbol,
      quantity: ex.leg.contracts,
      optType,
      netCreditMin: 0,
      preview: true,
    });
    res.json({ ok: true, de: ex.leg.optionSymbol, a: newOptionSymbol, preview: preview.raw });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Comparacion trailing-sombra vs cierre real (2026-08-03). Solo lectura: junta
// lo que el trailing HABRIA hecho (registrado en paralelo por el monitor, sin
// ejecutarse) contra lo que el cierre real dio, sobre los MISMOS trades.
// Se excluyen los trades cuyo P&L viene del /gainloss viejo: ese metodo asignaba
// mal las patas cuando varios trades compartian strikes el mismo dia, asi que
// compararse contra el seria comparar contra un numero que no es.
// Win rate y P&L agrupados por VERSION del algoritmo (2026-08-04). Es la
// contraparte del control de cambios en Excel: alli se anota QUE cambio y por
// que; aca se ve QUE RESULTADO dio. Sin esto, "¿el ajuste mejoro o empeoro?"
// no tiene respuesta.
//
// Se agrupa por huella y no por fecha porque un mismo dia puede tener dos
// versiones (hoy mismo pasaron tres cambios de alto impacto en una tarde).
//
// FASE 0 (2026-08-21): el dinero sale de src/pnl_oficial.js, no de ex.pnl.
//
// Antes esta tabla —el instrumento de medicion del proyecto— sumaba los fills de
// Tradier, o sea la regla equivocada. De aqui salia el unico grupo con "muestra
// suficiente" (41 trades, 58.5% de acierto) y estaba medido con el sandbox.
//
// Se arreglan ademas dos defectos que arrastraba:
//
//   a) MEZCLABA FAMILIAS. La clave del grupo era solo la huella, y `(sin sello)`
//      colapsaba todo en una fila que tomaba la familia del primer trade que
//      encontrara: reportaba 51 trades con 45.1% como TENDENCIA cuando eran 23
//      de TENDENCIA + 26 de REVERSION + 2 de NEUTRAL. Ahora la clave es
//      familia+huella y ninguna fila puede mezclar.
//
//   b) DEJABA PASAR BASURA. El filtro excluia solo `gainloss` exacto, asi que la
//      orden fantasma del sandbox (pnl=0, SANDBOX_GLITCH_SIN_POSICION, jamas
//      hubo posicion) entraba a las estadisticas. Ahora la excluye pnl_oficial.
//
// Comparables y legado van SEPARADOS y nunca sumados: mezclar lo medido contra
// la cadena real con lo medido contra Tradier es de donde salian los promedios
// que no significaban nada.
app.get('/api/spx/version-stats', (req, res) => {
  const { resultadoOficial, MUESTRA_MINIMA } = require('./src/pnl_oficial');
  const familia = req.query.familia || null;
  const ex = loadTradierExecutions().filter(e =>
    e.status === 'closed' && (!familia || e.strategyFamily === familia));

  const grupos = {};
  let excluidas = 0;
  for (const e of ex) {
    const r = resultadoOficial(e);
    if (r.fuente === 'no_operacion') { excluidas++; continue; }
    if (r.pendiente || r.pnl == null) continue;

    const fam = e.strategyFamily || '(sin familia)';
    const h   = e.algoVersion?.huella || '(sin sello)';
    const key = `${fam}|${h}`;
    const g = grupos[key] = grupos[key] || {
      familia: fam, huella: h,
      commit: e.algoVersion?.commit || null,
      parametros: e.algoVersion?.parametros || null,
      comparable: { trades: 0, ganadores: 0, pnl: 0, ganancias: [], perdidas: [] },
      legado:     { trades: 0, ganadores: 0, pnl: 0 },
      desde: null, hasta: null,
    };
    const bloque = r.comparable ? g.comparable : g.legado;
    bloque.trades++;
    if (r.pnl > 0) bloque.ganadores++;
    bloque.pnl += r.pnl;
    if (r.comparable) (r.pnl > 0 ? g.comparable.ganancias : g.comparable.perdidas).push(r.pnl);

    const d = (e.closedAt || e.filledAt || e.timestamp || '').slice(0, 10);
    if (d && (!g.desde || d < g.desde)) g.desde = d;
    if (d && (!g.hasta || d > g.hasta)) g.hasta = d;
  }

  const media = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : null;
  const cerrar = b => ({
    trades: b.trades,
    ganadores: b.ganadores,
    winRate: b.trades ? +(b.ganadores / b.trades * 100).toFixed(1) : null,
    pnl: +b.pnl.toFixed(2),
    pnlPorTrade: b.trades ? +(b.pnl / b.trades).toFixed(2) : null,
  });

  const filas = Object.values(grupos).map(g => ({
    familia: g.familia, huella: g.huella, commit: g.commit, parametros: g.parametros,
    desde: g.desde, hasta: g.hasta,
    comparable: {
      ...cerrar(g.comparable),
      gananciaMedia: media(g.comparable.ganancias),
      // En estructuras de credito el win rate engaña: se gana seguido y poco, se
      // pierde rara vez y mucho. La variable a vigilar es esta.
      perdidaMedia:  media(g.comparable.perdidas),
      muestraSuficiente: g.comparable.trades >= MUESTRA_MINIMA,
      faltan: Math.max(0, MUESTRA_MINIMA - g.comparable.trades),
    },
    legado: cerrar(g.legado),
  })).sort((a, b) => (b.hasta || '').localeCompare(a.hasta || ''));

  res.json({
    ok: true,
    objetivo: 'win rate 80%',
    reglaDelDinero: 'cadena real de TastyTrade (src/pnl_oficial.js)',
    muestraMinima: MUESTRA_MINIMA,
    excluidas,
    nota: 'comparable = medido contra la cadena real. legado = medido con los fills de Tradier; se muestra para no perder el historial, pero NO se suma con lo comparable ni sirve para concluir.',
    versiones: filas,
  });
});

// Analisis de salidas alternativas — corre DESPUES del cierre (16:30 ET), una
// vez por dia. Reproduce sobre las velas reales que habria dado cada regla de
// salida en cada trade del dia, incluido lo que paso DESPUES de que el trade
// real cerro (que es justo lo que hoy no se guarda en ningun lado).
//
// A pedido del usuario: mantener el TP como esta y acumular trazabilidad para
// decidir el cambio de salida mas adelante con datos propios.
async function analizarSalidasDelDia(fecha) {
  const dia = fecha || new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  try {
    const bars = await tradier.getTimesales('SPX', '2min', `${dia} 09:30`, `${dia} 16:15`);
    if (!bars || bars.length < 20) { console.log(`[SALIDAS] ${dia}: sin velas suficientes`); return 0; }
    const { calcATR } = require('./src/camino_a');
    const atr = calcATR(bars, 14);
    let n = 0;
    await withExecutionsLock(() => {
      const executions = loadTradierExecutions();
      let cambios = false;
      for (const ex of executions) {
        if (ex.strategyFamily !== 'TENDENCIA') continue;
        if ((ex.filledAt || '').slice(0, 10) !== dia) continue;
        if (ex.status !== 'closed' || ex.shadowExits) continue;
        const r = evaluarSalidasAlternativas(ex, bars, atr);
        if (r) { ex.shadowExits = r; cambios = true; n++; }
      }
      if (cambios) saveTradierExecutions(executions);
    });
    if (n) console.log(`[SALIDAS] ${dia}: analizados ${n} trades`);
    return n;
  } catch(e) { console.error('[SALIDAS] error:', e.message); return 0; }
}
cicloDeTrading(() => {
  const et = getETHour();
  if (et.hour === 16 && et.min < 5) {
    analizarSalidasDelDia();
    analizarReversionSombra();   // contrafactual de Reversion, ver mas abajo
  }
}, 4 * 60 * 1000);

// Comparacion agregada de todas las reglas de salida sobre los trades reales.
// ?fecha=YYYY-MM-DD para un dia puntual. POST /api/spx/analizar-salidas para
// forzar el analisis sin esperar al job.
app.get('/api/spx/salidas-alternativas', (req, res) => {
  const ex = loadTradierExecutions().filter(e =>
    e.strategyFamily === 'TENDENCIA' && e.shadowExits &&
    (!req.query.fecha || (e.filledAt || '').slice(0, 10) === req.query.fecha));
  if (!ex.length) return res.json({ ok: true, trades: 0, nota: 'sin trades analizados todavia' });

  const reglas = ['tp30','tp50','tp80','tp100','tp150','trailing25ATR','muro','aguantarAlCierre'];
  const resumen = {};
  for (const r of reglas) {
    const vals = ex.map(e => e.shadowExits.alternativas[r])
      .map(v => (v && typeof v.pnl === 'number') ? v.pnl : null);
    // Una regla que NUNCA se alcanza en un trade no se puede saltear: ese trade
    // habria terminado aguantando hasta el cierre. Se le imputa ese resultado,
    // si no la comparacion premiaria a las reglas que rara vez disparan.
    const conFallback = vals.map((v, i) => v != null ? v : ex[i].shadowExits.alternativas.aguantarAlCierre?.pnl ?? null)
                            .filter(v => v != null);
    if (!conFallback.length) continue;
    const gan = conFallback.filter(v => v > 0).length;
    const mins = ex.map(e => e.shadowExits.alternativas[r]?.minutos).filter(v => typeof v === 'number');
    resumen[r] = {
      trades: conFallback.length,
      pnlTotal: +conFallback.reduce((a,b)=>a+b,0).toFixed(2),
      pnlPorTrade: +(conFallback.reduce((a,b)=>a+b,0)/conFallback.length).toFixed(2),
      winRate: +(gan/conFallback.length*100).toFixed(1),
      minutosMedianos: mins.length ? mins.sort((a,b)=>a-b)[Math.floor(mins.length/2)] : null,
      vecesQueDisparo: vals.filter(v=>v!=null).length,
    };
  }
  const reales = ex.map(e => e.shadowExits.real.pnl).filter(v => typeof v === 'number');
  res.json({
    ok: true, trades: ex.length,
    real: reales.length ? {
      pnlTotal: +reales.reduce((a,b)=>a+b,0).toFixed(2),
      pnlPorTrade: +(reales.reduce((a,b)=>a+b,0)/reales.length).toFixed(2),
      winRate: +(reales.filter(v=>v>0).length/reales.length*100).toFixed(1),
    } : null,
    excursiones: {
      mfeMediano: (()=>{const a=ex.map(e=>e.shadowExits.mfePts).sort((x,y)=>x-y);return a[Math.floor(a.length/2)];})(),
      maeMediano: (()=>{const a=ex.map(e=>e.shadowExits.maePts).sort((x,y)=>x-y);return a[Math.floor(a.length/2)];})(),
    },
    alternativas: resumen,
    nota: 'P&L de las alternativas reconstruido con Black-Scholes (IV 17.5%): sirve para comparar reglas entre si, no como monto absoluto. Los puntos de MFE/MAE si son exactos.',
    muestraSuficiente: ex.length >= 30,
  });
});

app.post('/api/spx/analizar-salidas', async (req, res) => {
  const n = await analizarSalidasDelDia(req.body?.fecha);
  res.json({ ok: true, analizados: n });
});

// ── Reversion en sombra — el contrafactual de las evaluaciones que NO entraron ──
//
// Por que existe (2026-08-13, a pedido del usuario, "necesito que tengamos en la
// sombra el analisis de ganancia/perdida real"): shadowExits/shadowTrail cuelgan
// de EJECUCIONES reales, asi que solo miden trades que ocurrieron. La pregunta que
// hay que responder para afinar Reversion es la contraria — "de las que el gate
// rechazo, cuantas habrian ganado?" — y hoy no hay dato: el log guarda ext8,
// direccion, patron y checks, pero no que hizo el precio despues.
//
// Caso testigo: el 2026-08-13 hubo 35 evaluaciones que pasaron las puertas y las
// 35 habrian perdido (34 en contra a los 15 min). Eso se reconstruyo A MANO. Este
// job lo deja grabado solo, todos los dias, para que la pregunta "cuando falla
// compas_medias_5m pero el patron esta confirmado, cual es el win rate real?" se
// conteste con semanas de muestra en vez de con un dia.
//
// ⚠️ SOLO LECTURA. No toca checkAlejamientoSMA, ni la config, ni ninguna ruta de
// ordenes: lee el log, lee velas, y escribe un archivo aparte. No puede alterar
// ninguna decision de trading.
const SPX_REVERSION_SOMBRA_FILE = path.join(DATA_DIR, 'spx_reversion_sombra.json');
function loadReversionSombra() {
  try { return JSON.parse(fs.readFileSync(SPX_REVERSION_SOMBRA_FILE, 'utf8')); } catch(e) { return []; }
}
function saveReversionSombra(rows) {
  fs.writeFileSync(SPX_REVERSION_SOMBRA_FILE, JSON.stringify(rows, null, 2), 'utf8');
}

// ── LIBRO SOMBRA EN DOLARES (2026-08-17) ───────────────────────────────────
//
// Que le faltaba a la sombra que ya existia: mide DIRECCION y timing en PUNTOS,
// y su propia nota lo dice — "el credito del spread depende de la cadena de
// opciones de ese momento, que no se puede reconstruir hacia atras". Cierto: no
// se puede reconstruir. Pero SI se puede capturar hacia adelante.
//
// Esto abre un trade sombra EN VIVO cuando las puertas rechazan un setup, con la
// cadena REAL de TastyTrade en ese instante, y lo cierra con la cadena REAL del
// momento en que se cumple la condicion de salida. El P&L sale en dolares, no en
// puntos, y ya trae descontado el cruce del bid/ask — marcarPaper vende la corta
// al bid y compra la larga al ask, que es lo que pasa de verdad al ejecutar.
//
// Por que importa: hoy no hay forma de saber si los setups que la puerta bloquea
// habrian ganado PLATA. La sombra en puntos dice que el 38% llega al objetivo,
// pero un objetivo de 1.4 puntos sobre un spread que cuesta cruzar 0.08 puede ser
// negativo aunque "acierte".
//
// ⚠️ SOLO OBSERVACION. No coloca ordenes, no toca la config, no altera ninguna
// decision. Todo va en su propio try: si falla, la estrategia real ni se entera.
const SPX_SOMBRA_LIBRO_FILE = path.join(DATA_DIR, 'spx_sombra_libro.json');
const SOMBRA_LIBRO_MAX = 2000;
function loadSombraLibro() {
  try { return JSON.parse(fs.readFileSync(SPX_SOMBRA_LIBRO_FILE, 'utf8')); } catch(e) { return []; }
}
function saveSombraLibro(rows) {
  fs.writeFileSync(SPX_SOMBRA_LIBRO_FILE, JSON.stringify(rows.slice(0, SOMBRA_LIBRO_MAX), null, 2), 'utf8');
}

// Abre un trade sombra. Se llama desde checkAlejamientoSMA cuando las puertas
// rechazan, con el mismo `direction`, `sma8` y config que habria usado el trade
// real. Exclusividad propia: uno a la vez, igual que la estrategia de verdad.
async function abrirSombraPaper({ ctx, direction, ext8, sma8, price5m, bars5, cfg, puertasFallidas }) {
  try {
    const libro = loadSombraLibro();
    if (libro.some(r => r.estado === 'abierto')) return;   // ya hay una sombra viva

    const estrategia = direction === 'BULLISH' ? 'BULL_PUT_SPREAD' : 'BEAR_CALL_SPREAD';
    const chainRes = await fetch(`http://localhost:${process.env.PORT || 3000}/api/option-chain/SPX`);
    const chainData = await chainRes.json();
    const k = findStrikesByDelta(chainData.expirations || [], estrategia, ctx.spxPrice, '0DTE',
                                 cfg.targetDelta, cfg.spreadWidth);
    if (!k?.shortStrike || !k?.longStrike) return;

    const tipo = estrategia === 'BULL_PUT_SPREAD' ? 'P' : 'C';
    const legs = {
      shortSym: tradier.buildOccSymbol('SPXW', k.expiry, tipo, k.shortStrike),
      longSym:  tradier.buildOccSymbol('SPXW', k.expiry, tipo, k.longStrike),
    };
    // Cadena REAL de Tasty, cruzando el bid/ask. Si no cotiza, no se abre nada:
    // una sombra con precio inventado es peor que no tenerla.
    const apertura = await marcarPaper(legs, 'apertura');
    if (!apertura?.confiable) return;

    // Mismas anclas de salida que el trade real: objetivo al earlyExitPct del
    // camino hacia la SMA8, stop en el extremo de la vela de 5m (con el piso de
    // stopMinPts), y tope de velas.
    let stopBar = null;
    if (bars5?.length) {
      let i = bars5.length - 1;
      while (i > 0 && bars5[i].high === bars5[i].low) i--;
      stopBar = bars5[i];
    }
    const stopMinPts = cfg.stopMinPts ?? 0;
    const entryCandleLow  = stopBar ? (stopMinPts > 0 ? Math.min(stopBar.low,  price5m - stopMinPts) : stopBar.low)  : price5m - (stopMinPts || 10);
    const entryCandleHigh = stopBar ? (stopMinPts > 0 ? Math.max(stopBar.high, price5m + stopMinPts) : stopBar.high) : price5m + (stopMinPts || 10);

    libro.unshift({
      id: `sombra-${Date.now()}`,
      abiertoEn: new Date().toISOString(),
      estado: 'abierto',
      // por que NO entro de verdad
      puertasFallidas: (puertasFallidas || []).map(p => p.puerta),
      motivo: (puertasFallidas || []).map(p => p.motivo).join(' | '),
      // contexto del setup
      direction, estrategia, ext8, sma8, entryPrice: price5m,
      gexRegimen: ctx.gex?.regime || null,
      // el trade
      strikes: { expiry: k.expiry, shortStrike: k.shortStrike, longStrike: k.longStrike, tipo },
      legs,
      // cadena REAL de Tasty al abrir
      apertura,
      creditoApertura: apertura.neto,          // cruzando el bid/ask
      creditoAperturaAlMedio: apertura.netoAlMedio,
      // anclas de salida
      smaTarget: sma8,
      earlyExitPct: cfg.earlyExitPct ?? 0.9,
      entryCandleLow, entryCandleHigh, stopMinPts,
      maxCandlesTimeStop: cfg.maxCandlesTimeStop ?? 5,
      cierre: null, pnl: null, salidaPor: null,
    });
    saveSombraLibro(libro);
    console.log(`[SOMBRA-LIBRO] Abierta ${estrategia} ${k.shortStrike}/${k.longStrike} — credito real Tasty ${apertura.neto} (puertas: ${(puertasFallidas||[]).map(p=>p.puerta).join('+')})`);
  } catch (e) {
    console.warn('[SOMBRA-LIBRO] no se pudo abrir (no afecta nada):', e.message);
  }
}

// Monitor de salida del libro sombra. Aplica las MISMAS reglas que
// checkAlejamientoSMATPSL, pero en vez de mandar una orden cotiza la cadena real
// de Tasty y anota el P&L en dolares.
async function checkSombraPaperSalida() {
  try {
    if (!isMarketHours()) return;
    const libro = loadSombraLibro();
    const abierta = libro.find(r => r.estado === 'abierto');
    if (!abierta) return;

    const spot = await precioSPXFresco({ rapido: true });
    if (!spot?.price) return;
    const price = spot.price;
    const isBullish = abierta.direction === 'BULLISH';

    const objetivo = abierta.entryPrice + (abierta.smaTarget - abierta.entryPrice) * abierta.earlyExitPct;
    const velas = Math.floor((Date.now() - new Date(abierta.abiertoEn).getTime()) / (2 * 60 * 1000));

    let salidaPor = null;
    if      (isBullish  && price >= objetivo)              salidaPor = 'PRECIO_OBJETIVO';
    else if (!isBullish && price <= objetivo)              salidaPor = 'PRECIO_OBJETIVO';
    else if (isBullish  && price < abierta.entryCandleLow) salidaPor = 'PRECIO_INVALIDACION';
    else if (!isBullish && price > abierta.entryCandleHigh) salidaPor = 'PRECIO_INVALIDACION';
    else if (velas >= abierta.maxCandlesTimeStop)          salidaPor = 'TIME_STOP';
    if (!salidaPor) return;

    const cierre = await marcarPaper(abierta.legs, 'cierre');
    if (!cierre?.confiable) {
      // Sin cotizacion fiable no se inventa un cierre: se reintenta al proximo
      // ciclo. Si el mercado cierra antes, queda 'abierto' y se ve en el reporte.
      console.warn('[SOMBRA-LIBRO] salida detectada pero Tasty no cotizo — se reintenta');
      return;
    }

    // apertura.neto = credito COBRADO al abrir (cruzando).
    // cierre.neto   = lo que se COBRA al cerrar; para un credit spread es
    //                 negativo (se paga para recomprar), asi que el P&L es la
    //                 suma de los dos netos.
    const pnlPorContrato = abierta.creditoApertura + cierre.neto;
    abierta.estado = 'cerrado';
    abierta.cerradoEn = new Date().toISOString();
    abierta.salidaPor = salidaPor;
    abierta.cierre = cierre;
    abierta.spxAlCerrar = price;
    abierta.pnl = +(pnlPorContrato * 100).toFixed(2);
    abierta.pnlAlMedio = +((abierta.creditoAperturaAlMedio + cierre.netoAlMedio) * 100).toFixed(2);
    // Lo que costo cruzar, aislado: la diferencia entre operar al mid y operar
    // de verdad. Es el numero que no se puede ver en una sombra por puntos.
    abierta.costoCruce = +(abierta.pnlAlMedio - abierta.pnl).toFixed(2);
    saveSombraLibro(libro);
    console.log(`[SOMBRA-LIBRO] Cerrada por ${salidaPor} — P&L real $${abierta.pnl} (al medio $${abierta.pnlAlMedio}, cruce $${abierta.costoCruce})`);
  } catch (e) {
    console.warn('[SOMBRA-LIBRO] monitor de salida fallo (no afecta nada):', e.message);
  }
}
cicloDeTrading(checkSombraPaperSalida, 20 * 1000);

// GET /api/spx/sombra-libro — el contrafactual EN DOLARES.
// ?detalle=true para las filas crudas.
app.get('/api/spx/sombra-libro', (req, res) => {
  const rows = loadSombraLibro();
  const cerradas = rows.filter(r => r.estado === 'cerrado' && typeof r.pnl === 'number');
  const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
  const stats = (list) => {
    if (!list.length) return null;
    const g = list.filter(r => r.pnl > 0);
    const total = list.reduce((s, r) => s + r.pnl, 0);
    return {
      n: list.length,
      ganadores: g.length,
      winRate: +(g.length / list.length * 100).toFixed(1),
      pnlTotal: +total.toFixed(2),
      pnlMedio: +(total / list.length).toFixed(2),
      pnlMediano: med(list.map(r => r.pnl)),
      // Lo que se habria perdido SOLO por cruzar el bid/ask, aislado del resultado.
      costoCruceMediano: med(list.map(r => r.costoCruce).filter(x => typeof x === 'number')),
    };
  };
  const porPuerta = {};
  for (const p of ['ALEJAMIENTO', 'GAMMA']) {
    porPuerta[p] = stats(cerradas.filter(r => (r.puertasFallidas || []).includes(p)));
  }
  porPuerta['SOLO_ALEJAMIENTO'] = stats(cerradas.filter(r =>
    (r.puertasFallidas || []).length === 1 && r.puertasFallidas[0] === 'ALEJAMIENTO'));

  const porSalida = {};
  for (const s of [...new Set(cerradas.map(r => r.salidaPor))]) {
    porSalida[s] = stats(cerradas.filter(r => r.salidaPor === s));
  }

  res.json({
    ok: true,
    abiertas: rows.filter(r => r.estado === 'abierto').length,
    cerradas: cerradas.length,
    dias: [...new Set(rows.map(r => String(r.abiertoEn).slice(0, 10)))].sort(),
    global: stats(cerradas),
    porPuerta,
    porSalida,
    muestraSuficiente: cerradas.length >= 30,
    nota: 'P&L REAL en dolares con la cadena de TastyTrade: apertura y cierre cotizados CRUZANDO el bid/ask (corta al bid, larga al ask). pnlAlMedio es el mismo trade valuado al punto medio, y costoCruce la diferencia — lo que cuesta ejecutar de verdad. Son trades que NUNCA se colocaron: el sistema los rechazo en las puertas.',
    ...(req.query.detalle === 'true' ? { filas: rows.slice(0, 200) } : {}),
  });
});

// Simula UNA evaluacion con las reglas de salida reales de la estrategia.
// - objetivo: earlyExitPct del camino hacia la SMA8 (misma formula que smaTarget)
// - stop: extremo de la vela de 5m ya CERRADA al momento de evaluar — es lo que el
//   sistema real congela en entryCandleLow/High desde el fix del 2026-08-05
// - empate dentro de la misma vela: se resuelve A FAVOR DEL STOP (pesimista), el
//   mismo criterio con el que se valido el cambio de stop 2m->5m
function simularEvaluacionSombra(evalMs, dir, entry, sma8, bars, cfg) {
  const early = cfg.earlyExitPct ?? 0.9;
  const maxV  = cfg.maxCandlesTimeStop ?? 5;
  let i = -1;
  for (let k = 0; k < bars.length; k++) { if (bars[k].t <= evalMs) i = k; else break; }
  if (i < 0 || i >= bars.length - 1) return null;      // sin vela previa o sin futuro que simular
  const ent = bars[i];
  const sl  = dir === 'BULLISH' ? ent.low : ent.high;
  const tgt = entry + early * (sma8 - entry);
  let mfe = 0, mae = 0;
  for (let k = i + 1; k < Math.min(bars.length, i + 1 + maxV); k++) {
    const b = bars[k];
    const favor  = dir === 'BULLISH' ? b.high - entry : entry - b.low;
    const contra = dir === 'BULLISH' ? entry - b.low  : b.high - entry;
    if (favor  > mfe) mfe = favor;
    if (contra > mae) mae = contra;
    const tocaSL = dir === 'BULLISH' ? b.low  <= sl  : b.high >= sl;
    const tocaTP = dir === 'BULLISH' ? b.high >= tgt : b.low  <= tgt;
    if (tocaSL) return { resultado: 'STOP',   velas: k - i, mfePts: +mfe.toFixed(2), maePts: +mae.toFixed(2) };
    if (tocaTP) return { resultado: 'OBJETIVO', velas: k - i, mfePts: +mfe.toFixed(2), maePts: +mae.toFixed(2) };
  }
  return { resultado: 'TIEMPO', velas: maxV, mfePts: +mfe.toFixed(2), maePts: +mae.toFixed(2) };
}

async function analizarReversionSombra(fecha) {
  const dia = fecha || new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  try {
    const ya = loadReversionSombra();
    if (ya.some(r => r.fecha === dia)) { console.log(`[REV-SOMBRA] ${dia}: ya analizado`); return 0; }

    const raw = await tradier.getTimesales('SPX', '5min', `${dia} 09:30`, `${dia} 16:15`);
    const bars = (raw || []).filter(b => b.high != null && b.low != null)
      .map(b => ({ t: b.timestamp * 1000, high: b.high, low: b.low, close: b.close }));
    if (bars.length < 10) { console.log(`[REV-SOMBRA] ${dia}: sin velas de 5m suficientes (${bars.length})`); return 0; }

    const cfg = (loadSPXConfig().trading || {}).smaReversion || {};
    const evals = loadStrategyLog()
      .filter(e => e.strategyFamily === 'REVERSION' && (e.timestamp || '').slice(0, 10) === dia)
      .filter(e => e.snapshot && e.snapshot.ext8 != null && e.snapshot.spxPrice && e.snapshot.direction)
      .sort((a, b) => a.timestamp < b.timestamp ? -1 : 1);
    if (!evals.length) { console.log(`[REV-SOMBRA] ${dia}: sin evaluaciones con snapshot usable`); return 0; }

    // Agrupacion en "rachas" por OCUPACION, no por un hueco de tiempo arbitrario.
    //
    // El monitor evalua cada 60s, asi que un mismo setup aparece decenas de veces
    // seguidas. Contarlas como trades independientes inflaria la muestra: el
    // 2026-08-13 dieron 194 evaluaciones que en realidad son un punado de setups.
    //
    // Un primer intento agrupo por "misma direccion y menos de 10 min de hueco",
    // pero con evaluaciones cada 60s eso encadena la mañana entera en una sola
    // racha (194 -> 7, con los cortes por check en n=1, inservible).
    //
    // El modelo correcto es el del sistema real: toma UNA posicion y queda
    // bloqueado hasta que cierra. Entonces la racha dura lo que dura el trade
    // simulado — desde la evaluacion que lo abre hasta que toca objetivo, stop o
    // el tope de velas. La siguiente evaluacion despues de esa ventana abre racha
    // nueva. Asi "por racha" cuenta exactamente los trades que se habrian podido
    // tomar, ni mas ni menos.
    const MS_VELA = 5 * 60 * 1000;
    const rows = [];
    let rachaId = 0, ocupadoHasta = 0;
    for (const e of evals) {
      const s = e.snapshot;
      const ms = new Date(e.timestamp).getTime();
      const sma8 = s.spxPrice / (1 + s.ext8 / 100);
      const sim = simularEvaluacionSombra(ms, s.direction, s.spxPrice, sma8, bars, cfg);
      const nuevaRacha = ms >= ocupadoHasta;
      if (nuevaRacha) {
        rachaId++;
        // La racha ocupa hasta que el trade simulado se resuelve. Sin simulacion
        // resuelta (evaluacion al final del dia, sin futuro) se ocupa una vela,
        // para no encadenar el resto del dia a una racha que no se puede medir.
        ocupadoHasta = ms + ((sim && sim.velas) ? sim.velas : 1) * MS_VELA;
      }
      const ok = (id) => { const c = (s.checks || []).find(x => x.id === id); return c ? !!c.ok : null; };
      rows.push({
        fecha: dia, timestamp: e.timestamp, etapa: e.stage,
        rachaId, primeraDeRacha: nuevaRacha,
        direction: s.direction, ext8: s.ext8, spxPrice: s.spxPrice,
        score: s.score ?? null, minScore: s.minScore ?? null, pattern: s.pattern || null,
        gexRegimen: (s.gex && s.gex.regime) || null,
        checks: {
          patron_confirmacion: ok('patron_confirmacion'),
          fase_weinstein:      ok('fase_weinstein'),
          compas_medias_5m:    ok('compas_medias_5m'),
          rsi:                 ok('rsi'),
        },
        // entro de verdad? SIGNAL_BUILT es la unica etapa que llega a orden.
        entroDeVerdad: e.stage === 'SIGNAL_BUILT',
        sombra: sim,
      });
    }
    const out = ya.concat(rows);
    // Cap por dias, no por filas: ~240 evaluaciones/dia, 60 dias de historia.
    const dias = [...new Set(out.map(r => r.fecha))].sort();
    const conservar = new Set(dias.slice(-60));
    saveReversionSombra(out.filter(r => conservar.has(r.fecha)));
    console.log(`[REV-SOMBRA] ${dia}: ${rows.length} evaluaciones analizadas (${rachaId} rachas)`);
    return rows.length;
  } catch(e) { console.error('[REV-SOMBRA] error:', e.message); return 0; }
}

// Agregado: win rate por combinacion de checks, contando POR RACHA (no por
// evaluacion) salvo que se pida ?porEvaluacion=true. Responde la pregunta que
// motivo todo esto: cuando un check falla, que habria pasado igual.
app.get('/api/spx/reversion-sombra', (req, res) => {
  let rows = loadReversionSombra().filter(r => r.sombra);
  if (req.query.fecha)  rows = rows.filter(r => r.fecha === req.query.fecha);
  if (req.query.desde)  rows = rows.filter(r => r.fecha >= req.query.desde);
  if (req.query.porEvaluacion !== 'true') rows = rows.filter(r => r.primeraDeRacha);
  if (!rows.length) return res.json({ ok: true, evaluaciones: 0, nota: 'sin datos todavia — corre a las 16:00 ET o via POST /api/spx/analizar-reversion-sombra' });

  const stats = (list) => {
    if (!list.length) return null;
    const g = list.filter(r => r.sombra.resultado === 'OBJETIVO').length;
    const s = list.filter(r => r.sombra.resultado === 'STOP').length;
    const t = list.filter(r => r.sombra.resultado === 'TIEMPO').length;
    const med = (arr) => { if (!arr.length) return null; const a = [...arr].sort((x,y)=>x-y); return +a[Math.floor(a.length/2)].toFixed(2); };
    return {
      n: list.length, objetivo: g, stop: s, tiempo: t,
      winRate: +(g / list.length * 100).toFixed(1),
      mfeMediano: med(list.map(r => r.sombra.mfePts)),
      maeMediano: med(list.map(r => r.sombra.maePts)),
    };
  };

  // Corte por cada check: que pasa cuando pasa vs cuando falla. Es la comparacion
  // que decide si un check discrimina de verdad o solo bloquea.
  const porCheck = {};
  for (const id of ['patron_confirmacion', 'fase_weinstein', 'compas_medias_5m', 'rsi']) {
    porCheck[id] = {
      cumple: stats(rows.filter(r => r.checks[id] === true)),
      falla:  stats(rows.filter(r => r.checks[id] === false)),
    };
  }
  const porEtapa = {};
  for (const et of [...new Set(rows.map(r => r.etapa))]) porEtapa[et] = stats(rows.filter(r => r.etapa === et));

  // ── Corte por BANDA DE ALEJAMIENTO (2026-08-17) ──────────────────────────
  //
  // La pregunta que faltaba poder contestar con datos: donde conviene poner
  // extBandMinPct. Hoy esta en 0.13 y eso dejo a Reversion sin operar — 195 de
  // 195 evaluaciones rechazadas por SIN_ALEJAMIENTO el 17-ago, con un
  // alejamiento MAXIMO de 0.090% en toda la sesion. La tentacion es bajarla,
  // pero bajarla "un poco" sin saber si esa zona predice es cambiar una puerta
  // arbitraria por otra.
  //
  // Esto parte las evaluaciones por magnitud del estiramiento y mide el win
  // rate simulado de cada tramo. Si el win rate CRECE con la banda hay señal, y
  // la puerta se pone donde el numero lo justifique. Si sale plano, el
  // alejamiento no discrimina y el problema esta en otro lado — probablemente
  // en la geometria objetivo/stop, que con ~1.4 pts de objetivo contra 20 de
  // stop necesita un acierto que ninguna banda entrega.
  //
  // Los cortes NO son redondos a proposito: con mediana 0.03% y p90 0.05%,
  // tramos de 0.05 en 0.05 dejarian casi toda la muestra en el primero.
  const CORTES = [0, 0.03, 0.05, 0.08, 0.11, 0.14, 0.20, Infinity];
  // BUG (2026-08-21): la puerta estaba HARDCODEADA en 0.13-0.30 mientras
  // produccion corria en 0.10-0.30. O sea que este endpoint —el instrumento con
  // el que el Auditor decide si vale la pena mover la banda— marcaba como
  // "puerta actual" un tramo que hacia rato no era el vigente, y comparaba
  // contra el la banda equivocada.
  //
  // Validar contra el numero equivocado no es medir de menos: es medir otra
  // cosa. Ahora sale de la configuracion viva, asi que cuando alguien mueva la
  // perilla el instrumento se entera solo.
  // OJO: `spxConfig` NO es global — es un const local en cuatro funciones
  // distintas. Usarlo aca lanzaba ReferenceError y tumbaba el endpoint con un
  // 500 (introducido y desplegado el 2026-08-22, detectado a los ~20 min al
  // correr el Auditor). El optional chaining no protege de esto: `a?.b` sigue
  // fallando si `a` no esta declarada.
  const _rev = (loadSPXConfig()?.trading?.smaReversion) || {};
  const PUERTA_MIN = Number.isFinite(+_rev.extBandMinPct) ? +_rev.extBandMinPct : 0.13;
  const PUERTA_MAX = Number.isFinite(+_rev.extBandMaxPct) ? +_rev.extBandMaxPct : 0.30;
  const porBandaAlejamiento = [];
  for (let i = 0; i < CORTES.length - 1; i++) {
    const lo = CORTES[i], hi = CORTES[i + 1];
    const sub = rows.filter(r => {
      const v = Math.abs(Number(r.ext8));
      return Number.isFinite(v) && v >= lo && v < hi;
    });
    porBandaAlejamiento.push({
      banda: hi === Infinity ? `>=${lo}%` : `${lo}-${hi}%`,
      ...(stats(sub) || { n: 0, objetivo: 0, stop: 0, tiempo: 0, winRate: null, mfeMediano: null, maeMediano: null }),
      dentroDeLaPuertaActual: lo >= PUERTA_MIN && hi <= PUERTA_MAX,
    });
  }

  res.json({
    ok: true,
    puertaVigente: { minPct: PUERTA_MIN, maxPct: PUERTA_MAX, fuente: 'spx_config.json en vivo' },
    evaluaciones: rows.length,
    unidad: req.query.porEvaluacion === 'true' ? 'evaluacion' : 'racha (evaluaciones consecutivas del mismo setup cuentan 1)',
    dias: [...new Set(rows.map(r => r.fecha))].sort(),
    global: stats(rows),
    entraronDeVerdad: stats(rows.filter(r => r.entroDeVerdad)),
    noEntraron: stats(rows.filter(r => !r.entroDeVerdad)),
    porCheck,
    porEtapa,
    porBandaAlejamiento,
    muestraSuficiente: rows.length >= 30,
    nota: 'Resultado simulado con las reglas reales (objetivo al earlyExitPct de la SMA8, stop en el extremo de la vela de 5m previa, empate a favor del stop). Mide DIRECCION y timing, no P&L en dolares: el credito del spread depende de la cadena de opciones de ese momento, que no se puede reconstruir hacia atras.',
  });
});

app.post('/api/spx/analizar-reversion-sombra', async (req, res) => {
  const n = await analizarReversionSombra(req.body?.fecha);
  res.json({ ok: true, analizados: n });
});

// FASE 0 (2026-08-21): la sombra se juzga contra la cadena real, no contra Tradier.
//
// Este endpoint compara lo que habria hecho el trailing stop contra el cierre que
// de verdad ocurrio. Hasta hoy ese "de verdad" era `ex.pnl` — los fills del
// sandbox. O sea que la sombra competia contra un rival que no existe: el trade
// que habria hecho alguien con 15 minutos de atraso.
//
// El punto es que ESTE es el instrumento del Auditor. Validar un cambio contra un
// numero equivocado no es medir de menos: es medir otra cosa. Ahora solo entran a
// la comparacion los trades con libro propio (r.comparable), y los demas quedan
// listados con su motivo para que se vea cuantos hay y por que no cuentan.
app.get('/api/spx/shadow-trail', (req, res) => {
  const { resultadoOficial } = require('./src/pnl_oficial');
  const ex = loadTradierExecutions().filter(e => e.strategyFamily === 'TENDENCIA' && e.shadowTrail);
  const filas = ex.map(e => {
    const r = resultadoOficial(e);
    return {
      id: e.id, dia: (e.filledAt || '').slice(0, 10), estado: e.status,
      cierreReal: e.closeReason || null,
      pnlReal: r.pnl,
      pnlFuente: r.fuente,
      pnlComparable: r.comparable,
      motivoNoComparable: r.comparable ? null : r.nota,
      pnlBroker: r.pnlBroker,
      // BUG (2026-08-21): esto leia `picoPct`, un campo que no existe. El trailing
      // en sombra dejo de medirse en % de prima y paso a PUNTOS de SPX (commit
      // f67a089), el escritor pasa a grabar `picoPts` y este lector nunca se
      // entero — devolvia null para las 38 ejecuciones, o sea que la unica columna
      // que decia cuanto habia llegado a favor cada trade estaba en blanco desde
      // entonces y nadie lo noto porque null se ve igual que "no aplica".
      picoPts: e.shadowTrail.picoPts === -Infinity ? null : e.shadowTrail.picoPts,
      trailDisparo: e.shadowTrail.disparo || null,
      diferencia: (e.shadowTrail.disparo && r.comparable && r.pnl != null)
        ? +(e.shadowTrail.disparo.pnlEstimado - r.pnl).toFixed(2) : null,
    };
  });
  const comparables = filas.filter(f => f.diferencia != null);
  // Sin esto, un `comparables: 0` no dice si el problema es la regla del dinero o
  // que el trailing simplemente nunca disparo. Son dos diagnosticos distintos y
  // hasta hoy la respuesta no estaba en ningun lado.
  const conDisparo   = filas.filter(f => f.trailDisparo).length;
  const conLibro     = filas.filter(f => f.pnlComparable).length;
  res.json({
    ok: true,
    config: { activacion: 0.20, devolucion: 0.30 },
    reglaDelDinero: 'cadena real de TastyTrade (src/pnl_oficial.js)',
    total: filas.length,
    conDisparo,
    conLibro,
    comparables: comparables.length,
    descartadas: filas.length - comparables.length,
    porQueNoHayMuestra: comparables.length ? null
      : (conDisparo === 0
          ? `el trailing en sombra no disparo ni una vez en ${filas.length} ejecuciones`
          : `hay ${conDisparo} disparos pero solo ${conLibro} trades con libro propio`),
    resumen: comparables.length ? {
      pnlRealTotal:  +comparables.reduce((a, b) => a + b.pnlReal, 0).toFixed(2),
      pnlTrailTotal: +comparables.reduce((a, b) => a + b.trailDisparo.pnlEstimado, 0).toFixed(2),
      diferenciaTotal: +comparables.reduce((a, b) => a + b.diferencia, 0).toFixed(2),
    } : null,
    nota: 'Solo se comparan trades con libro propio contra la cadena real. pnlEstimado del trailing es la cotizacion viva del momento, no un fill real — el cierre verdadero tendria algo de deslizamiento.',
    filas,
  });
});

app.get('/api/tradier/orders-raw', async (req, res) => {
  try {
    const orders = await tradier.getOrders();
    const ids = String(req.query.id || '').split(',').map(s => s.trim()).filter(Boolean);
    const list = ids.length ? orders.filter(o => ids.includes(String(o.id))) : orders;
    res.json({ ok: true, count: list.length, orders: list });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/tradier/executions', async (req, res) => {
  const executions = loadTradierExecutions();
  let account = null;
  try {
    const balances = await tradier.getBalances();
    if (balances) {
      account = {
        netLiq:        balances.total_equity,
        totalCash:     balances.total_cash,
        // Tradier anida el buying power bajo una clave distinta segun account_type:
        // "margin" -> balances.margin, "pdt" -> balances.pdt (confirmado 2026-07-09,
        // esta cuenta sandbox es tipo "pdt" — el codigo viejo solo miraba .margin,
        // que ni existe en la respuesta para pdt, mostrando siempre $0).
        buyingPower:   balances.margin?.option_buying_power ?? balances.margin?.stock_buying_power
                    ?? balances.pdt?.option_buying_power    ?? balances.pdt?.stock_buying_power
                    ?? balances.cash?.cash_available ?? null,
        startingBalance: TRADIER_STARTING_BALANCE,
        pnlTotal:      balances.total_equity - TRADIER_STARTING_BALANCE,
      };
    }
  } catch(e) {
    console.error('[TRADIER] Error obteniendo balance:', e.message);
  }

  // P&L en vivo para posiciones abiertas (2026-07-09, a pedido del usuario) — mismas
  // formulas que ya usan los monitores de TP/SL, solo de lectura, no cierra nada.
  // Se agrega como ex.livePnl, separado de ex.pnl (que sigue siendo null hasta que
  // realmente cierre) para no confundir el P&L realizado con el no realizado.
  //
  // 2026-08-20: esto tenia su PROPIA copia del calculo, pidiendo las cotizaciones a
  // tradier.getQuotes — el sandbox, ~15 min atrasado. El arreglo del 16-ago (cotizar
  // en vivo contra TastyTrade) se aplico a attachLivePnl pero no aca, asi que este
  // endpoint —el que alimenta el panel principal de Bitacora Tradier— siguio
  // mostrando el mercado de hace un cuarto de hora. Se borra la copia y se usa la
  // misma funcion que el Historial: una sola forma de calcular el P&L en vivo.
  await attachLivePnl(executions);

  // FASE 0 (2026-08-21): el resultado oficial viaja en la respuesta, calculado.
  //
  // Los consumidores que no son JavaScript —scripts/control_cambios.py, que arma
  // los seis libros de Excel— no pueden importar src/pnl_oficial.js, y si cada uno
  // reimplementa la regla vuelve el problema que la Fase 0 vino a resolver: la
  // misma pregunta con varias respuestas. Asi que la regla se aplica UNA vez, aca,
  // y todos leen `resultadoOficial` en vez de decidir por su cuenta.
  //
  // `ex.pnl` se deja intacto: sigue siendo el saldo que de verdad mueve la cuenta
  // del sandbox, y la diferencia contra el oficial es —en dolares— lo que cuesta
  // operar con 15 minutos de atraso. Se audita, no se borra.
  {
    const { resultadoOficial } = require('./src/pnl_oficial');
    for (const ex of executions) ex.resultadoOficial = resultadoOficial(ex);
  }

  // Comision estimada (2026-07-28, a pedido del usuario — "no estamos
  // cargando los costos del broker") — Tradier no la expone via API (ver
  // src/broker_fees.js), se calcula sobre la tarifa publicada. Solo aplica
  // una vez hubo al menos una transaccion real (filled en adelante).
  const { estimateSpxCommission } = require('./src/broker_fees');
  for (const ex of executions) {
    if (esDemoTasty(ex)) {
      // Demo de TastyTrade: comisiones REALES del dry-run (apertura + cierre; abierta = la de apertura x2 estimada)
      const ap = Number(ex.feesApertura) || 0;
      ex.commissionEstimate = +(ap + (ex.feesCierre != null ? Number(ex.feesCierre) : ap)).toFixed(2);
    } else if (ex.status === 'filled' || ex.status === 'closed') {
      ex.commissionEstimate = estimateSpxCommission(ex);
    }
  }

  res.json({ executions, account });
});

// ── Informes de Trade (PDF) ──────────────────────────────────
// Generados localmente por el skill informe-trade (corre en la compu del usuario,
// unico lugar con acceso a su disco) y subidos aca (2026-07-28, a pedido del
// usuario) para poder verlos desde el dashboard Bitacora Tradier en cualquier
// dispositivo — antes solo existian en el computador donde se generaban.
const INFORMES_DIR = path.join(DATA_DIR, 'informes_trade');
const INFORMES_MANIFEST_FILE = path.join(DATA_DIR, 'informes_trade_manifest.json');
function loadInformesManifest() {
  try { return JSON.parse(fs.readFileSync(INFORMES_MANIFEST_FILE, 'utf8')); } catch(e) { return {}; }
}
function saveInformesManifest(map) {
  fs.writeFileSync(INFORMES_MANIFEST_FILE, JSON.stringify(map, null, 2), 'utf8');
}

// POST /api/informe-trade/upload — { executionId, filename, pdfBase64 }
app.post('/api/informe-trade/upload', (req, res) => {
  const { executionId, filename, pdfBase64 } = req.body || {};
  if (!executionId || !filename || !pdfBase64) {
    return res.status(400).json({ ok: false, error: 'faltan executionId/filename/pdfBase64' });
  }
  try {
    if (!fs.existsSync(INFORMES_DIR)) fs.mkdirSync(INFORMES_DIR, { recursive: true });
    // path.basename evita path traversal via un filename malicioso (../../etc)
    const safeFilename = path.basename(filename);
    fs.writeFileSync(path.join(INFORMES_DIR, safeFilename), Buffer.from(pdfBase64, 'base64'));
    const manifest = loadInformesManifest();
    manifest[executionId] = safeFilename;
    saveInformesManifest(manifest);
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/informe-trade — manifiesto completo {executionId: filename}, usado por
// el dashboard para saber de antemano cuales ejecuciones ya tienen PDF antes de
// mostrar el link (evita ofrecer un boton que va a dar 404 al clickear).
app.get('/api/informe-trade', (req, res) => {
  res.json(loadInformesManifest());
});

// GET /api/informe-trade/:executionId — sirve el PDF si existe.
app.get('/api/informe-trade/:executionId', (req, res) => {
  const manifest = loadInformesManifest();
  const filename = manifest[req.params.executionId];
  if (!filename) return res.status(404).json({ ok: false, error: 'Sin informe generado para este trade' });
  const filePath = path.join(INFORMES_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, error: 'Archivo no encontrado' });
  res.sendFile(filePath);
});

// POST /api/spx/signals/:id/action — ejecutar o rechazar
app.post('/api/spx/signals/:id/action', async (req, res) => {
  try {
    const { action, notes = '' } = req.body; // action: EXECUTED | REJECTED
    const signals = loadSPXSignals();
    const idx = signals.findIndex(s => s.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Señal no encontrada' });

    signals[idx].status    = action;
    signals[idx].notes     = notes;
    signals[idx].actionAt  = new Date().toISOString();
    saveSPXSignals(signals);

    res.json({ ok: true, signal: signals[idx] });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Extrínseco — chequeo automático ─────────────────────────
// Estado de alertas: { 'UNDERLYING::EXP': { firstAlert: Date, lastAlert: Date } }
const extrinsicAlertState = new Map();
const EXTR_REMINDER_MS   = 2 * 60 * 60 * 1000; // 2 horas
const EXTR_CHECK_MS      = 15 * 60 * 1000;       // chequeo cada 15 min

function detectStrategy(legs) {
  const shorts = legs.filter(l => l['quantity-direction'] === 'Short');
  const longs  = legs.filter(l => l['quantity-direction'] === 'Long');
  const hasShortPut  = shorts.some(l => /P\d{8}$/.test(l.symbol));
  const hasShortCall = shorts.some(l => /C\d{8}$/.test(l.symbol));
  const hasLongPut   = longs.some(l =>  /P\d{8}$/.test(l.symbol));
  const hasLongCall  = longs.some(l =>  /C\d{8}$/.test(l.symbol));
  if (hasShortPut  && hasLongPut  && !hasShortCall) return 'Bull Put Spread';
  if (hasShortCall && hasLongCall && !hasShortPut)  return 'Bear Call Spread';
  if (hasShortPut  && hasShortCall)                 return 'Short Strangle';
  if (hasShortPut  && !hasLongPut)                  return 'CSP';
  if (hasShortCall && !hasLongCall)                 return 'Covered Call';
  return 'Spread';
}

// ── El calendario de la NYSE se mudo a src/calendario_nyse.js ───────────────
//
// Aqui vivian NYSE_HOLIDAYS, NYSE_HALF_DAYS, fechaET(), esMedioDiaNYSE() e
// isMarketHours(). Se extrajeron el 2026-09-06: eran correctos pero eran los
// UNICOS del repo que conocian los feriados, y los otros seis guards de dia de
// mercado no. Ahora los tres nombres se importan arriba, junto a los demas
// requires, y el dato (que hay que extender cada enero) esta en un solo
// archivo: src/calendario_nyse.json, que lee tambien el lado PowerShell.

async function checkExtrinsicAndNotify() {
  console.log('[EXTR] Iniciando chequeo de extrínseco...');
  try {
    const positions = await tt.getPositions();
    if (!positions || !positions.length) return;

    const optPositions = positions.filter(p => p['instrument-type'] !== 'Equity');
    const underlyings  = [...new Set(optPositions.map(p => p['underlying-symbol'] || p.symbol))];
    const optSymbols   = optPositions.map(p => p.symbol).filter(Boolean);

    const priceMap = {};
    const markMap  = {};

    // Fetch subyacentes por separado para no contaminar con precios de opciones
    try {
      const params = underlyings.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
      const d = await tt._req(`/market-data?${params}`);
      for (const item of (d?.data?.items || [])) {
        const price = parseFloat(item.last || item.mark || item.mid || 0);
        if (price > 0) priceMap[item.symbol] = price;
      }
    } catch(e) { console.warn('[EXTR] Error precios subyacentes:', e.message); }

    // Fetch opciones por separado
    try {
      const BATCH = 50;
      for (let i = 0; i < optSymbols.length; i += BATCH) {
        const batch  = optSymbols.slice(i, i + BATCH);
        const params = batch.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
        const d      = await tt._req(`/market-data?${params}`);
        for (const item of (d?.data?.items || [])) {
          const price = parseFloat(item.mark || item.mid || item.last || 0);
          if (price > 0) markMap[item.symbol] = price;
        }
      }
    } catch(e) { console.warn('[EXTR] Error precios opciones:', e.message); }

    console.log('[EXTR] Subyacentes:', JSON.stringify(priceMap));
    console.log('[EXTR] Opciones mark:', JSON.stringify(markMap));


    // Construir grupos por underlying+exp para detectar estrategia
    const legGroups = {};
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      const und = p['underlying-symbol'] || p.symbol;
      const exp = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      const key = `${und}::${exp}`;
      if (!legGroups[key]) legGroups[key] = [];
      legGroups[key].push(p);
    }

    const activeKeys = new Set();
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      if (p['quantity-direction'] !== 'Short') continue;
      const und = p['underlying-symbol'] || p.symbol;
      const exp = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      activeKeys.add(`${und}::${exp}::${p.symbol}`);
    }
    for (const k of extrinsicAlertState.keys()) {
      if (!activeKeys.has(k)) extrinsicAlertState.delete(k);
    }

    // Revisar cada short leg individualmente (risk de asignacion)
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      if (p['quantity-direction'] !== 'Short') continue;

      const und    = p['underlying-symbol'] || p.symbol;
      const exp    = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      const legKey = `${und}::${exp}::${p.symbol}`;

      const uPrice = priceMap[und] || 0;
      if (!uPrice) {
        console.log(`[EXTR] ${und}: precio no disponible, saltando`);
        continue;
      }

      const mp  = markMap[p.symbol] || parseFloat(p['mark-price'] || p['close-price'] || 0);
      if (!mp) {
        console.log(`[EXTR] ${und} ${p.symbol}: mark-price no disponible, saltando`);
        continue;
      }

      const sym      = (p.symbol || '').replace(/\s+/g,' ').trim();
      const occMatch = sym.match(/([CP])(\d{8})$/);
      if (!occMatch) continue;

      const isCall    = occMatch[1] === 'C';
      const strike    = parseInt(occMatch[2]) / 1000;
      const intrinsic = isCall ? Math.max(0, uPrice - strike) : Math.max(0, strike - uPrice);
      const extrLeg   = Math.max(0, mp - intrinsic);
      const qty       = parseFloat(p.quantity || 1);
      const mul       = parseFloat(p.multiplier || 100);
      const premium   = parseFloat(p['average-open-price'] || 0) * qty * mul;
      const extrPct   = premium > 0 ? (extrLeg * qty * mul) / premium * 100 : 0;
      const optType   = isCall ? 'Call' : 'Put';
      const groupKey  = `${und}::${exp}`;
      const strategy  = legGroups[groupKey] ? detectStrategy(legGroups[groupKey]) : 'Opcion';

      console.log(`[EXTR] Short ${optType} ${und} strike ${strike} exp ${exp}: mp=$${mp} extr=$${extrLeg.toFixed(2)} (${extrPct.toFixed(1)}% del premium)`);

      if (extrPct < 5) {
        const now   = Date.now();
        const state = extrinsicAlertState.get(legKey);
        const isNew = !state;
        const isReminder = state && (now - state.lastAlert) >= EXTR_REMINDER_MS && isMarketHours();

        if (isNew || isReminder) {
          const tag   = isNew ? 'NUEVA ALERTA' : 'RECORDATORIO';
          const title = `Bitacora - ${tag}`;
          const body  = [
            tag,
            `Activo: ${und}`,
            `Estrategia: ${strategy}`,
            `Riesgo: Short ${optType} en ${strategy}`,
            `Strike $${strike} — Vence ${exp}`,
            `Extrínseco $${extrLeg.toFixed(2)} (${extrPct.toFixed(1)}% de la prima)`,
            `Riesgo de Asignacion`
          ].join('\n');
          console.log(`[EXTR] Enviando ntfy: ${body}`);
          try {
            const ntfyResp = await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
              method: 'POST',
              headers: { 'Title': title, 'Priority': 'urgent', 'Tags': 'warning,rotating_light', 'Content-Type': 'text/plain' },
              body
            });
            const ntfyJson = await ntfyResp.json();
            console.log(`[EXTR] ntfy resp:`, JSON.stringify(ntfyJson));
          } catch(e) { console.warn('[EXTR] ntfy error:', e.message); }

          extrinsicAlertState.set(legKey, {
            firstAlert: state?.firstAlert || now,
            lastAlert: now
          });
        }
      } else {
        // Volvió sobre 5% — resetear estado
        if (extrinsicAlertState.has(legKey)) {
          console.log(`[EXTR] ${und} volvió sobre 5%, reseteando alerta`);
          extrinsicAlertState.delete(legKey);
        }
      }
    }
    console.log('[EXTR] Chequeo completado.');
  } catch(e) { console.error('[EXTR] Error:', e.message); }
}

function scheduleExtrinsicChecks() {
  async function tick() {
    if (isMarketHours()) {
      await checkExtrinsicAndNotify();
    } else {
      console.log('[EXTR] Fuera de horario de mercado, saltando chequeo');
    }
    setTimeout(tick, EXTR_CHECK_MS);
  }
  // Primer chequeo en 1 minuto para que el servidor termine de iniciar
  setTimeout(tick, 60 * 1000);
  console.log(`[EXTR] Monitor iniciado — chequeo cada 15 min en horario de mercado`);
}

// ── Limpieza automatica de ordenes "pending" huerfanas en Tradier — hoy (2026-07-05
// y 2026-07-07) tuvimos ordenes de prueba que se quedaron en pending indefinidamente
// (nunca fillean en el sandbox) y bloqueaban hasOpenPosition() para senales reales
// nuevas; habia que cancelarlas a mano. Cancela cualquier orden 'pending' con mas
// de 10 min de antiguedad, automaticamente, solo en produccion.
// IMPORTANTE: solo actua sobre ordenes de SPXW (nuestro universo) — antes cancelaba
// CUALQUIER orden pending de la cuenta sin distinguir si era nuestra, arriesgando
// cancelar algo que el usuario hubiera colocado manualmente en el sandbox.
// Fix 2026-08-04: este filtro miraba solo `status === 'pending'`, pero en Tradier
// una orden limit que ya esta viva en el libro figura como 'open' — 'pending' es
// un estado de transito breve, previo al ruteo. O sea que el caso mas comun de
// orden huerfana (una limit que nunca llego a llenarse) NUNCA se limpiaba.
// Peor: `hasOpenPosition` SI cuenta 'open' como bloqueo, asi que una orden asi
// dejaba el sistema sin generar ni una sola señal nueva de forma indefinida —
// ese es el mecanismo detras del gotcha ya documentado ("si el sistema deja de
// generar señales sin motivo aparente, revisar getOrders() por huerfanas").
// 'partially_filled' queda FUERA a proposito: cancelar ahi dejaria una pata
// suelta al descubierto, que es peor que la orden colgada.
const ESTADOS_LIMPIABLES = ['open', 'pending'];
const PENDING_ORDER_MAX_AGE_MS = 10 * 60 * 1000; // 10 min
function ordenEsDeNuestroUniverso(o, root = 'SPXW') {
  if ((o.symbol || '').startsWith(root)) return true;
  const legs = Array.isArray(o.leg) ? o.leg : (o.leg ? [o.leg] : []);
  return legs.some(l => (l.option_symbol || '').startsWith(root));
}
async function cleanupStalePendingOrders() {
  if (!IS_PRODUCTION) return;
  return withExecutionsLock(cleanupStalePendingOrdersImpl);
}
// Ordenes que el broker se niega a cancelar — ver el catch de mas abajo. En
// memoria a proposito: si el proceso reinicia se reintenta una vez cada una y se
// vuelven a anotar, que es barato y evita un archivo de estado mas que mantener.
const _ordenesIncancelables = new Set();

async function cleanupStalePendingOrdersImpl() {
  try {
    const orders = await tradier.getOrders();
    const ahora = Date.now();
    for (const o of orders) {
      if (_ordenesIncancelables.has(String(o.id))) continue;
      if (!ESTADOS_LIMPIABLES.includes((o.status || '').toLowerCase())) continue;
      if (!ordenEsDeNuestroUniverso(o)) continue;
      const edadMs = ahora - new Date(o.create_date).getTime();
      if (edadMs < PENDING_ORDER_MAX_AGE_MS) continue;
      try {
        await tradier.cancelOrder(o.id);
        console.log(`[TRADIER-CLEANUP] 🗑️ Orden ${o.status} huérfana cancelada: ${o.id} (${Math.round(edadMs/60000)} min de antigüedad).`);
        // Si esta orden esta en nuestro propio tracking como 'submitted', marcarla
        // cancelada tambien — si no, los monitores activos (checkIronCondorTPSL/
        // checkDirectionalTPSL) seguirian consultando getOrder() cada 90s para
        // siempre sobre una orden que ya no existe, con un registro "fantasma"
        // atascado en 'submitted' de forma permanente.
        const executions = loadTradierExecutions();
        const ex = executions.find(e => String(e.orderId) === String(o.id) && e.status === 'submitted');
        if (ex) {
          ex.status = 'canceled';
          ex.closedAt = new Date().toISOString();
          ex.notes = (ex.notes ? ex.notes + ' | ' : '') + 'Orden cancelada automaticamente por quedar pending mas de 10 min sin llenarse.';
          saveTradierExecutions(executions);
          console.log(`[TRADIER-CLEANUP] Registro de seguimiento ${ex.id} marcado como cancelado.`);
        }
      } catch(e) {
        // ORDENES QUE TRADIER NO DEJA CANCELAR (2026-08-20).
        //
        // El sandbox acepta el multileg, lo deja en 'pending' con exec_quantity 0
        // para siempre, y despues rechaza el cancel con HTTP 400 "order not
        // available to be canceled". No hay forma de sacarlas: son inmortales.
        //
        // Medido hoy: 24 acumuladas, la mas vieja de hace OCHO DIAS. Esta
        // limpieza corre cada 10 min, o sea que llevaba semanas reintentando las
        // mismas 24 cancelaciones imposibles -- unas 3.500 llamadas fallidas al
        // dia contra el mismo broker al que despues le pedimos que ejecute
        // ordenes de verdad. Nada de eso iba a funcionar nunca.
        //
        // Se anotan y no se vuelven a tocar. No hace falta mas: hasOpenPosition()
        // ya las descarta por edad (ORDEN_ZOMBI_MS), asi que no bloquean nada;
        // lo unico que hacian era ruido y consumo.
        if (/not available to be canceled/i.test(e.message || '')) {
          if (!_ordenesIncancelables.has(String(o.id))) {
            _ordenesIncancelables.add(String(o.id));
            console.log(`[TRADIER-CLEANUP] Orden ${o.id} es incancelable en el broker — se deja de reintentar (${_ordenesIncancelables.size} en total).`);
          }
        } else {
          console.error(`[TRADIER-CLEANUP] Error cancelando orden ${o.id}:`, e.message);
        }
      }
    }
  } catch(e) {
    console.error('[TRADIER-CLEANUP] Error:', e.message);
  }
}
cicloDeTrading(cleanupStalePendingOrders, 10 * 60 * 1000); // cada 10 min

// ── Seguimiento de ejecuciones en Tradier (dashboard independiente) ──
const TRADIER_TRACK_MS = 5 * 60 * 1000; // 5 min

async function checkTradierExecutions() {
  return withExecutionsLock(checkTradierExecutionsImpl);
}
// Extrae el P&L real de una ejecucion cerrada. Primero intenta con las ORDENES
// REALES (entrada + cierre, ver resolverPnlDesdeOrdenes) -- no tienen la
// ambiguedad del endpoint /gainloss, que puede mezclar el P&L de dos
// operaciones distintas si comparten una misma pata (mismo option_symbol) en
// combinaciones diferentes el mismo dia. Bug real encontrado 2026-07-27: un
// BEAR_PUT_SPREAD con ganancia real de +$100 (TP) quedo grabado con -$2970
// porque el put 7390 se habia reutilizado en otros 2 spreads ese mismo dia y
// el heuristico de /gainloss (basado en contar cuantas OTRAS ejecuciones
// comparten el PAR COMPLETO de patas) no detecta la reutilizacion de una pata
// INDIVIDUAL en combinaciones distintas -- solo duplicados de par completo.
// Si no hay closeOrderId disponible (registros viejos de antes de este fix, o
// cierres puramente manuales donde nosotros nunca mandamos la orden), cae al
// metodo viejo basado en /gainloss.
// Fix 2026-08-03 (caso real del mismo dia): un BULL_CALL_SPREAD de 1 contrato
// con $315 de debito pagado -- pérdida máxima estructural $315 -- quedó grabado
// con -$645, y encima con closeReason 'TP' (o sea, había cerrado en ganancia).
// Causa: SI tenía orderId y closeOrderId, pero en el instante exacto de la
// reconciliación la orden de cierre todavía no figuraba 'filled', así que
// resolverPnlDesdeOrdenes() devolvió null y el codigo caia INMEDIATAMENTE a
// /gainloss -- el camino ambiguo que el comentario de arriba explica que
// mezcla operaciones cuando una pata se reutiliza el mismo dia (ese dia hubo
// 4 spreads con strikes encadenados: 7585/7595, 7590/7600, 7595/7605,
// 7600/7610, o sea CADA pata se repite en dos operaciones distintas). Una vez
// que graba, queda grabado.
//
// Ahora, si nuestras dos ordenes existen, el fallback a /gainloss NO se usa:
// se devuelve null y el registro queda 'pendiente_verificar' hasta el proximo
// reintento, cuando el fill ya este asentado y el camino exacto funcione. El
// fallback sigue existiendo para el caso que siempre justifico su existencia:
// cierres donde nunca mandamos una orden (manuales, vencimiento) o registros
// viejos sin closeOrderId.
async function intentarResolverPnl(ex, executions) {
  if (ex.orderId && ex.closeOrderId) {
    const porOrdenes = await resolverPnlDesdeOrdenes(ex);
    if (porOrdenes) return porOrdenes;
    console.log(`[TRADIER-TRACK] ⏳ ${ex.orderId}: ordenes de entrada/cierre todavia sin fill asentado — se espera al proximo reintento en vez de caer a /gainloss (ambiguo).`);
    return null;
  }
  return intentarResolverPnlPorGainloss(ex, executions);
}

// Rango de P&L estructuralmente posible de una posicion de riesgo definido.
// Segunda red de seguridad, independiente de la de arriba: /gainloss sigue en
// uso para cierres manuales, y ahi la ambiguedad de patas compartidas tambien
// existe. Un debito no puede perder mas de lo pagado; un credito no puede
// ganar mas de lo cobrado ni perder mas que (ancho - credito). Si el numero
// reconciliado cae fuera de ese rango, es un error de asignacion — se descarta
// en vez de grabarlo. Devuelve null si no hay datos para acotar (no se inventa
// un limite).
function rangoPnlPosible(ex) {
  const contracts = ex.contracts || 1;
  const prima = Math.abs(ex.entryFillPrice ?? ex.creditReceived ?? 0);
  if (!prima) return null;
  const s = ex.strikes || {};
  const anchos = [
    (s.shortStrike != null && s.longStrike != null) ? Math.abs(s.shortStrike - s.longStrike) : null,
    (s.callShortStrike != null && s.callLongStrike != null) ? Math.abs(s.callShortStrike - s.callLongStrike) : null,
    (s.innerHighStrike != null && s.outerHighStrike != null) ? Math.abs(s.innerHighStrike - s.outerHighStrike) : null,
  ].filter(v => v != null && v > 0);
  if (!anchos.length) return null;
  const ancho = Math.max(...anchos);
  if (prima >= ancho) return null; // dato incoherente: no acotar con basura
  const esDebito = ex.isCredit === false;
  const escala = 100 * contracts;
  return esDebito
    ? { min: -prima * escala,            max: (ancho - prima) * escala }
    : { min: -(ancho - prima) * escala,  max: prima * escala };
}

// Calcula el P&L real sumando los fills reales de la orden de entrada y la de
// cierre -- cada orden de Tradier es un objeto propio con fills reales por
// pata (side/quantity/avg_fill_price), sin mezclarse entre operaciones aunque
// una misma pata se haya reutilizado en otro spread ese dia.
// Busca, entre las ordenes reales de la cuenta, la que efectivamente cerro esta
// ejecucion: llena, posterior a la orden de entrada, y con EXACTAMENTE el mismo
// conjunto de option_symbols que la entrada, todas con side de cierre. Exigir el
// conjunto exacto es lo que evita confundirse con otra operacion del mismo dia
// que comparta UNA pata (el error que arrastra /gainloss). Si hay varias
// candidatas se toma la mas antigua: es la que realmente cerro la posicion, las
// posteriores son reintentos que Tradier rechaza o llena en cero.
async function buscarOrdenDeCierreReal(ex, entryOrder) {
  try {
    const legsDe = (o) => {
      const l = Array.isArray(o.leg) ? o.leg : (o.leg ? [o.leg] : []);
      return l.map(x => x.option_symbol).filter(Boolean).sort();
    };
    const claveEntrada = JSON.stringify(legsDe(entryOrder));
    if (claveEntrada === '[]') return null;
    const desde = new Date(entryOrder.create_date).getTime();

    const candidatas = (await tradier.getOrders() || []).filter(o => {
      if (o.status !== 'filled' || String(o.id) === String(ex.orderId)) return false;
      if (new Date(o.create_date).getTime() <= desde) return false;
      if (JSON.stringify(legsDe(o)) !== claveEntrada) return false;
      const l = Array.isArray(o.leg) ? o.leg : (o.leg ? [o.leg] : []);
      return l.length > 0 && l.every(x => (x.side || '').endsWith('_to_close'));
    });
    candidatas.sort((a, b) => new Date(a.create_date) - new Date(b.create_date));
    return candidatas[0] || null;
  } catch(e) {
    console.error('[TRADIER-TRACK] Error buscando la orden de cierre real:', e.message);
    return null;
  }
}

async function resolverPnlDesdeOrdenes(ex) {
  try {
    const [entryOrder, closeOrderGuardada] = await Promise.all([
      tradier.getOrder(ex.orderId),
      tradier.getOrder(ex.closeOrderId),
    ]);
    if (!entryOrder || entryOrder.status !== 'filled') return null;

    // La orden de cierre GUARDADA puede no ser la que realmente cerro la
    // posicion. Caso real 2026-08-03: el monitor mando un cierre a las 18:18
    // (36424952) que lleno, y 2.5 min despues mando otro (36425318) que Tradier
    // rechazo porque ya no habia posicion — pero ese segundo, rechazado, quedo
    // como closeOrderId del registro. Resultado: este camino devolvia null y
    // todo caia a /gainloss, que asigno mal las patas y grabo -$645 en un
    // spread cuya perdida maxima era $315 (el real fue +$90).
    // Si la guardada no esta 'filled', se busca entre las ordenes de la cuenta
    // una que SI haya llenado, posterior a la entrada, cerrando exactamente
    // estas mismas patas.
    let closeOrder = closeOrderGuardada;
    if (!closeOrder || closeOrder.status !== 'filled') {
      closeOrder = await buscarOrdenDeCierreReal(ex, entryOrder);
      if (closeOrder) console.log(`[TRADIER-TRACK] ↺ ${ex.orderId}: closeOrderId ${ex.closeOrderId} no lleno (${closeOrderGuardada?.status || 'inexistente'}); se uso la orden ${closeOrder.id}, que si cerro la posicion.`);
    }
    if (!closeOrder || closeOrder.status !== 'filled') return null;

    // Flujo de caja neto de una orden: sell_to_open/sell_to_close = entra
    // dinero (+), buy_to_open/buy_to_close = sale dinero (-). Sumar entrada +
    // cierre da el P&L real, sin importar si es credito o debito, direccional
    // o Iron Condor (2 o 4 patas).
    const cashFlow = (order) => {
      const legs = Array.isArray(order.leg) ? order.leg : (order.leg ? [order.leg] : []);
      if (!legs.length) return null;
      let total = 0;
      for (const leg of legs) {
        const qty   = parseFloat(leg.quantity);
        const price = parseFloat(leg.avg_fill_price);
        if (!qty || !Number.isFinite(price)) return null;
        const sign = (leg.side || '').startsWith('sell') ? 1 : -1;
        total += sign * price * qty * 100;
      }
      return total;
    };

    const entryFlow = cashFlow(entryOrder);
    const closeFlow = cashFlow(closeOrder);
    if (entryFlow == null || closeFlow == null) return null;

    return { pnl: +(entryFlow + closeFlow).toFixed(2), pnlSource: 'ordenes_reales' };
  } catch(e) {
    console.error(`[TRADIER-TRACK] Error calculando P&L desde ordenes (${ex.orderId}/${ex.closeOrderId}):`, e.message);
    return null;
  }
}

// (Metodo anterior, 2026-07-09 — ahora solo un fallback, ver nota en
// intentarResolverPnl arriba.) Extrae el P&L via tradier.getClosedPnl, con la
// heuristica de deduplicacion por PAR COMPLETO de strikes repetidos.
async function intentarResolverPnlPorGainloss(ex, executions) {
  const legSymbols = [
    ex.legs?.shortSym, ex.legs?.longSym,
    ex.legs?.putShortSym, ex.legs?.putLongSym, ex.legs?.callShortSym, ex.legs?.callLongSym,
    ex.legs?.outerHighSym, ex.legs?.innerHighSym, ex.legs?.innerLowSym, ex.legs?.outerLowSym,
  ].filter(Boolean);
  if (!legSymbols.length) return null;

  const pnlList = await tradier.getClosedPnl(ex.timestamp.slice(0, 10));
  const legSymbolsSorted = legSymbols.slice().sort();
  const claveSimbolos = JSON.stringify(legSymbolsSorted);
  const otrasConMismosSimbolos = executions.filter(o => {
    if (o.id === ex.id || o.status !== 'closed') return false;
    const legsO = [o.legs?.shortSym, o.legs?.longSym, o.legs?.putShortSym, o.legs?.putLongSym, o.legs?.callShortSym, o.legs?.callLongSym].filter(Boolean).sort();
    return JSON.stringify(legsO) === claveSimbolos;
  }).length;

  let pnlTotal = 0, faltaAlgunaPata = false;
  for (const sym of legSymbols) {
    const entradasDelSimbolo = (pnlList || []).filter(p => p.symbol === sym && typeof p.gain_loss === 'number');
    const disponibles = entradasDelSimbolo.slice(otrasConMismosSimbolos);
    if (!disponibles.length) { faltaAlgunaPata = true; continue; }
    pnlTotal += disponibles[0].gain_loss;
  }

  if (faltaAlgunaPata) {
    // Diagnostico 2026-07-21 (a pedido del usuario, tras un caso real que no
    // se resolvio en 3 reintentos de 5 min cada uno) — antes fallaba en
    // silencio, sin dejar ver SI Tradier ya trae el simbolo o directamente no
    // trae nada todavia. pnlList puede ser null (error de red/API) o [] (sin
    // datos) o traer otros simbolos pero no el nuestro (mismatch real).
    const simbolosEnTradier = (pnlList || []).map(p => p.symbol);
    console.log(`[TRADIER-TRACK] ⏳ ${ex.orderId}: pnlList=${pnlList == null ? 'null (error API)' : simbolosEnTradier.length + ' entradas'}. Buscando ${JSON.stringify(legSymbols)}. En Tradier: ${JSON.stringify(simbolosEnTradier.slice(0, 10))}`);
    return null;
  }
  const pnl = +pnlTotal.toFixed(2);
  // Guard de rango (2026-08-03) — ver rangoPnlPosible(). Se deja un 5% de
  // holgura por comisiones/redondeo antes de declarar imposible un numero.
  const rango = rangoPnlPosible(ex);
  if (rango) {
    const holgura = Math.max(Math.abs(rango.min), Math.abs(rango.max)) * 0.05;
    if (pnl < rango.min - holgura || pnl > rango.max + holgura) {
      console.error(`[TRADIER-TRACK] ⛔ ${ex.orderId}: /gainloss dio $${pnl}, fuera del rango posible [$${rango.min.toFixed(0)}, $${rango.max.toFixed(0)}] para esta estructura — casi seguro mezclo patas de otra operacion del mismo dia. Se descarta y queda pendiente de verificar.`);
      return null;
    }
  }
  return { pnl, pnlSource: 'gainloss' };
}

// Reintento automático (a pedido del usuario, 2026-07-14): antes, una ejecucion
// que cerraba con 'pnlSource: pendiente_verificar' (Tradier no habia asentado
// el gain_loss todavia) se quedaba asi PARA SIEMPRE — checkTradierExecutionsImpl
// solo revisa 'submitted'/'filled', nunca 'closed', asi que nadie volvia a
// intentarlo salvo que alguien la corrigiera a mano con el endpoint de patch.
// Ahora cada ciclo de 5 min tambien reintenta las cerradas-sin-resolver de los
// ultimos 2 dias (ventana acotada para no reintentar indefinidamente registros
// viejos que Tradier ya nunca va a completar, ej. por vencimiento sin fill real).
async function reintentarPnlPendientes() {
  const executions = loadTradierExecutions();
  const DOS_DIAS_MS = 2 * 24 * 60 * 60 * 1000;
  const ahora = Date.now();
  const pendientesDeVerificar = executions.filter(e =>
    e.status === 'closed' && e.pnlSource === 'pendiente_verificar' &&
    e.closedAt && (ahora - new Date(e.closedAt).getTime()) < DOS_DIAS_MS
  );
  if (!pendientesDeVerificar.length) return;

  console.log(`[TRADIER-TRACK] Reintentando P&L de ${pendientesDeVerificar.length} ejecución(es) pendiente(s) de verificar...`);
  let cambios = false;
  for (const ex of pendientesDeVerificar) {
    try {
      const resultado = await intentarResolverPnl(ex, executions);
      if (resultado) {
        ex.pnl = resultado.pnl;
        ex.pnlSource = resultado.pnlSource;
        cambios = true;
        console.log(`[TRADIER-TRACK] ✅ P&L resuelto en reintento — ${ex.orderId}: ${ex.pnl}`);
      }
    } catch(e) {
      console.error(`[TRADIER-TRACK] Error reintentando P&L de ${ex.orderId}:`, e.message);
    }
  }
  if (cambios) saveTradierExecutions(executions);
}

async function checkTradierExecutionsImpl() {
  const executions = loadTradierExecutions();
  // Los trades de la demo de TastyTrade (2026-11-09) nunca estan en Tradier: si entraran aca, "sus patas no
  // figuran en el broker" los daria por cerrados (MANUAL) apenas abiertos. Los cierra su propio monitor.
  const pendientes = executions.filter(e => (e.status === 'submitted' || e.status === 'filled') && !esDemoTasty(e));
  if (!pendientes.length) return;

  console.log(`[TRADIER-TRACK] Revisando ${pendientes.length} ejecución(es) en curso...`);
  let cambios = false;

  for (const ex of pendientes) {
    try {
      // La confirmacion de fill (con verificacion pata-por-pata) ya la hacen
      // checkIronCondorTPSL/checkDirectionalTPSL cada 90s para las 3 estrategias
      // que hoy se auto-ejecutan — este monitor pasivo ya no la duplica (la version
      // vieja aqui solo miraba el agregado, el mismo bug que se corrigio en los
      // monitores activos). Este chequeo se salta las que siguen 'submitted' y
      // solo se encarga de detectar cuando una 'filled' ya no existe (se cerro
      // manual, por vencimiento, o por el cierre de emergencia de fill parcial).
      if (ex.status === 'submitted') continue;

      // ¿La posición ya no existe? (se cerró, manual o por vencimiento)
      // IMPORTANTE: antes solo miraba shortSym/longSym (nomenclatura direccional) —
      // para Iron Condor (putShortSym/putLongSym/callShortSym/callLongSym) esa lista
      // quedaba vacia SIEMPRE, haciendo que "sigueAbierta" fuera false de inmediato y
      // este monitor pasivo marcara CUALQUIER Iron Condor como cerrado apenas se
      // confirmaba el fill, aunque siguiera genuinamente abierto — pisando el estado
      // que el monitor activo (checkIronCondorTPSL) si esta gestionando bien.
      const positions = await tradier.getPositions();
      const symbolsAbiertos = new Set(positions.map(p => p.symbol));
      const legSymbols = [
        ex.legs?.shortSym, ex.legs?.longSym,
        ex.legs?.putShortSym, ex.legs?.putLongSym, ex.legs?.callShortSym, ex.legs?.callLongSym,
        ex.legs?.outerHighSym, ex.legs?.innerHighSym, ex.legs?.innerLowSym, ex.legs?.outerLowSym,
      ].filter(Boolean);
      const sigueAbierta = legSymbols.some(s => symbolsAbiertos.has(s));

      if (!sigueAbierta) {
        ex.status = 'closed';
        ex.closedAt = new Date().toISOString();
        // Este monitor es pasivo — no coloco la orden de cierre, solo detecto que la
        // posicion ya no esta. Pudo ser el usuario cerrandola a mano, o el vencimiento
        // natural del 0DTE; no hay forma de distinguirlo desde aqui, MANUAL es la
        // etiqueta mas honesta para "se cerro fuera de mis monitores activos".
        ex.closeReason = ex.closeReason || 'MANUAL';

        // Bug real encontrado 2026-07-09: si dos ejecuciones distintas usan los MISMOS
        // strikes el mismo dia (comun en scalping 0DTE, los strikes se repiten cuando
        // el precio vuelve a una zona), getClosedPnl trae varias entradas para el mismo
        // symbol y el filtro viejo (legSymbols.includes(p.symbol), sin mas) las sumaba
        // TODAS sin importar a cual ejecucion pertenecian de verdad — le pego el P&L
        // completo de las dos ejecuciones a la que se reconciliaba de ultima. Tradier no
        // expone un id que ate cada entrada de gain_loss a una orden especifica, asi que
        // la mitigacion es por conteo: las entradas de un symbol vienen mas-reciente-
        // primero (confirmado empiricamente); si ya hay OTRAS ejecuciones YA CERRADAS
        // (sin importar por que camino calcularon su propio pnl — tp_sl_auto tambien
        // cuenta, no solo gainloss, porque esas entradas de Tradier existen igual
        // aunque esa ejecucion no las haya usado) con este mismo conjunto de
        // legSymbols, se saltan esas tantas entradas (mas nuevas, ya "ocupadas" por
        // esas otras ejecuciones) antes de tomar la que le toca a esta. Sigue siendo
        // una heuristica, no un ID real — si el orden no es estrictamente por
        // recencia se puede reconciliar mal, pero es mucho mejor que sumar todo sin
        // distincion.
        const resultado = await intentarResolverPnl(ex, executions);
        if (resultado) {
          ex.pnl = resultado.pnl;
          ex.pnlSource = resultado.pnlSource;
        } else {
          ex.pnl = null;
          ex.pnlSource = 'pendiente_verificar';
        }
        cambios = true;
        console.log(`[TRADIER-TRACK] Ejecución ${ex.orderId} cerrada — P&L: ${ex.pnl ?? 'pendiente de verificar (se reintentará automáticamente)'}`);
      }
    } catch(e) {
      console.error(`[TRADIER-TRACK] Error revisando orden ${ex.orderId}:`, e.message);
    }
  }

  if (cambios) saveTradierExecutions(executions);
}

function scheduleTradierTracking() {
  async function tick() {
    // Corregido 2026-07-15: antes este chequeo (detecta si una posición
    // 'filled' ya se cerró) estaba condicionado a isMarketHours(), bajo el
    // supuesto de que "las posiciones no cambian de estado con el mercado
    // cerrado" — supuesto FALSO: un 0DTE expira/se liquida justo al cierre
    // (4pm ET), que es exactamente el borde de isMarketHours(), así que una
    // posición podía quedar marcada 'filled' (mostrando P&L no-realizado
    // ~estimado) toda la noche aunque ya estuviera cerrada de verdad en
    // Tradier, hasta que el monitor volviera a correr con el mercado abierto
    // al día siguiente. Consultar tradier.getPositions() es una lectura de
    // estado de cuenta, no depende de que el mercado esté abierto — corre
    // siempre, igual que el reintento de P&L de abajo.
    try {
      await checkTradierExecutions();
    } catch(e) {
      console.error('[TRADIER-TRACK] Error en checkTradierExecutions:', e.message);
    }
    try {
      await withExecutionsLock(reintentarPnlPendientes);
    } catch(e) {
      console.error('[TRADIER-TRACK] Error en reintentarPnlPendientes:', e.message);
    }
    setTimeout(tick, TRADIER_TRACK_MS);
  }
  setTimeout(tick, 90 * 1000); // arranca 90s despues del boot
  console.log('[TRADIER-TRACK] Monitor iniciado — chequeo cada 5 min, 24/7 (cierre de posiciones y P&L pendiente ya no dependen de horario de mercado)');
}


// ── Extrínseco — notify endpoint ─────────────────────────────
app.post('/api/notify-extrinsic', async (req, res) => {
  try {
    const { title = '⚠ Extrínseco casi cero', body = '' } = req.body || {};
    const safeTitle = title.replace(/[^-]/g, '').trim() || 'Alerta Bitacora';
    const resp = await fetch('https://ntfy.sh/bitacora_gcarvaja51', {
      method: 'POST',
      headers: { 'Title': safeTitle, 'Priority': 'high', 'Tags': 'warning,chart_decreasing', 'Content-Type': 'text/plain' },
      body
    });
    res.json({ ok: resp.ok, status: resp.status });
  } catch(e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Extrínseco — test endpoint ───────────────────────────────
app.get('/api/test-extrinsic', async (req, res) => {
  try {
    await checkExtrinsicAndNotify();
    res.json({ ok: true, msg: 'Chequeo completado - revisa ntfy' });
  } catch(e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/extrinsic-report', async (req, res) => {
  try {
    const positions = await tt.getPositions();
    if (!positions || !positions.length) return res.json({ results: [] });

    const optPos      = positions.filter(p => p['instrument-type'] !== 'Equity');
    const underlyings = [...new Set(optPos.map(p => p['underlying-symbol'] || p.symbol))];
    const optSymbols  = optPos.map(p => p.symbol).filter(Boolean);
    const priceMap = {};
    const markMap  = {};
    try {
      const params = underlyings.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
      const d = await tt._req(`/market-data?${params}`);
      for (const item of (d?.data?.items || [])) {
        const price = parseFloat(item.last || item.mark || item.mid || 0);
        if (price > 0) priceMap[item.symbol] = price;
      }
    } catch(e) { console.warn('[EXTR-REPORT] Error precios subyacentes:', e.message); }
    try {
      const BATCH = 50;
      for (let i = 0; i < optSymbols.length; i += BATCH) {
        const batch  = optSymbols.slice(i, i + BATCH);
        const params = batch.map(s => `symbols[]=${encodeURIComponent(s)}`).join('&');
        const d      = await tt._req(`/market-data?${params}`);
        for (const item of (d?.data?.items || [])) {
          const price = parseFloat(item.mark || item.mid || item.last || 0);
          if (price > 0) markMap[item.symbol] = price;
        }
      }
    } catch(e) { console.warn('[EXTR-REPORT] Error precios opciones:', e.message); }

    const groups = {};
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      const und = p['underlying-symbol'] || p.symbol;
      const exp = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      const key = `${und}::${exp}`;
      if (!groups[key]) groups[key] = { underlying: und, exp, legs: [], premiumNet: 0 };
      const g = groups[key];
      g.legs.push(p);
      const qty = parseFloat(p.quantity || 0);
      const op  = parseFloat(p['average-open-price'] || 0);
      const mul = parseFloat(p.multiplier || 100);
      if (p['quantity-direction'] === 'Short') g.premiumNet += op * qty * mul;
      else                                      g.premiumNet -= op * qty * mul;
    }

    // Detectar estrategia por grupo (underlying + exp)
    function detectStrategy(legs) {
      const shorts = legs.filter(l => l['quantity-direction'] === 'Short');
      const longs  = legs.filter(l => l['quantity-direction'] === 'Long');
      const hasShortPut  = shorts.some(l => /P\d{8}$/.test(l.symbol));
      const hasShortCall = shorts.some(l => /C\d{8}$/.test(l.symbol));
      const hasLongPut   = longs.some(l =>  /P\d{8}$/.test(l.symbol));
      const hasLongCall  = longs.some(l =>  /C\d{8}$/.test(l.symbol));
      if (hasShortPut  && hasLongPut  && !hasShortCall) return 'Bull Put Spread';
      if (hasShortCall && hasLongCall && !hasShortPut)  return 'Bear Call Spread';
      if (hasShortPut  && hasLongCall)                  return 'Short Strangle';
      if (hasShortPut  && hasShortCall)                 return 'Short Strangle';
      if (hasShortPut  && !hasLongPut)                  return 'CSP';
      if (hasShortCall && !hasLongCall)                 return 'Covered Call';
      return 'Spread';
    }

    // Agrupar por underlying+exp para detectar estrategia
    const legGroups = {};
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      const und = p['underlying-symbol'] || p.symbol;
      const exp = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      const key = `${und}::${exp}`;
      if (!legGroups[key]) legGroups[key] = { und, exp, legs: [] };
      legGroups[key].legs.push(p);
    }

    // Revisar cada short leg individualmente
    const results = [];
    for (const p of positions) {
      if (p['instrument-type'] === 'Equity') continue;
      if (p['quantity-direction'] !== 'Short') continue;

      const und    = p['underlying-symbol'] || p.symbol;
      const exp    = p['expires-at'] ? new Date(p['expires-at']).toISOString().slice(0,10) : '';
      const groupKey = `${und}::${exp}`;
      const strategy = legGroups[groupKey] ? detectStrategy(legGroups[groupKey].legs) : '—';

      const uPrice = priceMap[und] || 0;
      const mp     = markMap[p.symbol] || parseFloat(p['mark-price'] || p['close-price'] || 0);

      const sym      = (p.symbol || '').replace(/\s+/g,' ').trim();
      const occMatch = sym.match(/([CP])(\d{8})$/);
      if (!occMatch) continue;

      const isCall    = occMatch[1] === 'C';
      const optType   = isCall ? 'Call' : 'Put';
      const strike    = parseInt(occMatch[2]) / 1000;
      const intrinsic = uPrice > 0 ? (isCall ? Math.max(0, uPrice - strike) : Math.max(0, strike - uPrice)) : null;
      const extrLeg   = intrinsic !== null && mp > 0 ? Math.max(0, mp - intrinsic) : null;
      const qty       = parseFloat(p.quantity || 1);
      const mul       = parseFloat(p.multiplier || 100);
      const premium   = parseFloat(p['average-open-price'] || 0) * qty * mul;
      const extrPct   = extrLeg !== null && premium > 0 ? (extrLeg * qty * mul) / premium * 100 : null;

      results.push({
        label: `Short ${optType} — ${strategy} — ${und}`,
        underlying: und,
        strategy,
        optType,
        strike,
        exp,
        markPrice: mp,
        uPrice: uPrice || null,
        intrinsic: intrinsic !== null ? +intrinsic.toFixed(2) : null,
        extrinsic: extrLeg !== null ? +(extrLeg * qty * mul).toFixed(2) : null,
        premium: +premium.toFixed(2),
        extrPct: extrPct !== null ? +extrPct.toFixed(1) : null,
        alerta: extrPct !== null && extrPct < 5
      });
    }

    results.sort((a, b) => (a.extrPct ?? 999) - (b.extrPct ?? 999));
    res.json({ results });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 2: mismo shape que /api/wheel (buildWheelData de
// Tasty) pero proyectado desde wheel_trading_executions.json en vez del
// historial de transacciones de TastyTrade. Adaptador de un solo sentido,
// no toca wheel.js ni /api/wheel — ver src/wheel_tradier_adapter.js.
app.get('/api/wheel-tradier', (req, res) => {
  try {
    const { buildWheelDataFromTradier } = require('./src/wheel_tradier_adapter');
    const executions = loadWheelTradingExecutions();
    const wheels = buildWheelDataFromTradier(executions);
    res.json({ wheels, underlyings: wheels.map(w => w.underlying), ts: new Date().toISOString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 3: mismo shape que /api/bp-dashboard (agrupacion
// spread/naked/CC, meta 50/25/25) pero leyendo posiciones/balances EN VIVO
// de Tradier en vez de wheel_trading_executions.json — a diferencia de "La
// Rueda" (Etapa 2), esto no depende del archivo de tracking del screener,
// asi que refleja correctamente cualquier posicion real abierta en la
// cuenta (incluidas las que el tracking no capturo, ver hallazgo del
// 2026-07-24: 6 puts cortos reales sin registro en wheel_trading_executions.json).
// "Rueda" acá = universo del screener de la Rueda Automatizada
// (wheel_trading_config.json), no wheel_config.json (que es de Tasty).
app.get('/api/bp-dashboard-tradier', async (req, res) => {
  try {
    const data = await cached('bp-dashboard-tradier', 60, async () => {
      const { buildBPDashboardFromTradier } = require('./src/bp_tradier_adapter');
      const [balances, positions] = await Promise.all([tradier.getBalances(), tradier.getPositions()]);
      const wtCfg = loadWheelTradingConfig();
      const wheelSymbols = new Set(wtCfg.screener?.tickers || []);
      return buildBPDashboardFromTradier(positions, balances || {}, wheelSymbols);
    });
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// NLV History (Tradier) — mismo patron que loadNlvHistory/saveNlvSnapshot de
// arriba (linea ~59) pero en un archivo separado — nunca se toca el de
// Tasty. Sin seed historico (la cuenta Tradier no tiene un origen fijo
// documentado como el deposito inicial de Tasty).
const NLV_FILE_TRADIER = path.join(DATA_DIR, 'nlv_history_tradier.json');
function loadNlvHistoryTradier() {
  try {
    // Mismo saneo de fines de semana que loadNlvHistory (aca sin seed que
    // preservar: la cuenta Tradier no tiene valores cargados a mano).
    if (fs.existsSync(NLV_FILE_TRADIER)) return dropWeekendSnapshots(JSON.parse(fs.readFileSync(NLV_FILE_TRADIER, 'utf8')));
  } catch(e) { /* ignorar */ }
  return {};
}
// Misma firma que saveNlvSnapshot (ver arriba): overwrite:false para el
// guardado del arranque, que solo debe rellenar huecos, nunca pisar el cierre.
function saveNlvSnapshotTradier(dateStr, nlv, { overwrite = true } = {}) {
  const history = loadNlvHistoryTradier();
  if (!overwrite && history[dateStr] != null) return false;
  history[dateStr] = nlv;
  fs.writeFileSync(NLV_FILE_TRADIER, JSON.stringify(history, null, 2), 'utf8');
  return true;
}
app.get('/api/nlv-history-tradier', (req, res) => {
  try { res.json({ history: loadNlvHistoryTradier() }); }
  catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 4 (+ reconciliacion posterior, 2026-07-24): mismo
// shape que /api/transactions ({metrics, ts}) pero construido desde
// tradier_executions.json + wheel_trading_executions.json, RECONCILIADO
// contra el historial real de Tradier (tradier.getClosedPnl(), fuente de
// verdad del broker) via src/tradier_closed_pnl_adapter.js — cierra el
// hueco real encontrado el 2026-07-24 (91 patas cerradas en la cuenta que
// nunca pasaron por nuestro tracking, ver commit). Cacheado 300s porque
// getClosedPnl es una llamada real a Tradier, no solo lectura de archivos
// locales. startDate/endDate se aceptan por paridad de firma con
// /api/transactions pero no filtran aca — el filtrado por rango de fechas
// ya lo hace el frontend (loadHistory/loadReports) sobre closeDate.
// Extraido para que /api/curve-tradier pueda reusar exactamente los mismos
// datos (mismo cache key 'transactions-tradier') sin duplicar la logica de
// reconciliacion ni pagar 2 veces el fetch real a tradier.getClosedPnl.
// Adjunta ex.livePnl (P&L no realizado) a las ejecuciones abiertas. Extraido
// de GET /api/tradier/executions (2026-08-03) para reusarlo en Historial, que
// ahora tambien muestra posiciones abiertas — antes esta logica vivia inline
// en ese unico endpoint.
async function attachLivePnl(executions) {
  try {
    const abiertas = executions.filter(e => e.status === 'filled' && e.creditReceived != null);
    if (!abiertas.length) return;
    const simbolos = [...new Set(abiertas.flatMap(e => Object.values(e.legs || {}).filter(Boolean)))];
    // EN VIVO (2026-08-16): este es el P&L que el usuario mira en la bitacora para
    // saber como va el trade. Salia del sandbox, con ~15 min de atraso — o sea que
    // el numero de la pantalla era el de hace un cuarto de hora. Se prefiere Tasty
    // y se completa con Tradier lo que falte, para no perder ninguna fila por una
    // pata que Tasty no devuelva.
    const q = {};
    let fuente = 'tradier';
    try {
      const vivo = await cotizarPatasTasty(simbolos, { permitirParcial: true });
      if (vivo) {
        for (const s of Object.keys(vivo.q)) q[s] = vivo.q[s].mark;
        fuente = 'tasty';
      }
    } catch (e) { /* se cae a Tradier abajo */ }
    if (simbolos.some(s => q[s] == null)) {
      const quotes = await tradier.getQuotes(simbolos);
      quotes.forEach(x => { if (q[x.symbol] == null) q[x.symbol] = x.mark; });
      if (fuente === 'tasty') fuente = 'mixta';
    }
    for (const ex of abiertas) { ex.livePnl = calcLivePnl(ex, q); ex.livePnlFuente = fuente; }
  } catch(e) {
    console.error('[TRADIER] Error calculando P&L en vivo:', e.message);
  }
}

function getTransactionsTradierData() {
  // TTL bajado de 300s a 60s (2026-08-03): Historial ahora muestra posiciones
  // ABIERTAS con su P&L en vivo, que se mueve tick a tick — 5 minutos de cache
  // haria que el usuario refrescara y viera el mismo numero viejo.
  return cached('transactions-tradier', 60, async () => {
    const { buildMetricsTradier } = require('./src/metrics_tradier');
    const { reconcileClosedPnl, trackedLegKeys } = require('./src/tradier_closed_pnl_adapter');
    const spxExecutions   = loadTradierExecutions();
    const wheelExecutions = loadWheelTradingExecutions();
    await attachLivePnl(spxExecutions);
    const closedPnl = await tradier.getClosedPnl('2026-01-01');
    const tracked = trackedLegKeys(spxExecutions, wheelExecutions);
    const brokerOnlyStrategies = reconcileClosedPnl(closedPnl, tracked);
    const metrics = buildMetricsTradier(spxExecutions, wheelExecutions, brokerOnlyStrategies);
    return { metrics, ts: new Date().toISOString() };
  });
}

app.get('/api/transactions-tradier', async (req, res) => {
  try {
    const data = await getTransactionsTradierData();
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 5 (Posiciones): agrupa posiciones reales de
// Tradier por (subyacente, vencimiento) igual que groupPositions() ya hace
// para TastyTrade, pero via src/positions_tradier_adapter.js (esquema
// crudo distinto). Sin Greeks (ver limitacion documentada en el adaptador).
app.get('/api/positions-tradier', async (req, res) => {
  try {
    const data = await cached('positions-tradier', 30, async () => {
      const { groupPositionsTradierPorEjecucion } = require('./src/positions_tradier_adapter');
      const positions = await tradier.getPositions();
      // Trades abiertos en la demo de TastyTrade (2026-11-09): no existen en Tradier, asi que se arman sus patas
      // "virtuales" desde el registro (entrada = la marca de la cadena real) y se agrupan APARTE de las posiciones
      // reales del sandbox, para que nunca se mezclen aunque compartan simbolo con otra familia.
      const execsTodas = loadTradierExecutions();
      const execsDemo = execsTodas.filter(e => esDemoTasty(e) && e.status === 'filled' && e.legs?.shortSym && e.legs?.longSym);
      const posDemo = execsDemo.flatMap(e => {
        const n = Math.abs(Number(e.contracts) || 1);
        const pt = (e.paperEntry?.patas || [])[0] || {};
        return [
          { id: `demo-${e.id}-s`, symbol: e.legs.shortSym, quantity: -n, date_acquired: e.filledAt || e.timestamp,
            cost_basis: -(Number(pt.shortBid) || 0) * 100 * n },
          { id: `demo-${e.id}-l`, symbol: e.legs.longSym, quantity: n, date_acquired: e.filledAt || e.timestamp,
            cost_basis: (Number(pt.longAsk) || 0) * 100 * n },
        ];
      });
      const symbols = [...new Set([...positions, ...posDemo].map(p => p.symbol).filter(Boolean))];
      const quotes = symbols.length ? await tradier.getQuotes(symbols) : [];
      const quotesMap = {};
      quotes.forEach(q => { quotesMap[q.symbol] = q; });

      // ── EN VIVO (2026-08-17) ────────────────────────────────────────────
      // Esta pantalla cotizaba SOLO contra Tradier, o sea el sandbox diferido
      // ~15 min: el P&L que el usuario leia para decidir era el mercado de hace
      // un cuarto de hora. El mismo arreglo se le hizo a attachLivePnl el
      // 2026-08-16 ("el numero de la pantalla era el de hace un cuarto de
      // hora") pero este endpoint quedo afuera — misma falla, dos endpoints,
      // solo se corrigio uno. Caso real que lo destapo: el usuario vio una
      // posicion "al 40%" que el motor nunca vio, porque el motor decide con
      // Tasty y la pantalla mostraba Tradier.
      //
      // Se PISA solo el `mark` con el de Tasty y se conservan las griegas de
      // Tradier (delta/theta), que Tasty no devuelve por esta via. Si Tasty no
      // trae una pata, esa queda con el mark de Tradier — mejor una fila mixta
      // que una fila vacia. `fuentePrecio` viaja hasta la UI para que la
      // pantalla pueda decir de donde salio cada numero.
      let fuentePrecio = 'tradier', edadTastySeg = null;
      if (symbols.length) {
        try {
          const vivo = await cotizarPatasTasty(symbols, { permitirParcial: true });
          if (vivo && vivo.q) {
            let pisadas = 0;
            for (const [sym, v] of Object.entries(vivo.q)) {
              if (v?.mark == null) continue;
              quotesMap[sym] = { ...(quotesMap[sym] || {}), mark: v.mark, bid: v.bid, ask: v.ask };
              pisadas++;
            }
            if (pisadas) {
              fuentePrecio = pisadas === symbols.length ? 'tasty' : 'mixta';
              edadTastySeg = vivo.edadSeg ?? null;
            }
          }
        } catch (e) {
          console.warn('[POSICIONES] Tasty no cotizo, se queda el libro de Tradier:', e.message);
        }
      }

      // Entrada de cada pata segun la CADENA REAL (2026-08-20) — ver
      // construirEntradaRealMap y la nota en groupPositionsTradier. Sin esto la
      // pantalla restaba un mark en vivo contra un costo del sandbox diferido, y
      // Posiciones mostraba un P&L distinto del que mostraba Historial para la
      // misma posicion abierta.
      // Una fila por trade registrado (2026-10-01): el sandbox funde en una sola
      // posicion las patas que comparten dos estrategias (MEDIODIA y TENDENCIA
      // en la 7635P) y la fila salia con la entrada de la otra. Ver
      // groupPositionsTradierPorEjecucion.
      const entradaRealMap = construirEntradaRealMap();
      const groups = groupPositionsTradierPorEjecucion(positions, quotesMap, entradaRealMap,
        execsTodas.filter(e => !esDemoTasty(e)))
        .map(g => ({ ...g, ejecutor: 'tradier' }));
      if (posDemo.length) {
        const gruposDemo = groupPositionsTradierPorEjecucion(posDemo, quotesMap, entradaRealMap, execsDemo)
          .map(g => ({ ...g, ejecutor: 'tasty_demo' }));
        groups.push(...gruposDemo);
      }

      // Precio del subyacente por grupo — mismo endpoint generico (Yahoo,
      // broker-agnostico) que ya usa loadPositions() de Tasty.
      const underlyings = [...new Set(groups.map(g => g.underlying))];
      const underlyingPriceMap = {};
      await Promise.all(underlyings.map(async sym => {
        try {
          const r = await fetch(`http://localhost:${process.env.PORT || 3000}/api/market-data/${sym}`);
          const d = await r.json();
          underlyingPriceMap[sym] = d.price || 0;
        } catch(e) { underlyingPriceMap[sym] = 0; }
      }));
      groups.forEach(g => { g.underlyingPrice = underlyingPriceMap[g.underlying] || 0; });

      // fuentePrecio/edadTastySeg: para que la tabla pueda decir de cuando es el
      // numero. Hasta hoy ninguna pantalla lo decia, y esa era justamente la
      // razon por la que un P&L raro no se podia interpretar.
      return { groups, totalContracts: positions.length, fuentePrecio, edadTastySeg, ts: new Date().toISOString() };
    });
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 5 (Dashboard). Reescrito 2026-08-01: la version
// original armaba `curve`/`byWeek`/`byMonth` solo desde nlv_history_tradier.json
// (snapshots diarios de balance) -- ese archivo recien empieza el 24-jul (la
// fecha del primer snapshot guardado), asi que el usuario nunca veia las
// semanas de trading real anteriores (7 al 23 de jul) que SI se ven bien en
// Reportes (construido desde metrics.strategies, con historial completo via
// tradier.getClosedPnl). Ahora `curve`/`byWeek`/`byMonth` se arman igual que
// /api/curve (Tasty): acumulado de P&L REAL por dia de cierre (metrics.stratByDay/
// strategyByWeek/strategyByMonth, misma fuente que ya usa Reportes, ver
// getTransactionsTradierData arriba) sobre TRADIER_STARTING_BALANCE -- no desde
// transacciones brutas (Tradier no expone ese ledger, ver metrics_tradier.js),
// pero el resultado cubre el mismo rango real. Los campos nlvByMonth/nlvByWeek/
// nlvSnapshots (snapshots de NLV real) se mantienen como referencia secundaria
// -- el frontend (tradier.html) ahora prioriza byWeek/byMonth (mas completo)
// sobre nlvByWeek/nlvByMonth (mas sparse), al reves que en Tasty.
app.get('/api/curve-tradier', async (req, res) => {
  try {
    const data = await cached('curve-tradier', 300, async () => {
      const { metrics } = await getTransactionsTradierData();
      const nlvHistory = loadNlvHistoryTradier();
      const currentNlv = await tradier.getBalances().then(b => parseFloat(b?.total_equity || 0)).catch(() => 0);

      const labels  = Object.keys(metrics.stratByDay).sort();
      let running   = TRADIER_STARTING_BALANCE;
      const values  = labels.map(d => {
        running += metrics.stratByDay[d];
        return +running.toFixed(2);
      });

      // ── LA CURVA NO SE ANCLA AL SALDO DE TRADIER (2026-08-20) ──────────────
      //
      // Aca habia un `values[values.length-1] = currentNlv`: la curva se armaba
      // acumulando el P&L de cada dia y despues el ULTIMO punto se pisaba con el
      // balance real de la cuenta de Tradier. Mientras las dos fuentes daban lo
      // mismo era un ajuste inocente. Desde que el P&L se mide contra la cadena
      // real (ver mapSpxExecution) ya no dan lo mismo, y ese pisado convertia la
      // curva en un hibrido: todos los puntos menos uno de la cadena real, y el
      // ultimo del sandbox, con un salto artificial entre los dos.
      //
      // Son dos cantidades distintas y no hay forma de promediarlas:
      //   · la curva = cuanto gano la ESTRATEGIA, medido contra la cadena real;
      //   · currentNlv = cuanta plata hay en la cuenta demo, movida por fills de
      //     un sandbox con 15 min de atraso.
      // La primera responde "¿esto funciona?", que es para lo que existe la
      // bitacora. La segunda se conserva aparte (nlvTradier) para poder cuadrar
      // contra el broker, pero NUNCA se mezcla dentro de un total ni de una serie.
      const nlvPoints = Object.entries(nlvHistory).sort((a,b)=>a[0].localeCompare(b[0])).map(([,v])=>v);

      // Drawdown sobre la MISMA serie que se dibuja. Antes se calculaba sobre los
      // snapshots de NLV de Tradier, asi que el "Max Drawdown" del Dashboard no
      // correspondia a ningun punto de la curva que el usuario estaba viendo.
      let peak = TRADIER_STARTING_BALANCE, maxDD = 0, maxDDPct = 0;
      const ddSource = values;
      ddSource.forEach(v => {
        if (v > peak) peak = v;
        const dd = peak - v;
        if (dd > maxDD) { maxDD = dd; maxDDPct = dd / peak * 100; }
      });

      const nlvByMonth = computeMonthlyNlv(nlvHistory, currentNlv);
      const nlvByWeek  = computeWeeklyNlv(nlvHistory, currentNlv);
      const nlvEntries = Object.entries(nlvHistory).sort((a, b) => a[0].localeCompare(b[0]));
      const yaTieneHoy = nlvEntries.some(([d]) => d === todayStr());
      const agregarHoy = currentNlv > 0 && !yaTieneHoy && esDiaDeMercadoET();

      return {
        curve: { labels, values, initial: TRADIER_STARTING_BALANCE, maxDD: +maxDD.toFixed(2), maxDDPct: +maxDDPct.toFixed(2) },
        byMonth: metrics.strategyByMonth, byWeek: metrics.strategyByWeek,
        nlvByMonth, nlvByWeek,
        nlvSnapshots: agregarHoy ? nlvEntries.concat([[todayStr(), currentNlv]]) : nlvEntries,
        // El saldo del sandbox, expuesto aparte y con nombre propio. La UI lo
        // muestra como referencia para cuadrar contra el broker; no entra en la
        // curva ni en ningun total (ver la nota de arriba).
        nlvTradier: currentNlv > 0 ? +currentNlv.toFixed(2) : null,
        equityCadenaReal: values.length ? values[values.length - 1] : TRADIER_STARTING_BALANCE,
        ts: new Date().toISOString(),
      };
    });
    res.json(data);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Capas de Discord para la hoja Hiro (2026-11-20) ─────────────────────────
// El bot del PC (gexbot-sombra/confluencia.py) lee cada ~4-5 min GexBot Classic/State, Tradytics, HIRO real y Bola 8
// desde el Discord de Iron Balls y empuja aquí lo leído. Se guarda por día en DATA_DIR/capas/AAAA-MM-DD.jsonl.
// Solo datos informativos para dibujar: ninguna estrategia los usa.
const CAPAS_DIR = path.join(DATA_DIR, 'capas');
const capasCache = { fecha: null, registros: [] };
// fecha AAAA-MM-DD válida de verdad (auditoría 20-nov: la regex sola aceptaba 2026-02-30)
const fechaValida = (f) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(f || '')) return false; const d = new Date(f + 'T12:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === f; };
// Lectura de GexBot Classic tal como la manda el lector de la PC → forma guardada en las capas (28-nov: separada del POST
// para poder re-leer un día sin tocar el resto de sus lecturas, ver POST /api/capas/gexbot-classic)
function limpiarGexbotClassic(gb) {
  gb = gb || {};
  const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
  return gb.gamma_flip_gb == null && !Array.isArray(gb.barras) ? null : {
        flip: num(gb.gamma_flip_gb), imanPos: num(gb.iman_pos_gb), imanNeg: num(gb.iman_neg_gb),
        imanPosOi: num(gb.iman_pos_gb_oi), imanNegOi: num(gb.iman_neg_gb_oi),
        // 28-nov: tabla "max change gex" de GexBot: {1: [strike, cambio en Bn], 5: [...], 10, 15, 30}
        cambio: gb.cambio_gamma && typeof gb.cambio_gamma === 'object' ? Object.fromEntries(['1', '5', '10', '15', '30']
          .map((n) => [n, gb.cambio_gamma[n + 'm']]).filter(([, v]) => v && num(v.strike) != null && num(v.valor_bn) != null)
          .map(([n, v]) => [n, [num(v.strike), num(v.valor_bn)]])) : null,
        barras: Array.isArray(gb.barras) ? gb.barras.slice(0, 80).map((x) => [num(x[0]), num(x[1])]).filter((x) => x[0] !== null && x[1] !== null) : [],
        // sombra oscura y puntos azules de "max change" de cada strike (para dibujarlo igual que GexBot)
        sombras: Array.isArray(gb.sombras) ? gb.sombras.slice(0, 80).map((x) => [num(x[0]), num(x[1])]).filter((x) => x[0] !== null && x[1] !== null) : [],
        puntos: Array.isArray(gb.puntos) ? gb.puntos.slice(0, 80).map((x) => [num(x[0]), (Array.isArray(x[1]) ? x[1] : []).slice(0, 10)
          // 28-nov: 3.er elemento = ventana del punto (1/5/10/15/30 min) que deduce el lector por el color de la leyenda
          .map((q) => [num(q[0]), Array.isArray(q[1]) ? q[1].slice(0, 3).map((c) => Math.max(0, Math.min(255, +c || 0))) : [80, 140, 220], [1, 5, 10, 15, 30].includes(q[2]) ? q[2] : null]).filter((q) => q[0] !== null)]).filter((x) => x[0] !== null) : [] };
}
function capasDelDia(fecha) {
  // 26-nov: la caché vale solo para HOY. Antes, pasada la medianoche sin reinicio, el día anterior seguía saliendo de la
  // caché vieja y lo que se agregaba después (rellenos) quedaba en el archivo pero no se veía hasta reiniciar.
  if (capasCache.fecha === fecha && fecha === calendario.fechaET()) return capasCache.registros;
  let regs = [];
  try { regs = fs.readFileSync(path.join(CAPAS_DIR, fecha + '.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { /* sin datos */ }
  if (fecha === calendario.fechaET()) { capasCache.fecha = fecha; capasCache.registros = regs; }
  return regs;
}
// 2026-11-21: las capas exigen la clave aunque la puerta general esté en aviso (antes cualquiera con la dirección podía
// agregar o borrar lecturas). Con la puerta apagada (sin BITACORA_TOKEN) todo sigue como antes.
const capasSinClave = (req, res) => (puerta.estado() !== 'apagada' && !puerta.traeClave(req)
  ? (res.status(401).json({ ok: false, puerta: true, error: 'las capas piden la clave de la Bitácora' }), true) : false);
app.post('/api/capas/discord', (req, res) => {
  if (capasSinClave(req, res)) return;
  try {
    const b = req.body || {};
    const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    // textos de valores conocidos: nada de lo que llega de Discord/OCR entra crudo (auditoría 20-nov)
    const deLista = (x, lista) => (lista.includes(x) ? x : null);
    const SENT = ['bullish', 'bearish', 'neutral'], SENAL = ['BULL PUT', 'BEAR CALL'];
    const gb = b.gexbot_classic || {}, st = b.gexbot_state || {}, b8 = b.bola8 || {}, tr = b.tradytics || {}, hr = b.hiro || {}, lc = b.lecturas || {};
    const reg = {
      // por defecto, hora de Nueva York (el cliente la lee así; antes era UTC)
      at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(b.at || '')) ? String(b.at).slice(0, 25)
        : new Date().toLocaleString('sv-SE', { timeZone: 'America/New_York' }).replace(' ', 'T'),
      spx: num(b.spx), fase5m: num(b.fase5m), fase2m: num(b.fase2m),
      gexbot_classic: limpiarGexbotClassic(gb),
      gexbot_state: st.freno_gamma == null && st.acelerador_gamma == null ? null : { freno: num(st.freno_gamma), acelerador: num(st.acelerador_gamma),
        // histograma de State: [strike, largo cian (long gamma, derecha), largo violeta (short gamma, izquierda, negativo)]
        barras: Array.isArray(st.barras) ? st.barras.slice(0, 80).map((x) => [num(x[0]), num(x[1]) || 0, num(x[2]) || 0]).filter((x) => x[0] !== null) : [],
        puntos: Array.isArray(st.puntos) ? st.puntos.slice(0, 80).map((x) => [num(x[0]), (Array.isArray(x[1]) ? x[1] : []).slice(0, 8)
          .map((q) => [num(q[0]), Array.isArray(q[1]) ? q[1].slice(0, 3).map((c) => Math.max(0, Math.min(255, +c || 0))) : [80, 200, 220]]).filter((q) => q[0] !== null)]).filter((x) => x[0] !== null) : [],
        // columnas del "options profile": [strike, desplazamiento del punto rojo, del verde] en px respecto de su centro
        perfil: Array.isArray(st.perfil) ? st.perfil.slice(0, 80).map((x) => [num(x[0]), num(x[1]), num(x[2])]).filter((x) => x[0] !== null) : [] },
      bola8: b8.sesgo == null && b8.objetivo1 == null ? null : { sesgo: deLista(b8.sesgo, SENT), fuerza: num(b8.fuerza), objetivo1: num(b8.objetivo1), objetivo2: num(b8.objetivo2), calls: num(b8.calls), puts: num(b8.puts),
        precio: num(b8.precio), curva: Array.isArray(b8.curva) ? b8.curva.slice(0, 120).map((x) => [num(x[0]), num(x[1])]).filter((x) => x[0] !== null && x[1] !== null) : [] },
      tradytics: deLista(tr.sentimiento, SENT) ? { sentimiento: tr.sentimiento, exceso: tr.exceso_prima ? { monto: num(tr.exceso_prima.monto), unidad: String(tr.exceso_prima.unidad || '').slice(0, 2), lado: deLista(tr.exceso_prima.lado, ['puts', 'calls']) } : null,
        spyRango: Array.isArray(tr.spy_rango) ? tr.spy_rango.slice(0, 2).map(num) : null, spy: num(tr.spy), vol: tr.vol ? String(tr.vol).replace(/[<>&"']/g, '').slice(0, 40) : null,
        volDetalle: tr.vol_detalle ? { implicita: num(tr.vol_detalle.implicita), realizada: num(tr.vol_detalle.realizada), relacion: String(tr.vol_detalle.relacion || '').slice(0, 20) } : null } : null,
      // Quant Data (escenario "option flow"): resumen y órdenes [hora, strike, tipo, cantidad, precio, lado, prima, sentimiento]
      option_flow: (b.option_flow && (b.option_flow.filas || []).length) ? {
        resumen: { sentimiento: deLista(b.option_flow.resumen?.sentimiento, SENT), pcRatio: num(b.option_flow.resumen?.put_call_ratio),
          primaPuts: num(b.option_flow.resumen?.prima_puts), primaCalls: num(b.option_flow.resumen?.prima_calls) },
        filas: b.option_flow.filas.slice(0, 40).map((f) => ({ hora: String(f.hora || '').slice(0, 12), strike: num(f.strike), tipo: f.tipo === 'call' ? 'call' : f.tipo === 'put' ? 'put' : null,
          cantidad: num(f.cantidad), precio: num(f.precio), lado: deLista(f.lado, ['A', 'B', 'AA', 'BB']), prima: num(f.prima),
          sentimiento: f.sentimiento === 'bullish' || f.sentimiento === 'bearish' ? f.sentimiento : null })).filter((f) => f.hora && f.strike) } : null,
      hiro: num(hr.hiro_bn) !== null || num(hr.puts_bn) !== null ? { bn: num(hr.hiro_bn), calls: num(hr.calls_bn ?? hr.hiro_bn), puts: num(hr.puts_bn),
        // curva completa del día leída de la imagen: [hh:mm, calls, puts] (miles de millones)
        curva: Array.isArray(hr.curva) ? hr.curva.slice(0, 420).filter((x) => Array.isArray(x) && /^\d{2}:\d{2}$/.test(String(x[0]))).map((x) => [String(x[0]), num(x[1]), num(x[2])]) : [] } : null,
      confluencia: lc.A_tendencia || lc.B_fade ? { A: deLista(lc.A_tendencia?.senal, SENAL), B: deLista(lc.B_fade?.senal, SENAL), motivoA: String(lc.A_tendencia?.motivo || '').replace(/[<>&"']/g, '').slice(0, 160),
        motivoB: String(lc.B_fade?.motivo || '').replace(/[<>&"']/g, '').slice(0, 160), neto: num(lc.neto_herramientas) } : null,
    };
    const fecha = fechaValida(reg.at.slice(0, 10)) ? reg.at.slice(0, 10) : calendario.fechaET();
    const linea = JSON.stringify(reg);
    if (linea.length > 400000) return res.status(413).json({ ok: false, error: 'registro demasiado grande' });
    const lista = capasDelDia(fecha);   // se carga ANTES de escribir: así el registro nuevo no queda dos veces
    // 2-dic: el tope era 800 y ese día se llenó a las 15:30 (una lectura cada ~30 s + rellenos): desde ahí el servidor
    // rechazaba TODAS las capas con 429 y la Bola 8 se quedaba pegada. 800 lecturas pesan ~2,2 MB: 3000 sobra y no pesa.
    if (lista.length >= 3000) return res.status(429).json({ ok: false, error: 'tope de registros del día' });
    fs.mkdirSync(CAPAS_DIR, { recursive: true });
    fs.appendFileSync(path.join(CAPAS_DIR, fecha + '.jsonl'), linea + '\n');
    if (fecha === calendario.fechaET()) lista.push(reg);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Vaciar las lecturas de un día (para recargarlas con el lector corregido: gexbot-sombra/recargar_capas.py)
// 28-nov: re-lectura de GexBot Classic de un día con el lector corregido. Reemplaza SOLO el campo gexbot_classic de las
// lecturas cuyo `at` coincide (las demás capas del día quedan como estaban). Copia de respaldo <día>.jsonl.bak antes.
app.post('/api/capas/gexbot-classic', (req, res) => {
  if (capasSinClave(req, res)) return;
  try {
    const { fecha, lecturas } = req.body || {};
    if (!fechaValida(fecha) || !Array.isArray(lecturas)) return res.status(400).json({ ok: false, error: 'fecha y lecturas [{at, gexbot_classic}] requeridos' });
    const f = path.join(CAPAS_DIR, fecha + '.jsonl');
    if (!fs.existsSync(f)) return res.status(404).json({ ok: false, error: 'sin capas ese día' });
    const nuevas = new Map(lecturas.filter((x) => x && typeof x.at === 'string').map((x) => [x.at.slice(0, 19), x.gexbot_classic]));
    const regs = capasDelDia(fecha).map((r) => ({ ...r }));
    let n = 0;
    for (const r of regs) { const k = String(r.at || '').slice(0, 19); if (nuevas.has(k)) { r.gexbot_classic = limpiarGexbotClassic(nuevas.get(k)); n++; } }
    if (!fs.existsSync(f + '.bak')) fs.copyFileSync(f, f + '.bak');
    fs.writeFileSync(f, regs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (capasCache.fecha === fecha) capasCache.registros = regs;
    res.json({ ok: true, reemplazadas: n, total: regs.length });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/capas/limpiar', (req, res) => {
  if (capasSinClave(req, res)) return;
  try {
    const fecha = fechaValida(req.body?.fecha) ? req.body.fecha : calendario.fechaET();
    fs.mkdirSync(CAPAS_DIR, { recursive: true });
    fs.writeFileSync(path.join(CAPAS_DIR, fecha + '.jsonl'), '');
    if (capasCache.fecha === fecha) capasCache.registros = [];
    res.json({ ok: true, fecha });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// ── TTD de fases (2026-11-24, pedido de Guillermo) ─────────────────────────
// Como el "Traders Trend Dashboard" de TradingView, pero con el criterio de fases de la mentoría (EMA 10 / EMA 20):
//   fase 2 = EMA10 > EMA20 y cierre arriba de ambas · fase 4 = EMA10 < EMA20 y cierre debajo de ambas
//   fase 1 = EMAs bajistas pero el cierre ya está arriba de alguna (base) · fase 3 = EMAs alcistas pero el cierre
//   ya perdió alguna (techo). Temporalidades 2m 5m 15m 30m 1h 2h 4h D W del ^GSPC (Yahoo).
// En vivo usa la vela en curso (como el TTD de TV); con ?hasta=<epoch s> (reproducción) solo velas CERRADAS antes de
// esa hora, para no mirar el futuro. Solo informativo: ninguna estrategia lo usa.
const TTD_TF = [
  ['2m', '2m', '1mo', 120], ['5m', '5m', '1mo', 300], ['15m', '15m', '1mo', 900], ['30m', '30m', '1mo', 1800],
  ['1h', '60m', '3mo', 3600], ['2h', '60m', '3mo', 7200], ['4h', '60m', '6mo', 14400], ['D', '1d', '2y', 86400], ['W', '1wk', '10y', 604800],
];
const ttdCache = new Map();   // "intervalo|rango" -> { t, velas: [{ t, c }] }
async function ttdVelas(intervalo, rango) {
  const k = intervalo + '|' + rango, c = ttdCache.get(k);
  if (c && Date.now() - c.t < 60000) return c.velas;
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=${intervalo}&range=${rango}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j = await r.json(), res = j?.chart?.result?.[0];
  const ts = res?.timestamp || [], cl = res?.indicators?.quote?.[0]?.close || [];
  const velas = ts.map((t, i) => ({ t, c: cl[i] })).filter((v) => v.c != null && isFinite(v.c));
  if (velas.length) ttdCache.set(k, { t: Date.now(), velas });
  return velas.length ? velas : (c ? c.velas : []);
}
// 2h y 4h: se arman con las velas de 1h, agrupadas desde la apertura de cada día (9:30, como TradingView en el SPX)
function ttdAgrupar(velas1h, horas) {
  const out = [];
  let dia = null, n = 0;
  for (const v of velas1h) {
    const d = new Date(v.t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    if (d !== dia) { dia = d; n = 0; }
    if (n % horas === 0) out.push({ t: v.t, c: v.c }); else out[out.length - 1].c = v.c;
    n++;
  }
  return out;
}
function ttdFase(closes) {
  if (closes.length < 21) return null;
  const e10 = calcEMA(closes, 10), e20 = calcEMA(closes, 20), c = closes[closes.length - 1];
  if (e10 == null || e20 == null) return null;
  const arriba = c > e10 && c > e20, abajo = c < e10 && c < e20;
  const fase = e10 > e20 ? (arriba ? 2 : 3) : e10 < e20 ? (abajo ? 4 : 1) : 1;
  // 3-dic (Guillermo: "EMA 10 sobre la 20 y el precio por arriba de ambos" · "blanco no aplica... solo rojo o verde"): el color
  // es la ÚLTIMA fase confirmada — verde desde que se cumple la fase 2, rojo desde la fase 4; en las transiciones (1 y 3) no cambia.
  // Sin ninguna confirmada en la serie, decide el cruce. Mismas EMAs que calcEMA (semilla = media simple del período).
  let m10 = closes.slice(0, 10).reduce((a, b) => a + b, 0) / 10, m20 = null, lado = null;
  for (let i = 10; i < closes.length; i++) {
    const x = closes[i]; m10 = x * (2 / 11) + m10 * (9 / 11);
    if (i === 19) m20 = closes.slice(0, 20).reduce((a, b) => a + b, 0) / 20; else if (i > 19) m20 = x * (2 / 21) + m20 * (19 / 21);
    if (m20 == null) continue;
    if (m10 > m20 && x > m10 && x > m20) lado = 'V'; else if (m10 < m20 && x < m10 && x < m20) lado = 'R';
  }
  return { fase, lado: lado || (e10 > e20 ? 'V' : 'R'), close: +c.toFixed(2), ema10: +e10.toFixed(2), ema20: +e20.toFixed(2) };
}
// 1-dic (Guillermo: "la Confluencia TTD, revisa para que funcione con SPX y también con MES"): ?mercado=MES calcula las mismas fases
// con las velas del MES (dxLink): 2m a 4h del contrato vigente, diario y semanal del continuo (el SPX sale de Yahoo, como antes)
const TTD_MES = [['2m', '2m', 3, 120], ['5m', '5m', 5, 300], ['15m', '15m', 10, 900], ['30m', '30m', 20, 1800], ['1h', 'h', 40, 3600], ['2h', '2h', 70, 7200], ['4h', '4h', 140, 14400], ['D', 'd', 400, 86400], ['W', 'w', 365 * 5, 604800]];
app.get('/api/ttd-fases', async (req, res) => {
  try {
    const hasta = Number(req.query.hasta) > 0 ? Number(req.query.hasta) : null;
    if (String(req.query.mercado || '').toUpperCase() === 'MES') {
      // 2m a 4h: se arman con las velas de 1 min del MES ya guardadas (instantáneo), alineadas a las 6 pm como la sesión de MFFU.
      // Diario y semanal: del continuo por dxLink (en paralelo, caché de 15 min). Antes se pedían las 9 una tras otra y tardaba.
      const contrato = contratoMes(calendario.fechaET()).simbolo;
      const desdeT = Date.now() - 9 * 86400000;   // 4h necesita ~21 velas: con 9 días sobra
      const uno = [...mes.mapa(contrato).values()].filter((v) => v[0] >= desdeT).sort((a, b) => a[0] - b[0]);
      const sesDe = (t) => { let x = mes.ses.get(t); if (x === undefined) { x = sesionMesDe(t); mes.ses.set(t, x); } return x; };   // caché del colector: el cálculo de fecha es lo caro
      const agrupar = (min) => { const out = []; for (const [t, , , , c] of uno) { const s0 = sesDe(t); if (!s0) continue; const k = Math.floor(s0.ms / min) * min, clave = s0.dia + '|' + k, u = out[out.length - 1]; if (u && u.clave === clave) { u.c = c; } else out.push({ clave, t: Math.round((t - (s0.ms - k) * 60000) / 1000), c }); } return out; };
      const largas = await Promise.all(['d', 'w'].map((p) => mes.velasPeriodo('/MES:XCME', p, p === 'd' ? 400 : 365 * 5, 900000).then((r) => r.velas.map(([t, , , , c]) => ({ t: Math.round(t / 1000), c }))).catch(() => [])));
      const filas = [];
      for (const [tf, , , seg] of TTD_MES) {
        let velas = tf === 'D' ? largas[0] : tf === 'W' ? largas[1] : agrupar({ '2m': 2, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240 }[tf]);
        if (hasta) velas = velas.filter((v) => v.t + seg <= hasta);
        const f = ttdFase(velas.map((v) => v.c));
        filas.push({ tf, ...(f || { fase: null }), vela: velas.length ? velas[velas.length - 1].t : null });
      }
      return res.json({ ok: true, mercado: 'MES', criterio: 'EMA10/EMA20 + cierre sobre/bajo ambas (velas del MES)', hasta, filas });
    }
    const filas = [];
    for (const [tf, intervalo, rango, seg] of TTD_TF) {
      let velas = await ttdVelas(intervalo, rango);
      if (tf === '2h') velas = ttdAgrupar(velas, 2);
      if (tf === '4h') velas = ttdAgrupar(velas, 4);
      // reproducción: solo velas que ya cerraron a esa hora (las diarias/semanales cierran a las 16:00 de su último día)
      // (Yahoo sella la diaria y la semanal a las 9:30 ET de su primer día: cierran 6,5 h después, o 4 días + 6,5 h)
      const dura = tf === 'D' ? 23400 : tf === 'W' ? 4 * 86400 + 23400 : seg;
      if (hasta) velas = velas.filter((v) => v.t + dura <= hasta);
      const f = ttdFase(velas.map((v) => v.c));
      filas.push({ tf, ...(f || { fase: null }), vela: velas.length ? velas[velas.length - 1].t : null });
    }
    res.json({ ok: true, criterio: 'EMA10/EMA20 + cierre sobre/bajo ambas', hasta, filas });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── Capturas originales de Discord en el servidor (2026-11-28) ─────────────────────────────────────────────────────
// Guillermo: "quiero ver la captura de discord de dias pasados... sube completo el del dia miercoles para analizarlo".
// Las PNG originales viven en la PC (gexbot-sombra/capturas, ~1 GB/día) y después en MEGA; al servidor se suben SOLO
// los días que se piden, comprimidas a JPEG por gexbot-sombra/subir_capturas.py, para verlas en la hoja Discord data
// junto a la reproducción. DATA_DIR/capturas_discord/<día>/<HHMMSS>_<plataforma>.jpg
const CAPTURAS_DIR = path.join(DATA_DIR, 'capturas_discord');
const archivoCapturaOk = (n) => /^\d{6}_[A-Za-z0-9_.-]{1,80}\.jpg$/.test(String(n || '')) && !String(n).includes('..');
app.post('/api/capturas/subir', (req, res) => {
  try {
    const { fecha, archivo, datos } = req.body || {};
    if (!fechaValida(fecha) || !archivoCapturaOk(archivo) || typeof datos !== 'string') return res.status(400).json({ ok: false, error: 'fecha, archivo (HHMMSS_nombre.jpg) y datos (base64) requeridos' });
    const buf = Buffer.from(datos, 'base64');
    if (buf.length < 100 || buf.length > 4 * 1024 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8) return res.status(400).json({ ok: false, error: 'no es un JPEG válido de hasta 4 MB' });
    const dir = path.join(CAPTURAS_DIR, fecha);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, archivo), buf);
    res.json({ ok: true, bytes: buf.length });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// borra UNA captura subida (para corregir un nombre mal puesto); pasa por la puerta de escritura
app.post('/api/capturas/borrar', (req, res) => {
  const { fecha, archivo } = req.body || {};
  if (!fechaValida(fecha) || !archivoCapturaOk(archivo)) return res.status(400).json({ ok: false, error: 'fecha y archivo requeridos' });
  const f = path.join(CAPTURAS_DIR, fecha, archivo);
  if (!fs.existsSync(f)) return res.json({ ok: true, borrado: false });
  fs.unlinkSync(f); res.json({ ok: true, borrado: true });
});
app.get('/api/capturas', (req, res) => {
  try {
    const dias = fs.existsSync(CAPTURAS_DIR) ? fs.readdirSync(CAPTURAS_DIR).filter(fechaValida).sort() : [];
    const fecha = fechaValida(req.query.fecha) ? req.query.fecha : null;
    const dir = fecha ? path.join(CAPTURAS_DIR, fecha) : null;
    const lista = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter(archivoCapturaOk).sort().map((archivo) => ({
      archivo, hora: `${archivo.slice(0, 2)}:${archivo.slice(2, 4)}:${archivo.slice(4, 6)}`,
      plataforma: (/^bola8_.*_paneles$/.test(archivo.slice(7, -4)) ? 'bola8_paneles' : /^bola8_.*_sonar$/.test(archivo.slice(7, -4)) ? 'bola8_sonar'
        : archivo.slice(7, -4)) })).filter((c) => !c.plataforma.includes('SIN_VIDEO')) : [];
    res.json({ ok: true, dias, fecha, capturas: lista });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/capturas/:fecha/:archivo', (req, res) => {
  const { fecha, archivo } = req.params;
  if (!fechaValida(fecha) || !archivoCapturaOk(archivo)) return res.status(400).end();
  const f = path.join(CAPTURAS_DIR, fecha, archivo);
  if (!fs.existsSync(f)) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(f);
});

// 28-nov: carga la gamma propia de un día PASADO calculada en la PC (gexbot-sombra/historial_<día>.jsonl, cada ~3 min),
// para días anteriores a que el servidor la calculara. No pisa un día que ya tenga lecturas del servidor salvo ?forzar=1.
app.post('/api/gamma-propia/importar', (req, res) => {
  try {
    const { fecha, lecturas } = req.body || {};
    if (!fechaValida(fecha) || !Array.isArray(lecturas) || !lecturas.length || fecha >= calendario.fechaET()) return res.status(400).json({ ok: false, error: 'fecha pasada y lecturas requeridas' });
    const f = gammaPropia.archivo(fecha);
    if (fs.existsSync(f) && req.query.forzar !== '1') return res.status(409).json({ ok: false, error: 'ese día ya tiene gamma propia (usar ?forzar=1)' });
    const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    const limpias = lecturas.filter((x) => x && num(x.t) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(x.at || ''))).map((x) => ({
      t: x.t, at: x.at, spot: num(x.spot), expiry: String(x.expiry || '').slice(0, 10), net: num(x.net), netOi: num(x.netOi),
      regimen: x.regimen === 'NEGATIVO' ? 'NEGATIVO' : 'POSITIVO', flip: num(x.flip), pos: num(x.pos), neg: num(x.neg),
      dom: (Array.isArray(x.dom) ? x.dom : []).map(num).filter((v) => v != null).slice(0, 2), convSpot: num(x.convSpot),
      mc: x.mc && typeof x.mc === 'object' ? Object.fromEntries(Object.entries(x.mc).filter(([n]) => ['1', '5', '15'].includes(n)).map(([n, v]) => [n, [num(v[0]), num(v[1])]])) : {},
      perfil: (Array.isArray(x.perfil) ? x.perfil : []).slice(0, 200).map((r) => [num(r[0]), num(r[1]) || 0, num(r[2]) || 0]).filter((r) => r[0] != null),
      conv: (Array.isArray(x.conv) ? x.conv : []).slice(0, 200).map((r) => [num(r[0]), num(r[1])]).filter((r) => r[0] != null && r[1] != null),
      importado: 'pc' })).sort((a, b) => a.t - b.t);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, limpias.map((x) => JSON.stringify(x)).join('\n') + '\n');
    res.json({ ok: true, lecturas: limpias.length });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Gamma propia del día (src/gamma_propia.js): una lectura por minuto. ?desde=<t en ms> devuelve solo las nuevas.
app.get('/api/gamma-propia', (req, res) => {
  try {
    const fecha = fechaValida(req.query.fecha) ? req.query.fecha : calendario.fechaHojaHiro();
    const todas = gammaPropia.serie(fecha), desde = +req.query.desde || 0;
    res.json({ ok: true, fecha, total: todas.length, error: fecha === gammaPropia.fecha ? gammaPropia.ultimoError : null,
      lecturas: desde ? todas.filter((x) => x.t > desde) : todas });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/capas', (req, res) => {
  const fecha = fechaValida(req.query.fecha) ? req.query.fecha : calendario.fechaHojaHiro();   // misma fecha por defecto que /api/hiro
  const todos = capasDelDia(fecha), desde = String(req.query.desde || '');
  res.json({ ok: true, fecha, total: todos.length, registros: desde ? todos.filter((r) => String(r.at) > desde) : todos });
});

// HIRO propio: serie acumulada del día (calls/puts/total en USD de cobertura) + estado del colector
// Velas de 1 min de los días anteriores (para que las EMA de la hoja Hiro arranquen calientes, como TradingView)
app.get('/api/hiro/previas', async (req, res) => {
  try {
    const fecha = fechaValida(req.query.fecha) ? req.query.fecha : calendario.fechaET();
    const reciente = fecha <= calendario.fechaET() && fecha >= new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const v = reciente && !MODO_PRUEBAS && process.env.HIRO_APAGADO !== '1' ? await hiro.velasPrevias(fecha) : [];
    res.json({ ok: !!v, fecha, velas: v || [] });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// Prueba de fondeo DEMO: estado de las cuentas (en vivo) y simulación de un rango cerrado (por defecto noviembre 2026)
app.get('/api/fondeo-demo', (req, res) => {
  try { res.json({ ok: true, ...fondeoDemo.info() }); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/fondeo-demo/simulacion', (req, res) => {
  try {
    const desde = fechaValida(req.query.desde) ? req.query.desde : '2026-11-02', hasta = fechaValida(req.query.hasta) ? req.query.hasta : '2026-11-27';
    if (MODO_PRUEBAS) return res.json({ ok: true, desde, hasta, faltan: [], cuentas: [] });
    const r = fondeoDemo.simulacionLista(desde, hasta);
    res.json(r ? { ok: true, ...r } : { ok: true, calculando: true, desde, hasta });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// 1-dic: gráfico del MES (public/mes.html). Sesión completa de MFFU (6 pm de la víspera → 5 pm) con las velas de 1 min del contrato
// vigente; de 9:30 a 4 pm las señales de Discord data (calculadas sobre el SPX, la misma función) con el precio del MES de ese minuto;
// fuera de ese horario, señales de precio y EMAs calculadas sobre el propio MES (ventana 6:30 pm – 9:30 am). Solo lectura.
// Señales 15m / 5m de una sesión del MES (noche sobre el MES, día sobre el SPX con el precio del MES). La usan /api/mes y los
// avisos de ntfy para aprobar entradas de la cuenta C (6-dic).
async function senalesSesionMes(fechaPedida) {
    const { senalAlejandro } = require('./public/senal_alejandro.js');
    const { esMaduraTT } = require('./public/senal_alejandro.js');
    const ses = fondeoDemo.sesionAhora();
    const fecha = fechaPedida || ses.dia;
    const contrato = contratoMes(fecha);
    const velas = mes.sesion(fecha), previas = mes.previas(fecha, 5);   // 5 días previos: calientan las EMA y se ven en el gráfico
    const enCurso = fecha === ses.dia;
    const precioEn = (ms) => { let u = null; for (const v of velas) { if (v.ms >= ms) break; u = v; } return u ? u.c : null; };
    // noche: reloj de sesión (hora = minutos desde las 6 pm) para que la noche y el día queden en una sola sesión continua
    const reloj = (v) => ({ dia: v.dia, hora: String(Math.floor(v.ms / 60)).padStart(2, '0') + ':' + String(v.ms % 60).padStart(2, '0'), o: v.o, h: v.h, l: v.l, c: v.c });
    const velN = [...previas, ...velas].map(reloj), ultMs = velas.length ? velas[velas.length - 1].ms : -1;
    const noche = [];
    for (const TT of [15, 5]) {
      const lista = senalAlejandro(velN, { dia: fecha, TT, ini: 0, fin: 1380, desde: 30, hasta: 930, cerrada: enCurso ? (x) => x.fin <= ultMs : null });   // 1-dic: también las maduras (en gris)
      for (const x of lista) { const real = realDeMs(x.fin), madura = esMaduraTT(x, TT); noche.push({ tt: TT, lado: x.lado, fin: real, ms: x.fin, madura, atr: x.det && +x.det.a15.toFixed(2), pasaA: !madura && pasaFiltroNoche('A', x), pasaB: !madura && pasaFiltroNoche('B', x), hm: String(Math.floor(realDeMs(x.fin - 2) / 60)).padStart(2, '0') + ':' + String(realDeMs(x.fin - 2) % 60).padStart(2, '0'), c: x.c, pts: x.pts, reentrada: x.reentrada, orden: x.orden, noche: true }); }
    }
    // día (9:30–4 pm): las señales de Discord data sobre el SPX, con el precio del MES de ese minuto
    const dia = [];
    const spx = fecha === calendario.fechaET() ? hiro.serie(fecha).velas : (fecha < calendario.fechaET() ? await fondeoDemo.velasDe(fecha) : []);
    if (spx.length) {
      const prevSpx = await hiro.velasPrevias(fecha) || [];
      const ultSpx = spx.length ? +String(spx[spx.length - 1].hora).slice(0, 2) * 60 + +String(spx[spx.length - 1].hora).slice(3, 5) : -1;
      const vel = [...prevSpx, ...spx.map((v) => ({ ...v, dia: fecha, hora: String(v.hora).slice(0, 5) }))];
      for (const TT of [15, 5]) for (const x of senalAlejandro(vel, { dia: fecha, TT, cerrada: fecha === calendario.fechaET() ? (y) => y.fin <= ultSpx : null }).filter((y) => !esMaduraTT(y, TT))) {   // 2-dic: antes visible(), que ya no existe (500 desde las 9:30)
        const ms = x.fin + 360;
        dia.push({ tt: TT, lado: x.lado, fin: x.fin, ms, hm: x.hm, c: precioEn(ms) ?? null, cSpx: x.c, pts: x.pts, reentrada: x.reentrada, orden: x.orden, noche: false });
      }
    }
    return { ses, fecha, contrato, velas, previas, senales: [...noche, ...dia].sort((a, b) => a.ms - b.ms) };
}
app.get('/api/mes', async (req, res) => {
  try {
    const { ses, fecha, contrato, velas, previas, senales } = await senalesSesionMes(fechaValida(req.query.fecha) ? req.query.fecha : null);
    const bf = fondeoDemo.baseConFuente();
    res.json({ ok: true, fecha, sesionEnCurso: ses, contrato, estado: mes.estado(), base: bf.base, baseFuente: bf.fuente,
      velas: velas.map((v) => [v.t, v.o, v.h, v.l, v.c, v.ms, v.vol || 0]), previas: previas.map((v) => [v.t, v.o, v.h, v.l, v.c, v.ms, v.vol || 0]), senales });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// 6-dic (Guillermo: "arriba en Discord data aparece el resultado de SPX, pon también el de MES"): último precio del MES y cierre
// de la sesión anterior, liviano (la cabecera de Discord data lo pide cada 15 s también en la vista SPX; /api/mes pesa ~370 KB).
app.get('/api/mes/ultimo', (req, res) => {
  try {
    const ses = fondeoDemo.sesionAhora(), velas = mes.sesion(ses.dia), previas = mes.previas(ses.dia, 1);
    const u = velas[velas.length - 1] || previas[previas.length - 1] || null, p = velas.length ? previas[previas.length - 1] : null;
    res.json({ ok: true, contrato: (contratoMes(ses.dia) || {}).simbolo || null, dia: ses.dia, precio: u ? u.c : null, t: u ? u.t : null, cierrePrevio: p ? p.c : null });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// 1-dic: temporalidades largas del gráfico MES 24h (30m, 1h, 4h del contrato vigente; 1D, 1W, 1M del continuo). Solo lectura.
app.get('/api/mes/historia', async (req, res) => {
  if (!['30m', '1h', '4h', '1D', '1W', '1M'].includes(String(req.query.tf))) return res.status(400).json({ ok: false, error: 'tf: 30m, 1h, 4h, 1D, 1W o 1M' });
  try { const r = await mes.historia(String(req.query.tf || '')); res.json({ ok: true, tf: req.query.tf, ...r }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// 1-dic: velas del MES que manda el respaldo del PC (scripts/mes_respaldo.js) cuando dxLink rechaza la conexión desde Railway
// ("502"). Firma HMAC-SHA256 con TT_CLIENT_SECRET sobre "ts|simbolo|n|último t"; vence a los 5 minutos.
app.post('/api/mes/velas', (req, res) => {
  try {
    const { ts, simbolo, velas } = req.body || {};
    const secreto = process.env.TT_CLIENT_SECRET || '';
    if (!secreto) return res.status(503).json({ ok: false, error: 'el servidor no tiene TT_CLIENT_SECRET' });
    if (!Number.isFinite(+ts) || Math.abs(Date.now() - ts) > 300000) return res.status(401).json({ ok: false, error: 'firma vencida' });
    const n = Array.isArray(velas) ? velas.length : 0, ult = n ? velas[n - 1][0] : 0;
    const esperada = require('crypto').createHmac('sha256', secreto).update(`${ts}|${simbolo}|${n}|${ult}`).digest('hex');
    const dada = String(req.headers['x-mes-firma'] || '');
    if (dada.length !== esperada.length || !require('crypto').timingSafeEqual(Buffer.from(dada), Buffer.from(esperada))) return res.status(401).json({ ok: false, error: 'firma inválida' });
    res.json(mes.ingerir(String(simbolo), velas));
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// ── 6-dic (Guillermo: "cuando tengamos opción de entradas en futuros en 5 min o en 15 min necesito que me llegue esa señal a mi
// celular en NTFY para que me dé la opción de aprobar la entrada o no"): cada señal NUEVA de 15m o 5m llega por ntfy con dos
// botones, Aprobar (6 MES en la cuenta C, a precio del momento del clic, lo mismo que el panel) y Rechazar, más "Ver gráfico".
// Qué se avisa: de día (9:30–3:55) todas las de 15m y 5m; de noche solo las que pasan el filtro de A (15m) o B (5m): las grises
// de noche son ~20 por sesión. No las maduras. Solo si la señal tiene ≤ 3 min (un reinicio no reenvía las viejas) y fuera de las
// ventanas en que C no puede abrir (5 min antes de cada apertura, 15 min después de Asia y Londres). El registro de lo ya avisado
// vive en DATA_DIR/fondeo_avisos_ntfy.json. Solo en producción (Railway): en local no avisa. Apagar con FONDEO_NTFY_APAGADO=1.
// URL_PUBLICA ya está declarada más arriba
const AVISOS_NTFY_FILE = path.join(DATA_DIR, 'fondeo_avisos_ntfy.json');
let avisosNtfy = (() => { try { return JSON.parse(fs.readFileSync(AVISOS_NTFY_FILE, 'utf8')); } catch { return {}; } })();
const ntfyFondeo = (cuerpo) => fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: 'bitacora_gcarvaja51', ...cuerpo }) }).catch(() => {});
async function avisarSenalesFondeo() {
  if (MODO_PRUEBAS || !IS_PRODUCTION || process.env.FONDEO_NTFY_APAGADO === '1') return;
  try {
    const { ventanasApertura, esperasApertura, CONFIG: CF } = require('./src/fondeo_demo');
    const { ses, fecha, senales } = await senalesSesionMes(null);
    if (!ses || fecha !== ses.dia) return;
    const bloqueada = (ms) => [...ventanasApertura(fecha), ...esperasApertura(fecha)].some(([a, b]) => ms >= a && ms < b);
    const hechos = new Set(avisosNtfy[fecha] || []);
    let nuevos = false;
    for (const x of senales) {
      const clave = `${x.tt}|${x.lado}|${x.fin}`;
      if (hechos.has(clave)) continue;
      const edad = ses.ms - x.ms;
      if (edad < 0 || edad > 3) continue;
      hechos.add(clave); nuevos = true;
      if (x.madura) continue;
      if (x.noche && !((x.tt === 15 && x.pasaA) || (x.tt === 5 && x.pasaB))) continue;
      if (!x.noche && x.fin >= 955) continue;
      if (bloqueada(x.ms) || !Number.isFinite(x.c)) continue;
      const compra = x.lado === 'C', ctr = CF.cuentaC.contratos, hm12 = (() => { const h = +x.hm.slice(0, 2), m = x.hm.slice(3, 5); return `${((h + 11) % 12) + 1}:${m} ${h < 12 ? 'am' : 'pm'}`; })();
      const cuerpo = (decision) => JSON.stringify({ fecha, tt: x.tt, lado: x.lado, fin: x.fin, precio: x.c, decision, contratos: ctr, nota: 'desde ntfy' });
      const accion = (label, decision) => ({ action: 'http', label, url: URL_PUBLICA + '/api/fondeo-demo/decision', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cuerpo(decision), clear: true });
      await ntfyFondeo({
        title: `${compra ? '▲ COMPRA' : '▼ VENTA'} MES · señal ${x.tt}m${x.reentrada ? ' +' + (x.orden - 1) : ''}${x.noche ? ' (noche)' : ''}`,
        message: `Precio MES ${x.c.toFixed(2)} · vela de las ${hm12} (NY)${x.pts != null ? ` · score ${x.pts}` : ''}.\nAprobar = ${ctr} MES en la cuenta C al precio del momento del clic (stop 20, mitad +${CF.cuentaC.mitadPts}, TP +${CF.cuentaC.metaPts}). Vence a los 10 min de la señal.`,
        priority: 4, tags: [compra ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
        actions: [accion(`✅ Aprobar ${ctr} MES`, 'aprobar'), accion('❌ Rechazar', 'rechazar'), { action: 'view', label: 'Ver gráfico', url: URL_PUBLICA + '/mes.html' }],
      });
    }
    if (nuevos) {
      avisosNtfy[fecha] = [...hechos];
      for (const f of Object.keys(avisosNtfy).sort().slice(0, -5)) delete avisosNtfy[f];   // guarda los últimos 5 días
      fs.writeFile(AVISOS_NTFY_FILE, JSON.stringify(avisosNtfy), () => {});
    }
  } catch (e) { console.error('[fondeo-ntfy]', e.message); }
}
if (!MODO_PRUEBAS) setInterval(avisarSenalesFondeo, 30000);
// 30-nov: aprobar / rechazar una señal desde el panel de la hoja Discord data (cuenta C "Validada por Guillermo")
// 3-dic: la respuesta espera el recálculo de la cuenta (un cierre, una aprobación o un ajuste ya se ven al volver)
app.post('/api/fondeo-demo/decision', async (req, res) => {
  try { const b = req.body || {}; const r = fondeoDemo.decidir({ fecha: String(b.fecha || ''), tt: b.tt, lado: String(b.lado || ''), fin: b.fin, decision: String(b.decision || ''), nota: b.nota, precioSenal: b.precio, contratos: b.contratos, stop: b.stop, meta: b.meta, mitad: b.mitad }); if (r && r.ok) await Promise.race([fondeoDemo.tick(), new Promise((ok) => setTimeout(ok, 8000))]);
    // 6-dic: la respuesta a un botón de ntfy vuelve como otro aviso (el celular no muestra la respuesta del servidor)
    if (b.nota === 'desde ntfy') ntfyFondeo({ title: r && r.ok ? (b.decision === 'aprobar' ? `✅ Aprobada: ${b.lado === 'C' ? 'compra' : 'venta'} ${b.contratos} MES (cuenta C)` : '❌ Rechazada') : '⚠️ No se pudo', message: r && r.ok ? (b.decision === 'aprobar' ? 'Entra al precio de este minuto. Stop, mitad y TP se ven en /mes.html y en Discord data.' : 'Queda anotada como rechazada.') : String((r && r.error) || 'error'), priority: 3, tags: [r && r.ok ? 'white_check_mark' : 'warning'] });
    res.json(r); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// 6-dic (Guillermo: "hice un trade manual, cometí un error y salí por stop loss, quiero poner comentarios al trade... en este
// trade y demás trades manuales y no manuales también"): un comentario libre por operación de A, B o C. Clave = cuenta|día de
// sesión|hora de entrada|lado (+ 'x' si es el contrato extra del +1): la mitad y el resto de una misma entrada comparten el
// comentario. Archivo aparte (DATA_DIR/fondeo_notas.json) para que reiniciar o recalcular la cuenta no lo borre. Solo anota: no
// cambia nada de la simulación.
const FONDEO_NOTAS = path.join(DATA_DIR, 'fondeo_notas.json');
const leerNotasFondeo = () => { try { return JSON.parse(fs.readFileSync(FONDEO_NOTAS, 'utf8')); } catch { return {}; } };
app.get('/api/fondeo-demo/notas', (req, res) => res.json({ ok: true, notas: leerNotasFondeo() }));
app.post('/api/fondeo-demo/notas', (req, res) => {
  try {
    const b = req.body || {}, clave = String(b.clave || ''), texto = String(b.texto || '').trim().slice(0, 2000);
    if (!/^[ABC]\|\d{4}-\d{2}-\d{2}\|\d{2}:\d{2}\|[CV]x?$/.test(clave)) return res.status(400).json({ ok: false, error: 'clave inválida' });
    const notas = leerNotasFondeo();
    if (texto) notas[clave] = { texto, cuando: new Date().toISOString() }; else delete notas[clave];
    fs.writeFileSync(FONDEO_NOTAS, JSON.stringify(notas, null, 1));
    res.json({ ok: true, clave, nota: notas[clave] || null });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/fondeo-demo/reiniciar', (req, res) => {
  const id = String((req.body && req.body.id) || '');
  res.json({ ok: fondeoDemo.reiniciar(id) });
});
// Velas de 15 min de la sesión de ~8 meses antes (solo cierres) para calentar las EMA largas de 15m/30m/1h como TradingView
app.get('/api/hiro/largas', async (req, res) => {
  try {
    const fecha = fechaValida(req.query.fecha) ? req.query.fecha : calendario.fechaET();
    const v = fecha <= calendario.fechaET() && !MODO_PRUEBAS && process.env.HIRO_APAGADO !== '1' ? await hiro.velasLargas(fecha) : [];
    res.json({ ok: !!v, fecha, velas: v || [] });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.get('/api/hiro', (req, res) => {
  try {
    // sin fecha: hoy en NY si ya abrió el mercado; si no (fin de semana, feriado, antes de 9:30) el último día de mercado
    const fecha = fechaValida(req.query.fecha) ? req.query.fecha : calendario.fechaHojaHiro();
    const r = hiro.serie(fecha);
    // sin velas del día: se piden a dxLink en segundo plano (cargarVelas guarda 10 min un "no hay" para no reintentar en cada refresco)
    const antesDeAbrir = r.fecha === calendario.fechaET() && calendario.minutosET() < 9 * 60 + 30;
    // 29-nov (Guillermo: "podemos cargar información de noviembre 1 a noviembre 19"): de 10 a 35 días. dxLink entrega ~8.000 velas
    // de 1 min (~19 días de mercado hacia atrás); la primera vez se piden en segundo plano y quedan en caché (velas_AAAA-MM-DD.json).
    const reciente = r.fecha <= calendario.fechaET() && r.fecha >= new Date(Date.now() - 35 * 86400000).toISOString().slice(0, 10) && calendario.esDiaDeMercado(new Date(r.fecha + 'T17:00:00Z'));
    if (!r.velas.length && !hiro._cargando && !MODO_PRUEBAS && process.env.HIRO_APAGADO !== '1' && !antesDeAbrir && reciente) hiro.cargarVelas(r.fecha).then((v) => { if (v && r.fecha === hiro.fecha) Object.assign(hiro.velas, v); }).catch(() => {});
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ── Guardado automático diario de NLV ─────────────────────────
async function snapshotNlv() {
  if (!esDiaDeMercadoET()) return;
  try {
    const bal = await tt.getBalances();
    const nlv = parseFloat(bal?.['net-liquidating-value'] || 0);
    if (nlv > 0) {
      const date = todayStrET();
      saveNlvSnapshot(date, nlv);
      console.log(`[NLV] Snapshot guardado: ${date} = $${nlv.toFixed(2)}`);
    }
  } catch(e) { console.log('[NLV] Error guardando snapshot:', e.message); }
}

function scheduleDaily() {
  // 4:35 PM ET reales (msUntilET) — antes eran 20:35 UTC clavados, que solo
  // coinciden con las 4:35pm ET en horario de verano.
  const ms = msUntilET(16, 35);
  console.log(`[NLV] Próximo snapshot automático en ${Math.round(ms/60000)} minutos`);
  setTimeout(async () => {
    await snapshotNlv();
    scheduleDaily(); // reprogramar para mañana
  }, ms);
}

app.listen(PORT, async () => {
  console.log(`\n🚀  Bitácora Tasty → http://localhost:${PORT}`);
  scheduleExtrinsicChecks();
  scheduleTradierTracking();
  console.log(`[ENV] Token length: ${(process.env.TT_SESSION_TOKEN || '').length}`);
  try {
    await tt.authenticate();
    const bal = await tt.getBalances();
    const nlv = parseFloat(bal?.['net-liquidating-value'] || 0);
    console.log(`✅  Conectado — Cuenta: ${tt.accountNumber} | Net Liq: $${nlv.toFixed(2)}\n`);
    // Guardar snapshot de hoy al arrancar -- solo si hoy es dia habil (ver
    // esDiaDeMercadoET arriba); un restart de fin de semana no debe crear un
    // snapshot falso para ese dia. overwrite:false para no pisar el valor de
    // cierre si ya se guardo: el arranque solo rellena huecos.
    if (esDiaDeMercadoET()) saveNlvSnapshot(todayStrET(), nlv, { overwrite: false });
    // Programar guardado diario a las 4:35 PM ET
    scheduleDaily();
  } catch (e) {
    console.error(`⚠️   Auth falló: ${e.message}\n`);
  }

  // Bitacora Tradier — Etapa 3: mismo snapshot diario de NLV, pero para
  // Tradier, en su propio archivo. Aislado en su propio try/catch — un
  // fallo aca (ej. .env sin credenciales Tradier) nunca debe impedir que
  // termine de arrancar la autenticacion/snapshot de Tasty de arriba.
  try {
    if (esDiaDeMercadoET()) {
      const balT = await tradier.getBalances();
      const nlvT = parseFloat(balT?.total_equity || 0);
      if (nlvT > 0) {
        saveNlvSnapshotTradier(todayStrET(), nlvT, { overwrite: false });
        console.log(`[NLV-TRADIER] Snapshot guardado: ${todayStrET()} = $${nlvT.toFixed(2)}`);
      }
    }
    scheduleDailyTradier();
  } catch (e) {
    console.error(`[NLV-TRADIER] Error: ${e.message}`);
  }
});

function scheduleDailyTradier() {
  // 4:35 PM ET reales, igual que scheduleDaily (ver msUntilET).
  const ms = msUntilET(16, 35);
  setTimeout(async () => {
    if (!esDiaDeMercadoET()) { scheduleDailyTradier(); return; }
    try {
      const bal = await tradier.getBalances();
      const nlv = parseFloat(bal?.total_equity || 0);
      if (nlv > 0) saveNlvSnapshotTradier(todayStrET(), nlv);
    } catch(e) { console.error('[NLV-TRADIER] Error en snapshot diario:', e.message); }
    scheduleDailyTradier();
  }, ms);
}

// ── Playbooks ────────────────────────────────────────────────
const PB_FILE = path.join(DATA_DIR, 'playbooks.json');
function loadPlaybooks() {
  try { return JSON.parse(fs.readFileSync(PB_FILE,'utf8')); }
  catch(e) { return { playbooks:[] }; }
}
function savePlaybooks(data) { fs.writeFileSync(PB_FILE, JSON.stringify(data,null,2),'utf8'); }

app.get('/api/playbooks', (req, res) => res.json(loadPlaybooks()));

app.post('/api/playbooks', (req, res) => {
  const data = loadPlaybooks();
  const pb = req.body;
  pb.id = pb.id || `pb-${Date.now()}`;
  const idx = data.playbooks.findIndex(p=>p.id===pb.id);
  if (idx>=0) data.playbooks[idx]=pb; else data.playbooks.push(pb);
  savePlaybooks(data);
  res.json(pb);
});

app.delete('/api/playbooks/:id', (req, res) => {
  const data = loadPlaybooks();
  data.playbooks = data.playbooks.filter(p=>p.id!==req.params.id);
  savePlaybooks(data);
  res.json({ok:true});
});
app.post('/api/ai-chat', async (req, res) => {
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'ANTHROPIC_API_KEY no configurada' });

    const { question, history = [], startDate = '2026-02-01', endDate = todayStr() } = req.body;

    // Obtener métricas del período + posiciones abiertas
    const [items, positions] = await Promise.all([
      tt.getAllTransactions(startDate, endDate),
      tt.getPositions(),
    ]);
    const { buildMetrics } = require('./src/metrics');
    const m = buildMetrics(items);
    const bal = await tt.getBalances();
    const nlv = parseFloat(bal?.['net-liquidating-value'] || 0);
    const nlvHistory = loadNlvHistory();
    const nlvByMonth = computeMonthlyNlv(nlvHistory, nlv);
    // Del historial completo, no de `items`: el chat puede pedir un sub-periodo
    // donde el deposito inicial ni siquiera aparece.
    const capital    = await capitalAportado();

    // Calcular P&L no realizado por posición
    const openPositions = positions
      .filter(p => p['instrument-type'] === 'Equity Option' || p['instrument-type'] === 'Equity')
      .map(p => {
        const op  = parseFloat(p['average-open-price'] || 0);
        const cp  = parseFloat(p['mark-price'] || p['average-daily-market-close-price'] || p['close-price'] || 0);
        const qty = parseFloat(p.quantity || 0);
        const mul = parseFloat(p.multiplier || 1);
        const dir = p['quantity-direction'] === 'Short' ? -1 : 1;
        const pnl = dir * (cp - op) * qty * mul;
        return {
          sym:    p['underlying-symbol'],
          tipo:   (p.symbol||'').match(/P\d{8}$/) ? 'Put' : (p.symbol||'').match(/C\d{8}$/) ? 'Call' : 'Stock',
          dir:    p['quantity-direction'],
          strike: p['strike-price'],
          expiry: (p['expires-at']||'').slice(0,10),
          qty,
          openPrice: op,
          currentPrice: cp,
          pnlNoReal: +pnl.toFixed(2),
        };
      });

    const context = `Eres un coach experto en trading de opciones. Tienes acceso a los datos reales del trader para el período ${startDate} al ${endDate}.

DATOS DEL PERÍODO:
- Net Liq actual: $${nlv.toFixed(2)}
- Capital inicial: $${capital.toFixed(2)}
- Retorno total: ${capital ? (((nlv - capital) / capital) * 100).toFixed(2) : '0.00'}%
- Total trades: ${m.totalStrategies}
- Win Rate: ${m.winRate}%
- Profit Factor: ${m.profitFactor}x
- P&L Realizado: $${m.totalPnL}
- Comisiones pagadas: $${m.totalComm}

P&L MENSUAL (Net Liq):
${Object.entries(nlvByMonth).sort().map(([mo,v])=>`- ${mo}: $${v.toFixed(2)}`).join('\n')}

POSICIONES ABIERTAS AHORA:
${openPositions.map(p=>`- ${p.sym} ${p.tipo} ${p.dir} Strike:${p.strike} Exp:${p.expiry} Qty:${p.qty} P&L No Real: $${p.pnlNoReal}`).join('\n')}

POR ESTRATEGIA:
${Object.entries(m.byStrategy||{}).slice(0,6).map(([t,d])=>`- ${t}: ${d.trades} trades, Win ${d.winRate}%, P&L $${d.pnl.toFixed(2)}`).join('\n')}

POR SUBYACENTE:
${Object.entries(m.byUnderlying||{}).sort((a,b)=>Math.abs(b[1].pnl)-Math.abs(a[1].pnl)).slice(0,6).map(([s,d])=>`- ${s}: ${d.trades} trades, P&L $${d.pnl.toFixed(2)}`).join('\n')}

HORARIO:
${Object.entries(m.byTimeSlot||{}).map(([sl,d])=>`- ${sl}: ${d.trades} trades, Win ${d.trades?((d.wins/d.trades)*100).toFixed(1):0}%, P&L $${d.pnl.toFixed(2)}`).join('\n')}

DURACIÓN:
${Object.entries(m.byDuration||{}).map(([dur,d])=>`- ${dur}: ${d.trades} trades, Win ${d.trades?((d.wins/d.trades)*100).toFixed(1):0}%, P&L $${d.pnl.toFixed(2)}`).join('\n')}

TRADES INDIVIDUALES CERRADOS (todos en el período, ordenados por fecha de cierre):
${(m.strategies||[]).sort((a,b)=>a.closeDate?.localeCompare(b.closeDate)).map(s=>`- ${s.closeDate} | ${s.underlying} | ${s.stratType} | ${s.durationCat} | Prima cobrada: $${Math.abs(s.openValue||0).toFixed(2)} | P&L: $${(s.pnl||0).toFixed(2)} | ${s.win?'WIN':'LOSS'}`).join('\n')}

Responde en español, de forma concisa y directa. Usa bullet points cuando sea útil. Sé específico con números de los datos reales. Máximo 500 palabras.`;

    const messages = [
      ...history.slice(-8).map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: question }
    ];

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 800,
        system: context,
        messages,
      }),
    });

    if (!response.ok) throw new Error(`API error: ${response.status}`);
    const data = await response.json();
    const reply = data.content?.[0]?.text || 'Sin respuesta';
    res.json({ reply });

  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Bitacora Tradier — Etapa 6: mismo coach de IA, misma mecanica de chat con
// Claude (system prompt + historial + fetch a la API de Anthropic) — solo
// cambia el bloque de recoleccion de datos, que ahora usa
// buildMetricsTradier() (Etapa 4), posiciones/cotizaciones en vivo de
// Tradier (Etapa 5) y el historial de NLV propio (Etapa 3) en vez de
// TastyTrade. No toca /api/ai-chat.
app.post('/api/ai-chat-tradier', async (req, res) => {
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'ANTHROPIC_API_KEY no configurada' });

    const { question, history = [] } = req.body;

    const { buildMetricsTradier } = require('./src/metrics_tradier');
    const { parseOccSymbol } = require('./src/bp_tradier_adapter');
    const { reconcileClosedPnl, trackedLegKeys } = require('./src/tradier_closed_pnl_adapter');
    const spxExecutions   = loadTradierExecutions();
    const wheelExecutions = loadWheelTradingExecutions();
    const [positions, bal, closedPnl] = await Promise.all([tradier.getPositions(), tradier.getBalances(), tradier.getClosedPnl('2026-01-01')]);
    const brokerOnlyStrategies = reconcileClosedPnl(closedPnl, trackedLegKeys(spxExecutions, wheelExecutions));
    const m = buildMetricsTradier(spxExecutions, wheelExecutions, brokerOnlyStrategies);
    const nlv = parseFloat(bal?.total_equity || 0);
    const nlvHistory = loadNlvHistoryTradier();
    const nlvByMonth = computeMonthlyNlv(nlvHistory, nlv);

    const symbols = positions.map(p => p.symbol).filter(Boolean);
    const quotes = symbols.length ? await tradier.getQuotes(symbols) : [];
    const quotesMap = {};
    quotes.forEach(q => { quotesMap[q.symbol] = q; });

    const openPositions = positions.map(p => {
      const parsed = parseOccSymbol(p.symbol || '');
      const qty = parseFloat(p.quantity || 0);
      const mul = parsed ? 100 : 1;
      const avgPrice = Math.abs(qty) > 0 ? Math.abs(parseFloat(p.cost_basis || 0)) / (Math.abs(qty) * mul) : 0;
      const mark = quotesMap[p.symbol]?.mark ?? 0;
      const dir = qty < 0 ? -1 : 1;
      const pnl = dir * (mark - avgPrice) * Math.abs(qty) * mul;
      return {
        sym:    parsed ? parsed.root : p.symbol,
        tipo:   parsed ? (parsed.optType === 'P' ? 'Put' : 'Call') : 'Stock',
        dir:    qty < 0 ? 'Short' : 'Long',
        strike: parsed ? parsed.strike : null,
        expiry: parsed ? parsed.expiry : null,
        qty,
        openPrice: +avgPrice.toFixed(4),
        currentPrice: mark,
        pnlNoReal: +pnl.toFixed(2),
      };
    });

    const context = `Eres un coach experto en trading de opciones. Tienes acceso a los datos reales de la cuenta sandbox de Tradier (Bitácora Tradier — SPX 0DTE/1DTE y La Rueda automatizada).

DATOS DE LA CUENTA:
- Net Equity actual: $${nlv.toFixed(2)}
- Capital inicial: $${TRADIER_STARTING_BALANCE.toLocaleString()}
- Retorno total: ${(((nlv-TRADIER_STARTING_BALANCE)/TRADIER_STARTING_BALANCE)*100).toFixed(2)}%
- Total trades: ${m.totalStrategies}
- Win Rate: ${m.winRate}%
- Profit Factor: ${m.profitFactor}x
- P&L Realizado: $${m.totalPnL}
(Nota: comisiones no trackeadas todavía en Tradier sandbox — no incluidas)

P&L MENSUAL (Net Equity):
${Object.entries(nlvByMonth).sort().map(([mo,v])=>`- ${mo}: $${v.toFixed(2)}`).join('\n')}

POSICIONES ABIERTAS AHORA:
${openPositions.map(p=>`- ${p.sym} ${p.tipo} ${p.dir} Strike:${p.strike??'—'} Exp:${p.expiry??'—'} Qty:${p.qty} P&L No Real: $${p.pnlNoReal}`).join('\n')}

POR ESTRATEGIA:
${Object.entries(m.byStrategy||{}).slice(0,6).map(([t,d])=>`- ${t}: ${d.trades} trades, Win ${d.winRate}%, P&L $${d.pnl.toFixed(2)}`).join('\n')}

POR SUBYACENTE:
${Object.entries(m.byUnderlying||{}).sort((a,b)=>Math.abs(b[1].pnl)-Math.abs(a[1].pnl)).slice(0,6).map(([s,d])=>`- ${s}: ${d.trades} trades, P&L $${d.pnl.toFixed(2)}`).join('\n')}

TRADES INDIVIDUALES CERRADOS (todos, ordenados por fecha de cierre):
${(m.strategies||[]).sort((a,b)=>a.closeDate?.localeCompare(b.closeDate)).map(s=>`- ${s.closeDate} | ${s.underlying} | ${s.stratType} | ${s.durationCat} | P&L: $${(s.pnl||0).toFixed(2)} | ${s.win?'WIN':'LOSS'}`).join('\n')}

Responde en español, de forma concisa y directa. Usa bullet points cuando sea útil. Sé específico con números de los datos reales. Máximo 500 palabras.`;

    const messages = [
      ...history.slice(-8).map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: question }
    ];

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 800,
        system: context,
        messages,
      }),
    });

    if (!response.ok) throw new Error(`API error: ${response.status}`);
    const data = await response.json();
    const reply = data.content?.[0]?.text || 'Sin respuesta';
    res.json({ reply });

  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/ai-analysis', async (req, res) => {
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'ANTHROPIC_API_KEY no configurada' });

    // Obtener datos frescos
    const [txData, overview, curveData] = await Promise.all([
      cached('transactions', 120, async () => {
        const { buildMetrics } = require('./src/metrics');
        const items = await tt.getAllTransactions('2026-02-01', todayStr());
        return { items, metrics: buildMetrics(items) };
      }),
      cached('overview', 60, async () => {
        const [balances, positions] = await Promise.all([tt.getBalances(), tt.getPositions()]);
        return { balances, positions };
      }),
      cached('curve', 300, async () => {
        const nlvHistory = loadNlvHistory();
        const bal = await tt.getBalances();
        const currentNlv = parseFloat(bal?.['net-liquidating-value'] || 0);
        return { nlvByMonth: computeMonthlyNlv(nlvHistory, currentNlv) };
      }),
    ]);

    const m   = txData.metrics;
    const nlv = parseFloat(overview.balances?.['net-liquidating-value'] || 0);
    const nlvByMonth = curveData.nlvByMonth || {};
    const capital = sumaAportes(txData.items);

    // Construir resumen para Claude
    const summary = {
      cuenta: { netLiq: nlv, capitalInicial: capital, retornoTotal: capital ? +((nlv - capital) / capital * 100).toFixed(2) : 0 },
      rendimiento: { winRate: m.winRate, profitFactor: m.profitFactor, totalTrades: m.totalStrategies, totalPnL: m.totalPnL, comisiones: m.totalComm },
      mensual: Object.entries(nlvByMonth).sort().map(([mo, pnl]) => ({ mes: mo, pnl: +pnl.toFixed(2) })),
      porEstrategia: Object.entries(m.byStrategy || {}).sort((a,b) => b[1].trades - a[1].trades).slice(0, 8).map(([tipo, d]) => ({ tipo, trades: d.trades, winRate: d.winRate, pnl: +d.pnl.toFixed(2), promGan: d.avgWin, promPer: d.avgLoss })),
      porSubyacente: Object.entries(m.byUnderlying || {}).sort((a,b) => Math.abs(b[1].pnl) - Math.abs(a[1].pnl)).slice(0, 8).map(([sym, d]) => ({ sym, trades: d.trades, pnl: +d.pnl.toFixed(2) })),
      horario: Object.entries(m.byTimeSlot || {}).map(([slot, d]) => ({ slot, trades: d.trades, winRate: d.trades ? +((d.wins/d.trades)*100).toFixed(1) : 0, pnl: +d.pnl.toFixed(2) })),
      duracion: Object.entries(m.byDuration || {}).map(([dur, d]) => ({ dur, trades: d.trades, winRate: d.trades ? +((d.wins/d.trades)*100).toFixed(1) : 0, pnl: +d.pnl.toFixed(2) })),
      posicionesAbiertas: overview.positions.filter(p => p['instrument-type'] === 'Equity Option').map(p => ({ sym: p['underlying-symbol'], tipo: (p.symbol||'').match(/P\d{8}$/) ? 'Put' : 'Call', dir: p['quantity-direction'], strike: p['strike-price'], expiry: (p['expires-at']||'').slice(0,10), qty: p.quantity })),
    };

    const prompt = `Eres un coach experto en trading de opciones. Analiza estos datos reales de un trader y da recomendaciones específicas y accionables en español.

DATOS DEL TRADER:
${JSON.stringify(summary, null, 2)}

Responde SOLO en JSON con esta estructura exacta (sin markdown, sin texto extra):
{
  "diagnostico": "2-3 frases resumiendo la situación actual del trader",
  "patrones": [
    {"titulo": "...", "detalle": "...", "impacto": "positivo|negativo|neutral"},
    {"titulo": "...", "detalle": "...", "impacto": "positivo|negativo|neutral"},
    {"titulo": "...", "detalle": "...", "impacto": "positivo|negativo|neutral"}
  ],
  "recomendaciones": [
    {"prioridad": "alta|media|baja", "titulo": "...", "accion": "...", "razon": "..."},
    {"prioridad": "alta|media|baja", "titulo": "...", "accion": "...", "razon": "..."},
    {"prioridad": "alta|media|baja", "titulo": "...", "accion": "...", "razon": "..."},
    {"prioridad": "alta|media|baja", "titulo": "...", "accion": "...", "razon": "..."}
  ],
  "riesgos": [
    {"titulo": "...", "detalle": "..."},
    {"titulo": "...", "detalle": "..."}
  ],
  "metaProximos30dias": "Una meta específica y medible para los próximos 30 días"
}`;

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 2000,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      return res.status(500).json({ error: `Claude API error: ${err.slice(0, 200)}` });
    }

    const data = await response.json();
    const text = data.content?.[0]?.text || '';
    const clean = text.replace(/```json|```/g, '').trim();
    const analysis = JSON.parse(clean);
    res.json({ analysis, generatedAt: new Date().toISOString() });

  } catch(e) { res.status(500).json({ error: e.message }); }
});
