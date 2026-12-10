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

Correr:  python scripts/clic_maestro.py            (lee TRADIER_CLIC_URL / TRADIER_CLIC_TOKEN del .env del bot de Polymarket o
                                                    del entorno; la clave es la misma CLIC_TOKEN de Railway)
Parar:   crear el archivo scripts/clic_maestro.STOP  (o Ctrl+C)
Log:     scripts/clic_maestro.log
"""
import json
import logging
import os
import sys
import time
from pathlib import Path

import requests
import websocket

RAIZ = Path(__file__).resolve().parent
PUERTO = int(os.environ.get("TV_PUERTO", "9223"))
PREFIJO = os.environ.get("MAESTRO_SIMBOLO", "CME_MINI:MES")     # MES1! o el contrato (MESH2027…)
STOP = RAIZ / "clic_maestro.STOP"
TICK = 0.25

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
        tabs.sort(key=lambda t: 0 if "MES" in (t.get("title") or "") else 1)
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

    def leer(self):
        if not self.ws_url and not self._buscar():
            return {"error": "TradingView sin bróker que conteste (¿abierto con el puerto de depuración y Paper Trading conectado?)"}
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


# ── Bitácora ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def bitacora(cuerpo, timeout=10):
    r = requests.post(f"{URL}/api/maestro/evento", json=cuerpo, headers={"x-clic-token": TOKEN}, timeout=timeout)
    try:
        return r.json()
    except Exception:
        return {"ok": False, "error": f"HTTP {r.status_code}"}


def toast(titulo, texto):
    log.info("🔔 %s — %s", titulo, texto)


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

    # niveles que TradingView tiene ahora en las órdenes de la posición
    def niveles_tv(self, ords, lado):
        sal = -1 if lado == "C" else 1
        tp = next((o["lim"] for o in ords if o["pt"] == 2 and o["type"] == 1), None)
        sl = next((o["stop"] for o in ords if o["pt"] == 2 and o["type"] in (3, 4)), None)
        mi = next((o for o in ords if o["pt"] != 2 and o["type"] == 1 and o["side"] == sal and o["id"] == self.sis.get("mitad_id")), None)
        return tp, sl, mi

    def abrir(self, p):
        lado = "C" if p["side"] > 0 else "V"
        t0 = time.time()
        self.t_abrir = t0 * 1000 - 15000
        senal = None
        if self.pedido and self.pedido["lado"] == lado and time.time() - self.pedido["puesto"] < 30:
            senal = self.pedido.get("senal")
        self.pedido = None
        r = bitacora({"tipo": "abrir", "lado": lado, "contratos": int(p["qty"]), "precio": p["avg"], "senal": senal})
        ms = int((time.time() - t0) * 1000)
        c = r.get("cuentaC") or {}
        toast(f"Clic maestro: {'COMPRA' if lado == 'C' else 'VENTA'} {int(p['qty'])} MES a {p['avg']}",
              f"cuenta C {'registrada' if c.get('ok') else 'NO: ' + str(c.get('error'))} · bitácora en {ms} ms (el vertical sale aparte)")
        n = r.get("niveles") or {}
        self.sis = {}
        if not r.get("ok") or not n:
            return
        res = self.tv.brackets(p["id"] or p["sym"], n.get("meta"), n.get("stop"))
        self.sis.update({"tp": n.get("meta"), "sl": n.get("stop")})
        log.info("   bracket TP %s / SL %s → %s", n.get("meta"), n.get("stop"), res)
        if n.get("mitad") is not None and n.get("mitadContratos"):
            antes = {o["id"] for o in self.tv.leer().get("ord", [])}
            res = self.tv.limite(p["sym"], "V" if lado == "C" else "C", n["mitadContratos"], n["mitad"])
            nuevo = next((o for o in self.tv.leer().get("ord", []) if o["id"] not in antes and o["type"] == 1 and o["pt"] != 2), None)
            self.sis.update({"mitad": n["mitad"], "mitad_id": nuevo["id"] if nuevo else None})
            log.info("   mitad %s MES a %s → %s (orden %s)", n["mitadContratos"], n["mitad"], res, nuevo and nuevo["id"])

    def sincronizar(self, ords):
        """TV ↔ C: lo que movió Guillermo en TV va a C; lo que movió C (stop que sigue, ajustes en Discord data) va a TV."""
        lado = self.pos["lado"]
        tp_tv, sl_tv, mi_tv = self.niveles_tv(ords, lado)
        aj = {}
        if tp_tv is not None and self.sis.get("tp") is not None and abs(tp_tv - self.sis["tp"]) >= TICK / 2:
            aj["meta"] = tick(tp_tv)
        if sl_tv is not None and self.sis.get("sl") is not None and abs(sl_tv - self.sis["sl"]) >= TICK / 2:
            aj["stop"] = tick(sl_tv)
        if mi_tv and self.sis.get("mitad") is not None and abs(mi_tv["lim"] - self.sis["mitad"]) >= TICK / 2:
            aj["mitad"] = tick(mi_tv["lim"])
        if aj:
            r = bitacora({"tipo": "ajustar", "lado": lado, **aj})
            log.info("   TV → C %s → %s", aj, "ok" if r.get("ok") else r.get("error"))
            if r.get("ok"):
                self.sis.update({"tp": aj.get("meta", self.sis.get("tp")), "sl": aj.get("stop", self.sis.get("sl")), "mitad": aj.get("mitad", self.sis.get("mitad"))})
            return
        # C → TV (cada 2 s): el stop que sigue al precio y lo que se haya arrastrado en Discord data
        c = next((a for a in (self.abiertas or []) if a["lado"] == lado), None)
        if not c:
            return
        tp_c, sl_c = c.get("meta"), c.get("stop")
        if (sl_c is not None and self.sis.get("sl") is not None and abs(sl_c - self.sis["sl"]) >= TICK / 2) or \
           (tp_c is not None and self.sis.get("tp") is not None and abs(tp_c - self.sis["tp"]) >= TICK / 2):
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
            log.info("   cancelar mitad → %s", self.tv.cancelar(self.sis["mitad_id"]))
        self.sis = {}

    def vuelta(self):
        ahora = time.time()
        d = self.tv.leer()
        if d.get("error"):
            if d["error"] != self.err_tv:
                log.warning("TradingView: %s", d["error"])
            self.err_tv = d["error"]
            return
        if self.err_tv:
            log.info("TradingView conectado (%s)", d.get("cuenta"))
            self.err_tv = None
        # latido + pedidos de Discord data / ntfy (cada 2 s)
        if ahora - self.ult_latido >= 2:
            self.ult_latido = ahora
            try:
                r = bitacora({"tipo": "latido", "info": {"cuenta": d.get("cuenta"), "posicion": self.pos and f"{self.pos['lado']} {self.pos['qty']} @ {self.pos['avg']}"}}, timeout=5)
                self.abiertas = r.get("abiertas") or []
                for pd in r.get("pedidos") or []:
                    # el Paper Trading NO acepta el continuo (MES1!): hace falta el contrato. Primero el de la posición abierta; si
                    # no, el del gráfico de MES abierto; si no, MAESTRO_SIMBOLO_ORDEN (el vigente desde el 10-dic: MESH2027).
                    sym = (d["pos"][0]["sym"] if d["pos"] else None) or self.tv.simbolo_mes() or os.environ.get("MAESTRO_SIMBOLO_ORDEN", "CME_MINI:MESH2027")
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
                self.pos = {"lado": lado, "qty": p["qty"], "sym": p["sym"], "id": p.get("id"), "avg": p["avg"]}
                self.abrir(p)
            else:
                self.pos.update({"qty": p["qty"], "avg": p["avg"]})
                if ahora - self.ult_sync >= 2:
                    self.ult_sync = ahora
                    self.sincronizar(d["ord"])
        elif self.pos:
            self.planos += 1
            if self.planos >= 2:                  # dos lecturas planas seguidas (no un parpadeo de TV)
                self.cerrar()
                self.pos = None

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
        self.abiertas = []
        while not STOP.exists():
            try:
                self.vuelta()
            except Exception as e:
                log.exception("vuelta: %s", e)
            time.sleep(1)
        log.info("Clic maestro detenido (%s)", STOP.name)


if __name__ == "__main__":
    Maestro().correr()
