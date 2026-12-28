# Sugerencias de cambio — backlog

**Cadencia (regla del usuario, 2026-08-05):** los cambios de estrategia se aplican
**solamente viernes y sábado**, para que empiecen a operar el lunes siguiente. De lunes a
jueves las ideas se anotan acá, no se implementan.

**Los bugs se arreglan de inmediato** (regla explícita del usuario). No esperan al viernes
ni entran a este backlog, sin importar el tamaño del daño.

Lo único que hay que distinguir bien es **corrección vs. ajuste**:

- Si el comportamiento actual es **incorrecto** — un cálculo mal, una orden que no debía
  mandarse, un campo que no se escribe — es **bug**: se arregla ya.
- Si el comportamiento es correcto y lo que se quiere es que sea **distinto o mejor** —
  mover un umbral, agregar un veto, cambiar una ventana — es **ajuste**: se anota acá.

Ante la duda, preguntar en vez de asumir: el costo de esperar un ajuste es bajo, el de
dejar un bug corriendo no.

**Al aplicar:** no mover dos cosas de impacto ALTO a la vez sobre la misma estrategia — si
se mueven juntas, no se puede saber cuál funcionó. Regenerar el control de cambios después
(`python scripts/control_cambios.py`).

---

## Pendientes

### 1. El filtro de dirección de 15m va horas atrasado — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-08-05 · **Evidencia:** sección dedicada en CLAUDE.md

> **EN ESPERA desde el 2026-09-10 (decisión de Guillermo).** Ese día se arregló el listón
> tras pérdida (`182c3e2`, Impacto ALTO / DIRECCIONAL), que abre período el 11-sep. DIR-1 no
> se aplica en la misma ventana para no mover dos cosas de TENDENCIA a la vez: **no antes de
> la ventana del 18/19-sep**, aunque el Auditor diga MEJORA.

En `entryMode: 'pullback'` la dirección la fija una sola línea (`calcFase15mSimple` en
`src/camino_b.js`): el marco de 15m decide y el de 2m solo aporta timing. La condición
`precio > EMA20 && EMA10 > EMA20 && EMA20 subiendo` arrastra **5 horas de memoria**, así
que sostiene "alcista" mucho después de que el mercado giró.

Medido el 2026-08-05: la sesión abrió en 7789 y cayó sin pausa; el filtro dijo BULL hasta
las 11:00 ET y marcó BEAR recién a las 13:21, **tras 52 puntos de caída**. Las 27 señales
de ese día se generaron entre 9:55 y 11:10 — exactamente la ventana en que decía BULL, o
sea 27 entradas alcistas contra un mercado que caía.

Opciones sobre la mesa, de menor a mayor cambio:

- **(a) Que el MACD 15m pueda vetar.** Si la fase 15m contradice al MACD 15m, no se opera.
  Es el cambio más chico, usa datos que el sistema ya calcula, y ese día habría bloqueado
  las 27 (el MACD estaba bajista, hist −3.44, mientras la fase decía alcista).
- **(b) Exigir que la sesión acompañe.** Sumar precio contra la apertura del día o VWAP.
  Ataca la causa directa: la memoria de 5h arrastrada del día anterior.
- **(c) Acortar el período de la EMA20** en 15m. Lo más simple, pero mete ruido y hay que
  recalibrar.

**Ojo al aplicar:** interactúa con el fix del gate de Crédito/Riesgo desplegado el
2026-08-05. Ese gate estaba rechazando el 100% de los créditos direccionales por un bug de
unidades y, al corregirlo, quedó habilitada una clase de trade que nunca se había
ejecutado — con el filtro de dirección todavía retrasado. Ver
`muestra-direccional-solo-debito` en memoria.

---


### 2. La banda de alejamiento deja pasar el setup por centésimas — REVERSION, impacto ALTO

**Anotado:** 2026-08-13 · **Evidencia:** 112 evaluaciones del 2026-08-13

De 112 evaluaciones, **77 murieron en `SIN_ALEJAMIENTO`** con el estiramiento entre
**−0.09% y −0.12%**, contra una banda que exige **0.13%–0.3%**. Siempre afuera, siempre por
centésimas.

⚠️ **Ojo, discrepancia sin registrar:** esa banda **no coincide** con lo documentado en
CLAUDE.md (0.10%–0.35%, con meseta óptima en 0.15%–0.20%). En algún momento se retocó sin
que quedara anotado — antes de mover nada, confirmar cuál es el valor real en producción y
por qué cambió.

---

### 3. Los dos checks de 5m son un VETO, no un peso — REVERSION, impacto ALTO

**Anotado:** 2026-08-13 · **Evidencia:** los 34 `SCORE_FAIL` del 2026-08-13

Las 34 veces que sí hubo estiramiento, el score dio **exactamente 44.4% contra un mínimo de
75%**, siempre por los mismos dos checks:

| check | peso | motivo |
|---|---|---|
| `compas_medias_5m` | 15 | compás 5m en contra (SMA8 debajo de SMA20) |
| `fase_weinstein` | 10 | Fase 5m no favorece la reversión |

⚠️ **El total no es 100, es 45.** Desde el 2026-08-09, con `puertasBinarias`, el alejamiento
(45) y el GEX (10) se deciden como puertas ANTES del score y su peso **sale del total** — si
no, se contarían dos veces. El score se calcula solo sobre `patron_confirmacion` (20) +
`fase_weinstein` (10) + `compas_medias_5m` (15) + `rsi` (0) = **45**.

Con eso, la aritmética es tajante:

| combinación | puntos | % de 45 | ¿pasa 75%? |
|---|---|---|---|
| solo patrón (lo de hoy) | 20 | **44.4%** | no |
| patrón + fase5m | 30 | 66.7% | no |
| **patrón + compas5m** | 35 | **77.8%** | **sí** |

O sea: **si fallan los dos checks de 5m es imposible llegar a 75, pase lo que pase**. No es
que "cueste": el máximo alcanzable sin ellos es 44.4%. El 5m no es un factor ponderado —
es un **veto**. Y `fase_weinstein` por sí sola tampoco alcanza nunca: la única combinación
que abre la puerta es patrón + compás.

