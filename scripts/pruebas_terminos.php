<?php
// Pruebas de "Términos por desahogar" (api/terminos_helpers.php) con una base
// SQLite en memoria. Correr: php scripts/pruebas_terminos.php
declare(strict_types=1);
require __DIR__ . '/../api/terminos_helpers.php';

$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$pdo->exec("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nombre TEXT, rol TEXT, activo INT)");
$pdo->exec("CREATE TABLE expedientes (id INTEGER PRIMARY KEY, exp TEXT, actor TEXT, demandado TEXT, status TEXT, concluido_manual INT DEFAULT 0,
  representamos TEXT, abogado_id INT, abogado_id_2 INT, amparo_activo INT DEFAULT 0, amparo_presentado INT DEFAULT 0, amparo_fecha_notif TEXT,
  amparo_instancias TEXT, amparo_tribunal TEXT, amparo_expediente TEXT)");
$pdo->exec("CREATE TABLE expediente_etapas (expediente_id INT, etapa_key TEXT, fecha TEXT, fecha_programada TEXT, hora TEXT)");
$pdo->exec("CREATE TABLE expediente_pendientes (id INTEGER PRIMARY KEY, expediente_id INT, descripcion TEXT, fecha_inicio TEXT, dias INT, tipo TEXT, cumplido INT, ia_revisado_en TEXT, orden INT)");
$pdo->exec("CREATE TABLE dias_inhabiles (fecha TEXT, ambito TEXT DEFAULT 'federal')");
$pdo->exec("INSERT INTO usuarios VALUES (1,'Rubén','administrador',1),(2,'Abogada','abogado',1),(3,'Otro','abogado',1)");
// 25-dic-2026 inhábil
$pdo->exec("INSERT INTO dias_inhabiles (fecha, ambito) VALUES ('2026-12-25','federal'), ('2026-12-24','asesorias')");

$exp = function (int $id, string $rep, int $abog, string $status = '', int $concl = 0) use ($pdo) {
    $pdo->prepare("INSERT INTO expedientes (id, exp, actor, demandado, status, concluido_manual, representamos, abogado_id) VALUES (?,?,?,?,?,?,?,?)")
        ->execute([$id, "$id/2026", "Actor $id", "Empresa $id", $status, $concl, $rep, $abog]);
};
$etapa = fn(int $id, string $k, ?string $f, ?string $prog = null) =>
    $pdo->prepare("INSERT INTO expediente_etapas VALUES (?,?,?,?,NULL)")->execute([$id, $k, $f, $prog]);
$pend = fn(int $id, string $d, ?string $f, ?int $dias, string $tipo, int $c = 0) =>
    $pdo->prepare("INSERT INTO expediente_pendientes (expediente_id, descripcion, fecha_inicio, dias, tipo, cumplido, orden) VALUES (?,?,?,?,?,?,0)")->execute([$id, $d, $f, $dias, $tipo, $c]);

