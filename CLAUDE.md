# Notas operativas — sistema (Expertos Laborales)

Versión compacta (27 nov 2026). El historial completo, con cada bug y cada vuelta de diagnóstico,
está en `docs/CLAUDE_historial.md`. Ese archivo NO se carga solo: búscalo con `grep` cuando
necesites saber por qué se hizo algo. **Agrega aquí solo lo vigente: decisiones, pendientes y reglas.
La historia detallada va al final de `docs/CLAUDE_historial.md`.**

## 1. Cómo trabajar con el usuario (Lic. Rubén Buerhend) — LEER PRIMERO
- **Explica primero, cambia después.** Antes de tocar código, di qué encontraste, qué propones y
  espera su OK. Se molesta si se cambia código sin preguntar.
- **La prioridad del bot es VENDER** (asesoría $499), sin dar información legal incorrecta.
- Todo con la **LFT vigente** a la fecha (texto oficial en la tabla `lft_articulos`, DOF 14-05-2026).
  Jurisprudencia solo de la SCJN. Nunca inventar; si algo no se entiende, preguntar.
- Habla en español, sencillo y corto. Él no es programador.
- Si un caso real deja un criterio jurídico nuevo, pregúntale al Lic. antes de fijarlo.
- Para revisar una conversación del bot: identifica el error o la venta perdida, propón el arreglo
  (prompt o candado en código), espera el OK, implementa, corre las pruebas, commit, anota aquí y
  manda el zip.

## 2. Flujo de despliegue
- No hay SSH ni acceso al servidor en vivo. Sistema en vivo: `https://sistema.expertoslaborales.com/sistema/`
  (base `c1361311_exp`, hosting Ferozo/cPanel). Ninguna sesión tiene credenciales de Administrador:
  para datos en vivo, darle SQL para phpMyAdmin o pedirle que copie/pegue lo que ve.
- Código: editar → `php -l` / `node --check` → pruebas → commit/push a TU rama → mandar SOLO los
  archivos tocados en un `.zip` con la ruta relativa (`api/ia_helpers.php`, `assets/app.js`) →
  él los sube por el Administrador de archivos de cPanel. Borra el zip/carpeta de entrega y no lo
  commitees. Los `.js` (app.js, sw.js, robots) SIEMPRE en zip.
- Si tocas `assets/app.js`: sube `app.js?v=N` en `index.html` y `CACHE_NAME`/`app.js?v=N` en `sw.js`
  (hoy `app.js?v=204` (19-dic, cifra del live sin cortarse), `style.css?v=17`, `sw.js ela-shell-v129`; 6-dic: "Cargando" en AZUL CLARO con letras y 3 puntitos brincando en ola, decisión del Lic., clase `.cargando-ola`; SUBIDO 6-dic). Manda los 3 archivos.
- Base de datos: dar el SQL; él lo corre en phpMyAdmin. **Última migración corrida: 076; antes 075
  (`calculos_liquidacion.tercer_seguimiento_en`, 25 nov 2026). 076 (`expedientes.representamos`) corrida 28-nov.
  077 (`expediente_pendientes.ia_revisado_en`) corrida 28-nov. 078 (`ia_terminos_revisado_en` en avisos_boletin y
  expediente_documentos) corrida 28-nov. 079 (`ia_fecha_acuerdo`) corrida 28-nov.
  080 (`categoria` 'promocion' en expediente_documentos) corrida 30-nov.
  081 (`recordatorios_pago_cliente`) corrida 1-dic (2o intento, en c1361311_exp). 082 (`hora` en expediente_pagos y
  expediente_pendientes) corrida 3-dic. 083 (`citas_asesoria.atendida_en/constancia_enviada_en`) corrida 5-dic. 084 (`no_contesto_en`, `constancia_respuesta*`) corrida 5-dic. **085 (`datos_iniciales_ia`: campos del cliente, categoría `datos_cliente`, `ia_datos_*`, tabla
  `expediente_datos_diferencias`) CORRIDA 6-dic (zip de alta con IA SUBIDO 6-dic). 086 (`expedientes.amparo_instancias`) CORRIDA 6-dic. 087 (`dias_inhabiles.ambito` + 'asesorias') CORRIDA 11-dic. Siguiente libre: 088.**
- Pruebas: `php scripts/pruebas_bot.php` antes de mandar CUALQUIER cambio del bot (672 casos hoy).
  `node scripts/verificar_tags.js` si tocas `mergeTags()`, `calcularJornada()`, Rescisión Art. 51
  o tags de demanda.
- Crons: viven en Ferozo → Tareas programadas. "Lo probé a mano" NO es "está dado de alta"; si un
  cron nuevo hace falta, pídele que lo agregue y confirma con la lista completa.

## 3. Varias conversaciones, varias ramas (IMPORTANTE)
- Ramas: `claude/hola-i5mb6q` ("sistema y bot completo", rama por defecto), `claude/labor-advisory-bot-tiktok-wqsmim`
  ("Bot"), `claude/magical-albattani-ephif7` ("chats"), `claude/vibrant-lamport-cn8qp1` ("negocio"), `claude/elegant-meitner-h834jh` ("revisión bot 28-nov", 29-nov),
  `claude/happy-noether-f2agbg` ("revisión bot 30-nov", 1-dic), `claude/hopeful-carson-ocy53z` ("cursos", promoción 28-nov), `claude/pensive-darwin-4v1l2a` ("búsqueda IA y sin movimiento",
  29-nov; tiene fusionadas TODAS las ramas al 29-nov). `claude/sweet-cori-fo5r4a` ("robots Edomex, acuerdos del día, rechazos IA", 1-dic). `claude/elegant-clarke-4i0m4e` ("revisión bot 1-dic, hora de audiencias, finiquito", 2-dic; tiene fusionadas TODAS las ramas al 2-dic). `claude/fervent-goodall-gz1ira` ("subida en pedazos, apartan y no pagan, permisos de socios, llave de Google", 12/13-dic; tiene fusionadas TODAS las ramas al 13-dic).
  Una conversación nueva tendrá su propia rama.
- Antes de empezar y **siempre antes de mandar `api/ia_helpers.php` o `assets/app.js`**:
  `git fetch origin` y fusiona las otras ramas (`git merge --no-commit --no-ff origin/<rama>`,
  revisa, confirma). Si hay conflicto real, avísale; no elijas a ciegas. Ya pasó que un zip dejó
  el servidor sin el trabajo de otra rama.
- Al terminar: commit/push a tu rama y actualiza este archivo (corto).

## 4. Diagnósticos baratos (revisar ANTES de sospechar un bug nuevo)
- Algo "se guarda sin error pero no queda" → archivo PHP viejo en el servidor (ej. `EDITABLE_CAMPOS`
  de `expediente_helpers.php`). Pedir que lo vuelva a subir.
- Un cron "no hace nada" → migración que dice "corrida" pero no llegó a la base, o el cron nunca se
  dio de alta. Para ver el error real: `display_errors` temporal solo en ese script.
- Un robot dejó de avisar → revisar que exista su `run_diario.bat` en la carpeta local y
  `schtasks /query /tn "<nombre>" /v /fo list` ("Último resultado" 0 = bien).
- Un cron da HTTP 500 sin `error_log` → subir un archivo temporal que lo envuelva con display_errors
  (código en `docs/CLAUDE_historial.md`, 28-nov), abrirlo, ver el error y borrarlo del servidor.
- MySQL del servidor NO soporta funciones de ventana (`LAG() OVER`).
- Con `PDO::ATTR_EMULATE_PREPARES=false` no se puede repetir el mismo placeholder (`:aid` dos veces).
- UPDATE a un ENUM con warning "Datos truncados" = falta el ALTER que agrega el valor.
- El usuario a veces corre SQL en la base equivocada (hay otra de Control de Expedientes): confirmar `c1361311_exp`.

## 5. Bot de WhatsApp
**Archivos:** `api/ia_helpers.php` (prompt `IA_SYSTEM_PROMPT`, herramientas `IA_TOOLS`, ciclo
`ia_responder_whatsapp()`, candados), `api/whatsapp_procesar.php`, `api/whatsapp_helpers.php`,
`api/liquidacion_calculadora.php`, `api/mercadopago_helpers.php`, `api/citas_helpers.php`,
`api/lft_helpers.php`.
**Modelo:** `IA_MODELO_BOT = 'claude-sonnet-5'` sin razonamiento (`IA_MODELO_BOT_ESFUERZO = null`).
Del 17 al 26-nov se probó Sonnet 5.5 con razonamiento y coincidió con la caída de ventas; se regresó.

**Productos y precios**
- Asesoría telefónica 1 h con el Lic. Rubén Buerhend: **$499**, siempre el precio vigente (nunca respetar
  $299/$399 viejos; explicar que subió en oct-2026). Disponibilidad L-V 11:00-18:00; se vende hasta 1 h antes (3-dic). Link de Mercado
  Pago con 60 min para pagar (desde 2-dic; `CITAS_HOLD_MINUTOS`). Solo tarjeta o saldo MP.
- Documento membretado del cálculo: **$49**. Correcciones gratis 30 días a la misma persona
  (el bot escala y el abogado lo manda con `api/debug_enviar_pdf_calculo.php`; sin `&enviar=1` es
  vista previa; `&aguinaldo_dias=30` para aguinaldo pactado). Para OTRA persona, `para_otra_persona=true`.
  Frase de venta: sirve para saber exactamente cuánto le toca ("más difícil que le ofrezcan menos").
- Cursos: el bot NUNCA manda la página de Netlify; el único link es el de pago de
  `confirmar_compra_curso`. Procesal y Amparo NO traen formatos; solo Actas Administrativas (6 formatos).
  Quien paga en Netlify no recibe acceso automático: se manda a mano
  (`https://thriving-madeleine-5fe918.netlify.app/?llave=<id del pago>&pago=ok`).
- **Promoción de cursos (desde 28-nov-2026, decisión del Lic.)**: compra 1 ($299) y se le regalan los
  otros 2. NO retroactiva. Los regalos son accesos fijos en `api/cursos_regalo_accesos.php` (SOLO en el
  servidor, en .gitignore; el repo es público). Si falta ese archivo, el cliente recibe su curso y al
  abogado le llega push URGENTE para mandarle los 2 a mano. **Para mandarlos a mano:** los 3 accesos están
  escritos en la conversación de WhatsApp de 5215522438832 (José Antonio Tinoco, 28-nov, regalo por el link
  equivocado de Netlify); también en el archivo del servidor. Nunca ponerlos en el repo. Apagar: `CURSOS_PROMO_REGALO_ACTIVA = false`
  en `mercadopago_helpers.php`. Prueba de 3 semanas: si pagan menos de 6 de cada 10 que reciben link,
  cambiar al paquete de los 3 a $399 (idea del Lic., commit 9c76331 como borrador).
- **Curso Procesal (Netlify thriving-madeleine, 3-dic, decisión del Lic.):** su `index.html` ya NO verifica el pago: abre con CUALQUIER
  `?llave=` o `?payment_id=` y lo recuerda en localStorage (arreglo porque nadie podía entrar). Así se queda: prioridad = que ningún
  cliente pierda acceso; la página no la ve el público (solo llega quien recibe el link). NO ponerle verificación sin el Lic.
  3-dic: quitado "+20 Formatos" (decisión del Lic.: no hay formatos), módulo 9 y contador "de 9" corregidos. También quitados "2025" de la portada
  y "última reforma DOF 21/feb/2025" (dice solo "LFT vigente", para no cambiarlo cada reforma).
  Bienvenida de adentro: 9 módulos, 59 temas, "1 Caso real" (decisión del Lic.: 1 caso real en portada y adentro).
  3-dic (pedido del Lic.): versión nueva entregada (no está en el repo): botón "Comprar por WhatsApp" abre el bot (wa.me/525652736263,
  así el pago genera el acceso solo y entra la promoción), "¿Ya pagaste?" manda a WhatsApp (antes correo), no borra la llave de la
  dirección y sessionStorage en try (modo privado). Acceso igual: cualquier llave. Probado en Chromium.
- El despacho SÍ asesora empresas/patrones.

**Criterios del despacho ya decididos (no reabrir sin el Lic.)**
- **Cierre de venta (28-nov, "la prioridad es vender"):** "sí / me interesa / ahorita le confirmo / el martes la
  contrato" = dar horarios en ese mismo mensaje (con `fecha_preferida` si dijo un día); nunca "avísame cuando
  quieras". Caso real (despido, adeudo, rescisión, conciliación próxima) = ofrecer la asesoría a más tardar con
  el estimado. "Hoy no tengo dinero" = horarios del día en que lo tenga, nunca "no apartes". Rescisión: tono
  directo + UNA frase "si se acredita la causa ante el Tribunal; la estrategia la define el Lic. Rubén".
- Solo Apartado A / LFT. Entidades públicas: A si el decreto dice A, o si dice B pero hay contrato
  colectivo vigente que dice A. Gobiernos estatales/municipales: no se atienden.
- **Se salió sin rescisión (2-dic):** si no cumple Arts. 51/52, el bot pregunta "¿renunciaste o solo dejaste de ir?". Renunció →
  calculadora `renuncia` (prima de antigüedad solo 15+ años). Dejó de ir → `despido` tipo `justificado` (finiquito + prima de
  antigüedad, Art. 162-III), en condicional (Art. 47-X). Nunca 3 meses ni 20 días; ofrecer la asesoría en el mismo mensaje.
- **La asesoría es LLAMADA TELEFÓNICA (2-dic):** nunca decir "llamada/número de WhatsApp" ni "videollamada" en mensajes al cliente
  (la gente cree que es videollamada); decir "te llama a este mismo número". Candado `[error_fijo:llamada_whatsapp]`. Aplicarlo a
  cualquier texto nuevo (mensajes automáticos, plantillas, páginas).
- Despido: los 20 días por año NUNCA se suman (ni de confianza); solo en rescisión Art. 52.
  Ser "de confianza" no es ventaja (riesgo Art. 185).
- Salario semanal ÷ 7 si trabaja 4+ días; menos de 4 días, salario por día trabajado (Art. 89).
- Salario menor al mínimo: se calcula con el mínimo de la zona; la diferencia se reclama aparte.
- Vacaciones de años anteriores: preguntar por TODOS los años, pasar la SUMA (la calculadora quita
  prescritos); se pagan con el salario ACTUAL. Prima de antigüedad: tope con el salario mínimo de la
  FECHA DEL DESPIDO (Arts. 162 y 486); zona libre frontera norte solo en el bot.
- Bonos anuales ÷ 365 al salario diario. Ingreso variable: Art. 89.
- Salarios caídos (Art. 48): tope 12 meses; después, interés SIMPLE 2% mensual sobre 15 meses de salario
  (decisión del Lic. 29-nov, SUBIDO; el bot SÍ da la cifra con `calcular_salarios_caidos`). `app.js` del sistema también simple (v=169).
- Conciliación PAUSA el plazo; tras la constancia corre lo que quedaba. Plazo de despido: 2 meses
  (Art. 518), siempre con `calcular_plazo_demanda`, nunca "60 días" a mano.
- **Horas extra (1-dic, método del Lic.):** `calcular_horas_extra` (`api/horas_extra_calculadora.php`): hora = salario diario ÷ 8
  (nocturna 7, mixta 7.5); lo que pase del máximo semanal = jornada diaria x 6 (Arts. 61 y 69) sin pasar del del año (Art. 59): 2026 diurna 48,
  nocturna 42, mixta 45 (criterio del Lic. 4-dic; 2027 diurna 46); las primeras 9 al doble y el resto al triple;
  máximo el último año (Art. 516). Estimado APARTE, nunca sumado a la calculadora. Hora de comida: si solo da su horario, el bot PREGUNTA si tiene
  comida y de cuánto (nunca la supone; decisión del Lic. 5-dic, caso: las 2 versiones suponían 1 h) y si es DENTRO o FUERA
  del trabajo: si no puede salir, cuenta como jornada y no se resta (Art. 64 LFT, OK del Lic. 5-dic).
- Jornada (reforma DOF 01-05-2026) gradual: 2026=48 h y 9 extra; 2027=46/9; 2028=44/10; 2029=42/11;
  2030=40/12. Horas extra Art. 66 (doble) y 68 (triple). El Art. 67 ya no regula horas extra.
- Juicios solo en CDMX y Edomex regiones Tlalnepantla y Ecatepec (lista de municipios en el prompt;
  cuenta el centro de trabajo). Fuera de ahí se vende la asesoría igual y no se menciona la zona salvo
  que pregunten si se lleva su caso.
- Frase de conciliación (suavizada 26-nov): "es común que ofrezcan menos de lo que marca la ley
  (ej. 45 días cuando son 90)". Nada de "el conciliador ayuda al patrón". Sin "25 años de experiencia".

**Candados en código** (`ia_responder_whatsapp()`; cada uno deja log en `api/ia_debug.log`): pago
confirmado sin evidencia, aguinaldo/finiquito/salarios caídos a mano aunque sea redondo (`[concepto_a_mano]`),
Art. 67 para horas extra y mencionar "aviso del sistema" (`[error_fijo:...]`), cita "de hoy" sin evidencia, niega cálculo gratis, meses→días, plazo en
días sin herramienta, jurisprudencia sin herramienta, exención ISR, promete abogado sin escalar
(escala solo), anuncia sin hacer, montos con centavos a mano, **link de pago faltante (se agrega
solo)**. Avisos inyectados en resultados de herramientas: vacaciones anteriores, plazo vencido,
conciliación, zona frontera, salario mínimo. Mensajes al bot que empiezan con
"[Aviso interno del sistema" son del sistema: obedecer y nunca mencionarlos al cliente.

**Horarios:** `ia_horarios_para_ofrecer()` da los 5 MÁS CERCANOS, máx. 3 por día (11-dic, Lic.: "lo mejor para vender"; antes máx. 2 por día en 3+ días; apartar a 2+ días paga 12% vs ~30%; medir pagan/apartan en Ventas por día, era 24% del 1 al 10-dic; zip ia_helpers SUBIDO 11-dic; medir ~18-dic) y `ofrecer_horarios_asesoria`
acepta `fecha_preferida` cuando la persona pide un día.

**Seguimientos automáticos:** `cron_seguimiento_calculadora.php` (2 recordatorios en 24 h, con monto),
`cron_seguimiento_calculadora_plantilla.php` (plantilla Meta `despues_de_24_h`, 11:00, una vez por
persona), `cron_seguimiento_cursos.php`, `cron_recordatorio_asesoria.php` (plantilla `recordatorio_1_hora`).
Plantilla `sin_respuesta_llamada` existe pero se manda a mano. Nuevo mensaje automático → agregar su
prefijo a `ia_es_mensaje_automatico()`.

