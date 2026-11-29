# -*- coding: utf-8 -*-
"""Guarda los históricos para backtesting en la rama 'historicos' del repo bitacora-tasty (21-nov-2026).

La rama vive en su propia carpeta (git worktree): ..\\..\\Bitacoras\\bitacora-historicos. NO toca la rama main, así que
no redespliega Railway ni reinicia el robot.

Qué guarda, por día (AAAA-MM-DD):
  discord/<día>/confluencia.jsonl     lecturas de cada ciclo (GexBot Classic/State, Tradytics, HIRO, Bola 8, option flow),
                                      fases 5m/2m, votos y lecturas A/B — todo lo que vio el motor en sombra
  discord/<día>/barridos.jsonl        qué capturó cada barrido de Discord
  discord/<día>/bola8_*_texto.txt     informes de la Bola 8 en texto
  gexbot_propio/historial_<día>.jsonl nuestro cálculo estilo GexBot desde la cadena de opciones
  produccion/capas/<día>.jsonl        lo que recibió la bitácora (hoja Hiro por capas)
  produccion/hiro/<día>.json          HIRO propio minuto a minuto (calls/puts/total acumulados) + velas de 1 min del SPX
Las capturas PNG (≈1 GB por día desde la captura continua del 25-nov) NO van al repo: quedan 5 días en
gexbot-sombra/capturas y después archivar_mega.py las sube completas (con todos sus .jsonl) a MEGA:/Bitacora/gexbot-capturas.

Uso: python guardar_historicos.py          todos los días que haya
     python guardar_historicos.py --sin-push
Lo lanza confluencia_diaria.cmd al terminar la sesión.
"""
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
REPO = BASE.parent.parent / "Bitacoras" / "bitacora-historicos"
API = "https://web-production-23473.up.railway.app"
FECHA = re.compile(r"^\d{4}-\d{2}-\d{2}$")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def log(m):
    print(f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] historicos: {m}", flush=True)


def git(*args, env=None):
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, encoding="utf-8", errors="replace",
                          env=env, timeout=600)


def copiar(origen, destino):
    """Copia solo si cambió (así git no ve diferencias falsas)."""
    if destino.exists() and destino.read_bytes() == origen.read_bytes():
        return False
    destino.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(origen, destino)
    return True


def escribir_si_crece(destino, texto, n_nuevo, n_viejo):
    """Datos de producción: nunca se reemplaza lo guardado por algo vacío o más chico (servidor sin datos o recién limpiado)."""
    if n_nuevo == 0 or n_nuevo < n_viejo:
        return False
    if destino.exists() and destino.read_text(encoding="utf-8") == texto:
        return False
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_text(texto, encoding="utf-8", newline="\n")
    return True


