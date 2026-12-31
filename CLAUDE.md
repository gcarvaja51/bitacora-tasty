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
>
> **Adelgazado otra vez el 2026-12-14** (de 213 mil a 142 mil caracteres, ~66 mil → ~44 mil tokens): las filas largas de
> *Archivos clave*, la Rueda automatizada, los libros de la Demo Tasty, la Reversión de media
> mañana y los gotchas de Tradier pasaron enteros a histórico § *Movido desde CLAUDE.md
> (2026-12-14)*. **Regla: acá va la regla viva en 2–5 líneas; la historia, al histórico.**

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
| `src/tradier_apagado.js` | **Tradier APAGADO desde el 13-dic-2026** (la cuenta sandbox VA6540433 da 401 desde el 1-dic; Guillermo: *"tradier nada"*). `TradierApagado` reemplaza al cliente con la misma forma: cotiza en TastyTrade `/market-data`, velas de Yahoo, posiciones/órdenes/gainloss vacíos, `getBalances` null y **toda orden se rechaza**. En `server.js`, `tradier.apagado` salta todo lo que dependía de Tradier. **La Rueda automatizada queda congelada.** `ejecutor_tasty.MODO_DEFAULT` = `tasty_demo`. Reencender: `TRADIER_ACTIVO=1`. Histórico § Archivos clave — tradier_apagado |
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
| `public/futuros.html` | **Bitácora Futuros** (10-dic-2026): página aparte que **no calcula nada propio**. Cada hoja es un iframe del libro «Futuros fondeo» de la Demo Tasty en modo incrustado (`/tradier.html?incrustado=fondeo&hoja=…`, así los números son los mismos), más Discord data (`/hiro.html`), Prueba de fondeo (`/fondeo.html`), 3 en 1 e IA Análisis (`POST /api/ai-chat-futuros`, solo analiza). Futuros simulados queda en la sombra (solo `/api/libros/filas`). La Bitácora Tasty ya no tiene Discord data ni Prueba de fondeo en el menú (`/#hiro` y `/#fondeo` redirigen). Sin watchlist de futuros. **Botón «↻ Actualizar» (27-dic)** debajo de «Hoy», como el de la Bitácora Opciones: recarga la hoja visible (`actualizarHoja`; 3 en 1 vuelve a pedir sus datos, IA Análisis no se toca). Histórico § Archivos clave — futuros.html |
| `gamma_daemon/` | Proceso local de Node que refresca los muros de Gamma. No se despliega |
| `scripts/pruebas.js` | Batería de pruebas + humo |
| `src/hiro.js` + `public/hiro.html` | **HIRO propio** (2026-11-20): colector dxLink de TastyTrade (solo lectura) de las operaciones 0DTE del SPX con lado agresor → impacto de cobertura acumulado (calls/puts). `/api/hiro`, página `/hiro.html`. Excluye patas de spreads (dxFeed les pone el mismo lado a todas). Apagar con `HIRO_APAGADO=1`. **Sus velas de 1 min del SPX son las de las señales de día de A y B y del gráfico SPX de Discord data**: sin dxLink entran de respaldo por `POST /api/hiro/velas` (28-dic, ver `src/mes.js`) |
| `src/gamma_propia.js` | **Gamma propia 0DTE minuto a minuto** (28-nov, forma de GAMMAlito): GEX por strike (volumen y OI), flip, dominantes, max change y convexidad → `DATA_DIR/gamma_propia/<día>.jsonl`, `GET /api/gamma-propia`, capa Gamma de `/hiro.html` (usa GexBot Classic si tiene ≤ 10 min; si no, este). Al pasar el mouse por una barra: dólares del strike (GEX = gamma × contratos × 100 × S² × 1 %). Ojo: en 0DTE la gamma por volumen va en miles de millones por strike. Solo lee. Apagar `GAMMA_PROPIA_APAGADO=1`. Histórico § Archivos clave — gamma_propia |
| `/api/capturas*` (server.js) | **Capturas originales de Discord** (2026-11-28): solo los días que Guillermo pide se suben comprimidas a JPEG con `gexbot-sombra/subir_capturas.py AAAA-MM-DD` → `DATA_DIR/capturas_discord/<día>/`. La hoja Discord data las muestra (botón 📷 Capturas) junto a la reproducción, y tiene selector de fecha para ver días pasados. No se suben solas: ~1 GB/día en PNG |
| `/api/capas*` + `src/capas_bola8.js` | **Capas de Discord** (20-nov: lo que el PC de Pipe lee del canal de Iron Balls —Bola 8, GexBot, Tradytics, HIRO— y empuja con `POST /api/capas/discord`; `DATA_DIR/capas/<día>.jsonl`). **`POST /api/capas/bola8` (31-dic) completa la curva de la Bola 8 de un informe YA guardado sin ella** (el 29-dic se recuperaron 89 informes del canal y 38 subieron sin curva: sus dos imágenes llegaron cruzadas): busca el registro por su hora (`at` hasta los segundos), exige que sea el mismo informe (sesgo, objetivos y precio), nunca agrega registros ni pisa una curva, con `probar:true` solo cuenta, y antes de escribir guarda `<día>.jsonl.bola8.bak`. `limpiarBola8` es la única forma guardada (la usan los dos POST). El orden de las dos imágenes de un informe NO es fijo: clasificar por contenido (Sonar = un marco de gráfico, paneles = cuatro). Histórico § Discord data — completar la curva de la Bola 8 |
| `src/fondeo_demo.js` + `public/fondeo.html` | **Prueba de fondeo DEMO** (29-nov-2026): evaluación MFFU Rapid EOD 50K simulada con MES sobre la señal de Discord data. **Nombres en pantalla por familia (20-dic, `etiqueta` en `CUENTAS`, `CORTO` de `filas_fondeo.js`/`tradier.html`, `ETQ_CTA` de `hiro.html`; los id internos no cambian)**: padre Pullback de EMAs → A = **PB-15**, B = **PB-15+5**, C = **PB-Manual**; padre CIAR → D1 = **CIAR-5**, D2 = **CIAR-2**, D3 = **CIAR-2 Alinear** (sombra), D4 = **CIAR-2 Filtro**, D1MNQ = **D1 MNQ · CIAR-5**. Se muestran los dos nombres juntos («A · PB-15», «D1 · CIAR-5»). Cuentas **A** (principal), **B** (sombra), **C** (aprobadas por Guillermo / clic maestro, contratos libres), **D1** (id interno `D`, CIAR 5m) y **D2** (CIAR 2m 50×4 con mechas, solo NY; **desde el 17-dic 14:05 ET entra también al alinearse con 15m y en el retroceso a la EMA20 de 2m a favor de 2m+15m**, `cuentaD2.alinear/retroceso/nuevasDesde`, no retroactivo; backtest 1–17 dic +$6.162/64 contra +$3.065/30, peor día −$900 contra −$176; sin filtro de gamma por decisión de Guillermo). **D3** (sombra, desde la sesión del 17-dic; **no aparece en ninguna pantalla, libro ni IA** —`sombra: true` en `CUENTAS`, `info()` la excluye y el simulado de noviembre también—; se lee solo con `GET /api/fondeo-demo/sombra`, decisión de Guillermo): D2 + **entrada al alinearse** (`cuentaD3.alinear`): si el Chandelier de 2m ya va en una dirección y la EMA 10/20 de 15m pasa a coincidir, entra sin esperar otra vuelta. Nació del 16-dic: el 2m dio compra a las 11:42 contra la de 15m, la de 15m giró a las 12:45 y D2 no entró en todo el rally. Backtest 1–16 dic: D3 +$4.341,90 / 38 trades contra D2 +$3.064,80 / 30, pero peor día −$900 contra −$176 (entradas de las 10:00–10:16). D2 no cambia. **D4** (visible, desde la sesión del lunes 21-dic, `cuentaD4`; decisión de Guillermo del sábado 19-dic): D2 tal cual + **reloj 90** (la EMA 10/20 de 5m del MES se cruzó en los últimos 90 min) + **ADX 14 de 5m > 15** (solo velas de 9:30–16:00, encadenadas entre días); la señal que no pasa igual cierra la contraria pero no abre (motivo en `saltadas`). Backtest 2 años (Dukascopy): D2 −$20.572 → D4 +$19.003, 4 semestres positivos; el simulador programado reproduce el estudio exacto (1.307 entradas). D3 sigue en sombra sin cambios. Informe en `01. prueba de fondeo/backtesting/`. **Freno de 2 pérdidas en D2 y D4 (desde la sesión del lunes 28-dic; Guillermo, 27-dic: *"si, prográmalo y súbelo"*, SPX lateral)**: tras 2 operaciones cerradas en pérdida seguidas en el día no abren nada más ese día; lo abierto sigue con su stop y su meta y una ganancia en medio reinicia la cuenta (`frenoPerdidas` en `cuentaD2`/`cuentaD4`, `perdidasSeguidas` en `simularDia`; la saltada dice «freno: 2 pérdidas seguidas»). Semana 21–28 dic con el freno: D2 −$1.071 → −$485, D4 −$688 → −$290; backtest 26-dic de D4 sola: −$6.563 → −$1.414. **D1 MNQ** (visible, id `D1MNQ`, desde la sesión del lunes 28-dic; Guillermo, sábado 26-dic: *"programa solo la D1 en MNQ en cuenta demo a ver como nos va"*): D1 tal cual sobre las velas de 1 min del **MNQ** (Micro Nasdaq) en vez del MES: `instr: 'MNQ'` en `CUENTAS` y `CONFIG.instrumentos.MNQ` ($2 por punto, comisión 1,90, stop fijo 100) encima de `CONFIG` solo para esa cuenta (`cfgInstr`), `cuentaD1MNQ` 3 contratos, mitad +37,5 (2 de 3), resto +75 (los puntos del MES × 5: $600 de riesgo, como 6 MES). Precio, STOP y «Cerrar» con su propio precio (`instrDe`, `velasMes(fecha, instr)`, `ultimoPrecio(fecha, instr)`, sin respaldo del SPX); `vigilarNiveles` compara cada cuenta con la vela de su instrumento. No se dibuja en el gráfico del MES (Discord data y `/mes.html` nombran sus cuentas). Backtest 2 años con este simulador: +$11.485 sin deslizamiento, −$8.318 con $1 por contrato y lado; tabla mes a mes en `BACKTEST_D4MES_D1MNQ_MINUTO_2026-12-26.md` (anexo). **Noche de B desde la sesión del 21-dic (abre domingo 20, 6 pm): solo 6:30–6:55 pm** (`noche.B.excluirDesde`, bloqueo 18:55–09:30; backtest 30-nov→18-dic +2.763 → +3.444, peor día −1.000 → −365). Reglas MFFU estrictas: plano 3:55 pm (medio día 12:55), día de 6 pm a 4:10 pm, drawdown EOD 2.000, consistencia 30 %, 4 días, inactividad 7. Precio = MES (`src/mes.js`). Ventanas: cierran 5 min antes de cada apertura (Asia 9:00 Tokio, Londres 8:00, NY 9:30) y no abren 15 min después de Asia/Londres ni 9:30–10:00 en NY. Parámetros de cada cuenta en `CONFIG` (`reglaAB`, `extraReentrada`, `cuentaC`, `cuentaD`, `cuentaD2`, `noche`, `aperturas`, `topesTodas`). **Toda regla nueva entra con fecha y no es retroactiva.** **Cuenta quemada (regla del 14-dic): autopsia (por qué se quemó) y mejoras el MISMO día, aplicadas de inmediato (excepción a la norma 2); al día siguiente se reinicia** con `POST /api/fondeo-demo/reiniciar {id}` (archiva la vieja en `estado.archivo` y abre una nueva). Todo escrito en `QUEMA_<cuenta>_<fecha>.md` de la carpeta del plan (§ 7b). **Tras la autopsia del 28-dic (A y D2 quemadas; Guillermo: *"si a todo"*)**: **A queda QUEMADA sin reabrir** (la geometría de PB-15 pierde con costos: necesita 68 % de aciertos contra 54 % real y ninguna variante ganó en 2 años de datos de CME). **D2 se reabre con `reiniciar` para la sesión del 29-dic** sin entradas de 11:00 a 11:59 ni desde las 15:00 NY (`cuentaD2.sinEntradas`, `motivoHorario`: la señal que no pasa cierra la contraria y no abre; backtest −$22.462 → −$8.557 con $1 por contrato y lado). **D4: tope diario de pérdida = mín(890, máx(100, ½ del colchón al abrir el día))** desde la sesión del 29-dic (`cuentaD4.topeColchon`; su colchón era $499,10, menos que un stop de 6 MES, $611,40; al tocarlo es pausa, no quema, mientras el colchón pase de $100). **`reiniciar(id)` abre la cuenta nueva en la SESIÓN en curso** (`sesionAhora().dia`) y no en la fecha de calendario: de noche el simulador le repetía el día que la quemó. Autopsias en `01. Pipe\01. prueba de fondeo\Estrategia A (PB-15)\` y `Estrategia D2 (CIAR-2)\`; historia en histórico § *Autopsia de A y D2 (28-dic)*. **Meta alcanzada (16-dic)**: `avisarMetaFondeo` manda un ntfy (prioridad 5) la primera vez que una cuenta visible llega a +$3.000 contando lo abierto (`avisosNtfy.metas`); con eso se hace el informe completo (estrategia, resultados, ajustes con backtest) y un video de ~3 min. **Avisos de entrada de B (19-dic)**: cada entrada de B en la demo manda un ntfy (prioridad 5) «Trade alcista/bajista, bot entrando en señal quince/cinco dos» (voz de hombre que dice «treid», 4 audios; el ntfy va en líneas: «TRADE ALCISTA 🟢» (o «TRADE BAJISTA 🔴») / «Bot entrando en señal 15/2» / «Strike: precio MES» / «hora NY» / «Nota: no genera entrada directa en la cuenta de fondeo», con ñ y tildes (`conTildes`; los demás avisos de fondeo siguen sin ellas)) (`avisarEntradasB`, `avisosNtfy.entradasB`; una de hace más de 10 min se anota sin avisar) y el vigilante del clic maestro lo dice en voz alta en el PC (`voz_bot_b`, `GET /api/fondeo-demo/entradas-b`, audios en `scripts/avisos/`: Windows no trae voz en español; **desde el 27-dic la voz no depende de TradingView**: `voz_bot_b` va al principio de `vuelta()`, antes se callaba con TV sin el puerto 9223 o sin el bróker elegido). Solo aviso: no toca MFFU. Reemplaza la alarma de TradingView de Pullback GC, **detenida** (no borrada) el 19-dic. **Con el activo desde el 28-dic** (Guillermo: *"en las señales también debe decir el activo, MES o MNQ para diferenciar... aplica también para NY"*): título «🔔 TRADE ALCISTA MES 🟢» y audio «Treid alcista en MES, bot entrando en señal quince dos» (los 4 `entrada_*.wav` regrabados igual: es-CO-GonzaloNeural, −18 %, pausa 0,45 s, volumen 1,6). **Señales de noche con voz (28-dic, Guillermo: *"en la sesión de Asia y de Londres me envíe un audio con las señales de 5 min y 15 min, primera señal... similar a lo que pasa en NY"*)**: en Asia (7 pm–3 am NY) y Londres (3–9:30 am) la primera señal de 15 y de 5 min del MES (sin reentradas, maduras ni ventanas de apertura; `src/avisos_noche.js`) manda un ntfy «🔔 SEÑAL ALCISTA MES 🟢 / Primera señal 5/2 · sesión Asia / Precio / hora / Nota» (prioridad 5; una de más de 10 min no se avisa) y el vigilante la dice («Treid alcista en MES, señal cinco dos», `senal_mes_*.wav`): `cicloSenalesNoche` cada 20 s → `senales` (con `reciente`) en `GET /api/fondeo-demo/entradas-b`, `avisosNtfy.senalesNoche`; en el vigilante los audios van en cola (`decir`, un hilo) para que la de 15 y la de 5 del mismo minuto no se corten. ~11–17 por noche. **Desde la noche del 28-dic también las del MNQ** (Guillermo: *"si a todo"*): `cicloSenalesNoche` calcula MES y MNQ por separado (`senalesSesionMes(null, raiz)`; el MNQ sobre sus propias velas, sin SPX ni filtros de A y B), y el ntfy y la voz dicen «MNQ» (`senal_mnq_*.wav`, claves `…|noche|MNQ|…` distintas de las del MES). Un audio nuevo no necesita reiniciar el vigilante (lee `scripts/avisos/` por nombre); la voz de noche del MES sí lo necesitó (reiniciado el 28-dic a las 21:32). `DATA_DIR/fondeo_demo.json`, `/api/fondeo-demo*`. **La fondeada (28-dic, Guillermo: *"revisa bien para ver cómo gestionamos la segunda etapa"* · *"simulemos los retiros también"*)**: al aprobar, el saldo vuelve a $50.000 sin meta, consistencia ni días mínimos (B, fondeada desde el 22-dic). **Retiro simulado** al cierre de cada día desde la sesión del 28-dic: todo lo que pase del colchón de $2.100 si llega a $500, uno por día, 90 % para Guillermo (`CONFIG.retiros`, `cerrarDia`; `resumen` → `retiros`/`retirado`/`retiradoNeto`, `dias[].retiro`); baja el saldo, no el piso (congelado en inicial + 100), y la ganancia de la fondeada se muestra con lo retirado sumado (`/fondeo.html`; la tarjeta del libro muestra el próximo retiro en vez de la meta). **En «Comparación con las mismas reglas» la fondeada va en dos filas** (28-dic, Guillermo: *"para saber que vamos con 63 dólares positivos después del fondeo"*): la fondeada (desde que aprobó) y debajo «↳ evaluación» con la que aprobó; «Tu criterio aporta» sigue con el total (mismo periodo que C) y el reparto entre paréntesis (`fase` en `operaciones`, `esFond`/`esEval`). Solo pantalla. **Tablas de `/fondeo.html` compactas (28-dic, Guillermo: *"que no sea necesario mover nada abajo para ver la última columna"*)**: la fecha va corta (28-dic; la completa al pasar el mouse), la fase abreviada (eval. / fond.) y las notas del día (en curso, quemada, límite, retiro) en una segunda línea chica; si no caben, las etiquetas y el botón STOP bajan debajo del nombre (`.titulo .marcas`). Solo pantalla. **Noticias T1 de 2027 cargadas** (`noticiasT1`: empleo y CPI del BLS, FOMC de la Fed; las minutas son estimadas, confirmarlas): la batería se pone roja 30 días antes de `noticiasT1Hasta`. Plan en `01. Pipe\01. prueba de fondeo\PLAN_PRUEBA_FONDEO.md`. Historia de cada regla y backtests: histórico § Archivos clave — fondeo_demo |
| `src/mffu_real.js` + `public/mffu_real.html` | **Cuenta REAL de MFFU en Tradovate** (20-dic-2026, MFFUEVREOD775382001): hoja «🏦 MFFU real» de la Bitácora Futuros. Solo registro, nunca se mezcla con A/B/C/D. Los datos entran con los CSV de Tradovate (Informes de cuenta → **Desempeño**: operaciones con G/P bruto; **Cash History**: comisiones reales por día) con el botón «Cargar reporte» (`POST /api/mffu-real/cargar`); sin Cash History la comisión se estima en $0,94 por contrato y lado (medida el 20-dic: $22,56 / 24) y sale con ≈. Día de sesión 6 pm → (desde las 18:00 cuenta para el día siguiente). Tablero con saldo, piso EOD (máximo de cierre − 2.000), meta +3.000, consistencia 30 % y días. Una operación repetida no se duplica (id por símbolo, contratos, precios y minuto). ⚠️ El formato de los CSV se armó con el de Tradovate conocido; si un reporte real no se reconoce, ajustar `tipoReporte`/`col`. `GET /api/mffu-real`, `DATA_DIR/mffu_real.json` **Carga automática (21-dic)**: el vigilante del clic maestro lee cada 60 s las ejecuciones de MES de toda pestaña de TV conectada a un bróker que no sea Paper (Tradovate), sin importar el destino PAPER/REAL (`fills_reales`, tipo `fills_real` de `/api/maestro/evento`); `cargarFills` las guarda por id y las empareja FIFO como el reporte Desempeño, con el mismo id de operación (el CSV ya no duplica). **Sin botón ✕ desde el 22-dic** (Guillermo: *"en MFFU no aplica, el reporte es de Tradovate"*): no se quitan operaciones; `POST /api/mffu-real/quitar` responde 410. Lo quitado antes queda en `quitados` (visible en `GET /api/mffu-real`) y no vuelve. Comisión estimada salvo Cash History. **En todas las hojas de la Prueba de fondeo (21-dic)**: sus operaciones van como el grupo **«R · MFFU real»** del libro Futuros fondeo (`filasMffuReal` en `src/filas_fondeo.js`, solo en `/api/libros/filas`), con botón rojo propio y tarjeta en el Dashboard; **no entra en «Todos», ni en el Acumulado de Curvas, ni en el capital/saldo del libro** (`esGrupoReal` en `tradier.html`). **Consistencia (22-dic)**: el letrero dice 🟢 «En camino» si el mejor día ≤ 30 % de la meta ($900) y 🔴 «Alerta: la meta sube a $X» si lo pasa, con el % del mejor día sobre lo ganado en chico (antes decía «no cumple» casi siempre, comparando contra una ganancia todavía chica). Solo pantalla. **Comentarios (23-dic, Guillermo: *"no veo espacio para comentarios de los trades"*)**: columna «Comentario» en Operaciones con 💬, texto y foto (elegida o pegada con Ctrl+V), el mismo sistema de A/B/C (`/api/fondeo-demo/notas`, clave `R|fecha de entrada|HH:MM|lado`, `DATA_DIR/fondeo_notas.json` y `fondeo_fotos/`). **Alerta de inactividad (24-dic, Guillermo: *"genera una alerta de 1 trade cada 7 días"*)**: tarjeta «1 trade cada 7 días» (último trade, días que quedan y fecha límite) y, desde el 4.º día de calendario (hora NY) sin operar, un aviso ámbar arriba del tablero; desde el 6.º, rojo. Se calcula en la página con la fecha del último trade (`inact` en `mffu_real.html`). Solo pantalla. **Gráfico (27-dic, Guillermo: *"haz el gráfico de MFFU REAL similar a los otros gráficos de la prueba de fondeo"*)**: el de `/fondeo.html` (`dibujarCurva`): ganancia acumulada desde $0 en azul con área, piso EOD escalonado con zona roja (el de cada punto es el piso al cierre de esa sesión, como en fondeo; la tabla sigue mostrando el que regía durante la sesión), meta +$3.000, barras del P&L neto por sesión y detalle al pasar el mouse. Solo pantalla. |
| `scripts/clic_maestro.py` + `/api/maestro/*` | **Clic maestro** (10-dic-2026, v216): una entrada de MES en **TradingView** (hoy Paper Trading; **antes de usarlo en MFFU, confirmar que MFFU permite órdenes por programa**) dispara tres patas: la **cuenta C** al precio del fill de TV (etiqueta "TV"), el **vertical 0DTE del SPX** en dry-run (variante ATM, solo 9:31–15:15 ET, sigue aunque se cierre el MES, seguro 15:30) y el bracket de C en TV (stop 20, mitad +5, TP +10). Vigilante en el PC: `python scripts/clic_maestro.py` (CDP puerto 9223, `TRADIER_CLIC_TOKEN` = `CLIC_TOKEN` de Railway, parar con `scripts/clic_maestro.STOP`, log `scripts/clic_maestro.log`). **Un solo TP y un solo SL**: los de TV mandan sobre C y el vertical (cierra cuando el MES toca la línea, `TP_LINEA_TV`/`SL_LINEA_TV`); lo que mueva C va a TV. Con el vigilante vivo (latido < 20 s), aprobar, entrar o **cerrar** desde Discord data / ntfy se ejecuta en TV y es el fill de TV el que registra (`aTV:false` lo evita). La hora de entrada es la del fill (`hora_fill`, `corregirHoraTv`). El CIAR v3 recibe las entradas (vela fucsia) y las señales de Discord data. ⚠️ Paper Trading no acepta `MES1!`: usar el contrato (`MESH2027` hasta marzo, o `MAESTRO_SIMBOLO_ORDEN`). ⚠️ Si TradingView se reabre sin `--remote-debugging-port=9223` el vigilante queda ciego: avisa por ntfy (prioridad 5) a los 2 min; arreglo = reabrir TV con ese parámetro. `MAESTRO_PRUEBA=1` quita topes y ventana (solo para pruebas). **Desde el 16-dic C y TV no se separan**: si C cierra sola (tope, stop, meta) el vigilante cierra TV a los 20 s, y si se agregan contratos a mano en TV, C los suma a la misma operación. **Mitad huérfana (18-dic)**: la limit de la mitad no va atada a la posición; antes de todo cierre que manda el vigilante se cancelan las órdenes sueltas (`cancelar_sueltas`), y si a ≤ 15 s de un cierre aparece una posición del lado de la salida y del tamaño de la mitad, se cierra en TV y no entra a C (`self.huerfana`). Correcciones de un día con fills reales: `CONFIG.correccionesTv` (`fija` = solo la cierra su cierre real). ⚠️ **Sin MES (TastyTrade caído) el vigilante no empareja los cierres de TV**: C deja abiertas operaciones ya cerradas en Tradovate (23-dic, sesión del 24: dos ventas); se corrigen aquí con los fills de `mffu_real`. **Día ya cerrado (24-dic)**: si la corrección llega después del cierre del día, se agrega el día a `REHACER_DIAS` (`fondeo_demo.js`): al arrancar, `rehacerDias` saca ese día (solo si es el último de la cuenta), recalcula saldo, máximo EOD, piso y último trade, y el tick lo vuelve a cerrar con las correcciones; queda en `estado.rehechos` para no repetirse. Primer uso: las tres operaciones de Paper del 24-dic que C no vio (vigilante colgado desde las 10:25). Registro `DATA_DIR/clic_maestro.json`, `GET /api/maestro/estado|registro`, hoja «3 en 1». Pendiente: prueba completa en horario de NY midiendo segundos. **Pestaña con bróker real (20-dic)**: cada pestaña de TradingView tiene su propio bróker; el vigilante elige primero la de MES conectada a un bróker que no sea Paper (Tradovate), luego MES con Paper, y vuelve a elegir cada 30 s (`_buscar`). Antes se quedaba en una pestaña de Paper aunque Guillermo operara en la de Tradovate. **Señales DD con la sesión anterior (19-dic)**: el vigilante manda al CIAR las señales de hoy **y las de la última sesión con señales** (`senales_ayer`, se piden cada 10 min; el fin de semana se ven las del viernes). **Luces de confluencia (17-dic)**: COMPRA (verdes = plataformas alcistas) y VENTA (rojas = bajistas), de `GET /api/semaforo-conf` (`src/semaforo_conf.js`, copia de la regla de la tabla de plataformas de `hiro.html`: si cambia una, cambiar la otra; `vivo` false fuera del horario de NY = apagadas). En TV las dibuja el **CIAR v3 versión 11** (tabla, se ve en el celular): el vigilante escribe cada 30 s `verdes:rojas:hora:vivo` (hora sin «:», p. ej. 16h02) en el campo «Confluencia DD» (`JS_CONF_CIAR`) y guarda el layout. **Solo las dos instancias del MES están en la v11**; las otras pestañas siguen en la v10. El cuadro HTML `JS_CONF` quedó retirado (el vigilante lo borra). Las mismas luces van en el botón Confluencia de Discord data (SPX y MES 24h). **En MES 24h (20-dic)** la fila «Acción precio 5m (MES)» sale de las velas de 5m del MES (`accionPrecioMes`, misma regla EMA 10/20 + cierre) y fuera del horario de NY es la única luz prendida. **Acción de precio = 2 votos (22-dic, Guillermo: *"la acción de precio marcaba 2 semáforos... organízalo de esa manera en MES y en SPX"*)**: la fila pesa 2 (`peso` en `filasTTD`/`sumaVotos` de `hiro.html` y en `src/semaforo_conf.js`) para las luces y el veredicto; las luces van de 0 a 7 (el CIAR dibuja 6: con 7 se ven las 6). El backtest del 18-dic decía que con 2 votos el «a favor» empeoraba (+$52 → +$37 por trade): decisión de Guillermo. **Fuera del horario de NY**, `/api/semaforo-conf` devuelve `soloPrecio` con la acción de precio de 5 min del MES (`accionPrecioMes`, 2 luces) y el vigilante la dibuja en el CIAR con el rótulo «· solo acción precio MES» (antes quedaba todo apagado). **Aviso de cuenta (20-dic)**: junto al selector SPX | MES 24h, Discord data muestra dónde entran las órdenes del clic maestro según `GET /api/maestro/estado` (`pintarCuentaTV`, cada 15 s): 🟢 PAPER, 🔴 REAL · MFFU (cualquier cuenta que no sea Paper) o ⚪ sin vigilante (latido > 60 s). **Botón PAPER / REAL (20-dic)**: clic en el aviso → elegir a qué bróker manda el clic maestro (`POST /api/maestro/destino {destino: paper|real}`, `DATA_DIR/maestro_destino.json`, por defecto `real`; REAL pide un segundo clic; 409 con una operación abierta). El vigilante lo lee cada 5 s (`leer_destino`) y usa solo las pestañas de TV con ese bróker; si no hay ninguna no manda nada y lo avisa (`tipo: 'estado_tv'`, el aviso sale ⚠). Tradovate tiene que estar conectado a mano en una pestaña de MES. **Confirmación rápida (21-dic)**: tras comprar, vender, aprobar o cerrar con el vigilante vivo, Discord data muestra «⏳ Enviando a TV…» y pregunta cada 1 s (máx. 20 s) hasta que cambien los contratos abiertos de C (`seguirTV`); antes la posición tardaba hasta ~20 s en verse (el pedido se recoge en ~2 s y C se registra con el fill a ~5 s, pero la pantalla volvía a preguntar a los 15 s). También arregla que con `enviadoTV` la boleta fallaba al leer `r.decision`. **TP/SL como órdenes reales con Tradovate (21-dic)**: Tradovate en TV no acepta TP/SL sobre la posición (`supportPositionBrackets: false`); `editPositionBrackets` dibujaba líneas sin orden detrás (la venta de 6 MES de las 7:13 pm del 21-dic quedó sin stop real) y al arrastrarlas quedaban en gris. Ahora, si el bróker no lo soporta (`soporta_brackets_posicion`), `poner_salidas` pone una orden **stop** por todos los contratos, la **mitad** límite y el **TP** límite por el resto (`sis.modo = 'ordenes'`, ids `tp_id`/`sl_id`); se arrastran en TV y el vigilante las lee por id; `ajustar_cantidades` corrige el stop/TP cuando se llena la mitad o se agregan contratos; al quedar plano `barrer` cancela la que sobre. Con Paper sigue el bracket de posición. Probado en Paper con `MAESTRO_FORZAR_ORDENES=1`. **Lo que mueve Guillermo en TV manda (21-dic)**: el vigilante movía el stop de TV cada vez que el stop de C seguía al precio y chocaba con el arrastre (la línea quedaba en gris). Si Guillermo mueve el stop o el TP en TV, C lo toma con `fijo` (`p.stopFijo`: deja de seguir el precio) y el vigilante no vuelve a mover ese nivel en esa operación (`sis.sl_mano`/`tp_mano`). La mitad solo se cancela si sigue viva (evita «Failed to cancel order: too late»). **Cuadro OPCIONES en TV (28-dic, Guillermo: *"pongamos: si cierras ya y pongamos un rango"*)**: una sola fila «Si cierras ya  +$30 a +$40» en vez de «P&L ahora» y «Si cierras ya»: el menor es cerrar ya al natural y el mayor a mitad de precio; el cierre real cae entre los dos (`rango_cierre`: verde si los dos ganan, rojo si los dos pierden, amarillo si cruza cero). Solo el vigilante. **El botón «CERRAR OPCIONES» pide dos clics (28-dic, Guillermo: *"hagamos el cambio"*)**: el primero lo pone en «¿CERRAR? clic otra vez» por 5 s y el segundo (desde medio segundo después) cierra; los clics de los primeros 3 s desde que aparece no cuentan. El estado vive en el cuadro (`data-v="2"`; un cuadro de la versión vieja se rehace). Ese día un clic sin querer cerró el vertical a los 9 s de abrir. **Mitad o TP borrados en TV (28-dic, Guillermo: *"borro el tp de mitad de contratos en tv y en discord data siguen apareciendo"*)**: si falta una orden de salida, el vigilante pregunta su estado (`estado_orden`, 1 = cancelada) y se lo quita también a C: la mitad (`quitarMitad` en `ajustar`; Discord data dice «sin mitad»; con Tradovate el TP pasa a cubrir todos, `tp_por_todo`) o el TP (`meta: null`, cuenta como movido a mano); `revisar_borradas`. La mitad que pone en TV es la de C (hacia arriba: con 3 contratos, 2; antes 1). **Cifras de ganancia/pérdida en el gráfico (28-dic)**: con Tradovate el stop, la mitad y el TP son órdenes sueltas y TV no muestra su P&L; el vigilante escribe «MES · SL 3 → −$306» junto a cada una (`etiquetas_mes`, comisión 0,94 por contrato y lado; líneas bloqueadas que no se guardan en la plantilla). Pruebas: `scripts/pruebas_clic_maestro.py` (lo corre `pruebas.js`). Historia, pruebas y versiones del Pine: histórico § Archivos clave — clic maestro |
| `src/mes.js` + `public/mes.html` | **MES minuto a minuto** (1-dic-2026) por dxLink de TastyTrade (contrato vigente; cambio de CME el jueves 8 días antes del vencimiento; dxLink guarda ~6 días) → `DATA_DIR/mes/<CONTRATO>.json`. Día de sesión = el de MFFU (6 pm → 5 pm). La prueba de fondeo se mide con este precio; las señales de día siguen saliendo del SPX. `GET /api/mes` (~370 KB), `GET /api/mes/ultimo` (liviano), `GET /api/mes/historia` (1D/1S/1M), `/mes.html`. Apagar `MES_APAGADO=1`. **Desde el 26-dic también el MNQ** (para la cuenta D1 MNQ): `RAICES = ['MES','MNQ']` en la misma conexión, `contratoDe(dia, raiz)`, `previas(dia, n, raiz)`, `DATA_DIR/mes/MNQH27.json`; `GET /api/mes/ultimo?raiz=MNQ`; `estado().ultimaPorRaiz` (la `ultimaVela` sigue siendo solo la del MES). **Clave de dxLink (27-dic)**: la renovación de cada 12 h pide la clave nueva ANTES de cortar; con TastyTrade caído sigue con la conexión que hay (la clave dura 24 h, se usa hasta 23 h) y reintenta cada 5 min, y si la conexión se cae sola reconecta con la clave anterior (`pedirClave`/`claveParaConectar`/`renovar`; una clave rechazada se descarta). Antes cortaba primero: el 27-dic a las 18:48 ET quedó ciego con TastyTrade caído (503). `/api/mes` dice `claveDe`, nunca la clave. **Respaldo desde Yahoo (27-dic, Guillermo: *"hagámoslo"*)**: `node scripts/mes_respaldo_yahoo.js` (en el PC, oculto) manda cada 60 s las velas de 1 min de `MES=F` y `MNQ=F` de Yahoo por `POST /api/mes/velas` (firma HMAC con `TT_CLIENT_SECRET`) mientras el colector no esté conectado, solo las posteriores a la última que tenía el servidor, y se detiene solo cuando dxLink vuelve (que repone 2 días con las suyas). ⚠️ Yahoo va ~10 min atrasado y sin volumen por minuto. Solo minutos cerrados y en punto: el script no manda el minuto a medio formar, `ingerir` descarta y `mapa` borra al leer toda vela que no cae en minuto exacto (27-dic: entraban 58 de más por serie). Parar: `scripts/mes_respaldo_yahoo.STOP`; log `scripts/mes_respaldo_yahoo.log`. **Desde el 28-dic primero TradingView** (Guillermo: *"ahi los datos estan en linea"*; *"hazlo ya"*): el script lee por CDP (9223, solo lectura) las velas de todo gráfico **a 1 minuto** de MES, MNQ o SPX de las pestañas abiertas (tiempo real) y solo si no hay usa Yahoo. **Siempre prendido desde el 28-dic (tarde)** (Guillermo: *"que no dependa de mi"*): la Tarea `Bitacora_RespaldoVelas` (cada 10 min si se cayó; candado `scripts/mes_respaldo_yahoo.lock`) lo corre con `--vigilar`: pregunta cada minuto `GET /api/mes/ultimo` (`conectado`) y manda velas solo tras 2 min sin colector. Sin gráfico del contrato a 1 minuto (el MES está a 2 y 5), arma las de 1 min leyendo 4 veces por segundo la vela en curso del gráfico del contrato con la resolución más chica (`scripts/velas_muestreo.js`, todo el día, así al caerse ya tiene los minutos); Yahoo solo rellena lo que falte. Con TastyTrade caído abre TradingView si está cerrado; si está abierto sin el puerto lo reinicia solo con C sin abiertas y el PC sin uso hace 10 min, y avisa por ntfy (hay que reconectar Tradovate). ⚠️ **Nunca abrir pestañas ni elegir plantillas de TradingView por programa**: el 28-dic la página «New tab» cargó la plantilla en la pestaña activa y reemplazó la del MES (se perdió Tradovate). También manda el **SPX** de 9:31 a 16:20 a `POST /api/hiro/velas` (TradingView o `^GSPC`): sin dxLink, A y B no tenían señales de día ni Discord data el SPX (`Hiro.ingerirRespaldo`, solo sin conexión; dxLink las pisa al volver; `firmaRespaldo` comparte la firma). Histórico § Archivos clave — mes |
| `src/api_ia.js` | **Fallos de la API de Anthropic del servidor (30-dic-2026)**: el saldo es prepago de la consola (no el plan de Claude) y se agotó el 29-dic sin que nadie se enterara. `clasificar(e)` separa lo del SERVICIO (400 de saldo o de cuenta, 401/403 llave, 404 modelo, 429, 5xx/529, red) de lo de la FOTO (la IA se negó, no era JSON, imagen inválida). `crearAvisador` manda el ntfy: sin saldo/cuenta/llave/modelo **al primer fallo**, límite/caída/red solo si duran más de 15 min, recordatorio cada 4 h únicamente de 7:00 a 22:00 ET y un «✅» al volver; el estado vive en `DATA_DIR/api_ia_avisos.json` (sobrevive a un despliegue). Solo en Railway; `API_IA_AVISO_APAGADO=1` lo calla. Quien lee con IA hace `avisoIA.falla(e, 'origen')` (nunca lanza): el mapa de Pipe, las fotos y los niveles de Alejandro y los rolls de Sigma. Los chats de IA (`/api/ai-*`) no. **Reponer saldo es un pago: lo hace Guillermo** (recarga automática apagada; USD 5 ≈ 2–3 meses con el mapa activo). Histórico § Archivos clave — public/hiro.html modo MES 24h |
| `public/hiro.html` modo **MES 24h** | Selector **SPX \| MES 24h** en Discord data (desde el 3-dic separados: *"sugerencia en SPX y ejecución en MES"*). **SPX**: señales y todo el apoyo de Discord, más las líneas de C traducidas con la base MES−SPX. **MES**: nada del SPX ni de Discord; velas del MES dibujadas restando la base (el eje muestra el precio real), ejecuciones de A/B/C/D, señales de noche, líneas de C arrastrables, boleta de compra/venta (entrada manual), vela de entrada partida en fucsia (etiqueta «C TV» / «C M» sin el precio desde el 22-dic; el precio va en el detalle del mouse; si choca con la etiqueta de una señal de noche, de su vela o de una vecina, se corre hacia afuera hasta quedar libre: `cajasNocheMes`), Volumen y MACD (CM Ult) en un panel aparte, TTD de fases (solo rojo o verde: verde desde fase 2, rojo desde fase 4). ⚠️ El panel inferior le copia el rango al principal **solo si la persona lo está moviendo** (`manoI`); si no, el gráfico salta días atrás. ⚠️ La copia de posición con la franja HIRO va por hora y en un solo sentido. **Eje doble en MES 24h (21-dic)**: el eje muestra «MES · SPX» (en SPX ya era «SPX · MES»; `precioEje`). **Desde el 23-dic también las etiquetas de nivel pegadas al eje** (Bola 8, Put/Call Wall, imanes de GexBot, POC…: `etiquetasNivel`) muestran los dos valores. **MNQ 24h (27-dic, Guillermo: *"dibujemos ese gráfico en discord data también"*)**: tercer botón del selector. Es el modo MES con el Micro Nasdaq a su propio precio (`/api/mes?raiz=MNQ`, sin base ni señales; `/api/mes/historia?raiz=MNQ`; `/api/ttd-fases?mercado=MNQ`): velas, medias, volumen y MACD, POC/VAH/VAL, VWAP, fases, sesiones, noticias y las ejecuciones de **D1 MNQ** (amarillo; casilla «Bot D1 MNQ», marcada por defecto). Sin cuenta C, boleta, semáforo, señales ni niveles del SPX (`esMnq()`; `esMes()` pasó a ser «vista de futuros 24 h», `instr()` da MES o MNQ). El cuadro del MNQ de la cabecera solo se ve en esa vista. **El botón del mercado activo (SPX, MES 24h o MNQ 24h) va relleno en azul** (28-dic, `.seg > button.on`; antes no tenía estilo y los tres se veían iguales). Histórico § Archivos clave — MES 24h |
| Cuenta C · ajustes y exclusiones | **Topes diarios ±$890 en TODAS las cuentas (A, B, C, D1, D2) desde la sesión del lunes 14-dic** (`CONFIG.topesTodas`, manda sobre `topesC` y los de `cuentaD2`): al llegar a −$890 o +$890 contando lo abierto cierran todo y no abren más ese día; reemplaza al límite de $1.000 de MFFU y a los topes anteriores (±950 de C, ±900 de D2, +800 por consistencia). En `/fondeo.html` C va sola arriba y A, B, D en una fila debajo. Comentarios y foto por operación (`GET/POST /api/fondeo-demo/notas`, `DATA_DIR/fondeo_notas.json`, `fondeo_fotos/`). Avisos ntfy de prioridad 5 con Aprobar 6 MES / Rechazar (`avisarSenalesFondeo`, solo Railway, `FONDEO_NTFY_APAGADO=1`). `POST /api/fondeo-demo/decision` acepta `ajustar`, `manual`, `excluir` y `cerrar`; toda decisión es inmediata y TP/mitad/stop se vigilan cada 2 s (`vigilarNiveles`). Señales de **tendencia madura** en gris (`esMaduraTT` en `public/senal_alejandro.js`): C puede aprobarlas, A y B no. Desde el 7-dic el gatillo exige las EMAs de 2m cruzadas a favor (`CRUCE2M_DESDE`, decisión de Guillermo contra el estudio). Historia: histórico § Archivos clave — cuenta C |
| Prueba de fondeo · STOP por cuenta | Botón **⏹ STOP / ▶ Reanudar** por cuenta en `/fondeo.html` (v224, 11-dic): cierra lo abierto de ESA cuenta al precio del clic (motivo «STOP manual») y no abre nada hasta reanudar; con C en STOP tampoco se aprueba ni se entra a mano. `POST /api/fondeo-demo/stop {cuenta, accion}`, `estado.stops`. Decisión manual: no es regla ni retroactiva. **STOP general (23-dic, Guillermo: *"un botón que ponga en stop todas las cuentas... cuando vea que el precio está muy horizontal"*)**: botón «⏹ STOP TODAS las cuentas» / «▶ Reanudar TODAS» arriba de las tarjetas: `POST /api/fondeo-demo/stop {cuenta:'todas', accion}` → `stopTodas` aplica el STOP de cada cuenta visible (no D3 en sombra ni las quemadas; las que ya estaban se saltan). No toca MFFU real. **El STOP ya no cierra lo abierto (24-dic, Guillermo: *"que el stop no cierre las abiertas"*)**: anoche el STOP general cerró la compra de D1 de las 8:45 pm en −$75 y sin él habría tocado la mitad y salido cerca de +$200. Desde ahora el STOP guarda `soloEntradas: true` y solo impide abrir; lo abierto sigue con su stop, mitad y meta (`stopsDe` devuelve `[desde, hasta, precio, cierra]`). Los STOP anteriores conservan su cierre (no retroactivo). **Cierre manual de A/B/D (24-dic, Guillermo: *"cierralas"*)**: `POST /api/fondeo-demo/stop {cuenta, accion:'stop', cerrar:true}` guarda el STOP sin `soloEntradas` y cierra lo abierto de esa cuenta al precio del momento («STOP manual»); un `reanudar` inmediato deja la cuenta operando. **Botón «✕ Cerrar» en la hoja Posiciones (v299)** en cada operación abierta de A/B/D1/D2/D4 del libro Futuros fondeo (`cerrableL`/`lhCerrarCuenta` en `tradier.html`, segundo clic confirma): `POST /api/fondeo-demo/cerrar-cuenta {cuenta}` → `cerrarCuenta` guarda un STOP que cierra y termina en el mismo minuto (`cierreManual: true`), así cierra todo lo abierto de esa cuenta al precio del momento sin dejarla frenada ni tocar un STOP que ya tuviera. C no (su cierre también va a TV); `filaAbierta` lleva `cuenta`. **27-dic: no se dibujaba nunca** — `armarLibros` (`src/informe_diario.js`) rearma cada fila con campos fijos y tiraba `cuenta`; ahora la pasa solo en el libro fondeo (las filas de MFFU real no la llevan). **Sin precio fresco** (TastyTrade caído, velas de Yahoo atrasadas) el cierre se anota con precio null y la operación cierra al abrir la primera vela desde el minuto del clic (ventana de 3 min); el botón dice **«⏳ Cerrando…»** (la hora de la vela va al pasar el mouse) **mientras la operación siga abierta, también al recargar o desde otro equipo** (27-dic, Guillermo: *"pasar la palabra cerrar a cerrando"*): `info().cierres` (cierres manuales de la última media hora, `cierresManuales`) → `filasFondeo` marca `cerrando` en la fila abierta antes del clic → `armarLibros` lo pasa → `cerrandoL`. Pasada la media hora vuelve a «✕ Cerrar». Pruebas en `pruebas.js` (sección cuenta C) |
| `tradingview/pullback_gc.pine` | La señal 15m/2m de `public/senal_alejandro.js` en Pine v6 para el MES 2m, con simulación de la cuenta (15m = A, 5m = B) y alerta solo al entrar o salir. **Si se cambia la regla en `senal_alejandro.js`, hay que cambiarla también acá.** Se pega a mano en TV (script propio "Pullback GC"); la alerta va **sin webhook** y vence el **6-ene-2027** (renovarla). ⚠️ El cuadro de alertas trae por defecto el webhook `/api/spx/webhook` del robot: quitarlo en cada alerta nueva. ⚠️ `pine_new` del MCP puede no abrir un script nuevo y pisar el abierto: crear desde el menú del editor y comprobar "Untitled script". Histórico § Archivos clave — pullback_gc |
| `tradingview/ciar_v3_alejandro.pine` + `ciarg_v3.pine` | **CIAR v3 original de Alejandro**, sin cambios salvo dos bloques al final (vela de entrada TV y Señales Discord data, ver clic maestro). Está en **todas** las pestañas de TV con la configuración de la sesión 3: Chandelier 1 × 2,5 hasta 1h y 22 × 3 desde 2h; sin velas, flechas, triángulos, stops ni sombreado. **Versión 5 (15-dic): bloque «Niveles EMA 10/20 (5m · 15m · 30m)»**: líneas horizontales con el valor de la última vela cerrada de cada temporalidad, 15 velas atrás y 5 adelante, 5m rojo, 15m amarillo, 30m violeta, todas punteadas, etiqueta sin precio (v6, opción «con el precio»), valor en vivo igual a la punta de la curva (v7, opción «Solo velas cerradas»), etiqueta alineada a la derecha y corrida hacia el eje con «Etiquetas: velas a la derecha» (v9; depende del margen derecho de cada gráfico, en MES 5m 23 y 2m 3), con color, tipo y grosor por temporalidad en la configuración; en MES y US500 ya va la v9. **Versión 10 (16-dic): bloque «VWAP» al final** (`in_50`–`in_57`: mostrar, color, grosor, reinicio por sesión/semana/mes, fuente y bandas opcionales); en SPX no dibuja nada porque el índice no tiene volumen. Va en las 6 instancias de SPX, MES y US500. ⚠️ **Al pasar una instancia a otra versión hay que copiar TODO el estado, no solo `inputs` y `styles`**: también `filledAreasStyle` (Guillermo tiene apagados `fill_1`/`fill_2`, el sombreado verde y rojo del Chandelier), `ohlcPlots`, `palettes` y `graphics`, y conservar el `zorder`. El 16-dic se copiaron solo entradas y estilos, reapareció el sombreado y el gráfico quedó «desbaratado» hasta que se apagó a mano. ⚠️ **Nunca devolver a un estudio la lista completa de `getInputValues()`** con `setInputValues`: pasa los colores a número y la rueda de configuración deja de abrir (`e.indexOf is not a function`); escribir solo el campo que cambia (`setInputValues([{id, value}])`). El vigilante lo hacía con «Entradas TV» y «Señales DD» hasta el 15-dic. Tampoco insertar un campo nuevo en medio de un grupo sin revisar que los `in_N` siguientes se corren. Se agrega con `createStudyInserter({type:'pine', pineId:'USER;0337e3a671fa4f179cc58e8c62defb65', pineVersion:'6.0'}).insert()` (sin `pineVersion` TV inserta la de caché). ⚠️ **`gamma_daemon` busca `/CIARG_V\d/` en el SPX y ya no lo encuentra**: si se reenciende no puede escribir los muros. CIARG_V3 sigue guardado (v38, fuente en `ciarg_v3.pine`); el CIARG_V1 del SPX no se tocó. ⚠️ Ocultar un plot = `styles.plot_N.display: 0`; el grosor de una línea con color variable es el de la paleta. Explicación: `01_Sigma\mentoria alejandro\CIAR\Que_hace_el_CIAR_v3.pdf`. Histórico § Archivos clave — CIAR |
| `src/agrupar_trades.js` | **Una entrada = una operación** (8-dic): `agruparPiernas` junta mitad y resto (`parcial`) por `claveOperacion`. Solo presentación y conteo; la simulación y el saldo no cambian (137 piernas → 104 operaciones, mismo total). Lo usan `resumen()` de `fondeo_demo.js`, `filasUs500` y las pantallas |
| `src/filas_fondeo.js` | Las operaciones de A/B/C/D como libro **🏁 Futuros fondeo** de la Demo Tasty: Calendario, Posiciones, Historial, Reportes (KPIs, por día de semana, horarios de sesión de la prueba, R con 1 R = 20 pts × contratos × $5, MFE/MAE), Curvas y Hoy; Dashboard con las barras de cumplimiento de MFFU. Día = día de sesión de MFFU. Filtro de grupo por botones. **Curvas (16-dic, v235)**: estilo de `/fondeo.html` (área, eje en $, barras del día, detalle al pasar el mouse); con «Todos» o varias cuentas, una línea por cuenta + el **Acumulado**; P&L desde cero, color fijo por cuenta (`curvasFuturosL`/`dibujarCurvaLibro` en `tradier.html`, solo libros de futuros; desde el 26-dic el color sale del nombre, `COLOR_GRUPO_L`, y no del orden alfabético: D1 MNQ en amarillo). **D1 MNQ (26-dic)**: la descripción dice «n MNQ» y Reportes mide su R contra 100 pts × $2 (`futuro.k = 5`: al juntarla con las del MES, puntos, MFE y MAE se pasan a puntos del MES). Selector **Acumulado | Por día** (v237, `LH.modoCurva`, `lhModoCurva`): en «Por día» cada línea es el resultado del día de su cuenta y la blanca el total del día, sin barras. Desplegable **«Curvas ▾»** con casillas (Todas, Acumulado y cada cuenta; `menuCurvasL`/`lhMarcarCurva`, v238) para ver todas, una o combinaciones: solo cambia lo que se dibuja (`LH.ocultas`) y las barras suman las cuentas marcadas; KPIs y tabla no cambian. El detalle del mouse sigue a los dos (v239): en «Acumulado» lo acumulado hasta ese día, en «Por día» el resultado del día, solo de las curvas marcadas. Línea punteada verde de la **meta $3.000** de MFFU (v240, como en `/fondeo.html`), solo en «Acumulado»; el detalle del mouse dice cuánto falta o «meta alcanzada». **Capital por cuenta = $2.000 (16-dic, v241)**: el drawdown de MFFU es lo que de verdad se arriesga (Guillermo: *"es como si tuviéramos una cuenta con 2000 dólares"*); `filasFondeo` usa `config.drawdown` como capital (5 cuentas = $10.000, `capitalCuenta`) y Curvas muestra la rentabilidad sobre esa base (KPIs y mouse). En `/fondeo.html` saldo, piso y curva se muestran sobre $2.000 (`aBase`, `rentab`), con la ganancia en %. **Solo pantalla**: la simulación sigue con `saldoInicial` 50.000 y las reglas de MFFU. **Esquema de /fondeo.html en Curvas (v242)**: en «Acumulado» con una sola cuenta (botón o una sola marcada en el desplegable) `dibujarSaldoL` dibuja el gráfico de Prueba de fondeo: ganancia acumulada desde $0 en azul (v243: meta **+$3.000 para todas**, piso EOD escalonado con zona roja que arranca en −$2.000 y sube con el máximo de cierre; un reinicio por quema no se refleja; el saldo sobre $2.000 va en el detalle; `/fondeo.html` igual), barras y detalle con piso y meta. Con varias, el Acumulado va en el azul de fondeo y A pasó a cian. **🧪 Futuros simulados**: noviembre con las reglas de hoy, aparte. Solo presentación: no cambia la simulación. Histórico § Archivos clave — filas_fondeo |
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

### 7. Órdenes zombi del sandbox bloquean señales nuevas (solo si Tradier vuelve)
Con Tradier apagado no aplica. Si se reenciende: las órdenes de prueba quedan `pending` y
cuentan como trade en curso; `cleanupStalePendingOrders` puede recibir `HTTP 400 "order not
available to be canceled"` y el error se pierde. Si dejan de salir señales, revisar
`tradier.getOrders()`. Histórico § gotcha 7.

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

### 11. El sandbox de Tradier rechaza ~6 de cada 10 órdenes (solo si Tradier vuelve)
Apagones de 10–40 min con el mercado abierto, no es nuestro payload. Tradier devuelve fallos
propios bajo HTTP 400 (`esFalloDelBroker()` mira el cuerpo). No se reintenta más fuerte: se
avisa (un ntfy por bloque, `APAGON_BROKER_INICIO/_FIN`, `GET /api/spx/apagon-broker`).
Histórico § Los apagones del sandbox de Tradier.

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

**Filtro de gamma — EN SOMBRA desde el 22-dic-2026** (Guillermo: *"dejemos este esquema en la sombra... no lo ejecutemos todavia"*): regla «solo a favor del régimen» para el Direccional automático (`TENDENCIA`, no el clic ni `BOT_B`): gamma NEGATIVO → solo bajistas, POSITIVO → solo alcistas (`effectiveGex.regime`). **No bloquea**: anota `FILTRO_GAMMA_SOMBRA` en el log y `filtroGamma {regimen, contra, bloquea, modo}` en cada ejecución, para medir si los trades con `contra: true` ganan o pierden. Origen: sobre los 65 trades de la demo (10-nov→21-dic) habría dado −$189 → +$1.271 en 54; los que quita eran 11 (muestra chica). Para que bloquee: `trading.filtroGammaDir.activo = true` (gotchas 1 y 2), solo con el sí de Guillermo.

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

**Velas (22-dic, bug; orden pedido por Guillermo: *"tasty primero"*):** primero las de **TastyTrade por dxLink** (`velas15mSesionTasty`, vía `mes.velasPeriodo('SPX','15m')`, sin la vela en curso; medido el 21-dic: mismo conteo que Yahoo), luego las de Sigma (`velas15mSesionOHLC`, las empuja el gamma_daemon, parado desde el 2-dic) y por último las de Yahoo (`velas15mSesionYahoo`, solo las cerradas de la sesión de hoy). La fuente queda en `lecturaImpulso.velasFuente`. Del 2-dic al 21-dic el impulso no se calculó nunca (*"sin velas de 15m de la sesion en curso"*): sin escalera de TP ni listón de 90.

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

La Demo Tasty (`/tradier.html`, se llama **«Bitácora Opciones»** desde el 10-dic) tiene libros
de $10.000 que **nunca se suman**. Visibles: **Señales Sigma** (`src/libro_senales.js`),
**Robot SPX** (ejecutor `tasty_demo`) e **Iron Balls** (Pipe + Alejandro,
`src/ironballs_demo.js`), más Comparar. Ocultos con `display:none` pero con código y datos:
Entradas Manuales (ahí se guardan los verticales del clic maestro), La Rueda, Futuros fondeo y
Futuros simulados (se ven en la Bitácora Futuros) y **US500 (apagado desde el 9-dic,
`US500_ENCENDIDO=1` lo reenciende)**. **Ocultos de verdad desde el 21-dic** (`data-oculto` en el botón): `marcarLibro` reescribía el `style` de los botones y los volvía a mostrar; Guillermo: *"en bitácora de opciones solo quedan opciones"*. Ninguno manda órdenes: llenan cruzando el spread en la
cadena de TastyTrade + `/orders/dry-run` (comisiones reales).

- **Señales Sigma**: el lector (`ironballs/lector.js`, modo `sigma`, **corre en el PC**: la
  línea USA no puede ir en Vultr) manda el texto a `POST /api/libros/senales/alerta`. Parser
  `src/sigma_senales.js`. 30 min de vida por señal. Emula cuenta **margin** con tope 75 % del
  saldo y llamada de margen. Rolls y ajustes de los profes se replican sobre la misma posición
  (`src/sigma_gestion.js`, varias gestiones por mensaje; sin posición base no se abre nada;
  desde las 10:00 ET). AM/PM de la alerta manda sobre el calendario. Si nuestro cierre sale
  **> 30 % peor** que el del profe, no se cierra: `pendiente_decision` con link por ntfy,
  WhatsApp y correo (Railway bloquea SMTP). Vencimientos al intrínseco desde las 16:05 ET.
  5491125371038 es **Facu Melo**.
  **Llenado con límite al precio del profe (desde el 21-dic, Guillermo: *"no sirve de nada tener una entrada interesante o una
  salida en un momento x si nosotros vamos colgados"*, excepción a la norma 2)**: antes se cruzaba pata por pata (−$7,50 por
  entrada de mediana, −$972 en 45; −$671 solo por cruzar). Ahora entrada y salida esperan hasta 20 min
  (`VENTANA_LIMITE_MIN`) un límite al precio publicado por el combo (`llenadoLimite`: al natural si ya llega, al precio del profe
  si el medio lo alcanza); si no, cruzan como antes (y el cierre >30 % peor sigue pidiendo decisión). `entrada.como` /
  `salida.como` = `natural` | `limite` | `cruce`. No aplica a rolls/ajustes. **Atraso del lector**: los huecos del 16–18-dic
  (91–168 min) fueron el PC dormido (tapa cerrada, eventos Kernel-Power 42) y GOWA lento; un mensaje de horario de mercado
  que llega > 5 min tarde manda un ntfy (máx. uno cada 30 min, `reg.atrasoMin`).
  **Llenado con límite al precio del profe (desde el 21-dic, Guillermo: *"no sirve de nada tener una entrada interesante o una
  salida en un momento x si nosotros vamos colgados"*, excepción a la norma 2)**: antes se cruzaba pata por pata (−$7,50 por
  entrada de mediana, −$972 en 45; −$671 solo por cruzar). Ahora entrada y salida esperan hasta 20 min
  (`VENTANA_LIMITE_MIN`) un límite al precio publicado por el combo (`llenadoLimite`: al natural si ya llega, al precio del profe
  si el medio lo alcanza); si no, cruzan como antes (y el cierre >30 % peor sigue pidiendo decisión). `entrada.como` /
  `salida.como` = `natural` | `limite` | `cruce`. No aplica a rolls/ajustes. **Atraso del lector**: los huecos del 16–18-dic
  (91–168 min) fueron el PC dormido (tapa cerrada, eventos Kernel-Power 42) y GOWA lento; un mensaje de horario de mercado
  que llega > 5 min tarde manda un ntfy (máx. uno cada 30 min, `reg.atrasoMin`).
- **Iron Balls**: ~~spreads de crédito de 5 pts se abren a 10~~ — **desde el 22-dic se copia el ancho del profe**
  (`IRONBALLS_ANCHO_PTS` = 0 por defecto) y **siempre 1 contrato** aunque el profe mande más (las cantidades se dividen por su
  MCD, `cantidadSenal`; la prima por contrato se corrige). Guillermo: *"el spread si lo hacemos igual que ellos, contratos: uno
  solo"*. Desde el 23-nov **ninguna apertura de Pipe entraba**: mandaba 3× y la v1 exigía 1×. **Iron condor, iron butterfly y
  mariposas de ala rota** (3–4 patas, mismo vencimiento) se copian como `p.multi` → `abrirMulti` (riesgo/ganancia máx. al
  vencimiento; rechaza riesgo ilimitado al alza); **sin TP ni stop**: salen con el CLOSED del profe aunque vayan en negativo, o a
  las 15:30 si vencen ese día. La clave de cierre usa strikes únicos (el centro repetido del iron butterfly). Emerson: solo
  publica fotos de resultados (opera en vivo); si manda la captura de OptionStrat entra como Alejandro.
  **Lo que vence OTRO día** (mariposas a 3–38 días) se acepta hasta **60 min** después de publicada (`maxEdadAlertaMinMultiDia`)
  y de **9:30 a 15:55**; las 0DTE siguen en 5 min y 9:31–15:15. El lector lee los grupos de Iron Balls desde las 9:30 (antes
  9:45) y **los dos grupos de Pipe cada 10 s** (antes 2 min; Pipe cierra a veces en 1–3 min). Análisis 20-nov→21-dic: de 15 aperturas de Pipe, 8 se habrían copiado con 1 contrato (+$1.052 según sus cierres), 4
  cerraron en 1–3 min (no copiables), y 3 mariposas multi-día quedaron fuera por edad/ventana (la del 23-nov: +$4.940). Barrido cada 2 min de 9:45 a 16:00 ET. El 10-dic se arregló el parser de patas
  (`Call 7245 (Dec 7, 2026 · SPXW PM)`): desde el ~17-nov no leía ninguna apertura de Pipe.
- **Robot SPX**: desde el 10-dic las hojas leen el libro del demo (`/api/libros/filas`, clave
  `robot`); lo viejo de Tradier queda escondido (`window.DASH_TRADIER_VIEJO`). Reversión,
  Mediodía e Iron Condor pasaron al demo (`trading.ejecutorPorFamilia[FAMILIA] = 'tasty_demo'`,
  `GET/POST /api/robot/ejecutor`), igual que el direccional. Los espejos vencidos se liquidan
  al intrínseco con el cierre oficial del SPX.
- **Bot B (opciones), familia `BOT_B` (desde el martes 22-dic-2026; Guillermo, 21-dic, pregunta por pregunta: *"vamos a tomar el bot b de futuros y vamos a entrar en opciones"*, excepción a la norma 2)**: cada entrada de día de la cuenta B de fondeo (PB-15+5, `entradasB()`) entre **10:00 y 15:00 NY** abre en la demo un vertical **SPX 0DTE**, vendida ATM y comprada a **10 pts**, **1 contrato**; crédito o débito lo elige la Bitácora como en el clic maestro (`processDirectionalEntry` con `soloPreview`). Salida por `checkDirectionalTPSL`: **TP 30 % / stop 70 % de la prima** (crédito `slMult` 1,7; débito `debitTpPct` 30 / `debitSlPct` 70) + seguro 15:30; **no depende de la salida de B en futuros**. Una posición a la vez (las demás quedan `SALTADA`), sin avisos, solo demo (llena cruzando el spread al entrar y al salir + dry-run). No bloquea al Direccional ni este a ella (`hasLocalOpenSPXWPosition`). Ciclo `cicloBotBOpciones` cada 15 s (entradas de ≤ 3 min), decisiones en `DATA_DIR/bot_b_opciones.json` y en el log (`BOT_B_*`), `GET /api/bot-b-opciones`, interruptor `KILL_SWITCH.BOT_B` (`trading.botBOpciones`). Tarjeta propia en el libro Robot SPX.
- **Dashboard común de los libros (29-dic-2026; Guillermo, sobre el de la Bitácora Tasty real: *"toma esa como base y organiza las bitácoras de opciones y de futuros… que sean similares"*; solo pantalla)**: Robot SPX, Señales Sigma, Iron Balls y Futuros fondeo abren con el mismo Dashboard: filtro (Estrategia / Profe / Fuente / Cuenta), 6 tarjetas (Saldo, P&L Hoy, P&L Realizado, Win Rate, Profit Factor, Max Drawdown), Curva de Capital (Bar|Line · Daily|Weekly|Monthly · Acumulado|Periodo), Posiciones Abiertas y Últimas Operaciones; lo propio de cada libro queda debajo (en Robot SPX los interruptores siguen arriba de todo). **Una sola fuente**: `cargarDashboardL(libro)` en `public/tradier.html` lo calcula de `/api/libros/filas` (la de las hojas: no puede contradecirlas) y `/api/libros` (disponible, meta del día), con el filtro compartido `LH.grupos`. El Saldo es siempre el del libro entero; el resto sigue el filtro y, con filtro, la curva es el P&L de lo marcado desde $0; «R · MFFU real» no entra en «Todos». El Dashboard viejo de Robot SPX queda oculto (`#dash-viejo`) con su código. Sin endpoints nuevos. Histórico § Demo Tasty — los libros.
- **«Hoy» por cuenta en los libros de futuros (29-dic-2026; Guillermo: *"en la hoja hoy podamos ver claramente el resultado de cada estrategia en el dia… un total que cuando le de click despliegue las filas de los trades ejecutados en esa estrategia"*; solo pantalla)**: en Futuros fondeo (y el simulado, oculto) la hoja «Hoy» muestra una fila por cuenta con Trades, Ganó, Perdió, Neto del día y Abiertas ahora (con su latente) que **se despliega al tocarla** con sus operaciones, botones «Abrir todas / Cerrar todas» y al pie «Total del día», que cuadra con «P&L Hoy» del Dashboard (mismo «hoy» de Nueva York; «R · MFFU real» solo cuenta si se marca su botón). Lo desplegado se recuerda al repintar (`LH.hoyAbiertas`). `hoyFuturosL(x)` en `public/tradier.html`, de `/api/libros/filas`, sin endpoints nuevos; los libros de opciones conservan su «Hoy» plana. Histórico § Demo Tasty — los libros.
- Excel fuera del repo: `senales-sigma/exportar_excel.py`.

Detalle de cada punto con fechas y casos: histórico § Demo Tasty — los libros.

## Noticias de 3 estrellas — entradas congeladas de T−2 a T+2 (`src/noticias.js`, desde el 23-dic-2026)

Guillermo (22-dic): *"trae las noticias de investing de 3 estrellas... congelamos la entrada 2 minutos antes y hasta 2 minutos despues... para todas las estrategias... ojo, solo noticias 3 estrellas"* (excepción a la norma 2).
- **Fuente**: los `catalizadores` del premercado (calendario de Investing en el Chrome de Guillermo, EE.UU., 3 estrellas, hora ET confirmada). Investing bloquea las consultas automáticas (403/Cloudflare, también a un navegador automatizado): no se piden desde el servidor. `scripts/enviar_premercado.ps1` los manda en `POST /api/premercado` (Tarea `Bitacora_EnviarPremercado`, ahora también a las **08:15** para cubrir las de las 8:30) → `DATA_DIR/noticias/<fecha>.json`. A mano: `POST /api/noticias {fecha, eventos}`. `GET /api/noticias[?fecha=]`. Sin `catalizadores` = «sin calendario» (no congela nada; ntfy a las 9:35 desde el script). Una noticia sin `hora_confirmada` no congela.
- **Lectura temprana (23-dic, Guillermo: *"hagamoslo desde las 7:45 am"*)**: el premercado llega a las 9:05, tarde para las noticias de las 8:30. Tarea `Bitacora_NoticiasTemprano` (lun–vie 7:45, reintentos 8:05 y 8:20) → `scripts/noticias_temprano.ps1`: si el día no está cargado, lanza `claude -p --chrome` con **solo** las herramientas de Chrome permitidas (`--allowedTools mcp__claude-in-chrome__*`) y el prompt fijo `scripts/noticias_temprano_prompt.md` (abre Investing, corre un JS que toma las filas `UnitedStates` con 3 `icon-star-filled` y convierte la cuenta regresiva «45m» a hora), y manda la línea `NOTICIAS {…}` a `POST /api/noticias` con `unir: true`. **El premercado ya no pisa el calendario**: `guardar(..., {unir:true})` conserva las horas cargadas que la carga nueva no trae. Log `datos/noticias_temprano_log.txt`; ntfy si a las 8:20 sigue sin cargar.
- **Regla**: de T−2 a T+2 (`[T−2, T+2)`) **no se abre nada; las salidas siguen**. Lo que cae ahí espera y entra a T+2 si sigue valiendo. No retroactiva (`noticias.DESDE`).
- **Dónde**: Direccional automático (`processDirectionalEntry`, solo `TENDENCIA`), Reversión de apertura, IC 0DTE, Mediodía, Bot B opciones (la entrada queda pendiente; su edad cuenta desde T+2), Señales Sigma (`intentarAbrir` devuelve ESPERA), Iron Balls Pipe y Alejandro (`NOTICIA_ESPERA` + reintento a T+2 con `trasNoticia`; si el profe cerró mientras tanto, `YA_CERRADA`). Futuros A, B, D1–D4 en `simularDia` (`ponerFuenteNoticias`): la señal se corre a T+2 al precio de ese momento; si antes llega la contraria se anula; la contraria del CIAR igual **cierra** en su minuto. **C y MFFU real no se bloquean** (manuales): los botones de Discord data piden un clic más (`pasaNoticia`). Log: etapa `NOTICIA_CONGELA`, una vez por familia y noticia.
- **Discord data**: aviso junto al selector (`noticiaDD`: próxima noticia, «⏸ Entradas congeladas hasta…», «sin calendario») y franja ámbar T−2…T+2 con línea punteada y etiqueta en SPX y MES 24h (`lienzoNoticias`).
- **Línea del strike de GexBot (22-dic)**: en Discord data (solo SPX) una línea punteada **sutil** (1 px, semitransparente, etiqueta «GB 7310» chica) **de lado a lado**, dibujada encima de todo, en el strike de GexBot Classic más cercano al precio (≤ 10 pts), verde/roja según su gamma; se recalcula cada minuto y salta al strike de arriba o abajo cuando el precio lo pasa (`calcStrikeGB`/`lienzoStrikeGB` en `hiro.html`). Guillermo: *"solo la línea de gexbot donde el precio esté cerca"*.
- **Niveles de Alejandro en Discord data (22-dic)** (Guillermo: *"pintemoslos en el grafico...pongamos un label que diga niveles alejandro"*): la foto diaria «Niveles estructurales para el día de hoy» del grupo «Operaciones by Iron Balls» (suele llegar 10–12 h NY, no todos los días) se lee con Claude (`src/niveles_alejandro.js`, `leerFotoNiveles`: cada línea horizontal con su precio del eje y su texto) y sus textos con número («Nivel de control alrededor del 7346», «Atentos al Nivel 7304.10», `nivelesDeTexto`) → `DATA_DIR/niveles_alejandro/<fecha>.json`. Entran por `/api/ironballs/ale` (el lector ahora manda también los textos con niveles); `GET /api/niveles-alejandro?fecha=`, `POST` con la clave de Iron Balls para cargar uno pasado. Si ese día no mandó foto se ven los de su última foto (hasta 7 días, rótulo «(del 21-dic)»). En SPX y MES 24h: línea punteada amarilla suave de lado a lado con el rótulo «Niveles Alejandro · precio · etiqueta» a la izquierda; el Nivel de control en naranja continua con ▲/▼ (`lienzoNivelesAle`). Solo dibujo: no abre ni cierra nada.
- **Mapa institucional de Pipe en Discord data (27-dic)** (Guillermo: *"traducelo a MES tambien y pintemoslo en discord data... ponlo como rutina"*): Pipe lo manda en «Operaciones by Iron Balls» **la víspera** de cada sesión (~19:50–23:30 NY, a veces hasta ~00:50; el domingo para el lunes), como imagen sin texto junto al calendario económico. El lector del PC lo recoge con una fuente aparte (`mapa`: todos los días de 18:00 a 9:30 NY, cada 2 min, fotos de Pipe de hasta 12 h) → `POST /api/ironballs/pipe-mapa` → `src/mapa_pipe.js` lo lee **una vez** con Claude (lo que no es el mapa del SPX se descarta; 3 fallos de la foto = ilegible) y lo guarda por la sesión del título en `DATA_DIR/mapa_pipe/<fecha>.json`. `GET /api/mapa-pipe?fecha=`: el de esa sesión; si no hay, el de la próxima mientras no pasó (la víspera, el gráfico SPX ya lo trae) o el último de hasta 7 días (tenue, con su fecha). **El último que mandó sigue vigente hasta que llegue el siguiente** (28-dic, Guillermo: *"mantengámoslos hasta que él entregue los nuevos niveles"*): pedido para la sesión de hoy o una que viene se dibuja normal y sin la casilla de días anteriores (`vigente` en `estado`), así de noche en MES 24h se ve en Asia. En SPX y MES 24h (`lienzoMapaPipe`): resistencias rojas, soportes verdes, pivotes amarillos, punteado corto; rangos y zona de decisión como franjas; rótulo con SPX y MES (base en vivo; en SPX solo el día en vivo). Solo dibujo. **30-dic (se agotó el saldo de la API de Anthropic y la foto de esa noche se dio por «ilegible» en 6 min)**: un fallo del SERVICIO de la IA (sin saldo, cuenta, llave, límite, caída, red: `clasificar` de `src/api_ia.js`) ya NO es foto ilegible: la deja **pendiente** (`DATA_DIR/mapa_pipe/pendientes/`; el servidor contesta 202 y el lector la da por entregada) y `cicloMapaPipe` la reintenta sola cada 2 min hasta 36 h, de la más vieja a la más nueva; solo 3 fallos de la propia foto la dan por ilegible (con ntfy). ntfy por falla del servicio y «✅» al volver (ver fila `src/api_ia.js`), y **a las 9:00 am de un día de mercado, si no hay mapa de la sesión, ntfy «no llegó» o «sigue sin leerse»** (una vez por día hasta las 11:00; `MAPA_PIPE_AVISO_APAGADO=1` lo calla). El último mapa seguía dibujándose como vigente y por eso nadie lo habría notado. `GET /api/mapa-pipe` trae también `pendientes`. Histórico § Archivos clave — public/hiro.html modo MES 24h.
- **Capa «Niveles» en Discord data (27-dic)** (Guillermo: *"pongamos un icono para incluir o no esas lineas"*): botón junto a Tradytics que prende o apaga los niveles de Alejandro y el mapa de Pipe, con ▾ «Niveles de Alejandro», «Mapa de Pipe» e «Incluir los de días anteriores» (**apagada por defecto**: no se ven los de una foto vieja de Alejandro ni el mapa de una sesión pasada; el mapa de la sesión siguiente sí). Sin botón en MNQ 24h. Para que la barra siga en filas completas, `armarBarra` pasa a 9 columnas cuando un botón quedaría solo en una fila (SPX 17 casillas, MES 9) y estira «Esquema inicial».
- Distinto de `CONFIG.noticiasT1` de `fondeo_demo.js` (regla de MFFU en FONDEADA: cierra lo abierto).

## 2 · Iron Condor (0DTE + 1DTE)

> ### ⛔ El IC 1DTE está APAGADO desde el 22-dic-2026 (decisión de Guillermo del 21-dic)
> *"si, apágalo"* · *"y guarda toda la informacion, que no aparezca en la bitacora"*. 24 trades con la cadena real: −$1.170
> (14 TP sumaron +$86, unos +$6 cada uno tras comisiones; 8 cierres de las 10:30 −$1.288). `checkIronCondor` no abre el 1DTE
> salvo `trading.ironCondor.apagado1DTE === false` (etapa `IC_1DTE_APAGADO`, una vez por día). Sus trades **no se borran**
> (`tradier_executions.json` y el espejo intactos) pero `sinIc1dte()` los saca del libro Robot SPX (filas, saldo y
> `porEstrategia`). Copia completa en `estrategias automatizadas/03_neutral/ic_1dte_apagado_2026-12-21/`. El 0DTE no cambia.
> Lo de abajo describe cómo funcionaba.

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
| **Instrumento** | Credit spread 0DTE, `smaReversion.targetDelta` 0,50, **ancho 15** (`apertura.spreadWidth`, desde el 22-dic; antes heredaba el 10 de `smaReversion.spreadWidth`), 1 contrato |
| **Gatillo en 1m (desde el 22-dic)** | `apertura.gatilloTfMin: 1`: la primera vela de **1 minuto** cerrada que rompe a la anterior, con el alejamiento medido en las últimas 10 velas de 1m (= 5 de 2m) contra la EMA10 de 2m; el objetivo sigue siendo la EMA10 de 2m. Velas de 1m de Yahoo (`velasApertura().v1`); sin ellas no entra. Decisión de Guillermo del 21-dic (*"programala ya, que empiece manana"*, excepción a la norma 2). Backtest 24-nov→21-dic (11 días, Black-Scholes con el VIX): gatillo 2m +$206 → 1m +$520; ancho 10 → 15 en 2m (14-ago→21-dic, 28 trades) +$299 → +$546. La salida a +$55 se descartó (cortaba las ganadoras). Scripts y datos en `gap_apertura_ema10_2m/backtest_2026-12-21/` |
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

En sombra desde el 28-sep (`smaReversion.tradierAutoExecute: false`): evalúa y registra
señales (`SIGNAL_BUILT`) sin mandar órdenes. Usa **SMA simples**, no EMA. Regla: **5 minutos
decide, 2 minutos afina**; el stop se valida en 5m (`stopTimeframe` en cada ejecución). La
salida va por **precio del SPX**, no por % de crédito (TP al tocar la SMA8, SL en el extremo,
time stop) en `checkAlejamientoSMATPSL`; por eso `checkDirectionalTPSL` excluye
`strategyFamily === 'REVERSION'`. Sizing `sizeContractsByRisk` con piso de 1 contrato. El GEX
pesa 0. Los parámetros vigentes están en el bloque de abajo. Calibración completa: histórico
§ Alejamiento de SMA y § 3b · Reversión de media mañana.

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
apertura.gatilloTfMin: 1
apertura.spreadWidth: 15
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

> **v2 desde el martes 22-dic-2026** (Guillermo, 21-dic: *"si, cámbiala desde mañana"*; excepción a la norma 2). El MVS de Sigma no se guarda desde el 1-dic y la v1 no abría (`MEDIODIA_SIN_MVS` todos los días). Ahora: **centro ATM** (precio a las 12:30 redondeado a 5, `centroAtm`), **alas 20**, y **solo entra si el strike dominante de la gamma propia 0DTE** (Discord data, `gammaPropia.serie`, el de `dom` más cercano al precio, mediana 12:00–12:30) **está a ≤ 10 pts del precio** (`filtroDominante`; sin lecturas no entra; etapa `MEDIODIA_FILTRO_DOMINANTE`, una vez por día). Salida sin cambios (TP 20 % o 15:30, sin stop). Huella `mediodia-v2`. Backtest con la cadena real de la sombra IB ATM (12:30, alas 20): 60 días sin filtro −$1.346 (alas 15: −$3.001); 30-nov→21-dic con el filtro: 9 trades, 78 %, +$1.186 contra 7 trades −$996 los días que no pasa. Muestra chica: se junta en la demo. Como **centro**, ningún strike de Discord data (dominante, Bola 8, imanes de GexBot, flip) le ganó al ATM. Scripts en `estrategias automatizadas/IB mediodia/backtest_2026-12-21/`. Lo de abajo describe la v1.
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

# Rueda Automatizada (Tradier) — CONGELADA desde el 13-dic-2026

Con Tradier apagado (fila `src/tradier_apagado.js`) sus 5 monitores retornan: sus 8 ciclos
`filled` viven en el sandbox muerto y con la cuenta vacía se habrían marcado huérfanos.
Ciclo CSP → asignación → Covered Call en `src/wheel_trading.js`, registro en
`wheel_trading_executions.json` (distinto de la Rueda manual).

**Antes de reencenderla, leer entero histórico § Rueda Automatizada (Tradier)**: diseño de
las 4 fases, fair value, piso de prima y, sobre todo, los guards del loop de re-adopción que
mandó **21 órdenes reales por UNA posición** (2026-08-05). Reglas que siguen vivas:
`strike > costBasis` siempre en la Covered Call, nunca se paga por rolar (norma 6) y un ROLL
no es un cierre (norma 5).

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

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `graphify def NAME`, `graphify callers NAME` / `graphify callees NAME` (add `--depth 3` for callers of callers), `graphify chain FROM TO`, `graphify importers FILE`, `graphify tests NAME`, or `graphify outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `graphify query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
