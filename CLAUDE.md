# CLAUDE.md — Bitácora Tasty

Dashboard de trading personal conectado a TastyTrade + robot de estrategias automáticas en
Tradier. Node.js/Express + vanilla JS (sin framework frontend).

> ### 📚 El histórico vive en `docs/historial-bitacora.md`
>
> Este archivo tiene **lo vigente**: reglas, parámetros, gotchas activos y las normas del
> usuario. Las **autopsias completas de cada bug** (con fechas, mediciones y el
> razonamiento de cada decisión) están en `docs/historial-bitacora.md`, con los mismos
> títulos de sección. Cuando una sección de acá dice *"histórico § Tal cosa"*, ahí está.
>
> **Al arreglar un bug: la autopsia va al histórico, la regla que queda viva va acá.**
> Separado el 2026-08-28 porque `CLAUDE.md` había llegado a 203k caracteres y se cargaba
> entero en cada sesión.

## Deploy

- **Producción**: Railway — `web-production-23473.up.railway.app`
- **Repo**: `gcarvaja51/bitacora-tasty` (main → auto-deploy en Railway)
- **Local**: `npm run dev` (nodemon en puerto 3000). `node server.js` si nodemon molesta.
- **Volumen Railway**: montado en `/data`, variable `RAILWAY_VOLUME_MOUNT_PATH`
- `nodemon.json` ignora `*.json` y `public/*` — sin eso el servidor se reinicia en bucle
  cada vez que escribe datos.

## Archivos clave