**Revisión diaria** (`cron_revisar_conversaciones_bot.php`, Ferozo horas 1-5): revisa cada conversación
contra la LFT y los criterios; desde el 28-nov también marca **ventas perdidas** (`tipo: venta`).
Panel en Equipo; lista JSON en `api/bot_revisiones_list.php` (el usuario la pega). **Muestra: NO (4-dic, decisión del Lic.: "mejor hay que
enfocarnos a vender más")**: se sigue revisando TODO; el ahorro (~$1,500-2,000 MXN/mes) no compensa el riesgo. Solo reproponer si la
fila `revision` sale mucho más cara de ~USD 4-7/día. (Si algún día se hace: 40 AL AZAR, cambiar ORDER BY por RAND().)
Gasto real de la revisión: fila `revision` en debug_ver_cache_stats.php desde el 5-dic.
**Gasto IA por parte (13-dic, medido):** 1-13 dic bot ~USD 356 + revisión ~22 + pruebas ~3 = ~84% de la consola (USD 454); sistema de expedientes ~USD 73 (~16%) (cifras corregidas con el precio real de escritura de 5 min; antes salía 94/6). El bot sube por NÚMERO de llamadas (500-1,300/día en nov -> 1,300-2,650 en dic: horario 7-24, sin límite de 30, lives), no por costo por llamada (~USD 0.02). Revisión ~USD 2.50/día (~$1,300/mes); tope 40 x 5 vueltas = 200/noche (llegó al tope 5, 10 y 11-dic): **el Lic. decidió dejarlo así (13-dic)**. Pendiente sin OK: 13-dic salió USD 19.69 con 108 llamadas (raro) y bajar las instrucciones fijas (~64K tokens por llamada).
**Caché de la plática (13-dic, OK del Lic. "haz a, b y c y pruébala antes"; prioridad: NO arriesgar ventas):** la plática nunca se reutilizaba entre mensajes
(cache_read siempre = 64,014, solo instrucciones) porque la fecha/hora iba en el system ENTRE instrucciones y plática y la ventana de 20 se recorría de 1 en 1.
(A) `IA_CACHE_PLATICA_ACTIVO` (ia_helpers.php): la fecha va como "[Aviso interno del sistema...]" después del mensaje del cliente, con punto de caché antes
(`ia_payload_mensajes()`, `ia_turno_cache_iniciar()`); (B) `whatsapp_historial_para_ia()` (whatsapp_procesar.php): ventana de 20 a 29 mensajes, se recorre de 10 en 10;
(C) `debug_ver_cache_stats.php` cobra la escritura de 5 min a $2.5/M (antes todo a $4/M: el "bot" salía inflado) y el log trae `cc_1h`/`cc_5m`.
Interruptor en **false** (bot igual que antes). Zip de 4 archivos SUBIDO 13-dic. Prueba en vivo CORRIDA 13-dic (`api/debug_comparar_cache.php`, 20 pláticas, USD 1.34): 25% más barato, plática reutilizada 18/20, 0 alertas, fechas bien. Ventas: nuevo peor en 2-3 (#2 "me avisas" sin recordatorio/horarios, #5 pregunta en vez de dar horarios, #7 cita Art. 53 para renuncia) y mejor en 3 (#4, #14 recordatorio, #15 horarios) = misma variación que entre 2 corridas iguales; en vivo los candados `[sin_dinero_sin_fecha]`/`[paga_otro_dia_sin_recordatorio]`/`[error_fijo:art53_renuncia]` cubren esos casos. **PRENDIDO 13-dic (domingo noche) por decisión del Lic. ("ya prendelo")**: `IA_CACHE_PLATICA_ACTIVO = true`, pruebas 599/599, zip `api/ia_helpers.php` SUBIDO 13-dic; 1a llamada del bot 16:25 ya con la versión nueva (input=239 = aviso de fecha). CONFIRMADO 13-dic 17:16-17:26: 1er llamado de cada respuesta con cache_read 67,852-69,060 y escritura de 10-40 tokens (antes ~4,000) = la plática sí se reutiliza. Vigilar 14-16 dic: pagan/apartan, revisión diaria y costo en debug_ver_cache_stats.php (cache_read del 1er llamado debe pasar de 64,014). OJO: la medición del 17-dic de los cambios del 13-dic queda revuelta con este cambio. Regresar = false.
Pruebas 598/598 (con el interruptor prendido solo fallan los 2 casos que exigen apagado). Ahorro estimado 15-25% del bot. Prender SOLO si la prueba sale bien,
un lunes-miércoles por la mañana (nunca noche de live) y vigilar 3 días ventas (apartan→pagan) y revisión diaria; regresar = false.

**Ventas 15 días (análisis 1-dic):** apartan/vieron $499 subió de 3-6% (16-26 nov) a 9% (27-28) y 17-23% (29-30) con las reglas de
cierre; los pagos siguen ~2/día (12 y 13 por semana) y solo pagan ~3 de cada 10 que apartan (antes 5). Errores legales por cada 100
conversaciones: 23 (27-nov), 32 (28), 13 (29), 12 (30). Escribieron por día: 225-349 (24-27 nov) → 148, 73, 121, 79 (28-nov a 1-dic):
llega la mitad de gente (tema de marketing, no del bot).
**Ventas (para comparar):** apartaron / vieron $499 ≈ 10% del 10 al 14-nov; 3-5% del 17 al 26-nov;
pagan ~50% de los que apartan. Apartados por día: 11-15 (10-13 nov), 1-7 (14-24 nov), 8/4/6 (25-27 nov).
El link de pago sí llegaba en casi todos (solo 1 caso sin link en 17 días). Causas probables abiertas:
estimados más bajos (corrección de confianza), tono más cauteloso desde los criterios del 14-nov,
cierre menos insistente. Documento $49 por semana: 11, 9, 3, 5 (2-26 nov).
**Recuperación (revisado 1-dic):** apartaron/vieron $499 = 13.6% del 27-nov al 1-dic (vs 3.8% del 17 al 26-nov y 10% del 10 al 13-nov);
1-dic: 13 apartados. El bot ofrece precio a 83% de los que escriben (antes ~48%). Lo que bajó es el TRÁFICO: 1-dic solo 13 nuevos
(martes normal ~120; consulta a media tarde, confirmar día completo). Si siguen <50 nuevos/día = marketing (lives), no el bot.
**Embudo 17-nov a 2-dic (medido 2-dic):** pagos por cada 100 que escriben: 1.5 (17-20 nov), 1.3 (24-27 nov), 2.9 (30-nov y 1-dic);
apartan/vieron $499: 3.8% → 5.1% → 21%; pagan/apartan: 62% → 42% → 37% (punto débil). Documento $49 casi en 0 desde el 27-nov.
SQL de ventas por día:
```sql
SELECT d.dia,
  (SELECT COUNT(DISTINCT telefono) FROM whatsapp_conversaciones WHERE direccion='saliente' AND texto LIKE '%499%' AND DATE(creado_en)=d.dia) AS vieron_499,
  (SELECT COUNT(DISTINCT telefono) FROM citas_asesoria WHERE DATE(creado_en)=d.dia) AS apartaron,
  (SELECT COUNT(*) FROM citas_asesoria WHERE estado='confirmada' AND DATE(pagado_en)=d.dia) AS pagaron
FROM (SELECT DISTINCT DATE(creado_en) AS dia FROM whatsapp_conversaciones WHERE creado_en >= '2026-11-10') d ORDER BY d.dia;
```

**Soporte de Control de Expedientes** (`api/soporte_tecnico_helpers.php`): nunca atiende a un número que ya es
cliente o prospecto laboral (`soporte_debe_atender()`).

**Cada enero:** actualizar salario mínimo general y frontera en Equipo y agregar el año que termina a
`SALARIOS_MINIMOS_HISTORICOS` / `..._FRONTERA_...` (PHP y JS).

## 6. Sistema de expedientes (IA autónoma)
Principio: la IA llena etapas sola SOLO con fechas literales de documentos; nunca calcula plazos,
nunca sobrescribe una fecha ya capturada, una fecha futura va a "Fecha agendada" (o se rechaza),
nunca rompe el orden cronológico (`etapa_fecha_es_consistente()` revisa `fecha` y `fecha_programada`),
y todo queda en `expediente_historial` con `usuario_id NULL` (panel "Actividad de la IA" en Equipo).
Ninguna fecha se marca sola desde la UI: o la mete el abogado o la mete la IA con evidencia.
Avisos de boletín `descartado` nunca se usan como contexto.
**Etapas con cita (29-nov, caso 501/2026):** la IA sigue llenando etapas sola, pero cada `EVENTO` trae `CITA` literal que diga
que el acto YA ocurrió; `ia_evento_cita_invalida()` rechaza sin cita, cita de otra etapa u orden/plazo ("da vista", "se concede",
"para que"...); el rechazo queda en Actividad de la IA (`auditoria_ia_rechazo_*`). El revisor de términos no cierra un término
por una etapa que llenó la IA (`terminos_etapa_la_lleno_ia()`); busca prueba en documentos.
**Auditoría integral** (`cron_auditoria_expediente_ia.php`, 29-nov): mismo candado; además la CITA debe estar literal en el
contexto que recibió la IA y traer la fecha (`ia_auditoria_cita_invalida()`, `ia_cita_menciona_fecha()`).
**Revisión de rechazos (1-dic, OK del Lic.):** de 36 rechazos, 3 tipos eran equivocados y se corrigieron en `ia_helpers.php`: RX_HECHO
ahora acepta "se tiene a", "contestación" y "dictad(o/a)"; en `prevencion` el "para que… en el término de" no cuenta como orden si la cita
dice "se previene". Siguen rechazados: constancias solo con número, fechas fuera de orden/futuras, 463 audiencia preliminar (agendada
12-ene-2027) y 463 contrarréplica sin la palabra. Las etapas mal rechazadas (prevención 824/841/1056, contestación 501, sentencia 114)
SUBIDO 1-dic; los 6 documentos se releyeron (ia_analizado_en=NULL): ya no hay rechazo falso. 841/1056 prevención,
501 contestación y 114 sentencia ya tenían fecha. Pendiente del Lic.: 824 prevención vacía (acuerdo dictado 02-07-2026, capturar a
mano si es ese) y 114 sentencia capturada 22-sep pero el acuerdo dice "veintiuno de septiembre".
**Agenda y términos desde acuerdos (28-nov, decisión del Lic.):** la IA también lee lo que el acuerdo FIJA a
futuro (PARTE 4 del prompt; `ia_parsear_agenda_y_terminos()`, `ia_aplicar_agenda_y_terminos()`). Audiencia de
etapa con calendario → "Fecha agendada"; cualquier otra (ej. "conciliatoria" que fije el juez) → Pendiente de
fecha fija. Término concedido a NUESTRA parte (`expedientes.representamos`, selector en Editar datos; vacío =
actora) → Pendiente de N días contados **desde la fecha del acuerdo** (colchón; sin constancia de notificación no
hay certeza) + push al abogado, abogado 2 y administradores. Nunca desde avisos descartados, nunca fechas pasadas,
no duplica.

**Alta y datos con IA (6-dic, decisión del Lic.):** botón "🤖 Nuevo con IA" (lista) y "Llenar datos con IA" (Editar datos):
se sube la demanda, documentos del cliente (INE, CURP, IMSS, capturas, Word) y/o el texto que mandó el cliente; todo queda
en Documentos y la IA llena SOLO campos vacíos (`api/datos_ia_helpers.php`). Si un dato no coincide → "Preguntas al abogado"
(`etapa_key='dato'`, contesta "documento", "dejar" o el dato correcto); textos largos solo se anotan en Actividad. Hechos
laborales solo de nuestra parte/cliente; de contraparte/autoridad solo nombres, domicilio del demandado, expediente y Tribunal
(catálogo CDMX/Edomex copiado en `DATOS_IA_TRIBUNALES`: si se agrega uno en app.js, agregarlo ahí). Fecha de alta IMSS nunca es
fecha de ingreso. Después, `cron_analizar_documentos_ia.php` lee solo los documentos nuevos subidos por personas (demanda,
constancia, datos del cliente, pruebas, otro; no acuerdos ni promociones), 4 por corrida, 3 intentos. Pruebas:
`php scripts/pruebas_datos_ia.php`. Campos nuevos: domicilio_actor, numero_ine, estado_civil, firmo_renuncia, relato_hechos,
nss, semanas_cotizadas, salario_imss, fecha_alta_imss, patron_imss.

**Términos por desahogar (28-nov, decisión del Lic.):** pantalla propia + panel del Tablero con TODOS los términos, sin botón "Ver todos" (reemplazó a
"Qué hacer hoy"). Lista calculada en el servidor (`api/terminos_helpers.php`, `terminos_list.php`), la misma que
avisa al celular `cron_terminos_avisos.php` (2 días hábiles o menos; audiencias 3; abogado 1, 2 y admins).
Plazos desde la FECHA DEL ACUERDO capturada (colchón). Automáticos por etapas según `representamos`: réplica 8
(873-B), contestación 15 (873-A), contrarréplica 5 (873-C); audiencias agendadas; amparo directo (pestaña Amparo);
y todo Pendiente abierto. Pendientes tiene lista "Tipo de término" (`TERMINO_PRESETS`). Pruebas:
`php scripts/pruebas_terminos.php`. **Revisor de términos con IA** `cron_terminos_cierre_ia.php` (6:50; el Lic.
pidió "muy pero muy confiable" y "lo más autosuficiente posible"; modelo `claude-sonnet-5`, `TERMINOS_IA_MODELO`):
A) acuerdos analizados en los últimos 10 días (una vez cada uno, `ia_terminos_revisado_en`): agrega términos
concedidos a NUESTRA parte que falten, solo con cita literal que incluya el número de días. **Candados (28-nov, caso
Exp. 300/2026: "réplica" de un Acuerdo No. 4 viejo con el asunto ya remitido al TFCA):** cuenta desde la fecha del
ACUERDO (`ia_fecha_acuerdo`, migración 079; boletín: fecha de publicación), nunca desde que se subió el PDF; sin fecha
no registra y pregunta al abogado (clave `terminofecha_`); no registra si hay acuerdo posterior (fecha o número de
acuerdo mayor, `terminos_acuerdo_posterior()`) ni si ya pasó de sobra; la IA recibe Informe ejecutivo + acuerdos del
expediente y no propone nada si hubo incompetencia/remisión/suspensión o duda. B) pendientes vencidos
o a ≤2 días hábiles: la regla de etapa solo sugiere y la IA CONFIRMA; si no, prueba en documentos/acuerdos
posteriores y respuestas del abogado, nunca el acuerdo que dio el término, con cita literal que diga que se
presentó (`TERMINOS_RX_PRUEBA_PRESENTADO`); cada cierre avisa al abogado. C) vencido sin prueba → pregunta en
"Preguntas al abogado" (clave `termino_<md5>`; su respuesta sirve de prueba al día siguiente). D) preguntas de
términos ya resueltos se cierran solas. Sin IA no cierra nada. Probado en MySQL con IA simulada (casos 501, 2616,
114, faltante, respuesta del abogado, IA "tramposa"). Log `[terminos_*]` en ia_debug.log.

Crons en Ferozo: `cron_terminos_cierre_ia.php` (6:50, nuevo 28-nov), `cron_terminos_avisos.php` (7:15, nuevo 28-nov), `cron_analizar_acuerdos_ia.php` y `cron_analizar_documentos_ia.php` (cada 15-30 min),
`cron_auditoria_expediente_ia.php` (8:00), `cron_generar_preguntas_supervisor.php` (7:00),
`cron_leer_google_calendar.php` (7:00 y 15:00), `cron_qa_irregularidades.php` (lunes 9:00),
`cron_recordatorio_abogado.php`, `cron_verificar_robots.php` (11:00). Cualquier cambio que agregue
info nueva a un expediente debe bumpear `expedientes.actualizado_en` (así se regenera el Informe Ejecutivo).

**Acuerdos del día (1-dic, decisiones del Lic.):** panel "📄 Acuerdos del ..." arriba del Tablero (botones Ayer/Hoy; clic abre Documentos
del expediente) + push a las **8:00** con los acuerdos de AYER al socio (abogado 1 y 2, solo los suyos) y a los admins (todos); si no hubo,
llega igual "No hubo acuerdos ese día" (pedido del Lic.). Cuenta la FECHA DE PUBLICACIÓN O DICTADO (no cuando el robot lo bajó, para que lo
viejo que bajan los robots no salga): avisos_boletin no descartados con `fecha_publicacion` o `ia_fecha_acuerdo` = ese día + documentos
`acuerdo` sin aviso con `ia_fecha_acuerdo` o `_dictado_DD-MM-AAAA_` (Edomex Tribunal; varios archivos = 1). `api/acuerdos_dia_helpers.php`,
`acuerdos_dia_list.php`, `cron_acuerdos_del_dia.php` (`?forzar=1`, `?fecha=`). Pruebas: `php scripts/pruebas_acuerdos_dia.php` (23). **Candados para que nada se pase (1-dic, OK del Lic.):** `acuerdos_atrasados()` = lo que ENTRÓ
en la ventana del resumen ($fecha 08:00 a $fecha+1 08:00) con fecha ANTERIOR (solo últimos 15 días, para no meter lo viejo que bajan los robots)
→ "⚠️ LLEGÓ TARDE", o sin ninguna fecha → "⚠️ SIN FECHA"; van al principio del push (título con conteo) y en rojo arriba del panel. Que el
aviso llegue TODOS los días (aunque vacío) es la alarma de que el cron corrió. 1-dic: 0 avisos sin fecha en la base. Zip SUBIDO 1-dic (app.js v=174).
Zip SUBIDO y panel visto en el Tablero (1-dic). **Cron `0 8 * * *` CREADO en Ferozo 1-dic.** Prueba `?forzar=1` (1-dic): "Acuerdos del 2026-11-30: 0. Usuarios avisados: 3" y es correcto (último aviso en avisos_boletin creado 26-nov, acuerdos del 23-25 nov; el Lic. no ubica acuerdos del 26 al 30-nov). push_debug.log: 17:04 usuario 1 OK (FCM), usuario 2 OK (Apple x2), usuario 4 "sin suscripciones"; el Lic. dice que no lo vio aunque Google lo aceptó (la prueba de 17:06 sí le llegó; posible cambio de sw.js v97 en ese momento). Revisar mañana 8:00 que sí llegue. Push llega con RETRASO en Android (2a prueba llegó minutos después) -> `push_helpers.php` manda todos los avisos con urgency high y TTL 1 día (OK del Lic. 1-dic; SUBIDO y probado: llegó inmediato). Usuario 4 = probablemente Cristian (dicho por el Lic.); aún no entra al sistema: cuando entre, que active notificaciones en su celular. Ofrecido selector de fecha en el panel (sin respuesta).
**Búsqueda con IA en Expedientes (29-nov, decisión del Lic.):** la IA recibe por expediente datos capturados + términos y
audiencias (misma lista de Términos por desahogar; nunca calcula plazos) + otras fechas agendadas + acción sugerida y urgencia del
Informe ejecutivo + resumen IA del último acuerdo (no descartado) + preguntas pendientes (`api/busqueda_helpers.php`). Nunca lee PDF.
Solo activos salvo "Incluir concluidos". Contesta con una línea "RESPUESTA:" arriba. Caché de 5 min (búsquedas seguidas ~10%).
Costo estimado: ~$1 por cada 50 activos la primera búsqueda. 4 botones rápidos SIN IA ($0): vence ≤5 días hábiles, audiencias,
sin movimiento 30+ y 60+ días, preguntas pendientes. Log `[busqueda_semantica]` con tokens y caché en ia_debug.log.
**"Sin movimiento" (29-nov, decisión del Lic.; botones y aviso de 30 días del Tablero):** solo cuenta movimiento real (etapa con
fecha, último acuerdo = boletín no descartado o documento de acuerdo [`meta.ultimo_acuerdo_fecha` en bootstrap], pendiente
cumplido, pago cobrado, nota de bitácora). NO cuenta el historial (la IA/sistema anotan diario). Con audiencia/etapa agendada a
futuro NO es atraso.
Pantallas clave: "Preguntas al abogado" (preguntas del supervisor, irregularidades, Google Calendar
en conflicto o sin identificar), Agenda general con Calendario (mes/semana/día), Equipo (actividad IA,
revisión del bot, credenciales de portales por abogado, robots de monitoreo, validación de tribunal,
calendarios de Google vigilados), "Embudo del negocio" (solo admin).
Campo `tribunal` es el vigente (`junta` solo respaldo de datos viejos). `tipo_demanda` (Demanda /
Rescisión Art. 51 / Prima de antigüedad) filtra los campos de "Editar datos".
Google Calendar: una cuenta compartida (themislex76) con un sub-calendario por abogado; solo
"Audiencias linsday" está mapeado. Los eventos que crea el sistema llevan la marca
`generado_por_sistema` y nunca se releen. `accion_ia` no se sincroniza.

