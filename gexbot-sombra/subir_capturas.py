# -*- coding: utf-8 -*-
"""Sube al servidor de la bitácora las capturas de Discord de UN día, comprimidas a JPEG, para verlas en la hoja
"Discord data" junto a la reproducción (28-nov-2026, Guillermo: "sube completo el del dia miercoles para analizarlo").

No se sube nada solo: cada día se pide a mano (las originales pesan ~1 GB/día y siguen en la PC y en MEGA).
Uso: python subir_capturas.py 2026-11-25 [--max-ancho 1400] [--calidad 72]
"""
import base64
import io
import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

BASE = Path(__file__).resolve().parent
BITACORA = "https://web-production-23473.up.railway.app"
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def clave():
    import os
    if os.environ.get("BITACORA_TOKEN"):
        return os.environ["BITACORA_TOKEN"].strip()
    try:
        return (BASE / ".bitacora_token").read_text(encoding="utf-8-sig").strip() or None
    except Exception:
        return None


def arg(nombre, defecto):
    return type(defecto)(sys.argv[sys.argv.index(nombre) + 1]) if nombre in sys.argv else defecto


def main(fecha=None):
    fecha = fecha or next((a for a in sys.argv[1:] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", a)), None)
    if not fecha:
        sys.exit("uso: python subir_capturas.py AAAA-MM-DD")
    carpeta = BASE / "capturas" / fecha
    if not carpeta.is_dir():
        sys.exit(f"no hay capturas de {fecha} en la PC ({carpeta}); si ya se archivaron, bajarlas de MEGA:/Bitacora/gexbot-capturas")
    ancho, calidad = arg("--max-ancho", 1400), arg("--calidad", 72)
    with urllib.request.urlopen(f"{BITACORA}/api/capturas?fecha={fecha}", timeout=60) as r:
        ya = {c["archivo"] for c in json.load(r).get("capturas", [])}
    # nombre en el servidor = HHMMSS_<nombre>.jpg; la Bola 8 se guarda como bola8_AAAAMMDDHHMM_<tipo> con la hora del
    # mensaje en UTC (igual que recargar_capas.hora_bola8): se pasa a NY y se antepone; la del día anterior que queda en
    # la carpeta (la del cierre previo) no se sube
    import datetime as dt
    from zoneinfo import ZoneInfo

    def destino(f):
        if "SIN_VIDEO" in f.name:   # capturas fallidas (la página no cargó): el servidor no las lista, no se suben
            return None
        if re.match(r"^\d{6}_", f.name):
            return f.stem + ".jpg"
        m = re.match(r"^bola8_(\d{12})_", f.name)
        if m:
            t = dt.datetime.strptime(m.group(1), "%Y%m%d%H%M").replace(tzinfo=dt.timezone.utc).astimezone(ZoneInfo("America/New_York"))
            if t.date().isoformat() == fecha:
                return f"{t:%H%M}00_{f.stem}.jpg"
        return None
    # 28-nov: borrar las Bola 8 subidas con la hora UTC tomada como NY (primera subida del 25-nov)
    malas = [c for c in ya if re.match(r"^\d{6}_bola8_\d{12}_", c) and not any(destino(f) == c for f in carpeta.glob("bola8_*.png"))]
    if malas:
        hb = {"Content-Type": "application/json", "User-Agent": "gexbot-sombra/1.0", **({"x-bitacora-token": clave()} if clave() else {})}
        for c in malas:
            urllib.request.urlopen(urllib.request.Request(f"{BITACORA}/api/capturas/borrar", data=json.dumps({"fecha": fecha, "archivo": c}).encode(), headers=hb, method="POST"), timeout=30)
        print(f"borradas {len(malas)} Bola 8 con la hora mal puesta")
        ya -= set(malas)
    pngs = sorted(f for f in carpeta.glob("*.png") if destino(f))
    pendientes = [f for f in pngs if destino(f) not in ya]
    print(f"{fecha}: {len(pngs)} capturas, {len(ya)} ya en el servidor, {len(pendientes)} por subir")
    h = {"Content-Type": "application/json", "User-Agent": "gexbot-sombra/1.0"}
    if clave():
        h["x-bitacora-token"] = clave()

    def subir(f):
        im = Image.open(f).convert("RGB")
        if im.width > ancho:
            im = im.resize((ancho, round(im.height * ancho / im.width)), Image.LANCZOS)
        b = io.BytesIO()
        im.save(b, "JPEG", quality=calidad, optimize=True)
        cuerpo = json.dumps({"fecha": fecha, "archivo": destino(f), "datos": base64.b64encode(b.getvalue()).decode()}).encode()
        for intento in range(3):
            try:
                req = urllib.request.Request(f"{BITACORA}/api/capturas/subir", data=cuerpo, headers=h, method="POST")
                with urllib.request.urlopen(req, timeout=60) as r:
                    return len(b.getvalue()) if r.status == 200 else 0
            except Exception as e:
                err = e
        print(f"  falló {f.name}: {err}")
        return 0

    total = n = 0
    with ThreadPoolExecutor(6) as ex:
        for i, by in enumerate(ex.map(subir, pendientes), 1):
            total += by
            n += 1 if by else 0
            if i % 100 == 0:
                print(f"  {i}/{len(pendientes)} ({total / 1e6:.1f} MB)")
    print(f"listo: {n}/{len(pendientes)} subidas, {total / 1e6:.1f} MB")


def continuo(cada=60):
    """30-nov (Guillermo: "las capturas deben subir online"): sube las capturas nuevas del día cada `cada` segundos,
    desde que se lanza hasta las 16:15 ET. Lo arranca confluencia_diaria.cmd en segundo plano junto al barrido.
    Cada vuelta es la misma subida idempotente de main() (solo sube lo que el servidor todavía no tiene)."""
    import datetime as dt
    import time
    from zoneinfo import ZoneInfo
    while True:
        ny = dt.datetime.now(ZoneInfo("America/New_York"))
        if ny.weekday() >= 5 or ny.strftime("%H:%M") > "16:15":
            print(f"[{ny:%H:%M:%S}] continuo: fuera de horario, termina", flush=True)
            return
        try:
            main(ny.date().isoformat())
        except SystemExit as e:
            print(f"[{ny:%H:%M:%S}] {e}", flush=True)
        except Exception as e:
            print(f"[{ny:%H:%M:%S}] error: {e}", flush=True)
        time.sleep(cada)


if __name__ == "__main__":
    if "--continuo" in sys.argv:
        continuo(arg("--cada", 60))
    else:
        main()
