'use strict';
// ── Iron Balls → cuenta DEMO en TastyTrade (Guillermo 2026-11-03) ───────────────────────────
//
// "coordinemos para que ejecute una orden demo en tastytrade y que me envie un ntfy". Decisiones de Guillermo:
//   - demo PROPIA de Iron Balls ($2.000, su curva), aparte de la demo del Clic SPX (no comparte saldo ni ranura)
//   - ntfy en la ENTRADA y en el CIERRE (excepcion explicita a la norma de "solo cierres", solo para esta familia)
//
// Mismo metodo que la demo del Clic (src/clic_real.js): la orden se valida contra la cuenta real con
// /orders/dry-run (que devuelve las comisiones reales) y el llenado se SIMULA al medio + 0.05 en contra.
// ESTE MODULO NUNCA MANDA UNA ORDEN: la unica ruta de escritura que toca es /orders/dry-run.
//
// Abre con la "Options Alert" de Pipe (los strikes y el vencimiento los pone el) y cierra con su "⚠️ CLOSED"
// o, como seguro, a las 15:30 ET. Sin TP ni SL propios. Registro en <DATA_DIR>/ironballs_demo.json.
// Los trades marcados prueba:true (la prueba forzada) quedan aparte: no tocan el saldo.
const fs = require('fs');
const path = require('path');

const TICK = 0.05;
const r05 = (x, arriba) => +((arriba ? Math.ceil(x / TICK - 1e-9) : Math.floor(x / TICK + 1e-9)) * TICK).toFixed(2);
const fechaET = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const NOMBRE = { BULL_PUT_SPREAD: 'Bull Put Spread', BEAR_CALL_SPREAD: 'Bear Call Spread',
                 BULL_CALL_SPREAD: 'Bull Call Spread', BEAR_PUT_SPREAD: 'Bear Put Spread',
                 IRON_CONDOR: 'Iron Condor', IRON_BUTTERFLY: 'Iron Butterfly', IRON_BWB: 'Iron Broken Wing Butterfly' };
const usd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

// 🐂 alcista / 🐻 bajista en el título del ntfy (el emoji en el texto se ve también en el iPhone)
const bicho = (d) => (d === 'BULLISH' ? '🐂' : d === 'BEARISH' ? '🐻' : '');