| Archivo | Rol |
|---|---|
| `server.js` | Servidor Express, todos los endpoints `/api/*`, caché en memoria, los ciclos periódicos de las estrategias, notificaciones |
| `src/tastytrade.js` | Cliente HTTP a la API de TastyTrade (auth, transacciones, posiciones, precios) |
| `src/tradier.js` | Cliente HTTP a Tradier (órdenes, posiciones, cotizaciones, gainloss). **Desde el 13-dic-2026 no se usa** salvo con `TRADIER_ACTIVO=1` |
| `src/tradier_apagado.js` | **Tradier APAGADO (13-dic-2026)**. Guillermo: *"que la cadena de opciones y la entrada en demo de opciones la hagamos sobre tasty... lo demas podria ser de sigma o yahoo. tradier nada"*. La cuenta sandbox VA6540433 da 401 desde el 1-dic. `TradierApagado` reemplaza al cliente con la misma forma: `getQuotes` cotiza en TastyTrade `/market-data`, `getTimesales` trae las velas de Yahoo, posiciones, órdenes y gainloss vienen vacíos, `getBalances` da `null` y **toda orden se rechaza** ("Tradier apagado"); cualquier llamada que se escape termina en `_req`, que también lanza. En `server.js`: `tradier.apagado` salta la consulta de posición del Iron Condor (que tumbaba los 36 ciclos del día del 1 al 11-dic), el plan C del spot, las velas de Tradier, la sonda de capacidad de órdenes, el lado Tradier de la sombra de cadena y la ejecución de Iron Balls en Tradier (queda solo su demo). **La Rueda automatizada queda congelada** (sus 5 monitores retornan): sus 8 ciclos `filled` viven en el sandbox muerto y con la cuenta vacía se habrían marcado huérfanos. `ejecutor_tasty.MODO_DEFAULT` pasa a `tasty_demo`: una familia sin ejecutor configurado va al demo. La cadena de opciones ya era de TastyTrade (`/api/option-chain`) |
| `src/metrics.js` | P&L, equity curve, calendar (lado Tasty) |
| `src/metrics_tradier.js` | Mapeo de ejecuciones Tradier a la bitácora |
| `src/pnl_oficial.js` | **La única respuesta a "¿cuánto ganó este trade?"** — ver sección |
| `src/wheel.js` | Lógica pura de La Rueda manual: `buildWheelData(items, positions, underlyings)` |
| `src/wheel_trading.js` + `wheel_tradier_adapter.js` | La Rueda automatizada en Tradier |
| `src/spx.js` | Selección de estrategia, strikes por delta, gates, `getETHour()` |
| `src/spx_indicators.js` | Scores (`calcPlaybookScore`, `calcReversionScore`), SMA/RSI/POC/estructura |
| `src/camino_b.js` | Entrada direccional (`calcPullbackEntry`, fase 15m) |
| `src/impulsos.js` | Conteo de impulsos de 15m → escalera de TP y listón de score |
| `src/frenos.js` | Circuito diario y listón tras pérdida de TENDENCIA (`evaluarListonTrasPerdida`, lee `resultadoOficial` desde el 2026-09-10 — antes leía el `pnl` del sandbox). **Declara cuáles frenos están realmente activos** |
| `src/apagon_broker.js` | Detecta los apagones del sandbox de Tradier y **separa su culpa de la nuestra** |
| `src/impuestos.js` | Hoja fiscal DIAN — **local, no desplegar** |
| `src/calendario_nyse.js` + `.json` | **¿Hay mercado hoy?** — la única fuente. Feriados, medios días, ventanas. Ver gotcha 12 |
| `scripts/calendario_nyse.ps1` | El gemelo de PowerShell del anterior: lee **el mismo JSON**, no una copia |
| `public/index.html` | SPA completa (~8000 líneas). Todo el frontend en un archivo |
| `public/tradier.html` | Dashboard dedicado a Tradier/SPX. **Por defecto tocar este** para ajustes de SPX |
| `public/sw.js` | Service worker PWA (network-first) |
| `public/futuros.html` | **Bitácora Futuros** (10-dic-2026, Guillermo: *"vamos a construir la bitácora de futuros... buscar el mejor esquema para hacerle el seguimiento a futuros y estar listos para pasarlo a la cuenta de fondeo"*; *"la bitácora tasty queda solamente con los datos y dinero reales"*). Página aparte con su ícono (`manifest-futuros.json`, color rosa) y menú: Dashboard, Calendario, Posiciones, Historial, Reportes, Curvas, **Discord data**, **Prueba de fondeo** y Hoy. **No calcula nada propio**: cada hoja es un iframe que se carga la primera vez que se abre; las de los libros son las del libro «Futuros fondeo» de la Demo Tasty en **modo incrustado** (`/tradier.html?incrustado=fondeo&hoja=…`: `INCRUSTADO` en `tradier.html` esconde menú, selector de libros, cartel y botón de pánico, no pisa el libro guardado en `demoTastyLibro` y no carga el dashboard del robot), así los números son los mismos en los dos lugares; Discord data = `/hiro.html`, Prueba de fondeo = `/fondeo.html`. `/futuros.html#hoja` abre esa hoja. **La Bitácora Tasty (`index.html`) ya no tiene Discord data ni Prueba de fondeo en el menú** (en su lugar, un enlace «Bitácora Futuros ↗»); los paneles siguen y `/#hiro` o `/#fondeo` redirigen a `/futuros.html#…`. Los botones «volver» de `fondeo.html` y `mes.html` van a la Bitácora Futuros. **Desde v214 los libros «Futuros fondeo» y «Futuros simulados» ya no salen en el selector de la Demo Tasty** (`display:none`, como US500; el código sigue y el modo incrustado los usa; un libro de futuros guardado en `demoTastyLibro` abre el Robot SPX). **Futuros simulados (noviembre) queda en la sombra**: no aparece en ninguna bitácora (Guillermo: *"déjalo en la sombra... no la pongas sobre la bitácora"*); se calcula igual y se ve en `/api/libros/filas` o con `/tradier.html?incrustado=fondeosim`. **3 en 1 (v216)**: registro del clic maestro (ver fila `scripts/clic_maestro.py`). **IA Análisis (v215)**: hoja propia (no iframe) con chat y botones de preguntas («¿Qué esquema llevo a la real?», riesgo, sesión, mis entradas de C, consistencia); `POST /api/ai-chat-futuros` arma el contexto con `fondeoDemo.info()` (resumen de cada cuenta, resultado por día, todas las operaciones con mitad + resto juntas, MFE/MAE y los comentarios de `fondeo_notas.json`) y las reglas de MFFU; mismo modelo y esquema que `/api/ai-chat-tradier`. Solo analiza. Sin Watchlist (Guillermo: *"watchlist de futuros: NO"*). Pendiente: la cuenta real de MFFU como un esquema más (la próxima semana) |
| `gamma_daemon/` | Proceso local de Node que refresca los muros de Gamma. No se despliega |
| `scripts/pruebas.js` | Batería de pruebas + humo |
| `src/hiro.js` + `public/hiro.html` | **HIRO propio** (2026-11-20): colector dxLink de TastyTrade (solo lectura) de las operaciones 0DTE del SPX con lado agresor → impacto de cobertura acumulado (calls/puts). `/api/hiro`, página `/hiro.html`. Excluye patas de spreads (dxFeed les pone el mismo lado a todas). Apagar con `HIRO_APAGADO=1` |
| `src/gamma_propia.js` | **Gamma propia minuto a minuto** (2026-11-28, forma de GAMMAlito): cadena 0DTE del SPX cada 60 s en horario de mercado → GEX por strike (volumen y OI), flip, Mayor ±, dominantes (2 strikes con más gamma absoluta vol+OI), max change 1/5/15 min y convexidad (GEX total si el precio llegara a cada nivel). `DATA_DIR/gamma_propia/<día>.jsonl`, `GET /api/gamma-propia`, capa **Gamma (GexBot · respaldo propio)** de `/hiro.html`: por vela usa GexBot Classic del Discord si tiene ≤ 10 min y, si no, este cálculo (convexidad y GEX neto siempre propios: GexBot Classic no los publica). Solo lee; no decide nada. **Dinero por strike (8-dic, v192)**: al pasar el mouse por una barra de gamma (capa Gamma y GexBot Classic) la ayuda dice los dólares de ese strike del cálculo propio, volumen, OI y total (`dineroStrike`/`usdM` en `hiro.html`; GEX = gamma × contratos × 100 × S² × 1 %, lo que mueven los dealers por cada 1 % del SPX; GexBot no publica dólares). Desde v193 el de **volumen** va grande y en su color (verde frena, rojo acelera) porque es el que cuenta intradía; OI y total van chicos debajo, con ⚠ si el OI está del lado contrario (`bloqueDinero`). Ojo con la escala: en 0DTE la gamma por volumen se mide en **miles de millones** por strike a media sesión (12:56 del 8-dic: 7250 +$65,9 mil millones por volumen contra +$488 millones por OI). Apagar con `GAMMA_PROPIA_APAGADO=1` |
| `/api/capturas*` (server.js) | **Capturas originales de Discord** (2026-11-28): solo los días que Guillermo pide se suben comprimidas a JPEG con `gexbot-sombra/subir_capturas.py AAAA-MM-DD` → `DATA_DIR/capturas_discord/<día>/`. La hoja Discord data las muestra (botón 📷 Capturas) junto a la reproducción, y tiene selector de fecha para ver días pasados. No se suben solas: ~1 GB/día en PNG |
| `src/fondeo_demo.js` + `public/fondeo.html` | **Prueba de fondeo DEMO** (29-nov-2026): evaluación MyFundedFutures Rapid EOD 50K simulada con MES virtuales sobre el SPX y la señal de Discord data. Cuentas A (principal), B (sombra) y C (aprobadas por Guillermo en `/hiro.html`, contratos libres 1–30). Reglas estrictas desde el 1-dic: plano a las 3:55 pm (media jornada 12:55), precio del MES desde el 2-dic, día de 6 pm a 4:10 pm asentado a las 4:10 pm, DLL 1.000 intradía con lo no realizado (pausa), drawdown EOD 2.000 roto intradía, consistencia 30 %, 4 días, inactividad 7 días. Salida desde el 2-dic: sin meta fija, stop 20 que sigue al mejor precio a 20 pts y la mitad de los contratos se cierra a +20 ($100 por MES); el resto es runner (`trailingPts`, `parcialPts`). **Desde el 3-dic 5:40 am, A y B entran con 6 MES y en 5m cierran la mitad a +5 pts y el resto a +10; en 15m la mitad a +8 y el resto a +12** (`mitadPorTT`/`metaPorTT`) (stop 20 con trailing igual; `CONFIG.reglaAB`, no retroactivo); **Desde el día 2026-12-07, una re-entrada "15 +1" con la posición de A o B todavía abierta suma 2 MES con su propio stop 20 que sigue y take profit +6 (los dos juntos, sin mitad; una vez por posición; no en 5m)** (`CONFIG.extraReentrada`, también en el libro US500; estudio `scripts/estudio_extra_reentrada.js`: con TP +6, 5 de 5 en 19 días; en 5m perdía); Las entradas nuevas de C, desde ese mismo día, arrancan en 6 MES (editables) con TP +10 congelado en cada decisión (`CONFIG.cuentaC`, `d.metaPts`); desde la noche del 3-dic también la **mitad a +5** (`d.mitadPts`): antes nacía a +20 (`parcialPts`), más lejos que el TP, y nunca se usaba. **Desde la apertura de NY del 3-dic, las tres cuentas cierran todo 5 min antes de cada apertura (Asia 9:00 Tokio, Londres 8:00, NY 9:30, cada una en su zona) y no abren nada en esos 5 min** (`CONFIG.aperturas`, `ventanasApertura`; C tampoco puede aprobar ni entrar a mano en esa ventana). **Desde la noche del 6-dic (día 2026-12-07, 7:40 pm), tampoco abren nada en los primeros 15 min después de la apertura de Asia y de Londres** (`CONFIG.aperturas.espera`, `esperasApertura`). **Desde el día 2026-12-07 tampoco en la primera media hora de NY (9:30–10:00)** (`espera.minPor.NY` 30; A, B y US500 ya no tenían señales ahí: lo que cambia es C, que no puede aprobar ni entrar a mano). **Desde v208 (9-dic, Guillermo: *"hay una señal de compra a las 19:04... ¿no debería esperar hasta las 19:15?"*) las señales que caen en esas ventanas salen en gris** en MES 24h de Discord data y en `/mes.html`, con la bolsa en la etiqueta ("B5 +1 · Asia") y el porqué en la ayuda: la regla de precio no mira las ventanas, así que la señal existe, pero ninguna cuenta la toma (`senalesSesionMes` le pone `ventana` {bolsa, tipo antes/espera, desde, hasta} y pasaA/pasaB en false; `txtVentana` en las dos pantallas). Solo pantalla: la simulación ya las saltaba. De noche (18:30–09:30) A toma la señal 15m del MES con ATR 15m ≥ 12 y B la 5m con ATR 5m ≥ 6, sin 20–02 ni 08–09:30 (estudio de 8 noches, revisar con más datos; `CONFIG.noche`). **Cuenta D desde el 7-dic, 10:15 am** (`CONFIG.cuentaD`, modo `ciar`, `senalesCiar`; cuenta de seguimiento, excepción a la norma 2 autorizada por Guillermo): señal **Buy/Sell del CIAR v3** (Chandelier 1 × 2,5 con cierres) en velas de **5m del MES**, solo a favor de la tendencia de **15m** (EMA10 vs EMA20 en la última vela de 15m cerrada); 6 MES, **la mitad (3) se cierra a +7,5 y el resto a +15** (`mitadPts`, desde antes de su primera entrada; backtest: mismo total, 55 % de aciertos y peor racha −$2.650 en vez de −$3.885), **stop fijo 20** (`stopFijo`, no sigue ni pasa a la entrada), una posición a la vez, la señal contraria cierra la abierta y abre otra solo si pasa el filtro; día y noche con los horarios de A y B y las reglas de MFFU. Velas armadas por reloj (`t`) con las 3 sesiones previas de calentamiento. Backtest con velas de 5m del MES de Yahoo (verificadas contra dxLink, dif. media 0,06 pts), 7-oct → 7-dic: +$2.066 (oct→nov −$2.566, nov→dic +$4.632), 199 operaciones, 46 %, peor racha −$3.885. Color lima en el gráfico MES 24h. **Desde el 10-dic (v211) la cuenta D se llama D1 en pantalla** (el id interno sigue siendo `D`, para no perder lo guardado; `etiqueta` en `CUENTAS` y en `resumen()`) **y existe la cuenta D2** (Guillermo: *"hagamos un esquema D1 y D2, este se llamará D2 y empecemos a ejecutarla desde ya"*, jueves 1:10 pm, excepción a la norma 2 autorizada por él; `CONFIG.cuentaD2`, `cfg` de la cuenta en `CUENTAS`): señal Buy/Sell del CIAR en velas de **2m** del MES con Chandelier **50 × 4 con mechas** (`mechas`: máximo y mínimo de las mechas, no de los cierres), solo a favor de la tendencia de **15m** (EMA10/EMA20), **solo NY** (`soloNY`: entradas desde las 10:00 am —la espera de NY corta 9:30–10— hasta el plano), **6 MES, todo a +12, stop fijo 20**, la señal contraria cierra la abierta, y **tope diario de $900** (`limiteDiario` de la cuenta: lo cerrado + lo abierto del día; al tocarlo cierra con motivo «tope diario $900» y no abre más ese día; reemplaza al límite de 1.000 de MFFU solo en D2). **Desde v212 (10-dic, 1:25 pm; Guillermo: *"mantén la ganancia diaria máxima de 900 dólares y pérdida máxima de 900"*) también tope de ganancia de +$900** (`gananciaDiaria`, `precioSaldo` en `simularDia`): cuando lo cerrado + lo abierto llega a +$900 (antes que la meta) cierra con motivo «tope ganancia $900» (`res.techo`) y no abre más ese día; en D2 reemplaza al tope de +800 por consistencia que siguen usando A–D1. `senalesCiar` recibe la configuración de la cuenta. Estudio con velas de Yahoo (5m, 60 días; 2m, 4-nov → 10-dic; ~300.000 combinaciones en total, scripts en el scratchpad de la sesión): tomar también las entradas contra la tendencia empeoraba en todas las variantes (TP 5/10 y stops 4–10); la zona estable fue un CIAR lento (2m: 40–60 × 3,5–4,5 con mechas) en NY; con el tope, 70 operaciones en 5 semanas, 57 %, +$5.345, peor día −$900, peor caída −$1.620 (sin tope +$3.994 y peor día −$1.617). Muestra corta: es de seguimiento. Color turquesa en MES 24h (etiqueta «D2·2»; D1 sale «D1·5»). ⚠️ dxLink entrega como máximo 8.000 velas por pedido (2m ≈ 18 días); para backtests largos del MES sirve Yahoo `MES=F` (5m 60 días, 2m ~5 semanas). `DATA_DIR/fondeo_demo.json`, `/api/fondeo-demo*`. Plan en `01. Pipe\01. prueba de fondeo\PLAN_PRUEBA_FONDEO.md` |
| `scripts/clic_maestro.py` + `/api/maestro/*` | **Clic maestro (10-dic-2026, v216; Guillermo: *"con el click de entrada de la prueba de fondeo quiero que se ejecuten 3 cosas"*, *"trading view es el sitio donde ejecutamos... la salida va con los criterios de C... si hago algún cambio de tp o sl en tv debería reflejarse en C"*)**. El clic es una entrada de MES en **TradingView** (hoy Paper Trading; después la cuenta de MFFU — **antes de usarlo ahí, confirmar que MFFU permite que un programa ponga órdenes**). El vigilante del PC (`python scripts/clic_maestro.py`; clave `TRADIER_CLIC_TOKEN` del `.env` del bot de Polymarket = `CLIC_TOKEN` de Railway; parar con `scripts/clic_maestro.STOP`; log `scripts/clic_maestro.log`) lee cada segundo, por CDP en el puerto 9223, la posición y las órdenes de `CME_MINI:MES…` del bróker de TradingView (`TradingViewApi.trading().activeBroker()`), y: **posición nueva** → `POST /api/maestro/evento {tipo:'abrir', lado, contratos, precio}` registra la entrada en la **cuenta C** al precio del fill de TV (`entradaManual`/`decidir` aceptan `precioTv` y `origen:'tv'`; la operación lleva `origen` y en Discord data, `/mes.html` y `/fondeo.html` sale **"TV"** en vez de "M") y, en paralelo, abre el **vertical 0DTE del SPX** (`clicReal.abrirMaestro`: el preview de siempre, variante **ATM**, crédito o débito según el motor, **dry-run fijo**, sin ventana de confirmación, un reintento si se recotiza; **solo 9:31–15:15 ET**; salida propia cada 3 s en `vigilarMaestro`: **TP $55** de P&L neto o **stop 75 % de la prima**, seguro 15:30; **sigue aunque se cierre el MES**); con los niveles que devuelve (stop 20, mitad +5 por la mitad de los contratos, TP +10) pone en TV el bracket de la posición (`editPositionBrackets`) y una límite por la mitad. **Niveles**: lo que Guillermo mueva en TV va a C (`{tipo:'ajustar'}`); lo que mueva C (el stop que sigue, arrastres en Discord data) va a TV (`fondeoDemo.abiertasTv()`). **Plano en TV** → `{tipo:'cerrar', fills}` cierra C si seguía abierta y guarda las ejecuciones reales de TV. **Discord data / ntfy → TV**: con el vigilante vivo (latido < 20 s), aprobar o entrar a mano en `POST /api/fondeo-demo/decision` ya no registra C ahí: encola la orden (`maestro.pedir`) y el vigilante la pone a mercado en TV; es el fill de TV el que registra todo (`aTV:false` lo evita). ⚠️ El Paper Trading **no acepta el continuo** `MES1!`: hace falta el contrato (`MESH2027` hasta el cambio de marzo; el vigilante lo toma de la posición o del gráfico, o `MAESTRO_SIMBOLO_ORDEN`). Al arrancar, una posición ya abierta no se toma como entrada nueva. Registro `DATA_DIR/clic_maestro.json`; `GET /api/maestro/estado` y `GET /api/maestro/registro`. **Hoja «3 en 1»** de la Bitácora Futuros (Guillermo: *"una hoja que se llame 3 en 1, donde llevemos el registro de las 3 estrategias y hacerles seguimiento"*): cada clic con sus tres patas —MES en TV (fills reales, comisión $1,90), cuenta C y vertical— y el acumulado de cada una. Probado el 10-dic en Paper Trading (orden a mercado, bracket, límite, moverlos, cancelar y cerrar) y en local (C registrada en 67 ms). **Pruebas del 10-dic (3:48–3:56 pm, Paper Trading)**: funcionaron las tres patas (venta de 1 MES: MES +$24, C +$18, vertical Bear Put 7060/7070 +$83 por TP, abierto en 32,9 s). Durante la prueba se quitó el tope de +800 para las entradas de TV y la ventana del vertical («activa todo por ahora») y **el mismo día se volvió a como estaba** (Guillermo: *"dejemos todo como estaba antes de las pruebas"*): C con todas sus reglas y el vertical solo 9:31–15:15 (`MAESTRO.prueba` apagado; `MAESTRO_PRUEBA=1` o `POST /api/maestro/prueba {activo:true}` lo prende). Las entradas de prueba se borraron de la estadística (C excluidas, registro 3 en 1 y verticales demo; arreglo de una vez en server.js). Quedó el arreglo de que C solo conserva **una** posición nacida en TV (al entrar otra, las viejas se anulan; `abiertasTv()` devuelve la más reciente primero). **Opciones con el mismo TP y stop del MES (10-dic, noche; Guillermo: *"no vamos a tener 2 tp y 2 sl, solo 1 y 1 y con esas administraremos ambas entradas... si cierro MES, puede seguirse gestionando OPCIONES y viceversa"*, *"si el precio toca la línea de TP o SL de opciones se cierra... de una"*)**: se quitaron el TP de $55 y el stop del 75 % del vertical (`MAESTRO.tpUsd/slPct` en null). El vigilante manda a la Bitácora el TP y el stop que ve en TV (`{tipo:'niveles', tp, sl, lado}` → `clicReal.nivelesMaestro`; si el vertical aún no abrió quedan pendientes 2 min) y `vigilarMaestro` (cada 2 s, precio de `mes.ultima()` de ≤ 3 min) **cierra el vertical cuando el MES toca cualquiera de los dos** (motivo `TP_LINEA_TV` / `SL_LINEA_TV`, guarda `maestro.toque`); el seguro de las 15:30 sigue. Mientras el MES está abierto, junto a cada línea del bracket va una etiqueta punteada con lo que valdría el vertical en ese precio («OPC TP ≈ +$62 (+41 %)»); al quedar plano el MES, en su lugar quedan **dos líneas de opciones gruesas y arrastrables** en el mismo precio (moverlas cambia los niveles). **Tablero de opciones** en TV como el de octubre (HTML arrastrable, posición en `localStorage`): estructura, entrada, P&L ahora y al natural, estimado en el TP y en el stop, delta, minutos, estado del MES y botón **CERRAR OPCIONES** (`POST /api/maestro/cerrar-opciones`, motivo `CIERRE_MANUAL_TV`); al cerrarse muestra el resultado 15 min. Solo verticales. Nada de esto se dibuja en Discord data. El estimado es `src/estimar_vertical.js` (Black-Scholes con la IV de las patas hasta las 16:00 ET, anclado al P&L de ahora, comisión $6,88 por contrato; el MES se pasa al SPX con la base MES − SPX del momento), servido por `GET /api/maestro/opciones?tp=&sl=`. Las rutas `/api/maestro/evento`, `/cerrar-opciones` y `/prueba` pasan por la puerta con su `x-clic-token` (`CON_CLAVE_PROPIA` en `src/puerta.js`). **Vela de entrada en fucsia en TV** (Guillermo: *"en MES, marca también en fucsia la vela en la que entramos... ponerla dentro de la vela, no afuera... inclúyelo en CIAR"*): la pinta el **CIAR v3, versión 2 del script** (`USER;0337e3a671fa4f179cc58e8c62defb65`, guardada el 10-dic por `pine-facade/save/next/<id>` desde la página de TV): al final del código original se agregó el input «Entradas TV» (`in_15`, texto `hora_ms:precio:lado` separado por comas) y un `plotcandle` fucsia que, en la vela de cada entrada, va del extremo (mínimo si es compra, máximo si es venta) al precio de entrada, como en Discord data; vacío no dibuja nada. **Versión 3 (el mismo 10-dic; Guillermo: *"en 2 minutos... veo un pedazo de vela, una rayita y luego otro pedazo, como dos vagones de un tren... la vela debe ser completa y pintada de 2 colores"*)**: la parte fucsia copia la forma de la vela (cuerpo grueso solo donde la vela tiene cuerpo, mecha fina donde tiene mecha; si la entrada cae en la mecha, el cuerpo fucsia es una rayita en el precio de entrada); en la v2 el tramo fucsia salía siempre como cuerpo. ⚠️ Para que una instancia tome una versión nueva hay que insertar pidiendo la versión (`createStudyInserter({type:'pine', pineId, pineVersion:'3.0'})`): sin `pineVersion` TV inserta la que tiene en caché. El vigilante escribe ese campo en cada gráfico de MES con las entradas de las últimas 20 h (registro 3 en 1, `abierto` y `precio`; la del clic, en el acto con el fill). Solo las dos instancias del MES pasaron a la versión nueva (se insertó la nueva, se le copiaron inputs y estilos de la vieja y se pasó al frente); las de las otras pestañas siguen en la 1.0. La primera versión con rectángulos se descartó (TV ajusta los puntos a vela y la caja quedaba corrida). `tradingview/ciar_v3_alejandro.pine` ya trae ese agregado al final. **Señales de Discord data en TV (11-dic; Guillermo: *"quiero ver las señales de entrada en 5 min y 15 min en TV que se generan en discord data... pásalas a CIAR y me dejas opción de ajustar colores, tamaños, etc."*)**: el CIAR v3 suma al final el bloque «Señales Discord data» (input «Señales DD», con colores por temporalidad y lado, gris para las que ninguna cuenta toma, forma, tamaño y texto); el clic maestro (`senales`, cada 30 s) le escribe `hora_ms:lado:tt:vale` de cada señal de `/api/mes` (sin las maduras) en cada gráfico de MES de **todas** las pestañas (`_eval_todas`; la del bróker no siempre es la de los gráficos) y, si cambió algo, guarda el layout (`saveChartToServer`) para que el celular lo vea (el autoguardado está apagado). Lo mismo para la vela de entrada. El tablero de opciones ya no puede quedar con el título fuera de la pantalla (`fijar`). Respaldo de la versión anterior del Pine: `tradingview/ciar_v3_alejandro_respaldo_2026-12-11.pine` (no versionado). **Aviso si pierde TradingView (13-dic; Guillermo abrió un MES en TV y no llegó a C: TradingView se había reabierto el 12-dic, 6:48 pm, sin `--remote-debugging-port=9223` y el vigilante pasó un día ciego y callado, con una traza cada 0,4 s que llevó el log a 378 MB; *"tienes que ser más proactivo... adelántame el error"*)**: a los 2 min sin TradingView (puerto rechazado o sin bróker) manda un ntfy de prioridad 5 «Clic maestro SIN TradingView» y otro al volver (`sin_tv`/`con_tv`); la traza se escribe una vez por error distinto. Arreglo: reabrir TradingView con `TradingView.exe --remote-debugging-port=9223`; al reconectar, una posición abierta mientras estaba ciego se registra en C como entrada nueva (precio del fill, hora de la reconexión) y le pone el bracket de C (TP +10 / stop 20 / mitad +5). **Hora del fill (13-dic; Guillermo: *"la entrada manual fue a las 19:28, en tv la está marcando más tarde"*)**: C fechaba la entrada de TV con la hora en que el vigilante la veía (ese día, 19:34 en vez de 19:28). Ahora el vigilante busca la última ejecución del lado de la posición en TV (`hora_fill`) y la manda en `{tipo:'abrir', t}`; al arrancar con una posición ya abierta manda `{tipo:'hora', lado, t}`. `fondeoDemo.corregirHoraTv` mueve el minuto de entrada (`at`, y `fin` si es manual) de la entrada de TV abierta de ese lado, guarda `horaCorregida {de}` y recalcula; el registro 3 en 1 toma esa hora en `abierto` (vela fucsia en TV). **Cierre desde Discord data / ntfy → TV (13-dic, v232; Guillermo: *"hice el cierre en discord data y vi que en tv seguía abierto"*)**: hasta ese día solo las entradas viajaban a TradingView; cerrar en Discord data, `/mes.html` o `/fondeo.html` cerraba C y dejaba la posición viva en TV. Ahora, con el vigilante vivo y si la entrada nació en TV, `POST /api/fondeo-demo/decision {decision:'cerrar'}` no cierra C: encola `maestro.pedir({accion:'cerrar'})`, el vigilante cierra la posición en TV (`cerrar_posicion`: `closePosition` del bróker, que quita el bracket; si falla, a mercado al revés) y el plano de TV cierra C al precio real de esa ejecución (`{tipo:'cerrar', fills}`). Si TV ya estaba plano, cierra C igual. La respuesta trae `cierreTV: true` y el botón dice «cerrando en TV…». Sin vigilante, como antes. Pendiente: la prueba completa en horario de NY midiendo segundos |
| `src/mes.js` + `public/mes.html` | **MES minuto a minuto** (2026-12-01): velas de 1 min del futuro MES (contrato vigente; cambio de CME = jueves 8 días antes del vencimiento, dic-26 → mar-27 el 10-dic), de día y de noche, por dxLink de TastyTrade → `DATA_DIR/mes/<CONTRATO>.json` (dxLink guarda solo ~6 días). Día de sesión = el de MFFU (6 pm de la víspera → 5 pm); "minuto de sesión" = desde las 6 pm. La prueba de fondeo se mide con este precio (las señales de Discord siguen calculándose sobre el SPX). `GET /api/mes`, página `/mes.html` (señales de Discord de 9:30 a 4 pm, señales de precio y EMAs del MES de 6:30 pm a 9:30 am, muros corridos por la base). Desde el 4-dic (v175), en el celular (≤ 720 px) las capas de `/mes.html` quedan detrás del botón **☰ Capas**, como en Discord data (`mes_movCapas` en localStorage). Desde v176 la escala vertical de `/mes.html` y de MES 24h en Discord data incluye siempre entrada, stop, take profit y mitad de las posiciones abiertas de C (`nivelesC` en el `autoscaleInfoProvider`): en el celular el gráfico es bajo y el take profit quedaba fuera de la vista (Guillermo, 4-dic, con una venta abierta). Desde v177: en Discord data las marcas de las entradas (C fucsia, A y B) se dibujan al final, encima de las etiquetas de nivel (`marcasArriba`), en el celular hay espacio a la derecha (`rightOffset` 12 en Discord data; 30 % del ancho en `/mes.html`) para que los rótulos de las líneas no tapen las últimas velas, y las líneas de C en MES 24h restan la base del eje (`baseVista()`), no la de la cuenta: el stop 7340 se veía como 7340,88. Desde v182 la cabecera de Discord data muestra, junto al ^SPX y en las dos vistas, un cuadro **MES** (contrato, último precio y cambio contra el cierre de la sesión anterior; gris y "cerrado" si el último minuto tiene más de 5 min), de `GET /api/mes/ultimo` (liviano, cada 15 s; `/api/mes` pesa ~370 KB). Apagar con `MES_APAGADO=1` |
| `public/hiro.html` modo **MES 24h** | **Desde el 3-dic los dos gráficos están separados** (Guillermo: *"el de SPX con todo el apoyo de Discord y MES con lo que tenemos y calculamos"*; *"sugerencia en SPX y ejecución en MES"*): en MES no se dibuja nada del SPX ni de Discord (`CAPAS_SPX` + `capaOn(k)`: muros Sigma, gamma, GexBot, HIRO, Bola 8, Tradytics, option flow, TTD de plataformas; tampoco las señales del SPX, sus marcas en el eje ni las 2 pantallas) y sí las **ejecuciones** de A (celeste), B (ámbar) y C (fucsia) al precio del MES (`lienzoEjecucionesAB`). Las ejecuciones salen del día de la cuenta que corresponde a la sesión del gráfico (`diaCuenta`): `hoy` mientras está abierto y `dias` cuando ya se asentó. Hasta el 3-dic solo se leía `hoy`, que queda en null a las 4:10 pm, y las entradas de la tarde desaparecían (v162). **Desde v163 se dibujan las de todos los días que trae la cuenta** (`dias` + `hoy`), cada una en la vela de su propia sesión (clave día de sesión + minuto, buscando también en `mesData.previas`: `velas` solo trae la sesión en curso, v164): a las 6 pm arranca la sesión siguiente y, leyendo solo esa, las de la sesión anterior desaparecían aunque sus velas siguieran a la vista. **TTD de fases** (capa Confluencia, SPX y MES, `/api/ttd-fases?mercado=`; calculado por nosotros, sin TradingView): desde el 3-dic (v169) el color sigue las fases de la mentoría y **solo hay rojo o verde** (Guillermo: *"blanco no aplica"*): verde desde que se confirma la fase 2 (EMA10 > EMA20 y cierre sobre las dos), rojo desde la fase 4, y en la transición (fase 1 o 3) queda el de la última confirmada (`lado`, calculado en `ttdFase`); antes decidía solo el cruce EMA10/EMA20. Mismo criterio en la fila **Acción precio** del TTD de plataformas (SPX): todo TTD calculado por nosotros va por fases. Las líneas de posición de C (entrada/stop/meta/mitad) van en MES y, **desde el 8-dic (v185), también en el SPX**, traducidas con la base MES−SPX en vivo (`baseMes` de `/api/fondeo-demo`): rótulo con el precio real del MES ("↕ C15 stop · MES 7231.50") y arrastrables igual que en MES (al soltar se manda línea + base, redondeado a 0,25). Guillermo: *"que me aparecieran el tp y sl traducidos al SPX... verlo en SPX y en MES a la vez"*. El SPX conserva además sus señales, la aprobación de C y el panel de texto. **Contratos abiertos (8-dic, v186)**: el recuadro «Cuenta C» de la barra dice cuántos MES quedan abiertos en ese momento por lado (▲ compra / ▼ venta; baja solo al cerrarse la mitad, `a.contratos` ya viene descontado del servidor), la línea de entrada lo lleva en el rótulo ("C15 entrada · 3 MES") y cada fila del panel dice "N MES abiertos (mitad ya cerrada)". Lo mismo en `/mes.html` (sin D15/D5 ni muros). La regla de A/B no cambió: de día la señal sigue saliendo del SPX (`SUGERENCIAS.md` FONDEO-MES-1). (2026-12-01) Selector **SPX | MES 24h** en Discord data. En MES las velas del MES (sesión de MFFU + días previos) se dibujan **restando la base MES−SPX**: así todas las capas de Discord quedan alineadas sin tocarlas, y el eje muestra el precio real del MES (el formateador suma la base). Las capas de Discord solo tienen datos de 9:30 a 4 pm. Incluye señales de noche (A15/B5/grises/maduras), capa **Volumen (MES)** (VWAP, POC/VAH/VAL, POC ayer), líneas de la cuenta C **arrastrables** (stop, take profit, mitad), **boleta de compra/venta** tipo TradingView (entrada manual, decision `manual`, tt 0 = etiqueta M), marca **fucsia** en la vela de cada entrada de C (**desde el 8-dic, v201, la vela se parte en dos en cualquier temporalidad**, en SPX y en MES: fucsia desde el extremo —mínimo si es compra, máximo si es venta— hasta el precio de la **primera** entrada y el resto en su color; las entradas siguientes en la misma vela van como raya fucsia con etiqueta, sin pintar más. En SPX reemplaza la velita angosta de 2 min de las señales y dibuja también las entradas de C traducidas con la base MES−SPX; una de C que copia una señal de la misma vela se suma a su etiqueta. `pintarVelaEntrada`/`lienzoEntradasC`. Guillermo: *"no quiero velitas angostas... que la vela de 15 min se pinte en dos partes, cuerpo rojo y cuerpo fucsia"*; el 8-dic la V15 de 7240,50 y la manual de 7234,25 en la misma vela de 15 min la dejaban casi toda fucsia), capa **MACD (CM Ult)** (9-dic, v202–v203: los puntos van en el lienzo, `lienzoMacd`, porque los point markers de lightweight-charts 4.1.3 no salían en una serie rala; Guillermo: *"en TradingView tengo un indicador de MACD que genera unos puntos rojos y azules... en un panel sobre el volumen"*): réplica del `_CM_MacD_Ult_MTF_V2.1` de ChrisMoody como lo tiene en el MES (12/26/9 EMA, línea MACD verde sobre la señal y roja debajo, señal azul, punto en cada cruce —verde hacia arriba, rojo hacia abajo— en el valor de la señal, histograma apagado por defecto con los 4 colores de CM), en SPX y en MES, en la temporalidad vista, calentada con los días previos; **desde v205 (9-dic, Guillermo: *"un panel abajo donde esté volumen y MACD, similar a TV"*) el volumen del MES y el MACD van en un **panel aparte debajo del precio** (`gI` en `#gInd`, dentro de `#secMain`; alto con `--altoInd`, divisor arrastrable `#divInd`, `hiroAltoInd`, doble clic = normal; en SPX solo MACD; sin ninguna de las dos capas el panel desaparece, `ajustarInd`). Para alinear las velas el panel lleva las mismas horas que el principal: todas las series de `gM` quedan registradas (`seriesM`, su `setData`/`update` marca `tiemposSucios`) y `alinearInd` (desde `lienzo()`) le pone al panel la unión de sus horas como puntos vacíos (`sTiempoI`), copia el rango por número de vela en los dos sentidos y el ancho del eje derecho; el eje izquierdo del HIRO no se repite: el panel se corre esa distancia (un eje vacío sale 4 px más ancho y descuadraba). Los puntos de cruce son marcas (`setMarkers`) de la serie invisible `sMacdX`; cruz del mouse sincronizada y ayuda del punto en el panel** ⚠️ **v206 (9-dic, Guillermo: *"está raro el eje del tiempo... cuando paso a 2 min me lleva demasiado atrás"*): el panel solo le copia su rango al principal si la persona lo está moviendo** (`manoI`: puntero, rueda o dedo en `#gInd` hace < 500 ms), y `alinearInd` le copia el rango del principal al panel **solo cuando cambiaron las horas o los ejes**, nunca en cada dibujo. En v205 el `setData` de las horas del panel movía su rango solo y esa posición vieja (por número de vela) se copiaba al principal, que se iba días atrás al cambiar de temporalidad, al tocar Hoy o en cada refresco; y la copia en cada dibujo deshacía el zoom hecho en el panel, porque el principal aplica su rango nuevo en el cuadro siguiente; ayuda al pasar el mouse por un punto (`pintarMacd`/`ayudaMacd`, llamada desde `pintarMedias`); solo pantalla, contador de cierre de la vela, doble clic en el eje de horas = hoy y marcas de **sesión** siempre visibles, sin botón (apertura de Asia, Londres y NY, línea violeta tenue; en SPX solo NY). Temporalidades hasta 4h en los dos mercados y **1D / 1S / 1M solo en MES** (velas del continuo por `/api/mes/historia`; ahí se ven precio, medias y niveles, sin señales ni marcas intradía). ⚠️ La copia de posición con la franja HIRO va **por hora y en un solo sentido**: por número de vela mandaba el gráfico días atrás en modo MES |
| Cuenta C · ajustes y exclusiones | **Topes diarios ±$890 en TODAS las cuentas desde la sesión del lunes 14-dic (12-dic, sábado; Guillermo: *"cambia el tope diario maximo a 890 dolares en todas las entradas que tenemos actualmente de cuentas de fondeo"*)**: A, B, C, D1 y D2 dejan de operar el día al llegar a −$890 o +$890 contando lo abierto (cierran lo abierto con motivo «tope diario $890» / «tope ganancia $890» y no abren más; el extra +1 de A/B también respeta los dos topes). Reemplaza al límite de $1.000 de MFFU, al tope de +$800 por consistencia (que en A/B/D1 solo dejaba de abrir, sin cerrar lo abierto), a los ±$950 de C y a los ±$900 de D2 (`CONFIG.topesTodas`, manda sobre `topesC` y sobre los topes de `cuentaD2` en `simularDia`; no retroactivo; la barra «Límite diario usado hoy» del libro Futuros fondeo usa 890; prueba en `pruebas.js`, sección cuenta C). Lo de abajo queda como historia de los días anteriores. **Topes diarios ±$950 desde la sesión del 11-dic (10-dic, 4:10 pm; Guillermo: *"cuenta C: topes de +900 y -900"* y enseguida *"cambia la meta diaria a 950 positivo y 950 negativo"*; jueves, excepción a la norma 2 autorizada por él)**: como D2, C deja de operar el día al llegar a −$950 o +$950 contando lo abierto (cierra con motivo «tope diario $950» / «tope ganancia $950»); reemplazan el límite de $1.000 de MFFU y el tope de +$800 por consistencia (`CONFIG.topesC`, `topesC` en `simularDia`; no retroactivo: el 10-dic C cerró en +$912 con las reglas viejas). **Orden de las tarjetas (10-dic, v209; Guillermo: *"el C en una sola línea para que lo gestionado se vea en filas ordenadas... A, B, D abajo para hacer las comparaciones"*)**: en la pestaña En vivo de `/fondeo.html` la cuenta C va sola a todo el ancho arriba (`.cuentaC`) y A, B y D en una fila debajo (`.grid3`); la simulación de noviembre no cambia. **v223 (10-dic; Guillermo: *"la primera columna y la segunda están muy alejadas, se ve raro"*)**: la tabla de días de cada cuenta (`.tabDias`) ajusta Día, Fase, Tend. y Trades a su contenido y deja el espacio sobrante en P&L; el «en curso desde las 6 pm…» del día de hoy pasó a la ayuda del mouse (en la celda quedaba muy largo y ensanchaba la columna). **Desde v210** la posición abierta y las operaciones de C (hoy y al abrir un día) van en tablas (`tablaAbiertasC`/`tablaOpsC`: hora, lado con 15m/5m/M, MES, entrada, salida por pierna, cómo cerró, puntos, resultado, 📝; las no tomadas en gris al final); A, B y D siguen en líneas. **Comentarios por operación (6-dic, v181)**: en `/fondeo.html` cada operación cerrada de A, B y C (manual o no) tiene un botón 💬 que abre un editor abajo de la pantalla; desde el 8-dic (v188) el comentario ya no se escribe debajo de la operación: se ve en un globo al pasar el mouse por el 📝 (borde ámbar; en el celular, al tocarlo se abre el editor con el texto), y el día lo marca. `GET/POST /api/fondeo-demo/notas` (`{clave, texto}`, texto vacío = borrar), clave `cuenta|día de sesión|hora de entrada|lado` (+`x` el extra del +1; la mitad y el resto comparten), archivo aparte `DATA_DIR/fondeo_notas.json` (reiniciar o recalcular una cuenta no lo borra). Solo anota, no cambia la simulación. **Foto en el comentario (9-dic, v207; Guillermo: *"déjame incluir un screenshot a los comentarios de cada trade... una foto, la decido yo"*)**: en el editor, botón 📷 o **Ctrl+V** para pegar un pantallazo (TradingView o la bitácora); se achica en el navegador (lado mayor 1600 px, JPEG 0,85) y se ve en el editor (clic = grande) y en el globo del 📝; el botón muestra 📷 si la nota tiene foto. Una foto por nota, en `DATA_DIR/fondeo_fotos/<id>` (no dentro de `fondeo_notas.json`, que se pide cada 5–30 s); la nota guarda `foto: <id>`. `POST /api/fondeo-demo/notas` acepta `foto`: data URL (JPG/PNG/WEBP, ≤ 8 MB) = poner o cambiar, `null` = quitar, ausente = dejar la que está; la nota se borra solo sin texto y sin foto (Borrar quita las dos). `GET /api/fondeo-demo/notas/foto/:id`. **Avisos por ntfy para aprobar (6-dic)**: cada señal nueva de 15m/5m (de día todas, de noche solo las que pasan el filtro de A o B; sin maduras; ≤ 3 min de vieja; fuera de las ventanas de apertura) llega a `bitacora_gcarvaja51` con prioridad **5** (máxima, desde el 7-dic: vibración distinta del resto de avisos, que van en 3–4) y botones **Aprobar 6 MES** / **Rechazar** (POST directo a `/api/fondeo-demo/decision`, `nota: 'desde ntfy'`) y *Ver gráfico*; el resultado vuelve como otro ntfy. `avisarSenalesFondeo` cada 30 s, solo en Railway, registro en `DATA_DIR/fondeo_avisos_ntfy.json`, apagar con `FONDEO_NTFY_APAGADO=1`; las señales salen de `senalesSesionMes` (la misma de `/api/mes`). `/api/fondeo-demo/decision` acepta `ajustar` (stop / meta / mitad; rige desde el minuto siguiente, la posición en vivo ya lo muestra), `manual` (entrada sin señal) y `excluir` (entrada de prueba: no se simula, ni saldo ni tablero; solo días no cerrados). **Desde el 3-dic (v173) toda decisión es inmediata**: el cierre manual se asienta en su propio minuto al precio del clic (`d.cierre.inmediato`; antes esperaba la vela siguiente), `tick()` ya no se pierde si otro recálculo está corriendo (encadena otro y se puede esperar) y `POST /api/fondeo-demo/decision` responde con la cuenta ya recalculada; las pantallas refrescan en el acto. **Desde el 8-dic (v191) el take profit, la mitad y el stop se asientan en segundos, no al minuto**: `vigilarNiveles()` (cada 2 s en server.js) compara la última vela del MES (`mes.ultima()`, la vela en formación incluida) con los niveles de todas las posiciones abiertas y, si alguno se cruzó, recalcula en el acto (máx. 1 cada 3 s); con posiciones abiertas recalcula además cada 15 s. Las pantallas preguntan cada 4 s (Discord data, `/mes.html`) o 5 s (`/fondeo.html`) mientras haya posición abierta (antes 15 y 30 s). Antes la demora podía llegar a ~75 s (recálculo cada 60 s + 15 s de la pantalla). No cambia ninguna regla. Señales de **tendencia madura** (desde el 3-dic, día del SPX desde las 9:30 y noches desde la del 4-dic: **solo por impulsos de la propia temporalidad**, `nTT` — 5m madura desde el 6.º impulso contado en velas de 5m, 15m desde el 4.º contado en 15m; antes: 15m 4.ª en adelante de una fase o desde el 4.º impulso; 5m desde la 6.ª, 2-dic. **Impulso** desde el 2-dic: cada vez que una vela de 15 min cerrada toca la EMA10 de 15m, tras haberse despegado, termina un impulso y empieza el siguiente — antes eran fractales de 15m. **Quiebre (ANULA)** desde el 2-dic: una vela de 2m a más de 2 ATR del otro lado de la EMA20 de 2m solo borra la entrada si también cierra del otro lado de la EMA10 de 15m. **Retroceso** desde el 2-dic: tiene que tocar la EMA20 de 2m (antes bastaba acercarse a la EMA10); desde el día 2026-12-04 (en el MES, la sesión que arranca a las 6 pm del 3-dic) basta con llegar a **0,3 ATR de 2m** o menos de la EMA20 (`MARGEN20_ATR`/`MARGEN20_DESDE`; pedido de Guillermo un jueves de noche, excepción a la norma 2; los días anteriores no cambian); `esMaduraTT` en `public/senal_alejandro.js`; **desde el día 2026-12-07 el gatillo exige además las EMAs de 2m cruzadas a favor** (compra EMA10 > EMA20, venta EMA10 < EMA20; `CRUCE2M_DESDE`; decisión de Guillermo el viernes 4-dic, contra el estudio `scripts/estudio_cruce_2m.js`, que daba mejor resultado sin cruce: ver `SUGERENCIAS.md`)) se muestran en gris: C puede aprobarlas, A y B no |
| Prueba de fondeo · STOP por cuenta | **v224 (11-dic; Guillermo, tras un día neutral desde las 9:30 en que A, B y D2 perdían: *"programa un botón de stop en la bitácora, por estrategia, para usarla a discreción"*)**: cada tarjeta de la pestaña En vivo de `/fondeo.html` tiene **⏹ STOP** / **▶ Reanudar**. STOP cierra lo abierto de ESA cuenta al precio del clic (`ultimoPrecio`: MES fresco o SPX; motivo «STOP manual») y no abre nada hasta reanudar, aunque pasen días (las señales salen como «no se tomó: STOP manual»); no toca las demás cuentas. Con C en STOP tampoco se aprueba ni se entra a mano (ni desde ntfy, ni se manda la orden a TradingView). `POST /api/fondeo-demo/stop {cuenta, accion: 'stop'|'reanudar'}`; `estado.stops` en `fondeo_demo.json` (`{cuenta, dia, m, precio, fin}` en día/minuto de sesión); `stopsDe(id, fecha)` → tramos `[desde, hasta, precio]` que recibe `simularDia` (`stops`); `info().stops` = los activos. Es una decisión manual, no una regla: no es retroactivo y no cambia la simulación de noviembre. Pruebas en `scripts/pruebas.js` (sección cuenta C). |
| `tradingview/pullback_gc.pine` | **Pullback GC** (6-dic): la señal 15m/2m de `public/senal_alejandro.js` traducida a Pine v6 para el gráfico de **2 min del MES** en TradingView (las velas de 15m/5m se arman con las de 1 min vía `request.security_lower_tf`, como el servidor). Etiquetas C15/V15 (+1, +2…), grises si madura o fuera de los filtros de A y B (ventanas de apertura, ATR de noche, horas excluidas de la 5m), y `alert()` con JSON para webhook (6 MES, stop 20, mitad/resto +8/+12 en 15m, +5/+10 en 5m). **Si se cambia la regla en `senal_alejandro.js`, hay que cambiarla también acá.** Sin puntaje ni stop por fractal. **Desde la noche del 6-dic (v3) simula la cuenta como en Discord data** (input "Simular la cuenta", grupo Cuenta, al final): 15m = A, 5m = B, una posición a la vez, con las reglas de `simularDia` de `src/fondeo_demo.js` sobre las velas de 1 min (stop primero, después meta o mitad, stop 20 que sigue al mejor precio, cierre 3:55 pm y 5 min antes de Asia/Londres/NY, extra de 2 MES con TP +6 solo en la 15 +1, una vez por posición, comisión $1,90): vela de entrada **fucsia** (`#ff00ff`, la de Discord data), líneas de entrada/stop/TP/mitad (y las del extra), etiqueta "+$/−$" en cada salida, la señal que no se tomó queda tenue y un cuadro abajo a la derecha con el resultado del día y la posición abierta. **La alerta ya no avisa cada señal: avisa solo cuando la cuenta entra o sale** (JSON con cantidad, stop, take profit, mitad y trailing; el extra con `"extra":true`). Verificado la noche del 6-dic: +$171 en 2 entradas contra +$170,50 de la cuenta A. Diferencias conocidas: sin reglas de MFFU (DLL, drawdown, consistencia), sin medios días ni pausa por noticias. La alerta se recreó sobre la v3 (las alertas quedan atadas a la versión y los inputs del script: cada cambio al Pine obliga a borrarla y crearla otra vez, sin webhook). Se pega a mano en TradingView (no se instala solo). **Instalado el 6-dic** como script propio "Pullback GC" (verificado: las 6 ventas 15m de esa noche en la misma vela que el servidor) con una alerta "Any alert() function call" sobre MES1! 2m que avisa por **app, pantalla y sonido, SIN webhook** (vence el 6-ene-2027: renovarla). ⚠️ El cuadro de alertas de TradingView trae por defecto el webhook `/api/spx/webhook` del robot direccional: hay que quitarlo en cada alerta nueva de Pullback GC. ⚠️ `pine_new` del MCP puede no abrir un script nuevo y el guardado pisa el script abierto (así se pisó CIARG_V3, restaurado como v38): crear desde el menú del editor → Create new → Indicator y comprobar "Untitled script" antes de pegar |
| `tradingview/ciar_v3_alejandro.pine` + `ciarg_v3.pine` | **CIAR v3 original de Alejandro** (desde el 10-dic, versión 2 en TV con la «vela de entrada TV» agregada al final: ver la fila del clic maestro; correo "Script algoritmo", 26-may-2026; Magic Trend CCI 20/ATR 5, SlingShot EMA 10/20 con velas amarilla/celeste, filtro de pendiente del MACD 12/26/9 y Chandelier Exit 22×3), copiado sin cambios. El 7-dic quedó en TradingView como script propio "CIAR v3 (Alejandro)" (creado por `pine-facade/save/new`, sin abrir el editor, para no pisar otro script) en los dos paneles del MES (15m y 2m), en lugar de CIARG_V3, **con la configuración que Alejandro dictó en la sesión 3** (NotebookLM "MENTORIA ALEJANDRO"; aplicada en el gráfico, el código sigue intacto): sin entrada agresiva ni conservadora (`in_4`/`in_5` false), Chandelier ATR 1 × 2,5 para intradía (`in_10`/`in_11`; 22 × 3 para 2h/4h/diario), sin triángulos conservadores, sin líneas Long/Short Stop ni sombreado (`plot_11/12/15/18`, `fill_1/2` ocultos) y Magic Trend de grosor 2; además, a pedido de Guillermo, "Show Trend Arrows?" apagado (`in_6` false) Las velas amarilla y celeste se encendieron y el mismo 7-dic se volvieron a apagar (`in_4`/`in_5` false, como Alejandro), junto con las flechas de entrada (`plot_13`/`plot_14` display 0): Guillermo prefirió el gráfico sin marcas de entrada del CIAR. Quedan Magic Trend, EMAs 10/20, el círculo y la etiqueta Buy/Sell del Chandelier. El CIAR se pasó al frente (`bringToFront`): TradingView usa el `barcolor` del indicador de más arriba, y Traders Trend Dashboard, EMA 10/20 SPX real y el MACD de ChrisMoody también pintan velas y tapaban las del CIAR (en el 2m, si coinciden, ahora gana el CIAR sobre la vela fucsia de Pullback GC). EMAs 10/20 del CIAR y SMA 10/20 de "SMA by KGS" en grosor 1. En el 2m, la línea lila escalonada de Pullback GC ("EMA10 de la temporalidad", `plot_11`) quedó oculta en el gráfico (el código no cambió; la celeste y la naranja de 2m siguen). ⚠️ En una línea que cambia de color (con `colorer`) el grosor que se dibuja es el de la **paleta** (`palettes.palette_N.colors.K.width`), no `styles.plot_N.linewidth`. ⚠️ En esta versión de TradingView un plot se oculta con `styles.plot_N.display: 0` (`visible: false` no hace nada); los rellenos sí con `filledAreasStyle.fill_N.visible`. **Desde el 7-dic el CIAR v3 original está en TODAS las pestañas de TradingView** (MES, US500, SPX, CCL, NU/BE y NFLX) y se quitaron CIARG_V3 y "CIAR BTC" (este pintaba los cortes y el "precio a superar" de Polymarket, p. ej. "superar 202.03" en BE). Chandelier 1 × 2,5 hasta 1h y 22 × 3 desde 2h, sin velas, flechas, triángulos, stops ni sombreado. Se agrega por programa con `chart._chartWidget.model().model().createStudyInserter({type:'pine', pineId:'USER;0337e3a671fa4f179cc58e8c62defb65'}).insert()` (`createStudy` no acepta scripts propios). ⚠️ **Consecuencia: `gamma_daemon` busca `/CIARG_V\d/` en el gráfico del SPX y ya no lo encuentra**: si se vuelve a encender, no puede escribir los muros (y relanzará TradingView y avisará por ntfy). Para volver a tener muros en TV hay que poner otra vez CIARG en el SPX o adaptar el daemon. **CIARG_V3 no se borró**: sigue guardado en TradingView (v38) y su fuente quedó en `ciarg_v3.pine`. Explicación en palabras: `01_Sigma\mentoria alejandro\CIAR\Que_hace_el_CIAR_v3.pdf` (con copia de los dos .pine). El CIARG_V1 del SPX (el que usa el daemon de muros) no se tocó |
| `src/agrupar_trades.js` | **Una entrada = una operación en el registro** (8-dic, Guillermo: *"un mismo trade en un solo resultado, aunque salgamos con la mitad de los contratos y luego la otra mitad"*). `agruparPiernas(trades, abiertas)` junta las piernas que la simulación guarda por separado (mitad y resto, `parcial: true`) por `claveOperacion` (hora, señal, lado, orden, tt, entrada, extra): contratos sumados, salida y puntos promedio ponderados, usd sumado, `motivo` "mitad +5 (3) → stop (3)", `piernas[]` con el detalle; si el resto sigue abierto, `abierta`/`abiertos`. Solo presentación y conteo: la simulación y el saldo no cambian (verificado: 137 piernas → 104 operaciones, mismo total $2.125,70). Lo usan `resumen()` de `fondeo_demo.js` (`hoy.operaciones`, `dias[].operaciones`; `trades`, `aciertoPct` y `n` del día cuentan operaciones, y una con el resto abierto no cuenta todavía; `trades` crudo sigue igual), `filasUs500` (hoja US500 de la Demo Tasty: una fila por operación) y las pantallas `/fondeo.html`, Discord data ("Cerradas hoy") y `/mes.html` |
| `src/filas_fondeo.js` | **Futuros de la prueba de fondeo en todas las hojas de la Demo Tasty** (8-dic, Guillermo: *"que toda la información de futuros viaje por todas las hojas de trabajo de la bitácora... ver arriba en cada hoja cualquiera de las 4 estrategias para analizarlas en conjunto o separadas"*). 6.º libro **🏁 Futuros fondeo** (rosa) en `/tradier.html`: `filasFondeo(fondeoDemo.info())` convierte las operaciones de A, B, C y D (ya agrupadas, mitad + resto = una fila) en las filas de `armarLibros`, así salen en Calendario, Posiciones, Historial, Reportes, Curvas y Hoy; grupo = cuenta ("A · principal", "B · sombra", "C · validada", "D · CIAR"). El día es el **de sesión de MFFU** (la fila trae su `dia`; una entrada de las 8 pm cuenta para el día siguiente). Capital 4 × $50.000, saldo = capital + todo lo cerrado (incluye lo cerrado hoy, que el saldo de la cuenta no suma hasta las 4:10 pm). Desde v194 el filtro de grupo de **todos** los libros es de botones que se prenden y apagan (uno, varios o Todos; `LH.grupos`), antes una lista de una sola opción. En Historial cada operación muestra solo su resultado y cómo terminó (el cierre de la última parte), sin el detalle de las partes 50/50 (lo mismo en US500). **Reportes de los libros (v195)** con el esquema de Reportes de la cuenta real: período (desde/hasta), KPIs (resultado, ganancia y pérdida promedio, comisiones, factor de ganancia, esperanza, mejor y peor), win rate con rachas y peor caída, P&L por semana, tablas por cuenta, por tipo (compra/venta y temporalidad), por horario de entrada (noche/Asia, Londres, AM, PM, después del cierre), por duración, desglose mensual con acumulado y operaciones cerradas; vale para todos los libros. **Informe de futuros (v196, 8-dic; Guillermo pidió buscar en la web cómo reportan las bitácoras de futuros — Tradervue, TradeZella, guías de fondeo)**: Reportes suma *Por día de la semana* (todos los libros) y, si las filas traen `futuro` (solo Futuros fondeo), `reporteFuturos`: puntos por contrato, esperanza en R (1 R = distancia al stop de entrada, 20 pts, × contratos × $5; `futuro()` en `filas_fondeo.js`), R ganadora/perdedora, histograma de R, puntos y R por cuenta, y **MFE/MAE** (recorrido máximo a favor y en contra, en puntos). El MFE/MAE lo registra `simularDia` desde el 8-dic (`p.mfe`/`p.mae`, topes: el stop del lado de la pérdida y la meta; **no decide nada**, las pruebas de la simulación dan igual) y `agruparPiernas` toma el mayor de las partes; los días ya asentados no lo tienen. El Dashboard del libro trae en cada cuenta las barras de **cumplimiento de MFFU**: meta de ganancia, drawdown usado, límite diario usado hoy (con lo no realizado), consistencia del mejor día y días operados. **Horarios de futuros (v200, 8-dic; Guillermo: *"los horarios de los trades deben ser similares a lo que usa como referencia la prueba de fondeo"*)**: en Futuros fondeo y Futuros simulados la tabla *Por Horario* de Reportes usa las sesiones de la prueba (`franjaFondeoL` en `tradier.html`, mismas aperturas que `CONFIG.aperturas`): apertura de la sesión (6 pm → Asia), Asia (9:00 de Tokio → Londres), Londres (8:00 de Londres → 9:30), NY espera (9:30–10:00), NY mañana (10–12), NY tarde (12–3:55 pm) y fuera de horario (3:55–6 pm); Asia y Londres en su propia zona, el cambio de hora se ajusta solo. Los demás libros siguen con las franjas de NY. **Calendario de los libros (v197, v199)**: la casilla queda como antes (resultado y "N abre"); al tocar el día, el detalle dice además cuántas operaciones cerró, qué % ganó y, con varios grupos, el resultado de cada uno (A +321 B −50…). En v197 eso iba dentro de la casilla y Guillermo pidió dejarla limpia: *"que el dato surja cuando doy click"*; en futuros el "abre" también va por día de sesión (`diaApertura` = día de sesión: las entradas del domingo en la noche cuentan para el lunes, antes caían en el domingo). **🧪 Futuros simulados (v198)**: 7.º libro con noviembre (2 al 27) simulado con las reglas de hoy (`fondeoDemo.simulacionLista`, la misma de "Comparación con las mismas reglas"), cuentas A y B (C sin decisiones pasadas; D sin MES de noviembre, queda fuera si no tiene operaciones); aparte para no mezclar ensayo con la prueba real. La primera vez tras un despliegue dice "calculando" (se arma en segundo plano). Desde v204 (9-dic) el Calendario de cualquier libro, al entrar, salta al mes de la última operación si el mes en curso no tiene ninguna (`LH.mesAuto`): Futuros simulados abría en diciembre y parecía vacío. **Monitor SPX y Watchlist salieron del menú de la Demo Tasty** (8-dic; los paneles siguen en el código). Dashboard del libro: una tarjeta por cuenta (clic = su Historial). También en ⚖ Comparar y `/api/libros`. Solo presentación: no cambia la simulación |
| `scripts/control_cambios.py` | Genera los libros de control de cambios desde git |