**Esto es el diseño funcionando, no un bug:** es la "regla de oro" de Luis ("5 minutos
decide") — si el Juez contradice la dirección de la reversión, no hay trade. La pregunta es
si un veto es lo que se quiso, o si se creía que era un peso más entre otros.

⚠️ **La evidencia del 2026-08-13 juega EN CONTRA de tocar esto.** Ese día el veto evitó 4
entradas perdedoras seguidas: las señales pedían vender entre 7794 y 7805 y el precio siguió
hasta 7815 antes de girar. Medido sobre las 35 evaluaciones que pasaron las puertas: **34 en
contra a los 15 min, 32 a los 30 min**. Un día no prueba nada, pero cambia la pregunta — de
*"¿el veto es muy estricto?"* a *"¿cuántas veces acertó?"*. Eso lo va a contestar
`GET /api/spx/reversion-sombra` con semanas de muestra, no con intuición.

⚠️ **No mover 2 y 3 el mismo día.** Son las dos de impacto ALTO sobre la misma estrategia; si
se aplican juntas no se puede saber cuál funcionó. Además la 3 cambia *cuántas* señales
llegan a evaluarse y la 4 cambia *cuántas* pasan — mezclarlas hace ilegible la medición.

**Contexto de la muestra:** REVERSION lleva **dos días sin producir nada** (2026-08-12: una
sola señal, que además murió como orden zombi del sandbox; 2026-08-13: cero en 112
evaluaciones).

---

### 4. El tope del pullback (`maxATR` 0.8) mata 1 de cada 4 retrocesos — DIRECCIONAL, impacto ALTO

**Propuesta del jueves 2026-08-27** · **Evidencia:** 830 evaluaciones de pullback de la
semana 21–27 de agosto, más 562 de la semana anterior

`calcPullbackEntry` (`src/camino_b.js:148`) dispara con `cruce || roce`, y `roce` exige
`|d(i−1)| <= maxATR * ATR(14)` con **`maxATR = 0.8` fijo en el código** — no está en
`spx_config.json`, así que no se puede mover sin tocar el fuente.

Descompuse los 1204 `NO_PULLBACK_2M` de la semana. 374 (31%) ni llegan a evaluar el
retroceso porque el marco de 15m no está en Fase 2 ni 4 — esos son de la sugerencia 1, no
de esta. De los **830 que sí lo evalúan**:

| | n | % | qué lo mató |
|---|---|---|---|
| no gira (`d(i) <= d(i−1)`) | 522 | 62.9% | la forma no ocurrió; el tope no interviene |
| gira y está **dentro** del tope | 72 | 8.7% | murió en `d(i−2)`, no en el tope |
| **gira y el mínimo quedó fuera del tope** | **236** | **28.4%** | **el tope** |

Los 236 son la población donde `maxATR` decide. **No mueren por centésimas**: el exceso
mediano es **0.95 pts** contra un tope cuya mediana es **2.13 pts** — se pasan como un 45%
del tope. Por eso la palanca no es un retoque, es un escalón:

| `maxATR` | rescata de los 236 |
|---|---|
| 0.9 | 47 (19.9%) |
| **1.0** | **90 (38.1%)** |
| 1.2 | 140 (59.3%) |

La proporción se repite en la semana anterior — **155 de 562 (27.6%)** — así que es
estructural, no un día raro.

**Qué se espera que pase, en magnitud:** 90 disparos más en la semana. No son 90 órdenes:
el 26-ago se midió que de 16 `SIGNAL_BUILT` sólo 1 llegó a orden (14 murieron en el gate
de Crédito/Riesgo). Con esa proporción son **~5–8 órdenes más por semana**, contra las
pocas que hay hoy.

**Qué más se puede mover sin querer.** Un tope más ancho acepta entradas **más lejos de la
EMA10** — o sea menos retroceso y más perseguir el movimiento, que es exactamente el modo
de falla que motivó la escalera de TP por impulso el 27-ago. Y más entradas es más chance
de que una pierda y suba el listón a 90 para el resto del día.

> ⚠️ **El instrumento es parte de la propuesta, y esa es la mitad importante.**
>
> No hay sombra que pueda contestar esto, y no se puede construir hacia atrás.
> `NO_PULLBACK_2M` guarda `distMinima`, `distActual` y `atr` **sólo dentro de la frase**
> del `reason` (los números de arriba salieron de un regex sobre prosa), y el
> `SIGNAL_BUILT` — el lado aceptado, el que tiene resultado real — **no guarda nada del
> pullback**: su snapshot trae `macd15m`, `score`, `gex`, `spxPrice`, y ni un campo de
> `calcPullbackEntry`. O sea que **no se pueden partir los trades reales por qué tan
> ajustado fue su retroceso**, que es justo la pregunta.
>
> Primero se estampa `distMinima` / `distActual` / `atr` y la razón `|distMinima| ÷ tope`
> en el snapshot de `SIGNAL_BUILT` **y en el registro de la ejecución** — igual que se hizo
> con `macd15m` para DIR-1 y con `algoVersion`, para que la muestra crezca sin depender de
> las 5000 filas del log. Recién con eso se puede partir por banda, como
> `reversion-sombra.porBandaAlejamiento`, y recién ahí mover el 0.8.
>
> Declarada como **DIR-2** en `PROPUESTAS` con `instrumento: None`: el Auditor va a
> devolver `SIN INSTRUMENTO`, y eso es el veredicto correcto, no un trámite pendiente.

⚠️ **Orden con la sugerencia 1 (DIR-1).** Son las dos de impacto ALTO sobre la misma familia:
**no pueden aplicarse en la misma ventana**, o no se sabe cuál funcionó. Y el orden se decide
solo — DIR-1 ya tiene instrumento (`scripts/sombra_direccion.py`, construido el 22-ago) y
DIR-2 todavía no. **DIR-1 primero.** Las dos se tocan además por el mismo lado: DIR-1 cambia
*cuántos* retrocesos se evalúan (hoy 374 de 1204 mueren antes, porque el marco de 15m no está
en fase) y DIR-2 cambia *cuántos de los evaluados* pasan. Moverlas juntas hace ilegible la
medición de las dos.

---

### 5. El veto de muro no mira el muro que queda a la espalda — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-09-01 · **Evidencia:** informe del trade `tex-1788275797593`
(`analisis tradier/09012026_BEAR_PUT_SPREAD_perdedor185.pdf`)

El Bear Put Spread 7645/7635 del 1-sep entró con **score 100/100** —los cinco checks del
playbook en verde, los tres Mundos alineados en bajista, Lower-High confirmado (7696,33 →
7661,69), MACD 15m en descenso, GEX y DEX negativos— y perdió **$185** en 25 minutos sin
estar a favor **ni un solo tick** (el trail sombra registró un pico de −8,3 pts).

Lo que lo explica no está en el score: se entró corto en 7646,34 con el **Call Wall en
7650, a 3,7 puntos por encima**, y con el precio ya rebotando desde el mínimo de 7643 de
las 11:06. El rebote contra ese muro se comió el trade.

`vetoMuroSombra` sí corrió y **no vetó** — correctamente, según cómo está escrito: midió los
21,34 pts de aire hasta el **Put Wall (7625)**, que es el muro del lado del **objetivo**,
contra los 6,27 pts que exigía el TP. Nunca miró el muro que quedaba **a la espalda**, que
era el que iba a frenar el movimiento antes de que empezara.

**La propuesta:** que el veto mire los dos muros — el del objetivo (¿hay recorrido hasta el
TP?) y el de la espalda (¿hay espacio para que el precio se aleje, o entramos pegados a la
pared que lo va a devolver?). El umbral de "pegado" hay que medirlo, no inventarlo: el
candidato natural es el ATR de 2m (aquí 2,69 pts, o sea que 3,7 pts es **1,4 ATR** — dentro
del ruido de una sola vela).

**Para el Auditor, antes de aplicar nada:** correr en sombra sobre el histórico qué habría
pasado vetando las entradas con el muro contrario a menos de N×ATR. Hace falta saber las dos
caras — cuántas pérdidas evita y cuántos ganadores mata. Con un solo trade no se decide;
esto es una hipótesis con una autopsia detrás, no un hallazgo.

**Ojo con no sobreajustar a este trade.** Es un caso, en un día de GEX negativo, con score
perfecto. Que la explicación sea convincente no la hace cierta.

---

### 6. El listón tras pérdida no mira el tamaño de la pérdida — DIRECCIONAL, impacto ALTO

> ⚠️ **2026-09-10 — EL PISO DE MAGNITUD SE RETIRA: la evidencia de abajo estaba mal medida.**
> Los importes que cita (−$10, −$125, −$25) son el `ex.pnl` **del sandbox**, que es lo que lee
> `minScoreEfectivoDireccional`. Contra `resultadoOficial` esas pérdidas fueron **−$185,
> −$230 y −$200**. Desde el 17-ago la pérdida real más chica de TENDENCIA es **−$120** y la
> mediana **−$210** (17 pérdidas): no hay pérdidas «de ruido» que un piso pudiera separar. Lo
> que queda en pie es la pregunta de la **premisa** (¿rinde peor un trade que sigue a una
> pérdida real del día?), y el defecto de fondo es un **bug**, no un ajuste — ver la revisión
> semanal del 2026-09-10 (bis), punto (a). DIR-3 queda reformulada en `PROPUESTAS`.

**Anotado:** 2026-09-03 (revisión semanal del jueves) · **Evidencia:** 3.099 evaluaciones,
28-ago a 3-sep · **Código:** `minScoreEfectivoDireccional`, `server.js:6336`

`minScoreTrasPerdida: 90` es **binario**: `if (ultimo.pnl < 0)`. Cualquier pérdida, del
tamaño que sea, sube el listón de 80 a 90 para el resto del día.

**El número de la semana.** De los 203 `SCORE_FAIL` de TENDENCIA, **69 fueron por el listón
elevado tras pérdida** (los otros 129 son el listón normal de 80 y 5 son la escalera de
impulsos). De esos 69:

| | |
|---|---|
| Score 80 | 38 |
| Score 85 | 31 |
| Score < 80 | **0** |

**69 de 69 habrían pasado el listón normal.** El listón elevado hizo el 100% del bloqueo —
no son señales marginales que igual habrían muerto.

Disparó en **2 de las 5 sesiones** de la semana, y en las dos cerró la ventana entera:

| Día | Pérdida que lo disparó | Evals bloqueadas | Ventana ET | `SIGNAL_BUILT` después |
|---|---|---|---|---|
| 2026-09-01 | **−$10** | 45 | 11:59 → 13:59 | **0** |
| 2026-09-02 | −$125 | 24 | 12:55 → 13:59 | **0** |

El 1-sep una pérdida de **diez dólares** apagó las dos últimas horas útiles del direccional.
El 2-sep una de $125 hizo exactamente lo mismo. **La respuesta del sistema es idéntica ante
$10 y ante $125**, y el patrón se repite hacia atrás con otros tamaños: −$60 (3 casos a 80),
−$45 (9 a 75), −$245 (22 a 85).

**El eje de la propuesta es el umbral de magnitud, no el valor 90.** La regla existe por un
motivo bueno y documentado (*«los 4 trades de un día no son 4 apuestas independientes — si el
marco de 15m está mal leído, los 4 heredan el mismo error»*, `server.js:4543`). Lo que la
semana expone es que **una pérdida de $10 no es evidencia de que el marco esté mal leído**:
está dentro del ruido del cruce del spread. Propuesta: que el listón suba solo cuando la
pérdida supere un piso —`minScoreTrasPerdidaMinUsd`— y que el piso lo fije el Auditor con la
muestra, no yo con la intuición.

**Qué se espera que cambie, en magnitud:** devuelve al gate de score hasta 69 evaluaciones
por semana. ⚠️ **Evaluaciones no son oportunidades**: son 2 colas de sesión, o sea del orden
de **1 a 3 trades reales por semana**, no 69. Quien lea esto esperando un salto de volumen se
va a decepcionar; el efecto real es dejar de apagar el día por un scratch.

**Qué podría moverse sin querer:** (a) se reexpone el riesgo correlacionado que la regla fue
puesta a cubrir — si el 15m está mal leído, los trades siguientes heredan el error, y esta es
justo la familia con la propuesta 1 abierta por ese mismo motivo; (b) interactúa con la
escalera de impulsos, que también sube a 90 y donde *manda el más alto* — bajar este listón
no baja aquel, pero cambia cuál de los dos manda en los días que disparan los dos.

**Instrumento: no existe, y construirlo es parte de la propuesta.** Las 69 evaluaciones
murieron en `SCORE_FAIL`, **antes** de `SIGNAL_BUILT`: no tienen strikes, ni prima, ni
resultado. No hay nada que valorar hacia atrás. Lo que sí se puede construir con trades
reales ya cerrados es el test de la **premisa**: partir las TENDENCIA cerradas según si
venían después de una pérdida del mismo día, y según el tamaño de esa pérdida. Si los trades
posteriores a una pérdida **no** rinden peor, el problema no es el umbral de magnitud sino la
regla entera. Declarada como `DIR-3` en `scripts/veredicto_sombra.py` con `instrumento: None`.

⚠️ **Es la tercera propuesta ALTO abierta sobre DIRECCIONAL** (con la 1 y la 4). Solo se
puede aplicar una por ventana, o no se sabrá cuál funcionó.

### 7. Neutral y direccional no conviven nunca — NEUTRAL + REVERSION, impacto ALTO

**Anotado:** 2026-09-10 · **Decisión del usuario** (no es propuesta del análisis): *"si
tenemos una estrategia neutral (IB o IC) las estrategias direccionales se bloquean, por
lógica"*. Elegida la **exclusión total**, en los dos sentidos. Se aplica viernes/sábado.

**Cómo está hoy** (verificado en el código el 2026-09-10):

| Si está abierto… | Direccional (Camino B) | Reversión | IC 0DTE |
|---|---|---|---|
| IC 0DTE | bloqueado ✅ | **entra** ❌ → bloquear | — |
| IC 1DTE (15:45 → tope 10:30 del día siguiente) | **bloqueado** ❌ → dejar entrar | entra ✅ | **bloqueado** ❌ → dejar entrar |
| Direccional | — | entra (se mantiene) | bloqueado ✅ |
| Reversión | entra (se mantiene) | — | **entra** ❌ → bloquear |

**El IC 1DTE queda FUERA del cruce, en los dos sentidos** (usuario, 2026-09-10: *"el IC
1DTE no entra en el cruce, puede convivir sin problema"*). Confirma la decisión del
2026-08-10 (*"no se cruza con nadie"*): ni lo bloquean al entrar —ya es así— ni bloquea
a nadie mientras sigue vivo por la mañana. ✅ **Esto último se trató como BUG y se
arregló el 2026-09-10** (a pedido del usuario, sin esperar al viernes):
`hasLocalOpenSPXWPosition()` excluye `expType === '1DTE'` y `todoLoAbiertoEsReversion()`
pasó a `todoLoAbiertoConvive()`, que acepta como explicadas las patas del 1DTE. **Lo que
queda pendiente de este punto 7 son las dos ❌ de la Reversión.**

La regla queda así: **IC 0DTE ↔ cualquier direccional (Camino B o Reversión), nunca
juntos.** **Direccional ↔ Reversión siguen conviviendo**: esa decisión (2026-08-11, *"un
direccional y uno de reversión sí podrían coexistir"*) no es neutral contra direccional y
la regla nueva no la toca.

**Qué revierte:** dos decisiones del usuario documentadas en el código.
- 2026-08-09, `server.js` bloque del IC (*"REVERSION E IRON CONDOR NO SON EXCLUYENTES"*,
  el `soloReversion` / `todoLoAbiertoEsReversion()`): el IC dejará de ignorar una Reversión
  abierta. Ojo con el porqué de entonces: con el bloqueo, el IC acumuló **96 `POSITION_OPEN`
  y no llegó a operar NUNCA**. Volver a bloquear puede devolverle ese problema.
- La cabecera de `checkAlejamientoSMA` (*"no debe bloquearse por un Iron Condor/direccional
  ya abierto"*): la Reversión tendrá que mirar si hay una neutral abierta, no solo otra
  Reversión.

**Dónde tocar:** `hasLocalOpenSPXWPosition()` excluye REVERSION y lo usan el direccional y
el IC, así que **no se toca** (el direccional la necesita así). Hacen falta un chequeo de
"neutral abierta" para la Reversión, y que el gate del IC 0DTE cuente las Reversiones.
Ante la duda de lectura del broker, bloquear, como hoy.

**Notas al aplicar:**
1. ~~El IC 1DTE~~ — **resuelto el 2026-09-10**: fuera del cruce (ver arriba).
2. El **PIN en sombra** (`src/pin_dominante.js`) no crea ejecuciones y no bloquea nada. Si
   algún día opera, se registra como NEUTRAL y cae dentro de esta regla.

**Instrumento:** medir en `/api/tradier/executions` cuántas veces convivieron IC y
Reversión desde el 2026-08-09, y qué resultado dio cada una en esas ventanas. Si nunca
coincidieron, el cambio no mueve nada hoy y es solo una garantía.

⚠️ **Choca con la cadencia:** ya hay **dos propuestas ALTO abiertas sobre REVERSION** (la 2
y la 3). Si esta se aplica el mismo fin de semana que una de ellas, no se sabrá cuál movió
el resultado de la Reversión.

---

### ~~8. La salida anticipada de la Reversión en 0.6 o en 0.9 — REVERSION, impacto ALTO~~

> **RETIRADA el 2026-09-10.** Guillermo confirmó que **0.6 es su decisión** (la del 09-ago,
> `e376fea`). La premisa «restaurar 0.9» estaba invertida: el 13-ago no apareció una
> corrupción, se quedó por fin el valor pedido. Sale de `PROPUESTAS` del Auditor. Queda
> anotado, para quien vuelva sobre la salida de la Reversión, que los datos apuntan al
> límite de tiempo (`TIME_STOP` 17 de 25), no a este porcentaje.

**Anotado:** 2026-09-10 · **Origen:** decisión pendiente desde el 2026-08-13, pasada al Auditor
por el usuario el 2026-09-10 · **Código:** `checkAlejamientoSMATPSL`, `server.js`
(`objetivoAjustado = entryPrice + (smaTarget − entryPrice) × earlyExitPct`)

**La propuesta:** restaurar `smaReversion.earlyExitPct` a **0.9**, decidido por el usuario el
2026-08-02, contra el **0.6** que apareció el 2026-08-13 con la config corrupta (junto con
`minScore: 0`, que sí se restauró). Con 0.6 la Reversión cierra por `PRECIO_OBJETIVO` al
recorrer el 60% de la distancia a la SMA8; con 0.9, al 90%. Menos recorrido = más TP y más
chicos; más recorrido = menos TP, más `TIME_STOP`, y ganancias más grandes cuando llega.

⚠️ **Evidencia en contra de la premisa, encontrada al anotarla:** el commit `e376fea`
(2026-08-09) dice *«Guillermo pidio bajar el take profit a 60%»*: el 0.6 no fue solo corrupción,
fue **pedido** el 09-ago, y no se sostenía porque una migración vieja lo devolvía a 0.9 en cada
carga (esa migración se eliminó ese mismo día). Si es así, la última decisión explícita del
usuario es **0.6**, no 0.9, y lo del 13-ago sería que el valor por fin se quedó. **Hay que
confirmar con el usuario cuál de las dos es la decisión vigente antes de que el Auditor la
juzgue** — no es lo mismo «restaurar lo decidido» que «revertir lo decidido».

**Qué se espera que cambie:** hoy `TIME_STOP` ya es **17 de 25** cierres de la Reversión desde
el 16-ago y `PRECIO_OBJETIVO` 6. Subir a 0.9 alarga el recorrido exigido un 50%: se esperan
**menos** `PRECIO_OBJETIVO` y **más** `TIME_STOP`, con ganancia media por TP más alta. Si la
pérdida media (hoy **−$96,88**, 24 trades de `024e6795`) no baja, el win rate cae sin
compensación.

**Instrumento: no existe (`instrumento: None`).** No hay sombra que reproduzca la salida con
otro `earlyExitPct`. Se puede construir hacia atrás con lo que ya hay —las 25 Reversiones
cerradas desde el 16-ago guardan `entryPrice`, `smaTarget`, `direction` y la hora de
entrada/cierre, y el log tiene el spot
minuto a minuto (5.000 filas, ~2 semanas)—: re-simular la salida de cada Reversión cerrada con
0.6 y con 0.9 y comparar. Construirlo es parte de la propuesta; hasta entonces el Auditor va
a devolver SIN INSTRUMENTO, y ese es el veredicto correcto.

⚠️ **Choca con la cadencia:** sería la **tercera** ALTO abierta sobre REVERSION (con la 2 y la
3, más la 7 que también la toca). Cambia la salida y el `algoVersion` de la familia (la huella
incluye `earlyExitPct`): abre período de medición nuevo y la muestra de `024e6795` (24 de 30)
se corta ahí.

---

### 9. La ventana de delta ±0.02 decide por la rejilla, no por la tesis — REVERSION, impacto ALTO

**Propuesta del jueves 2026-09-17** · **Evidencia:** 2.844 evaluaciones del 11 al 17 de
septiembre · **Código:** `findStrikesByDelta`, `src/spx.js:790-791`

`findStrikesByDelta` acepta un strike solo si su delta cae en `targetDelta ± 0.02`, y **ese
±0.02 está fijo en el código**, no en `spx_config.json` — como el `maxATR` de DIR-2, no se
puede mover sin tocar el fuente. Si ninguno cae adentro devuelve `null` y la señal muere en
`NO_STRIKES`, aunque el strike de al lado esté a dos centésimas.

La tolerancia es **absoluta** mientras el objetivo va de 0.10 (IC) a 0.50 (Reversión). O sea
que la ventana más estrecha en términos relativos se aplica justo donde la escalera de delta
es más empinada: **en el dinero**, que es donde apunta la Reversión.

**El número de la semana.** De los intentos que **ya pasaron el score**:

| | delta objetivo | `NO_STRIKES` | intentos | % |
|---|---|---|---|---|
| **REVERSION** | 0.50 | **28** | 58 | **48.3%** |
| TENDENCIA | 0.30 | 22 | 100 | 22.0% |

Misma cadena, misma semana, mismo ±0.02. La familia que apunta al dinero falla **2,2 veces
más**.

**Y esta vez no es el broker.** Era el confundido que impidió concluir el 10-sep (*«el log no
distingue "no hay strike en la tolerancia" de "la cadena vino vacía"»*). Esta semana los
rechazos del sandbox **bajaron de 13 a 10** mientras `NO_STRIKES` **se triplicó de 9 a 28**, y
**22 de los 28 cayeron en días con ≤1 rechazo** (11-sep: 5 y 0; 15-sep: 13 y 1; 17-sep: 4 y 0).

**La causa es la rejilla de 5 puntos, y se mide.** Distancia del spot al strike más cercano:

| | n | mediana | ≤1.0 pt | ≥1.5 pts |
|---|---|---|---|---|
| `SIGNAL_BUILT` (pasó) | 30 | **1.05 pts** | 15 (50%) | 13 |
| `NO_STRIKES` (murió) | 28 | **1.86 pts** | **3 (11%)** | 17 |

Y las **9 entradas reales de la semana tienen `shortDelta` entre 0.491 y 0.518** — todas
pegadas al centro de la ventana. El setup entra cuando el índice casualmente está parado
encima de un strike y no entra cuando quedó en medio de dos. **Eso no tiene nada que ver con
la tesis de reversión.** El 17-sep a las 10:09 y 10:10 murieron ahí dos señales con **score
100**.

**Qué se espera que pase, en magnitud:** recuperar los 28 rechazos (~12 setups distintos, el
resto son reintentos del mismo) lleva las señales de **30 a ~58 por semana**. Señales no son
órdenes: con la proporción de esta semana (30 señales → 9 entradas) son **3 a 6 entradas
reales más por semana**, aproximadamente el doble de la familia.

**Qué más se puede mover sin querer.**
- Una corta menos ATM **cambia el carácter del trade, no solo su frecuencia**: menos
  exposición al regreso a la SMA8 y menos ganancia cuando la tesis acierta. `sizeContractsByRisk`
  ya usa el delta real, así que el tamaño se adapta solo; lo que no se adapta es
  `stopMinPts` ni `earlyExitPct`, que se miden contra la SMA8 y no contra el delta.
- ⚠️ **`findStrikesByDelta` es compartida por las cuatro estrategias.** Mover la constante
  toca también TENDENCIA (delta 0.3, 22 `NO_STRIKES` esta semana) y el IC (delta 0.1) **en la
  misma ventana** — tres familias ALTO a la vez, que es justo lo que la cadencia prohíbe. Por
  eso la tolerancia tiene que quedar **por familia**, no como constante global. Esto es parte
  de la propuesta, no un detalle de implementación.
- Duplicar las entradas recorta la muestra de la huella `024e6795` y abre período nuevo.

> ⚠️ **El instrumento es la mitad de la propuesta, y falta una mitad exacta.**
>
> **Lo que ya existe:** `strikes.shortDelta` se guarda en cada ejecución (verificado: las 9
> de esta semana lo traen). Los trades reales **sí** se pueden partir por qué tan lejos del
> objetivo entraron.
>
> **Lo que falta:** la fila de `NO_STRIKES` escribe *«No se encontraron strikes con delta
> 0.5»* **y nada más**. La cadena vacía y la rejilla desalineada son la misma frase, y sin el
> **delta disponible más cercano y su strike** no se puede saber cuánto habría que ensanchar
> ni cuántos casos rescata cada valor. Los números de arriba salieron de reconstruir la
> distancia a la rejilla desde el `spxPrice` del snapshot — sirve para ver que el fenómeno
> existe, no para calibrar el umbral.
>
> Declarada como **REV-9** en `PROPUESTAS` con `instrumento: None`. El Auditor va a devolver
> `SIN INSTRUMENTO`, y ese es el veredicto correcto.

> **Actualizada el 2026-09-24 (revisión semanal, 18 a 24 sep): el confundido de la cadena
> queda descartado.** Del 21 al 24-sep, `NO_STRIKES` a delta 0.5 mató **26 de 43** intentos de
> REVERSION que ya habían pasado el score (**60,5%**). En los **mismos días**, TENDENCIA a delta
> 0.3: **0 de 35**. La cadena venía con griegas; lo que falla es la ventana ±0.02 en el dinero.
> (El 18-sep queda fuera: ese día fallaron los tres deltas a la vez, y eso sí olía a cadena.)
>
> ⚠️ **Y una advertencia nueva, con número:** la familia pierde. **43 cierres comparables desde el
> 16-ago dan −$1.880 (−$43,7 por trade)**; `TIME_STOP` es 31 de esos 43 (−$2.495). REV-9 promete
> duplicar las entradas, y duplicar las entradas de una familia negativa duplica la pérdida,
> salvo que los setups rescatados sean distintos. Eso tiene que contestarlo el instrumento
> antes de aplicar nada. El instrumento sigue sin construir: la fila de `NO_STRIKES` todavía no
> trae el delta más cercano.

⚠️ **Es la tercera ALTO abierta sobre REVERSION** (con la 2 y la 3, más la 7 que también la
toca). Solo se aplica una por ventana. Y el orden se decide solo: REV-3 y REV-4 cambian
*cuántos setups existen*; esta cambia *cuántos de los que ya existen se pueden expresar como
spread*. Son puertas distintas, pero las tres mueven el conteo de entradas de la misma
familia — moverlas juntas hace ilegible la medición de las tres.

---

### 10. El patrón estructural (HL/LH) castiga por tamaño, no por acierto — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-09-19 · **Evidencia:** los 24 verticales direccionales de SPXW de la
cuenta REAL de Tastytrade, 4-ago a 18-sep, puntuados uno a uno con el score del bot en el
instante exacto de cada entrada

`patrones_estructurales` vale **20 de los 100 puntos** y exige Higher-Low (alcista) o
Lower-High (bajista) sobre los dos últimos fractales de Williams de 15m
(`calcSwingStructure`, `src/spx_indicators.js:141`).

Reconstruí el score del bot en el momento de cada una de las 24 entradas manuales y lo
partí por este check:

| `patrones_estructurales` | n | WR | P&L | Por trade |
|---|---|---|---|---|
| **PASA** | 14 | 64 % | **−103,32** | −7,38 |
| **FALLA** | 10 | 60 % | **+171,20** | **+17,12** |

Aguanta el test de las dos mitades — ago: −0,33 contra +6,37 por trade; sep: −33,21 contra
+24,29 — que es lo que descarta el sobreajuste de un día raro.

**El matiz importa más que el titular.** El win rate casi no cambia (64 % contra 60 %): la
diferencia entera está en el **tamaño**, no en la frecuencia. El check no acierta menos,
acierta parecido y pierde más grande. Eso es bastante más frágil que decir que está
invertido, y conviene no decirlo.

**Caso concreto del 18-sep**, que es lo que destapó esto: el SPX hizo +19 puntos desde las
14:00 ET. El gatillo de pullback disparó a las 14:33 y el score quedó en **70/100** — los
30 que faltaban eran este check (20) y el régimen (10). El patrón no estaba equivocado: los
dos últimos pisos de 15m eran 7.618,44 (10:15) y 7.610,52 (12:15), un Lower-Low de verdad.
El precio subía y la estructura todavía no lo confirmaba. Es un veto estricto y correcto en
sus términos — la pregunta es si esos términos valen 20 puntos.

**Cálculo verificado contra producción.** Los veredictos de arriba se recalcularon con
`calcFractals` de `src/wheel_trading.js` —la función que corre en línea— con su ventana real
de `range=5d` y su serie cruda (producción NO filtra la vela artificial de las 16:00 en
`q15.high`/`q15.low`; yo sí la filtraba). **Cero discrepancias en 24 de 24.**

**Propuesta:** bajar `patrones_estructurales` de 20 a 0 — peso 0, el check se sigue
calculando y mostrando. Mismo tratamiento que recibió `volumen_rompimiento` el 2026-07-21.
Efecto colateral buscado: con 20 puntos menos en juego, el umbral de 80 pasa a ser
alcanzable por gatillo (45) + EMAs (10) + MACD (15) + régimen (10), que son los que en esta
muestra sí discriminan.

> ⚠️ **SIN INSTRUMENTO, y el motivo es el hallazgo más fuerte de toda la propuesta.**
>
> `SIGNAL_BUILT` **sí** guarda los `checks` con su `ok`, así que parecía haber sombra. No la
> hay: en las **296 señales que el bot construyó** (29-jul a 17-ago),
> `patrones_estructurales` pasó en **296 de 296**. Cero contraejemplos.
>
> No es casualidad, es aritmética: fallarlo deja el techo en 80 justo, o sea que exige que
> los otros cuatro checks salgan perfectos. En la práctica nunca ocurrió. **El bot no puede
> auditar este check con sus propios datos, porque nunca operó sin él.** Y el lado rechazado
> tampoco sirve: hay 1 solo `SCORE_FAIL` en todo el log — el gate de entrada mata casi todo
> antes de llegar a puntuar.
>
> La evidencia de arriba es de la gestión **manual** de Guillermo, que es una población
> distinta de la del bot. Sirve para levantar la hipótesis; no para cerrarla.
>
> **Prerequisito, y es la mitad de la propuesta:** un libro sombra que puntúe cada pullback
> con y sin este check y registre qué hizo el índice después — no solo los que llegaron a
> orden. Recién con eso el Auditor puede dar MEJORA o EMPEORA en vez de SIN INSTRUMENTO.
>
> Declarada como **DIR-4** en `PROPUESTAS` con `instrumento: None`.

⚠️ **Cuarta ALTO abierta sobre DIRECCIONAL** (con DIR-1, DIR-2 y DIR-3). Una por ventana, y
el orden ya está decidido: **DIR-1 primero** (es la única con instrumento construido). DIR-4
va detrás de conseguir su sombra, no antes.

✅ **Lo que sí se resolvió el 2026-09-18/19, en dos frentes.** (a) El régimen GEX/DEX ya no
se pierde: el `gamma_daemon` archiva cada lectura de Sigma en
`gamma_daemon/archivo/<día>.jsonl` (commit `2056023`) — antes `history.json` guardaba 35
minutos y nada más. (b) Las velas del 4 y 5 de agosto, que se habían dado por
irrecuperables, **sí existen**: Sigma sirve su histórico con un proxy de Polygon
(`/v2/aggs/ticker/I:SPX/range/<n>/minute/<desde>/<hasta>`) que acepta rangos arbitrarios,
mientras Yahoo solo llega ~6 semanas atrás y el sandbox de Tradier tiene huecos sueltos.
Con la serie completa (20-jul a 18-sep, validada contra Yahoo: mediana 0,000) los 24 trades
se repuntaron enteros y **la adherencia del bot a la gestión manual es 40 % (6/15) a 60 %
(9/15)** — 28 % a 53 % ponderada por dinero. Los tres que siguen en banda (01-sep, 03-sep,
11-sep) dependen del régimen, y ese dato solo existe de aquí en adelante.

⚠️ **Un veredicto cambió al usar la serie buena, y conviene saber por qué:** el 07-ago 11:07
figuraba como "ninguna señal del bot" con datos de Yahoo y pasó a "señal 4 min antes" con
Polygon. No cambió el mercado: con Yahoo ese día tenía 1,2 días de historia de 2m, menos del
calentamiento que necesita `calcPullbackEntry`. Era un artefacto de la fuente. Los veredictos
del patrón estructural —lo que sostiene esta propuesta— **no cambió ninguno de los 24**.

---

### 11. El veto de muro BAJISTA pasa de sombra a operar — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-10-01 (revisión semanal del jueves) · **Declarada:** `DIR-5` en `PROPUESTAS`
· **Código:** `evaluarVetoMuroSombra` (hoy solo marca, no bloquea)

**Qué se propone:** en BEARISH, cuando `vetoMuroSombra.vetaria === true` (el TP exige más
puntos que el aire hasta el Put Wall), **no entrar**. Nada más: el umbral es el que ya está
escrito, no se mueve, y **la mitad alcista no se toca** (en alcista el veto no predijo nada en
el backtest del 16-ago, y sigue sin aplicar).

**El número** — TENDENCIA comparables (`resultadoOficial.comparable`), BEARISH con el veto
evaluado, 17-ago a 1-oct:

| | n | aciertos | P&L | por trade |
|---|---|---|---|---|
| **El veto habría bloqueado** | 10 | **30%** | **−$1.255** | **−$125,5** |
| El veto deja pasar | 26 | 58% | −$680 | −$26,2 |

- **Se sostiene quitando cualquier día.** Los 10 vienen de **8 sesiones distintas** (20-ago,
  8, 9, 10, 14, 23, 28 y 29-sep). Sacando cada una, el lado vetado queda entre **−$107 y −$156
  por trade** y el que pasa entre **−$19 y −$36**. Ningún día solo hace el resultado.
- **Sin los cierres a mano por atasco** (el −$295 del 28-sep): 9 contra 25, 33% contra 56%,
  −$960 contra −$690. La brecha sigue.
- **Esta semana sumó 3 casos, y los tres son el patrón del lunes y el martes:** 28-sep 11:19
  (3,09 pts de aire, el TP pedía 9,25; −$295) y 28-sep 9:57 (+$150, el único que atravesó el
  muro), 29-sep 13:19 (4,43 contra 6,62; −$210).
- Dentro del grupo que pasa, la geometría apunta al mismo lado: margen (aire − puntos para
  el TP) de 0 a 5 pts, n=9, 44%, −$575; de 5 pts o más, n=17, 65%, −$105. Eso **no** es parte
  de la propuesta: sería mover el umbral, y eso va después, si esta funciona.

**Qué se espera que cambie, en magnitud:** ~**1,5 entradas bajistas menos por semana** (10 en
6,5 semanas). Sobre la muestra, el P&L de TENDENCIA habría mejorado **+$1.255**, unos
**+$190 por semana**, a cambio de perder 3 ganadores (+$390). El % de aciertos de la mitad
bajista subiría de **50% (18/36) a 58%**.

**Qué podría moverse sin querer:**
1. **El veto no apaga la ventana.** La evaluación siguiente puede entrar unos minutos después,
   cuando el precio ya pasó el muro o se alejó. Ese trade de reemplazo no existe en la
   muestra y su resultado es desconocido. La mejora de arriba es un techo, no una promesa.
2. **El listón tras pérdida dispara menos.** 7 de los 10 vetados fueron pérdidas, y una
   pérdida evitada deja el listón en 80 el resto del día. Cambia qué entra después.
3. **La muestra de DIR-1 y del listón cambia de composición** desde el día en que se aplique.

⚠️ **Lo que el Auditor va a decir, y está bien que lo diga:** con n=10 en el lado vetado no
llega a los 30 mínimos, y los intervalos de Wilson se solapan (3/10 contra 15/26). Lo esperable
es **MUESTRA INSUFICIENTE**. Se declara igual porque el dato **ya se está juntando solo** en
cada ejecución y la dirección no ha cambiado en 6 semanas. Si el Auditor no la autoriza, se
queda en cola y **DIR-1 sigue primera**.

**Instrumento: el dato existe, el juez no.** Cada ejecución trae `vetoMuroSombra` (`aplica`,
`vetaria`, `aire`, `puntosParaTP`) y `resultadoOficial`. `scripts/analisis_paper.py` §4 ya parte
por `vetaria`, pero sobre `paperPnl`, no sobre `resultadoOficial`. Falta un `juzgar_DIR_5` en
`veredicto_sombra.py` que parta las BEARISH comparables por `vetaria` y llame a `comparar()`.
Escribirlo es parte de la propuesta: mientras no exista, el Auditor devuelve `SIN INSTRUMENTO`.

⚠️ **Quinta ALTO abierta sobre DIRECCIONAL** (1, 4, 6, 10 y esta). Solo una por ventana.

> **Actualizada el 2026-10-15 (revisión semanal, 9 a 15-oct): la brecha se achicó a la mitad.**
> Del 2 al 15-oct sumó **6 vetadas y 8 que pasan**, y son indistinguibles: vetadas 4 de 6,
> −$10; las que pasan 5 de 8, −$20. El 14-oct, día de tendencia que atravesó el Put Wall, las
> 4 vetadas ganaron (+$500). Acumulado 17-ago a 15-oct (comparables, BEARISH, delta medido
> de la cadena en 16 de 16): **vetadas n=16, 43,8%, −$79,1 por trade**; pasan n=34, 58,8%,
> −$20,6 por trade. Antes era −$125,5 contra −$26,2. La dirección no se invirtió, pero el
> efecto depende del tipo de día (rango contra el muro sí, tendencia que lo rompe no) y el
> veto no sabe distinguirlos. El artefacto del delta «supuesto» del 12-oct no llegó a
> ninguna ejecución (1 de 86 con delta supuesto, y no vetó). Sigue sin juez `juzgar_DIR_5`.

> **Actualizada el 2026-10-22 (revisión semanal, 16 a 22-oct): se sigue achicando.** La semana
> sumó 4 bajistas, todas del 22-oct: **vetadas 3, ganan 2, +$30** (+130, −260, +160); **pasa 1,
> −$270**. Acumulado 17-ago a 22-oct: **vetadas n=19, 47%, −$65,0 por trade (−$1.235)**; pasan
> n=35, 57%, −$27,7 por trade (−$970). La brecha bajó de −$105 (1-oct) a −$58 (15-oct) y a
> **−$37 por trade**. La dirección no se invirtió, pero cada semana de octubre la acerca a cero.
> Sigue sin juez. No se re-propone.

> **Actualizada el 2026-10-29 (revisión semanal, 23 a 29-oct): queda ABSORBIDA por la propuesta
> 13 (`DIR-7`).** La semana sumó 1 vetada (29-oct, 11,6 pts al Put Wall, −$240) y 6 que pasan
> (5 ganan, +$155). Acumulado 17-ago a 29-oct: **vetadas n=20, 45%, −$73,8 por trade**; pasan
> n=41, 61%, −$19,9. La brecha volvió a abrirse (−$37 → −$54). Pero 18 de las 20 vetadas tienen
> menos de 10 pts al muro: la 13 contiene a esta y además cubre el lado alcista y el crédito,
> que esta no mira. Si la 13 se aprueba, esta se retira.

> **Actualizada el 2026-11-05 (revisión semanal, 30-oct a 5-nov): VUELVE a ser la propuesta de
> TENDENCIA, delante de la 13.** Es la primera semana **fuera de muestra** para las dos, y dieron
> al revés. Esta semana, BEARISH comparables con el veto evaluado: **vetadas n=8, 4 ganan, −$630
> (−$78,8 por trade)**; **pasan n=5, 5 ganan, +$440 (+$88,0)**. El 5-nov las dos SL marcadas
> (−$360 y −$360) tenían **17,6 y 19,3 pts** al Put Wall: la 13 (corte fijo de 10) no las veía;
> esta sí, porque el débito pedía más puntos que el aire. Acumulado 17-ago a 5-nov: **vetadas
> n=28, 46%, −$2.105 (−$75,2 por trade)**; pasan n=46, 65%, −$375 (−$8,2). La brecha volvió a
> **−$67 por trade** (era −$37 el 22-oct). Sigue sin juez `juzgar_DIR_5`; con win rate,
> `comparar()` dará MUESTRA INSUFICIENTE (28 < 30). El juez tiene que comparar P&L por trade.

---

### 12. La vertical de CRÉDITO alcista pierde con 62% de aciertos — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-10-22 (revisión semanal del jueves) · **Declarada:** `DIR-6` en `PROPUESTAS`
· **Código:** `selectStrategy` (`src/spx.js`): hoy elige crédito si el GEX es positivo y
`ivRank > 30 || vix > 20`

**Qué se propone:** en TENDENCIA **alcista**, operar siempre la vertical de **débito** (Bull
Call), también con GEX positivo. La mitad bajista no se toca (hoy ya es 100% débito: 54 Bear
Put y 0 Bear Call comparables). El IC no se toca.

**El número** — TENDENCIA comparables (`resultadoOficial.comparable`), 2-sep a 22-oct:

| | n | aciertos | P&L | por trade | ganancia media | pérdida media | aciertos para empatar |
|---|---|---|---|---|---|---|---|
| **Bull Put (crédito)** | 39 | 62% (24) | **−$1.030** | **−$26,4** | +$49 | −$146 | **75%** |
| Bull Call (débito) | 38 | 68% (26) | +$1.365 | +$35,9 | +$154 | −$219 | 59% |

- **Por mes, las dos veces del mismo lado:** septiembre Bull Put −$32,2 por trade (n=16) contra
  Bull Call +$26,7 (n=15); octubre −$22,4 (n=23) contra +$30,0 (n=10).
- ⚠️ **Por quincena no es estable**, y hay que decirlo: 1–15 sep −$87,5 (n=4), 16–30 sep
  −$13,8 (12), **1–15 oct +$10,4 (13, 85% de aciertos)**, 16–22 oct −$65,0 (10). El 15-oct la
  anoté como «se da vuelta por mes» y no la propuse; con esta semana dejó de darse vuelta por
  mes, pero la primera quincena de octubre fue positiva. **Una semana mala es la que cambió la
  lectura.**
- El problema no es el acierto sino la geometría: TP al 30% del crédito contra SL a 1,5× el
  crédito. La ganancia media es un **tercio** de la pérdida media, y para empatar hace falta
  acertar el 75%. El robot acierta el 62%.

**Qué se espera que cambie, en magnitud:** ~**5 entradas por semana** pasan de crédito a débito
(39 en 7,5 semanas). Si el débito rindiera en esos momentos lo que rinde hoy, el techo es
**+$62 por trade, ~+$320 por semana**. **Es un techo y probablemente no se alcanza**: ver
el confundido de abajo.

**Qué podría moverse sin querer:**
1. **El confundido es el régimen, y es serio.** El crédito sale **solo** con GEX positivo; el
   débito alcista sale casi siempre con GEX negativo. Comparar Bull Put contra Bull Call es,
   en buena parte, comparar días de pin contra días de movimiento. Un débito con TP de 30% en
   un día de pin puede rendir **peor** que el crédito. La tabla de arriba no lo descarta.
2. **La pérdida media sube**: de −$146 a ~−$219 por trade perdedor. Con débito, el listón tras
   pérdida y el freno diario se disparan antes.
3. **El gate de Crédito/Riesgo deja de aplicar** (el débito está exento): las 8 señales que
   esta semana murieron ahí habrían llegado a orden.
4. **El veto de muro en sombra empieza a evaluar los alcistas** (solo aplica a débito), así
   que la muestra alcista del veto crece — sin cambiar la bajista de DIR-5.
5. El 21-oct el crédito/débito lo decidió el **GEX interno** (Sigma caído, ver la anotación
   semanal): 6 Bull Put con GEX interno positivo, 1 Bull Call en el rato que dio negativo.

**Instrumento: no existe, y es parte de la propuesta.** Lo que el Auditor necesita es el
contrafactual en el **mismo instante**: qué habría hecho el Bull Call que `selectStrategy`
habría elegido en cada uno de los 39 Bull Put. Lo más cercano que hay es `shadowExits`
(`src/salidas_alternativas.js`), y **hoy está mal para las 41 verticales de crédito que
analizó**: las trata como débito de **calls** con el crédito como prima pagada (ver la
anotación semanal, hallazgo de calidad). Corregido eso, la misma función puede valorar con el
mismo Black-Scholes la vertical de débito alternativa (delta 0,30, mismo ancho, misma vela de
entrada) y su TP 30% / SL 50%. **Sin eso el Auditor devuelve `SIN INSTRUMENTO`.** Y el juez
no puede ser `comparar()` sobre win rate: la diferencia está en el **tamaño**, no en el
acierto (62% contra 68%, los Wilson se solapan) — tiene que comparar P&L por trade sobre los
mismos instantes.

⚠️ **Sexta ALTO abierta sobre DIRECCIONAL** (1, 4, 6, 10, 11 y esta). Una por ventana; DIR-1
sigue primera. Lo esperable del Auditor mañana: `SIN INSTRUMENTO`.

> **Actualizada el 2026-10-29 (revisión semanal, 23 a 29-oct).** ⚠️ **Corrección de mi tabla
> del 22-oct:** la fila Bull Call decía «2-sep a 22-oct» pero salía del 17-ago. Del 2-sep al
> 22-oct es **n=25, 64%, +$700, +$28,0 por trade** (no 38 / +$35,9). La dirección no cambia.
> La semana sumó **10 Bull Put, 7 ganan, +$45 (+$4,5 por trade)** y 1 Bull Call (−$50, el stop
> técnico nacido roto del 27-oct). Acumulado 17-ago a 29-oct: Bull Put n=49, 63%, −$985
> (−$20,1); Bull Call n=39, +$1.315 (+$33,7). **Ver la propuesta 13: 16 de los 49 Bull Put
> entraron a menos de 10 pts del Call Wall y cargan −$920 de los −$985.** Los otros 33 dan
> −$2,0 por trade. Si la 13 se aplica, la evidencia de esta se queda casi sin número.

> **Actualizada el 2026-11-26 (revisión semanal, 20 a 26-nov): con el v2 (TP 75 % / SL 75 %) la
> brecha sigue.** Del 11 al 25-nov, todas `b83c9784`: **Bull Put n=8, 3 ganan, −$750 (−$93,8 por
> trade)**, las últimas 5 seguidas en pérdida; Bear Put n=14, 10 ganan, +$1.475 (+$105,4). No hay
> Bull Call en el v2 para comparar alcista contra alcista. No se re-propone: v2 en 22 de ~30
> (norma 3) y sigue sin instrumento.

---

### 13. Entrar pegado al muro: menos de 10 pts hasta el muro hacia el que va el trade — DIRECCIONAL, impacto ALTO

**Anotado:** 2026-10-29 (revisión semanal del jueves) · **Declarada:** `DIR-7` en `PROPUESTAS`
· **Reemplaza a:** la propuesta 11 (`DIR-5`), que es su mitad bajista con otro umbral

**Qué se propone:** en TENDENCIA, **no entrar** si el aire entre el spot y el muro hacia el que
va el trade es **≥ 0 y < 10 pts**: Call Wall − spot en alcista, spot − Put Wall en bajista.
**Las dos direcciones, crédito y débito.** Si el precio ya pasó el muro (aire < 0) no se veta.
Es un umbral fijo en puntos de índice, no el «TP exige más que el aire» de DIR-5, que solo
existe para débito y en crédito dice «el TP no exige recorrer puntos».

**Por qué ahora:** cuatro días de esta semana tuvieron el mismo perdedor — la última entrada
del tramo, con el movimiento hecho y contra el muro: 23-oct Bear Put a 17,9 pts del Put Wall
(−$300), 26-oct Bull Put a 2,6 del Call Wall (−$160), 27-oct Bull Put a 8,0 (−$215), 29-oct
Bear Put a 11,6 (−$240). Y el contraejemplo del 28-oct: dos Bull Put a 35 y 39 pts, dos TP. Ni
DIR-5 ni ningún otro instrumento registra la mitad alcista: el veto de muro **no mira crédito**.

**El número** — TENDENCIA comparables (`resultadoOficial.comparable`), 17-ago a 29-oct, 149 de
149 con `entrySpx`, `entryCallWall` y `entryPutWall` grabados en la ejecución:

| | n | aciertos | P&L | por trade | ganancia media | pérdida media |
|---|---|---|---|---|---|---|
| **Aire 0 a 10 pts** | 52 | **50%** | **−$2.530** | **−$48,7** | +$114 | −$212 |
| El resto | 97 | 67% | +$570 | +$5,9 | +$100 | −$185 |

Por dirección e instrumento, el mismo lado en todas:

| | aire 0-10 | resto |
|---|---|---|
| Alcista | n=26, 54%, −$36,3 | n=62, 69%, +$20,6 |
| Bajista | n=26, 46%, −$61,0 | n=35, 63%, −$20,1 |
| Bull Put (crédito) | n=16, 50%, −$57,5 | n=33, 70%, −$2,0 |
| Bull Call (débito) | n=10, 60%, −$2,5 | n=29, 69%, +$46,2 |

- **No lo hace un día.** 31 sesiones distintas en el lado vetado; quitando cualquiera, queda
  entre **−$63 y −$41 por trade**, y el resto entre −$3 y +$10.
- **Las cinco quincenas del mismo lado:** 17-31 ago +$10 contra +$39 (n=6/19); 1-15 sep −$132
  contra −$36 (12/10); 16-30 sep −$52 contra +$7 (8/22); 1-15 oct −$6 contra +$25 (14/24);
  16-29 oct −$42 contra −$26 (12/22). Septiembre es el grueso (−$2.000 de −$2.530): sin
  septiembre, −$16,6 contra +$11,8 (n=32/65). La dirección aguanta; el tamaño no es el mismo.
- **El corte de 10 lo elegí mirando los datos**, y hay que decirlo. Lo que sostiene que no es
  un corte afinado es que todos los vecinos dan negativo: < 5 pts −$64,4 (n=26), < 7,5 −$39,7
  (34), < 12,5 −$50,0 (66), < 15 −$41,4 (70). Y **no es «más lejos, mejor»**: de 20 a 30 pts
  da −$21,9 (n=21). Lo que la tabla dice es que pegado al muro es malo, no que lejos sea bueno.
- **Aire negativo** (el precio ya pasó el muro): n=9, −$5,0. No se veta.

**Qué se espera que cambie, en magnitud:** ~**5 entradas menos por semana** (52 en 10,5
semanas). Sobre la muestra, TENDENCIA pasa de **−$1.960 a +$570** (+$2.530, unos **+$240 por
semana**) y el acierto de 61% a 67%, a cambio de perder 26 ganadores (~+$2.960). **Es un techo,
no una promesa** (ver abajo).

**Qué podría moverse sin querer:**
1. **El veto no apaga la ventana.** La evaluación siguiente puede entrar minutos después,
   ya pasado el muro o rebotado lejos de él. Ese trade de reemplazo no está en la muestra.
2. **El listón tras pérdida dispara menos.** 24 de las 52 cerraron por SL; cada una evitada
   deja el listón en 80 el resto del día y cambia qué entra después.
3. **Absorbe a DIR-5:** 18 de sus 20 vetadas tienen aire < 10. Si esta entra, DIR-5 se retira.
   No se aplican las dos.
4. **Se come la evidencia de DIR-6** (propuesta 12): los Bull Put lejos del muro dan −$2,0 por
   trade. Si esta se aplica primero, DIR-6 hay que volver a medirla desde cero.
5. **El muro depende de la fuente.** El 21-oct los muros vinieron del cálculo interno (Sigma
   caído), y el muro se mueve en la sesión (16-oct, se corrió con el precio). El veto lee el
   muro del instante de entrada, como hoy lo graba la ejecución.

⚠️ **Lo que el Auditor va a decir:** los dos lados pasan de 30, pero los Wilson del acierto se
solapan (50% [36,9–63,1] contra 67% [57,2–75,6]), así que `comparar()` sobre win rate devuelve
**MUESTRA INSUFICIENTE**. La diferencia está en el acierto **y** en el tamaño de la pérdida
(−$212 contra −$185); el juez tiene que comparar **P&L por trade**, no solo aciertos.

**Instrumento: el dato existe, el juez no.** Cada ejecución desde el 17-ago trae `entrySpx`,
`entryCallWall`, `entryPutWall`, `direction` y `resultadoOficial`. Falta `juzgar_DIR_7` en
`veredicto_sombra.py` que parta las comparables por aire y compare P&L por trade (con un
intervalo, p. ej. bootstrap). **Escribirlo es parte de la propuesta**: sin él, el Auditor
devuelve `SIN INSTRUMENTO` («declarado pero sin juez escrito»).

⚠️ **No suma una ALTO a la cola: reemplaza a DIR-5.** La cola de DIRECCIONAL queda en 1, 4, 6,
10, 12 y esta. DIR-1 sigue primera salvo que Guillermo decida otra cosa: esta es la que tiene
más n y la evidencia más directa, pero eso es una decisión, no un dato.

> **Actualizada el 2026-11-05 (revisión semanal, 30-oct a 5-nov): FUERA DE MUESTRA NO SE
> SOSTUVO.** Primera semana después de declararla, 26 TENDENCIA comparables (−$1.205):
> **aire 0-10 n=5, 3 ganan, −$60 (−$12,0 por trade)**; **el resto n=21, 48%, −$1.145
> (−$54,5)**. Al revés de lo que decía la muestra. Sin el 4-nov (Sigma muerto todo el día,
> muros del cálculo interno) sigue al revés: n=3, −$16,7 contra n=14, −$42,9. Las pérdidas de
> la semana entraron con **10 a 21 pts** de aire: el 4-nov tres Bull Put a 11, 17 y 21 pts del
> Call Wall interno (−$130, −$160, −$170) y el 5-nov dos Bear Put a 17,6 y 19,3 del Put Wall
> que aguantó (−$360 y −$360). Acumulado 17-ago a 5-nov: aire 0-10 n=57, −$45,4 por trade;
> el resto n=118, −$4,9. La brecha sigue, pero el corte de 10 —que elegí mirando los datos—
> no aguantó su primera semana nueva, y DIR-5 (que mide el aire contra los puntos que pide el
> TP) sí. **Pasa a la espera detrás de DIR-5.** No se retira: n=5 fuera de muestra no la
> refuta, solo le quita la prioridad.

### 14. ✅ APLICADA 2026-11-09 — Screener `rueda`: pasarlo de Finviz al escáner de TradingView — RUEDA AUTO, impacto MEDIO

**Anotado:** 2026-11-09 · **Aplicada:** 2026-11-09 (lunes), **fuera de la ventana vie/sáb por
pedido explícito de Guillermo** ("la rueda, hazlo ya"). Primer día: 63 candidatos.
Ojo al medir la Rueda auto: el universo cambió de fuente ese día.

> **Actualización 09-nov (tarde):** los otros 7 screeners (solo watchlist, no operan) ya se
> pasaron a TradingView por decisión de Guillermo. Queda **solo `rueda`**: basta con
> agregarle un bloque `tv` en `SCREENERS` (ver los otros como modelo; `obtenerTickersScreener`
> elige la fuente sola). Para la Rueda: `cap_midover` → market_cap > 2e9,
> `fa_curratio_o1` → current_ratio > 1, `fa_div_o1` → dividends_yield_current > 1,
> `fa_pe_u28` → price_earnings_ttm 0–28, precio 15–200, beta_1_year < 1.3,
> close > SMA200, RSI < 65 (`ta_rsi_nob65`), `sh_opt_option` → aproximado por la cap.

**Qué pasa:** desde ~nov-2026 Finviz pone a `screener.ashx` detrás de un desafío de
Cloudflare (403 "Just a moment..."). Los 8 screeners (`SCREENERS` en `server.js`) salen
vacíos en producción. El 09-nov se arregló la parte de **bug** (la ruta devolvía `[]` como
si fuera un resultado; ahora responde 502 con el motivo, no guarda en caché el vacío, la
tarjeta muestra "⚠️ Fuente caída" y `checkWheelCandidates` lo deja en el log). **Pero
los screeners siguen sin datos.** No se intenta saltar Cloudflare.

**Propuesta:** pedir los mismos filtros a `POST https://scanner.tradingview.com/america/scan`
(JSON público, sin login; probado el 09-nov, responde). Hay equivalente para precio, volumen
promedio y relativo, rendimiento del día/YTD, máximos de 52 semanas, gap, beta, RSI, P/E,
dividendo, SMA20 (cruce)/SMA200, current ratio y capitalización. **Sin equivalente exacto:**
"tiene opciones / shortable" (`sh_opt_option`, `op_option_optionshort`) y la recomendación
de analistas (`an_recom_buybetter`) → buscar la aproximación y declararla en el `desc`.
Mantener el botón "↗ Finviz" como enlace manual.

**Por qué es ajuste y no bug:** cambia el universo de candidatos de **La Rueda
automatizada** (`wheel_trading.js`, `finvizScreenerId: 'rueda'`). Los resultados no van a
ser idénticos a los de Finviz. Mientras tanto la Rueda auto corre solo con
`cfg.screener.tickers` (o la watchlist si esa lista está vacía).

---

### 15. MEDIODÍA no abre si el spot ya está a un ala o más del centro — MEDIODIA, impacto ALTO

**Propuesta del jueves 2026-11-26** (revisión semanal, 20 a 26-nov) · **Declarada:** `MED-1` en
`PROPUESTAS` · **Código:** `checkMediodia` (`server.js`) + `src/mediodia.js` (`REGLA.ala` = 15)

**Qué se propone:** a las 12:30, si `|spot − centro| ≥ REGLA.ala` (hoy 15 pts), **no abrir** ese
día (`MEDIODIA_CENTRO_LEJOS` en el log). El centro sigue saliendo del promedio del MVS; no se toca
ni la estructura, ni el TP 20 %, ni el cierre de las 15:30.

**Por qué el corte es el ala y no un número elegido:** con el spot a 15 pts o más del centro, una
de las dos cortas nace dentro del dinero por el ancho entero del ala. La mariposa deja de ser
neutral y pasa a ser una apuesta de que el precio vuelve al MVS en 3 horas. El 25-nov el centro
salió 55,6 pts debajo del spot (promedio de un MVS bimodal 7000/7100): una apuesta bajista con
el SPX subiendo a 7199.

**El número** — MEDIODIA comparables (`resultadoOficial`), 29-sep a 25-nov, 34 de 34 con
`mediodia.spot` y `mediodia.centro` grabados:

| Distancia spot-centro al entrar | n | ganan | P&L | por trade |
|---|---|---|---|---|
| **≥ 15 pts (el veto)** | 12 | 3 (25 %) | **−$1.705** | **−$142,1** |
| < 15 pts | 22 | 14 (64 %) | −$180 | −$8,2 |

- **Sin el 25-nov** (el TP con valor bajo el intrínseco, bug aparte): vetadas n=11, −$1.060,
  **−$96,4 por trade**. La brecha sigue.
- **Quitando cualquier día:** el lado vetado queda entre −$179 y −$96 por trade; el que pasa,
  entre −$20 y +$14.
- **Las dos mitades del mismo lado:** 29-sep a 27-oct vetadas n=3 −$286,7 contra n=13 −$31,2;
  28-oct a 25-nov vetadas n=9 −$93,9 contra n=9 **+$25,0**.
- **Los vecinos del corte:** ≥10 −$90,3 (n=15) · ≥12,5 −$124,6 (13) · ≥15 y ≥17,5 iguales (no
  hay ningún trade entre 14 y 18 pts) · ≥20 −$202,5 (8). Todos negativos; no es un corte afinado.
- **Bootstrap** de la diferencia por trade (pasa − veta): IC 95 % [−$45, +$314]; P(≤0) = 7 %.
  **Cruza el cero.** Ver abajo.

**Qué se espera que pase, en magnitud:** ~**1,5 entradas menos por semana** (12 en 8,5 semanas,
35 % de los días). Sobre la muestra, la familia pasa de **−$1.885 a −$180** (+$1.705, ~+$200 por
semana), a cambio de perder 3 TP (+$695). **No vuelve positiva a la familia**: la deja cerca de
cero. Es un techo: el veto no tiene trade de reemplazo, así que aquí el techo sí es el efecto
completo, salvo por los días que cambian de lado según la lectura del MVS.

**Qué podría moverse sin querer:**
1. **El confundido es el régimen de gamma.** El 19-nov la tarde en NEGATIVO perdía −$72,7 por
   trade (n=11) contra −$0,7 en POSITIVO (n=7). Los días lejos del MVS pueden ser los de gamma
   negativo, y entonces el veto estaría midiendo el régimen con otra regla. MEDIODIA **no sella
   `entryGamma`** (bug de completitud ya escalado): partirlo exige el archivo `gamma`.
2. **El hueco de Sigma** reduce las lecturas del MVS (25-nov: 15 en vez de ~50) y empuja el
   promedio hacia valores raros. El veto atrapa esos días, pero el problema de fondo (el promedio
   de una distribución bimodal) no se arregla con él. **No es parte de esta propuesta** cambiar a
   mediana o moda: con n=10 lecturas por día no hay número para eso.
3. **Menos muestra** para la familia: 1,5 trades menos por semana alarga cualquier medición
   futura de MEDIODIA.

⚠️ **Lo que el Auditor va a decir, y está bien que lo diga:** el lado vetado tiene n=12 < 30.
Con `comparar()` sobre win rate (3/12 contra 14/22) lo esperable es **MUESTRA INSUFICIENTE**. Se
declara igual porque (a) el corte no salió de los datos, sale de la geometría de la mariposa;
(b) la familia entera ya pasó los 30 trades (n=34) y pierde −$55 por trade; (c) la dirección se
sostiene en las dos mitades y quitando cualquier día.

**Instrumento: el dato existe, el juez no.** Cada ejecución trae `mediodia.spot`,
`mediodia.centro`, `mediodia.regla.ala` y `resultadoOficial`. Falta `juzgar_MED_1` en
`veredicto_sombra.py` que parta las comparables por `|spot − centro| ≥ ala` y compare **P&L por
trade** con intervalo (bootstrap), no solo aciertos. **Escribirlo es parte de la propuesta**:
mientras no exista, el Auditor devuelve `SIN INSTRUMENTO`. Como contraste, la sombra
`/api/spx/ib-atm-sombra` (entrada de 12:30, ala 15, centrada en el ATM) puede decir qué habría
hecho una mariposa neutral esos mismos días.

**Única propuesta sobre MEDIODIA**; no hay otra ALTO abierta en la familia.

---

## Anotaciones diarias — sin propuesta todavía (lun–jue se anota)

### 2026-12-04 · exigir el cruce de EMAs de 2 min en el gatillo — APLICADO desde el 7-dic por decisión de Guillermo

Guillermo, tras ver el estudio de abajo: *"hay que exigir que las EMAs se crucen"*. Aplicado el viernes 4-dic (norma 2) desde el
día 2026-12-07 (`CRUCE2M_DESDE` en `public/senal_alejandro.js`; no retroactivo, para no borrar la venta 15m de las 12:06 abierta en
A y B). Mismo estudio con la regla nueva aplicada desde el 20-nov: 15m n=18, 9 ganan, −$91 (antes 21 señales, +$667); 5m n=73,
41 ganan, −$1.547 (antes 76, +$273). **A vigilar**: revisar el viernes 11-dic con los días nuevos; volver atrás = mover la fecha.

#### Estudio previo: ¿exigir el cruce? — los datos decían que no

Pregunta de Guillermo (venta 15m de las 12:06 con la EMA10 de 2m todavía sobre la EMA20): *"en 2 minutos no veo cruce de emas"*.
La regla no pide cruce de medias: pide que la vela de 2 min cierre fuera de las dos EMAs tras el retroceso a la EMA20.
`scripts/estudio_cruce_2m.js` recalcula las señales de día (SPX, regla actual, sin maduras) del 20-nov al 4-dic y simula cada una
aislada con la regla de A/B (6 contratos, stop 20 con trailing, mitad +8/+5, resto +12/+10, neto de comisión):

| | n | ganan | total | por señal |
|---|---|---|---|---|
| 15m con EMAs de 2m ya cruzadas | 11 | 4 (36 %) | −$925 | −$84 |
| 15m **sin** cruce | 10 | 8 (80 %) | +$1.592 | +$159 |
| 5m con EMAs cruzadas | 66 | 38 (58 %) | −$492 | −$7 |
| 5m **sin** cruce | 10 | 6 (60 %) | +$765 | +$77 |

Exigir el cruce habría quitado justo las mejores entradas: las sin cruce son las que entran temprano, apenas termina el retroceso.
Muestra chica (10 por grupo, 10 días, precio del SPX, señales aisladas). No se cambia nada. Si alguna vez se quiere filtrar, la
pista va al revés (EMAs muy separadas a favor = entrada tardía), y habría que medirlo con más días.

### 2026-12-04 · filtro de noche de A y B (ATR y horario) — EN ESPERA, decisión de Guillermo

Pregunta de Guillermo: *"las entradas que están filtradas por el ATR, ¿cómo les ha ido?"*. Simulación aislada de cada señal de
noche del MES (7 noches, 25-nov → 4-dic 7 am; regla de A/B: 6 MES, stop 20 móvil, mitad +8/+5 y resto +12/+10, plano antes de
las aperturas, comisión incluida). Script: `node scripts/estudio_filtro_noche.js <fechas>`.

| Señales | n | ganan | total | por trade |
|---|---|---|---|---|
| 15m tomadas (A) | 12 | 10 | +$2.612 | +$218 |
| 15m frenadas por ATR | 37 | 19 | −$1.372 | −$37 |
| 5m tomadas (B) | 24 | 20 | +$3.604 | +$150 |
| 5m frenadas solo por ATR | 42 | 31 | +$1.287 | +$31 |
| 5m frenadas solo por la hora (20–02 / 08–09:30) | 22 | 17 | +$2.790 | +$127 |
| 5m frenadas por ATR y hora | 52 | 34 | −$1.311 | −$25 |

- El ATR acierta en 15m y casi no deja nada en 5m. Lo que cuesta es la **exclusión 20–02 de B** con ATR 5m ≥ 6, pero la noche
  del 25-nov sola aporta 10 de 22 y +$2.068; sin ella, 12 trades y +$722 (+$60).
- Aislado: ignora "una posición a la vez" y cuenta el mismo movimiento varias veces.
- Propuesta en espera: quitarle a B la exclusión 20:00–02:00 (mantener ATR ≥ 6 y 08:00–09:30). Guillermo: **"esperemos"**:
  repetir el estudio el viernes 11-dic con una semana más de noches.

### 2026-12-24 (bis) · revisión SEMANAL del jueves, 18 a 24-dic — SIN PROPUESTA

⚠️ **El embudo del motor tampoco sirve esta semana**: el log de 5.000 filas arranca el 23-dic 12:40 ET (el motor dice
13:40 por el UTC−4 fijo) y `embudoPrevio` viene en cero. Los conteos de abajo salen del archivo permanente
(`/api/archivo/estrategia/<fecha>`), días completos: 25.100 filas contra 29.447 de la previa (11 a 17-dic). Para TENDENCIA
y NEUTRAL solo valen tres sesiones (18, 21 y 22): el 23 hubo corte de TastyTrade y el 24 un trade vencido las bloqueó todo
el día.

**Propuestas por familia: ninguna.** Resultados comparables (`resultadoOficial`, bruto), solo como evidencia:

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | `ebdab732` va en n=38, 19 ganan, −$95 (−$2,5 por trade), pero el conteo de impulsos se arregló la noche del 21-dic: con la regla completa hay **n=1**. La huella no cambia con un arreglo de código, así que hay que cortar por fecha (22-dic) o se mezclan dos robots |
| REVERSION | **Ninguna** | Apertura: n=13, 5 ganan, −$200; con gatillo de 1 min y ancho 15, **n=1**. REV-9 pierde fuerza (abajo) |
| NEUTRAL | **Ninguna** | IC 1DTE apagado desde el 22-dic. IC 0DTE: 0 trades; 128 de 170 evaluaciones frenadas por `POSITION_OPEN`, 42 por el gate |
| MEDIODIA | **Ninguna** | v2 con n=1, y ese trade entró por la posible corrección del filtro repetido (22-dic) |
| BOT_B | **Ninguna** | n=4 desde el 22-dic |

**Lo que se miró y no alcanzó:**

- **REV-9 (banda de delta ±0,02), medida solo donde opera.** `NO_STRIKES` de REVERSION subió a 53 de 135 intentos (39 %;
  previa 36 de 176, 20 %), pero **51 de los 53 son de media mañana, que está en sombra**. En la apertura, del 10-nov al
  24-dic, dejó sin abrir **1 de 21 días aptos** (el 24-dic, dos gatillos). Ese día, según la reconstrucción con los precios
  del log, el SPX pasó el stop antes de tocar la EMA10 de 2m. Ensanchar la banda hoy movería ~1 entrada cada 21 días aptos.
- **Filtro de gamma en sombra.** TENDENCIA v2 desde el 11-nov, según `entryGamma`: contra el régimen n=9, −$805; a favor
  n=53, +$1.730. De los 9, 5 son del bug del POC del 3-dic: quedan **n=4, −$695**. Y es la misma muestra que originó la
  idea. Con el sello de la sombra (desde el 22-dic) hay 1 cierre en contra y ganó +$340.
- **DIR-6 (crédito contra débito en alcista) va al revés en el v2**: Bull Put n=29, +$11,0 por trade; Bull Call n=5,
  −$205,0. n=5 no refuta, pero no la respalda.
- **DIR-5**: 35 bloqueos el 22-dic (16 antes de la caída, 19 cerca del mínimo). Sin valorar en dinero: falta su sombra.
- **TENDENCIA antes de las 10:00 ET**: v2 n=13, 6 ganan, −$425. Corte mirado después de ver los datos y muestra chica.

**Posibles correcciones (bugs, no esperan ventana):**

1. **Urgente.** `tex-1798038588492` (TENDENCIA 7335/7345, venció el 23-dic) sigue `filled` al cierre de esta revisión. El
   24-dic bloqueó TENDENCIA (41 registros) e IC 0DTE (35). Si no se cierra, el lunes 28 arranca igual. El chequeo de
   posición abierta no mira el vencimiento.
2. MEDIODIA repite el filtro del dominante cada minuto hasta las 12:45: el 22-dic dijo no a las 12:30 y entró a las 12:31.
3. `CLIC_REAL` evalúa con el contexto vacío y anota «NaN:00 ET» (6.092 filas el 23-dic).
4. `calidad_datos.py`: UTC−4 fijo, `embudoPrevio` vacío y lectura del log con tope. Tercera semana sin comparativa del motor.

**Calidad del dato:** spot fresco (motor: n=1.230, mediana 1 s, p90 3 s, máx 12 s, 0 sobre 120 s; los cinco partes diarios,
0 sobre 120 s). Sellos 128 de 550, los mismos de siempre. Sin libro: los mismos 5. `CIERRE_PRE_CLOSE_30MIN` sin fuente ni
edad de cotización 19 de 25 (antes 18 de 21). Sin premercado el 18 y el 23-dic: el freno dejó pasar todo.

**Para la Torre de Control (no es mío):** `paraLaTorre` 0 rechazos y 0 desacuerdos. Corte de TastyTrade del 23-dic
(recuperado), vigilante del clic maestro sin latido desde las 10:25 del 24-dic, lectura temprana de noticias fallando,
Sigma sin lecturas desde el 30-nov.

### 2026-12-17 (bis) · revisión SEMANAL del jueves, 11 a 17-dic — SIN PROPUESTA

⚠️ **El embudo semanal del motor no sirve como semana**: el log de 5.000 filas arranca el 16-dic 14:35 ET (el motor
dice 15:35 por el UTC−4 fijo), así que «la semana» son ~1,3 sesiones y `embudoPrevio` viene vacío. La lectura se armó
con los cinco partes diarios (11, 14, 15, 16 y 17-dic) y con las ejecuciones de producción.

**Propuestas por familia: ninguna.** Ninguna familia tiene un número que aguante una propuesta.

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | La huella `ebdab732` llegó a **n=30 comparables** (13 ganan, −$745; el dinero es del Contador). Pero **30 de 30 entraron con `impulso.aplica: false`**: toda la muestra corrió con la regla del impulso rota (bug abierto desde el 3-dic). La muestra mide una huella que no es la diseñada: primero el bug, después se juzga |
| REVERSION | **Ninguna** | Apertura: 1 trade en la semana (17-dic, gap +1,23 %, salió por invalidación al minuto). Acumulado comparable n=11, 4 ganan. Media mañana sigue en sombra |
| NEUTRAL | **Ninguna** | 1 IC 1DTE abierto el 17-dic (sin cierre). 0DTE: `GATE_FAIL` por gamma interno negativo o sin PIN |
| MEDIODIA | **Ninguna nueva** | 0 trades: `MEDIODIA_SIN_MVS` todos los días (Sigma sin dato desde el 30-nov). MED-1 sigue sin `juzgar_MED_1` |

**Lo que se miró y no alcanzó:**

- **DIR-5 vetando con el Put Wall ya atravesado (aire negativo)**: cuatro días de cinco (11, 14, 15-dic en TENDENCIA y
  clic). Caso del 15-dic: 10 bajistas vetadas con distancia −3,96 a −21,64 pts; a las 10:11 el Put Wall interno saltó a
  6900 y la misma idea entró y cerró en TP. **n=1.** Desde el v2 (11-nov) no hay ninguna ejecución bajista con aire < 0
  (el veto las frena todas), así que el histórico sigue en n=3 (−$91,8/trade). Sin una sombra que valore las vetadas, no
  hay número.
- **Entrada alcista con el precio ya sobre el Call Wall** (17-dic 13:13, SPX 7.179,84 contra Call Wall interno 7.165, SL).
  En `ebdab732`, alcistas con aire < 0: n=4, 2 ganan, −$7,5/trade. Nada que proponer.
- **Stop técnico por fractal**: en `ebdab732` hay 8 `TECHNICAL_STOP` (−$900), pero 5 son el bug del POC del 3-dic. Por
  fractal quedan **n=3** (2-dic, 11-dic a 36,6 pts, 16-dic a 29,7 pts). Sin muestra.
- **Listón tras pérdida**: mordió 3 días (11-dic 44 alcistas a 85/70 %, 14-dic 20, 16-dic 16). Murieron en `SCORE_FAIL`,
  antes de strikes y prima: no hay resultado que valorar (mismo límite que DIR-3).
- **Reversión de apertura con gap muy grande** (17-dic, 1,23 %, seis veces el mínimo): n=1. El backtest no tenía gaps así.
- **Freno del premercado con favorito por 1 punto** (14-dic, 37/36, 12 bajistas frenadas). Sin valoración de las frenadas.

**Calidad del dato:**

- Frescura del spot bien toda la semana: semanal mediana 1 s, p90 1 s, máx 13 s, 0 de 4.774 sobre 120 s. TastyTrade
  4.546 (1 s), Yahoo 228 (3 s). Sigma 0: muros, gamma y flip salieron del cálculo interno en todas las decisiones (14.ª sesión).
- Sellos: 128 de 532 sin sello, los mismos de siempre (0 nuevos). Sin libro después del 16-ago: los mismos 5.
- `CIERRE_PRE_CLOSE_30MIN` sin fuente ni edad de cotización: 18 de 21, sin cambio. Ejecuciones con `entryTime`/`createdAt` en null.
- **POSIBLE BUG, 15 días abierto: impulsos sin velas de 15m.** 100 % de las lecturas todos los días. Ver arriba: invalida
  la muestra de `ebdab732` como juez de la huella.
- **Instrumento**: `calidad_datos.py` con ET fijo en UTC−4 (en invierno da una hora de más), `embudoPrevio` y
  `senalesQueLleganAOrden` vacíos, y la vista previa del clic (cada ~2,6 s) desalojó la mañana del log el 14 y el 16-dic.
  Sin arreglar esto la semanal no puede comparar semana contra semana.

**Para la Torre de Control (no es mío):** `paraLaTorre` 0 rechazos y 0 desacuerdos. Sigma / Daemon Muros y Gamma sin
dato desde el 30-nov. La vista previa del clic escribiendo en el log de estrategias cada ~2,6 s (14 a 16-dic). El 11-dic,
36 excepciones del IC por el 401 de Tradier en `/positions`.

### 2026-12-10 (bis) · revisión SEMANAL del jueves, 4 a 10-dic — SIN PROPUESTA

3.922 evaluaciones contra 1.075 en la previa. ⚠️ **La previa está muy recortada** (el log arranca el
2-dic 11:54 ET y la ventana pedía desde el 27-nov: faltan ~21,9 h de sesión), así que los «antes» no
sirven para comparar semana contra semana: la comparación se hizo día a día con los partes diarios.

**Propuestas por familia: ninguna.** Ninguna familia tiene un número que aguante una propuesta.

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | Huella `ebdab732`: **n=23 de 30** comparables (10 ganan, −$340), norma 3. Semana: 5 trades (3 TP, 2 SL; el resultado es del Contador) |
| REVERSION | **Ninguna** | Apertura: 5 días aptos y **0 entradas**: 12 órdenes murieron por el 401 de Tradier y 3 se descartaron por precio vivo. Sigue en n=10 desde el 2-oct. Media mañana sigue en sombra |
| NEUTRAL | **Ninguna** | 0 trades: 174 `ERROR` por el 401 y 8 `GATE_FAIL` por gamma negativo |
| MEDIODIA | **Ninguna nueva** | 0 trades: 79 de 79 `MEDIODIA_SIN_MVS` (Sigma caído desde el 30-nov). MED-1 sigue sin `juzgar_MED_1` |

**Lo que se miró y no alcanzó para proponer:**

- **DIR-5 vetando con el muro ya atravesado (aire negativo).** De 151 vetos de DIR-5 en la semana, **77 tenían aire
  negativo** (4-dic 12, 7-dic 46, 10-dic 19): el precio ya estaba debajo del Put Wall interno y el veto lo trató igual
  como obstáculo. Parecía la mitad bajista del hallazgo alcista (Call Wall ya pasado: 4 de 4 ganaron). **El histórico no lo
  sostiene**: TENDENCIA bajista comparables con `entrySpx < entryPutWall` son **n=3, 1 gana, −$91,8 por trade**
  (23-sep −$194, 30-oct +$136, 10-nov −$217), las tres con `vetoMuroSombra.vetaria`. La alcista equivalente sí da bien
  (n=15, 9 ganan, +$11,2), pero es otra mitad. No hay número para quitarle el veto a la bajista con aire negativo.
  Por aire, bajista: [0,10) n=30 −$50,5 · [10,25) n=44 −$19,4 · 25+ n=26 +$26,8. El veto apunta donde está la pérdida.
  Ojo: el 10-dic cayó 150 pts y DIR-5 vetó 49 bajistas; el resultado que habrían tenido **no está medido** (no hay sombra
  que valore las señales vetadas). Es la misma limitación de siempre del v2: lo único que separa a DIR-5 es `vetoMuroSombra`.
- **Freno del premercado con favorito por un punto (35/34, 4-dic, 103 bloqueos)** y con favorito claro (40/31, 9-dic, 21
  bloqueos, el día le dio la razón). Sin la valoración de las señales bloqueadas no hay número. Dos días, dos lecturas.
- **Reversión de apertura en día de tendencia (10-dic, gap −0,71 %).** Primer día apto con orden real en semanas y las 4
  murieron por el 401. Desde mañana la familia ejecuta en el demo de TastyTrade (`EJECUTOR_CAMBIADO` 10-dic 17:46 ET):
  la muestra vuelve a crecer.

**Calidad del dato:**

- Frescura del spot bien: mediana 3 s, p90 10 s, máx 27 s, 0 de 1.847 sobre 120 s. Fuentes: Yahoo 1.845, TastyTrade 2,
  **Sigma 0** (caído desde el 30-nov 9:59 ET, nueve sesiones): gamma, muros y flip de todas las decisiones de la semana
  salieron del cálculo interno, y los muros internos se movieron con el precio (Put Wall 7200 → 7100 → 7050 el 10-dic).
- Sellos: 128 de 524 sin sello, los mismos de siempre (0 nuevos). Sin libro después del 16-ago: los mismos 5.
- `CIERRE_PRE_CLOSE_30MIN` sin fuente ni edad de cotización: 18 de 21, sin cambio.
- **POSIBLE BUG, sigue abierto (escalado el 3-dic): impulsos sin velas de 15m.** Seis sesiones seguidas con 100 % de las
  lecturas en «sin velas de 15m de la sesión en curso». El listón de 90 para alcistas en impulso 3+ no se aplica.
- Instrumento: `senalesQueLleganAOrden` vacío en la semana actual y `embudoPrevio` recortado. Hay que arreglar
  `calidad_datos.py` o el tope de 5.000 filas del log antes de la próxima semanal (el archivo permanente ya tiene todo).

**Para la Torre de Control (no es mío):** 12 órdenes de Reversión rechazadas por Tradier 401 en `/orders`; 174
excepciones del IC por el mismo 401 en `/positions` (16 con el texto nuevo «Access Token no…»); Daemon Muros y Gamma sin
dato de Sigma desde el 30-nov.

### 2026-12-03 (bis) · revisión SEMANAL del jueves, 27-nov a 3-dic — SIN PROPUESTA

2.751 evaluaciones contra 2.233 en la previa. ⚠️ **La previa está recortada** (el log arranca el
20-nov 14:26 ET, faltan ~4,9 h de sesión): los «antes» van algo bajos. Semana de 5 sesiones (el
27-nov fue medio día).

**Propuestas por familia: ninguna.**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | Huella nueva `ebdab732` desde el 30-nov (pesos 55/15/15/15, MACD 0): **n=18 de ~30** (norma 3). Y hay dos bugs abiertos que tocan la misma familia (abajo): se arreglan primero |
| REVERSION | **Ninguna** | Apertura: **0 trades llenos** en la semana (27 y 30-nov órdenes atascadas; 1 al 3-dic Tradier 401). Sigue en n=10 desde el 2-oct |
| NEUTRAL | **Ninguna** | 1 trade (IC 1DTE 30-nov, $0). Desde el 1-dic el IC corre sobre Tradier y la cuenta da 401: 104 `ERROR` |
| MEDIODIA | **Ninguna nueva** | 0 trades: 63 de 63 `MEDIODIA_SIN_MVS` (Sigma caído desde el 30-nov 9:59 ET). MED-1 sigue declarada y **sigue sin `juzgar_MED_1`**: mañana el Auditor va a devolver `SIN INSTRUMENTO` otra vez |

**Hallazgo nuevo — POSIBLE BUG, se escala hoy: el conteo de impulsos no corre desde el 23-oct.**
Las **150 ejecuciones de TENDENCIA** desde el 23-oct 10:26 ET traen `impulso.aplica: false`,
«sin velas de 15m de la sesión en curso». La última que aplicó: 2026-10-23T14:26Z. Causa:
`sigma_velas_15m.json` (y también el de 2m y el de 5m) tiene `updatedAt` **2026-10-23T17:00Z**
(`GET /api/spx/sigma-velas?m=15`): desde ese día el daemon dejó de mandar velas en el POST de
niveles, aunque los niveles sí siguieron llegando hasta el 30-nov. `velas15mSesionOHLC()` lee
**solo** ese archivo, sin respaldo de Yahoo, así que devuelve `null` y la regla falla abierta.
Qué dejó de aplicarse: el listón de 90 para alcista en impulso 3+ (rige con o sin v2) y, del 23-oct
al 10-nov, la escalera de TP. Coincide con lo que el parte diario de hoy atribuyó a Sigma caído: no
es eso, lleva 6 semanas. Lo que lea las velas de Sigma con respaldo (Reversión de apertura) cayó a
Yahoo sin decirlo.

**Bug del 3-dic (ya escalado en el diario):** 5 BEAR_CALL 7415/7425 con el POC congelado (7358) del
lado ya roto; cierre por `TECHNICAL_STOP` a los 19–28 s. Sin commit al cierre del jueves.

**TENDENCIA — notas para DIR-6 y para las reentradas (no se propone nada):**
- Semana: n=20, 9 ganan. Bull Put n=14, 8 ganan, +$400; Bear Put n=1 −$340; el bucle del POC n=5
  −$110. **DIR-6 se debilita:** el Bull Put del v2 acumulado (11-nov a 2-dic, dos huellas) queda en
  n=22, −$350 (−$15,9 por trade); la semana pasada eran n=8 −$93,8. Bear Put n=15, +$1.135.
- **Reentradas tras pérdida** (v2, las dos huellas, sin el bucle del POC): primero del día n=16
  −$15,0 por trade · tras una ganancia n=9 +$108,9 · **tras una pérdida n=12 +$3,8**. La sospecha
  de «reentradas en días de rango» no se sostiene con este número: se saca de la cola.

**Calidad del dato:** spot n=1.286, mediana 4 s, p90 21 s, máx 160 s; 5 sobre 120 s (0,4 %, antes
3,5 %). Mejoró porque **Sigma se cayó**: Yahoo 1.068 (4 s) y Sigma 218 (22 s), todas de antes del
30-nov 9:59 ET. Desde entonces muros y gamma salen del cálculo interno (sesgo negativo medido) en
todos los trades. Sellos 128 de 519, los de siempre. Libro: los 5 de siempre.
`CIERRE_PRE_CLOSE_30MIN` sin cotización 18 de 21 (MEDIODIA). **Rojo** por el POC del 3-dic.

**Embudo:** TENDENCIA `NO_PULLBACK_2M` 787 (1.057), 248 sin fase de 15m · `POSITION_OPEN` 163 (46)
· `NO_STRIKES` delta 0,3: 43 (0) · `V2_BLOQUEA` 17 (33), todo freno del premercado, DIR-5 ya no
aparece · `GATE_CREDITO_RIESGO` 16, entre 17,4 % y 17,9 %. REVERSION `SIN_ALEJAMIENTO` 675 (328),
alejamientos de 0,03–0,06 % · `SCORE_FAIL` 174, 158 en 0 %. IRONBALLS «no se pudieron leer las
patas» 9 (2) y cierres de Pipe sin posición 13 (2).

### 2026-11-26 (bis) · revisión SEMANAL del jueves, 20 a 26-nov — 1 PROPUESTA (MED-1)

2.817 evaluaciones contra 2.183 en la previa. ⚠️ **La previa está recortada** (el log arranca el
17-nov 12:11 ET, faltan ~15,7 h de sesión): comparo por proporción. El 26-nov fue Thanksgiving
(0 evaluaciones): la semana tiene 4 sesiones (20, 23, 24, 25-nov).

**Resultado de la semana (comparables, `resultadoOficial`, bruto):** TENDENCIA n=6, 3 ganan, +$80
(bajista n=4 +$480; alcista n=2 −$400, el 23-nov a favor del gap de +4,6 %). MEDIODIA n=4, 2
ganan, −$440 (incluye el −$645 del TP con valor bajo el intrínseco del 25-nov). REVERSION apertura
n=3, 2 ganan, +$250. NEUTRAL n=1 (IC 1DTE, −$45).

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | El v2 lleva **22 de ~30** trades (norma 3). Cualquier ALTO ahora se mezcla con él |
| REVERSION | **Ninguna** | Apertura n=10 desde el 2-oct (4 ganan, −$30). El tope de gap tiene n=1 (23-nov) |
| NEUTRAL | **Ninguna** | 1 trade en la semana; 59 de 76 `GATE_FAIL` por gamma negativo, como dice la regla |
| MEDIODIA | **MED-1** (propuesta 15) | n=34; spot a ≥ un ala del centro: n=12, −$142 por trade, contra −$8 |

**TENDENCIA — el v2 partido por instrumento** (11 a 25-nov, n=22, +$725, todas `b83c9784`): Bull
Put (crédito, toda la mitad alcista) **n=8, 3 ganan, −$750 (−$93,8 por trade)**, las últimas 5
seguidas en pérdida (−$1.080); Bear Put (débito) **n=14, 10 ganan, +$1.475 (+$105,4)**. Es la
misma geometría de DIR-6 (propuesta 12): TP 75 % / SL 75 % no la arregló para el crédito. **No se
propone**: v2 en 22 de 30 y el confundido de régimen de DIR-6 sigue sin instrumento. Se anota en
DIR-6.

**Calidad del dato:** spot n=1.199, mediana 12 s, p90 63 s, máx 180 s; 42 sobre 120 s (3,5 %,
antes 3,7 %), ninguno pasó el tope de 180 s. Sigma (primaria) 24 s de mediana contra Yahoo 4 s:
la primaria es más vieja que el respaldo, por la cadencia de 2 min del daemon. Sigma tuvo huecos
de 71 min (20-nov), 22 min (24-nov) y quedó caído desde las 12:28 del 25-nov. Sellos 128 de 498
(el atraso de siempre; lo nuevo viene sellado). Libro: los 5 de siempre. `CIERRE_PRE_CLOSE_30MIN`
sin cotización 18 de 20 (es MEDIODIA, todos los días). **Rojo** por el TP de MEDIODIA del 25-nov
(decidido con 10,10 bajo un intrínseco de 15), sin commit que lo corrija al 26-nov.

**Embudo por proporción (previa recortada):** TENDENCIA `NO_PULLBACK_2M` 41,5 % (39,7 %), 433 sin
fase de 15m; `SCORE_FAIL` 1,1 % (4,5 %), 26 de 30 por el listón tras pérdida; `V2_BLOQUEA` 61 (29),
casi todo DIR-5 junto al Put Wall (34 el 20-nov, 22 el 24-nov); `META_DIA_ALCANZADA` 20 (68);
`POSITION_OPEN` 76 (28). REVERSION `SIN_ALEJAMIENTO` 14,8 % (9,4 %); `SCORE_FAIL` 213, 203 en 0 %.
NEUTRAL `POSITION_CHECK_MISMATCH` 67 (11), para la Torre.

### 2026-11-19 (bis) · revisión SEMANAL del jueves, 13 a 19-nov — SIN PROPUESTA

3.425 evaluaciones contra 1.572 en la previa. ⚠️ **La previa está recortada** (el log arranca el
10-nov 11:36 ET, faltan ~15,1 h de sesión): comparo por proporción, no por conteo.

**Resultado de la semana (comparables, `resultadoOficial`):** TENDENCIA n=11, 8 ganan, +$725.
Bajista (Bear Put, todas con GEX NEGATIVO y `vetoMuroSombra.vetaria` false) n=9, 7 ganan, +$1.245;
alcista (19-nov, Bull Put en el gap que se deshizo) n=2, −$520. Acumulado del v2 (11 a 19-nov):
**n=16, +$645** (bajista n=10 +$995; alcista n=6 −$350). MEDIODIA n=5, 1 gana, −$905. REVERSION
apertura n=3, $0 (−290, +90, +200). NEUTRAL 0 (92 de 93 `GATE_FAIL` por gamma negativo).

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | El v2 lleva 16 trades de los ~30 de la norma 3. Cualquier ALTO ahora se mezcla con él |
| REVERSION | **Ninguna** | Apertura n=3 en la semana; media mañana en sombra. Sin muestra |
| NEUTRAL | **Ninguna** | Cero trades: el gate de GEX positivo mató el IC 0DTE toda la semana, como dice la regla |
| MEDIODIA | **Ninguna** | La variable candidata (régimen de gamma) no llega a 30 por lado (ver abajo) |

**MEDIODIA — régimen de gamma a las 12:25-12:36 ET** (archivo `gamma`, existe desde el 16-oct;
19-nov sin lectura a esa hora por el hueco de Sigma, toda la tarde NEGATIVO):

| | n | ganan | P&L | por trade |
|---|---|---|---|---|
| Gamma NEGATIVO | 11 | 4 | −$800 | −$72,7 |
| Gamma POSITIVO | 7 | 4 | −$5 | −$0,7 |
| (10-nov sin lectura) | 1 | 1 | +$235 | |

La brecha existe, pero 11 contra 7 no se distingue del azar y NEGATIVO tiene 4 TP fuera de lo
esperable (29-oct, 3-nov, 6-nov y 17-nov). Familia entera, 29-sep a 19-nov: n=30, −$1.445
(−$48 por trade). La distancia centro-spot sigue sin separar: el 16-nov perdió −$295 con 2,8 pts.
Se sigue anotando; el dato se junta solo con `entryGamma`… que MEDIODIA **todavía no sella**
(bug de completitud ya anotado). Si se sellara, esta tabla no dependería del archivo.

**TENDENCIA — el listón tras pérdida, partido por dirección** (premisa de DIR-3, comparables
17-ago a 19-nov, n=203; trade anterior cerrado el mismo día):

| Trade anterior del día | n | WR | por trade |
|---|---|---|---|
| ninguno (primer trade) | 64 | 53,1% | −$31,8 |
| ganó | 97 | 64,9% | −$0,4 |
| perdió, **misma** dirección | 36 | 50,0% | −$39,9 |
| perdió, dirección **contraria** | 6 | 66,7% | +$42,5 |

La premisa «después de una pérdida se rinde peor» se sostiene contra «después de una ganancia»,
no contra el primer trade del día. Que el listón mire la dirección (lo del 19-nov: 30 bajistas
frenadas por la pérdida alcista de la mañana) tiene **n=6** del lado que rescataría: no alcanza.
Y estas filas ya pasaron por el listón, así que no ven a las que el listón frenó.

**Calidad del dato:** spot n=1.573, mediana 20 s, p90 62 s, máx 351 s; 58 sobre 120 s (3,7%,
antes 1,7%). Los que pasaron de 180 s los frenó `SPOT_NO_FIABLE` (47 en REVERSION el 18-nov, con
Tradier a ~900 s). Lo que el motor no ve: el spot de Sigma **congelado con sello fresco** (19-nov,
7383,36 en 10 capturas y 7328,18 en 8; con esa cifra se calculó un veto de DIR-5 a las 11:51) y
`spotEdadSeg` registrando ~115 s menos de lo real. Sellos 128 de 484, libro los 5 de siempre,
`CIERRE_PRE_CLOSE_30MIN` sin cotización 15 de 17.

**Embudo por proporción:** TENDENCIA `NO_PULLBACK_2M` 33,1% (31,6%); `SCORE_FAIL` 2,9% (1,0%), 39
por el listón tras pérdida; `V2_BLOQUEA` 60 (27); `META_DIA_ALCANZADA` 71, nueva (17-nov, $386 de
$200); `NO_STRIKES` 0 (18). REVERSION `SIN_ALEJAMIENTO` 14,6% (22,5%); `NO_STRIKES` 8 (34). NEUTRAL
`GATE_FAIL` 2,7% (2,7%).

### 2026-11-12 (bis) · revisión SEMANAL del jueves, 6 a 12-nov — SIN PROPUESTA

2.956 evaluaciones contra 2.033 en la ventana previa. ⚠️ **La previa está recortada**: el log
arranca el 2-nov a las 14:10 ET (tope de 5.000 filas), faltan ~11,2 h de sesión. Comparo por
proporción.

**Lo que cambió en la señal esta semana:** el **Direccional v2** (freno del premercado + DIR-5 +
TP75/SL75) está encendido desde el **11-nov** (los trades de ese día ya llevan `tpPct` 75 y
`slMult` 1,75), con el ejecutor en la demo de TastyTrade desde el 10-nov. **DIR-5 ya no es una
propuesta: entró dentro del v2.** Las demás familias no tuvieron cambios de señal (los commits
de la semana son IRONBALLS, Flujo Sigma, archivo y screeners).

**Resultado de la semana (comparables, `resultadoOficial`):** TENDENCIA 17, 8 ganan, −$815
(antes del v2, 6/9/10-nov: n=12, −$735; con v2, 11 y 12-nov: n=5, −$80). MEDIODIA 5, 4 TP,
+$475. NEUTRAL 3, +$20. REVERSION 1 comparable (TIME_STOP, $0) y 4 aperturas sin llenar.

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **Ninguna** | El v2 se encendió el 11-nov: es un cambio ALTO de la familia con 5 trades. Proponer otra ALTO ahora haría imposible saber cuál funcionó (congelar hasta ~30) |
| REVERSION | **Ninguna** | 1 trade comparable en la semana. La apertura tuvo 3 días aptos (10, 11 y 12-nov) y 4 de 5 órdenes no llenaron: eso es ejecución, no señal |
| NEUTRAL | **Ninguna** | n=3, +$20. El IC 0DTE murió en GATE_FAIL por gamma negativo (41) y «sin PIN» |
| MEDIODIA | **Ninguna** | La variable candidata (centro contra spot) **falló fuera de muestra** (ver abajo) |

**MEDIODIA — la hipótesis del centro no aguantó la semana.** Definición: `distanciaAlCentro` =
spot − centro al entrar; «centro arriba» = negativa. Sin `MANUAL_FORZADO` ni canceladas,
29-sep a 12-nov:

| | n | TP | P&L | por trade |
|---|---|---|---|---|
| Centro arriba del spot | 13 | 5 | −$1.055 | −$81,2 |
| Centro debajo o igual | 8 | 6 | +$715 | +$89,4 |

Fuera de muestra (después del 29-oct, cuando se anotó): **centro arriba n=4, 3 TP, +$215**
(9, 10 y 11-nov ganaron con el centro 1, 7 y 22 pts arriba; el 12-nov perdió −$450 con 4,4 pts
arriba, por la caída de la tarde con el gamma pasado a NEGATIVO a las 14:31). Centro debajo n=3,
+$435. La brecha en P&L sigue, pero el acierto fuera de muestra se dio vuelta: con n=4 no la
refuta, tampoco la sostiene. Se sigue anotando; no se propone.

**TENDENCIA — anotado, no propuesto (la familia está congelada por el v2):**
- **Entradas contra el giro de la sesión: n=4 en 3 días** (10-nov 12:37 y 13:45 Bear Put, SL
  −$230 y −$210; 11-nov 13:37 Bull Put con el spot a 6,5 pts del Call Wall, SL −$160; 12-nov 09:46
  Bear Call con el spot ya 36 pts arriba del mínimo del gap, SL −$250). Las cuatro: −$850, más que
  la pérdida de la semana entera. Es el filtro de 15m que ya está diagnosticado (DIR-1, opción b:
  que la sesión acompañe). No se mueve con el v2 recién encendido.
- **DIR-5 en su última semana como sombra** (6 a 10-nov, BEARISH): vetada n=1 (10-nov 13:45,
  −$210); pasan n=4, −$340 (−$85 por trade). Acumulado aproximado 17-ago a 10-nov: vetadas n=29,
  ≈ −$80 por trade; pasan n=50, ≈ −$14. Ya opera dentro del v2.
- **El freno del premercado actuó por primera vez el 12-nov: 27 bloqueos** (Bull Put con cortas
  7610-7625 entre 11:50 y 12:52; el SPX cerró en ~7592). ⚠️ **No hay instrumento que lo valore**:
  las señales bloqueadas quedan en `spx_signals.json` con `tradierOrder.skipped`, pero nadie les
  pone precio después. `sombra-libro` es de las puertas de REVERSION. Sin eso el Auditor no va a
  poder decir si el freno acierta: va a ver solo los trades que dejó pasar.
- `NO_STRIKES` delta 0,30: 27 (9 el 9-nov, 5 el 11-nov, 13 el 12-nov) contra 2. No es nuevo (28
  el 22-oct); el snapshot sigue sin guardar por qué falló.

**Calidad del dato**
- **Spot:** n=1.329, mediana 17 s, p90 35 s, máx 174 s; 22 sobre 120 s (1,7%), ninguno sobre el
  tope de 180 s. Sigma 1.177 (19 s), Yahoo 126 (3,5 s), TastyTrade 26 (1 s). Sigma estuvo vivo al
  mediodía toda la semana: `MEDIODIA_SIN_MVS` 0 (antes 16).
- **Sellos:** 128 de 464 sin sello, el backlog de siempre; lo nuevo viene sellado. **Libro:** los
  5 ids de siempre.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` sin fuente/edad de la cotización en 10 de 11 (el
  cierre por hora de MEDIODIA; sigue sin estar en `exentosSinCotizacion`). `entryGamma` solo se
  sella en TENDENCIA.
- **Velas de Sigma congeladas desde el 23-oct** (14 días de mercado): el listón y la escalera de
  impulso siguen sin actuar. Ya no importa para la salida de TENDENCIA (el v2 reemplazó la
  escalera), sí para el listón de score 90 del impulso 3+.
- ⚠️ **El motor cuenta mal `senalesQueLleganAOrden`**: dice 64 de 73 TENDENCIA llegaron a orden,
  y fueron **18** (17 llenas + 1 cancelada). Resta solo `GATE_CREDITO_RIESGO` y no descuenta
  `V2_BLOQUEA` (27), las sugerencias con posición abierta ni los `NO_STRIKES`. Es del motor, no
  del robot.

**Lo que cambió en el embudo (por proporción):**
- TENDENCIA `NO_PULLBACK_2M` 37,2% (antes 41,9%), 353 por «marco 15m sin Fase 2 ni 4».
  `V2_BLOQUEA` 27 (antes 0), todas del 12-nov. `SCORE_FAIL` 23, 16 por el listón tras pérdida.
- REVERSION `SCORE_FAIL` 7,1% (antes 5,0%), 189 con score 0%. `NO_STRIKES` delta 0,50: 45 (antes
  5), crónico (REV-9). `APERTURA_DIA_APTO` 6 filas en 3 días.
- NEUTRAL `GATE_FAIL` 3,2% (antes 3,3%), 41 por gamma negativo.
- `POSITION_CHECK_MISMATCH` 67 (antes 58 en la ventana recortada): para la Torre.

### 2026-11-05 (bis) · revisión SEMANAL del jueves, 30-oct a 5-nov — 1 PROPUESTA (DIR-5 vuelve delante de DIR-7)

3.071 evaluaciones contra 1.927 en la ventana previa. ⚠️ **La previa está recortada**: el log
arranca el 26-oct a las 10:48 ET (tope de 5.000 filas), faltan ~7,8 h de sesión. Comparo por
proporción. Ningún commit de la semana tocó la señal de TENDENCIA, REVERSION, NEUTRAL ni
MEDIODIA (los de la semana son CLIC REAL, IRONBALLS, muros propios y premercado): es la primera
semana limpia fuera de muestra para DIR-5 y DIR-7.

**Resultado de la semana (comparables, `resultadoOficial`):** TENDENCIA 26, 13 ganan, −$1.205
(30-oct +$460 con 4 de 4 · 2-nov −$215 · 3-nov −$365 · 4-nov −$555 en 9 Bull Put · 5-nov −$530
en 7 Bear Put). MEDIODIA 2, +$175. NEUTRAL 1 (IC 1DTE del 4-nov, −$610). REVERSION 0.

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **DIR-5** (propuesta 11) vuelve a ser la de la familia, **delante de DIR-7** | Fuera de muestra: DIR-5 vetadas n=8, −$78,8/trade, contra pasan n=5, +$88,0. DIR-7 al revés: aire 0-10 n=5, −$12,0, contra el resto n=21, −$54,5. Acumulado DIR-5: n=28, −$75,2 contra n=46, −$8,2. No es una ALTO nueva: es reordenar dos ya declaradas |
| REVERSION | Ninguna | 0 trades: la apertura sigue apagada (pánico desde el 16-oct) y la media mañana en sombra. No hay número |
| NEUTRAL | Ninguna | IC 1DTE n=18, −$920 en total (ver abajo). n < 30, y el modo captura es una decisión del usuario para juntar muestra; además no hay instrumento que diga qué habría hecho un stop |
| MEDIODIA | Ninguna | n=16 sin manuales, y la variable candidata sacó 1 de 2 fuera de muestra (ver abajo) |

**NEUTRAL — anotado, no propuesto.** IC 1DTE comparables, 27-ago a 5-nov: n=18, 56%, −$920
(−$51,1 por trade). **TP 10, +$180 (+$18 por trade); hora tope 6 de 6 pierden, −$1.140
(−$190).** Con esa geometría hace falta que el 91% llegue al TP para empatar; llega el 62% (10
de 16 sin manuales). Pero dos pérdidas hacen el 81% del total (21-oct −$320, 4-nov −$610) y
sin el 4-nov la familia da −$310. Si en ~12 trades más (30) el hora tope sigue en ~−$190, la
pregunta va a ser la geometría (TP 30% de ~$70 contra el ancho de 5), no la entrada.
⚠️ **Dato para el Contador, no lo dictamino:** el del 4-nov es 1 contrato de 5 pts de ancho
con $0,80 de crédito (riesgo máximo teórico $420) y el libro propio dice **−$610** (el broker
−$380). Pasa el máximo teórico por $190: o el cierre a la hora tope cruzó spreads muy anchos,
o el libro valora mal ese cierre.

**MEDIODIA — anotado, no propuesto.** Por el lado del centro contra el spot al entrar (16 sin
manuales): **centro por encima del spot n=9, 2 TP, −$1.270 (−$141)**; centro debajo o igual
n=7, 5 TP, +$455 (+$65). Fuera de muestra desde que se anotó (29-oct): 3-nov centro 6 pts
debajo → TP (cumple); 5-nov centro 21,7 pts debajo → 15:30, −$30 (no cumple: el MVS saltó de
7475/7500 a 7360 dentro de la ventana y la tendencia atravesó el ala). Se sigue anotando.

**TENDENCIA — lo demás, anotado.** Premisa del listón tras pérdida (DIR-3), 17-ago a 5-nov:
trades después de una pérdida real del mismo día n=65, −$23,8 por trade; sin pérdida previa
n=110, −$14,7. La diferencia es chica y no sostiene ni tumba la regla. Por orden en el día: el
3º trade n=31, −$48,9; el 4º n=20, +$39,2. Ruido, sin patrón monótono.

**Calidad del dato**
- **Sigma degradado 3 de 5 días.** 30-oct sin lecturas desde las 13:34; 2-nov desde las
  10:09; **4-nov: 0 capturas en todo el día** (`/api/spx/sigma-levels?history=true` devuelve
  `count: 0`); 5-nov hueco 10:01-10:24. El 4-nov —el peor día de TENDENCIA, 9 Bull Put de
  crédito— se decidió entero con GEX y muros del **cálculo interno** (crédito porque el interno
  dio positivo), y MEDIODIA no abrió (16 `MEDIODIA_SIN_MVS`). Es el respaldo funcionando como
  está diseñado, no un dato inválido; pero el aire al muro de DIR-7 de ese día se midió contra
  el muro interno.
- **Velas de Sigma (2m/5m/15m) congeladas desde el 23-oct**, 9º día de mercado: la escalera
  de TP y el listón de impulso no actuaron en toda la semana (IMPULSO «sin velas de 15m» en
  todos los casos). Escalado como posible corrección desde el 26-oct; sin arreglo.
- **Spot:** n=1.373, mediana 9 s, p90 31 s, máx 180 s, 14 sobre 120 s (1,0%). Sigma 780
  (mediana 18 s), Yahoo 587 (3 s), TastyTrade 6 (1 s, el CLIC REAL desde el 5-nov). Ninguna
  entrada con spot de más de 120 s según los partes diarios.
- **Sellos:** 128 de 438, el backlog de siempre; todo lo nuevo viene sellado. **Libro:** los 5
  ids de siempre.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` sin fuente/edad 9 de 10 (cierre por hora de
  MEDIODIA; sigue sin estar en `exentosSinCotizacion`). `NO_PULLBACK_2M` no guarda snapshot
  (ni precio ni fase): la etapa que más rechaza (39%) no se puede reconstruir.

**Lo que cambió en el embudo (por proporción):**
- TENDENCIA `NO_PULLBACK_2M` 39,4% (antes 33,9%). En días de cascada (5-nov) lo que frena es
  el pullback de 2m, no el 15m; en días laterales (2 y 3-nov) es «marco 15m sin Fase 2 ni 4».
  `SCORE_FAIL` 1,1% (antes 2,0%), casi todo el listón tras pérdida.
- NEUTRAL `GATE_FAIL` 96 (3,1%, antes 2,1%), 75 por GEX negativo (antes 10): semana de gamma
  negativo. 0 IC 0DTE.
- REVERSION `SIN_ALEJAMIENTO` 21,0% (antes 29,5%): murió por abajo el 3-nov (0,03-0,05%) y por
  ARRIBA el 5-nov (−0,35 a −0,95%). `SIGNAL_BUILT` 134 (antes 22): duplicados de la sombra
  minuto a minuto. `NO_STRIKES` 30, 29 a delta 0,50.
- MEDIODIA `MEDIODIA_SIN_MVS` 32 (antes 0): 2-nov y 4-nov, los dos días sin Sigma al mediodía.

### 2026-10-29 (bis) · revisión SEMANAL del jueves, 23 a 29-oct — 1 PROPUESTA (DIR-7)

2.846 evaluaciones en 5 sesiones contra 2.146 en la ventana previa. ⚠️ **La previa está
recortada**: el log arranca el 19-oct a las 12:36 ET (tope de 5.000 filas), faltan ~9,6 h de
sesión. Comparo por proporción.

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **DIR-7** (propuesta 13): no entrar con < 10 pts al muro, las dos direcciones | n=52, −$48,7/trade, contra n=97, +$5,9. Reemplaza a DIR-5 |
| TENDENCIA | DIR-5 y DIR-6 actualizadas, no re-propuestas | DIR-5: vetadas n=20, −$73,8; pasan n=41, −$19,9. DIR-6: la semana dio Bull Put +$4,5/trade (n=10) |
| REVERSION | Ninguna | 0 trades en la semana: la apertura sigue con el interruptor apagado (2 días aptos, 23 y 29-oct, con señal y sin orden). Media mañana en sombra con duplicados |
| NEUTRAL | Ninguna | 0 IC 0DTE (GEX negativo, posición ocupada). IC 1DTE: 3 TP (+$50). n total 22, −$115 |
| MEDIODIA | Ninguna | n=18, −$1.190. Ver abajo: hay una variable candidata pero n=14 sin los manuales |

**MEDIODIA — anotado, no propuesto.** De los 14 sin cierre manual: **TP 6 de 6 ganan** (+$1.155),
**cierre de las 15:30 8 de 8 pierden** (−$2.145). Con el centro **por encima** del spot al
entrar: 7 de los 8 que llegaron a las 15:30 y 2 de los 6 TP. Con el centro debajo o a menos de
3 pts: 4 de 6 TP. Distancia absoluta no separa: hubo TP a 18 y 12 pts y 15:30 a 0,5. La n es
14 y la variable salió de mirar la serie: se sigue anotando.

**Calidad del dato**
- **Velas de Sigma (2m/5m/15m) congeladas desde el 23-oct 17:00Z**, 4 días de mercado. Sin
  impulso de 15m (la escalera de TP no actuó en toda la semana), `atr15m` null (el piso de
  1,5×ATR del stop técnico no corrió), `pocLevel` null el 28 y 29. La apertura y la sombra de
  reversión decidieron con velas de Yahoo, el respaldo previsto. Escalado como posible
  corrección desde el 26-oct; sin commit de arreglo.
- **Spot:** n=1.359, mediana 18 s, p90 31 s, máx 142 s, 2 sobre 120 s (0,1%). **Sigma 1.355
  (99,7%)** contra 78% la semana anterior. Yahoo 4.
- **Sellos:** 128 de 409, el backlog congelado; todo lo nuevo viene sellado. **Libro:** los 5
  de siempre.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` sin fuente/edad 8 de 9: son los de MEDIODIA, cierre
  por hora. Sigue sin estar en `exentosSinCotizacion`. `VENCIMIENTO` 1/1 es el manual del 28-sep.
- **Posible corrección del 27-oct** (sigue abierta): el stop técnico aceptó un POC 19 pts por
  encima de una entrada alcista y disparó a los 51 s. No verifiqué de qué velas salió ese POC.

**Lo que cambió en el embudo (por proporción):**
- TENDENCIA `NO_PULLBACK_2M` 36,8% (antes 44,0%). `SCORE_FAIL` 79 (2,8%, antes 5,6%): las tres
  razones principales son el listón tras pérdida (85% contra 90% tras −$300, −$100, −$160).
- TENDENCIA `POSITION_OPEN` 146 (5,1%, antes 2,9%) y NEUTRAL `POSITION_OPEN` 106 (antes 38):
  semana de entradas encadenadas (18 TENDENCIA con fill) y el IC 0DTE parado por ocupación el 28.
- TENDENCIA `NO_STRIKES` 2 (antes 24) y `GATE_CREDITO_RIESGO` 0 (antes 8): con Sigma arriba
  toda la semana, desaparecieron.
- REVERSION `SIN_ALEJAMIENTO` 26,1% (antes 18,9%): el 28-oct, 193 en un día de rango de 22 pts.
- MEDIODIA `MEDIODIA_SIN_MVS` 0 (antes 16, el día sin Sigma).

### 2026-10-22 (bis) · revisión SEMANAL del jueves, 16 a 22-oct — 1 PROPUESTA (DIR-6)

3.482 evaluaciones en 5 sesiones contra 1.510 en la ventana previa. ⚠️ **La previa está
recortada**: el log arranca el 13-oct a las 12:33 ET, faltan ~16,1 h de sesión. Comparo por
proporción.

**Propuestas por familia:**

| Familia | Propuesta | Por qué |
|---|---|---|
| TENDENCIA | **DIR-6** (propuesta 12): alcista siempre en débito | Bull Put n=39, −$26,4/trade, contra Bull Call n=38, +$35,9. Confundido por régimen; instrumento por construir |
| TENDENCIA | DIR-5 actualizada, no re-propuesta | Vetadas −$65 contra −$27,7 por trade (n=19/35); la brecha se sigue cerrando |
| REVERSION | Ninguna | Apertura: n=3, todos del mismo día (−$280), y el interruptor apagado desde el 20-oct. Media mañana en sombra |
| NEUTRAL | Ninguna | 0 IC 0DTE. IC 1DTE n=14, −$360; los 5 que llegaron al cierre de las 10:30 perdieron (−$530). n chico |
| MEDIODIA | Ninguna | n=13, −$960. TP 4 (+$745), cierre de las 15:30 5 (−$1.505). «Tocó TP o no» es el resultado, no una regla |

**Calidad del dato**
- **Sigma caído casi todo el 21-oct.** 300 de 307 decisiones con spot de **Yahoo** y GEX/muros
  del **cálculo interno** (sesgo negativo medido). Sigma solo a las 13:43–13:44 y 15:47. Ese
  día: MEDIODIA no abrió (`MEDIODIA_SIN_MVS`, 0 lecturas en 16 intentos), el gate del IC 0DTE
  y el crédito/débito de las 7 TENDENCIA los decidió el GEX interno. El 16-oct, igual hasta las
  ~11:34 (52 decisiones). Por eso la semana bajó a 78% Sigma (antes 99%). El respaldo funcionó
  como está diseñado; lo que no es mío es por qué se cayó el daemon (Torre).
- **POSIBLE CORRECCIÓN (bug del instrumento):** `evaluarSalidasAlternativas`
  (`src/salidas_alternativas.js`) modela **toda** vertical como débito: `opt` = call si es
  alcista, prima pagada = `|entryFillPrice|`. En un Bull Put valora calls sobre strikes de puts
  y toma el crédito como débito. Las **41** TENDENCIA de crédito con `shadowExits` (2-sep a
  21-oct, el 25% de las 166) tienen sombra inválida; 17 dan TP 30% «en el minuto 0». Cualquier
  agregado de salidas alternativas sobre TENDENCIA las mezcla. Se corrige o se excluyen.
- **Impulso de 15m sin medir (bug escalado el 14-oct, sigue abierto):** esta semana funcionó
  el 19 y el 20; el 16, 21 y 22 no. Sin commit de arreglo.
- **Frescura:** n=1.607, mediana 15 s, p90 33 s, máx 163 s, 8 sobre 120 s (0,5%).
- **Sellos:** 128 de 383, backlog congelado; todo lo nuevo viene sellado. **Libro:** los 5 de
  siempre.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` 5/5 y `VENCIMIENTO` 1/1 sin cotización (por
  diseño, falta declararlos exentos en el motor). `MANUAL_FORZADO`: fuente 3/20, `paperExit`
  2/20, `paperEntry` 1/20.

**Lo que cambió en el embudo (por proporción):**
- TENDENCIA `NO_PULLBACK_2M` 43% (antes 43%): sin cambio.
- TENDENCIA `SCORE_FAIL` 125 (3,6%, antes 2,4%): **95 son el listón tras pérdida** (85% y 75%
  contra 90%, tras −$250 el 19, −$110 y −$260 el 20).
- TENDENCIA `SIGNAL_BUILT` 107 (antes 52): no es mercado. El 19-oct, 15 órdenes atascadas sin
  llenar entre 10:43 y 11:01 y 3 más a las 12:16. Órdenes reales en la semana: ~36, 16
  llenaron. El motor dice «99 llegaron a orden» (bug del motor, anotado el 30-sep).
- TENDENCIA `NO_STRIKES` 28 (antes 0): 21 el 21-oct, el día sin Sigma.
- REVERSION `SIGNAL_BUILT` 117 (antes 20): sombra con duplicados por vela. `NO_STRIKES` 55
  (32% de los post-score; REV-9 ya declarada).
- NEUTRAL `GATE_FAIL` 121: 81 por GEX negativo (67%).

### 2026-10-15 (bis) · revisión SEMANAL del jueves, 9 a 15-oct — SIN PROPUESTA

3.313 evaluaciones en 5 sesiones contra 1.687 en la ventana previa. ⚠️ **La previa está
recortada**: el log arranca el 5-oct a las 12:33 ET (tope de 5.000 filas), faltan ~9,6 h de
sesión. Se compara por proporción, no en crudo: ~663 evaluaciones por sesión contra ~480.

**Ninguna familia trae evidencia con número para proponer.** Lo que se miró:

| Familia | Candidata | Por qué no |
|---|---|---|
| TENDENCIA | Apagar o filtrar el bajista | 50 comparables, −$1.965 (−$39,3/trade) contra +$1.090 del alcista (n=65). Pero por período: ago +$140, 1ª mitad sep **−$1.560**, 2ª mitad −$525, oct −$20. Es la quincena del 1 al 15-sep, no la dirección |
| TENDENCIA | Bull Put (crédito) contra Bull Call (débito) | −$13,1 contra +$40,8 por trade (29 y 36). Septiembre −$515, octubre +$135 (11 de 13). Se da vuelta por mes |
| TENDENCIA | GEX que parpadea en el Gamma Flip decide crédito/débito | n=1 (15-oct 13:59, −$265) |
| TENDENCIA | DIR-5 (veto de muro bajista) | Ya declarada; esta semana se debilitó (ver la propuesta 11) |
| REVERSION | Piso de objetivo/riesgo en la apertura | 5 setups desde el 2-oct, **1 solo llenó** (2-oct, objetivo 1,96 contra riesgo 15,71, −$280 en las 3 apiladas). El 15-oct pedía 0,43 contra 22,95 y no llenó. n=1 con resultado |
| NEUTRAL | IC 0DTE contra la puerta del Gamma Flip | 0 trades en la semana; el lado rechazado no tiene resultado |
| MEDIODIA | Centro por MVS o salida de las 15:30 | n=11, 6 ganan, −$875. Las 4 salidas de las 15:30 suman −$1.215. Partido por distancia MVS–spot: ≤1,2 pts n=4 −$185; >5 pts n=7 −$690. No es monótono y la n no da |

**Lo que cambió en el embudo (por proporción):**
- TENDENCIA `NO_PULLBACK_2M` 42% de las evaluaciones (antes 35,5%); «15m sin Fase 2 ni 4»
  379 (antes 134). Semana de rango el 12–13 y tendencia el 14–15: el filtro estuvo cerrado,
  no atrasado.
- TENDENCIA `SCORE_FAIL` 133 (antes 41): 21 por el listón tras pérdida (85% contra 90), el
  resto 70–75% con el listón normal. El 13-oct, 51 bajistas con techo 90 por DEX positivo.
- NEUTRAL `GATE_FAIL` 107 (antes 47): 51 por GEX negativo; el 12 y 13 además la puerta del
  Gamma Flip.
- MEDIODIA `SIGNAL_BUILT` 25 (antes 3): 22 son las 11 + 11 órdenes atascadas del 9 y el
  15-oct. No es mercado (es de la Torre).
- REVERSION `NO_STRIKES` 16 (antes 31), todos «delta 0,5»; 9 el 15-oct entre 11:14 y 11:21.

**Calidad del dato**
- **Frescura:** n=1.544, mediana 20 s, p90 33 s, máx 167 s, 5 sobre 120 s (0,3%). Sigma
  1.535 (mediana 20 s), Yahoo 9 (hueco de Sigma 12:54–12:59 del 15-oct).
- **Velas de Sigma (BUG abierto, escalado el 14-oct):** `IMPULSO` «sin velas de 15m de la
  sesión» en 52 de 52 señales del 14 y 15-oct (del 6 al 12, 0 de 75), y la apertura tomó
  2m y 15m de **Yahoo** los dos días (`apertura.fuente2m/15m`). Sin commit de arreglo a la
  fecha. Mientras dure, la muestra de la escalera de impulsos no crece.
- **Sellos:** 128 de 362, el backlog histórico; todo lo nuevo viene sellado.
- **Libro propio:** 5, los mismos ids.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` 4/4 y `VENCIMIENTO` 1/1 sin cotización, por
  diseño; el motor sigue sin tratarlos como exentos. La reversión de apertura no graba
  `entrySpx` en la raíz (sí en `apertura.entrada.spotAlEntrar`, solo desde el 14-oct).

### 2026-10-12 · corrida diaria, 789 evaluaciones

Sesión clavada en **7800–7815**: Put Wall 7800, Gamma Flip 7802, Call Wall 7810/7820, GEX
positivo. `embudoPrevio` viene en `null` (lunes): no hay «antes» con qué comparar.

**a) El veto de muro en sombra vetó 17 veces hoy, y las 17 son un artefacto del instrumento,
no del mercado.** Las 33 evaluaciones BAJISTAS tuvieron el mismo `aire` (3,3–6,8 pts hasta el
Put Wall 7800) y la misma prima (2,3–3,6 pts). Hasta las 13:22 ET el delta neto salió de la
cadena (**0,28–0,30**) y el veto dio `false` 16 veces. Desde las 13:24 ET el delta real pasó a
**0,307–0,353**, se salió por centésimas de la banda **0,03–0,30**, el instrumento lo
reemplazó por un **supuesto de 0,10** y `puntosParaTP` se triplicó (de ~2,6 a **6,8–10,9**):
las 17 dieron `vetaria: true`. Con el delta medido no habría vetado ninguna. La señal es un
débito ATM de 10 de ancho (7795/7805), que por construcción tiene delta neto cerca de 0,33:
la banda deja fuera justo el caso que más se opera. **Esto contamina la muestra de la
sugerencia 11** (veto bajista a operar): sin separar los `supuesto`, el jueves se leería que
el veto habría evitado 17 entradas. Lo marco como **posible corrección** (cálculo que reemplaza
un dato medido por uno peor), no como ajuste. Sin efecto en dinero: es sombra.

**b) El listón tras pérdida hizo exactamente lo que promete, y luego dejó pasar.** El SL de
las 11:26 ET (−$155, `cadena_real`) subió el listón a 90: **26 `SCORE_FAIL`** con 80–85%. A las
13:08 ET el score llegó a **90** y desde ahí la misma tesis bajista contra el Put Wall se
generó **30 veces en 51 minutos**. Material para la sugerencia 6 (el listón no mira el tamaño
de la pérdida): hoy no hay forma de saber si sirvió, porque ninguna de las 30 llenó.

**c) El filtro de 15m estuvo cerrado, no atrasado** — su modo de falla benigno: «Marco 15m sin
Fase 2 ni Fase 4» **× 159** (101 en la hora de las 10, 46 en la de las 11, 12 en la de las 12).
No suma ni resta a la sugerencia 1.

**d) REVERSION: día sin material.** Apertura no apta (gap **0,025%** contra 0,2%). Media mañana
(sombra): `SIN_ALEJAMIENTO` 191 con alejamientos de **±0,01–0,03%**, un orden de magnitud bajo
el borde de 0,10%. Igual que el 2-sep: **no es evidencia para la sugerencia 2**. Los 4
`SCORE_FAIL` vuelven a ser «0% (mínimo 37,8%)» clavado — pregunta abierta desde el 2-sep.

**e) NEUTRAL:** el IC 0DTE murió en la puerta del Gamma Flip (precio a <10 pts del flip 7802,
27 `GATE_FAIL`) y en `CORTAS_MUY_CERCA` (15–19 pts contra piso 25). Coherente con un día pegado
al flip. El 1DTE entró a las 15:50 ET.

**Calidad del dato**
- **Frescura:** n=395, mediana 18 s, p90 32 s, máx 51 s, **0 sobre 120 s**. Sigma en el 100%.
- **Sellos:** 128 de 344 — el mismo backlog histórico; los cierres nuevos vienen sellados.
- **Libro propio:** 5, los mismos ids de siempre, no crece.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` sin cotización **4 de 4** (hoy entró el cuarto,
  MEDIODIA). Es el cierre de las 15:30, que por diseño no cotiza: el motor sigue sin tratarlo
  como exento, igual que `VENCIMIENTO` 1/1 (el IB manual). Anotado desde el 1-oct.
- **Motor, dos cegueras:** `senalesQueLleganAOrden` viene **vacío** con 29 órdenes de
  TENDENCIA mandadas hoy; y `ordenesRechazadas` = 0 no ve las **28 canceladas por
  `ORDEN_ATASCADA_SIN_LLENAR`**, que no son rechazos pero tampoco llegaron al mercado.

### 2026-10-01 (bis) · revisión SEMANAL del jueves, 25-sep a 1-oct

2.660 evaluaciones contra 2.336. ⚠️ La ventana anterior perdió **2,2 h de log** (tope de 5.000
filas): los «antes» están subestimados. Primera semana con la Reversión de apertura y con
MEDIODIA operando.

**Una propuesta nueva: la 11 (DIR-5), en TENDENCIA.** REVERSION y NEUTRAL, ninguna. Abajo, por qué.

---

**a) TENDENCIA, por qué perdió la semana: entró pegada al muro.** 17 cierres comparables,
8 ganadores, −$910 (el resultado es del Contador, lo cito como contexto). Tres de las pérdidas
grandes las había marcado el veto de muro en sombra: las bajistas del 28 y 29-sep entraron a
3 y 4 pts del Put Wall, cuando el TP pedía 9 y 7. De ahí sale la propuesta 11.
El 30-sep fue el otro lado: 9 bull puts seguidos, todos con score 100, contra el Put Wall
7700 en gamma positivo, 4 TP y 5 SL (−$320). **Ahí no hay propuesta.** El veto no aplica en
alcista, y partiendo las alcistas por distancia al muro de la espalda no sale nada limpio:
de 0 a 5 pts, n=3; de 10 a 20, n=17 y −$1.215; de 20 o más, n=19 y +$1.110. No es monótono.
Es un día de rango, y con un solo día no se arma un filtro de régimen.

**b) TENDENCIA, el embudo: `SIGNAL_BUILT` 126 (antes 35) no es mercado.** Unas 60 son de la
mañana del 29-sep, cuando el interruptor DIRECCIONAL estaba apagado: se construyeron y no se
mandaron. `NO_STRIKES` bajó de 48 a 7. El `SCORE_FAIL` de 45 (antes 67) es casi todo el
listón tras pérdida: 38 en 85% o 65% contra 90%.

**c) REVERSION: sin propuesta, sin muestra.** La apertura tuvo 3 días: dos no aptos por
centésimas del gap (0,169% y 0,197%, contra 0,2%) y uno apto sin gatillo (alejamiento ~11,4
pts contra 15). **Cero trades.** Media mañana está en sombra: el `SCORE_FAIL` de 115 (antes 26)
es 88 en 0% y 27 en 33,3%. Ya se explicó el 28-sep: sin patrón, una reversión contra la fase
no puntúa. `NO_STRIKES` en delta 0,5: 20 de 59 intentos después del score (33,9%; la semana
pasada fue 60,5%). Sigue siendo REV-9, que no tiene instrumento.

**d) NEUTRAL: sin propuesta.** El 69% de los `GATE_FAIL` (45 de 65) son gamma negativo. El
interruptor estuvo apagado parte de la semana. No hubo IC 0DTE.
**MEDIODIA** (n=3): +$85 y +$35 cerradas a mano, y −$235 por el cierre de las 15:30. La sombra
ATM de las 12:30 con ala 15 dio +$152, −$175 y −$255 esos mismos días. Con n=3 no hay
comparación posible. **Un dato a mirar:** el MVS no se movió en los 30 min de la ventana
**ninguno de los tres días** (de 35 a 44 lecturas, mínimo = máximo). Puede que sea normal,
porque el MVS es un strike y salta de a 5 pts. Pero si Sigma lo congela, el centro sale de un
dato rancio. Hay que verificarlo antes de leer el centro como decisión.