## 7. Robots (Node + Playwright, en la PC Windows del usuario)
- Carpeta `C:\Users\Ruben\Desktop\ROBOTS\<robot>\`, cada uno con su `run_diario.bat`. Programador
  de tareas: CDMX boletín 6:00, Buzón CDMX 6:00, Federal 6:40, Edomex correo 9:30, Jurisprudencia
  lunes 7:00. `schtasks` necesita PowerShell como administrador, un comando a la vez; para cambiar una
  tarea, borrar (`/delete /f`) y recrear sin `/ru`.
- **Ventanas ocultas (11-dic, pedido del Lic.):** `robots/oculto.vbs` arranca el .bat sin ventana y `robots/ocultar_ventanas_robots.ps1` (PowerShell admin, una vez) cambia la accion de las tareas que corren `ROBOTS\...\run_diario.bat|mantener_sesion.bat` a `wscript oculto.vbs <bat>`; respaldo en `respaldo_tareas_robots.json`, `-Deshacer` regresa todo. No toca entrar/ver.bat ni Multidespacho. CORRIDO 11-dic: 12 tareas ocultas (Edomex Tribunal x4, Federal x3, Buzón x2, CDMX x1, Edomex correo x2). Jurisprudencia (`run_semanal.bat`) ocultada a mano 11-dic (no está en el respaldo). Multidespacho (otro sistema) sigue con ventana. En la PC NO existen tareas de CDMX boletín Noche ni Edomex correo Noche -> ERROR MÍO: SÍ existían como "CDMX Expertos Laborales Noche" y "Edomex Correo Expertos Laborales Noche" (su acción no dice ROBOTS); el script de 11-dic creó duplicados "Robot ... Noche" 19:00/19:40: BORRADOS 11-dic; las originales ya corrían con oculto.vbs. Multidespacho: 3 ocultas 11-dic. Resultado: TODAS las tareas de robots sin ventana.
- Llave compartida `ROBOT_API_KEY` en `api/robot_credentials.php` (solo en el servidor).
- Todos reportan heartbeat a `api/robot_heartbeat.php`; panel "Robots de monitoreo" y push si se atrasan.
- Federal: 2 sesiones por cuenta (laboral y amparo), lee todas las páginas de Vista Global, 5 reintentos
  por PDF y lista de pendientes de PDF que se reintenta en corridas futuras.
- Buzón CDMX: match Tribunal + expediente; rompe sesión activa (acepta diálogos) y cierra con "Salir"
  al terminar (el portal permite una sola sesión por cuenta; por eso solo corre 6:00).
- Edomex correo (Carbonio, sin IMAP): scroll completo de la bandeja en cada corrida, guarda todos los
  ids vistos, el PDF llega en `.zip` (`adm-zip`).
- Un aviso sin documento se marca en rojo en la tarjeta para que el abogado suba el PDF a mano.
- **Promociones (30-nov, decisión del Lic.):** el Federal también baja la columna "Archivo Promoción" (mismo modal
  que el acuerdo) y la guarda en Documentos como `promocion`, nombre `Promocion[_amparo]_No_N_presentada_DD-MM-AAAA_Exp_X.pdf`
  (la fecha de presentación sale del nombre: `promocion_fecha_presentacion()` en helpers.php). Viejas: máx. 30 por
  corrida hasta ponerse al día. Sin copias (`promociones_existentes` en robot_avisos_sin_pdf.php + candado en
  documentos_subir_robot.php). La IA solo resume y dice PROMOVENTE: nunca etapas, agenda ni términos. Push al abogado,
  abogado 2 y admins si es de la contraparte y se presentó (CDMX: se acordó) hace ≤15 días (`[promocion_contraparte]` en ia_debug.log).
  El revisor de términos la usa como prueba con su fecha de PRESENTACIÓN (nunca una anterior al término). Auditoría,
  supervisor, QA e Informe ejecutivo NO las ven (para que las viejas no tapen los acuerdos). Buzón CDMX: hecho 1-dic (ver sección 9). Edomex: pendiente.
- **Avisos sin PDF (28-nov):** Federal, Buzón CDMX y Edomex correo piden al arrancar
  `api/robot_avisos_sin_pdf.php` (avisos `automatico` sin `documento_id`, no descartados) y los reintentan,
  incluidos los anteriores al arreglo del 24-nov. Ese endpoint también pega solo el PDF que ya estaba en
  Documentos con el nombre del robot (Federal/Buzón). Log: "Avisos sin PDF según el sistema: N".
- Corridas en schtasks (28-nov, decisión del Lic.): mañana (arriba) + 2a Federal 13:00 y Edomex 15:00 + 3a
  corrida de noche ("... Noche"): CDMX 19:00, Buzón 19:10, Federal 19:20, Edomex 19:40. (30-nov: se borró la tarea duplicada
  "Robot Federal Control de Expedientes" 6:01.) CONFIRMADAS las 11 tareas
  el 28-nov (`schtasks /query /fo table | findstr /i "Expertos"`). Buzón de noche saca a quien esté en el portal.
  Pendiente: revisar el 29-nov en el panel "Robots de monitoreo" que la corrida de noche reportó.

## 8. Negocio y marketing (conversación "negocio")
- Embudo en `api/negocio_embudo.php` + pantalla "Embudo del negocio"; lives de TikTok se capturan a
  mano (`tiktok_lives`). La jornada del live va de 20:00 a 19:59 del día siguiente, con arrastre de 3 días.
  Número del bot: 56 5273 6263.
- Miniaturas de YouTube: `cd marketing/miniaturas && node generar_serie_lives.js "$(pwd)" N`, anotar el
  video en `registro.json`. Mostrarle hojas de opciones (frases/colores) en vez de adivinar.
  Colaboraciones: `generar_colaboracion.js`. Fotos en `marketing/fotos/`.
  Nombre: "Mtro. Rubén Buerhend" (sin t final; desde el LIVE #18, confirmado 27-nov). Las #1-#16 ya
  subidas dicen "Lic.": redibujar una de esas ya no sale idéntica.
- Gasto IA lectura de documentos (1-dic): 30-nov y 1-dic leyó 227 (203 promociones viejas, 238 MB) ≈ 130-220 pesos una sola vez;
  normal ~3-14 pesos/día. Sin registro de tokens por documento (el Lic. no lo quiso, 1-dic).
- **Gasto IA dic (3-dic, consola):** 1-dic USD 21.80, 2-dic 20.71, 3-dic 45.66 (solo 18 h a 8 am CDMX; salto por la lectura de acuerdos/
  promociones viejas que bajaron los robots, de una sola vez, + 1a noche del bot). Límite subido por el Lic. a **USD 1,000/mes** (espacio Default
  sin límite propio). Estimado bot+revisión con horario 7-24: USD 14-17/día (~USD 420-510/mes, +USD 90-180 vs nov). Días normales deben quedar en USD 15-22.
- **Gasto por día y por parte (4-dic, OK del Lic.):** `api/debug_ver_cache_stats.php` ahora trae tabla por día: bot y revisión (`area=` en
  `ia_cache_stats.log`, USD aprox. a precio de lista). Lo que falte contra la consola = acuerdos/documentos/términos/auditoría.
  Documentos leídos: 172 (1-dic), 121 (2), 51 (3), 2 (4) -> ya no son los viejos; 4-dic ~USD 38.
- **Instrucciones compactas del bot (4/5-dic, OK del Lic. "si dale"):** `IA_SYSTEM_PROMPT_COMPACTO` (101K caracteres vs 134.5K, -25%,
  mismas reglas sin fechas/historias/repeticiones) junto a `IA_SYSTEM_PROMPT_ANTERIOR`; switch `IA_USAR_PROMPT_COMPACTO` = **true desde 5-dic** (comparación de 20 pláticas: iguales o mejores, 0 errores nuevos; OK del Lic.; regresar = false). Vigilar 3 días revisión diaria y ventas (8/9-dic).
  Pruebas 436/436 con las dos. Antes de prender: el Lic. abre `api/debug_comparar_prompt.php` (20 conversaciones reales, ~USD 1-2, no
  ejecuta herramientas) y revisa. Ahorro estimado USD 3-5/día. `api/debug_candados_resumen.php`: etiquetas por día (cada candado = otra
  llamada). Regla vieja "dejó de ir → finiquito modo renuncia" QUITADA (5-dic, el Lic.: "la del 2 de diciembre"):
  dejó de ir = despido tipo justificado en las 2 versiones.
- Bitácora de gasto de IA: https://claude.ai/code/artifact/fdbe25d4-5fba-41f8-a0d3-f389dfb8cb61

## 9. Pendientes abiertos
- **Embudo de WhatsApp con ventas y live (19-dic, pedido del Lic.):** en Conversaciones, "Embudo de WhatsApp por fecha" ya no muestra
  Propuestas/Contactados/Convertidos; ahora: WhatsApps atendidos, Mensajes enviados (todo lo saliente), Asesorías, Cursos, Documentos $49 y
  Vendido (mismo conteo que Ventas por día). Botón "🎥 Live de hoy (desde 8 pm)" (`whatsapp_embudo.php?live=1`; antes de las 8 pm = live de
  anoche) con tarjetas que se recargan cada minuto. Zip: whatsapp_embudo.php, app.js v=203, index.html, sw.js v128. SUBIDO 19-dic y visto en vivo (live 18-dic 8 pm a 23:15: 175 atendidos, 828 enviados, 4 asesorías, 1 doc, $2,045). v=204: "Vendido" sin centavos (se cortaba), sw v129.
- **Curso ya pagado (17-dic, OK del Lic.):** el webhook confirmó el curso y mandó accesos a las 12:07; a las 12:13 el cliente mandó
  comprobante y el bot dijo "En progreso", inventó que una captura era "del documento de $49" y le pidió esperar. Arreglo en
  `ia_helpers.php`: herramienta `consultar_compra_curso` (con `reenviar_accesos` reenvía el mismo mensaje de accesos), aviso en cada
  turno si el número ya pagó curso (`ia_aviso_curso_pagado`, vía `$GLOBALS['ia_aviso_turno_extra']`), candado `[curso_ya_pagado]`
  y regla en los 2 prompts. Zip SUBIDO 18-dic. Revisar `[curso_ya_pagado]` y `[curso_accesos_reenviados]`
  en ia_debug.log. Al cliente del caso se le sugirió mensaje a mano (sus accesos están en el mensaje de las 12:07).
- **Red de seguridad de pagos MP (14-dic, OK del Lic. "Sí hazla"; caso Adiv 5214421814100: pagó $499 aprobado [op. 195279348398] y el aviso de MP
  nunca llegó; cita 1548 quedó expirada, otra persona tomó las 11:00 y se le confirmó a mano a la 1 pm):** `api/cron_verificar_pagos_mp.php` cada 10 min
  busca en MP los pagos aprobados de los últimos 3 días (`mercadopago_buscar_pagos_aprobados`, ahora trae `external_reference`); si la cita/curso/documento
  no está confirmado y NO tiene mp_payment_id (si lo tiene = lo cancelaron a mano después, no se revive), llama a `mercadopago_webhook.php` con ese pago
  (misma confirmación, WhatsApp, prospecto, pausa y push; horario ocupado = le manda horarios). Push "⚠️ Pago recuperado" + log `[pago_recuperado]`.
  A mano: `?solo_ver=1` (solo lista), `?dias=N` (máx 30). Zip: cron + mercadopago_helpers. SUBIDO 14-dic; `?solo_ver=1&dias=30` = 169 aprobados, 0 sin confirmar (Adiv ya arreglada a mano = fue el único). Diagnóstico `api/debug_aviso_mp.php?pago=` (solo lectura): link con notification_url correcta, 0 errores ese día = el aviso de MP nunca entró (MP o hosting). ¿Cron */10 dado de alta en Ferozo?
- **Reagendar (16-dic, OK del Lic. "si dale"; caso 10-dic, patrón que pidió contrato, cita 16-dic 12:00: el bot dijo "Sí se puede reagendar" y 2 min después la confirmación del pago decía "no es posible reprogramarlo"):** regla en las 2 versiones del prompt ("Regla del 16-dic-2026, reagendar": pagada NO se reprograma; texto "Una vez pagado, el horario queda reservado para ti y no se puede reprogramar, por eso te recomiendo elegir un día que seguro puedas"; si no ha pagado, horarios de otro día) + candado `[reagendar_prometido]` (`ia_texto_promete_reagendar()`, dentro de `ia_candado_platica_natural()`; no cuenta si va negado). Pruebas 660/660. Zip `api/ia_helpers.php` SUBIDO 16-dic. Revisar ~19-dic `[reagendar_prometido]` en ia_debug.log. `debug_probar_plantilla.php` ahora guarda en el chat lo que manda (SUBIDO 16-dic).
- **Plática natural (14-dic, OK del Lic. "si"; caso Oscar 5213326013668: "estuve platicando con un sistema"):** `ia_candado_platica_natural()` (ia_helpers.php): `[quien_eres_sin_contestar]` ("¿con quién tengo el gusto?" -> "Soy parte del equipo del Lic. Rubén Buerhend", frase del Lic.), `[dice_ser_el_lic]`, `[pregunta_ya_contestada]` ("¿me escribes como X o eres del despacho?" a media plática / nombre ya dado), `[trato_cambiado]` (usted<->tú), `[palabra_ingles]`; horarios sin contradecirse solo en prompt. Prompt 2 versiones "Reglas del 14-dic-2026, plática natural". **"¿Eres un robot?" se queda COMO ESTÁ (decisión del Lic.: no le gustaron "asistente", "sistema de atención" ni "tecnología"); no se agrega nada que diga que es persona.** Pruebas 653/653. Zip: ia_helpers + los 4 de la revisión del 9 al 12-dic. SUBIDO 14-dic (con eso la revisión del 9 al 12-dic también queda arriba). Revisar ~17-dic esas etiquetas.
- **Etiqueta de asesoría (14-dic, decisión del Lic.):** "Asesoría $399" confundía (es tipo `asesoria_paga` = INTERÉS, no pago). Ahora
  `prospectoTipoBadge()` (app.js): pagó (`tiene_asesoria_confirmada`) = "✅ Asesoría pagada"; no pagó = sin etiqueta. Pestaña "Asesorías pagadas"
  solo con pagados (al buscar salen todos). En la base sigue el tipo (seguimientos igual). Zip: app.js v=202, index, sw v127, conversaciones_list.php. SUBIDO 14-dic. Oscar (5213326013668): el Lic. decidió NO darle asesoría y dejarlo en visto (bot pausado).
- **Archivos al bot (14-dic, OK del Lic., caso 5213326013668 Oscar Muñoz: 59 archivos/43 PDF, 127 mensajes, nunca pagó):** medido 1-14 dic: 18
  personas con 5+ archivos (229; 44 PDF solo de Oscar), 3 de 18 pagaron (más que el promedio: el que manda fotos compra). Hecho en
  `whatsapp_procesar.php`: cada respuesta lleva todos los archivos NUEVOS + a lo mucho 3 ya contestados (`ia_modos_archivo_historial()`);
  sin asesoría pagada, del archivo 21 en adelante no se lee y la IA recibe `IA_AVISO_TOPE_ARCHIVOS` (ofrecer $499 con horarios; log
  `[tope_archivos]`). Audios y Word no van a la IA (no gastan). Mensajes SIN tope (decisión del Lic.; 14-dic, medido: antes de pagar promedio 15 mensajes, solo 1 de 394 pagó con más de 80; sin pagar 1-nov a 14-dic: 22 de 3,396 pasaron de 60, ~USD 10-15 en 6 semanas -> el Lic.: "no son muchos y ya no cuestan tanto", NO poner tope; no reproponer). Candado de "datos del despacho" ya no
  se activa con escritos pegados con cédulas de otros abogados (`whatsapp_helpers.php`). Pruebas 639/639. Zip de los 2 archivos SUBIDO 14-dic. Revisar ~17-dic `[tope_archivos]` en ia_debug.log.
- **Revisión del bot del 9 al 12-dic (14-dic, OK del Lic. "de la A a la H"):** `ia_candado_conversacion_14dic()`: `[renuncia_firmada_con_indemnizacion]`,
  `[pago_al_ganar]`, `[total_omitido_2]`, `[plazo_60_dias]`, `[horas_extra_tope_a_mano]`, `[horas_extra_negadas]`, `[piensa_en_voz_alta]`; `repite_mensaje`
  ya no borra "ese horario ya se ocupó" (3611); "te lo confirmo en el siguiente mensaje" = anuncio sin hacer; "se suma al total" = suma a mano;
  "me quedo con esta información" = no. Calculadora modo `incapacidad` (Art. 53-IV/54: un mes de SDI + prima de antigüedad 12 días/año con tope
  + finiquito; también en el PDF $49). `calcular_plazo_demanda`: si la conciliación fue casi el día del despido dice "2 meses", no "60 días".
  **Criterios del Lic. (14-dic):** renuncia FIRMADA = solo finiquito + prima de antigüedad con 15+ años; "¿pago cuando ganemos / porcentaje?" =
  eso lo ve con el Lic. en la asesoría de $499. Prompt 2 versiones "Reglas del 14-dic" + revisor. Pruebas 627/627. Zip: ia_helpers,
  liquidacion_calculadora, prescripcion_calculadora, pdf_calculo_liquidacion, cron_revisar_conversaciones_bot. SUBIDO 14-dic (en el zip de plática natural). Revisar ~17-dic esas etiquetas.
  Pendiente: aguinaldo de quien trabaja 2-3 días/semana (el Lic. pidió jurisprudencia: el sitio de la SCJN bloquea consultas desde aquí;
  SQL dado para buscar en `jurisprudencia_tesis`). Acta administrativa / "admite la falta" sin criterio (el Lic. solo decidió renuncia firmada).
- **Caché de la plática y cursos de Hilda (13-dic):** vigilar ventas 14-16 dic (pedir SQL de ventas por día el lunes en la tarde; si baja pagan/apartan, `IA_CACHE_PLATICA_ACTIVO = false`). Hilda 5219931043975: solo entra a los cursos de noche; mensaje con prueba incógnito/datos móviles entregado al Lic.; esperar su respuesta (detalle en historial 13-dic).
- **Permisos de socios (13-dic, revisado):** el servidor filtra todo por `abogado_id`/`abogado_id_2` (`guard_expediente_access`, `expediente_visible_where`); socio NO ve Prospectos/Conversaciones, bot, Embudo, Ingresos/Ventas por día, Equipo, Días inhábiles, Formato de demanda, historial ni expedientes ajenos; SÍ ve Cobros de convenios y Pagos de sus asuntos. **El Lic.: "déjalo así".** Riesgos encontrados SIN decidir: (1) llave de Google compartida: RESUELTO 13-dic (OK del Lic. "A"): `google_sync_compartido.php` manda los eventos desde el servidor (revisa que el expediente sea del socio, calendario según el mapa, borra solo lo que ese usuario sincronizó; ids sin usuario = sin repetidos Lic./socio) y `google_access_token_compartido.php` ya no da la llave (410). Solo el Lic. y la Lic. Lindsay tienen Google conectado. Zip: esos 2 + app.js v=201, index, sw v126 (+ los 2 PHP de pedazos por si v200 no se subió). SUBIDO 13-dic (con los 2 PHP de pedazos: "Nuevo con IA" ya está en el servidor). PROBADO 13-dic: Lic. "71 actualizados, 13 quitados", sin errores; el Lic. confirmó "ya está"; (2) `_una_vez_*.php` y `cron_*.php` se abren sin sesión (borrar los `_una_vez_` del servidor; proponer clave para crons).
- **Agenda llena (13-dic, medido):** 1-16 dic se ocupan ~5 de 7 horarios/día; llenos 2, 10 y 14-dic (lunes se llenan primero). Propuesto abrir 6 pm / sábado / horario extra si el día siguiente se llena: **el Lic. decidió esperar y monitorear** (no reproponer salvo que la agenda se llene casi diario). Revisar con el SQL de horas ocupadas por fecha junto con la medición del ~17-dic.
- **Apartan y no pagan (13-dic, OK del Lic. "ok" a A+B+C):** 1-13 dic apartaron ~250 y pagaron 58; de 60 sin pago (9-12 dic) 26 eran rescates sin respuesta, 15 contestaron "sí lic está bien/gracias" al link (creen que ya quedó), 0 intentaron pagar. Rescate 9 am: 141 rescatados, 2 pagaron. Hecho: (A) rescate APAGADO (`CITAS_RESCATE_9AM_ACTIVO=false` en cron_recordatorio_pago_pendiente.php); (B) `ia_candado_conversacion_13dic()` `[acuse_sin_pago]`: acuse tras el link + apartado vigente -> 1 recordatorio corto "todavía NO está confirmado"; (C) mensaje del link en los 2 prompts: "Tu horario todavía NO está confirmado: se confirma en cuanto pagas". Pruebas 584/584. Zip SUBIDO 13-dic (ia_helpers + cron). Medir pagan/apartan ~17-dic (era ~23%) y `[acuse_sin_pago]` en ia_debug.log. OJO al medir: el rescate reescribía `creado_en` a las 9:00.
- **Link de MP "pide INE / crear cuenta" (13-dic, medido):** del 1 al 12-dic solo 2 casos (1 pagó, 1 perdido: 5218331177046); 4 pidieron número de cuenta (2 perdidos; transferencia sigue apagada). Propuesto A) frase "no necesitas cuenta" en el mensaje del link y B) push si escriben "me pide INE": **el Lic. dijo NO** (no reproponer salvo que crezca).
- **Calculadora y vacaciones prescritas (12-dic, caso Arely 5217731322305, SIN OK):** `max_vacaciones_anteriores_no_prescritas_lft()` solo topa el TOTAL de días, no revisa de qué año son: aceptó 6 días del 1er año (aniversario 19-03-2025, prescritos 19-09-2026, baja 30-11-2026). El Lic. decidió mandarle el documento CON los 6 días (la empresa contaba su año desde el alta IMSS de agosto). Propuesto: que la calculadora pregunte/considere el año de los días pendientes.
- **Subida de documentos (12-dic, OK del Lic. "en pedazos"):** DonWeb corta con "408 Request Timeout" toda subida de más de ~2 MB (también
  desde datos móviles; PHP ya está en 64M con `.user.ini` en la raíz de /sistema/, SUBIDO). Arreglo: archivos >1 MB se mandan en pedazos de 1 MB
  a `api/documentos_upload_pedazo.php` (los junta al llegar el último, verifica tamaño, limpia restos de +1 día); `subirDocumento()` revisa el
  tope de 20 MB antes de subir, muestra %, reintenta cada pedazo 3 veces, y el botón Subir sigue con los demás si uno falla. Probado con servidor
  local (0.5 a 19 MB, idénticos byte a byte). Zip: documentos_upload_pedazo.php, app.js v=199, index.html, sw.js v124. SUBIDO 12-dic y FUNCIONA (el Lic.: "ya están subiendo").
  Robots OK: el SQL del 12-dic muestra PDF >2 MB entrando hasta el 11-dic (8.5 MB; 48 el 6-dic), su subida JSON no la corta DonWeb.
  "Nuevo con IA" / "Llenar datos con IA" (12-dic, OK del Lic.): `expedientes_datos_ia_subir.php` ya solo recibe texto + `grandes` (cuántos
  archivos vienen) y crea el expediente; cada archivo va después por pedazos con `para_ia=1` (nota "Subido para leer con IA"). Zip: pedazo,
  datos_ia_subir, app.js v=200, index, sw v125. ENTREGADO 12-dic, ¿subido y probado con una demanda real? Borrar `api/debug_limites_subida.php` del servidor cuando quede resuelto.
- **Días "Solo asesorías" (11-dic, OK del Lic.):** en Días inhábiles, ámbito `asesorias` = cierra la agenda del bot (citas_helpers ya bloquea TODO día de la lista) pero NO cuenta para plazos (`terminos_helpers.php` y `DIAS_INHABILES_SET` de app.js lo ignoran). Usar para 24/31-dic y similares (24 y 31-dic-2026 YA cargados 11-dic). Migración 087 CORRIDA 11-dic + zip: terminos_helpers, dias_inhabiles_create, app.js v=198, index, sw v123. SUBIDO 11-dic.
- **Ventas por día (11-dic, pedido del Lic., diseño aprobado en maqueta):** panel arriba de "Ingresos por periodo" (solo admin): 5 cuadros (vendido, promedio/día, mejor día, apartaron→pagaron %, hoy), gráfica con UNA barra por producto en pesos (asesorías azul, documentos naranja, cursos verde; número vendido encima si ≤16 días; detalle al pasar el mouse) y tabla por día con Apartaron, Pagaron y % en color (verde ≥30%, amarillo 20-29, rojo <20). Botones 7 días / este mes / mes anterior / personalizado (máx. 92 días). 🎥 = día en `tiktok_lives`. `api/ventas_por_dia.php` (nuevo) + `ventasPorDiaHTML()`/`vpdBind()` en app.js. Zip: ventas_por_dia.php, app.js v=197, index.html, sw.js v122. SUBIDO 11-dic (el Lic.: "ya quedó"). Ideas para agregar (sin OK): nuevos que escribieron por día y pagos por cada 100 nuevos.
- **Revisión del bot del 9-dic, 2a parte (11-dic, OK del Lic. "hay que arreglarlo ahorita"):** `ia_candado_conversacion_11dic()`: `[precio_asesoria_viejo]` ($299/$399 para la asesoría), `[despido_a_quien_sigue]` (sigue trabajando y se le da el total con 3 meses sin "si te llegaran a despedir"), `[salario_distinto]` (calculadora con salario diario distinto al que dijo, sin explicar), `[curso_pedido_asesoria]` (pide cursos y se le dan horarios). Prompt 2 versiones "Reglas del 11-dic". Pruebas 566/566. NO hecho: fechas/antigüedad contradictorias (3251, riesgo de falsos), escape de horas extra 3224 (sin texto para reproducir), aguinaldo para quien trabaja 2-3 días/semana (criterio del Lic. pendiente). Zip `api/ia_helpers.php` SUBIDO 10-dic 19:56 (noche del live). Revisar ~13-dic esas etiquetas.
- **Candado de plazos (10-dic, OK del Lic. "si"):** `[plazo_dias_sin_herramienta_recortado]` cortaba frases CORRECTAS del plazo de 30 días del Art. 52 (154 casos, casi todos rescisión) -> ya no corta "30 días" de rescisión salvo "te quedan N días" o "ya venció" (`ia_oracion_es_plazo_art52()`); `ia_texto_quitar_oraciones()` ya no parte en "Lic./Mtro./Ing./Dr." (caso "con calma. Rubén.") y conserva los saltos de línea. Pruebas 553/553. Zip `api/ia_helpers.php` SUBIDO 10-dic. Esa etiqueta debe bajar mucho desde el 11-dic.
- **Revisión del bot del 9-dic (10-dic, OK del Lic. "si aplicalo"):** candados `[festivo_equivocado]` (20-nov/5-feb/21-mar como festivo; Art. 74 = lunes 16-nov-2026, 2-feb y 16-mar; 2027: 1-feb, 15-mar, 15-nov) y `[rescision_sin_condicional]` (total con 20 días por año sin "si se acredita" en toda la plática); prompt 2 versiones "Reglas del 10-dic"; revisor ya no marca Art. 68 "tope 13 h" ni el Art. 517-I (patrón 1 mes). Pruebas 544/544. Zip `api/ia_helpers.php` SUBIDO 10-dic. Revisar ~13-dic esas etiquetas. Caso 3153 Jorge Peregrina (5215525210610): audiencia viernes, Cuauhtémoc, pide abogado: posible juicio, lo atiende el Lic.
- **Push de imagen/documento con bot pausado (10-dic, PARA DESPUÉS, decisión del Lic.):** el texto de un prospecto pausado (pagó) ya manda push
  "Nuevo mensaje de..." al Admin; una imagen o documento NO (`procesar_media_entrante()` en whatsapp_procesar.php sale sin avisar). Caso 5214431304490.
- **Clave de elector (10-dic, pedido del Lic.):** el campo `numero_ine` (misma columna) ahora es "Clave de elector (INE)"; la IA de datos solo
  acepta la clave de 18 caracteres del renglón CLAVE DE ELECTOR (nunca CIC, OCR, folio ni CURP; `clave_elector` en datos_ia_helpers.php).
  Zip: datos_ia_helpers.php, app.js v=196, index.html, sw.js v121. SUBIDO 10-dic.
- **Revisión del bot del 7 y 8-dic (9-dic, OK del Lic. "si aplicalo"):** candados `[corrige_sin_recalcular]` (corrige salario/dato y no se recalcula),
  `[llamada_sin_pago]` ("mañana te llama el Lic." sin cita pagada) y `IA_RX_ANUNCIO_EXTRA` ("dame un momento... en mi siguiente mensaje te doy").
  **Criterios del Lic. (9-dic, LFT + SCJN):** A) falta de pago repetida (51-V): los 30 días del Art. 52 desde el ÚLTIMO pago no recibido
  (PR.P.T.CN. J/4 L (11a.), reg. 2028751); B) reducción de sueldo (51-IV): desde que se avisó/aplicó; si pasaron 30+ días, hablar de RIESGO, nunca
  "ya venció" (reg. 2016348); C) prima de antigüedad con menos de 1 año en despido = proporcional (jurisprudencia Cuarta Sala, reg. 818610).
  Prompt 2 versiones ("Reglas del 9-dic") + revisor. Pruebas 534/534. Zip `api/ia_helpers.php` SUBIDO 9-dic. Revisar ~12-dic esas etiquetas.
- **Revisar con el Lic. (pendiente del 9-dic 10:30):** cuántos de los 25 que apartaron en el live del 8-dic pagaron (anoche 3; SQL de
  citas desde 2026-12-08 20:30), `debug_whatsapp_sin_responder.php` y si llegó alguna alarma 🚨. Sin respuesta aún.
- **Grupo "despido injustificado" (9-dic, SEGUIR 10-dic con el Lic.):** cálculos por persona: oct 661, nov 535, dic 1-9 241 (~27/día);
  pagan asesoría solo 4-5 de cada 100. El Lic.: "ahí están los clientes potenciales" (juicios). Opciones dadas: A) lista "Posibles juicios"
  solo admin (despido injustificado + en plazo + CDMX/Edomex zona + monto > ~$50K) para llamarles; B) que el bot ofrezca llevar el caso
  (cambia la regla de oct "no hay contacto gratis"); o medir primero cuántos cumplen. Pendiente: ¿cómo cobra el juicio? NADA sin OK.
- **Conciliación en el bot (9-dic, revisadas 20 respuestas reales; propuesta A-H SIN OK aún):** A) "Conciliación y Arbitraje"/"junta" =
  Centro de Conciliación (el bot nunca dice "junta"; dijo "Tribunal antes llamado juzgado laboral" = falso); B) sin conciliación la fecha
  límite es para la SOLICITUD, no la demanda; C) contestar primero la pregunta concreta (no hay citas, ¿puedo demandar?); D) renuncia "por
  ambiente malo" = preguntar qué pasó (51-II); E) riesgo de trabajo: solo prestaciones IMSS se saltan conciliación (685 Ter III), el despido
  no; F) no contradecir al conciliador (684-E XI); G) lista negra = Art. 133 IX; H) `[veinte_dias_en_despido]` no atrapó "rescisión o despido
  ... 20 días por año". Revisar 5215611075425 (21:39 sin respuesta tras apartar).
- **Seguimiento "¿cómo te fue?" (9-dic, idea del Lic., le gustó; hacer DESPUÉS de A-H):** medido 8-nov a 9-dic: 122 dijeron "mañana" +
  evento (patrón/audiencia/firma/finiquito), 86 en ventana a las 6 pm, 24 regresaron solos, 63 objetivo (~2/día), pagaron 2 de 63.
  Diseño acordado: IA anota evento+fecha; cron 18:00 del día del evento SOLO dentro de 24 h, no regresó ese día, sin "no"/no escribir/
  pausado/bloqueado, 1 vez; a quien ya pagó solo pregunta. Texto: "Hola [nombre], ¿cómo te fue hoy en [...]? Si te ofrecieron algo o te
  pidieron firmar, cuéntame y lo revisamos." Prueba 3 semanas; apagar si <3-4 pagos o calidad Meta baja a rojo (hoy AMARILLO). Migración 087.
- **Control de pagos no reportados por socios (9-dic, EN ESPERA: "déjame pensarlo"):** el riesgo que ve el Lic. está en la CONCILIACIÓN
  (convenio en el Centro cobrado por fuera, sin rastro en acuerdos del Tribunal). Rechazadas: alertas por acuerdos del Tribunal y preguntarle al
  cliente por WhatsApp ("no me gusta"). Propuestas pendientes de decidir: A) correo del despacho en cada solicitud + robot que lee citatorios/actas;
  B) sin acta oficial (convenio/constancia/diferimiento) no se cierra la audiencia, la IA saca si hubo convenio y monto; C) seguimiento por folio de
  la solicitud; D) comparación por socio (asuntos que "se pierden" en conciliación y monto del convenio vs cálculo de liquidación). Solo admin, en
  "Ingresos por periodo". Recomendado: D ya, B+C después. NO hacer nada sin OK.
- **Bot blindado (9-dic, OK del Lic. "dale a las 4", "revisa que no vaya a fallar nada"):** (1) `api/bot_alarma_helpers.php`: push URGENTE a
  admins si el bot truena (shutdown + try/catch en whatsapp_webhook/relay), si la IA no contesta o si WhatsApp rechaza la respuesta (máx. 1 cada
  30 min por tipo; log `api/bot_alarma.log`); (2) `cron_reanudar_horario.php`: alarma si 5+ personas llevan 10 min-3 h sin respuesta (sin contar
  pausados, bloqueados, "gracias/ok" ni aviso de horario); (3) si truena, al cliente le llega `IA_FALLBACK_TEXTO` y el cron lo vuelve a contestar
  (antes el fallback contaba como respuesta y nunca se reintentaba); el cron ya no contesta a números bloqueados; (4) `scripts/verificar_zip.php`
  (dependencias del zip; con `--servidor=` compara con lo que el Lic. pega de `api/debug_version_archivos.php`) -> CORRERLO ANTES DE CADA ZIP.
  Además: "escribiendo..." se renueva cada 20 s también mientras la IA piensa (curl_multi en `ia_llamar_claude`); el letrero de arriba lo decide la
  app de WhatsApp. Respuestas >3,900 caracteres se parten en varias burbujas (bot y envío manual de Prospectos; error 100 del 8-dic 15:44).
  Todo con `function_exists`/`is_file` para que un archivo faltante no tumbe al bot. Probado con simulación completa (MariaDB + Meta/Anthropic
  falsos): normal, IA lenta, IA caída + reintento, la falla exacta del 8-dic, archivo faltante, respuesta larga, atraso y bloqueado. Zip SUBIDO 8-dic ~23:30 (noche del live). Comparado 8-dic 23:10 con debug_version_archivos.php: TODOS los archivos del bot iguales al repo. Diferencias viejas: falta `documentos_recategorizar.php` (botón de confirmar categoría de la IA en Documentos), `negocio_embudo.php` (desglose por canal del 16-nov, nunca entregado) y `debug_ver_cache_stats.php` (solo texto de fecha).
- **CAÍDA DEL BOT 8-dic (00:27 a ~21:30, en pleno live; 103 números sin respuesta):** el zip `ia_helpers.php` del 8-dic llevaba los arreglos
  del 7-dic (commit 2c0f3a4) pero `whatsapp_helpers.php` del servidor era del 2-dic -> `whatsapp_texto_pide_no_escribir()` no existía y el
  bot tronaba antes de contestar. Zip URGENTE con los 7 archivos de 2c0f3a4 SUBIDO 8-dic 21:28; el bot volvió a contestar 21:30 (confirmado por el Lic.). Los pendientes de menos de 24 h los contesta solo `cron_reanudar_horario.php` (cada 15 min). 9-dic: revisar `debug_whatsapp_sin_responder.php`. **REGLA: antes de mandar ia_helpers.php,
  revisar con `debug_whatsapp_sin_responder.php` (fechas de archivos) y `git log` qué archivos que lo acompañan siguen viejos en el servidor.**
  Diagnóstico rápido de "el bot no contesta": `api/debug_whatsapp_sin_responder.php` (+ `debug_ver_log_whatsapp.php` para rechazos de Meta).
- **Ventas dic (8-dic):** 1-7 dic $21,192 (mejor arranque; oct $62,371 fue el mejor mes, nov $42,083); proyección dic $65-100K.
  Pagan/apartan 22% (lo más bajo); apartados para 2+ días después: 69 de 135 y pagan 12% (vs ~30%). Propuesto A) ofrecer hoy/mañana
  primero y B) más tiempo para pagar si la cita es lejana: **el Lic. dijo "por ahora no"**. No insistir tras "yo aviso" (caso
  5212212580028, "ya empieza a ser incómodo"): `ia_cliente_pospone()` ampliada + `ia_cliente_avisa_sin_fecha()` en los candados
  `sin_dinero_sin_fecha` y `despedida_sin_horarios` + regla en los 2 prompts. Zip `api/ia_helpers.php` SUBIDO 8-dic. Revisar en 2-3 días quejas de insistencia en la revisión diaria.
- **Prueba 344/2024 (id 126, Denys Martínez vs SEPOMEX, 6-dic):** tenía 0 avisos/acuerdos. Corrida a mano: la cuenta Mariana Centeno (Mcentenoj)
  SÍ lo ve; registra avisos (sin PDF) pero el visor del PJF da ERR_TOO_MANY_REDIRECTS (también a mano al Lic. = falla del portal; no tocar código).
  2a corrida (Lic. ya sin sesión abierta en el portal): PDFs 1-4 recuperados y avisos 1-7 OK -> probable causa = misma cuenta abierta a mano y por el robot a la vez. Regla: no usar la cuenta en el portal mientras corre el robot.
  Esperar a que las corridas bajen PDFs y promociones; luego la IA debe llenar etapas y, si un acuerdo trae número, la pestaña Amparo ->
  y el robot buscar ese amparo en la sesión colegiados. Revisar con el SQL de avisos/acuerdos/historial (usuario_id NULL) del id 126.
  **FUNCIONÓ TODO SOLO (6-dic):** 68 acuerdos + 44 promociones (77 archivos, 0 fallas); la IA llenó la pestaña Amparo con 929/2025 y 950/2025
  (Decimotercer Colegiado del Trabajo) y la siguiente corrida bajó acuerdos y promociones del 929/2025 en colegiados. 427/2024 (Lesly, corregido
  a mano sin "-I"): 46 acuerdos + 29 promociones (84 archivos), 0 fallas. Pendiente: ver el 950/2025, la cita de `amparo_ia` (¿2 amparos reales?)
  y la contrarréplica 23-ene-2025 (¿fecha de notificación?).
- **Contexto de acuerdos para la IA (7-dic, OK del Lic., caso 427/2024 Lesly):** informe ejecutivo, auditoría y supervisor tomaban "los 12
  más recientes" por hora de DESCARGA -> tras bajar de golpe juicio + amparo 417/2025, el informe solo vio el amparo viejo. Ahora
  `expediente_contexto_acuerdos_ia()` (expediente_helpers.php): orden por FECHA DEL ACUERDO, últimos 10 del juicio + 5 de cada amparo
  (supervisor 6/3). Zip: expediente_helpers, expediente_resumen_ejecutivo, cron_auditoria_expediente_ia, cron_generar_preguntas_supervisor. SUBIDO 7-dic.
  Informe: `max_tokens` 400 -> 900 en `ia_generar_resumen_expediente()` ("Próxima acción" salía cortada). Zip `api/ia_helpers.php` SUBIDO 7-dic.
- **Documentos por fecha del acuerdo (7-dic, decisión del Lic. "A" = una sola lista por fecha):** pestaña Documentos (v194: SIN agrupar por categoría, "arriba lo más reciente"; fecha = 1o la del aviso del portal [avisos_boletin.documento_id], luego IA) ordena
  por `fecha_documento` (ia_fecha_acuerdo; si no, fecha del nombre del robot; si no, día de subida) y número de acuerdo; columna Fecha
  muestra la del acuerdo + "subido ...". Zip: documentos_list.php, app.js v193, index.html, sw.js v118; v194 + fecha del portal SUBIDOS 7-dic, el Lic. confirmó "ya quedó".
- **Etapas después del amparo (7-dic, OK del Lic., caso 427/2024: "Situación actual" se quedaba en "Amparo directo presentado"):**
  nuevas `amparo_resuelto` (Amparo resuelto / ejecutoria recibida) y `ejecucion` (Ejecución de sentencia, Título Quince, Art. 939 y ss. LFT),
  sin plazo automático, en ETAPAS_DEF/ETAPA_KEYS/ETAPA_LABELS/TERMINOS_ORDEN_ETAPAS. La IA las llena con cita: amparo_resuelto = "se concede/niega/
  sobresee", "ejecutoria", "cumplida"; ejecucion = PRIMER requerimiento de pago / reinstalación / embargo (aquí la orden SÍ es el hecho; FECHA =
  la del acuerdo). Zip: ia_helpers, expediente_helpers, terminos_helpers, app.js v195, index, sw v120. SUBIDO 7-dic.
  "La IA debe actualizar todo" (Lic.): regla de ejecución afinada ("reinstalación" sola no basta; zip ia_helpers SUBIDO 7-dic) + SQL que pone
  ia_analizado_en=NULL a los avisos cuyo ia_resumen habla de requerimiento/reinstalación/embargo/ejecutoria/amparo concedido-negado-sobreseído: CORRIDO 7-dic, 48 acuerdos de 3 expedientes. FUNCIONÓ: Lesly quedó sola en "Ejecución de sentencia" desde 07-oct-2026 (captura del Lic. 7-dic).
- **Asignación de socios (6-dic, decisión del Lic.):** el socio que crea un expediente queda asignado (ya era así); el ADMINISTRADOR
  debe elegir socio al crear ("+ Nuevo" con ventanita `elegirSocioParaNuevo()`, "Nuevo con IA" con select; servidor `expediente_validar_socio()`).
  "Socio asignado" solo lo cambia un administrador; "Segundo socio" el administrador o el socio asignado (candado en `expedientes_update_interno.php`
  + casillas bloqueadas en Editar datos). Cada movimiento (y cada alta) avisa al celular: al que recibe ("Te asignaron…", con preguntas pendientes),
  al que lo pierde y a TODOS los administradores salvo quien lo hizo (`expediente_avisar_asignacion()`); push abre `?expediente=ID`.
  Zip: expediente_helpers, expedientes_create, expedientes_datos_ia_subir, expedientes_update_interno, app.js v192, index, sw v117. SUBIDO 6-dic.
- **Número de expediente solo "N/AAAA" (6-dic, decisión del Lic., caso 427/2024-I de Lesly):** la IA de alta guarda `exp` solo como
  número/año (`datos_ia_normalizar_valor()`; un folio sin número/año no se llena). Todos los robots comparan número/año; el Federal
  comparaba exacto y ahora tiene respaldo 'N:'+número/año (si 2 federales comparten número/año, no cruza). Zip: datos_ia_helpers.php + federal.js SUBIDO 6-dic.
- **Amparos desde acuerdos (6-dic, OK del Lic.):** la IA de acuerdos (PARTE 5, `ia_parsear_amparos()`) reporta amparos/recursos SOLO con número
  asignado y cita literal que lo traiga; `ia_aplicar_amparos()` (expediente_helpers.php, en los 2 crons; nunca con aviso descartado ni promociones)
  lo agrega al siguiente renglón libre de la pestaña Amparo como N/AAAA (así sale en el portal; `amparo_numero_corto()`), marca amparo activo,
  push y Actividad de la IA (`amparo_ia`). Nunca borra/cambia lo capturado, nunca fechas ni plazos, nunca el número del propio juicio. Mismo
  tipo+órgano con otro número -> "Preguntas al abogado" (`etapa_key='amparo_ia'`, contesta "agregar"/"dejar"). El robot Federal compara solo
  número/año (`claveAmparo()`), así "AD 123/2026" capturado ya cruza con "123/2026". Zip por subir: ia_helpers, expediente_helpers, 2 crons,
  supervisor_pregunta_responder, app.js v191/index/sw v116 + federal.js: SUBIDO 6-dic. Sin migración. Revisar `amparo_ia` en Actividad de la IA con el próximo acuerdo de amparo.
- **Zip v=190 (6-dic, "dale a todo" del Lic.; SUBIDO 6-dic con 086 corrida y federal.js copiado; incluye v=189):** (1) en "Nuevo con IA" el recuadro de WhatsApp va ARRIBA con
  botón "📋 Pegar de WhatsApp"; (2) chip "🆕 Recientes" en Expedientes (orden por `meta.creado_en`, muestra "Alta: fecha") y etiquetas
  "🤖 Alta con IA" (historial 'Expediente creado con IA%') / "🤖 Datos por IA" (historial de 'IA (datos del expediente)'), calculadas en
  bootstrap para todos; (3) **Instancias del amparo** (pestaña Amparo, 5 renglones: tipo, órgano [Colegiados 1o/2o Circuito, SCJN
  Pleno/1a/2a Sala, otro], número, fecha de notificación, presentación, "Ya se presentó"), JSON en `expedientes.amparo_instancias`
  (086); renglón 1 = `amparo_tribunal/amparo_expediente` (lo viejo se muestra como renglón 1 sin SQL). Plazos (días hábiles desde el día
  siguiente a la notificación, como el amparo directo): revisión y ADR 10 (Art. 86 LA), queja 5 y queja contra suspensión 2 (Art. 98),
  reclamación 3 (Art. 104), adhesivo 15 (Art. 181), indirecto 15 (Art. 17). Salen en Términos por desahogar, avisos y Agenda ("Marcar
  presentado"). **No se pudo abrir el texto de la Ley de Amparo en scjn.gob.mx desde esta sesión: el Lic. debe confirmar esos días.**
  Robot Federal vigila todos los números (`amparo_numeros` en expedientes_monitorear.php); SCJN no está en ese portal. Arreglado de paso:
  "Marcar amparo presentado" en la Agenda borraba tribunal y número del amparo.
- **Alta con IA (6-dic):** 085 corrida y zip SUBIDO 6-dic. v=189 (pedido del Lic.): los archivos se SUMAN a una lista (antes elegir otro reemplazaba), ✕ para quitar,
  "📷 Tomar foto" y la demanda acepta varios archivos (zip: app.js, index.html, sw.js, expedientes_datos_ia_subir.php). Probar con una demanda real y revisar Actividad de la IA / `[datos_ia]` en ia_debug.log. La 085 deja para releer las
  demandas y constancias ya subidas (completa los juicios activos poco a poco, 4 cada 15 min): avisar al Lic. del costo.
- **Ventas vs octubre (6-dic, SQL semanal):** semana 30-nov = $11,976 asesorías (24 pagos, 3.9 por cada 100 nuevos, igual que oct ~4)
  + 22 cursos (antes 1-6/semana) ≈ $18,500, mejor semana desde octubre; 16 y 23-nov fueron el bache ($5,988 c/u, 2.5 por 100).
  Punto débil: apartaron 100 y pagaron 24 (oct: 3-4 de cada 10 que apartan). **9-dic (OK del Lic. "si dale"):** revisar uno por uno a los
  que apartaron y no pagaron y proponer arreglos; también errores por día y etiquetas del 6-dic. Recordatorio programado en la sesión del 6-dic
  (9-dic 10:00, trig_014rwL71wxP8mVv9NV33igLv); SÍ llegó el 9-dic y se le dieron los SQL (ventas por semana, apartaron sin pagar desde 4-dic, bot_revisiones por día) + pedir captura de debug_candados_resumen.php y debug_ver_cache_stats.php; el Lic. NO mandó resultados (11-dic): esta revisión SIGUE PENDIENTE, volver a pedírselos.
- **Revisión del bot del 5 y 6-dic (7-dic, OK del Lic. "si arregla del 1 al 8"):** (1) "ya no me escribas / deja de mandarme mensajes"
  (`whatsapp_texto_pide_no_escribir()`): mensaje fijo `IA_TEXTO_NO_ESCRIBIR` sin IA ni horarios (log `[no_escribir]`) y los crons automáticos
  (seguimiento calculadora/plantilla, cursos, pago pendiente, rescate, recordatorios) se saltan a quien tenga eso como ÚLTIMO mensaje
  (`whatsapp_pidio_no_escribir()`); si vuelve a escribir, todo normal (decisión del Lic.: "que ya no se le moleste"). (2-4) `ia_candado_conversacion_7dic()`:
  `[plazo_post_constancia]` ("30 días tras la constancia"), `[total_omitido]`, `[total_sumado_a_mano]`, `[repite_mensaje]`. (8) `calcular_horas_extra`
  acepta `horario_por_dia` y PHP suma (`horas_extra_sumar_horario()`; caso 2718: 42 h, no 53). Prompt (2 versiones, "Reglas del 7-dic"): pena del
  convenio >= salario diario (684-E final), preguntar QUIÉN hizo el acoso, renuncia el mismo día. **Criterios del Lic. (7-dic):** A) dejar de pagar
  una parte del salario (sábado, bono fijo) = Art. 51 fracc. V; B) descuentos indebidos repetidos: el plazo de 30 días se reanuda con cada uno;
  C) gritos/humillaciones de jefe o supervisor = malos tratos 51-II (aunque diga "yo decidí irme"). Pruebas 512/512. Revisar ~9-dic esas etiquetas.
  SQL dado para marcar atendidas las revisiones del 2 al 4-dic (¿corrido?). Zip `revision_bot_7dic.zip` (7 archivos api/) ENTREGADO 7-dic, ¿SUBIDO?
  Pregunta abierta al Lic.: ¿la reanudación de los 30 días aplica también a faltas de pago repetidas (cada sábado sin pago)? Hoy solo descuentos.
  Pendiente: SQL de las revisiones media/baja del 5 y 6-dic (dado 7-dic, sin respuesta).
- **Revisión del bot del 2 al 4-dic (6-dic, OK del Lic. "arreglos del 1 al 9 ok"):** de ~95 conversaciones, ~35 ya estaban arregladas,
  ~30 falsas alarmas, ~20 errores reales. Hecho: (1) aviso del límite de 30 mensajes = `WHATSAPP_AVISO_LIMITE` (whatsapp_procesar.php):
  ofrece la asesoría $499 y "contéstame HORARIOS" (sin "Por hoy ya platicamos bastante": el Lic. dice que suena grosero; el viejo prometía
  "un abogado te contacta"); (2) `ia_texto_dice_cita_apartada()` ampliada ("ya tienes apartado", "te apartamos", "quedó asegurada") y si solo
  hay recordatorio de pago dice "ese día te escribo para apartarlo"; (3-7) `ia_candado_conversacion_6dic()`: `[precio_sin_contestar]`,
  `[prescrito_sin_conciliacion]`, `[vencido_con_indemnizacion]`, `[calculadora_descalificada]`, `[veinte_dias_en_despido]`, `[conceptos_sin_monto]`;
  cierre de "dos sucursales" cuenta como cierre; (8) prompt (2 versiones, "Reglas del 6-dic-2026"); (9) revisor: no marca horas extra/salarios
  caídos que sigan el método, ni "Se liberó"/no contestó como venta perdida.
  **Criterios nuevos del Lic. (6-dic):** A) no dar de alta en el IMSS = falta de probidad del patrón, Art. 51 fracc. II; B) "acuerdo para salir
  en buenos términos" = mutuo consentimiento (Art. 53-I): finiquito + prima de antigüedad solo con 15+ años, los 3 meses solo si el patrón acepta;
  C) plazo de despido vencido = SOLO finiquito (calculadora despido/justificado; incluye prima de antigüedad), ni como referencia el total;
  D) patrón detenido/preso y se acabó el trabajo = Art. 434 (3 meses + prima, Art. 436); E) trabajadora del hogar: SÍ dar horas extra con
  calcular_horas_extra + "la cantidad debe revisarla el Lic. Rubén en la llamada". IMSS (6-dic, Lic.): mientras siga SIN alta los 30 días del Art. 52
  no corren (tracto sucesivo); si ya lo dieron de alta, 30 días desde el alta (prompt 2 versiones + revisor; SUBIDO 6-dic junto con asesorías individuales).
  Asesoría en grupo (2337, 6-dic, Lic.): las asesorías son INDIVIDUALES; cada compañero aparta y paga la suya ($499) desde su WhatsApp. Zip `api/ia_helpers.php` + `api/whatsapp_procesar.php` SUBIDO 6-dic (versión final
  con el límite quitado). **Límite de 30 mensajes QUITADO (6-dic, decisión del Lic.: "se enfría la plática, el objetivo es vender"):**
  `WHATSAPP_LIMITE_ACTIVO = false` en whatsapp_procesar.php (ya no servía: cron_reanudar_horario contestaba lo pendiente 10-25 min después).
  Vigilar costo del bot en debug_ver_cache_stats.php; si alguien abusa, proponer un tope alto (ej. 150/día). Revisar ~9-dic esas etiquetas en ia_debug.log.
- **Contracargos de Mercado Pago (5-dic, decisión del Lic.; contracargo 190880267359, cita 1258, MP quitó los $499 como "pago de deuda"):**
  (A) el título del pago en MP dice "Asesoría legal telefónica de máximo 1 hora con Lic. Rubén Buerhend el vie 27-nov-2026 a las 4:00 pm —
  llamada del 5579913025 al <cliente>" (`citas_descripcion_servicio()`); (B) sin horas de inicio/fin: al "Marcar atendida" (con confirmación)
  le llega al cliente "Tu asesoría telefónica se realizó hoy a la hora acordada del 55 7991 3025 a tu número ..." (`citas_texto_constancia()`,
  log `[constancia_asesoria]`; fuera de 24 h WhatsApp no deja y avisa); (C) botón "📄 Evidencia" en la cita y en el prospecto:
  `api/cita_evidencia.php?id= | ?operacion= | ?telefono=` = PDF (dompdf; sin él, HTML para imprimir) con operación, servicio, teléfonos,
  atendida/constancia y la plática completa con hora. Migración 083 corrida y zip SUBIDO 5-dic (app.js v=181, sw v105). Probar con la siguiente asesoría atendida.
  **2a parte (5-dic, OK del Lic. "puerta cerrada"):** la constancia termina con "¿Nos confirmas que recibiste tu asesoría? Responde SÍ o NO"
  (un solo mensaje). Respuesta (72 h, `whatsapp_procesar.php` + `citas_clasificar_respuesta_constancia()`): SÍ = se guarda y se agradece;
  NO / "no me llamaron" / "se cortó" = mensaje fijo, bot pausado y push "🚨 Dice que NO recibió su asesoría"; dudoso ("ok", "gracias") = bot normal.
  Botón "No contestó": "...te llamó 2 veces del 55 7991 3025 a tu número ... y no fue posible contactarte. Como se indicó al confirmar tu
  pago, en ese caso no aplica devolución ni reprogramación." Cualquier respuesta a ese aviso = bot pausado + push (el bot no promete nada).
  El PDF agrega titular de la tarjeta, pagador y correo según MP (`mercadopago_obtener_pago()`), resultado y respuesta. Log `[constancia_respuesta]`.
  Al marcar "No contestó", el Lic. debe guardar captura del registro de llamadas (el sistema no sabe si marcó).
  **Texto final (5-dic, Lic.: "mensaje completo, que no haya lugar a dudas" + "con éxito"):** "Tu asesoría legal telefónica de máximo 1 hora
  con el Lic. Rubén Buerhend se realizó con éxito hoy sábado 5 de diciembre de 2026, a las 4:00 pm, con llamada del 55 7991 3025 a tu número
  ..." y "Hoy <fecha>, a las <hora>, hora de tu asesoría legal telefónica pagada, el Lic. ... te llamó 2 veces ...". Fuera de 24 h van con
  PLANTILLAS de Meta `constancia_asesoria` y `asesoria_no_contesto` (3 variables: fecha larga, hora, teléfono del cliente; `asesoria_no_contesto` quedó en Meta como "English" -> se manda con idioma `en` (zip SUBIDO 5-dic); texto exacto en
  `citas_texto_*(..., plantilla=true)`). Zip SUBIDO 5-dic (app.js v=183). Plantillas ACTIVAS en Meta 5-dic (Meta las pasó a Marketing). **6-dic (decisión del Lic.): la constancia YA NO lleva "¿Nos confirmas...? Responde SÍ o NO"** (termina en "Gracias por tu confianza."; plantilla `constancia_asesoria` EDITADA en Meta y zip SUBIDO 6-dic, app.js v=184); las respuestas de 72 h se siguen vigilando ("no me llamaron" = push + pausa); mientras, fuera de 24 h sale
  "no se pudo mandar" (la cita sí queda marcada).
- **"Espero a enero" con causa de rescisión (5-dic, OK del Lic. "si dale"; vendedor con humillaciones/discriminación por origen y
  sueldo base que le quitan en enero; el bot citó Art. 133 XII/XIII y prometió "recordatorio para enero"):** prompt (2 versiones) +
  `ia_candado_conversacion_5dic()`: `[espera_con_rescision]` (quiere esperar semanas/meses + causa Art. 51 sin "30 días" -> avisar
  Art. 52 en condicional y ofrecer horarios), `[recordatorio_prometido]` (promete recordatorio/escribirle sin ser el día del dinero);
  `[error_fijo:art133_acoso]` (133 XII/XIII = solo acoso sexual; malos tratos = 51-II/IX; discriminación = Art. 3). La herramienta
  `programar_recordatorio_pago` es SOLO para el día del dinero (fuera de 24 h llega la plantilla genérica `despues_de_24_h`).
  Zip `api/ia_helpers.php`. Revisar esas etiquetas ~8-dic.
- **"Reiniciar" el sistema en un aparato (5-dic, OK del Lic.; la Lic. Lindsay se queda en "Cargando" en iPhone Y Mac, Safari):**
  `api/reiniciar.php` (en /api/ para que el service worker no la intercepte) borra service worker, cachés y localStorage
  (+ header Clear-Site-Data) y manda a /sistema/. index.html: liga "Reiniciar" SOLO al minuto de "Cargando" (decisión del Lic. 5-dic: a los 8 s era muy pronto) y en el
  aviso rojo. Probado en Chromium. Dato clave: sesiones_log sin intentos en 2 días = ella YA tiene sesión y se atora DESPUÉS
  (auth_me / refreshBootstrap con ~15 `await` seguidos sin tiempo límite); si el reinicio no basta, proponer tiempo límite + mostrar qué paso se atora.
- **iPhone de la Lic. Lindsay (4-dic, OK del Lic.):** su iPhone SÍ está registrado (2 suscripciones Apple, 9-nov y 1-dic) y Apple acepta
  los avisos. Arreglo (app.js v=179, style.css v=13, sw.js v103): menú con alto `100dvh` + margen inferior (en iPhone el pie quedaba
  escondido), "Probar notificación" aparece al activar sin reabrir, y en iPhone sin instalar el mensaje explica "Agregar a pantalla de
  inicio". SUBIDO 4-dic. Ella ve PANTALLA BLANCA (iOS 26.5.2): v=180 muestra "Cargando…" y, si falla al abrir, aviso rojo con el error exacto + Reintentar (index.html), SUBIDO 4-dic. Pedir su captura. Pendiente: que ella revise Ajustes → Notificaciones → Exp. Laborales y Concentración, y que diga qué ve cuando "no abre".
- **Contestación solo si "se tiene por contestada" (4-dic, decisión del Lic., 824/2026):** acuerdo del 03-12 tuvo por PRESENTADA la
  contestación y se RESERVÓ acordarla (competencia, Arts. 701/703/704; 3 días a las partes, ese término sí lo puso bien la IA); la IA llenó
  "Contestación recibida" 02-12 -> réplica falsa (Art. 873-B corre con el traslado). `ia_evento_cita_invalida()`: contestacion_recibida exige
  "por contestada" (o "se tiene a ... dando contestación", 501) y rechaza "se reserva". SQL de borrado del 824 CORRIDO 4-dic. Zip `api/ia_helpers.php` SUBIDO 4-dic.
- **Supervisor: fecha en la etapa equivocada (4-dic, OK del Lic., caso 824/2026):** la pregunta de "Contestación" preguntó cuándo se
  NOTIFICÓ; la Lic. Lindsay contestó 10-nov (notificación) y quedó como contestación -> réplica falsa "venció hace 10 días". SQL CORRIDO 4-dic
  (etapa borrada; emplazamiento 10-nov se queda). Código: la pregunta debe nombrar su etapa (si no, pregunta fija `supervisor_pregunta_fija()`,
  log `[pregunta_supervisor_otra_etapa]`); al responder, la fecha solo se aplica si la respuesta no habla de otra etapa
  (`supervisor_respuesta_de_otra_etapa()`) y la IA dice ETAPA_CONFIRMADA SI; si no, `auditoria_ia_rechazo_*` + `[supervisor_respuesta_otra_etapa]`.
  Zip: `api/ia_helpers.php`, `api/supervisor_pregunta_responder.php`. Revisadas las 5 "aplicada": 1296 contestación 18-ago = emplazamiento
  (SQL de borrado DADO 4-dic); 463 y 26 bien. 463 audiencia preliminar "celebrada" 24-nov (la capturó a mano la Lic. Lindsay el día del acuerdo;
  agendada 12-ene-2027): SQL CORRIDO 3-dic. Etapas (app.js v=176, OK del Lic.): una fecha de "celebrada" NUEVA no puede ser futura ni anterior
  a la fecha agendada (alerta y no guarda; solo revisa fechas cambiadas, `data-orig`). Zip app.js + index.html + sw.js v100. v=177 (pedido del Lic.): etiquetas "Audiencia preliminar" / "Audiencia de juicio" sin "celebrada" (solo en app.js; el PHP de la IA sigue igual) y palomita sin fecha avisa en vez de descartarse en silencio. v=178 (OK del Lic., la Lic. Lindsay palomeaba la audiencia agendada y le salía el aviso): en audiencias/citatorios la palomita = "tiene fecha" (agendada o celebrada), sale marcada sola con fecha agendada y solo avisa si no hay ninguna fecha; CELEBRADA sigue siendo solo "Fecha en que se celebró". Probado en copia local. SUBIDO 4-dic (supervisor y etapas v178).
- **Apartado sin soltarse mientras escribe + un solo "Se liberó" (3-dic, OK del Lic. "solo A y C"; noche 2-dic: 19 apartaron, 1 pagó):**
  casos 5215537028074 (se le liberó MIENTRAS mandaba sus datos) y 5213339470383 (dos "se liberó"). `citas_expirar_pendientes_vencidas()`
  no libera si la persona escribió en los últimos 30 min (`CITAS_GRACIA_ACTIVO_MINUTOS`; el link de MP dura 2 días); "te quedan 10 min"
  solo tras 20 min callado; "Se liberó" se mide desde el vencimiento real (`citas_momento_vencimiento()`) y una vez cada 24 h por persona.
  NO se hizo (B, rechazado): aceptar "pago un día antes". Probado en MariaDB local. Zip SUBIDO 3-dic (`api/citas_helpers.php`,
  `api/cron_recordatorio_pago_pendiente.php`). Medir: de los que apartan de noche, ¿cuántos pagan? (era 1 de 19).
  3-dic tarde: caída momentánea del hosting (login "No se pudo conectar", panel Ferozo colgado); volvió sola. Escribirle a mano al 5215527279297 (cita 1307, 8 intentos con CVV mal).
- **Hora en la Agenda (3-dic, OK del Lic.):** pagos programados y pendientes/términos llevan "Hora (opcional)" (`hora_valida_o_null()`
  en expediente_helpers.php). Calendario: primero lo de "todo el día" (ficha con contorno, sin barra) y luego lo que tiene hora, en orden.
  La IA solo pone hora si el acuerdo la dice (audiencias "otra" guardadas como pendiente ya llevan su hora). 082 corrida y zip SUBIDO 3-dic
  (app.js v=175, index.html, sw.js v99, update_pagos, update_pendientes, bootstrap, expediente_helpers, portal_cliente).
- **Hora de audiencias (2-dic, OK del Lic., caso 628/2026):** la IA de acuerdos agendaba el día pero tiraba la hora. Ahora
  `ia_aplicar_etapa_sugerida()` guarda la hora (columna `hora`, "Hora agendada"); si la etapa ya tenía esa fecha sin hora, la
  completa; nunca cambia una hora ya puesta (si viene otra, `auditoria_ia_rechazo_*`). Prompt PARTE 4: hora en 24 h, sin adivinar.
  Zip: `api/expediente_helpers.php` + `api/ia_helpers.php`; SQL del 628 CORRIDO 2-dic (09:30, 1 fila). Zip SUBIDO 2-dic. Revisar que el próximo acuerdo con audiencia traiga la hora sola.
- **Bot, revisión del 1-dic (2-dic, OK del Lic.):** 32 hallazgos, 12 reales. Respetar el "no" (`ia_cliente_dijo_que_no()` y
  `ia_cliente_pospone()` ampliadas: "por el momento no", "fue suficiente", "me pongo en contacto", "lo consulto con mi familia"; "por el
  momento no tengo dinero" NO es un no). `ia_candado_conversacion_2dic()`: `[insiste_tras_no]`, `[ya_tiene_abogado]`, `[faltas_a_proposito]`,
  `[horas_extra_a_mano]`. `[error_fijo:art73_festivo|art331_prima|art516_despido|esperar_despido|imss_no_paga]`. Prompt: respetar el no,
  ya tiene abogado, contestar primero si lo atienden desde otro estado, faltas a propósito. Zip `api/ia_helpers.php` SUBIDO 2-dic (con link nuevo). Revisar ~5-dic
  esas etiquetas y `[link_nuevo]` en ia_debug.log (¿pagaron?). 1995 "no me carga el link" (2-dic, decisión del Lic.: "dales 30 min extra, la prioridad son
  las ventas"): `confirmar_horario_asesoria` con `link_nuevo=true` genera link NUEVO del mismo horario y reinicia `creado_en` (otros
  30 min, recordatorio de nuevo); log `[link_nuevo]`. El pago de cualquiera de los 2 links confirma la cita (external_reference = id).
- **Llamada sin "WhatsApp" (2-dic, pedido del Lic.: la gente cree que es videollamada):** quitado "de WhatsApp" en confirmación de pago
  (`mercadopago_webhook.php`), recordatorio de 1 h (`cron_recordatorio_asesoria.php`), `debug_agendar_sin_pago.php` y prompt. La
  plantilla Meta `recordatorio_1_hora` no lo dice. + candado `[error_fijo:llamada_whatsapp]`. Zip SUBIDO 2-dic.
- **Pago de la asesoría (2-dic, OK del Lic., tras revisar 32 apartados sin pago):** 10 no volvieron a escribir, 7 "ok/gracias",
  4 sin dinero ese día, 2 confundidos ("¿es videollamada?", "¿cuánto es?"); 6 de 25 apartaron a las 8-9 am. Cambios: apartado de
  **60 min** (`CITAS_HOLD_MINUTOS`, recordatorio a los 50), candado `[link_sin_precio]` (link de MP sin "$" no sale), y tras un "no" el bot
  ofrece el **documento de $49** si hay cálculo (decisión del Lic.: segunda opción más barata). Zip: `api/ia_helpers.php`,
  `api/citas_helpers.php`, `api/mercadopago_webhook.php` SUBIDOS 2-dic. Medir pagan/apartan (era 37%) y doc_49 por día (era ~0) a partir del 3-dic.
- **Bot contesta de 7:00 am a 12:00 de la noche (2-dic, decisión del Lic.):** del 10-nov al 2-dic, 931 de 1,383 nuevos (2 de cada 3)
  escribieron de noche (774 entre 9 y 11 pm, tras los lives) y pagaban 2.4% vs 4.2% de día por esperar a las 8 am. `bot_contesta_ahora()`
  (whatsapp_helpers.php, hora >= 7) en `whatsapp_procesar.php` y `cron_reanudar_horario.php`; de 12 a 7 solo el aviso con el horario nuevo
  (`WHATSAPP_MENSAJE_FUERA_HORARIO`; el texto viejo queda en `..._VIEJO` para reconocerlo). Los mensajes que mandamos PRIMERO siguen
  8:00-19:00 (`dentro_de_horario_atencion()`). "No es creíble contestar a las 2 am" (el Lic.). Estimado: +$5,500 a +$10,500 al mes.
  Medir en 2 semanas (~16-dic) con el SQL por hora (nuevos y pagaron por HOUR del primer mensaje); si no mejora, regresar a 8.
  Zip: `api/whatsapp_helpers.php`, `api/whatsapp_procesar.php`, `api/cron_reanudar_horario.php`, `api/ia_helpers.php` SUBIDOS 2-dic.
  Ferozo (3-dic, captura): `cron_reanudar_horario.php` corre */15 a TODAS las horas -> no hay que cambiar nada. 1a noche (2-dic):
  182 nuevos de 8 pm a 12 am, 182 contestados en <10 min, 13 apartaron, 1 pagó esa noche; revisar si pagan los otros 12.
  Cursos en esa 1a noche (20-24 h): 11 pidieron link, **5 pagaron** (4 procesal, 1 actas) = $1,495; antes 1-6 cursos por SEMANA.
- **Pago de asesoría rechazado (3-dic, OK del Lic. "dale"; 2 rechazos la 1a noche con bot en el live):** el webhook ya guardaba
  `ultimo_motivo_rechazo` (status_detail de MP). Ahora, si MP RECHAZA, `mp_webhook_avisar_rechazo()` (mercadopago_webhook.php) le escribe
  al cliente "Tu banco no aceptó el pago de tu asesoría ($499): <motivo>" (`mp_motivo_rechazo_texto()`, mercadopago_helpers.php), reinicia
  `creado_en` (otros 60 min, mismo horario) y reenvía el mismo link. 1 vez cada 10 min, máx. 3 intentos; log `[pago_rechazado_aviso]`.
  Zip: `api/mercadopago_webhook.php`, `api/mercadopago_helpers.php`, `api/ia_helpers.php` SUBIDOS 3-dic. Revisar `[pago_rechazado_aviso]` en ia_debug.log y si los avisados pagan.
  Rechazos 1-nov a 3-dic: 11 personas (52 intentos), 7 pagaron al final, 4 perdidas (~$2,000): fondos 3, CVV 2 (16 intentos),
  fecha 1, high_risk 1 (8), tarjeta no activada 1 (8), límite 1, other 1, revisión manual 1. Repiten la MISMA tarjeta muchas veces.
- **Rescate 9 am de apartados sin pago (3-dic, OK del Lic.):** los seguimientos de la
  calculadora saltan a quien apartó, así que quien apartó y no pagó solo recibía "Se liberó el horario" (incluso de madrugada).
  Hecho en código (rama): `cron_recordatorio_pago_pendiente.php` a las 9 am, una vez, a quien apartó AYER y no pagó: si su horario sigue
  libre lo re-aparta (misma cita y link, otros 60 min) y si no ofrece 2 horarios (`citas_mensaje_rescate()` en citas_helpers.php,
  prefijo `CITAS_PREFIJO_RESCATE`); "Se liberó" solo con `bot_contesta_ahora()`. Excluye pagados/re-apartados/pausados/"no"/
  recordatorio de dinero/fuera de 24 h. PROBADO en MariaDB local 3-dic (re-apartado, horario pasado, ocupado, pagó después, dijo no,
  pausado, 2a corrida sin repetir). Texto APROBADO por el Lic. 3-dic; zip (cron + citas_helpers + ia_helpers) SUBIDO 3-dic. Revisar `[rescate_9am]` en ia_debug.log y si pagan.
  Mismo zip: asesorías se venden hasta **1 hora antes** (decisión del Lic. 3-dic; antes 3 h): default de `citas_calcular_horarios_disponibles()` =
  `CITAS_ANTICIPACION_MINIMA_HORAS` (1); prompt: si el horario empieza en <2 h, pedir pagar en ese momento.
- **Bot, revisión del 2-dic (3-dic, OK del Lic.):** al "sí" el bot da 2-3 horarios A ESCOGER (decisión del Lic.: apartar uno que no pidió
  es invasivo; reemplaza la regla del 30-nov de "recomendar UNO"); cuando escoge, aparta y manda link sin volver a preguntar. Candados
  `ia_candado_conversacion_3dic()`: `[eligio_sin_apartar]`, `[hoy_equivocado]` ("hoy jueves" el miércoles de noche), `[vacaciones_pregunta_con_total]`,
  `[concepto_omitido]` (concepto de la calculadora con monto fuera del mensaje); `[cita_vencida]` ahora atrapa "quedó listo tu horario" y
  "te dejo apartado"; aviso si el cliente dijo "me deben N días de vacaciones" y se pasó 0. Zip `api/ia_helpers.php` SUBIDO 3-dic. Revisar esas etiquetas ~6-dic.
- **Revisor afinado (3-dic, OK del Lic.: "es importante tener números para tomar decisiones"):** cada hallazgo guarda su `tipo` y su
  `gravedad` en orden fijo; ya no cuenta como legal: temas extra que el cliente no preguntó, tono seguro, equivalencias, ni problemas de venta.
  Revisión a mano del 2-dic: de 55 hallazgos "legales", ~18-20 conversaciones con error real (~15-17 por cada 100; vacaciones es el más común).
  Zip `api/ia_helpers.php` SUBIDO 3-dic. 1a fila limpia = 3-dic (se revisa la madrugada del 4). Medir con:
  `SELECT fecha, COUNT(*) revisadas, SUM(hallazgos LIKE '%"tipo":"legal"%') legal, SUM(hallazgos LIKE '%"tipo":"legal","gravedad":"alta"%') legal_grave,
  SUM(hallazgos LIKE '%"tipo":"venta"%') venta FROM c1361311_exp.bot_revisiones WHERE fecha >= '2026-12-03' GROUP BY fecha;`
- **Noche del 2-dic, 19 apartaron y 1 pagó (3-dic, revisión de 7 que sí querían; OK del Lic. "haz de la 1 a la 4"):** 12 rescatados a las 9, 0 pagaron
  (alargar el apartado NO sirve). Arreglos: (1) que pague OTRA persona = SÍ, mismo link reenviado (prompt + candado `[link_otra_persona]`; el bot
  inventó "por seguridad el link solo..."); (2) código de herramienta como texto (`<invoke ...>` le llegó a un cliente) → candado `[codigo_herramienta]`
  + filtro final `[codigo_herramienta_quitado]`; (3) `programar_recordatorio_pago` suelta EN SILENCIO el apartado pendiente (estado `cancelada`, log
  `[apartado_soltado_por_recordatorio]`; si paga ese link igual se confirma); (4) "te quedan 10 min" no sale de 12 a 7, el rescate de las 9 incluye lo
  apartado hasta las 7 am y no se le encima a quien escribió en las últimas 2 h. Zip `api/ia_helpers.php` + `api/cron_recordatorio_pago_pendiente.php` SUBIDO 3-dic. Revisar ~5-dic `[link_otra_persona]`,
  `[codigo_herramienta]`, `[apartado_soltado_por_recordatorio]` y `[rescate_9am]` en ia_debug.log.
  **SPEI/OXXO siguen APAGADOS (decisión del Lic.):** la gente transfería mal, quedaba pendiente y reclamaban que se les agendara. 3 de 7 no pudieron
  pagar con tarjeta (Banorte sin vigencia, banco bloquea, "no me permite"). Investigado 3-dic: SPEI tarda hasta 2 h hábiles; el pendiente era porque el cliente no terminaba la transferencia y presionaba con la
  pantalla. Recomendado y aceptado: NO prender SPEI. Propuesta "meter saldo a su Mercado Pago y pagar con saldo": el Lic. dijo NO (no reproponer).
  OXXO investigado 3-dic (pendiente de 2 h a 5 días hábiles, ticket = mismo reclamo): apagado para asesoría Y cursos ("no es práctico"). No reproponer.
  PayPal (3-dic): explicado que también es tarjeta, poca gente lo usa y las disputas favorecen al comprador; el Lic. dijo NO por ahora. Reconsiderar solo si la medición del 8/9-dic muestra muchos rechazos.
- **Live a las 8 pm (3-dic vs 2-dic, nuevos de 20-24 h, pagos hasta 10 am):** nuevos 98 vs 182, apartaron 21 vs 13, pagaron asesoría 2 vs 1
  (+1 de alguien que ya había escrito antes = 3 de anoche), cursos 2 vs 4; 0 fallas de IA. De 19 apartados sin pago, NINGUNO intentó pagar
  (intentos 0): apartan y se callan; 11 apartaron para 4-5 días después. Rescate 9 am: 0 pagos (2o día). Decisiones del Lic.: A) decirlo en el
  live (sin código); B) mensaje a los 10 min = NO ("invasivo"); C) "mañana lo pago" -> candado `[paga_otro_dia_sin_recordatorio]`
  (`ia_cliente_pagara_otro_dia()`) obliga a `programar_recordatorio_pago` (suelta el apartado sin "10 min"/"Se liberó"). Zip `api/ia_helpers.php`.
  Mensaje del link CORTO y positivo (OK del Lic. 4-dic): sin "no se puede reprogramar / no hay devolución / no OXXO ni transferencia"; la política
  ya va en la confirmación del pago (mercadopago_webhook.php). Mismo zip, SUBIDO 4-dic. Medir pagan/apartan el 8/9-dic;
  revisar `[paga_otro_dia_sin_recordatorio]` en ia_debug.log.
- **Revisión del 3-dic (4-dic, OK del Lic. "A, B y C"):** 119 revisadas, 40 legal (15 graves), 54 venta (casi todas "link venció"/no eligió =
  ruido). Hecho: (A) `ia_texto_horas_extra_con_monto()` atrapa montos en el mismo párrafo de horas extra/horas a la semana/doble/triple (casos
  $390,000 y $4,600 se escapaban) y si tras corregir lo repite se recorta (`[horas_extra_a_mano_recortado]`); (B) `$maxRondas` 4->5 y si se
  acaban con herramientas pendientes o el texto solo anuncia, llamada final sin herramientas (`[rondas_agotadas_respuesta_final]`; casos
  "Voy a confirmar el artículo exacto..."); (C) `[prima_renuncia_menos_15]` (Art. 162-III). **Horas extra (decisión final del Lic. 4-dic, "de acuerdo al texto de la LFT"):** máximo semanal = jornada diaria
  (Art. 61) x 6 días (Art. 69) sin pasar del máximo del año (Art. 59): diurna 48, nocturna 42, mixta 45 en 2026. Ya no se pide
  dias_semana ni se cuenta día por día (reparto dentro del máximo = Arts. 58/59, 2a./J. 174/2006). SCJN: el Lic. la verifica en sjf2. Zip `api/ia_helpers.php` +
  `api/horas_extra_calculadora.php` SUBIDO 4-dic.
- **Revisar 4-dic después de 9:30 (con el Lic.):** (a) "recibió horarios sin cita" desde 3-dic 15:00 (ojo: la cita se crea segundos ANTES del
  mensaje del bot; comparar citas desde 2 min antes) -- 3-dic tarde salió bien (5219991607005 cita 1325 apartada); (b) live movido a las 8 pm
  (3-dic): nuevos/apartaron/pagaron asesoría y curso de 20-24 h, 2-dic vs 3-dic (SQL dado 3-dic); (c) 1296 SQL de contestación ¿corrido?
- **MEDIR lunes 8 / martes 9-dic (acordado con el Lic.):** SQL de ventas por día (vieron_499, apartaron, pagaron, doc_49) del 1 al 9-dic vs
  semana anterior; SQL por hora del primer mensaje (nuevos / apartaron / pagaron, noche vs día); `[rescate_9am]`, `[pago_rechazado_aviso]`,
  `[link_nuevo]` en ia_debug.log y si esos pagaron; cursos de noche (compras_curso HOUR>=20). Decirle al Lic. con números si mejoró.
- **Documento $49 (3-dic, PROPUESTA en espera: "déjame pensarlo"):** se menciona a 30-160 personas/día pero compran 1.7 de cada 100
  (1-14 nov) → 0.8 (15-nov a 2-dic); de los que piden link paga ~la mitad. Causa probable: el 2o seguimiento mezcla $499 y $49 sin link.
  Propuesta: (A) 2o seguimiento solo $49 con su monto y el link ya incluido, (B) en plática tras un "no" mandar el link directo,
  (C) nunca junto a la asesoría ni a quien tiene apartado/cita/recordatorio de pago, (D) al entregar el documento ofrecer la asesoría
  $499. Medir 2 semanas asesorías Y documentos pagados por día; si bajan asesorías, quitarlo. NO hacer sin OK del Lic.
- **Decisiones del Lic. (2-dic):** caso 1942 = regla en el prompt (zip SUBIDO 2-dic; revisar en 2-3 días que el bot pregunte "¿renunciaste o dejaste de ir?"), ver criterio "Se salió sin rescisión";
  824 prevención, 114 sentencia 21/22-sep y aviso "Bomberos" del 114 → preguntas en "Preguntas al abogado" (SQL CORRIDO 2-dic, 3 filas); revisiones
  del 29/30-nov YA estaban atendidas; las 32 del 1-dic revisadas y atendidas (SQL dado 2-dic); NO quitar la cuenta Administrador del robot Edomex Tribunal.
- **Revisar 2-dic (chat del 1-dic):** que a las 8:00 llegue el push de acuerdos (con el 628/2026 "LLEGÓ TARDE"); volver a correr el
  SQL de "escribieron/nuevos" para ver el 1-dic completo (si <50 nuevos/día = tráfico/lives); del Lic.: 824 prevención a mano
  (02-07-2026 si es ese acuerdo), 114 sentencia ¿21 o 22-sep?, 463 audiencia preliminar 12-ene-2027 10:00 en Agenda.
  Temas ofrecidos sin empezar: caso Verónica (push + 30 min / transferencia), Edomex (avisos de promoción contraparte, quitar
  cuenta Administrador), caso 1942, marcar 42 revisiones del bot atendidas.
- **Bot, revisión del 30-nov (1-dic, OK del Lic., SUBIDO 1-dic con la 081 corrida):** zip con `api/ia_helpers.php`, `api/horas_extra_calculadora.php` (nuevo),
  `api/cron_recordatorio_pago_pendiente.php`, `api/cron_revisar_conversaciones_bot.php` + migración 081 (correrla ANTES de subir).
  (a) la revisión ya no marca "sin respuesta" a quien escribió fuera de horario (`ia_revision_quitar_sin_respuesta_fuera_horario()`);
  (c) herramienta `programar_recordatorio_pago` + envío en el cron de pago pendiente (*/10, ya en Ferozo): dentro de 24 h texto
  libre, fuera la plantilla `despues_de_24_h` (solo si hay cálculo); log `[recordatorio_pago_programado]`; candados `[sin_dinero_sin_fecha]`,
  `[cita_vencida]`, `[repite_horarios]`, `[plazo_2_meses]`; `[error_fijo:art53_renuncia|art49_solo_confianza|despido_justificado_afirmado|
  imss_absoluto|si_quieres_aparto]`; reglas en el prompt: recomendar UN horario a quien ya dijo sí, no repetir la lista a quien dijo
  "yo le aviso", faltas en condicional, causa que alega el patrón, qué firmó (684-E XIII), "no lo firmes" primero, rescisión por falta
  de pago (desde cuándo, 30 días), Art. 49 completo. Sin decidir: **caso 1942** (costurera a destajo a la que le daban menos trabajo y se
  fue: ¿rescisión o finiquito como base?). Las 30 revisiones del 30-nov y las 12 del 29-nov siguen "pendiente" en el panel
  (marcarlas atendidas con SQL cuando el Lic. lo pida). Revisar en 2-3 días esas etiquetas en ia_debug.log y la tabla
  `recordatorios_pago_cliente`.
- Caso 5217224092592 (Verónica López, Santander, 30-nov): el link le pedía un código y casi se libera el horario; pagó a las 10:52 (cita 1277, 2 pm). Propuesto: push urgente al abogado + 30 min más de apartado cuando alguien ya apartó y no puede pagar; y si se acepta transferencia (hoy solo MP). **1-dic: el Lic. dijo "por el momento no"** (no volver a proponer hasta que lo pida). Tiene compañeros del banco en la misma situación.
- **Promociones Federal (30-nov):** zip SUBIDO + migración 080 corrida (el Lic.: "ya quedó todo"). Falta ver que la 1a corrida dice
  "Promociones que ya están en Documentos: N" y "Promoción guardada en Documentos: ...". 1a corrida (30-nov): el portal
  no respondió (ERR_CONNECTION_TIMED_OUT en serviciossige.oaj.gob.mx, modal en blanco) y una se bajó pero falló al
  guardar (ECONNRESET); 2a corrida: nada y sin log (la 1a versión daba por revisada en silencio la fila sin botón).
  2a versión de federal.js (30-nov, zip entregado): olvida `promosHechas`, solo recuerda `promosGuardadas`, línea
  "<exp> promociones: X guardadas, Y ya estaban, Z sin promoción, W fallaron" por expediente, peso en MB y 3 intentos al
  guardar. **FUNCIONA (30-nov):** ya hay 45 promociones en Documentos; la corrida con la 2a versión dio "ya estaban" en
  todos (114, 242, 300, 296, 388, 463, 501, 269, 1146) y las celdas sin botón son de verdad vacías (acuerdos de oficio).
  Ojo: en el log no salieron las líneas "Promoción guardada" de las corridas que las bajaron (sin explicar; no afecta).
  Pendiente: confirmar con el Lic. el resumen de la IA en Documentos y el costo de leer 45 PDF (bitácora de gasto).
  En esa corrida la cuenta buerhend/laboral no cerró la ventana de "Persona Física" (falla suelta del portal).
  **Copias repetidas de acuerdos (30-nov):** causa = tarea vieja "Robot Federal Control de Expedientes" (6:01, `node
  federal.js` en ROBOTS\FEDERAL, sin log) que se enciman con la de 6:40 y se pisan `procesados_federal.json`. BORRADA
  30-nov (quedan: 6:40, 13:00, 19:20 y "Federal Multidespacho" 6:00 del otro sistema, carpeta FEDERAL-MULTIDESPACHO).
  SQL de limpieza dado (deja MIN(id) por expediente+nombre+tamaño, re-apunta avisos_boletin): CORRIDO 30-nov, la consulta
  de copias ya sale vacía. **3a versión (30-nov, OK del
  Lic.):** candado en documentos_subir_robot.php (mismo expediente+nombre+tamaño → regresa el que ya estaba, `ya_existia`)
  y el robot baja TODOS los archivos del modal de promoción (`contarArchivosModal()`, renglones `tr.renglon`; archivo 1
  conserva el nombre, los demás `_archivo_K_de_N_`); memoria `promosCompletas` (olvida promosHechas/promosGuardadas).
  Probado en vivo 30-nov: 114 No. 2 (2 archivos) y No. 4 (6) completadas. **4a versión (30-nov, OK del Lic.):** amparo baja
  la promoción DIRECTO (sin lista; confirmado por el Lic.) y también la columna "Anexo" (`_anexo_` en el nombre); en el juicio,
  si no se ve la lista, baja el 1o pero no la da por completa; si fallan 2 expedientes seguidos, vuelve a iniciar sesión UNA vez
  y salta los ya revisados (`ctl.hechos`). La cuenta buerhend NO tiene asuntos en el portal (dicho por el Lic.): "no cuenta con
  asuntos autorizados" ahí es normal, no se reintenta. Corrida 30-nov 22:54Z: amparos 269 y 1146 completos (descarga directa
  OK), 114 completo (12), 242 a medias (portal sin responder), el reinicio de sesión SÍ funcionó. Tras reiniciar, el visor
  `cjf-downloadfileweb` da ERR_TOO_MANY_REDIRECTS (también pasa sin reinicio, es del portal). **5a versión (30-nov, OK):** ese
  caso ya se anota como "falló"; y los pendientes locales de PDF que el sistema ya no lista (`PENDIENTES_SERVIDOR_OK`) se borran
  de la memoria (463 No. 5 y 501 No. 2 se reintentaban 5 veces en cada corrida). Corrida 30-nov 23:31Z: 55 promociones; 300
  guardó 8 archivos más; el portal pierde la sesión cada ~8-10 min de descargas (tras 242 y tras 300) y el reinicio es solo UNA
  vez, así que 296/388/463/501 quedan para la siguiente corrida. Se avanza solo en cada corrida; si tarda, subir el número de
  reinicios (propuesto; el Lic. cree que el portal estaba fallando ese día: se deja igual y se revisa en la próxima corrida). **6a versión (1-dic, OK del Lic.: "que no se baje nada a mano"):** el portal a veces manda el archivo ENVUELTO en JSON
(application/json, MB) → `extraerPdfDeJson()` saca el PDF de adentro (si no, log "campos: ..."); reintento directo espera 2 min
(antes 15 s); promociones VIEJAS con tiempo máx. 5 min por sesión y 2 min por expediente, y si fallaron en una corrida
"descansan" la siguiente (`promoViejasFallaron`) para que los acuerdos de 296/388/463/501 siempre se revisen. Revisar en el log
"(PDF recuperado: venía envuelto en JSON" y que 242 No. 1/3 y 300 No. 4 se completen.
**FUNCIONA (corrida 1-dic 01:38Z, v6):** 0 fallas; 242 y 300 completos; por fin se revisaron acuerdos de 296/388/463/501
(sin avisos nuevos); 463 bajó 4 archivos (faltan 3) y 501 bajó 4 (falta 1), lo demás se completa solo en las siguientes
corridas por el tope de tiempo. No apareció "envuelto en JSON" (aún sin confirmar ese caso en vivo).
**Buzón CDMX (1-dic, decisiones del Lic.):** en "LISTA DE ACUERDOS" cada acuerdo trae "Documento Adjunto" (TODOS son promociones
de las partes); el robot los baja como `promocion`, nombre `Promocion_CDMX_Acuerdo_<id>_acordada_DD-MM-AAAA_adjunto_K_de_N_Exp_X.pdf`.
Fecha para términos y avisos = FECHA DEL ACUERDO (la tabla no trae fecha de presentación; `promocion_fecha_presentacion()` lee
`presentada_` o `acordada_`). "Expediente Digital" no deja bajar PDF: no se usa. Viejas: máx. 5 min por cuenta; memoria
`promosCompletas` por cuenta. Probado con simulación (3 adjuntos, sin repetir). 1a corrida en vivo (1-dic 02:00Z): vio
los 3 adjuntos del 1139/2026-1 pero NO bajó ninguno (el camino de "Ver acuerdo" no sirve para adjuntos). **2a versión (1-dic, OK
del Lic.):** `descargarAdjunto()` prueba descarga, pestaña nueva (url http/blob), VISOR con embed/iframe/img adentro y cualquier
respuesta PDF/imagen tras el clic; acepta PDF, JPG y PNG (`tipoArchivo()`, se guarda con su extensión); 5 intentos también para
viejas; si falla, log "[diagnóstico adjunto ...]" (url, content-type, inicio del HTML, qué hay adentro) + `debug_adjunto_*.png`.
Probado con servidor local (imagen, visor, descarga OK; vacío da diagnóstico). 2a corrida en vivo (02:14Z): el
link es `javascript:void(0)` y abre pestaña `about:blank` vacía. **3a versión (1-dic, OK del Lic.):** escucha DESCARGAS de la
pestaña nueva (lo más probable: POST a la ventana y Chromium lo baja), espera hasta 30 s a que se llene, busca base64
(`extraerArchivoBase64()`: JVBERi0 / 9j / iVBOR) en el HTML de la pestaña y en TODAS las respuestas tras el clic (JSON envuelto);
diagnóstico con onclick del link y lista de respuestas. Probado con 6 casos simulados (POST a ventana, document.write con
data:, JSON base64, imagen, visor, descarga): 6/6. **FUNCIONA en vivo (1-dic 02:32Z):** 1139/2026-1 guardó sus 3 adjuntos
(PDF 0.2/0.7/0.1 MB), 0 fallas.
**Edomex (1-dic, capturas del Lic.):** las promociones están en el portal Tribunal Electrónico (tribunalelectronico.pjedomex.gob.mx):
Expediente Electrónico → materia LABORAL → Tribunal (Ecatepec 3, Tlalnepantla 22, Naucalpan 20) → expediente → "Árbol" con
"DD/MM/AAAA -- [N/AAAA-PROMOCIÓN] ..." y sus acuerdos colgando ("[N/AAAA-ACUERDO]"), audiencias; visor con selector "Documento N"
(varios archivos) y botón de descarga. **Login con reCAPTCHA: NO se brinca.** Propuesta: sesión guardada (el Lic. entra 1 vez en la
ventana del robot; push cuando expire). La sesión SÍ sobrevive a cerrar y abrir Chrome (1-dic). El Lic. NO quiere
que se brinque el captcha (se le explicó que no se hace). **Decisión 1-dic: primero medir cuánto dura la sesión** (el Lic. revisa
cada mañana si entra directo y avisa el día que le pida login); después se decide si se programa el robot.
**Robot hecho (1-dic, OK del Lic. "trabájala en lo que vemos eso"):** `robots/edomex_tribunal/` (entrar.bat = el Lic. entra a mano
en ventana visible, se guarda sesión en perfil_navegador + sesion_guardada.json [en .gitignore]; run_diario.bat = revisa sesión y
baja promociones). Sesión vencida → UN push a admins vía `api/robot_aviso.php` (nuevo) y heartbeat ok=0; anota horas que duró.
Nombre `Promocion_EDOMEX_<N-AAAA>_presentada_DD-MM-AAAA_doc_K_de_N_Exp_X.pdf` (el Lic. confirmó 1-dic: la fecha del Árbol es la de
presentación de la promoción / la de dictado del acuerdo). Bajo cada renglón hay flechita con acuerdos/actas/notificaciones/oficios. Solo PROMOCIÓN (acuerdos
siguen por correo). Viejas (>15 días) con tope 5 min por corrida. Cruce: número + región (Ecatepec / Tlalnepantla-Naucalpan) +
ordinal si hay duplicado. `edomex_tribunal` agregado a robot_heartbeat.php y ROBOTS_DEF. Probado con portal simulado (sesión viva,
vencida con un solo aviso, Árbol, 2 documentos, sin repetir). Falta: instalar en la PC, entrar.bat, 1a corrida en vivo y schtasks.
**La sesión del portal venció a las ~2 h** (prueba del Lic. 1-dic, probable inactividad). **Hecho (1-dic, OK del Lic.):** (1)
`mantener_sesion.bat` (`--solo-sesion`, abre Inicio + Expediente Electrónico; sin heartbeat si todo bien) para schtasks cada 20 min;
(2) entrar.bat baja las promociones justo después de entrar. Candado `corriendo.lock` (90 min) para que no choquen. Probado con
portal simulado + xvfb (entrar, mantener, candado, vencida con 1 solo aviso). **TODO el Árbol (1-dic, OK del Lic. "si dale"):** abre
todas las flechitas (`abrirTodasLasFlechitas()`, varios selectores, repite mientras aparezcan renglones) y baja cada renglón con
número: PROMOCIÓN→promocion (`_presentada_`), ACUERDO→acuerdo (`_dictado_`), ACTA→actas, NOTIFICACIÓN/OFICIO/otros→otro (`_fecha_`);
audiencias (hora en vez de número) se saltan. Memoria `completos` ("TIPO|número"). Tope de viejos 10 min por corrida.
**Sin copias por contenido:** `documentos_subir_robot.php` ahora también regresa `ya_existia` si en el expediente hay un archivo del
mismo tamaño y sha256 (con cualquier nombre) -> el acuerdo que ya bajó el correo no se duplica ni se relee con IA (vale para todos
los robots). Si el portal y el correo entregan PDF distintos (sello), habrá copias: entonces comparar por número de acuerdo.
Probado con Árbol simulado (flechitas cerradas, 4 tipos, 1 duplicado por contenido, 2a corrida sin repetir). **entrar.bat llena usuario y contraseña solos** (1-dic,
el Lic. confirmó que el Tribunal Electrónico usa el MISMO usuario/contraseña que "Correo Edomex"): toma de
`edomex_correo_credenciales_listar.php`; la persona solo palomea el captcha e Iniciar sesión. **Varias cuentas (1-dic, OK del Lic.):**
trabaja con TODAS las cuentas con "Correo Edomex" guardado; sesión propia por cuenta en `cuentas/<usuario_id>/` (perfil + sesion_guardada,
en .gitignore) y `estado.cuentas[id]`; entrar.bat abre ventana solo para las cuentas con sesión vencida (una tras otra) y baja lo
pendiente; push "Edomex: volver a entrar (<nombre>)" una vez por cuenta; memoria de expedientes compartida (no repite si 2 cuentas ven
el mismo). Probado con 2 cuentas simuladas. 1a prueba en vivo (1-dic): la cuenta del Administrador se llenó y entró; la 2a ventana
(Lic. Lindsay) quedó con campos VACÍOS (el portal los borró al terminar de cargar) y el Lic. no sabe esos datos. Arreglo: espera
networkidle, solo campos visibles, verifica que se quedó escrito (6 intentos) y durante la espera rellena si ambos se vacían. Usuario del Tribunal
Electrónico = parte de "Correo Edomex" ANTES de la "@" (con la @ da "credenciales incorrectas", visto por el Lic. 1-dic). Ya entran las 2
cuentas (1-dic). Expediente Electrónico abre con materia CIVIL: hay que cerrar CIVIL (⊗), elegir LABORAL (Región TODAS) y BUSCAR; la
"Advertencia" (Aceptar) sale si se busca en CIVIL (`abrirListaLaboral()` con `campoDe()`/`elegirOpcion()`/`cerrarAdvertencias()`). En vivo, con channel 'chrome', la 1a pestaña
se cerraba sola ("Target page... closed") al pasar a la 2a cuenta: ahora `paginaPropia()` (pestaña nueva) y try/catch por cuenta. Los
menús son PrimeNG: 1o `p-multiselect` = Materia (ficha "CIVIL" con `.p-multiselect-token-icon`), 2o `p-dropdown` = Región (ya en TODAS).
La versión con xpath agarraba Región como Materia; ahora `menusPrime()` por orden, quita fichas, abre panel y marca `li` LABORAL. 2a corrida en vivo:
ya tomaba `#cveMateria-multiselect` pero los clics no surtían efecto (CIVIL se quedaba; probable Advertencia tapando). Ahora:
`esperarYCerrarAdvertencias()` (hasta 2 s quieto), `clicSeguro()` (normal → force → dispatchEvent), verifica fichas tras cada paso
y deja en el log "Pasos: al entrar [..] | tras quitar [..] | menú abierto | opciones [..] | al final [..]". 3a corrida en vivo:
CIVIL YA se quita ("tras quitar: []") pero el menú no abría. Ahora abre con clic REAL de mouse en el centro del campo
(page.mouse.click), luego flechita, label, Enter, Alt+Abajo; busca `li:visible` LABORAL en toda la página; si no abre, log de overlays. Falsa "sesión
vencida" en vivo (07:11 vencida, 07:12 viva): ahora revisa 2 veces más (5 s) antes de declarar vencida y, si está viva, quita
`avisadoVencida`. 4a corrida: el menú SÍ abre (`.p-multiselect-panel.custom-multiselect-panel` con
cajita de búsqueda; offsetParent null por ser flotante) pero no hallaba LABORAL con texto exacto. Ahora escribe LABORAL en la cajita
del menú y da clic real al `li` que CONTENGA LABORAL; si falla, log con renglones y HTML del menú. 5a corrida: YA queda
[LABORAL] pero tras BUSCAR no sale la lista. Agregado: Región a TODAS si no lo dice, BUSCAR con clic real, log de región/botón/
respuesta del portal. Pedida al Lic. la captura debug_edomex_lista.png. 6a corrida: [LABORAL] + región "TODAS" + BUSCAR →
"No se pudo localizar información". Hipótesis: las regiones se recargan al cambiar materia; ahora espera networkidle, vuelve a
ESCOGER TODAS de la lista (clic real) y BUSCAR, 2 vueltas; log con opciones de región y respuesta. 7a corrida: igual ("No se pudo
localizar información"; el panel de Región no muestra opciones). Cambio de táctica: log "[diagnóstico red al BUSCAR]" (xhr/fetch:
método, url, datos enviados, inicio de respuesta) para ver la API del portal y quizá pedir la lista directo; pedidas al Lic. fotos de
su búsqueda a mano (antes y después de Buscar). Videos del Lic. (1-dic): a mano = quitar CIVIL → abrir lista → clic LABORAL
→ BUSCAR → Total 45 (Ecatepec 3, Tlalnepantla 22, Naucalpan 20) y contadores 4/41/0; idéntico a lo que ya hace el robot, así que la
diferencia está en la petición al servidor. Tribunal se despliega con la flechita de la derecha; al abrir expediente sale primero la
carátula; el Árbol anida 3 niveles (audiencia → ACTA MÍNIMA → NOTIFICACIÓN / OFICIO).
**Causa encontrada (1-dic):** la página pide `api/expedientes-autorizados?cveMateria[]=1` (1 = CIVIL) aunque muestre LABORAL, y el
servidor contesta vacío. Arreglo: el robot reescribe esa petición al vuelo (`prepararRutaMateria()`, `page.route`) con la clave de
LABORAL (del catálogo del portal si lo ve; si no, prueba 2..20) y la guarda en `cveLaboral` de procesados_edomex_tribunal.json.
Probado con portal simulado (con y sin catálogo). **1a corrida en vivo (1-dic 07:58Z): clave LABORAL = 8**, ya salen los Tribunales
(incluye TERCER Tribunal Tlalnepantla en Cuautitlán Izcalli). Cuenta Administrador: 44 en el portal y 0 cruzan con el sistema (¿asuntos
de otro despacho? preguntar al Lic.; ahora el log lista los números que no están). Lindsay: 10 cruzan, pero el Árbol salía "Sin registros"
con "Cargando" (se leía antes de cargar y quizá la página pide el Árbol con materia 1). Arreglo: se corrige cveMateria=1 en CUALQUIER
petición /api/ (dirección o JSON), espera hasta 40 s a que cargue el Árbol, con clave conocida solo usa esa (3 intentos; el permiso del
portal caduca cada 30 min y lo renueva solo), diagnóstico de red solo si falla.
2a corrida (1-dic 08:32Z): Árbol sigue vacío; al abrir, `api/portadas/obtener-carpetas-judiciales?idCarpetaJudicial=93528` → 403
"No cuentas con permisos para la carpeta judicial" (y `api/archivados?...&cveSistema=30` → 500). Hipótesis: la página guarda la
materia CIVIL en otro lado (encabezado o memoria). Se agregó diagnóstico: un expediente de la lista tal como lo manda el portal,
encabezados de las peticiones al abrir (sin token/cookies) y memoria de la página (localStorage/sessionStorage sin tokens); y se
corrige cualquier encabezado "materia"=1. Admin: sus 44 NO están en el sistema (confirmado por el Lic. 1-dic: se ignoran). Lindsay: el Lic. dice que ALGUNOS de los 16 "no están"
sí están en el sistema -> el log ahora dice con qué Tribunal/número está capturado cada uno que no cruzó (falla de cruce por región/formato).
SQL del Lic. (1-dic): ninguno de los 16 números está en `expedientes.exp` (pendiente que diga a qué se refería). Sesiones vencidas a las
~1.9 h+ sin uso (08:35→16:24). **schtasks "Expertos Edomex Tribunal Mantener Sesion" cada 20 min CREADA 1-dic.** entrar.bat en vivo (1-dic ~16:50Z): candado viejo
(ventana cerrada a mano) lo trababa -> ahora el candado se ignora si el proceso que lo dejó ya no existe; entrar.bat muestra el final del log.
**CAUSA del Árbol vacío (dirección copiada por el Lic.):** la página abre `/dashboard/expediente-electronico/<id>?...&materia=1&idCarpetaJudicial=...`
(1=CIVIL) -> 403 "sin permisos". Arreglo: si la dirección trae materia=1, el robot la vuelve a abrir con materia=8; y en /api/ también
se corrige el parámetro `materia` (no solo cveMateria). **Corrida 17:01Z: ya abre con materia=8 pero SIGUE 403** en
`api/portadas/obtener-carpetas-judiciales` -> la materia no era la causa (la lista sí trae cveMateria "8"). Nuevo `ver.bat` (`--ver`,
EDOMEX_CUENTA filtra): abre la ventana del robot sin que haga nada; la persona abre un expediente a mano y robot.log anota [dirección]
y [red] (sin tokens) para ver si a mano carga el Árbol y qué peticiones hace. **ver.bat en vivo (1-dic 17:33Z): A MANO SÍ CARGA** (824/2026,
2 promociones). A mano la dirección es `.../expediente-electronico/<id>?arbol=laboral&fechaRadicacion=MM/DD/AAAA&...&materia=8&idCarpetaJudicial=<id>`
(el robot llegaba por `arbol=electronico` = camino civil). Árbol: `api/expedientes-autorizados/arbol-penal-adolescente-laboral?idCarpetaJudicial=
&tipo=2&quees=1&tipoSistema=laboral`; documento: `api/actuaciones-pdf/obtener/actuaciones-by-sistema/68/<id>/3/1?...cveMateria=8` y el PDF
`/ExLab//imagenes/<juzgado>/<año>/EXPEDIENTE/<num>/<n>EXP.pdf`. Arreglo: el robot guarda la lista del portal (`CTL_MATERIA.listaPortal`) y
abre cada expediente con esa dirección armada (`urlExpedienteLaboral()`), sin clics. **FUNCIONA (17:39Z): el Árbol ya carga** (1572: 1,
1056: 4, 841: 5, 824: 2, 747: 6, 628: 9, 1734: 2, 1296: 1, 1132: 2, 780: 4 renglones) pero el clic al renglón fallaba (texto exacto, timeout)
-> ahora clic al `.p-treenode-content` que contenga "[<número>-"; flechitas = `button.p-tree-toggler[aria-label="Expand"]` (solo cerradas).
**Corrida 19:37Z: YA BAJA.** Promociones en Documentos 99→137 (la corrida anterior bajó las de Lindsay); flechitas abren todo (841: 5→15
renglones); acuerdos/notificaciones que ya bajó el correo salen "Ya estaba (mismo archivo)" (sha256 funciona). Tope de 10 min de viejos
alcanzado (lo demás en siguientes corridas). Fallas: 628 con 401 (permiso caducado a la media hora) -> ahora recarga y reintenta una vez;
841 "46 fallaron" y 1056 "5" SIN línea de motivo -> ahora se anota si el sistema no confirma el guardado. 1734 no abrió el Árbol (suelto).
**Causa (corrida 20:46Z):** `documentos_subir_robot.php` contestaba `{"id":0}` en archivos NUEVOS: `lastInsertId()` se leía DESPUÉS del
`UPDATE expedientes` (que lo deja en 0). El archivo SÍ se guardaba; los robots lo contaban como falla (también explica las líneas
"Promoción guardada" que faltaban en el Federal 30-nov). Arreglo: se toma el id antes del UPDATE; el robot Edomex acepta id 0 como guardado.
Promociones en Documentos ya 181. **schtasks CREADAS 1-dic:** "Expertos Edomex Tribunal Manana" 10:00, "... Tarde" 15:30, "... Noche" 20:00 (run_diario.bat) +
"... Mantener Sesion" cada 20 min. **FUNCIONA COMPLETO (corrida 21:27Z, php subido):** 32 archivos guardados, 0 fallas, "Guardado en Documentos" en todos (841: 27,
incluida una promoción de 17 documentos; 824: 4; 628: acuerdo nuevo 23-11). Lo viejo que falta (747, 1734, 1296, 1132, 780, 628) se completa
solo en las corridas programadas. Pendiente: vigilar el costo de IA por leer tantos PDF viejos (bitácora de gasto) y que llegue el push
"Edomex: volver a entrar" cuando venza la sesión. Ideas ofrecidas al Lic. (1-dic, sin decidir): avisos de promoción de contraparte también para Edomex,
quitar la cuenta Administrador del robot (sus 44 no están en el sistema), revisar gasto de IA y ventas del bot.
- Búsqueda con IA (29-nov, SUBIDA y probada): revisar en ~1 semana el costo real con las líneas `[busqueda_semantica]` de ia_debug.log
  y decírselo al Lic. "Sin movimiento" corregido + botón 30 días: SUBIDO (confirmado por el Lic. 29-nov, app.js v=171); revisar
  con él que el botón y el Tablero muestren asuntos con sentido; si sale uno que sí se movió, revisar qué fecha falta en `fechaUltimaActividad()`.
