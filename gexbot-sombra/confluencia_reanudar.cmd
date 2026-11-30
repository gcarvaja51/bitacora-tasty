@echo off
REM 30-nov: relanza SOLO el lector (confluencia --continuo) a mitad de jornada, sin volver a abrir el barrido de Discord,
REM y deja los mismos pasos de cierre que confluencia_diaria.cmd. Usar tras matar el cmd diario y su python --continuo.
cd /d "%~dp0"
echo [%DATE% %TIME%] Reanudar lector (sin barrido) >> "%~dp0confluencia_tarea.log"
python confluencia.py --continuo >> "%~dp0confluencia_tarea.log" 2>&1
echo [%DATE% %TIME%] Fin (codigo %ERRORLEVEL%) >> "%~dp0confluencia_tarea.log"
python confluencia.py --limpiar-capturador >> "%~dp0confluencia_tarea.log" 2>&1
node volcado_discord.mjs >> "%~dp0confluencia_tarea.log" 2>&1
python rellenar_huecos.py >> "%~dp0confluencia_tarea.log" 2>&1
python guardar_historicos.py >> "%~dp0confluencia_tarea.log" 2>&1
python archivar_mega.py >> "%~dp0confluencia_tarea.log" 2>&1