#### Calidad del dato

- **Frescura:** n=1.315, mediana 21 s, p90 36 s, máx 177 s. 9 sobre 120 s y **ninguno sobre
  180 s**. Ámbar, no rojo.
- **Fuentes:** Sigma en 1.192 de 1.315 decisiones (90,6%), mediana 23 s. Yahoo en 123, mediana
  3 s, sobre todo el 25-sep de 9:45 a 10:09, cuando Sigma no dio spot fresco.
- **Sellos:** 128 de 310. Es el bloque de julio más el IB manual del 28-sep. Los cierres nuevos
  del robot vienen sellados.
- **Libro propio:** 5, los mismos 4 ids más el IB manual.
- **Completitud:** `CIERRE_PRE_CLOSE_30MIN` sin cotización 1 de 1. Es el cierre de MEDIODIA a
  las 15:30, que por diseño no trae cotización: el motor debería tratarlo como exento, igual
  que `CIERRE_1DTE_HORA_TOPE`. `VENCIMIENTO` 1 de 1 es el IB manual. `MANUAL_FORZADO` sigue
  estable (3/2/1 de 14).
- **Motor, el bug sigue:** `senalesQueLleganAOrden.TENDENCIA.llegaronAOrden` = **122**. En
  realidad se mandaron **24 órdenes y llenaron 17**. Resta solo `GATE_CREDITO_RIESGO` y no
  descuenta las señales sin orden (interruptor apagado o posición abierta). Ya se anotó el
  30-sep.