- **501/2026 (29-nov):** la IA marcó "Objeciones y réplica presentadas 19-nov" con el acuerdo que solo DABA VISTA, y el revisor
  cerró la réplica (vence 30-nov; NO se ha presentado). Código corregido (6 archivos en zip). SQL dado para borrar la etapa y
  reabrir el término: CORRIDO, la réplica volvió a la lista (vence 30-nov). Contestación → 18-nov y Emplazamiento borrado
  (decisión del Lic., SQL corrido 29-nov). Zip de 6 archivos SUBIDO 29-nov. Revisión de otras etapas llenadas por la IA
  (SQL del historial): sospechosas 388 y 628 (contrarréplica desde boletín), 18929 (amparo 2025 antes de sentencia 2026),
  242 (manifestaciones), 300 y 780 (auditoría). Texto completo revisado: 12 fechas malas (18929 x2 de OTRO asunto, 242 x3,
  300 x3, 388 contrarréplica, 780 x3; 628 y 780 prevención bien). SQL de borrado CORRIDO 29-nov; 388: el Lic. pidió capturar
  Objeciones y réplica (ya estaba: 17-nov capturada por la Lic. Lindsay; se respetó). 18929: los 3 avisos de Claudia Ruiz
  descartados. 501 verificado (contestación 18-nov, emplazamiento vacío). Candado de cita en la auditoría integral SUBIDO 29-nov.
  Revisar el 30-nov y en unos días: "Actividad de la IA" (`auditoria_ia_rechazo_*` con motivo) para ver que no rechace etapas
  verdaderas; si rechaza de más, ajustar las palabras de `IA_EVENTO_RX_HECHO` / `IA_EVENTO_TEMA`. 18929: el Lic. confirmó que el aviso de Claudia Ruiz García (242/2024) es de otro asunto; SQL dado para descartarlo. Revisar luego otros expedientes con etapas llenadas con fecha de boletín.
