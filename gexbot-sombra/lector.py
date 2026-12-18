# -*- coding: utf-8 -*-
"""
Lector de las capturas del barrido (19-nov-2026): saca números de las imágenes de GexBot Classic/State,
Tradytics, HIRO y la Bola 8 con Tesseract (gratis, local) y mide el histograma de GexBot Classic por píxel.

Todas las funciones reciben la ruta de un PNG y devuelven un dict (o None si no pudieron leer).
"""
import re
from collections import Counter
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

TESS = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
NUM = r"-?\d[\d,]*\.?\d*"


def _prep(im, escala=3, umbral=70):
    """Texto claro (de cualquier color) sobre fondo oscuro -> negro sobre blanco, agrandado."""
    im = im.convert("RGB")
    g = Image.eval(im.split()[0], lambda v: v)
    r, gg, b = im.split()
    mx = Image.merge("RGB", (r, gg, b)).point(lambda v: v)
    px = im.load()
    out = Image.new("L", im.size, 255)
    po = out.load()
    for y in range(im.size[1]):
        for x in range(im.size[0]):
            if max(px[x, y]) > umbral:
                po[x, y] = 0
    return out.resize((im.size[0] * escala, im.size[1] * escala), Image.LANCZOS)


def _prep_claro(im, escala=3):
    """Fondo claro (Bola 8, Tradytics): solo gris + agrandar."""
    return im.convert("L").resize((im.size[0] * escala, im.size[1] * escala), Image.LANCZOS)


