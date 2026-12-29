"""Clic maestro — vigilante del PC (10-dic-2026).

Guillermo: "con el click de entrada de la prueba de fondeo quiero que se ejecuten 3 cosas... trading view es el sitio donde
ejecutamos, la estrategia de entrada y salida la analizamos en discord data... la salida va con los criterios de C... si hago
algún cambio de tp o sl en tv debería reflejarse en C".

Cada segundo lee, por el puerto de depuración de TradingView Desktop (9223), la posición de MES (CME_MINI:MES…) del bróker
conectado (hoy Paper Trading; después la cuenta de MFFU) y:
  · posición nueva  → POST /api/maestro/evento {abrir}: la Bitácora registra la entrada en la cuenta C (precio del fill de TV),
                      marca Discord data ("TV") y abre el vertical 0DTE del SPX en paralelo. Con los niveles que devuelve, pone
                      en TradingView las salidas con los criterios de C: TP y stop como bracket de la posición y una orden límite
                      por la mitad de los contratos.
  · niveles         → si Guillermo mueve en TV el TP, el stop o la mitad, se lo manda a C {ajustar}; si C los mueve (el stop
                      sigue al precio), los actualiza en TV.
  · queda plano     → {cerrar}: cierra C si seguía abierta y cancela la orden de la mitad que haya quedado.
  · pedidos         → aprobaciones hechas en Discord data o en ntfy: pone la orden de MES a mercado en TV (y desde ahí, lo anterior).
  · opciones        → (10-dic, noche) un solo TP y un solo stop para las dos posiciones: los del MES en TV. Junto a cada uno, una
                      etiqueta con lo que valdría el vertical en ese precio («OPC TP ≈ +$62 (+41 %)»); al quedar plano el MES, en
                      su lugar quedan dos líneas de opciones en el mismo precio, que se pueden arrastrar. La Bitácora cierra el
                      vertical cuando el MES toca cualquiera de las dos. Tablero de las opciones (estructura, P&L, estimados) con
                      el botón CERRAR OPCIONES. Solo verticales.

Correr:  python scripts/clic_maestro.py            (lee TRADIER_CLIC_URL / TRADIER_CLIC_TOKEN del .env del bot de Polymarket o
                                                    del entorno; la clave es la misma CLIC_TOKEN de Railway)
Parar:   crear el archivo scripts/clic_maestro.STOP  (o Ctrl+C)
Log:     scripts/clic_maestro.log
"""
import json
import logging
import os
import queue
import re
import sys
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path

import requests
import websocket

RAIZ = Path(__file__).resolve().parent
PUERTO = int(os.environ.get("TV_PUERTO", "9223"))
PREFIJO = os.environ.get("MAESTRO_SIMBOLO", "CME_MINI:MES")     # MES1! o el contrato (MESH2027…)
STOP = RAIZ / "clic_maestro.STOP"
TICK = 0.25
USD_PUNTO = 5.0          # MES: $5 por punto
COMISION_LADO = 0.94     # 28-dic: comisión estimada de Tradovate por contrato y lado (la de la hoja MFFU real, medida el 20-dic)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                    handlers=[logging.FileHandler(RAIZ / "clic_maestro.log", encoding="utf-8"), logging.StreamHandler(sys.stdout)])
log = logging.getLogger("maestro")


def cargar_env():
    for f in (RAIZ.parent / ".env", RAIZ.parents[2] / "01. Pipe" / "polymarket-bot" / ".env",
              Path.home() / "Documents" / "CARPETA PERSONAL" / "01. guillermo carvajal" / "01. Trading" / "01. Pipe" / "polymarket-bot" / ".env"):
        try:
            for linea in f.read_text(encoding="utf-8").splitlines():
                if "=" in linea and not linea.strip().startswith("#"):
                    k, v = linea.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip('"'))
        except Exception:
            pass


cargar_env()
URL = (os.environ.get("MAESTRO_URL") or os.environ.get("TRADIER_CLIC_URL") or "https://web-production-23473.up.railway.app").rstrip("/")
TOKEN = os.environ.get("CLIC_TOKEN") or os.environ.get("TRADIER_CLIC_TOKEN")


def tick(x):
    return round(round(float(x) / TICK) * TICK, 2)


# ── TradingView (CDP) ──────────────────────────────────────────────────────────────────────────────────────────────────
BROKER = r"""let t = window.TradingViewApi.trading(); if (t && t.then) t = await t;
  let br = t && t.activeBroker ? t.activeBroker() : null; if (br && br.value) br = br.value();
  if (!br || !br.positions) return {error: 'sin bróker activo (¿Paper Trading conectado?)'};"""

JS_LEER = r"""(async () => { try { %s
  const PRE = '%s';
  const pos = ((await br.positions()) || []).filter(p => p.symbol && p.symbol.startsWith(PRE) && p.qty > 0)
    .map(p => ({sym: p.symbol, id: p.id, qty: p.qty, side: p.side, avg: p.avgPrice}));
  const ord = ((await br.orders()) || []).filter(o => o.symbol && o.symbol.startsWith(PRE) && o.status === 6)
    .map(o => ({id: o.id, sym: o.symbol, qty: o.qty, side: o.side, type: o.type, lim: o.limitPrice ?? null, stop: o.stopPrice ?? null,
                pt: o.parentType ?? null, pid: o.parentId ?? null}));
  let cuenta = null; try { cuenta = br.metainfo ? br.metainfo().title : null; } catch (e) {}
  return {pos, ord, cuenta};
} catch (e) { return {error: String(e && e.message || e)}; } })()"""


# Líneas de opciones en todos los gráficos de MES: horizontales cuyo texto empieza con «OPC TP» / «OPC SL». modo 'etiqueta' (el
# MES abierto: fina, punteada y bloqueada, encima del bracket de TV, solo para leer el estimado) o 'linea' (el MES ya cerrado:
# gruesa y arrastrable; si Guillermo la mueve, devuelve el precio nuevo). Q = {tp: {precio, texto, color} | null, sl: …}.
JS_LINEAS = r"""(async () => { try {
  const a = window.TradingViewApi, PRE = '%(pre)s', modo = '%(modo)s', Q = %(q)s, ahora = Math.floor(Date.now() / 1000);
  const W = window.__mo = window.__mo || {ult: {}}, out = {};
  for (const k of ['tp', 'sl']) {
    const q = Q[k], tag = k === 'tp' ? 'OPC TP' : 'OPC SL', shapes = []; let movido = null;
    for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
      let hay = null;
      for (const s of c.getAllShapes()) { if (s.name !== 'horizontal_line') continue;
        try { const sh = c.getShapeById(s.id); if (String(sh.getProperties().text || '').startsWith(tag)) {
                if (!q || hay) c.removeEntity(s.id); else hay = sh; } } catch (e) {} }
      if (!q) continue;
      if (hay) { shapes.push(hay);
        const pz = hay.getPoints()[0].price; if (modo === 'linea' && W.ult[k] != null && Math.abs(pz - W.ult[k]) > 0.01) movido = pz; }
      else { let id = c.createShape({time: ahora, price: q.precio}, {shape: 'horizontal_line', text: q.texto,
               lock: modo === 'etiqueta', disableSelection: modo === 'etiqueta', disableSave: true,
               overrides: {linecolor: q.color, linestyle: modo === 'etiqueta' ? 2 : 0, linewidth: modo === 'etiqueta' ? 1 : 2,
                           showLabel: true, textcolor: q.color, fontsize: 12, bold: true, horzLabelsAlign: 'right', vertLabelsAlign: 'bottom'}});
             if (id && id.then) id = await id; try { shapes.push(c.getShapeById(id)); } catch (e) {} }
    }
    if (!q) { delete W.ult[k]; continue; }
    const precio = movido != null ? Math.round(movido * 4) / 4 : q.precio;
    for (const sh of shapes) { try {
      if (Math.abs(sh.getPoints()[0].price - precio) > 0.01) sh.setPoints([{time: ahora, price: precio}]);
      if (sh.getProperties().text !== q.texto) sh.setProperties({text: q.texto}); } catch (e) {} }
    W.ult[k] = precio; out[k] = precio;
  }
  return out;
} catch (e) { return {error: String(e && e.message || e)}; } })()"""

# 28-dic-2026 (Guillermo: "me marca sl y tp como órdenes limit, no problem, lo que no veo es cuánto es la pérdida potencial o ganancia
# potencial, que sí lo veo cuando la posición es un tp o sl normal en tv"): TradingView solo muestra ese P&L en los brackets
# (positionPL / bracketsPL de sus ajustes) y con Tradovate el stop, la mitad y el TP son órdenes sueltas. El vigilante escribe la
# cifra pegada a cada orden de salida del MES, en todos los gráficos de MES de la pestaña: una línea horizontal transparente con el
# texto a la derecha, debajo de la línea (las OPC van arriba). Solo dibujo: bloqueada y sin guardarse en la plantilla. Sus textos
# empiezan con «MES · »; una que ya no está en la lista se borra. L = [{k, tag, precio, texto, color}].
JS_ETIQ_MES = r"""(async () => { try {
  const a = window.TradingViewApi, PRE = '%(pre)s', L = %(l)s, ahora = Math.floor(Date.now() / 1000);
  let n = 0;
  for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
    const hay = {};
    for (const s of c.getAllShapes()) { if (s.name !== 'horizontal_line') continue;
      try { const sh = c.getShapeById(s.id), t = String(sh.getProperties().text || '');
            if (!t.startsWith('MES · ')) continue;
            const x = L.find((y) => t.startsWith(y.tag));
            if (!x || hay[x.k]) c.removeEntity(s.id); else hay[x.k] = sh; } catch (e) {} }
    for (const x of L) {
      const sh = hay[x.k];
      if (sh) { try { if (Math.abs(sh.getPoints()[0].price - x.precio) > 0.01) sh.setPoints([{time: ahora, price: x.precio}]);
                     const pr = sh.getProperties(); if (pr.text !== x.texto || pr.textcolor !== x.color) sh.setProperties({text: x.texto, textcolor: x.color}); } catch (e) {} }
      else { let id = c.createShape({time: ahora, price: x.precio}, {shape: 'horizontal_line', text: x.texto, lock: true, disableSelection: true,
               disableSave: true, disableUndo: true, overrides: {linecolor: 'rgba(0,0,0,0)', linewidth: 1, linestyle: 2, showLabel: true, showPrice: false,
               textcolor: x.color, fontsize: 12, bold: true, horzLabelsAlign: 'right', vertLabelsAlign: 'top'}});
             if (id && id.then) id = await id; }
      n++; }
  }
  return n;
} catch (e) { return {error: String(e && e.message || e)}; } })()"""