- Revisor de términos (28-nov): candados contra acuerdos viejos subidos y 079 corrida. Los 7 términos falsos
  (ids 36-42 de `expediente_pendientes`) ya se BORRARON (28-nov, "7 filas eliminadas"). Crons confirmados en Ferozo 28-nov: revisor 6:50,
  avisos 7:15, analizar acuerdos y documentos cada 15 min. 29-nov: revisar en `api/ia_debug.log` las líneas
  `[terminos_revisor] faltantes:`. **Acordado:** 1-2 semanas revisando con el Lic. cada término que la IA ponga o cierre
  ("Actividad de la IA"); si no hay errores, se confía más. Riesgos que quedan (explicados al Lic.): la IA puede leer mal
  fecha/días del PDF, puede no ver un término (el abogado sigue leyendo acuerdos) y el Informe ejecutivo puede ir atrasado.
- Términos por desahogar (28-nov): archivos subidos; plazos de amparo confirmados por el Lic. (Art. 17 y 181 LA, 15
  días). Crons `cron_terminos_avisos.php` (15 7 * * *) y `cron_terminos_cierre_ia.php` (50 6 * * *) CONFIRMADOS en la lista de Ferozo; prueba a mano `?forzar=1` dio "1 término,
  2 usuarios avisados". El push no llegó al celular del Lic. aunque dice tener notificaciones activadas: revisar
  `api/push_debug.log` y qué aparato es cada suscripción. Revisor de cierre (6:50): 077 corrida y cron dado de alta. 1a prueba dio HTTP 500 (faltaba cargar anthropic_credentials.php; corregido y subido). 2a prueba: 1 cerrado por etapa, 1 por IA, 0 errores. BUG (28-nov): la regla
  de "demanda" cerró la réplica del 501/2026 ("réplica respecto de la contestación de demanda"). Corregido: reglas en
  orden (réplica/contestación/amparo antes que demanda), la IA nunca usa como prueba el acuerdo que dio el término, y
  la cita debe decir "presentado/acuse/se tiene por/precluyó...". Entregado zip + SQL para reabrir la réplica del 501;
  Subido; la réplica del 501 volvió a la lista (vence 30-nov). 2616, 2617 (etapa) y 114 (IA) bien cerrados.
  Revisor confiable (A-D, 28-nov): subido + 078 corrida; 1a salida en vivo: 20 acuerdos revisados (tope), 0 términos
  faltantes, 0 cierres, 0 errores. Revisar en unos días "Actividad de la IA" y `[terminos_*]` en ia_debug.log.
