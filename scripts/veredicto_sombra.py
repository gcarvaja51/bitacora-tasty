# -*- coding: utf-8 -*-
"""
Veredictos del Auditor — el motor determinista de la Fase 2.

Por que existe: hasta hoy la pregunta "¿este cambio mejora o empeora?" se
contestaba con intuicion o con una muestra que nadie contaba. Este script corre
cada propuesta del backlog contra el LIBRO SOMBRA —lo que habria pasado sobre el
historial— y devuelve un veredicto con su n.

  python scripts/veredicto_sombra.py                 # todas las propuestas
  python scripts/veredicto_sombra.py --id REV-3      # una sola
  python scripts/veredicto_sombra.py --json          # solo el JSON, sin parte

Escribe en veredictos/:
  <fecha>.json        el detalle, con los numeros que sostienen cada veredicto
  parte_<fecha>.txt   el parte [AUDITOR], listo para el acta

TRES VEREDICTOS, y el tercero es el mas frecuente al principio:

  MEJORA               con el numero y la muestra
  EMPEORA              con el numero y la muestra
  MUESTRA INSUFICIENTE y aqui se detiene

Y uno que no es veredicto sino un hecho sobre el instrumento:

  SIN INSTRUMENTO      no hay sombra que pueda contestar esta propuesta

Decir "parece que mejora" sobre 6 casos es PEOR que no decir nada, porque
autoriza un cambio con apariencia de evidencia. Por eso el corte no lo decide el
tamaño del efecto sino la muestra, y la aritmetica esta abajo, a la vista.

EL AUDITOR NO PROPONE. Este script juzga lo que otros proponen; las propuestas se
declaran en PROPUESTAS y salen del backlog (SUGERENCIAS.md).
"""
import argparse, json, os, sys
from datetime import datetime, timedelta, timezone
from math import sqrt

PROD = "https://web-production-23473.up.railway.app"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SALIDA = os.path.join(REPO, "veredictos")

# Muestra minima POR LADO de una comparacion. Con menos, la diferencia entre 60%
# y 80% no se distingue del azar — y ese es exactamente el error que este puesto
# existe para no cometer.
MUESTRA_MINIMA = 30


def _get_json(url, timeout=90, reintentos=3):
    from urllib.request import urlopen
    ultimo = None
    for _ in range(reintentos):
        try:
            with urlopen(url, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:      # noqa: BLE001
            ultimo = e
    raise RuntimeError(f"no se pudo leer {url}: {ultimo}")


def wilson(exitos, n, z=1.96):
    """Intervalo de Wilson al 95%. Se usa este y no el normal simple porque con
    n chico y proporciones cerca de 0 o 1 el normal da intervalos que se salen
    de [0,1] y hacen parecer significativo lo que no lo es."""
    if not n:
        return (0.0, 1.0)
    p = exitos / n
    d = 1 + z * z / n
    centro = (p + z * z / (2 * n)) / d
    margen = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, centro - margen), min(1.0, centro + margen))


def comparar(nom_a, ok_a, n_a, nom_b, ok_b, n_b):
    """Compara dos tasas. Devuelve (veredicto, detalle).

    Regla: si cualquiera de los dos lados no llega a la muestra minima, NO hay
    veredicto — por muy tentador que sea el numero. Y si los intervalos de
    confianza se solapan, la diferencia no se distingue del azar aunque ambos
    lados tengan muestra."""
    wr_a = round(ok_a / n_a * 100, 1) if n_a else None
    wr_b = round(ok_b / n_b * 100, 1) if n_b else None
    ia, ib = wilson(ok_a, n_a), wilson(ok_b, n_b)
    det = {
        nom_a: {"n": n_a, "aciertos": ok_a, "winRate": wr_a,
                "ic95": [round(ia[0] * 100, 1), round(ia[1] * 100, 1)]},
        nom_b: {"n": n_b, "aciertos": ok_b, "winRate": wr_b,
                "ic95": [round(ib[0] * 100, 1), round(ib[1] * 100, 1)]},
    }
    if n_a < MUESTRA_MINIMA or n_b < MUESTRA_MINIMA:
        falta = max(0, MUESTRA_MINIMA - min(n_a, n_b))
        det["motivo"] = (f"el lado mas chico tiene {min(n_a, n_b)} casos; "
                         f"faltan {falta} para los {MUESTRA_MINIMA} minimos")
        return "MUESTRA INSUFICIENTE", det
    solapan = not (ia[1] < ib[0] or ib[1] < ia[0])
    if solapan:
        det["motivo"] = "los intervalos de confianza al 95% se solapan: la diferencia no se distingue del azar"
        return "MUESTRA INSUFICIENTE", det
    det["motivo"] = "intervalos separados al 95%"
    return ("MEJORA" if wr_a > wr_b else "EMPEORA"), det