// 1: actora, contestación recibida (acuerdo jue 26-nov) -> réplica 8 hábiles: 27,30,1,2,3,4,7,8 dic = 8-dic
$exp(1, 'actora', 2); $etapa(1, 'contestacion_recibida', '2026-11-26');
// 2: actora, réplica ya presentada -> nada
$exp(2, 'actora', 2); $etapa(2, 'contestacion_recibida', '2026-11-20'); $etapa(2, 'objeciones_replica', '2026-11-25');
// 3: demandada, réplica de la actora 27-nov -> contrarréplica 5 hábiles: 30,1,2,3,4 = 4-dic
$exp(3, 'demandada', 3); $etapa(3, 'contestacion_recibida', '2026-11-10'); $etapa(3, 'objeciones_replica', '2026-11-27');
// 4: actora, datos viejos: contestación capturada pero ya hubo audiencia preliminar -> nada
$exp(4, 'actora', 2); $etapa(4, 'contestacion_recibida', '2026-10-01'); $etapa(4, 'audiencia_preliminar', '2026-11-01');
// 5: audiencia preliminar agendada 3-dic -> preparar
$exp(5, 'actora', 2); $etapa(5, 'audiencia_preliminar', null, '2026-12-03');
// 6: concluido -> nada
$exp(6, 'actora', 2, '', 1); $etapa(6, 'contestacion_recibida', '2026-11-26');
// 7: pendiente de la IA con réplica -> se muestra el pendiente, no se duplica
$exp(7, 'actora', 2); $etapa(7, 'contestacion_recibida', '2026-11-26');
$pend(7, 'Término: formular réplica y objetar pruebas (8 días hábiles, contados desde el acuerdo)', '2026-11-26', 8, 'habiles');
// 8: pendiente amparo cruzando 25-dic inhábil: inicio 18-dic, 5 hábiles: 21,22,23,24,28 = 28-dic
$exp(8, 'actora', 3); $pend(8, 'Alegatos', '2026-12-18', 5, 'habiles');
// 9: amparo directo pestaña Amparo, notificado 20-nov: 23,24,25,26,27,30,1,2,3,4,7,8,9,10,11 = 11-dic
$exp(9, 'actora', 2); $pdo->exec("UPDATE expedientes SET amparo_activo=1, amparo_fecha_notif='2026-11-20' WHERE id=9");
// 10: pendiente cumplido -> nada; pendiente vencido hace 40 días -> nada
$exp(10, 'actora', 2); $pend(10, 'Hecho', '2026-11-20', 3, 'habiles', 1); $pend(10, 'Viejo', '2026-10-01', 3, 'habiles');
// 11: contrarréplica en pendiente NO debe tapar la réplica automática (actora)
$exp(11, 'actora', 2); $etapa(11, 'contestacion_recibida', '2026-11-26'); $pend(11, 'Vista de la contrarréplica', '2026-11-26', 3, 'habiles');

// 12 (6-dic-2026): instancias del amparo. Revisión notificada 20-nov: 10 hábiles = 23..27,30,1,2,3,4 = 4-dic.
//    Queja ya presentada -> nada. Reclamación sin fecha -> nada. Amparo directo (renglón) -> nada (plazo de arriba).
//    Queja contra suspensión notificada 26-nov: 2 hábiles = 27,30 = 30-nov.
$exp(12, 'actora', 2);
$pdo->prepare("UPDATE expedientes SET amparo_instancias = ? WHERE id = 12")->execute([json_encode([
    ['tipo' => 'amparo_directo', 'organo' => 'Tribunal Colegiado', 'expediente' => 'AD 10/2026', 'fecha_notif' => '2026-11-20'],
    ['tipo' => 'revision', 'organo' => 'SCJN', 'expediente' => 'RR 5/2026', 'fecha_notif' => '2026-11-20'],
    ['tipo' => 'queja', 'expediente' => 'Q 1/2026', 'fecha_notif' => '2026-11-20', 'presentado' => true],
    ['tipo' => 'reclamacion', 'expediente' => 'R 2/2026'],
    ['tipo' => 'queja_suspension', 'fecha_notif' => '2026-11-26'],
    ['tipo' => 'otro', 'expediente' => 'sexto renglón: se ignora', 'fecha_notif' => '2026-11-26'],
])]);
// 13: amparo viejo (solo amparo_expediente) sin instancias -> nada nuevo
$exp(13, 'actora', 2); $pdo->exec("UPDATE expedientes SET amparo_expediente='AD 99/2026' WHERE id=13");

$hoy = '2026-11-28'; // sábado
$todos = terminos_por_desahogar($pdo, null, $hoy);
$fallas = 0;
$check = function (string $nombre, bool $ok) use (&$fallas) { echo ($ok ? '  OK   ' : '  FALLA ') . $nombre . "\n"; if (!$ok) $fallas++; };
$de = fn(int $id) => array_values(array_filter($todos, fn($t) => $t['expediente_id'] === $id));