- IA de acuerdos/documentos (28-nov): caída del 19 al 28-nov por `expediente_helpers.php` viejo en el servidor.
  Ya subido y probado (21 leídos, 0 fallidos); el resumen en Documentos ya apareció solo (confirmado por el Lic.).
- 29-nov: revisar que la corrida Federal de las 6:40 NO cree copias repetidas de PDF (el 28-nov se borraron
  12 copias de 3 PDF, restos de la corrida con el `federal.js` viejo).
- Agenda/términos desde acuerdos (28-nov): migración 076 corrida y archivos subidos; el 501/2026 releído dio
  "3 etapas llenadas"; el Lic. lo vio en la Agenda. El push salió OK según `api/push_debug.log` (28-nov 12:30, usuarios
  1 y 2) pero el Lic. no lo encontró en su celular (sus 2 suscripciones son FCM/Chrome). Si vuelve a pasar con
  otro término, revisar con él qué aparato es cada suscripción (`push_subscriptions`).
- Robots (28-nov): ya subidos (incluye `federal.js` corregido contra PDF repetidos por varias cuentas). Federal quedó en 0 avisos sin PDF (antes 15: 114/2026 No. 1-14 y 501/2026 No. 2).
  Falta: Edomex 780/2026 (1 aviso, se recupera en la corrida de Edomex) y el aviso de Boletín CDMX del
  114/2026 ("Sindicato de Bomberos...", 05-ago), que es texto y no tiene PDF: el Lic. decide si lo descarta.
