# -*- coding: utf-8 -*-
"""Reconstruye el 27-nov-2026 de #tradytics-bot (los /gexz que el bot aún no capturaba) desde el volcado de Discord:
copia cada imagen del día a capturas/2026-11-27/HHMMSS_tradytics_bot_<mensaje>_<k>.png (hora NY del mensaje, el mismo
nombre que usa ahora barrido_discord.mjs), la lee con lector.tradytics_gexz y escribe tradytics_gex.jsonl y
tradytics_bot.jsonl como lo haría la captura en vivo. Uso: python relleno_2026-11-27_tradytics.py"""
import datetime as dt
import json
import shutil
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
import lector

FECHA = "2026-11-27"
CANAL = "1247978348697616580"
NY = ZoneInfo("America/New_York")
cap = BASE / "capturas" / FECHA
vol = cap / "volcado"
msgs = [json.loads(l) for l in (vol / f"{CANAL}.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
salida, pedidos = [], []
for m in msgs:
    if not m.get("hora") or not m.get("archivos"):
        continue
    h = dt.datetime.fromisoformat(m["hora"].replace("Z", "+00:00")).astimezone(NY)
    if h.date().isoformat() != FECHA:
        continue
    pedidos.append({"id": m["id"], "cuando": m["hora"], "pedido": (m.get("respondeA") or m.get("comando") or "")[:120],
                    "imagenes": len(m["archivos"]), "reconstruido": True})
    for k, a in enumerate(m["archivos"]):
        if k and (vol / "imgs" / a).read_bytes() == (vol / "imgs" / m["archivos"][0]).read_bytes():
            continue   # el volcado toma la misma imagen dos veces (enlace + miniatura)
        dest = cap / f"{h:%H%M%S}_tradytics_bot_{m['id']}_{k}.png"
        if not dest.exists():
            shutil.copyfile(vol / "imgs" / a, dest)
        lec = lector.tradytics_gexz(str(dest)) or {}
        lec.update({"capturado_at": h.isoformat(timespec="seconds"), "archivo": dest.name, "reconstruido": True})
        salida.append(lec)
        print(dest.name, lec.get("tipo"), lec.get("ticker"), (lec.get("max_pos") or [[None]])[0][:2], (lec.get("max_neg") or [[None]])[0][:2],
              lec.get("magnet"), lec.get("magnet2"))
(cap / "tradytics_gex.jsonl").write_text("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in salida), encoding="utf-8")
(cap / "tradytics_bot.jsonl").write_text("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in pedidos), encoding="utf-8")
(cap / "tradytics_bot_vistos.json").write_text(json.dumps([p["id"] for p in pedidos]), encoding="utf-8")
print(f"{len(salida)} imágenes de {len(pedidos)} mensajes · gexz SPX: {sum(1 for x in salida if x.get('ticker') == 'SPX')}")