# ── Las propuestas del backlog (SUGERENCIAS.md) ─────────────────────────────
#
# `nivel` decide cuanto se valida, no cuanto importa:
#   alto  = mueve un umbral de entrada, un veto, un peso, un stop -> sombra completa
#   medio = ventana horaria, limite de orden, comision asumida    -> sombra parcial
#   bajo  = pantallas, textos, refactor sin cambio de conducta    -> no se valida
PROPUESTAS = [
    {
        "id": "REV-3", "familia": "REVERSION", "nivel": "alto",
        "titulo": "La banda de alejamiento deja pasar el setup por centesimas",
        "pregunta": "¿Ampliar la banda hacia abajo mejora el acierto?",
        "instrumento": "reversion-sombra.porBandaAlejamiento",
    },
    {
        "id": "REV-4", "familia": "REVERSION", "nivel": "alto",
        "titulo": "Los dos checks de 5m son un VETO, no un peso",
        "pregunta": "¿Cada check discrimina de verdad, o solo bloquea?",
        "instrumento": "reversion-sombra.porCheck",
    },
    {
        "id": "DIR-1", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "El filtro de direccion de 15m va horas atrasado",
        "pregunta": "¿Que el MACD 15m pueda vetar mejora el resultado?",
        # Instrumento construido el 2026-08-22 (scripts/sombra_direccion.py). No
        # simula: usa trades REALES con su resultado real contra la cadena, y los
        # parte segun el MACD de 15m que habia en el instante de la señal.
        "instrumento": "sombra_direccion",
        # Decision de Guillermo del 2026-09-10: el liston tras perdida se arreglo
        # ese dia (182c3e2, Impacto ALTO / DIRECCIONAL) y DIR-1 NO se aplica en la
        # misma ventana, para no mover dos cosas de TENDENCIA a la vez. Aunque el
        # veredicto saliera MEJORA, no se aplica antes de esta fecha.
        "espera": "no se aplica antes de la ventana del 2026-09-18/19 (182c3e2 abrio periodo el 11-sep)",
    },
    {
        "id": "DIR-2", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "El tope del pullback (maxATR 0.8) mata 1 de cada 4 retrocesos",
        "pregunta": "¿Un retroceso mas holgado (0.8 -> 1.0 x ATR) entra igual de bien?",
        # SIN INSTRUMENTO A PROPOSITO, y no es un olvido: no se puede construir
        # hacia atras. El lado rechazado (NO_PULLBACK_2M) guarda distMinima/atr
        # solo DENTRO de la frase del reason; el lado aceptado (SIGNAL_BUILT), que
        # es el unico con resultado real, no guarda NADA del pullback. Sin eso no
        # hay forma de partir los trades reales por que tan ajustado fue su
        # retroceso, que es exactamente la pregunta.
        #
        # Prerequisito, y es la mitad de la propuesta: estampar distMinima,
        # distActual, atr y la razon |distMinima|/tope en el snapshot de
        # SIGNAL_BUILT y en el registro de la ejecucion — igual que macd15m para
        # DIR-1 y que algoVersion — para que la muestra crezca sin depender de las
        # 5000 filas del log. Recien ahi se parte por banda, como
        # reversion-sombra.porBandaAlejamiento, y recien ahi se mueve el 0.8.
        "instrumento": None,
    },
    {
        "id": "DIR-3", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "El liston tras perdida: ¿la premisa se sostiene? (piso de magnitud retirado)",
        "pregunta": "¿Un trade que sigue a una perdida REAL del dia (resultadoOficial) rinde peor?",
        # REFORMULADA 2026-09-10 (revision semanal). El piso de magnitud se RETIRA:
        # los importes que lo motivaban (-$10, -$125, -$25) eran ex.pnl del
        # sandbox, que es lo que lee minScoreEfectivoDireccional. Contra
        # resultadoOficial fueron -$185, -$230 y -$200; la perdida real mas chica
        # de TENDENCIA desde el 17-ago es -$120 (mediana -$210, n=17), asi que un
        # piso no tendria nada que separar. Que el gate lea ex.pnl es un BUG
        # aparte (15 de 41 cierres con signo cruzado) y se arregla sin esperar.
        #
        # Lo que queda es la premisa, y el instrumento tiene que partir por el
        # signo de resultadoOficial del trade anterior, NUNCA por ex.pnl — o
        # hereda el mismo error que invalido la version anterior.
        "reformulada": "2026-09-10",
        # SIN INSTRUMENTO, y como en DIR-2 no es un olvido: no se puede construir
        # hacia atras la pregunta directa. Las 69 evaluaciones que el liston de 90
        # bloqueo esta semana murieron en SCORE_FAIL, ANTES de SIGNAL_BUILT: no
        # tienen strikes, ni prima, ni resultado. No hay nada que valorar.
        #
        # Lo que SI se puede construir, y es la mitad de la propuesta, no usa
        # contrafactuales: partir las TENDENCIA ya cerradas segun si venian
        # despues de una perdida REAL del MISMO dia (sin bandas de tamaño: con el
        # dato oficial no hay perdidas chicas que separar). Eso no juzga el umbral — juzga la
        # PREMISA de la regla, que es "los 4 trades de un dia no son 4 apuestas
        # independientes". Si los trades posteriores a una perdida no rinden
        # peor, el problema no es el piso de magnitud sino la regla entera, y la
        # propuesta cambia de forma antes de aplicarse.
        #
        # El dato ya existe en el libro (filledAt, closedAt, pnl, strategyFamily);
        # falta el script que lo parta, al estilo de sombra_direccion.py.
        #
        # MEDIDO A MANO 2026-11-19 (revision semanal 13-19 nov), comparables
        # 17-ago a 19-nov, n=203, trade anterior cerrado el MISMO dia:
        #   primer trade del dia      n=64  WR 53.1%  -$31.8/trade
        #   tras ganancia             n=97  WR 64.9%  -$0.4
        #   tras perdida, misma dir   n=36  WR 50.0%  -$39.9
        #   tras perdida, dir opuesta n=6   WR 66.7%  +$42.5
        # La premisa aguanta contra "tras ganancia", no contra "primer trade".
        # Variante anotada (no propuesta): que el liston mire la direccion de la
        # perdida. El lado que rescataria tiene n=6. Sigue sin juez escrito.
        "actualizada": "2026-11-19",
        "instrumento": None,
    },
    # REV-8 (earlyExitPct 0.6 vs 0.9) RETIRADA el 2026-09-10: Guillermo confirmo
    # que 0.6 es su decision del 09-ago (e376fea). La premisa "restaurar 0.9"
    # estaba invertida. Ver SUGERENCIAS.md, propuesta 8.
    {
        "id": "REV-9", "familia": "REVERSION", "nivel": "alto",
        "titulo": "La ventana de delta +-0.02 decide por la rejilla, no por la tesis",
        "pregunta": ("¿Tomar el strike de delta mas cercano, en vez de exigir "
                     "targetDelta +-0.02, entra igual de bien?"),
        # Declarada el 2026-09-17 (revision semanal, 11-17 sep).
        #
        # findStrikesByDelta (src/spx.js:790) acepta un strike solo si su delta
        # cae en targetDelta +-0.02, con el +-0.02 FIJO en el codigo — como el
        # maxATR de DIR-2, no esta en spx_config.json. La tolerancia es ABSOLUTA
        # mientras el objetivo va de 0.10 (IC) a 0.50 (Reversion): la ventana mas
        # estrecha en terminos relativos cae justo donde la escalera de delta es
        # mas empinada, en el dinero, que es adonde apunta la Reversion.
        #
        # El numero (11-17 sep), sobre intentos que YA pasaron el score:
        #   REVERSION delta 0.50: 28 NO_STRIKES de 58 intentos = 48.3%
        #   TENDENCIA delta 0.30: 22 NO_STRIKES de 100 intentos = 22.0%
        # Misma cadena, misma semana, mismo +-0.02.
        #
        # No es el broker, y eso es lo que rompe el confundido que impidio
        # concluir el 10-sep: los rechazos del sandbox BAJARON de 13 a 10
        # mientras NO_STRIKES se triplico de 9 a 28, y 22 de los 28 cayeron en
        # dias con <=1 rechazo (11-sep 5/0, 15-sep 13/1, 17-sep 4/0).
        #
        # La causa es la rejilla de 5 puntos. Distancia del spot al strike mas
        # cercano: 1.05 pts de mediana cuando la señal se construye (n=30, 15
        # dentro de 1 pt) contra 1.86 cuando muere (n=28, solo 3 dentro de 1 pt).
        # Las 9 entradas de la semana traen shortDelta entre 0.491 y 0.518. El
        # setup entra segun donde caiga el indice dentro de la rejilla, no segun
        # la tesis. El 17-sep murieron ahi dos señales con score 100.
        #
        # OJO AL APLICAR: findStrikesByDelta es COMPARTIDA por las cuatro
        # estrategias. Mover la constante toca TENDENCIA (delta 0.3, 22
        # NO_STRIKES esta semana) y el IC (delta 0.1) en la misma ventana — tres
        # familias de nivel alto a la vez. La tolerancia tiene que quedar POR
        # FAMILIA, y eso es parte de la propuesta, no un detalle.
        #
        # SIN INSTRUMENTO, y falta una mitad exacta. Lo que YA existe:
        # strikes.shortDelta se guarda en cada ejecucion, asi que los trades
        # reales se pueden partir por que tan lejos del objetivo entraron. Lo que
        # falta: la fila de NO_STRIKES escribe "No se encontraron strikes con
        # delta 0.5" y nada mas — la cadena vacia y la rejilla desalineada son la
        # misma frase. Sin el delta disponible mas cercano y su strike no se
        # puede saber cuanto habria que ensanchar ni cuantos casos rescata cada
        # valor. Los numeros de arriba salen de reconstruir la distancia a la
        # rejilla desde el spxPrice del snapshot: sirven para ver que el fenomeno
        # existe, no para calibrar el umbral.
        #
        # ACTUALIZADA 2026-09-24 (revision semanal 18-24 sep). El confundido de la
        # cadena queda descartado: del 21 al 24-sep NO_STRIKES a delta 0.5 mato 26
        # de 43 intentos post-score de REVERSION (60.5%), y en los mismos dias
        # TENDENCIA a delta 0.3 fallo 0 de 35. La cadena traia griegas.
        # ADVERTENCIA con numero: la familia pierde -$1,880 en 43 cierres
        # comparables desde el 16-ago (-$43.7 por trade; TIME_STOP 31 de 43,
        # -$2,495). Duplicar entradas de una familia negativa duplica la perdida
        # salvo que los setups rescatados sean distintos: el instrumento tiene que
        # contestar ESO, no solo cuantos se rescatan. Sigue sin construir.
        #
        # ACTUALIZADA 2026-12-24 (revision semanal 18-24 dic), sin propuesta nueva:
        # PIERDE FUERZA. 53 NO_STRIKES de 135 intentos (39%), pero 51 son de media
        # manana, que esta en sombra desde el 28-sep. En la apertura (la que opera)
        # dejo sin abrir 1 de 21 dias aptos del 10-nov al 24-dic, y ese dia el SPX
        # paso el stop antes de tocar la EMA10 de 2m (reconstruido con el log; n=1).
        "actualizada": "2026-12-24",
        "instrumento": None,
    },
    {
        "id": "NEU-2", "familia": "NEUTRAL", "nivel": "medio",
        "titulo": "El piso de credito y el limite de precio son la misma perilla",
        "pregunta": "¿El desacople aplicado el 13-ago esta cumpliendo?",
        # YA APLICADA. limiteDeAperturaVertical() calcula el limite desde la prima
        # estimada y minCreditoAnchoPct quedo como gate de entrada. Se resolvio el
        # MISMO dia en que se anoto la propuesta, y el backlog la arrastro nueve
        # dias como pendiente — con el Auditor devolviendo SIN INSTRUMENTO por ella.
        #
        # Ya no se juzga si conviene: se vigila que cumpla, que es el paso 4.
        "aplicada": "2026-08-13",
        "instrumento": "sombra_credito",
    },
    {
        "id": "DIR-4", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "El patron estructural (HL/LH) castiga por tamano, no por acierto",
        "pregunta": "¿Quitarle el peso al check de HL/LH (20 -> 0) mejora el resultado?",
        # SIN INSTRUMENTO, y el motivo ES el hallazgo. SIGNAL_BUILT si guarda los
        # checks con su ok, asi que parecia haber sombra. No la hay: en las 296
        # senales que el bot construyo (29-jul a 17-ago) patrones_estructurales
        # paso en 296 de 296. Cero contraejemplos.
        #
        # No es casualidad, es aritmetica: el check vale 20 sobre un umbral de 80,
        # asi que fallarlo exige que los otros cuatro salgan perfectos. Nunca
        # ocurrio. El bot no puede auditar este check con sus propios datos porque
        # nunca opero sin el. Y el lado rechazado tampoco sirve: hay 1 solo
        # SCORE_FAIL en todo el log (el gate de entrada mata casi todo antes de
        # llegar a puntuar).
        #
        # La evidencia que levanta la hipotesis son los 24 verticales
        # direccionales de la cuenta REAL de Tastytrade (4-ago a 18-sep),
        # puntuados con el score del bot en el instante de cada entrada: el check
        # PASA en 14 (WR 64%, -103.32 USD) y FALLA en 10 (WR 60%, +171.20 USD), y
        # la direccion aguanta en las dos mitades. Pero el win rate casi no cambia
        # -- toda la diferencia esta en el TAMANO -- y es la poblacion MANUAL, no
        # la del bot. Sirve para abrir la pregunta, no para cerrarla.
        #
        # Prerequisito, y es la mitad de la propuesta: un libro sombra que puntue
        # cada pullback CON y SIN este check y registre que hizo el indice
        # despues, no solo los que llegaron a orden.
        "instrumento": None,
        # Cuarta ALTO abierta sobre DIRECCIONAL. DIR-1 va primero: es la unica con
        # instrumento construido. DIR-4 va detras de conseguir su sombra.
        "espera": "necesita libro sombra propio; DIR-1 se aplica antes",
    },
    {
        "id": "DIR-5", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "El veto de muro BAJISTA pasa de sombra a operar",
        "pregunta": ("¿No entrar en BEARISH cuando vetoMuroSombra.vetaria es true "
                     "mejora el resultado?"),
        # Declarada el 2026-10-01 (revision semanal, 25-sep a 1-oct). SUGERENCIAS
        # propuesta 11. El umbral NO se mueve; la mitad alcista NO se toca.
        #
        # El numero, TENDENCIA comparables (resultadoOficial), BEARISH con el
        # veto evaluado, 17-ago a 1-oct:
        #   el veto habria bloqueado  n=10  WR 30%  -$1,255  (-$125.5 por trade)
        #   el veto deja pasar        n=26  WR 58%  -$680    (-$26.2 por trade)
        # 8 sesiones distintas; quitando cualquiera, vetado -$107 a -$156 por
        # trade, pasa -$19 a -$36. Sin el cierre manual por atasco (28-sep):
        # 9 vs 25, 33% vs 56%.
        #
        # Lo esperable de comparar() es MUESTRA INSUFICIENTE (10 < 30 y los
        # Wilson se solapan). Se declara porque el dato ya se junta solo.
        #
        # INSTRUMENTO: el dato existe en cada ejecucion (vetoMuroSombra.aplica /
        # .vetaria + resultadoOficial). Falta el juez: partir las BEARISH
        # comparables por vetaria y llamar a comparar(). analisis_paper.py §4 lo
        # hace sobre paperPnl, no sobre resultadoOficial. Escribir juzgar_DIR_5
        # es parte de la propuesta; sin el, evaluar() devuelve SIN INSTRUMENTO.
        #
        # ACTUALIZADA 2026-10-15 (revision semanal 9-15 oct): la brecha se achico.
        # Del 2 al 15-oct: vetadas n=6, 4 ganan, -$10; pasan n=8, 5 ganan, -$20.
        # El 14-oct (tendencia que rompio el Put Wall) las 4 vetadas ganaron.
        # Acumulado 17-ago a 15-oct: vetadas n=16 WR 43.8% -$79.1/trade; pasan
        # n=34 WR 58.8% -$20.6/trade. Delta de la cadena en las 16 vetadas (el
        # "supuesto" del 12-oct no veto ninguna ejecucion).
        #
        # ACTUALIZADA 2026-10-22 (revision semanal 16-22 oct): sumo 4, todas del
        # 22-oct. Vetadas 3 (+130, -260, +160 = +$30); pasa 1 (-$270). Acumulado
        # 17-ago a 22-oct: vetadas n=19 WR 47% -$65.0/trade; pasan n=35 WR 57%
        # -$27.7/trade. La brecha: -$105 (1-oct), -$58 (15-oct), -$37 (22-oct).
        #
        # ACTUALIZADA 2026-10-29: vetadas n=20 WR 45% -$73.8/trade; pasan n=41 WR
        # 61% -$19.9. ABSORBIDA POR DIR-7: 18 de las 20 vetadas tienen aire < 10
        # pts al muro. Si DIR-7 se aprueba, esta se retira; no se aplican las dos.
        #
        # ACTUALIZADA 2026-11-05 (revision semanal 30-oct a 5-nov): VUELVE DELANTE DE
        # DIR-7. Primera semana fuera de muestra: vetadas n=8 WR 50% -$78.8/trade;
        # pasan n=5 WR 100% +$88.0. DIR-7 dio al reves esa misma semana. Las dos SL
        # vetadas del 5-nov tenian 17.6 y 19.3 pts al Put Wall: DIR-7 no las veia.
        # Acumulado 17-ago a 5-nov: vetadas n=28 WR 46% -$75.2/trade; pasan n=46
        # WR 65% -$8.2/trade. Sigue sin juez: comparar() sobre win rate daria
        # MUESTRA INSUFICIENTE (28 < 30); el juez tiene que comparar P&L por trade.
        #
        # ACTUALIZADA 2026-11-12 (revision semanal 6-12 nov): APLICADA DENTRO DEL
        # DIRECCIONAL V2, encendido el 2026-11-11 (freno del premercado + DIR-5 +
        # TP75/SL75, decision de Guillermo). Ultima semana en sombra (6-10 nov,
        # BEARISH): vetada n=1 -$210; pasan n=4 -$85/trade. Acumulado aprox.
        # 17-ago a 10-nov: vetadas n=29 ~-$80/trade; pasan n=50 ~-$14. Ya no se
        # juzga si conviene: se vigila. OJO: se aplico junto con otras dos piezas,
        # asi que el efecto de DIR-5 solo no se puede aislar en vivo; su sombra
        # (vetoMuroSombra) sigue grabandose y es lo unico que lo separa.
        #
        # ACTUALIZADA 2026-12-10 (revision semanal 4-10 dic), sin propuesta nueva:
        # 77 de 151 vetos de la semana con aire NEGATIVO (precio ya bajo el Put
        # Wall interno). Historico BEARISH comparables con aire < 0: n=3, 1 gana,
        # -$91.8/trade (las 3 vetaria). No hay numero para excluir el aire < 0
        # del veto. Bajista por aire: [0,10) n=30 -$50.5 · [10,25) n=44 -$19.4 ·
        # 25+ n=26 +$26.8. Las señales vetadas siguen sin valorarse (falta sombra).
        "declarada": "2026-10-01",
        "actualizada": "2026-12-10",
        "aplicada": "2026-11-11",
        "instrumento": "executions.vetoMuroSombra",
        "espera": "aplicada dentro del v2 (2026-11-11); falta juzgar_DIR_5 para vigilarla",
    },
    {
        "id": "DIR-6", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "La vertical de CREDITO alcista pierde con 62% de aciertos",
        "pregunta": ("¿Operar siempre debito (Bull Call) en TENDENCIA alcista, tambien "
                     "con GEX positivo, mejora el P&L por trade?"),
        # Declarada el 2026-10-22 (revision semanal 16-22 oct). SUGERENCIAS
        # propuesta 12. Hoy selectStrategy (src/spx.js) elige credito con GEX
        # positivo e (ivRank > 30 o vix > 20). La mitad bajista no se toca (ya es
        # 100% debito: 54 Bear Put, 0 Bear Call comparables). El IC no se toca.
        #
        # El numero, TENDENCIA comparables (resultadoOficial), 2-sep a 22-oct:
        #   Bull Put (credito)  n=39  WR 62%  -$1,030  -$26.4/trade
        #                       ganancia media +$49, perdida media -$146 -> empata con 75%
        #   Bull Call (debito)  n=38  WR 68%  +$1,365  +$35.9/trade
        #                       ganancia media +$154, perdida media -$219 -> empata con 59%
        # Por mes, mismo lado las dos veces: sep -$32.2 vs +$26.7 (16/15);
        # oct -$22.4 vs +$30.0 (23/10). Por quincena NO es estable: 1-15 oct el
        # credito dio +$10.4/trade (n=13, 85%); 16-22 oct -$65.0 (n=10). Una
        # semana mala es la que cambio la lectura del 15-oct.
        #
        # CONFUNDIDO SERIO: el credito solo sale con GEX positivo y el debito
        # alcista casi siempre con GEX negativo. La tabla compara regimenes tanto
        # como instrumentos. Por eso el juez NO puede ser la tabla de arriba.
        #
        # SIN INSTRUMENTO, y construirlo es parte de la propuesta. Hace falta el
        # contrafactual en el MISMO instante: el Bull Call (delta 0.30, mismo
        # ancho, misma vela) que se habria elegido en cada Bull Put, con su TP 30%
        # y SL 50%. Lo mas cercano es shadowExits (src/salidas_alternativas.js), y
        # HOY ESTA MAL para las 41 verticales de credito que analizo: las valora
        # como debito de CALLS con el credito como prima pagada (17 dan TP 30% en
        # el minuto 0). Corregido eso, la misma funcion puede valorar la vertical
        # de debito alternativa. Y el juez no puede ser comparar() sobre win rate:
        # 24/39 contra 26/38 se solapan y la diferencia esta en el TAMANO; tiene
        # que comparar P&L por trade sobre los mismos instantes.
        #
        # ACTUALIZADA 2026-10-29. Correccion: la fila Bull Call de arriba sale del
        # 17-ago, no del 2-sep (del 2-sep son n=25, +$28.0/trade). Acumulado
        # 17-ago a 29-oct: Bull Put n=49 -$20.1/trade; Bull Call n=39 +$33.7. Ver
        # DIR-7: 16 de los 49 Bull Put entraron a < 10 pts del Call Wall y cargan
        # -$920 de los -$985; los otros 33 dan -$2.0/trade. Si DIR-7 se aplica
        # antes, esta hay que medirla de nuevo.
        #
        # ACTUALIZADA 2026-12-24: en el v2 (11-nov a 22-dic, TP75/SL75) va al reves:
        # Bull Put n=29 +$11.0/trade; Bull Call n=5 -$205.0. n=5 no refuta, pero no
        # la respalda.
        "declarada": "2026-10-22",
        "actualizada": "2026-12-24",
        "instrumento": None,
        "espera": "sexta ALTO abierta en DIRECCIONAL; DIR-1 sigue primera, una ALTO por ventana",
    },
    {
        "id": "DIR-7", "familia": "DIRECCIONAL", "nivel": "alto",
        "titulo": "Entrar pegado al muro: < 10 pts hasta el muro hacia el que va el trade",
        "pregunta": ("¿No entrar en TENDENCIA cuando el aire hasta el muro (Call Wall - spot "
                     "en alcista, spot - Put Wall en bajista) esta en [0, 10) pts mejora el "
                     "P&L por trade?"),
        # Declarada el 2026-10-29 (revision semanal 23-29 oct). SUGERENCIAS
        # propuesta 13. Las dos direcciones, credito y debito. Aire < 0 (el precio
        # ya paso el muro) no se veta. REEMPLAZA a DIR-5 en la cola, no suma.
        #
        # El numero, TENDENCIA comparables (resultadoOficial), 17-ago a 29-oct,
        # 149 de 149 con entrySpx/entryCallWall/entryPutWall:
        #   aire [0,10)  n=52  WR 50.0% [36.9-63.1]  -$2,530  -$48.7/trade
        #   el resto     n=97  WR 67.0% [57.2-75.6]  +$570    +$5.9/trade
        #   alcista 26 (-$36.3) vs 62 (+$20.6); bajista 26 (-$61.0) vs 35 (-$20.1)
        # 31 sesiones en el lado vetado; quitando cualquiera, -$63 a -$41 vs -$3
        # a +$10. Las cinco quincenas del mismo lado; septiembre pesa -$2,000.
        # El corte de 10 se eligio mirando los datos: <5 -$64.4, <7.5 -$39.7,
        # <12.5 -$50.0, <15 -$41.4. No es monotono lejos: 20-30 pts -$21.9 (n=21).
        #
        # Lo esperable de comparar() sobre win rate: MUESTRA INSUFICIENTE (los
        # dos lados pasan de 30 pero los Wilson se solapan). La diferencia esta
        # en acierto Y tamaño: el juez tiene que comparar P&L por trade con un
        # intervalo (p. ej. bootstrap), no solo aciertos.
        #
        # INSTRUMENTO: el dato existe en cada ejecucion (entrySpx, entryCallWall,
        # entryPutWall, direction, resultadoOficial). Falta juzgar_DIR_7. Escribirlo
        # es parte de la propuesta; sin el, evaluar() devuelve SIN INSTRUMENTO.
        #
        # ACTUALIZADA 2026-11-05: FUERA DE MUESTRA NO SE SOSTUVO. Semana 30-oct a
        # 5-nov: aire [0,10) n=5 -$12.0/trade; el resto n=21 -$54.5/trade (al reves).
        # Sin el 4-nov (Sigma muerto, muros internos): n=3 -$16.7 vs n=14 -$42.9.
        # Acumulado 17-ago a 5-nov: n=57 -$45.4 vs n=118 -$4.9. No se retira (n=5 no
        # la refuta), pero pierde la prioridad frente a DIR-5.
        "declarada": "2026-10-29",
        "actualizada": "2026-11-05",
        "instrumento": "executions.entryCallWall/entryPutWall",
        "espera": "detras de DIR-5 desde 2026-11-05 (fuera de muestra al reves); no se aplican las dos",
    },
    {
        "id": "MED-1", "familia": "MEDIODIA", "nivel": "alto",
        "titulo": "MEDIODIA no abre si el spot ya esta a un ala o mas del centro",
        "pregunta": ("¿No abrir la IB de las 12:30 cuando |spot - centro| >= REGLA.ala "
                     "(15 pts) mejora el P&L por trade de la familia?"),
        # Declarada el 2026-11-26 (revision semanal 20-26 nov). SUGERENCIAS
        # propuesta 15. No toca el centro (promedio del MVS), ni el TP 20%, ni el
        # cierre de las 15:30: solo veta el dia.
        #
        # El corte es el ala, no un numero elegido mirando los datos: con el spot a
        # un ala o mas del centro, una corta nace ITM por el ala entera y la IB deja
        # de ser neutral. Caso: 25-nov, centro 7025 (promedio de un MVS bimodal
        # 7000/7100) con el spot en 7080,56 (55,6 pts).
        #
        # El numero, MEDIODIA comparables (resultadoOficial), 29-sep a 25-nov,
        # 34 de 34 con mediodia.spot / mediodia.centro:
        #   |spot-centro| >= 15  n=12  ganan 3   -$1,705  -$142.1/trade
        #   |spot-centro| <  15  n=22  ganan 14  -$180    -$8.2/trade
        # Sin el 25-nov (TP con valor bajo el intrinseco, bug aparte): n=11 -$96.4.
        # Quitando cualquier dia: vetado -$179 a -$96; pasa -$20 a +$14.
        # Mitades: 29sep-27oct n=3 -$286.7 vs n=13 -$31.2; 28oct-25nov n=9 -$93.9
        # vs n=9 +$25.0. Vecinos: >=10 -$90.3 (15), >=12.5 -$124.6 (13), >=20
        # -$202.5 (8). Bootstrap pasa-veta por trade IC95 [-$45, +$314], P(<=0) 7%:
        # CRUZA EL CERO.
        #
        # CONFUNDIDO: el regimen de gamma de la tarde (19-nov: NEGATIVO n=11
        # -$72.7/trade, POSITIVO n=7 -$0.7). MEDIODIA no sella entryGamma; partir
        # por regimen exige el archivo gamma.
        #
        # Lo esperable de comparar() sobre win rate: MUESTRA INSUFICIENTE (12 < 30).
        #
        # INSTRUMENTO: el dato existe en cada ejecucion (mediodia.spot,
        # mediodia.centro, mediodia.regla.ala, resultadoOficial). Falta juzgar_MED_1
        # que parta las comparables por |spot-centro| >= ala y compare P&L POR
        # TRADE con intervalo (bootstrap), no solo aciertos. Escribirlo es parte de
        # la propuesta; sin el, evaluar() devuelve SIN INSTRUMENTO. Contraste
        # disponible: /api/spx/ib-atm-sombra (12:30, ala 15, centro ATM).
        "declarada": "2026-11-26",
        "instrumento": "executions.mediodia.spot/centro",
        "espera": "falta juzgar_MED_1 (P&L por trade con bootstrap)",
    },
]