---

### 2026-09-24 (bis) · revisión SEMANAL del jueves, 18 a 24 de septiembre

2.718 evaluaciones contra 2.275, 5 sesiones contra 5. ⚠️ **El 18-sep no sirve de muestra**:
cero señales en las tres familias porque fallaron a la vez los tres deltas en `NO_STRIKES`. Y
la ventana anterior perdió **3,9 h de log** (tope de 5.000 filas), así que los «antes» están
subestimados.

**Ninguna propuesta nueva esta semana.** REV-9 recibe el número que le faltaba (ver
propuesta 9). Abajo, familia por familia, por qué no alcanza para más.

---

**a) BUG: el listón tras pérdida no ve un cierre que todavía no se reconcilió.**
`minScoreEfectivoDireccional` (`server.js:6975`) filtra `status === 'closed' && closedAt`. Un
trade con el SL ya disparado sigue en `'filled'` hasta que `checkTradierExecutions` lo
reconcilia, así que no cuenta: el umbral vuelve a 80. El comentario de las líneas 6963-6967
dice *«en esa ventana… se aplica el umbral ALTO — ante la duda frena»*, pero esa rama
(`l.pendiente`) **no se alcanza nunca** en el caso para el que se escribió.
**Caso, 22-sep:** el SL del primer trade (`38997520`, −$210) se disparó a las 10:47 ET; el
registro no se cerró hasta las 11:40 porque el cierre no llenaba. A las **10:50** entró otro
Bull Call con **score 85**, cuando el listón pedía 90. Perdió **−$260** (`cadena_real`). Desde
el 17-ago, un trade entró con el anterior todavía sin cerrar **2 veces en 65**; el otro caso
(28-ago) venía de un ganador y no importó. Es un bug, no un ajuste. Queda escalado.

**b) BUG: la Reversión manda dos órdenes por el mismo setup, tercera semana.** 23-sep, dos
pares: **10:06:03 y 10:07:03 ET**, `BULL_PUT_SPREAD 7735/7725` (−$180 y −$180), y
**10:58:01 y 10:58:58**, `BEAR_CALL_SPREAD 7730/7740` (+$10 y +$50). En el medio, en el tick de
:55, el ciclo sí escribe «Ya hay una Reversión abierta». **Hipótesis con número:**
`cicloDeTrading(checkAlejamientoSMA, 60 * 1000)` (`server.js:12219`) es un `setInterval` sin
candado de reentrada, y **del tick de :55 a la señal pasan ~65-68 s**. Si una corrida tarda
más de 60 s, hay dos en vuelo a la vez, y cada una trae su propia foto de `executions`
tomada antes de que exista la otra orden. Lo mismo cuadra con el 14-sep (57,5 s entre
señales). **Efecto en la muestra:** de las 10 Reversiones de la semana, 4 son 2 pares; el n
independiente es 8.

**c) REVERSION, por qué pierde: el precio no vuelve.** 43 cierres comparables desde el 16-ago
dan **−$1.880**. `TIME_STOP` son **31 de 43, −$2.495, 6 ganadores**. `PRECIO_OBJETIVO` son
**10, +$615, 8 ganadores**. Esta semana, 8 de 10 fueron `TIME_STOP` (−$570).
**Alargar el tiempo no lo arregla.** Tomé los 11 `TIME_STOP` que caen dentro del log (11 al
24-sep) y seguí el spot después del cierre. Tocó el objetivo **1 vez en los 10 minutos
siguientes y 2 en los 40**; tocó el stop 1 y 2 veces. Durante el hold, el **MFE tiene mediana 0,0
pts contra 5,8 pts que hacían falta**, y ninguno pasó de 1,7. El setup entra y la reversión no
llega. Lo que se pierde con el precio quieto (−$110 a −$210 en 10 min) es ejecución, así que
eso es del Contador y no lo repito. **No propongo nada sobre la salida**, porque no hay sombra que
mida acortarla. La pregunta que queda viva es de **entrada**: qué distingue a los 10 que llegan.

**d) REVERSION, REV-9 pierde el confundido.** Del 21 al 24-sep: 26 `NO_STRIKES` de 43 intentos
post-score (60,5%). TENDENCIA, mismos días: 0 de 35. Detalle y advertencia en la propuesta 9.

**e) TENDENCIA: sin propuesta, y con período nuevo.** 13 cierres del 21 al 24-sep, 9
ganadores, **+$510** (7 de 7 el 21-sep; ganancia media $150, pérdida media $210). Pero corren
con el score **cambiado el domingo 20-sep**: `c81ce14` (tolerancia de 0,5 ATR en
`patrones_estructurales`), `d87ac8a` y `35c272d`, los tres MEDIO sobre DIRECCIONAL y los tres
**fuera de la ventana vie/sáb**. Con n=13 no hay nada que atribuir. **DIR-1 no se aplicó** en
la ventana del 18/19 y sigue primera en la cola.
**El listón del 22-sep:** 65 `SCORE_FAIL` con score 80 contra 90, todos BEARISH, de 11:50 a
13:53 ET, con el SPX **plano** (7.761 → 7.760). No se puede saber si ayudó o costó.
**Premisa de DIR-3 medida sobre el libro** (17-ago a hoy, `resultadoOficial` comparable): tras
una pérdida del mismo día **n=12, WR 58,3%, −$39,2 por trade**; el resto **n=51, WR 60,8%,
−$0,1**. Apunta a que la premisa se sostiene, pero con 12 no alcanza. Lo dictamina el Auditor.

**f) NEUTRAL: sin propuesta, y una señal perdida sin rastro.** 53 de los 78 `GATE_FAIL` son
gamma negativo (68%). El 22-sep el IC construyó **dos** señales (Long Put Condor 0DTE
7715/7725/7735/7745 a las 12:29 ET y 1DTE a las 15:49). Las dos quedaron `PENDING` **sin
`tradierOrder`, sin `sombraLimite` y sin ninguna fila en el log**. En la rama de débito no
hay `else` que deje rastro si no se intenta la orden. Una señal que no llega a orden es el
evento que más importa registrar, como dice el propio comentario de `server.js:9178`.
**Hueco de completitud**, y la causa es de la Torre.

#### Calidad del dato

- **Frescura:** n=1.122, mediana 14 s, p90 37 s, máx 179 s. 18 sobre 120 s, **0 sobre 180 s**, y
  las 18 fueron rechazos. Ámbar, no rojo.
- **Fuentes: el arreglo del vencimiento de Sigma funcionó, con número.** 21-sep: Sigma en 16 de
  233 decisiones y **GEX interno en 215 de 233** (el del sesgo de −3,7B); 18-sep: interno en
  111 de 308. Después de `0f68b6e` (22-sep): Sigma en 273/282, 190/190 y 103/109. **Los 7
  ganadores de TENDENCIA del 21-sep se decidieron con el GEX interno.**
- **Sellos:** 127 de 282, el mismo bloque de julio. Los 22 cierres nuevos vienen sellados.
- **Libro propio:** los mismos 4 ids posteriores al 16-ago.
- **Motor:** `senalesQueLleganAOrden` vino **vacío** con 35 `SIGNAL_BUILT` de TENDENCIA en la
  ventana. Hay que revisarlo antes de la próxima semanal.

---

### 2026-09-17 (bis) · revisión SEMANAL del jueves, 11 a 17 de septiembre

2.844 evaluaciones contra 2.066. ⚠️ **Las dos ventanas no se comparan en crudo**: esta tiene
**5 sesiones** y la previa **4** (Labor Day) — pero **el 16-sep TENDENCIA y NEUTRAL estuvieron
bloqueadas la sesión entera** por una posición SPXW sin dueño (9:45 → 13:54 ET, 49 y 36 filas
de `POSITION_OPEN`, cero evaluaciones útiles), así que **para esas dos familias son 4 contra
4**. REVERSION sí tiene 5, porque tiene su propio slot.

**Una sola propuesta esta semana** (la nº 9, REVERSION). TENDENCIA y NEUTRAL **no reciben
propuesta**, y el motivo está abajo con su número.

---

**a) La semana fue un RANGO, y lo dicen tres instrumentos independientes.** No es una
impresión: el **GEX estuvo POSITIVO el 42% del tiempo** (6% la semana previa); el marco de
15m quedó **fuera de Fase 2/4 en 257 de 1.133** `NO_PULLBACK_2M` (22,7%, contra 45 de 799 =
5,6%); y el IC llegó **por primera vez a sus puertas finas** — 28 rechazos por distancia al
PIN contra 2. Los **3 ganadores de TENDENCIA son los 3 del 17-sep**, el único día con
tendencia clara.

**b) BUG VIVO — la Reversión volvió a mandar dos órdenes por el mismo setup.** Anotado el
11-sep como bug a escalar; **no hay commit que lo arregle** y repitió el **14-sep**:
`SIGNAL_BUILT` a las 15:36:59 y 15:37:57 (57,5 s), la misma `BEAR_CALL_SPREAD 7620/7630`, las
dos llenaron y las dos cerraron por `TIME_STOP`. Lo nuevo es que el log lo muestra con
precisión: **entre las dos, a las 15:37:51, otro ciclo escribió «Ya hay una Reversión
abierta»**. El guard funcionó en un ciclo y falló en el otro **con 5,4 segundos de
diferencia** — dos evaluaciones casi simultáneas, cada una con su propia foto de
`executions`. El mismo patrón el 11-sep (14:40:44 / 14:41:44, con el `POSITION_OPEN` a las
14:41:38 en medio).
**Efecto sobre la muestra: de las 9 entradas de REVERSION de la semana, 4 son 2 pares
duplicados — el n independiente es 7, no 9.** La parte de proceso va a la Torre.

**c) TENDENCIA — evidencia limpia para DIR-3, por primera vez.** Es la primera semana
completa con el listón leyendo `resultadoOficial` (`182c3e2`). De los **79 `SCORE_FAIL`, 62
son el listón tras pérdida**, y **52 de ellos con score exactamente 85** contra un mínimo de
90: los 52 habrían pasado el listón normal de 80. Los otros: 9 con score 75 (listón normal) y
7 por la escalera de impulsos. **El veredicto es del Auditor, no mío** — acá solo queda la
muestra, ya medida sobre el dato oficial, que es lo que la versión anterior de DIR-3 no tenía.

**d) TENDENCIA — por qué NO se propone.** Los dos números grandes de la familia **ya tienen
dueño**: los 1.133 `NO_PULLBACK_2M` se reparten entre **DIR-1** (257, el marco sin fase) y
**DIR-2** (876, la geometría del retroceso), y los 62 `SCORE_FAIL` por listón son **DIR-3**.
**DIR-1 sale de espera mañana** (ventana 18/19-sep) y es la única de las tres con instrumento:
abrir una cuarta ALTO sobre la misma familia le quitaría la ventana sin traer un número nuevo.
El único candidato propio es el gate de Crédito/Riesgo — `GATE_CREDITO_RIESGO` pasó de **0 a
10**, con ratios de 11,7% a 19,8% contra el mínimo de 20% — pero **8 de las 10 filas son la
misma vertical reintentada** el 17-sep entre las 13:06 y las 13:16 ET. Son 2 setups distintos.
No alcanza, y además no es una puerta que muerda: es un setup que el mercado no pagó.

