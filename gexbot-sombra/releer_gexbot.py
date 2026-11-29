# -*- coding: utf-8 -*-
"""Vuelve a leer GexBot Classic de un día con el lector ACTUAL y reemplaza SOLO ese campo en las capas guardadas en la
bitácora (28-nov-2026: el lector viejo guardaba puntos de cambio falsos y perdía los reales; ver lector.histograma).
Las demás capas del día (Bola 8, HIRO, Tradytics, confluencia...) no se tocan. El servidor deja <día>.jsonl.bak.

Cada lectura guardada usaba la última captura de GexBot anterior a su hora: aquí se toma la misma (la más nueva con
hora ≤ la de la lectura y a menos de 20 min).
Uso: python releer_gexbot.py 2026-11-25
"""
import bisect
import json
import sys
import urllib.request
from pathlib import Path

import lector

BASE = Path(__file__).resolve().parent
BITACORA = "https://web-production-23473.up.railway.app"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def clave():
    import os
    return os.environ.get("BITACORA_TOKEN") or ((BASE / ".bitacora_token").read_text(encoding="utf-8-sig").strip() if (BASE / ".bitacora_token").exists() else None)


fecha = sys.argv[1]
carpeta = BASE / "capturas" / fecha
fotos = sorted(f for f in carpeta.glob("*_gexbot_classic.png") if f.name[:6].isdigit())
segs = [int(f.name[:2]) * 3600 + int(f.name[2:4]) * 60 + int(f.name[4:6]) for f in fotos]
with urllib.request.urlopen(f"{BITACORA}/api/capas?fecha={fecha}", timeout=60) as r:
    regs = json.load(r)["registros"]
leidas, cache, sin = [], {}, 0
for reg in regs:
    if not reg.get("gexbot_classic"):
        continue
    h = reg["at"][11:19]
    s = int(h[:2]) * 3600 + int(h[3:5]) * 60 + int(h[6:8])
    i = bisect.bisect_right(segs, s) - 1
    if i < 0 or s - segs[i] > 1200:   # hasta 20 min: la lectura de las 15:59:59 del 25-nov usaba la captura de las 15:44
        sin += 1
        continue
    f = fotos[i]
    if f not in cache:
        try:
            cache[f] = lector.gexbot_classic(str(f))
        except Exception as e:
            print("error", f.name, e)
            cache[f] = None
    if cache[f]:
        leidas.append({"at": reg["at"], "gexbot_classic": cache[f]})
print(f"{fecha}: {len(leidas)} lecturas re-leídas de {len(cache)} capturas ({sin} sin captura cercana, quedan como estaban)")
h = {"Content-Type": "application/json", "User-Agent": "gexbot-sombra/1.0", **({"x-bitacora-token": clave()} if clave() else {})}
req = urllib.request.Request(f"{BITACORA}/api/capas/gexbot-classic", data=json.dumps({"fecha": fecha, "lecturas": leidas}).encode(), headers=h, method="POST")
with urllib.request.urlopen(req, timeout=120) as r:
    print(json.load(r))