$t1 = $de(1);
$check('réplica actora vence 8-dic', count($t1) === 1 && $t1[0]['vence'] === '2026-12-08' && str_starts_with($t1[0]['que'], 'Réplica'));
$check('réplica: quedan 7 días hábiles desde sábado 28-nov (30,1,2,3,4,7,8)', ($t1[0]['restantes'] ?? null) === 7);
$check('réplica ya presentada no aparece', !$de(2));
$t3 = $de(3);
$check('contrarréplica demandada vence 4-dic', count($t3) === 1 && $t3[0]['vence'] === '2026-12-04' && str_starts_with($t3[0]['que'], 'Contrarréplica'));
$check('datos viejos (etapa posterior capturada) no aparecen', !$de(4));
$t5 = $de(5);
$check('preparar audiencia preliminar 3-dic', count($t5) === 1 && $t5[0]['origen'] === 'audiencia' && $t5[0]['vence'] === '2026-12-03');
$check('audiencia a 4 días hábiles (sábado) todavía no avisa', !terminos_toca_aviso($t5[0]));
$t5lunes = array_values(array_filter(terminos_por_desahogar($pdo, null, '2026-11-30'), fn($t) => $t['expediente_id'] === 5));
$check('audiencia a 3 días hábiles (lunes 30) sí avisa al celular', $t5lunes[0]['restantes'] === 3 && terminos_toca_aviso($t5lunes[0]));
$check('concluido no aparece', !$de(6));
$t7 = $de(7);
$check('pendiente de la IA no se duplica con la réplica automática', count($t7) === 1 && $t7[0]['origen'] === 'pendiente' && !str_starts_with($t7[0]['que'], 'Término:'));
$check('día inhábil 25-dic se salta', ($de(8)[0]['vence'] ?? '') === '2026-12-28');
$check('amparo directo vence 11-dic', ($de(9)[0]['vence'] ?? '') === '2026-12-11');
$check('cumplido y vencido hace 40 días no aparecen', !$de(10));
$check('pendiente de contrarréplica no tapa la réplica', count($de(11)) === 2);
$check('réplica a 7 días no avisa al celular', !terminos_toca_aviso($t1[0]));
$check('orden por vencimiento', $todos[0]['vence'] <= end($todos)['vence']);

$soloAbog3 = terminos_por_desahogar($pdo, ['id' => 3, 'rol' => 'abogado'], $hoy);
$check('abogado solo ve los suyos', count($soloAbog3) === 2 && !array_filter($soloAbog3, fn($t) => !in_array($t['expediente_id'], [3, 8], true)));
$check('administrador ve todos', count(terminos_por_desahogar($pdo, ['id' => 1, 'rol' => 'administrador'], $hoy)) === count($todos));
$check('vence hoy = 0', terminos_habiles_restantes('2026-12-04', '2026-12-04', []) === 0);
$check('vencido hace 2 días = -2', terminos_habiles_restantes('2026-12-06', '2026-12-04', []) === -2);


// --- Cierre automático (cron_terminos_cierre_ia.php) ---
$etDem = ['demanda_presentada' => ['fecha' => '2026-11-10']];
$check('cierre: "FIRMA DEMANDA" se cierra si ya hay demanda presentada', terminos_cierre_por_etapa('FIRMA DEMANDA EN TRIBUNAL DE CUAUTITLAN', '2026-10-13', $etDem) !== null);
$check('cierre: "firma demanda" sigue abierto sin demanda presentada', terminos_cierre_por_etapa('FIRMA DEMANDA', '2026-10-13', []) === null);
$check('cierre: réplica se cierra con objeciones_replica posterior', terminos_cierre_por_etapa('objetar pruebas y formular réplica', '2026-11-18', ['objeciones_replica' => ['fecha' => '2026-11-27']]) !== null);
$check('cierre: réplica NO se cierra con una réplica anterior al término', terminos_cierre_por_etapa('formular réplica', '2026-11-18', ['objeciones_replica' => ['fecha' => '2026-10-01']]) === null);
$check('cierre: "vista de la contrarréplica" no se cierra con la contrarréplica', terminos_cierre_por_etapa('Vista de la contrarréplica', '2026-11-18', ['contrarreplica' => ['fecha' => '2026-11-25']]) === null);
$check('cierre: "contestación de la demanda" no se confunde con demanda presentada', terminos_cierre_por_etapa('Contestación de la demanda (Art. 873-A LFT)', '2026-11-18', $etDem) === null);
$check('cierre: amparo adhesivo no tiene etapa, va a la IA', terminos_cierre_por_etapa('presentar amparo adesivo y alegatos', '2026-10-20', $etDem) === null);