**e) REVERSION — REV-3 (la banda) sigue sin número que la sostenga.** 731 `SIN_ALEJAMIENTO`,
**mediana 0,040%, p90 0,080%** contra un piso de **0,10%**. Igual que la semana previa
(0,030 / 0,070) y que el 27-ago: el mercado no se estiró, bajar la puerta sería no tener
puerta. Lo único nuevo es chico y va para el otro lado: **23 cayeron por ENCIMA del tope
0,30%** (1 la semana previa), todos en estirones de apertura.
**REV-4** tampoco recibe número nuevo, recibe confirmación: de los **98 `SCORE_FAIL`, 84 son
score 0%** (86%, contra 61 de 66 = 92% la semana previa) — los tres checks vivos en contra a
la vez. Ya tiene instrumento y le toca al Auditor.

**f) NEUTRAL — por qué NO se propone, con número.** El **IC 0DTE lleva 5 sesiones con 0
señales**; las 2 `SIGNAL_BUILT` de la semana son los 1DTE de las 15:48 y 15:49. De los 95
`GATE_FAIL`, **52 son gamma negativo** (55%, contra 86% la semana previa — el régimen cambió)
y **28 son distancia al PIN**: mediana **7,85 pts contra un máximo de 5**, solo 3 de 28 por
debajo de 6, y 15 de 28 se rescatarían con un máximo de 8. **Hay distribución pero no hay ni
un resultado**: cero muestra de IC 0DTE en esas puertas, esta semana y en el histórico. Mover
`pinMaxDistPts` sobre conteos de rechazo sería una corazonada. Esa pregunta la contesta
`pin-sombra`, que lleva **n=1 día**.

---

#### Calidad del dato

- **Frescura: sana, con dos rozaduras.** n=1.377, mediana **18 s**, p90 34 s, máximo **165 s**.
  **8 decisiones sobre 120 s y 0 sobre el umbral de validez de 180 s**, así que ninguna
  posición se abrió con precio inválido — por eso **ámbar y no rojo**. De las 8, dos son
  `SIGNAL_BUILT`: 17-sep 13:08 ET (134 s, murió en el gate de crédito) y **14-sep 10:14 ET
  (145 s, la orden salió y el broker la rechazó)**. Fuentes: Sigma 1.173 (mediana 21 s) /
  Yahoo 204 (mediana 2,0 s).
- **Sellos y libro: sanos en la ventana.** **19 de 19 ejecuciones selladas**, todas
  `cadena_real` y `comparable`. El «127 de 259» del motor es deuda de julio y **sigue sin
  acotarse a la ventana** — abierto desde el 03-sep, y va a pintar ámbar para siempre.
  `sinLibroDespuesDelCorte` clavado en los mismos 4 ids, ninguno nuevo.
- **Completitud:** lo único que falta es lo que por definición no existe — `MANUAL_FORZADO`
  sin `fuenteCotizacionTPSL` (3 de 9), `paperExit` (2 de 9) y `paperEntry` (1 de 9): son
  cierres a mano, fuera de los monitores. Más un `paperEntry` faltante en 28 `TP`.

**Para la Torre (se pasa, no se dictamina):**
- 51 órdenes rechazadas (Tradier API 500): 41 TENDENCIA, 10 REVERSION. 3 apagones con inicio y
  fin declarados.
- 15 `POSITION_CHECK_MISMATCH` (14 TENDENCIA, 1 NEUTRAL).
- **El 16-sep, posición SPXW sin dueño toda la sesión** (9:45 → 13:54 ET): bloqueó TENDENCIA y
  NEUTRAL por completo. **Segunda vez en dos semanas** (el 10-sep fue 10:40 → 12:55). Esa
  sesión no sirve de muestra para esas dos familias.
- La parte de proceso del doble envío de la Reversión (b): dos evaluaciones a 5,4 s una de
  otra, una ve la posición y la otra no.


### 2026-09-03 (bis) · revisión SEMANAL del jueves, 28-ago a 3-sep

3.099 evaluaciones contra 1.901 la semana previa (**+63%**). Todo lo que sigue está
normalizado por ese crecimiento: en crudo casi cualquier puerta «subió».

**Una sola propuesta esta semana** (la nº 6, DIRECCIONAL). REVERSION y NEUTRAL **no reciben
propuesta**, y el motivo está abajo — en las dos hay números, pero ninguno es limpio.

---

**a) REVERSION — por qué NO se propone.** Había dos candidatas y las dos se caen:

- **`NO_STRIKES` con delta 0.5 pasó de 3 a 45** (×15, contra ×1,6 de las evaluaciones). De
  los 112 intentos que pasaron el score, **40% murió sin strike**. Pero la semana tuvo **56
  órdenes rechazadas** por el sandbox, y el log no distingue *«no hay strike en la tolerancia»*
  de *«la cadena vino vacía»* — son la misma rama de código. Hay horas que apuntan a que no
  es solo el broker (28-ago 11h: 7 `NO_STRIKES` y 0 rechazos; 3-sep 11h: 6 y 0), pero
  **15 de 45 no alcanzan para separarlo**, y la mitad del fenómeno es de la Torre. Proponer
  ensanchar el delta sobre este número sería proponer sobre un confundido.
- **El `minScore` efectivo no es el declarado** — ver defecto (d). Es una **deriva de config**,
  no un ajuste: no se propone, se pregunta.

**b) NEUTRAL — por qué NO se propone.** **2 señales en la semana** (n=2, no concluye nada). Y
el `GATE_FAIL` está dominado por **«Gamma régimen NEGATIVO» 79 de 120** (66%, contra 32% la
semana previa): eso es **régimen de mercado, no calibración**. Además el gate de GEX del 1DTE
es la única condición que el usuario dejó viva a propósito en MODO CAPTURA. No hay nada que
proponer que no contradiga una decisión explícita.

**c) Lo que sí mejoró, para que no se pierda.** `SIN_ALEJAMIENTO` bajó de **85,8% a 65,0%**
del embudo de REVERSION, y `SIGNAL_BUILT` subió de 6 a 67. La banda de 0.10 está dejando
pasar el setup: es la propuesta 2 funcionando. Y `NO_PULLBACK_2M` de TENDENCIA se mantuvo
clavado en **80,4% vs 80,7%** — esa puerta no se movió, el crecimiento fue del denominador.

---

#### Tres defectos a escalar — son bugs, no ajustes (no esperan al viernes)

**d) `regimen_gex` pesa 0 en producción, y eso anula una decisión explícita del usuario.**
La config de producción (`GET /api/spx/config`) trae `regimen_gex: 0`. CLAUDE.md § Reversión
dice: *«GEX negativo hace fallar el check `regimen_gex` (resta su 10%) pero no anula la
entrada — decisión explícita: que le baje puntos pero que no anule la entrada»*. Con peso 0
**no anula la entrada, pero tampoco le baja puntos**: el GEX no tiene ni voz ni voto en
REVERSION. La decisión del usuario no se está ejecutando en ninguna de sus dos mitades.

**e) La config declarada, la local y la de producción son tres cosas distintas.**

| | CLAUDE.md `parametros-vigentes-reversion` | `spx_config.json` local | **Producción** |
|---|---|---|---|
| `minScore` | 75 | 75 | **72** |
| `alejamiento_sma8` | (no declarado) | 45 | **55** |
| `regimen_gex` | (no declarado) | 10 | **0** |

El umbral efectivo se calcula `(minScore − pesoEnPuertas) / canasta × 100`. Con lo declarado
da **54,5%**; con producción da **37,8%** — y **101 de 101** `SCORE_FAIL` de REVERSION de la
semana citan 37,8%. La aritmética del reescalado es correcta y está bien documentada
(`src/spx_indicators.js:669`); lo que no cuadra es de dónde salieron 72/55/0. **La brecha
real del listón es de 16,7 puntos porcentuales, no de los 3 que sugiere comparar 75 con 72.**

**f) El canario vigila `minScore` pero no los `weights`, y el umbral depende de los dos.**
`VIGILADOS` en `scripts/deriva.py:110` no incluye los pesos. Por eso (d) y (e) llevan
quién sabe cuánto sin que nadie los viera: un cambio de peso mueve el listón efectivo **en
silencio**, y el chequeo de deriva sigue en verde. Es el mismo accidente que el propio
comentario del código dice haber cometido ya dos veces (*«el umbral y los pesos se tocan en
sitios distintos y nadie los compara»*). **La corrección es del instrumento, no del trading.**

**g) Los cierres por nivel de precio no registran con qué precio se cerraron.**
`edadCotizacionTPSLSeg` y `fuenteCotizacionTPSL` faltan en **11 de 11** `TIME_STOP`, **3 de 3**
`PRECIO_OBJETIVO` y **1 de 1** `CIERRE_1DTE_HORA_TOPE` — el 100% en los tres motivos. **No es
legado: son 9 esta semana** (28-ago, 1-sep y 3-sep) y **33 en todo el libro**, todos REVERSION
salvo el 1DTE. Importa por lo que CLAUDE.md ya advierte: *«Sin precio fiable los monitores NO
actúan — Reversión queda sin ninguna salida automática»*. Hoy **no se puede auditar si una
salida de Reversión disparó sobre un spot viejo**, que es exactamente el modo de falla
señalado como el peligroso. No afirmo que haya pasado: afirmo que el instrumento no permite
saberlo.

---

#### Calidad del dato — lo que está bien, dicho con número

- **Frescura del spot: sana.** Mediana **16s**, p90 34s, máximo 171s. Solo **7 de 1.367**
  decisiones (0,5%) con precio de más de 120s. Sigma n=1.135 mediana 19s, Yahoo n=232 mediana
  2,0s: la primaria es ~9× más vieja que el respaldo, pero es **la cadencia del daemon (2 min),
  no un defecto** — y sigue muy por debajo del `MAX_EDAD_SIGMA_SPOT_SEG` de 180.
- **Los sellos están sanos, y el parte engaña.** El motor reporta «127 de 220 sin sello», pero
  el desglose por mes es: julio **123 sin sello** (antes de que `algoVersion` existiera), agosto
  4, septiembre 0. **En los últimos 7 días: 21 ejecuciones, 0 sin sello.** Es deuda histórica
  congelada, no un defecto vivo. ⚠️ **El chequeo de sellos no está acotado a la ventana** como
  el resto del parte, así que va a pintar ámbar para siempre y a costo de que se deje de leer.
  Acotarlo a la ventana es corrección del motor.
- **Los 4 cierres «sin libro propio» se explican:** 3 son `MANUAL_FORZADO` (cerrados a mano,
  fuera de los monitores — por definición no hay libro) y 1 es un TP del 26-ago. Todos previos
  al 28-ago. **Ninguno esta semana.**

### 2026-09-11 · corrida diaria, 637 evaluaciones

**a) BUG — Reversión manda dos órdenes por el mismo setup, un tick de ciclo aparte.** Hoy dos
veces: **10:40:43 y 10:41:42** (BPS 7660/7650) y **11:34:39 y 11:35:41** (BCS 7675/7685). Las
cuatro llenaron y las cuatro cerraron por `TIME_STOP`. No es de hoy: **09-01** (55s) y **09-04**
(54s), mismo strike, las dos llenas. La separación es siempre **54–62s, un tick del ciclo de
60s**, y en el log, dentro del mismo minuto, una evaluación escribe *«Ya hay una Reversión
abierta»* y otra arma la señal. Hipótesis, no verificada en ejecución: `cicloDeTrading` es un
`setInterval` sin guard contra solapamiento (`server.js:47`), `checkAlejamientoSMA` carga
`executions` al principio (`server.js:11368`) y después hace `await` al broker antes del gate de
exclusividad (`server.js:11379` → `11427`). Si un ciclo tarda más de 60s, el siguiente decide
con una foto de las ejecuciones que todavía no tiene la orden nueva. **Es una orden que no
debía mandarse → bug, se escala hoy.** Los pares de julio (≈300s, strikes distintos) y los de
agosto (atascadas) son otro patrón.
Efecto sobre la muestra: de los **30 cierres de Reversión desde el 16-ago, 8 son 4 pares**. El
n independiente es **~26**, no 30.

**b) El listón tras pérdida leyó el dato oficial y esta vez cambió la decisión.** Es el primer
día completo con `182c3e2`. En el `SL` de las **12:20** el oficial fue **−$120** y el sandbox
**+$15**, con signo contrario. Con el código de anteayer el listón se habría quedado en 80. Con
el de hoy exigió 90 y bloqueó **45 evaluaciones (12:35–13:53, ~12 tandas)** con score **85**, en
las que solo fallaba `macd_cruce_pendiente`. El otro `SL` (10:35) coincidía de signo (−$160
oficial / −$50 sandbox). **Para el jueves:** es evidencia fresca para la propuesta nº 6, ya
medida sobre `resultadoOficial`. Si el bloqueo ahorró o costó lo dice una sombra, no el embudo.

**c) Primer día de gamma POSITIVO de la semana, y la direccional pasó a crédito.** Las 16
señales fueron Bull Put (IV Rank Sigma **14** > `ivRankCredito` **10**). **No es un defecto**:
el umbral en escala Sigma es 10 desde el 09-ago (`server.js:4686`). Lo que está desactualizado
es el manual, que sigue diciendo 30, y esa deriva le toca al Secretario. `GATE_CREDITO_RIESGO`
mató 3 (19.8% a las 09:53, y 14.9% y 15.9% a las 10:20–10:21). La 19.8% quedó a 0.2 pp. n=3,
solo se anota.

**d) REVERSION — el reloj sigue decidiendo.** Hoy 4 de 5 cierres por `TIME_STOP`, 1
`PRECIO_OBJETIVO` y 0 `PRECIO_INVALIDACION`. Desde el 16-ago van **21 de 30 (70%)** por tiempo
(~26 independientes, ver a). `SIN_ALEJAMIENTO` 126, mediana **0.04%**. **12 cayeron por ENCIMA
del tope 0.30%** (hasta 0.62%), todos entre las 9:46 y las 10:01, en el estirón de apertura; 11
quedaron entre 0.08 y 0.10%. `SCORE_FAIL` 16, y en los 16 fallan `patron_confirmacion` y
`fase_weinstein` (en 4 también el compás).

**e) NEUTRAL — sin gamma negativo, el IC 0DTE llegó a las puertas finas y murió en el PIN.**
De los 19 `GATE_FAIL`: el precio quedó a **6.6–9.8 pts del call wall (máx 5)** entre las 11:19 y
las 12:59, hubo rangos de 30 min de 16–24 pts y 5 veces estuvo a menos de 10 pts del Gamma Flip.
Esa pregunta la contesta `pin-sombra`, no el embudo. El **1DTE entró a las 15:49** (put 7575/7570
· call 7715/7720, vence el 14-sep); la semana pasada fue 0 de 4.

#### Calidad del dato
- **Frescura: sana.** 289 decisiones, **100% Sigma**, mediana 23s, p90 35s, máximo 48s, **0 sobre
  120s**. Yahoo no hizo falta.
- **Sellos y libro: sanos.** Las 11 ejecuciones de hoy están selladas (`f85c9f8e` TENDENCIA,
  `024e6795` REVERSION, `df1d910e` NEUTRAL). `sinSello` sigue clavado en 127 (es julio) y
  `sinLibroDespuesDelCorte` en los mismos 4 ids. Las 2 canceladas no tienen `paperExit` porque
  nunca llenaron.
- **Se cierra la pregunta abierta desde el 27-ago:** los 5 cierres por nivel de hoy traen
  `fuenteCotizacionTPSL: spot_sigma`, con edad de 11–40s. Los 23 del legado son anteriores al
  corte.

**Para la Torre (se pasa, no se dictamina):**
- Apagón del broker 10:11–10:28 (17 min, 3 `ORDEN_RECHAZADA`, 3 setups de TENDENCIA perdidos).
- Dos aperturas atascadas y canceladas: TENDENCIA a las 09:57 y REVERSION a las 10:03.
- 7 `POSITION_CHECK_MISMATCH`: 12:03–12:04 después del TP y 12:17–12:18 después del SL.
- **Posición SPXW sin dueño de 10:33 a 11:10**: 16 bloqueos (8 TENDENCIA, 8 NEUTRAL) que el motor
  **no** mete en `paraLaTorre`. Empezó dos minutos después del primer disparo del SL de
  `38531970` (4 disparos entre 10:31 y 10:35) y se apagó con el cierre de la Reversión de las
  11:10.
- La parte de proceso del doble envío (a).

### 2026-09-10 (bis) · revisión SEMANAL del jueves, 4 a 10 sep

2.066 evaluaciones contra 2.934. ⚠️ **Las dos ventanas no se comparan en crudo**: esta tiene
**4 sesiones** (el 7-sep fue Labor Day) y la previa **4,6** — el log arranca el 28-ago a las
**11:12 ET** porque está en el tope de 5.000 filas, así que la mañana del 28 no existe.

**Propuestas nuevas esta semana: ninguna, en ninguna familia.** Lo que sí hay es un **bug**
en TENDENCIA que además **invalida la evidencia de la propuesta nº 6 (DIR-3)**, y eso se
corrige en vez de proponer encima.

---

**a) BUG — el listón tras pérdida decide con el P&L del sandbox, no con el oficial.**
`minScoreEfectivoDireccional` (`server.js:6847`) lee `ultimo.pnl` (`ex.pnl`, el fill de
Tradier). Es justo lo que la norma de `src/pnl_oficial.js` prohíbe (*«nadie más lee `ex.pnl`
salvo para auditar la diferencia»*), y **`src/frenos.js` ya se migró a `resultadoOficial`**:
el arreglo existe a un archivo de distancia.

Sobre las **41 TENDENCIA comparables desde el 17-ago**, el signo del sandbox y el oficial
**no coinciden en 15 (37%)**:

| | n |
|---|---|
| Pérdidas reales (`resultadoOficial < 0`) | 17 |
| … que el listón **vio** | 9 |
| … que el listón **no vio** (sandbox ≥ 0 en un `SL`) | **8** |
| «Pérdidas» del sandbox que eran **ganadoras** reales (un `TP` con `pnl` negativo) | **7** |

O sea: el listón acierta a la pérdida real **la mitad de las veces**. Esta semana hubo 5
cruces de signo en 11 cierres. El que tuvo consecuencia: **09-09 12:54**, `SL` con sandbox
**+$50** y real **−$210** → el listón se quedó en 80 → **a las 13:06 entró un Bear Put con
score 85** que la regla, leída con el dato bueno, exigía 90. *(Su resultado es del Contador;
acá solo importa que la decisión se tomó con un dato inválido — por eso el parte va ROJO.)*
El 09-10 10:26 pasó lo mismo (`SL`, sandbox +$150, real −$200), sin efecto porque la familia
quedó muda desde las 10:35 (punto c).

**Al arreglarlo, la conducta de TENDENCIA cambia**: el listón empieza a disparar tras las
pérdidas que hoy no ve y deja de disparar tras ganadores. Conviene que el commit declare
`Impacto: ALTO` / `Estrategia: DIRECCIONAL`, y **no aplicar DIR-1 en la misma ventana**, o
no se sabrá qué movió el resultado.

**b) DIR-3 (propuesta nº 6) se reformula: el piso de magnitud se retira.** Toda su evidencia
salía de los importes que cita el `reason`, que son el sandbox. Con el dato oficial:

| El log decía | Real | Día |
|---|---|---|
| −$10 | **−$185** | 01-sep |
| −$125 | **−$230** | 02-sep |
| −$90 | **−$240** | 04-sep |
| −$320 | −$290 | 08-sep |
| −$25 | **−$200** | 08-sep |

Las **136 evaluaciones** que el listón bloqueó en las dos semanas vinieron **todas** después
de una pérdida real de $185 o más: **ninguna** tras un «scratch». La pérdida real más chica de
TENDENCIA desde el 17-ago es **−$120** (mediana −$210, n=17): un piso de magnitud no tendría
nada que separar. Mi premisa del 03-sep —*«una pérdida de $10 está dentro del ruido del
cruce»*— era falsa porque los $10 no existieron. Queda viva solo la pregunta de la premisa, y
debe medirse sobre `resultadoOficial`.

**c) El embudo de TENDENCIA cayó por calendario y por un silencio, no por mercado.**
`NO_PULLBACK_2M` 1.469 → 799 y filas totales 1.814 → 1.117. Descompuesto:
- Tiempo en **posición propia** (la familia calla, por diseño): **343 min** esta semana
  contra **347** la previa — idéntico.
- Una sesión menos (Labor Day).
- **205 min mudos el 09-10** (10:35 → 14:00), el `return` sin log de `server.js:6793` ya
  escalado en la diaria de hoy. Es el **único** hueco de la semana que no explica una
  posición propia: los otros siete (09-04 ×2, 09-08 ×2, 09-09 ×3) calzan minuto a minuto
  con un trade TENDENCIA abierto.
  > **RESUELTO el 2026-09-10 (decisión de Guillermo).** El gate ahora escribe
  > `POSITION_OPEN` de TENDENCIA, pero **no cada ciclo**: una fila al empezar el bloqueo y
  > otra cada 5 min, con `bloqueadaDesde` y `ciclosDesdeUltimaFila` en el snapshot. Al
  > contar filas de esta etapa, **una fila = hasta 10 ciclos de 30s**; la duración real se
  > lee del snapshot, no del conteo.

Como proporción de las filas de la familia, `NO_PULLBACK_2M` bajó de **81%** a **72%** y
`SCORE_FAIL` de 11,2% a 8,5%. `SIGNAL_BUILT` 27 → 51 **no es más señal**: 28 de los 51 son
reconstrucciones de la misma señal tras un `ORDEN_RECHAZADA` del broker, ciclo tras ciclo.

**d) REVERSION produce las mismas señales que la semana pasada; el resto era reintento.**
`SIGNAL_BUILT` 63 → 22 parece un desplome, pero sin las reconstrucciones tras rechazo quedan
**8 → 9**. Plano. `NO_STRIKES` 44 → 9 acompaña a los rechazos (55 → 13).

**e) REVERSION — por qué NO se propone, con número.**
- **Banda (REV-3):** 596 `SIN_ALEJAMIENTO`, mediana **0,03%**, p90 **0,07%**, contra un piso
  de **0,10%**. Solo 52 (8,7%) llegan a 0,08%. El mercado no se estiró; bajar la puerta sería
  no tener puerta. Misma lectura que el 27-ago.
- **Score (REV-4):** 66 `SCORE_FAIL`, y en **61** fallan **los tres** checks vivos a la vez
  (patrón + fase 5m + compás); en los otros 5 pasa solo el compás. `patron_confirmacion`
  falló **66 de 66**. Es la pregunta de REV-4, que **ya tiene instrumento**
  (`reversion-sombra.porCheck`): no se duplica.
- **Salida:** `TIME_STOP` **17 de 25** cierres desde el 16-ago (6 de 9 esta semana),
  `PRECIO_INVALIDACION` **0**. Es la hipótesis de la diaria (c): con el ancla en 5m el reloj
  decide. **n=25, bajo 30.** Se anota, no se propone.

**f) NEUTRAL — por qué NO se propone.** **0 señales en la semana.** `GATE_FAIL` 66: **57**
«Gamma régimen NEGATIVO», 7 buffer del Gamma Flip, 2 sin PIN. El **1DTE no entró ningún día
(4 de 4 `GATE_FAIL`)**, que es la única condición que el usuario dejó viva en MODO CAPTURA. Es
régimen, no calibración. `POSITION_OPEN` 55 → 82: 54 son posiciones direccionales (bloqueo
por diseño) y 28 la posición sin dueño del 09-10 (Torre).

**g) Observación para la sugerencia 5, no propuesta (n=11).** Los 11 TENDENCIA cerrados de la
semana fueron **todos bajistas y de débito**. Con aire al Put Wall **≥19 pts: 3 de 3 `TP`**;
con menos de 13 pts: **1 de 8**. El veto en sombra (que compara aire contra los puntos del TP)
dijo «vetaría» en 3: 2 `SL` y 1 `TP`. Una semana, un régimen, 11 trades: no es evidencia, es
dónde mirar cuando el Auditor tenga muestra.

---

#### Calidad del dato

- **Frescura: sana.** Mediana **19s** (previa 16s), p90 **35s**, máximo 171s. **5 de 1.048**
  sobre 120s (0,5%, igual que la previa), **las 5 de Sigma y las 5 de REVERSION**. Una sola
  decidió algo: la entrada del 09-10 10:24 con **132s**, dentro del límite de 180 del sistema.
  Yahoo cayó de 17% a **11%** de las lecturas: menos failover que la semana pasada.
- **Sellos: sanos.** Las **23 ejecuciones de la ventana, selladas las 23**. El «127 sin sello»
  es julio. El chequeo sigue sin acotarse a la ventana (anotado el 03-sep).
- **Libro propio:** los mismos 4 ids de siempre; ninguno nuevo. Las 3 `ORDEN_ATASCADA` del
  09-10 no tienen `paperExit` porque nunca llenaron: no es hueco.
- **Campos por nivel de precio:** `TIME_STOP` 17/17 y `PRECIO_OBJETIVO` 6/6 siguen naciendo
  sin fuente/edad de cotización (**9 nuevos esta semana**). La pregunta del 27-ago —sellar el
  spot que decidió la salida, o eximir esos motivos— sigue sin decidir.
- **La comparativa semanal sigue truncada** por el tope de 5.000 filas (arranca el 28-ago
  11:12 ET). Anotado el 27-ago; sin cambio.

**Para la Torre (se pasa, no se dictamina):** 41 órdenes rechazadas (`Tradier API 500`: 28
TENDENCIA, 13 REVERSION), 3 apagones con inicio y fin registrados, 25
`POSITION_CHECK_MISMATCH` (23 TENDENCIA, 2 NEUTRAL), 3 `ORDEN_ATASCADA_SIN_LLENAR` seguidas el
09-10 10:06–10:08, y la posición SPXW sin dueño del 09-10 10:40–12:55 (28 bloqueos de NEUTRAL
y, por el `return` mudo, 205 min de TENDENCIA).

### 2026-09-10 · corrida diaria, 316 evaluaciones

**a) La caída del embudo de TENDENCIA no es mercado: la familia estuvo 3h15m sin evaluar y sin
dejar rastro.** `NO_PULLBACK_2M` **119 → 58**, `SIGNAL_BUILT` **18 → 6**, evaluaciones totales
**435 → 316**. La última línea de TENDENCIA en el log es de las **10:44 ET**; de ahí a las 14:00
(fin de su ventana) hay **cero**. Ayer registró todas las horas hasta las 13h. En paralelo,
NEUTRAL anotó **28 veces** entre 10:40 y 12:55 *«Tradier reporta una posición SPXW que no
corresponde a ninguna pata de una Reversión abierta»*. Es el mismo chequeo
(`todoLoAbiertoConvive`) en las dos familias, pero la direccional sale por
`server.js:6779` con un `return` **mudo** — NEUTRAL escribe `POSITION_OPEN`, TENDENCIA no escribe
nada. **Es un defecto de instrumento (bug), no un ajuste**: una decisión que el embudo no puede
ver, y hoy se comió la mitad del día. No se sabe qué habría hecho la direccional en esas horas,
y ese es el problema.

**b) El pin del día explica el tramo de las 11 a las 13, y NEUTRAL no pudo verlo.** De 11:00 a
13:00, **117 de 120** evaluaciones de REVERSION fueron `SIN_ALEJAMIENTO` con alejamiento
**0% / 0.01% / 0.03%**: precio pegado a la SMA8, que es el pin del 10-sep que ya registró el
detector en sombra (`025486f`). El IC estaba bloqueado por la posición de (a), pero **muy
probablemente no costó nada**: los **7 de 7** `GATE_FAIL` que sí corrieron (10:00–10:35 y 15:48)
dieron «Gamma régimen NEGATIVO», quinto día seguido.

**c) REVERSION — anotación para el jueves: el time stop se volvió el stop de facto.** Desde el
16-ago, **25 cierres, los 25 con `stopTimeframe: 5m`**: `TIME_STOP` **17 (68%)**, `PRECIO_OBJETIVO`
**6 (24%)**, `MANUAL_FORZADO` 2, y `PRECIO_INVALIDACION` **0**. Hoy 2 de 3 por tiempo. Antes del
cambio a 5m el reparto era 77% invalidación / 22% objetivo: **los aciertos por objetivo no
subieron (22% → 24%); lo que antes era stop por ruido ahora es stop por reloj.** Hipótesis, no
dato: con `stopMinPts` 20 y el ancla en 5m, en un hold de 2–10 min el stop por precio casi no
puede alcanzarse, y `maxCandlesTimeStop` decide la salida. Muestra **23 automáticas, bajo 30**:
no alcanza para proponer. El resultado en plata de esos cierres es del Contador.

**d) Veto de muro en sombra (solo BEARISH): hoy 0 de 2 en trades reales.** Seis evaluaciones,
tres «vetaría». La de las **09:50** decía *«solo hay 1.71 pts hasta el Put Wall (7600)»* y esa
entrada tocó **TP en 6 minutos** atravesando el muro. La de las **10:16** pasó con 2.82 pts de
margen (Put Wall ya en **7575**) y cerró por **SL**. El muro se corrió **25 puntos en 16
minutos** con gamma negativo. n=2, no concluye nada; queda para cruzar con la sugerencia 5 el
jueves: en régimen negativo el muro se mueve con el precio y la distancia al momento de
entrar puede no describir nada.

**e) Frescura: primer hueco de Sigma de la semana, con el failover funcionando.** Sigma
mediana **30.5s** (ayer 19.0s), 4 lecturas de **121–132s** entre 10:14 y 10:58, y de **10:58 a
~12:00 las 60 decisiones salieron de Yahoo** (mediana 4s); mixto hasta el cierre de ventana. Coincide
con el daemon muriendo y reviviendo (`a748885`, de la Torre). Mediana global **10s**, p90 41s,
**4 de 187 sobre 120s** (ayer 0 de 252). Una sola de las cuatro decidió algo: la **entrada de
REVERSION de las 10:24** (bear call 7600/7610) se armó con spot Sigma de **132s**. Está dentro del
`MAX_EDAD_SIGMA_SPOT_SEG` de 180 del sistema, así que el dato **era válido** y el día no es rojo.
Anotación para el jueves: el umbral de calidad del motor (120s) y el del sistema (180s) no
coinciden, y para una familia con hold de 2–10 min 132s es una fracción grande del trade. n=1.

**f) Sellos y libro, sanos por quinto día.** `sinSello` clavado en **127** con el denominador
**236 → 241**: los **5 cierres nuevos entraron sellados**. `sinLibroDespuesDelCorte` en los mismos
4 ids de siempre. Los campos `edadCotizacionTPSLSeg`/`fuenteCotizacionTPSL` siguen naciendo
vacíos en los cierres por nivel (`TIME_STOP` 15 → 17, `PRECIO_OBJETIVO` 5 → 6) — la pregunta de
ayer (i) sigue abierta, no se repite el argumento.

**g) Confirmado que no es defecto:** el «mínimo 37.8%» del `SCORE_FAIL` es el listón reescalado
(anotación de ayer, a), y hoy apareció por primera vez un score distinto de 0: **33.3%** (5 de
14). Se corta la serie de «0.0% en el 100% de los `SCORE_FAIL`» del 09-sep (b).

**Para la Torre (se pasa, no se dictamina):** la posición SPXW que el broker reportó sin dueño
de 10:40 a 12:55 apareció entre las 10:35 y las 10:40, justo después del `TIME_STOP` de la
Reversión de las 10:23 (cerrada 10:36); no hay ningún IC 1DTE en el registro que la explique.
Tres aperturas de TENDENCIA a las **10:06, 10:07 y 10:08** terminaron `ORDEN_ATASCADA_SIN_LLENAR`
en el mismo minuto, y cada cancelación liberó el gate para la siguiente. Apagón del broker
09:47–09:51 (2 setups de REVERSION perdidos) y 2 `POSITION_CHECK_MISMATCH` a las 09:57, tras
el TP de las 09:56.

### 2026-09-09 · corrida diaria, 435 evaluaciones

**a) Queda cerrada la pregunta (i) de ayer: el «37.8%» no es un segundo listón, es el listón
reescalado — y la aritmética delata que la canasta puntuable de REVERSION tiene tres checks.**
`GET /api/spx/config` de hoy devuelve `minScore: 72`, `weights.alejamiento_sma8: 55`,
`regimen_gex: 0`, `rsi: 0`, `patron_confirmacion: 20`, `fase_weinstein: 10`,
`compas_medias_5m: 15`, con `alejamientoEsPuerta: true`. Con el reescalado de
`src/spx_indicators.js:669` —`(minScoreBase − pesoEnPuertas) / totalWeight × 100`— eso da
**(72 − 55) / 45 × 100 = 37.78 → 37.8%**, exacto. No hay dos números para el mismo listón:
hay uno, medido sobre la canasta que de verdad se puntúa. **La pregunta de ayer se responde
sola y no necesita decisión.**

Lo que la misma cuenta deja a la vista sí importa: la canasta son **45 puntos repartidos en
tres checks vivos** (patrón 20, Fase Weinstein 5m 10, compás 15), porque `regimen_gex` y `rsi`
pesan **0**. El listón de 37.8% son **17 de esos 45 puntos**.

**b) Cuarto día de mercado seguido en que el score de REVERSION da 0.0% clavado en el 100% de
los `SCORE_FAIL`.** Serie: **15/15 · 15/15 · 13/13 · 24/24 hoy** — 67 evaluaciones, ni una con
score distinto de cero. Con la canasta de (a), un 0.0% exige que **los tres** checks vivos
fallen a la vez, todas las veces. No se está midiendo un mercado malo: se está midiendo un
gate que, en el momento en que el alejamiento abre la puerta, nunca encuentra nada que
puntuar. **Eje de la eventual propuesta del jueves: cuál de los tres checks se puede medir por
separado**, no mover el 37.8%. Mover el listón sobre una suma que siempre es 0 no cambia nada.

⚠️ Esto **no reabre** la deriva anotada ayer en (h) —`minScore` 72 en producción contra 75 en
el bloque `parametros-vigentes-reversion` de CLAUDE.md, y `regimen_gex: 0` contra el «resta su
10%» del manual— que sigue viva y sigue siendo cotejo del **Secretario**. Se cruza acá solo
porque el peso 0 del GEX es lo que deja la canasta en tres checks: con `requiereGammaPositivo:
false`, el gamma **ni veta ni puntúa**, que es exactamente el «factor inerte» que el comentario
de `src/spx_indicators.js:486` (2026-08-20) da por corregido en el código. El código lo
corrigió; la config de producción lo devolvió a cero por otra puerta.

**c) `targetDelta: 0.5` de producción explica los 2 `NO_STRIKES` y los cierra como lectura
consistente.** El log dice *«No se encontraron strikes con delta 0.5»* y la config de REVERSION
pide delta 0.5. No es un error de lectura del embudo. Queda dicho para que el jueves no se
gaste tiempo persiguiéndolo (el 2026-09-02 se anotó como posible cadena degradada).

**d) TENDENCIA no murió hoy en ningún filtro nuestro: murió en el broker.** `SCORE_FAIL` pasó
de **54 a 0** — todo lo que superó el pullback pasó el score, sin una sola muerte por listón
(ayer las 54 eran el listón elevado a 90 tras el cierre en −$320). De **18 `SIGNAL_BUILT`,
11 terminaron en `ORDEN_RECHAZADA`: 61%**, clavado sobre el 59% medido en la gotcha 11. El
embudo de la familia hoy no habla de la señal, habla de la disponibilidad del sandbox.

**e) `SIN_ALEJAMIENTO` sigue siendo el primer asesino del sistema entero —144 de 435, el 33%—
pero hoy el estiramiento cambió de signo, no de tamaño.** Los tres valores más frecuentes son
**+0.03%, +0.02% y +0.06%** (ayer **−0.02%, −0.01%, −0.04%**): misma magnitud, lado opuesto.
⚠️ Igual que el 25-ago, **esto no es evidencia a favor de bajar la banda**: con el piso en
0.10%, un top-3 que llega a 0.06% no está muriendo por centésimas, está lejos del borde.

**f) `POSITION_OPEN` de REVERSION aparece por primera vez en la semana: 0 → 20**, y en paralelo
el de NEUTRAL sube **16 → 28**. Es el efecto colateral documentado, ahora con número: mientras
REVERSION tuvo posición, el IC y el direccional vieron el SPXW abierto y se pausaron solos.
No es un defecto, es la asimetría de exclusividad funcionando; se anota porque explica por qué
NEUTRAL evaluó menos y no hay que buscarle otra causa.

