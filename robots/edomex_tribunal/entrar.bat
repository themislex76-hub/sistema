@echo off
cd /d "%~dp0"
echo Se va a abrir la ventana del Tribunal Electronico de Edomex.
echo Entre con su usuario, contrasena y "No soy un robot". Cuando vea el Inicio del portal, espere el mensaje LISTO.
node edomex_tribunal.js --entrar >> robot.log 2>&1
echo LISTO. Ya puede cerrar esta ventana negra.
pause