$desc501 = 'Término: objetar pruebas y formular réplica respecto de la contestación de demanda (8 días hábiles, contados desde el acuerdo del 18/11/2026 -- confirmar notificación) (Acuerdo_No_2_Exp_501-2026.pdf)';
$check('BUG 501: réplica "de la contestación de demanda" NO se cierra por demanda presentada', terminos_cierre_por_etapa($desc501, '2026-11-18', $etDem) === null);
$check('BUG 501: tampoco si además dice "presentar"', terminos_cierre_por_etapa('presentar réplica a la contestación de demanda', '2026-11-18', $etDem) === null);
$check('réplica 501 sí se cierra cuando se capture "Objeciones y réplica"', terminos_cierre_por_etapa($desc501, '2026-11-18', $etDem + ['objeciones_replica' => ['fecha' => '2026-11-27']]) !== null);
$check('"presentar demanda de amparo" no se cierra con la demanda laboral', terminos_cierre_por_etapa('presentar demanda de amparo indirecto', '2026-11-18', $etDem) === null);
$check('"Presentar demanda" laboral sí se cierra', terminos_cierre_por_etapa('Presentar demanda en Tlalnepantla', '2026-11-18', $etDem) !== null);
$check('amparo directo se cierra con su etapa', terminos_cierre_por_etapa('Promover amparo directo (Art. 17 Ley de Amparo)', '2026-11-18', ['amparo_directo' => ['fecha' => '2026-11-25']]) !== null);
$ev0 = [['id' => 'D2', 'fecha' => '2026-11-18', 'nombre' => 'Acuerdo_No_2.pdf', 'texto' => 'Acuerdo: se da vista a la actora para que en 8 días objete pruebas y formule réplica respecto de la contestación.']];
$check('IA: cita que solo repite lo que ordena el acuerdo = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D2", "cita": "objete pruebas y formule réplica respecto de la contestación"}', $ev0) === null);
$ev = [['id' => 'D5', 'fecha' => '2026-11-18', 'nombre' => 'alegatos.pdf', 'texto' => 'Archivo "alegatos.pdf". Escrito de alegatos y amparo adhesivo presentado ante el Tribunal Colegiado con sello de recibido.'],
       ['id' => 'A9', 'fecha' => '2026-11-20', 'nombre' => 'acuerdo', 'texto' => 'Acuerdo: se da vista a las partes por 15 días para alegatos.']];
