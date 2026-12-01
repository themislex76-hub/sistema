@echo off
cd /d "%~dp0"
echo Se abre la ventana del robot con la sesion guardada. El robot NO hace nada: usted abre a mano un expediente.
echo Al terminar CIERRE la ventana del portal (se abre la siguiente cuenta). Esta ventana negra se cierra al final.
set /p EDOMEX_CUENTA=Escriba parte del nombre de la cuenta (ej. Lindsay) o solo Enter para todas: 
node edomex_tribunal.js --ver >> robot.log 2>&1
echo.
echo LISTO. Ya puede cerrar esta ventana negra.
pause