# Tablero de las opciones (como el de octubre): HTML encima de TradingView, se arrastra por la cabecera (posición guardada en la
# página). El botón deja una marca que el vigilante recoge y manda a la Bitácora.
JS_TABLERO = r"""(() => { try {
  const filas = %(filas)s, boton = %(boton)s;
  // 11-dic (Guillermo: "no puedo moverla... quedó muy arriba"): el tablero nunca queda con el título fuera de la pantalla
  const fijar = (e) => { const x = Math.min(Math.max(0, e.offsetLeft), Math.max(0, innerWidth - 120)), y = Math.min(Math.max(40, e.offsetTop), Math.max(40, innerHeight - 60));
    if (x !== e.offsetLeft || y !== e.offsetTop) { e.style.left = x + 'px'; e.style.top = y + 'px'; localStorage.setItem('maestroOpcPos', JSON.stringify({x, y})); } };
  let el = document.getElementById('maestroOpc');
  if (!filas) { if (el) el.remove(); return 'oculto'; }
  // 28-dic (Guillermo: "hagamos el cambio"): ese día un clic sin querer en CERRAR OPCIONES cerró el vertical a los 9 s de abrir (el
  // cuadro aparece de golpe sobre el gráfico). Ahora el botón pide un segundo clic: el primero lo pone en «¿CERRAR? clic otra vez»
  // por 5 s y solo el segundo (desde medio segundo después) cierra; los clics de los primeros 3 s desde que aparece no cuentan. El
  // estado vive en el cuadro y no en el botón, porque el botón se redibuja cada vez que cambian los números. Un cuadro de la versión
  // anterior (clic único) se rehace.
  if (el && el.dataset.v !== '2') { el.remove(); el = null; }
  const pintarBoton = (el) => { const b = el.querySelector('.mo-cerrar'); if (!b) return; const ahora = Date.now();
    let txt = b.dataset.etq || 'CERRAR OPCIONES', fondo = '#c62828';
    if (ahora - (+el.dataset.cerrando || 0) < 15000) txt = 'CERRANDO…';
    else if (ahora - (+el.dataset.armado || 0) < 5000) { txt = '¿CERRAR? clic otra vez'; fondo = '#ef6c00'; }
    if (b.textContent !== txt) b.textContent = txt;
    b.style.background = fondo; };
  if (!el) { el = document.createElement('div'); el.id = 'maestroOpc'; el.dataset.v = '2';
    const pos = JSON.parse(localStorage.getItem('maestroOpcPos') || '{"x":70,"y":120}');
    el.style.cssText = 'position:fixed;z-index:99999;left:' + pos.x + 'px;top:' + pos.y + 'px;background:rgba(19,23,34,.94);' +
      'border:1px solid #2a2e39;border-radius:8px;padding:8px 10px;font:12px -apple-system,Segoe UI,Arial;color:#d1d4dc;min-width:250px;box-shadow:0 4px 14px rgba(0,0,0,.4)';
    document.body.appendChild(el);
    el.addEventListener('mousedown', (ev) => { if (!ev.target.closest('.mo-cab')) return; const x0 = ev.clientX - el.offsetLeft, y0 = ev.clientY - el.offsetTop;
      const mv = (e) => { el.style.left = (e.clientX - x0) + 'px'; el.style.top = (e.clientY - y0) + 'px'; };
      const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); fijar(el);
        localStorage.setItem('maestroOpcPos', JSON.stringify({x: el.offsetLeft, y: el.offsetTop})); };
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up); });
    el.addEventListener('click', (ev) => { if (!ev.target.closest('.mo-cerrar')) return; const ahora = Date.now();
      if (ahora - (+el.dataset.cerrando || 0) < 15000) return;                     // el cierre ya se pidió
      if (ahora - (+el.dataset.btnDesde || ahora) < 3000) return;                  // recién aparecido: un clic sin querer no cuenta
      const arm = +el.dataset.armado || 0;
      if (ahora - arm < 5000) {
        if (ahora - arm < 500) return;                                             // un doble clic rápido no confirma
        el.dataset.cerrando = String(ahora); delete el.dataset.armado; window.__mCerrarOpc = ahora;
      } else { el.dataset.armado = String(ahora); setTimeout(() => pintarBoton(el), 5050); }
      pintarBoton(el); });
    // 14-dic (Guillermo: "se queda la información en el tv MES con el tema del cierre, bórralo"): QUITAR esconde el resumen del
    // vertical cerrado en el acto; el vigilante recoge la marca y no lo vuelve a dibujar.
    el.addEventListener('click', (ev) => { if (!ev.target.closest('.mo-quitar')) return; window.__mQuitarOpc = Date.now(); el.remove(); });
  }
  fijar(el);
  const html = filas.map((f, i) => i === 0
      ? '<div class="mo-cab" style="cursor:move;font-weight:700;color:#fff;margin-bottom:4px">' + f[0] + '</div>'
      : '<div style="display:flex;justify-content:space-between;gap:14px;line-height:1.6"><span style="color:#8a94a6">' + f[0] +
        '</span><b style="color:' + (f[2] || '#d1d4dc') + '">' + f[1] + '</b></div>').join('') +
    (boton === 'QUITAR' ? '<div class="mo-quitar" style="margin-top:7px;text-align:center;background:#363a45;color:#d1d4dc;font-weight:700;border-radius:5px;padding:6px;cursor:pointer;letter-spacing:.5px">QUITAR</div>' : '') +
    (boton && boton !== 'QUITAR' ? '<div class="mo-cerrar" data-etq="' + boton + '" style="margin-top:7px;text-align:center;background:#c62828;color:#fff;font-weight:700;border-radius:5px;padding:6px;cursor:pointer;letter-spacing:.5px">' + boton + '</div>' : '');
  if (!(boton && boton !== 'QUITAR')) { delete el.dataset.btnDesde; delete el.dataset.armado; delete el.dataset.cerrando; }
  else if (!el.dataset.btnDesde) el.dataset.btnDesde = String(Date.now());
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  pintarBoton(el);
  return 'ok';
} catch (e) { return 'err ' + e; } })()"""


# Vela de entrada en fucsia (10-dic, noche; Guillermo: "en MES, marca también en fucsia la vela en la que entramos... ponerla dentro de
# la vela, no afuera... inclúyelo en CIAR"). La pinta el propio CIAR v3 (versión 2 del script, al final: «Entradas TV», plotcandle
# fucsia del extremo al precio de entrada, como Discord data). El vigilante solo le escribe en ese campo "hora_ms:precio:lado" de
# cada entrada, separadas por comas, en cada gráfico de MES. De paso borra las cajas de la primera versión (si quedó alguna).
JS_VELA = r"""(() => { try {
  const a = window.TradingViewApi, PRE = '%(pre)s', TXT = %(txt)s; let n = 0, sinCampo = 0, cambio = 0;
  const W = window.__entV || {}; for (const k of Object.keys(W)) { try { a.chart(W[k].i).removeEntity(W[k].id); } catch (e) {} delete W[k]; }
  for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
    for (const s of c.getAllStudies()) { if (!/MACD Slope/.test(s.name)) continue;
      const st = c.getStudyById(s.id), info = st.getInputsInfo(), vals = st.getInputValues();
      const inf = info.find(x => String(x.name || '').startsWith('Entradas TV'));
      if (!inf) { sinCampo++; continue; }
      const v = vals.find(x => x.id === inf.id);
      // 15-dic: escribir SOLO este campo. Devolver la lista completa de getInputValues pasaba los colores a número y la rueda de
      // configuración del CIAR dejaba de abrir (Guillermo: "el indicador CIAR, le doy en la rueda de configuracion pero no abre")
      let cur = v ? v.value : undefined; try { cur = c._chartWidget.model().model().dataSourceForId(s.id).properties().childs().inputs.childs()[inf.id].value(); } catch (e) {}
      if (cur !== TXT) { st.setInputValues([{id: inf.id, value: TXT}]); cambio++; }
      n++; } }
  if (cambio && a.saveChartToServer) { try { a.saveChartToServer(() => {}, () => {}); } catch (e) {} }   // 11-dic: para el celular
  // 15-dic (Guillermo: "la marca fucsia la veo cuando toco algo que tenga que ver con el CIAR... es como si se camuflara... tengo
  // que mover el mouse"): dos causas. (1) En el gráfico izquierdo del MES el CIAR estaba DETRÁS de las velas (zorder −190000 contra 0
  // de la serie): la vela fucsia se calculaba pero la tapaba la vela normal, y solo salía al seleccionar el CIAR. Se lo sube al
  // frente en cada pasada (bringToFront del API no lo movía; setZorder sí). (2) Al cambiar el campo, TV recalcula pero no repinta
  // hasta que se mueve el mouse: se fuerza el repintado a los 3 y 8 s.
  for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
    try { const m = c._chartWidget.model().model(), z0 = m.mainSeries().zorder();
      for (const d of m.panes().flatMap(p => p.dataSources())) { if (!/CIAR/.test((d.metaInfo && d.metaInfo().shortDescription) || '')) continue;
        if (d.zorder() <= z0 && d.setZorder) { d.setZorder(z0 + 10000); cambio++; } }
      if (cambio) for (const ms of [3000, 8000]) setTimeout(() => { try { m.fullUpdate(); } catch (e) {} }, ms);
    } catch (e) {} }
  return {n, sinCampo, cambio};
} catch (e) { return {error: String(e)}; } })()"""


# Señales 15m / 5m de Discord data en los gráficos de MES (11-dic-2026; Guillermo: "quiero ver las señales de entrada en 5 min y 15 min
# en TV que se generan en discord data" · "pásalas a CIAR y me dejas opción de ajustar colores, tamaños, etc."). Salen de /api/mes (la
# misma función que pinta Discord data y /mes.html). Las pinta el propio CIAR v3 (versión 4 del script, bloque «Señales Discord data»,
# con colores, forma, tamaño y texto en su configuración): el vigilante solo le escribe en el campo «Señales DD» "hora_ms:lado:tt:vale"
# de cada señal, separadas por comas, en cada gráfico de MES. vale 0 = ninguna cuenta la toma (gris). Las maduras no se mandan. De paso
# borra las flechas dibujadas de la primera versión (11-dic, mañana), si quedó alguna.
JS_SENALES = r"""(() => { try {
  const a = window.TradingViewApi, PRE = '%(pre)s', TXT = %(txt)s; let n = 0, sinCampo = 0, cambio = 0;
  const W = window.__senDD || {}; for (const k of Object.keys(W)) { try { a.chart(W[k].i).removeEntity(W[k].id); } catch (e) {} delete W[k]; }
  for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
    for (const s of c.getAllStudies()) { if (!/MACD Slope/.test(s.name)) continue;
      const st = c.getStudyById(s.id), info = st.getInputsInfo(), vals = st.getInputValues();
      const inf = info.find(x => String(x.name || '').startsWith('Señales DD'));
      if (!inf) { sinCampo++; continue; }
      const v = vals.find(x => x.id === inf.id);
      // 15-dic: escribir SOLO este campo. Devolver la lista completa de getInputValues pasaba los colores a número y la rueda de
      // configuración del CIAR dejaba de abrir (Guillermo: "el indicador CIAR, le doy en la rueda de configuracion pero no abre")
      let cur = v ? v.value : undefined; try { cur = c._chartWidget.model().model().dataSourceForId(s.id).properties().childs().inputs.childs()[inf.id].value(); } catch (e) {}
      if (cur !== TXT) { st.setInputValues([{id: inf.id, value: TXT}]); cambio++; }
      n++; } }
  // 11-dic (Guillermo: "revisa si las señales se ven en el celular" · "guárdalo"): el layout tiene el autoguardado apagado y el celular
  // carga lo guardado en la nube; si cambiaron las señales se guarda el layout (con lo demás que tenga pendiente)
  if (cambio && a.saveChartToServer) { try { a.saveChartToServer(() => {}, () => {}); } catch (e) {} }
  // 15-dic: repintar tras el cambio (TV recalcula pero no redibuja hasta que se mueve el mouse; ver JS_VELA)
  if (cambio) for (let i = 0; i < a.chartsCount(); i++) { const c = a.chart(i); if (!String(c.symbol()).startsWith(PRE)) continue;
    try { const m = c._chartWidget.model().model(); for (const ms of [3000, 8000]) setTimeout(() => { try { m.fullUpdate(); } catch (e) {} }, ms); } catch (e) {} }
  return {n, sinCampo, cambio};
} catch (e) { return {error: String(e)}; } })()"""