// 2026-11-10: la misma demo sirve para las entradas de ALEJANDRO (foto OptionStrat del grupo Operaciones): instancia aparte
// con su archivo, su saldo y stop por perdida. fuente = quien manda la senal (sale en el ntfy).
// stopUsd = stop por contrato para un spread de 5 PUNTOS; es proporcional al ancho (Guillermo 2026-11-10: "cuando haya
// spreads de 10 puntos duplicamos el stop"): 5 pts → $150, 10 pts → $300.
function crearIronBallsDemo({ tt, dataDir, horaETmin, avisar = () => {}, capital = 2000, maxAbiertas = 3,
                              archivo = 'ironballs_demo.json', fuente = 'Pipe', stopUsd = null, tpPct = null,
                              disponibleLibro = null, anchoObjetivo = null }) {
  // anchoObjetivo (Guillermo 2026-11-23, "si es de 5 puntos, ampliala a 10"): un spread de CRÉDITO más angosto que esto se
  // abre con la corta del profe y la larga corrida hasta este ancho (7340/7345 → 7340/7350). El stop escala solo con el
  // ancho (−$150 → −$300) y el TP sigue en % del crédito (50%): stop ≈ 2× TP. Los débitos no se tocan.
  // disponibleLibro (2026-11-16): Pipe y Alejandro comparten el libro Iron Balls de $10.000 de la Demo Tasty; si se pasa,
  // el control de saldo usa lo disponible en el LIBRO, no el de esta instancia sola.
  const ARCHIVO = path.join(dataDir, archivo);
  const cargar = () => { try { return JSON.parse(fs.readFileSync(ARCHIVO, 'utf8')); } catch (e) { return []; } };
  const guardar = (l) => fs.writeFileSync(ARCHIVO, JSON.stringify(l.slice(0, 2000), null, 2), 'utf8');
  const cuenta = () => process.env.CLIC_REAL_CUENTA || tt.accountNumber;

  // serializa aperturas, cierres y el seguro: nunca dos a la vez sobre el mismo archivo
  let cola = Promise.resolve();
  const enCola = (fn) => { const t = cola.then(fn, fn); cola = t.catch(() => {}); return t; };

  const occ = (expiry, tipo, strike) =>
    `SPXW  ${expiry.replace(/-/g, '').slice(2)}${tipo}${String(Math.round(strike * 1000)).padStart(8, '0')}`;

  // legs: [{ sym, lado }] lado +1 comprada, -1 vendida. Valores en "costo de comprar la estructura" (+ debito, - credito)
  async function cotizar(legs) {
    const d = await tt._req(`/market-data?${legs.map((x) => `symbols[]=${encodeURIComponent(x.sym)}`).join('&')}`);
    const q = {};
    for (const it of d?.data?.items || []) q[it.symbol] = { bid: Number(it.bid), ask: Number(it.ask) };
    let medio = 0, compraNat = 0, ventaNat = 0;
    for (const x of legs) {
      const c = q[x.sym];
      if (!c || !Number.isFinite(c.bid) || !Number.isFinite(c.ask)) throw new Error(`sin cotizacion de ${x.sym}`);
      const n = x.n || 1;   // 21-dic: patas con proporción (mariposa 1×2×1)
      medio += n * x.lado * (c.bid + c.ask) / 2;
      compraNat += n * (x.lado > 0 ? c.ask : -c.bid);
      ventaNat += n * (x.lado > 0 ? c.bid : -c.ask);
    }
    return { medio: +medio.toFixed(2), compraNat: +compraNat.toFixed(2), ventaNat: +ventaNat.toFixed(2) };
  }

  function cuerpoOrden(rec, precio, abrir) {
    const efecto = (abrir ? !rec.credito : rec.credito) ? 'Debit' : 'Credit';
    return {
      'time-in-force': 'Day', 'order-type': 'Limit', price: Math.abs(precio).toFixed(2), 'price-effect': efecto,
      legs: rec.legs.map((x) => ({
        'instrument-type': 'Equity Option', symbol: x.sym, quantity: rec.contratos * (x.n || 1),
        action: x.lado > 0 ? (abrir ? 'Buy to Open' : 'Sell to Close') : (abrir ? 'Sell to Open' : 'Buy to Close'),
      })),
    };
  }

  // SOLO dry-run: valida la orden contra la cuenta y trae las comisiones. Nunca /orders a secas.
  async function dryRun(cuerpo) {
    const r = await tt._req(`/accounts/${cuenta()}/orders/dry-run`, { method: 'POST', body: JSON.stringify(cuerpo) });
    return { fees: Number(r?.data?.['fee-calculation']?.['total-fees'] || 0), avisos: (r?.data?.warnings || []).map((w) => w.message || w.code) };
  }

  const enCurso = (x) => x.estado === 'abierta';
  const abiertas = () => cargar().filter(enCurso);

  function saldoDemo() {
    const l = cargar().filter((x) => !x.prueba);
    const realizado = l.filter((x) => x.estado === 'cerrada' && x.pnlUsd != null).reduce((a, x) => a + x.pnlUsd, 0);
    const reservado = l.filter(enCurso).reduce((a, x) => a + (x.riesgoMaxUsd || 0) + 2 * (x.feesApertura || 0), 0);
    const saldo = +(capital + realizado).toFixed(2);
    return { capital, saldo, realizado: +realizado.toFixed(2), reservado: +reservado.toFixed(2), disponible: +(saldo - reservado).toFixed(2) };
  }

  // p = salida de ironballs.parsearAlerta (ok, vertical, clave, prima...). meta = { alertId, mensajeAt, edadMin, prueba }
  function abrir(p, meta = {}) {
    if (p.multi) return abrirMulti(p, meta);
    return enCola(async () => {
      const v = p.vertical;
      const credito = v.strategy === 'BULL_PUT_SPREAD' || v.strategy === 'BEAR_CALL_SPREAD';
      const l0 = cargar();
      if (l0.some((x) => enCurso(x) && x.clave === p.clave)) return { ok: false, estado: 'DUPLICADA', motivo: 'ya hay una demo abierta con esos strikes' };
      if (l0.filter((x) => enCurso(x) && !x.prueba).length >= maxAbiertas && !meta.prueba) {
        return { ok: false, estado: 'CUPO_LLENO', motivo: `${maxAbiertas} demos abiertas` };
      }
      // ampliación del ancho (solo crédito): la larga se aleja de la corta en el mismo sentido en que la puso el profe
      const amplia = credito && anchoObjetivo > 0 && v.ancho < anchoObjetivo;
      const largo = amplia ? v.shortStrike + Math.sign(v.longStrike - v.shortStrike) * anchoObjetivo : v.longStrike;
      const ancho = Math.abs(largo - v.shortStrike);
      const legs = [{ sym: occ(v.expiry, v.tipo, v.shortStrike), lado: -1 }, { sym: occ(v.expiry, v.tipo, largo), lado: 1 }];
      const rec = { credito, contratos: 1, legs };
      const q = await cotizar(legs);
      // llenado simulado: medio + 0.05 en contra, sin pasar del natural (igual que la demo del Clic)
      const medio = credito ? r05(-q.medio, false) : r05(q.medio, true);
      const nat = credito ? r05(-q.compraNat, false) : r05(q.compraNat, true);
      const precio = credito ? Math.max(nat, +(medio - TICK).toFixed(2)) : Math.min(nat, +(medio + TICK).toFixed(2));
      if (!(precio > 0)) return { ok: false, estado: 'SIN_PRECIO', motivo: `precio de entrada inválido (medio ${medio}, natural ${nat})` };
      const riesgoMaxUsd = Math.round((credito ? ancho - precio : precio) * 100);
      const disp = typeof disponibleLibro === 'function' ? disponibleLibro() : saldoDemo().disponible;
      if (!meta.prueba && riesgoMaxUsd > disp) {
        return { ok: false, estado: 'SIN_SALDO', motivo: `riesgo $${riesgoMaxUsd} > disponible $${disp}` };
      }
      const dr = await dryRun(cuerpoOrden(rec, precio, true));
      let spx = null;
      try { spx = Number((await tt._req('/market-data?symbols[]=SPX'))?.data?.items?.[0]?.last) || null; } catch (e) { /* informativo */ }
      const nombre = NOMBRE[v.strategy] || v.strategy;
      const r = {
        id: 'ibd-' + Date.now(), prueba: !!meta.prueba, fecha: fechaET(), estado: 'abierta', simulado: true,
        clave: p.clave, estrategia: v.strategy, nombre, direccion: v.direction, credito, contratos: 1, legs,
        vence: v.expiry, corto: v.shortStrike, largo, ancho,
        ...(amplia ? { ampliado: true, largoSenal: v.longStrike, anchoSenal: v.ancho } : {}),
        ...(p.cantidadSenal ? { contratosSenal: p.cantidadSenal } : {}),
        fuenteSenal: fuente, enviadoPor: meta.autor || fuente, stopUsd: stopUsd ? Math.round(stopUsd * ancho / 5) : null, tpPct: tpPct || null,
        precioEntrada: precio, medioEntrada: medio, naturalEntrada: nat, primaPipe: p.prima ?? null,
        // + = mejor que la señal. Con el ancho ampliado ya no es el mismo trade del profe: no se compara
        diferenciaVsPipe: p.prima != null && !amplia ? +((credito ? precio - p.prima : p.prima - precio)).toFixed(2) : null,
        riesgoMaxUsd, gananciaMaxUsd: Math.round((credito ? precio : ancho - precio) * 100),
        feesApertura: dr.fees, avisosDryRun: dr.avisos, spxEntrada: spx, spxPipe: p.spot ?? null,
        alertId: meta.alertId || null, mensajeAt: meta.mensajeAt || null, edadMin: meta.edadMin ?? null,
        abiertaEn: new Date().toISOString(),
      };
      const l = cargar(); l.unshift(r); guardar(l);
      const pr = r.prueba ? '[PRUEBA] ' : '';
      avisar(`${nombre} ${v.shortStrike}/${largo} · vence ${v.expiry} · señal de ${r.enviadoPor}\n`
           + (amplia ? `Ampliado a ${ancho} pts (${fuente}: ${v.shortStrike}/${v.longStrike}, ${v.ancho} pts)\n` : '')
           + `${credito ? 'Crédito' : 'Débito'} demo $${precio.toFixed(2)}`
           + (p.prima == null ? '\n' : r.diferenciaVsPipe != null
               ? ` (${fuente} $${p.prima.toFixed(2)} · ${usd(r.diferenciaVsPipe * 100)} vs ${fuente})\n`
               : ` (${fuente} $${p.prima.toFixed(2)} en ${v.ancho} pts)\n`)
           + `Riesgo máx $${riesgoMaxUsd} · Ganancia máx $${r.gananciaMaxUsd} · comisión apertura $${dr.fees.toFixed(2)}\n`
           + (tpPct ? `TP: +$${Math.round(precio * 100 * tpPct)} (${Math.round(tpPct * 100)}% del ${credito ? 'crédito' : 'débito'})${stopUsd ? ' · ' : '\n'}` : '')
           + (stopUsd ? `Stop: -$${r.stopUsd} por contrato (spread de ${ancho} pts)\n` : '')
           + `SPX ${spx ?? '?'} · señal con ${meta.edadMin ?? '?'} min · DEMO TastyTrade (dry-run)`,
             `${pr}💣 ${bicho(v.direction)} ${fuente} abrió: ${nombre} ${v.shortStrike}/${largo} (demo)`, 'bell');
      return { ok: true, estado: 'DEMO_ABIERTA', motivo: `${nombre} ${v.shortStrike}/${largo}${amplia ? ` (ampliado de ${v.ancho} a ${ancho} pts)` : ''} a ${precio} (${fuente} ${p.prima ?? '?'})`, registro: r };
    });
  }

  // cierra la demo con esa clave (CLOSED de Pipe) o por id (seguro 15:30). pipe = { pct, resultadoDolares }
  // ultima: true = la demo abierta mas reciente (el "Fuera" de Alejandro no trae strikes)
  // soloSiGana: true (Guillermo 2026-11-10) = el "Fuera" de Alejandro solo cierra si para NOSOTROS va en positivo (neto de
  // comisiones), sin importar cuanto; si va en negativo sigue abierta y la manejan el TP, el stop o el seguro de las 15:30.
  function cerrar({ clave = null, id = null, ultima = false, soloSiGana = false, motivo = 'CLOSED_PIPE', pipe = null } = {}) {
    return enCola(async () => {
      let l = cargar();
      const rec = l.find((x) => enCurso(x) && (ultima ? !x.prueba : id ? x.id === id : x.clave === clave));
      if (!rec) return { ok: false, estado: 'SIN_DEMO', motivo: 'no hay demo abierta con esa clave' };
      const q = await cotizar(rec.legs);
      // cerrar: un credito se recompra (sube hacia el natural), un debito se vende (baja hacia el natural); +0.05 en contra
      const medio = rec.credito ? r05(-q.medio, true) : r05(q.medio, false);
      const nat = rec.credito ? r05(-q.ventaNat, true) : r05(Math.max(0, q.ventaNat), false);
      let precio = rec.credito ? Math.min(nat, +(medio + TICK).toFixed(2)) : Math.max(nat, +(medio - TICK).toFixed(2));
      precio = Math.max(0, precio);
      let fees = 0;
      try { fees = precio >= TICK ? (await dryRun(cuerpoOrden(rec, precio, false))).fees : 0; } catch (e) { fees = rec.feesApertura || 0; }
      if (soloSiGana && !rec.multi) {   // 21-dic: las de 3-4 patas salen siempre con el profe
        const brutoUsd = Math.round((rec.credito ? rec.precioEntrada - precio : precio - rec.precioEntrada) * 100 * rec.contratos);
        const netoUsd = +(brutoUsd - (rec.feesApertura || 0) - fees).toFixed(2);
        if (netoUsd <= 0) {
          const l2 = cargar(); const r2 = l2.find((x) => x.id === rec.id);
          if (r2) { r2.fueraIgnorado = { at: new Date().toISOString(), netoUsd, precio, pipe }; guardar(l2); }
          avisar(`${fuente} dio salida${pipe?.resultadoDolares != null ? ` (${usd(pipe.resultadoDolares)})` : ''}, pero nosotros vamos ${usd(netoUsd)} neto `
               + `(${rec.precioEntrada.toFixed(2)} → ${precio.toFixed(2)}).\nSigue abierta: cierra con el TP, el stop o a las 15:30. · DEMO TastyTrade (dry-run)`,
                 `⏸️ 💣 ${fuente} salió, nosotros seguimos: ${rec.nombre} ${rec.corto}/${rec.largo} (demo)`, 'pause_button');
          return { ok: false, estado: 'SIGUE_ABIERTA', motivo: `${fuente} salió pero vamos ${usd(netoUsd)} neto: sigue abierta (TP/stop/15:30)`, netoUsd };
        }
      }
      let spx = null;
      try { spx = Number((await tt._req('/market-data?symbols[]=SPX'))?.data?.items?.[0]?.last) || null; } catch (e) { /* informativo */ }
      l = cargar();
      const r = l.find((x) => x.id === rec.id);
      Object.assign(r, { estado: 'cerrada', cerradaEn: new Date().toISOString(), precioSalida: precio, feesCierre: fees,
                         motivoCierre: motivo, pipeCierre: pipe, spxSalida: spx });
      r.pnlBrutoUsd = Math.round((r.credito ? r.precioEntrada - precio : precio - r.precioEntrada) * 100 * r.contratos);
      r.pnlUsd = +(r.pnlBrutoUsd - (r.feesApertura || 0) - fees).toFixed(2);
      guardar(l);
      const seg = Math.round((new Date(r.cerradaEn) - new Date(r.abiertaEn)) / 1000);
      const dur = seg >= 3600 ? `${Math.floor(seg / 3600)} h ${Math.floor(seg % 3600 / 60)} min` : `${Math.floor(seg / 60)} min ${seg % 60} s`;
      const pr = r.prueba ? '[PRUEBA] ' : '';
      const s = saldoDemo();
      avisar(`${r.nombre} ${r.corto}/${r.largo}: ${r.precioEntrada.toFixed(2)} → ${precio.toFixed(2)}\n`
           + `Bruto ${usd(r.pnlBrutoUsd)} · comisiones -$${((r.feesApertura || 0) + fees).toFixed(2)} · NETO ${usd(r.pnlUsd)}\n`
           + (pipe ? `${fuente} reportó: ${pipe.pct != null ? pipe.pct + '%' : ''}${pipe.resultadoDolares != null ? ` ${usd(pipe.resultadoDolares)}` : ''}\n` : '')
           + `Tiempo: ${dur} · Motivo: ${motivo}\n`
           + (r.prueba ? 'Prueba: no cuenta en el saldo' : `Saldo demo Iron Balls (${fuente}): $${s.saldo.toFixed(2)}`) + ' · DEMO TastyTrade (dry-run)',
             `${pr}${r.pnlUsd >= 0 ? '✅ GANÓ' : '🔻 PERDIÓ'} ${usd(r.pnlUsd)} · 💣 ${bicho(r.direccion)} ${fuente} ${r.nombre} (demo)`,
             r.pnlUsd >= 0 ? 'white_check_mark' : 'small_red_triangle_down');
      return { ok: true, estado: 'DEMO_CERRADA', motivo: `${r.precioEntrada} → ${precio}, neto ${usd(r.pnlUsd)}`, registro: r };
    });
  }

  // 21-dic (Guillermo: "abramos las posiciones de pipe... contratos: uno solo"): estructuras de 3-4 patas (iron condor, iron
  // butterfly, mariposas de ala rota) con los mismos strikes del profe y 1 contrato. Llenado simulado igual que las verticales
  // (medio + 0.05 en contra, sin pasar del natural). Riesgo y ganancia máximos = el peor y el mejor resultado al vencimiento.
  function abrirMulti(p, meta = {}) {
    return enCola(async () => {
      const mu = p.multi, l0 = cargar();
      if (l0.some((x) => enCurso(x) && x.clave === p.clave)) return { ok: false, estado: 'DUPLICADA', motivo: 'ya hay una demo abierta con esos strikes' };
      if (l0.filter((x) => enCurso(x) && !x.prueba).length >= maxAbiertas && !meta.prueba) {
        return { ok: false, estado: 'CUPO_LLENO', motivo: `${maxAbiertas} demos abiertas` };
      }
      const legs = mu.patas.map((x) => ({ sym: occ(mu.expiry, x.tipo, x.strike), lado: x.lado === 'BUY' ? 1 : -1, n: x.cantidad,
                                          tipo: x.tipo, strike: x.strike }));
      const q = await cotizar(legs);
      const credito = q.medio < 0;
      const medio = credito ? r05(-q.medio, false) : r05(q.medio, true);
      const nat = credito ? r05(-q.compraNat, false) : r05(q.compraNat, true);
      const precio = credito ? Math.max(nat, +(medio - TICK).toFixed(2)) : Math.min(nat, +(medio + TICK).toFixed(2));
      if (!(precio > 0)) return { ok: false, estado: 'SIN_PRECIO', motivo: `precio de entrada inválido (medio ${medio}, natural ${nat})` };
      // resultado al vencimiento por contrato (en puntos): payoff de las patas − costo (débito +, crédito −)
      const costo = credito ? -precio : precio;
      const payoff = (S) => legs.reduce((a, x) => a + x.lado * x.n * (x.tipo === 'C' ? Math.max(0, S - x.strike) : Math.max(0, x.strike - S)), 0) - costo;
      const ks = [...new Set(legs.map((x) => x.strike))].sort((a, b) => a - b);
      const pendienteArriba = legs.reduce((a, x) => a + (x.tipo === 'C' ? x.lado * x.n : 0), 0);
      if (pendienteArriba < 0) return { ok: false, estado: 'NO_SOPORTADA', motivo: 'riesgo ilimitado al alza: no se copia' };
      const puntos = [0, ...ks, ks[ks.length - 1] + 1000].map(payoff);
      const riesgoMaxUsd = Math.round(Math.max(0, -Math.min(...puntos)) * 100);
      const gananciaMaxUsd = Math.round(Math.max(0, ...puntos) * 100);
      const disp = typeof disponibleLibro === 'function' ? disponibleLibro() : saldoDemo().disponible;
      if (!meta.prueba && riesgoMaxUsd > disp) return { ok: false, estado: 'SIN_SALDO', motivo: `riesgo $${riesgoMaxUsd} > disponible $${disp}` };
      const rec0 = { credito, contratos: 1, legs };
      const dr = await dryRun(cuerpoOrden(rec0, precio, true));
      let spx = null;
      try { spx = Number((await tt._req('/market-data?symbols[]=SPX'))?.data?.items?.[0]?.last) || null; } catch (e) { /* informativo */ }
      const nombre = NOMBRE[p.estructura] || p.nombre || p.estructura;
      const r = {
        id: 'ibd-' + Date.now(), prueba: !!meta.prueba, fecha: fechaET(), estado: 'abierta', simulado: true, multi: true,
        clave: p.clave, estrategia: p.estructura, nombre, direccion: 'NEUTRAL', credito, contratos: 1, legs,
        // corto/largo: las pantallas escriben `${corto}/${largo}` → "7170/7200/7230"
        vence: mu.expiry, corto: ks.slice(0, -1).join('/'), largo: ks[ks.length - 1], ancho: ks[ks.length - 1] - ks[0],
        ...(p.cantidadSenal ? { contratosSenal: p.cantidadSenal } : {}),
        fuenteSenal: fuente, enviadoPor: meta.autor || fuente, stopUsd: null, tpPct: null,
        precioEntrada: precio, medioEntrada: medio, naturalEntrada: nat, primaPipe: p.prima ?? null,
        diferenciaVsPipe: p.prima != null && !p.cantidadSenal ? +((credito ? precio - p.prima : p.prima - precio)).toFixed(2) : null,
        riesgoMaxUsd, gananciaMaxUsd,
        feesApertura: dr.fees, avisosDryRun: dr.avisos, spxEntrada: spx, spxPipe: p.spot ?? null,
        alertId: meta.alertId || null, mensajeAt: meta.mensajeAt || null, edadMin: meta.edadMin ?? null,
        abiertaEn: new Date().toISOString(),
      };
      const l = cargar(); l.unshift(r); guardar(l);
      avisar(`${nombre} ${r.corto}/${r.largo} · vence ${mu.expiry} · señal de ${r.enviadoPor}${p.cantidadSenal ? ` (${p.cantidadSenal} contratos → 1)` : ''}\n`
           + `${credito ? 'Crédito' : 'Débito'} demo $${precio.toFixed(2)}${p.prima != null ? ` (${fuente} $${p.prima.toFixed(2)})` : ''}\n`
           + `Riesgo máx $${riesgoMaxUsd} · Ganancia máx $${gananciaMaxUsd} · comisión apertura $${dr.fees.toFixed(2)}\n`
           + `Sale cuando sale ${fuente}${mu.expiry <= fechaET() ? ' o a las 15:30' : ''} · SPX ${spx ?? '?'} · DEMO TastyTrade (dry-run)`,
             `${r.prueba ? '[PRUEBA] ' : ''}💣 ${fuente} abrió: ${nombre} ${r.corto}/${r.largo} (demo)`, 'bell');
      return { ok: true, estado: 'DEMO_ABIERTA', motivo: `${nombre} ${r.corto}/${r.largo} a ${precio} (${fuente} ${p.prima ?? '?'})`, registro: r };
    });
  }

  // anota datos que llegan despues de abrir (nivel de control, "Dentro con X") en la demo abierta mas reciente
  function anotar(campos) {
    return enCola(async () => {
      const l = cargar();
      const r = l.find((x) => enCurso(x) && !x.prueba);
      if (!r) return null;
      Object.assign(r, campos); guardar(l);
      return r.id;
    });
  }

  // stop por perdida (stopUsd por contrato) y take profit (tpPct del credito/debito de entrada; Guillermo 2026-11-10:
  // "pongamos nosotros un take profit inmediatamente se abre, 50%"). Cada 10 s en mercado, al MEDIO (no al natural):
  // en 0DTE el spread bid/ask se abre y dispararia stop o TP sin que el precio se mueva.
  async function revisarStop() {
    if (!stopUsd && !tpPct) return;
    const m = horaETmin();
    if (m < 9 * 60 + 30 || m > 16 * 60) return;
    for (const rec of abiertas()) {
      if (rec.multi) continue;   // 21-dic: sin TP ni stop propios (salen con el profe o a las 15:30)
      try {
        const q = await cotizar(rec.legs);
        const salida = rec.credito ? r05(-q.medio, true) : r05(Math.max(0, q.medio), false);
        const ganancia = Math.round((rec.credito ? rec.precioEntrada - salida : salida - rec.precioEntrada) * 100 * rec.contratos);
        const tpUsd = tpPct ? Math.round(rec.precioEntrada * 100 * rec.contratos * tpPct) : null;
        const stopRec = stopUsd ? (rec.stopUsd || Math.round(stopUsd * (rec.ancho || 5) / 5)) : null;   // proporcional al ancho
        if (stopRec && -ganancia >= stopRec * rec.contratos) await cerrar({ id: rec.id, motivo: `STOP_${stopRec}` });
        else if (tpUsd && ganancia >= tpUsd) await cerrar({ id: rec.id, motivo: `TP_${Math.round(tpPct * 100)}PCT` });
      } catch (e) { console.error(`[IRONBALLS_DEMO ${fuente}] stop/TP:`, e.message); }
    }
  }

  // seguro: a las 15:30 ET se cierra toda demo que siga abierta (0DTE)
  function vigilar() {
    if (stopUsd || tpPct) setInterval(() => { revisarStop().catch(() => {}); }, 10000);
    setInterval(async () => {
      try {
        if (horaETmin() < 15 * 60 + 30) return;
        for (const rec of abiertas()) {
          if (rec.vence > fechaET()) continue;     // las de 1DTE+ siguen hasta su dia
          await cerrar({ id: rec.id, motivo: 'CIERRE_PRE_CLOSE_1530' });
        }
      } catch (e) { console.error('[IRONBALLS_DEMO] vigilancia:', e.message); }
    }, 30000);
  }

  function resumen() {
    const l = cargar();
    const cerr = l.filter((x) => !x.prueba && x.estado === 'cerrada' && x.pnlUsd != null);
    const g = cerr.filter((x) => x.pnlUsd > 0).length;
    return { ok: true, ...saldoDemo(), trades: cerr.length, ganados: g, pctGanados: cerr.length ? Math.round(100 * g / cerr.length) : null,
             abiertas: l.filter(enCurso), lista: l.slice(0, 100) };
  }

  return { abrir, cerrar, anotar, vigilar, resumen, revisarStop, saldo: saldoDemo, _occ: occ };
}

module.exports = { crearIronBallsDemo };