def juzgar_REV_3(datos):
    d = datos["reversion"]
    bandas = d.get("porBandaAlejamiento") or []
    dentro = [b for b in bandas if b.get("dentroDeLaPuertaActual")]
    fuera_abajo = []
    for b in bandas:
        if b.get("dentroDeLaPuertaActual"):
            break
        fuera_abajo.append(b)
    if not dentro:
        return "SIN INSTRUMENTO", {"motivo": "la sombra no marca cual banda es la puerta actual"}
    ok_d = sum(b["objetivo"] for b in dentro);      n_d = sum(b["n"] for b in dentro)
    ok_f = sum(b["objetivo"] for b in fuera_abajo); n_f = sum(b["n"] for b in fuera_abajo)
    v, det = comparar("ampliando hacia abajo", ok_f, n_f, "puerta actual", ok_d, n_d)
    det["bandas"] = [{"banda": b["banda"], "n": b["n"], "winRate": b["winRate"],
                      "puertaActual": bool(b.get("dentroDeLaPuertaActual"))} for b in bandas]
    return v, det


def juzgar_REV_4(datos):
    d = datos["reversion"]
    checks = d.get("porCheck") or {}
    res, veredictos = {}, []
    for nombre, c in checks.items():
        cum, fal = c.get("cumple"), c.get("falla")
        if not cum or not fal:
            res[nombre] = {"veredicto": "SIN INSTRUMENTO",
                           "motivo": "un lado no tiene ni un caso en la sombra"}
            continue
        v, det = comparar("cumple", cum["objetivo"], cum["n"], "falla", fal["objetivo"], fal["n"])
        # Un check que acierta MENOS cuando se cumple no esta siendo estricto:
        # esta apuntando al reves. Es un hallazgo distinto de "no discrimina".
        if (cum["n"] and fal["n"] and cum["objetivo"] / cum["n"] < fal["objetivo"] / fal["n"]):
            det["senal"] = "INVERTIDO: acierta menos cuando el check se cumple"
        res[nombre] = {"veredicto": v, **det}
        veredictos.append(v)
    global_v = "MUESTRA INSUFICIENTE" if all(v == "MUESTRA INSUFICIENTE" for v in veredictos) or not veredictos else "MEJORA"
    return global_v, {"porCheck": res}