> ### ⚠️ El frontend que se sirve es `public/index.html` — el `index.html` de la raíz NO
>
> `server.js` monta `express.static(path.join(__dirname,'public'))` y el catch-all
> `app.get('*')` responde con `public/index.html`. **Editar el `index.html` de la raíz no
> tiene ningún efecto.** Se mantiene como copia por convención, así que después de tocar el
> bueno hay que hacer `cp public/index.html index.html`.
>
> El 2026-08-06 se perdió media sesión editando el de la raíz: cinco arreglos de la Rueda
> que nunca llegaron a la pantalla y un commit inútil. **Antes de editar frontend,
> comprobar cuál sirve el servidor.**
>
> Y al cambiar el frontend hay que **subir la versión de `public/sw.js`**
> (`CACHE = 'bitacora-vN'`), o los clientes siguen con la copia cacheada y parece que el
> arreglo no funcionó.

**Archivos sueltos sin usar:** `spx_backtester.html` en la raíz y un `public/server.js`
duplicado — prototipos previos, no referenciados. Confirmar antes de borrar.

## Persistencia de datos

```js
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
```

Archivos que viven en `DATA_DIR` (no en `__dirname`): `wheel_config.json`,
`nlv_history.json`, `watchlist.json`, `trade_notes.json`, `playbooks.json`,
`spx_config.json`, `spx_signals.json`, `spx_strategy_log.json`, `tradier_executions.json`,
`wheel_trading_config.json`, `wheel_trading_signals.json`,
`wheel_trading_executions.json`, `impuestos_*.json`, `trm_cache.json`.

Todos en `.gitignore` excepto `wheel_config.json` y `nlv_history.json` (seed inicial).

---

# ⚠️ Gotchas que muerden

Los que ya costaron horas o plata. Cada uno tiene su autopsia en el histórico.

### 1. Un push a git NO actualiza la config de producción
`spx_config.json` (pesos, TP/SL, kill-switches) vive en el **volumen** de Railway. Cambiar
los defaults en `server.js` y hacer push **no toca el archivo real**. Hay que empujar el
cambio también vía `POST /api/spx/config` contra la URL de producción, y verificar con
`GET /api/spx/config`.

Caso real (2026-08-12): `gammaFlipBufferPts` se bajó a 10 en el código el día anterior y
producción seguía en 20 — el cambio nunca existió. Histórico § *Config de producción a la
deriva*.

### 2. `POST /api/spx/config` hace merge SUPERFICIAL
Mandar `{trading:{smaReversion:{minScore:75}}}` **reemplaza el objeto `smaReversion`
entero** y borra pesos, kill-switch y todo lo demás. Hay que **leer la config, modificar el
campo sobre el objeto completo, y mandar ese objeto completo**.

### 3. Unidades: dólares totales vs puntos vs precio-por-acción
**El sistema cometió este error tres veces, en tres archivos distintos.** En el bloque
`signal.trading` del webhook:

| | |
|---|---|
| **DÓLARES TOTALES** (ya con los contratos adentro) | `credit`, `debit`, `maxRisk`, `maxProfit` |
| **PUNTOS** | `spreadWidth`, los strikes, `breakeven` |
| **PRECIO POR ACCIÓN** | `entryFillPrice`, `netCredit`, `quote.bid`, `totalCreditAccumulated` |

Convertir siempre con `precio * 100 * contratos`. Histórico § *El gate de Crédito/Riesgo
rechazaba el 100%…*, § *Auditoría 2026-08-03 (bis)*.

### 4. `buildMetrics` recorta a 200 round-trips
El default trunca. Cualquier consumidor que necesite el año completo tiene que pasar
`{ limit: 0 }` — la hoja de Impuestos y **`/api/transactions`** lo hacen. Sin eso el error es
**silencioso**: la hoja fiscal declara de menos, y el calendario deja los meses viejos
**mudos** — la casilla muestra P&L (`stratByDay` se calcula con todo) pero el detalle del día
sale de `metrics.strategies`, que venía recortado. El 2026-09-05, con 304 round-trips,
**56 de 127 días con actividad salían "Sin trades este día"**: febrero y marzo enteros,
abril al 94%. Histórico § *El calendario mudo y el día de +$6.258*.

### 5. No restar comisiones dos veces
El `net-value` de TastyTrade **ya viene neto** de comisiones y fees. `sumarComisiones()`
existe solo para mostrar el dato ante la DIAN.

### 6. El `/gainloss` de Tradier no es un inventario completo
Hay round-trips reales que **no reporta** (dos de BE, verificados). No asumir que la suma
del gainloss es la verdad. Y `/orders` **ignora `start`/`end`: solo devuelve las de HOY**;
`/history` viene vacío en sandbox.

### 7. Órdenes zombi del sandbox bloquean señales nuevas
Las órdenes de prueba quedan `pending` indefinidamente; mientras existan,
`hasOpenPosition`/`hasLocalOpenSPXWPosition` las cuentan como trade en curso.
`cleanupStalePendingOrders` cancela pending >10 min, **pero Tradier puede responder
`HTTP 400 "order not available to be canceled"`** y ese error se pierde en un
`console.error`. Si el sistema deja de generar señales sin motivo, revisar
`tradier.getOrders()`. **Bug abierto:** que el broker rechace una cancelación debería
avisar, no reintentarse en silencio.

### 8. `.git/hooks/` no se versiona
Las copias buenas están en `scripts/hooks/`. En un clon nuevo:
```bash
cp scripts/hooks/post-commit scripts/hooks/pre-push .git/hooks/ && chmod +x .git/hooks/*
```
Sin esto el control de cambios deja de actualizarse **sin avisar** — así llegó a estar 240
commits atrasado.

### 9. TradingView: al aplicar un cambio de código, resetea todos los inputs
Los muros quedan en 0 hasta el próximo push. Correr `gamma_daemon/push_gdv_now.js` justo
después de editar el Pine. Y el editor puede abrir por default una **versión histórica** sin
avisar más que un banner chico — verificar `Version history…` antes de editar.

Con el mercado cerrado **no hay "próximo push"**: el daemon no corre, así que los muros se
quedan en blanco hasta la apertura siguiente. Orden seguro para editar el Pine:

```
node gamma_daemon/inputs_dump_restore.mjs dump      # guarda los 34 in_NN a disco
node gamma_daemon/_abrir_pine.mjs                   # OJO: pisa live_source.txt con la fuente viva
node gamma_daemon/_aplicar_pine.mjs                 # escribe la fuente editada
node gamma_daemon/_guardar_pine.mjs                 # aborta solo si hay errores de compilación
node gamma_daemon/inputs_dump_restore.mjs restore   # devuelve los valores si se resetearon
node gamma_daemon/inputs_dump_restore.mjs check     # avisa si algo quedó en cero
```

⚠️ `_abrir_pine.mjs` **sobrescribe `live_source.txt`** con lo que hay en el editor. Editar
primero y abrir después pierde el trabajo — copiar antes.

Y los **IDs son posicionales**: cualquier `input.*` nuevo va **al final del archivo**, o corre
`in_21..in_33` y el daemon escribe los muros en el input equivocado. Un parámetro de aspecto
(la separación de las etiquetas, por ejemplo) va como constante en el código, no como input.

### 10. Mobile: nunca usar `padding`/`margin` shorthand en `.panel`/`.content`/`.sidebar`
El shorthand resetea las 4 esquinas y pisa el ajuste de `env(safe-area-inset-top)` del
notch de iOS. Había **3 reglas `.panel` duplicadas** en distintos `@media`.

### 11. El sandbox de Tradier rechaza ~6 de cada 10 órdenes, en apagones por bloques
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

### 12. El calendario de mercado se PREGUNTA, no se reimplementa
`src/calendario_nyse.json` es la única fuente de "¿hay mercado hoy?". Lo leen dos módulos
—`src/calendario_nyse.js` para Node y `scripts/calendario_nyse.ps1` para PowerShell— y
**nadie más tiene permiso de escribir su propio guard**.

Hasta el 2026-09-06 había **siete** repartidos por el repo y solo uno, el `isMarketHours()`
de `server.js`, conocía los feriados. Los otros seis preguntaban únicamente "¿es sábado o
domingo?", así que el lunes 2026-09-07 —Labor Day— iban a correr todos. Y el gate del
premercado tenía su propia lista de feriados copiada a mano, que llegaba solo hasta 2026.

```js
const cal = require('./src/calendario_nyse');   // desde server.js / src/
cal.esDiaDeMercado()        // día hábil y no feriado
cal.enHorarioDeMercado()    // + 9:30-16:00 ET (13:00 en medio día)
cal.enVentanaET(540, 965)   // ventana propia en minutos ET, se recorta sola en medio día
cal.motivoCierre()          // null | 'fin_de_semana' | 'feriado'  ← para los logs
cal.siguienteDiaDeMercado() // el próximo día con campana (1DTE, calendario económico)
```

```powershell
. "C:\Users\gcarv\bitacora-tasty\scripts\calendario_nyse.ps1"
if (Get-MotivoCierreNYSE) { exit 0 }        # o Test-HorarioDeMercadoNYSE
```

**Se actualiza cada enero, en un solo archivo.** Cuando `hasta` (hoy `2030-12-31`) se quede
corto, la batería de pruebas se pone **roja** — no es un aviso que se pueda pasar por alto.

⚠️ **Los medios días no son días cerrados**: van en `mediosDias`, no en `feriados`. Lo que
cambia es la hora de corte (1:00pm ET), y `enHorarioDeMercado`/`enVentanaET` ya la aplican
solas.