- Cursos: primera venta con promoción (28-nov 10:40, 5215544470517, Actas) recibió los 2 regalos. SQL para revisar
  regalos en `docs/CLAUDE_historial.md` (28-nov; ojo: comparar teléfonos con `COLLATE utf8mb4_unicode_ci`).
- Cursos en el live (4-dic, acordado): el Lic. dice "dile al bot que vienes del live y te regalo los otros dos; hasta el 19 de diciembre"
  (sin código: todos reciben regalo igual; NO decir "solo en el live"). Al día siguiente darle SQL: cuántos escribieron "live" y cuántos compraron curso.
- Cursos: decisión final el **19-dic-2026** (3 semanas). SQL semanal (base `c1361311_exp`; ignorar `vieron_precio`, la
  asesoría también costó $299). Pendientes del Lic.: miniatura "Compra 1 y llévate 3" (ofrecida, sin respuesta) y usar en
  lives/videos el speech guardado en `docs/CLAUDE_historial.md` (28-nov, cursos).
  ```sql
  SELECT s.semana,
    (SELECT COUNT(*) FROM prospectos WHERE tipo='interes_curso' AND YEARWEEK(creado_en,1)=s.semana) AS interes,
    (SELECT COUNT(DISTINCT telefono) FROM compras_curso WHERE YEARWEEK(creado_en,1)=s.semana) AS link_generado,
    (SELECT COUNT(*) FROM compras_curso WHERE estado='confirmada' AND YEARWEEK(pagado_en,1)=s.semana) AS pagaron
  FROM (SELECT DISTINCT YEARWEEK(creado_en,1) AS semana FROM whatsapp_conversaciones WHERE creado_en >= '2026-10-01') s
  ORDER BY s.semana;
  ```
  Base antes de la promoción (semanas 40-48): interés 7,7,10,8,12,9,5,7,1; links 7,7,6,6,13,8,3,8,5; pagaron 2,5,2,1,6,3,2,3,1.