def juzgar_DIR_1(datos):
    """El veto del MACD: compara los trades donde el MACD acompañaba contra
    aquellos donde contradecia. Son los que el veto habria evitado."""
    d = datos.get("direccion") or {}
    g = d.get("grupos") or {}
    ac, en = g.get("DE_ACUERDO") or {}, g.get("EN_CONTRA") or {}
    if not ac.get("n") and not en.get("n"):
        return "SIN INSTRUMENTO", {"motivo": "la sombra de direccion no pudo emparejar ni un trade"}
    v, det = comparar("con el veto (MACD de acuerdo)", ac.get("ganadores", 0), ac.get("n", 0),
                      "hoy, sin veto (MACD en contra)", en.get("ganadores", 0), en.get("n", 0))
    det["efectoDelVeto"] = d.get("efectoDelVeto")
    det["emparejados"] = d.get("emparejados")
    det["descartados"] = d.get("descartados")
    # El instrumento es nuevo y su muestra arranca donde arranca el libro propio
    # (17-ago). Decirlo evita que un "insuficiente" se lea como "no hay señal".
    det["notaInstrumento"] = ("instrumento nuevo: solo entran trades con libro propio, "
                              "asi que la muestra arranca el 2026-08-17 y crece desde ahi")
    return v, det


def juzgar_NEU_2(datos):
    """Una propuesta YA APLICADA no se juzga: se vigila. La pregunta deja de ser
    "¿conviene?" y pasa a ser "¿esta cumpliendo?"."""
    d = datos.get("credito") or {}
    n = d.get("aperturas") or 0
    if not n:
        return "SIN INSTRUMENTO", {"motivo": "todavia no hay aperturas con sombra que verificar"}
    bajo = d.get("fillsPorDebajoDelLimite") or 0
    det = {"aperturas": n, "fillsPorDebajoDelLimite": bajo,
           "medianas": d.get("medianas"), "aplicada": "2026-08-13",
           "toleranciaConfigurada": d.get("toleranciaConfigurada"),
           "toleranciaAplicada": d.get("toleranciaAplicada")}
    if bajo:
        det["motivo"] = (f"{bajo} de {n} aperturas se llenaron POR DEBAJO del limite calculado: "
                         "el limite no se esta aplicando")
        return "EMPEORA", det
    det["motivo"] = (f"{n} aperturas, ninguna por debajo del limite. El arreglo cumple; "
                     f"con {n} casos todavia no es una muestra, pero no hay señal en contra")
    return "MUESTRA INSUFICIENTE" if n < MUESTRA_MINIMA else "MEJORA", det


