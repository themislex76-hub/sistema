@echo off
cd /d "%~dp0"
echo Se va a abrir la ventana del Tribunal Electronico de Edomex.
echo 1) Se abre una ventana por cada abogado cuya sesion vencio. El robot llena solo usuario y contrasena; usted palomea "No soy un robot" y da clic en INICIAR SESION.
echo 2) Despues el robot baja solo las promociones nuevas: NO cierre la ventana del portal hasta que se cierre sola.
node edomex_tribunal.js --entrar >> robot.log 2>&1
echo.
echo ---- Ultimas lineas de robot.log ----
powershell -NoProfile -Command "Get-Content robot.log -Tail 20"
echo.
echo LISTO. Ya puede cerrar esta ventana negra.
pause