# Luces de confluencia en TradingView (17-dic-2026; Guillermo: "ponlo también en TradingView"): el mismo cuadro del botón
# Confluencia de Discord data (COMPRA arriba con una luz verde por plataforma alcista, VENTA abajo con una roja por bajista, de 6),
# como HTML encima de TradingView, arrastrable por el título (posición guardada en la página). Sale de /api/semaforo-conf.
JS_CONF = r"""(() => { try {
  const d = %(d)s;
  let el = document.getElementById('maestroConf');
  if (!d) { if (el) el.remove(); return {n: 0}; }
  if (!el) { el = document.createElement('div'); el.id = 'maestroConf';
    const pos = JSON.parse(localStorage.getItem('maestroConfPos') || '{"x":70,"y":60}');
    el.style.cssText = 'position:fixed;z-index:99998;left:' + pos.x + 'px;top:' + pos.y + 'px;background:rgba(19,23,34,.94);border:1px solid #2a2e39;' +
      'border-radius:6px;padding:4px 8px;font:600 10px -apple-system,Segoe UI,Arial;color:#d1d4dc;box-shadow:0 4px 14px rgba(0,0,0,.4);cursor:move;user-select:none';
    document.body.appendChild(el);
    el.addEventListener('mousedown', (ev) => { const x0 = ev.clientX - el.offsetLeft, y0 = ev.clientY - el.offsetTop;
      const mv = (e) => { el.style.left = (e.clientX - x0) + 'px'; el.style.top = (e.clientY - y0) + 'px'; };
      const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up);
        localStorage.setItem('maestroConfPos', JSON.stringify({x: el.offsetLeft, y: el.offsetTop})); };
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up); });
  }
  const x = Math.min(Math.max(0, el.offsetLeft), Math.max(0, innerWidth - 120)), y = Math.min(Math.max(0, el.offsetTop), Math.max(0, innerHeight - 40));
  if (x !== el.offsetLeft || y !== el.offsetTop) { el.style.left = x + 'px'; el.style.top = y + 'px'; }
  const fila = (t, n, c) => '<div style="display:grid;grid-template-columns:48px auto;align-items:center;gap:4px;line-height:1.5"><span>' + t + '</span><span style="display:inline-flex;gap:3px">' +
    [0, 1, 2, 3, 4, 5].map((i) => '<span style="width:8px;height:8px;border-radius:50%%;background:' + (i < n ? c + ';box-shadow:0 0 4px ' + c : '#262626') + '"></span>').join('') + '</span></div>';
  const html = '<div style="color:#a78bfa;font-size:9px;margin-bottom:1px">CONFLUENCIA · ' + d.hora + '</div>' + fila('COMPRA', d.nV, '#22c55e') + fila('VENTA', d.nR, '#ef4444');
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  el.title = d.detalle || '';
  return {n: 1};
} catch (e) { return {n: 0}; } })()"""


# 17-dic: el mismo escritor de JS_SENALES para el campo «Confluencia DD» del CIAR v3 (versión 11, tabla de luces que se ve en el
# celular): "verdes:rojas:hora:vivo"
JS_CONF_CIAR = JS_SENALES.replace("startsWith('Señales DD')", "startsWith('Confluencia DD')")


class TV:
    def __init__(self, puerto):
        self.puerto, self.ws_url = puerto, None

    def _eval(self, js):
        ws = websocket.create_connection(self.ws_url, timeout=10, suppress_origin=True)
        try:
            ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True, "awaitPromise": True}}))
            while True:
                r = json.loads(ws.recv())
                if r.get("id") == 1:
                    return r.get("result", {}).get("result", {}).get("value")
        finally:
            ws.close()

    def _buscar(self):
        tabs = [t for t in requests.get(f"http://127.0.0.1:{self.puerto}/json", timeout=5).json()
                if t.get("type") == "page" and "tradingview.com/chart" in (t.get("url") or "")]
        # primero la pestaña que muestra MES (si hay), después cualquiera cuyo bróker conteste
        # 17-dic-2026 (Guillermo: "debería verla en la hoja de TV de MESH... no veo la entrada ahí"): TradingView ya no pone el
        # símbolo en el título de la pestaña (todas dicen "Live stock, index..."), así que el tablero de opciones caía en la del SPX.
        # Ahora se pregunta a cada pestaña qué símbolo tiene su gráfico activo.
        def es_mes(t):
            self.ws_url = t["webSocketDebuggerUrl"]
            try:
                s = self._eval("(() => { try { return TradingViewApi.activeChart().symbol() } catch (e) { return '' } })()") or ""
                return s.startswith(PREFIJO)
            except Exception:
                return "MES" in (t.get("title") or "")
        # 20-dic-2026 (Guillermo pasó TradingView a Tradovate y Discord data seguía en PAPER): cada pestaña tiene su propio bróker y
        # el vigilante se quedaba en una de Paper. Primero la de MES con un bróker real (no Paper), después MES con Paper, después el resto
        def broker(t):
            self.ws_url = t["webSocketDebuggerUrl"]
            try:
                return self._eval("(() => { try { const t = TradingViewApi.trading(); let b = t.activeBroker(); if (b && b.value) b = b.value(); return b && b.metainfo ? b.metainfo().title : '' } catch (e) { return '' } })()") or ""
            except Exception:
                return ""
        # 20-dic (botón de Discord data): solo las pestañas cuyo bróker es el elegido — 'real' = cualquiera que no sea Paper
        # (Tradovate), 'paper' = Paper Trading. Si no hay ninguna, el vigilante queda sin pestaña y no manda nada
        dest = self.leer_destino()
        info = []
        for t in tabs:
            b = broker(t)
            real = bool(b) and "paper" not in b.lower()
            if (dest == "real" and real) or (dest == "paper" and b and not real):
                info.append((0 if es_mes(t) else 1, t))
        tabs = [t for _, t in sorted(info, key=lambda x: x[0])]
        self.revisado = time.time()
        self.motivo_sin = None if tabs else ("REAL elegido, pero ninguna pestaña de TradingView tiene Tradovate conectado" if dest == "real"
                                             else "PAPER elegido, pero ninguna pestaña de TradingView está en Paper Trading")
        for t in tabs:
            self.ws_url = t["webSocketDebuggerUrl"]
            try:
                r = self._eval(JS_LEER % (BROKER, PREFIJO))
                if isinstance(r, dict) and "pos" in r:
                    return True
            except Exception:
                continue
        self.ws_url = None
        return False

    def leer_destino(self):
        """'paper' | 'real': lo elige el botón del aviso de cuenta en Discord data (GET /api/maestro/destino). Se pregunta cada 5 s."""
        if time.time() - getattr(self, "destino_t", 0) > 5:
            self.destino_t = time.time()
            try:
                d = requests.get(f"{URL}/api/maestro/destino", timeout=5).json().get("destino")
                if d in ("paper", "real"):
                    self.destino = d
            except Exception:
                pass
        return getattr(self, "destino", "real")

    def leer(self):
        # 20-dic: cada 30 s se vuelve a elegir la pestaña, por si Guillermo cambió de bróker (Paper ↔ Tradovate) en otra; y al instante
        # si cambió el destino en Discord data
        antes = getattr(self, "destino", None)
        if self.ws_url and (time.time() - getattr(self, "revisado", 0) > 30 or self.leer_destino() != antes):
            self.ws_url = None
        if not self.ws_url and not self._buscar():
            return {"error": getattr(self, "motivo_sin", None) or "TradingView sin bróker que conteste (¿abierto con el puerto de depuración?)"}
        try:
            r = self._eval(JS_LEER % (BROKER, PREFIJO))
        except Exception as e:
            self.ws_url = None
            return {"error": f"sin conexión con TradingView ({e})"}
        if not isinstance(r, dict) or "pos" not in r:
            self.ws_url = None
            return {"error": (r or {}).get("error", "respuesta rara de TradingView") if isinstance(r, dict) else "sin respuesta"}
        return r

    def accion(self, cuerpo):
        """Corre `cuerpo` (JS con `br` ya resuelto) y devuelve lo que retorne, o 'err …'."""
        js = "(async () => { try { %s %s } catch (e) { return 'err ' + (e && e.message || e); } })()" % (BROKER, cuerpo)
        return self._eval(js)

    def simbolo_mes(self):
        """El contrato de MES de algún gráfico abierto (MESH2027…), nunca el continuo."""
        try:
            for t in requests.get(f"http://127.0.0.1:{self.puerto}/json", timeout=5).json():
                if t.get("type") != "page" or "tradingview.com/chart" not in (t.get("url") or ""):
                    continue
                ws = websocket.create_connection(t["webSocketDebuggerUrl"], timeout=5, suppress_origin=True)
                try:
                    ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": "TradingViewApi.activeChart().symbol()", "returnByValue": True}}))
                    while True:
                        r = json.loads(ws.recv())
                        if r.get("id") == 1:
                            break
                finally:
                    ws.close()
                s = r.get("result", {}).get("result", {}).get("value") or ""
                if s.startswith(PREFIJO) and not s.endswith("!"):
                    return s
        except Exception:
            pass
        return None

    def cerrar_posicion(self, pos_id, sym, lado, qty):
        """13-dic: cierre pedido desde Discord data / ntfy. closePosition del bróker (cancela el bracket); si falla, a mercado al revés."""
        r = self.accion(f"return await br.closePosition('{pos_id}') ?? 'ok';")
        if isinstance(r, str) and r.startswith("err"):
            r = self.orden_mercado(sym, "V" if lado == "C" else "C", qty)
        return r

    def orden_mercado(self, sym, lado, qty):
        side = 1 if lado == "C" else -1
        return self.accion(f"return await br.placeOrder({{symbol: '{sym}', side: {side}, qty: {int(qty)}, type: 2}});")

    def brackets(self, pos_id, tp, sl):
        b = []
        if tp is not None:
            b.append(f"takeProfit: {tp}")
        if sl is not None:
            b.append(f"stopLoss: {sl}")
        return self.accion(f"return await br.editPositionBrackets('{pos_id}', {{{', '.join(b)}}}) ?? 'ok';")

    # 21-dic-2026 (Guillermo: "cuando muevo el stop loss o el take profit quedan como en gris y ya no puedo hacer nada en tv"):
    # Tradovate en TradingView NO acepta TP/SL sobre la posición (supportPositionBrackets: false). editPositionBrackets dibujaba las
    # líneas pero no creaba ninguna orden en Tradovate (la venta de 6 MES de las 7:13 pm quedó sin stop real), y al arrastrarlas
    # TradingView esperaba una respuesta que no llegaba. Con esos brókers el TP y el SL van como órdenes reales (stop + límite).
    def soporta_brackets_posicion(self):
        if os.environ.get("MAESTRO_FORZAR_ORDENES") == "1":
            return False
        r = self.accion("const m = br.metainfo ? br.metainfo() : {}; return !!((m.configFlags || {}).supportPositionBrackets);")
        return r is not False

    def stop(self, sym, lado_salida, qty, precio):
        side = 1 if lado_salida == "C" else -1
        return self.accion(f"return await br.placeOrder({{symbol: '{sym}', side: {side}, qty: {int(qty)}, type: 3, stopPrice: {precio}}});")

    def mover_orden(self, oid, lim=None, stop=None, qty=None):
        cambios = ", ".join(x for x in (f"limitPrice: {lim}" if lim is not None else "", f"stopPrice: {stop}" if stop is not None else "",
                                         f"qty: {int(qty)}" if qty is not None else "") if x)
        return self.accion(f"const o = ((await br.orders()) || []).find(x => x.id === '{oid}'); if (!o) return 'err no está';"
                           f" return await br.modifyOrder({{...o, {cambios}}}) ?? 'ok';")

    def orden_nueva(self, poner, filtro):
        """Pone una orden (poner = función) y devuelve (resultado, id de la orden nueva que cumple filtro), esperando hasta ~3 s."""
        antes = {o["id"] for o in self.leer().get("ord", [])}
        res = poner()
        for _ in range(12):
            nuevo = next((o for o in self.leer().get("ord", []) if o["id"] not in antes and filtro(o)), None)
            if nuevo:
                return res, nuevo["id"]
            time.sleep(0.25)
        return res, None

    def limite(self, sym, lado_salida, qty, precio):
        side = 1 if lado_salida == "C" else -1
        return self.accion(f"return await br.placeOrder({{symbol: '{sym}', side: {side}, qty: {int(qty)}, type: 1, limitPrice: {precio}}});")

    def mover_limite(self, o, precio):
        return self.accion(f"const o = ((await br.orders()) || []).find(x => x.id === '{o['id']}'); if (!o) return 'err no está';"
                           f" return await br.modifyOrder({{...o, limitPrice: {precio}}}) ?? 'ok';")

    def ejecuciones(self, sym, desde_ms):
        """Fills reales de TradingView desde `desde_ms` (precio, cantidad, lado): la pata MES de la hoja 3 en 1."""
        r = self.accion(f"const ex = (await br.executions('{sym}')) || []; return JSON.stringify(ex.filter(x => (x.time || 0) >= {int(desde_ms)})"
                        f".map(x => ({{precio: x.price, qty: x.qty, side: x.side, time: x.time}})));")
        try:
            return json.loads(r) if isinstance(r, str) and r.startswith("[") else []
        except Exception:
            return []

    def cancelar(self, oid):
        return self.accion(f"return await br.cancelOrder('{oid}') ?? 'ok';")

    def lineas(self, modo, q):
        return self._eval(JS_LINEAS % {"pre": PREFIJO, "modo": modo, "q": json.dumps(q, ensure_ascii=False)})

    def etiquetas(self, lista):
        return self._eval(JS_ETIQ_MES % {"pre": PREFIJO, "l": json.dumps(lista, ensure_ascii=False)})

    def estado_orden(self, oid):
        """28-dic: estado de una orden en TradingView por su id: 1 cancelada, 2 llena, 6 viva; None si no se sabe."""
        r = self.accion(f"const o = ((await br.orders()) || []).find(x => x.id === '{oid}'); return o ? o.status : null;")
        return r if isinstance(r, int) and not isinstance(r, bool) else None

    def tablero(self, filas, boton=None):
        return self._eval(JS_TABLERO % {"filas": json.dumps(filas, ensure_ascii=False), "boton": json.dumps(boton)})

    def velas_entrada(self, entradas):
        txt = ",".join(f"{int(e['t'] * 1000)}:{e['precio']}:{e['lado']}" for e in entradas if e.get("precio"))
        return self._eval_todas(JS_VELA % {"pre": PREFIJO, "txt": json.dumps(txt)})

    # 21-dic-2026 (Guillermo: "haz tú todo el proceso de cargar desde tradovate"): las ejecuciones de MES de cada pestaña conectada a
    # un bróker que no sea Paper (Tradovate), sin importar el destino elegido en Discord data. Van a la hoja «MFFU real».
    JS_FILLS = """(async () => { try {
      const t = TradingViewApi.trading(); let b = t.activeBroker(); if (b && b.value) b = b.value();
      if (!b || !b.metainfo) return null; const tit = b.metainfo().title || ''; if (!tit || /paper/i.test(tit)) return null;
      let acc = null; try { acc = String(b.currentAccount()) } catch (e) {}
      const syms = new Set(['%s']); try { (await b.positions() || []).forEach((p) => p.symbol && syms.add(p.symbol)) } catch (e) {}
      try { const s = TradingViewApi.activeChart().symbol(); if (/MES/.test(s) && !/1!$/.test(s)) syms.add(s) } catch (e) {}
      const out = [];
      for (const s of syms) { if (!/MES/.test(s)) continue; try { (await b.executions(s) || []).forEach((x) => out.push({ id: String(x.id), sim: x.symbolDisplayName || s.split(':').pop(), precio: x.price, qty: x.qty, side: x.side, time: x.time })) } catch (e) {} }
      return JSON.stringify({ broker: tit, cuenta: acc, fills: out });
    } catch (e) { return null } })()"""

    def fills_reales(self):
        sim = os.environ.get("MAESTRO_SIMBOLO_ORDEN", "CME_MINI:MESH2027")
        out = {}
        for t in requests.get(f"http://127.0.0.1:{self.puerto}/json", timeout=5).json():
            if t.get("type") != "page" or "tradingview.com/chart" not in (t.get("url") or ""):
                continue
            try:
                ws = websocket.create_connection(t["webSocketDebuggerUrl"], timeout=10, suppress_origin=True)
                try:
                    ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": self.JS_FILLS % sim, "returnByValue": True, "awaitPromise": True}}))
                    while True:
                        r = json.loads(ws.recv())
                        if r.get("id") == 1:
                            break
                finally:
                    ws.close()
                v = r.get("result", {}).get("result", {}).get("value")
                if v:
                    j = json.loads(v)
                    o = out.setdefault(j.get("cuenta") or "", {"broker": j.get("broker"), "fills": {}})
                    for f in j.get("fills") or []:
                        o["fills"][f["id"]] = f
            except Exception:
                continue
        return out

    def _eval_todas(self, js):
        """Corre `js` en TODAS las pestañas de gráfico (11-dic: la del bróker no siempre es la que tiene los gráficos de MES)."""
        out = []
        for t in requests.get(f"http://127.0.0.1:{self.puerto}/json", timeout=5).json():
            if t.get("type") != "page" or "tradingview.com/chart" not in (t.get("url") or ""):
                continue
            try:
                ws = websocket.create_connection(t["webSocketDebuggerUrl"], timeout=10, suppress_origin=True)
                try:
                    ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True}}))
                    while True:
                        r = json.loads(ws.recv())
                        if r.get("id") == 1:
                            break
                finally:
                    ws.close()
                v = r.get("result", {}).get("result", {}).get("value")
                if isinstance(v, dict) and v.get("n"):
                    out.append(v)
            except Exception:
                continue
        return {k: sum(int(v.get(k) or 0) for v in out) for k in ("n", "sinCampo", "cambio")}

    def senales(self, lista):
        txt = ",".join(f"{s['t']}:{s['lado']}:{s['tt']}:{1 if s['vale'] else 0}" for s in lista)
        return self._eval_todas(JS_SENALES % {"pre": PREFIJO, "txt": json.dumps(txt)})

    def confluencia(self, d):
        return self._eval_todas(JS_CONF % {"d": json.dumps(d)})   # en todas las pestañas de gráfico

    def confluencia_ciar(self, txt):
        return self._eval_todas(JS_CONF_CIAR % {"pre": PREFIJO, "txt": json.dumps(txt)})

    def boton_quitar(self):
        return self._eval("(() => { const f = window.__mQuitarOpc || 0; window.__mQuitarOpc = 0; return f; })()")

    def boton_cerrar(self):
        return self._eval("(() => { const f = window.__mCerrarOpc || 0; window.__mCerrarOpc = 0; return f; })()")