$check('IA: cita literal en el documento correcto = se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D5", "cita": "Escrito de alegatos y amparo adhesivo presentado"}', $ev) !== null);
$check('IA: cita inventada = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D5", "cita": "se tiene por presentado el amparo adhesivo"}', $ev) === null);
$check('IA: cita de otro documento = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "A9", "cita": "Escrito de alegatos y amparo adhesivo presentado"}', $ev) === null);
$check('IA: id que no existe = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D99", "cita": "Escrito de alegatos y amparo adhesivo"}', $ev) === null);
$check('IA: cumplido false = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": false, "id": "", "cita": ""}', $ev) === null);
$check('IA: cita muy corta = NO se cierra', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D5", "cita": "alegatos"}', $ev) === null);
$check('IA: respuesta basura = NO se cierra', terminos_validar_respuesta_ia('no sé', $ev) === null);
$check('IA: acentos y mayúsculas no importan', terminos_validar_respuesta_ia('{"cumplido": true, "id": "D5", "cita": "ESCRITO DE ALEGATOS Y AMPARO ADHESIVO PRESENTADO ANTE EL TRIBUNAL"}', $ev) !== null);
$t7b = $de(7)[0];
$check('la lista trae el id del pendiente para poder cerrarlo', !empty($t7b['pendiente_id']) && $t7b['pendiente_inicio'] === '2026-11-26');


// --- Revisor confiable (28-nov) ---
$check('confirmación: true = cerrar', terminos_confirmacion_ok('{"cumplido": true}'));
$check('confirmación: false = no cerrar', !terminos_confirmacion_ok('{"cumplido": false}'));
$check('confirmación: "true" en texto = no cerrar', !terminos_confirmacion_ok('{"cumplido": "true"}'));
$check('confirmación: basura = no cerrar', !terminos_confirmacion_ok('creo que sí'));
$check('confirmación: error de IA (null) = no cerrar', !terminos_confirmacion_ok(null));

$res = 'Se tiene por contestada la demanda y se corre traslado a la parte actora para que dentro del término de ocho días formule réplica y objete pruebas. Se concede a la demandada un término de cinco días.';
$f1 = terminos_validar_faltantes('{"terminos":[{"para":"Réplica y objeciones","dias":8,"tipo":"habiles","cita":"dentro del término de ocho días formule réplica"}]}', $res);
$check('faltante: cita literal con "ocho días" = se agrega', count($f1) === 1 && $f1[0]['dias'] === 8);
$check('faltante: número que no coincide con la cita = no', !terminos_validar_faltantes('{"terminos":[{"para":"Réplica","dias":10,"tipo":"habiles","cita":"dentro del término de ocho días formule réplica"}]}', $res));
$check('faltante: cita inventada = no', !terminos_validar_faltantes('{"terminos":[{"para":"Alegatos","dias":15,"tipo":"habiles","cita":"quince días para formular alegatos"}]}', $res));
$check('faltante: cita sin número = no', !terminos_validar_faltantes('{"terminos":[{"para":"Réplica","dias":8,"tipo":"habiles","cita":"formule réplica y objete pruebas"}]}', $res));
$check('faltante: lista vacía = nada', !terminos_validar_faltantes('{"terminos":[]}', $res));
$check('faltante: días fuera de rango = no', !terminos_validar_faltantes('{"terminos":[{"para":"x","dias":0,"tipo":"habiles","cita":"dentro del término de ocho días formule réplica"}]}', $res));
$check('faltante: número en dígitos', terminos_texto_dice_numero(terminos_normalizar('un plazo de 15 días'), 15) && !terminos_texto_dice_numero(terminos_normalizar('un plazo de 150 días'), 15));
$t1b = $de(1)[0];
$check('clave estable del término', terminos_clave($t1b) === terminos_clave($t1b) && str_starts_with(terminos_clave($t1b), 'termino_') && strlen(terminos_clave($t1b)) <= 40);
$check('los términos de etapa traen la etapa que los cumple', $t1b['etapa_cumple'] === 'objeciones_replica');
$check('respuesta del abogado "sí, ya se presentó" sirve de prueba', terminos_validar_respuesta_ia('{"cumplido": true, "id": "R1", "cita": "sí, ya se presentó el 27"}',
    [['id' => 'R1', 'fecha' => '2026-11-29', 'nombre' => 'respuesta del abogado', 'texto' => 'Respuesta del abogado: sí, ya se presentó el 27 de noviembre']]) !== null);
$check('respuesta del abogado "todavía no" NO sirve', terminos_validar_respuesta_ia('{"cumplido": true, "id": "R1", "cita": "todavía no lo hemos hecho"}',
    [['id' => 'R1', 'fecha' => '2026-11-29', 'nombre' => 'respuesta del abogado', 'texto' => 'Respuesta del abogado: todavía no lo hemos hecho']]) === null);
$check('lista sin límite de antigüedad incluye vencidos viejos', count(terminos_por_desahogar($pdo, null, $hoy, null, 100000)) > count($todos));

// (28 nov 2026) Candados del revisor contra términos de acuerdos viejos (caso real Exp. 300/2026).
$check('número de acuerdo del nombre del portal', terminos_numero_acuerdo('Acuerdo_No_4_Exp_300-2026.pdf') === 4
    && terminos_numero_acuerdo('Acuerdo No. 12 Exp 5-2026.pdf') === 12 && terminos_numero_acuerdo('contestacion.pdf') === null
    && terminos_numero_acuerdo('Acuerdo_No_5_Exp_388-2026.pdf') === 5);
$check('término de 3 días de un acuerdo de hace un mes ya pasó', terminos_acuerdo_ya_paso('2026-10-28', 3, '2026-11-28'));
$check('término de 8 días de un acuerdo de hace 5 días sigue', !terminos_acuerdo_ya_paso('2026-11-23', 8, '2026-11-28'));
$pdo->exec("CREATE TABLE avisos_boletin (id INTEGER PRIMARY KEY, expediente_id INT, estado TEXT, ia_fecha_acuerdo TEXT, fecha_publicacion TEXT, documento_id INT)");
$pdo->exec("CREATE TABLE expediente_documentos (id INTEGER PRIMARY KEY, expediente_id INT, nombre_archivo TEXT, categoria TEXT, ia_categoria_sugerida TEXT, ia_fecha_acuerdo TEXT)");
$pdo->exec("INSERT INTO expediente_documentos VALUES (1,300,'Acuerdo_No_4_Exp_300-2026.pdf','acuerdo',NULL,NULL),(2,300,'Acuerdo_No_6_Exp_300-2026.pdf','acuerdo',NULL,NULL),
  (3,301,'Acuerdo_No_2_Exp_301-2026.pdf','acuerdo',NULL,'2026-11-20'),(4,301,'Acuerdo_No_7_Amparo.pdf','acuerdo_amparo',NULL,NULL),
  (5,302,'Acuerdo_No_3.pdf','acuerdo',NULL,'2026-11-20'),(6,302,'otro.pdf','otro','acuerdo','2026-11-25')");
$pdo->exec("INSERT INTO avisos_boletin VALUES (1,303,'pendiente',NULL,'2026-11-20',NULL),(2,303,'pendiente',NULL,'2026-11-23',NULL),
  (3,303,'descartado','2026-11-27','2026-11-27',NULL),(4,304,'pendiente','2026-11-18','2026-11-21',9),(5,304,'pendiente',NULL,'2026-11-30',NULL)");
$check('Exp 300: Acuerdo No. 4 con No. 6 posterior = no se registra', terminos_acuerdo_posterior($pdo, 300, 'documento', 1, null, 4, null, 'acuerdo') !== null);
$check('Exp 300: el No. 6 (el último) sí se revisa', terminos_acuerdo_posterior($pdo, 300, 'documento', 2, null, 6, null, 'acuerdo') === null);
$check('acuerdo del amparo con número mayor no tapa al del juicio', terminos_acuerdo_posterior($pdo, 301, 'documento', 3, '2026-11-20', 2, null, 'acuerdo') === null);
$check('documento con fecha del acuerdo posterior = no se registra', terminos_acuerdo_posterior($pdo, 302, 'documento', 5, '2026-11-20', 3, null, 'acuerdo') !== null);
$check('boletín publicado 3 días después (mismo acuerdo) no cuenta como posterior', terminos_acuerdo_posterior($pdo, 303, 'aviso', 1, '2026-11-20', null) === null);
$check('aviso descartado no cuenta como posterior', terminos_acuerdo_posterior($pdo, 303, 'aviso', 2, '2026-11-23', null) === null);
$check('boletín publicado 10 días después sí es posterior', terminos_acuerdo_posterior($pdo, 304, 'aviso', 4, '2026-11-18', null, 9) !== null);
$pr = terminos_prompt_faltantes('se concede tres días para réplica', 'actora', [], 'Informe ejecutivo: el tribunal se declaró incompetente y remitió al TFCA');
$check('la IA recibe el estado actual del asunto', str_contains($pr['user'], 'incompetente') && str_contains($pr['system'], 'incompetente'));

// (29 nov 2026, caso real Exp. 501/2026) Una etapa que llenó la IA no sirve sola para cerrar un término.
$pdo->exec("CREATE TABLE expediente_historial (id INTEGER PRIMARY KEY, expediente_id INT, usuario_id INT, usuario_nombre TEXT, campo TEXT, antes TEXT, despues TEXT)");
$pdo->exec("INSERT INTO expediente_historial (expediente_id, usuario_id, usuario_nombre, campo, despues) VALUES
  (501, NULL, 'IA (lectura automática del boletín)', 'etapa_objeciones_replica', 'fecha: 2026-11-19 (llenado automático a partir del acuerdo del boletín)'),
  (502, 2, 'Lic. Lindsay', 'etapa_objeciones_replica', 'fecha: 2026-11-25'),
  (503, NULL, 'IA', 'etapa_objeciones_replica', 'fecha: 2026-11-19 (IA)'),
  (503, 2, 'Lic. Lindsay', 'etapa_objeciones_replica', 'fecha: 2026-11-26')");
$check('501: réplica marcada por la IA = no cierra el término por la vía rápida', terminos_etapa_la_lleno_ia($pdo, 501, 'objeciones_replica') === true);
$check('réplica capturada por la abogada = sí sirve', terminos_etapa_la_lleno_ia($pdo, 502, 'objeciones_replica') === false);
$check('la abogada corrigió después lo que puso la IA = sí sirve', terminos_etapa_la_lleno_ia($pdo, 503, 'objeciones_replica') === false);
$check('etapa sin historial (datos viejos) = sí sirve', terminos_etapa_la_lleno_ia($pdo, 504, 'objeciones_replica') === false);
$check('el cron de cierre usa el candado', str_contains(file_get_contents(__DIR__ . '/../api/cron_terminos_cierre_ia.php'), 'terminos_etapa_la_lleno_ia('));

// Instancias del amparo
$t12 = $de(12);
$v12 = array_column($t12, 'vence', 'que');
$check('instancias: solo revisión y queja contra suspensión (2 términos)', count($t12) === 2);
$check('revisión 10 días hábiles vence 4-dic (Art. 86 LA)', ($v12['Presentar recurso de revisión (10 días hábiles) — RR 5/2026'] ?? null) === '2026-12-04');
$check('queja contra suspensión 2 días hábiles vence 30-nov (Art. 98-I LA)', ($v12['Presentar queja contra suspensión de plano o provisional (2 días hábiles)'] ?? null) === '2026-11-30');
$check('instancia abre la pestaña Amparo', ($t12[0]['abrir'] ?? '') === 'amparo' && ($t12[0]['origen'] ?? '') === 'amparo');
$check('amparo viejo sin instancias no inventa términos', !$de(13));
$ins13 = amparo_instancias_decodificar(null, ['amparo_expediente' => 'AD 99/2026', 'amparo_tribunal' => 'X']);
$check('amparo viejo se muestra como renglón 1 (amparo directo)', count($ins13) === 1 && $ins13[0]['tipo'] === 'amparo_directo' && $ins13[0]['expediente'] === 'AD 99/2026');
$norm = amparo_instancias_normalizar(array_fill(0, 7, ['tipo' => 'queja', 'expediente' => 'Q']));
$check('máximo 5 instancias', count($norm) === 5);
$check('renglón vacío se quita y tipo inválido queda vacío', amparo_instancias_normalizar([[], ['tipo' => 'xx', 'expediente' => 'A']]) === [['tipo' => '', 'organo' => '', 'expediente' => 'A', 'fecha_notif' => '', 'fecha_presentacion' => '', 'presentado' => false]]);

// (11-dic-2026) ámbito 'asesorias' solo bloquea la agenda: nunca cuenta para plazos.
$inh = terminos_dias_inhabiles($pdo);
$check('día "Solo asesorías" (24-dic) no cuenta para plazos', !isset($inh['2026-12-24']) && !in_array('2026-12-24', $inh, true));
$check('día federal (25-dic) sí cuenta para plazos', isset($inh['2026-12-25']) || in_array('2026-12-25', $inh, true));

echo $fallas ? "\n❌ $fallas falla(s).\n" : "\n✅ Todas las pruebas de términos pasan.\n";
exit($fallas ? 1 : 0);