def ocr(im, psm=6):
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        im.save(f.name)
        r = subprocess.run([TESS, f.name, "-", "--psm", str(psm)], capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    return r.stdout


def _num(s):
    try:
        return float(s.replace(",", ""))
    except Exception:
        return None


def _rel(im, x0, y0, x1, y1):
    """Recorte con coordenadas relativas a un cuadro de 1280x716 (el tamaño de la transmisión)."""
    W, H = im.size
    return im.crop((int(x0 * W / 1280), int(y0 * H / 716), int(x1 * W / 1280), int(y1 * H / 716)))


# ------------------------------------------------------------------ GexBot Classic
NIVELES_CLASSIC = ("gamma_flip_gb", "iman_pos_gb", "iman_neg_gb", "iman_pos_gb_oi", "iman_neg_gb_oi")


def ajustar_niveles(d, ref):
    """26-nov: niveles de GexBot Classic contra una referencia de precio (spot o SPX). Al que tiene otro primer dígito se
    le prueba el dígito de la referencia y sus vecinos (SPX 6990 con flip 7023) y queda el más cercano; si aun así está a
    más de 600 puntos de la referencia, se descarta (None)."""
    dig = int(str(int(ref))[0])
    for c in NIVELES_CLASSIC:
        v = d.get(c)
        if v is None:
            continue
        if 1000 <= v < 10000 and str(int(v))[0] != str(dig):
            v = min((float(str(k) + f"{v:.2f}"[1:]) for k in (dig - 1, dig, dig + 1) if 0 < k < 10), key=lambda x: abs(x - ref))
        d[c] = v if abs(v - ref) <= 600 else None
    return d


def gexbot_classic(ruta):
    im = Image.open(ruta).convert("RGB")
    t = ocr(_prep(_rel(im, 985, 100, 1270, 480))).lower()   # 17-dic: 1005 cortaba la primera letra con la ventana de 1672x1072 (sin flip desde el 14-dic)
    d = {"texto": t}

    def busca(pat):
        m = re.search(pat + r"\s*(" + NUM + ")", t)
        return _num(m.group(1)) if m else None
    vol, _, oi = t.partition("open interest")
    oi, _, mc = oi.partition("max change")
    # 30-nov (panel nuevo): el recorte ahora incluye "update" (date/time/SPOT) arriba de "volume" y el spot salía como
    # major positive (7333.92 en vez de 7350). Los imanes de volumen se buscan desde "zero gamma"
    if "zero" in vol:
        vol = vol[vol.index("zero"):]
    d["gamma_flip_gb"] = (lambda m: _num(m.group(1)) if m else None)(re.search(r"zero gamma\s*(" + NUM + ")", vol))
    def filas_major(sec):
        """Filas con número entre 'zero gamma' y 'net gex': 1.ª = major positive, 2.ª = major negative."""
        out = []
        for l in sec.splitlines():
            if "zero" in l or "net" in l:
                continue
            m = re.search(r"(\d{4}\.\d{2})\s*$", l.strip())
            if m:
                out.append(_num(m.group(1)))
        return out + [None, None]
    d["iman_pos_gb"], d["iman_neg_gb"] = filas_major(vol)[:2]
    d["iman_pos_gb_oi"], d["iman_neg_gb_oi"] = filas_major(oi)[:2]
    # 30-nov: en el panel nuevo el OCR de corrido leyó "7300.00" como 7200 (major negative de volume). Se ubican las filas
    # "positive"/"negative" (1.ª = volume, 2.ª = open interest) y se relee SOLO la celda del valor, ampliada y con dígitos.
    try:
        W_, H_ = im.size
        pal = _ocr_tsv(im, (int(W_ * .82), int(H_ * .12), W_ - 4, int(H_ * .62)), esc=2, psm=11)
        # la etiqueta "major negative" (rojo oscuro) no se detecta: se usan los VALORES de la columna derecha por altura
        y_de = lambda w: next((yc_ for t_, xc_, yc_ in pal if t_.lower().startswith(w)), None)
        y_zero, y_open, y_max = y_de("zero"), y_de("open") or y_de("interest"), y_de("max") or y_de("change")
        vals_ = sorted((yc_, _num(t_)) for t_, xc_, yc_ in pal if xc_ > W_ * .88 and re.fullmatch(r"\d{4}\.\d{2}", t_))
        if y_zero and y_open:
            vv = [v for y_, v in vals_ if y_zero - 6 <= y_ < y_open]
            if len(vv) >= 3:
                d["iman_pos_gb"], d["iman_neg_gb"] = vv[1], vv[2]
            if y_max:
                vo = [v for y_, v in vals_ if y_open < y_ < y_max]
                if len(vo) >= 2:
                    d["iman_pos_gb_oi"], d["iman_neg_gb_oi"] = vo[0], vo[1]
    except Exception:
        pass
    # 23-nov: el "major negative" va en rojo oscuro sobre negro y el OCR leyó 7200 como 4200. Si un imán queda a más de
    # 600 puntos del Gamma Flip GB se prueba cambiando el primer dígito por el del flip; si tampoco cuadra, se descarta.
    # 26-nov: el 25-nov el que salió mal fue el FLIP (texto naranja: 7146 leído como 4146; 42 de 196 lecturas) y el arreglo
    # de arriba "corregía" los imanes buenos con ese 4 (7200 -> 4200). Referencia principal: el spot de la caja celeste
    # (texto oscuro sobre cian, se lee bien), porque a veces el 7 sale 4 en TODOS los niveles a la vez. Sin spot legible,
    # el primer dígito de la MAYORÍA de los cinco niveles (y confluencia.py lo repasa después con el SPX que conoce).
    vals = [d[c] for c in NIVELES_CLASSIC if d[c] is not None and 1000 <= d[c] < 10000]
    spot = _spot_cian(im)[0]
    if spot and 3000 < spot < 15000:
        ajustar_niveles(d, spot)
        d["ref_niveles"] = "spot"
    elif len(vals) >= 2:
        dig = Counter(str(int(v))[0] for v in vals).most_common(1)[0][0]
        buenos = sorted(v for v in vals if str(int(v))[0] == dig)
        ajustar_niveles(d, buenos[len(buenos) // 2])
        d["ref_niveles"] = "mayoria"
    d["cambio_gamma"] = _cambio_gamma(im)
    d.update(histograma(im, d.get("gamma_flip_gb")))
    d.pop("texto")
    return d


def _cambio_gamma(im):
    """'max change gex' de GexBot Classic (1, 5, 10, 15 y 30 min): strike y cambio en Bn.
    21-nov: el SIGNO sale del COLOR de la fila (verde = positivo, rojo = negativo), no del OCR, que perdía el '-' o lo leía
    como '~'. Cada celda se lee aparte con el canal más brillante (en gris el rojo queda tenue y el 5 salía 9)."""
    W, H = im.size
    X = lambda x: int(x * W / 1280)
    Y = lambda y: int(y * H / 716)
    px = im.load()
    verde = lambda R, G, B: G > R + 40 and G > B
    rojo = lambda R, G, B: R > G + 50 and R > B + 30
    # filas = franjas con texto de color en la columna del strike
    # 30-nov: con la ventana más alta que 16:9 (1722x1008) el bloque "max change gex" baja (y ≈ 0,63–0,73 H) y quedaba
    # fuera de Y(360..480): "cambio" vacío todo el día. Se busca en una franja más alta; las 5 ÚLTIMAS filas de color son
    # las del bloque (arriba quedan las de volume/open interest).
    y_a, y_b = min(Y(360), int(H * .45)), max(Y(480), int(H * .78))
    marcas = [any(verde(*px[x, y]) or rojo(*px[x, y]) for x in range(X(1085), X(1140))) for y in range(y_a, y_b)]
    # huecos de 1–3 px dentro de una misma línea de texto (a esta escala los dígitos se cortan) no la parten en dos
    for i in range(1, len(marcas) - 3):
        if not marcas[i] and marcas[i - 1] and any(marcas[i + 1:i + 4]):
            marcas[i] = True
    filas, ini = [], None
    for i, on in enumerate(marcas + [False]):
        y = y_a + i
        if on and ini is None:
            ini = y
        elif not on and ini is not None:
            if y - ini >= Y(5):
                filas.append((ini, y))
            ini = None
    out = {}
    filas = filas[-5:]
    for ventana, (a, b) in zip((1, 5, 10, 15, 30)[5 - len(filas):], filas):
        ya, yb = a * 716 / H - 3, b * 716 / H + 3
        s = _ocr_celda(im, (X(1085), Y(ya), X(1140), Y(yb)), lista="0123456789", canal_max=True)
        v = _ocr_celda(im, (X(1160), Y(ya), X(1262), Y(yb)), lista="0123456789.-Bn", canal_max=True)
        ms, mv = re.search(r"\d{4}", s), re.search(r"(\d+\.\d{4})", v)
        if not (ms and mv):
            # 30-nov (panel nuevo): el strike quedó más a la derecha y el recorte fijo lo corta. Se lee la parte derecha
            # de la fila de una vez ("7350 0.7206Bn") y se separan el strike (4 dígitos) y el valor (x.xxxx)
            fila_t = _ocr_celda(im, (int(W * .872), Y(ya), W - 8, Y(yb)), lista="0123456789.-Bn ", canal_max=True)
            mf = re.search(r"(\d{4})\D+(\d+\.\d{4})", fila_t or "")
            if mf:
                ms, mv = re.search(r"\d{4}", mf.group(1)), re.search(r"(\d+\.\d{4})", mf.group(2))
        g = r = 0
        for y in range(Y(ya), Y(yb)):
            for x in range(X(1160), X(1262)):
                c = px[x, y]
                g += verde(*c)
                r += rojo(*c)
        if ms and mv and (g or r):
            out[f"{ventana}m"] = {"strike": float(ms.group(0)), "valor_bn": float(mv.group(1)) * (-1 if r > g else 1)}
    return out


def _spot_cian(im):
    """(spot, y de la caja) de la caja celeste del spot pegada al borde izquierdo del gráfico; (None, None) si no hay caja.
    26-nov: separada de _eje_precios para usar el spot como referencia de los niveles en gexbot_classic."""
    W, H = im.size
    px = im.load()
    y_ini = int(80 * H / 716)
    cian = [(x, y) for y in range(y_ini, int(690 * H / 716)) for x in range(0, int(70 * W / 1280))
            if px[x, y][0] < 80 and px[x, y][1] > 200 and px[x, y][2] > 200]
    if not cian:
        return None, None
    yc = sorted(c[1] for c in cian)[len(cian) // 2]
    xs = [c[0] for c in cian]
    m9 = max(9, round(9 * H / 716))   # 23-nov: recorte en proporción al alto (capturas de 992 px cortaban los dígitos)
    caja = im.crop((min(xs), yc - m9, max(xs) + 2, yc + m9))
    inv = Image.eval(caja.convert("L"), lambda v: 255 - v).resize((caja.size[0] * 4, caja.size[1] * 4), Image.LANCZOS)
    m = re.search(r"(\d{4}\.?\d*)", ocr(inv, psm=7).replace(",", "."))
    spot = float(m.group(1)) if m else None
    if spot and spot > 100000:
        spot /= 100
    return spot, yc


def _eje_precios(im, flip=None):
    """precio = a*y + b.
    El OCR de los dígitos del eje es malo, pero la POSICIÓN de las etiquetas sí es fiable: la separación entre
    etiquetas = 10 puntos (escala). El ancla es la caja celeste del spot a la izquierda (p. ej. '7177.56'),
    cuyo número sí se lee bien."""
    W, H = im.size
    px = im.load()
    y_ini = int(80 * H / 716)
    franja = im.crop((0, y_ini, int(62 * W / 1280), int(690 * H / 716)))
    esc = 3
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        _prep(franja, esc).save(f.name)
        r = subprocess.run([TESS, f.name, "-", "--psm", "6", "tsv"], capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    ys = []
    for linea in r.stdout.splitlines()[1:]:
        c = linea.split("\t")
        if len(c) >= 12 and c[11].strip() and int(c[9]) < 45 * esc / 3 * 2:
            ys.append((int(c[7]) + int(c[9]) / 2) / esc + y_ini)
    ys.sort()
    difs = sorted(b - a for a, b in zip(ys, ys[1:]) if b - a > 15)
    if not difs:
        return None
    px_por_10 = difs[len(difs) // 2]
    spot, yc = _spot_cian(im)
    if yc is None:
        return None
    a = -10.0 / px_por_10
    # 20-nov: el OCR leyó 7107 como 1107; 21-nov: sin flip ese 1107 pasaba (histograma ~6000 puntos corrido): rango del SPX
    if spot and 3000 < spot < 15000 and (not flip or abs(spot - flip) < 300):
        return a, spot - a * yc
    # 20-nov: si el número del spot no se lee, ancla en la caja naranja del Gamma Flip GB (a la derecha del gráfico)
    if flip:
        nar = [y for y in range(y_ini, int(690 * H / 716)) for x in range(int(900 * W / 1280), int(985 * W / 1280))
               if px[x, y][0] > 220 and 130 < px[x, y][1] < 200 and px[x, y][2] < 60]
        if len(nar) > 20:
            return a, flip - a * sorted(nar)[len(nar) // 2]
    return None


def histograma(im, flip=None):
    """Barras rojas (gamma negativa, crecen a la izquierda del cero) y verdes (positiva, a la derecha)."""
    W, H = im.size
    px = im.load()
    eje = _eje_precios(im, flip)
    if not eje:
        return {"barras": []}
    a, b = eje
    xmax = int(990 * W / 1280)

    def rojo(p): return p[0] > 190 and p[1] < 120 and p[2] < 120
    def verde(p): return p[1] > 150 and p[0] < 130 and p[2] < 160 and p[1] - p[0] > 60
    filas = {}
    # 30-nov: desde 70/716 (antes 85): con la ventana de 1722x1008 la barra del strike de ARRIBA (7370, el major positive)
    # quedaba en y ≈ 106–114 y no se leía; la Bitácora la mostraba como cálculo propio
    for y in range(int(70 * H / 716), int(690 * H / 716)):
        rx = [x for x in range(int(60 * W / 1280), xmax) if rojo(px[x, y])]
        gx = [x for x in range(int(60 * W / 1280), xmax) if verde(px[x, y])]
        filas[y] = (rx, gx)
    # el cero: donde terminan (a la derecha) las rachas rojas largas / empiezan las verdes.
    # 23-nov: con la racha CONTIGUA más larga de cada fila, no con el primer/último píxel: GexBot dibuja en el gráfico de
    # precios una línea verde fina del major positive (vertical entre strikes) y el mínimo de la fila caía en ella; el
    # cero se corría a la izquierda y todas las barras salían mal (8 barras diminutas, ninguna roja).
    def racha(xs):
        mejor, ini, prev = (0, None, None), None, None
        for x in xs:
            if prev is None or x - prev > 2:
                ini = x
            if x - ini + 1 > mejor[0]:
                mejor = (x - ini + 1, ini, x)
            prev = x
        return mejor
    LIM = int(470 * W / 1280)   # 23-nov: tope de largo en proporción al ancho (capturas de 1772 px recortaban la barra mayor)
    finales = []
    for rx, gx in filas.values():
        lr, _, fr = racha(rx)
        lg, ig, _ = racha(gx)
        if lr > 6:
            finales.append(fr)
        if lg > 6:
            finales.append(ig)
    if not finales:
        return {"barras": []}
    finales.sort()
    x0 = finales[len(finales) // 2]
    barras, filas_k = {}, {}
    for y, (rx, gx) in filas.items():
        # 20-nov: largo = de punta a punta (los puntos azules interrumpen la barra y contar píxeles la acortaba)
        # 28-nov: solo píxeles con GROSOR de barra (≥ 4 px de alto del mismo color): la línea punteada del major
        # positive / negative que GexBot dibuja en ese strike mide ~2 px y alargaba la barra hasta el final de la raya
        # (7200 del 25-nov 13:46: 638 en vez de ~512). Antes bastaba 1 px arriba o abajo (para no contar la línea del spot).
        def grueso(x, color):   # franja CONTINUA de ≥ 4 px (dos líneas finas juntas no son una barra)
            run = mejor = 0
            for yy in range(max(0, y - 4), min(H - 1, y + 5)):
                run = run + 1 if color(px[x, yy]) else 0
                mejor = max(mejor, run)
            return mejor >= 4
        # y CONTIGUA desde el cero (huecos ≤ 12 px: los puntos de cambio la interrumpen): la línea verde del historial que
        # baja vertical al final del gráfico (25-nov 15:44, x≈1286) pasaba como "gruesa" y estiraba 7200 de ~320 a 566
        def contigua(xs, paso):
            fin, orden = x0, sorted(xs, reverse=paso < 0)
            for i, x in enumerate(orden):
                if abs(x - fin) > 12 and not (abs(x - fin) <= 220 and tapado(fin, x) and len(orden) - i >= 20):
                    break
                fin = x
            return abs(fin - x0)
        # 11-dic (Guillermo: "la dimensión de las barras... un tema de proporcionalidad que está errado"): la barra del strike
        # donde está el precio queda tapada por la curva de precio azul que GexBot dibuja encima (7110 leía 73 en vez de ~460:
        # sus propios puntos de cambio marcaban 362-442). Un corte de hasta 220 px se salta si está CUBIERTO (≥ 70 % de las
        # columnas con algo dibujado a esa altura, no fondo negro) y la barra sigue gruesa ≥ 20 px después. Un hueco de fondo
        # negro (la línea verde vertical del historial, 25-nov) sigue cortando.
        def tapado(xa, xb):
            lo, hi = sorted((xa, xb))
            cols = range(lo + 1, hi)
            if not cols:
                return True
            llenas = sum(1 for xx in cols if any(max(px[xx, yy][:3]) > 70 for yy in range(max(0, y - 2), min(H - 1, y + 3))))
            return llenas >= 0.7 * len(cols)
        rr = [x for x in rx if x0 - LIM <= x <= x0 + 2 and grueso(x, rojo)]
        largo_r = contigua(rr, -1) if len(rr) >= 4 else 0
        gg = [x for x in gx if x0 - 2 <= x <= x0 + LIM and grueso(x, verde)]
        largo_g = contigua(gg, 1) if len(gg) >= 4 else 0
        if max(largo_r, largo_g) < 4:
            continue
        k = round((a * y + b) / 5) * 5
        valor = -largo_r if largo_r >= largo_g else largo_g
        filas_k.setdefault(k, []).append(y)
        if abs(valor) > abs(barras.get(k, 0)):
            barras[k] = valor

    # Sombra (barra oscura debajo de cada barra, pegada al cero) y puntos azules de "max change" (20-nov, control de
    # calidad contra el original: GexBot los dibuja y la capa debe verse igual)
    # 23-nov: la barra oscura es la gamma por OPEN INTEREST (comprobado con la captura del 20-nov 9:45: verdes claras
    # por volumen con oscuras ROJAS al otro lado, net gex OI -15,6, la más larga en el major negative OI 7100). Puede ir
    # al lado CONTRARIO de la barra clara, así que se busca a los dos lados: roja oscura a la izquierda, verde oscura a
    # la derecha. Antes solo se miraba del lado de la clara y se perdían justo los casos de flujo contra posicionamiento.
    # 28-nov: a qué ventana de "max change" corresponde cada punto, por el color más cercano de la leyenda de GexBot
    # (medido en la tabla de la captura del 25-nov 13:46): 1 min casi blanco ... 30 min azul marino
    LEYENDA = {1: (198, 221, 224), 5: (128, 210, 238), 10: (42, 153, 199), 15: (33, 104, 163), 30: (23, 43, 115)}

    def ventana_punto(c):
        if not (c[2] > c[0] + 30 and c[2] >= c[1] - 30):   # no es azul (quedó el color de la barra): ventana desconocida
            return None
        return min(LEYENDA, key=lambda n: sum((a - b) ** 2 for a, b in zip(c, LEYENDA[n])))

    def oscuro_r(p): return 90 < p[0] <= 190 and p[1] < 60 and p[2] < 60
    def oscuro_v(p): return 35 < p[1] <= 150 and p[0] < 50 and p[2] < 90 and p[1] > p[0] + 25
    # 28-nov: además el azul no puede quedar muy por debajo del verde: el verde de las barras (52,220,105) pasaba la
    # prueba vieja y cada barra se leía como una fila de 20-40 "puntos" falsos. Los puntos de GexBot van del celeste
    # casi blanco (1 min, 198,221,224) al azul marino (30 min, 23,43,115): todos con azul ≥ verde − 25.
    def azul(p): return p[2] > 100 and p[2] > p[0] + 20 and p[2] >= p[1] - 25 and p[0] < 210 and not rojo(p)
    sombras, puntos = {}, {}

    def largo_oscuro(y, paso, color):
        x, hueco, ext = x0 + (0 if paso < 0 else 1), 0, 0
        while 0 < x < W - 1 and abs(x - x0) < LIM and hueco <= 3:
            if color(px[x, y]):
                ext, hueco = abs(x - x0), 0
            else:
                hueco += 1
            x += paso
        return ext

    for k, ys in filas_k.items():
        y1, y2 = min(ys), max(ys)
        neg = barras[k] < 0
        izq, der = [], []
        for y in range(y2 + 1, min(H - 1, y2 + 11)):
            izq.append(largo_oscuro(y, -1, oscuro_r))
            der.append(largo_oscuro(y, 1, oscuro_v))
        # la sombra tiene varias filas de grosor; una sola fila larga es la línea punteada de major negative/positive
        izq.sort(reverse=True); der.sort(reverse=True)
        mi = izq[1] if len(izq) > 1 else 0
        md = der[1] if len(der) > 1 else 0
        if max(mi, md) >= 3:
            sombras[k] = -mi if mi > md else md
        vistos = []
        for y in range(max(0, y1 - 3), min(H - 1, y2 + 7)):
            xs = [x for x in range(max(0, x0 - LIM), min(W - 1, x0 + LIM)) if azul(px[x, y])]
            grupos, g = [], []
            for x in xs:
                if g and x - g[-1] > 2:
                    grupos.append(g); g = []
                g.append(x)
            if g:
                grupos.append(g)
            for g in grupos:
                if len(g) < 2:
                    continue
                cx = sum(g) // len(g)
                if any(abs(cx - v[0]) <= 3 for v in vistos):
                    continue
                # 28-nov: un punto es redondo (≤ ~9 px de alto); la línea vertical de la hora y las velas azules del precio,
                # que GexBot dibuja encima de las barras, son altas: se descartan por su alto
                col_az = lambda yy: any(azul(px[xx, yy]) for xx in range(max(0, cx - 1), min(W - 1, cx + 2)))
                alto, yy = 0, y
                while yy < H - 1 and col_az(yy) and alto < 20:
                    alto += 1; yy += 1
                yy = y - 1
                while yy > 0 and col_az(yy) and alto < 20:
                    alto += 1; yy -= 1
                if alto > 10:
                    vistos.append((cx, None))   # ocupa el lugar (no se vuelve a probar en la fila siguiente) pero no es punto
                    continue
                # 28-nov: el color del punto es el de sus píxeles AZULES más saturados (antes px[cx, y], que dentro de la
                # barra solía caer en el verde/rojo de la barra o en el borde difuminado: 5.646 puntos del 25-nov quedaron
                # guardados en verde 40,220,100 y se dibujaban verde sobre verde)
                az = [px[xx, yy] for xx in range(max(0, cx - 4), min(W - 1, cx + 5)) for yy in range(y, min(H - 1, y + 8)) if azul(px[xx, yy])]
                # 28-nov (2.ª): el píxel MÁS PURO = el más parecido a algún color de la leyenda. Antes se tomaba el "más azul"
                # por fórmula y ganaban los bordes mezclados con el verde de la barra (más claros): un punto azul marino
                # de 30 min sobre el final de la barra se leía celeste (109,190,199) y salía como 5 min (25-nov 14:47, 7200)
                c = min(az, key=lambda p: min(sum((a - b) ** 2 for a, b in zip(p, v)) for v in LEYENDA.values())) if az else px[cx, y]
                vistos.append((cx, [c[0], c[1], c[2]]))
        # solo los puntos del lado de su barra y dentro de su largo (+20 px): fuera de eso son la línea de la hora o velas
        # 28-nov: si la gamma del strike se achicó mucho, los puntos quedan lejos del final de la barra (25-nov 15:36,
        # 7200: barra ~300 px, puntos a 475 y 512). La línea de la hora y las velas ya se descartan por su alto, así que
        # el margen pasa de +90 px a todo el ancho útil del gráfico.
        tope = LIM
        pts = [[cx - x0, col, ventana_punto(col)] for cx, col in sorted(vistos, key=lambda v: v[0]) if col is not None and (cx - x0 <= 3 if neg else cx - x0 >= -3) and abs(cx - x0) <= tope]
        if pts:
            puntos[k] = pts
    return {"barras": sorted(barras.items()), "sombras": sorted(sombras.items()),
            "puntos": sorted(puntos.items()), "cero_x": x0}


# ------------------------------------------------------------------ GexBot State
def histograma_state(im, acel=None):
    """Histograma de GexBot State (20-nov): barras CIAN (long gamma) hacia la derecha del cero y VIOLETAS (short gamma)
    hacia la izquierda, cada una en su strike. Escala con la separación de etiquetas del eje; ancla = recuadro violeta
    del acelerador (en State hay dos recuadros cian, el del precio y el del freno, y se confunden)."""
    W, H = im.size
    px = im.load()
    eje = _eje_precios(im)
    if not eje:   # 2-dic: sin acelerador (fila cortada en la transmisión) igual se dibuja con el ancla del eje
        return {"barras": []}
    a = eje[0]
    y_ini, y_fin = int(70 * H / 716), int(690 * H / 716)   # 30-nov: desde 70 (antes 80): la barra de arriba quedaba afuera
    viol_caja = [y for y in range(y_ini, y_fin) for x in range(int(68 * W / 1280), int(135 * W / 1280))
                 if px[x, y][0] > 110 and px[x, y][1] < 100 and px[x, y][2] > 130]
    if len(viol_caja) >= 20 and acel:
        yv = sorted(viol_caja)[len(viol_caja) // 2]
        b = acel - a * yv
    else:
        # el acelerador quedó fuera del gráfico (sin recuadro violeta): se usa el ancla del eje (auditoría 20-nov:
        # 9 de 31 capturas salían sin barras por esto)
        b = eje[1]

    def cian(p): return p[0] < 90 and p[1] > 170 and p[2] > 190
    def viol(p): return p[0] > 120 and p[1] < 120 and p[2] > 160
    x0 = int(520 * W / 1280)
    # 30-nov (rediseño de State): el cero ya no está en x = 520/1280. Se busca donde EMPIEZAN las barras cian largas y
    # TERMINAN las violetas largas (el cero es común a todas); si no hay suficientes, queda el valor de antes.
    bordes = []
    for y in range(y_ini, y_fin, 2):
        run_c = run_v = 0
        for x in range(int(W * .25), int(W * .80)):
            q = px[x, y]
            if cian(q):
                run_c += 1
                if run_c == 15: bordes.append(x - 14)
            else:
                run_c = 0
            if viol(q):
                run_v += 1
            else:
                if run_v >= 15: bordes.append(x)
                run_v = 0
    if len(bordes) >= 4:
        from collections import Counter
        cand, n = Counter(bordes).most_common(1)[0]
        cerca = [b_ for b_ in bordes if abs(b_ - cand) <= 3]
        if len(cerca) >= 4:
            x0 = round(sum(cerca) / len(cerca))

    def extension(y, es, paso):
        x, hueco, ext = x0 + (1 if paso > 0 else 0), 0, 0
        while 0 < x < int(985 * W / 1280) and hueco <= 10:   # los puntos de cambio (hasta ~8 px) interrumpen la barra
            if es(px[x, y]):
                ext, hueco = abs(x - x0), 0
            elif ext and (cian(px[x, y]) or viol(px[x, y])):   # un punto del otro color no corta la barra, pero tampoco la alarga
                hueco = 0
            else:
                hueco += 1
            x += paso
        return ext
    barras, filas_k = {}, {}
    for y in range(y_ini, y_fin):
        c, v = extension(y, cian, 1), extension(y, viol, -1)
        if max(c, v) < 4:
            continue
        # grosor: la misma barra también en la fila de arriba o de abajo (descarta líneas de 1 px)
        if c >= 4 and not (cian(px[x0 + 2, y - 1]) or cian(px[x0 + 2, y + 1])):
            c = 0
        if v >= 4 and not (viol(px[x0 - 2, y - 1]) or viol(px[x0 - 2, y + 1])):
            v = 0
        if max(c, v) < 4:
            continue
        k = round((a * y + b) / 5) * 5
        cc, vv = barras.get(k, (0, 0))
        barras[k] = (max(cc, c), max(vv, v))
        filas_k.setdefault(k, []).append(y)
    # Puntos de cambio (como en Classic): racimos cortos cian/violeta/azules que no son parte de la barra
    def color_punto(p): return cian(p) or viol(p) or (p[2] > 110 and p[2] > p[0] + 40 and p[1] < 200)
    puntos = {}
    for k, ys in filas_k.items():
        c_len, v_len = barras[k]
        vistos = []
        for y in range(min(ys) - 3, max(ys) + 4):
            if not (0 <= y < H):
                continue
            g = []
            for x in list(range(max(1, x0 - 470), min(W - 1, x0 + 470))) + [None]:
                if x is not None and color_punto(px[x, y]):
                    g.append(x); continue
                if 2 <= len(g) <= 10:
                    cx = sum(g) // len(g)
                    # fuera del cuerpo de su barra (o más allá de su punta) y no pegado al cero
                    en_barra = (x0 < cx <= x0 + c_len - 3) or (x0 - v_len + 3 <= cx < x0)
                    # un punto es REDONDO: 3-9 filas de alto (la raya del freno/acelerador mide 1-2; las velas, más)
                    alto = 1
                    for d_ in (-1, 1):
                        yy = y + d_
                        while 0 <= yy < H and color_punto(px[cx, yy]) and alto < 14:
                            alto += 1; yy += d_
                    if 3 <= alto <= 9 and abs(cx - x0) > 3 and not en_barra and not any(abs(cx - v[0]) <= 3 for v in vistos):
                        q = px[cx, y]; vistos.append((cx, [q[0], q[1], q[2]]))
                g = []
        tope = max(c_len, v_len) + 90
        pts = [[cx - x0, col] for cx, col in sorted(vistos) if abs(cx - x0) <= tope]
        if pts:
            puntos[k] = pts
    # Columnas del "options profile" (20-nov, control de calidad): un punto ROJO y uno VERDE por strike a la derecha;
    # se guarda su desplazamiento en px respecto del centro de las columnas (x = 895 en una captura de 1280 de ancho)
    rojo_p = lambda p: p[0] > 180 and p[1] < 80 and p[2] < 80
    verde_p = lambda p: p[1] > 180 and p[0] < 150 and p[2] < 120
    xc = int(895 * W / 1280); xa_, xb_ = int(840 * W / 1280), int(965 * W / 1280)
    perfil = {}
    for y in range(y_ini, y_fin):
        r_ = [x for x in range(xa_, xb_) if rojo_p(px[x, y])]
        g_ = [x for x in range(xa_, xb_) if verde_p(px[x, y])]
        if len(r_) < 2 and len(g_) < 2:
            continue
        k = round((a * y + b) / 5) * 5
        d_ = perfil.setdefault(k, {"r": [], "g": []})
        if len(r_) >= 2: d_["r"].append(sum(r_) / len(r_) - xc)
        if len(g_) >= 2: d_["g"].append(sum(g_) / len(g_) - xc)
    perfil_l = [[k, round(sum(v["r"]) / len(v["r"]), 1) if v["r"] else None, round(sum(v["g"]) / len(v["g"]), 1) if v["g"] else None]
                for k, v in sorted(perfil.items())]
    return {"barras": [[k, cv[0], -cv[1]] for k, cv in sorted(barras.items())], "puntos": sorted(puntos.items()), "perfil": perfil_l}


def _rel_panel(im, x0, y0, x1, y1):
    """24-nov: recorte del PANEL DERECHO de State. Cuando la ventana es más alta que 16:9 (1772x1042) el panel no se
    estira: le sale una fila extra arriba ("next (11/25)") y todo baja la diferencia de alto. Las coordenadas son las
    del cuadro de 1280x716 a la altura 'normal' (W*716/1280) más ese corrimiento."""
    W, H = im.size
    hb = W * 716 / 1280
    dy = max(0, H - hb)
    return im.crop((int(x0 * W / 1280), int(y0 * hb / 716 + dy), int(x1 * W / 1280), int(y1 * hb / 716 + dy)))


def _etiqueta_eje_state(im, color):
    """4-dic: número de la etiqueta de color pegada al eje de precios de State (cian = major long gamma, violeta = major
    short gamma). Busca filas con mucho color en la franja de las etiquetas (entre la caja del spot y el gráfico), toma
    el bloque más alto (>= ~8 px a 716 de alto: una línea punteada no alcanza) y lee solo dígitos. None si no hay."""
    def es(p):
        r, g, b = p
        return (r < 90 and g > 190 and b > 190) if color == "cian" else (r > 110 and g < 110 and b > 130)
    W, H = im.size
    px = im.load()
    x0, x1 = int(64 * W / 1280), int(150 * W / 1280)
    filas = {}
    for y in range(int(70 * H / 716), int(690 * H / 716)):
        n = sum(1 for x in range(x0, x1) if es(px[x, y]))
        if n >= 0.25 * (x1 - x0):
            filas[y] = n
    grupos, g = [], []
    for y in sorted(filas):
        if g and y - g[-1] > 1:
            grupos.append(g)
            g = []
        g.append(y)
    if g:
        grupos.append(g)
    grupos = [g for g in grupos if len(g) >= 7.2 * H / 716]
    if not grupos:
        return None
    g = max(grupos, key=len)
    cols = [x for x in range(x0, x1) if sum(es(px[x, y]) for y in g) >= 0.6 * len(g)]
    if len(cols) < 20 * W / 1280:
        return None
    caja = im.crop((cols[0], g[0], cols[-1] + 1, g[-1] + 1)).convert("L")
    caja = caja.resize((caja.size[0] * 4, caja.size[1] * 4), Image.LANCZOS)
    for v in (caja, caja.point(lambda t: 0 if t < 110 else 255)):
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            v.save(f.name)
            r = subprocess.run([TESS, f.name, "-", "--psm", "7", "-c", "tessedit_char_whitelist=0123456789."],
                               capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
        Path(f.name).unlink(missing_ok=True)
        m = re.search(r"\d{4}\.\d{2}", r.stdout)
        if m:
            return float(m.group(0))
    return None


def gexbot_state(ruta):
    im = Image.open(ruta).convert("RGB")
    _rel = _rel_panel   # en State todos los recortes de esta función son del panel derecho
    crudo = ocr(_prep(_rel(im, 1005, 320, 1270, 480))).lower()
    t = crudo.replace(" ", "")
    d = {}
    # 20-nov: por ORDEN de filas (el OCR destroza "gamma"/"short": "gamwna", "shori"): 1.ª fila "major" = long gamma
    # (freno), 2.ª = short gamma (acelerador); el número es el último de la fila
    mayores = []
    for l in crudo.splitlines():
        if "maj" in l or "gam" in l:
            m = re.search(r"(\d{4}\.\d+)\s*$", l.strip())
            if m:
                mayores.append(_num(m.group(1)))
    mayores += [None, None]
    d["freno_gamma"], d["acelerador_gamma"] = mayores[0], mayores[1]
    # Lectura principal: solo la columna de valores, ampliada y con dígitos (el OCR de la fila completa se come un
    # dígito: "7100.000" -> "700.000"). Control de calidad 20-nov: 31/31 capturas correctas.
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            _prep(_rel(im, 1140, 437, 1272, 478), 4).save(f.name)
            r = subprocess.run([TESS, f.name, "-", "--psm", "6", "-c", "tessedit_char_whitelist=0123456789."],
                               capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
        Path(f.name).unlink(missing_ok=True)
        vals = [_num(x) for x in re.findall(r"\d{4}\.\d+", r.stdout)]
        if len(vals) >= 2 and all(1000 < v < 20000 for v in vals[:2]):
            d["freno_gamma"], d["acelerador_gamma"] = vals[0], vals[1]
    except Exception:
        pass
    try:
        d.update(histograma_state(im, d.get("acelerador_gamma")))
    except Exception:
        d["barras"] = []
    m = re.search(r"spot(" + NUM + ")", t)
    d["spot"] = _num(m.group(1)) if m else None
    if d["spot"] and d["spot"] > 100000:   # el OCR a veces se come el punto: 717756 -> 7177.56
        d["spot"] /= 100
    # 30-nov: GexBot rediseñó State (desde el 27-nov: panel con "options profile" arriba de "update"/"volume"): los
    # recortes fijos de arriba caen en otro lado (spot leído 7925 con el SPX en 7326, sin freno/acelerador). Se lee el
    # panel derecho entero por texto y, si da valores sanos, manda esa lectura.
    try:
        W, H = im.size
        # 2-dic: el panel bajó (la fila "major long gamma" quedó en el 83 % de la altura y la de short gamma cortada por el
        # borde de la transmisión): se lee hasta el 88 % y, si no aparece long gamma, hasta el 95 %
        tp = ocr(_prep(im.crop((int(W * .82), int(H * .45), W, int(H * .88))))).lower()
        if not re.search(r"long\s*gamma\s*\d{4}\.\d+", tp):
            tp = ocr(_prep(im.crop((int(W * .82), int(H * .45), W, int(H * .95))))).lower()
        sp = re.search(r"spot\s*(\d{4}\.\d+)", tp)
        lg = re.search(r"long\s*gamma\s*(\d{4}\.\d+)", tp.replace("major", "major "))
        sg = re.search(r"short\s*gamma\s*(\d{4}\.\d+)", tp)
        sp_, lg_, sg_ = (_num(x.group(1)) if x else None for x in (sp, lg, sg))
        if sp_ and 1000 < sp_ < 20000:
            if not d["spot"] or abs(d["spot"] - sp_) > 2:
                d["spot"] = sp_
            for k_, v_ in (("freno_gamma", lg_), ("acelerador_gamma", sg_)):
                if v_ and abs(v_ - sp_) < 600 and (not d.get(k_) or abs(d[k_] - sp_) >= 600):
                    d[k_] = v_
            if not d.get("barras"):
                d.update(histograma_state(im, d.get("acelerador_gamma")))
    except Exception:
        pass
    # 4-dic: desde el 3-dic el panel derecho de State ya no muestra "update"/"volume" (spot, major long/short gamma):
    # quedó "options profile" en su lugar y la capa llegaba vacía a la bitácora (0 de 1.406 registros el 3-dic). Los
    # dos niveles siguen en las etiquetas del eje del gráfico: cian = major long gamma (freno), violeta = major short
    # gamma (acelerador). Se leen de ahí cuando el panel no los dio. Si el nivel cae fuera del rango del gráfico no hay
    # etiqueta y queda en None (correcto: no se inventa). Probado sobre 26 capturas del 2, 3 y 4-dic: 35 de 52 niveles.
    if not d.get("freno_gamma") or not d.get("acelerador_gamma"):
        try:
            # el OCR a veces cambia el 7 inicial por un 1 (7327.73 -> 1327.73): un spot del SPX bajo 2000 no sirve
            sp = d.get("spot")
            if not sp or not 2000 < sp < 20000:
                sp, _ = _spot_cian(im)
                if sp and 2000 < sp < 20000:
                    d["spot"] = sp
                else:
                    sp = None
            for k_, color in (("freno_gamma", "cian"), ("acelerador_gamma", "violeta")):
                if d.get(k_):
                    continue
                v = _etiqueta_eje_state(im, color)
                if v and 1000 < v < 20000 and (not sp or abs(v - sp) < 600):
                    d[k_] = v
            if d.get("acelerador_gamma") and not d.get("barras"):
                d.update(histograma_state(im, d["acelerador_gamma"]))
        except Exception:
            pass
    return d


# ------------------------------------------------------------------ Tradytics (página "Options market")
def tradytics(ruta):
    im = Image.open(ruta).convert("RGB")
    t = ocr(_prep_claro(im, 2), psm=3).lower()
    d = {"sentimiento": None}
    m = re.search(r"leaning\s+(bullish|bearish)", t) or re.search(r"\b(bullish|bearish|neutral)\b", t)
    if m:
        d["sentimiento"] = m.group(1)
    m = re.search(r"spent\s*\$?\s*(" + NUM + r")\s*([mb])\s*more on (puts|calls)", t)
    if m:
        d["exceso_prima"] = {"monto": _num(m.group(1)), "unidad": m.group(2), "lado": m.group(3)}
    # 20-nov (control de calidad): las tres tarjetas de arriba, igual que en la página original
    try:
        W, H = im.size
        tc = ocr(_prep_claro(im.crop((int(W * .148), int(H * .138), int(W * .992), int(H * .342))), 2), psm=6)
        tl = tc.lower()
        m = re.search(r"\b(bullish|bearish|neutral)\b", tl)
        if m:
            d["sentimiento"] = m.group(1)
        m = re.search(r"spent\s*\$?\s*(\d+(?:\.\d+)?)\s*([mb])\s*more on (puts|calls)", tl)
        if m:
            d["exceso_prima"] = {"monto": float(m.group(1)), "unidad": m.group(2), "lado": m.group(3)}
        m = re.search(r"\$\s*(\d{3}\.\d{2})\s*[-–]\s*\$\s*(\d{3}\.\d{2})", tc)
        if m:
            d["spy_rango"] = [float(m.group(1)), float(m.group(2))]
        m = re.search(r"spy is at \$\s*(\d{3}\.\d{2})", tl)
        if m:
            d["spy"] = float(m.group(1))
        m = re.search(r"\b(iv (?:near|above|below|elevated|cheap|rich|in line)[a-z ]*?)(?:\n|$|  )", tl)
        if m:
            d["vol"] = m.group(1).strip()
        m = re.search(r"options price ([\d.]+)% daily swings, ([a-z ]+?) the ([\d.]+)%", tl)
        if m:
            d["vol_detalle"] = {"implicita": float(m.group(1)), "relacion": m.group(2).strip(), "realizada": float(m.group(3))}
    except Exception:
        pass
    # 30-nov: Tradytics rediseñó las tarjetas (Intraday sentiment · Volatility pressure · Weekly sentiment); ya no trae
    # el rango ni el precio de SPY. El "Leaning bullish" va en VERDE y _prep_claro lo borraba: el sentimiento salía del
    # "Neutral" de la tarjeta semanal. Se lee cada tarjeta por separado con el canal mínimo (el color queda oscuro).
    try:
        import numpy as np
        W, H = im.size

        def tarjeta(x0, x1):
            a = np.asarray(im.crop((int(W * x0), int(H * .165), int(W * x1), int(H * .33))))
            g = Image.fromarray(a.min(axis=2))
            g = g.resize((g.width * 2, g.height * 2)).point(lambda v: 0 if v < 150 else 255)
            return [l.strip() for l in ocr(g, psm=6).lower().splitlines() if l.strip()]
        t1, t2, t3 = tarjeta(.075, .355), tarjeta(.375, .655), tarjeta(.675, .95)
        if t1 and "intraday" in t1[0] and len(t1) > 1:
            m = re.search(r"\b(bullish|bearish|neutral)\b", t1[1])
            if m:
                d["sentimiento"] = m.group(1)
            m = re.search(r"spent\s*\$?\s*(\d+(?:\.\d+)?)\s*([mb])\s*more on (puts|calls)", " ".join(t1))
            if m:
                d["exceso_prima"] = {"monto": float(m.group(1)), "unidad": m.group(2), "lado": m.group(3)}
        pres = t2[1] if t2 and "volatility" in t2[0] and len(t2) > 1 else None
        sem = re.search(r"\b(bullish|bearish|neutral)\b", t3[1]) if t3 and "weekly" in t3[0] and len(t3) > 1 else None
        if pres or sem:
            d["vol"] = (f"presión {pres}" if pres else "") + (f" · semanal {sem.group(1)}" if sem else "")
            d["vol"] = d["vol"].strip(" ·")
    except Exception:
        pass
    return d


# ------------------------------------------------------------------ HIRO
def _eje_hiro(im):
    """Escala del eje derecho de HIRO: valor (miles de millones) = a*y + b, leyendo las etiquetas (200M, -400M, -1B...).
    Devuelve (a, b, paso_entre_etiquetas) o None."""
    W, H = im.size
    x_a, x_b, y_a, y_b = int(W * 0.926), int(W * 0.977), int(H * 0.2), int(H * 0.92)
    c = im.crop((x_a, y_a, x_b, y_b))
    g = c.convert("L").point(lambda v: 0 if v > 120 else 255).resize((c.width * 3, c.height * 3), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        g.save(f.name)
        r = subprocess.run([TESS, f.name, "-", "--psm", "6", "tsv"], capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    pts = []
    for l in r.stdout.splitlines()[1:]:
        q = l.split("	")
        if len(q) < 12 or not q[11].strip():
            continue
        tok = q[11].strip().replace("O", "0").replace("D", "0").replace("o", "0")
        m = re.match(r"^[-“”~—–]?\s*(\d+(?:\.\d+)?)\s*([MB])$", tok)
        if not m:
            continue
        mag = float(m.group(1)) / (1000 if m.group(2) == "M" else 1)
        y = (int(q[7]) + int(q[9]) / 2) / 3 + y_a
        pts.append((y, mag))
    if len(pts) < 3:
        return None
    # el signo: el eje baja hacia abajo; se prueba dónde está el cero (entre etiquetas) y se queda el mejor ajuste lineal
    pts.sort()
    mejor = None
    for corte in range(len(pts) + 1):
        vals = [(y, m if i < corte else -m) for i, (y, m) in enumerate(pts)]
        n = len(vals); my = sum(y for y, _ in vals) / n; mv = sum(v for _, v in vals) / n
        sxx = sum((y - my) ** 2 for y, _ in vals)
        if not sxx:
            continue
        a = sum((y - my) * (v - mv) for y, v in vals) / sxx
        b = mv - a * my
        err = sum((v - (a * y + b)) ** 2 for y, v in vals)
        if a < 0 and (mejor is None or err < mejor[0]):
            mejor = (err, a, b)
    if not mejor:
        return None
    _, a, b = mejor
    difs = sorted(abs(a) * (pts[i + 1][0] - pts[i][0]) for i in range(len(pts) - 1) if pts[i + 1][0] - pts[i][0] > 15)
    paso = difs[len(difs) // 4] if difs else 0.1   # cuartil bajo: entre etiquetas vecinas (hay saltos por etiquetas no leídas)
    # confiable si las etiquetas caen sobre la recta (error medio < 1/4 de paso) y hay al menos 4
    rms = (mejor[0] / len(pts)) ** 0.5
    return a, b, paso, len(pts) >= 4 and rms < 0.25 * paso


def _empieza_con_menos(caja):
    """¿El primer carácter blanco del recuadro es una raya horizontal corta (signo menos)?"""
    W, H = caja.size
    px = caja.load()
    cols = [x for x in range(W) if any(px[x, y] > 185 for y in range(H))]
    if not cols:
        return False
    seg = [cols[0]]
    for x in cols[1:]:
        if x - seg[-1] > 1:
            break
        seg.append(x)
    filas = [y for y in range(H) if any(px[x, y] > 185 for x in seg)]
    alto, ancho = (max(filas) - min(filas) + 1) if filas else 99, len(seg)
    return alto <= max(3, H // 5) and ancho >= 3


def _hiro_caja(im, azul):
    """Valor de la etiqueta azul del eje derecho (HIRO total acumulado), p. ej. 2.71B.
    La caja es un RELLENO azul horizontal (la línea azul del gráfico es fina): se buscan filas con una racha
    larga de azul en la franja del eje (~90-98 % del ancho)."""
    W, H = im.size
    px = im.load()
    x0, x1 = int(W * 0.90), int(W * 0.975)
    filas = []
    for y in range(int(H * 0.05), int(H * 0.95)):
        # 20-nov: se CUENTAN los píxeles del color (el texto blanco parte el relleno en rachas cortas, p. ej. "707M");
        # la línea del gráfico mide 1-2 px y no llega a 12
        xs = [x for x in range(x0, x1) if azul(px[x, y])]
        if len(xs) >= 12:
            filas.append((y, min(xs), max(xs) + 1))
    if not filas:
        return {"hiro_bn": None}
    bloques, cur = [], [filas[0]]
    for f in filas[1:]:
        if f[0] - cur[-1][0] > 2:
            bloques.append(cur); cur = []
        cur.append(f)
    bloques.append(cur)
    def blancos(b):   # la caja del valor tiene texto blanco adentro; el botón/línea no
        ya, yb = b[0][0], b[-1][0]
        xa, xb = min(f[1] for f in b), max(f[2] for f in b)
        return sum(1 for y in range(ya, yb + 1) for x in range(xa, xb) if min(px[x, y]) > 180)
    cand = [b for b in bloques if 6 <= b[-1][0] - b[0][0] <= 22]
    if not cand:
        return {"hiro_bn": None}
    b = max(cand, key=blancos)
    ya, yb = b[0][0], b[-1][0]
    xa, xb = min(f[1] for f in b), max(f[2] for f in b)
    from PIL import ImageOps
    caja = im.crop((xa - 4, ya - 3, xb + 10, yb + 4)).convert("L")   # 20-nov: más ancho (la M quedaba cortada)
    import os
    if os.environ.get("DEBUG_HIRO"): print("caja", xa, ya, xb, yb, [ (b[0][0], b[-1][0]) for b in cand])
    t = ""
    cands = []
    # Mejor variante medida (19-nov): gris invertido x10 + borde blanco, psm 7. El punto decimal casi siempre
    # se pierde ("271B" = 2.71B): HIRO muestra 2 decimales, asi que se repone.
    for esc, umbral in ((6, 200), (10, 200), (10, None), (8, 170), (6, None)):   # (6/10, 200) = solo el texto blanco
        g = Image.eval(caja, (lambda v: 255 - v) if umbral is None else (lambda v, u=umbral: 0 if v > u else 255))
        g = ImageOps.expand(g.resize((caja.size[0] * esc, caja.size[1] * esc), Image.LANCZOS), border=20, fill=255)
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            g.save(f.name)
            r = subprocess.run([TESS, f.name, "-", "--psm", "7", "-c", "tessedit_char_whitelist=0123456789.-BMK"],
                               capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
        Path(f.name).unlink(missing_ok=True)
        t = r.stdout.strip()
        if os.environ.get("DEBUG_HIRO"): print("variante", esc, umbral, repr(t))
        # la "B" final se lee muchas veces como "8": "2718" = 2.71B
        # 18-dic: también con 1 decimal ("13.48" = 13.4B): HIRO siempre trae la unidad, así que un 8 final sin letra es la B
        if re.fullmatch(r"-?\d{3,}8", t) or re.fullmatch(r"-?\d+\.\d{1,2}8", t):   # también "-1.498" = -1.49B
            t = t[:-1] + "B"
        # una B EN MEDIO del número es un 8 ("-1B4M" = -184M, "-B06M" = -806M): solo la última letra es la unidad
        if len(t) > 1 and t[-1] in "MBK":
            t = t[:-1].replace("B", "8") + t[-1]
        m = re.search(r"(-?)(\d+)(\.\d+)?\s*([MBK])", t)
        if m:
            entero, dec = m.group(2), m.group(3)
            u = m.group(4)
            # 20-nov: HIRO muestra 2 decimales SOLO en B ("2.62B"); en M va entero ("803M"): si no, 803M salía 0,008 B
            if not dec and len(entero) >= 3 and u == "B":
                entero, dec = entero[:-2], "." + entero[-2:]
            v = float(m.group(1) + entero + (dec or ""))
            # 20-nov: el OCR se come el signo menos ("-482M" -> "482M"): se mira la forma del primer carácter blanco
            if v > 0 and _empieza_con_menos(caja):
                v = -v
            u = m.group(4)
            cands.append((v / 1000 if u == "M" else v / 1e6 if u == "K" else v, t))
    # 20-nov: se elige la lectura que coincide con la ALTURA del recuadro en el eje (el OCR a veces lee mal:
    # "-184M" salía "-1.0B"); si ninguna coincide, se usa el valor que da el eje en esa altura
    yc = (ya + yb) / 2
    eje = _eje_hiro(im)
    if not cands:
        return {"hiro_bn": None, "texto": t}
    if eje and len({round(c[0], 4) for c in cands}) > 1:
        a_, b_, paso, ok = eje
        if ok:   # el eje solo ELIGE entre lecturas del OCR (la más cercana a la altura del recuadro); nunca las reemplaza
            est = a_ * yc + b_
            c = min(cands, key=lambda c: abs(c[0] - est))
            return {"hiro_bn": c[0], "texto": c[1]}
    return {"hiro_bn": cands[0][0], "texto": cands[0][1]}



def hiro(ruta):
    """HIRO real (modo Put/Call): recuadro AZUL = calls, NARANJA = puts, en miles de millones.
    hiro_bn se mantiene (= el azul) por compatibilidad con la confluencia."""
    im = Image.open(ruta).convert("RGB")
    c = _hiro_caja(im, lambda p: p[2] > 170 and p[2] - p[0] > 90 and p[1] > 70)
    p = _hiro_caja(im, lambda q: q[0] > 180 and 80 < q[1] < 160 and q[2] < 100 and q[0] - q[2] > 100)
    try:   # 20-nov: la curva COMPLETA del día (la imagen la trae dibujada entera)
        curva = hiro_curva(im, c.get("hiro_bn"), p.get("hiro_bn"))
    except Exception:
        curva = []
    return {"hiro_bn": c.get("hiro_bn"), "calls_bn": c.get("hiro_bn"), "puts_bn": p.get("hiro_bn"),
            "texto": c.get("texto"), "texto_puts": p.get("texto"), "curva": curva}


# ------------------------------------------------------------------ Bola 8 (Sonar)
def _fuerza01(v):
    """La fuerza se usa en escala 0-1 (umbral 0.6 en confluencia). Si llega como porcentaje (72 o 72%) se pasa a 0.72;
    un valor fuera de 0-100 se descarta (lectura mala) en vez de votar con él."""
    if v is None:
        return None
    if 1 < v <= 100:
        v = v / 100
    return v if 0 <= v <= 1 else None


def bola8_sonar(ruta):
    im = Image.open(ruta).convert("RGB")
    W, H = im.size
    t = ocr(_prep_claro(im.crop((int(W * 0.6), 0, W, int(H * 0.45))), 3)).lower()
    d = {}
    m = re.search(r"bias:?\s*(bullish|bearish|neutral)", t)
    d["sesgo"] = m.group(1) if m else None
    m = re.search(r"strength:?\s*(" + NUM + ")", t)
    d["fuerza"] = _fuerza01(_num(m.group(1))) if m else None
    m = re.search(r"target\s*1:?\s*(" + NUM + ")", t)
    d["objetivo1"] = _num(m.group(1)) if m else None
    m = re.search(r"target\s*2:?\s*(" + NUM + ")", t)
    d["objetivo2"] = _num(m.group(1)) if m else None
    m = re.search(r"price:?\s*(" + NUM + ")", t)
    d["precio"] = _num(m.group(1)) if m else None
    try:
        d["curva"] = sonar_curva(im)
    except Exception:
        d["curva"] = []
    return d


def sonar_curva(im):
    """Curva 'Sonar' de la Bola 8 (20-nov, control de calidad): [[strike, valor 0-1], ...].
    Gráfico de matplotlib: marco negro (x = 0..1 entre sus bordes), eje de strikes a la derecha (etiquetas OCR)."""
    W, H = im.size
    px = im.load()
    negro = lambda p: max(p) < 60
    # bordes del marco: columnas con una línea negra vertical larga
    cols = [x for x in range(W) if sum(1 for y in range(int(H * .15), int(H * .85)) if negro(px[x, y])) > H * .5]
    if len(cols) < 2:
        return []
    xa, xb = min(cols), max(cols)
    filas = [y for y in range(H) if sum(1 for x in range(xa, xb) if negro(px[x, y])) > (xb - xa) * .8]
    ya, yb = min(filas), max(filas)
    # eje de strikes: etiquetas a la derecha del marco
    c = im.crop((xb + 4, ya - 10, min(W, xb + 60), yb + 10))
    g = c.convert("L").resize((c.width * 3, c.height * 3), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        g.save(f.name)
        r = subprocess.run([TESS, f.name, "-", "--psm", "6", "tsv", "-c", "tessedit_char_whitelist=0123456789"],
                           capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    pts = []
    for l in r.stdout.splitlines()[1:]:
        q = l.split("	")
        if len(q) >= 12 and re.fullmatch(r"\d{4}", q[11].strip() or "x"):
            pts.append(((int(q[7]) + int(q[9]) / 2) / 3 + ya - 10, int(q[11])))
    if len(pts) < 3:
        return []
    n = len(pts); my = sum(y for y, _ in pts) / n; mk = sum(k for _, k in pts) / n
    a = sum((y - my) * (k - mk) for y, k in pts) / sum((y - my) ** 2 for y, _ in pts)
    b = mk - a * my
    y_de = lambda k: (k - b) / a
    azul = lambda p: p[2] > 200 and p[2] - p[0] > 40 and p[0] < 200 and p[1] < 200
    # fuera de la leyenda (arriba a la derecha del marco: tiene una rayita azul "Sonar")
    leyenda = lambda x, y: x > xa + 0.78 * (xb - xa) and y < ya + 0.22 * (yb - ya)
    xs_fila = lambda y: [x for x in range(xa + 1, xb - 1) if azul(px[x, int(round(y))]) and not leyenda(x, y)]
    k_ini, k_fin = int(round(min(a * ya + b, a * yb + b) / 5) * 5), int(round(max(a * ya + b, a * yb + b) / 5) * 5)
    vert, tapados = {}, []
    for k in range(k_ini, k_fin + 1, 5):
        y = y_de(k)
        if not (ya + 2 < y < yb - 2):
            continue
        xs = xs_fila(y)
        if not xs:   # vértice tapado (p. ej. por la línea gruesa del objetivo): se proyecta después
            tapados.append(k); continue
        arriba, abajo = xs_fila(y - 3), xs_fila(y + 3)
        mx = sum(xs) / len(xs)
        ma = sum(arriba) / len(arriba) if arriba else mx
        mb = sum(abajo) / len(abajo) if abajo else mx
        if ma < mx and mb < mx:      # pico: la punta es fina, se busca el máximo en ±2 filas
            x = max(xx for dy in (-2, -1, 0, 1, 2) for xx in (xs_fila(y + dy) or [0]))
        elif ma > mx and mb > mx:    # valle
            x = min(xx for dy in (-2, -1, 0, 1, 2) for xx in (xs_fila(y + dy) or [10 ** 6]))
        else:
            # vértice en un tramo que sigue de largo: está entre los píxeles de la fila de arriba y los de la de abajo
            # (con un tramo casi horizontal la mediana se corre; 7105 daba 0,34 y el original es 0,26)
            # el eje tiene ~2 px de imprecisión: se busca en ±4 filas la fila donde la línea CAMBIA de dirección
            cen = {}
            for r_ in range(int(round(y)) - 6, int(round(y)) + 7):
                q_ = xs_fila(r_)
                if q_:
                    cen[r_] = sum(q_) / len(q_)
            mejor_r, mejor_c = None, -1
            for r_ in range(int(round(y)) - 4, int(round(y)) + 5):
                if r_ - 1 in cen and r_ in cen and r_ + 1 in cen:
                    curv = abs((cen[r_ + 1] - cen[r_]) - (cen[r_] - cen[r_ - 1]))
                    if curv > mejor_c:
                        mejor_r, mejor_c = r_, curv
            x = cen[mejor_r] if mejor_r is not None else sorted(xs)[len(xs) // 2]
        vert[k] = x
    # vértices tapados: se proyecta cada tramo (desde el vértice vecino, pasando por el último píxel visible) hasta la fila
    for k in tapados:
        y = y_de(k); est = []
        for vec, paso in ((k - 5, 1), (k + 5, -1)):
            if vec not in vert:
                continue
            yv = y_de(vec)
            for dy in range(1, 15):
                yy = y + (dy if yv > y else -dy)
                if (yy - y) * (yv - y) <= 0 or abs(yy - y) >= abs(yv - y):
                    break
                xs = xs_fila(yy)
                if xs:
                    xp = min(xs, key=lambda x: abs(x - (vert[vec] + (x - vert[vec]))))   # el píxel del tramo
                    xp = max(xs) if vert[vec] < max(xs) else min(xs)
                    est.append(vert[vec] + (xp - vert[vec]) * (y - yv) / (yy - yv))
                    break
        if est:
            vert[k] = sum(est) / len(est)
    return [[k, round(min(1.0, max(0.0, (vert[k] - xa) / (xb - xa))), 3)] for k in sorted(vert)]


def bola8_texto(ruta):
    """Bola 8 en texto (desde 20-nov, v1.0.37). Sesgo = 'Trend' (Up/Down), con su 'Strength', como el Sonar."""
    t = Path(ruta).read_text(encoding="utf-8").lower()

    def num(pat):
        m = re.search(pat + r":?\s*\$?(" + NUM + ")", t)
        return _num(m.group(1)) if m else None
    m = re.search(r"(?m)^trend:?\s*(up|down|neutral|sideways)", t)
    sesgo = {"up": "bullish", "down": "bearish"}.get(m.group(1), "neutral") if m else None
    bias = lambda pat: (lambda x: x.group(1) if x else None)(re.search(pat + r":?\s*(bullish|bearish|neutral)", t))
    d = {"sesgo": sesgo, "fuerza": _fuerza01(num(r"strength")), "objetivo1": num(r"target 1"), "objetivo2": num(r"target 2"),
         "precio": num(r"(?m)^price"), "cierre_previsto": num(r"predicted close"), "calls": num(r"(?m)^calls"),
         "puts": num(r"(?m)^puts"), "sesgo_corto": bias(r"short term bias"), "sesgo_largo": bias(r"long term bias")}
    # 27-nov (análisis de Discord, Guillermo eligió capturarlo): el texto trae mucho más que la Sonar
    d.update({"corto": num(r"(?m)^short term"), "largo": num(r"(?m)^long term"), "centro": num(r"(?m)^center"),
              "rango": num(r"(?m)^range"), "nivel_delta": num(r"(?m)^delta"), "nivel_gamma": num(r"(?m)^gamma"),
              "nivel_interes": num(r"(?m)^interest"), "nivel_sonar": num(r"(?m)^sonar"), "nivel_volumen": num(r"(?m)^volume")})
    m = re.search(r"prediction for spx - (\d\d)-(\d\d)-(\d{4}) (\d\d:\d\d:\d\d) - version: ([\w.\- ]+?)\s*$", t, re.M)
    if m:
        d["hora_calculo"] = f"{m.group(3)}-{m.group(1)}-{m.group(2)}T{m.group(4)}"   # hora ET en que la Bola 8 calculó
        d["version"] = m.group(5).strip()
        hh, mm = int(m.group(4)[:2]), int(m.group(4)[3:5])
        d["post_cierre"] = hh * 60 + mm > _cierre_et(d["hora_calculo"][:10])
    # pronóstico del día siguiente: "Forecasts: 11-30-2026: Target: 7300.0 Direction: Up"
    m = re.search(r"forecasts?:?\s*(\d\d)-(\d\d)-(\d{4}):?\s*target:?\s*\$?(" + NUM + r")\s*direction:?\s*(up|down|neutral|sideways)", t)
    if m:
        d["pronostico"] = {"fecha": f"{m.group(3)}-{m.group(1)}-{m.group(2)}", "objetivo": _num(m.group(4)), "direccion": m.group(5)}
    # operaciones de ejemplo: "BUY +1 Butterfly SPX 100 27 Nov 26 7295/7245/7195 PUT @21.35 LMT"
    ops = []
    for nombre, linea in re.findall(r"(?m)^(butterfly|iron condor|sonar|vertical):[^\n]*\n\s*((?:buy|sell)[^\n]*)", t):
        mo = re.search(r"(buy|sell)\s*([+-]?\d+)\s+([a-z ]+?)\s+spx\s+100\s+(\d+ \w+ \d+)\s+([\d./]+)\s+([a-z/]+)\s*@\s*(" + NUM + ")", linea)
        if mo:
            ops.append({"modelo": nombre, "lado": mo.group(1), "cant": int(mo.group(2)), "tipo": mo.group(3).strip(), "vence": mo.group(4),
                        "strikes": [_num(s) for s in mo.group(5).split("/")], "clase": mo.group(6), "lmt": _num(mo.group(7))})
    if ops:
        d["operaciones"] = ops
    return d


def bola8_completa(ruta):
    """27-nov: la Bola 8 de un informe = su TEXTO (todos los campos; el Trend acierta más que el sesgo de la Sonar) + la
    CURVA de la imagen Sonar de la misma marca (AAAAMMDDhhmm, ±1 min). Sin texto, queda la Sonar como antes."""
    p = Path(ruta)
    marca = p.name.split("_")[1][:12]
    vecinas = {marca}
    try:
        import datetime as _dt
        t = _dt.datetime.strptime(marca, "%Y%m%d%H%M")
        vecinas |= {(t + _dt.timedelta(minutes=k)).strftime("%Y%m%d%H%M") for k in (-1, 1)}
    except Exception:
        pass
    buscar = lambda suf: next((x for m in sorted(vecinas) for x in [p.parent / f"bola8_{m}_{suf}"] if x.exists()), None)
    txt = p if p.suffix == ".txt" else buscar("texto.txt")
    son = p if p.suffix == ".png" else buscar("sonar.png")
    if not txt:
        d = bola8_sonar(str(son)) if son else None
        if not d:
            return None
        d["fuente"] = "sonar"
    else:
        d = bola8_texto(str(txt))
        d["fuente"] = "texto"
    if son and txt:
        try:
            s = bola8_sonar(str(son)) or {}
            if s.get("curva"):
                d["curva"] = s["curva"]
            d["sonar"] = {k: s.get(k) for k in ("sesgo", "fuerza") if s.get(k) is not None}   # para comparar con el texto
        except Exception:
            pass
    pan = buscar("paneles.png")
    if pan:
        try:
            q = bola8_paneles(str(pan))
            if q:
                d["paneles"] = q
        except Exception:
            pass
    return d


def bola8_paneles(ruta):
    """27-nov: cuadro de 4 paneles de la Bola 8 (matplotlib 1200x800): Volume, Interest (OI), Gamma, Delta. De cada uno,
    sesgo y Prediction (título) + strikes con más Puts y más Calls (leyenda). None si la imagen no es el cuadro."""
    im = Image.open(ruta).convert("RGB")
    W, H = im.size
    sx, sy = W / 1200, H / 800
    cajas = {"volumen": (150, 72, 573, 172), "interes": (657, 72, 1080, 172), "gamma": (150, 408, 573, 508), "delta": (657, 408, 1080, 508)}
    out = {}
    for clave, (x0, y0, x1, y1) in cajas.items():
        t = _ocr_celda(im, (int(x0 * sx), int(y0 * sy), int(x1 * sx), int(y1 * sy)), psm=6, esc=3).lower()
        m = re.search(r"(bullish|bearish|neutral)\s*prediction:?\s*(" + NUM + ")", t)
        p = lambda pat: (lambda x: _num(x.group(1)) if x else None)(re.search(pat + r"\s*:?\s*(" + NUM + ")", t))
        out[clave] = {"sesgo": m.group(1) if m else None, "prediccion": _num(m.group(2)) if m else None,
                      "puts": p(r"puts"), "calls": p(r"calls"), "precio": p(r"price")}
    if not any(v["sesgo"] for v in out.values()):
        return None
    m = re.search(r"(\d\d)-(\d\d)-(\d{4}) (\d\d:\d\d:\d\d)", _ocr_celda(im, (int(300 * sx), int(10 * sy), int(900 * sx), int(40 * sy)), psm=7, esc=2))
    if m:
        out["hora_calculo"] = f"{m.group(3)}-{m.group(1)}-{m.group(2)}T{m.group(4)}"
    return out


# ------------------------------------------------------------------ Tradytics /gexz (canal de texto #tradytics-bot)
def _ocr_tsv(im, caja, esc=2, psm=11, lista=None):
    """OCR con posiciones: [(texto, xc, yc)] en coordenadas de la imagen original."""
    from PIL import ImageOps
    x0, y0, x1, y1 = caja
    c = ImageOps.invert(im.crop(caja).convert("L"))
    c = c.resize((c.width * esc, c.height * esc), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        c.save(f.name)
        cmd = [TESS, f.name, "-", "--psm", str(psm)] + (["-c", "tessedit_char_whitelist=" + lista] if lista else []) + ["tsv"]
        r = subprocess.run(cmd, capture_output=True, timeout=60, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    out = []
    for ln in r.stdout.splitlines()[1:]:
        p = ln.split("\t")
        if len(p) >= 12 and p[11].strip():
            l, t, w, h = (int(p[i]) for i in (6, 7, 8, 9))
            out.append((p[11].strip(), x0 + (l + w / 2) / esc, y0 + (t + h / 2) / esc))
    return out


def tradytics_gexz(ruta):
    """27-nov: gráfico '0dte GEX : SPX/SPY' que el bot de Tradytics publica en #tradytics-bot cuando un miembro pide /gexz.
    Barras horizontales por strike (rojo = GEX negativa a la izquierda del cero, verde = positiva), en millones.
    Devuelve {ticker, barras: [[strike, gex_M, aprox]], magnet, magnet2, max_pos, max_neg, max_abs} o None si no es /gexz.
    Strikes: cada ~3 barras hay rótulo; las barras sin rótulo se interpolan (aprox=True si el paso no cuadra)."""
    im = Image.open(ruta).convert("RGB")
    W, H = im.size
    a = np.asarray(im).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    titulo = " ".join(t for t, _, _ in _ocr_tsv(im, (0, 0, int(W * 0.6), int(H * 0.15)), psm=6)).lower()
    m = re.search(r"gex\s*:?\s*\W*([a-z]{2,5})", titulo)
    if "gex" not in titulo or not m:
        return {"tipo": "otro", "titulo": titulo} if titulo else None
    d = {"tipo": "gexz", "ticker": m.group(1).upper(), "titulo": titulo}
    zona = np.zeros_like(r, dtype=bool)
    zona[int(H * 0.15):int(H * 0.79), int(W * 0.13):int(W * 0.95)] = True
    rojo = zona & (r > 180) & (g < 90) & (b < 90)
    verde = zona & (g > 170) & (r < 150) & (b < 90)
    filas = np.where((rojo | verde).any(axis=1))[0]
    if not len(filas):
        return None
    # barras = tramos de filas contiguas
    tramos, ini = [], filas[0]
    for p, q in zip(filas, filas[1:]):
        if q != p + 1:
            tramos.append((ini, p)); ini = q
    tramos.append((ini, filas[-1]))
    tramos = [(y0, y1) for y0, y1 in tramos if y1 - y0 >= 3]
    barras = []
    for y0, y1 in tramos:
        yc = (y0 + y1) // 2
        rr, vv = np.where(rojo[yc])[0], np.where(verde[yc])[0]
        if len(rr) >= len(vv) and len(rr):
            # solo el tramo pegado al cero (el más a la derecha): el cuadradito rojo de la leyenda cae en la fila de arriba
            x1 = rr.max(); x0 = x1
            for x in rr[::-1][1:]:
                if x0 - x > 3:
                    break
                x0 = x
            barras.append({"y": (y0 + y1) / 2, "signo": -1, "x0": x0, "x1": x1})
        elif len(vv):
            x0 = vv.min(); x1 = x0
            for x in vv[1:]:
                if x - x1 > 3:
                    break
                x1 = x
            barras.append({"y": (y0 + y1) / 2, "signo": 1, "x0": x0, "x1": x1})
    # el cero: borde derecho de las rojas / izquierdo de las verdes (lo más repetido)
    bordes = [int(x["x1"]) + 1 for x in barras if x["signo"] < 0] + [int(x["x0"]) for x in barras if x["signo"] > 0]
    cero = Counter(bordes).most_common(1)[0][0]
    # escala con los rótulos del eje X
    ticks = [(_num(t.replace("−", "-").replace("—", "-")), xc) for t, xc, yc in _ocr_tsv(im, (int(W * 0.1), int(H * 0.79), int(W * 0.95), int(H * 0.84)), psm=11)
             if re.fullmatch(r"[−—-]?\d+", t.replace("−", "-"))]
    # el OCR suele perder el signo menos: el signo sale de la posición respecto al cero (izquierda = negativo)
    ticks = [(abs(v) * (-1 if x < cero - 5 else 1), x) for v, x in ticks if v is not None]
    ticks = [(v, x) for v, x in ticks if abs(v) == 0 or abs(x - cero) > 20]
    # las marcas del eje X están a distancia fija y valen k × paso "redondo"; el OCR confunde 5↔9 (500 → 900, 50 → 90),
    # así que el paso se vota entre las marcas y solo valen pasos redondos (1, 2, 2.5, 5 × 10^n)
    xs = sorted({round(x) for _, x in ticks} | {cero})
    dx = float(np.median([q - p for p, q in zip(xs, xs[1:]) if q - p > 30])) if len(xs) > 1 else 0
    redondos = {m * 10 ** e for e in range(0, 5) for m in (1, 2, 2.5, 5)}
    votos = Counter()
    for v, x in ticks:
        k = round((x - cero) / dx) if dx else 0
        if k and v and abs(v / k) in redondos:
            votos[abs(v / k)] += 1
    if votos and dx:
        mpx = votos.most_common(1)[0][0] / dx
    else:
        return dict(d, error="sin escala en el eje X")
    for x in barras:
        largo = (x["x1"] - x["x0"] + 1)
        x["gex"] = round(float(x["signo"] * largo * abs(mpx)), 1)
    # filas: paso entre barras y rótulos del eje Y
    ys = sorted(x["y"] for x in barras)
    paso = float(np.median([q - p for p, q in zip(ys, ys[1:]) if q - p > 2])) if len(ys) > 1 else 17.0
    paso = min([q - p for p, q in zip(ys, ys[1:]) if q - p > paso * 0.6] or [paso])
    y0 = ys[0]
    idx = lambda y: int(round((y - y0) / paso))
    grilla = 5.0 if d["ticker"] in ("SPX", "NDX", "RUT") else 0.5
    rot = {}
    for t, xc, yc in _ocr_tsv(im, (int(W * 0.04), int(H * 0.15), int(W * 0.125), int(H * 0.8)), psm=11, lista="0123456789."):
        v = _num(t)
        if v and v > 50 and abs(v - round(v / grilla) * grilla) < 0.01:   # SPX va de 5 en 5: 7159 es un 7155 mal leído
            rot[idx(yc)] = v
    # además, los rótulos deben bajar de arriba abajo: se descarta el que rompa el orden
    for k in sorted(rot)[1:-1]:
        ant = max(i for i in rot if i < k); sig = min(i for i in rot if i > k)
        if not (rot[ant] > rot[k] > rot[sig]):
            rot.pop(k)
    if not rot:
        return dict(d, error="sin rótulos de strike")
    # strike de cada fila. Tradytics dibuja SOLO los strikes con datos (no siempre de 5 en 5): entre dos rótulos con n
    # filas sin rótulo, si hay exactamente n strikes de la grilla en medio, son esos; si no, reparto parejo redondeado
    # a la grilla (aprox=True). En los bordes (o con un rótulo lejano, p. ej. 7680), contiguos al rótulo cercano.
    claves = sorted(rot)
    g = 1.0 if grilla < 1 else grilla
    redondo = lambda v: round(v / g) * g

    def strike(i):
        if i in rot:
            return rot[i], False
        arriba = [k for k in claves if k < i]
        abajo = [k for k in claves if k > i]
        if arriba and abajo:
            ka, kb = arriba[-1], abajo[0]
            n = kb - ka - 1
            medio = [rot[ka] - g * k for k in range(1, int(round((rot[ka] - rot[kb]) / g)))]
            if len(medio) == n:
                return medio[i - ka - 1], False
            if len(medio) > 4 * n:   # salto enorme (rótulo lejano): contiguo al rótulo más cercano en valor típico
                return (rot[kb] + g * (kb - i), True) if (kb - i) <= (i - ka) else (rot[ka] - g * (i - ka), True)
            return redondo(rot[ka] - (rot[ka] - rot[kb]) * (i - ka) / (n + 1)), True
        if abajo:
            kb = abajo[0]; return rot[kb] + g * (kb - i), True
        ka = arriba[-1]; return rot[ka] - g * (i - ka), True

    d["barras"] = []
    for x in sorted(barras, key=lambda x: x["y"]):
        s, aprox = strike(idx(x["y"]))
        d["barras"].append([round(s, 1), x["gex"], aprox])
    pos = [b_ for b_ in d["barras"] if b_[1] > 0]
    neg = [b_ for b_ in d["barras"] if b_[1] < 0]
    d["max_pos"] = sorted(pos, key=lambda b_: -b_[1])[:3]
    d["max_neg"] = sorted(neg, key=lambda b_: b_[1])[:3]
    d["max_abs"] = max(d["barras"], key=lambda b_: abs(b_[1]))[:2] if d["barras"] else None
    d["escala_m_por_px"] = round(float(abs(mpx)), 3)
    # leyenda: "Magnet @ 730.0" / "2nd Magnet @ 718.0" (solo en SPY)
    ley = " ".join(t for t, _, _ in _ocr_tsv(im, (int(W * 0.13), int(H * 0.15), int(W * 0.6), int(H * 0.3)), psm=6)).lower()
    m1 = re.search(r"(?<!2nd )magnet\s*@\s*(" + NUM + ")", ley)
    m2 = re.search(r"2nd\s*magnet\s*@\s*(" + NUM + ")", ley)
    d["magnet"] = _num(m1.group(1)) if m1 else None
    d["magnet2"] = _num(m2.group(1)) if m2 else None
    return d


def _cierre_et(fecha):
    """Minuto del cierre NYSE (960 = 16:00; 780 en media jornada) según la ÚNICA fuente, bitacora-tasty/src/calendario_nyse.json."""
    import json
    try:
        cal = json.loads((Path(__file__).resolve().parent.parent.parent / "Bitacoras" / "bitacora-tasty-futuros" / "src" / "calendario_nyse.json").read_text(encoding="utf-8"))
        return 780 if fecha in (cal.get("mediosDias") or []) else 960
    except Exception:
        return 960


# ------------------------------------------------------------------ Quant Data (escenario "option flow")
def _ocr_celda(im, caja, lista=None, psm=7, esc=4, umbral=None, canal_max=False):
    """OCR de una celda: por defecto gris invertido x4 con borde (control de calidad 20-nov: lee bien 119, 9, 7040,
    2:13:52, $46.50K que en blanco/negro salían 19, vacío, 7046, 2:43:52, $48.5K); umbral=N para letras grises."""
    from PIL import ImageOps
    c = im.crop(caja)
    c = Image.fromarray(np.asarray(c.convert("RGB")).max(axis=2)) if canal_max else c.convert("L")
    g = ImageOps.invert(c) if umbral is None else c.point(lambda v, u=umbral: 0 if v > u else 255)
    g = ImageOps.expand(g.resize((c.width * esc, c.height * esc), Image.LANCZOS), border=10, fill=255)
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        g.save(f.name)
        cmd = [TESS, f.name, "-", "--psm", str(psm)] + (["-c", "tessedit_char_whitelist=" + lista] if lista else [])
        r = subprocess.run(cmd, capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    return r.stdout.strip()


def quantdata(ruta):
    """Quant Data 'Consolidated Order Flow' (20-nov): resumen de arriba y una fila por orden.
    Columnas en proporción al ancho (captura de 1920). El sentimiento sale del COLOR del punto (verde/rojo)."""
    im = Image.open(ruta).convert("RGB")
    W, H = im.size
    px = im.load()
    sx = lambda x: int(x * W / 1920)
    sy = lambda y: int(y * H / 1034)
    d = {"resumen": {}, "filas": []}
    t = _ocr_celda(im, (sx(30), sy(148), sx(800), sy(190)), psm=6, esc=2, umbral=110)
    d["resumen"]["texto"] = t
    m = re.search(r"(Bullish|Bearish|Neutral)", t)
    d["resumen"]["sentimiento"] = m.group(1).lower() if m else None
    m = re.search(r"(\d+(?:\.\d+)?)\s*%", t)
    d["resumen"]["put_call_ratio"] = float(m.group(1)) if m else None
    m = re.search(r"(\d+(?:\.\d+)?)\s*K\s*/\s*(\d+(?:\.\d+)?)\s*K", t)
    if m:
        d["resumen"]["vol_puts_k"], d["resumen"]["vol_calls_k"] = float(m.group(1)), float(m.group(2))
    m = re.search(r"\$\s*(\d+(?:\.\d+)?)\s*([KMB])\s*/\s*\$\s*(\d+(?:\.\d+)?)\s*([KMB])", t)
    mult = {"K": 1e3, "M": 1e6, "B": 1e9}
    if m:
        d["resumen"]["prima_puts"] = float(m.group(1)) * mult[m.group(2)]
        d["resumen"]["prima_calls"] = float(m.group(3)) * mult[m.group(4)]
    # filas: renglones con texto en la columna Date
    act = [y for y in range(sy(245), sy(1000)) if sum(1 for x in range(sx(40), sx(160)) if max(px[x, y]) > 150) > 3]
    grupos, g = [], []
    for y in act:
        if g and y - g[-1] > 3:
            grupos.append(g); g = []
        g.append(y)
    if g:
        grupos.append(g)
    # renglones pegados (el borde de la fila resaltada junta dos): se parten con el paso típico entre filas
    centros = [(a[0] + a[-1]) / 2 for a in grupos]
    pasos = sorted(b - a for a, b in zip(centros, centros[1:]) if 25 < b - a < 50)
    paso = pasos[len(pasos) // 2] if pasos else 36.7 * H / 1034
    partidos = []
    for a in grupos:
        alto = a[-1] - a[0]
        n = max(1, round(alto / paso + 0.4)) if alto > paso * 0.6 else 1
        if n == 1:
            partidos.append(a)
        else:
            for i in range(n):
                c0 = a[0] + i * paso
                partidos.append([int(c0), int(c0 + 11 * H / 1034)])
    grupos = partidos
    # 24-nov: fecha de la tabla (columna Date de la 1.ª fila). Antes de la apertura Quant Data muestra la sesión
    # anterior y esas filas se tomaban como de hoy; confluencia.py descarta la lectura si la fecha no es la del día.
    d["fecha"] = None
    for g in grupos[:3]:
        txt = _ocr_celda(im, (sx(30), g[0] - 4, sx(175), g[-1] + 4), psm=7, esc=3)
        m = re.search(r"([A-Za-z]{3})\w*\s+(\d{1,2}),?\s*(\d{4})", txt or "")
        if m:
            try:
                import datetime as _dt
                d["fecha"] = _dt.datetime.strptime(f"{m.group(1).title()} {m.group(2)} {m.group(3)}", "%b %d %Y").date().isoformat()
                break
            except ValueError:
                pass
    def color(x, yc):
        p = px[x, yc]
        return "bullish" if p[1] > 180 and p[0] < 120 else "bearish" if p[0] > 180 and p[1] < 100 else None
    # 11-dic (Guillermo: "revisa las plataformas de discord, hay unas retrasadas"): Option Flow tardaba ~3 min por foto
    # (unas 250 llamadas a Tesseract en serie, fila por fila) y se leía solo 1 de cada 2. La tabla se desplaza: casi todas
    # las filas son las de la foto anterior. Cada fila se guarda por la huella de sus píxeles (of_filas_cache.json) y solo se
    # leen las NUEVAS, en paralelo (4 hilos: Tesseract es un proceso aparte). El resultado de cada fila es el mismo.
    def leer_fila(g):
        fila = None
        y1, y2 = g[0] - 4, g[-1] + 4
        if y2 - y1 < 8:
            return None
        yc = (g[0] + g[-1]) // 2
        hora = _ocr_celda(im, (sx(185), y1, sx(320), y2), "0123456789:APM ")
        strike = _ocr_celda(im, (sx(500), y1, sx(600), y2), "0123456789$,")
        tipo = _ocr_celda(im, (sx(600), y1, sx(690), y2), "PutCal")
        cant = _ocr_celda(im, (sx(845), y1, sx(990), y2), "0123456789,")
        precio = _ocr_celda(im, (sx(995), y1, sx(1105), y2), "0123456789$.,")
        lado = ""
        for u_ in (90, 70, 110, 55):   # letras grises: se prueban varios umbrales
            lado = _ocr_celda(im, (sx(1108), y1, sx(1148), y2), "AB", umbral=u_)
            if lado in ("A", "B", "AA", "BB"):
                break
        prima = _ocr_celda(im, (sx(1402), y1, sx(1545), y2), "0123456789$.KMB ")
        # 30-nov: Quant Data corrió las columnas ~20 px y el punto quedó fuera de x = 1572/1392 (sentimiento vacío en
        # todas las filas): se busca el punto en una franja de la columna Sentiment y, si no, en la de Premium
        sent = None
        for xa, xb in ((1550, 1640), (1370, 1450)):
            for x_ in range(sx(xa), sx(xb)):
                for dy_ in (0, -1, 1):
                    sent = color(x_, yc + dy_)
                    if sent:
                        break
                if sent:
                    break
            if sent:
                break
        num = lambda s: _num(re.sub(r"[^\d.]", "", s)) if re.search(r"\d", s or "") else None
        mp = re.search(r"(\d+(?:\.\d+)?)\s*([KMB])", prima.replace(" ", ""))
        dig = re.sub(r"[^0-9]", "", strike or "")
        # el "$" se lee como 6 ("$7,040" -> 67040): el strike son los últimos 4 dígitos
        fila = {"hora": (re.search(r"\d{1,2}:\d{2}:\d{2}\s*[AP]M", hora) or [None])[0], "strike": float(dig[-4:]) if len(dig) >= 4 else None,
                "tipo": "call" if "C" in tipo else "put" if "P" in tipo else None, "cantidad": num(cant),
                "precio": num(precio), "lado": lado or None,
                "prima": float(mp.group(1)) * mult[mp.group(2)] if mp else None, "sentimiento": sent}
        # validación exacta (como en el original): prima = cantidad x precio x 100. Se elige la lectura de la cantidad
        # que cuadra; si ninguna cuadra, se calcula (la fila resaltada leía 119 como 19)
        if fila["prima"] and fila["precio"]:
            cands = [fila["cantidad"]] + [num(_ocr_celda(im, (sx(845), y1, sx(990), y2), "0123456789,", umbral=u_)) for u_ in (120, 90, 150)]
            ok = [c_ for c_ in cands if c_ and abs(c_ * fila["precio"] * 100 - fila["prima"]) <= max(0.02 * fila["prima"], 60)]
            fila["cantidad"] = ok[0] if ok else round(fila["prima"] / (fila["precio"] * 100))
        if fila["strike"] and fila["hora"]:
            return fila
        return None
    import hashlib, json as _json
    from concurrent.futures import ThreadPoolExecutor
    cache_f = Path(__file__).with_name("of_filas_cache.json")
    try:
        cache = _json.loads(cache_f.read_text(encoding="utf-8"))
    except Exception:
        cache = {}
    def huella(g):
        y1, y2 = g[0] - 4, g[-1] + 4
        # 11-dic: solo el texto (gris > 100): las filas alternan el color de fondo y, al correrse la tabla, la misma fila
        # cambia de fondo; además se recorta al alto real del texto, para que un px más o menos de margen no cambie la huella
        c = np.asarray(im.crop((sx(30), y1, sx(1650), y2)).convert("L")) > 100
        filas_t = np.nonzero(c.any(axis=1))[0]
        if len(filas_t):
            c = c[filas_t[0]:filas_t[-1] + 1]
        return hashlib.md5(np.packbits(c).tobytes() + bytes(str(c.shape), "ascii")).hexdigest()
    claves = [huella(g) for g in grupos]
    faltan = [i for i, k in enumerate(claves) if k not in cache]
    if faltan:
        with ThreadPoolExecutor(max_workers=4) as ex:
            for i, f_ in zip(faltan, ex.map(lambda i: leer_fila(grupos[i]), faltan)):
                cache[claves[i]] = f_
    for k in claves:
        if cache.get(k):
            d["filas"].append(dict(cache[k]))
    d["cache"] = {"nuevas": len(faltan), "total": len(claves)}
    try:
        if len(cache) > 600:
            cache = dict(list(cache.items())[-400:])
        cache_f.write_text(_json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass
    return d


def hiro_curva(im, calls_bn, puts_bn):
    """Curva COMPLETA del HIRO real (20-nov): la imagen trae todo el día dibujado. Devuelve [[hh:mm, calls, puts], ...]
    de 9:30 a la última vela. Tiempo: etiquetas del eje inferior (medianoche, 1am, ..., 2pm). Valor: se calibra con el
    FINAL de cada curva, que coincide con su recuadro (azul = calls, naranja = puts)."""
    W, H = im.size
    px = im.load()
    # eje de tiempo
    c = im.crop((int(W * .07), int(H * .86), int(W * .955), int(H * .905)))
    g = c.convert("L").point(lambda v: 0 if v > 110 else 255).resize((c.width * 3, c.height * 3))
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        g.save(f.name)
        r = subprocess.run([TESS, f.name, "-", "--psm", "6", "tsv"], capture_output=True, timeout=75, text=True, encoding="utf-8", errors="replace")
    Path(f.name).unlink(missing_ok=True)
    pts = []
    for l in r.stdout.splitlines()[1:]:
        q = l.split("\t")
        if len(q) < 12 or not q[11].strip():
            continue
        tok = q[11].strip().lower()
        x = int(q[6]) / 3 + int(W * .07) + int(q[8]) / 6
        m = re.fullmatch(r"(\d{1,2})(am|pm)", tok)
        if m:
            h = int(m.group(1)) % 12 + (12 if m.group(2) == "pm" else 0)
            pts.append((h * 60, x))
        elif re.fullmatch(r"\d{1,2}", tok) and x < W * .15:   # el número del día = medianoche
            pts.append((0, x))
    if len(pts) < 3:
        return []
    # ajuste robusto (auditoría 20-nov: un "10am" leído como "16am" arruinaba el ajuste y la curva salía vacía):
    # se ajusta, se quita la etiqueta que más se aparta (si se aparta más de media hora) y se repite
    def ajuste(ps):
        n = len(ps); mt = sum(t for t, _ in ps) / n; mx = sum(x for _, x in ps) / n
        den = sum((t - mt) ** 2 for t, _ in ps)
        if not den:
            return None
        a = sum((t - mt) * (x - mx) for t, x in ps) / den
        return a, mx - a * mt
    while True:
        fit = ajuste(pts)
        if not fit:
            return []
        a_t, b_t = fit
        res = [abs(x - (a_t * t + b_t)) for t, x in pts]
        peor = max(range(len(pts)), key=lambda i: res[i])
        if res[peor] > abs(a_t) * 30 and len(pts) > 3:
            pts.pop(peor); continue
        break
    if a_t <= 0:
        return []
    # x = a_t * minutos + b_t
    azul = lambda p: p[2] - p[0] > 50 and p[2] > 110
    # 30-nov: la línea roja "Hedge Wall" (145,64,68) pasaba por naranja: armaba una curva plana de puts y descalibraba la escala.
    # El naranja de puts tiene más verde que azul (200,100,60); el rojo, no.
    nar = lambda p: p[0] - p[2] > 35 and p[0] > 95 and p[1] < p[0] and p[1] - p[2] > 12
    y_top, y_bot = int(H * .26), int(H * .87)
    x_max = int(W * .913)        # a la derecha están los recuadros de valor
    col_a, col_n = {}, {}
    x_ini = int(a_t * 570 + b_t)
    for x in range(max(0, x_ini), x_max):
        ya = [y for y in range(y_top, y_bot) if azul(px[x, y])]
        yn = [y for y in range(y_top, y_bot) if nar(px[x, y])]
        if ya:
            col_a[x] = sorted(ya)[len(ya) // 2]
        if yn:
            col_n[x] = sorted(yn)[len(yn) // 2]
    if not col_a or not col_n or calls_bn is None or puts_bn is None:
        return []
    ya_fin, yn_fin = col_a[max(col_a)], col_n[max(col_n)]
    # 30-nov (Guillermo: "la línea de calls sube pero el valor baja... compara con hace 10 minutos"): calibrar con el FINAL
    # de cada curva es ruidoso (termina en barritas verticales) y cada captura salía con otra escala (puts de las 11:00:
    # −3,40 en una y −2,95 en la siguiente). Manda el EJE (etiquetas 500M, −1B...) cuando su lectura es confiable.
    eje0 = _eje_hiro(im)
    if eje0 and eje0[3]:
        a_v, b_v = eje0[0], eje0[1]
    elif abs(ya_fin - yn_fin) >= 15:
        a_v = (calls_bn - puts_bn) / (ya_fin - yn_fin); b_v = calls_bn - a_v * ya_fin
    else:
        eje = _eje_hiro(im)
        if not eje:
            return []
        a_v, b_v = eje[0], eje[1]
    por_min = {}
    for x in sorted(set(col_a) | set(col_n)):
        mins = int(round((x - b_t) / a_t))
        if mins < 570 or mins > 960:
            continue
        hm = f"{mins // 60:02d}:{mins % 60:02d}"
        e = por_min.setdefault(hm, [[], []])
        if x in col_a: e[0].append(a_v * col_a[x] + b_v)
        if x in col_n: e[1].append(a_v * col_n[x] + b_v)
    return [[hm, round(sum(e[0]) / len(e[0]), 3) if e[0] else None, round(sum(e[1]) / len(e[1]), 3) if e[1] else None]
            for hm, e in sorted(por_min.items())]


if __name__ == "__main__":
    import json
    import sys
    tipo, ruta = sys.argv[1], sys.argv[2]
    print(json.dumps(globals()[tipo](ruta), ensure_ascii=False, indent=1))