# ── Bitácora ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def bitacora(cuerpo, timeout=10):
    r = requests.post(f"{URL}/api/maestro/evento", json=cuerpo, headers={"x-clic-token": TOKEN}, timeout=timeout)
    try:
        return r.json()
    except Exception:
        return {"ok": False, "error": f"HTTP {r.status_code}"}


MOTIVOS = {"TP_LINEA_TV": "tocó el TP", "SL_LINEA_TV": "tocó el stop", "CIERRE_MANUAL_TV": "botón CERRAR OPCIONES",
           "CIERRE_MAESTRO_SEGURO": "seguro de las 3:30 pm"}


def opciones_bitacora(tp, sl):
    q = "&".join(f"{k}={v}" for k, v in (("tp", tp), ("sl", sl)) if v is not None)
    return requests.get(f"{URL}/api/maestro/opciones?{q}", timeout=8).json()


def pct_txt(x):
    return "" if x is None else f" ({x:+d} %)"


def usd(v, signo=True):
    if v is None:
        return "—"
    return f"{'+' if signo and v > 0 else '-' if v < 0 else ''}${abs(v):,.0f}"


# 28-dic-2026 (Guillermo: "pongamos: si cierras ya y pongamos un rango, es decir 2 valores 30 - 40 asi se que el cierre estaria
# entre esos dos valores"): el cuadro OPCIONES mostraba «P&L ahora» (a mitad de precio) y «Si cierras ya» (al natural) por
# separado. Ahora va una sola fila con los dos: el natural (cerrar ya a mercado) y el medio; el cierre real cae entre ambos (la
# escalera de salida empieza cerca del medio y baja hacia el natural). Verde si los dos ganan, rojo si los dos pierden, amarillo
# si uno de cada lado. Devuelve [texto, color].
def rango_cierre(natural, medio):
    vals = sorted(v for v in (natural, medio) if v is not None)
    if not vals:
        return ["—"]
    lo, hi = vals[0], vals[-1]
    color = "#26a69a" if lo >= 0 else "#ef5350" if hi < 0 else "#f5c242"
    return [usd(lo) if lo == hi else f"{usd(lo)} a {usd(hi)}", color]


def toast(titulo, texto):
    log.info("🔔 %s — %s", titulo, texto)


def ntfy(titulo, texto, prioridad=4):
    """Aviso al celular (tópico de la Bitácora). Nunca rompe el vigilante."""
    try:
        requests.post("https://ntfy.sh/bitacora_gcarvaja51", data=texto.encode("utf-8"), timeout=5,
                      headers={"Title": titulo.encode("utf-8"), "Priority": str(prioridad), "Tags": "warning"})
    except Exception as e:
        log.warning("ntfy: %s", e)