Histórico § *Siete guards de día de mercado y un solo calendario*.

---

# Reflejos de diagnóstico

| Síntoma | Primer lugar a mirar |
|---|---|
| `HUERFANO_SIN_POSICION` o `ROLL_REAPERTURA_NO_LLENO` repetido para el mismo símbolo | Si `ex.leg` apunta a un contrato que **no está en la cuenta**. Ese es el síntoma raíz del loop de re-adopción |
| Un ciclo de La Rueda muestra la prima entera como ganancia | Falta `pnl` explícito → preguntarle al `/gainloss` **antes** de dar por bueno el crédito acumulado |
| Un arreglo del frontend "no funciona" | ¿Editaste `public/index.html` o el de la raíz? ¿Subiste `sw.js`? |
| Un cambio de config "no se aplicó" en producción | Gotcha 1: push ≠ volumen |
| Las señales dejaron de generarse | Órdenes zombi (gotcha 7) · el daemon de Gamma caído · un gate que cambió de valor |
| Las señales se generan pero **ninguna entra** | `GET /api/spx/apagon-broker` → `enApagon: true` = el sandbox no acepta órdenes (gotcha 11). Si dice `false`, entonces sí es nuestro |
| Los muros/GEX se congelaron | `GET /api/spx/sigma-levels` → `fresh: false` = daemon caído |
| Una hoja no cuadra con otra | El checkbox de "errores de implementación", o dos lecturas separadas en el tiempo (TTL 60s con P&L en vivo) |
| P&L pegado en `pendiente_verificar` para siempre | Orden fantasma del sandbox: patas `filled`, orden padre `open`, posición nunca existió. Se corrige a mano con `pnl: 0` |
| Un proceso corrió un día sin mercado | ¿Usa `src/calendario_nyse`? Gotcha 12. El motivo real está en `motivoCierre()` / el log del script, no en un `fuera_de_horario` genérico |
| Un endpoint devuelve 500 | Correr `node scripts/pruebas.js --local`. Causa típica: usar `spxConfig` como si fuera global (es un `const` local en 4 funciones) |

---

# Normas del usuario

Estas no son preferencias técnicas, son reglas de trabajo.

1. **Todo ajuste queda documentado.** *"necesito que sea una norma, siempre que cualquier
   ajuste o cambio se documente"*. No es opcional. Ver § Control de cambios.
2. **Cambios de estrategia solo viernes y sábado**, para arrancar el lunes con la semana
   limpia. De lunes a jueves se acumulan en `SUGERENCIAS.md`. Los **bugs sí se arreglan**
   cualquier día.
3. **Congelar cambios de alto impacto hasta juntar muestra** (~30 trades). Desde
   2026-08-04.
4. **La hoja de Impuestos no se despliega a Railway.** Datos personales, URL pública.
5. **Todo el informe va en hora de NUEVA YORK.** Calendario, Reportes, franjas horarias,
   asignaciones, año gravable: cualquier cosa que feche un **día de mercado** usa
   `todayStrET()` / `fechaET()`, nunca `todayStr()` ni `toISOString()`. A partir de las **8pm
   ET la fecha UTC ya es mañana**. `todayStr()` (UTC) queda **solo para rangos de consulta a
   la API**, donde pasarse un día por arriba no rompe nada. Ver histórico § *Reportes no tenía
   ni un cierre AM*.
5. **Un ROLL no es un cierre.** *"el resultado del calendario es lo que cerré hoy… no
   importa si hice roll para septiembre o noviembre, eso no tiene nada que ver."*
