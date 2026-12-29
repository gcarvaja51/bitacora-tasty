# Pruebas sin red del vigilante del clic maestro (scripts/clic_maestro.py), 28-dic-2026: la mitad o el TP borrados en TradingView
# también se quitan en C, el TP pasa a cubrir todos los contratos y las etiquetas de ganancia / pérdida del MES. TradingView y la
# Bitácora son de mentira: no toca TradingView, la Bitácora ni el log real. Lo corre scripts/pruebas.js (o a mano con Python).
import os, sys, logging, copy
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import clic_maestro as cm
logging.getLogger().handlers = [logging.StreamHandler(sys.stdout)]   # que las pruebas no escriban en el log real
cm.time.sleep = lambda s: None

class TVFalso:
    def __init__(self, ords, pos, estados, acepta_qty=True):
        self.ords, self.pos, self.estados, self.acepta_qty, self.llamadas, self.n = ords, pos, estados, acepta_qty, [], 0
    def estado_orden(self, oid): self.llamadas.append(("estado", oid)); return self.estados.get(oid)
    def mover_orden(self, oid, lim=None, stop=None, qty=None):
        self.llamadas.append(("mover", oid, qty))
        for o in self.ords:
            if o["id"] == oid and qty is not None and self.acepta_qty: o["qty"] = qty
        return True
    def leer(self): return {"pos": [dict(self.pos)] if self.pos else [], "ord": copy.deepcopy(self.ords)}
    def cancelar(self, oid):
        self.llamadas.append(("cancelar", oid)); self.ords = [o for o in self.ords if o["id"] != oid]; self.estados[oid] = 1; return True
    def limite(self, sym, lado, q, precio):
        self.n += 1; self.llamadas.append(("limite", lado, q, precio))
        self.ords.append({"id": f"N{self.n}", "qty": q, "side": -1 if lado == "V" else 1, "type": 1, "lim": precio, "stop": None, "pt": None, "pid": None}); return True
    def orden_nueva(self, poner, filtro):
        antes = {o["id"] for o in self.ords}; r = poner()
        nuevo = next((o for o in self.ords if o["id"] not in antes and filtro(o)), None)
        return r, nuevo and nuevo["id"]
    def etiquetas(self, lista): self.llamadas.append(("etiquetas", copy.deepcopy(lista))); return len(lista)

enviados, avisos = [], []
cm.bitacora = lambda cuerpo, timeout=10: (enviados.append(cuerpo), {"ok": True})[1]
cm.toast = lambda t, x: avisos.append((t, x))
fallas = 0
def chequear(nombre, cond, detalle=""):
    global fallas
    print(("OK   " if cond else "FALLA"), nombre, "" if cond else detalle)
    fallas += 0 if cond else 1

def orden(id, tipo, qty, precio, pt=None, side=-1):
    return {"id": id, "qty": qty, "side": side, "type": tipo, "lim": precio if tipo == 1 else None, "stop": precio if tipo == 3 else None, "pt": pt, "pid": None}
POS = {"lado": "C", "qty": 3, "sym": "CME_MINI:MESH2027", "id": None, "avg": 7468.25}
def maestro(sis, ords, estados, acepta_qty=True, pos_tv=None):
    m = cm.Maestro(); m.pos = dict(POS); m.sis = dict(sis)
    m.tv = TVFalso(ords, pos_tv if pos_tv is not None else {"sym": POS["sym"], "id": None, "qty": 3, "side": 1, "avg": 7468.25}, estados, acepta_qty)
    enviados.clear(); avisos.clear(); return m
SIS = {"modo": "ordenes", "tp": 7478.25, "sl": 7450.5, "sl_id": "S", "tp_id": "T", "mitad": 7473.25, "mitad_id": "M", "mitad_q": 1}

# 1) Tradovate: mitad borrada → C sin mitad y TP por los 3
m = maestro(SIS, [orden("S", 3, 3, 7450.5), orden("T", 1, 2, 7478.25)], {"M": 1})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("mitad borrada: le pide a C quitar la mitad", enviados == [{"tipo": "ajustar", "lado": "C", "quitarMitad": True}], enviados)
chequear("mitad borrada: el vigilante la olvida", m.sis.get("mitad") is None and "mitad_id" not in m.sis and "mitad_q" not in m.sis, m.sis)
chequear("mitad borrada: el TP pasa a 3 MES", next(o for o in m.tv.ords if o["id"] == "T")["qty"] == 3 and ("mover", "T", 3) in m.tv.llamadas, m.tv.llamadas)
chequear("mitad borrada: avisa en Windows", len(avisos) == 1, avisos)
m.revisar_borradas(m.tv.leer()["ord"])
chequear("mitad borrada: no se repite en la vuelta siguiente", len(enviados) == 1, enviados)

