# -*- coding: utf-8 -*-
"""Rellena los HUECOS de un día en las capas de la bitácora: capturas que el capturador sí sacó pero que el motor de
confluencia nunca leyó (28-nov-2026: el 25-nov entre 11:54 y 12:11 el capturador siguió sacando fotos y confluencia.py
no mandó nada; en la hoja el HIRO de las 12:10 era el de las 11:52).

Para cada captura de GexBot Classic, GexBot State, HIRO, Tradytics y Option flow sin una lectura guardada de esa misma
plataforma a menos de 90 s, la lee con el lector actual y la agrega como lectura nueva (con el SPX más cercano). Solo
agrega: lo guardado no se toca.
Uso: python rellenar_huecos.py [2026-11-25] [--probar] [--solo hiro,gexbot_classic]   (sin fecha = hoy)
"""
import datetime as dt
import json
import sys
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

import lector

BASE = Path(__file__).resolve().parent
BITACORA = "https://web-production-23473.up.railway.app"
NY = ZoneInfo("America/New_York")
sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
import re
# sin fecha: el día de hoy en Nueva York (así lo llama confluencia_diaria.cmd al cierre)
fecha = next((x for x in sys.argv[1:] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", x)), None) or dt.datetime.now(NY).date().isoformat()
probar = "--probar" in sys.argv
carpeta = BASE / "capturas" / fecha
if not carpeta.is_dir():
    sys.exit(f"rellenar_huecos: sin capturas de {fecha}")
seg = lambda h: int(h[:2]) * 3600 + int(h[3:5]) * 60 + int(h[6:8])
with urllib.request.urlopen(f"{BITACORA}/api/capas?fecha={fecha}", timeout=60) as r:
    regs = json.load(r)["registros"]
GUARDADO = {"gexbot_classic": "gexbot_classic", "gexbot_state": "gexbot_state", "hiro": "hiro", "tradytics": "tradytics", "option_flow": "option_flow"}
LECTOR = {"gexbot_classic": lector.gexbot_classic, "gexbot_state": lector.gexbot_state, "hiro": lector.hiro,
          "tradytics": lector.tradytics, "option_flow": lector.quantdata}
# SPX: el del registro de confluencia más cercano (como recargar_capas.py)
spx = {}
fc = carpeta / "confluencia.jsonl"
for l in (fc.read_text(encoding="utf-8").splitlines() if fc.exists() else []):
    try:
        d = json.loads(l)
        if d.get("spx"):
            spx[seg(d["at"][11:19])] = d["spx"]
    except Exception:
        pass
for r in regs:
    if r.get("spx"):
        spx.setdefault(seg(r["at"][11:19]), r["spx"])
claves_spx = sorted(spx)
off = dt.datetime.strptime(fecha + " 12:00", "%Y-%m-%d %H:%M").replace(tzinfo=NY).strftime("%z")
off = off[:3] + ":" + off[3:]
tok = (BASE / ".bitacora_token").read_text(encoding="utf-8-sig").strip() if (BASE / ".bitacora_token").exists() else None
H = {"Content-Type": "application/json", "User-Agent": "gexbot-sombra/1.0", **({"x-bitacora-token": tok} if tok else {})}
total = 0
solo = sys.argv[sys.argv.index("--solo") + 1].split(",") if "--solo" in sys.argv else list(GUARDADO)
for clave, campo in GUARDADO.items():
    if clave not in solo:
        continue
    tiene = sorted(seg(r["at"][11:19]) for r in regs if r.get(campo))
    faltan = []
    for f in sorted(carpeta.glob(f"*_{clave}.png")):
        if not f.name[:6].isdigit():
            continue
        h = f"{f.name[:2]}:{f.name[2:4]}:{f.name[4:6]}"
        s = seg(h)
        if not any(abs(s - t) <= 90 for t in tiene):
            faltan.append((h, f))
    print(f"{clave}: {len(faltan)} capturas sin lectura guardada" + (f" ({faltan[0][0]} … {faltan[-1][0]})" if faltan else ""))
    for h, f in faltan:
        try:
            lec = LECTOR[clave](str(f))
            if clave == "option_flow" and lec.get("fecha") and lec["fecha"] != fecha:
                continue
        except Exception as e:
            print("  error", f.name, e)
            continue
        s = seg(h)
        cerca = min(claves_spx, key=lambda t: abs(t - s)) if claves_spx else None
        cuerpo = {"at": f"{fecha}T{h}{off}", "spx": spx.get(cerca) if cerca is not None else None, clave: lec}
        if probar:
            continue
        try:
            urllib.request.urlopen(urllib.request.Request(f"{BITACORA}/api/capas/discord", data=json.dumps(cuerpo).encode(), headers=H, method="POST"), timeout=30)
            total += 1
        except Exception as e:
            print("  no se pudo enviar", h, e)
print(("(prueba) " if probar else "") + f"{total} lecturas agregadas")