- Cursos (28-nov): medir la promoción cada semana con el SQL de cursos (link_generado vs pagaron; antes
  ~4 de cada 10, 66 interesados y 25 ventas en 60 días). El problema principal es que llega poca gente
  (~7 por semana), no el precio. Prioridad baja (todo se vende por WhatsApp; las páginas de Netlify no están
  publicadas en ningún lado, confirmado 28-nov): el correo que manda la página de Procedimiento dice "Documentos
  reales del juicio laboral" y el de Amparo manda a otro WhatsApp (55 7991 3025).
- Bot (29-nov, SUBIDO, revisión del 27-nov, 20 casos marcados atendidos): candados `[horarios_sin_agenda]` (ofrece 3+ horas sin
  consultar agenda), `[error_fijo:otra_ley]` + `[otra_ley_recortada]` (número de artículo de LSS/ISR/Constitución; el 123 sí),
  `[anuncio_sin_hacer_recortado]`, `[plazo_sin_fecha_conciliacion]` (si mencionó conciliación, el plazo no da días hasta tener la
  fecha de solicitud o `no_ha_presentado_conciliacion`); regla "contestar primero la duda urgente" (faltas Art. 47-X); Art. 89
  sin "4 días"; revisor ya no marca "a mano" cifras de salarios caídos/plazo. `cron_recordatorio_pago_pendiente.php` (ya en
  Ferozo, */10) ahora también avisa UNA vez "Se liberó el horario..." al que no pagó. Revisar en 2-3 días esas etiquetas en
  ia_debug.log y que el aviso de horario liberado no moleste. Cron probado a mano 29-nov: corre sin error.
- **Bot, revisión del 28-nov (SUBIDO y probado en vivo 29-nov: cédula → mensaje fijo, pausa y push SÍ llegó al cel del Lic.):** límite de 30 mensajes ya no corta a quien
  quiere agendar/pagar (hasta 60); quien pide cédula/domicilio/datos del despacho recibe mensaje fijo "Por seguridad, esos
  datos los revisas directamente con el Lic. Rubén" y el bot se PAUSA (decisión del Lic.); candado de "cálculo gratis" ya
  no borra montos; candado `[despedida_sin_horarios]` (caso real + "aquí estoy/cuando quieras" sin horarios = se le pide
  ofrecerlos; respeta "no me interesa" y citas vigentes); rescisión con causa de +30 días avisa Art. 52
  (`fecha_causa_rescision`); cierre/recorte/fin de proyecto como despido → `[cierre_como_despido]`; Art. 37 → 53-III.
  Revisor: no pide más cautela de tono (decisión del Lic.). Sin decidir (quedan igual): vacaciones negadas como
  rescisión, sueldo facturado con IVA, horarios fuera de 11-18. Las 41 revisiones pendientes (ids 1786-1852) marcadas atendidas por SQL 29-nov. Revisar en 2-3 días `[despedida_sin_horarios]` en ia_debug.log.
- Bot (28-nov, subido): reglas de cierre + candados `[concepto_a_mano]` y `[error_fijo:...]`. Revisar en 2-3 días
  el SQL de ventas y que esos candados aparezcan en `api/ia_debug.log` sin frenar respuestas correctas.
  Sin revisar: revisión 1700 (ofreció 3 pm y luego "ya no está") y 1704 (eligió "5").
- Caso 5215522438832 (José Antonio Tinoco, revisado 28-nov): pagó asesoría $499 y curso Procesal; el
  recordatorio de cursos del 25-nov 3 pm (código viejo) le mandó la página de Netlify de Actas. El Lic. le regaló
  Actas y Amparo a mano. Propuestas (b) escalar "ya pagué" un curso y (c) candado "tope UMA": **descartadas por el Lic.
  (28-nov), no hacerlas.** Confirmar que en el servidor está el `cron_seguimiento_cursos.php` nuevo (25-nov).
- Ventas: medir la recuperación con el SQL diario y los hallazgos "💰 Venta perdida" (28-nov en adelante).
  Si no sube, revisar el tono cauteloso y el cierre del prompt (con OK del usuario).
- 28-nov: decidir si la revisión diaria baja a muestra. ~14-dic: comparar ventas del documento $49.
- Confirmar en vivo: link de pago agregado solo (`[link_pago_agregado]` en ia_debug.log), plantilla
  `despues_de_24_h` mandando bien, panel de robots llenándose, "Actividad de la IA" con entradas de Google Calendar.
- Sin resolver: INCan Apartado A/B; caso "cuenta falsa" (5215615230823); `producto_externo` del curso
  procesal (quizá `curso-laboral`); Rogelio no puede abrir los formatos en Netlify.
- Sistema: 33 fechas "sospecha media" del reporte `api/reporte_fechas_celebradas_sospechosas.php` sin revisar;
  mapear los demás calendarios de Google a su abogado; corregir el expediente de Eduardo Ramírez (número) y
  el de Anel Yadira (tribunal con número); revisar la plantilla Word de demanda contra la reforma de jornada.