# 2) la mitad se LLENÓ (estado 2): no se toca nada
m = maestro(SIS, [orden("S", 3, 3, 7450.5), orden("T", 1, 2, 7478.25)], {"M": 2})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("mitad llena: no le dice nada a C", enviados == [] and m.sis.get("mitad_id") == "M", (enviados, m.sis))

# 3) el stop también desapareció (posición cerrándose): no se pregunta nada
m = maestro(SIS, [orden("T", 1, 2, 7478.25)], {"M": 1, "S": 2})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("sin stop vivo: no hace nada", enviados == [] and not any(x[0] == "estado" for x in m.tv.llamadas), (enviados, m.tv.llamadas))

# 4) TP borrado → C sin TP y no se vuelve a poner
m = maestro(dict(SIS, mitad=None, mitad_id=None, mitad_q=None), [orden("S", 3, 3, 7450.5)], {"T": 1})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("TP borrado: le pide a C quitar el TP", enviados == [{"tipo": "ajustar", "lado": "C", "meta": None}], enviados)
chequear("TP borrado: queda tp_mano y sin id", m.sis.get("tp") is None and m.sis.get("tp_mano") is True and "tp_id" not in m.sis, m.sis)

# 5) TradingView no cambia la cantidad → se reemplaza el TP
m = maestro(SIS, [orden("S", 3, 3, 7450.5), orden("T", 1, 2, 7478.25)], {"M": 1}, acepta_qty=False)
m.revisar_borradas(m.tv.leer()["ord"])
nuevo = [o for o in m.tv.ords if o["id"].startswith("N")]
chequear("plan B: cancela el TP viejo y pone uno nuevo por 3", ("cancelar", "T") in m.tv.llamadas and len(nuevo) == 1 and nuevo[0]["qty"] == 3 and nuevo[0]["lim"] == 7478.25, m.tv.llamadas)
chequear("plan B: el vigilante sigue el TP nuevo", m.sis.get("tp_id") == nuevo[0]["id"] if nuevo else False, m.sis)
m.revisar_borradas(m.tv.leer()["ord"])
chequear("plan B: el TP viejo cancelado por el vigilante no cuenta como borrado", not any(e.get("meta", 1) is None for e in enviados), enviados)

# 6) plan B con la posición cambiada: no reemplaza
m = maestro(SIS, [orden("S", 3, 3, 7450.5), orden("T", 1, 2, 7478.25)], {"M": 1}, acepta_qty=False, pos_tv={"sym": POS["sym"], "id": None, "qty": 2, "side": 1, "avg": 7468.25})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("plan B con la posición cambiada: no pone TP nuevo", not any(x[0] == "limite" for x in m.tv.llamadas), m.tv.llamadas)

# 7) Paper (brackets): mitad borrada → C sin mitad, sin tocar el TP del bracket
m = maestro({"tp": 7478.25, "sl": 7450.5, "mitad": 7473.25, "mitad_id": "M", "mitad_q": 1},
            [orden("BS", 3, 3, 7450.5, pt=2), orden("BT", 1, 3, 7478.25, pt=2)], {"M": 1})
m.revisar_borradas(m.tv.leer()["ord"])
chequear("Paper: le pide a C quitar la mitad y no mueve el bracket", enviados == [{"tipo": "ajustar", "lado": "C", "quitarMitad": True}] and not any(x[0] == "mover" for x in m.tv.llamadas), (enviados, m.tv.llamadas))

# 8) si la Bitácora no contesta, no se olvida la mitad (se reintenta)
def caida(cuerpo, timeout=10): raise cm.requests.exceptions.ConnectionError("sin red")
cm_b = cm.bitacora; cm.bitacora = caida
m = maestro(SIS, [orden("S", 3, 3, 7450.5), orden("T", 1, 2, 7478.25)], {"M": 1})
try:
    m.revisar_borradas(m.tv.leer()["ord"]); salto = False
except Exception:
    salto = True
chequear("Bitácora caída: la mitad sigue pendiente para reintentar", salto and m.sis.get("mitad_id") == "M", m.sis)
cm.bitacora = cm_b