**g) NEUTRAL: cuarto día apagada por régimen, no por calibración.** **9 de 9** `GATE_FAIL` por
«Gamma régimen NEGATIVO». Nada que proponer mientras el GEX no gire.

**h) El sello sigue sano por cuarto día y el titular del parte sigue engañando.** `sinSello`
clavado en **127** mientras el denominador subió **230 → 236**: **los 6 cierres nuevos entraron
todos sellados**. `sinLibroDespuesDelCorte` sigue en los **mismos 4 ids** desde el 07-sep, sin
crecer — son los ya explicados (3 `MANUAL_FORZADO` + 1 TP del 26-ago).

**i) Lo que sí sigue produciendo huecos nuevos: `edadCotizacionTPSLSeg` y `fuenteCotizacionTPSL`.**
`TIME_STOP` **14/14 → 15/15** y `PRECIO_OBJETIVO` **4/4 → 5/5**: los dos cierres nuevos del día
volvieron a nacer sin instrumentar. Es la misma corrección escalada el 28-ago y reconfirmada el
02-sep (g), sin cambio. Lo que agrega hoy es el **patrón completo**: los tres motivos que
pierden los campos —`TIME_STOP`, `PRECIO_OBJETIVO`, `CIERRE_1DTE_HORA_TOPE`— son exactamente
los cierres que **no se deciden con la cotización de las patas** (REVERSION sale por nivel del
SPX, el 1DTE por reloj). El campo falta porque no hay cotización que sellar. Eso deja dos
salidas, y es la anotación para el jueves: **o el motor exime esos motivos** (y deja de pintar
ámbar para siempre por un campo que no aplica), **o esos cierres sellan la fuente y la edad
del spot que sí disparó la salida** — que es justo el dato que permitiría saber si un
`TIME_STOP` se disparó con precio fresco. La segunda es la que agrega información.

**j) Frescura: la mejor lectura desde que se vigila, y sin failover.** **252 lecturas, las 252
de Sigma**, mediana **19.0s**, p90 **33s**, máximo **85s**, **0 sobre el umbral de 120s**. Ayer
fueron 358 con 18 caídas a Yahoo, 1 sobre umbral y máximo 171s. El daemon no dejó un solo hueco
en toda la sesión, así que el spot y los muros viajaron coherentes todo el día — el costo que
se midió el 02-sep (muros congelados durante las ventanas de Yahoo) hoy no existió.

### 2026-09-08 · corrida diaria, 658 evaluaciones

**a) El día produjo la mejor cosecha de señales de la semana y no dejó ni una muestra.**
`SIGNAL_BUILT` **21** en TENDENCIA (6 el viernes, ×3,5) y **8** en REVERSION (4 el viernes).
De esas **29 señales, 25 murieron en el broker** con `Tradier API 500` — 17 de TENDENCIA y 8
de REVERSION, o sea **las 8 de Reversión, todas**. `APAGON_BROKER_INICIO` disparó a los 2
rechazos seguidos y quedó registrado su `_FIN`.

El rechazo es de la Torre y no lo dictamino. Lo que sí es mío es la consecuencia analítica, y
conviene dejarla escrita antes del jueves: **el 08-sep no aporta evidencia utilizable a
ninguna propuesta**. Las 29 señales no llegaron al mercado, así que no hay resultado que
atribuirles ni al score, ni al veto de muro, ni a la banda de alejamiento. Para efectos de
muestra, hoy cuenta como día perdido — con la máquina de señales funcionando.

**b) El hallazgo del día: el listón tras pérdida fue el ÚNICO motivo de rechazo por score en
TENDENCIA, y lo activó un trade de −$25.**

Los tres motivos de `SCORE_FAIL` suman **54 de 54** y los tres citan «mínimo 90%»: **no hubo
ni un solo rechazo contra el listón normal de 80.**

| score | bloqueados | escalado por |
|---|---|---|
| **85%** | 21 | «el trade anterior de hoy cerró en **$-25**» |
| **85%** | 20 | «el trade anterior de hoy cerró en $-320» |
| 65% | 13 | «el trade anterior de hoy cerró en $-320» |

**41 de 54 evaluaciones puntuaron 85% — todas habrían pasado el listón normal de 80.** Y 21
de ellas se perdieron por una pérdida previa de **veinticinco dólares**, que es exactamente el
caso que describe la pendiente **nº 6** («El listón tras pérdida no mira el tamaño de la
pérdida»). Es el número más grande que ha dado esa pendiente hasta ahora: 22/24 el 02-sep,
14/41 el 04-sep, **41/54 hoy**.

*(Los importes salen de la propia cadena de motivo del embudo, no de un P&L calculado por mí:
el resultado del día es del Contador.)*

⚠️ **Y desmiente, para esta muestra, la nota de CLAUDE.md que dice que subir el listón «casi
no muerde».** Esa nota se apoya en que los scores de TENDENCIA se apilan en 90 y 100, sin masa
entre medio. Hoy hubo **41 evaluaciones apiladas en 85**, justo debajo del listón escalado.
Muerde, y mucho. Anotado para revisar la afirmación, no para cambiar nada.

**c) REVERSION: el día no ofreció el setup, y eso es distinto de que un filtro lo matara.**
`SIN_ALEJAMIENTO` **143 → 172 (+20%)**, y los tres motivos más repetidos son todos **negativos
y minúsculos**: −0,02% (20), −0,01% (18), −0,04% (18). A 7.700 puntos, 0,02% son **1,5
puntos**: el precio pasó la sesión pegado a la SMA8 de 5m. El viernes la dispersión al menos
tenía signo mixto (+0,04 / +0,03 / −0,03).

No es un umbral mal puesto — es un mercado que no se alejó. Distinto del 03 y 04-sep, donde el
cuello de botella era el score. Conviene no mezclar los dos en la lectura semanal: `SIN_ALEJAMIENTO`
y `SCORE_FAIL` de REVERSION cuentan historias opuestas sobre si la banda está bien calibrada.

**d) Se repite la bimodalidad del score de Reversión: pasa, o da 0% exacto.** De las **21**
evaluaciones que cruzaron la puerta de alejamiento, **13 puntuaron 0%** contra el listón
reescalado de 37,8% y 8 construyeron señal. **Ninguna quedó en el medio.** El viernes, 15 de
19 con el mismo patrón. Con los pesos corruptos (abajo) solo quedan tres checks vivos —patrón
20, fase 10, compás 15— así que un 0% es «los tres fallaron a la vez». La distribución no
tiene interior: el score de Reversión hoy no gradúa nada, decide en bloque.

**e) El defecto escalado el 03-sep va por su SEXTA sesión sin tocar.** Verificado hoy contra
`GET /api/spx/config` de producción:

```
smaReversion.weights = { alejamiento_sma8: 55, patron_confirmacion: 20, rsi: 0,
                         fase_weinstein: 10, regimen_gex: 0, compas_medias_5m: 15 }
smaReversion.minScore = 72
```

Sin cambios desde el 03-sep. El listón efectivo sigue siendo (72−55)/45×100 = **37,8%**, que
es lo que citan los 13 `SCORE_FAIL` de hoy — el reescalado funciona, los insumos no.

Y hoy volvió a tener consecuencia: **el GEX estuvo negativo toda la sesión** —21 de 21
`GATE_FAIL` de NEUTRAL fueron «Gamma régimen NEGATIVO», y NEUTRAL no construyó ni una señal—
mientras `regimen_gex` pesaba **0** en cada entrada de Reversión evaluada. La decisión
explícita del usuario es *«que le baje puntos pero que no anule la entrada»*, y lleva seis
sesiones sin bajar ningún punto. Tercera sesión consecutiva en que el gamma tenía algo que
decir y el peso lo dejó mudo. **No es propuesta: es un defecto ya escalado que sigue abierto.**

**f) El marco de 15m sostuvo fase todo el día.** `NO_PULLBACK_2M` cayó 351 → **271**, y el
motivo «Marco 15m sin Fase 2 ni Fase 4» —45 casos el viernes— **desaparece del top de hoy**:
los tres motivos más repetidos son todos distancia a la EMA10 fuera de rango. O sea que la
puerta de fase estuvo abierta casi toda la sesión y lo que filtró fue el timing del pullback.
Explica la triplicación de `SIGNAL_BUILT`.

**g) El veto de muro sombra evaluó las 21 señales, y las tres muestreadas son bajistas contra
el mismo muro.** `VETO_MURO_SOMBRA` = `SIGNAL_BUILT` = `IMPULSO` = 21: todas pasaron por la
etapa. Las tres razones muestreadas citan el **Put Wall en 7680** con el TP inalcanzable antes
del muro (exige 5,76 pts y hay 5,53; exige 6,41 y hay 2,43; exige 8,01 y hay 3,07). Cuadra con
que el veto solo marca en BEARISH: sesión bajista presionando contra un put wall que quedaba a
pocos puntos por debajo. Es sombra —marca, no bloquea— y con 17 de 21 rechazadas por el broker
la comparación de hoy no va a servir para calificarlo. Anotado por el patrón, no por el número.

**h) Sin novedad, ya explicado el 04 y el 07-sep.** Los 127 «sin sello» siguen en 127 con el
denominador en **230** (228 el viernes): los 2 cierres nuevos salieron sellados, cobertura
100% desde el 04-ago. Los 4 «sin libro propio» son **los mismos 4 ids por novena sesión**,
ninguno nuevo desde el 27-ago. Y `camposFaltantes` viene **idéntico al del viernes, campo por
campo** (`TIME_STOP` sigue en 14, `PRECIO_OBJETIVO` en 4) — lo cual, leído al derecho, dice
que **Reversión no cerró nada hoy**, coherente con que sus 8 señales murieran en el broker.

**i) Confirmado: el guard de feriado aguantó su primer examen.** El 07-sep (Labor Day) dio
**0 evaluaciones y 0 muestras de spot**. Es el primer feriado desde que los siete guards se
unificaron contra `src/calendario_nyse` el 06-sep (gotcha 12), y era exactamente el día que la
nota de CLAUDE.md señalaba como el que iba a correr mal. No corrió. Sin acción.

### 2026-09-07 · corrida diaria, 0 evaluaciones (Labor Day — sin mercado)

Día feriado (`calendario_nyse.motivoCierre()` → `feriado`). **Cero evaluaciones, cero
muestras de spot: hoy no se decidió nada.** Los contadores de calidad no son ventaneados
—`camposFaltantes`, `sinSello` y `sinLibro` se calculan sobre *todos* los cierres desde el
corte del 16-ago— así que el parte repite el de ayer campo por campo. El ámbar de hoy es
arrastre, no un hecho del día.

**a) El cambio de stop a 5m no hizo lo que la sombra predijo. Es para el Auditor, no para mí.**

La entrada de *Aplicadas* («Reversión — el stop se valida en 5m», 2026-08-05) proyectó, sobre
la réplica de 69 trades: cierres por objetivo **20% → 36%**, stops **78% → 59%**. Separando la
muestra viva por `stopTimeframe`, que es justo para lo que se grabó ese campo:

| cierre | 2m (n=69, 15-jul a 5-ago) | 5m (n=24, 6-ago a 4-sep) | la sombra decía |
|---|---|---|---|
| `PRECIO_INVALIDACION` | 53 (**77%**) | 2 (**8%**) | 59% |
| `PRECIO_OBJETIVO` | 15 (**22%**) | 6 (**25%**) | **36%** |
| `TIME_STOP` | 1 (**1%**) | 14 (**58%**) | — |
| `MANUAL_FORZADO` | 0 | 2 (8%) | — |

El stop ancho hizo su trabajo —dejó de comerse el ruido, 77% → 8%— pero **la tasa de aciertos
no se movió: 22% → 25%, no el 36% proyectado.** Los 55 puntos que salieron del stop no fueron
al objetivo, fueron al **time stop**. La lectura es que el stop de 2m no estaba matando trades
que iban a llegar a la SMA8: estaba matando trades que no iban a ninguna parte, y que ahora
mueren por reloj en vez de por precio.

⚠️ **Consecuencia que nadie ha mirado:** `maxCandlesTimeStop` gobierna hoy el **58%** de las
salidas de Reversión, y se calibró cuando disparaba el **1%**. Es un parámetro que pasó de
dormido a dominante sin que se lo volviera a examinar.

**No dictamino esto.** Es la validación posterior de un cambio ya aplicado — paso 4 del
Auditor, y yo no valido. Lo que dejo es el número y la muestra: **n=24, faltan 6 para las 30**.
La variable que la propia entrada mandó vigilar (la pérdida media, $39) es del Contador.

**b) El titular «127 de 228 sin sello» engaña, y conviene arreglar cómo se dice.**
Los 127 sin `algoVersion.huella` son un bloque **cerrado**: van del 2026-07-07 al **2026-08-03**
y no crece. Desde el **2026-08-04** hay 101 cierres y **los 101 están sellados — cobertura
100%**. Como el denominador es acumulado, el ratio va a "mejorar" solo con el tiempo sin que
nada cambie, y a la inversa nunca puede bajar de 127. Para Thursday: ¿el motor debería reportar
sellos **desde el corte** en vez de sobre el histórico completo? Hoy mide una deuda histórica
congelada y la presenta como salud corriente.

**c) `edadCotizacionTPSLSeg`/`fuenteCotizacionTPSL` al 100% en tres motivos: no es un bug.**
Faltan en 14/14 `TIME_STOP`, 4/4 `PRECIO_OBJETIVO` y 1/1 `CIERRE_1DTE_HORA_TOPE`. Verificado en
código: los dos campos se escriben **solo** en los dos sitios que cotizan patas para decidir
(`server.js:9729` en el monitor de IC, `server.js:10422` en el direccional). Los tres motivos
deciden por otra vía — Reversión cierra por **nivel de precio del SPX** (`server.js:11772-11776`,
no toca cotizaciones de patas) y el corte 1DTE por **hora**, resuelto antes del bloque de
cotización, que está guardado por `if (!cerrarPor)`. O sea: no se perdió el dato, **no hay dato
que perder**.

Pero *«no aplica»* y *«se perdió»* se ven idénticos —los dos son `null`— y es el mismo modo de
falla que ya mordió dos veces en este proyecto (el `ivRank` que caía a 30 en silencio; el `null`
vs `[]` del calendario económico). Hoy el motor los va a marcar al 100% para siempre, y esa
alarma permanente es justo la que va a tapar una ausencia real cuando aparezca. Anotado como
**ajuste del instrumento**, no de la estrategia.

**d) Los 4 cierres sin libro propio siguen siendo los mismos 4, y ya llevan 8 sesiones.**
`tex-1786736895624` y `tex-1786988187631` (17-ago), `tex-1787240711305` (20-ago),
`tex-1787774500000` (27-ago). Tres son `MANUAL_FORZADO` —cerrados fuera de los monitores, sin
libro por definición— y el cuarto es un TP de NEUTRAL del 27-ago con
`paperPnl.motivo: "apertura sin marca: sin dato"`. **No hay ninguno nuevo desde el 27-ago.**

Detalle menor pero real: dos traen `paperPnl.confiable = false` con su motivo y los otros dos
`confiable = null` sin motivo — *evaluado y rechazado* contra *nunca evaluado*. El motor los
cuenta igual (`not (...).get("confiable")`), así que la distinción se pierde.

**e) Frescura del spot: sana, pero la fuente primaria fue minoría un día de esta semana.**
Nada que reprochar en las edades —medianas de 5 a 21 s contra un umbral de 120, y `sobreUmbral`
de 0 a 7 sobre cientos de muestras—. Lo que sí conviene mirar es **quién sirvió el precio**:

| | sigma (plan A) | yahoo (plan B) |
|---|---|---|
| 01-sep | 291 (96%) | 13 |
| **02-sep** | **88 (29%)** | **218 (71%)** |
| 03-sep | 1135 (83%) | 232 |
| 04-sep | 251 (100%) | 0 |

El 02-sep el respaldo decidió 7 de cada 10 veces. El respaldo fue *más fresco* que la primaria
(mediana 2 s contra 19,5 s), así que no hubo daño — pero significa que el daemon de Sigma estuvo
degradado la mayor parte de esa sesión, y con él los muros. La degradación de Sigma es de la
Torre; que el precio de decisión cambie de fuente es mío, y queda registrado.

**f) Defecto cosmético del propio motor.** Con cero muestras, el parte imprime
`frescura mediana Nones (p90 Nones)` — el `None` de Python interpolado en el texto
(`scripts/calidad_datos.py`). Solo asoma en días sin mercado. Y en un feriado el estado debería
decir *«día sin mercado»* en vez de ámbar sobre contadores acumulados.

### 2026-09-04 · corrida diaria, 657 evaluaciones

**a) El defecto escalado ayer sigue vivo, y hoy fue el día en que más costaba tenerlo.**
`GET /api/spx/config` de producción, leído hoy, sigue trayendo `weights.regimen_gex: 0`,
`minScore: 72` y `weights.alejamiento_sma8: 55`. Nada se movió desde la escalada del 03-sep.

Hoy se pudo cerrar la aritmética al decimal, que ayer quedó estimada. Con los pesos de
producción y `alejamientoEsPuerta: true`:

| | |
|---|---|
| `pesoEnPuertas` | 55 (alejamiento, sale del score por ser puerta) |
| `totalWeight` | 20 patrón + 0 rsi + 10 fase + 0 gex + 15 compás = **45** |
| listón efectivo | (72 − 55) / 45 × 100 = **37,8%** |

Cuadra exacto con los **15 de 15** `SCORE_FAIL` de REVERSION del día, que citan «mínimo
37.8%». El reescalado funciona como está documentado; lo que está mal son los insumos.

**El score de REVERSION corre hoy sobre tres checks vivos, no seis.** `rsi` y `regimen_gex`
pesan 0: no vetan y no puntúan. Quedan patrón (20), fase Weinstein 5m (10) y compás (15), y
hacen falta 17 de 45 puntos — o sea que **el patrón de confirmación solo alcanza, y fase +
compás juntos también, pero ninguno de los dos por separado**. Los 15 fallos del día dieron
**0% exacto**: los tres checks fallaron a la vez. No es un fallo por poco, es un setup sin
una sola pata de evidencia.

⚠️ **Y el gamma sí tenía algo que decir hoy.** El GEX volvió a negativo después de la única
sesión limpia de la semana: «Gamma régimen NEGATIVO» fue **20 de 29** `GATE_FAIL` de NEUTRAL,
contra **0 de 39 ayer**. Serie completa: 22 (vie 28) → 37 (lun 31) → 34 (mar 01) → 4 (mié 02)
→ 0 (jue 03) → **20 (vie 04)**. Encima el precio pasó parte de la sesión pegado al Gamma Flip
(7728,05 vs 7723 y 7727,11 vs 7724, ambos dentro del buffer de 10 pts). En un día así el
check `regimen_gex` debía estar restando su 0,5 del peso a cada entrada de Reversión —
la decisión explícita del usuario es *«que le baje puntos pero que no anule la entrada»*— y
restó **nada**, porque su peso es 0. NEUTRAL, en cambio, sí quedó apagada por el mismo GEX:
0 señales construidas.

**b) El canario confirma por qué esto salió por casualidad y no por chequeo.**
`ESPERADO_REVERSION` (en `chequeo_salud_estrategias.py`, leído vía `scripts/deriva.py`)
vigila exactamente 8 parámetros: `targetDelta`, `spreadWidth`, `stopMinPts`, `earlyExitPct`,
`alejamientoEsPuerta`, `requiereGammaPositivo`, `extBandMinPct`, `extBandMaxPct`. **Ni
`minScore` ni los `weights` están en la lista** — y son justo los dos que determinan el listón
efectivo. Los 4 que sí vigila coinciden con producción sin excepción. El canario no falló:
está mirando a otro lado.

**c) Las evaluaciones se recuperaron, pero el `SCORE_FAIL` de TENDENCIA cambió de
naturaleza.** 652 (mié) → 354 (jue, cupo de posición ocupado) → **657 hoy**: el cupo se
liberó y la familia volvió a evaluar normal. Pero `SCORE_FAIL` casi se dobló contra el
miércoles (24 → **41**), y no es el mismo fenómeno:

| | mié 02-sep | vie 04-sep |
|---|---|---|
| bloqueados por el listón subido a 90 tras pérdida previa | **22 de 24** (todos con score 85) | **14 de 41** (score 55) |
| bloqueados por el listón normal de 80 | 2 | **26** (scores 70 y 60) |

El miércoles el binding constraint era la regla de escalamiento por pérdida: 22 señales de
**85%** que habrían pasado el 80 normal. Hoy la mayoría son señales genuinamente flojas
(70%, 60%) contra el listón sin subir. Son dos causas distintas con el mismo nombre en el
log, y promediarlas en cualquier lectura semanal de «qué tan duro está el score» las mezcla.

**d) Día de fuente única para el spot: 251 de 251 lecturas desde Sigma, 0 de Yahoo.** La
frescura fue la mejor de la semana —mediana 20s, p90 35s, máx 97s, **0 sobre el umbral de
120s**, contra 4 el miércoles y 7 en la semana— pero conviene anotar la otra cara: el diseño
de `precioSPXFresco()` se apoya en que las fuentes se contradigan entre sí, y hoy no hubo
ninguna segunda fuente. Frescura no es exactitud: si Sigma hubiera derivado, nada lo habría
señalado. El miércoles la mezcla fue Yahoo 218 / Sigma 88. **Observación, no defecto** — no
hay ningún indicio de que Sigma haya estado mal hoy.

**e) `edadCotizacionTPSLSeg` y `fuenteCotizacionTPSL`: confirmado que es estructural, y por
qué importa igual.** Faltan en el 100% de `TIME_STOP` (14/14), `PRECIO_OBJETIVO` (4/4) y
`CIERRE_1DTE_HORA_TOPE` (1/1). Verificado en código: los únicos que escriben esos dos campos
son `checkIronCondorTPSLImpl` (`server.js:9376`) y `checkDirectionalTPSLImpl`
(`server.js:10069`). `checkAlejamientoSMATPSL` **no los escribe nunca**, y es correcto que no
lo haga: cierra por nivel de precio del SPX, no cotizando las patas, así que no hay
cotización cuya edad registrar. No es una escritura perdida.

Pero el efecto sobre la auditoría queda igual: **esas 18 salidas de Reversión no tienen
registrada la procedencia del spot que las disparó**, y CLAUDE.md advierte explícitamente que
sin precio fiable ese monitor se queda sin TP, sin SL y sin time-stop. Hoy la frescura global
fue impecable, así que no hay motivo para sospechar de ninguna — pero el día que la haya, no
hay con qué verificarlo. Lo que falta no es el campo de cotización sino **el equivalente para
un cierre por nivel**: fuente y edad del spot que gatilló. Y siguen creciendo (`TIME_STOP`
10 → 11 → 14).

**f) Sin novedad, ya explicado el 03-sep:** los 127 «sin sello» siguen clavados en 127
mientras el denominador subió 215 → 220 → **228** — los 13 cierres nuevos salieron todos
sellados, es deuda de julio congelada. Y los 4 «sin libro propio» son **los mismos 4 ids**
por tercer día. Ambos chequeos siguen sin acotarse a la ventana y siguen pintando ámbar.

### 2026-09-03 · corrida diaria, 354 evaluaciones

**a) El hallazgo del día: las evaluaciones cayeron 46% (652 → 354) y no fue porque ningún
filtro se pusiera más duro — fue porque el cupo compartido de posición SPXW estuvo ocupado
casi toda la sesión.** Reconstruido minuto a minuto, sin huecos:

| tramo ET | quién tenía el cupo | a quién dejó afuera |
|---|---|---|
| 09:45–10:30 | el **IC 1DTE de ayer** (`38156221`), cerrado a las 10:30 por `CIERRE_1DTE_HORA_TOPE` | TENDENCIA — su primer evento del día es a las **10:30**, 45 min después de abrir su ventana |
| 10:33–11:04 | direccional #1 (Bull Call 7715/7705) | NEUTRAL (`POSITION_OPEN` 10:03–11:03) |
| 11:19–11:39 | REVERSION, en su cupo propio | — (18 `POSITION_OPEN` de sí misma) |
| 11:40–13:49 | direccional #2 (Bull Call 7750/7740) | NEUTRAL (`POSITION_OPEN` 11:43–12:58) y la propia TENDENCIA |

El hueco de TENDENCIA entre **11:40:53 y 13:49:26 son 129 minutos corridos sin una sola
evaluación**, dentro de una ventana que cierra a las 14:00. Sumado a los 45 min del arranque,
la familia estuvo fuera de juego **2h54 de sus 4h15 de ventana**: 112 evaluaciones contra
**402 ayer y 490 el lunes**.

⚠️ **Y el costo se cobró justo el día en que el régimen por fin acompañaba.** NEUTRAL llevaba
cuatro sesiones apagada por «Gamma régimen NEGATIVO» (22 el vie → 37 el lun → 34 el mar → 4 el
mié) y **hoy ese motivo fue 0 de 39**: el GEX giró a positivo. El Iron Condor 0DTE tuvo su
régimen por primera vez en una semana y **29 de sus 39 evaluaciones murieron en
`POSITION_OPEN`**; solo 7 ciclos (11:09–11:39) llegaron a evaluar su propio gate, y ahí falló
el PIN (precio a 10.6–16.6 pts del muro, tope 5; rango de 30 min 42.8 pts, tope 10).

Este es el eje de la eventual propuesta del jueves, y es **nuevo**: no es un umbral mal
calibrado, es que **cuatro estrategias comparten un cupo que el broker no sabe separar por
familia**, y el 1DTE lo hereda ocupado desde la noche anterior. REVERSION ya tiene cupo propio
por decisión explícita; la pregunta abierta es si NEUTRAL debería tener el suyo, o si el 1DTE
heredado debería dejar de contar como bloqueo para el 0DTE. **No se propone hoy** — hace falta
ver si el patrón se repite, porque un solo día con dos direccionales largos puede ser
casualidad.

**b) El broker se comió las dos mejores señales de REVERSION del día.** 8 `SIGNAL_BUILT`
emparejados **uno a uno, en el mismo segundo**, con 8 `ORDEN_RECHAZADA` (HTTP 500), todos
entre las **09:53:54 y las 10:13:50**. Lo que se perdió no fue ruido: entre esos 8 estaban
**dos intentos con score 96%** (`VELA_TIBURON_MARTILLO`, 10:10 y 10:11) y **dos con score
100%** (`VELA_9`, 10:12 y 10:13), todos el mismo Bull Put 7695/7685. Las dos señales que sí
sobrevivieron (11:19 y 11:34) traían **44.4%**.

Serie de rechazos, quinto día seguido: **1 (vie 28) → 5 (lun 31) → 26 (mar 01) → 16 (mié 02) →
8 (jue 03)**. Baja, pero sigue. La causa es de la Torre de Control y se le pasó sin
dictaminar. Lo mío: **la muestra de REVERSION está sesgada por arriba** — el broker no rechaza
al azar en el tiempo, rechaza en bloques, y hoy el bloque cayó encima de los scores más altos
de la sesión. Cualquier lectura de «qué score funciona» sobre estos días está midiendo la
disponibilidad de Tradier, no la señal.

**c) RESUELTO: el «37.8%» no era deriva.** El 01-sep y el 02-sep se anotó como sospechoso que
el log dijera *«mínimo 37.8%»* mientras la config decía 72 y el manual 75 — «tres números para
el mismo listón». **No lo son.** `calcReversionScore` (`src/spx_indicators.js:669`) reescala el
listón cuando hay puertas binarias, porque el peso que ya se consumió como puerta no puede
volver a exigirse en el score:

```js
minScore = (minScoreBase - pesoEnPuertas) / totalWeight * 100
```

37.8 es el **equivalente de 72 sobre la escala post-puertas**, no un umbral distinto. La
pregunta de sí o no de los dos días anteriores queda cerrada y se retira del pendiente. **Lo
que sí sigue vivo es la otra mitad**: producción tiene `smaReversion.minScore: 72` y el bloque
`parametros-vigentes-reversion` de CLAUDE.md declara **75**. El cotejo formal es del
Secretario; se anota acá porque es un umbral.

**d) También se cae la otra sospecha: el score de REVERSION sí evalúa.** El 02-sep se anotó
que un score «0% clavado, 15 veces, dos días idénticos» parecía un check muerto. Hoy la misma
función produjo **0%, 33.3%, 44.4%, 55.6%, 96% y 100%** en la misma sesión. El 0% era mercado,
no instrumento. Se retira la sospecha.

**e) TENDENCIA murió con el listón en 90 por tercer día seguido — y por tercer mecanismo
distinto.** Lunes fue *«el trade anterior cerró en −$10»* (45 evaluaciones), martes *«cerró en
−$125»* (24), y hoy los **5 `SCORE_FAIL` (13:51–13:53) fueron por `impulso 4 en 15m`** (umbral
10.64 pts), con score **65**. Este tercero es distinto en naturaleza: la escalera de impulsos
es una regla **calibrada con backtest propio** (impulso 3+ alcista exige 90), no un castigo
binario por una pérdida. Con score 65 no habría pasado ni el listón normal de 80, así que
**hoy el listón elevado no cambió el resultado** — se anota para que el jueves no se cuente
como un tercer caso a favor de la propuesta de «umbral de magnitud»: **no lo es.** Esa
propuesta sigue con sus dos casos (lunes y martes).

**f) El asesino ordinario de TENDENCIA volvió a ser el pullback, y hoy el precio estuvo lejos,
no cerca.** 86 `NO_PULLBACK_2M`. Las distancias a la EMA10 en el tramo largo de las 11
(11:06–11:39) van de **5.24 a 13.40 pts contra un tope de 3.75–4.12** — o sea entre 1.3× y
3.3× el tope. Ninguna de las tres razones más frecuentes fue «Marco 15m sin Fase 2 ni Fase 4»
(ayer eran 67): **hubo dirección toda la sesión, no hubo retroceso.** Segundo día en la misma
dirección de lectura que la sugerencia 4 del backlog (`maxATR` 0.8).

**g) `SIN_ALEJAMIENTO` bajó de 155 a 139 y sigue sin ser un problema de banda.** Los tres
valores más frecuentes fueron **−0.02%, 0% y 0.05%** (43 evaluaciones) contra un borde de
0.10%. Igual que ayer: no están rozando el listón, están un orden de magnitud abajo. **Sigue
sin servir como evidencia a favor de bajar la banda** (sugerencia 2).

**h) `NO_STRIKES` con delta 0.5 se estabilizó y hoy se despegó de la ventana de rechazos.**
REVERSION 14 (mar) → 9 (mié) → **10 (hoy)**. Pero a diferencia de los dos días anteriores,
hoy **solo 3 de los 10 caen en la franja de los rechazos** (09:55, 09:56, 10:08, 10:14); los
otros 6 están entre **11:14 y 11:33**, con el broker ya respondiendo bien. Eso **empieza a
separar** las dos hipótesis que el 01-sep no se podían distinguir: parece una falla propia de
la cadena en delta 0.5, no un subproducto del episodio del broker. Tercer día de serie; se
mira completo el jueves.

**i) Calidad del dato: el daemon se recuperó, y el contraste con ayer es la noticia.** Ayer
Sigma sirvió solo 88 de 306 lecturas y Yahoo gobernó 2h42; hoy **Sigma sirvió 206 de 207** y
Yahoo entró una sola vez. Frescura mediana **20s**, p90 **36s**, máximo **139s**, **1 sola
lectura sobre 120s** (0.5%). Es el perfil normal del daemon (empuje cada 2 min), y con Sigma
sirviendo todo el día **los muros y el GEX volvieron a moverse con el precio** — que era el
costo real del episodio de ayer, no el spot. ⚠️ Queda dicho, porque el manual lo pide: la
fuente primaria es **20× más vieja que la de respaldo** (Sigma 20s vs Yahoo 1s). Es cadencia,
no exactitud, y está aceptado a cambio de que el spot sea coherente con los muros.

**j) El hueco de instrumentación de cierres cumple una semana y hoy hay que afinarlo, porque
metí un caso que no corresponde.** `edadCotizacionTPSLSeg` y `fuenteCotizacionTPSL` siguen
faltando en **11/11 `TIME_STOP`** (10/10 ayer: **el cierre nuevo de hoy volvió a nacer sin
ellos**) y **3/3 `PRECIO_OBJETIVO`**. Escalado como posible corrección el 28-ago, el 01-sep y
el 02-sep; sigue sin arreglarse, cuarto escalamiento.

⚠️ **Pero el caso nuevo de hoy NO es parte del defecto.** El motor sumó
`CIERRE_1DTE_HORA_TOPE` (1/1) a la misma lista, y ese cierre dice literalmente en su propia
razón: *«cierre por tiempo, sin evaluacion de precio»*. No consultó ninguna cotización, así
que no tiene ninguna que registrar. **Es un falso positivo del chequeo de completitud**, no un
cierre sin instrumentar. Conviene que el motor lo exceptúe antes de que engorde el conteo y
haga ver el defecto más grande de lo que es.

**k) El sello sigue sano.** `sinSello` clavado en **127** con el denominador subiendo de 215 a
**220**: los 5 cierres nuevos entraron todos sellados. Sexto día igual — el «127 de 220» del
titular del parte es backlog histórico cerrado, no deuda que crezca.
`sinLibroDespuesDelCorte` sigue en los **mismos 4 ids** de siempre.

### 2026-09-02 · corrida diaria, 652 evaluaciones

**a) La fuente primaria del spot sirvió el 29% del día. Ayer servía el 96%.** yahoo **n=218**
(mediana 2.0s) contra sigma **n=88** (mediana 19.5s); ayer era sigma 291 / yahoo 13.
Reconstruido lectura por lectura, Sigma estuvo ausente **09:47–10:22**, **11:00–11:25** y
**11:35–13:42 corrido (2h07)** — en total ~2h42 de sesión gobernadas por el plan B. El
failover hizo su trabajo y la frescura **mejoró**: mediana **5.0s** (21.0 ayer), p90 **24s**
(38), 4 de 306 lecturas sobre 120s. Pero es un episodio **25 veces más largo** que el primero,
registrado apenas ayer (13 lecturas, 5 minutos). El máximo del día fue **171s**, a nueve
segundos del umbral de 180s con el que el propio sistema descarta la lectura.

El costo no está en el spot —Yahoo es más fresco— sino en que **los muros y el GEX viajan en
el mismo empuje del daemon**. Durante las ventanas de Yahoo, el trío (`callWall`, `putWall`,
`gammaFlip`) tomó **5 valores distintos en 218 lecturas**; en las de Sigma, **21 valores en
88**. Los muros estuvieron congelados mientras el precio corría.

**b) Los 39 registros de GEX NEGATIVO del día caen todos entre 09:47 y 10:18, y los 39 sobre
Yahoo. Ninguno mientras Sigma servía.** Desde que Sigma volvió a las 10:22, **88 de 88**
lecturas dijeron POSITIVO, y las 179 lecturas de Yahoo posteriores también. Consecuencia
medida: **los 4 bloqueos del Iron Condor por «Gamma régimen NEGATIVO» ocurrieron entre 10:01
y 10:16**, dentro de esa franja. Hipótesis —no hecho—: ese régimen negativo fue el cálculo
interno con su sesgo medido de ~−3.7B, no el mercado. **No se puede probar, porque no hay
ninguna lectura de Sigma en esa media hora contra la cual contrastar**, y eso es exactamente
el problema. Es el primer día en que la caída del daemon se puede atar a decisiones concretas.

**c) Segundo día seguido en que el listón por pérdida previa es el asesino principal de
TENDENCIA — y hoy se lee sin ruido.** Los **24 `SCORE_FAIL`** son **una hora corrida,
12:55–13:59**, el último tramo de la ventana que cierra a las 14:00. Los 24 traían score
**85** y en los 24 **el único check fallado fue `macd_cruce_pendiente` (peso 15)**:
`fase_weinstein` (45), `regimen_institucional` (10), `patrones_estructurales` (20) y
`ema_10_20_alineadas` (10) pasaron las 24 veces. Con el listón normal de 80, **las 24 pasaban
el gate de score**. Lo que lo subió a 90 fue el cierre en **−$125** de las 12:46 (22
evaluaciones lo citan literal; las otras 2 dicen «todavía no tiene P&L confirmado»).

Ayer el mismo mecanismo bloqueó **45** evaluaciones tras un cierre de **−$10**. Dos días, dos
pérdidas que difieren **12×**, el mismo castigo binario. El eje de la eventual propuesta del
jueves sigue siendo **umbral de magnitud**, no el valor 90 — y ya son dos casos con número.

**d) REVERSION: 16 señales, 16 rechazos, uno a uno, en 17 minutos (10:15–10:32). Cero
posiciones.** La familia no murió en ningún filtro propio, murió en el broker. Serie:
**1 (vie) → 5 (lun) → 26 (mar) → 16 (hoy)**, cuarto día. Mientras dure, **lo que se está
midiendo de REVERSION es la disponibilidad de Tradier, no la señal**. La causa es de la Torre
de Control; se le pasó sin dictaminar.

