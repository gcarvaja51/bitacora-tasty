# Historial técnico — Bitácora Tasty

> **Qué es este archivo.** Hasta el 2026-08-28 todo esto vivía en `CLAUDE.md`, que se
> carga entero en el contexto de cada sesión de Claude Code. Había llegado a 203.678
> caracteres (tope recomendado: 150.000), y la mayor parte eran **autopsias de bugs ya
> resueltos**: valiosas para entender por qué el sistema es como es, pero no reglas que
> haya que tener presentes en cada conversación.
>
> Así que se separó: `CLAUDE.md` quedó con lo **vigente** (reglas, parámetros, gotchas
> activos, normas del usuario) y este archivo conserva el registro completo, **verbatim y
> sin recortar**. Los títulos de sección se mantuvieron idénticos para que los punteros
> desde `CLAUDE.md` sigan resolviendo.
>
> **No se borró ni se resumió nada de lo que había.** Si algo de acá contradice a
> `CLAUDE.md`, manda `CLAUDE.md`: este archivo describe el estado del sistema en la fecha
> de cada sección, no necesariamente el de hoy.
>
> Al arreglar un bug nuevo, la autopsia va acá; la regla que queda viva va a `CLAUDE.md`.

---

## Puerta de escritura: clave para todo lo que escribe — arranca en AVISO (2026-11-16)

**Por qué.** 56 direcciones POST/PUT/DELETE/PATCH del servidor no pedían clave (configuración del robot, pánico, cerrar
posiciones, borrar ejecuciones, forzar entradas). Solo 6 tenían la suya (clic, Iron Balls, Señales Sigma). Guillermo: "cerrarlas
ya", y luego "aviso un día" para no dejar por fuera a ningún programa.

**Qué quedó (`c4e93ab`, sw v50).** `src/puerta.js` como middleware único. Estados: sin `BITACORA_TOKEN` apagada; con token,
AVISO (deja pasar y anota); con `BITACORA_PUERTA=cerrada`, 401. La clave va en `x-bitacora-token`, cookie `bitacora_token` o
`?k=` (TradingView). `GET /api/puerta/estado` y `GET /api/puerta/avisos` (este pide la clave). La app carga `public/puerta.js`,
que manda la clave y la pide una vez por dispositivo cuando el servidor la exige. La clave vive en `.clave_puerta` (PC, fuera
de git) y en Railway; nunca en el chat ni en el repo. De `public/` salieron una copia vieja de `server.js` y dos respaldos.

**Marcha atrás.** Borrar `BITACORA_TOKEN` en Railway: todo queda como antes, sin republicar.

**Falta para cerrarla (17-nov, después del cierre).** 1) Leer `/api/puerta/avisos`: es la lista real de quién escribe sin clave.
2) Ponerles la clave (leyéndola de `.clave_puerta`): `gamma_daemon/index.js` y sus hermanos (niveles de Sigma: si queda por
fuera el robot opera sin muros), `capturar_niveles.mjs`, `scripts/enviar_premercado.ps1`, `activar_demo_tasty.ps1`,
`reactivar_auto_execute.ps1`, la subida del PDF de trade (skill informe-trade y `pmbot/grafico_trade.py` e `informe_spx.py`:
solo la cabecera, sin tocar la lógica del bot) y las skills que escriben con curl. 3) Si hay webhooks de TradingView en uso,
Guillermo agrega `?k=` en la alerta. 4) `BITACORA_PUERTA=cerrada` en Railway, fuera de horario de mercado, y humo.

## Captura de Sigma del mediodía: rota desde el 12-oct, arreglada (2026-11-17)

**Síntoma.** `SigmaMaxPainMediodia` (11:00) llevaba sin una sola lectura desde el 12-oct (última foto buena: 9-oct) y el
verificador de las 12:30 mandaba un aviso rojo diario. Guillermo: "actívala".

**Causa (dos cambios de Sigma Terminal, ninguno de sesión).**
1. Tradujo la pantalla: el buscador de símbolo pasó de "Search symbol…" a "Buscar símbolo…" y `seleccionarSimbolo()`
   lo buscaba por el texto en inglés ("no aparecio el buscador de simbolo").
2. En el rediseño del 14/15-oct los vencimientos pasaron a la cinta `expiration-ribbon_ribbonDate__` (con `data-date`).
   `readExpiry()` se adaptó entonces, pero `readExpiryChips()` y `seleccionarExpiry()` no: devolvían cero chips
   ("sin chips utiles").

**Arreglo.** En `gamma_daemon/sigma.js`: el buscador se toma dentro del desplegable (`greeks_dd__`), sin depender del
idioma; `readExpiryChips()` lee la cinta y devuelve la misma forma de antes (la etiqueta ahora es la fecha ISO);
`seleccionarExpiry()` clickea por `data-date` y confirma leyendo esa fecha. El formato viejo queda de respaldo.
Estas dos funciones también las usa `capturar_niveles.mjs` (niveles históricos), que sufría lo mismo.
El lazo del daemon no las usa; el daemon en marcha no se reinició.

**Vencimiento objetivo automático.** `correr_captura_mediodia.ps1` y `verificar_captura.ps1` (carpeta
`06_vencimiento de opciones`) tenían escrito a mano el 16-oct. Ahora calculan el próximo mensual (tercer viernes);
`-Exp` sigue sirviendo para forzar otro. Respaldos `.bak_20261117`.

**Probado a mano (4:30 a. m., mercado cerrado, carpeta de prueba borrada después).** AAPL+BE: 43 lecturas; SPX+SPY: 85
lecturas, con el 20-nov marcado como mensual; Sigma queda de vuelta en SPX. Ahora la cinta muestra TODOS los
vencimientos (SPX 54, acciones ~20): la corrida completa de 72 símbolos pasa de ~530 a más de mil lecturas y tarda unos
35-40 minutos (antes ~8), dentro de la ventana de dos horas. **Falta verla correr sola a las 11:00.**

**Toma del cierre, también automática (mismo día, "arregla y organiza").** `correr_captura_cierre.ps1` ya no lleva las
fechas a mano: toma el miércoles, jueves y viernes de la semana del vencimiento mensual (noviembre: 18, 19 y 20), y
`scripts/46_maxpain_siguiente.py` cruza los vencimientos del jueves, viernes y lunes siguiente (19, 20 y 23-nov); pasado
ese lunes ambos saltan al mes siguiente. La tarea `SigmaMaxPainCierre` dispara a las 14:30 y a las 15:30 locales y el
script solo toma entre las 15:20 y las 15:59 de Nueva York, así no hay que moverla en cada cambio de horario
(respaldo `_backup_tareas_20260831/SigmaMaxPainCierre_antes_20261117.xml`). Respaldos de los scripts en
`06_vencimiento de opciones/_respaldos_20261117/`. Primera toma real: 18-nov 15:30.

**Pendiente de diagnóstico.** `Bitacora_Captura_Niveles` (9:45 y 15:40) no guarda nada desde el 16-oct. Hasta fines de
octubre fallaba por lo mismo de arriba (ya arreglado); desde el 30-oct muere antes, con "Navigation timeout of 90000 ms"
al abrir Sigma, solo en horario de mercado (a las 4:30 a. m. la misma apertura funciona). Sospecha sin confirmar: el PC
sin memoria (0,7 GB libres de 15,7 el 17-nov de madrugada; ese día se liberaron ~3 GB). Mirar la corrida de las 9:45.

## La carpeta Pipe (bot de Polymarket) se mudó afuera (2026-11-17)

**Pedido.** Guillermo: "deja solo la de afuera… ajusta lo que debas ajustar, hazlo ya". Había dos carpetas: la viva en
`01. guillermo carvajal/01. Trading/01_Sigma/Pipe` (el bot corría desde ahí) y una copia del 16-nov 12:45 en
`01. guillermo carvajal/01. Pipe`, sin nada propio (comparadas archivo por archivo).

**Qué se hizo (3:53 a 3:55, mercado cerrado).** Bot detenido con el archivo `STOP`; la copia vieja a la papelera; la viva
movida a **`C:\Users\gcarv\Documents\CARPETA PERSONAL\01. guillermo carvajal\01. Trading\01. Pipe`**; tarea programada
"Polymarket Bot" apuntando a la ruta nueva (respaldo `_backup_tareas_20260831/Polymarket_Bot_antes_20261117.xml`);
`senales-sigma/exportar_excel.py` escribe ahora el Excel de Iron Balls en `01. Pipe/IRON BALLS - señales/`
(respaldo `.bak_20261117`). El código del bot no se tocó: todas sus rutas son relativas. Bot y vigilante arriba de nuevo.

**Ojo.** Donde este historial diga `Pipe/polymarket-bot`, hoy es `01. Pipe/polymarket-bot`. `01_Sigma/Pipe` ya no existe.

## Demo Tasty — fase 2 publicada: Robot SPX con meta y espejo, Manuales a $10.000, informe diario (2026-11-16)

**Pedido.** Guillermo: "vamos con fase 2". Decisiones suyas: Tradier en **espejo** durante la semana en paralelo; las
estrategias, todas de una vez; Entradas Manuales a **$10.000 conservando el historial**; la pregunta "¿ejecutamos?" en la
ventana del PC; meta de **$200/día** (probó subirla a $300 y la dejó en $200: "dejemos eso quieto").

**Reglas vigentes que nacieron acá.**
- Meta del día = ganancia CERRADA del día (fecha de Nueva York), neta. Lo abierto sigue su curso.
  Robot SPX: al llegar a la meta **no abre más** hasta mañana (queda `META_DIA_ALCANZADA` en el log de decisiones, sin alerta
  al teléfono). Entradas Manuales: **no frena, pregunta**. Señales Sigma e Iron Balls: sin meta.
- El libro Robot SPX se comporta como una cuenta de $10.000: antes de abrir mira su poder de compra (`sin_bp`).
- El espejo solo copia lo que Tradier **llenó** (no señales canceladas), después de encenderse, y con máximo 180 s de retraso.
  Cierra cuando Tradier cierra, cruzando el spread. Sin precio por 20 min asienta con el resultado de Tradier y lo marca
  `salidaDeTradier` (no cuenta como comparable). Nunca manda órdenes: solo dry-run.

**Qué se publicó (cada paso con su "dale").**
1. `75c4c71` (sw v48) — `cuentaDemoTendencia` con `pnlHoy`, `metaDia`, `metaAlcanzada`, `porEstrategia`; freno del libro antes
   de `ejecutorTasty.abrirDemo` en `server.js` (`LIBRO_META_DIA`, por defecto 200); `clic_real.js` con capital mínimo $10.000 y
   `metaDia()` en el preview (`CLIC_META_DIA`). En el PC, `Pipe/polymarket-bot/pmbot/tv_spx.py` muestra la ventana "meta del
   día… ¿Ejecutamos?" solo en modo demo (respaldo `tv_spx.py.bak_20261116`). La lógica del bot de Polymarket no se tocó.
2. `bb4e823` (sw v49) — `src/espejo_robot.js`: Mediodía, Iron Condor (NEUTRAL) y Reversión copiados de Tradier al libro Robot
   SPX. Revisión cada 10 s de 9:30 a 16:30 ET. Apagar: `ESPEJO_ROBOT=apagado` en Railway. `GET /api/libros/robot`. Tablas
   "Robot SPX por estrategia" y "Espejo: Tradier contra Demo Tasty" en la hoja Comparar.
   Ojo en el historial de git: `241980a` subió la meta a $300 (pedido que Guillermo canceló); nunca llegó a producción sola y
   `bb4e823` la devolvió a $200.
3. `bc30883` — informe diario de los cuatro libros: `src/informe_diario.js` (función pura), `GET /api/libros/diario?fecha=`,
   `scripts/informe_libros.py` (PDF + WhatsApp, sin Claude) y `scripts/ejecutar_informe_libros.cmd` (el correo lo manda Claude
   con lo ya calculado). Tarea programada **Bitacora_Informe_Libros**, lunes a viernes (16:30 al publicarse; 16:15 desde esa misma noche); se salta los
   festivos. Salida en `informes_libros/` (fuera de git). Solo se envía a Guillermo. Primera corrida real: 16-nov 22:06, OK.

**Lo que NO entró en la fase 2.** La Rueda: no tiene trades automáticos desde el 15-sep (sus señales esperan aprobación a
mano y nunca hubo asignación). **Descartada** por Guillermo el 16-nov: La Rueda no entra al Demo Tasty (no se construye la asignación simulada ni la llamada de margen).

**Pendiente de ver en vivo (17-nov).** Primer trade copiado por el espejo y su retraso (Tradier tarda ~41 s en llenar, p90
88 s); cierre del gemelo cuando Tradier cierra; el Direccional parando a los $200; la ventana "¿ejecutamos?"; el informe de
las 16:30 saliendo solo.

**Deudas anotadas.** (a) RESUELTA el 16-nov: Guillermo movió `Bitacora_Contador_Diario` a las 16:15 (respaldo de la tarea en `_backup_tareas_20260831/Bitacora_Contador_Diario_antes_20261116.xml`). Antes: corría a las 15:45 hora Colombia: en horario de invierno eso es ANTES del
cierre de NY (su nota dice 16:45 ET, que solo vale en verano). (b) La sesión de Claude del PC vence entre el 20 y el 23-nov:
sin renovarla (`claude auth login`) las tareas que usan `claude -p` dejan de entregar. (c) Cuando se apague Tradier, Mediodía,
Iron Condor y Reversión tienen que correr nativas en el demo: el espejo se queda sin fuente.

**Informes de cierre a las 16:15 (Guillermo, 16-nov: "los informes de cierre todos a la misma hora 16:15").** `Bitacora_Contador_Diario`,
`Cierre_del_Dia_SPX` (antes 15:00 y 16:00; su lanzador ya exige que en NY sean las 16 o más) y `Bitacora_Informe_Libros` (antes 16:30).
Respaldos de las tres tareas en `_backup_tareas_20260831/*_antes_20261116.xml`. No se tocaron `Senales_Sigma_Seguimiento` (15:30) ni
`SigmaMaxPainCierre` (14:30).

**Sigue.** Semana en paralelo comparando Tradier contra Demo; después, apagar Tradier con el "sí" de Guillermo y archivar.

## Demo Tasty — fase 1 publicada: libros Señales Sigma e Iron Balls (2026-11-16)

**Pedido.** Guillermo: quedarse con 3 bitácoras (Tasty real, Polymarket, Demo Tasty) y que el Demo Tasty tenga libros
separados de $10.000 que nunca se suman: Entradas Manuales, Señales Sigma, Robot SPX e Iron Balls. Solo TastyTrade para
las posiciones demo (cadena real, dry-run, comisiones reales, nunca órdenes). Diseño: doc "Diseño Bitácora Demo Tasty".

**Reglas vigentes que nacieron acá.** Señal Sigma vive 30 min (si no se pudo entrar: "vencida, no tomada"; publicada con
el mercado cerrado cuenta desde la apertura siguiente). Meta de $200/día por libro solo en Entradas Manuales y Robot SPX
(fase 2); Señales Sigma sin límite. Barrido: Sigma 9:30–16:00 ET cada 2 min; Pipe 9:45–16:00 cada 2 min; Operaciones
(Alejandro/Emerson) cada 10 s, porque entra y sale en minutos (16-nov: dentro 11:11 ET, fuera 11:15 ET).

**Qué se publicó (en orden, cada paso con su "dale").**
1. `9c37fd8` — `src/sigma_senales.js` (parser), `src/libro_senales.js` (libro), endpoints `/api/libros*`, selector de libro y
   hoja Comparar en `public/tradier.html` (sw v47), `disponibleLibro` en `ironballs_demo.js`. Humo contra prod: 474 OK.
2. Importadas al libro las 12 posiciones de `senales-sigma/datos/demo.json` (`POST /api/libros/senales/importar`), marcadas
   `antesDeLaRegla`. Realizado −$190 igual al demo local. Un segundo import se rechaza.
3. PC: tarea programada **Lector_IronBalls_Sigma** (al iniciar sesión, `scripts/oculto.vbs` → `ironballs/start.bat`). Lee
   Canal Oficial, Chat VIP, Operaciones y Notificaciones 5 Sigma. Los 60 mensajes viejos del canal Sigma quedaron vistos.
4. Vultr (`/home/ubuntu/ironballs-lector`, servicio `ironballs-lector`, solo Operaciones): `lector.js` v3 + `src/sigma_senales.js`.
   Respaldo: `ironballs/lector.js.v2_20261116` y `estado.json.bak_20261116`.
   `5db7334` — ritmo por fuente (`cada`): Operaciones 10 s, el resto 2 min. Subido a Vultr y al PC.
5. Excel automáticos: `senales-sigma/exportar_excel.py` corre al final de cada corte de señales (`ejecutar-informe.cmd`, sin
   depender de Claude) → `Registro_Senales_Sigma.xlsx` y `Pipe/IRON BALLS - señales/Registro_Iron_Balls_Demo.xlsx`.
6. Informe de señales: `generar_pdf.py` lee el libro (`GET /api/libros/senales?marcar=1`) en vez de `demo.json` y marca
   "Entraste tarde: X" con el campo `entre_at`. El demo local quedó congelado (ya no se corren `motor.py pendientes`/`validar`).
   Respaldos `.bak_20261116` del generador, del SKILL.md y del .cmd.

**Pendiente de ver en vivo (17-nov).** Primera señal real de Sigma entrando sola al libro; Operaciones a 10 s; corte de 8:00.

**Fase 2.** Publicada el mismo 16-nov: ver la sección de arriba.

## Una pestaña de Sigma trabada se reusaba hasta que el vigilante mataba el proceso (2026-10-02)

**Síntoma.** El 02-oct, de 09:28 a 09:49 ET (la apertura), el daemon no leyó Sigma. El panel
de 15m de TradingView siguió hasta las 09:52 con los muros del premercado: Call 7700, Put
7625, Flip 7678 y GEX **−3.9B**, cuando Sigma ya daba 7750/7700/7690 y GEX **+27.6B**, o sea
el régimen al revés en el gráfico con el que se opera.

**Secuencia.** 09:28 `Sigma Terminal no devolvio el simbolo tras 10s` ×3 → degradado (ciclo
de 2 min) → reintentos sobre **la misma pestaña** → 09:46 el vigilante mata node → el Chrome
recién lanzado también da `Navigation timeout of 90000 ms` (Sigma estaba lento de verdad) →
09:49 vuelve.

**Causa (la parte nuestra).** `ensurePage()` solo descarta la pestaña si un `evaluate(() =>
true)` falla. Una página que no termina de pintar el terminal **sí** responde a eso, así que
el ciclo de error no hacía nada y el siguiente leía la misma pestaña trabada. La única salida
era el vigilante, ~15–18 min después. El 30-sep (`Runtime.callFunctionOn timed out`, 27 min)
tiene la misma forma.

**No es de la apertura.** Huecos >5 min en horario de mercado, 18-sep a 02-oct: 4 de 11 días
entre 09:00 y 10:20 ET, el resto entre 10:44 y 13:48. El daemon no cambia nada a las 09:30.

**Arreglo.** `recuperacion.js` (`crearRecuperador`): por cada fallo seguido de **lectura**
(no del POST), recargar, recargar, relanzar el navegador (`sigma.descartarNavegador()`, que
suelta las referencias antes de cerrar para no colgarse con un renderer muerto), y vuelta a
empezar. Pruebas: `node gamma_daemon/recuperacion.test.mjs`. No arregla un Sigma caído: acorta
el corte cuando el problema es la pestaña.

**Diagnóstico.** La consola del daemon no se guardaba en ningún lado. Desde hoy `start.bat`
manda la salida a `daemon_stdout.log` y cada línea lleva hora ISO, para poder separar la
próxima vez qué parte de un corte fue Sigma y qué parte fuimos nosotros.

---

## La pestaña de Sigma se quedaba en el vencimiento de ayer (2026-09-22)

**Síntoma.** El premercado automático del 22-sep salió con los muros "RANCIOS" (985 min):
el colector no encontró lectura de premercado de hoy y cayó al último ciclo del lunes. A
las 08:34 ET `status.json` decía `premercadoError: "Sigma todavia muestra la cadena del
2026-09-21"`. Guillermo preguntó por qué el informe decía que no se pudo validar contra
Sigma.

**Causa.** El terminal elige el chip 0DTE **al cargar la página**. `ensurePage()` reusa la
misma pestaña mientras responda, y la de ese día se había abierto el lunes a las 12:49 ET
tras un reinicio. Así que el martes el panel seguía en el vencimiento del lunes. Coincide
con la serie del colector: los días buenos (15, 16, 18 y 21) son los días en que el
navegador se había relanzado esa mañana, y los malos (17 y 22), en los que no.

**Lo grave no era el informe.** El cerrojo de vencimiento existía solo en
`runPremarketCycle`. Desde las 09:00 la fase de sesión leyó la misma pestaña y **empujó
al servidor y a TradingView los muros del 0DTE vencido** (Call 7.800, Put 7.750, Flip
7.739, `expiry: 2026-09-21`) con `fresh: true`, de 09:00 a 09:11 ET, hasta que se
reinició el daemon a mano. Ojo con la lectura de esto: esas cifras de sesión **coinciden**
con la primera lectura tras el reinicio (vto 22-sep). Puede que a esa hora el panel ya
mostrara números del día y el rótulo fuera lo único viejo, o que la cadena vieja y la
nueva coincidieran en esos strikes: con lo archivado no se puede distinguir. Lo seguro es
que el rótulo decía otro vencimiento y que nada lo comprobaba en sesión. Las lecturas de
premercado rechazadas no se archivan, así que tampoco se sabe qué mostraba el panel antes
de las 09:00.

**Arreglo.**
- `sigma.recargarTerminal()`: `goto` del terminal en la misma pestaña, sin relanzar
  Chrome.
- `vencimiento.js` → `crearLectorDeHoy`: si el vencimiento no es el de hoy, recarga y
  relee. Lo hace como mucho una vez cada 5 minutos, porque a las 08:15 la terminal puede
  no haber cambiado de día y recargar cada 30 segundos no la apura. Lo usan las dos fases.
- `exigirVencimientoDeHoy` en la fase de sesión: si ni recargando aparece la cadena de
  hoy, el ciclo falla (con aviso al tercer fallo) y no se empuja nada. `expiry: null`
  (rótulo ilegible) no bloquea, igual que antes.
- `vencimiento.test.mjs`: cinco casos, incluido el del 22-sep.

Ese mismo día se rehízo el premercado del 22-sep con la lectura de las 09:11 ET. Los
valores previos quedaron en el bloque `actualizacion_0915` del log de hipótesis.

---

## "Abierto" sale del Calendario (2026-09-07)

**Síntoma, en palabras del usuario:** *"en los resúmenes de cada mes aparece un valor
ejecutado y un valor abierto. no entiendo porqué aparecen valores abiertos de mayo, junio,
julio... son meses más que cerrados, con ganancias o pérdidas."*

No era un bug. `abiertoByDay` calculaba exactamente lo que decía calcular, y su invariante
cerraba con test. El problema era **dónde se enseñaba**.

### Qué mostraba, y por qué confundía

La cabecera del Calendario traía tres números —Ejecutado, Abierto, Total— y el Abierto se
fechaba en **el mes en que nació la campaña**, no en hoy. Así que mayo cargaba con todo lo
que se abrió en mayo y sigue vivo:

| Mes | Ejecutado | Abierto | Qué quedaba vivo |
|---|---:|---:|---|
| feb / mar / abr | +626,32 / −1.530,75 / −547,43 | **0,00** | nada |
| **may** | +564,67 | **−3.144,24** | JBLU 100 acc. (27 el 21-may + 73 el 27-may) −528,08 · GAP 100 acc. asignadas 29-may −2.705,00 · call JBLU $5 10-16 +88,84 |
| **jun** | −424,16 | **−2.179,36** | NU 200 acc. asignadas 03-jun −2.605,00 · call GAP $20 09-25 +239,10 · put SOFI $17,5 09-25 +208,35 · calls NU $14 11-20 ×2 −21,81 |
| **jul** | −53,54 | **0,00** | nada |

Mayo **cerró ganando $564,67** y la cabecera decía **−$2.579,57**. El "Total" sumaba un
resultado con una salida de caja de cuatro meses atrás. El 93% del abierto de mayo y junio
eran las tres asignaciones de La Rueda, que son **compras de acciones** — plata que salió,
no una pérdida. A precio de hoy: NU costó 2.600 y vale 3.074 (+474), GAP costó 2.700 y vale
2.243 (−457), JBLU costó 528 y vale 463 (−65).

Y las calls NU $14 11-20 figuraban en **−21,81**: una call vendida con valor negativo. No
es error — en una cadena de rolls la pata viva carga el arrastre de toda la campaña, y esa
había pagado más en rolls de lo que cobró al abrir.

### Qué hacen las bitácoras de pago

Se revisaron cinco antes de decidir. **Ninguna reparte lo abierto hacia meses pasados.**

| Plataforma | Calendario | Lo abierto |
|---|---|---|
| Tradervue | P&L en la fecha en que se **realiza**; los reportes de detalle *"solo incluyen trades cerrados"* | pestaña Overview |
| TradeZella | *"el P&L no realizado (abierto o flotante) no se muestra y no se incluye en ninguna estadística"* | no lo muestran |
| TraderSync | realizado y parcial-realizado | no hay no realizado |
| TradesViz | *"P&L realizado por día, con base en ejecuciones cerradas"* | pestaña **Open Trades Summary** |
| Wingman Tracker | reportes de cerrado | página **Open Positions**, modo P/L a mercado |

Las tres reglas que comparten: el calendario es **solo realizado**; lo abierto tiene **su
propia pantalla**; y cuando lo muestran, es **a precio de mercado**, no a lo que costó.
TradesViz explica el porqué: *"la mayoría de bitácoras responden '¿cómo operé ayer?', pero
si mantienes posiciones días o meses, tus preguntas importantes son sobre AHORA."*

### Lo que se hizo

Se le presentaron al usuario tres opciones y eligió la del estándar:

- **A (elegida)** — la cabecera queda con Ejecutado y los días +/−. Lo abierto vive en
  **Posiciones**, que ya traía apertura, precio actual y P&L no realizado a mercado: no
  hubo que construir nada. La invariante se mudó a una tarjeta nueva, **Reportes →
  Conciliación de caja**.
- **B** — un renglón global fijo ("Capital abierto hoy −$4.843,80"), igual en todos los
  meses. Mataba el retro-fechado sin perder el número de vista.
- **C** — renombrar y valorar a mercado, conservando el fechado por mes. Descartada: deja
  vivo justo el defecto que se quería quitar, y obliga a decidir la convención de signo de
  las patas cortas.

La Conciliación de caja va sobre `data.metrics` (**libro completo**) y nunca sobre el `m`
recortado por el filtro de fechas/familia: con un filtro activo la suma no cierra y el
número mentiría. Medido el 2026-09-07: **−$897,91 realizado + −$4.843,80 abierto =
−$5.741,71 de caja**.

### Lo que NO se tocó, a propósito

- **`abiertoByDay` en `src/metrics.js`** — el cálculo no tenía nada malo. Cambió dónde se
  enseña, no cómo se computa.
- **El test de la invariante** (`pruebas.js`, bloque (f)) — corre sobre `buildMetrics`, no
  sobre el frontend, así que sobrevivió intacto sin editarlo.
- **`public/tradier.html`** — su cabecera de calendario es otra ("Mes:" a secas) y nunca
  tuvo Abierto ni Total.
- **`.cal-resumen-total` en `public/shared.css`** — quedó sin referencias. Se dejó por la
  norma de confirmar antes de borrar.

210 pruebas en verde (`--local`). Verificado en pantalla con el servidor local en
`MODO_PRUEBAS=1`: mayo 2026 muestra *"EJECUTADO +$564.67 | DÍAS +: 14 DÍAS -: 5"*.

---

## Siete guards de día de mercado y un solo calendario (2026-09-06)

**Síntoma, en palabras del usuario:** *"veo que el bot trabaja en horarios donde el mercado
está cerrado. el lunes por ejemplo no hay mercado."*

Era domingo. El usuario había pedido los muros de puts y calls, vio en `status.json` que el
daemon seguía ciclando, y ató un cabo que nadie había atado: el lunes siguiente —**7 de
septiembre de 2026, Labor Day**— la NYSE no abría.

### Lo que había

Siete sitios distintos preguntaban "¿hay mercado hoy?", cada uno con su propia respuesta:

| Dónde | Qué preguntaba |
|---|---|
| `server.js` · `isMarketHours()` | fin de semana **y feriados** (tabla `NYSE_HOLIDAYS` hasta 2030) |
| `server.js` · `isWeekdayET()` | solo sábado/domingo |
| `gamma_daemon/index.js` · `isMarketWindow()` | solo sábado/domingo |
| `gamma_daemon/watchdog.ps1` | solo sábado/domingo |
| `premercado_collector/run_estrategia_premercado.ps1` | solo sábado/domingo |
| `premercado_collector/run_gex_perfil.ps1` | solo sábado/domingo |
| `skills/comparacion-muros/scripts/collector.ps1` | solo sábado/domingo |
| `gamma_daemon/capturar_niveles.mjs` | **nada** |

Más un noveno caso aparte: `skills/premercado-spx/scripts/launch_premercado_gate.ps1` sí
conocía los feriados, pero con **su propia lista copiada a mano** y solo hasta 2026, con un
comentario que decía *"ACTUALIZAR CADA ENERO"*. Dos listas que dicen lo mismo es una lista
que va a derivar.

El comentario de `isMarketWindow()` decía *"mismo criterio que run_gamma_refresh.ps1 y el
resto del sistema"*. Era falso desde el 2026-08-05, el día en que se le agregaron los
feriados a `isMarketHours()` y a nadie más: el arreglo existía a un archivo de distancia y
nunca se retropropagó. **Es el mismo patrón exacto que el bug de `getAmPm` en UTC**, donde
`src/metrics_tradier.js` ya lo hacía bien y `src/metrics.js` no.

### Qué iba a pasar el lunes

El dinero **no** corría riesgo: los tres pipelines de SPX (`checkDirectionalAutonomous`,
`checkIronCondor`, `checkAlejamientoSMA`) pasan por `isMarketHours()`, que sí tenía el
`2026-09-07` en su tabla. El robot no iba a abrir nada. Lo que iba a envenenarse era el dato:

1. **Muros muertos sellados como frescos.** El daemon iba a ciclar de 9:00 a 16:05 ET
   —~210 ciclos— leyendo de Sigma Terminal los mismos números congelados del viernes
   (Put Wall 7715, Call Wall 7720, cadena `expiry: 2026-09-04` ya vencida) y sellándolos con
   `levels.capturadoEn = new Date()`. Ese sello se puso el 2026-08-17 para distinguir *"el
   dato es de ahora"* de *"el daemon tardó en mandarlo"*; contra un mercado cerrado hace lo
   contrario: certifica como recién nacido un dato que lleva tres días muerto.
2. **El histórico de GEX, borrado.** `HISTORY_CAP = 60` y ~210 ciclos: el buffer entero
   relleno de valores idénticos. El martes, el "previo" contra el que se calculan los deltas
   de GEX/DEX/Vanna habría sido basura del lunes.
3. **El vigilante matando al daemon.** `watchdog.ps1` también creía que había mercado, así
   que iba a exigir un ciclo exitoso cada 20 min, marcar `degradado` y **matar el proceso**,
   con su guarda anti-bucle permitiendo un reinicio cada 30 minutos durante toda la jornada.
4. **Un día que no existe en la curva de capital.** `isWeekdayET()` habría dejado pasar un
   snapshot de Net Liq fechado `2026-09-07`. Es el mismo bug del bucket de agosto en sábado
   que el usuario cazó el 2026-08-01 (*"hay reportes de agosto, algo está mal"*), entrando
   por la otra puerta.
5. **Una fila falsa en la matriz del OPEX.** `capturar_niveles.mjs` no tenía guard de ningún
   tipo y su Tarea Programada dispara de lunes a viernes: habría metido el Max Pain
   congelado del viernes como la foto de un día nuevo, ocho días antes del Día del Criterio.

Y dos que no dependían del lunes:

6. **El 1DTE apuntando a una expiración inexistente.** `nextTradingDateET()` (`src/spx.js`)
   solo saltaba el fin de semana, y su propio comentario lo admitía: *"no maneja feriados,
   igual que el resto del sistema"*. Un IC 1DTE abierto el viernes 4-sep habría pedido la
   cadena del lunes 7 y caído al fallback —**la primera expiración disponible**, sin ninguna
   relación con "el día siguiente real"—, que es exactamente el modo de falla que motivó
   escribir esa función.
7. **El calendario económico consultando un día sin publicaciones.**
   `checkHighImpactUSEventsTomorrow` saltaba el fin de semana con un `while` propio.

### Lo que se hizo

Un solo sitio. `src/calendario_nyse.json` tiene el dato —50 feriados y 11 medios días, hasta
2030-12-31— y **dos lectores, no dos copias**:

- `src/calendario_nyse.js` (CommonJS) para Node. Lo importan `server.js`, `src/spx.js`,
  `gamma_daemon/index.js`, `gamma_daemon/capturar_niveles.mjs` y
  `premercado_collector/base_sp500.js`. Los dos últimos son ESM y lo consumen como default
  import: el módulo vive bajo el `package.json` de la raíz, que no declara `"type":"module"`.
- `scripts/calendario_nyse.ps1` para PowerShell, que lee **ese mismo JSON**. Lo dot-sourcean
  el watchdog, los dos collectors del premercado, el collector de muros y el gate del
  premercado —que perdió su lista propia.

`isMarketHours()`, `esMedioDiaNYSE()` y `fechaET()` siguen llamándose igual en `server.js`,
pero ahora son alias del módulo. `isWeekdayET()` desapareció: su reemplazo se llama
`esDiaDeMercadoET()`, porque un nombre que dice "weekday" mientras valida feriados es la
próxima deriva esperando a pasar.

**El motivo del salto dejó de mentir.** `motivoCierre()` devuelve `null`, `'fin_de_semana'`
o `'feriado'`, y eso es lo que se escribe en `status.json` y en los logs de los collectors,
en vez de un `fuera_de_horario` que no distingue las tres de la madrugada de Labor Day.

**Los medios días viajan gratis.** `enVentanaET()` recorta sola la ventana propia del daemon
(9:00–16:05 → 9:00–13:05) los días en que la campana suena a la 1pm, algo que ninguno de los
seis guards sabía hacer.

### Lo que NO se hizo, a propósito

- **No se limpian retroactivamente los snapshots de feriado ya guardados**, a diferencia de
  los de fin de semana (`dropWeekendSnapshots`). `NLV_SEED` tiene un sábado a propósito
  (`2026-02-28`, cierre de mes cargado a mano) y borrar por calendario podría llevarse un
  valor legítimo puesto a mano. Se corta la entrada de datos nuevos, no el historial.
- **No se automatizó la extensión del calendario.** Cuando `hasta` se quede corto, la
  batería de pruebas se pone **roja** —no un `console.warn` que nadie lee— y el módulo avisa
  además por consola. Es el mismo criterio de la tabla vieja: el aviso lo hace ruidoso en vez
  de invisible.

### La prueba que lo sostiene

Bloque *El calendario de la NYSE* en `scripts/pruebas.js` (24 chequeos): los bordes exactos
de la campana (9:29/9:30/15:59/16:00, para cazar el día que alguien cambie un `<` por un
`<=`), que ningún feriado de la tabla caiga en fin de semana, que `2027-12-31` siga ahí (el
Año Nuevo de 2028 cae sábado, así que la NYSE cierra el viernes anterior), que el medio día
sea un día **abierto** que cierra a la 1pm, que la ventana del daemon no abra en Labor Day,
que el calendario todavía cubra hoy — y que **`scripts/calendario_nyse.ps1` no contenga ni
una fecha escrita a mano**, que es la forma de detectar que alguien empezó a duplicar el
calendario otra vez.

## El calendario mudo y el día de +$6.258 (2026-09-05)

**Síntoma, en palabras del usuario:** *"abril 15: dice que hay ganancias por 6000 dólares lo
cual no es cierto. lo otro es que en muchos días le doy click al día y no se reportan los
trades ejecutados en ese día."*

Dos quejas, tres bugs, todos silenciosos: ninguno tira un error, ninguno se ve sin recalcular
el libro entero contra el ledger crudo de TastyTrade.

### La medición

Revalidación día a día de feb–ago 2026: 1.819 transacciones, 304 round-trips. Se recalculó
todo con `buildMetrics` y se contrastó contra la caja cruda (`net-value` de Trade +
Receive Deliver, que ya viene neto de comisiones).

| | Antes | Después |
|---|---|---|
| P&L del calendario feb–ago | **+$4.533,05** | **−$1.514,69** |
| Round-trips | 304 | 255 |
| Win rate | 70,07% | 66,67% |
| Días con actividad y detalle vacío | **56 de 127 (44%)** | 2 |
| 15-abr-2026 | **+$6.258,21** | **−$77,59** (= la caja del día) |

### Bug 1 — las expiraciones a $0 se botaban del ledger

`buildMetrics` filtraba toda `Receive Deliver` con `net-value = 0`:

```js
const nv = parseFloat(t['net-value'] || 0);
return nv !== 0;      // ← aquí se caían las expiraciones
```

El comentario decía *"ignorar Removals sin valor"* y era cierto para los `Assignment` /
`Exercise` a cero, que son el **acompañante** de una fila `Cash Settled` del mismo símbolo:
procesarlos cerraría la pata dos veces. Pero una **`Expiration` a $0 es el cierre de la
pata**, y era la única transacción que lo registraba. Al botarla, la pata quedaba viva para
siempre en el inventario y su prima **nunca se realizaba**.

El 15-abr-2026 se abrieron tres cóndores SPXW. Cuatro patas se liquidaron en efectivo, cuatro
vencieron sin valor:

| | |
|---|---|
| Patas que sí cerraron (cash settled) | apertura +$10.278,21 · cierre −$4.020 = **+$6.258,21** |
| Patas que vencieron a cero (ignoradas) | **−$6.335,80** |
| **Día real** | **−$77,59** |

Es decir: el calendario mostraba el crédito de las patas cortas y **regalaba** las largas.
56 filas de `Expiration` botadas en el periodo, **16 días con el dinero mal, $2.934,70
inflados de más**.

### Bug 2 — el detalle del día venía recortado a 200 round-trips

La casilla del calendario sale de `metrics.stratByDay`, que se calcula con **todas** las
operaciones. El detalle al hacer click sale de `metrics.strategies`, que venía con el default
`limit: 200`. Con 304 round-trips, **las 104 más viejas no existían para el frontend**:

```
2026-02:  10 de 10 días en blanco   (100%)
2026-03:  22 de 22 días en blanco   (100%)
2026-04:  16 de 17 días en blanco   ( 94%)
2026-05:   7 de 20 · 2026-06: 1 de 20 · jul y ago: 0
```

El corte era exacto: todo lo anterior al 2026-05-12 estaba mudo. Es el gotcha #4 de
`CLAUDE.md`, que ya estaba escrito **para la hoja de Impuestos** y nunca se aplicó al
calendario. `/api/transactions` ahora pide `limit: 0`. El lado Tradier tenía lo mismo
(`strategies.slice(-200)` con 244 operaciones): **10 días en blanco, del 7 al 22 de julio**,
incluidos −$1.225 el 17-jul y −$1.050 el 16-jul.

### Bug 3 — el roll inventaba resultado y contaba dos veces

`metrics.js` emitía cada roll como fila propia con `pnl = order.netValue`. Eso hacía tres
cosas mal a la vez:

1. metía en el calendario un resultado que **no se realizó** — contra la norma 5 del usuario
   (*"el resultado del calendario es lo que cerré hoy… no importa si hice roll para
   septiembre o noviembre"*);
2. **tiraba a la basura** el valor de apertura de la pata vieja (se consumía del inventario
   sin crear par);
3. **contaba dos veces** el crédito de la pata nueva: una en el roll y otra cuando esa pata
   cerraba de verdad.

El error por roll era *(crédito nuevo − apertura vieja)*. **54 rolls, $1.162,55 de P&L que no
existía.** Efecto colateral: el día de la apertura original quedaba en blanco (el 10-jun-2026,
única operación del día, salía mudo incluso sin el tope de 200).

La corrección es el mismo encadenado que ya hacía `src/wheel.js`: el valor de apertura de la
pata vieja **se arrastra a la pata nueva** (a prorrata de contratos), junto con la fecha de
apertura original, y el roll no emite fila. El P&L completo de la cadena aflora el día del
cierre real. `src/impuestos.js` ya saltaba las filas `Roll` — o sea que la hoja fiscal también
venía declarando de menos.

### La invariante que los caza a los tres

**caja = P&L realizado + valor de las patas que siguen vivas.** Ninguna de las tres fallas
sobrevive a esa cuenta, y ninguna prueba la hacía. Medido feb–ago 2026 después del arreglo:

```
caja real (Trade + RD)   : -5.734,51
P&L realizado            : -1.514,69
valor en patas aún vivas : -4.219,81
residuo                  :     -0,01
```

Antes del arreglo la misma cuenta se iba por ~$6.000.

`scripts/pruebas.js` gana la sección *El calendario (src/metrics.js)* con los dos casos
mínimos (una expiración a cero que tiene que cerrar la pata larga; una cadena
STO → ROLL → cierre cuyo P&L solo puede aparecer el día del cierre) y dos chequeos de humo:
que `/api/transactions` devuelva todos los round-trips que dice tener, y que **ningún día con
P&L se quede sin detalle** — que es el síntoma tal como lo describió el usuario.

### Continuacion (2026-09-05, mismo dia): el reporte de ingresos diarios

Cerrado el calendario, el usuario preguntó por el día anterior: *"los cierres del día de ayer
fueron 4, no 2"*. Eran 5 órdenes: dos cierres reales (SPX +$105,12 y BA +$28,49), **dos
rolls** (BE 192,5/182,5 → 200/190 y JBLU call $5 sep-25 → oct-16) y una apertura (ORCL). Con
el código viejo el día mostraba 4 filas y $174,85; con el nuevo, 2 filas y $133,61 — que es lo
correcto por la norma 5. Nada se perdió: las dos patas vivas de BE cargan **$312,19**, que es
la apertura del 5-ago ($53,75) más los cinco rolls, y saldrá como un solo número el día que
BE cierre.

Pero la queja tenía fondo: **cinco órdenes y dos filas**. Al revisar el reporte diario
aparecieron dos cosas más.

**El "+N" de la casilla estaba inflado.** Decía *"Prima cobrada"* y sumaba
`if (o.isOpening && o.netValue > 0)` — solo las órdenes de apertura con neto positivo. Las
aperturas de débito y los rolls que se pagan eran invisibles. **22 días de 127 mal,
$14.088,50 de exceso acumulado.** El peor, el **29-may-2026**: mostraba **+$187** en un día
donde salieron **$2.518** de la cuenta (la asignación de GAP, 100 acciones a $2.705). El
1-sep decía +$1.292,55 cuando el neto real fue +$817,86: escondió un spread de débito de SPX
(−$423,44) y el roll de ADBE (−$51,25).

**El detalle del día solo sabía de round-trips cerrados.** Salía de `metrics.strategies`, así
que una apertura de una posición que sigue viva o un roll no tenían fila. Ahora `buildMetrics`
devuelve `movimientos`: una fila por orden, clasificada `Apertura` / `Roll` / `Cierre`, con su
neto de caja y un resumen de strikes y vencimiento. El 4-sep queda:

```
4-sep-2026 — Realizado: $133,61
  CIERRE    SPX   Bear Call 7730/7740     +105,12   ← suma al resultado
  CIERRE    BA    Bull Put  195/200        +28,49   ← suma al resultado
  ROLL      BE    182,5/192,5 → 190/200    +33,49   caja, no resultado
  ROLL      JBLU  5 09/25 → 5 10/16         +7,75   caja, no resultado
  APERTURA  ORCL  Bull Put 137/140         +63,75   caja, no resultado
```

**El intradía se contaba dos veces.** Con los dos bloques ya en pantalla, el usuario vio el
4-sep: *"aparece una apertura de un bear call spread en spx, es errado, porque ese trade se
cerró intradía"*. Tenía razón: el spread de SPX 7730/7740 abrió y cerró el mismo día, así que
salía en CERRADO con su P&L (+$105,12) **y otra vez** en CAJA con su prima (+$356,56). La
misma operación, dos bloques.

La corrección es el campo `vivo` de cada movimiento: el neto de la orden **menos la parte que
se cerró ese mismo día**, a prorrata si el cierre fue parcial (abrir 2 y cerrar 1 deja la
mitad viva). `openByDay` y el bloque CAJA usan `vivo`, no `net`. El 4-sep queda con caja
+$104,99 (ORCL, BE y JBLU) en vez de +$461,55, y el badge de la casilla dice lo mismo que el
subtotal — no se pueden contradecir. El 1-sep pierde también el spread de débito de SPX que
abrió y cerró intradía (−$423,44).

Además, a pedido del usuario, **el P&L pasa a ir antes que la Prima** en las columnas: lo
primero que se mira es lo que se obtuvo.

**Y el detalle del día se partió en dos bloques con subtotal**, a pedido del usuario
(*"cuando haga click al día podríamos tener 2 subtotales… así llevaríamos visualmente el
análisis de ambos temas"*): **CERRADO**, cuyo subtotal es exactamente la casilla del
calendario, y **CAJA**, con los rolls y las aperturas. Los dos números salen también en la
cabecera del panel. Ejemplo del 29-may, el día del badge inflado:

```
29-may-2026                                    Caja -$2.518,38
CAJA — rolls y aperturas: no es resultado
  Apertura  JBLU  5,5 06/05                            +14,87
  Apertura  DGX   190/195 06/18                       +171,75
  Apertura  GAP   Buy to Open 100 GAP @ 27.00       -2.705,00
  ----------------------------------------------------------
  Subtotal caja                                     -2.518,38
```

La distinción que ordena todo, y que el usuario formuló como pregunta (*"¿cuando hago un roll
eso no aparece como ganancia?"*): **el dinero del roll SÍ entra a la cuenta el mismo día**
(está en el `cash-balance` y en el Net Liq), pero **no es resultado** mientras la posición
siga viva. BE tiene $312,19 acumulados sobre un spread 200/190 de $1.000 de ancho: si vence
por debajo de $190 no gana $312, pierde $688. Por eso la caja y el resultado son dos columnas
distintas y no una.

---

### El capital escrito a mano estaba en cuatro sitios, no en uno (2026-09-05)

El arreglo del capital de la curva (ver más arriba) dejó vivos otros tres `10644`, encontrados
al barrer el repo:

| Dónde | A quién le mentía |
|---|---|
| `/report` | El PDF que se manda para afuera: "retorno total" con $32 de desfase |
| `/api/ai-chat` — contexto de texto | Le decía a Claude *"Capital inicial: $10,644"* |
| `/api/ai-chat` — resumen JSON | `capitalInicial: 10644` en el objeto que analiza el coach |

Los tres pasan por `capitalAportado()` / `sumaAportes(items)`, el mismo cálculo que la curva —
extraído a un helper para que no vuelvan a divergir. La versión cacheada existe porque el chat
de IA acepta un rango de fechas: pidiendo *"cómo me fue en agosto"*, el depósito inicial de
febrero no aparece en `items` y el sumatorio daría cero.

También se limpiaron los cuatro fallbacks `curve.initial || 10644` del frontend. Solo disparan
si `/api/curve` no respondió, así que no cambian nada en la práctica — pero llevar el número
viejo escrito ahí es cómo se propagó la primera vez.

**Lo que NO se tocó:** el `10644` de `NLV_SEED['2026-02-13']`. Ese no es el capital, es un
snapshot de Net Liq cargado a mano para los meses anteriores a que el sistema los guardara
solo. Decía `// depósito inicial` y no lo es —los depósitos suman $10.676,03, cerrados el
12-feb— pero no hay dato del broker de esa fecha con que reemplazarlo, y **inventar el número
sería peor que dejarlo**. Se corrigió la etiqueta y se dejó el valor, con el aviso escrito
encima.

Se añadió humo para `/report`: no empieza por `/api/`, así que el barrido de rutas de
`scripts/pruebas.js` nunca lo había tocado.

---

### Reportes no tenía ni un cierre AM (2026-09-05)

**Síntoma, del usuario:** *"en la hoja reportes solo veo cierres pm, no am, debe ser un error
de cálculo"*. Lo era, y de los baratos de encontrar:

```js
const h = new Date(isoStr).getUTCHours();
return h < 13 ? 'AM (9-12h)' : 'PM (12-16h)';
```

Horas **UTC** contra un umbral pensado en hora del mercado. El mercado abre 9:30 ET, que son
las **13:30 UTC en verano** y las **14:30 en invierno**: `h < 13` no se cumple nunca durante
la sesión. El cubo AM era inalcanzable — no estaba vacío por casualidad, era imposible de
llenar. Los 266 cierres caían en PM.

La hora real de cierre, en Nueva York:

```
 9:00  ██████████████████████████████████████████████████ 50
10:00  ████████████████████████████████████████████████████████████████ 64
11:00  ██████████████████████████████████████████████████ 50
12:00  █████████████████████████████████ 33
13:00  █████████████████████ 21
14:00  ██████████ 10
15:00  ████████████████████ 20
16:00  ████ 4
17:00  ██████████████ 14   ← liquidaciones de vencimiento
```

**164 de 266 (62%) eran de la mañana.** Con `Intl` y zona `America/New_York` —que resuelve el
horario de verano solo— y los cuatro cubos que `timeOrder` del frontend ya esperaba:

| Franja | Operaciones | P&L | Aciertos |
|---|---|---|---|
| AM (9-12h) | 164 | **+$1.727,19** | 69,5% |
| PM (12-16h) | 84 | **−$1.810,19** | 64,3% |
| After-hours | 18 | −$814,92 | 61,1% |

El dato que el bug tapaba: **las mañanas ganan y las tardes pierden**. Y no es casualidad del
libro de Tasty — el de Tradier, que ya calculaba bien la franja, dice lo mismo (AM +$2.505 en
148, PM −$3.415 en 80).

Detalle que duele: `src/metrics_tradier.js` **ya usaba `Intl` con `America/New_York`** desde su
creación. El arreglo estaba a un archivo de distancia y nunca se retropropagó a `metrics.js`.
Las liquidaciones de vencimiento (21:00 UTC = 17:00 ET) pasan ahora a `After-hours` en vez de
ensuciar el cubo PM.

---

### Reportes no tenía ni un cierre AM (2026-09-05)

**Síntoma, del usuario:** *"en la hoja reportes solo veo cierres pm, no am, debe ser un error
de cálculo"*. Lo era:

```js
const h = new Date(isoStr).getUTCHours();
return h < 13 ? 'AM (9-12h)' : 'PM (12-16h)';
```

Horas **UTC** contra un umbral pensado en hora del mercado. El mercado abre 9:30 ET, que son
las **13:30 UTC en verano** y las **14:30 en invierno**: `h < 13` no se cumple nunca durante
la sesión. El cubo AM no estaba vacío por casualidad — era **imposible de llenar**. Los 266
cierres caían en PM.

La hora real de cierre, en Nueva York:

```
 9:00  ██████████████████████████████████████████████████ 50
10:00  ████████████████████████████████████████████████████████████████ 64
11:00  ██████████████████████████████████████████████████ 50
12:00  █████████████████████████████████ 33
13:00  █████████████████████ 21
14:00  ██████████ 10
15:00  ████████████████████ 20
16:00  ████ 4
17:00  ██████████████ 14   ← liquidaciones de vencimiento
```

**164 de 266 (62%) eran de la mañana.** Con `Intl` y zona `America/New_York` —que resuelve el
horario de verano solo— y los cuatro cubos que `timeOrder` del frontend ya esperaba:

| Franja | Operaciones | P&L | Aciertos |
|---|---|---|---|
| AM (9-12h) | 164 | **+$1.727,19** | 69,5% |
| PM (12-16h) | 84 | **−$1.810,19** | 64,3% |
| After-hours | 18 | −$814,92 | 61,1% |

El dato que el bug tapaba: **las mañanas ganan y las tardes pierden**. Y no es rareza del
libro de Tasty — el de Tradier, que ya calculaba bien la franja, dice lo mismo (AM +$2.505 en
148 operaciones, PM −$3.415 en 80).

Detalle que duele: `src/metrics_tradier.js` **ya usaba `Intl` con `America/New_York`** desde su
creación. El arreglo estaba a un archivo de distancia y nunca se retropropagó.

### La norma que salió de ahí: todo el informe en hora de Nueva York

Al ver el arreglo el usuario dictó la regla general: *"todo el informe de bitácora tasty es con
hora nueva york"*. Se barrió el resto de fechas y quedaban seis sitios más en UTC, todos con la
misma trampa: **a partir de las 8pm ET la fecha UTC ya es mañana**.

| Dónde | Qué fechaba mal |
|---|---|
| `metrics.js` — corte de "ya venció" | Una opción que vence hoy dejaba de contar como viva entre las 8pm y medianoche |
| `metrics.js` — `buildEquityCurve` / `buildCalendar` | Sin usar hoy, pero eran una trampa esperando |
| `server.js` — `/api/debug-today-strategies` | Pedía las operaciones de mañana después de las 8pm |
| `server.js` — año gravable de Impuestos | A las 8pm del 31-dic la hoja se cambiaba sola de año |
| `server.js` — `assignedAt` de La Rueda | Fechaba la asignación un día adelante |
| `server.js` — fecha del screener y notas de cierre | Igual |

`todayStr()` (UTC) queda **solo para rangos de consulta a la API**, donde pasarse un día por
arriba no rompe nada, y lleva el aviso escrito encima de su definición.

---

### El resumen del mes: Ejecutado / Abierto / Total (2026-09-05)

Pedido del usuario: *"en el dato resumen de cada mes… que aparezca el dato real de lo
ejecutado y el otro valor de lo que está abierto y la suma de ambos, para saber cómo vamos"* —
y, preguntado, *"abierto es lo que llamas caja, solo lo del mes, nada acumulado"*.

La trampa: **sumar la caja diaria de un mes no da "lo que está abierto"**. `openByDay`
descuenta únicamente los cierres del MISMO día, así que sumado por mes cuenta entera la prima
de cualquier posición abierta y cerrada dentro del mes. Medido: febrero habría mostrado
**+$3.158,45 de "abierto"** cuando de febrero no queda ni una pata viva; marzo, +$7.230,64.

`abiertoByDay` se construye desde el otro lado: el **valor de las patas que siguen en el
inventario**, fechado en la apertura original de su campaña. No una fracción del neto de la
orden — en una cadena de rolls la pata viva carga el arrastre de toda la campaña, y solo el
valor real hace que la suma cierre. Así queda:

```
MES        Ejecutado      Abierto        Total
2026-02      +$626,32       +$0,00     +$626,32
2026-03    -$1.530,75       +$0,00   -$1.530,75
2026-04      -$547,43       +$0,00     -$547,43
2026-05      +$564,67   -$3.144,24   -$2.579,57   ← GAP y NU asignadas en acciones
2026-06      -$424,16   -$2.179,36   -$2.603,52
2026-07       -$53,54       +$0,00      -$53,54
2026-08      +$274,77     +$401,43     +$676,20
2026-09      +$192,20      +$78,37     +$270,57
TOTAL        -$897,91   -$4.843,80   -$5.741,71
```

Los meses viejos dan $0 de abierto, que es la señal de que el número dice la verdad. Y el
total cierra contra la caja real del libro (−$5.741,72, residuo $0,01 de redondeo): **la misma
invariante maestra, ahora visible mes a mes en pantalla**.

En el iPhone se apoya en el `flex-wrap` de `.card-header` del breakpoint de 1024px —el arreglo
del 2026-08-28, cuando los totales del mes quedaban recortados fuera del recuadro— y a 640px
se esconden los contadores "Días +/−" para que los tres números que importan quepan en la
primera línea.

---

### La auditoría hacia atrás (2026-09-05, cierre): dos bugs más

Con todo lo anterior desplegado, el usuario pidió *"revísalo todo hacia atrás"*. Se corrió una
auditoría estructural de los 131 días con actividad — 623 órdenes, 266 operaciones — con diez
chequeos. Ocho salieron limpios a la primera. Los otros dos destaparon esto:

**1. En un roll, `vivo` se calculaba con la unidad equivocada.** El descuento del intradía
restaba del neto de la orden el **valor de apertura** consumido ese día. Para una pata nacida
de un roll ese valor viene **arrastrado** de días anteriores, así que la resta mezclaba dos
magnitudes: el roll de COIN del 31-jul daba `vivo` **192,12** sobre un neto de **19,75**. Y
había un fallo peor por omisión: el arrastre pisa la `date` de la pata con la apertura
original de la campaña, así que la comparación *"se cerró el mismo día en que se abrió"* nunca
daba verdadera para una pata de roll. Resultado: **tres rolls cuya pata nueva murió esa misma
tarde seguían enseñando caja viva** — JBLU 18-ago (+$46,75), COIN 31-jul, SOFI 22-may
(+$100,75).

La corrección: la pata del inventario guarda `orderDate` (el día en que ESA pata nació) además
de `date` (la apertura original, que es lo que quiere la duración), y la proporción se mide en
**contratos**, no en dinero. Abrir 2 y cerrar 1 deja la mitad viva, siempre, venga de donde
venga el valor.

**2. Una asignación que entrega acciones no cerraba la opción.** La regla anterior era
*"`Expiration` a $0 sí, `Assignment`/`Exercise` a $0 no"*, porque estos últimos son el
acompañante de una fila `Cash Settled`. Cierto — **salvo cuando no la hay**. En una asignación
física no existe fila de efectivo: la opción se retira con `net-value = 0` y aparece por
separado un `Buy to Open` de las acciones. Ese Removal es el **único** evento que cierra la
opción, y botarlo dejaba la corta viva para siempre:

| | asignada | prima que nunca se realizó |
|---|---|---|
| GAP $27 06/18 | 29-may (100 acciones a $27) | **+$279,87** |
| NU $13 06/05 | 3-jun (200 acciones a $13) | **+$144,71** (con su cadena de rolls) |

Seguían apareciendo como posiciones abiertas **tres meses después**. La regla definitiva
distingue por la existencia del `Cash Settled` del mismo símbolo y fecha.

Tras los dos arreglos el P&L del calendario pasa de −$1.322,49 a **−$897,91**, las operaciones
de 264 a 266, y los diez chequeos quedan en verde. La invariante maestra sigue clavada:

```
caja real (Trade + RD)   : -5.741,72
P&L realizado            :   -897,91
valor en patas vivas     : -4.843,80
residuo                  :     -0,00
```

---

### Lo que quedaba abierto — resuelto el mismo día

Tras el arreglo del recorte quedaban dos días sin detalle (03-jun y 10-jun-2026): solo tenían
aperturas de posiciones que siguen vivas, y `metrics.strategies` solo contiene round-trips
cerrados. **Lo resolvió `movimientos`** (ver la continuación de arriba): ahora cada orden deja
su fila, cierre o no. Ningún día con actividad se queda mudo.

---

## Los apagones del sandbox de Tradier (2026-09-03)

**Síntoma:** 57 `ORDEN_RECHAZADA` entre el 24-ago y el 2-sep, todas con el mismo mensaje
—*"Tradier API 500 … An error occurred while communicating with the backend"*— y en
escalada: 2 el 24-ago, 1 el 28-ago, 5 el 31-ago, **31 el 1-sep**, **18 el 2-sep**.

### Qué se descartó primero

| hipótesis | por qué no |
|---|---|
| "No reintenta" | Sí reintenta: el ciclo siguiente de la estrategia. El 1-sep hizo **20 intentos en 23 minutos seguidos** |
| "El payload va mal" | `quantity: 1` fijo, precio bien formado (prima × 0.4 ≈ 1.60–2.00), símbolos OCC correctos |
| "Los strikes no existen en Tradier" | La cadena del sandbox tiene los 5 puntos completos de 7600 a 7720 |
| "Es el límite de tasa" | 200 permitidas, 1 usada |
| "Las órdenes zombi bloquean" | `hasOpenPosition` las descarta por edad (`ORDEN_ZOMBI_MS`) |
| "El vigilante no avisó" | Sí avisó: ámbar de 10:00 a 12:00 el 1-sep, rojo a las 10:12 el 2-sep |

Los 57 rechazos son en realidad **13 setups perdidos** — el resto son reintentos del mismo
ciclo. Y ninguno llegó a crear una orden: en la cuenta no hay ni una `pending` fechada
después del 24-ago, que es el día en que empiezan los 500.

### La medición que lo cerró

Se mandaron **62 sondas `preview=true`** (Tradier valida la orden y devuelve costo y
margen, sin colocarla) con la misma vertical ATM, ancho 10, cada 2 minutos:

| | muestras | fallos | |
|---|---|---|---|
| Mercado **cerrado** (08:23–09:28) | 33 | 0 | **0%** |
| Mercado **abierto** (09:30–10:36) | 29 | 17 | **59%** |

Y por bloques:

```
09:30 → 09:32   caído
09:34 → 09:44   anda
09:46 → 10:24   caído   ← 38 minutos seguidos
10:26 → 10:36   anda
```

**No hay franja horaria.** La primera lectura de los datos de producción sugería una
ventana fija de 09:45 a 11:11 ET, pero eso era un artefacto de *cuándo evalúan las
estrategias*, no del fallo. Con muestreo parejo se ve que son bloques que van y vienen.

Las órdenes reales dan lo mismo o peor: **89% de rechazo el 1-sep** (31 de 35) y **82% el
2-sep** (18 de 22).

Con el mercado cerrado, Tradier aceptó 33 de 33 la misma orden que después rechazó 17
veces. **No es el payload: es el motor de órdenes del sandbox.**

### El hallazgo lateral: fallos de servidor disfrazados de 400

Las sondas no devolvieron 500 sino **HTTP 400**, con este cuerpo:

```json
{"message":"An error occurred while processing your request","error":"Unexpected server error"}
```

Eso importa porque `_req` (`src/tradier.js`) decide reintentar por el **código**:

```js
if (res.status < 500) throw err;   // 4xx: la peticion esta mal, repetirla no la arregla
```

El razonamiento es correcto en general, pero Tradier está devolviendo fallos de su propio
servidor bajo un 400 — y ahí el bot lo trata como *"mi culpa, no insisto"* cuando era
transitorio. En el camino real de las órdenes hoy llega como 500, así que todavía no
muerde; es una mina puesta. Por eso `esFalloDelBroker()` mira **el cuerpo, no el código**.

### Qué se hizo (y qué no)

**No se reintenta más fuerte.** Un bloque de 38 minutos se come cualquier setup de 0DTE, y
un `POST /orders` no es idempotente (ver la nota de `_req`). Reintentar dentro del bloque
sería mandar órdenes duplicadas para nada.

Lo que se hizo es **darle nombre al hecho**, en `src/apagon_broker.js`:

- **Dos fallos seguidos del broker declaran el apagón**, no uno: un rechazo aislado no
  merece una notificación. Los bloques medidos tienen 2, 6 y 15 muestras.
- **La duración se cuenta desde el primer fallo de la racha**, no desde el que la declara —
  si no, todo apagón saldría reportado más corto de lo que fue.
- **Un fallo nuestro corta la racha.** Si un 400 de *"price must be greater than 0"* pudiera
  sostener un apagón, el sistema se auto-absolvería y el bug quedaría tapado detrás de un
  aviso de "Tradier está caído". Es exactamente lo contrario de para lo que existe esto.
- **Un aviso ntfy por bloque, no por intento.** El 1-sep hubo 20 rechazos en 23 minutos, y
  veinte notificaciones iguales se silencian — que es peor que no avisar.
- **Corte de 20 min entre fallos** para no encadenar el último rechazo de un martes con el
  primero de un miércoles en un apagón de 18 horas. Generoso frente al bloque más largo
  medido (38 min) porque el Iron Condor evalúa cada 5 minutos, no cada 60 segundos.
- `APAGON_BROKER_INICIO` / `APAGON_BROKER_FIN` en el strategy log, con el costo en setups.
- `GET /api/spx/apagon-broker`, que lee la Torre de Control (`scripts/vigilancia.py`).
  En memoria a propósito: un apagón vive minutos y el proceso que manda las órdenes es el
  mismo que lo detecta.

Los tres `catch` de `ORDEN_RECHAZADA` —que estaban copiados idénticos en las tres
estrategias— pasan ahora por `anotarFalloDeOrden()`. El registro por intento **no cambia**:
cada rechazo sigue siendo su propia fila, porque cada uno es un setup que la estrategia
acertó y no pudo operar.

### La pregunta que queda abierta

Si el dinero ya se mide contra la cadena real de TastyTrade y **nunca** contra los fills de
Tradier (`src/pnl_oficial.js`), lo único que aporta Tradier es simular el ciclo de vida de
la orden — y lo hace mal el 59% del tiempo. El libro sombra
(`sombraDeLimiteSinEjecutar`, `/api/spx/reversion-sombra`, `/api/spx/sombra-libro`) ya mide
el resultado sin mandar ninguna orden, y ese no se cae nunca. Mover la ejecución ahí, o a
un broker que funcione, quedó **planteado y sin decidir**.

### Dato colateral

Los 13 setups perdidos, valuados al valor esperado de la versión vigente de cada familia
(TENDENCIA +$18.47/trade con n=59, REVERSION −$62.31/trade con n=13), habrían valido
**−$406**. O sea que los rechazos *ahorraron* dinero, porque golpearon sobre todo a
Reversión. Eso no vuelve bueno al bug —un sistema que solo funciona porque el broker falla
es suerte, y la suerte se da vuelta— pero sí cambió el orden de la cola: arreglar la
ejecución con Reversión encendida habría hecho perder más rápido.

---


Dashboard de trading personal conectado a TastyTrade. Node.js/Express + vanilla JS (sin framework frontend).

## Deploy

- **Producción**: Railway — `web-production-23473.up.railway.app`
- **Repo**: `gcarvaja51/bitacora-tasty` (main → auto-deploy en Railway)
- **Local**: `npm run dev` (nodemon en puerto 3000)
- **Volumen Railway**: montado en `/data`, variable `RAILWAY_VOLUME_MOUNT_PATH`

## Archivos clave

| Archivo | Rol |
|---|---|
| `server.js` | Servidor Express, todos los endpoints `/api/*`, caché en memoria, lógica de notificaciones |
| `src/wheel.js` | Lógica pura de La Rueda: `buildWheelData(items, positions, underlyings)` |
| `src/tastytrade.js` | Cliente HTTP a la API de TastyTrade (auth, transacciones, posiciones, precios) |
| `src/metrics.js` | Cálculo de P&L, equity curve, calendar |
| `public/index.html` | SPA completa (~8000 líneas). Todo el frontend en un archivo |
| `public/sw.js` | Service worker PWA (network-first, versión actual: `bitacora-v12`) |

> ### ⚠️ El frontend que se sirve es `public/index.html` — el `index.html` de la raíz NO
>
> `server.js` monta `express.static(path.join(__dirname,'public'))` y el catch-all
> `app.get('*')` responde con `public/index.html`. **Editar el `index.html` de la raíz no
> tiene ningún efecto.** Se mantiene como copia por convención (ver commit `7f7e92f`
> "sync: index.html raiz igual a public"), así que después de tocar el bueno hay que
> hacer `cp public/index.html index.html`.
>
> El 2026-08-06 se perdió media sesión editando el de la raíz: cinco arreglos de la Rueda
> que nunca llegaron a la pantalla y un commit inútil. **Antes de editar frontend,
> comprobar cuál sirve el servidor.**
>
> Y al cambiar el frontend hay que **subir la versión de `public/sw.js`** (`CACHE = 'bitacora-vN'`),
> o los clientes siguen con la copia cacheada y parece que el arreglo no funcionó.

**Archivos sueltos sin usar (pendiente de revisar/limpiar):** `spx_backtester.html` en la
raíz del repo y un `public/server.js` duplicado — no están documentados en este archivo ni
referenciados por `server.js` (el real, en la raíz). Parecen prototipos previos al
`Backtester SPX` actual dentro de `public/index.html`. No se tocaron esta sesión —
confirmar antes de borrar si tienen algo de valor.

## Persistencia de datos

```js
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
```

Archivos que viven en `DATA_DIR` (no en `__dirname`):
- `wheel_config.json` — lista de underlyings de La Rueda
- `nlv_history.json` — snapshots históricos de Net Liq
- `watchlist.json`, `trade_notes.json`, `playbooks.json`, etc.
- `spx_config.json` — pesos del playbook SPX, TP/SL, `tradierAutoExecute` (ver sección
  SPX 0DTE — un push a git **no** actualiza este archivo en Railway, hay que empujar el
  cambio también vía `POST /api/spx/config`)
- `spx_signals.json` — historial de señales SPX (últimas 50)

Estos archivos están en `.gitignore` excepto `wheel_config.json` y `nlv_history.json` (sirven como seed inicial).

## La Rueda (The Wheel)

Estrategia de opciones: CSP → Asignación → Covered Call, ciclando.

**Fases**: `CSP_ACTIVA` → `ACCIONES` → `CC_ACTIVA` → `IDLE`

**Tipos de eventos** (generados por `wheel.js`):
- `STO_PUT` / `BTC_PUT` — Sell/Buy to Close Put
- `STO_CALL` / `BTC_CALL` — Sell/Buy to Close Call
- `BTO_PUT` / `STC_PUT` / `BTO_CALL` / `STC_CALL` (agregados 2026-08-03) — patas **largas**
  (compra para abrir / venta para cerrar), ver auditoría abajo
- `ROLL` — BTC + STO mismo día (consolidado automáticamente, puts y calls). **Solo patas
  cortas**: un BTO/STC del mismo día no es un roll y se deja como evento suelto.
- `STOCK_BUY` / `STOCK_SELL` / `ASSIGNED`
- `DIVIDENDO` (agregado 2026-07-09) — dividendos en efectivo, ver nota abajo

**Underlyings activos**: JBLU, NU, GAP, SOFI (en `wheel_config.json`)

### Auditoría 2026-08-03 — tres errores de contabilidad corregidos

Disparada por una revisión manual de la card de GAP. Los tres afectaban `totalPremium` y/o
`costBasis` de **todos** los activos. Verificado después del fix: `totalPremium` de las 4
ruedas cuadra al centavo contra una suma independiente de los `net-value` crudos del feed.

1. **Patas largas descartadas.** Había un `continue` que ignoraba todo `Buy to Open` /
   `Sell to Close` en opciones, asumiendo que eran coberturas ajenas al ciclo. En la práctica
   varias entradas fueron **spreads verticales de una sola orden** — confirmado por
   `executed-at` idéntico al milisegundo, IDs consecutivos y el mismo `order-id` (p.ej. GAP
   27/24 del 28-may, 20/19.5 ×3 del 25-jun, 19.5/20 ×6 del 29-jun; NU 12/11 ×2 del 15-may).
   La pata larga es parte del mismo trade y su plata cuenta igual. No hay forma confiable de
   distinguir "cobertura" de "pata de spread" en el feed de Tastytrade, y en ambos casos es
   dinero real del subyacente — así que ahora **entran todas**.
2. **Retención de impuesto contada como ingreso.** El dividendo llega como dos filas con el
   mismo `transaction-sub-type: "Dividend"`: el crédito y la retención (Debit). Se hacía
   `Math.abs()` sobre ambas, así que la retención **sumaba** en vez de restar. GAP 29-jul:
   +17.50 y −5.25 se contaban como 22.75 cuando el neto real es 12.25. Ahora se usa el signo.
3. **Costo base asimétrico entre puts y calls.** `costBasis` se ajustaba incrementalmente y
   **solo** las calls y los dividendos lo tocaban. Cualquier put vendida *después* de tener
   las acciones nunca llegaba a la base — en GAP eso escondió una pérdida de $138.75.
   Reemplazado por un recálculo completo (`syncBasis()`) después de cada movimiento:
   `costBasis = avgCost − totalPremium / shares`. Una sola fórmula, sin casos especiales.

Bonus del mismo pase: `avgCost` ahora sale del `net-value` de la compra, no de `price × qty`,
así incluye los `clearing-fees` de la asignación (GAP: $27.05 real vs $27.00 que mostraba).

**Impacto en las cards** (antes → después):

| | prima | costo base | avgCost |
|---|---|---|---|
| GAP | 315.98 → **372.99** | 22.4527 → **23.3201** | 27.00 → **27.05** |
| NU | (n/d) → **282.37** | → **11.6132** | 13.00 → **13.025** |
| JBLU | 95.96 → **95.96** | 4.8139 → **4.3211** | 5.2800 → **5.2808** |
| SOFI | → **151.85** | → **14.9815** (proyectado) | — |

JBLU no tenía patas largas ni dividendos: su base cambió solo por el error 3 (las puts
vendidas con acciones en mano ahora sí reducen la base) — se movió **a favor**.

`src/wheel_tradier_adapter.js` no tenía los errores 1-3 (solo opera patas cortas y no registra
dividendos) — pero al buscarlos ahí aparecieron **dos suyos, del mismo tipo**, ver abajo.

### Auditoría 2026-08-03 (bis) — las mismas clases de error en el lado Tradier

A pedido del usuario ("busca los mismos errores y los resuelves"). Los siete de arriba no se
repetían tal cual, pero la búsqueda destapó **un error de unidades en dos lugares**, de la
misma familia (plata que no llega al costo base):

**Unidades: precio por acción vs dólares totales.** El motor de la Rueda automatizada guarda
todas las primas como **precio de la opción por acción** (`entryFillPrice` 1.27, `netCredit`,
`quote.bid`), y las usa así de forma consistente — p.ej. `strike - totalCreditAccumulated` en
server.js. Pero dos consumidores las trataban como si fueran dólares totales:

1. **`src/wheel_tradier_adapter.js`** — acumulaba `totalPremium` en precio por acción y después
   dividía por las acciones (`avgCost - totalPremium / shares`), o sea que la prima entraba al
   costo base **dividida por 100 dos veces**. Con el único ciclo real (SOFI, Put 18 cobrada a
   1.27) la base proyectada daba **17.9873** cuando la correcta es **16.73**, y la card mostraba
   "Prima $1.27" en vez de $127.
2. **`src/metrics_tradier.js` → `mapWheelExecution`** — `ex.pnl` viene de `gain_loss` de Tradier
   (dólares totales), pero el fallback `totalCreditAccumulated ?? creditReceived` es por acción.
   Un ciclo cerrado sin `pnl` resuelto reportaba **100× menos** por contrato: uno que cobró $127
   de prima y expiró OTM figuraba como **$1.27** en Reportes, Historial, calendario y curva.

Ambos convierten ahora con `precio * 100 * contratos`, igual que ya hacía `mapSpxExecution`
(que tenía las unidades bien — por eso el error no se notaba en las estrategias de SPX).

**Prima de la Covered Call inicial que no se contaba.** Era una "limitación conocida"
documentada: `server.js` empujaba el evento `STO_CALL` sin monto (la prima solo iba a
`ex.totalCreditAccumulated`), así que el adaptador lo reconstruía con `amount: 0` y **no lo
sumaba a `totalPremium`**. Mismo efecto que el error 1 de la auditoría de Tasty: prima real que
nunca llegaba al costo base. Ahora el evento guarda `credit: quote.bid` y el adaptador lo suma.
Los registros anteriores a este cambio no lo traen y quedan en 0 — no hay de dónde
reconstruirlo sin adivinar.

**Lo que NO estaba en el lado Tradier** (verificado, no asumido): la tabla Desglose Mensual de
`tradier.html` ya usaba `strategyByMonth` en las dos ramas del ternario, así que no tenía la
mezcla realizado/NLV; el costo base del adaptador ya usaba la fórmula completa en un solo paso,
sin el ajuste incremental asimétrico; y no hay dividendos ni patas largas en el modelo.

### Esquemas alineados entre las dos Ruedas (2026-08-03)

Los dos gaps que habían quedado (fees de asignación y dividendos) se cerraron agregando los
campos que faltaban, a pedido del usuario: "que los esquemas queden similares".

**Campos nuevos en el registro de ejecución** (`wheel_trading_executions.json`), que graba
`checkWheelExpiryImpl` al detectar la asignación:

| Campo | Qué es |
|---|---|
| `stockCostBasis` | Desembolso real por las acciones, en dólares totales. Sale de `cost_basis` de la posición de Tradier, que **ya incluye los fees de asignación** — el análogo exacto del `net-value` de Tastytrade. |
| `shares` | Acciones realmente recibidas (no `contratos × 100` asumido). |
| `assignedStrike` | Strike real del Put asignado. Hacía falta porque `ex.leg` se **sobreescribe** con la Covered Call en cuanto se vende, así que después de eso ya no se puede recuperar. |
| `assignedAt` | Fecha de la asignación, para fechar el evento y acotar la búsqueda de dividendos. |
| `dividends[]` | `{date, bruto, retencion, neto}` por pago. Lo llena `checkWheelDividends`. |

**`checkWheelDividends` (server.js, cada 6h)** — un dividendo cobrado con las acciones en mano
baja el costo base, igual que en Tasty. Lee `tradier.getAccountHistory()` (endpoint nuevo en
`src/tradier.js`) y guarda el **neto por fecha**, no evento suelto: Tastytrade demostró que un
pago puede llegar partido en bruto + retención, y así se netean solos. Solo mira ciclos en
`ASIGNADO`/`CC_ACTIVA` — antes de asignar no hay acciones que cobren nada.

⚠️ **El shape de los eventos de dividendo NO está verificado contra un caso real**: la cuenta es
sandbox y `getAccountHistory` devuelve el historial vacío. `parseDividendEvent` acepta varias
formas posibles (`amount` en la raíz o dentro de `dividend`, símbolo en `symbol` o embebido en
la descripción) en vez de asumir una — mismo criterio tolerante que se usó para Tastytrade,
donde el shape real resultó traer dos asientos por pago. Revisar en cuanto se acredite el
primero en una cuenta real.

**Esquema de eventos — ahora idéntico en las dos bitácoras:**

| Evento | Campos |
|---|---|
| `STO_PUT` / `STO_CALL` | `date, type, strike, expiry, contracts, amount` |
| `ROLL` | `date, type, fromStrike, fromExpiry, toStrike, toExpiry, amount` |
| `ASSIGNED` | `date, type, qty, price, fees, costBasis, amount` |
| `STOCK_SELL` | `date, type, qty, price, amount` |
| `DIVIDENDO` | `date, type, amount, bruto, retencion, costBasis` |

`amount` es **siempre dólares totales** en los dos lados. `costBasis` en `ASSIGNED`/`DIVIDENDO`
es el costo base vigente en ese punto del timeline (`basisAhora()` en el adaptador de Tradier,
`syncBasis()` en `wheel.js`). Los tipos que solo genera Tasty (`BTC_*`, `BTO_*`, `STC_*`,
`STOCK_BUY`) no existen del lado Tradier porque la Rueda automatizada no compra patas largas y
la asignación no llega como una compra de equity separada.

**Compatibilidad con registros viejos**: los ciclos anteriores a este cambio no traen ninguno de
los campos nuevos. El adaptador cae al comportamiento anterior (strike nominal × acciones, sin
fees, sin dividendos, prima de la Call inicial en 0) en vez de romper o inventar — verificado
con un registro legacy simulado.

**Bug de display detectado por el usuario en el mismo pase:** el mapa `evIcon` marcaba la
dirección de la *operación* (`BTC_*: '⬆️'`, porque comprás para cerrar), así que un cierre que
costó dinero salía con flecha hacia arriba al lado de un monto negativo — *"Put cerrada
$20 07-17 · −$267.36 ⬆️"*. Ahora hay un helper `evIconFor(e)` en ambos renderers que **deriva
la flecha del signo del monto**, así no puede volver a contradecirlo; `ROLL` y los eventos de
acciones/dividendo mantienen su ícono propio (el roll es un neto que puede dar para cualquier
lado). Junto con eso, `evLabelFor(e)` etiqueta un `DIVIDENDO` negativo suelto como *"Retención
dividendo"* para que no se lea como un dividendo en contra.

**Dividendos: un pago = un evento (2026-08-03, reportado por el usuario "en GAP aparecen 2
pagos de dividendo").** Tastytrade parte cada dividendo en **dos asientos** con el mismo
`transaction-sub-type: "Dividend"` — el bruto (Credit) y la retención de impuesto (Debit, 30%
para no residentes). Verificado contra los 31 `Money Movement` de la cuenta: hay un solo
dividendo en toda la historia (GAP, 29-jul: +17.50 bruto = $0.175 × 100 acc., −5.25 retención
= exactamente el 30%), y salía en dos renglones como si se hubiera cobrado dos veces. Ahora
`buildWheelData` los consolida por fecha en un único evento con `amount` neto (12.25) más
`bruto` y `retencion` como campos aparte para el detalle. `totalPremium` **no** cambia: ya se
calculaba sumando el neto de cada asiento en el loop — esto es solo presentación.

**Feature 2026-07-09 — dividendos ahora aparecen en la Rueda:** antes `buildWheelData`
solo procesaba `transaction-type` `'Trade'`/`'Receive Deliver'` — un dividendo de Tastytrade
(`'Money Movement'`) quedaba completamente afuera del pipeline, invisible en el timeline.
Se agregó `'Money Movement'` al filtro inicial y un branch nuevo que detecta dividendos por
`transaction-sub-type` o `description` conteniendo "dividend" (case-insensitive).
**Confirmado contra un caso real el 2026-08-03** (GAP, acreditado el 29-jul): Tastytrade usa
`transaction-sub-type: "Dividend"` e `instrument-type: "Equity"`, y manda **dos filas** — el
crédito y la retención de impuesto por separado, ambas con el mismo sub-type. El matcheo
tolerante funcionó; lo que falló fue el signo (ver error 2 de la auditoría arriba).
**Ajuste 2026-07-09 (mismo día, a pedido explícito del usuario):** el dividendo **sí reduce
el costo base**. Sigue siendo así, pero desde 2026-08-03 vía `syncBasis()` como todo lo demás,
no con un ajuste incremental propio. Sigue sin sumarse a la tabla de "Primas/Semana" (que
solo cuenta patas de opciones, no dividendos) — no se pidió ese cambio.

## El spread cerrado que se leía como pérdida — GAP 19/18 (2026-08-31)

**Reportado por el usuario:** *"hoy cerré un bull put spread en positivo con 22 dólares
brutos pero en la bitácora me registra este trade de una manera errónea"*.

**Lo que pasó de verdad.** Dos órdenes en GAP, ambas de dos patas:

| Fecha | Orden | Patas | Bruto | Neto |
|---|---|---|---|---|
| 2026-08-27 | `500106299` | STO 19P @0.57 · BTO 18P @0.33 | +$24 | +$21.75 |
| 2026-08-31 | `500905624` | BTC 19P @0.03 · STC 18P @0.01 | −$2 | −$2.25 |
| | | **Resultado** | **+$22.00** | **+$19.50** |

**Lo que mostraba la Rueda.** El timeline no tenía ningún número mal: tenía dos huecos.

1. *La última línea decía `⬇️ Put cerrada $19 09-04 · -$2.25`.* Eso es el flujo de caja del
   cierre, no el resultado del trade. El +$21.75 de la apertura estaba cuatro días más
   arriba, y entre medio un roll de la Covered Call. El único sitio donde aparecía el
   +$19.50 era Primas/Semana, agregado por semana y por ticker.
2. *Ni rastro de que fuera un spread.* La consolidación por `order-id` (2026-08-06)
   representa la orden con la pata **corta** y el importe neto — decisión correcta, el
   problema es que descartaba la pata larga. `hedge`/`isSpread` no tapan el hueco porque
   salen de las posiciones **abiertas**: mientras el spread vive se sabe que hay cobertura,
   en cuanto se cierra queda indistinguible de una put desnuda. La bitácora afirmaba
   "Put vendida $19" — $1.900 comprometidos y asignación de 100 acciones — cuando el riesgo
   real eran $100.

**El segundo defecto, encontrado al validar.** Emparejar cierre con apertura por
`strike|expiry` **sin el tipo de opción** colisiona. Caso real en NU: el bull put 12/11 del
2026-05-15 (+$55.48), cerrado el 2026-05-20 (−$38.52), se emparejaba contra la **Covered
Call $12 06-18** vendida el 2026-06-10 — tres semanas *después* de haberlo cerrado. Daba
−$10.65 en vez de +$16.96. Y como el índice guardaba una sola apertura por clave, la última
pisaba a la anterior. **Primas/Semana tenía el mismo bug**: NU salía con $136.72 acumulados
cuando sus flujos de opciones suman $192.20 — $55.48 perdidos, justo la prima del bull put.

**Lo que se cambió.**

- `src/wheel.js` — cada pata guarda `gross` (el `value` sin fees, el número de la
  plataforma). El evento consolidado de un vertical guarda además `longStrike`,
  `longExpiry` y `legs`, que es lo único que sobrevive al cierre.
- `public/index.html` — `evSpreadName()` etiqueta *Bull put / Bear call abierto|cerrado* y
  `evStrikes()` muestra `$19/$18`. `resultadosDeCierre()` empareja cada cierre con su
  apertura y añade *"trade +$19.50 neto (+$22.00 bruto) desde 2026-08-27"* a la
  descripción, en las dos vistas (tabla y cards). La columna VALOR **no se toca**: sigue
  siendo caja pura para que su suma dé el flujo del subyacente.
- `claveOpt()` / `indiceAperturas()` / `tomarApertura()` — clave con tipo de opción
  (`P|19|2026-09-04`), lista de aperturas por clave y consumo de la última **anterior** que
  siga libre. Lo usan el timeline **y** `semanalHtml`, para que no puedan divergir.

**Verificación** (datos reales, 1.819 transacciones desde 2026-02-01):

| Ticker | Primas/Semana antes | después | Suma de flujos de opciones |
|---|---|---|---|
| NU | $136.72 | **$192.20** | $192.20 ✅ |
| GAP | $489.75 | $489.75 | $489.75 ✅ |
| SOFI | $208.37 | $208.37 | $208.37 ✅ |
| JBLU | $67.24 | $67.24 | $83.11 − $15.87 de la STO viva ✅ |

`totalPremium` y `costBasis` de GAP no se movieron ($501.97 / $22.0303): el arreglo es de
presentación y emparejamiento, no de contabilidad. Batería: 102 pruebas en verde
(`--local`).

**Segunda pasada, el mismo día — una operación, una fila.** Con el resultado ya visible en
la descripción, Guillermo volvió sobre la línea del cierre: *"¿por qué me aparece pérdida de
2,25 dólares?"*. La respuesta era correcta (esa columna es caja del día, y hoy salieron
$2.25 de la cuenta) pero la pregunta era la buena: **si hay que explicar la fila, la fila
está mal**. El +$21.75 quedaba cuatro filas más arriba, con un roll de la Covered Call en
medio; nadie lee un timeline sumando renglones separados por cuatro días.

Decisión: *"dejemos todo el bull put como una sola ejecución, con el dato neto de cómo
quedó"*. `timelineEventos(w)` funde cada apertura con su cierre en una fila fechada el día
del cierre:

```
antes   2026-08-27  ⬆️ Bull put abierto  $19/$18 09-04                              +$21.75
        2026-08-31  ⬇️ Bull put cerrado  $19/$18 09-04 · trade +$19.50 neto …        -$2.25

ahora   2026-08-31  ⬆️ Bull put cerrado  $19/$18 09-04 · abierto 2026-08-27 (4d)
                                          · bruto +$22.00                           +$19.50
```

**Por qué esto no rompe la contabilidad**, que era la razón de no haberlo hecho de entrada:
el importe de la fila fundida es la **suma** de los dos flujos ($21.75 − $2.25), no un número
calculado aparte. La columna VALOR sigue sumando exactamente el flujo de caja del subyacente
— verificado en los cuatro papeles con los eventos crudos contra los fundidos: NU $192.20,
SOFI $208.37, JBLU $83.11, GAP $489.75, idénticos antes y después. Filas: GAP 18 → 15,
NU 19 → 18.

Lo que **no** se funde: los cierres huérfanos, que en la práctica son patas nacidas de un
`ROLL` (JBLU 07-31 y 08-18) — un roll ya es neto y no tiene un `STO` propio que emparejar.
Inventarles una apertura sería peor que dejar el flujo crudo. Las posiciones abiertas siguen
mostrando la prima cobrada, como debe ser.
*(Los dos cierres huérfanos de JBLU se resolvieron el mismo día — ver la sección siguiente.)*

`semanalHtml` sigue trabajando sobre los eventos **crudos**: tiene su propia regla de
atribución por semana y no debe depender de cómo se dibuje el timeline. Las dos coinciden
porque comparten el emparejamiento (`claveOpt`), no la lista de filas.

**Lo que NO se tocó, y por qué.**

- *La prima del spread especulativo sigue reduciendo el costo base de las 100 acciones de
  GAP.* Es la regla vigente desde el 2026-08-03 ("todo lo que cobraste por ese subyacente")
  y cambiarla es una decisión de contabilidad, no un bug.
- *`phase` sigue saliendo de las posiciones abiertas con `if (openPut) → CSP_ACTIVA`.* Entre
  el 27 y el 31 de agosto GAP tenía 100 acciones, una Covered Call y la put corta del
  spread, y la tarjeta decía **CSP Activa** tapando las otras dos. Es un defecto real y
  aparte; queda anotado, sin cambiar. *(Corregido el mismo día — ver la sección siguiente.)*

## El mismo ajuste, aplicado a los otros tres papeles — JBLU y NU (2026-08-31, bis)

**Pedido del usuario:** *"hace poco hicimos una validación del activo GAP en el ciclo de la
rueda. revisa que ese mismo ajuste aparezca en la bitácora de los demás activos que tenemos
en ciclo de la rueda en este momento"*.

El código del ajuste anterior es genérico —no tiene ninguna rama por símbolo— así que la
revisión no era del código sino del **efecto**. Corrido sobre las 1.819 transacciones reales,
con las funciones extraídas del propio `public/index.html` para no probar una copia:

| Papel | ¿Se activaba? | Estado |
|---|---|---|
| **NU** | Sí | Bull put 12/11 06-18 en una fila: **+$16.96** (antes −$10.65 por la colisión de clave). Ya estaba bien |
| **GAP** | Sí | 3 operaciones fundidas, 18 → 15 filas. Ya estaba bien |
| **SOFI** | Nada que hacer | 7 eventos, **todos rolls**: cero cierres, cero spreads. No es un fallo |
| **JBLU** | **No** | 2 cierres huérfanos — el hueco |

**El hueco: JBLU.** Las dos patas nacieron de un `ROLL`, así que no tenían `STO` propio y se
quedaban con el flujo crudo — que es justo el número que no se puede leer, el mismo defecto
que originó todo esto:

| Fecha | Lo que mostraba | Lo que dio la operación |
|---|---|---|
| 2026-07-31 | `Put cerrada $5 08-21` **−$7.12** (rojo) | +$29.87 STO 17-jun · +$10.75 roll 26-jun · −$7.12 → **+$33.50** |
| 2026-08-18 | `Put cerrada $6 09-18` **−$94.12** (rojo) | +$15.87 STO 03-ago · +$46.75 roll 18-ago · −$94.12 → **−$31.50** |

La segunda es la mala: se leía una pérdida de $94 cuando la real fue de $31.50, **tres veces
peor de lo que fue**, y con el roll en otra fila del mismo día.

**La corrección: encadenar por rolls.** Un roll no abre ni cierra una operación, la **mueve**
— que es la norma 5 del usuario (*"un ROLL no es un cierre"*) leída al derecho: la operación
sigue viva hasta el BTC. `resolverCadena` camina hacia atrás por `toStrike|toExpiry` →
`fromStrike|fromExpiry` hasta la apertura original, y la fila funde la **cadena entera**.

Para poder encadenar, el evento `ROLL` de `src/wheel.js` guarda ahora `fromType`/`toType`.
Sin el tipo en la clave, el encadenado colisionaría exactamente igual que colisionaba
`claveOpt` antes de llevarlo — una Put $12 06-18 y una Covered Call $12 06-18 son la misma
clave. JBLU es el caso donde eso muerde: tiene una cadena de calls y una de puts corriendo en
paralelo, con strikes $5/$5.5 en las dos.

Si la cadena **no** llega a ninguna apertura no se consume nada y el cierre se queda como
estaba: sigue quedando uno, el `STC_PUT $24 06-18` de GAP (la pata larga del bull put 27/24,
cuyo `BTO` se absorbió en la consolidación por orden). Sale en verde y no engaña.

**Primas/Semana usa el mismo encadenado**, para que las dos vistas no puedan contradecirse —
pero el roll **no se mueve de su semana**, porque la regla vigente es *"`ROLL` → siempre
incluido, ya es neto"*. La cadena solo sirve para recuperar la apertura. Sumando por semanas
el total coincide con el timeline sin contar el roll dos veces. Antes, la put $5.5 09-04 se
daba por **viva** —el índice no veía el roll— y su prima quedaba excluida en silencio
esperando un expiry que ya no iba a llegar.

**Medio centavo.** La suma de la cadena se guarda con **tres** decimales, la misma precisión
con la que `src/wheel.js` guarda cada flujo (`+nv.toFixed(3)`). Con dos, las dos cadenas de
JBLU caen en `.497` y `−.503` y el papel cerraba en −$444.96 en vez de −$444.97.

**La fase dejó de tapar patas.** `phase` es UNA etiqueta para un estado que puede tener tres
patas a la vez, así que el orden decide qué se ve y qué se esconde. El defecto anotado arriba
con GAP hoy lo disparaba **NU**: 200 acciones, 2 covered calls $14 11-20 y una put $14 09-18,
y la tarjeta anunciaba *"CSP Activa"* — la pata más chica. Ahora manda tener las acciones, y
**POSICIÓN** dejó de ser un `? :` encadenado y lista todas: *"200 acc + $14.00 Call · 11-20 ·
2 ctr + $14.00 Put · 09-18"*.

**Verificación.** Invariante de caja (eventos crudos vs filas fundidas) en verde en los
cuatro: NU −$2.412,80 · SOFI +$208,37 · JBLU −$444,97 · GAP −$2.203,00. Primas/Semana:
JBLU **$67.24 → $83.11** (la suma real de sus flujos de opciones), NU $192.20, SOFI $208.37 y
GAP $489.75 **sin moverse**. Filas JBLU 16 → 12. Batería en verde (102 pruebas con `--local`)
y render confirmado en el navegador en las tres vistas.

## Tabla Primas/Semana (`semanalHtml` en index.html)

Muestra solo P&L **realizados**. Lógica:
- `ROLL` → siempre incluido (ya es neto)
- `BTC` → busca su `STO` matching por `tipo|strike|expiry` (ver *El spread cerrado que se leía como pérdida*, 2026-08-31), muestra el **neto** en la semana del cierre
- `STO` sin BTC y expirado (`expiry < today`) → muestra prima en la semana del **expiry**
- `STO` aún abierto → **excluido silenciosamente**
- `STC` → mismo criterio que `BTC` pero contra su `BTO` (índice `btoIndex`, agregado
  2026-08-03): el débito de abrir la pata larga se netea en la semana en que se **cierra**,
  para que un spread no aparezca como pérdida en una semana y ganancia en otra
- `BTO` sin `STC` y expirado → la prima pagada se perdió entera, se muestra en el **expiry**

## Tabla Desglose Mensual (pestaña Reportes, `loadReports` en index.html)

**Realizado vs Δ NLV — no mezclar (corregido 2026-08-03).** La columna de P&L mostraba
`nlvByMonth` cuando no había filtro de fechas y `strategyByMonth` cuando sí lo había: la misma
columna significaba dos cosas distintas según si habías tocado el filtro. Son métricas
diferentes de verdad:

- **`strategyByMonth`** — suma del `pnl` de los round-trips **cerrados** en el mes. Es lo que
  usa el resto de la pestaña (win rate, ganancia/pérdida promedio, tabla de round-trips).
- **`nlvByMonth`** — cambio del valor liquidativo de la cuenta. Se calcula en `/api/curve`
  contra el **NLV en vivo** (`[...entries, [today, currentNlv]]` en server.js), así que el mes
  en curso **se mueve minuto a minuto** con las posiciones abiertas.

Reportado por el usuario: agosto marcaba ~$5 a media rueda cuando las dos operaciones cerradas
del mes (SPY +3.49 y SOFI +23.75) sumaban **$27.24** — y para el cierre esa misma celda ya iba
por $608. Encima las columnas "Días +/−" de la misma fila siempre salieron de `stratByDay`
(realizado), así que la fila se contradecía sola.

Ahora la columna P&L es **siempre** `strategyByMonth`, y el delta de NLV tiene su propia
columna. Como es dato de cuenta y no de estrategias, no se puede recortar por rango: con un
filtro activo se muestra vacío (`—`) en vez de mentir.

## Curva de Capital — snapshots de NLV (2026-08-04)

Disparada por un reporte del usuario: *"el dato de dinero ganado o perdido en julio y agosto
los veo raros"*. La curva mensual mostraba julio **+262.80** y agosto **+21.96** mientras el
realizado de esos meses era **−19.80** y **+236.84** — los dos meses parecían intercambiados.

El bucket mensual es `nlvByMonth` = último NLV del mes menos el último NLV anterior al mes.
Es una métrica legítima (sus buckets suman el cambio real de la cuenta, `10644 + suma(meses)`
= NLV actual con <1c de deriva) pero **depende de que los snapshots existan y estén bien
fechados**, y ahí había cuatro fallas:

1. **Fecha UTC contra guard ET.** Los snapshots se fechaban con `todayStr()` (UTC) pero el
   guard de día hábil usa `isWeekdayET()`. Pasadas las 8pm ET (7pm en invierno) la fecha UTC
   ya es la del día siguiente: un arranque o redeploy un viernes de noche pasaba el guard
   (ET dice viernes) y escribía el snapshot bajo la fecha del **sábado**. Así apareció
   `"2026-08-01"` en el historial de producción. Si cae en la última noche hábil de un mes,
   **corre la frontera del mes**. Se agregó `todayStrET()`; todo lo que fecha un día de
   mercado la usa. `todayStr()` (UTC) queda solo para rangos de consulta a la API.
2. **Horario del snapshot clavado en UTC.** `scheduleDaily`/`scheduleDailyTradier` apuntaban a
   `20:35 UTC` como "4:35 PM ET" — cierto solo en EDT; en EST (nov-mar) dispara a las
   **3:35pm ET**, con el mercado abierto. Mismo error de offset fijo que ya se había corregido
   en `getETHour()`. Ahora usan `msUntilET(16, 35)`.
3. **El snapshot de arranque pisaba el del cierre.** Se guardaba el NLV al levantar el proceso,
   a la hora que fuera. Por eso la misma fecha valía distinto según el server (`2026-07-28` =
   8493.04 en local vs 8472.80 en producción). Ahora el arranque usa `{ overwrite: false }`:
   solo rellena huecos, nunca pisa el valor de las 4:35pm.
4. **Snapshots de fin de semana.** `loadNlvHistory`/`loadNlvHistoryTradier` los descartan al
   **leer** (`dropWeekendSnapshots`), no al escribir — así también se limpia lo que ya quedó
   guardado en el volumen de Railway, donde el archivo no se puede editar a mano. ⚠️ El saneo
   se aplica solo a lo leído del archivo: `NLV_SEED` se vuelve a poner encima porque
   **`2026-02-28` es sábado a propósito** (cierre de mes cargado a mano). Hay test.

**Limitación que queda en pie:** si un mes se queda sin snapshot en sus últimos días de
mercado, el resultado de esos días se le acredita al mes siguiente — no se pierde ni se
duplica, pero se corre de mes. Es lo que pasaba en el historial local, sin `07-30` ni `07-31`:
julio daba −322.64 y agosto +635.20. No hay forma de repartirlo sin el dato; lo que se ataca
es la causa (1-3).

**Vista "Realizado" en la Curva de Capital.** El desplegable Acumulado/Periodo pasó a
Acumulado / **Δ Net Liq** / **Realizado**. Las dos primeras son valor de cuenta (incluyen lo
que se mueven las posiciones abiertas); "Realizado" sale de `metrics.stratByDay`/
`strategyByWeek`/`strategyByMonth`, **la misma fuente que Reportes**, así los dos lugares no
pueden contradecirse. Es el mismo criterio que ya se había aplicado al Desglose Mensual arriba;
faltaba en el Dashboard, que era el único lugar donde se leía Δ NLV como "lo que gané".

## Cierres parciales — el FIFO ignoraba la cantidad (2026-08-05)

Disparado por *"en el hoy hay un error en el trade de netflix"*. La fila mostraba un Bull Put
Spread de NFLX cerrado con **−104.37**, y además las columnas Apertura/Cierre se leían como
ganadoras (**+164.24 / −59.87**) contradiciendo ese P&L negativo.

Lo que había pasado de verdad, en tres transacciones:

| Fecha | Acción | Símbolo | Qty | Neto |
|---|---|---|---|---|
| 29-jul | Sell to Open | Put 70.00 | 2 | +257.74 crédito |
| 29-jul | Buy to Open | Put 68.00 | 2 | −164.24 débito |
| 05-ago | Sell to Close | Put 68.00 | **1** | +59.87 crédito |

Se vendió **1 de las 2 patas largas**. El spread seguía vivo (2 puts 70 cortos + 1 put 68 largo,
confirmado contra `/api/overview`). No era un trade cerrado.

**Causa raíz — `src/metrics.js`, el matching FIFO no miraba cantidades.** El inventario guardaba
una entrada por (orden, símbolo) con el valor total, y el cierre hacía `stack.splice(bestIdx, 1)`
consumiendo **la entrada entera** sin importar cuántos contratos se cerraran. Cerrar 1 de 2
borraba los 2 y restaba el costo de 2 contra el ingreso de 1: `−164.24 + 59.87 = −104.37`, cuando
lo correcto es prorratear la mitad → `−82.12 + 59.87 = **−22.25**`.

No era exclusivo de NFLX: **cualquier cierre parcial** del histórico estaba mal. El barrido
encontró un segundo caso, SPY 0DTE del 25-jun (−88.77 → −55.02).

Los cuatro arreglos:

1. **Inventario con cantidad** (`legQty`). Cada entrada lleva `qty`; el cierre consume solo los
   contratos que cierra, prorratea el valor de apertura, y deja el resto en el stack. Si el feed
   no trae cantidad fiable (Receive Deliver antiguos, acciones) se conserva el comportamiento
   previo de consumir la entrada entera.
2. **La cantidad se acumula al agregar fills.** Al fusionar fills del mismo símbolo+acción solo
   se sumaba el dinero; la pata quedaba con la cantidad del *primer* fill. Sin esto el prorrateo
   del punto 1 consumiría una fracción equivocada.
3. **`_legs` cuenta símbolos distintos, no pares.** Un cierre que tapa varias aperturas genera
   varios pares del mismo contrato; contarlos como patas convertía un cierre simple en
   "Iron Condor" (la regla `_legs === 4`).
4. **Banderas `partialClose` y `positionOpen`.** La primera marca que el cierre dejó contratos
   de esa apertura vivos; la segunda que el subyacente+vencimiento **todavía tiene posición**
   (se exige vencimiento futuro, si no una opción vieja sin transacción de expiración queda
   colgada en el inventario para siempre). Los `Roll` se excluyen de `positionOpen`: un roll
   siempre deja posición abierta, marcarlo no aporta nada. En la pestaña **Hoy** salen como
   badge ámbar "Parcial".

**Verificación.** Para un vencimiento donde todo se abrió y cerró, la suma de P&L tiene que dar
igual al flujo de caja crudo de esos contratos. Antes cuadraban **38 de 39** vencimientos (el que
fallaba era SPY 260625: cash −66.61 vs P&L −100.36). Después cuadran los **39**. Ninguna fila
apareció ni desapareció (99 antes y después) y ningún `stratType` cambió.

**Bug de presentación, aparte del cálculo.** Las columnas Apertura/Cierre hacían `Math.abs()` y
forzaban el signo (`'+'` verde a la apertura, `'-'` rojo al cierre). Vale para prima corta, pero
en una pata larga la apertura es un **débito** y el cierre un **crédito**, así que la fila se leía
al revés. Estaba repetido en Hoy, Historial, Reportes, Calendario, el modal del calendario y el
journal — todos usan ahora el signo real (`f$` + `cc`). Los encabezados "Prima cobrada" /
"Recibido" / "Costo cierre" pasaron a **"Apertura" / "Cierre"**, que es lo que la columna muestra
de verdad ahora que puede ser negativa.

## Bitácora Tradier — coherencia entre hojas (2026-08-04)

Validado a pedido del usuario (*"cierres hoy, dashboard, etc deben coincidir siempre, debe ser
la misma fuente"*). **Sí coinciden**: Dashboard, Historial, Reportes, Calendario y Hoy pasan
todas por `fetchTxnsTradier()` → `/api/transactions-tradier` → `metrics.strategies`.

Dos cosas a tener presentes al comparar:

- **El checkbox de errores de implementación es el que separa los números.** Dashboard,
  Reportes, Historial y Calendario lo traen **desmarcado** por defecto (excluyen los trades
  marcados como bug) y por eso concuerdan entre sí. Los agregados del server
  (`metrics.totalPnL`, `strategyByMonth`) **no** conocen ese filtro, así que siempre van a dar
  otro número: julio da **+3,129** en las hojas y **−1,728** en el agregado crudo — la
  diferencia son exactamente los 13 ciclos marcados (−4,857). No es un error, es el filtro.
- **La hoja "Hoy" ya tiene el checkbox** (agregado 2026-08-04) — era la única sin él, así que
  siempre incluía los marcados y podía no cuadrar con el Dashboard. Mismo id/texto/default que
  las otras cuatro, y el filtro se aplica **antes** de `consolidateStrategies` (consolidar
  primero mezclaría una pata marcada con una sana en la misma fila). Las filas marcadas llevan
  ⚠️ con la nota del error en el tooltip, para que al activarlo se vea *cuál* trade entró y no
  solo que el número cambió.
- **Comparar siempre sobre UNA sola lectura.** `/api/transactions-tradier` tiene TTL de 60s y
  trae P&L en vivo: dos consultas separadas por minutos en día de mercado dan números
  distintos sin que haya ningún bug (agosto pasó de 1545 a 395 en una misma sesión).

### Reconciliación con el broker — dos fuentes de trades duplicados (2026-08-04)

Reportado como *"el reporte de historial de agosto 4 está raro, veo varios trades que
desconocía"*. El día mostraba 10 filas por $196; las correctas eran **8 por $416**. Sobraban dos
`SPXW Short Call` (−$220 y $0) sobre los strikes **7710 y 7720** — exactamente las dos patas del
Bull Call Spread `tex-1785860138418` (+$230) que ya estaba contado. La misma plata, dos veces.

`reconcileClosedPnl` (`src/tradier_closed_pnl_adapter.js`) descarta las filas del broker que ya
cubre un registro nuestro. Fallaba por dos motivos distintos:

**1. Deduplicaba por conteo, no por pertenencia.** Descontaba de a uno: si el broker traía 3
filas de un symbol/día y teníamos 2 cierres registrados, la tercera sobrevivía y se dibujaba
como operación propia. Y el sandbox de Tradier **sí duplica filas**: el 04-ago devolvió 3 filas
del call 7710 — las tres con el mismo `proceeds` (320) y costos distintos (1940 / 1470 / 320) —
y 2 del 7720, ambas con `proceeds` 690 y costos 1270 / 910. Es el mismo cierre repetido con
costos inconsistentes. Ahora es pertenencia: si el symbol/día ya tiene cierre registrado, ninguna
fila extra entra.

**2. La clave de La Rueda usaba el VENCIMIENTO como fecha de cierre.** `trackedLegKeys` armaba
`optionSymbol|leg.expiry`, pero el broker cierra en otra fecha: nuestro ciclo de PDD cierra el
03-ago y Tradier reporta esa misma pata cerrada el **24-jul**; RIO/NBIS/IBIT/RKLB vencen el
21-ago y el broker las cierra el **10-jul**. La clave no coincidía nunca, así que **cada ciclo de
La Rueda se contaba dos veces**: una como ciclo nuestro (prima acumulada) y otra como "Short Put"
reconciliado. Ahora la clave de La Rueda va sin fecha (`optionSymbol|*`): un symbol OCC ya
identifica raíz + vencimiento + tipo + strike, así que si hay un ciclo CERRADO sobre ese
contrato, cualquier fila del broker para el mismo contrato es esa misma posición.

**Impacto medido sobre toda la historia:** las estrategias "solo del broker" pasan de **18 a 5**,
y su aporte de −$411 pasa a **+$17**. El 04-ago pasa de $196 a **$416**.

**Las 5 que siguen aflorando son legítimas** — la otra pata de un roll, que el broker reporta y
nosotros nunca registramos: BAC `260821P55`, KO `260814P79`, JBLU `260814P5`, BE `260821P200`,
HOOD `260821P100`. En cada caso nuestro registro guarda la pata *previa* al roll y el broker la
*posterior*. Eso es exactamente para lo que se creó la reconciliación (2026-07-24: aflorar las 91
patas cerradas que nunca pasaron por el tracking) y sigue funcionando.

> ⚠️ **Esta conclusión resultó equivocada — las 5 eran duplicados (corregido 2026-08-07).** Al
> cruzarlas una por una contra el `/gainloss` real, las 5 ya estaban contadas: en BE y HOOD el
> dinero está dentro del cash flow reconstruido a mano del propio ciclo, y en KO/BAC/JBLU el
> ciclo no tenía `pnl` y mostraba la prima entera, así que el broker parecía traer algo nuevo.
> Ver la sección "La Rueda contaba dos veces…" abajo.

⚠️ **Limitación aceptada, explícita:** si alguna vez se cierra dos veces el mismo contrato el
mismo día y solo una queda registrada, la otra deja de aflorar. Es el precio de que Tradier no
devuelva `order-id` en `gainloss` (ver cabecera del adaptador). Se prefiere no mostrar un trade
real no trackeado antes que inventar uno que no existió: lo segundo corrompe el P&L del día y
hace que las hojas se contradigan entre sí, que es el síntoma que se estaba corrigiendo.

### Fecha de cierre de un ciclo de La Rueda — un ROLL no es un cierre

> **Regla del usuario (2026-08-04), la que fija el criterio:** *"el resultado del calendario es
> lo que cerré hoy, positivo o negativo. No importa si hice roll para septiembre o noviembre,
> eso no tiene nada que ver."*

Disparado por dos reportes del mismo día — *"aparece algo con fecha de septiembre"* y
*"aparecen trades cerrados el 14 de agosto, hoy es 4 de agosto"*. `mapWheelExecution`
(`src/metrics_tradier.js`) resolvía `closeDate` con `lastEventDate → reconciliado_manual_ →
leg.expiry`, que viola las dos mitades de la regla: fechaba ciclos el día de un **roll** y
fechaba ciclos en un **vencimiento** que ni siquiera había llegado. Encima **nunca leía
`ex.closedAt`**, la marca explícita de cierre que `mapSpxExecution` sí usa.

Casos reales verificados contra la cuenta (14 ciclos cerrados, 10 estaban mal fechados):

| | antes | después | qué era la fecha vieja |
|---|---|---|---|
| JBLU | 2026-07-14 | **2026-08-04** | el día de su `ROLL_DEFENSIVO` — 3 semanas antes y en otro mes |
| KO, BAC | 2026-08-03 | **2026-08-04** | el día de su `ROLL` |
| PDD, MARA, NU | 2026-08-14 | **2026-08-03** | el vencimiento, en el futuro (`HUERFANO_SIN_POSICION`) |
| ANET `wtex-1785796482836` | 2026-09-04 | **2026-08-04** | el vencimiento (`ENTRADA_NO_LLENO`, la orden nunca llenó) |
| ANET `wtex-adopt-…` | 2026-08-14 | **2026-07-10** | el vencimiento; sin `closedAt`, cae a la apertura |
| HOOD, BE | 2026-07-10 | **2026-07-11** | el día de su roll; ahora manda su `reconciliado_manual_` |

**Orden nuevo, de más a menos confiable:** `ex.closedAt` → `reconciliado_manual_YYYY-MM-DD` →
último evento (proxy, puede ser un roll) → vencimiento **solo si ya pasó** → apertura. Más un
guard final: ningún proxy puede dejar la fecha en el futuro.

Verificado que el total no se mueve: **$388 antes y después** — la plata solo se reubicó al día
correcto, no se inventó ni se perdió. Fechas futuras: 5 antes, **0** después. Julio pasa de
−359 a +163 y agosto de 747 a 225 (solo La Rueda).

Es la segunda vez que esta función falla por la fecha (ver el fix 2026-07-28 arriba). Si vuelve
a tocarse, los invariantes a sostener son: **`closeDate` nunca en el futuro**, **un roll no es
un cierre**, y **un vencimiento nominal no es un cierre cuando existe una marca real**.

## SPX 0DTE — CIARG_V1 + Signal Center

Sistema de señales para SPX 0DTE/1DTE, con ejecución automática en Tradier (sandbox) para
las estrategias direccionales de crédito.

**Flujo completo:**
1. **TradingView** (`CIARG_V1`, chart SPX 2m) corre el indicador base del mentor (Trend Magic
   CCI+ATR, CM SlingShot EMA10/20+retroceso, MACD slope) + una capa nuestra encima: fase
   Weinstein de 15m como marco maestro, y la señal final **solo por Camino B** (confluencia
   recién formada — sin exigir retroceso, gap mínimo entre disparos para no repetir en cada
   barra de una tendencia sostenida, configurable como input de Pine `gapMinutes_B` —
   **10 min actualmente** (bajado de 20 el 2026-07-22, a pedido explícito del usuario: la
   exclusividad de posición ya impide 2 trades simultáneos vía `hasOpenPosition`, así que el
   gap solo necesita evitar spam entre barras de una misma confluencia, no suplir esa
   exclusividad — el valor anterior de 20 venía de una baja previa desde 60, documentada y
   confirmada leyendo el código fuente real el 2026-07-21. Edición hecha directo en el Pine
   Script vía `pine_set_source`/`pine_save`, compilado sin errores nuevos — contar siempre con
   `pine_get_source` como fuente de verdad para este valor, no esta nota, ya que Pine vive en
   TradingView, fuera de este repo de git, y puede volver a cambiar sin que quede registrado
   acá). El **Camino A** (retroceso clásico del
   mentor) se desactivó en `sig_bull_B`/`sig_bear_B` tras el backtest del 2026-07-03: 48.8%
   WR y P&L neto negativo en 41 señales sobre 58 días, vs 67.8% WR / +$975 del Camino B —
   `longCondition`/`shortCondition` se siguen calculando y mostrando en la tabla de info,
   solo ya no disparan la alerta. Solo dispara `alert()` para la entrada (BULLISH/BEARISH);
   no manda contexto 15m ni stop técnico — el servidor calcula esas dos cosas por su cuenta.
2. **`POST /api/spx/webhook`** recibe la alerta y **revalida todo de forma independiente**
   (no confía en lo que diga Pine): confluencia Weinstein 2m+15m con su propio cálculo desde
   Yahoo Finance, score del playbook (`calcPlaybookScore`, pesos en `SPX_CONFIG_DEFAULTS.weights`
   de `server.js` — MACD pesa poco a propósito, es una confirmación rezagada, no un gate de
   alto impacto), ventana horaria (`selectStrategy` en `src/spx.js`: 9:45am-3pm ET para 0DTE,
   3:45-3:50pm para 1DTE — ojo, hay un hueco sin ventana operable entre 3pm y 3:45pm),
   Iron Condor solo si son ≥10am y el rango de apertura 9:30-10:00 fue respetado.
3. Si pasa todo, busca strikes reales en la cadena de opciones y arma la señal
   (`buildSignalSummary`, `src/spx.js`) con stop técnico sugerido (Fractal 2m + Muro Gamma,
   el más conservador de los dos — solo informativo, sin monitoreo en vivo) y nota de R:R
   esperado según el tipo de vertical.
4. Si la estrategia es `BULL_PUT_SPREAD` o `BEAR_CALL_SPREAD` y el kill-switch
   `tradierAutoExecute` está activo (`spxConfig.trading`), se ejecuta automáticamente en
   Tradier sandbox (`src/tradier.js`) — **sin confirmación manual**. Antes de mandar la orden,
   `hasOpenPosition('SPXW')` revisa posiciones y órdenes en curso; si ya hay un trade abierto,
   la señal se guarda como sugerencia pero no se ejecuta (evita apilar posiciones).
5. Iron Condor (0DTE y 1DTE) tiene su propio pipeline paralelo, ver sección dedicada
   abajo. Las verticales de débito (Bull Call/Bear Put) siguen llegando al Signal Center
   como sugerencia manual — no están conectadas a Tradier.

**Gotcha importante:** `spx_config.json` (pesos del playbook, TP/SL, `tradierAutoExecute`)
vive en `DATA_DIR`, que en Railway es el **volumen persistente**, no el código desplegado.
Cambiar los defaults en `server.js` y hacer push **no actualiza el archivo real que usa
producción** si ya existe uno guardado ahí — hay que empujar el cambio también vía
`POST /api/spx/config` contra la URL de producción.

**Parámetros de trading actuales en producción** (`spxConfig.trading`, ajustados el
2026-07-03 tras el backtest de 58 días): `targetDelta: 0.30`, `tpPct: 30`, `slMult: 1.5`.
El default de `SPX_CONFIG_DEFAULTS.trading.targetDelta` en `server.js` sigue en `0.40` —
no coincide con el valor real de producción a propósito (ver gotcha de arriba): si alguna
vez se borra `spx_config.json` en el volumen, el sistema caería de vuelta al 0.40 sin avisar.

**Bug corregido (2026-07-04):** `findStrikesByDelta` (`src/spx.js`) recibía `targetDelta`/
`spreadWidth` como argumentos desde `server.js` pero no los declaraba en su firma — los
ignoraba silenciosamente y usaba 0.10-0.14/20pts fijos para toda estrategia. Esto
significaba que los cambios de delta/ancho en `spx_config.json` **nunca se aplicaban de
verdad** a las señales en vivo. Ya está arreglado (parámetros con default = comportamiento
viejo si no se pasan).

**Bug corregido (2026-07-08):** el call site de `calcPlaybookScore` en `server.js`
(`POST /api/spx/webhook`) tenía un bloque "Parche" que intentaba recalcular el score leyendo
`playbookResult.criteria`/`.criterios` — campos que `calcPlaybookScore` nunca devolvió (devuelve
`checks`, un array). Como resultado, cada vez que los checks legacy `precio_ema200`/
`emas_alineadas_diario` daban `true`, el bloque sobreescribía el score real (bueno) con un
score recalculado de máximo 10 puntos — muy por debajo del `minScore` de 75 — y la señal se
descartaba en silencio (`return;`, sin registrar nada). Estuvo matando señales direccionales
válidas quién sabe cuánto tiempo. Se eliminó por completo al reponderar el score (ver abajo).

**Score del Playbook — modelo "Peso de la Evidencia" (2026-07-08):** `calcPlaybookScore`
(`src/spx_indicators.js`) se reescribió para reflejar el Framework de los 3 Mundos del
playbook de Alejandro, en vez de los 7 checks EMA-céntricos anteriores. `minScore` subió de
75 a **80** (`SPX_CONFIG_DEFAULTS.minScore`) — regla de Alejandro: los 3 Mundos alineados
tienen que dar más de 80/100 para disparar el trade. Pesos actuales en
`SPX_CONFIG_DEFAULTS.weights`:
- `fase_weinstein` (40%) — booleano todo-o-nada: fase 2m y 15m coinciden con la dirección
  (2 alcista / 4 bajista). Nota: el gate obligatorio de confluencia ya exige esta misma
  condición antes de llegar al score, así que en la práctica esta variable siempre vale 40
  dentro del score de una señal que llega a evaluarse — es intencional, coherente con el
  modelo (Dirección es necesaria pero no alcanza sola, los otros 60 puntos son los que
  definen si se cruza el umbral).
- `regimen_institucional` (10%) — misma lógica que el viejo `gex_compatible`, renombrado. El
  framework de Alejandro pide GEX *y* DEX, pero DEX no se implementó todavía (los datos de
  delta ya están disponibles en la cadena de opciones sin fetch adicional, pero falta validar
  en qué dirección favorece cada régimen antes de sumarlo al score de un sistema que ejecuta
  órdenes reales — queda como mejora futura).
- `patrones_estructurales` (20%) — nuevo: Higher-Low (alcista) / Lower-High (bajista),
  `calcSwingStructure()` en `src/spx_indicators.js`, usa el historial de los últimos 3
  fractales de Williams 15m (`indicators.fractal15m.lowsHistory`/`.highsHistory`, antes solo
  se guardaba el último fractal, ahora se acumula historial en `buildSPXContext()`).
- `ema_10_20_alineadas` (10%) — fusión de los viejos `emas_alineadas_15m` + `precio_cerca_ema`.
- `volumen_rompimiento` (10%) — igual que el viejo `volumen_spy`, renombrado.
- `macd_cruce_pendiente` (10%, ajustado el 2026-07-08 desde 5% — ver nota abajo) — como el
  viejo `macd_alineado_15m` pero ahora también exige pendiente a favor. **Fix 2026-07-08:**
  la pendiente originalmente comparaba el histograma contra 1 sola vela atrás (`macd.slope`),
  demasiado ruidoso — puede dar negativo en una vela suelta aunque la línea del MACD siga
  claramente en ascenso (confirmado contra un caso real: usuario reportó "el MACD sí es
  alcista" con captura de pantalla, el check daba `false` porque el histograma bajó 0.03 en
  la última vela). Ahora compara la **línea** del MACD (más suave que el histograma) contra
  **3 velas atrás** (`macd.linePrev3`, nuevo campo en `calcMACD` de `server.js`) en vez del
  histograma vela-a-vela. `macd.slope` se mantiene en el objeto por compatibilidad pero ya no
  lo usa este check. **Bug encontrado de paso (el otro, previo a este fix):** el `calcMACD` local de `server.js` (el que
  realmente arma `indicators.daily/m15/m2.macd` en `buildSPXContext()`) devolvía solo
  `{line, signal, hist}` — sin `bullish`/`bearish`/`slope`. El viejo check `macd_alineado_15m`
  leía `macd.bullish`, que siempre fue `undefined`: ese check **nunca pasó una sola vez en
  producción**. Se agregaron `bullish`/`bearish`/`histPrev`/`slope` al `calcMACD` de `server.js`
  para que el check nuevo (y cualquier otro futuro) tenga datos reales.
- `confirmacion_algoritmica` (0%, ajustado el 2026-07-08 desde 5% — ver nota abajo) — puerto
  de "Camino A" (Trend Magic CCI+ATR + SlingShot EMA10/20 + pendiente MACD) a
  `src/camino_a.js` (`calcCaminoA`), calculado en `buildSPXContext()` sobre velas 2m y
  expuesto en `indicators.m2.caminoA`. El propio backtest de 58 días mostró que Camino A
  solo, como gatillo, es perdedor neto (48.8% WR, -$130 en 41 señales) — por eso está
  desactivado como disparador en Pine y ahora también en 0% en el score (el check se sigue
  calculando y mostrando en la señal, solo no suma puntos).

**Ajuste 2026-07-08 (mismo día del rework):** `confirmacion_algoritmica` bajó de 5% a 0% y
`macd_cruce_pendiente` subió de 5% a 10% — decisión del usuario, sin cambiar el resto de la
tabla. Suma sigue dando 100.

**Ajuste 2026-07-21 — `volumen_rompimiento` retirado del score:** análisis de winrate del
2026-07-16 re-cruzado con 6 trades nuevos mostró que `volumen_rompimiento` nunca pasó ni una
sola vez en 44 señales — 10% de peso desperdiciado, castigaba a todas las señales por igual sin
distinguir ganadoras de perdedoras. Mismo patrón que `confirmacion_algoritmica`: peso a 0%, el
check se sigue calculando y mostrando, solo deja de puntuar. Los 10 puntos liberados se
repartieron 5/5: `fase_weinstein` 40→**45** (el check de mayor peso, decisión explícita del
usuario) y `macd_cruce_pendiente` 10→**15** (el único check "menor" con evidencia real de
discriminar — 33% vs 62% win rate cuando falla junto con volumen, según el mismo análisis).
Suma sigue dando 100. Migración no-destructiva en `loadSPXConfig()` igual que las anteriores.

**Fix 2026-07-08 — `selectStrategy` no consideraba el régimen de gamma para crédito/débito:**
`selectStrategy` (`src/spx.js`) decidía crédito vs. débito solo por IV Rank/VIX
(`ivRank > 30 || vix > 20`). Si el IV Rank/VIX daba crédito pero el gamma resultaba NEGATIVO,
el sistema igual vendía un crédito direccional (Bull Put/Bear Call) — exactamente la
combinación que el playbook de Alejandro marca como más peligrosa (vender prima en un régimen
"motor" de movimiento explosivo, donde el precio puede volar el SL antes de que el paso del
tiempo compense algo). Ahora **Gamma NEGATIVO fuerza débito** (Bull Call/Bear Put) para
direccionales, sin importar IV Rank/VIX — `gammaForcesDebit` en `selectStrategy`. Gamma
POSITIVO sigue decidiéndose por IV Rank/VIX como antes (ahí sí conviene cobrar prima, el
mercado tiene frenos). No afecta al Iron Condor (que ya exige GEX positivo por su propio gate).

**Feature 2026-07-08 — auto-ejecución de débitos direccionales (Bull Call/Bear Put):**
el fix de arriba (`gammaForcesDebit`) hace que el sistema elija débito en gamma negativo, pero
hasta este mismo día **el sistema solo auto-ejecutaba crédito** — los débitos quedaban siempre
como sugerencia manual en el Signal Center, nunca llegaban a Tradier. Se confirmó con un caso
real: una señal `BULL_CALL_SPREAD` válida (score 80%) quedó en `PENDING` toda la sesión, justo
un día de gamma negativo casi permanente. Ahora las 4 verticales direccionales auto-ejecutan:
- **Bug encontrado de paso en `src/tradier.js`:** `placeSpreadOrder`/`closeSpreadOrder`
  resolvían el tipo de opción con `strategy === 'BULL_PUT_SPREAD' ? 'P' : 'C'` — un ternario
  que solo distinguía esa estrategia; `BEAR_PUT_SPREAD` (que necesita **puts**) caía al
  default `'C'` e intentaba operar calls por error. Corregido a
  `(strategy === 'BULL_PUT_SPREAD' || strategy === 'BEAR_PUT_SPREAD') ? 'P' : 'C'`.
  El resto de la lógica (qué pata se compra/vende) ya era correcta para las 4 — `shortStrike`
  siempre es la pata vendida, `longStrike` la comprada, consistente en las 4 estrategias según
  `findStrikesByDelta` (`src/spx.js`).
- `tradierEligible` (webhook, `server.js`) ahora incluye las 4 estrategias, no solo las 2 de
  crédito.
- El gate de Crédito/Riesgo mínimo 20% (`MIN_CREDITO_RIESGO_PCT`) se exime para débito — es
  conceptualmente un chequeo de crédito, y además tenía un bug latente para débito
  (`credito = signal.credit || signal.maxProfit || 0` caía a `maxProfit`, sin relación real,
  dando un ratio sin sentido).
- `checkDirectionalTPSLImpl` ahora bifurca la fórmula de P&L según `ex.isCredit` (nuevo campo,
  persistido en `tradier_executions.json`; `undefined` en ejecuciones viejas se trata como
  crédito, que es lo único que existía antes de este cambio). Crédito sigue igual (cierra por
  % del crédito recibido). Débito es nuevo: valor actual = `q[longSym] - q[shortSym]` (mismo
  par de cotizaciones que crédito, restado al revés), P&L = valor actual menos lo pagado, TP/SL
  expresados como **% de la prima pagada** (`spxConfig.trading.debit.tpPct/slPct`, default
  50%/50%) — no como un multiplicador como en crédito, porque el riesgo máximo de un débito ya
  es 100% de lo pagado, un multiplicador no tiene el mismo sentido ahí.
- Migración no-destructiva de `spx_config.json` igual que las anteriores (`trading.debit` se
  agrega solo si no existe, sin tocar el resto).

**Bug encontrado en un doble-check posterior (2026-07-08) — 1DTE elegía strikes de la cadena
equivocada:** `findStrikesByDelta` (`src/spx.js`) resolvía la expiración buscando
`e['expiration-date']`, un campo que **no existe** en la cadena tal como la devuelve
`/api/option-chain/:symbol`/`enrichedExps` (ahí el campo se llama `expiry` — `expiration-date`
es el nombre nativo de la API cruda de TastyTrade, no el de la cadena ya remapeada que
realmente recibe esta función). Como la búsqueda siempre fallaba, caía al fallback
(`expirations[0]`, la expiración más próxima). Para 0DTE esto "funcionaba por accidente"
(hoy es justamente `expirations[0]`), pero para **1DTE** (Iron Condor 1DTE y direccional
1DTE, ventana 3:45-3:50pm ET) elegía deltas/strikes mirando la cadena de **hoy** en vez de la
de **mañana** — perfiles de riesgo completamente distintos, aunque el campo `expiry` del
resultado final sí mostraba la fecha correcta (por el mismo `|| targetDate` de respaldo),
ocultando el problema. Corregido a `e.expiry`/`exp.expiry` en las 5 ocurrencias de la función.
Verificado: con esto, 1DTE ahora resuelve la cadena de mañana correctamente; 0DTE sin cambios
de comportamiento (ya usaba la cadena correcta, por casualidad).

`precio_ema200`/`emas_alineadas_diario` (los checks EMA200 diaria que el bug de arriba tocaba)
se retiraron — la fase Weinstein real los reemplaza con una medida mucho más directa. Migración
de `spx_config.json` es automática (`loadSPXConfig()` detecta `weights.fase_weinstein ===
undefined` y reemplaza solo `weights`, preservando `trading` tal cual esté guardado en
producción) pero conviene verificar con `GET /api/spx/config` después de cada deploy, por el
gotcha de arriba (push no actualiza el volumen por sí solo).

## Iron Condor (0DTE + 1DTE) — pipeline independiente

A diferencia de las direccionales, el Iron Condor **no depende de una alerta de Pine** —
CIARG_V1 nunca manda `direction: NEUTRAL`, y el gate obligatorio de confluencia Weinstein
(fase 2/4) es incompatible con la tesis del IC (rango, sin tendencia). En vez de eso:

1. `checkIronCondor()` en `server.js` corre cada 5 min via `setInterval`, evaluando el
   contexto de mercado (`buildSPXContext()`, la misma función que usa
   `GET /api/spx/context`) contra `evaluateIronCondorGate(ctx, dte)` en `src/spx.js` —
   gate propio, playbook profesor Alejandro: GEX positivo + buffer de Gamma Flip
   (compartido 0DTE/1DTE), más para 0DTE: setup por PIN (ver 2026-08-08) y corte de
   apertura `noAbrirDespuesET`; para 1DTE: ventana **3:45-3:52pm ET**.
   ⚠️ **Desde el 2026-08-09 el 1DTE corre en MODO CAPTURA y casi nada de esto lo
   bloquea** — VIX, distancia al Gamma Flip y calendario económico se siguen
   evaluando pero ya **no** rechazan la entrada. Ver la sección dedicada abajo antes
   de razonar sobre por qué el 1DTE entró o no entró.
2. Si pasa, arma la señal (4 patas: put corta/larga + call corta/larga, delta configurable
   vía `spxConfig.trading.ironCondor`) y, si `ironCondor.tradierAutoExecute !== false`
   (kill-switch **propio**, separado del de las direccionales), la ejecuta en Tradier vía
   `tradier.placeIronCondorOrder()` (orden multi-leg de 4 patas).
3. `checkIronCondorTPSL()` (cada 90s en horario de mercado) es el **primer cierre activo
   de posiciones de todo el sistema** — todo lo demás (`checkTradierExecutions`, cada
   5 min) es pasivo: solo detecta que una posición desapareció y registra el P&L después
   del hecho, nunca coloca una orden de cierre. Este monitor sí lo hace: confirma el
   fill (crédito neto real desde `avg_fill_price`), trae cotizaciones en vivo de las 4
   patas (`tradier.getQuotes()`, contra el propio sandbox de Tradier — no TastyTrade,
   la posición vive ahí), calcula cuánto costaría cerrar ahora, y cierra
   (`tradier.closeIronCondorOrder()`) cuando el P&L cruza `tpPct` o `-slMult` del
   crédito recibido.
4. **Fuera de alcance a propósito:** el stop técnico (Fractal/Muro Gamma) sigue siendo
   solo informativo, igual que en las direccionales; la defensa "lotería" (cerrar solo
   la pata amenazada y dejar la otra como cobertura) no está automatizada.

**Gotcha de limpieza:** las órdenes de prueba en el sandbox de Tradier a veces quedan en
estado `pending` indefinidamente (no auto-fillean) — mientras existan, `hasOpenPosition`
las cuenta como "trade en curso" y bloquea que se genere una señal real nueva. Si el
sistema deja de generar señales sin motivo aparente, revisar `tradier.getOrders()` por
huérfanas de pruebas anteriores.

**Backtester SPX** (`public/index.html`, tab "Backtester SPX", función `runBT()`): corre la
misma lógica de entrada de CIARG_V1 (Trend Magic + SlingShot + MACD + gate Weinstein 2m+15m
+ Camino B únicamente) contra 58 días reales de Yahoo Finance (límite de velas de 2m), con
P&L simulado vía Black-Scholes (IV fija 17.5%, sin datos históricos de cadena de opciones
reales — no existen en ningún proveedor). `BT_WEIGHTS`/`evalDir` (pesos del playbook dentro del
backtester) es un **proxy legacy simplificado** — desde el rework a "Peso de la Evidencia"
(2026-07-08) ya no se mantiene sincronizado clave por clave con `SPX_CONFIG_DEFAULTS.weights`
de `server.js` (hardcodea `volumen_spy: true`/`gex_compatible: true` porque no tiene esos datos
históricos client-side, y no calcula patrones HL/LH ni Camino A real como score). Solo importan
el `minScore` y que la suma de pesos dé 100, no la paridad check-por-check con producción.

**Símbolos de opciones:** el root correcto para las semanales/0DTE de SPX en Tradier es
`SPXW` (no `SPX`, que es solo mensual) — confirmado contra su sandbox real.

**Variables de entorno Tradier** (`.env`, prefijo `TRADIER_*` igual que `TT_*` para
TastyTrade): `TRADIER_ACCESS_TOKEN`, `TRADIER_ACCOUNT_NUMBER`, `TRADIER_BASE_URL`
(sandbox por defecto). No están en el volumen — hay que agregarlas también en las
Variables del servicio en Railway (Settings → Variables), o el auto-deploy no las tiene.

**Zona horaria:** `getETHour()` (`src/spx.js`) usa `America/New_York` real (vía
`toLocaleString`), no un offset fijo — se ajusta solo con el horario de verano (EDT/EST).
Antes tenía un bug de offset fijo UTC-5 que atrasaba 1 hora las ventanas en época de EDT.

**Calendario económico automatizado para el 1DTE (2026-07-09):** a pedido del usuario —
antes esto era una nota manual ("revisar antes de confirmar"), sin chequeo real. Ahora
`checkHighImpactUSEventsTomorrow()` (server.js) consulta el **próximo día de mercado** (salta
fin de semana — un IC 1DTE abierto un viernes expira el lunes, no el sábado) y detecta
eventos de **alto impacto en EE.UU.** ("3 estrellas", a pedido explícito del usuario — no se
filtran otros países ni impacto medio/bajo).

> ⚠️ **Desde el 2026-08-09 este chequeo YA NO BLOQUEA** — el 1DTE está en modo captura y
> entra igual. El resultado se sigue calculando y viaja al registro del trade
> (`condiciones.calendarioVerificado` / `.eventosManana`), pero es informativo. Todo lo que
> dice esta sección sobre "bloquear" describe el comportamiento **anterior**.
> Verificado el 2026-08-12: el endpoint de Investing.com hoy devuelve **HTTP 403** (con las
> cabeceras exactas del server), así que en la práctica `calendarioVerificado` viene en
> `false` siempre. Bajo el modo captura eso es irrelevante para si el trade sale o no.
- **Fuente**: no hay API oficial de Investing.com — se encontró inspeccionando las llamadas
  de red de su propio calendario web: `endpoints.investing.com/pd-instruments/v1/calendars/
  economic/events/occurrences?domain_id=1&start_date=...&end_date=...&country_ids=5`. Sin
  auth, responde JSON limpio. `country_ids=5` = Estados Unidos (confirmado con datos reales).
  Es un endpoint no documentado/no oficial — **puede cambiar sin aviso**, revisar si empieza
  a fallar.
- Respuesta trae dos arrays a unir por `event_id`: `events` (metadata: `importance`
  `low`/`medium`/`high`, `event_translated`/`short_name`) y `occurrences` (`occurrence_time`
  en UTC, valores actual/forecast/previous). Se filtra a `importance === 'high'`.
- **Gate conservador ante fallos** (comportamiento **hasta el 2026-08-09**, hoy inactivo por
  el modo captura): si la consulta fallaba, el 1DTE se **bloqueaba** — no se asumía "sin
  eventos" solo porque no se pudo verificar. `null` = no se pudo verificar, `[]` = verificado
  y sin eventos; esa distinción sigue viva en el código y en el registro del trade.
- Solo se consulta cuando `dte === '1DTE'` dentro de `checkIronCondor()` — no en cada
  chequeo de 0DTE, que no lo necesita.
- **Validado con fechas de prueba reales** (no solo con la lógica): "CB Consumer Confidence"
  salió correctamente marcado `high` para una fecha con evento real conocido, confirmando que
  el filtro de importancia funciona — no solo que la llamada no tira error.

### MODO CAPTURA del 1DTE (2026-08-09) — la única condición que bloquea es el GEX

> **Decisión del usuario:** *"entremos sin condiciones… pongamos solo como restricción de
> entrada estar en gamma positivo, solo eso"*, y *"nada debe bloquear el IC 1DTE"*
> (2026-08-10). El 1DTE se genera **sí o sí** cuando hay gamma positivo y estamos en su
> ventana.

Vive en `spxConfig.trading.ironCondor.soloGammaPositivo1DTE: true`. Lo que **bloquea** y lo
que **solo se registra**:

| | |
|---|---|
| **Bloquea** | GEX POSITIVO, y estar dentro de la ventana **15:45–15:52 ET** |
| Se evalúa pero **no** bloquea | distancia al Gamma Flip, VIX>24, calendario económico |
| **No aplica** al 1DTE | el PIN, y el corte `noAbrirDespuesET` (14:30) — los dos son solo del 0DTE, el 1DTE retorna antes de llegar a ellos |
| **No lo bloquea** | la exclusividad de posición: `checkIronCondor` se saltea ese bloque entero cuando `dte === '1DTE'` |

Lo que sí sigue filtrando, **después** del gate y en `server.js` (ojo, no distingue dte —
aplica a 0DTE y 1DTE por igual): `minShortDistPts` (25) y `minCreditoAnchoPct` (hoy 0).

La ventana es de **7 minutos** a propósito: `checkIronCondor` corre cada 5 min con fase
libre, así que 7 garantizan que caiga un tick adentro. ⚠️ **Consecuencia:** hay **1 o 2
intentos por día, no más**. Si el sandbox de Tradier responde HTTP 500 en ese rato (pasó el
2026-08-12: 22 órdenes rechazadas seguidas por *"An error occurred while communicating with
the backend"*), **se pierde la entrada del día** y no hay reintento.

Salida: `sinStop1DTE: true` — **no tiene stop**. Sale por TP 30% o por `cierre1DTE_ET`
(10:30 ET del día siguiente). El riesgo queda acotado solo por el ancho: 1 contrato × 5 =
**$500**.

Validado en vivo el 2026-08-12 contra la cadena real: resuelve correctamente el vencimiento
de **mañana** (el bug de `e.expiry` del 2026-07-08 sigue arreglado), y con delta 0.10 las
cortas quedan a ~59 pts del spot — muy por encima del piso de 25 que sí mata al 0DTE en días
comprimidos.

## Config de producción a la deriva — cuatro correcciones en vivo (2026-08-12)

Ninguna es un commit: son cambios sobre el **volumen de Railway**, así que
`scripts/control_cambios.py` no los registra. Quedan acá.

**1. El daemon de Gamma estaba muerto y nada lo iba a levantar.** Arrancó al login (6:20
local) y murió a las 7:30:20 con `LastResult 0xC000013A` (STATUS_CONTROL_C_EXIT) — el mismo
minuto en que arrancaron los procesos de TradingView, o sea que se le cerró la consola
encima. La Tarea Programada `GammaDaemon` tiene **un solo trigger, `TaskLogonTrigger`**: sin
repetición ni horario, nadie lo relanza si se cae a mitad del día. Relanzado a mano. **Sigue
pendiente** agregarle un trigger de repetición, que necesita una terminal como Administrador.

**2. `smaReversion.minScore` estaba en 0** (el default es 75) y `earlyExitPct` en 0.6 (el
usuario lo había subido a 0.9). Confirmado con el usuario que **no lo cambió él**: config
corrupta, no decisión. Ningún código escribe un 0 ahí — salió de un `POST /api/spx/config`
contra el volumen, y la causa raíz no se identificó. Con `minScore: 0` la Reversión ejecuta
**cualquier** señal: la del 2026-08-12 entró con score 0 y 3 de 6 checks fallando (incluido
el compás de medias *en contra* de la reversión) y el corto en delta 0.518, casi ATM.
Restaurado a 75. **`earlyExitPct` sigue en 0.6** — pendiente de decidir.

⚠️ **Al escribir config**: `POST /api/spx/config` hace **merge superficial** sobre `trading`.
Mandar `{trading:{smaReversion:{minScore:75}}}` **reemplaza el objeto entero** y borra pesos,
kill-switch y todo lo demás. Hay que leer la config, modificar el campo sobre el objeto
completo, y mandar ese objeto completo.

**3. `gammaFlipBufferPts` seguía en 20 en producción.** El commit `79c49e4` (2026-08-11) lo
bajó a 10 en el código, pero es el gotcha de siempre: **un push a git no actualiza el volumen**.
O sea que el cambio del día anterior nunca existió en producción. Empujado a 10, y el efecto
se ve en el log del mismo día: el IC pasó de morir en el primer gate (*"a menos de 20pts del
Gamma Flip"*) a atravesar dos más y llegar a la selección de strikes, quedando a **1.7 pts**
de disparar su primera señal.

**4. Orden zombi que el sandbox no deja cancelar.** Una orden de Reversión (`36891616`) quedó
`pending` con `exec_quantity: 0` durante horas. `cleanupStalePendingOrders` **sí la venía
intentando cada 10 min**, pero Tradier responde `HTTP 400 "order not available to be
canceled"` — y ese error se pierde en un `console.error` dentro del try/catch, sin ntfy ni
estado. Mientras tanto `hasLocalOpenSPXWPosition()` cuenta `submitted` como abierta, así que
la Reversión se auto-bloqueó **54 veces** en una mañana. Se marcó el registro `canceled` con
`closeReason: 'SANDBOX_ORDEN_NO_CANCELABLE'` y `pnl: 0` (verificado contra las posiciones
reales del broker: sus patas nunca existieron).

⚠️ **Bug abierto:** que el broker rechace una cancelación debería avisar, no reintentarse en
silencio para siempre. Es la misma familia que la "orden fantasma" del 2026-07-22.

## Alejamiento de SMA — reversión a la media (2026-07-08)

Tercer pipeline automático, **independiente y en paralelo** al direccional y al Iron Condor —
playbook de Luis Silva (Sigma Trade): el precio se aleja de la SMA8 ("el imán técnico") pero
no puede quedarse lejos, se opera el regreso. A diferencia del resto del sistema (todo EMA),
este setup usa **SMA simples** (`calcSMA`/`calcSMAArray`, `src/spx_indicators.js`) — indicador
explícitamente distinto, no reutiliza `calcEMA`.

**Flujo:**
1. `checkAlejamientoSMA()` (`server.js`, cada 60s) — gate horario propio
   (`evaluateReversionGate`, `src/spx.js`: 9:45am-2pm ET, todo o nada, **standalone y sin
   tocar `classifyWindow`** porque ese rango cruza varios buckets que ya usan el Iron
   Condor/direccional). Circuito diario: si hoy ya hubo 2 cierres por SL o agotamiento
   (`maxStopsPerDay`), no genera más señales el resto de la sesión.
2. Usa `indicators.m2.bars` — velas 2m crudas `{high,low,close}` que `buildSPXContext()`
   ya arma para `calcCaminoA` (variable local `bars2m`, ahora también expuesta en el
   contexto devuelto). Calcula SMA8/SMA20, RSI (`calcRSI`, ya existía como función local
   en `server.js` para el screener de acciones — reusada, no reescrita), y el patrón de
   confirmación (`evaluateReversionPattern`, `src/sma_reversion.js`).
3. **Score** (`calcReversionScore`, `src/spx_indicators.js`, umbral `minScore: 70` — el piso
   de "Trade Válido" del propio material de Luis, no el 80 del direccional):
   `alejamiento_sma8` 35%, `patron_confirmacion` 25%, `rsi` 15%, `fase_weinstein` 15%
   (Fase 15m a favor de la reversión — 2 para compras, 4 para ventas), `regimen_gex` 10%
   (GEX Positivo).
4. Patrón de confirmación — basta con que UNO de los tres confirme (`src/sma_reversion.js`):
   **Vela García** (SMA8 aplanándose y "enganchando" hacia un cruce con SMA20), **Vela
   Tiburón** (rango > 1.8x ATR reciente, con rechazo a favor de la reversión), **Vela 9
   Secuencial** (versión simplificada del conteo TD Sequential — 9 cierres consecutivos de
   agotamiento contra el cierre 4 barras atrás).
5. Ejecuta como credit spread — **mismo `strategy` literal que el direccional**
   (`'BULL_PUT_SPREAD'`/`'BEAR_CALL_SPREAD'`, no un valor nuevo) para heredar gratis
   `findStrikesByDelta`, `placeSpreadOrder`, la lista blanca de auto-ejecución, y
   `checkTradierExecutions` (reconciliación pasiva) sin tocarlos. El origen se distingue
   con un campo nuevo, `strategyFamily` (`'TENDENCIA'` / `'NEUTRAL'` / `'REVERSION'`),
   agregado a las **tres** estrategias en `spx_signals.json`/`tradier_executions.json`.

**Salida — por precio del SPX, no por % de crédito (decisión explícita del usuario, distinto
del resto del sistema):**
- `checkAlejamientoSMATPSL()` (cada 15-20s, más rápido que los 90s de las otras dos porque el
  hold es de 2-10 min) cierra por **TP** cuando el precio toca/cruza la SMA8, por **SL** cuando
  rompe la base/techo de la vela de entrada (`entryCandleLow`/`entryCandleHigh`, guardados al
  entrar), o por **stop de tiempo** (`maxCandlesTimeStop`, tope 5 velas de 2m) si no avanzó.
- **Simplificación conocida:** el objetivo de SMA8 (`ex.smaTarget`) se congela al momento de
  entrar, no se recalcula en vivo cada 15-20s (evita reconstruir todo `buildSPXContext` en un
  loop rápido) — con un hold de minutos la SMA8 no debería moverse mucho, pero si el curso con
  Luis Silva aclara que hace falta más precisión, esto es lo primero a revisar.
- Como esta estrategia cierra distinto a las otras dos, `checkDirectionalTPSL` la **excluye
  explícitamente** (`e.strategyFamily !== 'REVERSION'`) para que no compitan dos monitores por
  la misma posición.

**Exclusividad de posición — a propósito distinta del resto:** NO usa
`tradier.hasOpenPosition('SPXW')` (el chequeo compartido que sí usan Iron Condor y
direccional) — tiene su propio slot, chequeando directamente si ya hay una ejecución con
`strategyFamily === 'REVERSION'` abierta. Así puede dispararse aunque ya haya un Iron
Condor o direccional abierto. **Limitación aceptada:** en la dirección contraria sí hay
efecto — si esta estrategia tiene una posición abierta, el `hasOpenPosition('SPXW')` de las
otras dos SÍ la va a ver (Tradier no distingue posiciones por estrategia) y se van a pausar
solas mientras dure (2-10 min). Inevitable sin tracking de posición por estrategia a nivel
del broker; el impacto es chico dado lo corto del hold.

**Fuera de alcance a propósito:** el cierre de gap en apertura y la "regla de los segundos"
(entrar en los últimos 15-30s de formación de la vela) del playbook original de Luis Silva
**no son implementables** con la fuente de datos actual (polling de Yahoo Finance, no un feed
en vivo) — se opera sobre la vela de 2m ya cerrada, igual que el resto del sistema. Tampoco se
implementó un sistema de tiers "5 estrellas" (85-100/70-84/<70) — un solo umbral pass/fail,
igual que las otras dos estrategias.

**Nota de estabilidad:** el usuario va a tomar un curso con Luis Silva sobre este setup
específico (semana del 2026-07-08, miércoles a viernes) — es esperable que los pesos, umbrales,
o incluso la lógica de los patrones cambien poco después de este rework. Todo vive en
`spxConfig.trading.smaReversion` (config, no hardcodeado) para poder iterar rápido.

**Ajuste 2026-07-08 (mismo día, tras transcribir y revisar 2h de clase conceptual de Luis
Silva) — 5 cambios concretos:**
1. **Ventana horaria recortada** (`evaluateReversionGate`, `src/spx.js`): de 9:45am-2pm a
   9:45am-**12pm** ET. El tramo 12pm-3pm es "la siesta institucional" (sin compás claro) según
   el propio Luis — antes el gate lo incluía por completo.
2. **Bandas graduadas de alejamiento** (`calcReversionScore`, check `alejamiento_sma8`): el
   corte único (`MIN_EXT≈0.15%`) se reemplazó por 4 bandas con puntaje parcial — <0.10% ruido
   (0%), 0.10-0.20% interés (60%), 0.20-0.35% tensión alta (85%), >0.35% extremo (100%).
3. **Confluencia con Muro de Gamma** (check `regimen_gex`, ahora también lee `callWall`/
   `putWall`/`spxPrice` desde `ctx.gex`): el "setup dorado" de Luis es estiramiento extremo +
   GEX positivo + precio cerca del muro que frena el movimiento contrario (put wall para
   reversión alcista, call wall para bajista) — antes el check solo miraba el signo del GEX.
   Umbral de "cerca" configurable en `wallProximityPts` (default 15pts).
4. **GEX positivo ahora es gate duro**, no solo el 10% del score (`checkAlejamientoSMA`,
   server.js) — antes una señal podía llegar a 70/100 con GEX negativo compensando con el
   resto de los checks; Luis es explícito en que fuera de gamma positivo la reversión "pierde
   su hábitat" (los dealers amplifican en vez de estabilizar), no es un factor más a ponderar.
5. **Circuito diario reescrito**: antes contaba stops totales del día
   (`maxStopsPerDay`); ahora cuenta **pérdidas consecutivas** (una ganadora en el medio
   resetea el contador) y agrega un tope de **drawdown diario** (`maxDailyDrawdownPct`,
   default 3.5%, regla de Luis: 3-4% o 2 consecutivas, lo que llegue primero). Migración
   no-destructiva de `spx_config.json` igual que las anteriores.

**Ajuste 2026-07-08/09 — repesaje y minScore subido a 80:** a pedido explícito del usuario
("el alejamiento debe ser un 50% de la estrategia, es lo más importante"), los pesos de
`calcReversionScore` se repesaron: `alejamiento_sma8` 35→**50**, `patron_confirmacion` 25→**20**,
`rsi` 15→**10**, `fase_weinstein` 15→**10**, `regimen_gex` 10→10 (sin cambio). Suma sigue en 100.
`minScore` también subió de 70 a **80**, alineado al mínimo del direccional. Análisis
combinatorio (64 combinaciones de checks) confirmó que con 80% el patrón de confirmación
(García/Tiburón/Vela 9) se vuelve obligatorio en la práctica — sin él el máximo posible es 75,
nunca alcanza el mínimo — y que con alejamiento en banda "ruido" (<0.10%) nunca se dispara.
**Pendiente de decidir, no implementado todavía:** agregar confirmación de 5m (marco medio,
"estructura" en el lenguaje de Luis) al check `fase_weinstein`, que hoy solo valida 15m —
la "regla de oro" de Luis exige que 15m+5m+2m cuenten la misma historia, hoy solo se valida
15m+2m (2m indirectamente, vía la dirección ya determinada por precio vs SMA8).

**Ajuste 2026-07-09 — función de `alejamiento_sma8` pasó de banda creciente a escalón con
meseta óptima, y `minScore` bajó de 80 a 75:** validando contra un caso real (8 de julio,
rebote fuerte en V en SPX ~10:26am hora Colombia) se encontró que el estiramiento óptimo no es
"cuanto más, mejor" — un estiramiento demasiado grande puede ser un día de tendencia feroz, no
una reversión. Nueva función (`calcReversionScore`, `alejamiento_sma8`): <0.10% ruido (0%),
0.10-0.12% (40%), 0.12-0.15% (80%), **0.15-0.20% meseta óptima (100%)**, 0.20-0.25% (80%),
0.25-0.35% (40%), >0.35% extremo (0%) — simétrica hacia ambos lados de la meseta, a diferencia
de la banda anterior que solo crecía con el estiramiento.

**Caso de estudio real (8 de julio, ~10:26am hora Colombia / 11:26am ET):** rebote en V fuerte
en SPX que un usuario identificó visualmente como "la entrada buena" — se reconstruyó con datos
reales de Yahoo Finance (2m/5m/10m/15m) y se corrió `calcReversionScore` tal cual queda hoy.
Resultado: alejamiento -0.13% (banda 0.12-0.15%, 40 de 50 pts), patrón Vela 9 confirmado (20/20),
RSI 29.8 sobreventa (10/10), régimen GEX positivo sin muro cerca (5/10, supuesto — no se puede
reconstruir el GEX histórico real, depende de la cadena de opciones en vivo de ese momento),
**Fase Weinstein 15m en Fase 4 — no coincidía con la reversión alcista (0/10)**. Score final
75%, justo el nuevo mínimo — con el mínimo anterior de 80% NO hubiera disparado.

**Se investigó si el bloqueo por Fase Weinstein era arreglable por temporalidad — no lo es:**
se escaneó cuándo cada temporalidad (2m, 5m, 10m resampleado, 15m) mostraba por primera vez
Fase 2 ese mismo día: 2m a las 11:04, 5m a las 11:25, 10m a las 12:20, 15m a las 13:30 (todo
hora Colombia) — ninguna alcanza a confirmar a tiempo para la ventana de la entrada real
(~10:26). Incluso relajando la condición de Fase 2/4 (quitando la exigencia de que el EMA20
esté con pendiente a favor, dejando solo posición de precio) el resultado en 15m no cambió
(sigue sin confirmar hasta las 13:30) — el cuello de botella no es la fórmula de la fase, es que
cualquier promedio de 15 minutos reacciona demasiado lento para un rebote en V. Se decidió NO
tocar `calcWeinstein` ni bajar más el peso de `fase_weinstein` — es el costo esperado y aceptado
de la "regla de oro" de Luis (si los marcos se contradicen, no hay trade); en cambio se ajustó
`alejamiento_sma8` (arriba) y `minScore` para que casos como este, con el resto de los checks
fuertes, puedan compensar la falta de esa única confluencia.

**Nota de verificación 2026-07-08:** se revisó y confirmó que la dirección del check
`fase_weinstein` (exigir que la fase 15m *coincida* con la dirección de la reversión — Fase 2
para reversión alcista, Fase 4 para bajista — no que se *oponga*) es correcta según el material
de Luis Silva ("comprar el descanso... dentro del compás alcista", "sin tensión direccional [a
favor] el estiramiento pierde ventaja estadística") — no cambiar esto a un esquema de oposición
sin releer ese contexto primero.

**Pendiente, a propósito diferido:** el stop dinámico según tasa de acierto real que enseña
Luis (`stop_máximo = objetivo / (1/WR - 1)` — con 70% WR el múltiplo de equilibrio es ~2.3x el
objetivo, con 80% sube a 4x, con 90% a 9x) no se implementó — requiere un win rate *medido*
sobre trades reales en vivo, y todavía no hay historial de demo suficiente para calibrarlo sin
adivinar. El stop actual sigue siendo por precio (ruptura de la vela de entrada). Revisar esto
una vez haya suficientes trades de Alejamiento de SMA en demo para medir el win rate real.

**Ajuste 2026-07-09 — `alejamiento_sma8` pasó de función escalonada nueva (`calcReversionScore`,
`src/spx_indicators.js`): meseta de máximo puntaje (100% del peso) entre 0.15%-0.20%, no un
solo pico ni una banda creciente sin techo — 0.10-0.12%→40%, 0.12-0.15%→80%, 0.15-0.20%→100%,
0.20-0.25%→80%, 0.25-0.35%→40%, fuera de 0.10%-0.35%→0%. `minScore` de la reversión bajó de 80
a **75** (validado contra el caso real del 8 de julio, ver abajo).

**Debito unificado con credito en Take Profit (2026-07-09):** `trading.debit.tpPct` bajó de 50
a **30**, a pedido del usuario — mismo % que credito (`trading.tpPct`), sin importar si la
posición es débito o crédito. Nota: este cambio no afecta retroactivamente posiciones ya
abiertas — `debitTpPct` se congela en el registro de la ejecución al momento de crearla.

**Fix 2026-07-09 — reconciliación pasiva (`checkTradierExecutionsImpl`) nunca marcaba
`closeReason`:** cuando detecta que una posición "filled" ya no existe en Tradier (cerrada a
mano o por vencimiento), marcaba `status: 'closed'` y el P&L, pero dejaba `closeReason` en
`null` para siempre — un registro viejo (Iron Condor, 7 de julio) tenía `closeReason: 'MANUAL'`
pero ese valor no lo pone ningún código actual, quedó de una edición manual. Corregido:
ahora sí marca `closeReason: 'MANUAL'` (la etiqueta más honesta — el monitor pasivo no puede
distinguir cierre manual de vencimiento natural, solo sabe que se cerró fuera de sus propios
monitores activos). **Nuevo endpoint de mantenimiento:** `POST /api/tradier/executions/:id/patch`
— mezcla superficialmente los campos dados en un registro existente por `id`, para corregir
casos donde el `gain_loss` de Tradier no estaba asentado todavía en el momento exacto de la
reconciliación (P&L queda en `pnlSource: 'pendiente_verificar'` hasta corregirlo a mano con
este endpoint una vez la data esté disponible).

**Feature 2026-07-09 — invalidación técnica activa (POC + Fractal 15m) para el direccional:**
a pedido del usuario, con base en la metodología de Alejandro compartida ese día (stop
económico 1.5x + invalidación técnica por POC/Fractal, "el resultado depende más de la salida
que de la entrada"). Antes, `technicalStop`/`technicalStopSource` (Fractal 15m + Muro Gamma)
solo se guardaban informativamente en la señal — nadie cerraba la posición si el precio los
rompía. Ahora:
- **POC (Point of Control) nuevo** (`calcPOC`, `src/spx_indicators.js`): perfil de volumen de
  la sesión de HOY en velas de 15m, cubetas de $1 sobre el precio típico `(H+L+C)/3` de cada
  vela, se queda con la cubeta de mayor volumen acumulado. Yahoo sí devuelve volumen para
  `^GSPC` (agregado, no es volumen de futuros/opciones reales, pero es real y variable —
  confirmado con fetch en vivo antes de construirlo). Sin datos de volumen devuelve `null`, no
  un POC engañoso.
- `signal.fractalLevel` (Fractal 15m del lado que invalida — `.low` si la reversión es alcista,
  `.high` si es bajista) y `signal.pocLevel` (el POC de arriba) se calculan en el webhook y se
  **congelan** en el registro de `tradier_executions.json` al momento de entrar — igual que
  `entryCandleLow/High` en Alejamiento de SMA. No se recalculan en vivo cada ciclo.
- `checkDirectionalTPSLImpl` (server.js) ahora trae el precio actual del SPX cada ciclo (mismo
  fetch liviano que usa el monitor de reversión) y cierra con `closeReason: 'TECHNICAL_STOP'`
  si el precio rompe el Fractal Low **o** el POC en contra de la dirección — **antes** de
  evaluar el stop económico (%/multiplicador de crédito), no después. Cualquiera de los dos
  niveles solo (no hace falta que rompan ambos) es suficiente para salir, siguiendo la lectura
  literal del material ("si rompe el POC... debes salir, incluso si no tocaste el stop
  económico"; confirmado también para Fractal solo en la conversación con el usuario).
- Ejecuciones abiertas ANTES de este cambio no tienen `fractalLevel`/`pocLevel` (quedan en
  `null`) — simplemente no tienen gatillo técnico disponible, siguen protegidas solo por el
  stop económico existente, sin romper nada.

**Bug encontrado y arreglado el mismo día (2026-07-09) al construir el POC:** el bloque nuevo
usaba `highs15`/`lows15`, declaradas con `const` dentro del `{ }` propio del cálculo de Fractal
15m — fuera de alcance en el bloque del POC, que es un `{ }` hermano, no anidado. La excepción
resultante la absorbía el `catch` que envuelve toda la sección de indicadores de
`buildSPXContext()`, salteando en silencio TODO lo que viene después en ese mismo bloque:
`indicators.m2` (fase 2m), el rango de apertura (gate del Iron Condor), y el volumen de SPY —
no solo el POC. Modo de falla seguro (el sistema se negó a operar con datos incompletos, no
generó nada con datos corruptos), pero estuvo ~5-8 min degradado hasta el fix. Corregido leyendo
`q15.high`/`q15.low` directo en vez de reusar las locales del otro bloque.

**Monitor direccional bajado de 90s a 30s (2026-07-09):** a pedido del usuario, por ser
operaciones de scalping 0DTE — un caso real mostró la posición cruzando el 30% de TP bastante
antes de que el monitor llegara a cerrarla, y el usuario terminó cerrándola a mano primero.
30s reduce (no elimina) esa carrera. Mismo ritmo que ya usa el monitor de Alejamiento de SMA
(15s, todavía más rápido por ser holds de minutos).

**Investigado y descartado — bracket/OTOCO nativo en Tradier para el spread completo:** Tradier
sí soporta órdenes OTOCO (bracket: entrada → OCO de TP/SL), pero su restricción documentada
exige que la segunda y tercera pata del OCO comparten el mismo `option_symbol` — está pensado
para una sola opción, no para una vertical de 2 patas con símbolos distintos. Armar dos OTOCO
independientes (uno por pata) introduce riesgo real de piernas descubiertas si se disparan en
momentos distintos — peor que depender del monitor. Se descartó esa vía.

**Watchdog del monitor direccional (2026-07-09), como mitigación en su lugar:** dado que la
protección real sigue dependiendo de que el proceso esté vivo, `checkDirectionalMonitorHealth()`
(cada 60s) revisa si `checkDirectionalTPSLImpl` lleva más de 3 minutos sin correr (debería
correr cada 30s) **y** hay una posición direccional abierta en ese momento — si ambas cosas son
ciertas, manda una alerta ntfy urgente una sola vez por caída (se resetea sola cuando el monitor
vuelve a correr). No reemplaza la protección, solo evita descubrir tarde que el servidor se cayó
con una posición desprotegida.

**Bug real encontrado y arreglado (2026-07-09) — reconciliación pasiva mezclaba el P&L de
trades distintos que reusaron los mismos strikes el mismo día:** en scalping 0DTE es normal
que dos entradas distintas usen el mismo par de strikes (el precio vuelve a una zona). El
filtro viejo de `checkTradierExecutionsImpl` (`legSymbols.includes(p.symbol)`) suma TODAS las
entradas de `getClosedPnl` que matchean el símbolo, sin distinguir a cuál ejecución pertenece
cada una — si el símbolo se repitió por dos trades, el segundo en reconciliarse se llevaba
también el P&L del primero. Caso real: dos `BULL_CALL_SPREAD` con strikes 7530/7540 el mismo
día — el primero cerró vía `checkDirectionalTPSLImpl` (cotizaciones en vivo, `pnlSource:
'tp_sl_auto'`, correcto: $115) y el segundo cerró manual, reconciliado por este monitor pasivo,
que le sumó $340 en vez de los ~$100 reales (se comió también las 2 patas del primer trade).
Tradier no expone un ID que ate cada fila de `gain_loss` a una orden específica, así que el fix
es una heurística por conteo, no una corrección exacta: las entradas de un símbolo llegan
más-reciente-primero (confirmado empíricamente); se cuenta cuántas OTRAS ejecuciones ya
**cerradas** (cualquier `pnlSource`, no solo `gainloss` — las entradas de Tradier existen igual
aunque esa ejecución haya calculado su P&L por otro camino) comparten el mismo conjunto exacto
de `legSymbols`, y se saltan esas tantas entradas (las más nuevas, ya "ocupadas") antes de tomar
la que le corresponde a esta. Si no hay suficientes entradas distintas disponibles, cae a
`pnlSource: 'pendiente_verificar'` en vez de inventar un número. El registro real del 2026-07-09
ya corregido a mano vía `POST /api/tradier/executions/:id/patch` (de $340 a $100).

**Feature 2026-07-09 — Long Put Condor (débito) como alternativa al Iron Condor con IV Rank
bajo:** a pedido del usuario, basado en el playbook (vender prima con IV Rank bajo "es operar
sin ventaja" — primas comprimidas obligan a pegar las alas al precio; la alternativa de
débito tiene Vega positiva, se beneficia si la volatilidad se expande en vez de perder valor).
- **Decisión (`checkIronCondor`, server.js)**: `useDebit = ctx.ivRank < icCfg.ivRankThreshold`
  (default **25**, elegido por el usuario — coincide con el piso "25-30" que cita el playbook).
  IV Rank ≥ 25 sigue siendo Iron Condor de crédito de siempre.
- **Por qué Puts y no Calls** (decisión del usuario): el skew hace que los puts paguen mejor
  prima — para un débito eso significa pagar menos neto por las alas.
- **Construcción** (`findStrikesByDelta('DEBIT_PUT_CONDOR', ...)`, `src/spx.js`): 4 patas,
  todas puts, de mayor a menor strike: `outerHighStrike` (comprada, cerca del precio) >
  `innerHighStrike` (vendida, por delta) > `innerLowStrike` (vendida, `innerHigh - bodyWidth`)
  > `outerLowStrike` (comprada, `innerLow - spreadWidth`). Débito neto = alas compradas menos
  cuerpo vendido — **validado con datos reales** (SPX 1DTE, débito +$0.30, orden de strikes
  correcto) antes de conectarlo. Nota: 0DTE muy cerca del cierre tiene la curva de delta casi
  vertical y puede no encontrar ningún strike en el rango objetivo — es esperado, no es bug.
- **Órdenes nuevas en `tradier.js`**: `placeDebitCondorOrder`/`closeDebitCondorOrder` — compra
  las 2 alas externas, vende las 2 internas (y al revés para cerrar).
- **TP/SL** (`checkIronCondorTPSLImpl`, ahora bifurca por `ex.strategy === 'DEBIT_PUT_CONDOR'`):
  igual patrón que los débitos direccionales — % de la prima pagada (`debitCondor.tpPct/slPct`,
  default 50/50), no un multiplicador (el riesgo máximo ya es el 100% del débito).
- **Gate de crédito/ancho para el Iron Condor de crédito** (`minCreditoAnchoPct`, default
  **25**, elegido por el usuario): distinto del gate de crédito/**riesgo** de las direccionales
  — este es crédito/**ANCHO** directo, la "regla del tercio" del playbook pide ~33%, el usuario
  eligió 25% como su propio piso. Si el crédito real no alcanza ese %, la señal se descarta
  antes de armar la orden (no llega a Tradier).
- Ambas variantes comparten `strategyFamily: 'NEUTRAL'` y el mismo dedup/exclusividad de
  posición — no pueden dispararse las dos el mismo día para el mismo `dte`.

**Fix 2026-07-09 (mismo día) — el gate de 25% se calculaba contra el crédito *estimado*, no
contra el fill real:** un IC 1DTE real del mismo día lo probó: estimado 28.5% crédito/ancho
(pasaba el gate), pero el fill real llegó a solo 16% (no hubiera pasado si se midiera contra
eso). A pedido del usuario, la orden ya no se manda `type: market` — ahora usa **`type: credit`
con `price` = el crédito mínimo exacto** (`placeIronCondorOrder`, `src/tradier.js`, parámetro
`minCreditPrice`); si el mercado no da ese crédito, la orden simplemente **no llena**, en vez
de ejecutar a mercado y después tener que cerrarla por no cumplir el gate — evita pagar
comisión de apertura y cierre por una posición que nunca debió entrar. Mismo criterio para el
Long Put Condor de débito (`placeDebitCondorOrder`, parámetro `maxDebitPrice` = el débito
estimado al armar la señal, como techo). Las órdenes límite que no lleguen a llenarse ya se
manejan solas — `cleanupStalePendingOrdersImpl` (existente, sin cambios) cancela cualquier
orden pending de más de 10 min y marca el registro como `canceled`, sin necesitar lógica nueva.

**Feature 2026-07-09 — P&L no realizado en vivo en el historial de ejecuciones:** antes,
una posición abierta (no cerrada) mostraba "—" en la columna P&L hasta que cerraba. Nueva
función compartida `calcLivePnl(ex, quotesMap)` (server.js, reusa las mismas fórmulas que ya
usan `checkDirectionalTPSLImpl`/`checkIronCondorTPSLImpl`, de solo lectura) — `GET
/api/tradier/executions` ahora trae cotizaciones reales para las posiciones abiertas y agrega
`ex.livePnl` (separado de `ex.pnl`, que sigue en `null` hasta el cierre real, para no mezclar
realizado con no realizado). El frontend lo muestra con un `~` adelante (`~$115`) para dejar
claro que es no realizado, se actualiza cada vez que se recarga el dashboard.

**Ajuste 2026-07-09 — tamaño de posición por score, no por % de capital, "mientras
afinamos todo" (decisión temporal explícita del usuario):** el sizing por 2%/1% del
capital real (que dio el caso real de 2 contratos analizado ese mismo día) se reemplaza por
`sizeContractsByScore(score)` (server.js): **1 contrato en general, 2 si el score de la señal
fue ≥90%** (muy alineada). Aplica a las dos estrategias que sí tienen un score 0-100 real:
- **Direccional**: se sobreescribe `sel.contracts` justo después de `selectStrategy()`, usando
  `playbookResult.score` (ya calculado antes en el webhook).
- **Alejamiento de SMA**: usa `scoreResult.score` de `calcReversionScore()`.

**Iron Condor y Long Put Condor de débito quedan fijos en 1 contrato** — no tienen un score
0-100 real (son una serie de gates booleanos: GEX, Fase 1/3, MACD aplanado, VIX, calendario
económico, etc.), así que la regla de "2 si ≥90%" no tiene un número al que aplicarse todavía.
Si se quiere una regla equivalente para el IC/débito, haría falta construir antes algún tipo de
score agregado a partir de sus checks — no implementado, señalado explícitamente al usuario.
Esto es temporal y reversible — para volver al sizing por % de capital, revertir estos 4
puntos a la fórmula `Math.max(1, Math.floor(capital*pct/(width*100)))` que usaban antes.

**Alejamiento de SMA — v2 (2026-07-14), a pedido del usuario tras revisar un análisis del
material de Luis Sigma:**
- **Ventana horaria ampliada**: de 9:45am-12pm ET a **10am-2pm ET (9am-1pm hora Colombia)**
  (`evaluateReversionGate`, `src/spx.js`). Ojo: esto invade ~2h de "la siesta institucional"
  (12pm-3pm ET) que la ventana original excluía a propósito citando el mismo material de Luis
  — decisión explícita del usuario, no un ajuste técnico. Si el score empieza a fallar más en
  el tramo 12-2pm, este es el primer lugar a revisar.

**Ajuste 2026-07-21 — ventana ampliada otra vez, ahora desde la apertura:** de 10am-2pm ET a
**9:30am-1pm ET (8:30am-12pm Colombia)** — a pedido explícito del usuario, para ver si se
ejecutan más trades cubriendo la primera media hora de mercado (antes excluida). Recorta el
final de la ventana de 2pm a 1pm (menos exposición a "la siesta institucional" de la tarde,
compensando la apertura más temprana). Sin cambios en el resto del gate (`evaluateReversionGate`
sigue siendo todo-o-nada, sin lógica nueva).
- **RSI eliminado del score** (10%→0%, `weights.rsi`): Luis es explícito en no usar
  osciladores ("simple como las medias móviles"). El check se sigue calculando y mostrando
  (mismo patrón que `confirmacion_algoritmica` en el playbook direccional), solo no puntúa.
- **Nuevo check `compas_medias_5m` (15%)**: `calcCompasMedias5m` (`src/spx_indicators.js`,
  nuevo) — exige que SMA8/SMA20 en marco de **5 minutos** (timeframe nuevo, antes el sistema
  solo usaba 2m/15m/diario) NO estén "trenzadas" (≥2 cruces en las últimas 15 barras / 75 min)
  y que el compás esté a favor de la dirección de la reversión. Fetch propio y autocontenido
  dentro de `checkAlejamientoSMA()` (Yahoo `interval=5m`) — no se sumó a `buildSPXContext()`
  porque hoy es el único consumidor de 5m en todo el sistema.
- **Pesos v2 finales** (`SPX_CONFIG_DEFAULTS.trading.smaReversion.weights`, suma 100):
  `alejamiento_sma8` 50→**45**, `patron_confirmacion` 20 (sin cambio), `rsi` 10→**0**,
  `fase_weinstein` 10 (sin cambio), `regimen_gex` 10 (sin cambio), `compas_medias_5m`
  **15 (nuevo)**. `minScore` sin cambio (75).
- Migración no-destructiva en `loadSPXConfig()` (mismo patrón que las anteriores): si
  `saved.trading.smaReversion.weights.compas_medias_5m` no existe, reemplaza solo `weights`
  con los defaults nuevos — no toca el resto de `smaReversion` (ventana, `maxStopsPerDay`,
  etc.) ni el resto de `trading`. Se aplica sola en el primer ciclo tras el deploy (no hace
  falta el push manual vía `POST /api/spx/config` de otros gotchas documentados arriba, porque
  la migración corre en cada `loadSPXConfig()`, y `checkAlejamientoSMA` la llama cada 60s).
- **Confirmado, sin cambios de código**: un direccional o Iron Condor abiertos **no bloquean**
  que dispare una Reversión — el chequeo de exclusividad de `checkAlejamientoSMA` (server.js)
  solo mira otras ejecuciones `strategyFamily === 'REVERSION'`, nunca llama a
  `tradier.hasOpenPosition('SPXW')` (eso sí lo usan el direccional y el IC, y por eso la
  asimetría documentada arriba sigue siendo cierta: una Reversión abierta sí pausa a esos dos
  mientras dure, 2-10 min).
- **Validado con datos sintéticos** (no en vivo todavía): suma de pesos = 100, límites exactos
  de la ventana horaria (9:59/10:00/13:59/14:00 ET), y `calcCompasMedias5m` con una serie
  alcista limpia (sin cruces, alineado → `ok:true`) y una serie en contra de la dirección
  (`ok:false`). **Pendiente**: validar contra un caso real de mercado en vivo, igual que se
  hizo con los demás ajustes de este pipeline.

**Ajuste 2026-07-14 (mismo día) — rama muerta eliminada del check `regimen_gex`:** el usuario
preguntó por qué `regimen_gex` seguía valiendo 10% si GEX positivo/negativo ya es un interruptor
duro aparte. Respuesta: no era redundante en el diseño (gradúa proximidad al muro, no el signo),
pero sí tenía una rama de código que nunca podía ejecutarse — `calcReversionScore` solo tiene un
caller (`checkAlejamientoSMA`), que ya corta antes si `ctx.gex?.regime !== 'POSITIVO'`, así que
`!gexPositivo` dentro del check siempre era `false` en producción. Eliminada esa rama: ahora
`fracRegimen` es directamente `cercaDelMuro ? 1.0 : 0.5` (nunca 0), `ok` es siempre `true`, y el
label pasó de "Régimen Institucional (GEX + Muro de Gamma)" a **"Confluencia con Muro de
Gamma"** para reflejar que ya no evalúa el signo del GEX, solo la calidad de la confluencia.

**Fix real 2026-07-21 — el gate duro de GEX bloqueó los 4 días completos del 17-20 jul, cero
señales:** analizando por qué el usuario no veía ninguna oportunidad de Reversión en varios
días, `spx_strategy_log.json` mostró **240/240 chequeos bloqueados en `GEX_NOT_POSITIVE` cada
uno de esos 4 días** — nunca llegó ni una sola vez a calcular el score. Causa: el gate duro de
`checkAlejamientoSMA` (agregado 2026-07-14, ver arriba en la sección de ese día) exige régimen
POSITIVO de **nuestro propio cálculo** (`calcGEX`, cadena de opciones de TastyTrade) — pero ese
cálculo puede discrepar del régimen real que muestra Sigma Terminal (Polygon), discrepancia ya
documentada el 2026-07-16 (memoria `gamma_flip_discrepancy`: mismo momento, nuestro sistema daba
NEGATIVO y Sigma Terminal POSITIVO). El día que arrancó este bloqueo de 4 días es el mismo día
de esa discrepancia — probable causa. A pedido explícito del usuario, dos cambios juntos:
1. **Sigma Terminal ahora alimenta al servidor, no solo a TradingView**: `POST
   /api/spx/sigma-levels` (nuevo, `server.js`) recibe `{netGex, regime, callWall, putWall,
   gammaFlip, mvs, spxPrice}` — el MISMO loop de 2 minutos que ya empuja estos valores a
   CIARG_V1 (`run_gamma_refresh.ps1`, Paso 3 del skill premercado-spx, vía `claude-in-chrome`)
   ahora también los manda aquí. `getFreshSigmaLevels()` los usa solo si tienen menos de 5
   minutos (margen sobre el ciclo de 2 min); si no hay dato fresco, `checkAlejamientoSMA` cae
   a su propio cálculo (`ctx.gex`) sin romper nada — Sigma Terminal es la fuente preferida
   cuando está disponible, no la única. `GET /api/spx/sigma-levels` para inspeccionar el
   último valor guardado y su antigüedad.
   **Ajuste el mismo día, más tarde**: al intentar responder "qué marcaba Sigma Terminal a
   las 9:15am de hoy" para un análisis retroactivo, se descubrió que el archivo solo guardaba
   el ÚLTIMO valor (sobreescrito en cada POST) — ni siquiera hacia adelante se podría haber
   respondido esa pregunta para un incidente futuro. Cambiado a historial (array, más
   reciente primero, cap 10000 ≈ 2 semanas a razón de 1 POST/2min) — mismo patrón que
   `spx_strategy_log.json`. `GET /api/spx/sigma-levels?history=true` (opcional `&date=YYYY-MM-DD`)
   devuelve el historial completo; sin ese query param, el comportamiento por defecto
   (último valor + antigüedad) no cambió, sigue siendo compatible con lo que ya lo consumía.
2. **El gate duro se quitó — el régimen vuelve a ser un factor de score, no un bloqueo**: se
   eliminó el `if (ctx.gex?.regime !== 'POSITIVO') return;` de `checkAlejamientoSMA`, y el
   check `regimen_gex` de `calcReversionScore` (`src/spx_indicators.js`) recuperó la
   sensibilidad al signo que se había quitado el mismo 2026-07-14 (arriba): GEX NEGATIVO ahora
   hace que ese check falle (`ok:false`, resta el 10% completo de su peso) pero **ya no anula
   la entrada** — el resto del score (90% del peso) puede compensar si es lo bastante fuerte.
   Decisión explícita del usuario: "que le baje puntos pero que no anule la entrada".
Con ambos cambios juntos, un día con GEX negativo por nuestro cálculo pero positivo por Sigma
Terminal ya no pierde la oportunidad dos veces (ni por gate duro, ni por dato equivocado) —
y si de verdad ambas fuentes coinciden en negativo, la estrategia todavía puede dispararse con
score suficiente si el resto de la evidencia es muy fuerte, en vez de quedar matemáticamente
imposible como con el gate duro.

**Extendido el mismo día al direccional (`POST /api/spx/webhook`, server.js):** analizando por
qué un trade con lectura de precio "totalmente clara" (Weinstein, EMAs y MACD confirmando
alcista) no se ejecutó entre las 9:07-9:38am ET, el log mostró el score pegado en 70/80 las 4
veces, bloqueado por `regimen_institucional` (GEX NEGATIVO según nuestro cálculo) +
`patrones_estructurales` sin confirmar — el mismo tipo de discrepancia de fuente que ya se
había arreglado para Reversión, pero el webhook direccional todavía usaba `ctx.gex` (cálculo
interno) directo, sin el fix. Ahora el webhook calcula `effectiveGex` (Sigma Terminal si está
fresco, si no cae al cálculo propio) una sola vez al principio, y lo usa consistentemente en:
el check `regimen_institucional` de `calcPlaybookScore`, la decisión crédito/débito de
`selectStrategy` (`gammaForcesDebit`), los niveles de Call/Put Wall del stop técnico sugerido,
y los niveles que se guardan en la señal final (`buildSignalSummary`). También se actualizaron
los `snapshot` que se guardan en `spx_strategy_log.json` (`SCORE_FAIL`/`STRATEGY_INVALID`/
`NO_STRIKES`/`SIGNAL_BUILT`) para reflejar el GEX efectivo usado, no el interno crudo — así un
futuro análisis como este ve directamente cuál fuente decidió, sin tener que cruzar contra
`/api/spx/sigma-levels` a mano.

**Ajuste 2026-07-14 (mismo día) — sizing por riesgo real en dólares, método de Luis Sigma:**
el usuario validó el TP (toca SMA8, sin cambios) y el SL (ruptura de la vela de entrada, sin
cambios — coincide con el "nivel técnico de invalidez" del material de Luis; la nota de que
Tradier no soporta stops nativos en verticales de 2 patas confirma por qué existe
`checkAlejamientoSMATPSL()` en primer lugar), pero al revisar el método de 5 pasos de Luis
("la configuración del trade se hace del riesgo hacia el tamaño, nunca al revés") se encontró
que el sizing SÍ tenía un gap real: `sizeContractsByScore` (score-based, 1 o 2 contratos según
si la señal dio ≥90%) no es la "división sagrada" de Luis (riesgo permitido ÷ riesgo real por
contrato). Reemplazado **solo para esta estrategia** (el direccional sigue usando
`sizeContractsByScore` sin cambios) por `sizeContractsByRisk(capital, riskPct, shortDelta,
distancePts)` (server.js):
- **Riesgo permitido** = capital de la cuenta (`tradier.getBalances()`, ya se traía para el
  circuito de drawdown diario) × `riskPctPerTrade` (nuevo en config, default **1%** — decisión
  explícita del usuario, el piso del rango 1-2% que menciona Luis).
- **Pérdida estimada por contrato** = `shortDelta × distancia_en_puntos × 100` — a diferencia
  del ejemplo mental de Luis (que asume un 30% fijo de la prima porque un trader discrecional
  no tiene el delta a mano en el momento), acá se usa el delta real de la pata corta que ya
  devuelve `findStrikesByDelta`, más preciso. La distancia en puntos ya se conoce *antes* de
  entrar (la vela de entrada es la última vela de 2m ya cerrada, `entryBar.low`/`.high`, no
  algo futuro que haya que estimar).
- **Redondeo**: siempre hacia abajo ("división sagrada"). **Si ni 1 contrato cabe dentro del
  riesgo permitido, se fuerza 1 de piso** (decisión explícita del usuario — nunca deja de
  operar solo por esto, a diferencia de la lectura literal de Luis que implicaría saltar el
  trade).
- Migración no-destructiva de `spx_config.json` igual que las anteriores (`riskPctPerTrade` se
  agrega solo si no existe).
- **Validado con casos sintéticos**: spread angosto con stop lejos → cae al piso de 1; stop
  cerca → 1 contrato calculado real; cuenta grande (\$50k) con stop cerca → 5 contratos; sin
  datos de delta/distancia → piso de 1 (nunca rompe por falta de datos). **Pendiente**: validar
  contra un caso real de mercado en vivo.

## Rueda Automatizada (Tradier) — Fase 1: Screener + Señales (2026-07-10)

Cuarto pipeline automático, **independiente** de los tres de SPX — proyecto multi-semana para
automatizar el ciclo completo de La Rueda (CSP → asignación → Covered Call → reinicio)
ejecutando en **Tradier** (no TastyTrade, donde vive la Rueda real de JBLU/NU/GAP/SOFI). El
modelo completo (16 puntos: delta 0.15-0.30, DTE 30-45, cuenta margin, tope 2% por activo y 50%
del buying power total, roll del Put al mismo strike hasta un costo base objetivo del 20% de
descuento, selección de fecha por crédito/día, Covered Call condicional a la fase, etc.) se
consolidó en varias sesiones de diseño con el usuario antes de escribir código. Esta es solo la
**Fase 1**: el motor de sugerencias (screener), sin colocar ninguna orden real todavía — mismo
patrón que el Signal Center de SPX existió antes de conectarse a Tradier.

**Arquitectura:**
- `src/wheel_trading.js` (nuevo, funciones puras, sin I/O): `calcWeinstein`/`calcFractals`
  (extraídas del inline de `buildSPXContext` para reuso genérico), `calcEMA`/`calcMACD`
  (estilo array-based de `spx_indicators.js`), `calcWheelEntryScore` (mismo contrato
  `{score, passed, minScore, checks}` que `calcPlaybookScore`/`calcReversionScore`),
  `findBestCSPStrike` (selección de strike+fecha por crédito/día, con liquidez ya filtrada).
- `wheel_trading_config.json`/`wheel_trading_signals.json` en `DATA_DIR` — nombres deliberadamente
  distintos de `wheel_config.json` (que ya existe para La Rueda pasiva/manual en TastyTrade,
  ver sección arriba) para no colisionar.
- **Universo de candidatos**: unión de dos fuentes (2026-07-10) — `cfg.screener.finvizScreenerId`
  (default `'rueda'`, el screener de Finviz "🔄 La Rueda" ya existente en `SCREENERS`,
  `server.js` ~1412 — mismo checklist que el usuario ya usaba a mano: cap_midover, div>1%,
  P/E<28, beta<1.3, sobre SMA200; se resuelve vía self-fetch a `GET /api/screener/:id`, ya
  genérico) **más** `cfg.screener.tickers` (lista manual, arrancó con `['SOFI','NU','JBLU']` a
  pedido del usuario — necesario porque el watchlist general no incluye NU/JBLU, que solo viven
  en `wheel_config.json` de la Rueda pasiva). Ambas se unen y deduplican; si las dos quedan
  vacías, cae al `watchlist.json` general. Editable desde la UI (dos campos de texto en el
  panel de configuración) o `POST /api/wheel-trading/config`. Migración no-destructiva en
  `loadWheelTradingConfig()` (mismo patrón que `loadSPXConfig`) para ambas claves.
- **Gate técnico "3 Mundos"** (`calcWheelEntryScore`), a diferencia de SPX que exige confluencia
  2m+15m (scalping intradía), acá exige confluencia **diaria + semanal** (horizonte de semanas):
  Fase Weinstein (40%, ambos timeframes en Fase 1 o 2), GEX positivo del subyacente (15%),
  rebote en EMA10/20 diaria o fractal de soporte diario (25%), MACD diario con pendiente (20%).
  `minScore` default 70.
- **Screener de liquidez/volatilidad** (antes del gate técnico, en `checkWheelCandidates()`):
  IV Rank real 30-60, delta del Put 0.15-0.30, DTE 30-45, bid/ask <5%, open interest >500.
- `checkWheelCandidates()` corre **una vez al día** (horizonte de semanas, no minutos) vía
  `setInterval`, más `POST /api/wheel-trading/scan` para disparar manualmente sin esperar
  (usado para probar). Notifica por ntfy cuando aparece una señal nueva.
- Cadena de opciones: reutiliza el endpoint genérico `GET /api/option-chain/:symbol` (ya
  funciona para cualquier ticker, no solo SPX) vía self-fetch a `localhost` — mismo patrón que
  ya usa `buildSPXContext()` para la cadena de SPX.
- UI: nueva pestaña "🎯 Rueda Automatizada" en `public/index.html`, calcada del patrón de
  config/tabla de SPX Signal Center (`renderSPXConfig`/`toggleSPXConfig` → `renderWheelTradingConfig`/
  `toggleWheelTradingConfig`).

**Bug real encontrado durante la validación (2026-07-10) — el endpoint de IV Rank de TastyTrade
que ya usaba el sistema SPX estaba mal y nunca funcionó:** `buildSPXContext()` (y el patrón
copiado inicialmente para este screener) llamaba `tt._req('/market-data/volatility?symbols[]=' +
sym)` — ese endpoint **devuelve 404** (confirmado en vivo). El `try/catch` que lo envuelve caía
siempre al fallback hardcodeado (`ivRank = 30` para SPX) sin loguear el error de forma
distinguible, así que nadie lo notó: `GET /api/spx/context` lleva devolviendo exactamente
`ivRank: 30` todo este tiempo, nunca un valor real. Esto afecta lógica real de producción del
sistema SPX que depende de IV Rank:
- `useDebit = ctx.ivRank < icCfg.ivRankThreshold` (Iron Condor, default `ivRankThreshold: 25`) —
  con `ivRank` fijo en 30, `30 < 25` es SIEMPRE falso → el Long Put Condor de débito **nunca se
  ha disparado por esta vía** en la práctica.
- `isCredit = !gammaForcesDebit && (ivRank > 30 || vix > 20)` (direccionales) — con `ivRank`
  fijo en 30, `ivRank > 30` es SIEMPRE falso → la decisión crédito/débito ha estado gobernada
  **solo por VIX** todo este tiempo, nunca por el IV Rank real del SPX.
- **Endpoint correcto confirmado**: `GET /market-metrics?symbols=SYMBOL` (coma, no
  `symbols[]=`), campo `implied-volatility-index-rank` (decimal 0-1, multiplicar por 100). Ya
  corregido en el código nuevo de este screener (`checkWheelCandidates`).

  **RESUELTO el 2026-08-04** — a pedido explícito del usuario ("el iv rank es una variable
  fundamental"), tras encontrarlo otra vez en vivo: ese día el sistema armó un **débito**
  (Bull Call Spread) cuando el IV Rank real era **33.5%** y correspondía crédito. `buildSPXContext()`
  usa ahora el endpoint correcto. Ante fallo queda en **`null`, no en 30**: el respaldo viejo
  era exactamente el umbral de decisión (`ivRank > 30`), lo peor posible — no "neutral", sino
  justo el borde. Los dos consumidores ya tratan `null` como "sin dato" (`useDebit` exige
  `!= null`; `null > 30` es falso y la decisión cae al VIX, que es el comportamiento previo).
  El `catch` mudo también se cambió por uno que loguea — ese silencio es la razón por la que
  el bug pasó semanas sin que nadie lo notara.

**Validado 2026-07-10** contra datos reales de mercado (29 tickers del watchlist): el pipeline
completo corre sin errores end-to-end; en la corrida de validación ningún ticker pasó los 4
checks a la vez (ej. SOFI pasó el filtro de IV Rank pero falló el gate técnico por falta de
confluencia Fase Weinstein diaria/semanal) — resultado esperado de un gate selectivo, no un bug.

**Fuera de alcance de la Fase 1 (resuelto parcialmente en la Fase 2 de abajo):** colocación real
de órdenes en Tradier, el state machine de ciclo completo (fases CSP_ACTIVA→ASIGNADO→CC_ACTIVA→
CERRADO, análogo a `tradier_executions.json` pero con transiciones de fase en vez de un solo
trade), los monitores de roll/asignación/gestión de Covered Call, el switch de UI Tasty/Tradier,
y el estimador de requisito de margin por posición. Contexto completo del diseño de las 16
piezas del modelo en la memoria del proyecto (`wheel_automation_project.md`).

## Rueda Automatizada — Fase 2: aprobar señal → colocar el CSP en Tradier (2026-07-10)

El único checkpoint manual del ciclo completo (ver modelo de 16 puntos): aprobar una señal
`PENDING` coloca la orden real de venta del Put en Tradier y la deja trackeada como un ciclo
abierto. **No existe un precedente idéntico en SPX** — se revisó el único endpoint manual de
SPX (`POST /api/spx/signals/:id/action`, server.js) esperando encontrar el patrón "aprobar →
ejecutar de verdad", pero ese endpoint solo cambia `status`/`notes` de la señal, nunca coloca
una orden (todo el auto-trading de SPX es 100% automático, sin aprobación manual). Se construyó
combinando piezas sí existentes (colocación de órdenes, gate `IS_PRODUCTION`, confirmación de
fill, registro de ejecución).

**Arquitectura:**
- `tradier.placeSingleLegOrder({underlyingRoot, optionSymbol, side, quantity, limitPrice})`
  (nuevo, `src/tradier.js`) — contraparte de `closeSingleLeg` (que solo cierra); abre una pata
  suelta (`sell_to_open`/`buy_to_open`). `limitPrice` opcional manda `type:limit,price:X` en vez
  de `market` — mismo criterio de cautela que `minCreditPrice` del Iron Condor.
- `wheel_trading_executions.json` (DATA_DIR) — **distinto** de `tradier_executions.json` (SPX)
  porque el ciclo de la Rueda tiene fases que cambian en el tiempo sobre el MISMO registro
  (`phase: CSP_ACTIVA` por ahora; `ASIGNADO`/`CC_ACTIVA`/`CERRADO` en Fase 3+), a diferencia de
  un trade SPX que abre y cierra una vez. Registro: `{id, signalId, symbol, phase, entryPrice,
  costBasisTarget, leg:{optionSymbol,strike,expiry,side,contracts}, orderId, status, entryFillPrice,
  creditReceived, filledAt}`.
- `POST /api/wheel-trading/signals/:id/approve` — 404 si no existe la señal, 400 si no está
  `PENDING`. **Gate `IS_PRODUCTION`** (igual que los 3 pipelines de SPX): en local responde
  `{ok:false, reason:'local'}` y no coloca nada — mismo sandbox de Tradier que producción, mismo
  riesgo de doble-ejecución si local y Railway corrieran a la vez. Si es producción: cotiza el
  Put en vivo (`tradier.getQuotes`), coloca la orden como limit al bid actual, fija
  `entryPrice`/`costBasisTarget` (= `entryPrice × 0.80`, la regla del 20% de descuento ya
  decidida) con el spot actual de Yahoo, crea el registro, marca la señal `APPROVED`.
- `checkWheelExecutionFills()` (cada 30s en horario de mercado) — confirma el fill vía
  `tradier.getOrder`+`verificarFillPorPata` (reutilizada sin cambios de SPX, ya soporta órdenes
  de una sola pata en su rama `!legs.length`) → `status:'filled'`, `entryFillPrice`,
  `creditReceived`.
- `GET /api/wheel-trading/executions` + sección "Ciclos Activos" en la UI. Botón "✅ Aprobar e
  iniciar ciclo" por señal `PENDING`, con `confirm()` nativo antes de llamar al endpoint (acción
  real de dinero, aunque sea sandbox).
- **Contratos fijos en 1** — mismo patrón ya usado para Iron Condor/Long Put Condor de débito en
  SPX (sin estimador de requisito de margin todavía, un sizing real sería adivinar un número).

**Validado 2026-07-10 (solo el gate local — la colocación real en Tradier solo se puede probar
desplegando a Railway):** con una señal de prueba insertada a mano, `POST .../approve` respondió
`{ok:false, reason:'local'}` sin crear ningún registro ni tocar `tradier.*`; 404/400 confirmados
para señal inexistente / ya `APPROVED`. UI confirmada visualmente (botón "Aprobar", sección
"Ciclos Activos" con estado vacío).

**Fuera de alcance de la Fase 2 (Fase 3+):** roll del Put (mismo strike, por crédito/día, hasta
el `costBasisTarget`), detección de asignación, fase Covered Call (condicional a la fase
Weinstein), reinicio del ciclo, estimador real de requisito de margin, switch de UI
Tasty/Tradier.

## Rueda Automatizada — Fase 3: Fair Value + gestión activa del Put (2026-07-10)

Traduce a código el modelo de "etapa de posicionamiento" diseñado con el usuario en varias
sesiones (fair value real como ancla de asignación en vez del 20% fijo, caminar el strike hacia
abajo, triggers de roll, excepción defensiva, siempre por crédito neto).

- **Fair Value (DCF)**: `fetchFairValue(symbol, spotPrice)` (`server.js`) — mismo proxy FMP ya
  usado en `/api/watchlist/:symbol/fundamentals`
  (`https://jrcdslfwrasitrvjboho.supabase.co/functions/v1/proxy/fmp/discounted-cash-flow?symbol=X`
  → `{dcf, "Stock Price"}`, sin auth nueva). Filtro de sanidad: descarta si el DCF es negativo o
  se desvía más del **65%** del spot (confirmado con datos reales: SOFI válido $17.81 vs spot
  $18.62; NU rechazado, DCF $64 = 4.7x el spot; JBLU rechazado, DCF negativo).
- **Selección de strike anclada**: `wheelTrading.findAnchoredCSPStrike(expirations, spotPrice,
  fairValue, screenerCfg)` (`src/wheel_trading.js`) — el strike más alto entre spot y fair value
  que supere el piso de prima mínima (`minPremiumFor`, 2% mensual sobre el **nocional completo**
  strike×100, no sobre el margin real — decisión explícita del usuario). Si el fair value no es
  válido, cae a `findBestCSPStrike` (delta 0.15-0.30, Fase 1) sin romper el comportamiento
  anterior — confirmado con CALM real (DCF rechazado por 72% de desviación, cayó correctamente
  al método por delta).
- **Selección de fecha al rolar**: `wheelTrading.findBestRollDate(expirations, targetStrike)` —
  crédito/día **sin restringir a 30-45 DTE** (esa ventana es solo para la entrada; al rolar se
  compara contra TODOS los vencimientos disponibles, decisión explícita del usuario con su
  ejemplo de 1 semana vs 2 semanas vs 1 mes).
- **`checkWheelPutManagementImpl()`** (cada 5 min, `isMarketHours()`) — para cada
  `phase:'CSP_ACTIVA'`: evalúa 4 triggers (extrínseco ≤5% del crédito original — el usuario
  rechazó explícitamente el piso absoluto de $5 de Alejandro porque se opera con acciones de
  precios muy distintos; delta ≥0.35 hasta 0.50; DTE≤21; ganancia≥50-70%). Si dispara: (a) si
  costo base real ≤ fair value → `readyForAssignment=true`, deja de defender; (b) si Fractal de
  soporte roto y precio lejos de EMA20 (>4%) → roll defensivo al MISMO strike sin exigir el piso
  de prima; (c) si no, camina el strike hacia el fair value mientras siga superando el piso;
  (d) si ningún strike/fecha da crédito neto, no rola (ntfy de atención manual, nunca fuerza un
  débito — el Jade Lizard subsidiado queda diferido a una fase futura, decisión del usuario).
- **Bug real encontrado durante la implementación**: el fetch de la cadena de opciones para el
  roll estaba filtrado a `?expiry=${ex.leg.expiry}` — solo la expiración actual — por lo que
  `findBestRollDate` terminaba comparando el roll contra sí mismo (sin otras fechas
  disponibles). Corregido quitando el filtro (la entrada sí necesita 30-45 DTE, pero el roll
  necesita ver TODAS las expiraciones); confirmado con CALM real (4 vencimientos reales, el
  monitor eligió correctamente entre ellos tras el fix).
- **Ejecución del roll**: `tradier.closeSingleLeg` (pata vieja) → confirma fill →
  `tradier.placeSingleLegOrder` (pata nueva, nuevo método, contraparte de `closeSingleLeg` que
  solo cerraba) — gateado por `IS_PRODUCTION` igual que el resto del sistema; en local deja una
  nota `[DRY-RUN]` informativa en vez de no hacer nada silenciosamente (necesario para poder
  verificar la decisión sin ver la consola del proceso).
- Mutex propio `withWheelExecutionsLock` (mismo patrón que SPX) — ahora hay 3 escritores
  periódicos de `wheel_trading_executions.json` (fills, gestión, vencimiento pasivo
  `checkWheelExpiryImpl`, cada 30 min).
- **Universo de candidatos ampliado**: se conectó el screener de Finviz "🔄 La Rueda" ya
  existente (`SCREENERS.rueda`, `server.js`) vía `GET /api/screener/:id`, unido con la lista
  manual (`SOFI, NU, JBLU`) — validado con datos reales: 60+ tickers de Finviz produjeron una
  señal real (CALM, score 75%, cayó a delta porque su DCF se desvía 72% del spot).
- **Validado 2026-07-10**: filtro de sanidad del DCF, `findAnchoredCSPStrike` con fallback, y el
  monitor de gestión completo con una ejecución sintética (CALM strike 85, delta real 0.44 —
  disparó el trigger, evaluó la caminata sobre los 4 vencimientos reales, no encontró un strike
  más bajo que superara el piso, cayó al strike actual — todo en modo dry-run, sin tocar
  Tradier).
- **Fuera de alcance (Fase 4+)**: detección real de asignación más allá del check pasivo mínimo
  ya incluido (`checkWheelExpiryImpl`: revisa posiciones en Tradier el día de expiración, marca
  `ASIGNADO`/`CERRADO`), venta de la Covered Call, reinicio del ciclo, estimador de margin
  (contratos fijos en 1), switch de UI Tasty/Tradier.

## Rueda Automatizada — Fase 4: Covered Call, gestión y reinicio del ciclo (2026-07-10)

Cierra el ciclo completo: una vez asignadas las acciones de verdad, vende la Covered Call
(segundo acto de la Rueda, playbook Alejandro), la gestiona mientras está abierta, y reinicia
el ciclo automáticamente — sin ningún checkpoint manual nuevo (el único sigue siendo la
aprobación inicial de la Fase 2).

**Diferencia clave frente al Put**: ser asignado en una Call SIEMPRE es un resultado favorable
(regla del break-even — nunca se vende por debajo del costo base), a diferencia del Put, donde
la asignación es algo que se defiende hasta que conviene. Por eso el roll de la Call no tiene
lógica de "defender" — si se puede rolar hacia arriba/adelante por crédito neto, se hace (para
capturar más ganancia); si no, simplemente se deja expirar (asignación o vencimiento sin valor,
ambos aceptables) — mismo "nunca pagar por rolar" del resto del sistema, sin excepción.

- **`wheelTrading.findCoveredCallStrike(expirations, spotPrice, costBasis, weinsteinPhase,
  screenerCfg)`** — filtra SIEMPRE `strike > costBasis` (regla sagrada, sin excepción). Fase
  Weinstein **diaria** (decisión primaria, no exige confluencia semanal como el gate de entrada
  — reacciona más rápido). Si Fase 4 (bajista): vencimientos semanales (5-10 DTE), delta
  0.25-0.35 (prima agresiva, cerca del precio). Si no (1/2/3): vencimientos 30-45 DTE, delta
  ~0.15 (bien OTM, deja correr la revalorización).
- **`wheelTrading.findBestRollDate`** generalizado con un parámetro `optType` (antes
  hardcodeado a Put) — mismo crédito/día sin restricción de ventana, ahora reutilizable para
  Calls.
- **Bug real encontrado al construir el fallback "relajado" de `findCoveredCallStrike`**: el
  filtro de bid/ask (5%, mismo que usa la entrada del Put) rechaza casi cualquier call barata
  y OTM (un spread de $0.70/$1.00 = 35%, normal en un contrato de menos de $1, no un problema
  de liquidez real). El fallback original elegía "el strike más bajo disponible en CUALQUIER
  vencimiento" sin exigir la ventana de DTE — con datos reales de CALM (spot $88, costBasis
  $75) esto elegía un strike de **$80 a 7 DTE, delta 0.91** (¡profundamente ITM!) en vez de
  algo razonable. Corregido: el fallback se queda en la MISMA ventana de DTE (según la fase) y
  elige el strike más cercano al delta objetivo, solo relajando el filtro de bid/ask — con los
  mismos datos reales ahora elige correctamente **$100 a 42 DTE, delta 0.16** (bien OTM, como
  se esperaba).
- **`checkWheelExpiryImpl`** (Fase 3) extendido con dos ramas nuevas: (B) `CC_ACTIVA` vencida →
  `CERRADO` (acciones ya no están = ejercida, ciclo completo con ganancia) o `ASIGNADO` de
  nuevo (acciones siguen = expiró sin valor, vender otra Call — **esta transición ES el
  reinicio del ciclo**, no hace falta código aparte porque `checkWheelCandidates` ya vuelve a
  considerar cualquier ticker sin filtrar por historial); (C) `ASIGNADO` sin Call activa →
  calcula costo base real, trae Fase Weinstein, llama `findCoveredCallStrike`, vende la Call
  (`placeSingleLegOrder`, mismo patrón de Fase 2-3) y transiciona a `CC_ACTIVA`.
- **`checkWheelCallManagementImpl()`** (nuevo, cada 5 min) — mismos 4 triggers que el Put
  (extrínseco ≤5%, delta ≥0.35 hasta 0.50, DTE≤21, ganancia≥50-70%), pero la decisión es
  distinta: busca un strike MÁS ALTO que dé crédito neto ≥0 (nunca hacia abajo — violaría el
  break-even más fácilmente); si lo encuentra, rola (mismo patrón de dos pasos —
  `closeSingleLeg`+`placeSingleLegOrder` — que el Put); si no, no hace nada (sin nota, sin
  ntfy — no es un problema, es el resultado esperado cuando ningún roll es económicamente
  sensato).
- **Segundo bug real, en el manejo del acumulado de primas** (`checkWheelExecutionFillsImpl`,
  compartido por todas las fases): sobreescribía `ex.totalCreditAccumulated =
  ex.creditReceived` en CADA fill confirmado — no solo en la entrada inicial — borrando el
  acumulado que los rolls (Put y ahora Call) ya habían incrementado ellos mismos al decidir el
  roll. Esto ya afectaba silenciosamente a la Fase 3 (los rolls de Put nunca acumulaban de
  verdad más de un ciclo). Corregido: solo se inicializa si `totalCreditAccumulated` es `null`
  (la primera vez); los rolls y la venta inicial de la Call ahora suman su propia prima
  explícitamente (`ex.totalCreditAccumulated = (ex.totalCreditAccumulated||0) + premium`) antes
  de volver a `status:'submitted'`.
- **Validado 2026-07-10** con ejecuciones sintéticas en modo dry-run (sin tocar Tradier,
  `IS_PRODUCTION` falso en local): transición `ASIGNADO`→`CC_ACTIVA` con datos reales de CALM
  (encontró correctamente el strike $100 bien OTM); gestión de una Call profundamente ITM
  (trigger de delta disparó, 8 strikes candidatos evaluados, ninguno dio crédito neto — se
  dejó correctamente sin acción, comportamiento esperado).
- **Fuera de alcance (Fase 5+)**: Jade Lizard/débito subsidiado (ya diferido), estimador de
  margin (contratos fijos en 1), switch de UI Tasty/Tradier, afinar la regla de "rolls de 1
  semana" en su forma específica para la gestión semanal de la Call en Fase 4 bajista.

## Entrada forzada — demo del ciclo completo sobre la lista de Alejandro (2026-07-10)

A pedido explícito del usuario ("vamos a entrar en cada uno de ellos, a manera forzada... y
vamos a gestionarlos, como una especie de demo del proceso... algunos de estos activos puede
que no pasen los filtros que tenemos, pero son los que mi mentor usa, así que vamos a entrar"):
se agregó `POST /api/wheel-trading/force-entry` — igual al flujo de aprobación de la Fase 2,
pero **sin exigir que pase el gate técnico/IV Rank/fair value**. Reutiliza la misma cascada de
selección de strike del screener normal (fair value → delta → **nuevo tercer nivel**, sin
exigir bid/ask%/OI/ventana de delta ideal, solo dentro de la ventana 30-45 DTE y con prima
positiva — nunca se fuerza un strike a débito). Marca la ejecución con `forced: true` y una
nota explícita, para distinguirla de las que sí pasaron el screener normal. Sigue respetando
`IS_PRODUCTION` (nunca coloca una orden real desde local).

**Lista de activos** (`activos para la rueda segun alejandro.jpeg`, agregada a
`cfg.screener.tickers` junto a SOFI/NU/JBLU ya existentes): KO, MARA, IBIT, BE, RKLB, HOOD,
NBIS, PDD, RIO, ANET, BAC.

**Bug real encontrado al validar los 14 en dry-run**: IBIT (y potencialmente otros ETFs/tickers
con muchos vencimientos semanales) no encontraba ningún strike en la ventana 30-45 DTE — el
límite fijo de 6 expiraciones de `GET /api/option-chain/:symbol` (`expirations.slice(0,6)`)
nunca llegaba tan lejos para un ticker con vencimientos casi diarios. Se agregó un parámetro
`?limit=N` (tope 15, para no disparar demasiadas llamadas de `/market-data` en lotes de 50) —
`force-entry` lo usa con `limit=12`. Confirmado con datos reales: IBIT pasó de "sin strike
válido" a encontrar uno perfectamente razonable (strike 34, delta -0.29, 42 DTE, spread
$0.91/$0.94) tras el fix.

**Validado en dry-run local los 14 tickers** — 13 encontraron un strike razonable (la mayoría
cayendo al tercer nivel de respaldo, esperado para nombres especulativos/volátiles con spreads
%grandes en opciones baratas — mismo patrón de liquidez ya visto con SOFI en la Fase 1); ninguno
tuvo que forzarse a una prima negativa/nula.

## Bug real en los 3 monitores de TP/SL de SPX — P&L grabado con la cotización equivocada (2026-07-10)

**Caso real que lo destapó**: un Iron Condor 1DTE cerró por SL con **-$1590** grabado en el
sistema. Al reconstruir la operación con las órdenes reales de Tradier (fills de entrada, fills
de cierre, y `tradier.getClosedPnl`, las 3 fuentes coincidiendo), el resultado real fue
**-$10** — casi break-even. El usuario confirmó que Tradier mismo mostró brevemente un número
similar al grabado (~$1490) que luego se corrigió solo, señal de que fue un valor transitorio
(mercado recién abierto, poca liquidez) que nuestro sistema capturó y dejó grabado para
siempre.

**Causa raíz**: `checkIronCondorTPSLImpl` y `checkDirectionalTPSLImpl` calculan `pnlActual` con
las cotizaciones vivas de **antes** de cerrar (necesario para decidir si el TP/SL debe
disparar), pero luego usaban ese mismo número estimado como el P&L final grabado —
`ex.pnl = pnlActual*100*contracts` — en vez de confirmar el precio de cierre real.

**Segundo bug relacionado, en los 3 monitores**: al intentar arreglarlo copiando el patrón que
ya usa `checkAlejamientoSMATPSLImpl` ("dejar el P&L pendiente para la reconciliación pasiva"),
se descubrió que ese patrón **tampoco funcionaba**: `checkTradierExecutionsImpl` (la
reconciliación pasiva que trae el P&L real vía `getClosedPnl`) solo procesa registros con
`status==='filled'` — nunca `'closed'`. Los 3 monitores activos marcaban `status='closed'`
inmediatamente al cerrar, así que ninguno de los tres quedaba disponible para que la
reconciliación pasiva los completara — para Alejamiento de SMA esto significaba que el P&L de
sus cierres automáticos (`pnlSource: 'precio_spx_auto'`) se quedaba en `null` **para siempre**,
sin que nadie lo notara.

**Fix aplicado a los 3 monitores** (`checkIronCondorTPSLImpl`, `checkDirectionalTPSLImpl`,
`checkAlejamientoSMATPSLImpl`): al cerrar por TP/SL, ya NO se marca `status='closed'` ni se
graba ningún `pnl` en el momento — se coloca la orden de cierre real, se guarda `closeReason`, y
se deja el registro en `status='filled'` a propósito. `checkTradierExecutions` (corre cada 5
min en horario de mercado) lo detecta como "posición que ya no está" en su siguiente ciclo y
completa el P&L real desde `tradier.getClosedPnl` — mismo mecanismo ya usado y ya arreglado
(fix de doble-conteo del 2026-07-09) para cierres manuales, reutilizado en vez de inventar una
confirmación de fill propia con una convención de signos incierta de Tradier. Costo: hasta 5 min
de retraso en ver el P&L final en el dashboard (antes aparecía al instante, pero podía estar
gravemente mal).

**Registro corregido a mano**: el Iron Condor de -$1590 se corrigió a -$10 vía
`POST /api/tradier/executions/:id/patch` (mismo endpoint usado para el caso anterior de
doble-conteo, $340→$100).

## Cierre de spreads direccionales a mercado sin protección de precio — pérdida real por encima del ancho (2026-07-20)

**Caso real que lo destapó**: un `BEAR_PUT_SPREAD` (7460/7470, 2 contratos, $860 de débito
pagado — ancho de $10 × 2 contratos = $2,000 máximo teórico, pero el débito pagado acota la
pérdida máxima de un débito a lo pagado) cerró por `TECHNICAL_STOP` con **-$1,640** grabado —
por encima incluso del débito pagado, algo que en teoría no debería poder pasar en un spread de
débito. Se reconstruyó pata por pata con el `gain_loss` real de Tradier
(`/accounts/.../gainloss`, no vía la API de la app): la pata larga (7470P) se compró por $3,160
y se vendió por solo $1,620 al cerrar (-$1,540); la pata corta (7460P) se vendió por $2,220 y se
recompró por $2,320 (-$100). Total real: -$1,640 — **el número SÍ era correcto, no era un bug
de reconciliación** (a diferencia de los casos previos de esta sección).

**Causa raíz real**: `closeSpreadOrder` (`src/tradier.js`) manda la orden de cierre como
`class: multileg` combinada (no dos órdenes separadas — eso ya estaba bien), pero con
`type: 'market'`, **sin ningún piso/techo de precio neto**. El límite teórico de "la pérdida
máxima de un débito es lo pagado" solo aplica al **valor intrínseco en un precio neto limpio**
(mid-market) — no protege contra que una orden a mercado, en un movimiento rápido de 0DTE, cruce
el bid/ask de cada pata por separado (vender la larga cerca del bid, recomprar la corta cerca
del ask) y termine costando más que el ancho teórico del spread. El Iron Condor sí tiene esta
protección desde el 2026-07-09 (`minCreditPrice`/`maxDebitPrice`, `type: credit`/`debit`) pero
solo en la **apertura** — ni el Iron Condor ni las direccionales la tenían en el **cierre**.

**Fix aplicado (2026-07-20)**: `closeSpreadOrder` acepta un nuevo parámetro `worstNetPrice`
(convención: positivo = crédito mínimo aceptado al cerrar, negativo = -1 × débito máximo
aceptado) — si se pasa, la orden va como `type: 'credit'`/`'debit'` con ese precio como
piso/techo en vez de `market`; sin el parámetro se comporta igual que antes (compatible hacia
atrás). Los dos call sites que cierran spreads direccionales (`checkDirectionalTPSLImpl` y
`checkAlejamientoSMATPSLImpl`) ahora calculan el valor neto observado justo antes de cerrar
(`q[longSym] - q[shortSym]`, misma convención que ya usaban `costoDeCerrar`/`valorActual` para
decidir TP/SL) y le restan un colchón (`spxConfig.trading.closeSlippageBufferPts`, default
**1.0** punto = hasta $100/contrato peor que lo observado) antes de mandarlo como
`worstNetPrice`. `checkAlejamientoSMATPSLImpl` no traía cotizaciones de las patas hasta este fix
(solo el precio del SPX, para decidir por nivel) — ahora las pide justo antes de cerrar; si la
cotización falla, cierra a mercado sin protección en vez de demorar la salida (este monitor
cierra por invalidación de nivel, no conviene arriesgar quedarse abierto esperando una
cotización que no llega).

**Trade-off consciente, sin resolver del todo**: un colchón muy angosto puede hacer que la
orden de cierre de un stop no llegue a llenarse en un movimiento realmente rápido (el mismo
riesgo que ya se acepta en la apertura del Iron Condor) — 1.0 punto es un punto de partida, no
un valor validado en producción todavía. Revisar/ajustar si empiezan a verse cierres que no
llenan a tiempo.

## Orden fantasma del sandbox de Tradier — "Verificar manual" que nunca se resuelve (2026-07-22)

**Caso real**: un `BULL_CALL_SPREAD` (orden 35725048, 2 contratos, strikes 7525/7515) mostró
las dos patas con `status: "filled"` y precios de fill reales (avg_fill_price 3 y 7), pero la
orden **padre** se quedó permanentemente en `status: "open"` y la posición **nunca apareció**
en `/accounts/.../positions` — verificado 3 veces en más de 3 horas. Tampoco existe ninguna
orden de cierre en el historial de la cuenta. El usuario confirmó explícitamente que no cerró
nada manualmente ese día.

**Causa raíz**: inconsistencia del lado del **sandbox de Tradier** (no de nuestro código) — la
orden multi-pata quedó en un limbo donde reporta fills reales por pata pero nunca termina de
asentar la posición resultante ni de cerrar el ciclo de vida de la orden padre. Mismo tipo de
categoría que el gotcha ya documentado de órdenes `pending` que no auto-fillean en sandbox, solo
que esta vez el síntoma es distinto (fills fantasma en vez de fill nunca confirmado).

**Por qué el sistema no se dio cuenta solo**: `checkTradierExecutionsImpl` hizo exactamente lo
que debía con la información disponible — consultó `getPositions()`, no encontró la posición,
la marcó `closed`/`MANUAL` (la etiqueta más honesta que tiene para "desapareció fuera de mis
monitores activos"). El problema es el reintento automático de P&L (`reintentarPnlPendientes`,
2026-07-14): asume que Tradier **eventualmente** va a asentar el `gain_loss` real y reintenta
por 2 días — pero si la posición nunca fue real para Tradier, ese `gain_loss` **jamás** va a
aparecer, y el registro se queda en `pnlSource: 'pendiente_verificar'` (dashboard: "⚠️ Verificar
manual") indefinidamente en vez de por unos minutos.

**Corregido a mano** vía `POST /api/tradier/executions/:id/patch`: `pnl: 0` (sin evidencia de
impacto económico real, no se inventa un número), `pnlSource: 'sandbox_orden_fantasma'`,
`closeReason: 'SANDBOX_GLITCH_SIN_POSICION'` (se muestra tal cual en el dashboard, no está en
`CIERRE_LABELS` de `index.html` pero cae al fallback de texto crudo, no al genérico "❓ Sin
dato" — suficientemente descriptivo sin tocar el frontend).

**No implementado a propósito**: una detección automática de este patrón (ej. "si la orden
padre lleva horas en `open` con legs `filled` y sin posición, autopatchear a pnl 0") — es un
caso raro (primera vez visto) y la corrección manual vía el endpoint de patch ya existente fue
suficiente. Si se repite con frecuencia, ahí sí conviene automatizarlo.

## Piso de distancia mínima (1.5x ATR15m) para el stop técnico direccional (2026-07-23)

**Caso real que lo originó**: 5 trades de TENDENCIA el mismo día (23 jul, ~13:06-13:56 ET),
todos cerrados por `TECHNICAL_STOP` con el Fractal 15m como gatillo, resultado real:
-$640/-$640/-$640/-$40 (4 de 5 perdedores). Se validó con dos análisis independientes:
- **ADX(14) real** (velas de 15m, calculado con datos de Yahoo Finance): durante toda la
  ventana del cluster el ADX estuvo en 51-53 — tendencia muy fuerte según el estándar, no un
  mercado lateral. Descarta la hipótesis inicial ("el sistema no detectó que el mercado se
  volvió rango") — el ADX confirma que la tendencia bajista seguía siendo fuerte.
- **Distancia Fractal-vs-ATR**: la distancia real entrada→Fractal 15m en los 5 trades fue de
  **0.65x a 1.14x ATR(14) de 15m** (~15-16 puntos ese día) — dentro del ruido normal de una
  sola vela de 15m, no una señal de invalidación real de la tendencia.
- **Simulación con Black-Scholes** (precio real del SPX minuto a minuto tras cada entrada, IV
  ~19% aproximada): **las 5 trades habrían tocado el TP económico (30% del débito) antes que
  cualquier SL**, si el stop técnico no hubiera cerrado la posición primero. Diferencia real
  vs. hipotético solo-económico: -$1,960 vs. +$732, ~$2,700 en un solo cluster.

**Fix aplicado**: `buildSPXContext()` ahora calcula `indicators.atr15m` (ATR de 14 periodos
sobre las velas de 15m de la sesión de HOY, mismo array `bars15hoy` ya usado para el POC —
`calcATR`, `src/camino_a.js`, reusada sin cambios). En el webhook (`POST /api/spx/webhook`),
antes de congelar `signal.fractalLevel`/`signal.pocLevel` en la ejecución, se exige que cada
nivel esté a un mínimo de **1.5x ATR15m** de la entrada — si está más cerca, ese nivel
específico se pone en `null` (no se usa como gatillo de `TECHNICAL_STOP` esa vez), quedando
solo el stop económico como respaldo (que ya existía, sin cambios). Los dos niveles se evalúan
de forma independiente — puede quedar activo el POC pero no el Fractal, o viceversa.

**Fallo seguro si no hay ATR calculable todavía** (pocas velas de sesión, primeros minutos
tras la apertura): el nivel se deja activo tal cual, igual que antes de este cambio — la falla
segura es hacia NO relajar la protección cuando falta el dato, no hacia relajarla de más.

**No implementado a propósito**: ensanchar el Fractal/POC hacia 1.5x ATR en vez de anularlo
(por ejemplo, mover el nivel a `entrada ± 1.5xATR` en vez de descartarlo) — se prefirió la
opción más simple (nivel activo o inactivo, sin inventar un nivel nuevo que no viene de un
fractal/POC real) hasta validar cómo se comporta esto en producción.

## Camino B autónomo — de throttle por tiempo a gate por posición real (2026-07-27/28)

Desde el 2026-07-27, `checkDirectionalAutonomous()` (`server.js`, cada 30s en horario
9:45am-2:30pm ET) calcula Camino B (`calcCaminoB`, `src/camino_b.js`) por su cuenta con velas
de Tradier — ya no depende de que TradingView mande el webhook de alerta (aunque el webhook
sigue existiendo y simplemente dispara el mismo chequeo compartido).

**Bug real #1 (2026-07-28) — el throttle de 10 min se consumía en un intento rechazado por
score:** `calcCaminoB` traía un throttle propio (`gapMinutes`, puerto fiel del input de Pine)
que marcaba el timestamp de disparo apenas detectaba alineación, sin importar si el score
después rechazaba la señal. Caso real: Camino B disparó a las 11:29am, el score dio 75%
(insuficiente, `SCORE_FAIL`, ningún trade) — pero el timestamp ya había quedado marcado, así
que el reintento legítimo (que 10 min después sí llegó a 80% y se ejecutó) quedó esperando
esos 10 minutos de más sin ninguna posición abierta que lo justificara. Primer fix: se movió
la responsabilidad de marcar el throttle del interior de `calcCaminoB()` al caller
(`markCaminoBFired()`, llamado solo cuando `processDirectionalEntry` llegaba a `SIGNAL_BUILT`).

**Bug real #2 (mismo día, encontrado al revisar el fix anterior con el usuario) — "señal
construida" seguía sin ser lo mismo que "posición realmente abierta":** `SIGNAL_BUILT` (y por
lo tanto el throttle) se disparaba también cuando: (a) ya había una posición abierta y la señal
quedaba como simple sugerencia sin mandarse a Tradier, (b) el envío a Tradier tiraba una
excepción, o (c) la orden se mandaba pero nunca llegaba a llenarse (sandbox, ver "Orden
fantasma" arriba) — en los 3 casos no se abrió ninguna posición real, y el throttle igual
bloqueaba 10 minutos. El usuario lo resumió así: *"la única activación para el siguiente trade
sería cuando el trade abierto se cierre"*.

**Fix final: se eliminó el throttle de tiempo por completo.** `calcCaminoB` ya no recibe
`state`/`gapMinutes`/`nowMs` — solo calcula `coreAlignBull`/`coreAlignBear` y los devuelve
directo como `bull`/`bear`, sin ninguna lógica de repetición. En su lugar,
`checkDirectionalAutonomous()` corre un gate de posición real **antes** de evaluar Camino B
siquiera: la misma doble capa que ya usaba `processDirectionalEntry` justo antes de mandar la
orden (`tradier.hasOpenPosition('SPXW')` + `hasLocalOpenSPXWPosition()`, gana el más
conservador; esta última ya trataba `status: 'submitted'` como abierto, no solo `'filled'`,
así que ya cubre la ventana entre "orden enviada" y "fill confirmado"). Si hay una posición
SPXW abierta/en curso, no se evalúa nada ese ciclo — si no la hay, se evalúa fresco cada 30s,
sin ningún timer artificial de por medio. Una orden que se manda y nunca llena se autolibera
sola vía `cleanupStalePendingOrdersImpl` (cancela pending >10 min y marca el registro local
`canceled`, liberando el gate) — no hace falta lógica nueva para ese caso.

`markCaminoBFired`/`caminoBState` se eliminaron del todo (ya no tienen función). El chequeo de
posición que sigue existiendo dentro de `processDirectionalEntry`, justo antes de mandar la
orden, se dejó sin cambios — sigue siendo la última red de seguridad contra una condición de
carrera en los segundos entre el gate temprano y el envío real de la orden.

## gamma_daemon — refresco de Gamma sin agente (2026-07-30)

**Nombre para el usuario: "Daemon Muros y Gamma"** — así se refiere el usuario a
esto en conversación (ej. "revisa el Daemon Muros y Gamma"). El nombre técnico de
la carpeta/proceso sigue siendo `gamma_daemon` (no renombrado a propósito — la
Tarea Programada de Windows y `start.bat` referencian esa ruta literal).

Reemplaza al mecanismo viejo (un agente de Claude invocado desde cero cada 2 min vía
Tarea Programada + `run_gamma_refresh.ps1`, documentado como historial en el skill
`premercado-spx`, Paso 3) por un **proceso de Node de vida larga, 100% código
determinista, sin LLM en el loop caliente**. Vive en `gamma_daemon/` (subcarpeta del
repo, con su propio `package.json` — Railway solo instala el `package.json` raíz, así
que esto nunca se despliega a producción; es una herramienta local, corre en la
máquina Windows del usuario, igual que el mecanismo que reemplaza).

**Por qué el cambio**: invocar un agente de IA cada 2 minutos durante horas para una
tarea repetitiva y mayormente determinista (leer un valor, empujarlo) generaba
fallas silenciosas de horas (el agente no tenía memoria entre ciclos, no sabía que
ya venía fallando) y costo/latencia innecesarios. El daemon mantiene su propio
estado entre ciclos (contador de fallos, modo degradado) y solo usa el LLM (esta
conversación) para trabajo puntual de calibración/edición, nunca en el ciclo en sí.

**Arquitectura** (`gamma_daemon/index.js`, loop cada 2 min en horario 9:00-16:05 ET):
- `sigma.js` — Puppeteer con perfil Chromium **dedicado y persistente**
  (`sigma_profile/`, login manual una sola vez, gitignored) para Sigma Terminal
  (`web.sigma.trade`) — separado del Chrome normal del usuario. Selectores CSS por
  prefijo (`[class*="greeks_metricCard__"]` etc., no el hash completo) para
  sobrevivir a un rebuild de Sigma Terminal. Extrae Spot, Net GEX, Net DEX, **Net
  Vanna** (agregado 2026-07-30), Gamma Flip, Put Wall, Call Wall, MVS.
- `tv.js` — CDP crudo (`chrome-remote-interface`) directo contra TradingView
  Desktop, sin pasar por el servidor MCP `tradingview-mcp` (que sí sigue existiendo
  para uso interactivo de Claude, pero es un proceso separado). La lógica de
  `evaluate()` está calcada de ese mismo proyecto (`window.TradingViewApi`,
  `study.getInputValues()/setInputValues()`), pero la selección de ventana es
  propia: **prueba cada ventana candidata hasta encontrar una con SPX cargado de
  verdad**, en vez de conectar a la primera que matchee (esa era la causa raíz del
  bug histórico de deriva SPY/SPX). `pushGammaLevelsToAllWindows()` empuja a
  **todas** las ventanas SPX abiertas, no solo una — necesario porque el usuario
  puede tener 2 ventanas SPX simultáneas (su plan permite 2 "pantallas") y **no
  están sincronizadas entre sí**: confirmado en vivo que pueden quedar en
  versiones de script distintas del mismo indicador tras una edición manual.
- Watchdog: si el push a TradingView falla, relanza TradingView (`tv.launch()`,
  vía `Get-AppxPackage` para resolver la ruta del `.exe` — instalado por Microsoft
  Store, la ruta versionada cambia con cada actualización) y reintenta una vez.
  Tras 3 fallos seguidos manda un ntfy de alerta (mismo topic que el resto del
  sistema) y baja el ritmo a cada 5 min ("modo degradado") hasta recuperarse.
- `status.json`/`history.json` (gitignored) — estado del último ciclo y un
  historial corto (cap 20 lecturas) para calcular "hace ~6 min" (3 ciclos atrás,
  posicional, no por timestamp real) en la tabla de GEX/DEX/Vanna del indicador.
- Arranque persistente: Tarea Programada de Windows **`GammaDaemon`** (trigger "al
  iniciar sesión", `ExecutionTimeLimit` en `PT0S` — sin límite, el default de
  Windows es 72h y mataría el proceso a mitad de semana si no se corrige a mano
  tras crear la tarea) + `start.bat` (wrapper que relanza `node index.js` si
  crashea). La tarea vieja `BitacoraGammaRefresh` (agente por ciclo) quedó
  **deshabilitada, no borrada** — reversible si hiciera falta.

**Bug real en `start.bat` (2026-08-05):** el wrapper esperaba con `timeout /t 5
/nobreak`, que **sin consola interactiva falla al instante** ("Input redirection is
not supported") en vez de esperar — y sin consola es exactamente el caso cuando lo
lanza la Tarea Programada. El bucle de reinicio quedaba en caliente: ese día dejó
**128 reinicios en un solo segundo** (`daemon_crash_log.txt`). Cambiado por
`ping -n 16 127.0.0.1 >nul`, que no depende de stdin. No usar `timeout` acá.

⚠️ **El daemon se muere si se cierra la consola que lo lanzó.** El 2026-08-05 apareció
caído desde las 9:25am ET con `LastTaskResult 3221225786` (= `0xC000013A`,
STATUS_CONTROL_C_EXIT) y `/api/spx/sigma-levels` congelado ~50 min **en pleno horario
de mercado**, con los tres pipelines cayendo al cálculo interno de GEX sin que nadie
se enterara. El síntoma se detecta en un segundo: `GET /api/spx/sigma-levels` →
`fresh: false`. Para relanzarlo sin la Tarea Programada (que solo dispara "al iniciar
sesión"), desde PowerShell:
`Start-Process cmd.exe -ArgumentList "/c","<repo>\gamma_daemon\start.bat" -WorkingDirectory "<repo>\gamma_daemon" -WindowStyle Hidden`
— queda colgado de un `cmd.exe` propio, independiente de la sesión que lo lanzó.
**No hay alerta automática de esto**: el watchdog de ntfy que existe vigila el monitor
direccional (`checkDirectionalMonitorHealth`), no la frescura de Sigma.

**Límite real, sin resolver**: crear/modificar Tareas Programadas de Windows y usar
`Set-ScheduledTask` requiere permisos que ni la sesión de Claude Code ni el usuario
tienen vía la terminal embebida del chat — hace falta una terminal abierta como
Administrador directo en Windows para esos dos comandos puntuales (una sola vez,
no algo recurrente).

**Editar el código Pine de CIARG_V1 sigue siendo manual** — no se automatizó (y se
intentó bastante): abrir el editor de Pine, pegar el código, y click en el ícono
de sincronizar ("Update on chart") son 3 pasos que requieren que el usuario los
haga a mano en TradingView. Automatizarlos por CDP resultó frágil (coordenadas de
click dependen de `devicePixelRatio`, "Update on chart" no siempre aplica el
cambio a la instancia real aunque el clic se registre, "Add to chart" agrega una
instancia NUEVA en vez de actualizar — choca con el límite de 5 indicadores del
plan "Essential" del usuario). Además: **al aplicar un cambio de código, TradingView
resetea todos los inputs a sus valores por defecto** (los muros quedan en 0 hasta
el próximo push) — conviene forzar un ciclo manual (`gamma_daemon/push_gdv_now.js`,
o simplemente esperar al siguiente ciclo del daemon) justo después de aplicar una
edición al script.

**MVS = Absoluto, no Neto (ajuste 2026-07-31):** Sigma Terminal tiene un toggle
("MVS Neto" / "MVS Abs", sección del gráfico "Net GEX por strike") que **también
controla la tarjeta principal "MVS"** de arriba — confirmado en vivo alternando
ambos: Neto dio 7400, Absoluto dio 7450, mismo momento exacto. A pedido explícito
del usuario, `sigma.js` (`ensureMvsAbsolute()`) fuerza un clic en "MVS Abs" en
cada lectura si no está ya activo — no se confía en que el toggle quede así solo
(puede resetear en un reload de la página, o si el usuario lo cambia a mano
mirando el gráfico).

**Convención de versión del script**: el editor de Pine de TradingView puede abrir
por default una **versión histórica** (no la última guardada) sin avisar de forma
obvia más que un banner chico ("This is a historical version...") — confirmado en
vivo el 2026-07-30, causó horas de confusión porque el código leído no coincidía
con los inputs reales del estudio corriendo (`pineVersion` distinto). Antes de
editar, verificar `Version history…` (menú del título del script) y confirmar que
se está parado en la versión más reciente si hay dudas.

## Reversión — el stop se valida en 5m, no en 2m (2026-08-05)

A pedido explícito del usuario, que lo encuadró como *"un error de fondo que teníamos validado
la semana pasada"*: la regla del sistema es **"5 minutos DECIDE, 2 minutos AFINA"** y el propio
comentario del código dice que el 2m *"nunca decide el setup, solo afina"* — pero el stop salía
del extremo de la vela de **2m**, y decidir cuándo la tesis quedó invalidada **es** una decisión
de setup, la más importante después de la entrada. Por eso entró como corrección, fuera de la
cadencia viernes/sábado de [[cambios-solo-viernes-sabado]].

**El stop estaba exactamente en el nivel del ruido** (medido sobre 30 días de velas reales):

| | |
|---|---|
| Rango mediano de una vela de 2m (= distancia del stop) | **4,58 pts** |
| Excursión adversa mediana durante el hold de 10 min | **4,70 / 4,38 pts** |

Son el mismo número: el stop se tocaba por el movimiento normal del precio, no por invalidación.
Eso explica el **77% de cierres por `PRECIO_INVALIDACION` contra 22% por objetivo** — un perfil
de tendencia, invertido respecto de la tesis de reversión, que debería ganar seguido y poco (el
win rate real era 25%, con ganancia media $113 y pérdida media $39, o sea esperanza ≈ **−$1 por
trade**: los +$45 acumulados en 69 operaciones eran ruido, no ventaja).

**Réplica de los 69 trades reales** con las reglas de salida exactas (objetivo con
`earlyExitPct` 0.9, time stop de 5 velas, y resolviendo a favor del stop cuando ambos caen en
la misma vela — supuesto pesimista):

| | stop 2m | stop 5m |
|---|---|---|
| Objetivo | 14 (20%) | **25 (36%)** |
| Stop | 54 (78%) | **41 (59%)** |
| Time stop | 1 | 3 |

La réplica **reproduce la realidad** con el stop actual (20%/78% simulado vs 22%/77% real), que
es lo que da crédito al contraste.

⚠️ **Lo que NO está demostrado, y es lo que hay que vigilar**: que mejore la plata. Un stop
1,66x más ancho produce pérdidas más grandes; si la pérdida media creciera en la misma
proporción, la mejora del win rate se **cancela exacto** (0,36 × 113 − 0,64 × 65 ≈ −$1, igual
que antes). Se espera que crezca menos —el delta neto del spread amortigua, no escala lineal con
los puntos del índice— pero eso solo se mide con trades reales. **La variable a seguir es la
pérdida media, hoy en $39.**

Detalles de implementación:
- `closes5` (el "Juez": alejamiento/RSI/dirección/compás) **queda intacto** con su filtro
  original — este cambio no puede alterar ninguna decisión de **entrada**. El stop usa un array
  aparte, `bars5`, que además trae `high`/`low`.
- Sin velas de 5m utilizables cae al comportamiento anterior (2m) en vez de quedarse sin stop.
- **`stopTimeframe`** se graba en cada ejecución (`'5m'` / `'2m'`). Es lo que permite separar
  las muestras después: `algoVersion` saca su huella de la **config**, y esto es un cambio de
  **código**, así que la huella no se mueve sola.
- Los nombres `entryCandleLow`/`entryCandleHigh` se conservan (los usa
  `checkAlejamientoSMATPSL` y los registros ya abiertos), aunque desde acá el ancla ya no sea
  la vela de entrada de 2m.

## Cierre manual de un ciclo de La Rueda: sin fecha y con la prima entera como resultado (2026-08-05)

Reportado por el usuario: *"el activo ANET envié un cierre manual, se cerró, pero no veo el
resultado en la bitácora de tradier"*. El cierre en el broker estaba perfecto (orden
`36525398`, `buy_to_close ANET260904P00160000`, llenada a **2.81**). El problema era nuestro
registro.

La rama de La Rueda de `closeAnyPosition` (`server.js`) marcaba `phase`/`status`/`notes` pero
**no escribía `closedAt`, `closeReason` ni el P&L** — la rama de SPX, diez líneas más arriba,
sí guarda `closeOrderId`/`closeReason`. Dos consecuencias:

1. **Fecha.** Sin `closedAt`, `mapWheelExecution` cae en cascada hasta `openDate` y archiva el
   ciclo en su fecha de **apertura**: ANET cerrado el 05-ago aparecía bajo el **03-ago**. Por
   eso "no se veía" — estaba, dos días atrás, donde nadie lo busca.
2. **P&L.** Sin `pnl`, `mapWheelExecution` toma `totalCreditAccumulated` entero, o sea **la
   prima completa como si el put hubiera expirado sin valor**. ANET figuraba con **$495**
   cuando lo real es (4.95 − 2.81) × 100 = **$214**.

El cierre manual va a mercado y casi nunca está lleno en el instante en que el botón responde,
así que el costo real no se puede leer ahí: se guarda `closeOrderId` y
`checkWheelExecutionFills` (cada 30s) resuelve el P&L cuando la orden llena
(`pnlSource: 'cierre_manual_orden_real'`). Esa función salía temprano si no había nada en
`submitted` — ahora también corre si hay cierres sin P&L por resolver.

⚠️ **Debilidad de fondo, no resuelta**: `mapWheelExecution` **siempre** cae a la prima entera
cuando falta `pnl`, y eso es optimista por construcción — el error va siempre a favor, que es
la dirección peligrosa. De los 15 ciclos cerrados, **8 no tienen `pnl` explícito**. Los otros 7
son `HUERFANO_SIN_POSICION` / `ROLL_REAPERTURA_NO_LLENO` de montos chicos ($68, $49, $60, −$12,
$17, $43) donde "me quedé la prima" **puede** ser correcto (el put expiró sin valor) pero no
está verificado contra el broker. Al tocar esto, no asumir que esos 7 están bien: están
*sin confirmar*.

**Corregido a mano** el mismo día, además del de arriba: `wtex-adopt-1785784440067-ANET`
reportaba **$510** cuando su propia nota decía que había cerrado la pata vieja pagando $3.10 →
real **$200**.

## El filtro de dirección de 15m va horas atrasado — DIAGNOSTICADO, sin cambiar (2026-08-05)

Reportado por el usuario con captura de TradingView: *"hoy todo el día ha sido bajista en 15
minutos"*. Tenía razón, y el sistema decía lo contrario.

En `entryMode: 'pullback'` (el modo activo en producción) **la dirección la fija una sola
línea** de `calcPullbackEntry` (`src/camino_b.js`):

```js
const fase15 = calcFase15mSimple(closes15m);
const dir = fase15.bull ? 1 : -1;     // el marco de 15m decide, y solo él
```

El marco de 2m no aporta dirección — solo el *timing* (cruce o roce de la EMA10), siempre a
favor de lo que diga el 15m. Mientras el 15m esté en Fase 2, **el direccional solo puede
proponer trades alcistas**.

**Reconstrucción con datos reales de 15m de ese día** (Yahoo `^GSPC`, barra por barra,
corriendo `calcFase15mSimple` sobre la serie hasta cada punto):

| hora ET | cierre | filtro 15m |
|---|---|---|
| 09:30 | 7789.76 | **BULL (Fase 2)** |
| 10:00 | 7786.19 | **BULL** |
| 10:30 | 7764.93 | **BULL** |
| 11:00 | 7754.67 | **BULL** |
| 11:15 | 7741.37 | ninguna |
| 12:00 | 7727.79 | ninguna |
| 13:21 | 7737.57 | **BEAR (Fase 4)** |

La sesión abrió en 7789 y cayó sin pausa. El filtro sostuvo "tendencia alcista" durante la
primera hora y media, y marcó bajista recién a las 13:21 — **después de 52 puntos de caída**.

**Causa**: la condición es `precio > EMA20 && EMA10 > EMA20 && EMA20 subiendo`. La EMA20 de 15m
arrastra **5 horas de memoria** (20 barras × 15 min) e incluye el rally de los días previos.
Mientras esa EMA siguiera subiendo por inercia, las tres condiciones se cumplían aunque el
precio cayera 50 puntos.

**La coincidencia temporal cierra el caso**: las 27 señales de ese día se generaron entre las
9:55 y las 11:10 ET — exactamente la ventana en que el filtro decía BULL. En cuanto pasó a
"ninguna" a las 11:15, dejaron de aparecer.

⚠️ **Lo incómodo, y la razón de dejar esto anotado**: el sistema generó 27 entradas **alcistas
contra un mercado que caía**, justo en el techo. Con el gate de Crédito/Riesgo ya corregido (ver
sección siguiente), **8 se habrían ejecutado, las 8 en contra**. O sea que ese día el bug de
unidades fue lo único que evitó una tanda de trades malos — el gate roto estaba **tapando** este
problema, y arreglarlo lo dejó expuesto.

Nota adicional: el **MACD de 15m sí estaba bajista** (hist −3.44) al mismo tiempo que el filtro
decía alcista. El sistema tenía la contradicción a la vista y aun así llegó a score ≥80, porque
`fase_weinstein` pesa 45 y `macd_cruce_pendiente` solo 15.

**Decisión del usuario: solo diagnosticar, no cambiar el criterio todavía** (coherente con
`congelar-cambios-para-medir`). Las tres opciones que quedaron sobre la mesa, para cuando se
retome: (a) que el MACD 15m pueda **vetar** cuando contradice a la fase — el cambio más chico,
usa datos ya calculados y ese día habría bloqueado las 27; (b) exigir que la **sesión** acompañe
(precio contra la apertura del día o VWAP), que ataca la causa directa —la memoria de 5h
arrastrada del día anterior—; (c) acortar el período de la EMA20, lo más simple pero mete ruido
y hay que recalibrar. **No implementar ninguna sin que el usuario lo pida.**

## El gate de Crédito/Riesgo rechazaba el 100% de los direccionales de crédito (2026-08-05)

Reportado por el usuario (*"hoy no hubo trades direccionales a pesar de tener un esquema
bajista… vi 2 posibles entradas y no se dieron"*). No faltaron señales: ese día se generaron
**27 señales direccionales válidas** y **las 27 murieron en el mismo gate, con el mismo número
imposible — "Crédito/Riesgo 0%"**.

**Bug de unidades.** `buildSignalSummary` (`src/spx.js`) devuelve `credit` en **dólares
totales** (`premium * 100 * contratos`), pero el gate lo trataba como **puntos por acción**:

```
riesgoPorContrato = (spreadWidth - credito) * 100 = (15 - 200) * 100 = -18.500   ← negativo
creditoRiesgoPct  = riesgoPorContrato > 0 ? ... : 0                              → 0, siempre
```

Con el ratio clavado en 0 y el mínimo en 20%, **ningún spread de crédito direccional podía
pasar nunca**. Los débitos no lo notaron porque están exentos del gate (`!signal.isCredit`,
exención agregada el 2026-07-08).

**Evidencia de que no era teórico**: de **64 ejecuciones direccionales históricas, las 64 son
de DÉBITO** (38 Bull Call + 26 Bear Put). **Cero de crédito, nunca.** El sesgo del sistema
hacia el débito que se veía en los datos no era una lectura de mercado — era este bug.

Con la fórmula corregida, 8 de las 27 señales de ese día superaban el 20% y habrían entrado
(p.ej. crédito $290 contra riesgo $1.210 = 24%); las otras 19 se siguen rechazando, pero por
un motivo real (14-19%) y no por un 0% inventado.

**El fix usa `signal.maxRisk`**, que la misma `buildSignalSummary` ya calcula bien en dólares y
contemplando los contratos, en vez de re-derivar el riesgo en el call site — que es
exactamente cómo las dos fórmulas se separaron.

**Mismo error de unidades en los 3 valores que se muestran en la UI**, corregidos en el mismo
pase: `tpTarget`/`slTarget` multiplicaban por 100 una prima que ya venía en dólares (mostraban
**$8.700** de objetivo para un spread cuyo máximo son $290), y `breakeven` le restaba
**dólares** a un strike (7750 − 200 = **7550**, en vez de 7747.10).

⚠️ **Al tocar cualquier cosa en el bloque `signal.trading` del webhook, tener presente que
`credit`/`debit`/`maxRisk`/`maxProfit` vienen en DÓLARES TOTALES (ya con los contratos
adentro) y `spreadWidth`/`strikes` en PUNTOS.** Es la misma familia de error que la auditoría
de la Rueda Tradier del 2026-08-03 ("precio por acción vs dólares totales") — el sistema la ha
cometido ya tres veces en tres archivos distintos.

## Rueda Automatizada — el loop de re-adopción: 21 órdenes reales por UNA posición (2026-08-05)

Reportado por el usuario (*"en la bitácora aparece una cantidad grande de trades repetidos
cerrados hoy"*). Eran **21 ciclos "The Wheel" de SOFI cerrados el mismo día**, 18 con P&L
idéntico de $127 y 3 de $142 — **$2.712 de ganancia fantasma salidos de una sola posición de
$127**. Y no era un problema de display: el sistema mandó **21 órdenes reales a Tradier**, una
cada 5 minutos entre las 11:02 y las 12:44 ET, y seguía corriendo cuando se detectó.

La cuenta tenía —y sigue teniendo— **una sola** put de SOFI: `SOFI260821P00018000`, −1
contrato, abierta el 10-jul. El bucle:

```
adoptar → rolar → la reapertura se rechaza → cerrar en falso → re-adoptar → …
```

**Cómo arrancó:** el registro original `wtex-1783697266006` roló a las 14:57Z hacia
`SOFI260828P00018000`. La orden nunca llenó, pero `ex.leg` **ya había sido sobreescrito** con
la pata nueva. A partir de ahí el registro apuntaba a un contrato que no existe, y la posición
real quedó sin ningún registro que la reclamara — o sea, huérfana. Cinco minutos después
empezó la adopción, y de ahí no paró.

**Tres defectos independientes lo sostenían.** Hacen falta los tres para que gire, y los tres
se corrigieron:

1. **`checkWheelExecutionFillsImpl` declaraba la posición "flat" mirando solo la pata nueva.**
   Un roll son dos órdenes; si la reapertura se rechaza, preguntar por `ex.leg.optionSymbol`
   da "no está en la cuenta" y se concluye que el ciclo quedó flat — **sin preguntar nunca si
   la pata vieja sigue abierta**. Acá el cierre tampoco había llenado: `SOFI260821P00018000`
   estuvo en la cuenta sin interrupción mientras el sistema cerraba su registro 21 veces
   diciendo que estaba flat. Ahora se reconstruye la pata vieja desde el último evento `ROLL`
   (`fromStrike`/`fromExpiry` vía `buildOccSymbol`, probando `P` y `C` porque el evento no
   guarda el tipo) y, si sigue en la cuenta, **el registro vuelve a esa pata y queda vivo**.
2. **`detectarPutsHuerfanas` no tenía memoria.** Filtraba solo contra registros `CSP_ACTIVA`,
   así que una posición adoptada cuyo registro después se cierra vuelve a contar como huérfana
   al ciclo siguiente. `leg` **no sirve** para recordarlo porque el roll lo sobreescribe — por
   eso se agregó `adoptedSymbol`, inmutable, escrito al adoptar. Ningún symbol ya adoptado se
   vuelve a adoptar, sin importar en qué fase quedó su registro.
3. **Nada frenaba el reintento del roll.** El roll atómico (`placeRollOrder`) protege la
   *posición* cuando se rechaza — no protege a la *cuenta* de que se lo pidan 21 veces. Ahora:
   30 min de enfriamiento entre intentos, y se abandona tras **3 fallos consecutivos** con un
   ntfy una sola vez (un roll que falló 3 veces no se arregla reintentando). Un fill real
   reinicia el contador.

**Bug aparte, encontrado en el mismo pase — la adopción se llevaba patas que no son suyas.**
`detectarPutsHuerfanas` aceptaba **cualquier** put corta de la cuenta: ese día adoptó
`SPXW260805P07730000` —una pata 0DTE del pipeline direccional— la registró como ciclo de La
Rueda y la cerró al instante, inventando **$700** (crédito 7 × 100). Lo contable es lo de
menos: el riesgo real es que `checkWheelPutManagementImpl` intente **rolar una posición que
`checkDirectionalTPSL` está gestionando en paralelo**, dos monitores peleando por la misma
pata. Se agregaron dos cortes independientes a propósito: por **root** (SPX/SPXW nunca son de
La Rueda, que opera acciones — no depende de leer ningún archivo) y por **registro** (cualquier
symbol que figure en `tradier_executions.json`).

**Bug de contabilidad, mismo incidente:** `totalCreditAccumulated` se incrementa al **mandar**
la orden de roll, no al confirmarla — si no llena, ese crédito queda sumado para siempre e
infla el costo base y el P&L del ciclo. SOFI acumulaba 1.43 con 1.27 realmente cobrado. Al
revertir un roll fallido ahora se descuenta su `netCredit` y el evento queda marcado
`fallido: true` (no se borra: el intento existió y sirve para auditar).

**Datos corregidos a mano** vía `POST /api/wheel-trading/executions/:id/patch`: los 21
registros de SOFI y el de SPXW pasaron a `phase: 'ANULADO'` (`mapWheelExecution` solo mapea
`CERRADO`, así que salen de la bitácora sin borrarse), y el registro raíz volvió a
`SOFI260821P00018000` con el crédito en 1.27. La bitácora pasó de **24 operaciones cerradas
hoy a 5**.

⚠️ **Si vuelve a aparecer un `HUERFANO_SIN_POSICION` o `ROLL_REAPERTURA_NO_LLENO` repetido
para el mismo símbolo, mirar primero si `ex.leg` apunta a un contrato que no está en la
cuenta** — ese es el síntoma raíz, todo lo demás es consecuencia.

## Validación de los 3 automatismos de Tradier (2026-08-05)

A pedido del usuario (*"validame que los automatismos sobre tradier, reversión a la
media, direccional y neutral estén funcionando bien"*). El pipeline funciona de punta
a punta — durante la misma sesión la Reversión abrió y cerró un trade real
(`tex-1785941840221`, Bull Put Spread, `PRECIO_OBJETIVO`, −$20 ya reconciliado, sin
intervención) — y la contabilidad está limpia: 131 ejecuciones, **0 abiertas, 0 en
`pendiente_verificar`**. Salieron tres problemas.

**1. Los tres corrían sábados y domingos.** Ninguna de las tres funciones de entrada
(`checkDirectionalAutonomous`, `checkIronCondor`, `checkAlejamientoSMA`) miraba el
**día**, solo la hora ET. El fin de semana del 1-2 ago quedaron 1.134 evaluaciones de
TENDENCIA, 414 de REVERSION y 73 de NEUTRAL contra un mercado cerrado. Además de
gastar llamadas a Tradier/TastyTrade/Yahoo, **inunda `spx_strategy_log.json`** (topado
en 5.000 entradas): un solo fin de semana se come un tercio del buffer y desaloja el
diagnóstico de los días reales — por eso el log solo llegaba hasta el 28-jul. Se
agregó `isMarketHours()` (ya valida fin de semana **y** feriados NYSE) a las tres.
Verificado que las cuatro ventanas — Reversión 9:30-12:59, IC 0DTE 10:00-12:59, IC
1DTE 15:40-15:49, Direccional 9:45-13:59 — caen **enteras** dentro de 9:30-16:00, así
que el guard no recorta nada operable. Si alguna ventana se corre fuera de ese rango,
revisar esto primero.

**2. El Iron Condor era el único que no veía a Sigma Terminal.** Reversión y
Direccional recibieron el fallback el 2026-07-21 y a esta se le pasó por alto — justo
la que más depende del régimen. En 8 días: **295 evaluaciones, 0 señales**, y el
bloqueo #1 fue "Gamma régimen NEGATIVO" (66 veces), con el cálculo interno que tiene
un sesgo negativo ya medido. El `gammaFlip` también diverge fuerte: ese día el interno
daba **7600** contra **7753** de Sigma — 153 puntos, con un buffer de gate de 20.
`checkIronCondor` arma ahora `effectiveGex` (Sigma si está fresco <5 min, si no el
interno) y lo escribe de vuelta en `ctx.gex` para que el log registre el que realmente
decidió. `maxPain` se mantiene del cálculo interno porque Sigma no lo empuja
(`POST /api/spx/sigma-levels` no recibe ese campo). Confirmado en vivo: sus entradas
pasaron de `flip=7600` a 7753/7743 apenas aterrizó el deploy.

**3. El daemon de Gamma estaba caído** — ver la sección `gamma_daemon` arriba.

> ⚠️ **Esto no era "la apertura": era todo el día, y ya está corregido (2026-08-08).** No es un
> congelamiento sino un **atraso de ~16 min** del sandbox de Tradier; a las 9:31 ese feed muestra
> premercado, que por definición no se mueve, y de ahí la lectura equivocada. Ver la sección
> "El precio spot llegaba 16 minutos tarde" abajo.

**Limitación conocida, NO corregida — el precio del SPX puede llegar congelado en la
apertura.** De 9:31 a 9:41 ET, `tradier.getQuotes(['SPX']).last` devolvió exactamente
**7736.52** en 12 llamadas independientes (el valor premercado de las 9:25), mientras
el rango de apertura real de esa sesión fue 7771.62-7793.68. Verificado que se mueve
normal el resto del día (6 valores distintos en 2 min a las 10:13). Es el **mismo modo
de falla que Yahoo** demostró el 2026-07-24 y por el que se cambió a Tradier — o sea
que la fuente nueva no es inmune, solo falla en otra ventana. Impacto mientras dura:
`openingRangeRespected` da `false` sin serlo (es un gate del IC), la selección de
strikes y el piso de 1.5×ATR trabajan con un precio ~50pts corrido, y `entrySpx`
quedaría mal congelado en cualquier trade abierto ahí. **No se tocó a propósito**:
arreglarlo cambia la selección de strikes de las tres estrategias, y eso ya no es
corrección de bug sino cambio de alto impacto — congelado hasta juntar trades (ver
memoria `congelar-cambios-para-medir`).

**Cosmético, sin arreglar:** el snapshot de REVERSION en el log sigue registrando el
`gammaFlip` **interno**, porque su `effectiveGex` nunca incluyó ese campo y no se
escribe de vuelta en `ctx.gex` como sí hace ahora el IC. La estrategia no usa
`gammaFlip` en su lógica (solo régimen y muros, que sí vienen de Sigma) — el log
engaña, la decisión no.

**Rendimiento medido** (contexto, no falla — muestra todavía chica, ver
`congelar-cambios-para-medir`):

| | cerradas | WR | avg gana | avg pierde | neto |
|---|---|---|---|---|---|
| TENDENCIA | 64 | 61% | $199 | −$353 | −$355 |
| REVERSION | 65 | 26% | $113 | −$40 | +$45 |
| NEUTRAL | 1 | 0% | — | −$10 | −$10 |

Reversión está en break-even matemático: el mecanismo hace lo que debe (corta pérdidas
cortas, deja correr ganadoras), el edge todavía no aparece. El neto negativo del
Direccional lo carga el clúster del 23-jul; sus últimos 10 dan +$1.745.

## La Rueda contaba dos veces, o se anotaba la prima entera como ganancia (2026-08-07)

A pedido del usuario (*"valida vs Tradier las posiciones cerradas de agosto… ayer y hoy vi cosas
raras"*). Se cruzaron **los 38 cierres de agosto** contra el broker.

**El SPX está bien: 28 de 28 exactas.** 21 verificadas leyendo la orden de cierre por ID; las
otras 7 tenían la `closeOrderId` guardada en `rejected` y su orden real ya no es alcanzable
(`/orders` de Tradier **ignora `start`/`end` y solo devuelve las de HOY**; `/history` viene
vacío). Se verificaron al revés: buscando qué par de precios *de los que Tradier reporta para
esas patas* reproduce el P&L grabado. En las 7 hay **una sola** combinación posible y es la que
está. Ninguna viola el invariante del ancho del spread. `buscarOrdenDeCierreReal` funciona.

**Los 6 errores estaban todos en La Rueda, y son dos bugs distintos:**

**1. Sin `pnl` explícito, `mapWheelExecution` anotaba `totalCreditAccumulated`** — o sea "me
quedé la prima entera", que solo es cierto si el put expiró sin valor. La prueba de que era
eso: el `proceeds` de Tradier es *exactamente* el crédito acumulado de la bitácora. El error
va **siempre a favor**.

| | bitácora | Tradier | |
|---|---|---|---|
| PDD | +$68 el 03-ago | **−$88** el **24-jul** | −156, y otro mes |
| MARA | +$49 el 03-ago | **−$85** el **17-jul** | −134, y otro mes |
| NU | +$17 el 03-ago | **−$58** el **24-jul** | −75, y otro mes |

La nota de esos registros decía *"P&L no verificable desde acá"*. **Era falso**: `getClosedPnl`
lo tenía, con match exacto de symbol y sin la ambigüedad de los SPXW (que repiten strikes el
mismo día). Corregido: sin `pnl` ya no se inventa un número, el ciclo sale con `pnlPending:true`
— visible en Historial como pendiente, fuera de totales/curva/calendario/win rate. Excepción:
`ENTRADA_NO_LLENO`, donde no hubo posición y el $0 sí es un dato.

**2. `trackedLegKeys` solo tapaba `ex.leg.optionSymbol`, que el roll sobreescribe.** Un ciclo
pasa por varios contratos; al tapar solo el último, las patas anteriores afloraban otra vez como
"operación del broker" con plata ya contada. BE valía −225 (tres round-trips reconstruidos a
mano) y encima salía `broker-BE −30`, que es el primero de esos tres; HOOD −50 (dos) más
`broker-HOOD −25`. Corregido emitiendo también las claves derivadas de los eventos de ROLL
(`fromStrike/fromExpiry`, `toStrike/toExpiry`, probando P y C porque el evento no guarda el
tipo). Las filas broker-only de La Rueda pasaron de 5 a **0**, sin perder ninguna operación real.

**Efecto en los totales** (agosto ya cuadra al centavo con el broker: 465 SPX + 502 Rueda):

| | antes | después |
|---|---|---|
| Julio | −$1.168 | **−$1.544** |
| Agosto | +$992 | **+$967** |

Queda una diferencia de −$195 contra la suma cruda del `gainloss`, y es correcta: son los dos
round-trips de BE que Tradier **no reporta** (`−2040+1925` y `−2090+2010`), ya contados dentro
del −225 del ciclo. **El `gainloss` no es un inventario completo** — no asumir que lo es.

## Un roll a débito igual sobreescribía `ex.leg` — la tercera vuelta del loop de re-adopción (2026-08-07)

Encontrado en el mismo cruce. El 07-ago a las 14:06 SOFI roló de `260821` a **`260814`** — hacia
**atrás** en el tiempo — con **crédito neto 0** (orden `36637660`). No llenó, pero `ex.leg` ya se
había sobreescrito, así que la posición real volvió a quedar huérfana y se creó un segundo
registro vivo (`wtex-adopt-1786111894686-SOFI`) para la **misma** posición, los dos con
`credAcc 1.27`. Dos defectos independientes, los dos en el lado del **Put**:

1. **El gate miraba la prima de la pata nueva, no el crédito neto.** `if (!rollDate ||
   rollDate.premium <= 0)` dejaba pasar un roll a débito; más abajo `netCreditMin =
   Math.max(0, premium - costoCerrar)` lo **aplanaba a 0** y la orden salía igual. La orden hace
   lo correcto y no llena (nunca se paga por rolar), pero el registro ya quedó apuntando a un
   contrato inexistente — que es justo el síntoma raíz del loop de re-adopción del 05-ago.
2. **El filtro "nunca hacia un vencimiento más cercano" existía solo en la rama `porNorma`**
   (agregado el 03-ago por el BAC que roló del 21-ago al 14-ago). Las ramas **defensiva** y de
   **respaldo** seguían mirando todos los vencimientos. Ahora se filtra una sola vez para las tres.

El lado de la **Call** ya tenía las dos cosas casi bien; se alineó (`> 0` en vez de `>= 0`, y el
filtro en su rama de respaldo). Esa rama **nunca corrió en producción** — no hubo ningún ciclo en
`CC_ACTIVA` todavía — así que el cambio no está validado contra un caso real.

**Los frenos del 05-ago funcionaron**: se creó **un** registro en vez de 21 y los reintentos
pararon solos a los 3 (14:11 / 14:46 / 15:21). El daño quedó acotado a un duplicado.

Los dos registros de SOFI se consolidaron en uno: se conservó el raíz (`wtex-1783697266006`,
tiene la historia desde el 10-jul), devuelto a `SOFI260821P00018000` y con `adoptedSymbol`
fijado para blindarlo; el de hoy pasó a `ANULADO` conservando su `adoptedSymbol`, porque el
guard de re-adopción recorre **todos** los registros, no solo los vivos.

⚠️ **Al revisar un `HUERFANO_SIN_POSICION` o un `ROLL_REAPERTURA_NO_LLENO`, el primer reflejo
sigue siendo mirar si `ex.leg` apunta a un contrato que no está en la cuenta** — pero ahora
también: **preguntarle el P&L al `/gainloss` antes de dar por bueno el crédito acumulado.**

## Impulsos de 15m — escalera de TP y listón de score (`src/impulsos.js`, 2026-08-27)

Pedido de Guillermo sobre una sesión que el bot cerró en **+$400** pero donde el dinero
estaba todo al principio: *"necesitamos que el bot entre en el primer o segundo impulso;
cuando se entra en el tercero, con un call wall cerca o por encima de mi objetivo, la
probabilidad de que el precio se devuelva es muy alta"*.

**La mitad de la hipótesis ya estaba medida y era falsa.** El backtest del veto de muro
(16-ago) probó "Call Wall cerca → no comprar" y en alcista no predijo nada: brecha de
3,6 pp, y los 4 trades abiertos con el precio ya pasado el Call Wall ganaron los 4. Por
eso `evaluarVetoMuroSombra` solo marca en BEARISH. Lo nuevo es el **conteo de impulsos**.

**Backtest 2026-08-27** — 53 ejecuciones cerradas de TENDENCIA con timestamp y spot de
entrada, 16 sesiones del 4 al 27 de agosto, impulsos contados con un zigzag por retroceso
sobre las velas de 15m y umbral atado a la mediana del rango del día:

| BULLISH (n=26) | n | aciertos | P&L | | BEARISH (n=27) | n | aciertos | P&L |
|---|---|---|---|---|---|---|---|---|
| impulso 1 | 9 | 67% | +435 | | impulsos 1-2 | 17 | 53% | −45 |
| impulso 2 | 11 | 73% | +500 | | **impulso 3+** | 10 | **80%** | **+540** |
| **impulso 3+** | 6 | **17%** | **−225** | | | | | |

**La regla es ALCISTA y no se puede espejar.** En bajista los datos dicen lo contrario y
con más casos (n=10 contra n=6). Aplicarla a las dos direcciones porque "suena razonable"
rompería la mitad bajista — el mismo error que el veto de muro evitó al no aplicarse en
alcista. Las dos asimetrías son opuestas y cada una está sostenida por su propio backtest.

**Robustez**: quitando cualquier día completo, la brecha alcista queda entre **+46,7 y
+66,7 pp**, y los 6 casos del bucket 3+ vienen de **cuatro sesiones distintas** (7, 10 y
11 de agosto, más tres del 27).

**Qué poder tiene** (decisiones de Guillermo, 27-ago). **No veta** — con 6 casos negar
entradas sería sobreajuste. Actúa por dos vías:

| | |
|---|---|
| **Listón de score** | Impulso alcista 3+ exige `minScore` **90** en vez de 80. Cuando hay dos motivos para elevarlo (pérdida previa e impulso tardío) manda **el más alto**, no el último evaluado |
| **Escalera de TP** | Impulso 1 → **35%** · impulso 2 → el de config (**30%**) · impulso 3+ → **15%** |

⚠️ **Por qué apareció la escalera: el listón de score casi no muerde.** Los scores de
TENDENCIA se apilan arriba — sobre 361 eventos, mediana **90** y 146 valen **exactamente
100**. Las 3 entradas de impulso 3+ del 27-ago que se pudieron cruzar contra el log
puntuaron **100** las tres: el día que motivó el cambio, el listón no habría cambiado nada.
Subir de 90 a 95 tampoco serviría, porque no hay masa entre 90 y 100. Por eso se movió la
palanca de la ENTRADA a la SALIDA, que es donde el problema realmente ocurre.

**La lógica de la escalera**: cuanto más maduro el movimiento, menos recorrido le queda y
antes hay que cobrar. El impulso 2 no se toca porque es el bucket que mejor anda (73%,
+500) y no hay nada que arreglarle. **Solo alcista**, igual que todo el módulo.

**El efecto del impulso 1 hay que asumirlo y está sin medir**: subir el TP de 30 a 35 va a
bajar algo el porcentaje de aciertos a cambio de que los aciertos sean más grandes. Con 9
casos en ese bucket no hay forma de saber todavía si suma o resta. `tpPctExigido` viaja
congelado en cada ejecución justamente para que el Auditor lo dictamine con muestra.

**El SL no se toca.** El pedido fue cobrar antes, no arriesgar menos; mover las dos puntas
a la vez dejaría sin saber cuál de los dos cambios hizo el efecto.

El TP efectivo se aplica en un solo punto (donde se calcula `tpPct`, antes de construir
`signal.trading`) para que la UI, el `tpTarget` mostrado, el `tpPctDebito` de la sombra del
muro y el umbral que de verdad ejecuta el monitor digan todos lo mismo. Si se aplicara solo
al grabar la ejecución, la señal anunciaría 30% y el monitor cerraría en 15%.

**Falla abierta a propósito**: si no hay velas suficientes (`aplica:false`, típico en los
primeros 45 min) **no se sube nada**. Una entrada tan temprana es impulso 1 ó 2 por
definición, que es justo lo que no hay que encarecer.

La lectura se calcula **una sola vez**, antes del gate de score, y esa misma se cuelga de la
señal (`signal.impulso`), se loguea como stage `IMPULSO` y se congela en el registro de
ejecución. Recalcularla después la haría sobre velas potencialmente distintas y el registro
dejaría de explicar la decisión que de verdad se tomó.

**Cómo se cuenta**: `contarImpulsos({velas, direction})` sobre las velas de 15m de la
sesión en curso (`velas15mSesionOHLC()` en server.js — recortadas al día ET a propósito:
el impulso se cuenta desde el extremo del DÍA, arrastrar las de ayer haría que el origen
cayera en otra sesión). Zigzag por retroceso, no pivotes de N barras: un fractal de N
barras se come los impulsos cortos y sólo confirma N barras tarde, justo cuando ya no
sirve para decidir una entrada. El umbral es `max(4 pts, 1,2 × mediana del rango de las
velas del día)` — 5 puntos son mucho en una sesión comprimida y poco en una de 70 de rango.

**Límite conocido**: con menos de 4 velas de la sesión no devuelve número (`aplica:false`).
Eso deja sin lectura las entradas de los primeros 45 minutos — aceptable, porque una
entrada tan temprana es por definición impulso 1 ó 2, que es justo lo que no se vetaría.

Cubierto por la batería (`scripts/pruebas.js`, bloque *El conteo de impulsos*), incluida
una prueba explícita de que **en bajista nunca encarece la entrada** y otra que fija el
listón en 90 exacto, para que moverlo obligue a actualizar la prueba.

## Notificaciones

- Servicio: **ntfy.sh**, topic configurado en `.env`
- Alerta de extrínseco: se dispara cuando el valor extrínseco de una posición cae ≤ 5% del crédito original
- Guard importante: saltar grupos donde `uPrice = 0` o `mark-price = 0` (evita falsas alertas)

## Variables de entorno (.env)

```
TASTYTRADE_USERNAME=
TASTYTRADE_PASSWORD=
TASTYTRADE_ACCOUNT=
NTFY_TOPIC=
RAILWAY_VOLUME_MOUNT_PATH=   # solo en Railway

# Tradier (sandbox) — ver sección SPX 0DTE
TRADIER_ACCESS_TOKEN=
TRADIER_ACCOUNT_NUMBER=
TRADIER_BASE_URL=https://sandbox.tradier.com/v1
```

## buildMetrics (`src/metrics.js`)

- **Rolls**: órdenes con "to Close" + "to Open" del mismo tipo (C o P) se detectan como ROLL (`detectRoll`). El leg de cierre consume el inventario viejo pero NO crea par negativo — se registra como evento único con `stratType: 'Roll'`, `pnl = order.netValue` (crédito neto del roll) y duración "Intradía". Sin esto, el FIFO emparejaba el cierre contra la apertura original (de semanas atrás) mostrando una pérdida falsa.
- **P&L neto vs bruto**: usa `net-value` de la API de TastyTrade que ya incluye fees regulatorios. TastyTrade muestra P&L bruto (sin fees), la bitácora muestra neto real. Diferencia típica: $1-2.50 por leg.
- **FIFO**: empareja cierres con la apertura más cercana en fecha. Multi-leg se consolida por `closeOrderId + underlying + closeDate`.

## Impuestos — hoja de trabajo fiscal (`src/impuestos.js`, 2026-08-14)

Pestaña **LEGAL → Impuestos**. Convierte el P&L realizado en la información que
exige la DIAN para renta de persona natural residente. El marco normativo completo
(8 documentos + plantillas) vive **fuera del repo**, en
`01_Sigma/reporte impuestos financiero legal/`.

> ### ⚠️ Decisión del usuario (2026-08-14): **NO desplegar a Railway**
>
> La hoja se queda en **local**. Los datos que guarda —otros ingresos, dependientes,
> deducciones, gastos, pérdidas compensables— son personales y la URL de producción
> es pública. No pushear esta funcionalidad sin volver a preguntar.

**Endpoints** (`server.js`): `/api/impuestos?year=`, `/api/impuestos/years`,
y CRUD de `/gastos`, `/perdidas`, `/config`.

**Archivos en `DATA_DIR`, todos en `.gitignore`**: `impuestos_gastos.json`,
`impuestos_config.json`, `impuestos_perdidas.json`, `trm_cache.json`.

**Reglas fiscales implementadas** (todas en `src/impuestos.js`, ninguna en el frontend
— si viven en dos lados terminan divergiendo):
- Art. 300 ET: tenencia ≥ 730 días → ganancia ocasional 15%; menos → renta ordinaria.
  Para opciones sobre índices esto **nunca** se cumple, así que todo va a la tabla del 241.
- Art. 241 ET: tabla marginal 0%–39%. Ojo — la norma trae los acumulados redondeados a
  UVT enteras, así que hay una discontinuidad real de 0,1 UVT en los quiebres. El código
  replica el texto legal, no la fórmula "limpia".
- Art. 336 ET: el límite 40% / 1.340 UVT aplica solo a rentas exentas y deducciones
  especiales. Los **costos y gastos del art. 107 no tienen tope** — es la distinción que
  más plata mueve y la que más se confunde.
- Arts. 147 y 330: pérdidas compensables 12 años, solo contra la misma cédula.
- Art. 254: descuento por retención en el exterior, topado al impuesto colombiano.

**TRM**: serie diaria de `datos.gov.co/resource/32sa-8pi3` (Superfinanciera), cacheada
por año en disco. Cada operación se convierte con la TRM de **su propia fecha de cierre**,
no con un promedio: la TRM se movió de ~3.650 a ~3.130 entre febrero y agosto de 2026, así
que una sola tasa para todo el año deforma el total de forma notoria.

**Gotcha — no restar comisiones dos veces.** El `net-value` de Tastytrade ya viene neto de
comisiones y fees (ver sección `buildMetrics`), así que el `pnl` de cada estrategia los
tiene descontados. `sumarComisiones()` existe solo para mostrar el dato y soportarlo ante
la DIAN. Restarlo otra vez del P&L sería deducir el mismo costo dos veces.

**Gotcha — `buildMetrics` recorta a 200.** La hoja llama `buildMetrics(items, { limit: 0 })`.
Con el default, un año gravable con más de 200 round-trips declara de menos y el error es
silencioso. El año 2026 ya va en 224.

## BP Dashboard (`/api/bp-dashboard`)

Panel dedicado al seguimiento de Buying Power con metas 50/25/25 (Rueda/Especulación/Libre).

**Lógica de cálculo:**
- Agrupa opciones por `(underlying, expiry, optType)` para detectar spreads
- Si el grupo tiene Short + Long → **spread**: `ancho × 100 × qty` (GAP $19.5/$20 = $150)
- Si el grupo tiene solo Short → **naked**: `strike × 100 × qty` (JBLU CSP $5 = $500)
- Short calls con underlying en stock → **CC cubierta = $0**
- Stocks → `avgPrice × qty` (equity BP pool separado, mostrado aparte)

**Base del pie chart** = `ruedaOptBP + specOptBP + derivAvail` (suma los tres segmentos = 100%)
- No coincide con ningún valor único de TastyTrade (es usado + disponible)
- `derivative-buying-power` de TastyTrade = solo el disponible (Libre en el pie)
- `equity-buying-power` de TastyTrade = BP para acciones (pool separado, mostrado en header)

**TastyTrade API:**
- `quantity-direction: "Short"/"Long"` determina si es posición corta o larga
- `cost-effect` está **invertido**: Short put = "Debit", Long put = "Credit" → no usar para dirección
- `/accounts/{account}/margin-requirements` → 404, no existe

## Caché del servidor

El servidor mantiene caché en memoria con TTL de 120 segundos para llamadas a TastyTrade. Se invalida con `POST /api/refresh`.

## Service Worker

Cache actual: `bitacora-v5`. Para forzar actualización en todos los clientes, bumpar la versión en `public/sw.js`. El fetch handler solo intercepta esquemas `http`/`https` (esquemas como `chrome-extension://` rompían `cache.put()`). Si un cliente tiene cache viejo, ejecutar en consola del browser:
```js
navigator.serviceWorker.getRegistrations().then(r=>Promise.all(r.map(x=>x.unregister()))).then(()=>caches.keys()).then(k=>Promise.all(k.map(x=>caches.delete(x)))).then(()=>location.reload())
```

## iOS PWA — notch/status bar (safe-area-inset)

`apple-mobile-web-app-status-bar-style: black-translucent` (en el `<head>`) hace que el
contenido de la app corra por debajo de la barra de estado de iOS (reloj/batería) en vez
de dejarle espacio — en modo standalone (agregado a pantalla de inicio) esto tapaba la
parte de arriba de `.mobile-navbar` en iPhones con notch. Fix: `viewport-fit=cover` en el
meta viewport (necesario para que `env(safe-area-inset-top)` resuelva a un valor real) +
`padding-top: env(safe-area-inset-top)` en `.mobile-navbar` (altura `calc(48px + env(...))`)
y en el padding-top de `.content`/`.panel`/`.header` (compensando la altura extra del
navbar). En dispositivos sin notch, `env(safe-area-inset-top)` es `0px` — no hay efecto.

**Gotcha encontrado después:** el fix de arriba no se veía reflejado (incluso en Safari
normal, sin standalone) porque había **3 reglas `.panel { padding-top: ... }` duplicadas**
en distintos bloques `@media (max-width: 1024px)` — las últimas dos no tenían el ajuste
de safe-area, y una de ellas usaba `padding: 12px 10px` (shorthand, resetea las 4
esquinas) que pisaba el padding-top a 12px, muy por debajo de la altura real del
`.mobile-navbar` (48px + safe-area). Esto tapaba cualquier contenido al tope de cada
panel (ej. la fila de filtros Desde/Hasta/Filtrar en Historial) detrás del navbar fijo.
Al tocar `.panel`/`.content`/`.sidebar` en mobile, evitar `padding`/`margin` shorthand —
usar propiedades explícitas (`padding-top`, etc.) para no resetear el ajuste de safe-area.

## El precio spot llegaba 16 minutos tarde — y con eso se elegían los strikes (2026-08-08)

El 2026-08-04 (`ad57e17`) se arregló el atraso de las **velas**, y quedó la impresión de que el
problema estaba cerrado. **Estaba cerrado a medias.** Las velas sí quedaron a ~2 min
(`fetchBarsSPXFrescas`: historial liquidado de Tradier + la cola de Yahoo, descartando la vela en
curso). Pero el **precio spot** (`ctx.spxPrice`) seguía saliendo de `tradier.getQuotes(['SPX']).last`
a ciegas, y ese es el que elige los strikes.

**Medición** (267 snapshots del 2026-08-07 contra las velas de 1m reales de Yahoo, buscando qué
desfase minimiza el error):

| desfase supuesto | error mediano |
|---|---|
| 0 min | 5,10 pts |
| 10 min | 2,96 pts |
| **16 min** | **0,72 pts** ← mínimo limpio |
| 20 min | 2,64 pts |

Error contra el precio real del mismo instante: mediana **5,1 pts**, p90 **18,9**, máximo **36,1**
— con strikes de SPX cada 5 puntos. A las 09:31 ET el sistema decidía con **7709,96** mientras el
índice estaba en **7737,15**.

**Qué decidía con ese precio:** selección de strikes de las tres estrategias
(`findStrikesByDelta`), `openingRangeRespected` (gate del Iron Condor), el piso de 1,5×ATR del
stop técnico, `entrySpx` congelado en cada ejecución y el `calcGEX` interno. Los monitores de
salida no: esos ya usaban Yahoo en vivo. O sea que **se entraba mirando un precio de hace 16
minutos y se salía mirando el de ahora.**

**El arreglo no es "usar Yahoo en vez de Tradier"** — esa es la trampa en la que ya se cayó al
revés el 2026-07-24, cuando Yahoo sirvió 7411.02 congelado 2h44min y por eso se pasó a Tradier.
Las dos fuentes mintieron, cada una a su manera. Lo que faltaba era **mirar el sello de tiempo que
las dos ya mandaban y nadie leía**: `regularMarketTime` en Yahoo, `trade_date` en Tradier.

`precioSPXFresco()` mide la antigüedad de cada fuente y elige. Cualquiera de los modos de falla se
delata solo.

### Orden de preferencia: Sigma Terminal primero (2026-08-08)

> **Decisión del usuario:** *"sigma terminal debe traer por obligación la señal real, yo en sigma
> terminal estoy pagando… tomemos el precio de Sigma Terminal como precio default y los demás como
> plan B o plan C."*

| | plan | atraso medido (07-ago) | error mediano |
|---|---|---|---|
| **Sigma Terminal** | **A** | **1 min** | **0,33 pts** |
| Yahoo | B | segundos | (referencia) |
| Tradier sandbox | C | 16 min | 5,10 pts |

Dos ventajas de Sigma que no son obvias: **no cuesta ninguna llamada de red** (el dato ya está en
el servidor, lo empuja el daemon) y el precio queda **coherente con los muros** — `callWall`/
`putWall`/`gammaFlip` salen de Sigma, así que tomar el spot de otra fuente hacía que "distancia al
muro" mezclara dos mediciones distintas.

⚠️ **Su límite es la cadencia, no la exactitud.** El daemon empuja cada 2 min (medido: mediana
**123s** entre lecturas, máximo **317s**), así que entre push y push el valor envejece — la edad
típica ronda los 60s, contra los segundos de Yahoo. Por eso `MAX_EDAD_SIGMA_SPOT_SEG = 180`: cubre
el ciclo normal y descarta los huecos, donde Yahoo pasa a ser mejor. **Si se quiere el spot más
fresco posible, la palanca es bajar ese umbral o acortar el ciclo del daemon**, no cambiar el
orden.

**La caída del daemon ahora sí avisa.** Antes no había alerta —el 2026-08-05 estuvo ~50 min muerto
en pleno mercado y se descubrió de casualidad— y con Sigma como fuente por defecto eso pasó a ser
load-bearing: el sistema sigue operando con Yahoo, pero los muros de gamma se congelan al mismo
tiempo. A los 6 min (3 ciclos) sin dato fresco sale un ntfy, una sola vez por episodio, y se avisa
también cuando vuelve. Solo en horario de mercado: fuera de él el daemon no corre y no es falla.

Verificado contra los seis escenarios: daemon al día → Sigma sin tocar la red; hueco de 317s →
Yahoo; daemon caído → Yahoo; daemon caído + Yahoo congelado → Tradier, marcado **no usable**;
todo caído menos Tradier → igual; nada → sin precio.

- **`getQuotes` tiraba el `trade_date`.** El remapeo a forma fija lo descartaba, así que Tradier
  no podía ni entrar en la comparación — se agregó `tradeDate` al objeto. Sin eso el arreglo
  habría elegido Yahoo siempre, por la razón equivocada y sin cruce.
- **El respaldo `5530` se cambió por `0`.** 5530 parece un nivel de índice legítimo y se colaba
  entero hasta la selección de strikes; con 0 se dispara el rescate por `underlyingPrice` de la
  cadena y, si tampoco está, no hay strike posible y la señal muere sola.
- **`spotFuente`/`spotEdadSeg` quedan en el contexto y en el snapshot del strategy log.** Medir
  este atraso exigió cruzar 267 snapshots contra Yahoo para inferirlo; ahora está en el registro.

⚠️ **Sin validar en vivo**: el mercado estaba cerrado (sábado). Con las dos fuentes sirviendo el
cierre del viernes, la selección no puede discriminar — **la primera prueba real es el lunes en la
apertura.** Lo que sí se verificó: que `tradeDate` llega, que la selección resuelve los cuatro
escenarios, y que la medición del atraso es sólida (mínimo limpio, 7x mejor que suponer 0).

### Los monitores de salida, cerrados el mismo día

Quedaban leyendo Yahoo directo, sin chequeo de frescura. El costo que lo frenaba resultó ser
imaginario: **Yahoo manda `regularMarketTime` en la misma respuesta**, así que verificar la
frescura no cuesta ninguna llamada extra. `precioSPXFresco({ rapido: true })` devuelve Yahoo si
está fresco y **sólo entonces** paga la segunda consulta a Tradier — 1 llamada en el caso normal,
exactamente lo que costaba el fetch suelto de antes.

Ya no queda ninguna lectura cruda del spot en el código: las tres pasan por `leerSpotYahoo`.

⚠️ **Decisión de diseño que conviene conocer: sin precio fiable, los monitores NO actúan.** Si
ninguna fuente está por debajo de `MAX_EDAD_SPOT_SEG` (180s) se saltea el gatillo por nivel:

- **Direccional** — pierde el `TECHNICAL_STOP` (Fractal/POC), pero el **stop económico sigue**,
  porque sale de las cotizaciones de las patas, no del índice.
- **Reversión** — queda sin ninguna salida automática: TP, SL y time-stop son *todos* por nivel de
  precio. Una posición puede quedarse abierta hasta el vencimiento.

Es el lado reversible del error —cerrar sobre un precio viejo es lo que se acaba de arreglar—
pero **ciego y callado sería peor que ciego**: a los 4 ciclos consecutivos sin precio fiable sale
un ntfy urgente (`avisarSpotNoFiable`, contador por monitor para que uno no enmascare al otro) y
ahí corresponde cerrar a mano con el botón de pánico o el cierre manual.

Nota: en el escenario del 2026-07-24 (Yahoo congelado) Tradier tampoco pasaría el umbral —los
~16 min lo dejan fuera— así que ese día los monitores habrían quedado ciegos **y avisando**, en
vez de operar sobre un precio inventado.

## Batería de pruebas (`scripts/pruebas.js`, 2026-08-22)

```bash
node scripts/pruebas.js            # unidad — rápido, sin red
node scripts/pruebas.js --local    # + levanta el servidor y le pide TODAS las rutas
node scripts/pruebas.js --humo     # + las mismas rutas contra producción
```

**Por qué existe, con caso y fecha.** El 2026-08-22 se desplegó un cambio que tumbaba
`/api/spx/reversion-sombra` con un **500 en cada request**: usaba `spxConfig`, que no es
global sino un `const` local en otras cuatro funciones.

Ni `node -c` ni el optional chaining lo habrían visto — no es error de sintaxis sino de
ejecución, y `a?.b` sigue fallando si `a` no está declarada. Estuvo caído ~20 minutos y se
descubrió de casualidad, corriendo el Auditor: **ningún chequeo tocaba ese endpoint**.

La prueba de humo lo caza en dos segundos.

### Qué cubre

| Bloque | Qué prueba |
|---|---|
| **El dinero** | `resultadoOficial` en sus ramas: libro propio, libro no confiable, broker, `gainloss` dudoso, orden fantasma, posición abierta. Y que `agregar` **nunca** sume comparable con legado |
| **Los frenos** | El circuito diario en sus bordes, incluido el límite **exacto** (caza el día que alguien cambie `<=` por `<`), y que solo uno de los tres frenos declarados esté activo |
| **Humo** | Las 52 rutas GET sin parámetros. Un 4xx se acepta; un **5xx nunca**: significa que el endpoint se cayó solo |

### `MODO_PRUEBAS=1`

Levanta el servidor **sin programar ni un ciclo periódico**. Las rutas responden igual, que
es lo único que el humo necesita. Sin la variable el comportamiento es idéntico al de
siempre.

No es una protección contra operar —esa ya existía, la auto-ejecución está deshabilitada
fuera de Railway— sino contra el ruido: sin los 19 ciclos el arranque es rápido y
determinista, no consulta al broker cada 30 segundos y no dispara notificaciones.

### El hook `pre-push`

`scripts/hooks/pre-push` corre `--local` y **aborta el push** si algo queda en rojo. A
diferencia de `post-commit`, este sí puede abortar, y es deliberado: un commit roto se
arregla con otro commit; un despliegue roto deja el robot operando mal, o sin operar.

Para saltarlo: `SKIP_PRUEBAS=1 git push`.

⚠️ **`.git/hooks/` no se versiona.** En un clon nuevo:
`cp scripts/hooks/pre-push .git/hooks/ && chmod +x .git/hooks/pre-push`.

### Roturas conocidas

`CONOCIDOS`, dentro del script, lista lo que ya estaba roto **con fecha y diagnóstico**. No
hace fallar la corrida —el trabajo de la batería es cazar lo nuevo— pero se imprime fuerte
en cada pasada. Si una entrada lleva semanas ahí, el problema ya no es el endpoint: es que
nadie decidió qué hacer con él.

**Hoy la lista está vacía**, y ese es el estado correcto. La única entrada que hubo duró un
día: `/api/margin-raw` devolvía 500 porque TastyTrade responde 404 a
`/accounts/<acct>/margin-requirements`, no lo llamaba nadie y `getMarginRequirements()` solo
existía para servirlo. La batería lo encontró el 2026-08-22 y se borró el mismo día.

Si algo entra a `CONOCIDOS`, tiene que salir pronto — por arreglo o por borrado. Una lista
de roturas toleradas que crece deja de ser deuda y pasa a ser costumbre.

## Parámetros vigentes de Reversión — la fuente declarada (2026-08-22)

Este bloque existe porque el manual no se podía leer sin adivinar. `scripts/deriva.py`
comparaba producción contra el canario y contra **prosa**: un regex barría el documento
buscando pares de porcentajes, y el 2026-08-22 pescó «0.1-0.2» de una frase sobre la meseta
óptima del esquema de puntaje **viejo** y lo reportó como si el manual dijera que la banda
máxima es 0.2.

El problema de fondo: las secciones históricas de más arriba describen el esquema de
**puntaje por bandas** que ya no rige. Era el diseño correcto en su momento y se conservan
porque explican por qué se llegó acá — pero no describen la puerta que corre hoy.

Así que la puerta vigente se declara acá, en un bloque que se lee sin interpretar. **Si se
cambia un valor en producción, se cambia también acá y en `ESPERADO_REVERSION` del canario.**
Tres fuentes que dicen lo mismo o una deriva que alguien tiene que explicar.

```parametros-vigentes-reversion
extBandMinPct: 0.10
extBandMaxPct: 0.30
requiereGammaPositivo: false
alejamientoEsPuerta: true
puertasBinarias: true
minScore: 75
earlyExitPct: 0.6
stopMinPts: 20
maxDailyDrawdownPct: 3.5
```

**Historia de los dos que derivaron**, para que no se vuelvan a marcar como sospechosos:

| Parámetro | Cambio | Commit |
|---|---|---|
| `extBandMinPct` | 0.13 → 0.10 | `075945c` «la banda de alejamiento baja a 0.10% — estaba cerrada de hecho». Con 0.13 el setup moría por centésimas: 77 de 112 evaluaciones de un día quedaban entre −0.09% y −0.12%, siempre afuera |
| `requiereGammaPositivo` | true → false | `6084471` «el gamma vuelve a ponderar en vez de vetar». El GEX dejó de ser puerta y pasa a pesar 10 en el score |

⚠️ **Ojo con `riskPctPerTrade` y `maxStopsPerDay`:** siguen guardados en `spx_config.json` con
valores que parecen protecciones (1 y 2) y **no frenan nada** — ver `src/frenos.js`. No están
en este bloque a propósito: declarar como vigente algo que el robot no aplica es justo lo que
hace que se tomen decisiones creyendo que hay protecciones puestas.

## Reversión de apertura: la señal vieja y las 3 entradas apiladas del 2-oct (2026-10-13)

**Síntoma.** REVERSION `959ef3b3` llevaba 0 de 3 y −$280 (cadena real). Los tres trades eran
del 2-oct, abiertos a las 9:55:32, 9:55:57 y 9:56:29: tres bear calls (7735/7745 y
7730/7740 ×2) cerrados en 3-4 min por `PRECIO_OBJETIVO`, **con pérdida**.

**Lo que pasó, del strategy log:**
- 9:50:57 · la señal buena (giro en la vela de las 9:48, igual que el backtest) → Tradier
  `HTTP 500` cuatro veces hasta las 9:52:29 (`APAGON_BROKER_INICIO`, gotcha 11).
- 9:55:31 · `APAGON_BROKER_FIN`. En la vuelta siguiente el gatillo leyó la vela de las 9:52
  (cierre 7736,37, EMA10 7734,41, `objetivoPts` 1,96) y mandó la orden. El SPX en vivo ya
  estaba en ~7725: **por debajo del objetivo de un corto**. El monitor vio "objetivo
  alcanzado" en la primera lectura y cerró; se pagó el cruce de ida y vuelta.
- Dos vueltas más entraron (9:55:57 y 9:56:29) pese a `maxTradesDia: 1`.

**Causa 1 — la señal se decidía solo con la vela cerrada.** `evaluarEntrada` es correcta para
el backtest (entra al cierre de la vela de giro), pero en vivo la orden sale hasta 2 min
después del cierre, y más tras un apagón. Nadie comparaba el spot con la EMA antes de mandar.

**Causa 2 — vueltas solapadas.** `cicloDeTrading` es un `setInterval` de 30 s sin guarda. La
vuelta mira el cupo al principio y guarda la ejecución al final (orden + `capturarSombraCadena`
+ `marcarPaper`). Con el broker recién vuelto eso pasó de 30 s, así que la vuelta siguiente vio
el cupo libre.

**Arreglo (bug, no cambio de estrategia — norma 2 lo permite cualquier día):**
- `validarPrecioVivo(ent, spot)` en `src/reversion_apertura.js`: sin spot, con el spot ya en la
  EMA10 de 2m (o más allá) o ya más allá del stop, **no se entra**. Se registra una vez por vela
  como `APERTURA_PRECIO_VIVO`. Al entrar quedan `spotAlEntrar` y `restantePtsAlEntrar` en
  `apertura.entrada`.
- `checkReversionApertura` es ahora un envoltorio con candado (`aperturaEnCurso`): si la vuelta
  anterior sigue viva, la nueva no corre.
- Pruebas en `scripts/pruebas.js`, con el caso del 2-oct reproducido.

**Lo que NO se hizo:** exigir una distancia mínima restante al objetivo (p. ej. que tape el
costo de cruzar el spread). El 2-oct, aun con el spot sobre la EMA, el objetivo estaba a
1,96 pts: el trade nacía perdedor. Eso sí es un cambio de estrategia y queda para viernes en
`SUGERENCIAS.md`. Tampoco se tocaron los otros ciclos, que tienen el mismo `setInterval` sin guarda.

**La muestra:** los 3 trades de `959ef3b3` son un solo incidente del broker y no dicen nada de
la regla. Estudio en `04_reversion a la media/sombra_OU_2026-10-12/INFORME.md`: del 2 al 9 de
octubre producción generó la misma señal que la simulación 4 de 4 días.

## Fase 0 — una sola respuesta a «¿cuánto ganó este trade?» (`src/pnl_oficial.js`, 2026-08-21)

El 20-ago se cambió la regla del dinero a la cadena real, pero **solo en las pantallas**.
La regla quedó viviendo dentro de `src/metrics_tradier.js` y ningún otro consumidor se
enteró. Resultado: la misma pregunta tenía **cinco implementaciones distintas** —métricas,
`/api/spx/version-stats`, `/api/spx/shadow-trail`, el skill del informe de trade y
`scripts/control_cambios.py`— y cada pantalla nueva inventaba la sexta.

`src/pnl_oficial.js` es ahora **la única puerta**. Devuelve, por ejecución:

| Campo | Qué es |
|---|---|
| `pnl` / `neto` | El resultado oficial. Bruto (sin comisión) y neto |
| `fuente` | `cadena_real` · `broker` · `broker_dudoso` · `no_operacion` |
| `esCadenaReal` | `true` solo si salió del libro propio (`paperPnl.confiable`) |
| `comparable` | Apto para promediar con otros comparables. **Solo `cadena_real` lo es** |
| `pnlBroker` / `diferencia` | El número del sandbox y lo que cuesta operar con 15 min de atraso |

**Nadie más lee `ex.pnl` directamente salvo para auditar la diferencia.** Así la regla deja
de ser una convención (que se olvida) y pasa a ser una dependencia (que no se puede saltar
sin darse cuenta).

**Cortes que aplica:** `2026-08-03` (antes, el `/gainloss` viejo asignaba mal las patas) y
`2026-08-16` (antes no existe el libro propio, así que no hay medición contra la cadena
real que ponerles). Y excluye siempre lo que **no fue una operación**: la orden fantasma del
sandbox (`pnl=0`, `SANDBOX_GLITCH_SIN_POSICION`) entraba a las estadísticas.

⚠️ **Comparables y legado nunca se suman.** Van en bloques separados en todos los reportes.
Mezclarlos es de donde salían los promedios sin sentido: sobre los trades que tienen las dos
mediciones, **4 de cada 12 cambian de signo**.

**Consumidores conectados el 2026-08-21:**

- `/api/spx/version-stats` — además se arreglaron dos defectos: **mezclaba familias** (la fila
  `(sin sello)` reportaba 51 trades como TENDENCIA cuando eran 23 TENDENCIA + 26 REVERSION +
  2 NEUTRAL; ahora la clave es `familia|huella`) y **dejaba pasar basura** (el filtro excluía
  solo `gainloss` exacto).
- `/api/spx/shadow-trail` — es el instrumento con el que se valida un cambio antes de
  aplicarlo. Comparaba la sombra contra los fills de Tradier: validar contra el número
  equivocado no es medir de menos, es medir otra cosa.
- `/api/tradier/executions` — expone `resultadoOficial` ya calculado, **para que los
  consumidores que no son JavaScript no reimplementen la regla**.
- `scripts/control_cambios.py` — lee ese campo. Los libros ahora traen **Pérdida media** y
  **Legado (Tradier)** como columnas propias, y el veredicto distingue *«sin trades aún»* de
  *«no comparable (N trades medidos con Tradier)»*.
- `skills/informe-trade` — el nombre del archivo sale del mismo número que el cuerpo. Antes
  el cuerpo mostraba la cadena real y el nombre se armaba con Tradier, así que podía salir un
  `..._perdedor100.pdf` cuyo informe mostraba ganancia.

**Lo que esto reveló al conectarlo** (192 ejecuciones, 2026-08-21):

| | |
|---|---|
| Comparables (cadena real) | **13**, todos de TENDENCIA |
| REVERSION y NEUTRAL | **cero** trades medidos contra la cadena real |
| TENDENCIA `f85c9f8e` | 13 trades · WR 69.2% · +$130 · ganancia media **+$111** · pérdida media **−$217.50** |

Los 41 trades con «muestra suficiente» que reportaba la tabla vieja eran los fills del
sandbox sobre una bolsa mezclada. **La muestra útil arranca el 17-ago.** Y la pérdida media
duplica a la ganancia media: el 69% de acierto es lo único que sostiene el número, que es
exactamente el riesgo de cola que hay que vigilar.

## Control de cambios — NORMA: todo ajuste queda documentado (2026-08-08)

> **Regla del usuario:** *"necesito que sea una norma, siempre que cualquier ajuste o cambio se
> documente"*. No es opcional ni depende de acordarse.

`scripts/control_cambios.py` genera **seis** libros de Excel (uno por familia) desde el historial
de git, en `mentoria alejandro/`. Lo dispara solo el hook **`.git/hooks/post-commit`** después de
cada commit, en segundo plano (consulta producción para atribuir trades y no debe demorar el
commit). Log en `.git/control_cambios.log`; para saltarlo una vez, `SKIP_CONTROL_CAMBIOS=1`.

⚠️ **`.git/hooks/` no se versiona.** La copia buena está en `scripts/hooks/post-commit` — en un
clon nuevo hay que copiarla a mano (`cp scripts/hooks/post-commit .git/hooks/ && chmod +x`), o el
registro deja de actualizarse sin avisar. Así fue como los libros llegaron a estar **240 commits
desactualizados** (tenían 49) antes del 2026-08-08.

**Declarar impacto y familia en el commit.** La heurística solo mira el *asunto*, así que un
commit que hace dos cosas se clasifica por la que quedó en el título. Caso real: `89941f9`
("La Rueda contaba dos veces…") también arreglaba el gate del roll —una decisión de trading— y
quedó como BAJO. Cuando el commit toca algo que cambia decisiones, **declararlo**; el trailer
manda sobre la heurística:

```
Impacto: ALTO
Estrategia: RUEDA, DIRECCIONAL
```

**Las columnas de seguimiento se llenan solas** (antes estaban siempre vacías, o sea que el libro
registraba el cambio pero nunca cerraba el ciclo). Reglas, tomadas de la propia hoja *Seguimiento*:

| | |
|---|---|
| Un período | Cada cambio **ALTO** abre uno; lo cierra el ALTO siguiente de esa familia |
| Atribución | Por fecha de commit. La huella de `algoVersion` va aparte, en su propia tabla: **no se mueve con un cambio de código**, solo de config |
| Muestra mínima | **30 trades cerrados**. Con menos: `insuficiente (n/30)` |
| Corte de fiabilidad | Nada anterior al **2026-08-03** es comparable — 39 de 62 direccionales tienen el P&L mal calculado por el `/gainloss` viejo |

Los trades salen de **producción** (`/api/tradier/executions`), no de los JSON locales, que están
viejos. Si no hay red cae a los locales y lo dice en la hoja (`Fuente de los trades`), en vez de
reportar en silencio sobre datos rancios.

## El SL que tardó tres minutos y medio en poder salir — tex-1788275797593 (2026-09-01)

Reportado por el usuario en vivo: *"YA HIZO UN TRADE, salimos en pérdida"*. El informe
automático (`analisis tradier/09012026_BEAR_PUT_SPREAD_perdedor185.pdf`) ya contaba la
historia del trade y su análisis de mercado. Esto anota lo que el informe **no** recoge:
cómo se comportó el sistema al salir.

**Lo que muestra el log de estrategia, que el PDF resume de menos:**

```
11:38:14  CIERRE_DISPARADO  SL en 38088413 — P&L estimado -$177,50
11:38:15  POSITION_CHECK_MISMATCH   el registro local dice posicion abierta,
11:38:43  POSITION_CHECK_MISMATCH   Tradier dice que no. Se bloquea por precaucion.
11:39:13  POSITION_CHECK_MISMATCH
11:39:43  POSITION_CHECK_MISMATCH
11:41:41  closeFailed — "Buy To Cover order cannot be placed unless closing a
                         short position, please check open orders."
11:41:44  CIERRE_DISPARADO  SL otra vez — cerrado (closeOrderId 38091717)
```

El PDF dice *"primer intento de cierre rechazado por Tradier a las 11:41:41; el reintento
llenó 3 s después"* — cierto pero incompleto. **El stop había disparado a las 11:38:14**:
entre el primer disparo y el cierre efectivo pasaron **3 min 30 s**, con cuatro bloqueos por
desacuerdo de posición en medio. El P&L estimado se movió de −$177,50 a −$182,50 en esa
ventana. `closeFailCount` quedó en 1 porque solo cuenta el rechazo explícito del broker, no
los ciclos que el guard de desacuerdo se saltó.

**Causa raíz: la misma del día.** El sandbox de Tradier tenía el feed de posiciones
inconsistente — es lo que produjo **31 órdenes rechazadas** entre las 09:54 y las 11:11 con
`Tradier API 500 /accounts/VA6540433/orders`, y es lo que aquí le hizo creer que no había
pata corta que cubrir. La lógica propia decidió bien: detectó el SL a tiempo, cotizó contra
la cadena de TastyTrade en vivo (0 s de antigüedad, no contra Tradier) y reintentó hasta que
el broker aceptó.

**Lo que queda por decidir, no resuelto acá:** el guard de desacuerdo de posición existe para
no operar a ciegas, pero en este caso **bloqueó una salida** mientras la posición perdía. Que
proteger la entrada y proteger la salida exijan la misma cautela no es obvio, y cambiarlo es
una decisión de diseño, no un arreglo evidente. Queda anotado, sin tocar.

### Y un bug de verdad: el R:R que anuncia la señal sale inflado en los débitos

El propio informe lo cazó: la señal anunció **R:R 3,35** cuando el real era ~1,90. En
`src/spx.js`:

```js
const maxProfit = sel.isCredit ? credit : (sel.spreadWidth * 100 * sel.contracts) - (debit || 0);
```

Usa `sel.spreadWidth` —el ancho **configurado** (15 pts)— en vez de la distancia **real**
entre los strikes que se ejecutaron (7645/7635, o sea **10 pts**). El selector de strikes
puede aterrizar más cerca que el ancho objetivo, y ahí los dos números dejan de coincidir:
el máximo real eran ~$655, no los ~$1.155 que anunció.

**Alcance, para no exagerarlo:** `maxProfit` en un débito solo alimenta `riskReward` y
`rrNote`, que es texto de apoyo a la decisión (*"revisar antes de ejecutar"*). **No sizea ni
ejecuta**: `maxRisk` de un débito es el débito pagado, y eso está bien calculado. Aquí además
el aviso saltó igual, porque 3,35 y 1,90 están los dos fuera del rango ATM esperado
(0,80–1,20) — pero el número que se lee es falso, y con otros strikes podría dejar un R:R
malo dentro del rango y no avisar.

El arreglo es tomar la distancia real de los strikes en vez del ancho configurado. Es un
**bug**, así que no espera al viernes; requiere despliegue a Railway y por eso se coordina la
hora con el usuario en vez de subirlo con el mercado abierto.

## 18 horas en `degraded` con el vigilante mirando (2026-09-02)

Reportado por el usuario al abrir la sesion: *"revisa que daemon este bien"*.

**Lo que estaba pasando.** El daemon llevaba **18 horas sin un solo ciclo exitoso**
—ultimo exito el 1-sep a las 15:06 local— con el proceso vivo y ciclando cada 2
minutos. `mode: degraded`, `consecutiveFailures: 5`, y el error siempre el mismo:
*"Sigma Terminal no devolvio el simbolo tras 10s"*.

Los muros del chart y del celular llevaban toda la primera hora de sesion con datos
de la vispera, y no era un desfase cosmetico:

| | Chart (18 h viejo) | Real en Sigma |
|---|---|---|
| Put Wall | 7630 | **7650** |
| Call Wall | 7635 | **7675** |
| Gamma Flip | 7703 | **7633** |
| Regimen GEX | NEGATIVO | **POSITIVO** |

El Gamma Flip 70 puntos desplazado y **el regimen invertido**. El Iron Condor exige
GEX POSITIVO: llevaba la manana bloqueado por un dato viejo.

**Lo que NO era**, descartado con evidencia antes de tocar nada:

- *Sigma caida o sesion expirada.* Se cargo `web.sigma.trade/terminal` en el
  navegador normal: sesion activa, datos en vivo, SPX cargado.
- *Perfil de Chrome trabado.* 8 `chrome.exe` con `sigma_profile` creados minutos
  antes y cero ficheros `Singleton*`. Chrome arrancaba bien.
- *Disco.* 106 GB libres.

Era **estado atascado dentro del proceso** — un Chrome headless que tras 18 horas
dejo de entregar el simbolo. Matar el node y dejar que `start.bat` lo relanzara lo
resolvio en 40 segundos, y los muros volvieron a coincidir exactos con Sigma.

### Lo que de verdad fallo: el vigilante detecto y no actuo

`watchdog.ps1` **vio el problema a las 09:06** y lo anoto tal cual:

```
09:06:54  PROBLEMA: cicla pero lleva 1,081 min SIN UN CICLO EXITOSO,
          con el mercado abierto ... (relanzado=False)
09:06:55  ntfy fallo: An error occurred while sending the request.
```

Detecto, no hizo nada, y encima el aviso no salio. Es la trampa que el propio
puesto tiene escrita —*"que cicle no quiere decir que funcione"*— medida pero no
actuada.

Y la razon de no actuar estaba documentada y era **correcta**: *"una segunda
instancia escribiendo sobre el mismo status.json y empujando a la misma ventana de
TradingView seria peor que el atasco"*. Ademas `schtasks /Run` no habria hecho nada:
la tarea sigue en `Running` y con `MultipleInstances=IgnoreNew` la llamada se ignora.

**La salida es matar primero.** Se mata el node del daemon y el bucle de `start.bat`
lo relanza en ~16s: muere uno, vuelve uno, nunca hay dos. Es exactamente la maniobra
que resolvio el incidente a mano.

Lo que se cambio en `watchdog.ps1`:

- `$degradado` marca los dos casos de "vivo pero inutil" (`fallos >= 3`, o sin exito
  con el mercado abierto). Solo esos se curan reiniciando.
- **Identificacion estricta antes de matar**: no basta con que la linea de comando
  diga `index.js` — se exige que el PADRE sea el `start.bat` del `gamma_daemon`. El
  2026-09-01 un filtro ancho (`*server.js*`) se llevo por delante el MCP de
  TradingView; aqui se paga el doble de rigor. Si ningun proceso pasa la
  comprobacion, **no se mata nada** y se avisa.
- **Guarda anti-bucle**: como maximo un reinicio forzado cada 30 min
  (`$minEntreReiniciosMin`), con la marca en `watchdog_state.json`. Si vuelve a
  degradarse dentro de la ventana, el reinicio no era el remedio: escala el aviso en
  vez de reiniciar cada 10 minutos.

**Que se probo y que no.** Verificado: el selector devuelve **exactamente un**
objetivo (el node del daemon) y ninguno mas; el camino feliz sale 0 con el daemon
sano; y la guarda anti-bucle frena el reinicio y deja el proceso real intacto,
probada en un entorno aislado con un `status.json` degradado.

**NO se ha probado de punta a punta el reinicio automatico**: exigia matar un daemon
sano en horario de mercado. El paso equivalente se hizo a mano y funciono, pero eso
no es un simulacro del codigo. Queda pendiente correrlo con el mercado cerrado antes
de darlo por probado.

**Sin relacion con el despliegue**: el `gamma_daemon` corre desde el arbol de
trabajo, asi que el cambio quedo activo en la siguiente pasada del vigilante sin
tocar Railway.

**Aparte, sin resolver:** el envio por ntfy fallo otra vez, asi que el aviso no
llego por ningun lado. Y el 2026-09-01 el propio vigilante se colgo en 7 corridas
seguidas (06:26-07:26) y el Programador lo mato por su limite de 5 minutos — una
hora ciega justo en premercado. El unico punto sin acotar de ese script es la
enumeracion WMI de `Win32_Process`. Los dos siguen pendientes.

## La asignación de NU que salía como compra (2026-11-21)

**Reporte.** Guillermo: *"me asignaron 100 acciones de nu, pero veo que la hoja de la rueda en mi bitacora no esta
actualizada"*. La put NU $14 12-04 (abierta el 08-oct como $14 10-30, rolada el 27-oct a 11-13 y el 12-nov a 12-04)
se asignó antes de tiempo el viernes 20-nov: 100 acciones a $14 + $5 de clearing = $1.405.

**Qué pasaba.** Los números estaban bien (300 acciones, promedio $13,37, costo base $12,33): TastyTrade asentó la
asignación el 21-nov a las 5:33am ET, así que antes de esa hora no había nada que mostrar. Lo que fallaba era la
lectura: TastyTrade manda la asignación en dos filas `Receive Deliver` — la opción (`sub-type: Assignment`, sin
`action`, $0) y un `Buy to Open` de equity. `src/wheel.js` descartaba la primera ("no mueve plata") y la segunda
caía en la rama genérica de compra de acciones. Resultado:
- el timeline decía *"🛒 Compra 100 acc. @ $14.000"*, no *"🎯 Asignado"*;
- la cadena de la put no tenía cierre: el timeline no la fundía y Primas/Semana la excluía como "STO aún abierto"
  hasta el 04-dic, cuando la operación terminó el 20-nov.

La rama `ASSIGNED` que existía (`txType === 'Receive Deliver' && /Receive/i.test(action)`) nunca se disparaba: la
fila de acciones trae `action: 'Buy to Open'`. Mismo defecto en las dos asignaciones anteriores — NU $13 06-05 el
3-jun (200 acciones) y GAP $27 06-18 el 29-may — que también salían como compras.

**Arreglo.** Se recogen primero las fechas con una opción `Assignment` (las dos filas traen la misma hora y el orden
no es fiable). La opción asignada se emite como `BTC_PUT`/`BTC_CALL` de $0 con `asignada: true`, y la compra de equity
de ese día como `ASSIGNED` con precio, fees y `amount` = caja real (la columna VALOR sigue sumando el flujo del
subyacente). Una venta de acciones el día de una call asignada lleva `asignada: true`. El front la etiqueta *"Put
asignada"* / *"Covered Call asignada"*. Verificado contra las 2.472 transacciones reales: acciones, costo base y caja
de cada subyacente no cambian; las compras sueltas de JBLU siguen siendo `STOCK_BUY`. Prueba en `scripts/pruebas.js`,
bloque *La Rueda manual: asignaciones*.

## Desarrollo local

- `npm run dev` — nodemon (recomendado). Configurado en `nodemon.json` para ignorar `*.json` y `public/*`, evitando bucle de reinicios cuando el servidor escribe datos.
- `node server.js` — alternativa sin nodemon si hay problemas.

## La cadena de rolls con ramas — NU 2026-11-27

Guillermo cerró las 2 calls NU $14 11-27 a $0,01. La hoja de Reportes mostraba −$22 y la
de la Rueda −$57,92. Las dos calls nacieron por separado (STO $12,50 06-12 el 04-jun,
rolada el 08 y el 11-jun, +$35,37; y STO $12 06-18 el 10-jun, +$27,87) y se rolaron
juntas como 2 contratos el 15-jun. `resolverCadena` caminaba un solo hilo y se paraba
en la primera apertura (la del 10-jun), así que la rama del 04-jun quedaba como filas
sueltas de junio. Total de la columna VALOR intacto; la fila de la operación mentía
por $35,37. Arreglo: `ROLL.contracts`/`fromContracts` en `src/wheel.js` y encadenado
por cobertura de contratos en el front. Resultado real de la cadena: −$22,56 (los
rolls del 20-jul y 14-ago, subiendo strike, costaron −$187 entre los dos).


# Movido desde CLAUDE.md (2026-12-14)

Texto original, sin cambios, de lo que se resumió en `CLAUDE.md` el 14-dic-2026 para
bajar lo que se carga en cada sesión. Cada apartado lleva el título que lo cita.

## Archivos clave — `src/tradier_apagado.js`

**Tradier APAGADO (13-dic-2026)**. Guillermo: *"que la cadena de opciones y la entrada en demo de opciones la hagamos sobre tasty... lo demas podria ser de sigma o yahoo. tradier nada"*. La cuenta sandbox VA6540433 da 401 desde el 1-dic. `TradierApagado` reemplaza al cliente con la misma forma: `getQuotes` cotiza en TastyTrade `/market-data`, `getTimesales` trae las velas de Yahoo, posiciones, órdenes y gainloss vienen vacíos, `getBalances` da `null` y **toda orden se rechaza** ("Tradier apagado"); cualquier llamada que se escape termina en `_req`, que también lanza. En `server.js`: `tradier.apagado` salta la consulta de posición del Iron Condor (que tumbaba los 36 ciclos del día del 1 al 11-dic), el plan C del spot, las velas de Tradier, la sonda de capacidad de órdenes, el lado Tradier de la sombra de cadena y la ejecución de Iron Balls en Tradier (queda solo su demo). **La Rueda automatizada queda congelada** (sus 5 monitores retornan): sus 8 ciclos `filled` viven en el sandbox muerto y con la cuenta vacía se habrían marcado huérfanos. `ejecutor_tasty.MODO_DEFAULT` pasa a `tasty_demo`: una familia sin ejecutor configurado va al demo. La cadena de opciones ya era de TastyTrade (`/api/option-chain`)

## Archivos clave — `public/futuros.html`

**Bitácora Futuros** (10-dic-2026, Guillermo: *"vamos a construir la bitácora de futuros... buscar el mejor esquema para hacerle el seguimiento a futuros y estar listos para pasarlo a la cuenta de fondeo"*; *"la bitácora tasty queda solamente con los datos y dinero reales"*). Página aparte con su ícono (`manifest-futuros.json`, color rosa) y menú: Dashboard, Calendario, Posiciones, Historial, Reportes, Curvas, **Discord data**, **Prueba de fondeo** y Hoy. **No calcula nada propio**: cada hoja es un iframe que se carga la primera vez que se abre; las de los libros son las del libro «Futuros fondeo» de la Demo Tasty en **modo incrustado** (`/tradier.html?incrustado=fondeo&hoja=…`: `INCRUSTADO` en `tradier.html` esconde menú, selector de libros, cartel y botón de pánico, no pisa el libro guardado en `demoTastyLibro` y no carga el dashboard del robot), así los números son los mismos en los dos lugares; Discord data = `/hiro.html`, Prueba de fondeo = `/fondeo.html`. `/futuros.html#hoja` abre esa hoja. **La Bitácora Tasty (`index.html`) ya no tiene Discord data ni Prueba de fondeo en el menú** (en su lugar, un enlace «Bitácora Futuros ↗»); los paneles siguen y `/#hiro` o `/#fondeo` redirigen a `/futuros.html#…`. Los botones «volver» de `fondeo.html` y `mes.html` van a la Bitácora Futuros. **Desde v214 los libros «Futuros fondeo» y «Futuros simulados» ya no salen en el selector de la Demo Tasty** (`display:none`, como US500; el código sigue y el modo incrustado los usa; un libro de futuros guardado en `demoTastyLibro` abre el Robot SPX). **Futuros simulados (noviembre) queda en la sombra**: no aparece en ninguna bitácora (Guillermo: *"déjalo en la sombra... no la pongas sobre la bitácora"*); se calcula igual y se ve en `/api/libros/filas` o con `/tradier.html?incrustado=fondeosim`. **3 en 1 (v216)**: registro del clic maestro (ver fila `scripts/clic_maestro.py`). **IA Análisis (v215)**: hoja propia (no iframe) con chat y botones de preguntas («¿Qué esquema llevo a la real?», riesgo, sesión, mis entradas de C, consistencia); `POST /api/ai-chat-futuros` arma el contexto con `fondeoDemo.info()` (resumen de cada cuenta, resultado por día, todas las operaciones con mitad + resto juntas, MFE/MAE y los comentarios de `fondeo_notas.json`) y las reglas de MFFU; mismo modelo y esquema que `/api/ai-chat-tradier`. Solo analiza. Sin Watchlist (Guillermo: *"watchlist de futuros: NO"*). Pendiente: la cuenta real de MFFU como un esquema más (la próxima semana)

## Archivos clave — `src/gamma_propia.js`

**Gamma propia minuto a minuto** (2026-11-28, forma de GAMMAlito): cadena 0DTE del SPX cada 60 s en horario de mercado → GEX por strike (volumen y OI), flip, Mayor ±, dominantes (2 strikes con más gamma absoluta vol+OI), max change 1/5/15 min y convexidad (GEX total si el precio llegara a cada nivel). `DATA_DIR/gamma_propia/<día>.jsonl`, `GET /api/gamma-propia`, capa **Gamma (GexBot · respaldo propio)** de `/hiro.html`: por vela usa GexBot Classic del Discord si tiene ≤ 10 min y, si no, este cálculo (convexidad y GEX neto siempre propios: GexBot Classic no los publica). Solo lee; no decide nada. **Dinero por strike (8-dic, v192)**: al pasar el mouse por una barra de gamma (capa Gamma y GexBot Classic) la ayuda dice los dólares de ese strike del cálculo propio, volumen, OI y total (`dineroStrike`/`usdM` en `hiro.html`; GEX = gamma × contratos × 100 × S² × 1 %, lo que mueven los dealers por cada 1 % del SPX; GexBot no publica dólares). Desde v193 el de **volumen** va grande y en su color (verde frena, rojo acelera) porque es el que cuenta intradía; OI y total van chicos debajo, con ⚠ si el OI está del lado contrario (`bloqueDinero`). Ojo con la escala: en 0DTE la gamma por volumen se mide en **miles de millones** por strike a media sesión (12:56 del 8-dic: 7250 +$65,9 mil millones por volumen contra +$488 millones por OI). Apagar con `GAMMA_PROPIA_APAGADO=1`

## Archivos clave — `src/fondeo_demo.js` + `public/fondeo.html`

**Prueba de fondeo DEMO** (29-nov-2026): evaluación MyFundedFutures Rapid EOD 50K simulada con MES virtuales sobre el SPX y la señal de Discord data. Cuentas A (principal), B (sombra) y C (aprobadas por Guillermo en `/hiro.html`, contratos libres 1–30). Reglas estrictas desde el 1-dic: plano a las 3:55 pm (media jornada 12:55), precio del MES desde el 2-dic, día de 6 pm a 4:10 pm asentado a las 4:10 pm, DLL 1.000 intradía con lo no realizado (pausa), drawdown EOD 2.000 roto intradía, consistencia 30 %, 4 días, inactividad 7 días. Salida desde el 2-dic: sin meta fija, stop 20 que sigue al mejor precio a 20 pts y la mitad de los contratos se cierra a +20 ($100 por MES); el resto es runner (`trailingPts`, `parcialPts`). **Desde el 3-dic 5:40 am, A y B entran con 6 MES y en 5m cierran la mitad a +5 pts y el resto a +10; en 15m la mitad a +8 y el resto a +12** (`mitadPorTT`/`metaPorTT`) (stop 20 con trailing igual; `CONFIG.reglaAB`, no retroactivo); **Desde el día 2026-12-07, una re-entrada "15 +1" con la posición de A o B todavía abierta suma 2 MES con su propio stop 20 que sigue y take profit +6 (los dos juntos, sin mitad; una vez por posición; no en 5m)** (`CONFIG.extraReentrada`, también en el libro US500; estudio `scripts/estudio_extra_reentrada.js`: con TP +6, 5 de 5 en 19 días; en 5m perdía); Las entradas nuevas de C, desde ese mismo día, arrancan en 6 MES (editables) con TP +10 congelado en cada decisión (`CONFIG.cuentaC`, `d.metaPts`); desde la noche del 3-dic también la **mitad a +5** (`d.mitadPts`): antes nacía a +20 (`parcialPts`), más lejos que el TP, y nunca se usaba. **Desde la apertura de NY del 3-dic, las tres cuentas cierran todo 5 min antes de cada apertura (Asia 9:00 Tokio, Londres 8:00, NY 9:30, cada una en su zona) y no abren nada en esos 5 min** (`CONFIG.aperturas`, `ventanasApertura`; C tampoco puede aprobar ni entrar a mano en esa ventana). **Desde la noche del 6-dic (día 2026-12-07, 7:40 pm), tampoco abren nada en los primeros 15 min después de la apertura de Asia y de Londres** (`CONFIG.aperturas.espera`, `esperasApertura`). **Desde el día 2026-12-07 tampoco en la primera media hora de NY (9:30–10:00)** (`espera.minPor.NY` 30; A, B y US500 ya no tenían señales ahí: lo que cambia es C, que no puede aprobar ni entrar a mano). **Desde v208 (9-dic, Guillermo: *"hay una señal de compra a las 19:04... ¿no debería esperar hasta las 19:15?"*) las señales que caen en esas ventanas salen en gris** en MES 24h de Discord data y en `/mes.html`, con la bolsa en la etiqueta ("B5 +1 · Asia") y el porqué en la ayuda: la regla de precio no mira las ventanas, así que la señal existe, pero ninguna cuenta la toma (`senalesSesionMes` le pone `ventana` {bolsa, tipo antes/espera, desde, hasta} y pasaA/pasaB en false; `txtVentana` en las dos pantallas). Solo pantalla: la simulación ya las saltaba. De noche (18:30–09:30) A toma la señal 15m del MES con ATR 15m ≥ 12 y B la 5m con ATR 5m ≥ 6, sin 20–02 ni 08–09:30 (estudio de 8 noches, revisar con más datos; `CONFIG.noche`). **Cuenta D desde el 7-dic, 10:15 am** (`CONFIG.cuentaD`, modo `ciar`, `senalesCiar`; cuenta de seguimiento, excepción a la norma 2 autorizada por Guillermo): señal **Buy/Sell del CIAR v3** (Chandelier 1 × 2,5 con cierres) en velas de **5m del MES**, solo a favor de la tendencia de **15m** (EMA10 vs EMA20 en la última vela de 15m cerrada); 6 MES, **la mitad (3) se cierra a +7,5 y el resto a +15** (`mitadPts`, desde antes de su primera entrada; backtest: mismo total, 55 % de aciertos y peor racha −$2.650 en vez de −$3.885), **stop fijo 20** (`stopFijo`, no sigue ni pasa a la entrada), una posición a la vez, la señal contraria cierra la abierta y abre otra solo si pasa el filtro; día y noche con los horarios de A y B y las reglas de MFFU. Velas armadas por reloj (`t`) con las 3 sesiones previas de calentamiento. Backtest con velas de 5m del MES de Yahoo (verificadas contra dxLink, dif. media 0,06 pts), 7-oct → 7-dic: +$2.066 (oct→nov −$2.566, nov→dic +$4.632), 199 operaciones, 46 %, peor racha −$3.885. Color lima en el gráfico MES 24h. **Desde el 10-dic (v211) la cuenta D se llama D1 en pantalla** (el id interno sigue siendo `D`, para no perder lo guardado; `etiqueta` en `CUENTAS` y en `resumen()`) **y existe la cuenta D2** (Guillermo: *"hagamos un esquema D1 y D2, este se llamará D2 y empecemos a ejecutarla desde ya"*, jueves 1:10 pm, excepción a la norma 2 autorizada por él; `CONFIG.cuentaD2`, `cfg` de la cuenta en `CUENTAS`): señal Buy/Sell del CIAR en velas de **2m** del MES con Chandelier **50 × 4 con mechas** (`mechas`: máximo y mínimo de las mechas, no de los cierres), solo a favor de la tendencia de **15m** (EMA10/EMA20), **solo NY** (`soloNY`: entradas desde las 10:00 am —la espera de NY corta 9:30–10— hasta el plano), **6 MES, todo a +12, stop fijo 20**, la señal contraria cierra la abierta, y **tope diario de $900** (`limiteDiario` de la cuenta: lo cerrado + lo abierto del día; al tocarlo cierra con motivo «tope diario $900» y no abre más ese día; reemplaza al límite de 1.000 de MFFU solo en D2). **Desde v212 (10-dic, 1:25 pm; Guillermo: *"mantén la ganancia diaria máxima de 900 dólares y pérdida máxima de 900"*) también tope de ganancia de +$900** (`gananciaDiaria`, `precioSaldo` en `simularDia`): cuando lo cerrado + lo abierto llega a +$900 (antes que la meta) cierra con motivo «tope ganancia $900» (`res.techo`) y no abre más ese día; en D2 reemplaza al tope de +800 por consistencia que siguen usando A–D1. `senalesCiar` recibe la configuración de la cuenta. Estudio con velas de Yahoo (5m, 60 días; 2m, 4-nov → 10-dic; ~300.000 combinaciones en total, scripts en el scratchpad de la sesión): tomar también las entradas contra la tendencia empeoraba en todas las variantes (TP 5/10 y stops 4–10); la zona estable fue un CIAR lento (2m: 40–60 × 3,5–4,5 con mechas) en NY; con el tope, 70 operaciones en 5 semanas, 57 %, +$5.345, peor día −$900, peor caída −$1.620 (sin tope +$3.994 y peor día −$1.617). Muestra corta: es de seguimiento. Color turquesa en MES 24h (etiqueta «D2·2»; D1 sale «D1·5»). ⚠️ dxLink entrega como máximo 8.000 velas por pedido (2m ≈ 18 días); para backtests largos del MES sirve Yahoo `MES=F` (5m 60 días, 2m ~5 semanas). `DATA_DIR/fondeo_demo.json`, `/api/fondeo-demo*`. Plan en `01. Pipe\01. prueba de fondeo\PLAN_PRUEBA_FONDEO.md`


### D4 — D2 + reloj 90 + ADX 5m > 15 (19-dic-2026)

Pedido de Guillermo (sábado 19-dic): *"abramos una D3 y hagámosle seguimiento normal, no en sombra"* → al ver que la D3 vieja
(sombra) llevaba −$477 en 2 días: *"sí, arma la D4 y deja la D3 en sombra"*.

- **Regla**: D2 sin tocar + dos filtros de entrada sobre velas de 5m del MES (`cuentaD4.relojMin` 90, `adxMin` 15).
  Reloj = alguna vela de 5m cerrada en los últimos 90 min tuvo cruce de EMA 10/20 (EMAs sobre la serie 24 h). ADX = Wilder 14
  sobre velas de 5m de 9:30–16:00 solamente, encadenado entre días (así se midió en el estudio; con la serie 24 h el backtest
  daba +$13.413 en vez de +$19.003). La señal filtrada sigue cerrando la posición contraria; solo no abre.
- **Backtest** (Dukascopy USA500 1 min, 19-dic-2024 → 18-dic-2026, 6 MES, ±$890): D2 −$20.572 / 2.330 entradas / caída −$25.889
  → D4 +$19.003 / 1.307 entradas, 44 % aciertos, PF 1,12, caída −$6.570, 16 de 25 meses positivos, semestres +7.183 / +1.768 /
  +5.737 / +4.208, 8 evaluaciones MFFU aprobadas de 24. Con 10 contratos y −950/+890: +$20.829 pero peor mes −$5.296; se quedó en 6.
- **Lo que no se probó en vivo**: el estudio calculó reloj y ADX con el índice (Dukascopy); en vivo van sobre el MES (base ~+40 pts,
  mismo movimiento). Diciembre real: de 17 entradas de D2 solo 3 habrían pasado los dos filtros.
- Estudios: `01. prueba de fondeo/backtesting/` (`BACKTEST_LATERALES_Y_ADX_2026-12-19.md` §3–7, `INFORME_D2_RELOJ90_ADX15_2026-12-19.pdf`).

### D1 MNQ · CIAR-5 — la D1 en el Micro Nasdaq (programada el sábado 26-dic-2026, corre desde la sesión del lunes 28-dic)

- **Origen**: backtest de 2 años con datos reales de CME (Databento, 19-dic-2024 → 18-dic-2026) de las seis cuentas en MES (6 contratos) y
  en MNQ (3, el mismo riesgo en dólares con los puntos × 5). Solo D4 en MES (+$13.689) y D1 en MNQ (+$11.485) quedaron positivas. Se probó
  además la cuenta combinada D4 MES + D1 MNQ minuto a minuto con freno de 2 pérdidas (+$7.738). Guillermo eligió probar **solo D1 en MNQ** en
  la demo: *"programa solo la D1 en MNQ en cuenta demo a ver como nos va"*.
- **Cómo quedó**: un instrumento por cuenta (`instr` en `CUENTAS`) y lo que cambia por instrumento en `CONFIG.instrumentos`, que
  `simularDia` pone encima de `CONFIG` solo para esa cuenta. El colector `src/mes.js` sigue el MNQ en la misma conexión de dxLink. Todo lo
  demás de D1 no cambia (señal CIAR 5m a favor de 15m, horarios, noticias, topes ±890, reglas de MFFU).
- **La advertencia**: sin deslizamiento +$11.485 (15 de 25 meses positivos, 52 % de aciertos, factor 1,06); con $1 por contrato y lado
  −$8.318. Opera ~4,4 veces por día, así que el costo por operación decide. La demo no mide deslizamiento (llena al cierre de la vela).
- Tabla mes a mes: `01. prueba de fondeo/backtesting/BACKTEST_D4MES_D1MNQ_MINUTO_2026-12-26.md` (anexo).

**27-dic, noche — freno de 2 pérdidas seguidas en D2 y D4 (rige desde la sesión del lunes 28-dic).** Guillermo: *"estamos en un periodo
del spx que esta muy neutral...aqui las entradas alcistas o bajistas salen por stop de una manera muy facil"*. Se le propuso primero un
estudio de laterales para el sábado; contestó *"preparalo para ejecutarlo manana mismo"* y luego *"creo que este analisis ya lo
hicimos"*: no se rehízo. Lo que ya estaba: laterales de ~40–50 min, unos 3 por día, sobre todo de 12:00 a 15:30 (19-dic); los bots no
pierden por el lateral estrecho sino con tendencia débil (de ahí D4); con datos reales de CME solo D4 gana (+$13.689, 22-dic); y el
freno «2 pérdidas seguidas en el día → no abrir más» mejoró todo lo probado minuto a minuto (26-dic, $1 de deslizamiento por contrato y
lado: D4 sola −$6.563 → −$1.414, D1 MNQ sola −$8.318 → −$5.900). Ese freno quedó como análisis y no se había programado.
- **Semana real (21 al 28-dic)**: 58 operaciones de los bots, −$435; las que más perdían eran D2 (17 operaciones, 24 % de aciertos,
  −$1.071) y D4 (13, 31 %, −$688); por «señal contraria» salieron 21 con −$2.819. Con el freno sobre esas mismas operaciones (suma
  simple, sin volver a simular): D2 −$1.071 → −$485 (6 entradas menos, ahorro de $541 el 22 y $45 el 23), D4 −$688 → −$290 (4 menos);
  A, B, D1 y D1 MNQ igual (ninguna tuvo 2 pérdidas seguidas en un día). Total de los bots −$435 → +$549. Guillermo: *"si, prográmalo y
  súbelo"* (domingo; excepción a la norma 2).
- **Cómo quedó**: `frenoPerdidas: { seguidas: 2, desdeDia: '2026-12-28' }` en `cuentaD2` y `cuentaD4`. En `simularDia`, antes de abrir,
  `perdidasSeguidas()` cuenta las operaciones del día cerradas en pérdida seguidas desde la última (neto con la comisión; la mitad y el
  resto son una sola operación con `claveOperacion`; la que sigue abierta no cuenta). Con 2 la señal se salta con el motivo
  «freno: 2 pérdidas seguidas (no se abre más hoy)». Lo abierto sigue con su stop y su meta; la señal contraria igual cierra (el
  CIAR cierra antes de decidir si abre, así que el cierre que hace la segunda pérdida ya frena la entrada que venía con él). Una
  ganancia en medio reinicia la cuenta. D3 (sombra), D1, D1 MNQ, A, B y C no lo tienen. No es retroactivo: los backtests anteriores al
  28-dic no cambian. 4 pruebas en `pruebas.js` (§ freno de 2 pérdidas).
- **Lo que no se sabe**: el freno no se probó en D2 en el backtest de 2 años (solo D4 y D1 MNQ); la semana es una muestra chica.

### La fondeada: retiros simulados, tarjeta del libro y noticias T1 de 2027 (28-dic-2026)

Guillermo (28-dic, mediodía): *"el bot B que ya tiene aprobada la cuenta de fondeo, como se maneja el siguiente paso? imagino yo que se reinicia el contador y ahora ya no empezamos en el resultado que se obtuvo sino en cero? revisa bien para ver como gestionamos la segunda etapa"*. La revisión: B aprobó al cierre del 22-dic (+$3.199, más de 4 días operados, mejor día 27,8 % de la ganancia) y el programa ya la había pasado sola a fondeada: saldo de vuelta a $50.000 (lo ganado en la evaluación no se arrastra, como en MFFU, donde tampoco cuenta para el colchón), sin meta, consistencia ni días mínimos, y el drawdown se congela en $50.100 cuando el saldo llega a $52.100. En la fondeada llevaba +$59,70 (23 y 24-dic). Había dos fallas: (1) la regla de noticias T1 de la fondeada solo tenía las 4 de diciembre, así que desde el 1-ene B habría dejado de cerrar lo abierto antes de FOMC, empleo o CPI (el congelamiento general de noticias de 3 estrellas impide entrar, pero no cierra); (2) la tarjeta de B en el libro Futuros fondeo seguía con las barras de la evaluación («Meta de ganancia $60 / $3.000», días operados). Guillermo: *"ok, simulemos los retiros tambien"*.

- **Retiros simulados** (`CONFIG.retiros {desde: '2026-12-28', reparto: 0.9}`, en `cerrarDia`): ya fondeada, al cierre de cada día se retira todo lo que pase del colchón de $2.100 si llega al mínimo de $500 (la escala de la clase de Emerson: ganancia 2.600 → retira 500 · 3.100 → 1.000 · 5.100 → 3.000), uno por día (MFFU: cada 24 h); a Guillermo le llega el 90 %. Solo es posible con el saldo en $52.600 o más, y desde $52.100 el piso ya está congelado en inicial + 100: el retiro baja el saldo, no el piso. El día que aprueba no retira (el saldo se acaba de reiniciar). `resumen` agrega `retiros`, `retirado`, `retiradoNeto` y `dias[].retiro`. No retroactivo.
- **Pantallas**: en `/fondeo.html` la ganancia de la fondeada se muestra con lo retirado sumado (el retiro no es una pérdida), con una fila «Retirado (simulado)» y lo que te llega, el retiro del día junto a su P&L y en la curva (el saldo baja ese día). En la tarjeta de la cuenta en el libro Futuros fondeo (`tradier.html`), ya fondeada: «Próximo retiro (colchón + mínimo)» en vez de la meta, el drawdown, el piso (congelado, o en cuánto se congela) y lo retirado, sin consistencia ni días mínimos. Las reglas de `/fondeo.html` lo explican.
- **Noticias T1 de 2027** (`CONFIG.noticiasT1`, `noticiasT1Hasta: '2027-12-31'`): empleo y CPI del calendario oficial del BLS (8:30), FOMC del calendario de la Fed revisado el 12-nov-2026 (2 pm del segundo día; la reunión de estrategia del 26–27 de octubre no lleva decisión y no va) y minutas a las 2 pm tres semanas después de cada decisión (la Fed no las publica por adelantado: confirmarlas al acercarse). Pruebas en `pruebas.js` (§ la fondeada simula los retiros): todas caen en día de mercado, y la batería se pone roja cuando falten menos de 30 días para `noticiasT1Hasta`.
- Programado el 28-dic a mediodía; commit y push a las ~7 pm (Guillermo: *"commit y push"*).

### Autopsia de A (PB-15) y D2 (CIAR-2) y lo que salió de ella (28-dic-2026)

Guillermo (28-dic, noche): *"si se quemaron hagamos un informe de autopsia, analicemos que paso y planteame mejoras en cada estrategia. abramos una carpeta en el pc por cada estrategia"* y, ya con los informes, *"si a todo"* a seis propuestas (plan § 7b: autopsia y mejoras el mismo día, reapertura al siguiente). Las dos se quemaron el 28-dic: **A** a las 14:32 (venta de 6 MES a las 12:52 en 7.464,5 con $563,35 de colchón: la pérdida abierta lo igualó en 7.482,9, un minuto antes de su stop móvil en 7.483) y **D2** a las 10:04 (venta de 6 MES a las 10:02 en 7.449 con $136,40 de colchón: bastaban 4,5 pts; sin el piso, el stop de 20 pts se habría tocado a las 10:14, −$611,40). Informes con tablas por operación, gráficos y backtest de 2 años con datos de CME de Databento (19-dic-2024 → 18-dic-2026, cuenta MFFU completa con topes, piso y reinicio al quemar o aprobar; 49 variantes): `01. Pipe\01. prueba de fondeo\Estrategia A (PB-15)\QUEMA_A_2026-12-28.md/.pdf` y `Estrategia D2 (CIAR-2)\QUEMA_D2_2026-12-28.md/.pdf` (carpetas `datos/`, `graficos/`, `scripts/` con `tablas2.js`, `graficos.py`, `pdf.py`); el backtest vive en `backtesting/scripts/sim_quema.js` (ganó `sinHoras` y `topeFrac`) y `backtesting/resultados/quema_28dic/`.

**Hallazgos**
- **A pierde por geometría, no por un mal día.** Desde su mejor cierre (10-dic, $51.299,70) hizo 25 operaciones: 10 ganaron (40 %) +$2.076,20 y 15 perdieron −$4.076,20 (neto −$2.000); cinco stops móviles (−$2.247) se comieron más que lo que dejaron las 8 que llegaron a la meta (+$1.844). Una ganancia completa deja +$288,60 y una pérdida completa cuesta −$611,40: para quedar tablas hay que acertar 68 de cada 100 y A acierta 54. En 2 años: −$38.853 sin deslizamiento y −$50.121 con $1 por contrato y lado, los 4 semestres en rojo, 3 aprobadas de 40 intentos. De más de 25 versiones ninguna gana con costos reales (la menos mala, A + filtros de D4 + freno, −$21.531); la del mejor filtro de B entra tan poco (101 operaciones) que se quema por inactividad (0 de 57); cambiar la salida tampoco sirve (5 salidas, −$35.432 a −$44.833): el problema está en la entrada (señal 15/2 de pullback). B, de la misma familia, está fondeada y sin riesgo hoy, pero sus estudios de 2 años tampoco muestran ventaja clara: revisión aparte, sin apuro.
- **D2 murió por goteo.** Mejor cierre el 16-dic ($51.627,80) y desde ahí 7 sesiones seguidas en rojo, la mayoría por poco. 25 operaciones: 6 ganaron (24 %) +$1.476,60 y 19 perdieron −$3.476,60. La señal contraria se llevó 13 operaciones (−$2.030,70, ninguna ganadora; en 7 el precio no fue a favor más de 1,5 pts): el Chandelier de 2 min girando en un mercado de lado. En 2 años D2 como estaba da −$4.260 sin deslizamiento y −$37.221 con $1 (2.157 operaciones, 43 %); las horas de las 11 y de las 15 pierden fuerte los dos años (con $1: 11 h −$10.360 y −$6.788, 15 h −$6.740 y −$5.540). La mejor versión, **D2 + freno + sin entradas de 11:00 a 11:59 ni desde las 15:00**, da +$5.953 sin deslizamiento y −$8.557 con $1 (9/34 · 6/33 aprobadas): todavía pierde con costos reales, se opera para seguir midiendo. **El filtro de horas no habría salvado esta racha** (las operaciones de 11 y 15 h desde el mejor cierre fueron 7 y sumaron +$62,70): mejora los 2 años, no diciembre. Los filtros no se suman (solo quitar las 15 h empeora: −$23.779). D4 sigue siendo la mejor de la familia (+$12.431 / −$1.414).
- **D4 estaba al borde**: $499,10 de colchón, menos que un stop completo de 6 MES ($611,40). Opciones medidas: tope diario de ½ colchón +$10.404 / +$3.331 (aprobadas 6/21 · 6/23, el año 1 rojo sin deslizamiento) o tamaño según colchón +$6.264 / −$384.

**Decisiones («si a todo»; excepción a la norma 2 por la regla del 14-dic)**
1. **Vigilante del clic maestro reiniciado** (C plana): parado con `clic_maestro.STOP` y relanzado oculto el 28-dic a las 21:32 (PID 36088); ya trae la voz de noche y los cambios del 28-dic de `803ee8d`.
2. **A queda QUEMADA sin reabrir** (el tick salta las cuentas QUEMADA: no hizo falta código). Sigue visible con su historial.
3. **D2 se reabre con `POST /api/fondeo-demo/reiniciar {id:'D2'}` la noche del 28-dic, para la sesión del 29-dic.** El plan dice «al día siguiente, al empezar la sesión (6 pm ET)» y la sesión de MFFU del 29-dic empieza el lunes a las 6 pm; D2 opera solo en NY, así que no pierde ninguna entrada. Interpretado así el «martes a las 6 pm» de la propuesta; si Guillermo lo quería un día después, basta otro `reiniciar`. La vieja queda en `estado.archivo` (no la lee ninguna pantalla: su historial 10→28-dic sale de las tarjetas y de la bitácora; la copia está en `datos/` de la carpeta de la autopsia). Regla: `CONFIG.cuentaD2.sinEntradas = {horas: [11, 15], desdeDia: '2026-12-29'}`; `motivoHorario(D, fecha, finMs)` (pura, exportada, hora de NY de la entrada) la aplica en `senalesCiar` como un `filtro` más: la señal que no pasa cierra la contraria y no abre, y queda en `saltadas` con «horario: sin entradas a las 11 h».
4. **D4: tope diario de pérdida de ½ colchón, ya** (Guillermo no distinguió «ya» de «el viernes»: se tomó «ya», la opción recomendada, y se le avisó). `CONFIG.cuentaD4.topeColchon = {fraccion: 0.5, minimo: 100, desdeDia: '2026-12-29'}`; en `simularDia` el límite diario es `mín(890, máx(100, ½ × (saldo − piso)))` al abrir el día (mismo cálculo que `topeFrac` del backtest); la ganancia diaria (+890) no cambia. Al tocarlo se cierra todo y la cuenta se **pausa** (no se quema) mientras el colchón pase de $100; la salida dice «tope diario $249.55 (½ del colchón)». Medido con 6 MES comprados a las 10:06: colchón $499,10 → cierra en −$249,55 (el 28-dic, sin la regla, la misma operación quema la cuenta en −$499,10); colchón $150 → tope $100; colchón $45,10 → manda el piso de MFFU (quema); colchón $2.000 → rige el 890 y sale por el stop (−$611,40).
5. **Señales de noche del MNQ** (15/2 y 5/2, primera de cada tanda en Asia y Londres) con voz y ntfy como las del MES: `senalesSesionMes(fecha, raiz)` calcula las del MNQ sobre sus propias velas (sin señales de día del SPX ni filtros de A y B), `cicloSenalesNoche` recorre MES y MNQ por separado (una falla no calla al otro), claves `…|noche|MNQ|…`, audios `senal_mnq_{alcista,bajista}_{quince,cinco}.wav` («Treid alcista en MNQ. Señal quince dos.»; es-CO-GonzaloNeural −18 %, pausa 0,45 s, volumen 1,6; Whisper la transcribe bien con la sigla letra por letra, que se prefirió a «eme ene cu»). Con las velas de producción, la sesión del 29-dic habría avisado 4 hasta las 21:14: 19:44 5/2 C, 20:18 5/2 V, 21:02 15/2 C y 21:14 5/2 V. El vigilante no necesitó cambios (lee el audio por nombre).
6. **Tablas de `/fondeo.html`** (sw v312, solo pantalla): la fecha de la columna «Día» va corta (28-dic; la completa al pasar el mouse), la fase abreviada (eval. / fond.) y las notas del día (en curso, quemada, límite, retiro) en una segunda línea chica; las etiquetas (EN STOP, EVALUACIÓN, QUEMADA) y el botón STOP bajan debajo del nombre cuando no caben. 9 cambios, probados con fotos a 1166 px y 390 px (`.tabDias .notaDia`, `.titulo .marcas`, `fCorta`).

**Bug encontrado al preparar el reinicio.** `reiniciar(id)` abría la cuenta nueva con `cal.fechaET()` (fecha de calendario) como `inicio`; el tick simula cada día de mercado desde `inicio` hasta hoy, así que reiniciar de noche (28-dic ya cerrado) le habría repetido a la cuenta nueva el día entero que quemó a la vieja (en D2, la venta de las 10:02). Ahora usa `sesionAhora().dia` (de noche, la sesión que ya empezó: 29-dic). Nunca se había usado en producción.

**Pruebas** (`scripts/pruebas.js`, sección «tras las quemas del 28-dic» y avisos de noche): configuración de las tres reglas y que ninguna otra cuenta las tenga; horario de D2 en sus bordes (11:00, 11:59, 10:59, 12:00, 14:59, 15:00) y no retroactivo; que la señal filtrada entre por `saltadas`; tope de ½ colchón en sus cinco casos y no retroactivo; `reiniciar` por sesión, archivo, estado en vivo y id inexistente; avisos del MNQ (frase, clave, audio y que las claves del MES y del MNQ no se pisen).

## Archivos clave — `scripts/clic_maestro.py` + `/api/maestro/*`

**Clic maestro (10-dic-2026, v216; Guillermo: *"con el click de entrada de la prueba de fondeo quiero que se ejecuten 3 cosas"*, *"trading view es el sitio donde ejecutamos... la salida va con los criterios de C... si hago algún cambio de tp o sl en tv debería reflejarse en C"*)**. El clic es una entrada de MES en **TradingView** (hoy Paper Trading; después la cuenta de MFFU — **antes de usarlo ahí, confirmar que MFFU permite que un programa ponga órdenes**). El vigilante del PC (`python scripts/clic_maestro.py`; clave `TRADIER_CLIC_TOKEN` del `.env` del bot de Polymarket = `CLIC_TOKEN` de Railway; parar con `scripts/clic_maestro.STOP`; log `scripts/clic_maestro.log`) lee cada segundo, por CDP en el puerto 9223, la posición y las órdenes de `CME_MINI:MES…` del bróker de TradingView (`TradingViewApi.trading().activeBroker()`), y: **posición nueva** → `POST /api/maestro/evento {tipo:'abrir', lado, contratos, precio}` registra la entrada en la **cuenta C** al precio del fill de TV (`entradaManual`/`decidir` aceptan `precioTv` y `origen:'tv'`; la operación lleva `origen` y en Discord data, `/mes.html` y `/fondeo.html` sale **"TV"** en vez de "M") y, en paralelo, abre el **vertical 0DTE del SPX** (`clicReal.abrirMaestro`: el preview de siempre, variante **ATM**, crédito o débito según el motor, **dry-run fijo**, sin ventana de confirmación, un reintento si se recotiza; **solo 9:31–15:15 ET**; salida propia cada 3 s en `vigilarMaestro`: **TP $55** de P&L neto o **stop 75 % de la prima**, seguro 15:30; **sigue aunque se cierre el MES**); con los niveles que devuelve (stop 20, mitad +5 por la mitad de los contratos, TP +10) pone en TV el bracket de la posición (`editPositionBrackets`) y una límite por la mitad. **Niveles**: lo que Guillermo mueva en TV va a C (`{tipo:'ajustar'}`); lo que mueva C (el stop que sigue, arrastres en Discord data) va a TV (`fondeoDemo.abiertasTv()`). **Plano en TV** → `{tipo:'cerrar', fills}` cierra C si seguía abierta y guarda las ejecuciones reales de TV. **Discord data / ntfy → TV**: con el vigilante vivo (latido < 20 s), aprobar o entrar a mano en `POST /api/fondeo-demo/decision` ya no registra C ahí: encola la orden (`maestro.pedir`) y el vigilante la pone a mercado en TV; es el fill de TV el que registra todo (`aTV:false` lo evita). ⚠️ El Paper Trading **no acepta el continuo** `MES1!`: hace falta el contrato (`MESH2027` hasta el cambio de marzo; el vigilante lo toma de la posición o del gráfico, o `MAESTRO_SIMBOLO_ORDEN`). Al arrancar, una posición ya abierta no se toma como entrada nueva. Registro `DATA_DIR/clic_maestro.json`; `GET /api/maestro/estado` y `GET /api/maestro/registro`. **Hoja «3 en 1»** de la Bitácora Futuros (Guillermo: *"una hoja que se llame 3 en 1, donde llevemos el registro de las 3 estrategias y hacerles seguimiento"*): cada clic con sus tres patas —MES en TV (fills reales, comisión $1,90), cuenta C y vertical— y el acumulado de cada una. Probado el 10-dic en Paper Trading (orden a mercado, bracket, límite, moverlos, cancelar y cerrar) y en local (C registrada en 67 ms). **Pruebas del 10-dic (3:48–3:56 pm, Paper Trading)**: funcionaron las tres patas (venta de 1 MES: MES +$24, C +$18, vertical Bear Put 7060/7070 +$83 por TP, abierto en 32,9 s). Durante la prueba se quitó el tope de +800 para las entradas de TV y la ventana del vertical («activa todo por ahora») y **el mismo día se volvió a como estaba** (Guillermo: *"dejemos todo como estaba antes de las pruebas"*): C con todas sus reglas y el vertical solo 9:31–15:15 (`MAESTRO.prueba` apagado; `MAESTRO_PRUEBA=1` o `POST /api/maestro/prueba {activo:true}` lo prende). Las entradas de prueba se borraron de la estadística (C excluidas, registro 3 en 1 y verticales demo; arreglo de una vez en server.js). Quedó el arreglo de que C solo conserva **una** posición nacida en TV (al entrar otra, las viejas se anulan; `abiertasTv()` devuelve la más reciente primero). **Opciones con el mismo TP y stop del MES (10-dic, noche; Guillermo: *"no vamos a tener 2 tp y 2 sl, solo 1 y 1 y con esas administraremos ambas entradas... si cierro MES, puede seguirse gestionando OPCIONES y viceversa"*, *"si el precio toca la línea de TP o SL de opciones se cierra... de una"*)**: se quitaron el TP de $55 y el stop del 75 % del vertical (`MAESTRO.tpUsd/slPct` en null). El vigilante manda a la Bitácora el TP y el stop que ve en TV (`{tipo:'niveles', tp, sl, lado}` → `clicReal.nivelesMaestro`; si el vertical aún no abrió quedan pendientes 2 min) y `vigilarMaestro` (cada 2 s, precio de `mes.ultima()` de ≤ 3 min) **cierra el vertical cuando el MES toca cualquiera de los dos** (motivo `TP_LINEA_TV` / `SL_LINEA_TV`, guarda `maestro.toque`); el seguro de las 15:30 sigue. Mientras el MES está abierto, junto a cada línea del bracket va una etiqueta punteada con lo que valdría el vertical en ese precio («OPC TP ≈ +$62 (+41 %)»); al quedar plano el MES, en su lugar quedan **dos líneas de opciones gruesas y arrastrables** en el mismo precio (moverlas cambia los niveles). **Tablero de opciones** en TV como el de octubre (HTML arrastrable, posición en `localStorage`): estructura, entrada, P&L ahora y al natural, estimado en el TP y en el stop, delta, minutos, estado del MES y botón **CERRAR OPCIONES** (`POST /api/maestro/cerrar-opciones`, motivo `CIERRE_MANUAL_TV`); al cerrarse muestra el resultado 15 min. Solo verticales. Nada de esto se dibuja en Discord data. El estimado es `src/estimar_vertical.js` (Black-Scholes con la IV de las patas hasta las 16:00 ET, anclado al P&L de ahora, comisión $6,88 por contrato; el MES se pasa al SPX con la base MES − SPX del momento), servido por `GET /api/maestro/opciones?tp=&sl=`. Las rutas `/api/maestro/evento`, `/cerrar-opciones` y `/prueba` pasan por la puerta con su `x-clic-token` (`CON_CLAVE_PROPIA` en `src/puerta.js`). **Vela de entrada en fucsia en TV** (Guillermo: *"en MES, marca también en fucsia la vela en la que entramos... ponerla dentro de la vela, no afuera... inclúyelo en CIAR"*): la pinta el **CIAR v3, versión 2 del script** (`USER;0337e3a671fa4f179cc58e8c62defb65`, guardada el 10-dic por `pine-facade/save/next/<id>` desde la página de TV): al final del código original se agregó el input «Entradas TV» (`in_15`, texto `hora_ms:precio:lado` separado por comas) y un `plotcandle` fucsia que, en la vela de cada entrada, va del extremo (mínimo si es compra, máximo si es venta) al precio de entrada, como en Discord data; vacío no dibuja nada. **Versión 3 (el mismo 10-dic; Guillermo: *"en 2 minutos... veo un pedazo de vela, una rayita y luego otro pedazo, como dos vagones de un tren... la vela debe ser completa y pintada de 2 colores"*)**: la parte fucsia copia la forma de la vela (cuerpo grueso solo donde la vela tiene cuerpo, mecha fina donde tiene mecha; si la entrada cae en la mecha, el cuerpo fucsia es una rayita en el precio de entrada); en la v2 el tramo fucsia salía siempre como cuerpo. ⚠️ Para que una instancia tome una versión nueva hay que insertar pidiendo la versión (`createStudyInserter({type:'pine', pineId, pineVersion:'3.0'})`): sin `pineVersion` TV inserta la que tiene en caché. El vigilante escribe ese campo en cada gráfico de MES con las entradas de las últimas 20 h (registro 3 en 1, `abierto` y `precio`; la del clic, en el acto con el fill). Solo las dos instancias del MES pasaron a la versión nueva (se insertó la nueva, se le copiaron inputs y estilos de la vieja y se pasó al frente); las de las otras pestañas siguen en la 1.0. La primera versión con rectángulos se descartó (TV ajusta los puntos a vela y la caja quedaba corrida). `tradingview/ciar_v3_alejandro.pine` ya trae ese agregado al final. **Señales de Discord data en TV (11-dic; Guillermo: *"quiero ver las señales de entrada en 5 min y 15 min en TV que se generan en discord data... pásalas a CIAR y me dejas opción de ajustar colores, tamaños, etc."*)**: el CIAR v3 suma al final el bloque «Señales Discord data» (input «Señales DD», con colores por temporalidad y lado, gris para las que ninguna cuenta toma, forma, tamaño y texto); el clic maestro (`senales`, cada 30 s) le escribe `hora_ms:lado:tt:vale` de cada señal de `/api/mes` (sin las maduras) en cada gráfico de MES de **todas** las pestañas (`_eval_todas`; la del bróker no siempre es la de los gráficos) y, si cambió algo, guarda el layout (`saveChartToServer`) para que el celular lo vea (el autoguardado está apagado). Lo mismo para la vela de entrada. El tablero de opciones ya no puede quedar con el título fuera de la pantalla (`fijar`). Respaldo de la versión anterior del Pine: `tradingview/ciar_v3_alejandro_respaldo_2026-12-11.pine` (no versionado). **Aviso si pierde TradingView (13-dic; Guillermo abrió un MES en TV y no llegó a C: TradingView se había reabierto el 12-dic, 6:48 pm, sin `--remote-debugging-port=9223` y el vigilante pasó un día ciego y callado, con una traza cada 0,4 s que llevó el log a 378 MB; *"tienes que ser más proactivo... adelántame el error"*)**: a los 2 min sin TradingView (puerto rechazado o sin bróker) manda un ntfy de prioridad 5 «Clic maestro SIN TradingView» y otro al volver (`sin_tv`/`con_tv`); la traza se escribe una vez por error distinto. Arreglo: reabrir TradingView con `TradingView.exe --remote-debugging-port=9223`; al reconectar, una posición abierta mientras estaba ciego se registra en C como entrada nueva (precio del fill, hora de la reconexión) y le pone el bracket de C (TP +10 / stop 20 / mitad +5). **Hora del fill (13-dic; Guillermo: *"la entrada manual fue a las 19:28, en tv la está marcando más tarde"*)**: C fechaba la entrada de TV con la hora en que el vigilante la veía (ese día, 19:34 en vez de 19:28). Ahora el vigilante busca la última ejecución del lado de la posición en TV (`hora_fill`) y la manda en `{tipo:'abrir', t}`; al arrancar con una posición ya abierta manda `{tipo:'hora', lado, t}`. `fondeoDemo.corregirHoraTv` mueve el minuto de entrada (`at`, y `fin` si es manual) de la entrada de TV abierta de ese lado, guarda `horaCorregida {de}` y recalcula; el registro 3 en 1 toma esa hora en `abierto` (vela fucsia en TV). **Cierre desde Discord data / ntfy → TV (13-dic, v232; Guillermo: *"hice el cierre en discord data y vi que en tv seguía abierto"*)**: hasta ese día solo las entradas viajaban a TradingView; cerrar en Discord data, `/mes.html` o `/fondeo.html` cerraba C y dejaba la posición viva en TV. Ahora, con el vigilante vivo y si la entrada nació en TV, `POST /api/fondeo-demo/decision {decision:'cerrar'}` no cierra C: encola `maestro.pedir({accion:'cerrar'})`, el vigilante cierra la posición en TV (`cerrar_posicion`: `closePosition` del bróker, que quita el bracket; si falla, a mercado al revés) y el plano de TV cierra C al precio real de esa ejecución (`{tipo:'cerrar', fills}`). Si TV ya estaba plano, cierra C igual. La respuesta trae `cierreTV: true` y el botón dice «cerrando en TV…». Sin vigilante, como antes. Pendiente: la prueba completa en horario de NY midiendo segundos. **C cerró sola y TV siguió abierta (16-dic; Guillermo: *"revisa la posición que tengo abierta en bitácora futuros MES... no la veo en la hoja de discord data"*, *"ajusta la estadística del día de hoy y pon a contar el trade de 1027"*)**: a las 12:46:51 ET el clic maestro compró 6 MES a 7.016,25. A las 13:00 la cuenta C llegó al tope diario de −$890 (−$496,20 cerrado + −$393,80 de esa compra) y la cerró en la simulación, pero **ese cierre no viajaba a TradingView**: el vigilante solo copiaba a TV los cierres pedidos por Guillermo (TV, Discord data, ntfy). En TV la posición siguió; a las 13:11:41 Guillermo sumó a mano 6 MES a 7.008,75 (12 a 7.012,50 de promedio), que C tampoco recibió (el vigilante solo miraba si cambiaba el lado, no la cantidad), y a las 13:47:45 cerró los 12 a 7.030: **+$1.027,20** reales. Ese día la bitácora decía tres cosas distintas: C −$393,80 (día −$890), «3 en 1» +$813,60 (medía los 12 contra 7.016,25) y TV +$1.027,20. Arreglos: (1) **`CONFIG.correccionesTv`** pone en C los fills reales de ese día: la compra de las 12:47 queda `fija` (solo la cierra su cierre real, ni el tope ni el stop ni la meta) y se crea la pata agregada; las dos van como una sola operación de 12 MES (`suma` en `agrupar_trades.js`, con la entrada promedio). Día de C: de −$890 a **+$531**, y los topes de ±$890 siguen rigiendo el resto del día (decisión de Guillermo: *"mantenemos nuevamente la regla de máxima ganancia y máxima pérdida del día"*). (2) **«3 en 1»** mide la pata MES con los fills reales (`resultadoMesTv`: entrada = promedio de las compras, solo fills desde la apertura de la fila, comisión por contrato cerrado; se toma el último tramo en que la posición de TV va de 0 a 0, porque el fill puede ser anterior a la hora con que se registró la fila). (3) **Vigilante**: si la posición de TV **crece** del mismo lado, manda `{tipo:'agregar'}` y C suma esos contratos como otra pata de la misma operación (`agregarTv`: precio del fill, sin mitad, stop y TP de la entrada original; los ajustes de stop y TP van a todas las patas, la mitad solo a la original); y si **C cerró sola** (tope, stop o meta) y TV sigue con la posición 20 s después, la cierra en TV y avisa por ntfy (solo si la Bitácora ya la había visto abierta y tiene C simulada, `cVivo` en el latido: tras un despliegue la lista llega vacía unos segundos)

**27-dic — la voz de las entradas de B se callaba sin TradingView.** `voz_bot_b` corría dentro de `vuelta()` después de leer TradingView: si TV no contestaba (abierto sin el puerto 9223) o faltaba el bróker elegido (REAL sin Tradovate conectado), `vuelta()` volvía antes y nadie revisaba las entradas de B. El 24-dic desde las 10:25 (REAL elegido sin Tradovate) no sonaron en el PC las entradas de B de las 11:12 y las 12:18; del viernes 25 a las 19:51 al domingo 27 a las 18:13, TradingView estuvo abierto sin el puerto (el vigilante anotaba cada minuto «no pude leer las ejecuciones de Tradovate» y Discord data mostraba «sin vigilante»). Los ntfy al celular sí salieron: los manda el servidor. Arreglo: `voz_bot_b` va al principio de `vuelta()`, con su propio intento. Prueba silenciosa con TV caído (`leer()` lanzando) y `PlaySound` simulado: la entrada nueva suena una vez y no se repite. TradingView se reabrió con el puerto 9223 a las 18:13 y el vigilante se reinició con el código nuevo a las 18:23.

**28-dic — el cuadro OPCIONES dice «Si cierras ya» con un rango.** Guillermo vio en el cuadro que el vigilante dibuja en TradingView
junto al MES dos números distintos, «P&L ahora» y «Si cierras ya», y preguntó la diferencia: el primero es a mitad de precio (como el
P/L de TastyTrade, mediana de 20 s) y el segundo al natural (cerrar ya cruzando el bid/ask de las dos patas), los dos con comisiones de
ida y vuelta (`src/clic_real.js`, `valorEstable`/`neto`). Guillermo: *"pongamos: si cierras ya y pongamos un rango, es decir 2 valores
30 - 40 asi se que el cierre estaria entre esos dos valores"*. Ahora va una sola fila «Si cierras ya  +$30 a +$40» (`rango_cierre` en
`scripts/clic_maestro.py`: el menor y el mayor de los dos; verde si los dos ganan, rojo si los dos pierden, amarillo si uno de cada
lado); el % del P&L salió del cuadro. El cierre real cae entre ambos porque la escalera de salida empieza cerca del medio y baja hacia
el natural (más rápido en un stop o en el cierre de las 15:30). Solo el vigilante: el servidor no cambia. Reiniciado a las 11:11 ET con
C sin abiertas (`scripts/clic_maestro.STOP`, borrar el STOP y `pythonw scripts\clic_maestro.py` desde el repo).

**28-dic, mediodía — el botón «CERRAR OPCIONES» pide dos clics.** A las 11:46:53 ET Guillermo compró 3 MES; el vertical (Bull Call
Spread 7390/7400, débito 6,65) abrió a las 11:47:11 y a las 11:47:20 el vigilante recibió un clic en «CERRAR OPCIONES»: cerró a 6,50,
−$21,88 en la demo, 9 segundos después de abrir. Guillermo preguntó por qué no se activó la opción. El botón solo se activa con un
clic de mouse (`window.__mCerrarOpc`, que pone el `click` del cuadro y recoge `boton_cerrar`), y el cuadro aparece de golpe donde se
dejó la última vez (`localStorage.maestroOpcPos`, ese día x 537 · y 467 en una ventana de 1280 × 685: abajo al centro del gráfico,
donde se trabaja con el precio y las órdenes): el clic llegó entre 3 y 8 s después de que apareció. Guillermo: *"hagamos el cambio"*.
Ahora el primer clic pone el botón en «¿CERRAR? clic otra vez» (naranja) por 5 s y solo un segundo clic, desde medio segundo después,
cierra; los clics de los primeros 3 s desde que aparece el botón no cuentan, y mientras dice «CERRANDO…» (15 s) tampoco. El estado
(`btnDesde`, `armado`, `cerrando`) va en el `dataset` del cuadro y no del botón, porque el botón se redibuja cada vez que cambian los
números (`pintarBoton` lo repinta después de cada `innerHTML`); el cuadro lleva `data-v="2"` y uno de la versión vieja, que traía el
clic único en sus `listeners`, se borra y se rehace. Probado en un Chrome aparte (puppeteer del gamma_daemon, página local), sin tocar
TradingView: 13 de 13 (clic temprano, armado, doble clic rápido, redibujo con números nuevos, vuelta a los 5 s, cierre con dos clics,
marca recogida una sola vez, clic durante «CERRANDO…», vertical nuevo y cuadro borrado). El vigilante se reinició con C plana 60 s seguidos.

**28-dic, tarde — lo que se borra en TradingView se quita también en C, la mitad mide lo mismo en los dos lados y cada orden de salida dice cuánto da.** Guillermo: *"borro el tp de mitad de contratos en tv y en discord data siguen apareciendo... en tv cambio la cantidad de contratos del limit y después vuelve y me pone la cantidad original"*. Ese día borró la mitad en TV en las dos operaciones (11:47:06 y 12:14:02) y C la siguió teniendo: en la de las 11:46, C anotó una mitad de 2 contratos a +5 que nunca pasó (C +$63,05 contra Tradovate +$50,61; los 3 salieron a 7.465,50). Con 3 contratos, además, el servidor le pedía a TV 1 en la mitad y 2 en el TP (`Math.floor`), mientras C cierra 2 en la mitad y deja 1 (regla del 1-dic). Y si se borraba el TP en TV, C lo conservaba: al llegar el precio ahí, C se cerraba sola y a los 20 s el vigilante cerraba la posición real. El cambio de cantidad del TP nunca llegó a Tradovate: en el registro de TV esa orden no tiene modificación ni rechazo (lo más probable, que TV descartara la edición antes de enviarla). Después: *"me marca sl y tp como ordenes limit, no problem, lo que no veo es cuanto es la perdida potencial o ganancia potencial, que si lo veo cuando la posicion es un tp o sl normal en tv"*. A la propuesta de las tres cosas más las cifras, Guillermo: *"ok"*.

- **Borradas** (`revisar_borradas`; `estado_orden` pregunta por id: 1 = cancelada, 2 = llena; solo con el stop vivo, porque sin stop la posición se está cerrando y Tradovate cancela las demás solo): mitad cancelada → `{tipo:'ajustar', quitarMitad:true}` → `ajustar` guarda el ajuste y `simularDia` deja la entrada sin mitad (`sinMitad`; Discord data dice «(sin mitad)»): desde el minuto siguiente el TP o el stop cierran todos los contratos. Con Tradovate el TP de TV pasa a cubrir todos (`tp_por_todo`: le cambia la cantidad y, si TV no la cambia, la cancela y pone otra igual por todos). TP cancelado (con Tradovate) → `{tipo:'ajustar', meta:null}`: C sin TP, sale con el stop o a mano, y cuenta como movido a mano (`tp_mano`). Lo que cancela el propio vigilante antes de cerrar no cuenta como borrado.
- **Mitad del mismo tamaño**: `mitadContratos = Math.ceil(contratos × parcialFrac)` en `/api/maestro/evento` (con 3, 2 en la mitad y 1 en el TP; con 6 no cambia).
- **Cifras junto a las órdenes**: TV solo muestra ese P&L en los brackets, y con Tradovate el stop, la mitad y el TP son órdenes sueltas (desde el 21-dic). `etiquetas_mes` (`JS_ETIQ_MES`) escribe junto a cada orden de salida del MES «MES · SL 3 → −$306», «MES · ½ 2 → +$46», «MES · TP 1 → +$48», desde el precio promedio y con la comisión estimada de 0,94 por contrato y lado, en todos los gráficos de MES de la pestaña: una línea horizontal transparente, bloqueada y que no se guarda en la plantilla, con el texto a la derecha y debajo de la línea (las OPC van arriba). En Paper solo la mitad (TV ya muestra la de sus brackets). Se redibuja si algo cambió o cada 30 s, y se borra al quedar plano.
- Pruebas: `scripts/pruebas_clic_maestro.py` (mitad y TP borrados, TP por todos y etiquetas) y la sección del clic maestro en `pruebas.js`, que también corre la de Python. Commit y push el 28-dic a las ~7 pm (Guillermo: *"commit y push"*). ⚠️ El vigilante que corre desde las 12:09 ET no tiene esto (el archivo cambió a la 1:05 pm): entra al reiniciarlo con C plana.

## Archivos clave — `src/mes.js` + `public/mes.html`

**MES minuto a minuto** (2026-12-01): velas de 1 min del futuro MES (contrato vigente; cambio de CME = jueves 8 días antes del vencimiento, dic-26 → mar-27 el 10-dic), de día y de noche, por dxLink de TastyTrade → `DATA_DIR/mes/<CONTRATO>.json` (dxLink guarda solo ~6 días). Día de sesión = el de MFFU (6 pm de la víspera → 5 pm); "minuto de sesión" = desde las 6 pm. La prueba de fondeo se mide con este precio (las señales de Discord siguen calculándose sobre el SPX). `GET /api/mes`, página `/mes.html` (señales de Discord de 9:30 a 4 pm, señales de precio y EMAs del MES de 6:30 pm a 9:30 am, muros corridos por la base). Desde el 4-dic (v175), en el celular (≤ 720 px) las capas de `/mes.html` quedan detrás del botón **☰ Capas**, como en Discord data (`mes_movCapas` en localStorage). Desde v176 la escala vertical de `/mes.html` y de MES 24h en Discord data incluye siempre entrada, stop, take profit y mitad de las posiciones abiertas de C (`nivelesC` en el `autoscaleInfoProvider`): en el celular el gráfico es bajo y el take profit quedaba fuera de la vista (Guillermo, 4-dic, con una venta abierta). Desde v177: en Discord data las marcas de las entradas (C fucsia, A y B) se dibujan al final, encima de las etiquetas de nivel (`marcasArriba`), en el celular hay espacio a la derecha (`rightOffset` 12 en Discord data; 30 % del ancho en `/mes.html`) para que los rótulos de las líneas no tapen las últimas velas, y las líneas de C en MES 24h restan la base del eje (`baseVista()`), no la de la cuenta: el stop 7340 se veía como 7340,88. Desde v182 la cabecera de Discord data muestra, junto al ^SPX y en las dos vistas, un cuadro **MES** (contrato, último precio y cambio contra el cierre de la sesión anterior; gris y "cerrado" si el último minuto tiene más de 5 min), de `GET /api/mes/ultimo` (liviano, cada 15 s; `/api/mes` pesa ~370 KB). Apagar con `MES_APAGADO=1`

**27-dic — la renovación de la clave dejó ciego al colector.** `start()` cerraba la conexión de dxLink cada 12 h (`setInterval(() => ws.close(), 12 h)`) y `conectar()` pedía la clave nueva después de cerrar. El domingo 27-dic la conexión se cerró a las 11:48:12 UTC y a las 23:48:12 UTC (18:48:12 ET, código 1005 = cierre propio); en el segundo cierre la API de TastyTrade estaba caída (HTTP 503 desde su borde en `/`, `/api-quote-tokens`, `/oauth/token` y `/sessions`, medido desde Railway y desde el PC) y el colector no pudo volver: 69 intentos a las 19:2x ET. Discord data, `/mes.html` y las cuentas de fondeo quedaron sin MES ni MNQ desde las 18:48, y el push de c504ca2 se frenó porque las pruebas `--local` leen la cuenta de TastyTrade (la curva sin capital y `/report` en 500). La clave de cotizaciones dura 24 h: sin el corte, lo más probable es que la conexión hubiera seguido (no se pudo comprobar: la dirección de dxLink la entrega `/api-quote-tokens` y la documentada, `tasty-openapi-ws.dxfeed.com`, ya no resuelve). Arreglo (Guillermo: *"si"*): `renovar()` pide la clave primero y solo con ella corta; si falla, sigue con la conexión y reintenta cada 5 min (`renovacionPendiente`); `claveParaConectar()` usa la clave anterior si TastyTrade no responde y tiene menos de 23 h (`claveAnterior`, y programa la renovación); una clave que dxLink rechaza (más de 3 AUTH) se descarta; `velasPeriodo` usa la misma clave. La clave vive en memoria y nunca sale en `/api/mes` (solo `claveDe`). Pruebas: 7 en `pruebas.js` (656 → 663) y una de punta a punta contra un dxLink falso en localhost (clave anterior buena: conecta y recibe velas; clave rechazada: 3 AUTH, se descarta y cierra).

**27-dic — respaldo del MES desde Yahoo.** Con TastyTrade todavía caído a las 19:53 ET (132 intentos del colector), Guillermo seguía viendo Discord data atrasado y pidió el respaldo de Yahoo (*"hagámoslo"*). Medido antes de armarlo: `MES=F` y `MNQ=F` de Yahoo llegan con **10 min de atraso** (a las 19:56 la última vela era la de las 19:46) y sin volumen por minuto; TradingView tenía el MES en vivo (gráficos de 2 y 5 min, ninguno de 1 min). El servidor ya tenía la entrada `POST /api/mes/velas` (respaldo del 1-dic, firma HMAC con `TT_CLIENT_SECRET`); el `scripts/mes_respaldo.js` de entonces usaba dxLink desde el PC y también dependía de TastyTrade. `scripts/mes_respaldo_yahoo.js` corre en el PC, revisa cada 60 s `/api/mes` y, mientras el colector no esté conectado, manda las velas de Yahoo posteriores a la última que tenía el servidor al arrancar (nunca pisa las de dxLink); con el colector conectado dos vueltas seguidas se detiene solo. Arrancó a las 19:58 ET: 61 velas del MES y 61 del MNQ (18:49 → 19:48). Ninguna cuenta abrió nada.

**28-dic, mañana — el respaldo lee primero TradingView, y suma el SPX.** TastyTrade seguía caído a las 7:18 ET (su página de estado:
*"tastytrade is down for maintenance"*, caída total desde el 27-dic a las 6:27 pm; el cliente de TastyTrade de este PC también recibía 503 al pedir la clave). Guillermo: *"porque no
tomamos la informacion demo de trading view....ahi los datos estan en linea"* (y *"o de tradovate"*: su API se paga aparte y MFFU tendría
que permitirla; TradingView ya muestra los mismos datos de CME). Medido: TradingView tenía el MES y el MNQ en tiempo real (a las 7:21:58
la vela de las 7:21) contra Yahoo 10 min atrás; ya había un gráfico del MNQ a 1 minuto, del MES solo a 2 y 15. Y apareció algo peor:
las velas de 1 min del SPX (las de las señales de día de A y B y del gráfico SPX de Discord data) salen solo de HIRO por dxLink
(`velasDe` → `hiro.serie().velas`, `cargarVelas` también es dxLink), sin ningún respaldo. Guillermo: *"hazlo ya"*.
- **Script del PC** (`scripts/mes_respaldo_yahoo.js`, el nombre se queda): cada vuelta lee por CDP (puerto 9223, solo lectura:
  `Runtime.evaluate` sobre `TradingViewApi.chart(i)…mainSeries().bars()`) las velas de todo gráfico a 1 minuto de las pestañas de
  TradingView; para MES/MNQ usa las de un gráfico de `CME_MINI:MES…`/`MNQ…` (contrato o continuo) y si no hay, Yahoo (y entonces solo lo
  posterior a la última vela del servidor, para no pisar con Yahoo minutos que llegaron de TradingView con volumen). El SPX
  (`TVC|SP|CBOE|SPCFD:SPX` a 1 minuto, si no `^GSPC` de Yahoo, que en el índice va casi al segundo) se manda de 9:31 a 16:20 ET a
  `POST /api/hiro/velas`. En el log queda la fuente de cada uno cuando cambia.
- **Servidor**: `firmaRespaldo(req)` (la firma HMAC que ya tenía `/api/mes/velas`) para las dos entradas; `/api/hiro/velas` (solo
  `SPX`) → `Hiro.ingerirRespaldo`: solo sin dxLink, solo minutos en punto del día en curso de 9:30 a 16:15, descarta precios a más de
  5 % de la referencia, guarda el día (`guardar`) y deja `estado.respaldo` en `/api/hiro`. Al volver dxLink, HIRO pide las velas desde
  las 9:30 y pisa estas.
- **Pruebas**: 3 de HIRO en `pruebas.js` y 2 de humo (las dos entradas sin firma dan 401, no 500). De punta a punta contra un servidor
  local con datos temporales: MNQ desde TradingView (a las 7:33:58, vela de las 7:32) y MES desde Yahoo (sin gráfico a 1 minuto).
- **TastyTrade volvió a las 7:25 ET** (el colector reconectó; el respaldo de Yahoo se detuvo solo a las 7:26), mientras esto se
  programaba: queda listo para la próxima caída. Para que el MES salga de TradingView hace falta una pestaña con el MES a 1 minuto.

**28-dic, tarde — el respaldo queda siempre prendido y arma el MES de 1 minuto leyendo el de 2.** Guillermo: *"cuando tasty se caiga,
tu haces lo necesario para que mes y mnq te traigan informacion de 1 minuto...cierras trading view o cambias lo que debas cambiar, que no
dependa de mi"* y *"configura el respaldo"* (sí a la propuesta).
- **El incidente de la pestaña del MES.** La primera idea fue que el script abriera su propia pestaña de TradingView con el MES a 1
  minuto. Al probarlo, «New tab» abrió la página de inicio de TradingView Desktop (con las plantillas guardadas), y el clic en «layaout
  M2K», hecho con la pestaña del MES activa, cargó esa plantilla EN LA PESTAÑA ACTIVA: la del MES (plantilla «SPX Clic (Trade
  Nation)», MESH2027 a 5 y 2 min, Tradovate conectado) quedó reemplazada por el SPX con Paper, y el vigilante del clic maestro se quedó
  sin bróker («REAL elegido, pero ninguna pestaña de TradingView tiene Tradovate conectado»). C no tenía nada abierto. Se restauró la
  plantilla con `TradingViewApi.loadLayoutFromServerByLayoutId('mZWiVzTE')` (los mismos gráficos y estudios, el CIAR v3 v11 incluido) y
  se cerró la pestaña sobrante; Tradovate lo tiene que reconectar Guillermo. Regla desde entonces: con TradingView solo se lee por CDP.
- **Velas armadas** (`scripts/velas_muestreo.js`): sin gráfico del contrato a 1 minuto, se lee la vela en curso del gráfico del
  contrato con la resolución más chica (el MES a 2 min) 4 veces por segundo (10 junto al cambio de minuto). El minuto en que empieza la
  vela grande es exacto (sus valores); en los demás, la apertura es la primera lectura con operaciones y los extremos se toman cuando la
  vela grande los extiende o cuando caen en una lectura. Solo se entregan minutos completos: con operaciones, leídos de punta a punta y
  sin huecos de más de 3 s. Primera medición (lecturas cada 0,5 s, 7 minutos contra dxLink): MES desde el de 2 min, a 1 tick o menos;
  MNQ desde el de 5 min, hasta 5 ticks. En la prueba apareció un detalle: al empezar cada vela grande TradingView sigue mostrando la
  anterior hasta la primera operación, y la versión final toma la vela nueva en cuanto aparece. Medición final (8:37–8:43 ET, 7
  minutos contra dxLink, con `--prueba --forzar --volcar`): MNQ 7 de 7 idénticos, volumen incluido (su gráfico de 1 min); MES 3 de 7
  idénticos y en los otros 4 un solo valor a 1 tick (0,25), volumen a ±2 %. Lo que queda es de TradingView: actualiza la vela del MES
  1–2 veces por segundo (20 cambios en 15 s leyendo 32 veces por segundo), así que leer más seguido no ayuda; y el reloj del PC va
  0,32 s atrasado (`w32tm /stripchart`), lo que corre un poco el corte de los minutos que no empiezan vela grande.
- **Siempre prendido** (`--vigilar`): la Tarea `Bitacora_RespaldoVelas` lo corre oculto con `oculto.vbs`: al iniciar sesión y cada 10
  min si se cayó, `IgnoreNew`, sin límite de tiempo, más el candado `scripts/mes_respaldo_yahoo.lock` con latido. Cada minuto pregunta
  `GET /api/mes/ultimo` (campo nuevo `conectado`, para no bajar los ~370 KB de `/api/mes`); se activa tras 2 minutos sin colector y se
  apaga tras 2 con él. El armado corre siempre (12 h en memoria): al activarse ya tiene los minutos desde la última vela de dxLink. Orden
  de fuentes: gráfico a 1 min del contrato (exacto; hoy el MNQ) → velas armadas → Yahoo, solo para los minutos que falten y nunca
  encima de uno que salió de TradingView. El símbolo de TradingView sale del contrato del servidor (`/MESH27:XCME` →
  `CME_MINI:MESH2027`); ya no se acepta el continuo `1!`. El SPX va a HIRO cuando HIRO lleva 2 min sin conectar en horario (con todo
  sano se pregunta cada 5 min).
- **TradingView cerrado o sin el puerto** (solo con TastyTrade caído, una acción cada 30 min): cerrado → lo abre con
  `--remote-debugging-port=9223` y avisa por ntfy. Abierto sin el puerto → lo reinicia solo si C no tiene abiertas **y** nadie usa el PC
  hace 10 min (`GetLastInputInfo`), y avisa (prioridad 5) que hay que reconectar Tradovate. Lo segundo reemplaza la condición de la
  propuesta «sin abiertas en MFFU real»: `/api/mffu-real` no sabe qué está abierto, y sin el puerto el vigilante tampoco ve TradingView,
  así que algo abierto a mano en Tradovate no estaría en C. Reiniciar TradingView no cierra nada en Tradovate (órdenes y posiciones
  siguen en el bróker). Si no se cumple, sigue con Yahoo y avisa una vez.
- **Pruebas**: 9 de unidad del armado en `pruebas.js` (contrato → símbolo, resoluciones, ritmo de lectura, velas exactas con precios
  sintéticos, primer minuto a mitad de vela, hueco, `desde`, apertura de la vela nueva que llega tarde, minuto sin operaciones).

## Archivos clave — `public/hiro.html` modo **MES 24h**

**Desde el 3-dic los dos gráficos están separados** (Guillermo: *"el de SPX con todo el apoyo de Discord y MES con lo que tenemos y calculamos"*; *"sugerencia en SPX y ejecución en MES"*): en MES no se dibuja nada del SPX ni de Discord (`CAPAS_SPX` + `capaOn(k)`: muros Sigma, gamma, GexBot, HIRO, Bola 8, Tradytics, option flow, TTD de plataformas; tampoco las señales del SPX, sus marcas en el eje ni las 2 pantallas) y sí las **ejecuciones** de A (celeste), B (ámbar) y C (fucsia) al precio del MES (`lienzoEjecucionesAB`). Las ejecuciones salen del día de la cuenta que corresponde a la sesión del gráfico (`diaCuenta`): `hoy` mientras está abierto y `dias` cuando ya se asentó. Hasta el 3-dic solo se leía `hoy`, que queda en null a las 4:10 pm, y las entradas de la tarde desaparecían (v162). **Desde v163 se dibujan las de todos los días que trae la cuenta** (`dias` + `hoy`), cada una en la vela de su propia sesión (clave día de sesión + minuto, buscando también en `mesData.previas`: `velas` solo trae la sesión en curso, v164): a las 6 pm arranca la sesión siguiente y, leyendo solo esa, las de la sesión anterior desaparecían aunque sus velas siguieran a la vista. **TTD de fases** (capa Confluencia, SPX y MES, `/api/ttd-fases?mercado=`; calculado por nosotros, sin TradingView): desde el 3-dic (v169) el color sigue las fases de la mentoría y **solo hay rojo o verde** (Guillermo: *"blanco no aplica"*): verde desde que se confirma la fase 2 (EMA10 > EMA20 y cierre sobre las dos), rojo desde la fase 4, y en la transición (fase 1 o 3) queda el de la última confirmada (`lado`, calculado en `ttdFase`); antes decidía solo el cruce EMA10/EMA20. Mismo criterio en la fila **Acción precio** del TTD de plataformas (SPX): todo TTD calculado por nosotros va por fases. Las líneas de posición de C (entrada/stop/meta/mitad) van en MES y, **desde el 8-dic (v185), también en el SPX**, traducidas con la base MES−SPX en vivo (`baseMes` de `/api/fondeo-demo`): rótulo con el precio real del MES ("↕ C15 stop · MES 7231.50") y arrastrables igual que en MES (al soltar se manda línea + base, redondeado a 0,25). Guillermo: *"que me aparecieran el tp y sl traducidos al SPX... verlo en SPX y en MES a la vez"*. El SPX conserva además sus señales, la aprobación de C y el panel de texto. **Contratos abiertos (8-dic, v186)**: el recuadro «Cuenta C» de la barra dice cuántos MES quedan abiertos en ese momento por lado (▲ compra / ▼ venta; baja solo al cerrarse la mitad, `a.contratos` ya viene descontado del servidor), la línea de entrada lo lleva en el rótulo ("C15 entrada · 3 MES") y cada fila del panel dice "N MES abiertos (mitad ya cerrada)". Lo mismo en `/mes.html` (sin D15/D5 ni muros). La regla de A/B no cambió: de día la señal sigue saliendo del SPX (`SUGERENCIAS.md` FONDEO-MES-1). (2026-12-01) Selector **SPX | MES 24h** en Discord data. En MES las velas del MES (sesión de MFFU + días previos) se dibujan **restando la base MES−SPX**: así todas las capas de Discord quedan alineadas sin tocarlas, y el eje muestra el precio real del MES (el formateador suma la base). Las capas de Discord solo tienen datos de 9:30 a 4 pm. Incluye señales de noche (A15/B5/grises/maduras), capa **Volumen (MES)** (VWAP, POC/VAH/VAL, POC ayer), líneas de la cuenta C **arrastrables** (stop, take profit, mitad), **boleta de compra/venta** tipo TradingView (entrada manual, decision `manual`, tt 0 = etiqueta M), marca **fucsia** en la vela de cada entrada de C (**desde el 8-dic, v201, la vela se parte en dos en cualquier temporalidad**, en SPX y en MES: fucsia desde el extremo —mínimo si es compra, máximo si es venta— hasta el precio de la **primera** entrada y el resto en su color; las entradas siguientes en la misma vela van como raya fucsia con etiqueta, sin pintar más. En SPX reemplaza la velita angosta de 2 min de las señales y dibuja también las entradas de C traducidas con la base MES−SPX; una de C que copia una señal de la misma vela se suma a su etiqueta. `pintarVelaEntrada`/`lienzoEntradasC`. Guillermo: *"no quiero velitas angostas... que la vela de 15 min se pinte en dos partes, cuerpo rojo y cuerpo fucsia"*; el 8-dic la V15 de 7240,50 y la manual de 7234,25 en la misma vela de 15 min la dejaban casi toda fucsia), capa **MACD (CM Ult)** (9-dic, v202–v203: los puntos van en el lienzo, `lienzoMacd`, porque los point markers de lightweight-charts 4.1.3 no salían en una serie rala; Guillermo: *"en TradingView tengo un indicador de MACD que genera unos puntos rojos y azules... en un panel sobre el volumen"*): réplica del `_CM_MacD_Ult_MTF_V2.1` de ChrisMoody como lo tiene en el MES (12/26/9 EMA, línea MACD verde sobre la señal y roja debajo, señal azul, punto en cada cruce —verde hacia arriba, rojo hacia abajo— en el valor de la señal, histograma apagado por defecto con los 4 colores de CM), en SPX y en MES, en la temporalidad vista, calentada con los días previos; **desde v205 (9-dic, Guillermo: *"un panel abajo donde esté volumen y MACD, similar a TV"*) el volumen del MES y el MACD van en un **panel aparte debajo del precio** (`gI` en `#gInd`, dentro de `#secMain`; alto con `--altoInd`, divisor arrastrable `#divInd`, `hiroAltoInd`, doble clic = normal; en SPX solo MACD; sin ninguna de las dos capas el panel desaparece, `ajustarInd`). Para alinear las velas el panel lleva las mismas horas que el principal: todas las series de `gM` quedan registradas (`seriesM`, su `setData`/`update` marca `tiemposSucios`) y `alinearInd` (desde `lienzo()`) le pone al panel la unión de sus horas como puntos vacíos (`sTiempoI`), copia el rango por número de vela en los dos sentidos y el ancho del eje derecho; el eje izquierdo del HIRO no se repite: el panel se corre esa distancia (un eje vacío sale 4 px más ancho y descuadraba). Los puntos de cruce son marcas (`setMarkers`) de la serie invisible `sMacdX`; cruz del mouse sincronizada y ayuda del punto en el panel** ⚠️ **v206 (9-dic, Guillermo: *"está raro el eje del tiempo... cuando paso a 2 min me lleva demasiado atrás"*): el panel solo le copia su rango al principal si la persona lo está moviendo** (`manoI`: puntero, rueda o dedo en `#gInd` hace < 500 ms), y `alinearInd` le copia el rango del principal al panel **solo cuando cambiaron las horas o los ejes**, nunca en cada dibujo. En v205 el `setData` de las horas del panel movía su rango solo y esa posición vieja (por número de vela) se copiaba al principal, que se iba días atrás al cambiar de temporalidad, al tocar Hoy o en cada refresco; y la copia en cada dibujo deshacía el zoom hecho en el panel, porque el principal aplica su rango nuevo en el cuadro siguiente; ayuda al pasar el mouse por un punto (`pintarMacd`/`ayudaMacd`, llamada desde `pintarMedias`); solo pantalla, contador de cierre de la vela, doble clic en el eje de horas = hoy y marcas de **sesión** siempre visibles, sin botón (apertura de Asia, Londres y NY, línea violeta tenue; en SPX solo NY). Temporalidades hasta 4h en los dos mercados y **1D / 1S / 1M solo en MES** (velas del continuo por `/api/mes/historia`; ahí se ven precio, medias y niveles, sin señales ni marcas intradía). ⚠️ La copia de posición con la franja HIRO va **por hora y en un solo sentido**: por número de vela mandaba el gráfico días atrás en modo MES

**27-dic, 21:01 — el respaldo de Yahoo metía una vela de más por minuto.** El último punto que da Yahoo es el minuto a medio formar, con la hora del último trade (p. ej. 20:44:37) y apertura = máximo = mínimo = cierre; el script lo mandaba tal cual y `ingerir` lo guardaba como otra vela (guarda por `t`). Se vio al revisar el MNQ recién desplegado: 58 velas sobrantes en el MES y 58 en el MNQ entre las 19:58 y las 20:50. Desde las 21:01 el script manda solo minutos cerrados y en punto. Las sobrantes no las borraba nadie (el mapa se guarda por `t` y ni el respaldo ni dxLink borran claves) y, al ir después de la vela buena del mismo minuto, el cierre de un bloque de 2 o 5 min salía con el precio de mitad de minuto (en el MNQ, hasta 11 puntos). El mismo día (Guillermo: *"si"*) `mapa` las borra al leer el archivo y `ingerir` las descarta; al quitarlas, el día se vuelve a simular con los cierres correctos, así que los bots de esa franja pueden cambiar.

**27-dic, noche — «✕ Cerrar» de Posiciones y «↻ Actualizar» de la Bitácora Futuros.** Guillermo preguntó dónde cerrar a mano las operaciones abiertas de los bots y propuso ponerlo en Posiciones: el botón existía desde el 24-dic (v299) pero nunca se dibujó, porque `cerrableL` pide `f.cuenta` y `armarLibros` (`src/informe_diario.js`) rearma cada fila con `fila()`, que tiene una lista fija de campos sin `cuenta` (la prueba de humo no lo veía: la ruta respondía bien). Ahora la fila del libro fondeo conserva `cuenta` (las de MFFU real no la tienen, así que no muestran el botón). Además, con TastyTrade caído `cerrarCuenta` respondía «sin precio» (`ultimoPrecio` exige una vela de menos de 5 min y las de Yahoo llegan con ~10): ahora anota el STOP con precio null y ventana de 3 min, y `simularDia` cierra al abrir la primera vela de esa ventana (el mismo camino que ya usaba un STOP sin precio del minuto). Guillermo también pidió el botón de actualizar (*"en esta bitácora falta el botón actualizar, podemos ponerlo abajo de donde dice hoy"*): recarga el iframe de la hoja visible. Los dos con su *"si"* y *"hazlo de una vez, autorizado"*; subidos esa noche saltando las pruebas que fallaban solo por TastyTrade caído.

**27-dic, noche — el gráfico de MFFU real pasa al esquema de la Prueba de fondeo.** Guillermo: *"haz el gráfico de MFFU REAL similar a los otros gráficos de la prueba de fondeo"*. El de `mffu_real.html` era una línea de saldo en dólares nominales (49.000–53.000) con el piso punteado, sin barras ni detalle. Ahora es el de `/fondeo.html` (`dibujarCurva` copiado con los colores del tema de la página): ganancia acumulada desde $0, piso EOD escalonado con zona roja, meta +$3.000, barras del P&L neto de cada sesión (con ≈ si la comisión es estimada) y detalle al pasar el mouse (saldo, piso, distancia al piso y lo que falta para la meta). El piso de cada punto es el que queda al cierre de esa sesión (máximo de cierre − 2.000), igual que en fondeo, así el último coincide con la tarjeta «Distancia al piso»; la tabla por día sigue mostrando el que regía durante la sesión. Se redibuja solo al cambiar el tamaño (`ResizeObserver`). Solo pantalla.

**27-dic — vista MNQ 24h.** Guillermo preguntó cuál es el futuro del Nasdaq y pidió dibujarlo en Discord data (*"dibujemos ese gráfico en discord data también"*); aprobó la propuesta y después pidió *"primero organiza el MES, después MNQ"* (el respaldo de Yahoo). Se armó como un tercer botón que reutiliza todo el modo MES: `esMes()` pasó a significar «vista de futuros 24 h» (MES o MNQ) y `esMnq()` apaga lo que en el MNQ no tiene sentido: la base MES−SPX (el MNQ va a su propio precio, ~28.000, y nada del SPX queda alineado con él), la cuenta C (líneas, marcas fucsia, boleta), el semáforo de confluencia (es del SPX y del MES), el recuadro de la señal 15m/2m, los niveles de Alejandro y las capas del SPX (que ya apagaba `CAPAS_SPX`). Las ejecuciones son solo las de D1 MNQ, con su casilla propia «Bot D1 MNQ» (marcada por defecto: lo guardado de cada capa se completa con los valores por defecto). El servidor: `/api/mes?raiz=MNQ` devuelve las velas del MNQ con `base: null` y `senales: []`, y `/api/mes` dice ahora `raiz` (la página descarta una respuesta que llega después de cambiar de futuro); `mes.historia(tf, raiz)` y `/api/ttd-fases?mercado=MNQ` piden el contrato o el continuo del MNQ. Probado en un servidor local con velas de Yahoo: MNQ, MES y SPX se ven bien y sin errores en la consola; una operación de prueba de D1 MNQ (solo en la pestaña) se dibuja en amarillo con sus dos salidas. Pruebas nuevas: el diario/1 h del MNQ salen del MNQ y, en `--local`, `humoMnq`.

**27-dic, noche — el mapa institucional de Pipe en Discord data.** Guillermo: *"pipe envia en el grupo de operaciones iron balls un mapa institucional en SPX, traducelo a MES tambien y pintemoslo en discord data... ponlo como rutina... revisa mas o menos a que hora pipe envia esta informacion"*. Lo que se midió en el grupo «Operaciones by Iron Balls» (línea Colombia, 823 mensajes del 31-oct al 27-dic: Pipe 331, Alejandro 318, Emerson 174): Pipe manda **la víspera de cada sesión** (el domingo para el lunes) el link del «Informe diario Iron Balls» y de 1 a 4 imágenes, entre **~19:50 y ~23:30 NY**, a veces pasada la medianoche (la más tardía, 00:49). Hasta ~17-nov la imagen del mapa llevaba el texto «MAPA INSTITUCIONAL IRON BALLS <DÍA>»; desde entonces va **sin texto**, así que se reconoce por la imagen misma (Pipe, 17-dic: *"les envío siempre una imagen con el mapa institucional y el calendario económico"*). Ese domingo: calendario a las 21:08 y mapa a las 21:16 (resistencias 7.500 y 7.450, zona de decisión 7.400–7.450, soportes de 7.400 a 7.200, pivotes 7.317 y 7.269–7.258, cierre 7.430,93). Por qué el lector no lo veía: corre solo en día de mercado de 9:30 a 16:00, en el grupo Operaciones ignora las fotos de Pipe, salta fotos de más de 10 min y la primera vez que ve un grupo marca todo como visto. Solución: una **fuente aparte** sobre el mismo grupo (`mapa`, todos los días de 18:00 a 9:30 NY, cada 2 min, solo fotos de Pipe de hasta 12 h; la primera vez no descarta las recientes) que manda cada foto a `POST /api/ironballs/pipe-mapa`; el servidor la lee **una vez** con Claude (`src/mapa_pipe.js`, salida estructurada, sin campos nulos) y se queda solo con el mapa del SPX (el calendario sale «NO_ES_MAPA»). La sesión es la del título; si no se lee, la siguiente al mensaje (`sesionDe`). Probado en local con las dos fotos reales: el calendario se descartó y el mapa salió con sus 11 niveles, la zona y el cierre exactos (~6 s por foto). En Discord data (`lienzoMapaPipe`) va en SPX y en MES 24h (en MES, primero el precio del MES con la base en vivo); en la vista SPX de un día que no es el de hoy no hay base (`cargarDecisiones` solo la pide en vivo), así que ahí el rótulo trae solo el SPX, igual que el eje. Las franjas responden al mouse solo en sus bordes: la ayuda elige la zona más chica bajo el cursor, y con la franja entera la zona de decisión la habría tapado todo con el precio adentro. Los rótulos de Alejandro y de Pipe comparten la lista de choques (`rotulosNivel`).

**27-dic, noche — capa «Niveles» (sw v305).** Guillermo: *"los niveles antiguos, como los de alejandro del 21 de diciembre, se borran automaticamente....pongamos un icono para incluir o no esas lineas en el discord"*. Alejandro no mandaba foto desde el 21-dic y sus niveles seguían en el gráfico con el rótulo «(del 21-dic)». Botón «Niveles» en la barra de capas (junto a Tradytics) con ▾ «Niveles de Alejandro», «Mapa de Pipe» e «Incluir los de días anteriores», esta última apagada por defecto: sin ella no se ven los niveles de una foto de otro día (`deFecha` distinto del día del gráfico; se filtran antes de quitar repetidos, para que un texto de hoy igual a un nivel de la foto vieja no se pierda con ella) ni el mapa de Pipe de una sesión pasada (`relacion: anterior`). El mapa de la sesión siguiente que Pipe manda la víspera (`proxima`) no es viejo y se ve. En MNQ 24h no hay botón (`noMnq`: son niveles del SPX y ahí no se dibujan). La barra estaba armada en dos filas completas de 8 (pedido del 1-dic); con la capa nueva quedaban 17 casillas en SPX (tres filas, «Esquema inicial» sola) y 9 en MES 24h, así que `armarBarra` pone una columna más cuando un botón quedaría solo en una fila nueva (`--capCols`) y estira «Esquema inicial» hasta el borde (`--resetSpan`); en pantallas de 1.100 px o menos siguen las 5 y 3 columnas de siempre. Probado con los datos de producción en una página local de solo lectura: por defecto, 0 niveles de Alejandro y el mapa del lunes; con la casilla, vuelven los del 21-dic; con la capa apagada, nada; SPX en 9 columnas (dos filas completas), MES 24h en una fila de 9 y MNQ 24h igual que antes (8, sin el botón).

**28-dic, mañana — el selector marca el mercado activo (sw v307).** Guillermo: *"arriba tengo 3 opciones SPX, MES Y MNQ, marca de
alguna forma la casilla para saber en cual estoy"*. `pintarMercado()` le ponía la clase `on` al botón del mercado activo desde el
3-dic, pero `.seg > button` no tenía estilo para `.on`: los tres botones se veían iguales. Ahora el activo va relleno en azul
(`#2962ff`) con letras blancas en negrilla. Solo CSS; `.seg` solo lo usa ese selector.

**28-dic, noche — el último mapa de Pipe sigue a la vista hasta que llegue el nuevo (sw v310).** Guillermo, 7:30 pm: *"en MES, en
este momento, no veo los niveles de pipe...mantengámoslos hasta que él entregue los nuevos niveles....déjamelos visibles en la sesión de
asia"*. Desde las 6 pm la vista MES 24h pide el mapa de la sesión siguiente (`fechaSesion()`, el martes 29); Pipe lo manda entre las
~7:50 pm y las 11:30 pm, así que el servidor devolvía el del lunes como `anterior` y la capa «Niveles» lo escondía (la casilla
«Incluir los de días anteriores» viene apagada desde el 27-dic). Ahora `mapa_pipe.estado` marca `vigente: true` cuando ese mapa
anterior es el último que mandó Pipe (no hay uno más nuevo) y se pide la sesión de hoy o una que viene; `lienzoMapaPipe` lo dibuja
normal (no tenue), sin la casilla, con su fecha en el rótulo («del lun 28-dic») y en la ayuda «sigue a la vista hasta que llegue el
nuevo». Cuando entra el mapa de la sesión siguiente, ese manda. Viendo un día pasado (reproducción) sigue siendo un mapa anterior,
tenue y solo con la casilla. Vale también en SPX. 3 pruebas nuevas en `pruebas.js` (§ mapa institucional de Pipe).

**28-dic, noche — la fondeada en dos filas en el cuadro resumen de Prueba de fondeo (sw v311).** Guillermo, 8 pm: *"en la cuenta
fondeada, el valor de fondeo es uno y luego el valor reinicia de cero? si es así, ajusta esos valores en el cuadro resumen, para
saber que vamos con 63 dólares positivos después del fondeo"*. Sí: al aprobar (B, 22-dic) el saldo vuelve a $50.000 y la ganancia
de la fondeada empieza de cero; la tarjeta de B y la del libro ya decían +$63 «en la fondeada», pero la tabla «Comparación con las
mismas reglas» de `/fondeo.html` sumaba las dos etapas (+$3.262,5, 72 operaciones). Ahora cada operación lleva la `fase` de su día
(`operaciones`; la de hoy, la de la cuenta) y una cuenta fondeada va en dos filas: «B · … · fondeada (aprobada el 2026-12-22)» con
lo suyo (5 operaciones, 60 %, +$63) y debajo «↳ evaluación 2026-11-30 → 2026-12-22» (67, 70 %, +$3.199,5). En «Tu criterio aporta»
B sigue con el total, porque se compara con C en el mismo periodo (y así no cambia el semáforo), con el reparto entre paréntesis.
Solo pantalla: la simulación, el saldo y las tarjetas no cambian. La tarjeta de B («Trades · acierto 72 · 69 %») y la del libro
(«72 operaciones · 69 % ganadas») siguen contando las dos etapas.

**28-dic, noche — voz y ntfy para las señales de noche de Asia y Londres, y el activo en los avisos.** Guillermo, 8:15 pm: *"quiero
que en la sesión de Asia y de Londres me envíe un audio con las señales de 5 min y 15 min, primera señal... similar a lo que pasa en
NY"*, y enseguida: *"en las señales también debe decir el activo, MES o MNQ para diferenciar... aplica también para NY"*. En NY la voz
del PC sale cuando B entra; de noche B solo entra de 6:30 a 6:55 pm (bloqueo desde el 21-dic), así que en Asia y Londres no sonaba
nada, y el ntfy de aprobar de la cuenta C de noche solo va con las que pasan el filtro de A o B (ninguna de las primeras señales de
las sesiones 21→29-dic lo pasó). Medido en esas 6 sesiones: entre 11 y 17 primeras señales por noche en Asia y Londres (2–3 de 15 min,
el resto de 5), ninguna madura y 0–2 en ventanas de apertura. Ahora `src/avisos_noche.js` (puro) elige, de las señales de noche de
Discord data (`senalesSesionMes`), las de 15 y 5 min de 7 pm a 9:30 am que son la primera de su tanda (`orden` 1, sin `reentrada`),
sin maduras ni ventanas de apertura, como los demás avisos. `cicloSenalesNoche` (cada 20 s) manda el ntfy con el formato del de B
(«🔔 SEÑAL ALCISTA MES 🟢 / Primera señal 5/2 · sesión Asia / Precio MES / hora / Nota», prioridad 5, con tildes; una de más de 10 min
se anota sin avisar) y deja la lista en `senales` de `/api/fondeo-demo/entradas-b`, que el vigilante ya pregunta cada 15 s: la dice con
`senal_mes_<lado>_<tt>.wav` («Treid alcista en MES, señal cinco dos»). Los audios de las entradas de B se regrabaron con el activo
(«Treid alcista en MES, bot entrando en señal quince dos»; misma voz es-CO-GonzaloNeural, −18 %, pausa 0,45 s, volumen 1,6; Whisper
los transcribe «…en MES…»): esos los toma el vigilante sin reiniciarse, porque lee el archivo en cada aviso. El título del ntfy de B
pasó a «🔔 TRADE ALCISTA MES 🟢». En el vigilante los audios van ahora en cola con un hilo propio (`decir`): con `SND_ASYNC` uno nuevo
cortaba al que sonaba, y la de 15 y la de 5 min pueden salir en el mismo minuto (28-dic 20:20, 23-dic 3:46). El MNQ no tiene señales de
15/2 ni de 5/2 (solo opera D1 MNQ con el CIAR), así que por ahora todos los avisos dicen MES. Pruebas: `pruebas.js` (sección «Avisos
de las señales de noche») y `pruebas_clic_maestro.py` (voz). La voz de noche necesita reiniciar el vigilante; el ntfy y los audios
nuevos de B no.

**30-dic, mañana — sin saldo en la API de Anthropic: la foto del mapa de Pipe se perdió; ahora no se pierde y se avisa.** Guillermo, al abrir Discord data: *«ya tenemos actualizada la foto?»* y, al saber el motivo, *«pero ayer se reactivó el plan de Anthropic, debería estar ok, con crédito»*. Causa: la API del servidor (`ANTHROPIC_API_KEY` en Railway) gasta **saldo prepago de la consola de desarrolladores**, que no tiene nada que ver con el plan de Claude. El gasto de marzo a diciembre sumaba **USD 5,00 exactos** (mar 0,25 · may 0,50 · jun 0,31 · jul 0,75 · ago 0,66 · sep 0,03 · oct 0,36 · nov 0,80 · dic 1,34), la concesión única de USD 5 del 13-mar, y se agotó el 29-dic; que el plan pasara de Max a Pro ese mismo día fue casualidad (Pro, Free y Enterprise no traen crédito de API; Max/Ultra/Team sí, pero solo si se vincula una organización de la consola desde claude.ai → Facturación → «Créditos de API», y nunca se vinculó). Con el saldo en cero cada lectura fallaba con `400 Your credit balance is too low`, y las 3 fotos de Pipe de las 20:15–20:20 del 29-dic (el calendario y dos versiones del mapa) se dieron por «ilegibles» a los 3 intentos —las 3 vueltas del lector, 6 minutos— y quedaron marcadas como vistas en el servidor y en el lector: ni reponer el saldo ni reiniciar las volvía a leer, y no avisaba nada (la fuente `mapa` va con `sinAviso`). Guillermo repuso USD 5 a mano (la recarga automática sigue apagada) y las 3 fotos se reenviaron desde el historial del grupo con un script puntual (ids con sufijo `-r1`): la primera era el calendario, la segunda el mapa de 24 niveles y la tercera su corrección de 13 (la que quedó) para la sesión del 30-dic. **Lo que se programó para que no vuelva a pasar en silencio** (`src/api_ia.js` nuevo, `src/mapa_pipe.js`, `server.js`): (1) `clasificar` separa lo que es culpa del **servicio** (400 de saldo, 400 de límite o cuenta, 401/403 llave, 404 modelo, 429, 5xx/529, red) de lo que es culpa de la **foto** (la IA se negó, no era JSON, 400 de imagen inválida, 413/422); (2) `mapaPipe.procesar` ya no cuenta un fallo del servicio como foto ilegible: la deja en `DATA_DIR/mapa_pipe/pendientes/` y el endpoint contesta **202 `PENDIENTE`** (el lector la da por entregada, no la vuelve a mandar), y `cicloMapaPipe` la reintenta sola cada 2 minutos hasta 36 h, de la más vieja a la más nueva (la última, el mapa corregido, es la que queda) y probando una sola vez por ciclo mientras el servicio siga caído; solo 3 fallos de la propia foto la dan por ilegible (con ntfy), y `marcarVisto` ahora va DESPUÉS de guardar el mapa (si guardar falla, la foto no se pierde); (3) ntfy por falla del servicio (`crearAvisador`, estado en `DATA_DIR/api_ia_avisos.json`, que sobrevive a un despliegue): sin saldo, cuenta, llave o modelo avisa **al primer fallo**; límite, caída y red solo si duran más de 15 minutos; se recuerda cada 4 horas únicamente entre las 7:00 y las 22:00 ET; y al volver manda un «✅» una sola vez (con el mapa cargado). Lo usan además las fotos y los niveles de Alejandro y los rolls de Sigma (`avisoIA.falla(e, 'origen')`, nunca lanza); los chats de IA no; (4) a las 9:00 am de un día de mercado, si no hay mapa de ESA sesión, ntfy «no llegó el mapa de Pipe de hoy» (o «sigue sin leerse», con el motivo, si hay fotos esperando), una vez por día hasta las 11:00 (`avisoFaltante`; `MAPA_PIPE_AVISO_APAGADO=1` lo calla): el último mapa de Pipe sigue dibujándose como vigente (decisión del 28-dic), y justo por eso nadie se habría dado cuenta. `GET /api/mapa-pipe` trae también `pendientes` (sin la imagen). Probado: 14 casos de clasificación, anti-repetición con reloj falso (incluidos reinicio y madrugada), 5 intentos sin saldo seguidos sin llegar nunca a ilegible, lote en orden con la corrección al final, descarte a las 36 h, y un servidor local sin llave que contestó 202 y dejó la foto pendiente (903 pruebas en verde). Consumo medido con el mapa activo: ≈ USD 0,07 al día (unos USD 2 al mes), así que los USD 5 alcanzan 2–3 meses; los créditos comprados vencen al año. Ninguna regla de trading ni de pantalla cambia.

## Archivos clave — Cuenta C · ajustes y exclusiones

**Topes diarios ±$890 en TODAS las cuentas desde la sesión del lunes 14-dic (12-dic, sábado; Guillermo: *"cambia el tope diario maximo a 890 dolares en todas las entradas que tenemos actualmente de cuentas de fondeo"*)**: A, B, C, D1 y D2 dejan de operar el día al llegar a −$890 o +$890 contando lo abierto (cierran lo abierto con motivo «tope diario $890» / «tope ganancia $890» y no abren más; el extra +1 de A/B también respeta los dos topes). Reemplaza al límite de $1.000 de MFFU, al tope de +$800 por consistencia (que en A/B/D1 solo dejaba de abrir, sin cerrar lo abierto), a los ±$950 de C y a los ±$900 de D2 (`CONFIG.topesTodas`, manda sobre `topesC` y sobre los topes de `cuentaD2` en `simularDia`; no retroactivo; la barra «Límite diario usado hoy» del libro Futuros fondeo usa 890; prueba en `pruebas.js`, sección cuenta C). Lo de abajo queda como historia de los días anteriores. **Topes diarios ±$950 desde la sesión del 11-dic (10-dic, 4:10 pm; Guillermo: *"cuenta C: topes de +900 y -900"* y enseguida *"cambia la meta diaria a 950 positivo y 950 negativo"*; jueves, excepción a la norma 2 autorizada por él)**: como D2, C deja de operar el día al llegar a −$950 o +$950 contando lo abierto (cierra con motivo «tope diario $950» / «tope ganancia $950»); reemplazan el límite de $1.000 de MFFU y el tope de +$800 por consistencia (`CONFIG.topesC`, `topesC` en `simularDia`; no retroactivo: el 10-dic C cerró en +$912 con las reglas viejas). **Orden de las tarjetas (10-dic, v209; Guillermo: *"el C en una sola línea para que lo gestionado se vea en filas ordenadas... A, B, D abajo para hacer las comparaciones"*)**: en la pestaña En vivo de `/fondeo.html` la cuenta C va sola a todo el ancho arriba (`.cuentaC`) y A, B y D en una fila debajo (`.grid3`); la simulación de noviembre no cambia. **v223 (10-dic; Guillermo: *"la primera columna y la segunda están muy alejadas, se ve raro"*)**: la tabla de días de cada cuenta (`.tabDias`) ajusta Día, Fase, Tend. y Trades a su contenido y deja el espacio sobrante en P&L; el «en curso desde las 6 pm…» del día de hoy pasó a la ayuda del mouse (en la celda quedaba muy largo y ensanchaba la columna). **Desde v210** la posición abierta y las operaciones de C (hoy y al abrir un día) van en tablas (`tablaAbiertasC`/`tablaOpsC`: hora, lado con 15m/5m/M, MES, entrada, salida por pierna, cómo cerró, puntos, resultado, 📝; las no tomadas en gris al final); A, B y D siguen en líneas. **Comentarios por operación (6-dic, v181)**: en `/fondeo.html` cada operación cerrada de A, B y C (manual o no) tiene un botón 💬 que abre un editor abajo de la pantalla; desde el 8-dic (v188) el comentario ya no se escribe debajo de la operación: se ve en un globo al pasar el mouse por el 📝 (borde ámbar; en el celular, al tocarlo se abre el editor con el texto), y el día lo marca. `GET/POST /api/fondeo-demo/notas` (`{clave, texto}`, texto vacío = borrar), clave `cuenta|día de sesión|hora de entrada|lado` (+`x` el extra del +1; la mitad y el resto comparten), archivo aparte `DATA_DIR/fondeo_notas.json` (reiniciar o recalcular una cuenta no lo borra). Solo anota, no cambia la simulación. **Foto en el comentario (9-dic, v207; Guillermo: *"déjame incluir un screenshot a los comentarios de cada trade... una foto, la decido yo"*)**: en el editor, botón 📷 o **Ctrl+V** para pegar un pantallazo (TradingView o la bitácora); se achica en el navegador (lado mayor 1600 px, JPEG 0,85) y se ve en el editor (clic = grande) y en el globo del 📝; el botón muestra 📷 si la nota tiene foto. Una foto por nota, en `DATA_DIR/fondeo_fotos/<id>` (no dentro de `fondeo_notas.json`, que se pide cada 5–30 s); la nota guarda `foto: <id>`. `POST /api/fondeo-demo/notas` acepta `foto`: data URL (JPG/PNG/WEBP, ≤ 8 MB) = poner o cambiar, `null` = quitar, ausente = dejar la que está; la nota se borra solo sin texto y sin foto (Borrar quita las dos). `GET /api/fondeo-demo/notas/foto/:id`. **Avisos por ntfy para aprobar (6-dic)**: cada señal nueva de 15m/5m (de día todas, de noche solo las que pasan el filtro de A o B; sin maduras; ≤ 3 min de vieja; fuera de las ventanas de apertura) llega a `bitacora_gcarvaja51` con prioridad **5** (máxima, desde el 7-dic: vibración distinta del resto de avisos, que van en 3–4) y botones **Aprobar 6 MES** / **Rechazar** (POST directo a `/api/fondeo-demo/decision`, `nota: 'desde ntfy'`) y *Ver gráfico*; el resultado vuelve como otro ntfy. `avisarSenalesFondeo` cada 30 s, solo en Railway, registro en `DATA_DIR/fondeo_avisos_ntfy.json`, apagar con `FONDEO_NTFY_APAGADO=1`; las señales salen de `senalesSesionMes` (la misma de `/api/mes`). `/api/fondeo-demo/decision` acepta `ajustar` (stop / meta / mitad; rige desde el minuto siguiente, la posición en vivo ya lo muestra), `manual` (entrada sin señal) y `excluir` (entrada de prueba: no se simula, ni saldo ni tablero; solo días no cerrados). **Desde el 3-dic (v173) toda decisión es inmediata**: el cierre manual se asienta en su propio minuto al precio del clic (`d.cierre.inmediato`; antes esperaba la vela siguiente), `tick()` ya no se pierde si otro recálculo está corriendo (encadena otro y se puede esperar) y `POST /api/fondeo-demo/decision` responde con la cuenta ya recalculada; las pantallas refrescan en el acto. **Desde el 8-dic (v191) el take profit, la mitad y el stop se asientan en segundos, no al minuto**: `vigilarNiveles()` (cada 2 s en server.js) compara la última vela del MES (`mes.ultima()`, la vela en formación incluida) con los niveles de todas las posiciones abiertas y, si alguno se cruzó, recalcula en el acto (máx. 1 cada 3 s); con posiciones abiertas recalcula además cada 15 s. Las pantallas preguntan cada 4 s (Discord data, `/mes.html`) o 5 s (`/fondeo.html`) mientras haya posición abierta (antes 15 y 30 s). Antes la demora podía llegar a ~75 s (recálculo cada 60 s + 15 s de la pantalla). No cambia ninguna regla. Señales de **tendencia madura** (desde el 3-dic, día del SPX desde las 9:30 y noches desde la del 4-dic: **solo por impulsos de la propia temporalidad**, `nTT` — 5m madura desde el 6.º impulso contado en velas de 5m, 15m desde el 4.º contado en 15m; antes: 15m 4.ª en adelante de una fase o desde el 4.º impulso; 5m desde la 6.ª, 2-dic. **Impulso** desde el 2-dic: cada vez que una vela de 15 min cerrada toca la EMA10 de 15m, tras haberse despegado, termina un impulso y empieza el siguiente — antes eran fractales de 15m. **Quiebre (ANULA)** desde el 2-dic: una vela de 2m a más de 2 ATR del otro lado de la EMA20 de 2m solo borra la entrada si también cierra del otro lado de la EMA10 de 15m. **Retroceso** desde el 2-dic: tiene que tocar la EMA20 de 2m (antes bastaba acercarse a la EMA10); desde el día 2026-12-04 (en el MES, la sesión que arranca a las 6 pm del 3-dic) basta con llegar a **0,3 ATR de 2m** o menos de la EMA20 (`MARGEN20_ATR`/`MARGEN20_DESDE`; pedido de Guillermo un jueves de noche, excepción a la norma 2; los días anteriores no cambian); `esMaduraTT` en `public/senal_alejandro.js`; **desde el día 2026-12-07 el gatillo exige además las EMAs de 2m cruzadas a favor** (compra EMA10 > EMA20, venta EMA10 < EMA20; `CRUCE2M_DESDE`; decisión de Guillermo el viernes 4-dic, contra el estudio `scripts/estudio_cruce_2m.js`, que daba mejor resultado sin cruce: ver `SUGERENCIAS.md`)) se muestran en gris: C puede aprobarlas, A y B no

**El botón «Rechazar» de Discord data no hacía nada (22 al 28-dic).** El 22-dic, al ponerle el aviso de noticias al botón «Aprobar» de la ventana de la señal (`pasaNoticia`, commit `30e545da`), la nota `// 22-dic: noticia` quedó escrita en la misma línea y delante de los manejadores de «✕ Rechazar» y «Cerrar» (`$('pdNo').onclick`, `$('pdX').onclick`), que pasaron a ser parte del comentario. Desde entonces aprobar funcionaba, pero rechazar (con o sin comentario) y cerrar esa ventana no hacían nada; el botón Rechazar del ntfy sí, porque va directo al servidor. Lo encontró Guillermo el 28-dic de noche, al querer rechazar con un comentario la señal de 15 min recién salida: *"quiero rechazar una señal y ponerle un comentario pero no me deja"*. Arreglo: cada cosa en su línea (sw v308). En el resto de ese commit no había otra línea tragada por un comentario. El servidor no cambió: un rechazo no vence, vale durante toda la sesión en curso. Lección: una nota `//` al final de una línea se come todo lo que después se agregue en esa misma línea; el código nuevo va en su propia línea.

## Archivos clave — Prueba de fondeo · STOP por cuenta

**v224 (11-dic; Guillermo, tras un día neutral desde las 9:30 en que A, B y D2 perdían: *"programa un botón de stop en la bitácora, por estrategia, para usarla a discreción"*)**: cada tarjeta de la pestaña En vivo de `/fondeo.html` tiene **⏹ STOP** / **▶ Reanudar**. STOP cierra lo abierto de ESA cuenta al precio del clic (`ultimoPrecio`: MES fresco o SPX; motivo «STOP manual») y no abre nada hasta reanudar, aunque pasen días (las señales salen como «no se tomó: STOP manual»); no toca las demás cuentas. Con C en STOP tampoco se aprueba ni se entra a mano (ni desde ntfy, ni se manda la orden a TradingView). `POST /api/fondeo-demo/stop {cuenta, accion: 'stop'|'reanudar'}`; `estado.stops` en `fondeo_demo.json` (`{cuenta, dia, m, precio, fin}` en día/minuto de sesión); `stopsDe(id, fecha)` → tramos `[desde, hasta, precio]` que recibe `simularDia` (`stops`); `info().stops` = los activos. Es una decisión manual, no una regla: no es retroactivo y no cambia la simulación de noviembre. Pruebas en `scripts/pruebas.js` (sección cuenta C).

**27-dic, noche — «Cerrando…» en la hoja Posiciones (sw v306).** Guillermo: *"en donde dice posiciones, cuando marque manualmente para cerrar, y que este en proceso, pasar la palabra cerrar a cerrando"*, y minutos después: *"le he dado 2 veces cerrar a la posicion, pero nada, no cierra"*. Con TastyTrade caído el MES llega por el respaldo de Yahoo, ~10 min atrasado, así que el cierre manual se anota con precio null y la operación cierra con la vela del minuto del clic cuando esa vela llega. El botón decía «Se cierra con la vela de las HH:MM», pero a los 1,5 s la hoja se recargaba y volvía a «✕ Cerrar»: parecía que no había pasado nada. La venta de D1 (6 MES desde las 22:15) se cerró sola a las 22:51 con la vela de las 22:41, la del clic: salida 7.473,5, −$138,90, «STOP manual». Arreglo: el servidor expone los cierres manuales de la última media hora (`cierresManuales`, `info().cierres`); `filasFondeo` marca `cerrando` (la hora de la vela) en la fila abierta de esa cuenta si el clic fue después de su entrada (una operación nueva tras el cierre no se marca); `armarLibros` lo pasa al libro; en Posiciones esa fila muestra «⏳ Cerrando…» en ámbar, sin clic, con la hora en el `title`, también al recargar o desde el celular. El clic mismo también deja «⏳ Cerrando…» cuando no hay precio fresco. Pasada la media hora vuelve a «✕ Cerrar», por si el cierre no llegó. Probado con una página local de solo lectura (filas de mentira y un cierre respondido en local, sin tocar producción) y 5 pruebas nuevas en `pruebas.js`.

## Archivos clave — `tradingview/pullback_gc.pine`

**Pullback GC** (6-dic): la señal 15m/2m de `public/senal_alejandro.js` traducida a Pine v6 para el gráfico de **2 min del MES** en TradingView (las velas de 15m/5m se arman con las de 1 min vía `request.security_lower_tf`, como el servidor). Etiquetas C15/V15 (+1, +2…), grises si madura o fuera de los filtros de A y B (ventanas de apertura, ATR de noche, horas excluidas de la 5m), y `alert()` con JSON para webhook (6 MES, stop 20, mitad/resto +8/+12 en 15m, +5/+10 en 5m). **Si se cambia la regla en `senal_alejandro.js`, hay que cambiarla también acá.** Sin puntaje ni stop por fractal. **Desde la noche del 6-dic (v3) simula la cuenta como en Discord data** (input "Simular la cuenta", grupo Cuenta, al final): 15m = A, 5m = B, una posición a la vez, con las reglas de `simularDia` de `src/fondeo_demo.js` sobre las velas de 1 min (stop primero, después meta o mitad, stop 20 que sigue al mejor precio, cierre 3:55 pm y 5 min antes de Asia/Londres/NY, extra de 2 MES con TP +6 solo en la 15 +1, una vez por posición, comisión $1,90): vela de entrada **fucsia** (`#ff00ff`, la de Discord data), líneas de entrada/stop/TP/mitad (y las del extra), etiqueta "+$/−$" en cada salida, la señal que no se tomó queda tenue y un cuadro abajo a la derecha con el resultado del día y la posición abierta. **La alerta ya no avisa cada señal: avisa solo cuando la cuenta entra o sale** (JSON con cantidad, stop, take profit, mitad y trailing; el extra con `"extra":true`). Verificado la noche del 6-dic: +$171 en 2 entradas contra +$170,50 de la cuenta A. Diferencias conocidas: sin reglas de MFFU (DLL, drawdown, consistencia), sin medios días ni pausa por noticias. La alerta se recreó sobre la v3 (las alertas quedan atadas a la versión y los inputs del script: cada cambio al Pine obliga a borrarla y crearla otra vez, sin webhook). Se pega a mano en TradingView (no se instala solo). **Instalado el 6-dic** como script propio "Pullback GC" (verificado: las 6 ventas 15m de esa noche en la misma vela que el servidor) con una alerta "Any alert() function call" sobre MES1! 2m que avisa por **app, pantalla y sonido, SIN webhook** (vence el 6-ene-2027: renovarla). ⚠️ El cuadro de alertas de TradingView trae por defecto el webhook `/api/spx/webhook` del robot direccional: hay que quitarlo en cada alerta nueva de Pullback GC. ⚠️ `pine_new` del MCP puede no abrir un script nuevo y el guardado pisa el script abierto (así se pisó CIARG_V3, restaurado como v38): crear desde el menú del editor → Create new → Indicator y comprobar "Untitled script" antes de pegar

## Archivos clave — `tradingview/ciar_v3_alejandro.pine` + `ciarg_v3.pine`

**CIAR v3 original de Alejandro** (desde el 10-dic, versión 2 en TV con la «vela de entrada TV» agregada al final: ver la fila del clic maestro; correo "Script algoritmo", 26-may-2026; Magic Trend CCI 20/ATR 5, SlingShot EMA 10/20 con velas amarilla/celeste, filtro de pendiente del MACD 12/26/9 y Chandelier Exit 22×3), copiado sin cambios. El 7-dic quedó en TradingView como script propio "CIAR v3 (Alejandro)" (creado por `pine-facade/save/new`, sin abrir el editor, para no pisar otro script) en los dos paneles del MES (15m y 2m), en lugar de CIARG_V3, **con la configuración que Alejandro dictó en la sesión 3** (NotebookLM "MENTORIA ALEJANDRO"; aplicada en el gráfico, el código sigue intacto): sin entrada agresiva ni conservadora (`in_4`/`in_5` false), Chandelier ATR 1 × 2,5 para intradía (`in_10`/`in_11`; 22 × 3 para 2h/4h/diario), sin triángulos conservadores, sin líneas Long/Short Stop ni sombreado (`plot_11/12/15/18`, `fill_1/2` ocultos) y Magic Trend de grosor 2; además, a pedido de Guillermo, "Show Trend Arrows?" apagado (`in_6` false) Las velas amarilla y celeste se encendieron y el mismo 7-dic se volvieron a apagar (`in_4`/`in_5` false, como Alejandro), junto con las flechas de entrada (`plot_13`/`plot_14` display 0): Guillermo prefirió el gráfico sin marcas de entrada del CIAR. Quedan Magic Trend, EMAs 10/20, el círculo y la etiqueta Buy/Sell del Chandelier. El CIAR se pasó al frente (`bringToFront`): TradingView usa el `barcolor` del indicador de más arriba, y Traders Trend Dashboard, EMA 10/20 SPX real y el MACD de ChrisMoody también pintan velas y tapaban las del CIAR (en el 2m, si coinciden, ahora gana el CIAR sobre la vela fucsia de Pullback GC). EMAs 10/20 del CIAR y SMA 10/20 de "SMA by KGS" en grosor 1. En el 2m, la línea lila escalonada de Pullback GC ("EMA10 de la temporalidad", `plot_11`) quedó oculta en el gráfico (el código no cambió; la celeste y la naranja de 2m siguen). ⚠️ En una línea que cambia de color (con `colorer`) el grosor que se dibuja es el de la **paleta** (`palettes.palette_N.colors.K.width`), no `styles.plot_N.linewidth`. ⚠️ En esta versión de TradingView un plot se oculta con `styles.plot_N.display: 0` (`visible: false` no hace nada); los rellenos sí con `filledAreasStyle.fill_N.visible`. **Desde el 7-dic el CIAR v3 original está en TODAS las pestañas de TradingView** (MES, US500, SPX, CCL, NU/BE y NFLX) y se quitaron CIARG_V3 y "CIAR BTC" (este pintaba los cortes y el "precio a superar" de Polymarket, p. ej. "superar 202.03" en BE). Chandelier 1 × 2,5 hasta 1h y 22 × 3 desde 2h, sin velas, flechas, triángulos, stops ni sombreado. Se agrega por programa con `chart._chartWidget.model().model().createStudyInserter({type:'pine', pineId:'USER;0337e3a671fa4f179cc58e8c62defb65'}).insert()` (`createStudy` no acepta scripts propios). ⚠️ **Consecuencia: `gamma_daemon` busca `/CIARG_V\d/` en el gráfico del SPX y ya no lo encuentra**: si se vuelve a encender, no puede escribir los muros (y relanzará TradingView y avisará por ntfy). Para volver a tener muros en TV hay que poner otra vez CIARG en el SPX o adaptar el daemon. **CIARG_V3 no se borró**: sigue guardado en TradingView (v38) y su fuente quedó en `ciarg_v3.pine`. Explicación en palabras: `01_Sigma\mentoria alejandro\CIAR\Que_hace_el_CIAR_v3.pdf` (con copia de los dos .pine). El CIARG_V1 del SPX (el que usa el daemon de muros) no se tocó

## Archivos clave — `src/agrupar_trades.js`

**Una entrada = una operación en el registro** (8-dic, Guillermo: *"un mismo trade en un solo resultado, aunque salgamos con la mitad de los contratos y luego la otra mitad"*). `agruparPiernas(trades, abiertas)` junta las piernas que la simulación guarda por separado (mitad y resto, `parcial: true`) por `claveOperacion` (hora, señal, lado, orden, tt, entrada, extra): contratos sumados, salida y puntos promedio ponderados, usd sumado, `motivo` "mitad +5 (3) → stop (3)", `piernas[]` con el detalle; si el resto sigue abierto, `abierta`/`abiertos`. Solo presentación y conteo: la simulación y el saldo no cambian (verificado: 137 piernas → 104 operaciones, mismo total $2.125,70). Lo usan `resumen()` de `fondeo_demo.js` (`hoy.operaciones`, `dias[].operaciones`; `trades`, `aciertoPct` y `n` del día cuentan operaciones, y una con el resto abierto no cuenta todavía; `trades` crudo sigue igual), `filasUs500` (hoja US500 de la Demo Tasty: una fila por operación) y las pantallas `/fondeo.html`, Discord data ("Cerradas hoy") y `/mes.html`

## Archivos clave — `src/filas_fondeo.js`

**Futuros de la prueba de fondeo en todas las hojas de la Demo Tasty** (8-dic, Guillermo: *"que toda la información de futuros viaje por todas las hojas de trabajo de la bitácora... ver arriba en cada hoja cualquiera de las 4 estrategias para analizarlas en conjunto o separadas"*). 6.º libro **🏁 Futuros fondeo** (rosa) en `/tradier.html`: `filasFondeo(fondeoDemo.info())` convierte las operaciones de A, B, C y D (ya agrupadas, mitad + resto = una fila) en las filas de `armarLibros`, así salen en Calendario, Posiciones, Historial, Reportes, Curvas y Hoy; grupo = cuenta ("A · principal", "B · sombra", "C · validada", "D · CIAR"). El día es el **de sesión de MFFU** (la fila trae su `dia`; una entrada de las 8 pm cuenta para el día siguiente). Capital 4 × $50.000, saldo = capital + todo lo cerrado (incluye lo cerrado hoy, que el saldo de la cuenta no suma hasta las 4:10 pm). Desde v194 el filtro de grupo de **todos** los libros es de botones que se prenden y apagan (uno, varios o Todos; `LH.grupos`), antes una lista de una sola opción. En Historial cada operación muestra solo su resultado y cómo terminó (el cierre de la última parte), sin el detalle de las partes 50/50 (lo mismo en US500). **Reportes de los libros (v195)** con el esquema de Reportes de la cuenta real: período (desde/hasta), KPIs (resultado, ganancia y pérdida promedio, comisiones, factor de ganancia, esperanza, mejor y peor), win rate con rachas y peor caída, P&L por semana, tablas por cuenta, por tipo (compra/venta y temporalidad), por horario de entrada (noche/Asia, Londres, AM, PM, después del cierre), por duración, desglose mensual con acumulado y operaciones cerradas; vale para todos los libros. **Informe de futuros (v196, 8-dic; Guillermo pidió buscar en la web cómo reportan las bitácoras de futuros — Tradervue, TradeZella, guías de fondeo)**: Reportes suma *Por día de la semana* (todos los libros) y, si las filas traen `futuro` (solo Futuros fondeo), `reporteFuturos`: puntos por contrato, esperanza en R (1 R = distancia al stop de entrada, 20 pts, × contratos × $5; `futuro()` en `filas_fondeo.js`), R ganadora/perdedora, histograma de R, puntos y R por cuenta, y **MFE/MAE** (recorrido máximo a favor y en contra, en puntos). El MFE/MAE lo registra `simularDia` desde el 8-dic (`p.mfe`/`p.mae`, topes: el stop del lado de la pérdida y la meta; **no decide nada**, las pruebas de la simulación dan igual) y `agruparPiernas` toma el mayor de las partes; los días ya asentados no lo tienen. El Dashboard del libro trae en cada cuenta las barras de **cumplimiento de MFFU**: meta de ganancia, drawdown usado, límite diario usado hoy (con lo no realizado), consistencia del mejor día y días operados. **Horarios de futuros (v200, 8-dic; Guillermo: *"los horarios de los trades deben ser similares a lo que usa como referencia la prueba de fondeo"*)**: en Futuros fondeo y Futuros simulados la tabla *Por Horario* de Reportes usa las sesiones de la prueba (`franjaFondeoL` en `tradier.html`, mismas aperturas que `CONFIG.aperturas`): apertura de la sesión (6 pm → Asia), Asia (9:00 de Tokio → Londres), Londres (8:00 de Londres → 9:30), NY espera (9:30–10:00), NY mañana (10–12), NY tarde (12–3:55 pm) y fuera de horario (3:55–6 pm); Asia y Londres en su propia zona, el cambio de hora se ajusta solo. Los demás libros siguen con las franjas de NY. **Calendario de los libros (v197, v199)**: la casilla queda como antes (resultado y "N abre"); al tocar el día, el detalle dice además cuántas operaciones cerró, qué % ganó y, con varios grupos, el resultado de cada uno (A +321 B −50…). En v197 eso iba dentro de la casilla y Guillermo pidió dejarla limpia: *"que el dato surja cuando doy click"*; en futuros el "abre" también va por día de sesión (`diaApertura` = día de sesión: las entradas del domingo en la noche cuentan para el lunes, antes caían en el domingo). **🧪 Futuros simulados (v198)**: 7.º libro con noviembre (2 al 27) simulado con las reglas de hoy (`fondeoDemo.simulacionLista`, la misma de "Comparación con las mismas reglas"), cuentas A y B (C sin decisiones pasadas; D sin MES de noviembre, queda fuera si no tiene operaciones); aparte para no mezclar ensayo con la prueba real. La primera vez tras un despliegue dice "calculando" (se arma en segundo plano). Desde v204 (9-dic) el Calendario de cualquier libro, al entrar, salta al mes de la última operación si el mes en curso no tiene ninguna (`LH.mesAuto`): Futuros simulados abría en diciembre y parecía vacío. **Monitor SPX y Watchlist salieron del menú de la Demo Tasty** (8-dic; los paneles siguen en el código). Dashboard del libro: una tarjeta por cuenta (clic = su Historial). También en ⚖ Comparar y `/api/libros`. Solo presentación: no cambia la simulación

## Rueda Automatizada (Tradier)

Cuarto pipeline, independiente de los tres de SPX. Automatiza el ciclo completo
CSP → asignación → Covered Call → reinicio, ejecutando en **Tradier** (no TastyTrade, donde
vive la Rueda manual de JBLU/NU/GAP/SOFI).

Registro en `wheel_trading_executions.json` — **distinto** de `tradier_executions.json`
porque el ciclo tiene **fases que cambian en el tiempo sobre el mismo registro**, a diferencia
de un trade SPX que abre y cierra una vez. Config en `wheel_trading_config.json`, señales en
`wheel_trading_signals.json` (nombres deliberadamente distintos de `wheel_config.json`, que es
de la Rueda manual). Mutex propio `withWheelExecutionsLock` — hay 3 escritores periódicos.

**El único checkpoint manual es aprobar la señal inicial**
(`POST /api/wheel-trading/signals/:id/approve` → 404 si no existe, 400 si no está `PENDING`).
Todo lo demás corre solo. No hay precedente en SPX: el único endpoint manual de SPX
(`POST /api/spx/signals/:id/action`) solo cambia `status`/`notes`, nunca coloca una orden.

**Gate `IS_PRODUCTION` en todo**: en local responde `{ok:false, reason:'local'}` o deja una
nota `[DRY-RUN]` informativa (no silencio — hace falta poder verificar la decisión sin ver la
consola), nunca coloca una orden. Mismo sandbox que producción, mismo riesgo de doble
ejecución si local y Railway corrieran a la vez.

| Fase | Qué hace |
|---|---|
| **1 · Screener** | `checkWheelCandidates()` 1×/día (horizonte de semanas, no minutos) + `POST /api/wheel-trading/scan` para disparar a mano. Universo: screener Finviz "🔄 La Rueda" (`SCREENERS.rueda`, vía `GET /api/screener/:id`) ∪ lista manual (`cfg.screener.tickers`); si las dos quedan vacías cae al `watchlist.json`. Liquidez: IV Rank 30-60, delta 0.15-0.30, DTE 30-45, bid/ask <5%, OI >500. Gate técnico "3 Mundos" (`calcWheelEntryScore`, `minScore` 70): confluencia **diaria + semanal** — no 2m+15m como SPX, porque el horizonte es de semanas. Pesos: Fase Weinstein 40, rebote EMA10/20 o fractal diario 25, MACD diario con pendiente 20, GEX del subyacente 15 |
| **2 · Aprobar → CSP** | Cotiza el Put en vivo, coloca **limit al bid**, fija `entryPrice` y `costBasisTarget`. `checkWheelExecutionFills()` cada 30s confirma el fill vía `getOrder` + `verificarFillPorPata` |
| **3 · Gestión del Put** | `checkWheelPutManagementImpl()` cada 5 min. 4 triggers: extrínseco ≤5% del crédito original (**sin** el piso absoluto de $5 de Alejandro — se opera con acciones de precios muy distintos), delta ≥0.35 hasta 0.50, DTE≤21, ganancia ≥50-70% |
| **4 · Covered Call** | `findCoveredCallStrike` filtra **SIEMPRE `strike > costBasis`** (regla sagrada, sin excepción). Fase Weinstein **diaria** decide (no exige confluencia semanal — reacciona más rápido): Fase 4 → semanales 5-10 DTE, delta 0.25-0.35 (prima agresiva); Fase 1/2/3 → 30-45 DTE, delta ~0.15 (deja correr la revalorización) |

**Si el trigger dispara en Fase 3**, en orden: (a) si el costo base real ≤ fair value →
`readyForAssignment=true`, deja de defender; (b) si el Fractal de soporte está roto y el
precio lejos de la EMA20 (>4%) → roll defensivo al **mismo** strike sin exigir el piso de
prima; (c) si no, camina el strike hacia el fair value mientras siga superando el piso; (d)
si ningún strike/fecha da crédito neto, **no rola** (ntfy de atención manual, nunca fuerza un
débito — el Jade Lizard subsidiado quedó diferido).

**Reinicio del ciclo**: `checkWheelExpiryImpl` (cada 30 min) transiciona `CC_ACTIVA` vencida →
`CERRADO` (acciones ya no están = ejercida) o `ASIGNADO` de nuevo (acciones siguen = expiró
sin valor, vender otra Call). **Esa transición ES el reinicio** — no hace falta código aparte
porque `checkWheelCandidates` ya vuelve a considerar cualquier ticker sin filtrar por
historial.

**Fair Value (DCF)** como ancla de asignación, en vez del 20% fijo: proxy FMP
(`.../proxy/fmp/discounted-cash-flow?symbol=X`, sin auth nueva). Filtro de sanidad:
**descarta si el DCF es negativo o se desvía más del 65% del spot** (NU daba $64 = 4,7× el
spot; JBLU negativo). Sin fair value válido cae a `findBestCSPStrike` por delta.
`findAnchoredCSPStrike` elige el strike más alto entre spot y fair value que supere el piso.

**Piso de prima**: 2% mensual sobre el **nocional completo** (strike×100), no sobre el margin
real — decisión explícita del usuario.

**Al rolar, el crédito/día se compara contra TODOS los vencimientos** (`findBestRollDate`,
generalizado con `optType` para servir Puts y Calls) — la ventana 30-45 DTE es solo para la
entrada. ⚠️ Pero **nunca hacia un vencimiento más cercano**, y el gate mira el **crédito
neto**, no la prima de la pata nueva: `if (!rollDate || rollDate.premium <= 0)` dejaba pasar
un roll a débito, y más abajo `netCreditMin = Math.max(0, premium − costoCerrar)` lo aplanaba
a 0 y la orden salía igual. La orden hace lo correcto y no llena, pero **`ex.leg` ya quedó
sobreescrito apuntando a un contrato inexistente** — que es el síntoma raíz del loop de
re-adopción. Ambas reglas se aplican en las **tres** ramas (por norma, defensiva, respaldo).

**Diferencia clave Put vs Call**: ser asignado en una Call **siempre** es favorable (nunca se
vende por debajo del costo base), así que su roll no tiene lógica de "defender" — busca un
strike **más alto** con crédito neto; si lo encuentra rola, si no no hace nada (sin nota, sin
ntfy: no es un problema, es el resultado esperado). ⚠️ **La rama de gestión de la Call nunca
corrió en producción** (nunca hubo un ciclo en `CC_ACTIVA`) — no está validada contra un caso
real.

### Guards que existen porque ya falló
Un loop de re-adopción mandó **21 órdenes reales a Tradier por UNA posición** (2026-08-05),
una cada 5 min durante casi 2 horas, generando $2.712 de ganancia fantasma de una posición de
$127. El bucle era: `adoptar → rolar → la reapertura se rechaza → cerrar en falso →
re-adoptar → …`. Los frenos que quedaron:

1. **`adoptedSymbol`** — inmutable, escrito al adoptar. Ningún symbol ya adoptado se vuelve a
   adoptar, **sin importar en qué fase quedó su registro**. `leg` no sirve para recordarlo
   porque el roll lo sobreescribe. El guard recorre **todos** los registros, no solo los
   vivos.
2. **La pata vieja se reconstruye desde el último evento `ROLL`** (`fromStrike`/`fromExpiry`
   vía `buildOccSymbol`, probando `P` y `C` porque el evento no guarda el tipo). Si sigue en
   la cuenta, el registro **vuelve a esa pata y queda vivo** en vez de declararse flat. Antes
   se preguntaba solo por la pata **nueva**: un roll son dos órdenes, y si la reapertura se
   rechaza eso da "no está en la cuenta" y se concluía flat **sin preguntar nunca si la vieja
   sigue abierta**.
3. **30 min de enfriamiento entre intentos de roll, y se abandona tras 3 fallos
   consecutivos** con un ntfy una sola vez (un roll que falló 3 veces no se arregla
   reintentando). Un fill real reinicia el contador. El roll atómico protege la *posición*
   cuando se rechaza — no protege a la *cuenta* de que se lo pidan 21 veces.
4. **Dos cortes independientes en `detectarPutsHuerfanas`**: por **root** (SPX/SPXW nunca son
   de La Rueda, que opera acciones — no depende de leer ningún archivo) y por **registro**
   (cualquier symbol en `tradier_executions.json`). Antes aceptaba **cualquier** put corta:
   adoptó una pata 0DTE del direccional, la registró como ciclo de La Rueda y la cerró al
   instante inventando $700. Lo contable es lo de menos — el riesgo real es que
   `checkWheelPutManagementImpl` intente **rolar una posición que `checkDirectionalTPSL` está
   gestionando en paralelo**.
5. **`totalCreditAccumulated` se descuenta al revertir un roll fallido**, y el evento queda
   marcado `fallido: true` (no se borra: el intento existió y sirve para auditar). Se
   incrementa al **mandar** la orden, así que si no llena inflaba el costo base y el P&L del
   ciclo para siempre.
6. **`totalCreditAccumulated` solo se inicializa si es `null`** — antes se sobreescribía con
   `ex.creditReceived` en **cada** fill confirmado, borrando lo que los rolls ya habían
   acumulado. Los rolls y la venta inicial de la Call ahora suman su propia prima
   explícitamente.
7. **`trackedLegKeys` emite también las claves derivadas de los eventos de ROLL** — al tapar
   solo `ex.leg.optionSymbol` (que el roll sobreescribe), las patas anteriores del ciclo
   afloraban otra vez como "operación del broker" con plata ya contada. Las filas
   broker-only de La Rueda pasaron de 5 a **0** sin perder ninguna operación real.
8. **`reconcileClosedPnl` deduplica por pertenencia, no por conteo**: si el symbol/día ya
   tiene cierre registrado, ninguna fila extra entra (el sandbox **sí duplica filas**: el
   04-ago devolvió 3 del mismo call con costos distintos). Y la clave de La Rueda va **sin
   fecha** (`optionSymbol|*`): el broker cierra en otra fecha que nuestro registro — un symbol
   OCC ya identifica raíz + vencimiento + tipo + strike.

⚠️ **Limitación aceptada**: si alguna vez se cierra dos veces el mismo contrato el mismo día y
solo una queda registrada, la otra deja de aflorar. Es el precio de que Tradier no devuelva
`order-id` en `gainloss`. Se prefiere no mostrar un trade real no trackeado antes que inventar
uno que no existió.

### ⚠️ Sin `pnl` explícito, un ciclo sale como `pnlPending: true`
Antes `mapWheelExecution` anotaba `totalCreditAccumulated` entero — o sea "me quedé la prima",
que solo es cierto si el put expiró sin valor. **El error iba siempre a favor**, que es la
dirección peligrosa: PDD figuraba +$68 cuando el broker decía **−$88**, MARA +$49 contra
−$85, NU +$17 contra −$58, y encima en otro mes. La nota de esos registros decía "P&L no
verificable desde acá" y **era falso**: `getClosedPnl` lo tenía, con match exacto de symbol.

Ahora el ciclo sale visible en Historial como pendiente y **fuera de totales, curva,
calendario y win rate**. Excepción: `ENTRADA_NO_LLENO`, donde no hubo posición y el $0 sí es un
dato.

### Fecha de cierre — un ROLL no es un cierre
Orden de resolución, de más a menos confiable: **`ex.closedAt`** →
`reconciliado_manual_YYYY-MM-DD` → último evento (proxy, puede ser un roll) → vencimiento
**solo si ya pasó** → apertura. Más un guard final: **ningún proxy puede dejar la fecha en el
futuro**.

Es la segunda vez que esta función falló por la fecha. Los invariantes a sostener:
**`closeDate` nunca en el futuro**, **un roll no es un cierre**, y **un vencimiento nominal no
es un cierre cuando existe una marca real**.

**El cierre manual** guarda `closeOrderId` y `checkWheelExecutionFills` resuelve el P&L cuando
la orden llena (`pnlSource: 'cierre_manual_orden_real'`) — el cierre va a mercado y casi nunca
está lleno cuando el botón responde. Sin `closedAt` el ciclo se archivaba en su fecha de
**apertura** (ANET cerrado el 05-ago aparecía bajo el 03-ago: "no se veía" porque estaba dos
días atrás).

**Entrada forzada**: `POST /api/wheel-trading/force-entry` — igual al flujo de aprobación pero
**sin exigir el gate técnico/IV Rank/fair value**, a pedido del usuario para operar la lista
de su mentor. Marca `forced: true`. Tiene un **tercer nivel** de selección de strike (sin
bid/ask%/OI/ventana de delta ideal, solo 30-45 DTE y prima positiva — nunca se fuerza un
strike a débito).

**Fuera de alcance**: Jade Lizard / débito subsidiado, estimador real de requisito de margin
(**contratos fijos en 1**), switch de UI Tasty/Tradier.

**`GET /api/option-chain/:symbol` acepta `?limit=N`** (tope 15, para no disparar demasiadas
llamadas de `/market-data`). El límite fijo de 6 expiraciones nunca llegaba a 30-45 DTE en
tickers con vencimientos casi diarios (IBIT pasó de "sin strike válido" a encontrar uno
razonable). `force-entry` usa `limit=12`. **Al rolar hay que pedir la cadena sin filtro de
`expiry`** — filtrada a la expiración actual, `findBestRollDate` comparaba el roll contra sí
mismo.

---

## Demo Tasty — los libros (2026-11-16)

Pedido de Guillermo: quedan 3 bitácoras (Tasty real, Polymarket, Demo Tasty). La Demo Tasty (`/tradier.html`) tiene
**cuatro libros de $10.000 que nunca se suman**: Entradas Manuales (clics, `src/clic_real.js` — hoy todavía con $2.000,
se ajusta en la fase 2), Señales Sigma (`src/libro_senales.js`), Robot SPX (ejecutor `tasty_demo`; el resto del robot
migra de Tradier en la fase 2) e Iron Balls (Pipe + Alejandro, `src/ironballs_demo.js` con `disponibleLibro`).
Diseño aprobado: documento "Diseño Bitácora Demo Tasty" (claude.ai/artifact/T8MEB9kv34vPa4XGZHZ1ti).

- **Selector de libro** arriba de la app (`#libro-cabecera`, fuera de `.content` porque cada `.panel` es absoluto).
  El menú de la izquierda = libro Robot SPX. `GET /api/libros` da los cuatro lado a lado.
- **Señales Sigma**: el lector (`ironballs/lector.js`, modo `sigma`) barre "Notificaciones 5 de Opción Sigma" cada
  2 min de 9:30 a 16:00 ET y manda el texto a `POST /api/libros/senales/alerta` (clave `IRONBALLS_TOKEN`). Parser puro
  en `src/sigma_senales.js`. **30 min de vida** desde la publicación (o desde la próxima apertura si se publicó con el
  mercado cerrado); si no entra, `vencida`. **Sin meta diaria** en este libro. Llenado cruzando el spread en la cadena
  de TastyTrade + dry-run (comisiones reales); **nunca manda una orden**. `tick()` reintenta cada minuto en horario.
- **Señales Sigma emula una cuenta MARGIN** (18-nov-2026): cada posición aparta el margen que TastyTrade pide para
  esa orden sola (`isolated-order-margin-requirement` del dry-run, expuesto como `dr.margen` en `ejecutor_tasty`), no
  la pérdida máxima publicada; si no viene, la pérdida máxima. **Tope 75% del saldo** (`TOPE_MARGEN`). Margen de lo
  abierto recalculado una vez al día desde las 10:00 ET (`POST /api/libros/senales/margen` a mano); margen > saldo +
  latente = **llamada de margen** (`L.margenDia.llamada`): ese día no se abre nada nuevo.
- **Rolls y ajustes de los profes se replican** (18-nov-2026) sobre la MISMA posición del demo (`t.ajustes[]`, estado
  `pendiente_ajuste`; P&L de la operación completa = `cajaDe(t)` + cierre). Formatos: alerta con "ES UN ROLL" (cierra
  todo), rueda de Tarri ("📊 Roll CSP – X … 📅 a → b"), y foto de Luis ("Rolar posición" de Sigma Terminal) o texto
  libre → `src/sigma_gestion.js` (Claude). **Sin posición base = `ROLL_SIN_BASE`, no se abre nada** (decisión de
  Guillermo). Antes de llamar a Claude se exige que el mensaje nombre un activo abierto en el demo. **Los rolls se
  ejecutan desde las 10:00 ET** (`HORA_AJUSTES`, cadena estable); antes quedan en `pendiente_ajuste`.
- **Fechas AM**: los mensuales de SPX/NDX/RUT llegan como "(dic 18 AM, 2026)"; antes del 18-nov no se leían.
- **AM/PM manda sobre el calendario** (19-nov-2026): "Vencimiento PM" en la alerta o "(nov 20 PM, 2026)" en la pata = SPXW
  aunque sea tercer viernes. Ese día el IC de Luis se cotizó en el SPX mensual AM (otro contrato): −$144 contra +$85.
- **Cierre a decisión de Guillermo** (19-nov-2026): si al llegar el CERRADO del profe nuestro cierre (cruzando el spread)
  sale **más de 30% peor** que el precio publicado (`compararConProfe`, base mínima 0.05), NO se cierra: estado
  `pendiente_decision` y se le manda el link `GET /api/libros/senales/decidir/:id?c=<clave>` por **ntfy** y, desde el
  lector del PC (cola `POST /api/libros/senales/avisos-ws`), por **WhatsApp** (línea Colombia, chat propio) y **correo**
  (Gmail con `GMAIL_USER` + `GMAIL_APP_PASSWORD` de `ironballs/.env`: **Railway bloquea el SMTP**, "Connection timeout";
  el servidor solo lo intenta con `CORREO_DESDE_SERVIDOR=1`). La página muestra profe vs
  nosotros y el precio de ahora; botones POST "Cerrar ahora" / "Mantener" (un GET nunca ejecuta). Sin clic no se cierra
  nunca; recordatorio a las 15:30 ET una vez al día. La clave del link no sale en `/api/libros/senales` (`sinClave`).
- **Varias gestiones por mensaje** (19-nov-2026): el intérprete (`sigma_gestion.js`) devuelve `gestiones[]`, una por
  activo, y el libro aplica cada una a su posición. La foto "Gestion SOFI y MARA" de Facu traía dos rolls y solo se aplicó SOFI.
- **Vencimientos** (19-nov-2026, `liquidarVencimientos`, cada 5 min): desde las **16:05 ET** del día del vencimiento las
  patas vencidas se liquidan al **intrínseco** con el precio del subyacente (`precioSubyacente`): `last` si no hubo otra
  sesión desde ese día, `prev-close` si hubo exactamente una, `open` para el SPX AM del mismo día; con dos sesiones o más
  no adivina y avisa para revisar. Índices = efectivo; acciones ITM = en real habría **asignación** (el demo liquida al
  intrínseco y lo avisa). Un roll/cierre/decisión pendiente que no alcanzó a hacerse se anota como no ejecutado.
- **5491125371038 es Facu Melo**, no Gonza (verificado contra Sigma Terminal el 16-nov).
- **El lector de la línea USA corre en el PC** (Vultr solo puede la línea Colombia: grupo Operaciones). Si el PC no
  corre el lector, el Canal Oficial, el Chat VIP y el canal de Sigma no se leen.
- Barrido de Iron Balls: cada 2 min de 9:45 a 16:00 ET (antes cada 10 s de 9:00 a 16:15).
- **Iron Balls amplía los spreads de 5 pts a 10** (23-nov-2026, decisión de Guillermo, aplicada un lunes como excepción
  autorizada a la norma 2): en la demo de Pipe y en la de Alejandro, un spread de **crédito** más angosto que
  `anchoObjetivo` (10, env `IRONBALLS_ANCHO_PTS`; 0 = copiar al profe) se abre con la corta del profe y la larga corrida
  (7340/7345 → 7340/7350). El stop escala solo con el ancho (−$150 → **−$300**) y el TP sigue en **50% del crédito**
  (~$155 con el crédito típico de ~$3,10): **stop ≈ 2× TP**, la opción (b) que eligió. Antes, con 5 pts: TP ~$109 contra
  stop $150 (1,4 a 1). El registro guarda `ampliado`, `largoSenal`, `anchoSenal` y la `clave` del profe (su CLOSED la
  sigue encontrando); `diferenciaVsPipe` queda en `null` porque ya no es el mismo trade. Débitos y la ejecución de Pipe
  en Tradier no cambian. Los 9 trades anteriores (todos de 5 pts) no se promedian con los nuevos.
- **Depuración de la Demo Tasty (10-dic-2026, v218)**: **Entradas Manuales sale del selector** (`display:none`; un `demoTastyLibro` guardado en `manual` abre el Robot SPX; código y datos siguen; los verticales del clic maestro se guardan ahí y se ven en la hoja 3 en 1 de la Bitácora Futuros). Quedan Señales Sigma, Robot SPX, Iron Balls y Comparar. **La Rueda sale del menú** (`display:none`). **Buying Power rehecha (v220)**: la vieja le preguntaba a Tradier (401 desde el 1-dic) y salía en blanco; ahora es una tarjeta por libro vivo (Señales Sigma, Robot SPX, Iron Balls) con disponible, saldo, apartado por lo abierto y % usado, de `/api/libros` (`LIBROS_VIVOS`; la vieja queda como `loadBPTradierViejo`). Los libros no se suman. **Comparar** muestra solo esos 3 libros (antes también Entradas Manuales y Futuros fondeo). **Las hojas del Robot SPX leen su libro del demo (10-dic, v222)**: hasta ese día leían la cuenta de Tradier (`/api/transactions-tradier`, que desde el 1-dic responde `closedPnlRows is not iterable` por el 401) y **todas salían vacías**. Ahora Calendario, Posiciones, Historial, Reportes, Curvas y Hoy del Robot SPX usan las filas del libro (`/api/libros/filas`, clave `robot`; `mostrarHoja`/`cargarHojaLibro` ya no lo excluyen), con el filtro de grupo = estrategia. **Dashboard**: interruptores y pánico arriba; la tarjeta «Robot SPX · demo TastyTrade» (`loadDemoTastyTradier`, de `/api/libros/robot`) trae saldo, hoy/meta, disponible, cerrados, peor racha y una tarjeta por estrategia (neto, % ganados, abiertos, hoy, dónde ejecuta); lo de abajo (cuenta de Tradier) queda escondido (`window.DASH_TRADIER_VIEJO` lo vuelve a mostrar). **Rendimiento** rehecha por estrategia (Guillermo: *"rehacerla por estrategia"*): curva del saldo del libro y una tarjeta por estrategia con su curva acumulada, % ganadas, promedios, factor de ganancia, peor caída, hoy y abiertas (`loadRendimiento`; la vieja queda como `loadRendimientoViejo`). **IA Análisis** (`/api/ai-chat-tradier`): el contexto ya no es la cuenta de Tradier sino los tres libros vivos (Señales Sigma, Robot SPX, Iron Balls) con todas sus operaciones, de `/api/libros/filas`.
- **Robots al demo de TastyTrade (10-dic; Guillermo: *"se pueden pasar esos robots al demo de tastytrade?"* → *"si, dale"*)**: Reversión, Mediodía e Iron Condor pasan uno por uno al demo, como el direccional (marca cruzando el spread + `/orders/dry-run`, nunca una orden). Interruptor `trading.ejecutorPorFamilia[FAMILIA]` = `'tradier'` (default) | `'tasty_demo'`; `GET/POST /api/robot/ejecutor {familia, modo}` (lee la config completa, gotcha 2). Solo cambia dónde se ejecuta: reglas, horarios, TP y stops iguales. **Paso 1 — Reversión de apertura** (`checkReversionAperturaVuelta`): con `tasty_demo` abre con `ejecutorTasty.abrirDemo` (registro `broker:'tasty_demo'`, `filled` en el acto, `isCredit:true`), su monitor (`checkAlejamientoSMATPSLImpl`) salta los chequeos de Tradier y cierra con `cerrarDemo` + `asentarCierreDemo`; sale en el libro Robot SPX como «Reversión». **Paso 2 — Mediodía e Iron Condor (0DTE, 1DTE y condor de débito)**: `ejecutor_tasty.cuerpoOrden` arma 2 o 4 patas (`paresDe`: vertical, iron condor/mariposa, condor de débito); `checkMediodia` y `checkIronCondor` abren con `abrirDemo` y `checkIronCondorTPSLImpl` cierra con `cerrarDemo` (sin `verificarCierreAnterior`/`frenoDeCierre`, que son de Tradier). Encendidas las tres familias en producción el 10-dic (`ejecutorPorFamilia` = `tasty_demo`).
- **Espejos del Robot SPX vencidos (10-dic)**: Tradier no autoriza la cuenta desde el 1-dic, así que sus ejecuciones nunca pasan a cerradas y 4 Mediodía (espejo) de noviembre (17, 20, 24 y 25-nov) quedaron «abiertas» semanas. `espejo_robot.tick()` ahora liquida al intrínseco todo gemelo cuyo vencimiento ya pasó, con el cierre oficial del SPX de ese día (`cierreSubyacente`, Yahoo `^GSPC` diario, caché 1 h en `cierresSpxDiarios`), `closeReason: 'VENCIMIENTO'`, sin comisión de cierre. Corre en la ventana del espejo (9:30–16:30 ET).
- ⚠️ **Iron Balls de Pipe no leía ninguna apertura desde el ~17-nov** (arreglado el 10-dic): Sigma agregó la raíz y la sesión dentro del paréntesis de cada pata — `Call 7245 (Dec 7, 2026 · SPXW PM)` — y la regex de `parsearAlerta` (`src/ironballs.js`) exigía `)` justo después del año. 14 aperturas quedaron `NO_SOPORTADA` («no se pudieron leer las patas») y sus CLOSED salían `CIERRE_SIN_POSICION`: por eso el demo de Pipe tiene una sola operación (18-nov). Ahora acepta el agregado opcional y guarda `raiz`/`sesion` en cada pata; prueba en `pruebas.js`. Alejandro no tuvo entradas desde el 4-dic porque solo publicó fotos que no son OptionStrat (niveles y comentarios), no por un error.
- **5.º libro: US500 futuros — APAGADO desde el 9-dic-2026** (Guillermo: *"bórralo... deja el código y los datos guardados, podría servirnos más adelante"*: fuera de la Demo Tasty, de `/api/libros` y `/api/libros/filas`, sin ciclo; `src/us500_demo.js` y `DATA_DIR/us500_demo.json` quedan, se reenciende con `US500_ENCENDIDO=1` en Railway y quitando el `display:none` del botón en `tradier.html`). Lo que sigue es cómo funcionaba (3-dic-2026, `src/us500_demo.js`, Guillermo: *"las entradas de SPX llevémoslas a la bitácora
  tradier... US500 futuros... entrada en futuros, no en opciones"*; arrancado un jueves como excepción autorizada a la norma 2).
  La señal 15m/2m de Discord data ejecutada sobre el **precio del SPX** como un futuro de **$5/pt** (un MES), teórico, sin
  órdenes. Dos sub-cuentas en el mismo libro: `15m` y `5m`, una posición a la vez cada una, 9:30–3:55 pm (medio día: 5 min antes
  del cierre). Reglas de A y B del 3-dic: 6 contratos, stop 20 que sigue al mejor precio, la mitad a +8/+5 y el resto a +12/+10,
  comisión $1,90. **Sin ninguna regla de MFFU.** $10.000, **desde el 4-dic** (el 3-dic corrió un día y dio −$550: 3 ventas contra una mañana alcista; Guillermo lo reinició de cero. Cambiar `CONFIG.inicio` borra lo guardado y arranca otra vez). Igual que la prueba de fondeo: cada día se recalcula
  entero desde las velas de 1 min (`DATA_DIR/us500_demo.json` guarda los días cerrados). `GET /api/libros/us500`; entra en
  `/api/libros` y `/api/libros/filas` (clave `us500`, grupo = sub-cuenta). Apagar con `US500_APAGADO=1`. Para qué: comparado
  contra A y B de la prueba de fondeo (mismas señales al precio del MES) mide lo que cuesta señal SPX + ejecución MES (FONDEO-MES-1).
- Registro en Excel (fuera del repo): `senales-sigma/exportar_excel.py` → `Registro_Senales_Sigma.xlsx` y
  `01_Sigma/Pipe/IRON BALLS - señales/Registro_Iron_Balls_Demo.xlsx`.

**28-dic — el Direccional del 23-dic que se quedó abierto (tex-1798038588492).** Bull call 7335/7345 de 1 contrato, abierto el
23-dic a las 10:09 ET con débito de 5,00 y vencimiento ese mismo día. TastyTrade se cayó esa tarde: `checkDirectionalTPSL` no pudo
cotizar ni hacer el seguro de las 15:30 y el registro quedó `filled` con las patas ya vencidas. Como `hasLocalOpenSPXWPosition()`
no mira el vencimiento, frenó al Direccional (`POSITION_OPEN` desde las 9:45) y al Iron Condor 0DTE (desde las 10:00) todo el
24-dic, y habría hecho lo mismo el 28-dic. Para estos registros de la demo no hay liquidación al intrínseco. Con el sí de Guillermo
(28-dic, antes de la apertura) se cerró por `POST /api/tradier/executions/:id/patch` con el cierre oficial del SPX del 23-dic
(7.378,44, comprobado en Yahoo): el spread vale su máximo, 10 → +$500 brutos, +$496,56 netos (sin comisión de cierre al vencer),
`closeReason: 'MANUAL'`, `paperExit.fuente: 'vencimiento'` y el detalle en `cierreManual`. Queda pendiente decidir si el robot los
liquida solo (o si `hasLocalOpenSPXWPosition` ignora lo ya vencido).

**29-dic — Dashboard común de los libros (Opciones y Futuros; solo pantalla, sw v313).** Guillermo (29-dic), sobre el Dashboard de la Bitácora Tasty real: *«toma esa como base y organiza las bitácoras de opciones y de futuros… que sean similares»* y, tras la propuesta, *«sí, prográmalo y súbelo»*. Hasta entonces cada libro abría distinto: Robot SPX con el Dashboard viejo de Tradier (filtro, 6 tarjetas y comparativa, leídos de las ejecuciones del sandbox), Señales Sigma e Iron Balls con 4 tarjetas propias y Futuros fondeo con un cuadro por cuenta. Ahora los cuatro abren con el de la Tasty real: `[filtro] [Saldo · P&L Hoy · P&L Realizado · Win Rate · Profit Factor · Max Drawdown] [Curva de Capital: Bar|Line · Daily|Weekly|Monthly · Acumulado|Periodo] [Posiciones Abiertas | Últimas Operaciones]` y, debajo, lo propio de cada libro (en Robot SPX los interruptores «Encendido por estrategia» siguen arriba de todo, pedido del 28-sep, y las tarjetas por estrategia debajo). Única diferencia con la Tasty real: «P&L Hoy» donde ella tiene «P&L Total».

**Dónde está.** Bloque «DASHBOARD COMÚN DE LOS LIBROS» de `public/tradier.html` (`cargarDashboardL`, `pintarDashboardL`, `dcDibujar`, `dcSet`, `dcGrupo`) y un contenedor `#dc-<libro>` al principio de cada panel (`#dc-robot` en `#panel-dashboard`, `#dc-senales`, `#dc-ironballs`, `#dc-fondeo`). El Dashboard viejo de Robot SPX quedó oculto en `#dash-viejo` (`display:none`, código intacto) y se quitó la fila de 5 tarjetas de «Robot SPX · demo TastyTrade» (ahora «Por estrategia»). Señales Sigma conserva solo «P&L del mes» y «Esperando entrar», e Iron Balls solo «Pipe» y «Alejandro / Emerson»; en Futuros las tarjetas por cuenta siguen y ahora respetan el filtro (`pintarTarjetasFondeo`). El filtro por grupo se sacó a `filtroGruposL`/`rotuloGrupoL` para que las hojas y el Dashboard compartan los mismos botones (en Robot la etiqueta pasó de «Sesión» a «Estrategia»).

**Fuente y fórmulas.** `filasDeLibro(libro, true)` = `GET /api/libros/filas` (la misma de Calendario, Historial, Reportes y Curvas, así que el Dashboard no puede contradecirlas) más `GET /api/libros` solo para `disponible` y `metaDia` (si falla, el Dashboard sigue sin eso). Saldo = capital + Σ neto de lo cerrado; P&L Hoy = Σ neto de lo cerrado con `dia === hoy` (fecha de Nueva York; en futuros, día de sesión de MFFU); Win Rate = ganadas / cerradas; Profit Factor = Σ ganancias / |Σ pérdidas|; Max Drawdown = peor caída del P&L acumulado operación por operación, en % del pico del libro (con una cuenta de futuros marcada, sobre el capital de esa cuenta). El **Saldo es siempre el del libro entero** (como el Net Liq de la Tasty real); el resto sigue el filtro de `LH.grupos` (vacío = Todos; todas las simuladas marcadas = Todos; «R · MFFU real» solo cuando se marca) y con filtro la curva es el P&L de lo marcado desde $0. Cada carga pide datos frescos; sin auto-refresco (igual que las hojas).

**Verificación (29-dic, datos de producción).** Con un servidor local de solo lectura que servía `public/` y reenviaba los GET de `/api/*`: las cuatro pantallas, los tres desplegables de la curva, el filtro (incluido «R · MFFU real»), `futuros.html` con el Dashboard incrustado y las hojas Historial y Posiciones con el filtro refactorizado, sin errores en consola. El Max Drawdown del Robot (−$2.110,84) y su saldo ($8.604,68) coinciden con el servidor. Cifras de referencia sin filtro: Robot SPX 95 operaciones, −$1.395,32, hoy +$64,96 (7), 52,6 % de aciertos, PF 0,87; Señales Sigma 38 operaciones, −$585,21, 55,3 %, PF 0,52 (9 abiertas, latente −$405,96); Iron Balls 17, −$458,84, 76,5 %, PF 0,67; Futuros fondeo (7 cuentas simuladas) 408 operaciones, +$1.891,45, saldo $15.891,45, hoy +$476,70 (14), 59,3 %, PF 1,05, Max Drawdown −$5.470,80; la cuenta B sola, 76 operaciones, +$3.591,85, PF 1,60. `scripts/pruebas.js --local`: 863 pruebas (la batería no lee ningún HTML).

**29-dic — «Hoy» de Futuros por cuenta (solo pantalla, sw v314).** Guillermo (29-dic): *«revisemos la bitacora de futuros… donde dice hoy debemos organizar de tal manera que en la hoja hoy podamos ver claramente el resultado de cada estrategia en el dia… podria ser un total que cuando le de click despliegue las filas de los trades ejecutados en esa estrategia»* y, tras la propuesta, *«sí, prográmalo»*. Antes, «Hoy» en los libros de futuros era una lista plana de «Cerradas hoy» con las operaciones de todas las cuentas mezcladas: para saber cómo iba cada estrategia había que contarlas a mano. Ahora `HOJA_LIBRO.today` llama a `hoyFuturosL(x)` (`public/tradier.html`) cuando `esFuturosL()` (Futuros fondeo y el simulado, oculto).

**Qué se ve.** Las 4 tarjetas de arriba quedan como estaban (Resultado de hoy, Abiertos hoy, Abiertas ahora —con su latente— y No entraron hoy) y debajo va la tarjeta **«Resultado por cuenta»**: una fila por cuenta con *Trades* (cerrados hoy), *Ganó*, *Perdió*, *Neto del día* y *Abiertas ahora* (cantidad y latente, rotulado «latente» porque todavía no cuenta); las cuentas sin cerradas hoy ni abiertas salen apagadas («sin operaciones hoy») y no se despliegan. Al pie, **«Total del día»**. Debajo siguen las tarjetas «Abiertas ahora» (con el botón «✕ Cerrar») y «No entraron hoy» (solo si hay), sin cambios.

**Cómo se usa.** Al tocar una cuenta se despliega la lista de sus operaciones de hoy (Abierta, Cerrada, Operación, Entrada, Salida, Comisiones, Neto, Motivo) y, al final, las que siguen abiertas. «Abrir todas» y «Cerrar todas» van arriba a la derecha. Lo desplegado se recuerda por cuenta (`LH.hoyAbiertas`) al repintar: cambiar el filtro de cuentas, «Actualizar» o recargar los datos no lo cierra.

**Qué cuenta como «hoy».** El mismo de las demás pantallas: la fecha de calendario de Nueva York (`x.hoy`, la que usa «P&L Hoy» del Dashboard), así el «Total del día» cuadra con el Dashboard. Medido con datos de producción hacia las 19:00 ET: 14 trades, 8 ganados y 6 perdidos, +$476,70 (B +$329,40, C +$43,50, D1 MNQ −$356,40, D1 −$210,30, D2 +$321,90, D4 +$348,60, A sin operaciones). Una operación abierta de noche (el día de sesión de MFFU cambia a las 6 pm) no suma a «Trades» hasta que cierre y mientras tanto sale en «Abiertas ahora».

**El filtro de la cabecera manda.** Con «D2» marcada solo hay una fila y el total es el de D2; «R · MFFU real» solo aparece si se marca su botón (no entra en «Todos», como en el Dashboard y las Curvas).

**Qué no cambia.** La «Hoy» de Robot SPX, Señales Sigma e Iron Balls (siguen con «Cerradas hoy» plana), la simulación y los endpoints: todo sale de las mismas filas de `/api/libros/filas`.

**Verificación (29-dic).** Con el servidor local de solo lectura (servía `public/` y reenviaba los GET de `/api/*` a producción) y Chrome: la tabla con los números de producción de arriba; despliegue de una cuenta y de todas con «Abrir todas» / «Cerrar todas» (6 detalles, las 6 cuentas que operaron); persistencia al pasar a «D2» y volver a «Todos»; la cuenta real sola (4 trades, −$175,18); `futuros.html?hoja=today` con la hoja incrustada; y las hojas «Hoy» de Robot SPX y Señales Sigma sin cambios. Con dos posiciones abiertas simuladas solo en la página (nada se escribió en el servidor) se revisó la columna «Abiertas ahora» y el detalle; ahí salió un defecto de forma —el latente negativo se leía «--$61.20», con el «~» pegado al signo— y quedó como «−$61.20 latente». Sin errores en consola. `node scripts/pruebas.js --local`: 863 pruebas.

**Pendiente, con el sí de Guillermo (opcional):** la barra fija superior de la Tasty real y alinear otras hojas.

---

## 3b · Reversión de media mañana — Alejamiento de SMA (playbook Luis Silva) — EN SOMBRA

El precio se aleja de la SMA8 ("el imán técnico") pero no puede quedarse lejos, y se opera el
regreso. **Usa SMA simples** (`calcSMA`/`calcSMAArray`), no EMA como el resto del sistema —
indicador explícitamente distinto.

**Regla estructural: "5 minutos DECIDE, 2 minutos AFINA".**

- **El Juez (5m)**: alejamiento, RSI, dirección, compás de medias. `closes5` con su filtro
  original — ninguna decisión de **entrada** puede cambiar sin tocar esto.
- **El Bisturí (2m)**: afina el momento de entrada. *"nunca decide el setup, solo afina"*.
- **El stop se valida en 5m**, no en 2m (desde 2026-08-05): decidir cuándo la tesis quedó
  invalidada **es** una decisión de setup. Un stop en el extremo de la vela de 2m está
  **exactamente en el nivel del ruido** — rango mediano de una vela de 2m **4,58 pts** contra
  excursión adversa mediana durante el hold **4,70 pts**. Eso explicaba el 77% de cierres por
  `PRECIO_INVALIDACION` contra 22% por objetivo: un perfil de tendencia, invertido respecto
  de la tesis. El stop usa un array aparte (`bars5`, con `high`/`low`); sin velas de 5m
  utilizables cae al comportamiento anterior (2m) en vez de quedarse sin stop. Los nombres
  `entryCandleLow`/`entryCandleHigh` se conservan aunque el ancla ya no sea la vela de 2m.
  **`stopTimeframe`** (`'5m'`/`'2m'`) se graba en cada ejecución — es lo que permite separar
  las muestras, porque `algoVersion` saca su huella de la **config** y esto fue un cambio de
  **código**.

  ⚠️ **Lo que NO está demostrado es que mejore la plata.** Un stop 1,66× más ancho produce
  pérdidas más grandes; si la pérdida media creciera en la misma proporción, la mejora del
  win rate se **cancela exacto**. Se espera que crezca menos (el delta neto del spread
  amortigua, no escala lineal con los puntos del índice) pero eso solo se mide con trades
  reales. **La variable a seguir es la pérdida media, hoy en $39.**

**Salida — por precio del SPX, no por % de crédito** (decisión explícita del usuario,
distinto del resto del sistema). `checkAlejamientoSMATPSL()` cada 15-20s (más rápido que los
otros porque el hold es de 2-10 min): **TP** cuando el precio toca/cruza la SMA8, **SL** en
la ruptura del extremo de la vela ancla, **time stop** (`maxCandlesTimeStop`) si no avanzó.
Por eso `checkDirectionalTPSL` la **excluye explícitamente**
(`e.strategyFamily !== 'REVERSION'`) — dos monitores no pueden competir por la misma
posición.

*Simplificación conocida:* `ex.smaTarget` se congela al entrar, no se recalcula en vivo cada
15-20s (evita reconstruir todo `buildSPXContext` en un loop rápido).

**Sizing por riesgo real en dólares** (`sizeContractsByRisk`), la "división sagrada" de Luis
—*"la configuración del trade se hace del riesgo hacia el tamaño, nunca al revés"*—: riesgo
permitido (capital de `tradier.getBalances()` × `riskPctPerTrade`) ÷ pérdida estimada por
contrato (`shortDelta × distancia_en_puntos × 100`). Usa el **delta real** de la pata corta
que ya devuelve `findStrikesByDelta`, más preciso que el 30% fijo del ejemplo mental de Luis;
y la distancia en puntos se conoce *antes* de entrar (la vela ancla ya está cerrada).
Redondeo **hacia abajo**, y **si ni 1 contrato cabe se fuerza 1 de piso** (decisión explícita
del usuario — nunca deja de operar por esto, a diferencia de la lectura literal de Luis).

**Exclusividad de posición asimétrica, a propósito**: NO usa `hasOpenPosition('SPXW')` —
tiene su propio slot (chequea ejecuciones con `strategyFamily === 'REVERSION'`), así que
dispara aunque haya un IC o direccional abierto. **En la dirección contraria sí hay efecto**:
si esta tiene posición abierta, el `hasOpenPosition('SPXW')` de las otras dos SÍ la ve
(Tradier no distingue posiciones por estrategia) y se pausan solas mientras dure (2-10 min).
Inevitable sin tracking por estrategia a nivel del broker; el impacto es chico dado lo corto
del hold.

**El GEX ya no es gate duro.** Lo fue entre el 2026-07-14 y el 2026-07-21, y bloqueó **4 días
completos** (240/240 chequeos en `GEX_NOT_POSITIVE` cada día, sin llegar nunca a calcular el
score) por una discrepancia entre nuestro cálculo interno y Sigma Terminal. Del 2026-08-19
(`6084471`) al 2026-08-24 el GEX negativo hacía fallar el check `regimen_gex` y restaba su
peso de 10 sin anular la entrada (*"que le baje puntos pero que no anule la entrada"*).
**Esa decisión quedó reemplazada el 2026-08-24** (`171152f`, decisión del usuario): hoy
`weights.regimen_gex` pesa **0** — el GEX no suma ni resta — y sus 10 puntos pasaron a
`alejamiento_sma8` (45 → 55), con `minScore` 75 → 72. Como el alejamiento es puerta, darle
más peso no premia el estiramiento: lo saca de la canasta que puntúa y **baja el umbral
efectivo** (de 54,5% a 37,8%). Motivo: una reversión alcista nace de una caída que el
Weinstein 5m y el compás leen en contra, y con el GEX negativo dando 5 de 10 el techo
alcanzable (45,5%) quedaba debajo del mínimo (54,5%) — era matemáticamente imposible entrar.

**Fuera de alcance:** el cierre de gap en apertura y la "regla de los segundos" (entrar en
los últimos 15-30s de formación de la vela) no son implementables con polling — se opera
sobre la vela ya cerrada, igual que el resto del sistema. Tampoco hay tiers "5 estrellas": un
solo umbral pass/fail.

Las ~460 líneas de historia de calibración de este pipeline (bandas graduadas, la meseta
óptima, los repesajes, el caso de estudio del 8 de julio, el gate duro de GEX) están en el
histórico § *Alejamiento de SMA*.

## 7. Órdenes zombi del sandbox bloquean señales nuevas

Las órdenes de prueba quedan `pending` indefinidamente; mientras existan,
`hasOpenPosition`/`hasLocalOpenSPXWPosition` las cuentan como trade en curso.
`cleanupStalePendingOrders` cancela pending >10 min, **pero Tradier puede responder
`HTTP 400 "order not available to be canceled"`** y ese error se pierde en un
`console.error`. Si el sistema deja de generar señales sin motivo, revisar
`tradier.getOrders()`. **Bug abierto:** que el broker rechace una cancelación debería
avisar, no reintentarse en silencio.

## 11. El sandbox de Tradier rechaza ~6 de cada 10 órdenes, en apagones por bloques

**No es nuestro payload.** Medido el 2026-09-03 con 62 sondas `preview=true` mandando la
misma vertical cada 2 minutos:

| | muestras | fallos | |
|---|---|---|---|
| Mercado **cerrado** | 33 | 0 | **0%** |
| Mercado **abierto** | 29 | 17 | **59%** |

Y no es una franja horaria fija: son **bloques de 10 a 40 minutos** que aparecen y se van.
Ese día: caído 9:30–9:32, bien 9:34–9:44, **caído 9:46–10:24 (38 min seguidos)**, bien
10:26–10:36. Las órdenes reales de producción dan lo mismo o peor — **89% de rechazo el
1-sep** (31 de 35) y **82% el 2-sep** (18 de 22).

Con el mercado cerrado aceptó 33 de 33 la misma orden, con los mismos strikes, que después
rechazó 17 veces. Es el motor de órdenes de Tradier, no nosotros.

⚠️ **Tradier devuelve fallos de su propio servidor bajo un HTTP 400**, con el cuerpo
diciéndolo (`"error":"Unexpected server error"`). Eso es una mina: `_req` no reintenta los
4xx —con razón— así que un fallo transitorio disfrazado de 400 se abandona en silencio.
`esFalloDelBroker()` (`src/apagon_broker.js`) mira **el cuerpo, no el código**.

**Lo que NO se hace:** reintentar más fuerte. Un bloque de 38 min se come cualquier setup de
0DTE, y un `POST /orders` no es idempotente. El reintento sano sigue siendo el ciclo
siguiente de la estrategia. Lo que sí se hace es **decirlo**: un ntfy por bloque (no por
intento — el 1-sep hubo 20 rechazos en 23 min), los eventos `APAGON_BROKER_INICIO`/`_FIN` en
el strategy log con el costo en setups, y `GET /api/spx/apagon-broker` para la Torre.

Histórico § *Los apagones del sandbox de Tradier*.

### Nombres por familia (20-dic-2026)

Guillermo: «cuáles son padre y cuáles son hijas… para ver cómo las renombramos». Dos padres: el Pullback de EMAs (señal de Alejandro de Discord data) y el CIAR (Chandelier). A → PB-15 (solo señal 15/2), B → PB-15+5 (15/2 y 5/2; en diciembre 20 piernas de 15 y 78 de 5), C → PB-Manual, D1 → CIAR-5, D2 → CIAR-2, D3 → CIAR-2 Alinear, D4 → CIAR-2 Filtro. Solo pantalla, libros, avisos ntfy (usan `etiqueta`) y la IA de futuros; los id A/B/C/D/D2/D3/D4, el estado guardado y las reglas no cambian. Las casillas de `hiro.html` conservan sus claves (`botA`, `botB15`…), solo cambia el texto.
- 20-dic, más tarde: Guillermo «ponle los dos nombres» → se muestran juntos: «A · PB-15», «B · PB-15+5», «C · PB-Manual», «D1 · CIAR-5», «D2 · CIAR-2», «D3 · CIAR-2 Alinear», «D4 · CIAR-2 Filtro». La etiqueta chica sobre la vela en Discord data sigue corta.

## Discord data — la Bola 8 perdida se recupera del canal (29-dic-2026)

Guillermo (29-dic): *«actualiza bola 8, revisemos qué pasó el 23 de diciembre»*. Los informes de Bola 8 (uno cada 15 min, 9:46 → 15:47 NY; un mensaje de texto y dos imágenes) quedan en el canal de Discord: a diferencia de las plataformas de video, **lo que el capturador no guardó se puede bajar después**. `confluencia.py` solo lee el informe más nuevo, así que lo atrasado nunca se lee solo.

**Qué pasó en cada hueco (medido en logs y en el servidor):**
- **23-dic:** `confluencia.py --continuo` no arrancó hasta las 11:38 (la corrida del día anterior, `archivar_mega.py`, seguía colgada; ya arreglado con `limpiar_huerfanos.ps1` y `archivar_mega_tope.ps1`). A las 12:46 el barrido reabrió su navegador y a las 12:47 Discord mostraba la pantalla de login: sin capturas hasta que Guillermo reabrió la sesión el 28-dic a las 10:15. El 24-dic quedó con 0 informes.
- **29-dic, 10:02–12:32:** el PC estuvo dormido de 9:58 a 12:55 (Kernel-Power 42, motivo «Button or Lid»). Ese motivo explica suspensiones en horario de mercado el 15, 17, 18, 21 y 22-dic (6 de 11 días entre el 14 y el 29-dic); cerrar la tapa y el botón de encendido están en Suspender con cargador y con batería. Cambio de energía propuesto, pendiente del sí de Guillermo.

**Lo recuperado (después del cierre, con el perfil de Discord libre):** 89 informes de 23, 24, 28 y 29-dic bajados del historial del canal (Chrome headless con `discord_profile`; archivos con el mismo nombre que el capturador en vivo, `capturas/<día NY>/bola8_<AAAAMMDDhhmm UTC>_texto.txt|_paneles.png|_sonar.png`). Se subieron a `POST /api/capas/discord` solo los que el servidor no tenía a ±150 s: 46 registros (20 del 23-dic, 14 del 24, 1 del 28 y 11 del 29). Quedaron 25 / 14 / 25 / 25 informes en el servidor, sin duplicados. El 23-dic, comparado con el SPX: la dirección acertó (12 de 12 «Up» por la mañana) pero el cierre previsto quedó 39–65 puntos por debajo del real (7378,14).

**Trampas que dejó (para la próxima vez):**
1. **El orden de las dos imágenes de un informe no es fijo** (a veces llega primero el Sonar, a veces los paneles). Nombrarlas por orden de llegada dejó 50 pares cruzados: el lector no sacó la curva y 38 registros subieron **sin curva** (13 del 23-dic, 14 del 24, 1 del 28 y 10 del 29). Corregido por contenido —el Sonar tiene un solo marco de gráfico; los paneles, cuatro—, en disco y en el servidor (las capturas de hoy, sobrescritas con el mismo nombre). Las 38 curvas ya se leyeron bien, pero el servidor no tiene cómo corregir solo la curva de un registro (`POST /api/capas/gexbot-classic` lo hace solo con GexBot y `/api/capas/limpiar` borra el día entero): siguen sin curva hasta decidir cómo completarlas (§ siguiente).
2. **Solo con el mercado cerrado:** el perfil de Discord no se abre dos veces (el barrido lo usa hasta las 16:02) y `GET /api/capas` devuelve en orden de archivo (`src/semaforo_conf.js` toma la última Bola 8 del archivo): sumar informes viejos de hoy en pleno mercado haría que las luces de confluencia lean una Bola 8 vieja.
3. Las capturas locales de días pasados se archivan a MEGA y se borran del disco.

**Sin cambios de código.** Las herramientas (`recuperar_bola8.mjs`, `subir_bola8.py`, `clasificar_bola8.py`) viven en la carpeta temporal de la sesión y no son permanentes. Pendiente, con el sí de Guillermo (las 38 curvas: § siguiente): volver permanente el relleno de Bola 8 (herramienta posterior al cierre o que `confluencia.py` lea también las marcas atrasadas) y el ajuste de energía del PC.

## Discord data — completar la curva de la Bola 8 ya guardada (31-dic-2026)

Guillermo (30-dic, otra vez *«actualiza bola 8»*; 31-dic, a la propuesta: *«ok»*). La Bola 8 de hoy ya estaba al día; lo único desactualizado eran las **38 curvas** que quedaron vacías al recuperar los informes perdidos del canal (13 del 23-dic, 14 del 24, 1 del 28 y 10 del 29; § anterior). El servidor no tenía cómo corregir solo la curva de un registro: `POST /api/capas/gexbot-classic` es solo de GexBot, `/api/capas/limpiar` borra el día entero y volver a subir el informe lo duplicaba (y el registro guardado tiene otra forma que la de entrada, así que tampoco se podía re-subir tal cual).

**Lo que se programó** (`src/capas_bola8.js` + `POST /api/capas/bola8` en `server.js`):
- `limpiarBola8`: la forma guardada de la Bola 8, que estaba escrita a mano dentro de `POST /api/capas/discord`; ahora la usan los dos (una sola copia, como `limpiarGexbotClassic`). Único cambio de comportamiento: un punto roto de la curva (null) se descarta en vez de tirar el POST con 500.
- `completarCurvas` (puro, sin disco): busca cada lectura por su hora (`at` hasta los segundos, sin la zona) y **solo** completa el registro si ese informe ya estaba guardado **sin curva** y es **el mismo** (sesgo, objetivo 1, objetivo 2 y precio iguales: salen del texto del informe, no de las imágenes). Nunca agrega registros, nunca pisa una curva que ya existe, y repetir la llamada no cambia nada. Cada lectura descartada vuelve con su motivo.
- La puerta pide la clave de las capas; con `probar: true` solo cuenta lo que haría; antes de escribir guarda `<día>.jsonl.bola8.bak` (solo la primera vez: es el estado de antes de tocar) y escribe a un temporal que luego renombra, para no dejar el día a medias.
- Pruebas: 12 de unidad (las dos reglas —otro informe y curva existente— se comprobaron rompiéndolas a propósito) y una tanda HTTP en el humo local con un día inventado (2001-02-03): guarda, cuenta con `probar`, completa, no pisa, deja la copia y se borra.

**Cómo se leyeron las curvas:** de las capturas que siguen en disco, con `lector.bola8_completa` (la misma lectura del capturador en vivo, sin los paneles, que el servidor no guarda), una por informe, y solo si el informe del disco coincide con el guardado (sesgo, objetivos y precio). Las 24 del 23-dic (13), 28-dic (1) y 29-dic (10) salieron sin excepción: 13–23 puntos, valores de 0 a 1, strikes en orden y el precio del informe dentro del rango de la curva.

**Las 14 del 24-dic:** la carpeta del día ya no está en el PC. `archivar_mega.py` guarda en disco solo los últimos 5 días y el 30-dic a las 16:06 la subió a MEGA (`/Bitacora/gexbot-capturas/2026-12-24`, 42 archivos, 3,3 MB, verificada) y la borró. Se bajó de MEGA esa misma tarde, con el sí de Guillermo (último párrafo de esta sección). Ojo con el 23-dic: el archivador **no** cuadra esa carpeta contra MEGA (el PC tiene los 75 archivos recuperados; MEGA, 689 de las capturas en vivo) y la deja en el disco; cuando llegue su turno hará falta revisarlo, porque el relleno de Bola 8 no se debe perder.

**Resultado (31-dic, antes de la apertura):** primero un ensayo con `probar: true` (13 / 1 / 10 completadas, 0 descartadas, mismos totales de registros por día) y después en serio: el 23, el 28 y el 29-dic quedaron con **25 de 25 informes con curva** (24 curvas nuevas) y cada día con su copia `<día>.jsonl.bola8.bak` en el volumen de Railway. Repetir el envío completa 0 («ya tiene curva») y un registro revisado a mano conserva SPX, objetivos, calls, puts, precio y el resto de las capas. El 24-dic quedó para la tarde, cuando se bajaron sus imágenes de MEGA (párrafo siguiente). Las herramientas de lectura y envío (`leer_curvas_bola8.py`, `enviar_curvas_bola8.py`) viven en la carpeta temporal de la sesión y no son parte del repo.

**Las 14 del 24-dic (31-dic, desde las 16:45 NY, con el mercado cerrado; Guillermo: *«si»* a bajar la carpeta de MEGA a una temporal):** se bajó `/Bitacora/gexbot-capturas/2026-12-24` con el `mega-get.bat` del MEGAcmd instalado en el PC (`%LOCALAPPDATA%\MEGAcmd`, el mismo del archivador) a un directorio nuevo y vacío: 42 archivos, 3.311.612 B (14 textos, 14 paneles y 14 Sonar, más una subcarpeta `volcado/imgs` vacía); en MEGA no se tocó nada. El conector de MEGA de Claude no encontraba su propio MEGAcmd («not available» / «integrity check») y repararlo era otra descarga que Guillermo no había autorizado. `clasificar_bola8.py` sobre esa copia: 14 bien, 0 cruzadas. `lector.bola8_completa` sacó las 14 curvas (13 a 17 puntos entre 7380 y 7460, valores de 0 a 1, strikes en orden, informe igual al guardado y el precio dentro del rango); la primera se comparó a ojo con su imagen del Sonar (pico 7400 = 0,968, 7410 = 0,372, 7425 = 0,338: coincide con la línea azul). Ensayo con `probar: true`: 14 completadas, 0 descartadas, 14 registros del día; envío real: lo mismo (HTTP 200; la puerta guarda antes su copia `.bola8.bak`). Repetir el ensayo: 0 completadas, 14 «ya tiene curva». **Estado final: las 38 curvas listas.** 23, 24, 28 y 29-dic quedaron con todos sus informes con curva (25 + 14 + 25 + 25 = 89, ninguno sin curva) y los totales de registros por día no cambiaron (1.288 / 14 / 1.430 / 702); el día de hoy también estaba completo (25 informes de 09:46 a 15:48, todos con curva, sin huecos de más de 20 min). La carpeta bajada y las lecturas se quedan en la carpeta temporal de la sesión. Al llamar los `.bat` de MEGAcmd hay que usar PowerShell: Git Bash convierte las rutas de MEGA que empiezan con `/` en rutas de Windows.