# 9) etiquetas de ganancia / pérdida
m = maestro(dict(SIS, mitad_q=2), [orden("S", 3, 3, 7450.5), orden("M", 1, 2, 7473.25), orden("T", 1, 1, 7478.25)], {})
m.etiquetas_mes(m.tv.leer()["ord"])
et = [x for x in m.tv.llamadas if x[0] == "etiquetas"]
textos = [e["texto"] for e in et[0][1]] if et else []
chequear("etiquetas: stop, TP y mitad con su cifra neta", textos == ["MES · SL 3 → -$272", "MES · TP 1 → +$48", "MES · ½ 2 → +$46"], textos)
chequear("etiquetas: rojo la pérdida, verde la ganancia", [e["color"] for e in et[0][1]] == ["#ef5350", "#26a69a", "#26a69a"] if et else False, et)
m.etiquetas_mes(m.tv.leer()["ord"])
chequear("etiquetas: sin cambios no se redibuja", len([x for x in m.tv.llamadas if x[0] == "etiquetas"]) == 1, m.tv.llamadas)
m.sis["sl"] = 7470.0; m.tv.ords[0]["stop"] = 7470.0
m.etiquetas_mes(m.tv.leer()["ord"])
et2 = [x for x in m.tv.llamadas if x[0] == "etiquetas"]
chequear("etiquetas: stop en ganancia sale en verde", len(et2) == 2 and et2[-1][1][0]["texto"] == "MES · SL 3 → +$21" and et2[-1][1][0]["color"] == "#26a69a", et2[-1] if et2 else None)
m.pos = None; m.etiquetas_mes(None)
chequear("etiquetas: sin posición se borran", m.tv.llamadas[-1] == ("etiquetas", []), m.tv.llamadas[-1])
mp = maestro({"tp": 7478.25, "sl": 7450.5, "mitad": 7473.25, "mitad_id": "M"}, [orden("BS", 3, 3, 7450.5, pt=2), orden("BT", 1, 1, 7478.25, pt=2), orden("M", 1, 2, 7473.25)], {})
mp.etiquetas_mes(mp.tv.leer()["ord"])
chequear("etiquetas en Paper: solo la mitad", [e["texto"] for e in mp.tv.llamadas[-1][1]] == ["MES · ½ 2 → +$46"], mp.tv.llamadas[-1])
# 28-dic: la voz dice las entradas de B y las señales de noche de Asia y Londres, en orden, sin repetir y sin las viejas
class Resp:
    def __init__(self, j): self.j = j
    def json(self): return self.j
respuestas, dichos = [], []
cm.requests.get = lambda url, **kw: Resp(respuestas.pop(0))
mv = cm.Maestro(); mv.decir = lambda wav: dichos.append(os.path.basename(str(wav)))
E1 = {"clave": "2026-12-29|18:42|C|1", "frase": "Trade alcista en MES, bot entrando en señal quince dos", "tt": 15, "lado": "C", "texto": "Bot B"}
S1 = {"clave": "2026-12-29|noche|MES|5|V|110", "frase": "Trade bajista en MES, señal cinco dos", "audio": "senal_mes_bajista_cinco", "reciente": True, "texto": "Señal MES"}
respuestas.append({"entradas": [E1], "senales": [S1]})
mv.voz_bot_b(1000)
chequear("voz: la primera lectura no dice lo que ya estaba", dichos == [], dichos)
E2 = {**E1, "clave": "2026-12-29|10:12|V|1", "lado": "V", "tt": 5}
S2 = {**S1, "clave": "2026-12-29|noche|MES|15|C|586", "audio": "senal_mes_alcista_quince"}
S3 = {**S1, "clave": "2026-12-29|noche|MES|5|C|700", "audio": "senal_mes_alcista_cinco", "reciente": False}
S4 = {**S1, "clave": "2026-12-29|noche|MES|5|C|710", "audio": "../../otro"}
respuestas.append({"entradas": [E1, E2], "senales": [S1, S2, S3, S4]})
mv.voz_bot_b(1020)
chequear("voz: dice la entrada nueva de B y la señal nueva de noche, en orden", dichos == ["entrada_bajista_cinco.wav", "senal_mes_alcista_quince.wav"], dichos)
chequear("voz: la vieja y la de nombre raro se anotan sin decirlas", {S3["clave"], S4["clave"]} <= mv.voz_dichas, mv.voz_dichas)
respuestas.append({"entradas": [E1, E2], "senales": [S1, S2, S3, S4]})
mv.voz_bot_b(1040)
chequear("voz: no repite", len(dichos) == 2, dichos)
respuestas.append({"entradas": [], "senales": []})
mv.voz_bot_b(1045)
chequear("voz: pregunta cada 15 s", len(respuestas) == 1, respuestas)
mv2 = cm.Maestro(); mv2.decir(cm.Path("no_existe.wav"))
chequear("voz: un audio que no está no se encola", mv2.cola_voz is None)
print("\nfallas:", fallas)
sys.exit(1 if fallas else 0)