JUECES = {"REV-3": juzgar_REV_3, "REV-4": juzgar_REV_4,
          "DIR-1": juzgar_DIR_1, "NEU-2": juzgar_NEU_2}


def evaluar(p, datos):
    if not p["instrumento"]:
        return {"veredicto": "SIN INSTRUMENTO",
                "detalle": {"motivo": "no existe una sombra que pueda contestar esta propuesta; "
                                      "construir el instrumento es prerequisito para juzgarla"}}
    j = JUECES.get(p["id"])
    if not j:
        return {"veredicto": "SIN INSTRUMENTO",
                "detalle": {"motivo": f"instrumento {p['instrumento']} declarado pero sin juez escrito"}}
    v, det = j(datos)
    return {"veredicto": v, "detalle": det}


def parte(fecha, filas, datos):
    L = [f"[AUDITOR] {fecha}"]
    rojos = [f for f in filas if f["veredicto"] == "EMPEORA"]
    L.append(f"ESTADO: {'ambar' if rojos else 'verde'}")
    L.append("VEREDICTOS:")
    for f in filas:
        marca = f" · APLICADA {f['aplicada']}" if f.get("aplicada") else ""
        L.append(f"  - {f['id']} ({f['familia']}, nivel {f['nivel']}){marca} · {f['veredicto']}")
        L.append(f"      {f['titulo']}")
        m = (f["detalle"] or {}).get("motivo")
        if m:
            L.append(f"      {m}")
        if f.get("espera"):
            L.append(f"      EN ESPERA: {f['espera']}")
    # Un veredicto de MUESTRA INSUFICIENTE no es lo mismo que "no se ve nada". Los
    # numeros que apuntan a algun lado se muestran aparte, marcados como NO
    # concluyentes — sirven para que el Ingeniero de Datos sepa donde seguir
    # mirando, sin que nadie los confunda con una autorizacion.
    obs = []
    for f in filas:
        if f["veredicto"] != "MUESTRA INSUFICIENTE":
            continue
        d = f["detalle"] or {}
        for b in (d.get("bandas") or []):
            if b["n"] >= 20:
                marca = "  <- puerta actual" if b["puertaActual"] else ""
                obs.append(f"{f['id']}: banda {b['banda']}: n={b['n']} acierto {b['winRate']}%{marca}")
        for nom, c in (d.get("porCheck") or {}).items():
            if c.get("senal"):
                cum, fal = c.get("cumple", {}), c.get("falla", {})
                obs.append(f"{f['id']}: check {nom} {c['senal']} "
                           f"(cumple n={cum.get('n')} {cum.get('winRate')}% vs "
                           f"falla n={fal.get('n')} {fal.get('winRate')}%)")
    if obs:
        L.append("SENALES EN OBSERVACION (NO son veredicto, no autorizan nada):")
        for o in obs:
            L.append(f"  · {o}")

    ins = datos["reversion"]
    L.append(f"INSTRUMENTO: sombra de Reversion con {ins.get('evaluaciones')} evaluaciones "
             f"en {len(ins.get('dias') or [])} dias · libro sombra con "
             f"{datos['libro'].get('cerradas')} cierres en dolares")
    L.append("PENDIENTE DE DECISION:")
    accionables = [f for f in filas if f["veredicto"] in ("MEJORA", "EMPEORA")]
    if not accionables:
        L.append("  - ninguna: ninguna propuesta alcanzo muestra para concluir")
    else:
        for f in accionables:
            L.append(f"  - {f['id']}: la sombra dice {f['veredicto']}. ¿Se aplica esta ventana? (si/no)")
        if len({f["familia"] for f in accionables}) < len(accionables):
            L.append("  - OJO: hay mas de una propuesta ALTO sobre la misma familia. "
                     "Si se aplican juntas no se puede saber cual funciono.")
    L.append("EL AUDITOR NO PROPONE: estos veredictos juzgan propuestas ajenas.")
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", help="juzgar solo esta propuesta")
    ap.add_argument("--json", action="store_true", help="solo el JSON")
    a = ap.parse_args()

    datos = {
        "reversion": _get_json(f"{PROD}/api/spx/reversion-sombra"),
        "libro":     _get_json(f"{PROD}/api/spx/sombra-libro"),
        "salidas":   _get_json(f"{PROD}/api/spx/salidas-alternativas"),
        "cadenas":   _get_json(f"{PROD}/api/spx/sombra-cadenas"),
    }
    # La sombra de direccion la calcula un script propio (no hay endpoint): se
    # lee del archivo que deja, y si no esta se dice en vez de fallar callado.
    for clave, archivo in (("direccion", "sombra_direccion.json"),
                           ("credito", "sombra_credito.json")):
        ruta = os.path.join(SALIDA, archivo)
        if os.path.exists(ruta):
            with open(ruta, encoding="utf-8") as fh:
                datos[clave] = json.load(fh)
        else:
            datos[clave] = {}

    props = [p for p in PROPUESTAS if not a.id or p["id"] == a.id]
    filas = [{**p, **evaluar(p, datos)} for p in props]

    fecha = (datetime.now(timezone.utc) - timedelta(hours=4)).strftime("%Y-%m-%d")
    os.makedirs(SALIDA, exist_ok=True)
    doc = {"fecha": fecha, "muestraMinima": MUESTRA_MINIMA, "veredictos": filas,
           "instrumento": {
               "reversionEvaluaciones": datos["reversion"].get("evaluaciones"),
               "reversionDias": len(datos["reversion"].get("dias") or []),
               "libroCerradas": datos["libro"].get("cerradas"),
               "salidasTrades": datos["salidas"].get("trades"),
               "retrasoMedianoPts": (datos["cadenas"].get("resumen") or {}).get("retrasoMedianoPts"),
           },
           "generado": datetime.now().isoformat(timespec="seconds")}
    with open(os.path.join(SALIDA, f"{fecha}.json"), "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1)

    if a.json:
        print(json.dumps(doc, ensure_ascii=False, indent=1))
        return 0

    txt = parte(fecha, filas, datos)
    with open(os.path.join(SALIDA, f"parte_{fecha}.txt"), "w", encoding="utf-8") as fh:
        fh.write(txt + "\n")
    print(txt)
    return 0


if __name__ == "__main__":
    sys.exit(main())