def bajar(ruta):
    req = urllib.request.Request(API + ruta, headers={"User-Agent": "gexbot-sombra/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main():
    if not (REPO / ".git").exists():
        sys.exit(f"no existe la carpeta de la rama historicos: {REPO}")
    if git("branch", "--show-current").stdout.strip() != "historicos":
        sys.exit("la carpeta no está en la rama historicos: no se toca nada")
    dias = sorted({p.name for p in (BASE / "capturas").iterdir() if p.is_dir() and FECHA.match(p.name)}
                  | {p.stem.split("_", 1)[1] for p in BASE.glob("historial_*.jsonl")})
    cambios = 0
    for dia in dias:
        cap = BASE / "capturas" / dia
        # 24-nov: capturas.jsonl = registro de cada foto de la captura continua (qué, cuándo, archivo)
        # 27-nov: + lecturas de los /gexz de #tradytics-bot y el registro de sus pedidos
        for nombre in ("confluencia.jsonl", "barridos.jsonl", "capturas.jsonl", "tradytics_gex.jsonl", "tradytics_bot.jsonl"):
            if (cap / nombre).exists():
                cambios += copiar(cap / nombre, REPO / "discord" / dia / nombre)
        # 27-nov: volcado de TODO Discord del día (texto de los 13 canales; las imágenes van a MEGA con la carpeta)
        vol = cap / "volcado"
        for f in list(vol.glob("*.jsonl")) + list(vol.glob("canales.json")) if vol.exists() else []:
            cambios += copiar(f, REPO / "discord" / dia / "volcado" / f.name)
        for f in cap.glob("bola8_*_texto.txt") if cap.exists() else []:
            cambios += copiar(f, REPO / "discord" / dia / f.name)
        h = BASE / f"historial_{dia}.jsonl"
        if h.exists():
            cambios += copiar(h, REPO / "gexbot_propio" / h.name)
        # producción (bitácora): capas recibidas y HIRO propio del día
        try:
            c = bajar(f"/api/capas?fecha={dia}")
            regs = c.get("registros") or []
            dest = REPO / "produccion" / "capas" / f"{dia}.jsonl"
            viejo = len(dest.read_text(encoding="utf-8").splitlines()) if dest.exists() else 0
            cambios += escribir_si_crece(dest, "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in regs), len(regs), viejo)
        except Exception as e:
            log(f"{dia}: capas de producción no disponibles ({e})")
        try:
            r = bajar(f"/api/hiro?fecha={dia}")
            datos = {"fecha": dia, "cierrePrevio": r.get("cierrePrevio"), "filas": r.get("filas") or [], "velas": r.get("velas") or []}
            dest = REPO / "produccion" / "hiro" / f"{dia}.json"
            viejo = 0
            if dest.exists():
                try:
                    v = json.loads(dest.read_text(encoding="utf-8"))
                    viejo = len(v.get("filas") or []) + len(v.get("velas") or [])
                except Exception:
                    pass
            cambios += escribir_si_crece(dest, json.dumps(datos, ensure_ascii=False, indent=0) + "\n",
                                         len(datos["filas"]) + len(datos["velas"]), viejo)
        except Exception as e:
            log(f"{dia}: HIRO de producción no disponible ({e})")
        # 27-nov: historial de los muros de Sigma del día (el daemon empuja cada ~2 min; antes no se guardaba)
        try:
            s = bajar(f"/api/spx/sigma-levels?history=true&date={dia}")
            ent = s.get("entries") or []
            dest = REPO / "produccion" / "sigma" / f"{dia}.json"
            viejo = 0
            if dest.exists():
                try:
                    viejo = len(json.loads(dest.read_text(encoding="utf-8")).get("entries") or [])
                except Exception:
                    pass
            cambios += escribir_si_crece(dest, json.dumps(s, ensure_ascii=False) + "\n", len(ent), viejo)
        except Exception as e:
            log(f"{dia}: muros Sigma no disponibles ({e})")
        # 28-nov: gamma propia minuto a minuto (capa "Gamma propia" de la hoja Discord data, src/gamma_propia.js)
        try:
            g = bajar(f"/api/gamma-propia?fecha={dia}")
            lec = g.get("lecturas") or []
            dest = REPO / "produccion" / "gamma_propia" / f"{dia}.jsonl"
            viejo = len(dest.read_text(encoding="utf-8").splitlines()) if dest.exists() else 0
            cambios += escribir_si_crece(dest, "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in lec), len(lec), viejo)
        except Exception as e:
            log(f"{dia}: gamma propia no disponible ({e})")
    # índice: qué hay de cada día (para el backtesting)
    indice = {}
    for dia in dias:
        e = {}
        f = REPO / "discord" / dia / "confluencia.jsonl"
        e["ciclos_confluencia"] = len(f.read_text(encoding="utf-8").splitlines()) if f.exists() else 0
        f = REPO / "produccion" / "capas" / f"{dia}.jsonl"
        e["capas"] = len(f.read_text(encoding="utf-8").splitlines()) if f.exists() else 0
        f = REPO / "produccion" / "hiro" / f"{dia}.json"
        try:
            v = json.loads(f.read_text(encoding="utf-8"))
            e["hiro_minutos"], e["velas_spx"] = len(v["filas"]), len(v["velas"])
        except Exception:
            e["hiro_minutos"] = e["velas_spx"] = 0
        f = REPO / "gexbot_propio" / f"historial_{dia}.jsonl"
        e["gexbot_propio"] = len(f.read_text(encoding="utf-8").splitlines()) if f.exists() else 0
        f = REPO / "discord" / dia / "tradytics_gex.jsonl"
        e["tradytics_gexz"] = len(f.read_text(encoding="utf-8").splitlines()) if f.exists() else 0
        f = REPO / "produccion" / "sigma" / f"{dia}.json"
        try:
            e["sigma_lecturas"] = len(json.loads(f.read_text(encoding="utf-8")).get("entries") or [])
        except Exception:
            e["sigma_lecturas"] = 0
        e["volcado_canales"] = len(list((REPO / "discord" / dia / "volcado").glob("*.jsonl")))
        f = REPO / "produccion" / "gamma_propia" / f"{dia}.jsonl"
        e["gamma_propia_minutos"] = len(f.read_text(encoding="utf-8").splitlines()) if f.exists() else 0
        indice[dia] = e
    texto = json.dumps(indice, ensure_ascii=False, indent=1) + "\n"
    fi = REPO / "indice.json"
    if not fi.exists() or fi.read_text(encoding="utf-8") != texto:
        fi.write_text(texto, encoding="utf-8", newline="\n")
        cambios += 1
    if not cambios:
        log("sin cambios")
        return
    git("add", "-A")
    if not git("status", "--porcelain").stdout.strip():
        log("sin cambios")
        return
    env = {**os.environ, "SKIP_CONTROL_CAMBIOS": "1"}   # no es código: el control de cambios de la bitácora no aplica
    r = git("commit", "-q", "-m", f"Históricos al {dt.date.today().isoformat()} ({len(dias)} días)", env=env)
    if r.returncode != 0:
        log("commit falló: " + (r.stderr or r.stdout).strip()[-300:])
        return
    log(f"commit {git('rev-parse', '--short', 'HEAD').stdout.strip()} ({cambios} archivos nuevos o cambiados)")
    if "--sin-push" in sys.argv:
        return
    # Rama de datos, sin código: el pre-push de la bitácora (pruebas del servidor) no aplica y su propio texto indica
    # SKIP_PRUEBAS para "un push que no toca código". La rama main nunca se empuja desde aquí.
    r = git("push", "-u", "origin", "historicos", env={**env, "SKIP_PRUEBAS": "1"})
    log("push ok" if r.returncode == 0 else "push falló: " + (r.stderr or r.stdout).strip()[-300:])


if __name__ == "__main__":
    main()