6. **Nunca se paga por rolar.** Si ningún strike/fecha da crédito neto, no se rola.
7. **Sigma Terminal es la fuente por defecto** de spot y muros: *"yo en sigma terminal estoy
   pagando"*. Los demás son plan B y C.
   **Excepción: el clic de TastyTrade (`CLIC_REAL`, demo y real)** va todo por TastyTrade desde
   el 2026-11-05 (*"para este demo tasty, vamos con la cadena de tastytrade... todo o la mayoria
   por tastytrade"*): SPX y VIX en vivo de `/market-data`, IV Rank de `/market-metrics`, régimen
   de Gamma y muros de `calcGEX` sobre la cadena de TastyTrade (`clicTasty` en
   `processDirectionalEntry`). Motivo: el spot de Sigma llega cada ~2 min y en un día rápido el
   clic eligió strikes 13 pts dentro del dinero.

---

# La Rueda manual (TastyTrade)

Estrategia de opciones: CSP → Asignación → Covered Call, ciclando.
`buildWheelData(items, positions, underlyings)` en `src/wheel.js`.

**Fases**: `CSP_ACTIVA` → `ACCIONES` → `CC_ACTIVA` → `IDLE`
**Underlyings activos**: JBLU, NU, GAP, SOFI (en `wheel_config.json`)

**Tipos de eventos**: `STO_PUT`/`BTC_PUT`, `STO_CALL`/`BTC_CALL`, `BTO_*`/`STC_*` (patas
**largas** — entran todas, son patas de spread, no coberturas ajenas), `ROLL` (BTC+STO mismo
día, **solo patas cortas**), `STOCK_BUY`/`STOCK_SELL`/`ASSIGNED`, `DIVIDENDO`.

**Esquema de eventos — idéntico en las dos bitácoras (Tasty y Tradier):**

| Evento | Campos |
|---|---|
| `STO_PUT` / `STO_CALL` | `date, type, strike, expiry, contracts, amount` |
| `ROLL` | `date, type, fromStrike, fromExpiry, fromType, toStrike, toExpiry, toType, amount` |
| `ASSIGNED` | `date, type, qty, price, fees, costBasis, amount` |
| `STOCK_SELL` | `date, type, qty, price, amount` |
| `DIVIDENDO` | `date, type, amount, bruto, retencion, costBasis` |

`amount` es **siempre dólares totales** en los dos lados. `costBasis` en
`ASSIGNED`/`DIVIDENDO` es el costo base vigente en ese punto del timeline (`basisAhora()` en
el adaptador de Tradier, `syncBasis()` en `wheel.js`).

Los tipos que solo genera Tasty (`BTC_*`, `BTO_*`, `STC_*`, `STOCK_BUY`) no existen del lado
Tradier: la Rueda automatizada no compra patas largas y la asignación no llega como una
compra de equity separada.

### Reglas de contabilidad vigentes

- **`costBasis` se recalcula completo** con `syncBasis()` después de cada movimiento:
  `costBasis = avgCost − totalPremium / shares`. Una sola fórmula, sin ajustes
  incrementales ni casos especiales.
- **`avgCost` sale del `net-value`** de la compra, no de `price × qty` — así incluye los
  `clearing-fees` de la asignación.
- **Una asignación son DOS filas `Receive Deliver` del mismo día** (2026-11-21): la opción
  que se va (`sub-type: Assignment`, sin `action`, $0) y el movimiento de acciones
  (`Buy to Open` de equity para una put). `src/wheel.js` las junta: la compra sale como
  **`ASSIGNED`** (precio, fees y `amount` = caja real), y la opción como un `BTC_PUT`/`BTC_CALL`
  de $0 con `asignada: true`, que **cierra la cadena** de rolls de esa put — sin él el
  timeline no la funde y Primas/Semana la da por viva hasta el vencimiento nominal. Una
  compra de acciones sin asignación ese día sigue siendo `STOCK_BUY`. Histórico § *La
  asignación de NU que salía como compra*.
- **Las patas largas cuentan.** No hay forma confiable de distinguir "cobertura" de "pata de
  spread" en el feed, y en ambos casos es dinero real del subyacente.
- **Los dividendos usan el signo, no valor absoluto.** TastyTrade parte cada pago en **dos
  asientos** con el mismo `transaction-sub-type: "Dividend"`: el bruto (Credit) y la
  retención de impuesto (Debit, 30% no residentes). Se consolidan **por fecha** en un único
  evento con `amount` neto más `bruto` y `retencion` aparte. El dividendo **reduce el costo
  base**. No suma a la tabla de Primas/Semana (que solo cuenta patas de opciones).
- **Un vertical consolidado sigue siendo un vertical.** Al fusionar las patas de una
  orden, el evento guarda `longStrike`/`longExpiry`, `legs` y `gross` (bruto sin fees)
  además del neto. Sin eso, un spread ya cerrado quedaba indistinguible de una put
  desnuda: `hedge`/`isSpread` se calculan sobre posiciones **abiertas** y no sobreviven al
  cierre. El timeline lo etiqueta *Bull put / Bear call abierto|cerrado* y muestra los dos
  strikes (`$19/$18`).
- **Una operación = una fila** (`timelineEventos`, decisión del usuario 2026-08-31). El
  timeline es un registro de **operaciones**, no de movimientos de caja: la apertura y su
  cierre se funden en una sola fila, fechada el día del cierre, cuyo importe es el
  **resultado neto** del trade. El bull put GAP 19/18 salía en dos filas separadas por
  cuatro días y un roll en medio (+$21.75 el 27-ago, −$2.25 el 31-ago) y la segunda, roja,
  se leía como una pérdida; ahora es una línea verde de **+$19.50**, con la fecha de
  apertura, los días y el bruto (+$22.00) en la descripción.
  - **El invariante de caja no se rompe**: el importe de la fila fundida es la **suma** de
    los dos flujos, así que la columna VALOR sigue sumando el flujo real del subyacente.
    Verificado en los cuatro papeles. Por eso se funde sumando, no con un número aparte.
  - **La fila funde la cadena entera**, no solo el par apertura/cierre: apertura + los
    `ROLL` que haya en medio + cierre. Un roll no abre ni cierra una operación, la
    **mueve** — es la norma 5 del usuario (*"un ROLL no es un cierre"*) leída al derecho:
    la operación sigue viva hasta el BTC. Se encadena hacia atrás por
    `toStrike|toExpiry` → `fromStrike|fromExpiry`, **con el tipo de opción en la clave**
    (por eso el `ROLL` guarda `fromType`/`toType`), hasta dar con la apertura original.
    Cada roll se consume una sola vez y, si la cadena no llega a ninguna apertura, **no
    se consume nada**: el cierre se queda con su flujo crudo, como antes.
    - **La cadena puede tener ramas** (2026-11-27): un roll de 2 contratos puede venir de
      dos aperturas de 1. El `ROLL` guarda `contracts`/`fromContracts` y cada eslabón
      tiene que **cubrir los contratos** que se le piden; si una apertura trae menos, se
      sigue buscando en la misma clave. Eventos sin esos campos cubren todo (como antes).
      Caso: NU cerró las 2 calls $14 11-27 y la fila decía **−$57,92**; la call vendida
      el 04-jun (+$35,37 con sus dos rolls) se había rolado junto con la del 10-jun el
      15-jun y quedaba suelta. Ahora la fila da **−$22,56** con 9 rolls desde el 04-jun.
      Primas/Semana suma todas las aperturas de la cadena (`cad.aperturas`).
    - Lo que arregló: JBLU 2026-08-18 mostraba *"Put cerrada $6 09-18 −$94.12"* en rojo.
      La operación fue STO $5.5 09-04 el 03-ago (+$15.87) → roll a $6 09-18 el 18-ago
      (+$46.75) → cierre el mismo día (−$94.12): perdió **$31.50**, no $94. Tres veces
      peor de lo que fue, con el roll en otra fila del mismo día. Y el 2026-07-31 pasa
      de −$7.12 en rojo a **+$33.50** en verde.
    - La suma de la cadena se guarda con **tres** decimales, la misma precisión con la
      que `src/wheel.js` guarda cada flujo (`+nv.toFixed(3)`). Redondeando a dos se
      perdía medio centavo por cadena y JBLU cerraba en −$444.96 en vez de −$444.97.
    - Un cierre que sigue sin apertura tras encadenar se queda con su flujo crudo en vez
      de inventarle una: queda uno, `STC_PUT $24 06-18` de GAP (la pata larga del bull
      put 27/24, cuyo `BTO` se absorbió en la consolidación por orden). Las posiciones
      **abiertas** siguen mostrando la prima cobrada.
  - `semanalHtml` trabaja sobre los eventos **crudos** con su propia atribución por semana.
    Las dos vistas coinciden porque comparten el emparejamiento (`claveOpt`), no la lista.
- **La fase no puede tapar una pata abierta.** `phase` es UNA etiqueta para un estado que
  puede tener tres patas a la vez, así que el orden decide qué se ve y qué se esconde. Con
  `if (openPut)` primero, NU salía *"CSP Activa"* el 2026-08-31 teniendo 200 acciones, 2
  covered calls $14 11-20 y solo de tercera una put $14 09-18. Ahora manda tener las
  acciones (`openStock || shares > 0` → `CC_ACTIVA` si hay call, si no `ACCIONES`) y la put
  de un ciclo nuevo no cambia la etiqueta. Lo que ninguna etiqueta sola puede resolver se
  resuelve en **POSICIÓN**, que dejó de ser un `? :` encadenado y **lista todas** las patas:
  *"200 acc + $14.00 Call · 11-20 · 2 ctr + $14.00 Put · 09-18"*. `w.phase` es solo de
  presentación — el `phase` de `server.js` es el de la Rueda **automatizada**, otro objeto.
- **La clave que empareja cierre con apertura lleva el tipo de opción**
  (`P|19|2026-09-04`), no `strike|expiry` a secas, y el índice guarda **todas** las
  aperturas de esa clave en orden — un cierre consume la última **anterior** que siga
  libre. Con la clave vieja una Put $12 06-18 y una Covered Call $12 06-18 colisionaban.
  Misma regla en el timeline y en Primas/Semana, así las dos vistas no pueden
  contradecirse.
- **Los íconos de dirección se derivan del signo del monto** (`evIconFor(e)`), no de la
  dirección de la operación — si no, un cierre que costó dinero salía con flecha hacia
  arriba al lado de un monto negativo. `ROLL` y acciones/dividendo mantienen ícono propio.
  `evLabelFor(e)` etiqueta un `DIVIDENDO` negativo suelto como *"Retención dividendo"*.
- **`checkWheelDividends`** (cada 6h, lado Tradier) guarda el **neto por fecha**, no evento
  suelto. Solo mira ciclos en `ASIGNADO`/`CC_ACTIVA`. ⚠️ **El shape de los eventos de
  dividendo no está verificado contra un caso real** — la cuenta es sandbox y
  `getAccountHistory` devuelve vacío. `parseDividendEvent` acepta varias formas posibles en
  vez de asumir una.
- **Compatibilidad con registros viejos**: los ciclos anteriores a los campos nuevos
  (`stockCostBasis`, `shares`, `assignedStrike`, `assignedAt`, `dividends[]`) caen al
  comportamiento anterior (strike nominal × acciones, sin fees, prima de la Call inicial en
  0) en vez de romper o inventar.

Historia completa (tres auditorías, con los números antes/después de cada card):
histórico § *Auditoría 2026-08-03*, § *Auditoría 2026-08-03 (bis)*, § *Esquemas alineados*,
§ *Dividendos: un pago = un evento*, § *El spread cerrado que se leía como pérdida — GAP
19/18 (2026-08-31)*.

---

# Tablas y reportes

### Primas/Semana (`semanalHtml`)
Solo P&L **realizados**:
- `ROLL` → siempre incluido (ya es neto)
- `BTC` → busca su `STO` por `tipo|strike|expiry` —y si no está, **encadenando los rolls**
  (`resolverCadena`, el mismo del timeline)— y muestra el **neto** en la semana del cierre.
  El roll **no se mueve de su semana**: la cadena solo sirve para recuperar la apertura, así
  que sumando por semanas el total coincide con el timeline sin contar el roll dos veces.
  Antes, la put JBLU $5.5 09-04 rolada a $6 09-18 y cerrada el 18-ago se daba por **viva** y
  su prima quedaba excluida en silencio esperando un expiry que ya no iba a llegar: la
  semana del 18-ago decía −$47.37 en vez de −$31.50 y JBLU sumaba **$67.24 en vez de $83.11**
- `STO` sin BTC y expirado → prima en la semana del **expiry**
- `STO` aún abierto → **excluido silenciosamente**
- `STC` → igual que `BTC` pero contra su `BTO` (índice `btoIndex`), para que un spread no
  aparezca como pérdida una semana y ganancia otra
- `BTO` sin `STC` y expirado → la prima pagada se perdió entera, se muestra en el **expiry**

### Desglose Mensual (Reportes)
**La columna P&L es SIEMPRE `strategyByMonth`** (realizado de los round-trips cerrados). El
delta de NLV tiene su propia columna y con filtro de fechas se muestra vacío (`—`) en vez de
mentir: es dato de cuenta, no se puede recortar por rango.

No mezclar nunca las dos: `nlvByMonth` se calcula contra el **NLV en vivo**, así que el mes
en curso se mueve minuto a minuto con las posiciones abiertas. Histórico § *Tabla Desglose
Mensual*.

### Curva de Capital
Desplegable: Acumulado / **Δ Net Liq** / **Realizado**. "Realizado" sale de
`metrics.stratByDay`/`strategyByWeek`/`strategyByMonth` — **la misma fuente que Reportes**,
así los dos lugares no pueden contradecirse.

**El capital de arranque se lee del ledger, no se escribe a mano** — y en TODOS los sitios:
`sumaAportes(items)` / `capitalAportado()` (cacheada, para quien no tenga el historial completo
a mano). Estuvo fijo en `10644` en **cuatro**: la curva, el PDF de `/report` y las dos entradas
del chat de IA, que le daban a Claude un "retorno total" con $32 de desfase.
⚠️ El `10644` que queda en `NLV_SEED['2026-02-13']` **no es el capital**: es un Net Liq
aproximado metido a mano, y decía "depósito inicial" sin serlo. Estuvo fijo en `10644`
hasta el 2026-09-05, cuando lo depositado eran **$10.676,03** (tres depósitos: $1,00 el 9-feb
y $10.666,04 + $8,99 el 12-feb): $32,03 de desfase en el punto de partida y en el pico contra
el que se mide el drawdown. Ahora `/api/curve` suma los `Money Movement` de sub-tipo
`Deposit`/`Withdrawal`: los anteriores al primer día operado forman el `initial`, y un
depósito o retiro posterior mueve la curva **su propio día** (o la curva se despegaría del
Net Liq). Se mantienen **fuera de `byDay`** a propósito: `byMonth`/`byWeek` son P&L, y un
depósito no es un resultado. Hay chequeo de humo.

Snapshots de NLV:
- Todo lo que fecha un día de mercado usa **`todayStrET()`**, no `todayStr()` (UTC).
  `todayStr()` queda solo para rangos de consulta a la API.
- El snapshot diario dispara con **`msUntilET(16, 35)`**, no un offset UTC fijo (en EST un
  `20:35 UTC` clavado disparaba a las 3:35pm ET, con el mercado abierto).
- El snapshot de **arranque** usa `{ overwrite: false }`: rellena huecos, nunca pisa el de
  las 4:35pm.
- Los de fin de semana se descartan **al leer** (`dropWeekendSnapshots`), para limpiar
  también lo ya guardado en el volumen de Railway, donde el archivo no se puede editar a
  mano. ⚠️ `NLV_SEED` se repone encima porque **`2026-02-28` es sábado a propósito** (cierre
  de mes cargado a mano). Hay test.

**Limitación en pie:** si un mes se queda sin snapshot en sus últimos días de mercado, ese
resultado se le acredita al mes siguiente — no se pierde ni se duplica, pero se corre de mes.
No hay forma de repartirlo sin el dato.

### Cierres parciales
`src/metrics.js` — el inventario FIFO lleva **cantidad** (`legQty`): un cierre consume solo
los contratos que cierra, prorratea el valor de apertura y deja el resto en el stack. Si el
feed no trae cantidad fiable (Receive Deliver antiguos, acciones) se consume la entrada
entera, como antes. La cantidad **se acumula al fusionar fills** del mismo símbolo+acción —
sin eso el prorrateo consumiría una fracción equivocada.

Banderas `partialClose` (el cierre dejó contratos vivos) y `positionOpen` (el
subyacente+vencimiento todavía tiene posición, exigiendo vencimiento futuro para que una
opción vieja sin transacción de expiración no quede colgada para siempre). Los `Roll` se
excluyen de `positionOpen`. En la pestaña **Hoy** salen como badge ámbar "Parcial".

`_legs` cuenta **símbolos distintos**, no pares — contar pares convertía un cierre simple en
"Iron Condor" (la regla `_legs === 4`).

Las columnas **Apertura/Cierre** usan el **signo real** (`f$` + `cc`), no valor absoluto con
signo forzado: en una pata larga la apertura es un débito y el cierre un crédito, así que la
fila se leía al revés. Estaba repetido en Hoy, Historial, Reportes, Calendario, el modal del
calendario y el journal.

Invariante de verificación: para un vencimiento donde todo se abrió y cerró, la suma de P&L
tiene que dar igual al flujo de caja crudo de esos contratos. **39 de 39 cuadran.**

Invariante del libro entero, la que caza lo que la anterior no ve: **caja = P&L realizado +
valor de las patas que siguen vivas**. Medido feb–ago 2026 el 2026-09-05: caja −$5.734,51 =
realizado −$1.514,69 + patas vivas −$4.219,81 (residuo $0,01). Antes de arreglar las
expiraciones y los rolls esa cuenta se iba por ~$6.000.

### Bitácora Tradier — coherencia entre hojas
Dashboard, Historial, Reportes, Calendario y Hoy pasan **todas** por
`fetchTxnsTradier()` → `/api/transactions-tradier` → `metrics.strategies`. Dos cosas al
comparar:

- **El checkbox de errores de implementación es lo que separa los números.** Las cinco hojas
  lo traen desmarcado por defecto (excluyen los trades marcados como bug) y por eso
  concuerdan entre sí. Los agregados del server (`metrics.totalPnL`, `strategyByMonth`)
  **no conocen ese filtro** y siempre van a dar otro número. El filtro se aplica **antes**
  de `consolidateStrategies` — consolidar primero mezclaría una pata marcada con una sana en
  la misma fila.
- **Comparar siempre sobre UNA sola lectura.** TTL de 60s y P&L en vivo: dos consultas
  separadas por minutos en día de mercado dan números distintos sin que haya ningún bug.

### `buildMetrics` (`src/metrics.js`)
- **Rolls — se encadenan, no se cobran**: "to Close" + "to Open" del mismo tipo (C o P) en la
  misma orden. El leg de cierre consume el inventario viejo y su valor de apertura **se
  arrastra a la pata nueva** (a prorrata de contratos si hay varias), junto con la fecha de
  apertura original. El roll **no emite fila propia**: la operación sigue siendo una sola y su
  P&L completo aflora el día del cierre real. Es la norma 5 del usuario (*"un ROLL no es un
  cierre"*) y el mismo encadenado que hace `src/wheel.js`.
  Única excepción: si no hay nada que arrastrar (la pata vieja se abrió fuera del rango
  pedido) se registra el neto del roll como evento suelto, o se perdería.
  Hasta el 2026-09-05 el roll emitía `pnl = order.netValue`, lo que **inventaba resultado en
  el calendario, tiraba el valor de apertura de la pata vieja y contaba dos veces el crédito
  de la nueva**. 54 rolls, $1.162,55 de P&L que no existía. Histórico § *El calendario mudo y
  el día de +$6.258*.
- **Los `Receive Deliver` a $0 sí cierran patas** — la regla completa, que costó tres bugs:
  | Sub-tipo | ¿Entra? | Por qué |
  |---|---|---|
  | `Expiration` | **Sí** | Es la única transacción que registra que la pata venció |
  | `Assignment`/`Exercise` **con** `Cash Settled` del mismo símbolo+fecha | **No** | Es su acompañante: cerraría la pata dos veces |
  | `Assignment`/`Exercise` **sin** `Cash Settled` | **Sí** | Asignación que entrega **acciones**: es el único evento que cierra la opción |

  El último caso dejaba dos cortas vivas para siempre con su prima sin realizar (GAP $27 06/18
  asignada el 29-may en 100 acciones, +$279,87; NU $13 06/05 el 3-jun en 200, +$144,71 con su
  cadena de rolls).
- **`openByDay` es CAJA, no resultado**: el neto de **toda** orden que abra algo ese día —
  aperturas de crédito, de débito y rolls, cada una con su signo. Un día puede salir en rojo.
  Hasta el 2026-09-05 era `if (o.isOpening && o.netValue > 0)`, que borraba las de débito:
  22 días de 127 inflados, $14.088,50 de exceso, y el 29-may mostraba **+$187 en un día donde
  salieron $2.518** (la asignación de GAP, 100 acciones a $2.705).
- **`movimientos`**: una fila por orden (`Apertura` / `Roll` / `Cierre`) con su neto de caja y
  un resumen de strikes/vencimiento. Es lo que alimenta el detalle del día en el Calendario:
  `strategies` solo conoce round-trips **cerrados**, así que un día con cinco órdenes mostraba
  dos filas — las aperturas de posiciones vivas y los rolls no existían para la pantalla.
  Las filas de `Apertura` y `Roll` van **sin P&L y no suman a la casilla**.

**El resumen del mes** (arriba a la derecha del Calendario, y en la PWA del iPhone) trae
**solo lo realizado**: **Ejecutado** (lo que cerró ese mes) más los días + y –. Nada más.

> ### ⚠️ Lo que sigue ABIERTO no va en el Calendario — decisión del usuario 2026-09-07
>
> Hasta esa fecha la cabecera traía también **Abierto** y **Total**, con `abiertoByDay`
> repartido por el **mes de apertura** de cada campaña. Eso cargaba meses ya cerrados con
> capital que sigue puesto: **mayo cerró GANANDO $564,67 y la cabecera decía −$2.579,57**,
> porque le colgaba la asignación de GAP (29-may, −$2.705) y las acciones de JBLU, que
> siguen en la cuenta. Julio, sin nada vivo, daba $0 — correcto, pero ilegible al lado.
>
> *"no entiendo por qué aparecen valores abiertos de mayo, junio, julio... son meses más
> que cerrados, con ganancias o pérdidas"*.
>
> Se revisaron **cinco bitácoras de pago** y ninguna reparte lo abierto hacia meses
> pasados: Tradervue, TradeZella, TraderSync, TradesViz y Wingman Tracker muestran en el
> calendario **solo realizado** y mandan lo abierto a su propia pantalla, **a precio de
> mercado**. TradeZella lo dice literal: *"el P&L no realizado no se muestra y no se
> incluye en ninguna estadística"*.
>
> **Dónde vive ahora cada pregunta:**
>
> | Pregunta | Dónde |
> |---|---|
> | ¿Cómo me fue en mayo? | Calendario / Desglose Mensual — **Ejecutado**, y no se mueve porque una posición siga abierta |
> | ¿Qué tengo puesto ahora? | **Posiciones** — apertura, precio actual y P&L no realizado, a mercado |
> | ¿Cuadra con el bróker? | **Reportes → Conciliación de caja** |
>
> No re-proponer meterlo de vuelta en el calendario.

**`abiertoByDay` sigue vivo en `src/metrics.js`** — lo que cambió es dónde se enseña, no el
cálculo. Lo consume la **Conciliación de caja** de Reportes, que rinde la invariante del
libro entero: `Σ(realizado) + Σ(abierto) = la caja real`. Va sobre `data.metrics` (**libro
completo**) y **no** sobre el `m` recortado por el filtro de fechas/familia: con un filtro
activo la suma no cierra y el número mentiría. Medido el 2026-09-07: −$897,91 realizado
+ −$4.843,80 abierto = −$5.741,71 de caja.

⚠️ **`abiertoByDay` NO es la suma de la caja diaria.** `openByDay` solo descuenta los cierres
del MISMO día, así que sumado por mes cuenta entera la prima de una posición abierta y cerrada
dentro del mes: febrero daría **+$3.158 de "abierto" sin tener ni una pata viva**. Se toma el
**valor de las patas que quedan en el inventario**, fechado en la apertura original de la
campaña — y no una fracción del neto de la orden, porque en una cadena de rolls la pata viva
carga el arrastre de toda la campaña. Con el valor real, **la suma de todos los meses da
exactamente el costo de lo abierto**. Hay test (`pruebas.js`, bloque (f)).

El detalle del día va en **dos bloques con su propio subtotal**, porque son dos preguntas
distintas: **CERRADO** (lo que dejó resultado — su subtotal es exactamente la casilla del
calendario) y **CAJA** (rolls y aperturas — lo que entró o salió de la cuenta, que se realiza
el día que esas posiciones cierren). Los dos números van también en la cabecera del panel.
Orden de columnas: **el P&L va antes que la Prima** — lo primero que se mira es lo que se
obtuvo.

⚠️ **Un intradía no deja caja en juego.** El campo `vivo` de cada movimiento descuenta lo que
se cerró el MISMO día, y tanto `openByDay` como el bloque CAJA usan `vivo`, no `net`. Sin eso
un trade que abre y cierra el mismo día salía en los **dos** bloques: su P&L en CERRADO y otra
vez su prima en CAJA. Lo cazó el usuario el 2026-09-05 mirando el bear call de SPX del 4-sep.

**La proporción se mide en CONTRATOS, nunca en dinero.** El valor de apertura de una pata
nacida de un roll viene **arrastrado** de días anteriores, así que restarlo del neto de la
orden mezcla dos cosas distintas: el roll de COIN del 31-jul daba `vivo` **192,12** sobre un
neto de **19,75**. Por eso la pata del inventario guarda `orderDate` (el día en que nació esa
pata) aparte de `date` (la apertura original de la campaña, que es lo que usa la duración):
sin `orderDate`, un roll cuya pata nueva muere el mismo día no se detectaba.
- **P&L neto, no bruto**: usa `net-value` (ya incluye fees regulatorios). TastyTrade muestra
  bruto. Diferencia típica $1-2.50 por leg.
- **La franja horaria (`getAmPm`) va en hora de NUEVA YORK, nunca en UTC.** Cuatro cubos:
  `Pre-market` / `AM (9-12h)` / `PM (12-16h)` / `After-hours` — los que `timeOrder` del
  frontend ya esperaba. Estuvo comparando `getUTCHours() < 13` contra un umbral pensado en
  hora del mercado: como abre 9:30 ET = **13:30 UTC en verano y 14:30 en invierno**, la
  condición **no se cumplía nunca** y Reportes enseñaba el 100% de los cierres como PM. Eran
  164 de 266 (62%) de la mañana. `src/metrics_tradier.js` ya lo hacía bien con `Intl` — el
  arreglo existía a un archivo de distancia y nunca se retropropagó. Hay test para verano e
  invierno.
- **La franja horaria (`getAmPm`) va en hora de NUEVA YORK, nunca en UTC.** Cuatro cubos:
  `Pre-market` / `AM (9-12h)` / `PM (12-16h)` / `After-hours` — los que `timeOrder` del
  frontend ya esperaba. Estuvo comparando `getUTCHours() < 13` contra un umbral pensado en
  hora del mercado: como abre 9:30 ET = **13:30 UTC en verano y 14:30 en invierno**, la
  condición **no se cumplía nunca** y Reportes enseñaba el 100% de los cierres como PM. Eran
  164 de 266 (62%) de la mañana. `src/metrics_tradier.js` ya lo hacía bien con `Intl` — el
  arreglo existía a un archivo de distancia y nunca se retropropagó. Hay test para verano e
  invierno.
- **FIFO**: empareja con la apertura más cercana en fecha. Multi-leg se consolida por
  `closeOrderId + underlying + closeDate`.

---

# SPX — los tres pipelines automáticos

Tres estrategias independientes y en paralelo, todas ejecutando en **Tradier sandbox**.
Root correcto para las semanales/0DTE de SPX en Tradier: **`SPXW`** (no `SPX`, que es solo
mensual) — confirmado contra su sandbox real.

`getETHour()` (`src/spx.js`) usa `America/New_York` real vía `toLocaleString`, no un offset
fijo — se ajusta solo con EDT/EST.

**Las tres tienen guard de `isMarketHours()`** (valida fin de semana **y** feriados NYSE).
Sin él corrían sábados y domingos: un solo fin de semana metía ~1.600 evaluaciones al
`spx_strategy_log.json`, que está topado en 5.000, y desalojaba el diagnóstico de los días
reales. Desde el 2026-09-06 `isMarketHours` es un alias de `src/calendario_nyse` —el mismo
calendario que usa todo lo demás, ver gotcha 12— y ya no la tabla privada de `server.js`.

El resto del sistema que fecha un día de mercado también pasa por ahí: `esDiaDeMercadoET()`
para los snapshots de NLV, `nextTradingDateET()` (`src/spx.js`) para la expiración del 1DTE
—que un viernes apunta al lunes, y si el lunes es feriado al martes— y
`checkHighImpactUSEventsTomorrow` para el calendario económico.

| | ventana ET | cadencia |
|---|---|---|
| Direccional (TENDENCIA) | 9:45–14:00 | 30s |
| Reversión de apertura (REVERSION, opera) | 9:32–10:20 | 30s |
| Reversión de media mañana (REVERSION, sombra) | 9:45–13:00 | 60s |
| Iron Condor 0DTE (NEUTRAL) | 10:00–13:00 | 5 min |
| Iron Condor 1DTE | 15:45–15:52 | 5 min |
| IB Mediodía (MEDIODIA) | 12:30–12:45 | 60s |

Verificado que las cuatro caen **enteras** dentro de 9:30–16:00. Si alguna se corre fuera de
ese rango, revisar el guard primero.

Cada estrategia se distingue con **`strategyFamily`** (`'TENDENCIA'` / `'NEUTRAL'` /
`'REVERSION'`) en `spx_signals.json` y `tradier_executions.json`. Reversión y Direccional
comparten los mismos literales de `strategy` (`'BULL_PUT_SPREAD'`/`'BEAR_CALL_SPREAD'`) a
propósito, para heredar gratis `findStrikesByDelta`, `placeSpreadOrder`, la lista blanca de
auto-ejecución y `checkTradierExecutions`.

## 1 · Direccional — CIARG_V1 + Camino B

**Flujo**: `checkDirectionalAutonomous()` calcula Camino B por su cuenta cada 30s con velas
de Tradier — ya no depende del webhook de TradingView (que sigue existiendo y dispara el
mismo chequeo compartido). Después: revalidación independiente (confluencia Weinstein, score
del playbook, ventana horaria), strikes reales de la cadena, y auto-ejecución de las **4
verticales** direccionales (Bull Put, Bear Call, Bull Call, Bear Put).

El indicador de TradingView solo dispara la alerta de entrada (BULLISH/BEARISH); **no manda
contexto 15m ni stop técnico** — el servidor calcula esas dos cosas por su cuenta y **no
confía en lo que diga Pine**. El **Camino A** (retroceso clásico del mentor) está desactivado
como disparador desde el backtest de 58 días: 48.8% WR y P&L negativo en 41 señales, contra
67.8% WR / +$975 del Camino B. Se sigue calculando y mostrando en la tabla de info.

**Gate de posición real, no throttle de tiempo.** El throttle de 10 min se eliminó del todo:
`calcCaminoB` solo calcula alineación y no lleva estado. Antes de evaluar nada,
`checkDirectionalAutonomous` corre `tradier.hasOpenPosition('SPXW')` +
`hasLocalOpenSPXWPosition()` (gana el más conservador; esta última trata `submitted` como
abierto, así que cubre la ventana entre "orden enviada" y "fill confirmado"). Si hay
posición, no se evalúa ese ciclo. Una orden que no llena se libera sola vía
`cleanupStalePendingOrdersImpl`. El chequeo que sigue existiendo **dentro** de
`processDirectionalEntry`, justo antes de mandar la orden, es la última red contra una
condición de carrera.

*Regla del usuario:* **"la única activación para el siguiente trade sería cuando el trade
abierto se cierre"**. Histórico § *Camino B autónomo*.

**La dirección la fija el marco de 15m, y solo él** (`calcPullbackEntry`, `src/camino_b.js`):
```js
const dir = fase15.bull ? 1 : -1;
```
El 2m no aporta dirección, solo el *timing* (cruce o roce de la EMA10), siempre a favor de lo
que diga el 15m. Ver § Decisiones abiertas — este filtro tiene un atraso medido de horas y
está **diagnosticado sin cambiar**.

**Score del playbook — "Peso de la Evidencia"**, `calcPlaybookScore`
(`src/spx_indicators.js`). `minScore` **80** (regla de Alejandro: los 3 Mundos alineados
tienen que dar más de 80/100). Pesos documentados — **la autoridad es `spx_config.json` en el
volumen**, ver gotcha 1:

| check | peso | nota |
|---|---|---|
| `fase_weinstein` | **55** | Fase 2m y 15m coinciden con la dirección (2 alcista / 4 bajista). El gate de confluencia ya lo exige, así que en la práctica siempre vale 55 dentro del score de una señal que llega a evaluarse — intencional |
| `patrones_estructurales` | 15 | Higher-Low / Lower-High (`calcSwingStructure`), sobre los últimos 3 fractales de Williams 15m |
| `regimen_institucional` | 15 | Signo del GEX. DEX no está implementado — ver § Decisiones abiertas |
| `ema_10_20_alineadas` | 15 | Fusión de los viejos `emas_alineadas_15m` + `precio_cerca_ema` |
| `macd_cruce_pendiente` | **0** | Desde 2026-11-29: *"el MACD es solo un apoyo visual, no es relevante en la decisión"* (esquema 15m/2m de Alejandro). Se sigue calculando y mostrando. Mide la **línea** contra **3 velas atrás** (`macd.linePrev3`) |
| `volumen_rompimiento` | **0** | Nunca pasó ni una vez en 44 señales. Se sigue calculando y mostrando |
| `confirmacion_algoritmica` | **0** | Camino A solo, como gatillo, es perdedor neto. Se sigue calculando |

Los checks `precio_ema200`/`emas_alineadas_diario` se retiraron: la fase Weinstein real es
una medida mucho más directa. `loadSPXConfig()` migra `spx_config.json` de forma
**no-destructiva** (detecta la clave que falta y reemplaza solo `weights`, preservando
`trading`) — pero conviene verificar con `GET /api/spx/config` después de cada deploy.

⚠️ **Los scores de TENDENCIA se apilan arriba**: sobre 361 eventos, mediana **90** y 146
valen exactamente **100**. No hay masa entre 90 y 100, así que **subir el listón de score
casi no muerde** — para cambiar comportamiento hay que mover la salida, no la entrada.

**Crédito vs débito** (`selectStrategy`, `src/spx.js`): **Gamma NEGATIVO fuerza débito**
(`gammaForcesDebit`), sin importar IV Rank/VIX — vender prima en un régimen "motor" de
movimiento explosivo, donde el precio puede volar el SL antes de que el tiempo compense, es
la combinación que el playbook marca como más peligrosa. Gamma positivo decide por
`ivRank > 30 || vix > 20`. No afecta al Iron Condor, que ya exige GEX positivo por su gate.

**Ventanas de `selectStrategy`**: 9:45am–3pm ET para 0DTE, 3:45–3:50pm para 1DTE. ⚠️ Hay un
**hueco sin ventana operable entre 3pm y 3:45pm**.

**Parámetros de trading** (`spxConfig.trading`): `targetDelta: 0.30`, `tpPct: 30`,
`slMult: 1.5`, débito `tpPct/slPct` 30/50 (el TP del débito se unificó con el del crédito a
pedido del usuario — no afecta retroactivamente a posiciones abiertas, `debitTpPct` se
congela en el registro al crearlo). ⚠️ El default de `targetDelta` en `server.js` sigue en
`0.40` — **no coincide a propósito** con producción: si se borra `spx_config.json` del
volumen, el sistema cae al 0.40 sin avisar.

**Gates que se aplican después del score:** Crédito/Riesgo ≥20% (`MIN_CREDITO_RIESGO_PCT`,
**exento para débito** — es conceptualmente un chequeo de crédito y para débito daba un ratio
sin sentido), `minShortDistPts` 25, y el piso de **1.5× ATR15m** para el stop técnico.

⚠️ El fix usa **`signal.maxRisk`**, que `buildSignalSummary` ya calcula bien en dólares y con
los contratos adentro, en vez de re-derivar el riesgo en el call site — que es exactamente
cómo las dos fórmulas se separaron. Ver gotcha 3.

### Stop técnico — POC + Fractal 15m, con piso de 1.5× ATR
`signal.fractalLevel` (el fractal del lado que invalida) y `signal.pocLevel` (perfil de
volumen de la sesión de HOY en velas de 15m, cubetas de $1 sobre `(H+L+C)/3`, `calcPOC`) se
**congelan** en el registro al entrar — no se recalculan en vivo. Sin datos de volumen
`calcPOC` devuelve `null`, no un POC engañoso.

`checkDirectionalTPSLImpl` cierra con `TECHNICAL_STOP` si el precio rompe **cualquiera** de
los dos (no hace falta que rompan ambos), **antes** de evaluar el stop económico. Lectura
literal del material: *"si rompe el POC… debes salir, incluso si no tocaste el stop
económico"*.

**Cada nivel tiene que estar a ≥1.5× ATR15m de la entrada**; si está más cerca, ese nivel
se pone en `null` y no gatilla esa vez. Los dos se evalúan independientemente. Sin ATR
calculable (primeros minutos tras la apertura), el nivel se deja activo — **la falla segura
es hacia NO relajar la protección** cuando falta el dato.

Por qué: un clúster de 5 trades el 2026-07-23 cerró 4 en pérdida por `TECHNICAL_STOP` con el
Fractal a 0.65–1.14× ATR de la entrada, o sea dentro del ruido de una sola vela de 15m (el
ADX estaba en 51-53, o sea que la tendencia sí era fuerte — no era un mercado lateral no
detectado). Simulado con Black-Scholes, **las 5 habrían tocado el TP**. Diferencia:
−$1.960 vs +$732 en un solo clúster.

*No implementado a propósito:* ensanchar el nivel a `entrada ± 1.5×ATR` en vez de anularlo —
se prefirió no inventar un nivel que no viene de un fractal/POC real. Histórico § *Piso de
distancia mínima*.

Las ejecuciones abiertas antes de este mecanismo no tienen `fractalLevel`/`pocLevel` (quedan
en `null`): simplemente no tienen gatillo técnico, siguen protegidas por el stop económico.

### Impulsos de 15m — escalera de TP (`src/impulsos.js`, 2026-08-27)
`contarImpulsos({velas, direction})` sobre las velas de 15m **de la sesión en curso**
(`velas15mSesionOHLC()` en server.js — recortadas al día ET a propósito: el impulso se cuenta
desde el extremo del DÍA, arrastrar las de ayer haría que el origen cayera en otra sesión).
Zigzag **por retroceso**, no pivotes de N barras (un fractal de N barras se come los impulsos
cortos y confirma N barras tarde, justo cuando ya no sirve para decidir). Umbral
`max(4 pts, 1,2 × mediana del rango de las velas del día)` — 5 puntos son mucho en una sesión
comprimida y poco en una de 70 de rango.

| | |
|---|---|
| **Listón de score** | Impulso alcista **3+** exige `minScore` **90**. Con dos motivos para elevarlo (pérdida previa e impulso tardío) manda **el más alto**, no el último evaluado |
| **Escalera de TP** | Impulso 1 → **35%** · impulso 2 → el de config (**30%**) · impulso 3+ → **15%** |

⚠️ **La regla es ALCISTA y no se puede espejar.** En bajista los datos dicen lo contrario y
con más casos: impulso 3+ bajista da **80% de aciertos y +$540 (n=10)**, contra 17% y −$225
del bucket alcista equivalente (n=6). Aplicarla a las dos direcciones porque "suena
razonable" rompería la mitad bajista.

El impulso 2 no se toca porque es el bucket que mejor anda (73%, +$500). **El SL no se
toca** — el pedido fue cobrar antes, no arriesgar menos; mover las dos puntas a la vez
dejaría sin saber cuál hizo el efecto.

El TP efectivo se aplica en **un solo punto** (donde se calcula `tpPct`, antes de construir
`signal.trading`) para que la UI, el `tpTarget` mostrado, el `tpPctDebito` de la sombra del
muro y el umbral que de verdad ejecuta el monitor digan todos lo mismo. Aplicarlo solo al
grabar la ejecución haría que la señal anunciara 30% y el monitor cerrara en 15%.

La lectura se calcula **una vez**, antes del gate de score, y esa misma se cuelga de la señal
(`signal.impulso`), se loguea como stage `IMPULSO` y se congela en la ejecución.
Recalcularla después la haría sobre velas potencialmente distintas y el registro dejaría de
explicar la decisión que de verdad se tomó.

**Falla abierta a propósito:** con menos de 4 velas de sesión no devuelve número
(`aplica:false`, típico en los primeros 45 min) y **no se sube nada** — una entrada tan
temprana es impulso 1 ó 2 por definición, que es justo lo que no hay que encarecer.

Cubierto por `scripts/pruebas.js`, bloque *El conteo de impulsos*, incluida una prueba de que
en bajista **nunca** encarece la entrada y otra que fija el listón en 90 exacto, para que
moverlo obligue a actualizar la prueba. Backtest y robustez: histórico § *Impulsos de 15m*.

### Botón de pánico — apaga TODAS (2026-09-28)
`POST /api/spx/panic` recorre **`KILL_SWITCH`**, el mismo registro de los interruptores
individuales (`/api/spx/strategies`): sumar una estrategia ahí la mete sola en el pánico.
Antes tenía su lista a mano y PREMERCADO, MEDIODIA y la reversión de apertura quedaban fuera.

Al **pausar** guarda la foto de cada interruptor en `cfg.panico.estadoPrevio` (pausar dos veces
no la pisa); al **reactivar** devuelve esa foto, no enciende todo — la reversión de media
mañana está en sombra a propósito. Sin foto, enciende todo **menos** `REVERSION`.
Interruptores individuales: `tradier.html` → Dashboard → tarjeta *Encendido por Estrategia*.

### Veto de muro
`evaluarVetoMuroSombra` marca **solo en BEARISH**. En alcista se midió y no predijo nada
(brecha 3,6 pp; los 4 trades abiertos con el precio ya pasado el Call Wall ganaron los 4).
Las dos asimetrías —esta y la de impulsos— son opuestas y cada una está sostenida por su
propio backtest.

### Sizing
`sizeContractsByScore(score)`: **1 contrato en general, 2 si el score fue ≥90%**. Aplica al
Direccional (usa `playbookResult.score`). **Es temporal y reversible**, "mientras afinamos
todo" — para volver al sizing por % de capital, la fórmula anterior era
`Math.max(1, Math.floor(capital*pct/(width*100)))`. Reversión usa su propio método
(`sizeContractsByRisk`, ver abajo); IC y Long Put Condor quedan fijos en 1.

### Direccional v2 — freno del premercado + DIR-5 + salida TP75/SL75 (`src/filtros_v2.js`, 2026-11-09)
Paquete decidido por Guillermo con el backtest de 183 trades reales cruzados con el premercado. Interruptor
**`trading.direccionalV2.activo`** (apagado por defecto); se enciende con `POST /api/tendencia/v2 {activo}`,
los tres juntos ("como una versión nueva"). Con el interruptor apagado se calcula igual y queda en **sombra**
en cada trade (`filtrosV2`) y en el log (etapas `V2_FILTROS` / `V2_BLOQUEA`).
- **Freno del premercado**: no abrir en la dirección contraria al escenario favorito del día. Empate en el
  favorito = no frena. La condición "30% o menos" la descartó Guillermo: se anota (`bajo30`) pero no frena.
  Sin premercado cargado, deja pasar. El premercado llega al servidor con `scripts/enviar_premercado.ps1`
  (Tarea `Bitacora_EnviarPremercado`, lun–vie 09:05/09:35/10:30) → `POST /api/premercado` →
  `<DATA_DIR>/premercado/<fecha>.json`. `GET /api/premercado/hoy`.
- **DIR-5**: veta el bajista cuyo TP queda del otro lado del Put Wall, medido contra un **TP de referencia de
  30%** (`dir5TpReferenciaPct`), no contra el 75% nuevo: con 75% sería otro filtro, mucho más estricto.
- **Salida**: TP 75% / SL 75% de la prima (crédito: `tpPct 75`, `slMult 1.75`; débito: 75/75). Reemplaza a la
  escalera de TP por impulso. El cierre forzado de las 15:30 sigue.
- Huella: no cambia apagado (`f85c9f8e`); encendido nace una propia.
- Backtest (bruto, 1 contrato): salida actual sin filtros −$3.570; con los dos filtros +$50; simulado con
  TP75/SL75 y los dos filtros +$3.242, positivo en las dos mitades. Con TP grande DIR-5 solo resta (los bajistas
  que veta ganan con TP 75%), pero Guillermo eligió el paquete completo por ser el más parejo.

### Ejecutor — Tradier o demo de TastyTrade (`src/ejecutor_tasty.js`, 2026-11-09)
**Desde el 10-dic-2026 se llama «Bitácora Opciones»** (Guillermo: *"bitacora opciones, esta bien"*; título, menú, manifiesto —`short_name` «Opciones»— y saludo de la IA; la URL `/tradier.html`, la carpeta y los identificadores no cambian; las bitácoras quedan: Tasty real, Opciones, Futuros y Polymarket). La bitácora de `public/tradier.html` se llama **DEMO-TASTY** desde el 2026-11-09 (pedido de
Guillermo: diferenciarla de la Bitácora Tasty, que es la cuenta con dinero real). Solo cambió el
nombre visible y el manifiesto; la URL `/tradier.html` y los identificadores del código siguen
igual. En iOS hay que borrar el icono viejo y volver a crearlo para ver el nombre nuevo.

Interruptor **`trading.ejecutorTendencia`**: `tradier` (default) | `tasty_demo` | `tasty_real` (no
implementado: con ese valor el direccional **no abre** y lo deja en el log). Se mueve con
`POST /api/tendencia/ejecutor {modo}` y se lee con `GET /api/tendencia/ejecutor`. Solo afecta a
TENDENCIA: el clic, la Reversión, el IC y el Mediodía siguen en Tradier.

En **`tasty_demo`** el direccional no toca Tradier:
- **Apertura**: marca cruzando el spread en la cadena de TastyTrade (`marcarPaper`, la misma del
  libro propio) + `POST /orders/dry-run` contra la cuenta real (`CLIC_REAL_CUENTA` o
  `TT_ACCOUNT_NUMBER`), que devuelve las comisiones reales. **Nunca se manda una orden.** Si la
  marca no es confiable o el dry-run falla, **no se abre** (decisión de Guillermo) y queda la etapa
  `DEMO_TASTY_NO_ABRIO` + ntfy (máx. uno cada 15 min). El registro nace `filled` con
  `broker: 'tasty_demo'`, `feesApertura` y `dryRunApertura`.
- **Posición abierta**: manda el registro local; no se le pregunta a Tradier.
- **Cierre**: el monitor de siempre decide TP/SL/técnico/hora; al disparar, marca de salida + dry-run
  de cierre y queda `closed` **en el acto** (`asentarCierreDemo`, `pnlSource: 'tasty_demo'`). Un
  dry-run de cierre fallido **nunca** bloquea: se usa la comisión de la apertura y queda
  `feesCierreEstimadas: true`.
- **Conciliación de Tradier, limpieza de zombis, confirmación de fill**: excluyen `esDemoTasty(ex)`.
  ⚠️ La conciliación da por cerrado todo `filled` cuyas patas no ve en el broker: sin la exclusión
  un trade demo se cerraría como MANUAL apenas abierto.
- **Cuenta demo**: $10.000 (`TENDENCIA_DEMO_CAPITAL`) + P&L oficial − comisiones reales;
  `GET /api/tendencia-demo/cuenta`, tarjeta en el Dashboard. Posiciones arma las patas demo
  aparte de las reales del sandbox.

**Histórico**: nada se reescribe. Sin campo `broker` = Tradier. Historial tiene el filtro
*Ejecutado en* y la etiqueta *TT demo*. La huella de versión no cambia con `tradier` (sigue
`f85c9f8e`); con `tasty_demo` nace una propia. Comisiones medidas en el dry-run del 9-nov:
**$3.44 por lado** ($6.88 ida y vuelta, contra los $4.20 que se asumían con la tarifa de Tradier).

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

---

## 2 · Iron Condor (0DTE + 1DTE)

**No depende de una alerta de Pine** — CIARG_V1 nunca manda `direction: NEUTRAL`, y el gate
obligatorio de confluencia Weinstein (fase 2/4) es incompatible con la tesis del IC (rango,
sin tendencia). `checkIronCondor()` corre cada 5 min evaluando `buildSPXContext()` contra
`evaluateIronCondorGate(ctx, dte)` — gate propio, playbook Alejandro.

**0DTE**: GEX positivo + buffer de Gamma Flip + setup por PIN + corte `noAbrirDespuesET`
(14:30) + rango de apertura 9:30-10:00 respetado (y solo desde las 10am).

**`useDebit = ctx.ivRank < ivRankThreshold`** (25) → **Long Put Condor de débito** en vez de
crédito: con IV Rank bajo vender prima es operar sin ventaja (primas comprimidas obligan a
pegar las alas al precio), y el débito tiene Vega positiva, se beneficia si la volatilidad se
expande. Se usan **puts** y no calls porque el skew hace que paguen mejor prima, o sea que
para un débito se paga menos neto.

Construcción (`findStrikesByDelta('DEBIT_PUT_CONDOR', ...)`): 4 patas, todas puts, de mayor a
menor strike — `outerHigh` (comprada, cerca del precio) > `innerHigh` (vendida, por delta) >
`innerLow` (vendida, `innerHigh − bodyWidth`) > `outerLow` (comprada, `innerLow −
spreadWidth`). *Nota:* 0DTE muy cerca del cierre tiene la curva de delta casi vertical y
puede no encontrar strike en el rango objetivo — es esperado, no es bug.

**Gate de crédito/ancho** `minCreditoAnchoPct`: es crédito/**ANCHO** directo, distinto del
gate de crédito/**riesgo** de las direccionales. La "regla del tercio" del playbook pide
~33%, el usuario eligió 25%. **Se mide contra el fill real, no el estimado**: la orden va
como `type: credit` con `price` = el crédito mínimo exacto (`minCreditPrice`) — si el mercado
no lo da, la orden **no llena**, en vez de ejecutar a mercado y tener que cerrarla por no
cumplir el gate, pagando comisión de apertura y cierre por una posición que nunca debió
entrar. Ídem `maxDebitPrice` para el débito. Las que no llenan las limpia
`cleanupStalePendingOrdersImpl`.

**Kill-switch propio** (`ironCondor.tradierAutoExecute`), separado del de las direccionales.
Ambas variantes comparten `strategyFamily: 'NEUTRAL'` y el mismo dedup — no pueden dispararse
las dos el mismo día para el mismo `dte`.

### Quién convive con quién (posiciones abiertas)

| Si está abierto… | Direccional (Camino B) | Reversión | IC 0DTE | IC 1DTE |
|---|---|---|---|---|
| **IC 0DTE** | bloqueado | entra ⚠️ | — | entra |
| **IC 1DTE** | entra | entra | entra | — |
| **Direccional** | — | entra | bloqueado | entra |
| **Reversión** | entra | — | entra ⚠️ | entra |

- **El IC 1DTE no se cruza con nadie, en ningún sentido** (2026-08-10 al entrar; 2026-09-10
  mientras sigue vivo hasta las 10:30 del día siguiente, que era un **bug**: frenaba al
  direccional y al IC 0DTE en la primera hora). `hasLocalOpenSPXWPosition()` excluye
  `expType === '1DTE'` y REVERSION; `todoLoAbiertoConvive()` (antes
  `todoLoAbiertoEsReversion`) acepta como explicadas en el broker las patas de las dos. Una
  posición que no sea de ninguna —abierta a mano, por ejemplo— **sigue bloqueando**.
- **MEDIODIA no se cruza con nadie, en ningún sentido** (decisión del usuario, 2026-09-28):
  `hasLocalOpenSPXWPosition()` la excluye y `todoLoAbiertoConvive()` acepta sus patas;
  ella misma no mira ninguna posición abierta. Ver § MEDIODIA.
- ⚠️ **Reversión ↔ IC 0DTE conviven hoy, y está decidido cambiarlo**: `SUGERENCIAS.md` punto
  7 (exclusión total neutral/direccional, decisión del usuario del 2026-09-10). Pendiente de
  aplicar un viernes o sábado.

### ⚠️ MODO CAPTURA del 1DTE — la única condición que bloquea es el GEX
> *"entremos sin condiciones… pongamos solo como restricción de entrada estar en gamma
> positivo, solo eso"* · *"nada debe bloquear el IC 1DTE"*

`spxConfig.trading.ironCondor.soloGammaPositivo1DTE: true`.

| | |
|---|---|
| **Bloquea** | GEX POSITIVO, y estar en la ventana **15:45–15:52 ET** |
| Se evalúa pero **no** bloquea | distancia al Gamma Flip, VIX>24, calendario económico |
| **No aplica** al 1DTE | el PIN y el corte `noAbrirDespuesET` (son del 0DTE; el 1DTE retorna antes de llegar a ellos) |
| **No lo bloquea** | la exclusividad de posición: `checkIronCondor` se saltea ese bloque entero cuando `dte === '1DTE'` |

Sigue filtrando después del gate, en `server.js` y **sin distinguir dte**:
`minShortDistPts` (25) y `minCreditoAnchoPct`.

La ventana es de **7 minutos** a propósito: el ciclo corre cada 5 min con fase libre, así que
7 garantizan que caiga un tick adentro. ⚠️ **Consecuencia: hay 1 o 2 intentos por día, no
más.** Si el sandbox responde HTTP 500 en ese rato (pasó el 2026-08-12: 22 órdenes rechazadas
seguidas por *"An error occurred while communicating with the backend"*), **se pierde la
entrada del día** y no hay reintento.

**Salida**: `sinStop1DTE: true` — **no tiene stop**. Sale por TP 30% o por `cierre1DTE_ET`
(10:30 del día siguiente). Riesgo acotado solo por el ancho: 1 contrato × 5 = **$500**.

Validado en vivo el 2026-08-12 contra la cadena real: resuelve correctamente el vencimiento
de **mañana**, y con delta 0.10 las cortas quedan a ~59 pts del spot, muy por encima del piso
de 25 que sí mata al 0DTE en días comprimidos.

**Calendario económico** (`checkHighImpactUSEventsTomorrow`): consulta el **próximo día de
mercado** (salta fin de semana — un IC 1DTE abierto un viernes expira el lunes). Endpoint no
oficial de Investing.com
(`endpoints.investing.com/pd-instruments/v1/calendars/economic/events/occurrences`,
`country_ids=5` = EE.UU.), sin auth; hay que unir `events` con `occurrences` por `event_id` y
filtrar `importance === 'high'` ("3 estrellas", a pedido explícito del usuario — no se filtran
otros países ni impacto medio/bajo). **Puede cambiar sin aviso.**

⚠️ **Desde el modo captura ya NO bloquea**, solo se registra en
`condiciones.calendarioVerificado`/`.eventosManana`. Verificado 2026-08-12: hoy devuelve
**HTTP 403** con las cabeceras exactas del server, así que `calendarioVerificado` viene en
`false` siempre — irrelevante bajo el modo captura. La distinción sigue viva en el código:
`null` = no se pudo verificar, `[]` = verificado y sin eventos.

**Sizing**: IC y Long Put Condor quedan **fijos en 1 contrato** — no tienen un score 0-100
real (son una serie de gates booleanos), así que la regla de "2 si ≥90%" no tiene un número
al que aplicarse. Haría falta construir antes un score agregado a partir de sus checks.

**Fuera de alcance a propósito**: el stop técnico del IC (Fractal/POC) — el usuario lo
**declinó explícitamente, no re-proponerlo** — y la defensa "lotería" (cerrar solo la pata
amenazada y dejar la otra como cobertura).

## 3 · Reversión

> ### ⚠️ Desde el 2026-09-28 la familia REVERSION opera SOLO la apertura con gap
>
> **Reset decidido por el usuario** tras 48 trades de la versión de media mañana
> (`024e6795`): 36% de aciertos, −$1.940, y 31 de 48 cerrados por el time stop de 10 min
> (−$2.355). La geometría no podía ganar: objetivo de ~5,8 pts contra stop de 20.
> Encendido un **lunes**, como excepción explícita a la norma 2 (el usuario la autorizó).
>
> - **Media mañana (§ 3b)** → **SOMBRA**: `smaReversion.tradierAutoExecute: false`. Sigue
>   evaluando y registrando señales (`SIGNAL_BUILT`) sin mandar órdenes, para comparar.
> - **Apertura (§ 3a)** → opera, con kill-switch propio `smaReversion.apertura.tradierAutoExecute`.
>
> Los trades de la apertura llevan `modo: 'APERTURA'` y una huella nueva (`apertura` entra en
> la huella de REVERSION): **no se promedian con los de media mañana**.

### 3a · Reversión de apertura con gap (`src/reversion_apertura.js`, `checkReversionApertura`)

Estudio y scripts en `mentoria alejandro/estrategias automatizadas/04_reversion a la media/
gap_apertura_ema10_2m/` (LEEME.txt). La tesis del usuario: con gap y la apertura lejos de
las EMAs de 15m, el precio se estira y vuelve a buscar la **EMA 10 de 2m**.

| | Regla |
|---|---|
| **Día apto** | \|gap\| ≥ 0,2% contra el cierre previo **y** apertura a ≥ 12 pts de la EMA10 **y** de la EMA20 de 15m, del lado del gap. Se decide una vez con la primera vela de 15m de hoy |
| **Lado** | Solo contra el gap (`soloContraGap`): gap abajo → largo (bull put), gap arriba → corto (bear call) |
| **Gatillo** | Sobre la última vela de 2m **cerrada**, con inicio entre 9:30 y 10:14 ET: el extremo de las últimas 5 velas de hoy a ≥ 15 pts de la EMA10 de 2m, y la vela cierra por encima del máximo (largo) / debajo del mínimo (corto) de la anterior |
| **Objetivo** | Tocar la EMA10 de 2m, **recalculada en vivo** por el monitor (`objetivoMovilEma10_2m`); si la serie no está fresca, la EMA congelada al entrar (`smaTarget`). `earlyExitPct` 1,0 en la ejecución |
| **Stop** | Extremo de esas 5 velas ± 2 pts (`entryCandleLow`/`High`, nombres históricos) |
| **Time stop** | 30 min (`timeStopVelas` 15 en la ejecución) |
| **Instrumento** | El mismo: credit spread 0DTE, `smaReversion.targetDelta` 0,50 / `spreadWidth` 10, 1 contrato |
| **Cupo** | 1 trade por día (las `canceled` no cuentan: una orden que el sandbox no llenó no gasta el día) |
| **Confirmación en vivo** | Antes de mandar la orden, `validarPrecioVivo`: si el spot ya tocó la EMA10 de 2m o ya pasó el stop, **no se entra** (`APERTURA_PRECIO_VIVO`). La vela cerrada decide el gatillo; el spot decide si todavía queda trade |
| **Una vuelta a la vez** | `checkReversionApertura` tiene candado (`aperturaEnCurso`): sin él, tras un apagón la vuelta siguiente veía el cupo libre y apilaba entradas (3 en 1 min el 2-oct). Histórico § *La señal vieja y las 3 entradas apiladas* |

- **Velas**: Sigma primero (`sigma_velas_2m.json` / `_15m.json`, con sello de tiempo), Yahoo
  de respaldo. **Nunca Tradier.** La EMA es la de pandas `adjust=False` (semilla en el
  primer valor), la misma del backtest.
- **El monitor es el de siempre** (`checkAlejamientoSMATPSL`): lee de la ejecución
  `earlyExitPct`, `timeStopVelas` y `objetivoMovilEma10_2m` si vienen; si no, la config.
- **Log**: `APERTURA_DIA_APTO` / `APERTURA_DIA_NO_APTO` una vez al día, `APERTURA_SIN_GATILLO`
  una vez por vela, `SIGNAL_BUILT` con el snapshot completo del día y la entrada.
- **Lo que dijo el backtest, sin maquillar** (14-ago a 28-sep): 10 trades, 7 ganan, **+2,25
  pts de índice por trade**, antes del costo de cruzar el spread. Muestra insuficiente para
  afirmar ventaja; se opera en sandbox para juntarla. El módulo reproduce **exactamente** los
  trades del backtest (fecha, vela, lado, precio). Que el precio toque la EMA10 de 2m **no**
  es la ventaja (pasa 30 de 30 días, con gap o sin él); lo que cambia con gap es el tamaño
  del rebote. **El gamma no filtra**: en la muestra coincide 100% con la dirección del gap.
- **El umbral de 12 pts** (y no 15) deja entrar el 28-sep, el día que originó la regla (EMA20
  a 12,5). Es ajustar al ejemplo: suma 2 trades y casi no mueve el promedio.

### 3b · Reversión de media mañana — Alejamiento de SMA (playbook Luis Silva) — EN SOMBRA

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

### Parámetros vigentes de Reversión — la fuente declarada

Este bloque existe porque el manual no se podía leer sin adivinar: las secciones históricas
describen el esquema de **puntaje por bandas** que ya no rige, y `scripts/deriva.py` llegó a
pescar un «0.1-0.2» de una frase en prosa sobre la meseta óptima y reportarlo como si el
manual dijera que la banda máxima es 0.2.

**Si se cambia un valor en producción, se cambia también acá y en `ESPERADO_REVERSION` del
canario.** Tres fuentes que dicen lo mismo, o una deriva que alguien tiene que explicar.

```parametros-vigentes-reversion
tradierAutoExecute: false
apertura.activo: true
apertura.tradierAutoExecute: true
apertura.gapMinPct: 0.2
apertura.distEmas15mMinPts: 12
apertura.soloContraGap: true
apertura.alejamientoMinPts: 15
apertura.velasAlejamiento: 5
apertura.stopBufferPts: 2
apertura.timeStopMin: 30
apertura.ventanaDesdeMin: 570
apertura.ventanaHastaMin: 614
apertura.maxTradesDia: 1
extBandMinPct: 0.10
extBandMaxPct: 0.30
requiereGammaPositivo: false
alejamientoEsPuerta: true
puertasBinarias: true
minScore: 72
earlyExitPct: 0.6
stopMinPts: 20
maxDailyDrawdownPct: 3.5
weights.alejamiento_sma8: 55
weights.patron_confirmacion: 20
weights.rsi: 0
weights.fase_weinstein: 10
weights.regimen_gex: 0
weights.compas_medias_5m: 15
```

`earlyExitPct` **0.6 es decisión del usuario** (09-ago, `e376fea`; confirmada el 2026-09-10).
El 0.9 fue la decisión anterior (02-ago). El 0.6 del 13-ago NO fue parte de la corrupción de
ese día: era el valor pedido, que por fin se quedaba.

Los que derivaron, para que no se vuelvan a marcar como sospechosos:

| Parámetro | Cambio | Commit |
|---|---|---|
| `extBandMinPct` | 0.13 → 0.10 | `075945c` «la banda de alejamiento baja a 0.10% — estaba cerrada de hecho». Con 0.13 el setup moría por centésimas: 77 de 112 evaluaciones de un día quedaban entre −0.09% y −0.12% |
| `requiereGammaPositivo` | true → false | `6084471` «el gamma vuelve a ponderar en vez de vetar» |
| `minScore` | 75 → 72 | `171152f` «el gamma sale del score y su peso va al alejamiento» (2026-08-24, aplicado por POST). El manual siguió diciendo 75 hasta el 2026-09-10: 12 días de «revisar en el manual» en cada parte |
| `weights.regimen_gex` / `weights.alejamiento_sma8` | 10 → 0 / 45 → 55 | `171152f`, el mismo día. Ni el canario ni este bloque declaraban pesos: fue el cambio más grande y el único invisible para los tres vigilantes. Desde el 2026-09-10 `deriva.py` y el canario los comparan |

⚠️ **`riskPctPerTrade` y `maxStopsPerDay` siguen guardados en `spx_config.json` con valores
que parecen protecciones (1 y 2) y NO frenan nada** — ver `src/frenos.js`. No están en este
bloque a propósito: declarar como vigente algo que el robot no aplica es justo lo que hace
que se tomen decisiones creyendo que hay protecciones puestas.

---

# El precio del SPX y los muros de Gamma

### `precioSPXFresco()` — orden de fuentes

**Nunca leer el spot crudo de una fuente.** Las dos fuentes mintieron, cada una a su manera:
Yahoo sirvió 7411.02 congelado 2h44min (2026-07-24, y por eso se pasó a Tradier) y el sandbox
de Tradier tiene un atraso medido de **16 minutos** (error mediano 5,1 pts, p90 18,9, máximo
36,1 — con strikes de SPX cada 5 puntos). A las 09:31 ET el sistema decidía con 7709,96
mientras el índice estaba en 7737,15.

Lo que faltaba no era cambiar de fuente sino **mirar el sello de tiempo que las dos ya
mandaban y nadie leía**: `regularMarketTime` en Yahoo, `trade_date` en Tradier. Cualquiera de
los modos de falla se delata solo.

| | plan | atraso medido (07-ago) | error mediano |
|---|---|---|---|
| **Sigma Terminal** | **A** | 1 min | **0,33 pts** |
| Yahoo | B | segundos | referencia |
| Tradier sandbox | C | **16 min** | 5,10 pts |

Sigma primero por decisión del usuario, y con dos ventajas que no son obvias: **no cuesta
ninguna llamada de red** (el dato ya está en el servidor, lo empuja el daemon) y el precio
queda **coherente con los muros** — `callWall`/`putWall`/`gammaFlip` salen de Sigma, así que
tomar el spot de otra fuente hacía que "distancia al muro" mezclara dos mediciones distintas.

⚠️ **Su límite es la cadencia, no la exactitud**: el daemon empuja cada 2 min (mediana 123s,
máximo 317s), así que entre push y push envejece — la edad típica ronda los 60s.
`MAX_EDAD_SIGMA_SPOT_SEG = 180` cubre el ciclo normal y descarta los huecos, donde Yahoo pasa
a ser mejor. **Para el spot más fresco posible la palanca es bajar ese umbral o acortar el
ciclo del daemon**, no cambiar el orden.

- `precioSPXFresco({ rapido: true })` para los monitores: devuelve Yahoo si está fresco y
  **solo entonces** paga la segunda consulta a Tradier — 1 llamada en el caso normal,
  exactamente lo que costaba el fetch suelto de antes.
- **No queda ninguna lectura cruda del spot en el código**: las tres pasan por
  `leerSpotYahoo`.
- `getQuotes` **tiraba el `trade_date`** al remapear a forma fija, así que Tradier ni podía
  entrar en la comparación. Ahora el objeto lleva `tradeDate`.
- El respaldo `5530` se cambió por **`0`**: 5530 parecía un nivel de índice legítimo y se
  colaba entero hasta la selección de strikes; con 0 se dispara el rescate por
  `underlyingPrice` de la cadena y, si tampoco está, no hay strike posible y la señal muere
  sola.
- `spotFuente`/`spotEdadSeg` quedan en el contexto y en el snapshot del strategy log — medir
  este atraso exigió cruzar 267 snapshots contra Yahoo para inferirlo; ahora está registrado.

Qué decidía con el precio viejo: selección de strikes de las tres estrategias,
`openingRangeRespected` (gate del IC), el piso de 1,5×ATR, `entrySpx` congelado en cada
ejecución y el `calcGEX` interno. Los monitores de salida ya usaban Yahoo en vivo — o sea que
**se entraba mirando un precio de hace 16 minutos y se salía mirando el de ahora.**

### ⚠️ Sin precio fiable los monitores NO actúan
Si ninguna fuente está por debajo de `MAX_EDAD_SPOT_SEG` (180s) se saltea el gatillo por
nivel:

- **Direccional** — pierde el `TECHNICAL_STOP`, pero el **stop económico sigue** (sale de las
  cotizaciones de las patas, no del índice).
- **Reversión** — queda **sin ninguna salida automática**: TP, SL y time-stop son *todos* por
  nivel de precio. Una posición puede quedarse abierta hasta el vencimiento.

Es el lado reversible del error —cerrar sobre un precio viejo es lo que se acaba de
arreglar— pero **ciego y callado sería peor que ciego**: a los 4 ciclos consecutivos sin
precio fiable sale un ntfy urgente (`avisarSpotNoFiable`, contador por monitor para que uno
no enmascare al otro) y ahí corresponde cerrar a mano con el botón de pánico.

Nota: en el escenario de Yahoo congelado, Tradier tampoco pasaría el umbral (los ~16 min lo
dejan fuera) — así que ese día los monitores habrían quedado ciegos **y avisando**, en vez de
operar sobre un precio inventado.

### Fuente de GEX y muros
Los tres pipelines usan `effectiveGex`: **Sigma Terminal si tiene menos de 5 minutos**, si no
el cálculo interno (`calcGEX`, que tiene un **sesgo negativo medido** de ~−3.7B). El valor
efectivo se escribe de vuelta en `ctx.gex` para que el log registre el que realmente decidió,
sin tener que cruzar contra `/api/spx/sigma-levels` a mano después. `maxPain` se mantiene del
cálculo interno porque Sigma no lo empuja.

El `gammaFlip` diverge fuerte entre las dos fuentes: un día el interno daba **7600** contra
**7753** de Sigma — 153 puntos, con un buffer de gate de 20.

`POST /api/spx/sigma-levels` recibe `{netGex, regime, callWall, putWall, gammaFlip, mvs,
spxPrice}` del mismo loop de 2 min del daemon que ya empuja a TradingView. `GET` devuelve el
último valor y su antigüedad; `?history=true&date=YYYY-MM-DD` el historial (array, más
reciente primero, cap 10000 ≈ 2 semanas).

*Cosmético sin arreglar:* el snapshot de REVERSION en el log sigue registrando el
`gammaFlip` **interno** — la estrategia no lo usa en su lógica (solo régimen y muros, que sí
vienen de Sigma), el log engaña pero la decisión no.

### Rejilla absoluta y PIN por strike dominante — SOLO ANÁLISIS, no opera
Estudio completo en `mentoria alejandro/estrategias automatizadas/07_pinning/README.md`.

| | |
|---|---|
| `gexAbsPorStrike` / `dominanciaRejilla` (`src/spx.js`) | Gamma por strike con calls y puts en **valor absoluto**, sin netear. `gexPorStrike` resta y borra justo al candidato a pin |
| `GET /api/spx/rejilla-historica` | Toma cada 30 min (`rejilla_abs_historica.json`): dominante, dominancia, confluencia, prima de la mariposa. Cifras en **millones** |
| `GET /api/spx/pin-sombra` | Detector en **modo sombra** (`src/pin_dominante.js`, `vigilarPinSombra`). Cada ≤3 min sobre el 0DTE: si el setup entraría, y desde ahí el mark **y el natural** de la iron fly hasta la salida (10% del crédito / −$150 / 15:00). **v0.1** (2026-09-10): el ala **principal es 20** (decide el filtro de crédito) y se siguen **las tres alas, 10/15/20**, cada una como mariposa propia en `trade.alas` con su propia salida |

- **No manda órdenes.** La regla v0 sale de 3 días (n=1). Los umbrales viven en
  `REGLA` dentro del módulo, **no en `spx_config`**: no deciden dinero, y así el gotcha 1
  no aplica. Pasar a operar exige muestra, el Auditor y el visto bueno del usuario.
- El régimen de gamma **no filtra**; se registra. El día que la originó (10-sep) fue NEGATIVO.
- El estado del día vive en `pin_dominante_sombra.json`, **no en memoria**: un despliegue
  a media sesión no pierde la estabilidad del dominante ni una mariposa abierta.
- Las cadenas enriquecidas llevan `bid`/`ask` desde el 2026-09-10 solo para esto.

**Alas en ATR (2026-09-19).** Un ala de 20 puntos **no es la misma apuesta cada día**:
medida de 13-ago a 18-sep valía 0,50 ATR en agosto y 0,31 el 17-sep — se fue estrechando
sola mientras subía la volatilidad, sin que nadie tocara nada. Así que ahora, además de
las fijas, se siguen **0,25× y 0,5× el ATR(14)** (`REGLA.alasATR`), redondeadas a la
rejilla de 5, y cada lectura guarda `atr14` y `alaPrincipalEnATR`.

| | |
|---|---|
| `calcularATR` / `alaDesdeATR` (`src/pin_dominante.js`) | Puros y probados. Sin ATR devuelven **`null`**, nunca un valor por defecto |
| `sesionesSpxParaATR` (`server.js`) | Máximo, mínimo y cierre de cada día del historial de Sigma que ya está en disco. **Sin dependencias de red nuevas** |

- **La entrada NO cambia**: el filtro de crédito sigue mirando el ala principal de 20.
  Las de ATR sólo se siguen.
- **El día de hoy se excluye del ATR**: un ATR que incluye el rango del propio día mira
  al futuro dentro de la sesión.
- Se añaden ahora porque **no se pueden reconstruir después** — no se archiva la cadena,
  así que el precio de una mariposa que no se pidió ese día no existe nunca. Es la misma
  lección que costó el registro anterior al 8-sep, aplicada a tiempo. Estudio § 10.

### Iron Butterfly ATM de mediodía — SOLO ANÁLISIS, no opera (2026-09-25)
Estudio en `estrategias automatizadas/IB mediodia/README.md` §1 (scripts 14-19; antes 07_pinning §11, movido el 29-sep). **Independiente del PIN**: otra regla,
otro fichero, otro endpoint.

| | |
|---|---|
| `src/ib_atm_sombra.js` | Puro y probado. Entradas **12:00, 12:30, 13:00 y 13:30 ET**, centro = strike ATM (no el MVS: perdió en 3 de 4 horarios), alas **10/15/20**, objetivos **10/15/20/30%** del crédito mid |
| `vigilarIbAtmSombra` (`server.js`) | Cuelga de `guardarRejillasGex` como el PIN, cada ≤2,5 min. Estado en `ib_atm_sombra.json` (120 días) |
| `GET /api/spx/ib-atm-sombra` | Crédito real de cada entrada, **primer toque de cada objetivo en mid y al natural**, foto de las 15:30, vencimiento. `?camino=0` omite el camino |

- **El toque "al natural"** (crédito mid − recompra cruzando los 4 spreads ≥ objetivo) existe
  porque el usuario reportó que la mariposa toca el 20% y la salida no llena. La distancia
  entre el toque en mid y el toque al natural es lo que se quiere medir.
- **Precio propio, no el del PIN**: `precioMariposa` del PIN exige bid > 0 en las cuatro
  patas y, a última hora, el ala lejana queda en bid 0 → el natural salía `null` justo en
  la foto de las 15:30. El de este módulo acepta bid 0 en las alas al cerrar.
- Una entrada solo se abre en `[hora, hora + 15 min]`: con el servidor caído se pierde, no
  se abre tarde fingiendo ser la de las 12:30.
- El camino se guarda **una vez por (centro, ala)**, no por entrada: ~19 KB/día.
- Resultados en dólares **sin comisiones** (se restan al analizar, una vez — gotcha 5).
- El 3er viernes el 0DTE puede ser el mensual AM ya liquidado: cada entrada guarda `simbolo`
  para poder separarlo (README 07_pinning §7c).

### MEDIODIA — Iron Butterfly de las 12:30 en el MVS — OPERA en el sandbox (2026-09-28)
> *"un trade neutral a las 12:30 pm en el MVS que me marque los últimos 30 minutos del SPX
> con alas de 15 puntos… la llamamos mediodía"* · *"en bitácora tradier, solo demo por ahora"*

| | |
|---|---|
| `src/mediodia.js` | Puro y probado. `REGLA` (v1), `centroPorMvs`, `enVentana`, `strikesMariposa` |
| `checkMediodia` (`server.js`) | Cada 60s; actúa solo en **12:30–12:45 ET**, una vez al día. Kill-switch propio `trading.mediodia.tradierAutoExecute` (`KILL_SWITCH.MEDIODIA`); el botón de pánico también lo apaga |
| **Centro** | **Promedio** del MVS de Sigma (`sigma_levels`, por `capturadoEn`) entre **12:00 y 12:30**, redondeado a 5. Mínimo 5 lecturas; si no, `MEDIODIA_SIN_MVS` y no abre |
| **Estructura** | Vende call y put en el centro, compra centro ± **15**. 1 contrato. Límite de crédito = `limiteDeAperturaVertical` sobre el **mid de la cadena real** (Tasty) |
| **Salida** | **TP 20%** del crédito o **cierre a las 15:30**, lo que ocurra primero. **Sin stop** (`slMult: null`) |
| **Filtros** | Ninguno: ni GEX, ni VIX, ni calendario. Los medios días no abre |

- **Se registra como `strategy: 'IRON_CONDOR'`** con las dos cortas en el mismo strike y
  `strategyFamily: 'MEDIODIA'`. Es a propósito: `checkIronCondorTPSL` la maneja sin código
  nuevo (TP contra `baseDePrecio`, sin stop por `slMult === null`, cierre por
  `cierreForzadoET`) y se cierra como dos verticales, el camino que sí llena. **Cualquier
  cambio al monitor del IC le afecta también a ella.**
- **En pantalla sale como "IB"**, no como IRON_CONDOR: `tipoCorto()` (`public/tradier.html`) muestra
  IB si es MEDIODIA o si las dos cortas comparten strike, e IC para el resto de condores. Solo
  presentacion: el dato guardado sigue siendo `IRON_CONDOR`.
- No genera señal en `spx_signals.json`: el dedup del IC 0DTE lee señales, así que no se
  pisan. Su dedup es por `fechaET` en las ejecuciones (una `canceled` no gasta el día).
- `algoVersion.huella` = `mediodia-v1` a mano, con la `REGLA` en claro; `ex.mediodia`
  guarda el MVS (promedio, n, min, max), el spot y la distancia al centro al entrar.
- **Lo que se sabía al encenderla, sin maquillar:** la regla parecida del estudio (IB mediodia §1a, antes 07_pinning
  §11a: **moda** del MVS de la **última hora**) perdió contra centrar en el spot en 3 de 4
  horarios. Esta (promedio, 30 min) no tiene muestra propia: el 28-sep habría centrado en 7700
  —el ATM de la sombra puso 7715 en pleno pico— y habría cerrado por TP (crédito **estimado**).
  Se opera en demo para juntar muestra, y se compara contra la sombra ATM de la misma hora.
- Encendida un **lunes** (28-sep, primera entrada el martes 29): excepción a la norma 2
  autorizada por el usuario.

### IV Rank
Endpoint correcto: **`GET /market-metrics?symbols=SYMBOL`** (coma, no `symbols[]=`), campo
`implied-volatility-index-rank` (decimal 0-1, ×100). El viejo
`/market-data/volatility?symbols[]=` devolvía **404** y el catch mudo caía a un hardcodeado
`ivRank = 30` — **exactamente el umbral de decisión** (`ivRank > 30`), lo peor posible: no
"neutral", sino justo el borde. Durante semanas `useDebit` nunca disparó y la decisión
crédito/débito estuvo gobernada solo por el VIX.

Ante fallo ahora queda en **`null`, no en 30**, y el catch **loguea** — ese silencio es la
razón por la que el bug pasó semanas sin que nadie lo notara. Los dos consumidores tratan
`null` como "sin dato" (`useDebit` exige `!= null`; `null > 30` es falso y cae al VIX).

## gamma_daemon — "Daemon Muros y Gamma"

Nombre para el usuario: **"Daemon Muros y Gamma"**. La carpeta/proceso sigue siendo
`gamma_daemon` (la Tarea Programada de Windows y `start.bat` referencian esa ruta literal).

Proceso de Node de vida larga, **100% determinista, sin LLM en el loop caliente**, loop cada
2 min de 9:00 a 16:05 ET los **días de mercado** (`isMarketWindow()` delega en
`src/calendario_nyse` desde el 2026-09-06 — fin de semana, feriados, y el recorte a 13:05 en
medio día; ver gotcha 12). Fuera de la ventana cicla igual pero salta el trabajo, y
`status.json.lastSkipReason` dice **por qué**: `fin_de_semana`, `feriado` o
`fuera_de_horario`. Reemplazó a un agente invocado desde cero cada 2 min, que generaba
fallas silenciosas de horas (no tenía memoria entre ciclos, no sabía que venía fallando).
Herramienta **local** (máquina Windows del usuario) — tiene su propio `package.json`, y
Railway solo instala el de la raíz, así que nunca se despliega.

- `sigma.js` — Puppeteer con perfil Chromium **dedicado y persistente** (`sigma_profile/`,
  login manual una sola vez, gitignored) contra `web.sigma.trade`, separado del Chrome normal
  del usuario. Selectores CSS **por prefijo** (`[class*="greeks_metricCard__"]`, no el hash
  completo) para sobrevivir a un rebuild de Sigma. Extrae Spot, Net GEX, Net DEX, Net Vanna,
  Gamma Flip, Put Wall, Call Wall, MVS.
- **MVS = Absoluto, no Neto**: el toggle "MVS Neto"/"MVS Abs" de la sección "Net GEX por
  strike" **también controla la tarjeta principal** de arriba — confirmado en vivo alternando
  ambos: Neto 7400, Absoluto 7450, mismo momento exacto. `ensureMvsAbsolute()` fuerza el clic
  en cada lectura si no está activo: no se confía en que quede así solo (puede resetear en un
  reload, o si el usuario lo cambia a mano).
- **Vencimiento de HOY o nada (2026-09-22).** Sigma elige el chip 0DTE **solo al cargar la
  página**, y la pestaña del daemon vive días. `vencimiento.js` (`crearLectorDeHoy`): si
  `levels.expiry` ≠ `fechaET()`, recarga el terminal (`sigma.recargarTerminal()`, como mucho
  una vez cada 5 min) y relee. En sesión, `exigirVencimientoDeHoy` **no empuja nada** si ni
  así aparece la cadena de hoy: el ciclo cuenta como fallo y las estrategias caen al
  respaldo. `expiry: null` no bloquea. Pruebas: `node gamma_daemon/vencimiento.test.mjs`.
  Histórico § *La pestaña de Sigma se quedaba en el vencimiento de ayer*.
  **2026-10-15 — rediseño de Sigma:** el rótulo "Exp AAAA-MM-DD" desapareció; el vencimiento
  activo se lee de la cinta (`expiration-ribbon_ribbonDateActive__`, atributo `data-date`).
  Sigma deja el día vencido rotulado "0d" y lo reabre así aunque se recargue, por eso
  `recargar` ahora es `sigma.irAlVencimiento(hoy)`: clickea la fecha de hoy en la cinta y
  solo recarga si no la encuentra. El 14 y el 15-oct el gate del premercado bloqueó por esto.
  Pendiente: `readExpiryChips`/`seleccionarExpiry` (captura de niveles de otros activos)
  siguen buscando los chips viejos `greeks_expBtn__`, que ahora solo son "All" y "▾".
- **Una lectura fallida no se reintenta sobre la misma pestaña (2026-10-02).**
  `recuperacion.js`: por cada fallo seguido de *lectura* de Sigma (no del POST) → recargar,
  recargar, `sigma.descartarNavegador()`, y vuelta a empezar. Sin esto la pestaña trabada se
  reusaba hasta que el vigilante mataba el proceso (~15–18 min). La consola va a
  `daemon_stdout.log` con hora ISO por línea — **no editar `start.bat` con el bucle vivo**
  (cmd lo relee por posición): parar cmd y node, editar, relanzar oculto. Pruebas:
  `node gamma_daemon/recuperacion.test.mjs`. Histórico § *Una pestaña de Sigma trabada se
  reusaba…*.
- **King Node (2026-10-13).** No está en las tarjetas: solo en Heat Map (chip
  `[class*="heatmap_kingChip__"]`, la celda strike × vencimiento de mayor |GEX|) y puede
  diferir del MVS. `sigma.readKingNode()` lo lee en una **pestaña propia fija en Heat Map**
  (la del daemon tiene que quedarse en Positioning por el toggle MVS Abs). Best-effort: nunca
  lanza, y si falla cierra su pestaña y no reintenta por 5 min. Se archiva (`kingNode`,
  `kingNodeVto`, `kingNodeGex`) y va a TradingView como **`in_34`/`in_35`**; un Pine sin esos
  inputs los reporta como `ausentes`. Parche del Pine en `_pine_king_node.txt`; prueba aislada
  con perfil copiado: `SIGMA_PROFILE_DIR=<perfil sin "sigma_profile"> node _probar_king.mjs`.
- `tv.js` — CDP crudo (`chrome-remote-interface`) directo contra TradingView Desktop, sin
  pasar por el servidor MCP. **Prueba cada ventana candidata hasta encontrar una con SPX
  cargado de verdad** en vez de conectar a la primera que matchee — esa era la causa raíz del
  bug histórico de deriva SPY/SPX. `pushGammaLevelsToAllWindows()` empuja a **todas** las
  ventanas SPX abiertas: el usuario puede tener 2 (su plan permite 2 pantallas) y **no están
  sincronizadas entre sí** — confirmado en vivo que pueden quedar en versiones distintas del
  mismo indicador tras una edición manual.
- Watchdog: si el push falla, relanza TradingView (`tv.launch()`, vía `Get-AppxPackage` para
  resolver la ruta del `.exe` — instalado por Microsoft Store, la ruta versionada cambia con
  cada actualización) y reintenta una vez. Tras 3 fallos seguidos, ntfy y baja a cada 5 min
  ("modo degradado") hasta recuperarse.
- `status.json`/`history.json` (gitignored) — estado del último ciclo y cap 20 lecturas, para
  calcular "hace ~6 min" (3 ciclos atrás, posicional, no por timestamp real).

### ⚠️ El daemon se muere si se cierra la consola que lo lanzó
El 2026-08-05 estuvo ~50 min muerto en pleno mercado (`LastTaskResult 3221225786` =
`0xC000013A`, `STATUS_CONTROL_C_EXIT`), con los tres pipelines cayendo al cálculo interno sin
que nadie se enterara, y se descubrió de casualidad. Síntoma en un segundo:
`GET /api/spx/sigma-levels` → `fresh: false`.

**Ahora sí avisa**: a los 6 min (3 ciclos) sin dato fresco sale un ntfy, una sola vez por
episodio, y se avisa también cuando vuelve. Solo en horario de mercado (fuera de él el daemon
no corre y no es falla). Con Sigma como fuente por defecto del spot, esto pasó a ser
load-bearing: el sistema sigue operando con Yahoo, pero los muros se congelan al mismo tiempo.

Para relanzarlo sin la Tarea Programada (que solo dispara "al iniciar sesión"):
```powershell
Start-Process cmd.exe -ArgumentList "/c","<repo>\gamma_daemon\start.bat" -WorkingDirectory "<repo>\gamma_daemon" -WindowStyle Hidden
```
Queda colgado de un `cmd.exe` propio, independiente de la sesión que lo lanzó.

**La consola visible es una trampa (2026-09-10).** La Tarea `GammaDaemon` ejecuta `start.bat`
directamente, así que abre una consola a la vista, y cerrarla mata el daemon. Ese día el
vigilante relanzaba por `schtasks /Run` cada 10 min, Guillermo cerraba cada ventana, y el
daemon pasó dos horas muriendo y reviviendo en pleno mercado. Desde entonces
`watchdog.ps1` relanza con el `Start-Process ... -WindowStyle Hidden` de arriba (y no lo hace
si el bucle de `start.bat` sigue vivo, para no duplicar). La Tarea en sí **no se pudo
cambiar sin administrador**; hasta que alguien lo haga con PowerShell elevado, al iniciar
sesión sigue apareciendo una ventana:
```powershell
$a = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"C:\Users\gcarv\bitacora-tasty\scripts\oculto.vbs" "C:\Users\gcarv\bitacora-tasty\gamma_daemon\start.bat"' -WorkingDirectory "C:\Users\gcarv\bitacora-tasty\gamma_daemon"
Set-ScheduledTask -TaskName "GammaDaemon" -Action $a
```

**En `start.bat` no usar `timeout`** — sin consola interactiva falla al instante ("Input
redirection is not supported") en vez de esperar, y el bucle de reinicio queda en caliente:
dejó **128 reinicios en un solo segundo** (`daemon_crash_log.txt`). Usar
`ping -n 16 127.0.0.1 >nul`, que no depende de stdin.

**Pendiente, necesita terminal como Administrador:** la Tarea Programada `GammaDaemon` tiene
**un solo trigger** (`TaskLogonTrigger`), sin repetición ni horario — nadie lo relanza si se
cae a mitad del día. Crear/modificar Tareas Programadas y `Set-ScheduledTask` requieren
permisos que ni Claude Code ni la terminal embebida del chat tienen. `ExecutionTimeLimit`
está en `PT0S` (sin ese arreglo, el default de 72h lo mataría a mitad de semana). La tarea
vieja `BitacoraGammaRefresh` quedó **deshabilitada, no borrada** — reversible.

**Editar el Pine de CIARG_V1 sigue siendo manual** — se intentó automatizar por CDP y
resultó frágil: coordenadas de clic dependientes de `devicePixelRatio`, "Update on chart" que
no siempre aplica el cambio a la instancia real aunque el clic se registre, y "Add to chart"
que agrega una instancia **nueva** y choca con el límite de 5 indicadores del plan del
usuario. Ver gotcha 9.

---

# Contabilidad de las ejecuciones

## `src/pnl_oficial.js` — la única puerta

Hasta el 2026-08-21 la misma pregunta —*¿cuánto ganó este trade?*— tenía **cinco
implementaciones distintas** (métricas, `version-stats`, `shadow-trail`, el skill del informe
y `control_cambios.py`), y cada pantalla nueva inventaba la sexta. Ahora devuelve, por
ejecución:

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

**Cortes que aplica**: `2026-08-03` (antes, el `/gainloss` viejo asignaba mal las patas) y
`2026-08-16` (antes no existe el libro propio, así que no hay medición contra la cadena real
que ponerles). Y excluye siempre lo que **no fue una operación**: la orden fantasma del
sandbox (`pnl=0`, `SANDBOX_GLITCH_SIN_POSICION`) entraba a las estadísticas.

⚠️ **Comparables y legado nunca se suman.** Van en bloques separados en todos los reportes.
Mezclarlos es de donde salían los promedios sin sentido: sobre los trades que tienen las dos
mediciones, **4 de cada 12 cambian de signo**.

Consumidores conectados:
- `/api/spx/version-stats` — la clave es **`familia|huella`**, no solo huella: antes la fila
  `(sin sello)` reportaba 51 trades como TENDENCIA cuando eran 23 TENDENCIA + 26 REVERSION +
  2 NEUTRAL.
- `/api/spx/shadow-trail` — es el instrumento con el que se valida un cambio antes de
  aplicarlo. Comparaba la sombra contra los fills de Tradier: validar contra el número
  equivocado no es medir de menos, es medir otra cosa.
- `/api/tradier/executions` — expone `resultadoOficial` ya calculado, **para que los
  consumidores que no son JavaScript no reimplementen la regla**.
- `scripts/control_cambios.py` y `skills/informe-trade` — el nombre del archivo del informe
  sale del mismo número que el cuerpo (antes podía salir un `..._perdedor100.pdf` cuyo
  informe mostraba ganancia).

**Lo que reveló al conectarlo** (192 ejecuciones, 2026-08-21): solo **13 comparables**, todos
de TENDENCIA; **REVERSION y NEUTRAL tienen cero** trades medidos contra la cadena real. Los
41 trades con "muestra suficiente" que reportaba la tabla vieja eran fills del sandbox sobre
una bolsa mezclada. **La muestra útil arranca el 17-ago.** Y en esos 13 la **pérdida media
(−$217,50) duplica a la ganancia media (+$111)**: el 69% de acierto es lo único que sostiene
el número — ese es el riesgo de cola a vigilar.

## Quién cierra qué

**Los tres monitores activos NO graban el P&L al cerrar.** Colocan la orden de cierre real,
guardan `closeReason`, y dejan el registro en **`status: 'filled'` a propósito**;
`checkTradierExecutions` (cada 5 min) lo detecta como "posición que ya no está" en su
siguiente ciclo y completa el P&L real desde `getClosedPnl`. Costo: hasta 5 min de retraso en
verlo en el dashboard.

Por qué: un IC cerró con **−$1.590** grabado cuando el real era **−$10** — el monitor usaba
la cotización de **antes** de cerrar (necesaria para decidir el disparo) como P&L final, y
capturó un valor transitorio de mercado recién abierto. Y el patrón de "dejarlo pendiente"
tampoco funcionaba: `checkTradierExecutionsImpl` solo procesa `status === 'filled'`, nunca
`'closed'`, así que marcar `closed` al cerrar dejaba el P&L en `null` **para siempre**.
Histórico § *Bug real en los 3 monitores*.

| Monitor | Cadencia | Cierra por |
|---|---|---|
| `checkDirectionalTPSL` | 30s | `TECHNICAL_STOP` (Fractal/POC) → stop económico → TP |
| `checkIronCondorTPSL` | 90s | TP `tpPct` / SL `−slMult` del crédito. Débito: % de la prima pagada |
| `checkAlejamientoSMATPSL` | 15-20s | Nivel de precio (SMA8 / vela ancla / time stop) |
| `checkTradierExecutions` | 5 min | **Pasivo** — no cierra nada, reconcilia |

`checkIronCondorTPSL` es el **primer cierre activo del sistema**: confirma el fill (crédito
neto real desde `avg_fill_price`), trae cotizaciones en vivo de las 4 patas contra el propio
sandbox de Tradier (no TastyTrade — la posición vive ahí), calcula cuánto costaría cerrar
ahora, y cierra.

El monitor direccional bajó de 90s a **30s** a pedido del usuario: un caso real mostró la
posición cruzando el 30% de TP bastante antes de que el monitor llegara, y el usuario la cerró
a mano primero. 30s reduce, no elimina, esa carrera.

`calcLivePnl(ex, quotesMap)` (solo lectura, mismas fórmulas que los monitores) alimenta
`ex.livePnl` para las posiciones abiertas — separado de `ex.pnl`, que sigue en `null` hasta el
cierre real. Se muestra con `~` adelante (`~$115`) para que no se confunda con realizado.

### Protección de precio al cerrar
`closeSpreadOrder` acepta `worstNetPrice` (convención: positivo = crédito mínimo aceptado,
negativo = −1 × débito máximo aceptado) y va como `type: 'credit'`/`'debit'` en vez de
`market`. Sin el parámetro se comporta como antes. Los call sites calculan el neto observado
(`q[longSym] − q[shortSym]`, misma convención que ya usaban para decidir TP/SL) y le restan
`spxConfig.trading.closeSlippageBufferPts` (**1.0** punto = hasta $100/contrato peor que lo
observado).

Por qué: un Bear Put Spread de $860 de débito cerró en **−$1.640** — por encima del débito
pagado, que en teoría no debería poder pasar en un spread. El número era correcto: el límite
de "la pérdida máxima de un débito es lo pagado" solo aplica al valor intrínseco en un precio
neto limpio, y una orden a mercado en un movimiento rápido de 0DTE cruza el bid/ask de cada
pata por separado (vender la larga cerca del bid, recomprar la corta cerca del ask). El IC ya
tenía esta protección desde el 2026-07-09, pero solo en la **apertura**.

⚠️ **Trade-off sin resolver**: un colchón muy angosto puede hacer que el cierre de un stop no
llene en un movimiento realmente rápido. 1.0 punto es un punto de partida, **no un valor
validado en producción**. Revisar si empiezan a verse cierres que no llenan a tiempo.

Si la cotización de las patas falla, `checkAlejamientoSMATPSL` cierra **a mercado sin
protección** en vez de demorar la salida — cierra por invalidación de nivel, no conviene
quedarse abierto esperando una cotización que no llega.

### Watchdog del monitor direccional
`checkDirectionalMonitorHealth()` (cada 60s): si `checkDirectionalTPSLImpl` lleva >3 min sin
correr **y** hay posición direccional abierta en ese momento, ntfy urgente una sola vez por
caída (se resetea cuando el monitor vuelve). No reemplaza la protección, evita descubrir tarde
que el servidor se cayó con una posición desprotegida.

*Investigado y descartado:* bracket/OTOCO nativo de Tradier — soporta OTOCO, pero su
restricción documentada exige que la segunda y tercera pata del OCO compartan el mismo
`option_symbol`, o sea que está pensado para una sola opción, no para una vertical. Dos OTOCO
independientes (uno por pata) introducen riesgo real de piernas descubiertas si se disparan en
momentos distintos — peor que depender del monitor.

### Endpoints de mantenimiento
- `POST /api/tradier/executions/:id/patch` — merge superficial sobre un registro por `id`.
  Para casos donde el `gain_loss` no estaba asentado en el momento exacto de la
  reconciliación (queda en `pnlSource: 'pendiente_verificar'` hasta corregirlo).
- `POST /api/wheel-trading/executions/:id/patch` — el equivalente para La Rueda. `phase:
  'ANULADO'` saca un ciclo de la bitácora sin borrarlo (`mapWheelExecution` solo mapea
  `CERRADO`).

La reconciliación pasiva marca `closeReason: 'MANUAL'` — la etiqueta más honesta, porque no
puede distinguir cierre manual de vencimiento natural, solo sabe que se cerró fuera de sus
monitores activos.

⚠️ **`reintentarPnlPendientes` reintenta por 2 días** asumiendo que Tradier va a asentar el
`gain_loss`. Si la posición **nunca fue real** para Tradier (orden fantasma), ese dato jamás
aparece y el registro se queda en "⚠️ Verificar manual" indefinidamente. Se corrige a mano con
`pnl: 0`, `pnlSource: 'sandbox_orden_fantasma'`. Los `closeReason` que no están en
`CIERRE_LABELS` de `index.html` caen al fallback de texto crudo, no al genérico "❓ Sin dato".

⚠️ **Heurística por conteo en la reconciliación pasiva.** En scalping 0DTE dos entradas
distintas usan el mismo par de strikes el mismo día, y Tradier **no expone un ID que ate cada
fila de `gain_loss` a una orden**. El filtro viejo sumaba todas las filas que matchearan el
símbolo: un caso real le dio $340 al segundo trade en vez de ~$100 (se comió el primero).
Ahora se cuenta cuántas **otras** ejecuciones ya cerradas comparten el mismo conjunto exacto
de `legSymbols` y se saltan esas tantas entradas (llegan más-reciente-primero, confirmado
empíricamente). Si no hay suficientes entradas disponibles, cae a `pendiente_verificar` **en
vez de inventar un número**.

---

# Rueda Automatizada (Tradier)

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

# Otras funcionalidades

### Impuestos — hoja fiscal (`src/impuestos.js`)
Pestaña **LEGAL → Impuestos**. Convierte el P&L realizado en la información que exige la DIAN
para renta de persona natural residente. El marco normativo completo (8 documentos +
plantillas) vive **fuera del repo**, en `01_Sigma/reporte impuestos financiero legal/`.

> ### ⚠️ Decisión del usuario: **NO desplegar a Railway**
> Se queda en **local**. Los datos que guarda —otros ingresos, dependientes, deducciones,
> gastos, pérdidas compensables— son personales y la URL de producción es pública.
> **No pushear esta funcionalidad sin volver a preguntar.**

Endpoints: `/api/impuestos?year=`, `/api/impuestos/years`, y CRUD de `/gastos`, `/perdidas`,
`/config`. Archivos en `DATA_DIR`, todos gitignored: `impuestos_gastos.json`,
`impuestos_config.json`, `impuestos_perdidas.json`, `trm_cache.json`.

Reglas fiscales, **todas en `src/impuestos.js`, ninguna en el frontend** (si viven en dos
lados terminan divergiendo):
- **Art. 300** — tenencia ≥730 días → ganancia ocasional 15%; menos → renta ordinaria. Para
  opciones sobre índices esto **nunca** se cumple: todo va a la tabla del 241.
- **Art. 241** — tabla marginal 0%–39%. La norma trae los acumulados redondeados a UVT
  enteras, así que hay una **discontinuidad real de 0,1 UVT** en los quiebres. El código
  replica el texto legal, no la fórmula "limpia".
- **Art. 336** — el límite 40% / 1.340 UVT aplica **solo** a rentas exentas y deducciones
  especiales. Los **costos y gastos del art. 107 no tienen tope** — es la distinción que más
  plata mueve y la que más se confunde.
- **Arts. 147 y 330** — pérdidas compensables 12 años, solo contra la misma cédula.
- **Art. 254** — descuento por retención en el exterior, topado al impuesto colombiano.

**TRM**: serie diaria de `datos.gov.co/resource/32sa-8pi3` (Superfinanciera), cacheada por año
en disco. Cada operación se convierte con la TRM de **su propia fecha de cierre**, no con un
promedio: se movió de ~3.650 a ~3.130 entre febrero y agosto de 2026, así que una sola tasa
deforma el total de forma notoria.

Ver gotchas 4 y 5 — los dos aplican acá.

### BP Dashboard (`/api/bp-dashboard`)
Seguimiento de Buying Power con metas 50/25/25 (Rueda/Especulación/Libre). Agrupa opciones por
`(underlying, expiry, optType)`:
- Short + Long → **spread**: `ancho × 100 × qty` (GAP $19.5/$20 = $150)
- solo Short → **naked**: `strike × 100 × qty` (JBLU CSP $5 = $500)
- Short call con underlying en stock → **CC cubierta = $0**
- Stocks → `avgPrice × qty` (pool de equity separado, mostrado aparte en el header)

Base del pie chart = `ruedaOptBP + specOptBP + derivAvail` (los tres segmentos = 100%). **No
coincide con ningún valor único de TastyTrade** (es usado + disponible).
`derivative-buying-power` = solo el disponible (Libre en el pie); `equity-buying-power` = el
pool de acciones.

**TastyTrade API**: `quantity-direction: "Short"/"Long"` determina la dirección.
**`cost-effect` está invertido** (Short put = "Debit", Long put = "Credit") → **no usarlo para
dirección**. `/accounts/{account}/margin-requirements` → **404, no existe**.

### Notificaciones
**ntfy.sh**, topic configurado en `.env`. Alerta de extrínseco cuando el valor extrínseco de
una posición cae ≤5% del crédito original. **Guard importante**: saltar grupos donde
`uPrice = 0` o `mark-price = 0` (evita falsas alertas).

### Caché del servidor
TTL de 120s en memoria para las llamadas a TastyTrade. Se invalida con `POST /api/refresh`.
`/api/transactions-tradier` tiene TTL propio de 60s.

### Service Worker
Bumpar `CACHE = 'bitacora-vN'` en `public/sw.js` con cada cambio de frontend. El fetch handler
solo intercepta esquemas `http`/`https` (`chrome-extension://` rompía `cache.put()`). Para
forzar la actualización en un cliente con caché viejo, desde la consola del browser:
```js
navigator.serviceWorker.getRegistrations().then(r=>Promise.all(r.map(x=>x.unregister()))).then(()=>caches.keys()).then(k=>Promise.all(k.map(x=>caches.delete(x)))).then(()=>location.reload())
```

### iOS PWA — notch / status bar
`apple-mobile-web-app-status-bar-style: black-translucent` hace que el contenido corra por
debajo de la barra de estado de iOS en vez de dejarle espacio — en modo standalone eso tapaba
la parte de arriba de `.mobile-navbar` en iPhones con notch. Fix: `viewport-fit=cover` en el
meta viewport (necesario para que `env(safe-area-inset-top)` resuelva a un valor real) +
`padding-top: env(safe-area-inset-top)` en `.mobile-navbar` (altura `calc(48px + env(...))`) y
en el padding-top de `.content`/`.panel`/`.header`. Sin notch, `env(...)` es `0px`.
**Ver gotcha 10.**

### Variables de entorno (`.env`)
```
TASTYTRADE_USERNAME=
TASTYTRADE_PASSWORD=
TASTYTRADE_ACCOUNT=
NTFY_TOPIC=
RAILWAY_VOLUME_MOUNT_PATH=   # solo en Railway

TRADIER_ACCESS_TOKEN=
TRADIER_ACCOUNT_NUMBER=
TRADIER_BASE_URL=https://sandbox.tradier.com/v1
```
**No están en el volumen** — hay que agregarlas también en Railway → Settings → Variables, o
el auto-deploy no las tiene.

---

# Pruebas y control de cambios

## Batería de pruebas (`scripts/pruebas.js`)

```bash
node scripts/pruebas.js            # unidad — rápido, sin red
node scripts/pruebas.js --local    # + levanta el servidor y le pide TODAS las rutas
node scripts/pruebas.js --humo     # + las mismas rutas contra producción
```

**Por qué existe**: el 2026-08-22 se desplegó un cambio que tumbaba
`/api/spx/reversion-sombra` con un **500 en cada request** — usaba `spxConfig`, que no es
global sino un `const` local en otras cuatro funciones. Ni `node -c` ni el optional chaining
lo habrían visto (`a?.b` sigue fallando si `a` no está declarada). Estuvo caído ~20 min y se
descubrió de casualidad, corriendo el Auditor: **ningún chequeo tocaba ese endpoint.** La
prueba de humo lo caza en dos segundos.

| Bloque | Qué prueba |
|---|---|
| **El dinero** | `resultadoOficial` en sus ramas (libro propio, libro no confiable, broker, `gainloss` dudoso, orden fantasma, posición abierta), y que `agregar` **nunca** sume comparable con legado |
| **Los frenos** | El circuito diario en sus bordes, incluido el límite **exacto** (caza el día que alguien cambie `<=` por `<`), y que solo uno de los tres frenos declarados esté activo |
| **Los impulsos** | La escalera de TP, que en bajista **nunca** encarece la entrada, y el listón en 90 exacto |
| **El calendario** | Labor Day y los bordes exactos de la campana, que ningún feriado caiga en fin de semana, el medio día, y que `calendario_nyse.ps1` **no tenga ni una fecha a mano**. Se pone en rojo el día que haya que extender el JSON |
| **Humo** | Las 52 rutas GET sin parámetros. Un 4xx se acepta; un **5xx nunca**: significa que el endpoint se cayó solo |

**`MODO_PRUEBAS=1`** levanta el servidor **sin programar ni un ciclo periódico**. Las rutas
responden igual, que es lo único que el humo necesita. No es una protección contra operar
(esa ya existía: la auto-ejecución está deshabilitada fuera de Railway) sino contra el ruido:
sin los 19 ciclos el arranque es rápido y determinista, no consulta al broker cada 30s y no
dispara notificaciones.

**El hook `pre-push`** (`scripts/hooks/pre-push`) corre `--local` y **aborta el push** si algo
queda en rojo. A diferencia de `post-commit`, este sí puede abortar, y es deliberado: un commit
roto se arregla con otro commit; un despliegue roto deja el robot operando mal, o sin operar.
Para saltarlo: `SKIP_PRUEBAS=1 git push`. **Ver gotcha 8.**

**`CONOCIDOS`**, dentro del script, lista lo que ya estaba roto **con fecha y diagnóstico**.
No hace fallar la corrida —el trabajo de la batería es cazar lo nuevo— pero se imprime fuerte
en cada pasada. Si una entrada lleva semanas ahí, el problema ya no es el endpoint: es que
nadie decidió qué hacer con él.

**Hoy la lista está vacía, y ese es el estado correcto.** La única entrada que hubo duró un
día: `/api/margin-raw` devolvía 500 porque TastyTrade responde 404 a
`/accounts/<acct>/margin-requirements`, no lo llamaba nadie, y `getMarginRequirements()` solo
existía para servirlo. Si algo entra, tiene que salir pronto — por arreglo o por borrado. Una
lista de roturas toleradas que crece deja de ser deuda y pasa a ser costumbre.

## Control de cambios — NORMA

> **Regla del usuario:** *"necesito que sea una norma, siempre que cualquier ajuste o cambio
> se documente"*. No es opcional ni depende de acordarse.

`scripts/control_cambios.py` genera **seis** libros de Excel (uno por familia) desde el
historial de git, en `mentoria alejandro/`. Lo dispara solo el hook **`post-commit`** después
de cada commit, en segundo plano (consulta producción para atribuir trades y no debe demorar
el commit). Log en `.git/control_cambios.log`; para saltarlo, `SKIP_CONTROL_CAMBIOS=1`.
**Ver gotcha 8** — así fue como los libros llegaron a estar 240 commits desactualizados.

**Declarar impacto y familia en el commit.** La heurística solo mira el *asunto*, así que un
commit que hace dos cosas se clasifica por la que quedó en el título (caso real: `89941f9`
también arreglaba el gate del roll —una decisión de trading— y quedó como BAJO). El trailer
manda sobre la heurística:
```
Impacto: ALTO
Estrategia: RUEDA, DIRECCIONAL
```

Las columnas de seguimiento se llenan solas. Reglas, tomadas de la propia hoja *Seguimiento*:

| | |
|---|---|
| Un período | Cada cambio **ALTO** abre uno; lo cierra el ALTO siguiente de esa familia |
| Atribución | Por fecha de commit. La huella de `algoVersion` va aparte, en su propia tabla: **no se mueve con un cambio de código**, solo de config |
| Muestra mínima | **30 trades cerrados**. Con menos: `insuficiente (n/30)` |
| Corte de fiabilidad | Nada anterior al **2026-08-03** es comparable — 39 de 62 direccionales tienen el P&L mal calculado por el `/gainloss` viejo |

Los trades salen de **producción** (`/api/tradier/executions`), no de los JSON locales, que
están viejos. Sin red cae a los locales y **lo dice en la hoja** (`Fuente de los trades`), en
vez de reportar en silencio sobre datos rancios.

Los libros traen **Pérdida media** y **Legado (Tradier)** como columnas propias, y el
veredicto distingue *"sin trades aún"* de *"no comparable (N trades medidos con Tradier)"*.

---

# Archivo permanente y respaldo (`src/archivo.js`, 2026-11-09)

Pedido de Guillermo: *"tenemos que guardar toda esa data... no la podemos perder"*. Los dos
historiales más útiles para analizar se recortaban solos: `sigma_levels` (Monitor SPX, tope 10.000
≈ 3 semanas) y `spx_strategy_log` (tope 5.000 ≈ 10 días). El 9-nov solo quedaban 16 días de gamma
intradía para juzgar DIR-5 por régimen.

- **Servidor**: cada lectura de `POST /api/spx/sigma-levels` (tipo `gamma`; las descartadas por
  sospechosas van a `gamma_descartada` con su motivo) y cada `logStrategyEvent` (tipo `estrategia`)
  se escriben además en `<DATA_DIR>/archivo/<tipo>/<AAAA-MM-DD>.jsonl`, por día de mercado de NY,
  **sin tope**. Los días cerrados se comprimen (`.jsonl.gz`, ~0,05 MB/día). Nunca lanza. Los
  historiales con tope siguen igual: pantallas y estrategias leen de ellos.
- **Lectura**: `GET /api/archivo` (inventario) y `GET /api/archivo/:tipo/:fecha` (JSONL crudo).
- **Cada trade** sella `entryGamma` (régimen, flip, GEX, DEX, MVS, max pain, muros, SPX, fuente).
- **Respaldo**: `scripts/respaldo_archivo.ps1`, Tarea `Bitacora_RespaldoArchivo` (lun–vie 17:30 ET),
  baja todo a `datos\archivo\` en la PC (más una foto diaria de ejecuciones y de la cuenta demo) y lo
  sube a MEGA (`/Bitacora/archivo/`) con el MEGAcmd instalado. Solo avisa por ntfy si algo falla.
  Los 16 días de gamma previos (16-oct → 9-nov) se rescataron a mano en `datos\archivo\gamma\`.
- ⚠️ La prueba de humo local (`--local`) manda una lectura de gamma de prueba y la borra del
  historial, pero en el archivo **queda**: el archivo es de solo agregar. En local `DATA_DIR` es el
  repo, por eso `archivo/` está en `.gitignore`.

---

# Decisiones abiertas / congeladas

Cosas diagnosticadas o pendientes que **no hay que cambiar sin que el usuario lo pida**.

### El filtro de dirección de 15m va horas atrasado — DIAGNOSTICADO, sin cambiar
En `entryMode: 'pullback'` (el modo activo en producción) la dirección la fija **una sola
línea**: `fase15.bull ? 1 : -1`. La condición es
`precio > EMA20 && EMA10 > EMA20 && EMA20 subiendo`, y **la EMA20 de 15m arrastra 5 horas de
memoria** (20 barras × 15 min) — incluye el rally de los días previos. Mientras esa EMA siga
subiendo por inercia, las tres condiciones se cumplen aunque el precio caiga.

Reconstruido barra por barra con datos reales del 2026-08-05: la sesión abrió en 7789 y cayó
sin pausa; el filtro sostuvo **BULL** hasta las 11:00 y marcó BEAR recién a las **13:21,
después de 52 puntos de caída**. Las 27 señales de ese día se generaron entre 9:55 y 11:10 —
exactamente la ventana en que decía BULL; en cuanto pasó a "ninguna" a las 11:15 dejaron de
aparecer. El MACD de 15m estaba bajista (hist −3,44) al mismo tiempo, y aun así el score llegó
a ≥80 porque `fase_weinstein` pesa 45 y `macd_cruce_pendiente` solo 15.

⚠️ Con el gate de Crédito/Riesgo ya corregido, **8 se habrían ejecutado, las 8 en contra** — o
sea que ese día el bug de unidades fue lo único que evitó una tanda de trades malos. El gate
roto estaba **tapando** este problema, y arreglarlo lo dejó expuesto.

Las tres opciones sobre la mesa, **ninguna implementada**:
- (a) que el **MACD 15m pueda vetar** cuando contradice a la fase — el cambio más chico, usa
  datos ya calculados, y ese día habría bloqueado las 27;
- (b) exigir que la **sesión acompañe** (precio contra la apertura del día o VWAP), que ataca
  la causa directa: la memoria de 5h arrastrada del día anterior;
- (c) acortar el período de la EMA20 — lo más simple, pero mete ruido y hay que recalibrar.

Decisión del usuario: **solo diagnosticar**, coherente con la norma de congelar cambios.

### El efecto del TP de impulso 1 está sin medir
Subir de 30 a 35% va a bajar algo el % de aciertos a cambio de que los aciertos sean más
grandes. Con 9 casos en ese bucket no hay forma de saber si suma o resta. `tpPctExigido` viaja
congelado en cada ejecución justamente para que el Auditor lo dictamine con muestra.

### Stop dinámico según win rate real (Luis Silva)
`stop_máximo = objetivo / (1/WR − 1)` — con 70% WR el múltiplo de equilibrio es ~2,3× el
objetivo; con 80% sube a 4×; con 90% a 9×. Requiere un win rate **medido** sobre trades reales
y todavía no hay historial suficiente para calibrarlo sin adivinar. El stop sigue siendo por
precio (ruptura de la vela ancla).

### Confirmación de 5m en `fase_weinstein` de Reversión
La "regla de oro" de Luis exige que 15m+5m+2m cuenten la misma historia; hoy solo se valida
15m (+2m indirectamente, vía la dirección ya determinada por precio vs SMA8). **Pendiente de
decidir.**

⚠️ Al tocar esto: la dirección del check (exigir que la fase 15m **coincida** con la reversión
—Fase 2 para alcista, Fase 4 para bajista— no que se **oponga**) es correcta según el material
de Luis. **No cambiarlo a un esquema de oposición sin releer ese contexto primero.** Y se
verificó que el bloqueo por Fase Weinstein **no es arreglable bajando de temporalidad**: en el
caso del 8 de julio, 2m confirmó a las 11:04, 5m a las 11:25, 10m a las 12:20 y 15m a las
13:30 — ninguna llega a tiempo para una entrada de las 10:26. El cuello de botella no es la
fórmula de la fase, es que cualquier promedio de 15 min reacciona demasiado lento para un
rebote en V.

### `earlyExitPct` en 0.6 — DECIDIDO
**Cerrado el 2026-09-10: 0.6 es decisión del usuario.** Historia: 0.9 el 02-ago, 0.6 pedido el
09-ago (`e376fea`, que eliminó la migración que lo devolvía a 0.9 en cada carga). El 13-ago
se lo vio en 0.6 junto con `smaReversion.minScore` en 0 —eso sí fue corrupción, y la causa
raíz nunca se identificó (salió de un `POST /api/spx/config` contra el volumen)— y se lo
anotó como sospechoso por error. No volver a marcarlo.

### DEX en el score
`regimen_institucional` pesa 10 y solo mira el signo del GEX. El framework de Alejandro pide
GEX *y* DEX; los datos de delta ya están en la cadena sin fetch adicional, pero **falta
validar en qué dirección favorece cada régimen** antes de sumarlo al score de un sistema que
ejecuta órdenes reales.

### Detección automática de la orden fantasma del sandbox
Se decidió **no** automatizarla (ej. "si la orden padre lleva horas en `open` con legs
`filled` y sin posición, autopatchear a `pnl: 0`") — caso raro, visto una vez, y el patch
manual alcanzó. Si se repite con frecuencia, ahí sí conviene.

### El spot podía llegar congelado en la apertura — RESUELTO, pero la nota vieja engaña
La observación de 2026-08-05 ("de 9:31 a 9:41 ET Tradier devolvió 7736.52 en 12 llamadas") se
interpretó como un congelamiento de apertura. **No lo era**: era el atraso de ~16 min, que a
las 9:31 muestra premercado, que por definición no se mueve. Resuelto con `precioSPXFresco()`.

### Backtester SPX
`public/index.html`, tab "Backtester SPX", `runBT()`. Corre la lógica de entrada contra 58
días de Yahoo (límite de velas de 2m), con P&L simulado vía Black-Scholes (IV fija 17.5% — no
existen datos históricos de cadena de opciones reales en ningún proveedor).

`BT_WEIGHTS`/`evalDir` es un **proxy legacy simplificado** y **no se mantiene sincronizado**
clave por clave con `SPX_CONFIG_DEFAULTS.weights` desde el rework a "Peso de la Evidencia"
(hardcodea `volumen_spy`/`gex_compatible` porque no tiene esos datos client-side, y no calcula
patrones HL/LH ni Camino A real). Solo importan el `minScore` y que la suma de pesos dé 100,
no la paridad check-por-check con producción.

---

# Desarrollo local

- `npm run dev` — nodemon (recomendado).
- `node server.js` — alternativa sin nodemon si hay problemas.
- `MODO_PRUEBAS=1 node server.js` — sin ciclos periódicos, para probar rutas.
