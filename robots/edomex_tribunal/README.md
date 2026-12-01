# Robot del Tribunal Electrónico — Estado de México (promociones)

Baja las **promociones de las partes** del "Árbol" de cada expediente laboral
monitoreado en `tribunalelectronico.pjedomex.gob.mx` y las guarda en
Documentos como "Promoción (de las partes)". Los **acuerdos** los sigue
bajando el robot de correo (`robots/edomex_correo`), sin cambios.

## Por qué hay que entrar a mano de vez en cuando
El portal pide "No soy un robot" al entrar. **El robot NO lo brinca** (pondría
en riesgo la cuenta). Se entra una vez con `entrar.bat` y el robot usa esa
sesión en cada corrida. Cuando el portal la vence, llega un aviso al celular
("Edomex: volver a entrar al Tribunal Electrónico") y basta con volver a abrir
`entrar.bat`. El robot anota cuántas horas duró cada sesión (en `robot.log`).

La contraseña **no se guarda**: solo la sesión (`sesion_guardada.json` y la
carpeta `perfil_navegador`). No compartas esos archivos.

## Instalación (una sola vez)
1. Crea la carpeta `C:\Users\Ruben\Desktop\ROBOTS\EDOMEX_TRIBUNAL` y copia ahí
   los archivos de este robot.
2. Copia el `config.js` de la carpeta del robot de correo de Edomex (es la misma llave).
3. En esa carpeta: `npm install`
4. Abre `entrar.bat`, entra al portal y espera el mensaje LISTO.
5. Pruébalo: `run_diario.bat` y revisa `robot.log`.

## Si algo falla
Cada paso deja una línea en `robot.log` y una captura `debug_edomex_*.png` en
esta carpeta. Manda ambas.
