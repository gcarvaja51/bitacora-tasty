# -*- coding: utf-8 -*-
"""Carga en el servidor la gamma propia de un día PASADO calculada en la PC (historial_<día>.jsonl de gexbot_propio.py),
para los días anteriores al 28-nov-2026, cuando el servidor empezó a calcularla solo (src/gamma_propia.js).
Sirve para que la capa Gamma de la hoja Discord data tenga respaldo y complete los strikes que GexBot no mostraba.
Solo volumen: sin OI por strike ni convexidad (la PC no los guardaba).
Uso: python importar_gamma_propia.py 2026-11-25 [--forzar]
"""
import datetime as dt
import json
import sys
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
BITACORA = "https://web-production-23473.up.railway.app"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
fecha = sys.argv[1]
f = BASE / f"historial_{fecha}.jsonl"
if not f.exists():
    sys.exit(f"no existe {f.name}")
lecturas = []
for l in f.read_text(encoding="utf-8").splitlines():
    try:
        h = json.loads(l)
    except Exception:
        continue
    S = h["spot"]
    perfil = [[float(k), v, 0] for k, v in h["perfil_volume"].items() if abs(float(k) - S) <= S * 0.025]
    perfil.sort()
    dom = []
    for r in sorted(perfil, key=lambda r: -abs(r[1])):
        if len(dom) == 2:
            break
        if all(abs(k - r[0]) >= 10 for k in dom):
            dom.append(r[0])
    mc = {n[:-1]: [x["strike"], x["cambio_bn"]] for n, x in (h.get("max_change") or {}).items() if n in ("1m", "5m", "15m")}
    t = dt.datetime.fromisoformat(h["at"])
    net = h["volume"]["net_gex_bn"]
    lecturas.append({"t": int(t.timestamp() * 1000), "at": t.strftime("%Y-%m-%dT%H:%M"), "spot": S, "expiry": h.get("expiry"),
                     "net": net, "netOi": h["open_interest"]["net_gex_bn"], "regimen": "NEGATIVO" if net < 0 else "POSITIVO",
                     "flip": h["volume"]["zero_gamma"], "pos": h["volume"]["major_positive"], "neg": h["volume"]["major_negative"],
                     "dom": dom, "convSpot": None, "mc": mc, "perfil": perfil, "conv": []})
tok = (BASE / ".bitacora_token").read_text(encoding="utf-8-sig").strip() if (BASE / ".bitacora_token").exists() else None
hd = {"Content-Type": "application/json", "User-Agent": "gexbot-sombra/1.0", **({"x-bitacora-token": tok} if tok else {})}
url = f"{BITACORA}/api/gamma-propia/importar" + ("?forzar=1" if "--forzar" in sys.argv else "")
with urllib.request.urlopen(urllib.request.Request(url, data=json.dumps({"fecha": fecha, "lecturas": lecturas}).encode(), headers=hd, method="POST"), timeout=120) as r:
    print(fecha, len(lecturas), "lecturas ->", json.load(r))