**e) `SIN_ALEJAMIENTO` creció 42% (109 → 155) y NO es un problema de calibración de la
banda.** Los tres alejamientos más frecuentes fueron **−0.02%, 0.02% y −0.03%** — 54
evaluaciones. El borde de la banda está en **0.10%**: estos números están a **un orden de
magnitud** del listón, no rozándolo. Fue una sesión pegada a la SMA8. ⚠️ **Es lo contrario del
caso que motivó la sugerencia 2 del backlog**, donde el setup moría por centésimas (−0.09% a
−0.12%, justo debajo del borde). Se anota explícitamente para que el jueves **nadie use el
número de hoy como evidencia a favor de bajar la banda**: no lo es.

**f) El `SCORE_FAIL` de REVERSION vuelve a dar 0% clavado, 15 veces, segundo día idéntico.**
«Score insuficiente: 0% (mínimo 37.8%)», entre 10:01 y 10:46 — **15 exactas ayer y 15 hoy,
todas con score cero absoluto**. Un score que da 0 dos días seguidos parece un check que no
evalúa, no un mercado malo. Y el listón que reporta el log (**37.8%**) sigue sin coincidir con
el `minScore` de la config (**72** medido ayer) ni con el manual (**75**). Tres números para
el mismo listón. Queda como pregunta de sí o no, no se dictamina.

**g) El filtro de dirección de 15m hoy estuvo cerrado, no atrasado — que es su modo de falla
benigno.** «Marco 15m sin Fase 2 ni Fase 4» **× 67**, concentrado en los primeros 75 minutos
(26 en la hora de las 9, 40 en la de las 10, 1 suelto a las 13:36). Se abstuvo en vez de
sostener una dirección vieja, que es justo lo contrario del 2026-08-05 que motivó la
sugerencia 1. No le agrega ni le quita nada a esa sugerencia.

**h) Primer caso registrado del veto de muro con el precio ya PASADO el muro, en alcista.**
Los 14 `VETO_MURO_SOMBRA` son **co-registros de los 14 `SIGNAL_BUILT`**, no muertes aparte —
importante para no leer mal el embudo. De esos, **5 evaluaciones BULLISH entre 11:37 y 12:04
tenían el precio por encima del Call Wall 7675**, con `aire` en **−3.33, −2.13, −0.20, −0.80
y −0.14 puntos**, y las 5 registraron `vetaria: false` porque el veto solo marca en BEARISH.
Entre 12:42 y 12:46 se dispararon **4 SL seguidos**. **No se afirma que una cosa causara la
otra**: un día no lo prueba, y la asimetría del veto está sostenida por su propio backtest
(los 4 trades abiertos pasado el Call Wall ganaron los 4). Se anota porque es el primer
registro con `aire` negativo del lado alcista, y es exactamente el material que la sugerencia
5 del backlog necesita para dejar de ser una corazonada.

**i) `NO_STRIKES` bajó, pero se corrió de familia.** REVERSION **14 → 9** (delta 0.5,
10:26–10:45); TENDENCIA **0 → 6** (delta 0.3, 10:40–11:36). Los dos tramos caen en la misma
franja de la mañana que los 18 rechazos del broker. Con un día no se puede separar «cadena
degradada» de «no había strike», igual que ayer. Se vigila con la serie de la semana.

**j) El sello sigue sano; el hueco de instrumentación de cierres sigue abierto y ya lleva dos
escalamientos.** `sinSello` clavado en **127** con el denominador subiendo de 212 a **215**:
los 3 cierres nuevos entraron sellados. Cuarto día igual — el «127 de 215» es backlog
histórico cerrado, no deuda que crece. `sinLibroDespuesDelCorte` sigue en los **mismos 4 ids**
sin moverse. En cambio `edadCotizacionTPSLSeg`/`fuenteCotizacionTPSL` siguen faltando en
**10/10 TIME_STOP** y **3/3 PRECIO_OBJETIVO** (hoy no sumó casos nuevos porque no hubo cierres
nuevos de REVERSION), y aparece **el mismo hueco desde el otro lado**: los **7
`CIERRE_DISPARADO` de TENDENCIA de hoy escribieron `cotFuente` y `cotEdadSeg` en `null`**, los
dos campos, en los 7. Escalado como posible corrección el 28-ago y el 01-sep; sigue sin
arreglarse y ahora se ve en dos familias.

### 2026-09-01 · corrida diaria, 749 evaluaciones

**a) Una pérdida de $10 apagó TENDENCIA por dos horas.** Es el hallazgo del día y el candidato
más claro a propuesta del jueves. Secuencia completa, sin huecos: a las **11:16** entró el
único trade direccional de la jornada (Bear Put 7635/7645, «auto-ejecutada en Tradier»); a las
**11:38–11:41** el monitor disparó el SL y el registro cerró en **−$10** (`ordenes_reales`,
`tex-1788275797593`). Desde las **11:59 y hasta las 13:59** —las dos horas útiles que quedaban
de ventana— **45 evaluaciones murieron contra el listón elevado**, todas con la misma razón
literal: *«el trade anterior de hoy cerró en $-10 — se exige 90%»*. **38 traían score 80 y 7
traían 85**: con el listón normal de 80, las 38 habrían pasado el gate de score.

El filtro hizo exactamente lo que está escrito — `minScoreTrasPerdida: 90` es **binario**, no
mira la magnitud. Lo que la sesión expone es que **una pérdida de diez dólares pesa igual que
una de quinientos**, y que en una familia cuya masa de scores se apila en 80–85 el salto de 80
a 90 no encarece la entrada: la cierra. **No se propone nada hoy**; el número queda anotado
para el jueves y el eje de la eventual propuesta es *umbral de magnitud*, no el valor 90.

⚠️ Dato al margen, para que el jueves nadie lo confunda: los tres `CIERRE_DISPARADO` del SL
registraron *«P&L estimado $-177.50 / $-182.50»* y el resultado grabado fue **−$10**. La
brecha estimado-vs-real **es del Contador**, no mía; se anota solo porque el freno se alimenta
del número real y conviene tener claro cuál de los dos gobierna antes de tocar el umbral.

**b) REVERSION fue la única familia que produjo, y el broker se comió el 90% de lo que
produjo.** **29 `SIGNAL_BUILT` y 26 `ORDEN_RECHAZADA`**, todos HTTP 500, entre las **09:57 y
las 11:11**, con **21 de los 26 concentrados en la hora de las 10**. Sobrevivieron tres
posiciones, y **las tres cerraron por `TIME_STOP`** (−$180, −$255, −$115): ninguna llegó al
objetivo ni a la invalidación de nivel. La causa del rechazo **es de la Torre de Control**, se
le pasó sin dictaminar. Lo que sí es mío: la escalada del embudo — **1 rechazo el viernes, 5
el lunes, 26 hoy**. Mientras dure, la señal de REVERSION no se puede medir: lo que se está
midiendo es la disponibilidad del broker.

**c) `NO_STRIKES` con delta 0.5 se cuadruplicó: 3 el lunes → 14 hoy**, todos entre 09:57 y
11:51 y todos con la misma razón (*«No se encontraron strikes con delta 0.5»*). Cae en la
misma ventana horaria que los rechazos, así que puede ser el mismo episodio de cadena
degradada visto por otra puerta — o puede ser independiente. **No alcanza para distinguirlo
con un día.** Se vigila el jueves con la serie de la semana.

**d) NEUTRAL lleva tres sesiones seguidas apagada por régimen, no por calibración.**
**34 de 34** por «Gamma régimen NEGATIVO» (37 de 37 el lunes, 22 el viernes). Hoy el
`gammaFlip` estuvo en **7704 con el precio en 7629**: 75 puntos por debajo, sin ninguna
chance de cruzar. El Iron Condor no está mal ajustado, está fuera de su régimen. Nada que
proponer mientras el GEX no gire.

**e) El asesino de TENDENCIA volvió a ser el pullback, y por primera vez en tres días no hubo
problema de dirección.** `NO_PULLBACK_2M` 408 (403 el lunes, 299 el viernes), pero **ninguna
de las tres razones más frecuentes fue «Marco 15m sin Fase 2 ni Fase 4»** — el lunes eran 12 y
el viernes 139. Hubo dirección toda la sesión; lo que no llegó fue el retroceso. Es la lectura
que conecta con la sugerencia 4 del backlog (`maxATR` 0.8), y la refuerza sin agregarle nada.

**f) Primer episodio registrado de failover del spot — y funcionó.** A las **10:00** una
lectura de Sigma llegó con **148s** de edad y sobre ella se construyó un `SIGNAL_BUILT` de
REVERSION (la orden la rechazó el broker, así que nunca fue posición). Inmediatamente después,
**de 10:01 a 10:06 el sistema cayó a Yahoo en 13 lecturas** (mediana **1s**) y volvió solo a
Sigma. O sea: Sigma cruzó los 180s, el plan B entró como está diseñado y ninguna decisión
quedó a ciegas. **Es la primera vez que se ve el mecanismo actuar en vivo.** El costo es que
la frescura del día se degradó: mediana **21.0s** (18.0 los dos días previos), p90 **38s**
(33/34), máximo **148s** contra 118/115, y **2 de 304 lecturas sobre 120s** — las primeras
desde que se vigila. Sigue siendo un hueco de **cadencia del daemon**, no de exactitud.

**g) El hueco de `fuenteCotizacionTPSL` dejó de ser histórico y sumó casos nuevos.** El 31-ago
se anotó que los conteos «no se movieron porque no hubo cierres nuevos». Hoy sí los hubo:
**`TIME_STOP` pasó de 7/7 a 10/10**, o sea **los tres cierres nuevos de REVERSION nacieron sin
`edadCotizacionTPSLSeg` ni `fuenteCotizacionTPSL`**. El contraste está dentro del mismo día:
el cierre de TENDENCIA (`SL`) trae `edadCotizacionTPSLSeg: 0` y `fuenteCotizacionTPSL: 'tasty'`.
Confirma sin margen lo escalado el 28-ago: el hueco es exclusivo de `checkAlejamientoSMATPSL` y
**sigue produciendo cierres sin instrumentar**. **Es posible corrección, no ajuste** — no
espera al viernes.

**h) Deriva entre lo declarado y lo que corre, en Reversión.** `GET /api/spx/config` devuelve
hoy `smaReversion.minScore: **72**`, y el bloque `parametros-vigentes-reversion` de CLAUDE.md
—el que existe justamente para que esto no pase— declara **75**. En el mismo objeto,
`weights.regimen_gex: **0**` mientras el manual describe que el GEX «resta su 10%», y
`weights.rsi: 0`. Los tres valores viajan sellados en la huella `024e6795` de los tres cierres
de hoy, así que **la muestra en curso está sellada contra los valores de producción, no contra
los del manual**. El cotejo formal doc-vs-producción es del **Secretario**; se anota acá
porque son umbrales y pesos, que sí son míos, y porque afecta cómo se lee cualquier propuesta
del jueves sobre esta familia.

**i) Menor, pero estorba para leer el embudo.** Los `SCORE_FAIL` de REVERSION se registran como
*«Score insuficiente: 0% (mínimo 37.8%)»* mientras la config dice `minScore: 72`. Dos números
distintos para el mismo listón en dos lugares distintos. No cambia ninguna decisión, pero
obliga a adivinar cuál gobierna cada vez que se lee el log. Queda como pregunta de sí o no.

**j) El sello sigue sano y el titular del parte sigue engañando.** `sinSello` clavado en **127**
mientras el denominador subió de **208 a 212**: **los 4 cierres nuevos de hoy entraron todos
sellados**, con `algoVersion` completo y `commit: c602800`. El «127 de 212» es backlog
histórico cerrado. `sinLibroDespuesDelCorte` sigue en los **mismos 4 ids** desde hace días, sin
crecer.

### 2026-08-31 · corrida diaria, 753 evaluaciones

**a) El día produjo 5 señales y ninguna entró: el embudo completo murió en el último paso.**
Los 5 `SIGNAL_BUILT` y los 5 `ORDEN_RECHAZADA` son el mismo evento, uno a uno, en el mismo
minuto, todas REVERSION y todas entre las **9:47 y las 10:05 ET** — 18 minutos que fueron la
producción entera de la jornada. Lo confirma la calidad del dato por otro lado: el
denominador de `sinSello` quedó en **208, idéntico al viernes**, o sea **ni un cierre nuevo**.
Las cuatro de 9:47–9:51 son el mismo setup reintentado (BULL_PUT 7680/7670 tres veces
seguidas): es el comportamiento esperado cuando la posición nunca llega a abrirse, no un
defecto de la señal. **La causa del rechazo es de la Torre de Control, no mía.**

**b) Un día entero en gamma negativo dejó a TENDENCIA sin margen aritmético, y eso explica las
113 muertes por score.** Dos instrumentos independientes leen lo mismo: NEUTRAL rechazó
**37 de 37** por «Gamma régimen NEGATIVO», y en TENDENCIA el check `regimen_institucional`
falló en **113 de 113**. Ese check pesa 10, así que con el GEX en contra **el techo del score
baja de 100 a 90 contra un listón de 80**: alcanza con que falle un solo check más para
quedar afuera. Y falló — `patrones_estructurales` (20 pts) en 70 casos y
`macd_cruce_pendiente` (15 pts) en 56. La distribución no dejó ni un caso cerca del corte por
arriba: **70% ×57, 75% ×43, 55% ×13, ninguno llegó a 80**. Las 113 fueron bajistas.

⚠️ **Esto no se parece al retrato que tiene el manual.** CLAUDE.md declara que los scores de
TENDENCIA «se apilan arriba» (mediana 90, 146 valen exactamente 100) y concluye que **subir el
listón casi no muerde**. Hoy la masa entera estuvo **entre 55 y 75, debajo del piso**. Un
check de 10 puntos que solo mira el signo del GEX se comportó como un **cuasi-veto de facto**
para toda la familia durante una sesión completa — sin haber sido diseñado como veto.
Se anota con el número; **no se propone nada hasta el jueves**, y conviene mirarlo junto con
la decisión abierta «DEX en el score», que es sobre este mismo check.

**c) El asesino de TENDENCIA se corrió una etapa hacia abajo respecto del viernes.** El 28-ago
el 46% de los `NO_PULLBACK_2M` era «Marco 15m sin Fase 2 ni Fase 4» (**139 de 299**): no había
dirección que operar. Hoy esa razón cayó a **12 de 403 (3%)** — sí hubo dirección, el pullback
disparó mucho más seguido, y por eso los que llegaron al gate de score pasaron de **13 a 113
(×8,7)**. El embudo no se estrechó, se movió: la puerta que mata dejó de ser el 15m y pasó a
ser el score. Es la lectura que el conteo por familia solo no da.

**d) El sello dejó de ser una fuga, y el parte lo lee al revés si uno se queda en el titular.**
`sinSello` está clavado en **127 desde el 21-ago** mientras el denominador subió de **183 a
208**: los **25 cierres nuevos de esos diez días entraron todos sellados**. El «127 de 208»
del parte es un **backlog histórico cerrado**, no un 61% roto ni una pérdida activa.

**e) Segundo día seguido de frescura impecable.** **350 lecturas, 0 sobre el umbral de 120s**,
mediana 18.0s, p90 33s, máximo 118s. **100% Sigma, sin una sola lectura de Yahoo** — coherente
y no sospechoso: Yahoo es el plan B y solo entra cuando Sigma pasa el corte, cosa que hoy no
pasó nunca. Confirma que la mejora anotada el 28-ago se sostuvo, con 350 lecturas en vez de
200.

**f) El hueco de `fuenteCotizacionTPSL` sigue abierto — y hoy quedó acotado a un solo camino de
código.** Los conteos no se movieron (**7 de 7 `TIME_STOP`, 3 de 3 `PRECIO_OBJETIVO`**) porque
no hubo cierres nuevos. Pero el dato nuevo es el contraste: después del corte del 16-ago,
**`TP` trae el campo en 18 de 18 y `SL` en 7 de 7**. La instrumentación **funciona en todo el
resto del sistema**; el hueco es exclusivo de los cierres por nivel de precio de
`checkAlejamientoSMATPSL`. Eso sube la confianza en lo escalado el 28-ago: no es muestra chica
ni un campo que nadie escribe, es esa función. **Sigue siendo posible corrección, no ajuste.**

### 2026-08-28 · corrida diaria, 591 evaluaciones

**a) La sesión estuvo pinneada al Gamma Flip, y eso explica solo las tres familias a la vez.**
Es la hipótesis del día, y las tres puertas la sostienen por separado. NEUTRAL rechazó por
proximidad al flip con el precio **arriba y abajo del mismo nivel** — 7717.09 y 7721.53 contra
un flip en **7720**, buffer 10 pts —, más 4 rechazos por GEX negativo: el régimen estuvo
oscilando sobre la frontera, no en un lado. REVERSION murió 92 veces por `SIN_ALEJAMIENTO` con
las tres razones más repetidas en **0%, 0.01% y 0.02%**, o sea el precio pegado a la SMA8. Y
TENDENCIA: **139 de sus 299 `NO_PULLBACK_2M` son «Marco 15m sin Fase 2 ni Fase 4»**, el 46% —
el filtro de dirección no sostuvo una dirección vieja, directamente no tuvo ninguna. Tres
instrumentos independientes describiendo la misma sesión comprimida contra 7720. **NEUTRAL no
construyó ni una señal** (el 26-ago construyó 1).

**b) Primer día de la serie con frescura impecable, y no es la trampa de composición.** 0 de 200
lecturas sobre el umbral de 120s — el 26-ago fueron 6, la semana pasada 18, la anterior 24 — y
el **máximo bajó a 115s**, primera vez que no roza el corte de validez de 180s (venía en 158s y
179s). Lo importante es que esta vez la mejora es real: **Sigma cubrió el 100% (200/200), sin
una sola lectura de Yahoo**, así que la mediana de 18.0s es puramente Sigma y se compara limpia
contra sus 22.0s del 26-ago y de la semana. Es lo contrario de lo anotado el 25, 26 y 27, donde
el promedio bajaba solo porque la fuente lenta pesaba menos. Cero Yahoo es además coherente y no
sospechoso: es el plan B y solo entra cuando Sigma pasa los 180s, cosa que hoy no pasó nunca.

**c) `PRECIO_OBJETIVO` confirma el patrón de `TIME_STOP`: el monitor de Reversión no sella
ninguno de sus cierres por nivel. Posible corrección.** `edadCotizacionTPSLSeg` y
`fuenteCotizacionTPSL` faltan en **7 de 7 `TIME_STOP` y en 3 de 3 `PRECIO_OBJETIVO`**: **10 de
10**, dos motivos independientes, los dos al 100%. El 26-ago `TIME_STOP` iba 4 de 4 y podía
leerse como muestra chica; con `PRECIO_OBJETIVO` sumándose desde el 27 (2 de 2, hoy 3 de 3) ya
es determinista — es el camino de código, no los casos. Los dos motivos son de
`checkAlejamientoSMATPSL`, que cierra por nivel de precio del índice. Importa por una razón
concreta: CLAUDE.md declara que **sin precio fiable ese monitor queda sin ninguna salida
automática** (TP, SL y time-stop son todos por nivel), así que la edad del spot con el que
cerró es justamente el dato que haría falta para auditar cada uno de esos 10 cierres, y no
existe. Misma forma que (b) del 27-ago con `paperEntry` en NEUTRAL. Campo que no se escribe =
bug, no ajuste: **se escala como posible corrección, no espera al viernes.**

**d) `SCORE_FAIL` de REVERSION se multiplicó por 9.5 en dos días — y el listón no es el mismo
número entre días, así que la comparación puede no significar nada.** 4 el 26-ago → **38 hoy**,
de las cuales **25 marcaron 33.3% contra un mínimo de 37.8%**: murieron por 4.5 puntos, todas
con el mismo score exacto. Pero antes de leer eso como «el mercado estuvo al borde»: el mínimo
citado en el log fue **37.8% hoy, 37.8% y 54.5% mezclados el 27-ago, y 75% el 21-ago** — y
`minScore` en los parámetros vigentes de Reversión es **75**. Si el listón se recalcula por
evaluación (checks aplicables, normalización), entonces **ningún `SCORE_FAIL` de esta familia es
comparable entre días ni dentro del mismo día**, que es el mismo defecto de instrumento que (j)
del 27-ago con `POSITION_OPEN` en TENDENCIA. **Pregunta abierta, sin propuesta: ¿por qué el
mínimo de Reversión cambia entre 37.8%, 54.5% y 75%?** Hasta contestarla, el ×9.5 no se puede
usar para nada.

**e) El slot de posición pesó el doble que el lunes, y sigue sin poder medirse en TENDENCIA.**
REVERSION `POSITION_OPEN` **23 → 49** contra el 26-ago, y por la asimetría documentada eso
arrastra a las otras: NEUTRAL pasó de **5 a 15** (×3), porque su `hasOpenPosition('SPXW')` sí ve
la posición de Reversión. TENDENCIA marca **0 por quinto día seguido** — el `return` mudo de
`server.js:6121` anotado el 27-ago —, así que la parte más grande del bloqueo es la que no se
ve. El total real de tiempo con el slot ocupado hoy es mayor que 64.

**f) Los 13 `SCORE_FAIL` de TENDENCIA marcaron los 13 el mismo score: 70% contra 80%.** Ni una
sola cita del escalón de 90 hoy. Trece evaluaciones clavadas en 70 sobre un listón de 80 es un
solo check de 10 puntos apagado y sostenido en el tiempo (`ema_10_20_alineadas` o
`regimen_institucional` son los dos que valen 10) — no una distribución. Contrasta con lo
documentado en CLAUDE.md, donde los scores de TENDENCIA se apilan en 90–100. **Anotado sin
propuesta: el snapshot de `SCORE_FAIL` no guarda qué check falló, así que no se puede confirmar
cuál de los dos fue.** Sin ese campo el hallazgo no se puede cerrar, igual que `NO_STRIKES` en
(h) del 27-ago.

**g) `NO_STRIKES` con delta 0.50 rebrotó en REVERSION: 9 hoy contra 4 en toda la semana previa.**
Delta 0.50 es ATM. Sigue sin poder distinguirse «cadena comprimida» de «problema de la cadena»
por la misma razón de (h) del 27-ago: el snapshot no guarda el rango de deltas que sí había.

**h) Constancias, sin novedad — se anotan solo para que no se relean como hallazgos.** Sellos:
**127 de 208**, con el numerador clavado en 127 desde el 21-ago mientras el denominador subió de
183 a 208 — **los 25 cierres nuevos de la semana están sellados los 25**, es la deuda del 3-ago
y no crece. `VETO_MURO_SOMBRA` volvió a empatar exacto con `SIGNAL_BUILT` (**6 y 6**), sexta vez
seguida: contador de sombra, no puerta, y `embudo.evaluaciones` sigue contando cada señal de
TENDENCIA dos veces. `sinLibroDespuesDelCorte` sigue en **4**, no sumó ninguno hoy.

**i) La corrida diaria no trae comparativa y el parte no lo dice.** `embudoPrevio` viene `null`
en las cuatro diarias de la semana (24, 25, 26 y hoy), así que la sección «dónde mueren las
decisiones» sale sin el «(antes m)» y toda la comparativa día-contra-día de esta anotación la
hice a mano contra `datos/2026-08-26.json`. Es distinto del problema de retención anotado el
27-ago —allá la ventana semanal estaba recortada, acá la comparativa diaria directamente no
existe— y se acumula sobre él: **hoy el motor no puede comparar ni contra ayer ni contra la
semana pasada.**

---

### 2026-08-27 (bis) · revisión SEMANAL del jueves, 21–27 de agosto

**a) `embudoPrevio` está truncado por la retención del log, y nadie lo dice.** El log de
producción está **exactamente en 5000 filas** — el tope. La semana en curso se lleva 2654 y
la de comparación 2346: **5000 justo**. El día más viejo, el 14-ago, conserva **171 filas y
su primera es de las 17:22Z**, cuando todos los demás días arrancan **13:45Z**: se perdieron
**3h37m de una sesión de 6h05m**, y los días comparables traen entre 425 y 887 filas. La
semana anterior está subestimada en unas **250–350 filas (~11–15%)**, concentradas en la
mañana.

Consecuencia: **todos los «(antes m)» del parte exageran el aumento.** El sentido del cambio
se sostiene, la magnitud no. Y va a empeorar solo: a 2654 filas por semana, el tope de 5000
no alcanza para dos ventanas de 7 días — **la comparativa semanal queda estructuralmente rota
de acá en adelante**. `scripts/sombra_direccion.py` ya documenta este límite para su propia
muestra; el motor de calidad no lo comprueba.
**Posible corrección, del lado del motor:** que compare `desde_prev` contra la fila más vieja
del log y avise en vez de reportar en silencio sobre una ventana recortada.

**b) NEUTRAL no escribe `paperEntry` nunca: 2 de 2, y ninguna otra familia falla.** Desde el
corte del 16-ago hay 32 cierres. TENDENCIA **0 de 24** sin `paperEntry`, REVERSION **0 de 6**,
NEUTRAL **2 de 2** — con el motivo a la vista en el propio registro: *«apertura sin marca: sin
dato»*. Uno es de **hoy** (`tex-1787774500000`, cierre por TP a las 13:48), así que no es deuda
vieja. Es un camino de código que no escribe, misma forma que el `TIME_STOP` confirmado el
26-ago, y el efecto es que **el Iron Condor no puede medirse nunca contra la cadena real**:
`src/pnl_oficial.js` lo marca no comparable. Explica la mitad NEUTRAL del hallazgo del 21-ago
(*«REVERSION y NEUTRAL: cero trades medidos contra la cadena real»*) — la mitad REVERSION ya
se cerró sola, hoy va 6 de 6 con libro completo. **Escalado como posible corrección.**

**c) `MANUAL_FORZADO` se queda sin `paperExit` la mitad de las veces** (2 de 4, las dos de
TENDENCIA) y es el **único** motivo de cierre que aparece en esa columna. Misma familia que
(b) pero sin determinismo: con 2 de 4 no se puede separar «el camino no lo escribe» de «esos
dos no lo tenían». Segundo caso del mismo tipo esperando muestra, como pasó con `TIME_STOP`.

**d) Los sellos no son un problema y conviene decirlo con el número: los 127 sin sello cerraron
todos el 3 de agosto o antes.** El denominador subió de 183 a 199 y el numerador no se movió ni
una vez: **los 18 cierres reales de la semana están sellados los 18**. Es deuda histórica con
frontera dura, no una fuga. El parte la canta como *«127 de 199»* al lado de la frescura, donde
se lee como un problema de hoy.

**e) La frescura «mejoró» otra vez por composición, y ahora se puede medir a escala semanal.**
Titular 16s de mediana contra 18s la semana pasada. Pero Sigma —la fuente que se paga y la que
manda— **empeoró de 20s a 22.0s** y su participación **cayó de 88.6% a 75.6%** (n 1041 → 900),
mientras Yahoo (4s por construcción) **duplicó su peso, de 11.4% a 24.4%**. Las dos fuentes
fueron a peor o a menos y el promedio mejoró: lo único que bajó la mediana es que la fuente
lenta pesó menos. Es la misma trampa anotada el 25 y el 26 de agosto, ahora con una semana
entera detrás. Las decisiones por encima de 120s bajaron de 24/1175 (2.0%) a **18/1191 (1.5%)**
y el máximo sigue clavado en **179s contra el corte de validez de 180s** — ninguna decisión se
tomó con dato inválido, pero se está usando el último segundo.

**f) La banda de alejamiento: la semana entera contesta la sugerencia 2, y contesta que no.**
822 rechazos por `SIN_ALEJAMIENTO`, **mediana |alejamiento| 0.040%** contra un piso de 0.10%,
p90 **0.080%**, y **cero** casos dentro de la banda. El reparto:

| \|alejamiento\| | n | % |
|---|---|---|
| 0.00–0.02% | 141 | 17.2% |
| 0.02–0.05% | 327 | 39.8% |
| 0.05–0.08% | 266 | 32.4% |
| 0.08–0.10% | 86 | **10.5%** |

Sólo el 10.5% queda a menos de 2 centésimas de la puerta; **el 89.5% está de 1.2x a 5x lejos**.
Bajar el piso a 0.08 rescata ese 10.5%; para alcanzar la mediana habría que llevarlo a ~0.04,
que es no tener puerta. **El diagnóstico que originó la sugerencia 2 (13-ago, «todo entre
−0.09% y −0.12%, siempre afuera por centésimas») ya no describe lo que pasa** — lo venían
diciendo las anotaciones del 24 y el 26, ahora con la semana completa. La sugerencia 2 debería
reescribirse o retirarse; el mercado no se está estirando, y eso no se arregla moviendo la
puerta.

**g) El escalón de `minScore` a 90 costó exactamente 3 señales en dos semanas.** Esta semana 12
de los 20 `SCORE_FAIL` de TENDENCIA citan el escalón, pero **sólo 3 marcaban 80** — el mínimo
normal — y las otras 9 marcaban 65, o sea que caían igual. La semana anterior: 22 rechazos con
escalón y **ninguno** habría pasado a 80 (marcaban 75 y 55). Total del daño medible en dos
semanas: **3 señales, todas del mismo día y del mismo cierre de −$60**. La pregunta abierta del
24-ago (¿el escalón se calibra por tamaño de la pérdida?) sigue abierta —salta igual con −$20,
−$45, −$60 y −$245— pero **con n=3 no hay propuesta**, y además no se sabe si esas 3 habrían
ganado.

**h) `NO_STRIKES` con delta 0.30 fue un brote de dos días, no una tendencia.** TENDENCIA: 25 el
25-ago, 13 el 26-ago, **0 el 21, el 24 y el 27**, y **0 en toda la semana anterior**. REVERSION
sumó 4 con delta 0.50. Siguen sin poder distinguirse «cadena comprimida» de «problema de la
cadena»: el snapshot de `NO_STRIKES` no guarda el rango de deltas que sí había. Sin eso no se
puede cerrar.

**i) `VETO_MURO_SOMBRA` volvió a empatar exacto con `SIGNAL_BUILT`: 74 y 74.** Quinta vez
seguida (7/7, 34/34, 50/50, 16/16 y ahora 74/74). El 26-ago quedó explicado —`server.js:6633`
lo emite incondicionalmente, es un contador de sombra y no una puerta— así que se repite sólo
para dejar constancia de que **`embudo.evaluaciones` sigue contando cada señal de TENDENCIA dos
veces**. Cualquier porcentaje por etapa de esa familia está inflado, y el motor no lo corrige.

**j) TENDENCIA sigue sin escribir `POSITION_OPEN`, cuarto día.** En toda la semana: NEUTRAL 97,
REVERSION 74, **TENDENCIA 0**. Es el `return` mudo de `server.js:6121` ya anotado el 27-ago por
la mañana. Con la semana entera delante el efecto es mayor de lo que parecía: NEUTRAL murió por
slot ocupado **97 de 194 veces (50%)**, así que el sistema pasa la mitad del tiempo con algo
abierto — y en toda esa mitad **el embudo de TENDENCIA está mudo**. No es comparable entre
semanas.

**k) Para la Torre, y no lo trae el motor: 7 órdenes atascadas sin llenar.** De las 11 de toda
la historia, **7 cayeron en esta ventana** (20-ago ×3, 21-ago ×4, 24-ago ×2, 25-ago ×1 — el
26 y el 27, ninguna), todas `canceled` con `pnl 0`. Tres son Reversión seguidas el 21-ago a las
15:45, 15:48 y 15:49. Importa acá por una sola razón: `hasLocalOpenSPXWPosition()` cuenta
`submitted` como abierta, así que **cada orden atascada bloquea a las tres familias hasta que
la limpieza la cancela a los 10 minutos** — es una causa candidata de los `POSITION_OPEN` de
(j). El diagnóstico es de la Torre. Se lo paso. `paraLaTorre` no las ve porque viven en las
ejecuciones, no en el log de estrategia.


### 2026-08-27 · corrida diaria, 381 filas de log

**a) La direccional salió por un `return` mudo ~3 horas del día, y el embudo no lo dice.**
`server.js:6121` — cuando hay una posición abierta que no es una Reversión, `checkDirectionalAutonomous`
hace `return` **sin escribir ninguna fila**. Los otros dos pipelines sí registran `POSITION_OPEN`
(NEUTRAL 31, REVERSION 17), por eso solo TENDENCIA desaparece.

La prueba es el control: **REVERSION quedó clavada en 195 filas exactas** el 26 y el 27
(166+23+4+2 = 170+17+6+2), o sea el proceso estuvo vivo y su ciclo corrió completo. En la misma
ventana TENDENCIA cayó de **501 a 143 filas (−71%)**. Descontando el doble conteo ya anotado el
26-ago (`VETO_MURO_SOMBRA` = `SIGNAL_BUILT`, 11) y los `CIERRE_DISPARADO` (20), quedan **~112
ciclos** que evaluaron entrada, contra los **~510** que caben en la ventana 9:45–14:00 a 30s.
**~78% del día operable la direccional no evaluó y no lo dijo.**

Consecuencia para el instrumento, que es lo que importa: **el embudo de TENDENCIA no es
comparable entre días.** Un día con mucho tiempo en posición se lee como *«el mercado no dio»*
cuando la puerta ni se abrió. Cualquier lectura de por qué no entró la direccional hoy está
sesgada a los ciclos en que el slot estaba libre.

No es un error de decisión — no operar mientras hay posición abierta es deliberado y está
documentado (2026-07-28). Es **un campo que no se escribe** → va como posible corrección, no
como ajuste de estrategia. Una línea de log, sin tocar la lógica.

**b) `TIME_STOP` y `PRECIO_OBJETIVO` sin `fuenteCotizacionTPSL` — es un falso positivo del motor.**
El parte los marca como *«falta en todos»* (4/4 y 2/2). No faltan: **no aplican.** Los dos son
cierres del monitor de Reversión (`server.js:11274-11278`), que decide por **precio del SPX**,
no por cotización de las patas — sólo escriben esos campos los monitores que sí cotizan
(`server.js:9233`, `9926`). No hay nada que arreglar ahí, y conviene que el motor deje de
pintarlo como defecto o el ámbar pierde significado.

**Lo que sí falta de verdad es otra cosa**: la Reversión cierra por precio del SPX y **no graba
la frescura de ese precio**. Es justo el dato que haría auditable un cierre (CLAUDE.md:
«sin precio fiable, los monitores NO actúan»). El campo no existe. Hueco real de instrumentación.

**c) Sigma es la fuente primaria y es 9x más vieja que el respaldo.** Hoy: sigma n=128 mediana
**28s**, yahoo n=78 mediana **3s**. Y el reparto se mueve solo, mucho: 25-ago yahoo 207/sigma 104,
26-ago sigma 248/yahoo **3**, 27-ago sigma 128/yahoo 78. Hoy **38% de las lecturas cayeron a
plan B**, o sea el daemon estuvo intermitente.

Las decisiones con precio de más de 120s vienen subiendo tres días seguidos: **1 → 6 → 7**, con
máximo **179s** contra el umbral duro de Sigma de **180s** — se está usando hasta el último
segundo de validez. Ninguna cruzó el corte, así que nada se decidió con dato inválido, pero la
tendencia va en una sola dirección. Palanca conocida (CLAUDE.md): bajar `MAX_EDAD_SIGMA_SPOT_SEG`
o acortar el ciclo del daemon. **Candidato a propuesta del jueves si el jueves sigue subiendo.**

**d) La banda de alejamiento está cerrada de hecho otra vez — 87%.** REVERSION murió en
`SIN_ALEJAMIENTO` **170 de 195** (87%), y los tres valores más repetidos son **0.05%, 0.06% y
0.08%** contra un piso de **0.10%**: 77 de las 170 quedaron a menos de 5 centésimas de la puerta.
Estable en los tres días (165 · 166 · 170), así que no es un día raro.

Es **el mismo patrón** que ya motivó bajar la banda de 0.13 a 0.10 (`075945c`, *«estaba cerrada
de hecho»*) — está volviendo a pasar en 0.10. Refuerza la sugerencia pendiente **2** con número
propio. **No se propone hoy** (lun–jue se anota); el jueves, si sostiene, va con esta evidencia.

**e) Los tres se pisaron por el mismo slot, y ese es el «por qué» del día.** El sistema pasó la
mayor parte de la sesión con una posición abierta: NEUTRAL bloqueada por `POSITION_OPEN` **31
veces** (vs 5 el 26) y REVERSION **17**, más los ~398 ciclos mudos de TENDENCIA de (a). El Iron
Condor **no murió por régimen hoy**: `GATE_FAIL` bajó de 31 a **5** y *«Gamma régimen NEGATIVO»*
—que ayer fue el bloqueo #1 con 17— **desapareció del top**; los 5 son falta de PIN (precio a
8.7/17.6/21.9 pts del muro, máx 5). O sea el régimen mejoró y el IC igual no entró, **porque el
slot estaba ocupado**, no porque el mercado no diera.