# ── El vigilante ───────────────────────────────────────────────────────────────────────────────────────────────────────
class Maestro:
    def __init__(self):
        self.tv = TV(PUERTO)
        self.pos = None            # {lado, qty, sym, id, avg}
        self.sis = {}              # niveles que puso el sistema en TV: {tp, sl, mitad, mitad_id}
        self.pedido = None         # último pedido de Discord data / ntfy ya puesto en TV (para atar su señal a la entrada)
        self.ult_latido = 0
        self.ult_sync = 0
        self.planos = 0
        self.err_tv = None
        self.ult_opc = 0
        self.ult_niv = None        # {tp, sl, lado}: el último TP / stop conocido (del bracket del MES o de las líneas de opciones)
        self.niv_env = None        # lo último que se le mandó a la Bitácora
        self.opc_modo = None       # 'etiqueta' | 'linea' | None (sin líneas)
        self.cerrada_vista = None  # (id, hasta): tablero del vertical recién cerrado, 15 min
        self.entradas = {}         # hora unix de cada entrada → (lado, precio) (para la vela fucsia del CIAR)
        self.ult_reg = 0
        self.ayer_cache = None     # 19-dic: (fecha de hoy, cuándo, señales de la sesión anterior)
        self.ult_sen = 0           # señales 15m / 5m de Discord data en el gráfico (cada 30 s)
        self.ult_voz = 0           # 19-dic: entradas del bot B dichas en voz alta (cada 15 s)
        self.voz_dichas = None     # claves ya dichas (None = primera lectura: lo que ya estaba no se dice)
        self.cola_voz = None       # 28-dic: los audios suenan uno detrás de otro (la de 15 y la de 5 min pueden salir juntas)
        self.sen_firma = None
        self.ult_conf = 0          # luces de confluencia en TradingView (cada 30 s)
        self.c_visto = None        # 16-dic: última vez que la Bitácora tenía abierta en C la posición de TV (None = todavía no la vio)
        self.c_vivo = False        # la Bitácora ya simuló la cuenta C (tras un despliegue tarda unos segundos)
        self.etiq_firma = None     # 28-dic: lo último que se dibujó de las etiquetas de ganancia / pérdida del MES (y cuándo)
        self.etiq_t = 0

    # niveles que TradingView tiene ahora en las órdenes de la posición
    def niveles_tv(self, ords, lado):
        sal = -1 if lado == "C" else 1
        if self.sis.get("modo") == "ordenes":   # 21-dic: Tradovate, TP y SL son órdenes sueltas con id conocido
            tp = next((o["lim"] for o in ords if o["id"] == self.sis.get("tp_id")), None)
            sl = next((o["stop"] for o in ords if o["id"] == self.sis.get("sl_id")), None)
        else:
            tp = next((o["lim"] for o in ords if o["pt"] == 2 and o["type"] == 1), None)
            sl = next((o["stop"] for o in ords if o["pt"] == 2 and o["type"] in (3, 4)), None)
        mi = next((o for o in ords if o["pt"] != 2 and o["type"] == 1 and o["side"] == sal and o["id"] == self.sis.get("mitad_id")), None)
        # 17-dic-2026 (Guillermo: "en discord data veo 3 contratos... en trading view sigo viendo los 6"): si no se alcanzó a leer el id
        # de la mitad al ponerla (orden None), la orden limit suelta de salida ES la mitad: se adopta. Sin esto la mitad de TV y la de
        # C no se sincronizaban (C cerró 3 a 7.252,25 mientras en TV la mitad estaba en 7.256,75).
        if mi is None and self.sis.get("mitad") is not None:
            sueltas = [o for o in ords if o["pt"] != 2 and o.get("pid") is None and o["type"] == 1 and o["side"] == sal
                       and o["id"] not in (self.sis.get("tp_id"), self.sis.get("sl_id"))]
            if len(sueltas) == 1:
                mi = sueltas[0]
                self.sis["mitad_id"] = mi["id"]
                log.info("   mitad adoptada en TV: orden %s a %s", mi["id"], mi["lim"])
        return tp, sl, mi

    # 13-dic-2026: hora del fill que abrió la posición (la última ejecución del lado de la posición en TV), en ms. Sin esto, C se
    # fechaba con la hora en que el vigilante la veía (ese día estuvo ciego: fill 19:28, registrada 19:34).
    def hora_fill(self, sym, lado):
        try:
            ex = self.tv.ejecuciones(sym, time.time() * 1000 - 20 * 3600000)
            ex = json.loads(ex) if isinstance(ex, str) else (ex or [])
            lado_n = 1 if lado == "C" else -1
            ts = [int(x["time"]) for x in ex if x.get("time") and int(x.get("side") or 0) == lado_n]
            return max(ts) if ts else None
        except Exception as e:
            log.warning("hora del fill: %s", e)
            return None

    def abrir(self, p):
        lado = "C" if p["side"] > 0 else "V"
        t0 = time.time()
        tf = self.hora_fill(p["sym"], lado)
        if tf and not (t0 * 1000 - 20 * 3600000 < tf <= t0 * 1000 + 5000):
            tf = None
        self.t_abrir = (tf or t0 * 1000) - 15000
        self.entradas[int((tf / 1000) if tf else t0)] = (lado, p["avg"])   # vela fucsia en el acto, en la vela del fill
        senal = None
        if self.pedido and self.pedido["lado"] == lado and time.time() - self.pedido["puesto"] < 30:
            senal = self.pedido.get("senal")
        self.pedido = None
        self.c_visto = None
        r = bitacora({"tipo": "abrir", "lado": lado, "contratos": int(p["qty"]), "precio": p["avg"], "senal": senal, **({"t": tf} if tf else {})})
        if tf and t0 * 1000 - tf > 90000:
            log.info("   entrada fechada con la hora del fill de TV: %s", time.strftime("%H:%M:%S", time.localtime(tf / 1000)))
        ms = int((time.time() - t0) * 1000)
        c = r.get("cuentaC") or {}
        toast(f"Clic maestro: {'COMPRA' if lado == 'C' else 'VENTA'} {int(p['qty'])} MES a {p['avg']}",
              f"cuenta C {'registrada' if c.get('ok') else 'NO: ' + str(c.get('error'))} · bitácora en {ms} ms (el vertical sale aparte)")
        n = r.get("niveles") or {}
        self.sis = {}
        if not r.get("ok") or not n:
            return
        if not self.tv.soporta_brackets_posicion():
            self.poner_salidas(p, lado, n)
            return
        res = self.tv.brackets(p["id"] or p["sym"], n.get("meta"), n.get("stop"))
        self.sis.update({"tp": n.get("meta"), "sl": n.get("stop")})
        log.info("   bracket TP %s / SL %s → %s", n.get("meta"), n.get("stop"), res)
        if n.get("mitad") is not None and n.get("mitadContratos"):
            antes = {o["id"] for o in self.tv.leer().get("ord", [])}
            res = self.tv.limite(p["sym"], "V" if lado == "C" else "C", n["mitadContratos"], n["mitad"])
            nuevo = None
            for _ in range(12):   # 17-dic: TV tarda en mostrar la orden nueva; se espera hasta ~3 s en vez de leer una sola vez
                nuevo = next((o for o in self.tv.leer().get("ord", []) if o["id"] not in antes and o["type"] == 1 and o["pt"] != 2), None)
                if nuevo:
                    break
                time.sleep(0.25)
            self.sis.update({"mitad": n["mitad"], "mitad_id": nuevo["id"] if nuevo else None, "mitad_q": n["mitadContratos"]})
            log.info("   mitad %s MES a %s → %s (orden %s)", n["mitadContratos"], n["mitad"], res, nuevo and nuevo["id"])

    def poner_salidas(self, p, lado, n):
        """21-dic: TP / SL / mitad como órdenes reales (brókers sin TP/SL de posición, p. ej. Tradovate). Stop por todos los
        contratos; mitad límite por mitadContratos; TP límite por el resto. ajustar_cantidades los corrige cuando la posición cambia."""
        sal, q = ("V" if lado == "C" else "C"), int(p["qty"])
        sal_n = -1 if lado == "C" else 1
        self.sis = {"modo": "ordenes", "tp": n.get("meta"), "sl": n.get("stop")}
        mq = int(n.get("mitadContratos") or 0) if n.get("mitad") is not None else 0
        if mq >= q:
            mq = 0
        if n.get("stop") is not None:
            res, oid = self.tv.orden_nueva(lambda: self.tv.stop(p["sym"], sal, q, n["stop"]), lambda o: o["type"] in (3, 4) and o["side"] == sal_n)
            self.sis["sl_id"] = oid
            log.info("   SL (orden stop) %s MES a %s → %s (orden %s)", q, n["stop"], res, oid)
        if mq:
            res, oid = self.tv.orden_nueva(lambda: self.tv.limite(p["sym"], sal, mq, n["mitad"]), lambda o: o["type"] == 1 and o["side"] == sal_n)
            self.sis.update({"mitad": n["mitad"], "mitad_id": oid, "mitad_q": mq})
            log.info("   mitad %s MES a %s → %s (orden %s)", mq, n["mitad"], res, oid)
        if n.get("meta") is not None:
            res, oid = self.tv.orden_nueva(lambda: self.tv.limite(p["sym"], sal, q - mq, n["meta"]),
                                           lambda o: o["type"] == 1 and o["side"] == sal_n and o["id"] != self.sis.get("mitad_id"))
            self.sis["tp_id"] = oid
            log.info("   TP (orden límite) %s MES a %s → %s (orden %s)", q - mq, n["meta"], res, oid)

    def ajustar_cantidades(self, ords, q):
        """21-dic (modo órdenes): la posición cambió (se llenó la mitad o se agregaron contratos) → stop por todo lo abierto y TP por lo
        abierto menos la mitad que siga pendiente. Si el TP o el stop no tienen nada que cubrir, se cancelan."""
        q = int(round(q))
        mitad_viva = next((o for o in ords if o["id"] == self.sis.get("mitad_id")), None)
        mq = int(mitad_viva["qty"]) if mitad_viva else 0
        if not mitad_viva:
            self.sis.pop("mitad_id", None)
        for clave, objetivo in (("sl_id", q), ("tp_id", q - mq)):
            o = next((x for x in ords if x["id"] == self.sis.get(clave)), None)
            if not o or int(o["qty"]) == objetivo:
                continue
            if objetivo <= 0:
                log.info("   %s sin contratos que cubrir: cancelar %s → %s", clave[:2].upper(), o["id"], self.tv.cancelar(o["id"]))
                self.sis.pop(clave, None)   # 28-dic: la canceló el vigilante, no Guillermo (revisar_borradas no la cuenta)
            else:
                log.info("   %s: %s → %s MES → %s", clave[:2].upper(), int(o["qty"]), objetivo, self.tv.mover_orden(o["id"], qty=objetivo))

    def revisar_borradas(self, ords):
        """28-dic (Guillermo: "borro el tp de mitad de contratos en tv y en discord data siguen apareciendo... en tv cambio la
        cantidad de contratos del limit y después vuelve y me pone la cantidad original"): lo que se borra en TradingView también se
        quita en C. Mitad cancelada → C sin mitad y, con Tradovate, el TP pasa a cubrir todos los contratos (lo que intentaba hacer a
        mano; su edición nunca llegó a Tradovate). TP cancelado (con Tradovate) → C sin TP, para que C no se cierre sola en un nivel
        que ya no existe y arrastre la posición real (la cierra a los 20 s). Se pregunta el estado de la orden por su id (1 =
        cancelada; una llena es 2 y no se toca) y solo con el stop vivo: sin stop, la posición se está cerrando y Tradovate cancela
        las demás solo. Si la Bitácora no contesta, bitacora() lanza y se reintenta en la vuelta siguiente."""
        vivas = {o["id"] for o in ords}
        ordenes = self.sis.get("modo") == "ordenes"
        if ordenes and self.sis.get("sl_id") not in vivas:
            return
        if not ordenes and not any(o["pt"] == 2 and o["type"] in (3, 4) for o in ords):
            return
        lado = self.pos["lado"]
        mid = self.sis.get("mitad_id")
        if mid and mid not in vivas and self.sis.get("mitad") is not None and self.tv.estado_orden(mid) == 1:
            r = bitacora({"tipo": "ajustar", "lado": lado, "quitarMitad": True})
            log.info("✂  mitad borrada en TV (orden %s) → C sin mitad → %s", mid, "ok" if r.get("ok") else r.get("error"))
            self.sis.pop("mitad_id", None)
            self.sis.pop("mitad_q", None)
            self.sis["mitad"] = None
            q = int(round(self.pos["qty"]))
            if ordenes:
                self.tp_por_todo(q)
            toast("Clic maestro: mitad borrada en TV", "la cuenta C tampoco tiene mitad" + (f"; el TP cubre los {q} MES" if ordenes else ""))
        tid = self.sis.get("tp_id")
        if ordenes and tid and tid not in vivas and self.sis.get("tp") is not None and self.tv.estado_orden(tid) == 1:
            r = bitacora({"tipo": "ajustar", "lado": lado, "meta": None})
            log.info("✂  TP borrado en TV (orden %s) → C sin TP → %s", tid, "ok" if r.get("ok") else r.get("error"))
            self.sis.pop("tp_id", None)
            self.sis["tp"] = None
            self.sis["tp_mano"] = True   # lo que hace Guillermo en TV manda: C no vuelve a poner el TP
            toast("Clic maestro: TP borrado en TV", "la cuenta C tampoco tiene TP: sale con el stop o a mano")

    def tp_por_todo(self, q):
        """28-dic: sin mitad, el TP de TradingView cubre todos los contratos (C cierra todo en el TP). Si TradingView no cambia la
        cantidad, se reemplaza la orden (cancelar y poner otra por todos al mismo precio), solo si el TP sigue vivo y la posición
        sigue igual."""
        tid = self.sis.get("tp_id")
        if not tid or q <= 0:
            return
        res = self.tv.mover_orden(tid, qty=q)
        d, o = {}, None
        for _ in range(8):
            time.sleep(0.25)
            d = self.tv.leer()
            o = next((x for x in (d.get("ord") or []) if x["id"] == tid), None)
            if o and int(o["qty"]) == q:
                log.info("   TP por todos: %s MES a %s → %s", q, o["lim"], res)
                return
        pos = (d.get("pos") or [None])[0]
        igual = pos is not None and int(round(pos["qty"])) == q and (pos["side"] > 0) == (self.pos["lado"] == "C")
        if not o or not igual:
            log.info("   TP por todos: no cambió (%s) y el TP ya no está o la posición cambió: no lo reemplazo", res)
            return
        log.info("   TP por todos: TradingView no cambió la cantidad (%s) → lo reemplazo", res)
        sal, sal_n = ("V", -1) if self.pos["lado"] == "C" else ("C", 1)
        log.info("   cancelar TP %s → %s", tid, self.tv.cancelar(tid))
        self.sis.pop("tp_id", None)
        res2, oid = self.tv.orden_nueva(lambda: self.tv.limite(self.pos["sym"], sal, q, o["lim"]),
                                        lambda x: x["type"] == 1 and x["side"] == sal_n)
        self.sis["tp_id"] = oid
        log.info("   TP nuevo %s MES a %s → %s (orden %s)", q, o["lim"], res2, oid)

    def etiquetas_mes(self, ords):
        """28-dic: cuánto da cada orden de salida del MES si se llena, desde el precio promedio de la posición y ya con comisiones
        (COMISION_LADO por contrato y lado), escrito en el gráfico (JS_ETIQ_MES). Con Tradovate el stop, la mitad y el TP; en Paper
        solo la mitad (TradingView ya muestra la de sus brackets). Sin posición (ords None) se borran. Solo se redibuja si algo
        cambió, o cada 30 s por si se recargó el gráfico."""
        lista = []
        if ords is not None and self.pos:
            dx, avg = (1 if self.pos["lado"] == "C" else -1), float(self.pos["avg"])

            def fila(k, nombre, oid, campo):
                o = next((x for x in ords if x["id"] == oid), None) if oid else None
                if not o or o.get(campo) is None:
                    return
                q, px = int(o["qty"]), float(o[campo])
                pnl = dx * (px - avg) * q * USD_PUNTO - q * 2 * COMISION_LADO
                lista.append({"k": k, "tag": f"MES · {nombre} ", "precio": px, "texto": f"MES · {nombre} {q} → {usd(pnl)}",
                              "color": "#26a69a" if pnl >= 0 else "#ef5350"})
            if self.sis.get("modo") == "ordenes":
                fila("sl", "SL", self.sis.get("sl_id"), "stop")
                fila("tp", "TP", self.sis.get("tp_id"), "lim")
            fila("mi", "½", self.sis.get("mitad_id"), "lim")
        firma = json.dumps(lista, sort_keys=True, ensure_ascii=False)
        if firma == self.etiq_firma and time.time() - self.etiq_t < 30:
            return
        self.etiq_t = time.time()
        r = self.tv.etiquetas(lista)
        if isinstance(r, dict) and r.get("error"):
            log.warning("etiquetas del MES: %s", r["error"])
            return
        self.etiq_firma = firma

    def sincronizar(self, ords):
        """TV ↔ C: lo que movió Guillermo en TV va a C; lo que movió C (stop que sigue, ajustes en Discord data) va a TV."""
        lado = self.pos["lado"]
        self.revisar_borradas(ords)
        tp_tv, sl_tv, mi_tv = self.niveles_tv(ords, lado)
        aj = {}
        if tp_tv is not None and self.sis.get("tp") is not None and abs(tp_tv - self.sis["tp"]) >= TICK / 2:
            aj["meta"] = tick(tp_tv)
        if sl_tv is not None and self.sis.get("sl") is not None and abs(sl_tv - self.sis["sl"]) >= TICK / 2:
            aj["stop"] = tick(sl_tv)
        if mi_tv and self.sis.get("mitad") is not None and abs(mi_tv["lim"] - self.sis["mitad"]) >= TICK / 2:
            aj["mitad"] = tick(mi_tv["lim"])
        if aj:
            # 21-dic (Guillermo: "movi el stop loss y en tv se bloquea la posicion"): el vigilante movía el stop de TV cada vez que el
            # stop de C seguía al precio y chocaba con el arrastre de Guillermo. Lo que él mueve en TV manda: C toma ese nivel fijo (no
            # sigue más el precio) y el vigilante deja de mover ese nivel en TV en esta operación.
            if "stop" in aj:
                self.sis["sl_mano"] = True
            if "meta" in aj:
                self.sis["tp_mano"] = True
            r = bitacora({"tipo": "ajustar", "lado": lado, **aj, **({"fijo": True} if "stop" in aj else {})})
            log.info("   TV → C %s → %s", aj, "ok" if r.get("ok") else r.get("error"))
            if r.get("ok"):
                self.sis.update({"tp": aj.get("meta", self.sis.get("tp")), "sl": aj.get("stop", self.sis.get("sl")), "mitad": aj.get("mitad", self.sis.get("mitad"))})
            return
        # C → TV (cada 2 s): el stop que sigue al precio y lo que se haya arrastrado en Discord data
        c = next((a for a in (self.abiertas or []) if a["lado"] == lado), None)
        if not c:
            return
        tp_c, sl_c = c.get("meta"), c.get("stop")
        if self.sis.get("sl_mano"):
            sl_c = self.sis.get("sl")
        if self.sis.get("tp_mano"):
            tp_c = self.sis.get("tp")
        if (sl_c is not None and self.sis.get("sl") is not None and abs(sl_c - self.sis["sl"]) >= TICK / 2) or \
           (tp_c is not None and self.sis.get("tp") is not None and abs(tp_c - self.sis["tp"]) >= TICK / 2):
            if self.sis.get("modo") == "ordenes":
                res = []
                if tp_c is not None and self.sis.get("tp_id") and abs(tp_c - (self.sis.get("tp") or 0)) >= TICK / 2:
                    res.append(self.tv.mover_orden(self.sis["tp_id"], lim=tp_c))
                if sl_c is not None and self.sis.get("sl_id") and abs(sl_c - (self.sis.get("sl") or 0)) >= TICK / 2:
                    res.append(self.tv.mover_orden(self.sis["sl_id"], stop=sl_c))
            else:
                res = self.tv.brackets(self.pos["id"] or self.pos["sym"], tp_c, sl_c)
            log.info("   C → TV TP %s / SL %s → %s", tp_c, sl_c, res)
            self.sis.update({"tp": tp_c, "sl": sl_c})
        mi_c = c.get("mitad")
        if mi_tv and mi_c is not None and abs(mi_c - mi_tv["lim"]) >= TICK / 2:
            res = self.tv.mover_limite(mi_tv, mi_c)
            log.info("   C → TV mitad %s → %s", mi_c, res)
            self.sis["mitad"] = mi_c

    def cerrar(self):
        lado = self.pos["lado"]
        fills = self.tv.ejecuciones(self.pos["sym"], getattr(self, "t_abrir", time.time() * 1000 - 3600000))
        r = bitacora({"tipo": "cerrar", "lado": lado, "fills": fills})
        toast("Clic maestro: plano en TradingView", "cuenta C " + ("cerrada" if r.get("ok") and not r.get("nada") else "ya estaba cerrada" if r.get("nada") else "NO: " + str(r.get("error"))))
        if self.sis.get("mitad_id"):
            # 21-dic: solo si sigue viva (Tradovate ya la cancela al quedar plano y TradingView mostraba «Failed to cancel order: too late»)
            if any(o["id"] == self.sis["mitad_id"] for o in (self.tv.leer().get("ord") or [])):
                log.info("   cancelar mitad → %s", self.tv.cancelar(self.sis["mitad_id"]))
        # 18-dic (Guillermo: "hice cierre en discord data... pero siguió abierta la posición en trading view"): los 6 se cerraron a
        # las 10:25:02 y la limit de la mitad (3 a 7.310,50), que no va atada a la posición, se llenó un segundo después → corto 3.
        # Si en los 15 s siguientes aparece una posición del lado de la salida y del tamaño de la mitad, es esa orden huérfana.
        if self.sis.get("mitad_q"):
            self.huerfana = {"lado": "V" if lado == "C" else "C", "qty": self.sis["mitad_q"], "hasta": time.time() + 15, "cerrando": False}
        self.sis = {}
        self.c_visto = None
        self.barrer()
        self.barrer_hasta = time.time() + 15     # y otra vez en las próximas lecturas planas, por si TV tarda en mostrarla

    def cancelar_sueltas(self, ords, motivo):
        """18-dic: antes de cerrar la posición se cancelan las órdenes sueltas (la mitad): si no, se llenan después del cierre."""
        for o in ords or []:
            if o.get("pid") is None:
                log.info("   %s: cancelar orden suelta %s %s MES %s → %s", motivo, "compra" if o.get("side", 0) > 0 else "venta", o.get("qty"),
                         o.get("lim") if o.get("lim") is not None else o.get("stop"), self.tv.cancelar(o["id"]))
        self.sis.pop("mitad_id", None)
        self.sis.pop("mitad_q", None)
        self.sis.pop("tp_id", None)   # 28-dic: las cancela el vigilante antes de cerrar: revisar_borradas no las cuenta como borradas
        self.sis.pop("sl_id", None)

    def barrer(self):
        """11-dic (Guillermo: "cuando cierro la posición en MES, se queda abierta la orden limit de cierre de 3 contratos... al cerrar
        se cierra todo"): plano en MES = se cancelan las órdenes sueltas que queden (la de la mitad u otra limit/stop sin posición madre).
        Antes solo se cancelaba la mitad por su id, y ese id a veces no se alcanzaba a leer al ponerla (orden None)."""
        d = self.tv.leer()
        if d.get("error") or d.get("pos"):
            return 0
        n = 0
        for o in d.get("ord", []):
            if o.get("pid") is None:
                log.info("   plano: cancelar orden suelta %s %s MES %s → %s", "compra" if o.get("side", 0) > 0 else "venta", o.get("qty"),
                         o.get("lim") if o.get("lim") is not None else o.get("stop"), self.tv.cancelar(o["id"]))
                n += 1
        return n

    # ── Opciones: un solo TP y un solo stop para el MES y el vertical (10-dic, noche) ──────────────────────────────────────
    def opciones(self, d):
        p = d["pos"][0] if d["pos"] else None
        if p:
            lado = "C" if p["side"] > 0 else "V"
            tp, sl, _ = self.niveles_tv(d["ord"], lado)
            if tp is not None or sl is not None:
                self.ult_niv = {"tp": tp, "sl": sl, "lado": lado}
            modo = "etiqueta"
        else:
            modo = "linea"
        n = self.ult_niv or {}
        try:
            r = opciones_bitacora(n.get("tp"), n.get("sl"))
        except Exception as e:
            log.debug("opciones: %s", e)
            return
        t = r.get("trade")
        if not self.ult_niv and r.get("niveles"):          # el vigilante arrancó con el vertical ya abierto
            self.ult_niv = {k: r["niveles"].get(k) for k in ("tp", "sl", "lado")}
            n = self.ult_niv
        abierta = bool(t and r.get("abierta"))
        if not abierta and not p:
            if self.opc_modo:
                self.tv.lineas("borrar", {"tp": None, "sl": None})
                self.opc_modo = None
                self.ult_niv = None
            if t and t.get("cerradaEn"):
                if not self.cerrada_vista or self.cerrada_vista[0] != t["id"]:
                    # 14-dic: los 15 min se cuentan desde la hora real del cierre, no desde que el vigilante lo ve
                    # (antes, reiniciar el vigilante volvía a mostrar 15 min un cierre viejo)
                    try:
                        fin = datetime.fromisoformat(t["cerradaEn"].replace("Z", "+00:00")).timestamp() + 15 * 60
                    except Exception:
                        fin = time.time() + 15 * 60
                    self.cerrada_vista = (t["id"], fin)
                    if time.time() < fin:
                        log.info("📕 Opciones cerradas: %s %s → %s (%s)", t["estructura"], t["strikes"], usd(t.get("pnl")), t.get("motivo"))
                if self.tv.boton_quitar():
                    self.cerrada_vista = (t["id"], 0)
                    log.info("   resumen del vertical cerrado: QUITAR desde TV")
                if time.time() < self.cerrada_vista[1]:
                    self.tv.tablero([[f"OPCIONES · {t['estructura']} {t['strikes']}"],
                                     ["Cerrada", f"{usd(t.get('pnl'))}{pct_txt(t.get('pct'))}", "#26a69a" if (t.get("pnl") or 0) >= 0 else "#ef5350"],
                                     ["Motivo", MOTIVOS.get(t.get("motivo"), t.get("motivo") or "—")]], "QUITAR")
                    return
            self.tv.tablero(None)
            return
        # el TP / stop vigentes también son los del vertical: a la Bitácora cada vez que cambian
        if n.get("lado") and (n.get("tp") is not None or n.get("sl") is not None):
            clave = (n.get("tp"), n.get("sl"), n.get("lado"))
            if clave != self.niv_env:
                rr = bitacora({"tipo": "niveles", "lado": n["lado"], "tp": n.get("tp"), "sl": n.get("sl")}, timeout=5)
                if rr.get("ok"):
                    self.niv_env = clave
                    log.info("   niveles de las opciones: TP %s / SL %s%s", n.get("tp"), n.get("sl"), " (pendiente: el vertical aún no abre)" if rr.get("pendiente") else "")
        if not abierta:                          # MES abierto sin vertical (todavía no abre, o ya se cerró con el botón)
            if self.opc_modo:
                self.tv.lineas("borrar", {"tp": None, "sl": None})
                self.opc_modo = None
            self.tv.tablero(None)
            return
        # líneas / etiquetas con el estimado de las opciones en cada nivel
        if modo != self.opc_modo:
            self.tv.lineas("borrar", {"tp": None, "sl": None})
            self.opc_modo = modo
        def txt(k, e):
            nom = "OPC TP" if k == "tp" else "OPC SL"
            return f"{nom} ≈ {usd(e['pnl'])}{pct_txt(e.get('pct'))}" if e else nom
        q = {}
        for k, color in (("tp", "#26a69a"), ("sl", "#ef5350")):
            if n.get(k) is not None:
                q[k] = {"precio": n[k], "texto": txt(k, r.get(k)), "color": color}
            else:
                q[k] = None
        res = self.tv.lineas(modo, q)
        if modo == "linea" and isinstance(res, dict) and not res.get("error"):
            mov = {k: res.get(k) for k in ("tp", "sl") if res.get(k) is not None and n.get(k) is not None and abs(res[k] - n[k]) >= TICK / 2}
            if mov:
                self.ult_niv = {**n, **mov}
                log.info("   línea de opciones movida en TV: %s", mov)
        # tablero
        cred = "crédito" if t["credito"] else "débito"
        filas = [[f"OPCIONES · {t['estructura']} {t['strikes']}"],
                 ["Entrada", f"{cred} {t['prima']:.2f} × {t['contratos']}"],
                 ["Si cierras ya", *rango_cierre(t.get("pnlNatural"), t.get("pnl"))]]
        for k, nom in (("tp", "En el TP"), ("sl", "En el stop")):
            e = r.get(k)
            if e:
                filas.append([f"{nom} {e['mes']:.2f}", f"≈ {usd(e['pnl'])}", "#26a69a" if e["pnl"] >= 0 else "#ef5350"])
        filas.append(["Delta · abierta", f"{t['delta'] if t.get('delta') is not None else '—'} · {r.get('minutos', 0)} min"])
        filas.append(["MES abierto" if p else "MES", "sí" if p else "cerrado: rigen las líneas de opciones"])
        self.tv.tablero(filas, None if t.get("cierrePedido") else "CERRAR OPCIONES")
        if self.tv.boton_cerrar():
            rr = requests.post(f"{URL}/api/maestro/cerrar-opciones", json={}, headers={"x-clic-token": TOKEN}, timeout=20)
            try:
                rr = rr.json()
            except Exception:
                rr = {"ok": False, "error": f"HTTP {rr.status_code}"}
            log.info("🖱  CERRAR OPCIONES → %s", "ok" if rr.get("ok") else rr.get("error"))

    def velas(self, ahora):
        # las entradas de las últimas 20 h salen del registro 3 en 1 (así sobreviven a un reinicio del vigilante)
        if ahora - self.ult_reg >= 30:
            self.ult_reg = ahora
            try:
                from datetime import datetime
                for f in requests.get(f"{URL}/api/maestro/registro", timeout=8).json().get("filas", []):
                    if f.get("abierto"):
                        t = int(datetime.fromisoformat(f["abierto"].replace("Z", "+00:00")).timestamp())
                        self.entradas[t] = (f.get("lado"), f.get("precio"))
            except Exception as e:
                log.debug("registro: %s", e)
        # las del registro reemplazan a la anotada en el acto (misma entrada, ~1 s después): se descarta la local si hay una a < 30 s
        ts = sorted(self.entradas)
        self.entradas = {t: v for k, (t, v) in enumerate(sorted(self.entradas.items()))
                         if ahora - t < 20 * 3600 and not (k + 1 < len(ts) and ts[k + 1] - t < 30)}
        # cada 10 s si no cambió (11-dic: ahora se escribe en todas las pestañas); en el acto si hay una entrada nueva
        firma = json.dumps(sorted(self.entradas.items()))
        if firma == getattr(self, "vela_firma", None) and ahora - getattr(self, "ult_vela", 0) < 10:
            return
        self.vela_firma, self.ult_vela = firma, ahora
        self.tv.velas_entrada([{"t": t, "lado": v[0], "precio": v[1]} for t, v in sorted(self.entradas.items())])

    def confluencia(self, ahora):
        # cada 30 s: las luces COMPRA / VENTA de la confluencia (las del botón Confluencia de Discord data) en TradingView
        if ahora - self.ult_conf < 30:
            return
        self.ult_conf = ahora
        o = requests.get(f"{URL}/api/semaforo-conf", timeout=20).json()
        d = None
        if o.get("ok"):
            nom = {"V": "alcista", "R": "bajista", "B": "lateral"}
            det = " · ".join(f"{f['pl']}: {nom.get(f['c'], 'sin dato') if f['vota'] else 'sin dato / viejo'}" for f in o.get("filas") or [])
            d = {"nV": o.get("nV", 0), "nR": o.get("nR", 0), "hora": o.get("hora", ""), "detalle": f"{o.get('veredicto')} · {det}"}
            # la hora va sin «:» (el CIAR separa los campos con «:»): 16:02 → 16h02
            # 22-dic: fuera del horario de NY llega solo la acción de precio del MES (soloPrecio): se dibuja con su rótulo
            hora_txt = str(o.get('hora', '')).replace(':', 'h') + (" · solo acción precio MES" if o.get('soloPrecio') else "")
            txt = f"{o.get('nV', 0)}:{o.get('nR', 0)}:{hora_txt}:{1 if (o.get('vivo') or o.get('soloPrecio')) else 0}"
            r = self.tv.confluencia_ciar(txt)   # la tabla del CIAR (se ve en el PC y en el celular)
            if txt != getattr(self, "conf_firma", None):
                log.info("   confluencia → CIAR: %s (%s)", txt, r)
                self.conf_firma = txt
        # el cuadro HTML encima de TV queda retirado: las luces van en el CIAR (lo borra si quedó)
        self.tv.confluencia(None)

    def senales(self, ahora):
        # cada 30 s: las señales de la sesión al campo «Señales DD» del CIAR
        if ahora - self.ult_sen < 30:
            return
        self.ult_sen = ahora
        o = requests.get(f"{URL}/api/mes", timeout=20).json()
        # 19-dic (Guillermo: "miremos las señales del día anterior en TV, solo un día atrás"): también las de la última sesión
        # con señales antes de la de hoy (el sábado/domingo, las del viernes). Se piden cada 10 min: ya no cambian.
        lista = self.senales_de(o) + self.senales_ayer(o.get("fecha"), ahora)
        # se escribe cada 30 s aunque no cambie (el JS solo toca el CIAR si el campo es distinto: sobrevive a una recarga de TV)
        r = self.tv.senales(lista)
        firma = json.dumps(lista)
        if firma != self.sen_firma:
            log.info("   señales Discord data → CIAR: %s (%s)", len(lista), r)
        self.sen_firma = firma

    def voz_bot_b(self, ahora):
        # 19-dic (Guillermo: "que me hable y me diga... entrada quince dos / entrada cinco dos... cuando el bot B entre"): cada 15 s
        # pregunta a la Bitácora las entradas de hoy de la cuenta B (demo) y dice en voz alta las nuevas. Solo aviso: no manda órdenes.
        # El audio está en scripts/avisos/ (voz en español generada una vez; Windows no trae voz en español instalada).
        if ahora - self.ult_voz < 15:
            return
        self.ult_voz = ahora
        o = requests.get(f"{URL}/api/fondeo-demo/entradas-b", timeout=15).json()
        # 28-dic (Guillermo: "en la sesion de asia y de londres me envie un audio con las senales de 5 min y 15 min primera senal...
        # similar a lo que pasa en NY"): la misma respuesta trae `senales`, las de noche de Asia y Londres (ver src/avisos_noche.js)
        senales = o.get("senales") or []
        claves = {e["clave"] for e in (o.get("entradas") or []) + senales}
        if self.voz_dichas is None:
            self.voz_dichas = claves
            return
        for e in o.get("entradas") or []:
            if e["clave"] in self.voz_dichas:
                continue
            self.voz_dichas.add(e["clave"])
            log.info("🔊 %s · %s", e["frase"], e.get("texto"))
            # 19-dic: voz de hombre, «Trade (treid) alcista/bajista, bot entrando en señal quince/cinco dos», con pausa en la coma
            # 28-dic: el audio dice el activo («Trade alcista en MES, bot entrando en señal quince dos»)
            self.decir(Path(__file__).parent / "avisos" / f"entrada_{'alcista' if e.get('lado') == 'C' else 'bajista'}_{'quince' if e.get('tt') == 15 else 'cinco'}.wav")
        # 28-dic: señales de noche (Asia y Londres) → «Trade alcista en MES, señal quince dos». Una de hace más de 10 min (velas
        # atrasadas, por ejemplo) se anota sin decirla.
        for e in senales:
            if e["clave"] in self.voz_dichas:
                continue
            self.voz_dichas.add(e["clave"])
            if not e.get("reciente", True) or not re.fullmatch(r"[a-z0-9_]+", str(e.get("audio") or "")):
                continue
            log.info("🔊 %s · %s", e.get("frase"), e.get("texto"))
            self.decir(Path(__file__).parent / "avisos" / f"{e['audio']}.wav")

    def decir(self, wav):
        # 28-dic: con SND_ASYNC un audio corta al que está sonando; si la de 15 y la de 5 min salen en el mismo minuto se oía solo la
        # última. Ahora van a una cola que un hilo aparte dice en orden, sin frenar la vuelta del vigilante.
        if not Path(wav).exists():
            log.warning("no está el audio %s", Path(wav).name)
            return
        if self.cola_voz is None:
            self.cola_voz = queue.Queue()

            def hablar():
                while True:
                    w = self.cola_voz.get()
                    try:
                        import winsound
                        winsound.PlaySound(str(w), winsound.SND_FILENAME)
                    except Exception as ex:
                        log.warning("no pude reproducir %s: %s", Path(w).name, ex)

            threading.Thread(target=hablar, daemon=True, name="voz").start()
        self.cola_voz.put(str(wav))

    def senales_ayer(self, fecha, ahora):
        if not fecha:
            return []
        if self.ayer_cache and self.ayer_cache[0] == fecha and ahora - self.ayer_cache[1] < 600:
            return self.ayer_cache[2]
        out = []
        d = date.fromisoformat(fecha)
        for _ in range(6):   # hacia atrás hasta dar con una sesión que tenga señales (fines de semana y feriados no tienen)
            d -= timedelta(days=1)
            try:
                o = requests.get(f"{URL}/api/mes", params={"fecha": d.isoformat()}, timeout=20).json()
            except Exception:
                return self.ayer_cache[2] if self.ayer_cache else []
            out = self.senales_de(o)
            if out:
                break
        self.ayer_cache = (fecha, ahora, out)
        return out

    @staticmethod
    def senales_de(o):
        velas, lista = o.get("velas") or [], []
        for s in o.get("senales") or []:
            if s.get("madura"):
                continue
            prev = [v for v in velas if v[5] < s["ms"]]      # la vela del minuto de la señal (como el precio que da /api/mes)
            if not prev:
                continue
            v = prev[-1]
            vale = not s.get("ventana") and (not s.get("noche") or (s.get("pasaA") if s["tt"] == 15 else s.get("pasaB")))
            lista.append({"t": int(v[0]), "lado": s["lado"], "tt": s["tt"], "vale": bool(vale)})
        return lista

    def vuelta(self):
        ahora = time.time()
        # 27-dic (Guillermo: "arreglalo"): el aviso de voz de las entradas de B ya no depende de TradingView. Antes corría después de
        # leer TV y se callaba si TV no contestaba o faltaba el bróker elegido: el 24-dic desde las 10:25 no sonaron las entradas de
        # las 11:12 y 12:18, y del 25 al 27-dic tampoco (TV abierto sin el puerto 9223). Ahora va primero, con su propio intento.
        try:
            self.voz_bot_b(ahora)
        except Exception as e:
            log.debug("voz bot B: %s", e)
        # 21-dic: cada 60 s, las ejecuciones de Tradovate → hoja «MFFU real» (no depende del destino ni de la pestaña elegida)
        if ahora - getattr(self, "ult_fills_real", 0) >= 60:
            self.ult_fills_real = ahora
            try:
                for cuenta, o in self.tv.fills_reales().items():
                    if o["fills"]:
                        r = bitacora({"tipo": "fills_real", "cuenta": cuenta, "broker": o["broker"], "fills": list(o["fills"].values())}, timeout=10)
                        if r.get("nuevos"):
                            log.info("🏦 MFFU real: %s operación(es) nueva(s) de %s %s → hoja MFFU real", r["nuevos"], o["broker"], cuenta)
            except Exception as e:
                log.warning("MFFU real: no pude leer las ejecuciones de Tradovate (%s)", e)
        d = self.tv.leer()
        if d.get("error"):
            if d["error"] != self.err_tv:
                log.warning("TradingView: %s", d["error"])
            self.err_tv = d["error"]
            self.sin_tv(d["error"])
            if ahora - getattr(self, "ult_estado_tv", 0) >= 5:   # 20-dic: que Discord data diga por qué (no consume pedidos)
                self.ult_estado_tv = ahora
                try:
                    bitacora({"tipo": "estado_tv", "info": {"error": d["error"]}}, timeout=5)
                except Exception:
                    pass
            return
        if self.err_tv:
            log.info("TradingView conectado (%s)", d.get("cuenta"))
            self.err_tv = None
        self.con_tv()
        # latido + pedidos de Discord data / ntfy (cada 2 s)
        if ahora - self.ult_latido >= 2:
            self.ult_latido = ahora
            try:
                r = bitacora({"tipo": "latido", "info": {"cuenta": d.get("cuenta"), "posicion": self.pos and f"{self.pos['lado']} {self.pos['qty']} @ {self.pos['avg']}"}}, timeout=5)
                self.abiertas = r.get("abiertas") or []
                self.c_vivo = bool(r.get("cVivo"))
                for pd in r.get("pedidos") or []:
                    # el Paper Trading NO acepta el continuo (MES1!): hace falta el contrato. Primero el de la posición abierta; si
                    # no, el del gráfico de MES abierto; si no, MAESTRO_SIMBOLO_ORDEN (el vigente desde el 10-dic: MESH2027).
                    sym = (d["pos"][0]["sym"] if d["pos"] else None) or self.tv.simbolo_mes() or os.environ.get("MAESTRO_SIMBOLO_ORDEN", "CME_MINI:MESH2027")
                    if pd.get("accion") == "cerrar":   # 13-dic: cierre hecho en Discord data / ntfy → plano en TV (y el plano cierra C)
                        pp = d["pos"][0] if d["pos"] else None
                        if pp and ("C" if pp["side"] > 0 else "V") == pd["lado"]:
                            self.cancelar_sueltas(d.get("ord"), "antes del cierre pedido")
                            res = self.tv.cerrar_posicion(pp.get("id") or pp["sym"], pp["sym"], pd["lado"], pp["qty"])
                            toast(f"Pedido de Discord data / ntfy: CERRAR {int(pp['qty'])} MES", f"en TV → {res}")
                        else:
                            r2 = bitacora({"tipo": "cerrar", "lado": pd["lado"], "fills": []})   # TV ya estaba plano: que C cierre igual
                            toast("Pedido de cierre: TV ya estaba plano", "cuenta C " + ("cerrada" if r2.get("ok") and not r2.get("nada") else str(r2.get("error") or "ya cerrada")))
                        continue
                    res = self.tv.orden_mercado(sym, pd["lado"], pd["contratos"])
                    self.pedido = {**pd, "puesto": time.time()}
                    toast(f"Pedido de {'Discord data / ntfy'}: {'COMPRA' if pd['lado'] == 'C' else 'VENTA'} {pd['contratos']} MES", f"orden a mercado en TV → {res}")
            except Exception as e:
                log.warning("bitácora sin respuesta (%s)", e)
        p = d["pos"][0] if d["pos"] else None
        if p:
            self.planos = 0
            lado = "C" if p["side"] > 0 else "V"
            if not self.pos or self.pos["lado"] != lado:
                if self.pos:                      # dio vuelta: cierra la anterior
                    self.cerrar()
                    self.pos = None
                h = getattr(self, "huerfana", None)
                pedido_reciente = self.pedido and time.time() - self.pedido.get("puesto", 0) < 15
                if h and time.time() < h["hasta"] and lado == h["lado"] and abs(p["qty"] - h["qty"]) < 0.5 and not pedido_reciente:
                    if not h["cerrando"]:
                        h["cerrando"] = True
                        self.cancelar_sueltas(d.get("ord"), "mitad huérfana")
                        res = self.tv.cerrar_posicion(p.get("id") or p["sym"], p["sym"], lado, p["qty"])
                        log.info("🔔 mitad huérfana: %s %s MES a %s tras el cierre — la cierro en TV y no va a C → %s", lado, int(p["qty"]), p["avg"], res)
                        toast("Clic maestro: mitad huérfana", f"la orden de la mitad se llenó después del cierre ({int(p['qty'])} MES); cerrada en TV, no cuenta en C")
                        ntfy("Clic maestro: mitad huérfana", f"Tras el cierre se llenó la orden de la mitad ({int(p['qty'])} MES). La cerré en TradingView; no entra a la cuenta C.", 4)
                    return
                self.pos = {"lado": lado, "qty": p["qty"], "sym": p["sym"], "id": p.get("id"), "avg": p["avg"]}
                self.abrir(p)
            else:
                viejo_q, viejo_avg = self.pos["qty"], self.pos["avg"]
                self.pos.update({"qty": p["qty"], "avg": p["avg"]})
                # 16-dic (Guillermo sumó 6 MES a mano a la compra de las 12:47 y la cuenta C nunca se enteró): si la posición CRECE
                # del mismo lado, los contratos nuevos entran a C como otra pata de la misma operación, al precio de su fill
                if p["qty"] > viejo_q + 0.5:
                    n = int(round(p["qty"] - viejo_q))
                    px = tick((p["avg"] * p["qty"] - viejo_avg * viejo_q) / n)
                    r = bitacora({"tipo": "agregar", "lado": lado, "contratos": n, "precio": px})
                    log.info("   +%s MES agregados en TV a %s → C %s", n, px, "ok" if r.get("ok") else r.get("error"))
                    toast(f"Clic maestro: +{n} MES a {px}", "cuenta C " + ("los suma a la operación" if r.get("ok") else "NO: " + str(r.get("error"))))
                # 16-dic (la compra de las 12:47 la cerró el tope diario de C a la 1:00 pm y en TV siguió abierta 47 min): si la
                # cuenta C cerró sola (tope, stop o meta) y TV sigue con la posición, se cierra en TV. 20 s sin verla en C, y solo si
                # la Bitácora ya la había visto y tiene la cuenta C simulada (tras un despliegue la lista llega vacía unos segundos).
                if any(a.get("lado") == lado for a in (self.abiertas or [])):
                    self.c_visto = ahora
                elif self.c_visto and self.c_vivo and ahora - self.c_visto > 20 and ahora - self.ult_latido < 3:
                    self.cancelar_sueltas(d.get("ord"), "antes de cerrar en TV")
                    res = self.tv.cerrar_posicion(self.pos.get("id") or self.pos["sym"], self.pos["sym"], lado, p["qty"])
                    log.info("🔔 la cuenta C cerró sola: plano en TV (%s MES) → %s", int(p["qty"]), res)
                    toast("Clic maestro: la cuenta C cerró sola", f"cierro {int(p['qty'])} MES en TV → {res}")
                    ntfy("Clic maestro: C cerró sola", f"La cuenta C cerró la posición (tope, stop o meta); cerré {int(p['qty'])} MES en TradingView.", 4)
                    self.c_visto = None
                if self.sis.get("modo") == "ordenes" and abs(p["qty"] - viejo_q) >= 0.5:
                    self.ajustar_cantidades(d["ord"], p["qty"])
                if ahora - self.ult_sync >= 2:
                    self.ult_sync = ahora
                    self.sincronizar(d["ord"])
                    self.etiquetas_mes(d["ord"])
        elif self.pos:
            self.planos += 1
            if self.planos >= 2:                  # dos lecturas planas seguidas (no un parpadeo de TV)
                self.cerrar()
                self.pos = None
        elif time.time() < getattr(self, "barrer_hasta", 0) and d.get("ord"):
            if self.barrer():
                self.barrer_hasta = 0
        if not p and self.pos is None:
            self.etiquetas_mes(None)      # 28-dic: sin posición no quedan etiquetas del MES
        if ahora - self.ult_opc >= 2:
            self.ult_opc = ahora
            try:
                self.velas(ahora)
            except Exception as e:
                log.debug("vela de entrada: %s", e)
            try:
                self.senales(ahora)
            except Exception as e:
                log.debug("señales: %s", e)
            try:
                self.confluencia(ahora)
            except Exception as e:
                log.debug("confluencia: %s", e)
            try:
                self.opciones(d)
            except Exception as e:
                log.warning("opciones: %s", e)

    # 13-dic-2026: TradingView se reabrió el 12-dic sin el puerto 9223 y el vigilante pasó un día ciego y callado
    # (la entrada de Guillermo del 13-dic, 7:20 pm, no llegó a C; el log creció a 378 MB con una traza cada 0,4 s).
    # Ahora: la traza se escribe una vez por error distinto y, a los 2 min sin TradingView, sale un ntfy (y otro al volver).
    def sin_tv(self, motivo):
        ahora = time.time()
        if not getattr(self, "sin_tv_desde", None):
            self.sin_tv_desde = ahora
        if not getattr(self, "sin_tv_avisado", False) and ahora - self.sin_tv_desde >= 120:
            self.sin_tv_avisado = True
            ntfy("Clic maestro SIN TradingView",
                 f"Hace {int((ahora - self.sin_tv_desde) / 60)} min que no ve TradingView: tus entradas NO llegan a la cuenta C. "
                 f"Abre TradingView con --remote-debugging-port={PUERTO} y Paper Trading conectado. ({str(motivo)[:120]})", 5)

    def con_tv(self):
        if getattr(self, "sin_tv_avisado", False):
            ntfy("Clic maestro: TradingView de vuelta",
                 f"Conectado otra vez tras {int((time.time() - self.sin_tv_desde) / 60)} min. Revisa si abriste algo mientras tanto.", 3)
        self.sin_tv_desde = None
        self.sin_tv_avisado = False

    def correr(self):
        if not TOKEN:
            log.error("Falta la clave (TRADIER_CLIC_TOKEN / CLIC_TOKEN en el .env): no se puede hablar con la Bitácora")
            return
        log.info("Clic maestro: vigilando %s* en TradingView (puerto %s) → %s", PREFIJO, PUERTO, URL)
        # al arrancar, una posición que ya estaba abierta NO se toma como entrada nueva
        d = self.tv.leer()
        if d.get("pos"):
            p = d["pos"][0]
            self.pos = {"lado": "C" if p["side"] > 0 else "V", "qty": p["qty"], "sym": p["sym"], "id": p.get("id"), "avg": p["avg"]}
            log.info("Ya había una posición abierta (%s %s @ %s): no se registra como entrada nueva", self.pos["lado"], p["qty"], p["avg"])
            # 13-dic: pero si C la tiene con otra hora, se corrige a la del fill de TV
            tf = self.hora_fill(p["sym"], self.pos["lado"])
            if tf:
                try:
                    r = bitacora({"tipo": "hora", "lado": self.pos["lado"], "t": tf})
                    log.info("   hora del fill %s → C: %s", time.strftime("%H:%M:%S", time.localtime(tf / 1000)),
                             "sin cambio" if r.get("sinCambio") else ("corregida" if r.get("ok") else r.get("error")))
                except Exception as e:
                    log.warning("   hora del fill → C: %s", e)
        self.abiertas = []
        while not STOP.exists():
            try:
                self.vuelta()
            except Exception as e:
                firma = f"{type(e).__name__}: {str(e)[:160]}"
                if firma != getattr(self, "ult_exc", None):
                    log.exception("vuelta: %s", e)
                    self.ult_exc = firma
                if isinstance(e, requests.exceptions.ConnectionError) and f":{PUERTO}" in str(e):
                    self.sin_tv(e)
            else:
                self.ult_exc = None
            time.sleep(0.4)   # 11-dic (tiempos de ejecución): el fill de TV se ve ~0,3 s antes en promedio (antes 1 s)
        log.info("Clic maestro detenido (%s)", STOP.name)


if __name__ == "__main__":
    Maestro().correr()
