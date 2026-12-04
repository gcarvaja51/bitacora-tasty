@echo off
REM 30-nov-2026: igual que start.bat pero con la ventana de Sigma VISIBLE (SIGMA_HEADFUL=1), para iniciar sesion a mano
REM cuando la sesion del perfil vence. Mientras el daemon siga vivo, la sesion se mantiene.
set SIGMA_HEADFUL=1
call "%~dp0start.bat"