Y en TENDENCIA cambió la causa: ayer dominaba *«Marco 15m sin Fase 2 ni Fase 4»* (201 de 439);
hoy **no aparece en el top** — las tres razones son distancia a la EMA10 (3.90 pts contra tope
2.50; 2.58 contra 1.55). **Hubo tendencia definida y no hubo retroceso**: el precio se fue sin
dar entrada. Con la salvedad de (a): sólo se ve la parte del día con el slot libre.

**f) Los sellos están sanos; el 127 del parte es deuda vieja congelada.** `sinSello` marca 127 y
suena mal, pero es **exactamente 127 los tres días** mientras el denominador sube 188 → 191 → 199.
El numerador no se mueve: **los 11 cierres nuevos traen sello.** El 127 es histórico y no crece.

**g) Un cierre nuevo sin libro propio, y es de ayer después del campanazo.**
`sinLibroDespuesDelCorte` pasó de 3 a 4: entró `tex-1787774500000`, del **26-ago 16:01 ET** — o
sea *después* del cierre y después de la corrida de calidad de ayer (16:15), por eso aparece hoy.
Los otros tres siguen siendo los mismos del 14, 17 y 20 de agosto. Sin libro propio ese cierre
no es comparable (`src/pnl_oficial.js`).

### 2026-08-26 · corrida diaria, 735 filas de log

**a) `VETO_MURO_SOMBRA` no descarta nada — es un contador de sombra, y lo dije mal el lunes.**
Queda corregido acá porque la anotación del 24-ago decía que *«descarta ~1 de cada 2 señales de
TENDENCIA»*, y es falso. `server.js:6633` lo emite **incondicionalmente** para toda señal que
llega a ese punto, con `passed: !vetaria` — es una observación, no una puerta. Hoy: **16 de 16
`passed: true`, cero habrían sido vetadas.** En todo el log (14-ago → 26-ago): 107 emisiones,
**7** con `vetaria`. El empate perfecto con `SIGNAL_BUILT` cuatro días seguidos (7/7, 34/34,
50/50, 16/16) no era una proporción, era **la misma señal escribiendo dos filas**.

Consecuencia para el instrumento: **`embudo.evaluaciones` cuenta filas de log, no decisiones.**
Cada señal de TENDENCIA se cuenta dos veces. Que los conteos sumen exacto al total no prueba que
las etapas sean excluyentes — prueba que el motor suma todo lo que hay. Cualquier porcentaje por
etapa de TENDENCIA está inflado.

**b) La última etapa del embudo miente: 16 señales construidas, 1 trade.** De los 16
`SIGNAL_BUILT` de TENDENCIA de hoy (9:50–12:34 ET), **1 se ejecutó**, 1 se descartó por posición
ya abierta, y **14 murieron en el gate de Crédito/Riesgo — que no aparece en ninguna parte del
embudo**, porque se aplica después de `SIGNAL_BUILT`. Los 14 son Bull Put Spread con ratios de
**9.9%, 10.9%, 11.5%, 12.2% ×3, 12.4%, 13.4%, 13.6%, 13.8%, 15.2%, 17.2%, 18.6%, 19.2%** contra
un mínimo de 20%. Todos con **score 85 o 100**: el playbook decía señal buena y el mercado no
pagaba la prima. Con `ivRank 10` y `VIX 15.29` eso es lo esperable, no una anomalía — el gate
hizo su trabajo. Dos rozaron el corte (18.6% y 19.2%). **Lo anotable no es el gate: es que el
embudo declara «señal construida» como si fuera éxito cuando 15 de 16 no llegaron a orden.**

**c) El día fue un pin, y las tres familias se plantaron por la misma causa.** Sigma (631
lecturas, 571 en mercado): `netGex` **cruzó cero 32 veces**, `|netGex|` mediana 4.95B con 26% de
las lecturas por debajo de 2B, y el precio estuvo a una **mediana de 8.2 pts del Gamma Flip**,
con **68% de las lecturas dentro del buffer de 10 pts**. En la ventana del IC 0DTE: **55%
NEGATIVO, 11 cambios de régimen, 75% dentro del buffer.** Contra eso:
TENDENCIA murió en `NO_PULLBACK_2M` 439, y dentro de eso *«Marco 15m sin Fase 2 ni Fase 4»*
saltó de **81 a 201** — el marco de tendencia correctamente no encontró tendencia.
NEUTRAL murió en `GATE_FAIL` 31, con *«Gamma régimen NEGATIVO»* 17.

**d) Se cae mi hipótesis de ayer sobre el `GATE_FAIL` del Iron Condor.** Ayer atribuí el salto de
5→31 a que el daemon degradado empujaba al `calcGEX` interno, que tiene sesgo negativo medido.
**Hoy el daemon estuvo sano** (`mode: normal`, 0 fallos, sigma n=248 mediana 22s) y el
`GATE_FAIL` se mantuvo en 31. Con Sigma fresca y Sigma misma oscilando 32 veces sobre cero, el
bloqueo de hoy es **régimen real, no degradación de dato**. La hipótesis de ayer puede seguir
valiendo para ayer; para hoy no. Y hoy el buffer del Gamma Flip queda **respaldado**, no
cuestionado: existe porque el régimen puede darse vuelta de golpe, y hoy se dio vuelta 32 veces.

**e) La deriva del `minScore` de REVERSION sigue en pie, tercer día.** Los 4 `SCORE_FAIL` citan
*«mínimo 37.8%»* contra el **75** declarado en el bloque `parametros-vigentes-reversion` de
CLAUDE.md. Ya anotado el 24 y el 25; se repite para que no se pierda.

**f) La banda de alejamiento sigue sin morir por centésimas.** Los tres motivos más repetidos de
`SIN_ALEJAMIENTO` (166) son **−0.05%, −0.02%, −0.03%** contra un piso de 0.10% — de 2x a 5x
lejos, no al borde. Tercer día consecutivo. **Esto juega en contra de la sugerencia 2 del
backlog**, cuyo diagnóstico original (el setup moría por centésimas) ya no describe lo que pasa.

**g) Frescura: peor que ayer, y el parte no lo dice.** 6 de 251 decisiones sobre el umbral de
120s (**2.4%**, contra 0.3% ayer y 1.4% el lunes), máximo 158s — degradado, no inválido (el
corte de validez es 180s). Sigma volvió a ser primaria (248 vs 3 de Yahoo) y su mediana es 22s
contra los 4s de Yahoo: **la mediana del día empeoró de 5s a 22s justamente porque la fuente
buena volvió.** Misma trampa de lectura que ayer, al revés.

**h) Los sellos siguen sin sangrar, tercer día.** `sinSello` clavado en **127** con el
denominador subiendo 186 → 188 → **191**: los cierres nuevos vienen sellados. Es deuda histórica
congelada, no una fuga activa — el parte los mezcla en una sola cifra.

### 2026-08-25 · corrida diaria, 742 evaluaciones

**a) La frescura "mejoró" porque la fuente primaria se cayó.** El parte canta **mediana 5s
(p90 26s)** contra los 21s de ayer y lo lee como verde. No lo es: la mediana bajó porque
**Yahoo desplazó a Sigma**, y Yahoo es más rápido por construcción. El reparto se dio vuelta
entero en un día — **ayer sigma 207 / yahoo 2, hoy yahoo 207 / sigma 104**. La causa está en
`gamma_daemon/status.json`: `mode: "degraded"`, `consecutiveFailures: 6`, **`lastSuccessAt`
10:57 ET** — o sea sin lectura buena durante la mayor parte de la sesión. **La métrica de
calidad mejoró como consecuencia directa de una degradación.** Vale para el motor: una
mediana de frescura sin el reparto por fuente al lado se puede leer al revés.

**b) Lo que eso le hace a la señal (esto sí es del dato, no del proceso).** Cuando Sigma no
está fresca, `effectiveGex` cae al `calcGEX` interno — que tiene **sesgo negativo medido**
(ver `gamma_flip_discrepancy`, y el 05-ago el `gammaFlip` interno dio 7600 contra 7753 de
Sigma, 153 pts con un buffer de gate de 10). Hoy `NEUTRAL|GATE_FAIL` pasó de **5 a 31** y los
motivos visibles son *Gamma régimen NEGATIVO* y *precio a menos de 10pts del Gamma Flip*,
mientras la última lectura buena de Sigma —congelada a las 10:57— decía **`regime: POSITIVO`,
netGex +5.51B, gammaFlip 7660**. **Hipótesis, no veredicto:** el Iron Condor pasó el día
bloqueado por el régimen de la fuente de respaldo, no por la primaria que se paga. Lo
confirmaría registrar **qué fuente de GEX decidió cada bloqueo** — hoy el snapshot no lo trae,
y sin eso esto no se puede cerrar. Mismo día en que los muros gobernaron `VETO_MURO_SOMBRA`
(34) con el spot viniendo de otra fuente distinta a los muros.

**c) `VETO_MURO_SOMBRA` sigue empatado con `SIGNAL_BUILT`, y el empate ya es exacto tres
veces.** Hoy **34 y 34**; ayer 7 y 7; la semana del 16–22, 50 y 50. Verifiqué otra vez que
las etapas son terminales y excluyentes (510+194+38 = **742**, cuadra exacto), así que no es
doble conteo. Pero **un empate perfecto en tres ventanas de tamaño muy distinto (14, 100, 68)
no es lo que hace una proporción libre**. O el acoplamiento es estructural —toda señal se
evalúa contra el muro y justo la mitad cae— o los dos contadores se mueven juntos por
construcción. **Antes de proponer nada sobre el veto del muro hay que resolver cuál de las
dos es**, porque si es lo segundo, la mitad de la evidencia de la anotación de ayer (punto b)
se cae.

**d) `NO_STRIKES` con delta 0.3 apareció de la nada en TENDENCIA: 25 hoy, 0 ayer.** En la
semana previa fueron 6. Veinticinco evaluaciones que llegaron hasta la cadena y no encontraron
strike al delta objetivo. Puede ser cadena comprimida (día de vencimiento — `expiry` de Sigma
es hoy mismo) o un problema de la cadena. **No alcanza para distinguirlo desde el embudo.**

**e) El motor trunca los motivos a los 3 más repetidos, y eso está tapando la mayoría.** Es
la limitación que más pesó hoy: `NEUTRAL|GATE_FAIL` muestra **6 de 31**, `TENDENCIA|
NO_PULLBACK_2M` **93 de 410**, `REVERSION|SIN_ALEJAMIENTO` **80 de 165**. O sea que del mayor
movimiento del embudo —el 6x de GATE_FAIL— **no se ve el motivo de 25 de los 31 bloqueos**.
Sumado a que `embudoPrevio` viene `null` en modo diario (ya anotado ayer), el instrumento no
está alcanzando para el paso 3 en los días movidos.

**f) REVERSION marcó score **0%** nueve veces** (mínimo citado 37.8%). No es quedarse corto:
es que no pasó **ningún** check. Sigue vigente lo anotado ayer sobre que el mínimo citado se
mueve y nunca coincide con el **75** declarado en `parametros-vigentes-reversion`.

**Lo que mejoró de verdad:** `POSITION_CHECK_MISMATCH` llegó a **0** (era 4 ayer, 511 en la
semana) y **no hubo ninguna orden rechazada**. `paraLaTorre` quedó en 0/0 por primera vez. Y
los sellos siguen sin sangrar: `sinSello` clavado en **127** con el denominador subiendo de
186 a 188 — los cierres nuevos vienen sellados los dos.

---

### 2026-08-24 · corrida diaria, 425 evaluaciones

**a) Evidencia EN CONTRA de la sugerencia 2 (banda de alejamiento).** Hoy `SIN_ALEJAMIENTO`
mató **162 de 192** evaluaciones de REVERSION (84%), pero los tres motivos más repetidos son
**−0.02% (18), −0.04% (12) y −0.05% (12)** contra un piso de **0.10%**. Eso ya **no es "por
centésimas"**: están a 2–5x de distancia del piso. La banda ya bajó de 0.13 a 0.10 en
`075945c` y la puerta sigue matando la misma proporción (88% en la semana del 16–22, 84% hoy).
Bajarla otra vez no rescataría a estos salvo llevándola casi a cero. **Antes de volver a
tocar la banda el jueves, esta anotación pide releer la sugerencia 2 — el diagnóstico que la
originó (2026-08-13, todo entre −0.09% y −0.12%) ya no describe lo que pasa.**

**b) `VETO_MURO_SOMBRA` descarta cerca de la mitad de lo que llega al final — TENDENCIA.**
Hoy **7 `SIGNAL_BUILT` contra 7 `VETO_MURO_SOMBRA`**; en la semana del 16–22, **50 contra 50**.
Las etapas son terminales y mutuamente excluyentes (los conteos suman exacto las evaluaciones:
198+192+35 = 425), así que no es la misma señal contada dos veces: de cada dos señales que
llegan a esa altura, **una muere en el veto del muro**. La proporción se sostiene en dos
ventanas de tamaño muy distinto, o sea que es estructural, no ruido de un día.
**No hay propuesta:** falta saber si las vetadas habrían ganado o perdido, y eso lo contesta
la sombra, no el embudo.

**c) El escalón de `minScore` a 90% tras un perdedor cierra el día por muy poco.** Los **12**
`SCORE_FAIL` de TENDENCIA de hoy llevan todos el sufijo *«el trade anterior de hoy cerró en
$-60 — se exige 90%»*. **3 de esos 12 marcaban 80%**, que es el mínimo normal declarado. Una
pérdida de $60 subió la puerta y con eso se descartaron 3 señales que cumplían el estándar
habitual. El mismo patrón está en la semana (9 rechazos a 75% tras un cierre de −$45) y en la
anterior (22 rechazos a 85% tras uno de −$245). **Pregunta para el jueves, no propuesta:** el
escalón, ¿está calibrado por tamaño de la pérdida o se dispara igual con $60 que con $245?

**d) El `minScore` de REVERSION no citó 75 ni una sola vez hoy.** Los `SCORE_FAIL` citan
**«mínimo 54.5%»** (9 veces) y **«mínimo 37.8%»** (2). El bloque `parametros-vigentes-reversion`
de CLAUDE.md declara `minScore: 75`, y el 22-ago todavía aparecían 27 rechazos citando 75.
Los umbrales observados son múltiplos de 1/11 (9.1%, 45.5%, 54.5%), o sea que el denominador
de la normalización se mueve. Puede ser correcto —el diseño de puertas binarias saca pesos del
total— pero **el manual declara un número que el robot no está citando**, y ese bloque existe
justamente para que eso no pase.

**e) Sospecha de bug de trazabilidad en `TIME_STOP`** — ver PENDIENTE DE DECISIÓN abajo.

**Lo que mejoró y conviene no perder de vista:** el sangrado de sellos **paró**. `sinSello`
quedó clavado en **127** mientras el denominador subió de 183 a 186 — los 3 cierres nuevos
desde el sábado traen sello los 3. El 127 es **deuda histórica congelada, no una fuga activa**,
y el parte no distingue una cosa de la otra.

---

### REV-AP-1. Distancia mínima restante al objetivo en la reversión de apertura — REVERSION, impacto MEDIO (para viernes)

Desde el 2026-10-13 la apertura no entra si el spot en vivo ya tocó la EMA10 de 2m (bug
arreglado, histórico § *La señal vieja y las 3 entradas apiladas*). Lo que queda abierto es si
además se exige un **mínimo de puntos restantes** al objetivo: el 2-oct el objetivo estaba a
1,96 pts al cierre de la vela, y un credit spread de delta 0,50 no recupera el cruce con 2 pts.
`apertura.entrada.restantePtsAlEntrar` ya se graba en cada ejecución para medirlo.
Cambia qué trades existen → es cambio de estrategia, no bug.

### FONDEO-MES-1. Señales de día de A y B calculadas sobre el MES en vez del SPX — FONDEO, impacto ALTO (para el viernes 4-dic)

Hoy, de 9:30 a 4 pm, A y B toman la señal 15m/2m calculada sobre el **SPX** y la ejecutan al
precio del **MES**. Desde el 3-dic los gráficos están separados (SPX = sugerencia con Discord;
MES 24h = ejecución), pero la regla sigue cruzando las dos series.

Lo que lo motiva (3-dic, observación de Guillermo: *"el MES se adelanta al movimiento"*): ese
día la fase 15m del MES pasó a **Fase 2 a las 10:15** y la del SPX seguía en **Fase 4 hasta las
11:15** (neutral a las 11:30). No es que el MES adivine: sus EMAs de 15m ya digirieron la noche
(caída hasta ~7.310 a las 8 am y rebote), mientras que las del SPX saltan del cierre de ayer a la
apertura de hoy y arrastran ese hueco ~5 horas (la EMA20 de 15m). En días sin movimiento de
noche las dos fases deberían coincidir casi siempre.

Qué medir antes de decidir: con los días de MES que hay guardados (desde el 1-dic, dxLink da
~6), comparar señal por señal (hora, lado, precio de entrada y resultado con stop/metas de A y
B) la versión SPX contra la versión "todo MES". Separar días con gap/movimiento nocturno de días
sin él. Con tan pocos días es probable que salga MUESTRA INSUFICIENTE: decidir igual si se junta
muestra en sombra (calcular las dos y operar una).

### REV-APERTURA-15 (21-dic-2026) — Reversión de apertura: spread de 15 puntos y gatillo en velas de 1 min · REVERSION, impacto MEDIO — ✅ APLICADA el 21-dic, rige desde el martes 22-dic (Guillermo: "programala ya, que empiece manana")

> Tras el backtest se cambió lo aprobado: la salida a +$55 (antes de comisiones) se descartó porque cortaba las ganadoras (entrada de hoy + 15 pts: +$546 solo EMA contra +$196 con $55) y el gatillo pasó a velas de 1 min (24-nov→21-dic: +$206 en 2m contra +$520 en 1m). Salida: solo el toque de la EMA 10 de 2m, stop y time stop sin cambios. Ver CLAUDE.md § 3a.

**Decisión de Guillermo (lunes 21-dic):** *"si, dejemosla asi, unica diferencia: hacemos spreads de 15 puntos con salida de 55 dolares o el toque a la ema 10 en 2 minutos, lo primero que ocurra"*.

- Hoy: credit spread de 10 pts (`smaReversion.spreadWidth` 10, delta 0,50), sale solo al tocar la EMA 10 de 2m, al pasar el stop (extremo de 5 velas ± 2) o a los 30 min.
- Cambio: ancho **15** pts y una salida más: **cerrar en cuanto la posición gane +$55** (1 contrato; supuesto: neto de comisiones, ≈ $62 bruto), o al tocar la EMA 10 de 2m, lo primero. Stop y time stop no cambian.
- Contexto: 12 trades −$86 (sin el error del 2-oct, 9 trades +$207); 25 señales de Tradier nunca se llenaron. Revisar a los 30 trades.
- Ojo: `spreadWidth` vive en `spx_config.json` del volumen (gotcha 1 y 2: leer la config completa y mandarla entera). Ver si el ancho es propio de la apertura o compartido con la media mañana (sombra).
- No retroactivo; nueva huella de versión.

## Decisiones pendientes (no son sugerencias, son cosas sin responder)

- ~~**¿Por qué el `minScore` de REVERSION cambia entre 37.8%, 54.5% y 75% en el log?**~~
  **CERRADA el 2026-09-03.** No era deriva ni corrupción: `calcReversionScore`
  (`src/spx_indicators.js:669`) reescala el listón cuando hay puertas binarias, con
  `minScore = (minScoreBase − pesoEnPuertas) / totalWeight × 100`. El número que imprime el log
  es el **equivalente del `minScore` de config sobre la escala post-puertas**, y cambia cuando
  cambia qué puertas se consumieron ese ciclo — por eso 37.8 / 54.5 / 75 en días distintos.
  Anotado como sospechoso el 24, 25, 26 y 28-ago y el 01 y 02-sep; **deja de contarse como
  hallazgo.** Lo que sí queda vivo, y es otra cosa, es que producción tiene
  `smaReversion.minScore: **72**` y `parametros-vigentes-reversion` de CLAUDE.md declara **75**.

- ~~**¿El score de REVERSION tiene un check muerto?**~~ **CERRADA el 2026-09-03.** Venía de dos
  días con «0% clavado, 15 veces» (01 y 02-sep). El 03-sep la misma función produjo **0%,
  33.3%, 44.4%, 55.6%, 96% y 100%** en una sola sesión. El 0% era mercado, no instrumento.

- ~~**¿El motor debería exceptuar `CIERRE_1DTE_HORA_TOPE` del chequeo de `camposFaltantes`?**~~
  **CERRADA el 2026-09-10 — sí, se exceptúa.** `scripts/calidad_datos.py` lo lista en
  `MOTIVOS_SIN_COTIZACION` y ya no le pide `edadCotizacionTPSLSeg`/`fuenteCotizacionTPSL`.
  (nuevo, 2026-09-03). Hoy entró a la lista con 1/1 en `edadCotizacionTPSLSeg` y
  `fuenteCotizacionTPSL`, pero su propia razón dice *«cierre por tiempo, sin evaluacion de
  precio»*: no consulta cotización, así que no tiene ninguna que sellar. **Es un falso positivo
  del reporte**, no un cierre sin instrumentar, y si se deja va a engordar el conteo del hueco
  real de `TIME_STOP`/`PRECIO_OBJETIVO` hasta hacerlo ver más grande de lo que es. Es la misma
  disyuntiva de la pregunta de abajo, opción 2, aplicada a otro motivo. **Sí o no.**

- ~~**¿NEUTRAL debería tener cupo propio de posición, como ya lo tiene REVERSION?**~~
  **CERRADA el 2026-09-10 — la pregunta previa se contestó: el IC 1DTE heredado NO bloquea.**
  Tratado como bug y resuelto en `3022dfc` («El IC 1DTE seguia frenando al direccional y al
  0DTE la manana siguiente»): `hasLocalOpenSPXWPosition()` excluye `expType === '1DTE'`. Lo
  que queda de convivencia entre neutral y direccional es la propuesta 7 de Pendientes. (nuevo,
  2026-09-03). Hoy el GEX giró a positivo por primera vez en cinco sesiones —el régimen que el
  Iron Condor necesita— y **29 de sus 39 evaluaciones murieron en `POSITION_OPEN`**, con el
  cupo SPXW tomado por el 1DTE de ayer (hasta las 10:30) y después por dos direccionales. Solo
  7 ciclos llegaron a evaluar su gate. **No es una propuesta todavía** —falta ver si se repite,
  un día con dos direccionales largos puede ser casualidad— pero la pregunta previa sí se puede
  contestar sin más muestra: **¿un IC 1DTE heredado de la noche anterior debería contar como
  posición que bloquea al 0DTE de la mañana siguiente?** Sí o no.

- ~~**¿Un cierre por `TIME_STOP` está dejando de escribir la trazabilidad de su cotización?**~~
  **CERRADA el 2026-09-10 — opción 1: se escribe la fuente/edad del spot.** Desde el despliegue
  del 10-sep, `TIME_STOP`, `PRECIO_OBJETIVO`, `PRECIO_INVALIDACION` y `CIERRE_PRE_CLOSE_30MIN`
  de la Reversión escriben `fuenteCotizacionTPSL = 'spot_<fuente>'` (`spot_sigma`/`spot_yahoo`)
  y `edadCotizacionTPSLSeg` = edad del spot. Los cierres anteriores no se pueden completar:
  `calidad_datos.py` los cuenta aparte como **legado** (corte `2026-09-10T20:00:00Z`, porque
  los del propio 10-sep salieron antes del despliegue) y el hallazgo mide solo los nuevos.
  (anotado 2026-08-24). Aparece un motivo nuevo en `camposFaltantes`: `TIME_STOP` sin
  `fuenteCotizacionTPSL` **ni** `edadCotizacionTPSLSeg`, en **1 de 1 (`todos: true`)**. No
  estaba el 22-ago. Si el camino de código no escribe esos campos nunca, es un **bug** —es
  justo la trazabilidad que faltaba el 2026-08-08, cuando el spot llegaba 16 min tarde y no
  había cómo saberlo— y se corrige el mismo día. Con **n=1** no puedo separar «ese camino no
  lo escribe» de «ese cierre puntual no lo tenía», y por eso no lo escalo como bug confirmado.
  **Pregunta de sí o no: ¿se revisa el camino de `TIME_STOP` ahora, o se espera a un segundo
  caso?**

  > **Actualización 2026-08-25 — llegó el segundo caso, y la pregunta se contestó sola.**
  > Ahora son **2 de 2, `todos: true`** en los dos campos. Dos cierres por `TIME_STOP` en dos
  > días, ninguno con trazabilidad de su cotización: ya no se sostiene la lectura de «ese
  > cierre puntual no lo tenía». **Esto pide tratarse como posible corrección (bug), no como
  > ajuste** — no espera al viernes. Lo que falta es una sola cosa: confirmar en el código que
  > la rama de `TIME_STOP` no pasa por donde se sellan esos dos campos. **No lo toqué**
  > (implementar no es mío). Queda escalado.

  > **Actualización 2026-08-26 — confirmado en el código. Ya no es hipótesis.**
  > Van **4 de 4, `todos: true`**, tercer día seguido (1/1 → 2/2 → 4/4). Y la causa está a la
  > vista: los dos campos se escriben en `server.js:9127-9128` y `9820-9821` (los otros dos
  > monitores) y en `11526-11527` para el cierre manual. La rama de `TIME_STOP` de la Reversión
  > (`server.js:11172`) **no pasa por ninguna de las tres** — decide por conteo de velas y
  > precio del SPX, y las cotizaciones de las patas las pide después, solo para el colchón de
  > precio, sin sellar la trazabilidad. No es casualidad de muestra: es el camino.
  >
  > **Dos salidas posibles, y la elección no es mía:**
  > 1. Escribir los campos en esa rama con la fuente/edad del **spot** que sí se usó para
  >    decidir (`precioSPXFresco`), que es la trazabilidad que de verdad falta ahí.
  > 2. Aceptar que para `TIME_STOP` esos campos no aplican (no hay cotización de patas en la
  >    decisión) y que **el motor deje de contarlos como faltantes** para ese motivo.
  >
  > La primera arregla el dato; la segunda arregla el reporte. Hacer ninguna deja el hallazgo
  > repitiéndose todos los días sin significar nada. **Pregunta de sí o no: ¿1 o 2?**

- ~~**El gate de Crédito/Riesgo no deja rastro en el embudo**~~ **CERRADA el 2026-09-10 — sí,
  etapa propia `GATE_CREDITO_RIESGO`.** `processDirectionalEntry` sigue escribiendo el
  `SIGNAL_BUILT` (DIR-1/`sombra_direccion.py` juzga la dirección de todas las construidas) y,
  si el gate omite la orden, escribe una segunda fila `stage: 'GATE_CREDITO_RIESGO'`,
  `passed: false`, con `creditoRiesgoPct`/`minCreditoRiesgoPct` en el snapshot.
  `calidad_datos.py` la muestra pegada a `SIGNAL_BUILT` («de ellas N no llegaron a orden») y
  no la suma como evaluación nueva. (nuevo, 2026-08-26). Hoy mató 14 de
  16 señales de TENDENCIA y no figura como etapa: se aplica después de `SIGNAL_BUILT`, así que
  el embudo reporta esas 14 como señales construidas. No es un error de decisión —el gate hizo
  lo correcto— sino que **la última etapa del embudo no significa lo que parece**. ¿Se agrega
  una etapa al log para los descartes posteriores a `SIGNAL_BUILT`, o se deja y se documenta?

- ~~**`smaReversion.earlyExitPct` está en 0.6**~~ **CERRADA como pregunta el 2026-09-10 —
  pasa al Auditor como propuesta.** Es la **propuesta 8** de Pendientes (`REV-8` en
  `scripts/veredicto_sombra.py`). **Retirada ese mismo día: 0.6 es la decisión vigente del
  usuario (09-ago, `e376fea`).** No se toca el valor: sigue en 0.6. El
  usuario lo había subido explícitamente a **0.9** el 2026-08-02. Apareció en 0.6 el
  2026-08-13 junto con el `minScore` en 0, que sí se confirmó como config corrupta y se
  restauró. Ver la sección "Config de producción a la deriva" en CLAUDE.md.

- ~~**¿Se arregla la apertura de NEUTRAL para que estampe `paperEntry`?**~~ **CERRADA el
  2026-09-10 — no era un bug vivo.** Verificado en `/api/tradier/executions`: las 3 aperturas
  del IC desde el 27-ago (`tex-1787860158036`, `tex-1788378380541`, `tex-1788465025648`)
  traen `paperEntry` y `paperPnl` confiables. El caso que lo disparó, `tex-1787774500000`
  (abierto el 26-ago, TP el 27-ago), es una ejecución **reconstruida a mano** —id redondo
  `...00000`, no pasó por el camino de apertura—; el otro sin marca, `tex-1786736895624`
  (14→17-ago), es anterior. Sin cambio de código. (anotado 2026-08-27, revisión semanal).

- ~~**¿El motor avisa cuando la ventana de comparación arranca antes que la fila más vieja del
  log?**~~ **CERRADA el 2026-09-10 — sí.** `calidad_datos.py` (`ventana_recortada`) pone
  primero en HALLAZGOS «VENTANA RECORTADA: el log arranca el X … faltan ~N horas de sesión;
  los (antes n) van subestimados» cuando la ventana actual o la anterior pide más de lo que
  el tope de 5.000 filas conserva. (anotado 2026-08-27, revisión semanal).

---

## Aplicadas

### El piso de crédito y el límite de precio, desacoplados · **2026-08-13**

Era la sugerencia 2. **Se resolvió el mismo día en que se anotó**, y el backlog la arrastró
nueve días como pendiente — con el Auditor devolviendo `SIN INSTRUMENTO` por ella cada vez
que corría. Queda anotado para que la próxima se cierre al aplicarla.

`limiteDeAperturaVertical()` calcula el límite desde la **prima estimada**
(`prem * (1 − tolerancia/100)` en crédito). `minCreditoAnchoPct` quedó como lo que es —el
gate de **entrada**— y sigue en 0 a propósito por el modo captura. Son dos decisiones
distintas, y mezclarlas ataba el precio de ejecución a un parámetro de estrategia.

**Verificado el 2026-08-22** con `scripts/sombra_credito.py`, que compara por apertura el mid
de la cadena real, el precio de cruzar el spread, el límite calculado y el fill real:

| día | mid | cruzando | límite | fill | vs límite |
|---|---|---|---|---|---|
| 14-ago | $65 | $50 | $49 | $55 | **+6** |
| 13-ago | $65 | $55 | $49 | $50 | **+1** |

**Ningún fill por debajo del límite.** Mediana contra el precio de cruzar: **$0** — se está
cobrando lo que da tomar el mercado, que es lo esperable y sano. Con 2 casos no es una
muestra; el Auditor lo dice así y lo sigue vigilando como su paso 4.

⚠️ **Ojo con la tolerancia.** `toleranciaDeslizamientoPct` está en **100** en producción. Hasta
el 2026-08-20 eso mandaba la orden **a mercado sin decirlo**; desde ese arreglo un valor fuera
de rango cae al 25 documentado en vez de desactivar la protección. El canario todavía lo
describe como *«orden a mercado, deliberado 16-ago»* — **ese comentario quedó viejo** y
conviene corregirlo antes de que alguien decida sobre él.


### Reversión — el stop se valida en 5m, no en 2m · **2026-08-05**

Entró **fuera de la cadencia viernes/sábado** por decisión explícita del usuario: no era un
ajuste sino una desviación del diseño ya validado la semana anterior ("5 minutos decide, 2
minutos afina" — el 2m nunca decide el setup, y el stop es una decisión de setup). Mantenerlo
en 2m costaba los trades de lo que quedaba de semana.

Medido: el rango mediano de una vela de 2m (4,58 pts) es igual a la excursión adversa mediana
del propio hold (4,70 pts) — el stop estaba dentro del ruido. Con 5m, la réplica de los 69
trades lleva los cierres por objetivo de 20% a 36% y los stops de 78% a 59%.

**A vigilar, no está demostrado:** que mejore la plata. Un stop 1,66x más ancho da pérdidas
más grandes; si la pérdida media crece en la misma proporción, la mejora del win rate se
cancela exacto. **La variable a seguir es la pérdida media, hoy en $39.** Cada ejecución nueva
graba `stopTimeframe` para poder separar las muestras.

---

## BUG-BASE-ROLL (9-dic-2026) — la base MES−SPX usa el contrato viejo la noche del cambio de contrato

Es un bug, no una regla: se puede arreglar cualquier día, **antes del próximo cambio (11-mar-2027 en la noche)**.

La noche del 9-dic el MES pasó de diciembre (MESZ26) a marzo (MESH27) a las 6 pm. `FondeoDemo.base()` mide MES − SPX
con `velasMes(fechaET)`, o sea con el contrato del día de calendario (diciembre), y dio **7,05** cuando con marzo era
**~70**. El gráfico MES 24h y `/mes.html` usan marzo, así que en la vista SPX las líneas de C (y arrastrarlas) quedaban
corridas ~63 pts esa noche. Al día siguiente a las 9:31 se corrige solo. Arreglo: en `base()` pedir las velas del
contrato de la sesión en curso (`this.mes.sesion(hoy, contratoDe(sesionAhora().dia).simbolo)`). Guillermo: *"¿es
necesario?"* → se decidió dejarlo anotado.

---

## CONF-1 (13-dic-2026) — no tomar la 2.ª confluencia 15m+5m del día ni las siguientes · DIRECCIONAL (MES/SPX), impacto MEDIO

**Para revisar el viernes 18-dic con el Auditor.** Pedido de Guillermo: *"en algunos momentos veo que en el mismo instante
o velas muy cerca aparece la señal de venta o de compra de 5 min y de 15 min haciendo confluencia… ¿esos trades terminan
siendo efectivos?"*

**Qué se midió.** Cada señal 15m de `senalAlejandro` simulada sola con la regla A/B de la prueba de fondeo (6 MES, $5/pt,
stop 20 que se traslada, mitad en +8 y +12, comisión $11,40). "Confluencia" = la señal 5m en la misma dirección a ≤10 min.
SPX: 16 días (19-nov a 11-dic). MES: 9 sesiones (1 a 11-dic).

| Señal 15m | SPX | MES |
|---|---|---|
| 1.ª confluencia del día | n=13 · gana 69 % · prom +$57 | n=9 · gana 67 % · prom +$41 |
| 2.ª confluencia del día y siguientes | n=13 · gana 31 % · prom −$182 | n=12 · gana 25 % · prom −$186 |
| Señal 15m sola (sin 5m a ≤10 min) | n=12 · gana 92 % · prom +$249 | n=5 · gana 100 % · prom +$289 |

- La confluencia **no** es mejor entrada: la 15m sola es la que más gana.
- La 1.ª confluencia del día gana poco pero gana. Las siguientes pierden ~3 de cada 4.
- Lectura probable: varias confluencias en un día = mercado de lado, cada señal llega tarde. Caso típico: 11-dic, 4
  confluencias en SPX, las 4 al stop, −$3.492.
- Días con ≥3 señales 15m: confluencia gana 42 % (SPX) y 35 % (MES); la sola sigue en 89–100 %.

**Propuesta.** Desde la 2.ª confluencia 15m+5m del día (misma sesión), no entrar con la señal 15m. La 1.ª queda igual.

**Antes de aplicar.** Muestra chica (9–13 por grupo). Correrla en sombra con el Auditor y pedir MEJORA con n suficiente.
No moverla junto con otro ajuste de impacto ALTO de la misma estrategia.

## FONDEO-B-REENTRADAS (19-dic-2026) — B no toma la re-entrada +2 en adelante · FONDEO (bot B), impacto MEDIO — EN ESPERA

**Anotado por pedido de Guillermo** (*"déjala y anótalo en sugerencias"*), revisando el desplegable de Discord data. **No aplicar todavía:** muestra corta; volver a medirlo con 2–3 semanas más de datos.

Simulación real de B (`simularDia`, 30-nov → 18-dic, esquema de noche viejo), operaciones de **día** por orden de la señal dentro de la tendencia:

| Entrada | Ops | Acierto | Resultado | Factor de ganancia |
|---|---|---|---|---|
| 1.ª | 26 | 77 % | +$2.813 | 3,14 |
| +1 | 10 | 70 % | +$586 | 2,28 |
| +2 o más | 7 | 57 % | −$105 | 0,87 |

Propuesta a evaluar: tope de re-entradas de B en **+1** (de día). Ahorro en la muestra: ~$105 con 7 operaciones, no concluyente. La opción del desplegable (mostrar las re-entradas) **no cambia**: es solo pantalla.

## Reversión de apertura en observación (25-dic-2026)
Backtest de 2 años con el ES de Databento: 245 trades, **−$1.559** con la regla actual. Con z-score y vida media OU (reels de Instagram) la mejor variante dio −$252, sin mejora estable. Guillermo: *"si, dejala corriendo"*. Sigue en la demo sin cambios. **Revisar a fin de enero de 2027** contra el backtest; si sigue perdiendo, proponer pausarla (viernes o sábado). Informe: `01_Sigma\mentoria alejandro\estrategias automatizadas\04_reversion a la media\gap_apertura_ema10_2m\backtest_2026-12-25_zscore_ou\RESULTADO.md`.
