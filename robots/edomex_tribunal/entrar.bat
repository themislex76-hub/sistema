@echo off
cd /d "%~dp0"
echo Se va a abrir la ventana del Tribunal Electronico de Edomex.
echo 1) Entre con su usuario, contrasena y "No soy un robot".
echo 2) Despues el robot baja solo las promociones nuevas: NO cierre la ventana del portal hasta que se cierre sola.
node edomex_tribunal.js --entrar >> robot.log 2>&1
echo LISTO. Ya puede cerrar esta ventana negra.
pause
