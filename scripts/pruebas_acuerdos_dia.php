<?php
// Pruebas del resumen diario de acuerdos (api/acuerdos_dia_helpers.php) con SQLite en memoria.
// Correr: php scripts/pruebas_acuerdos_dia.php
declare(strict_types=1);
require __DIR__ . '/../api/acuerdos_dia_helpers.php';
$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$pdo->exec("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nombre TEXT, rol TEXT, activo INT)");
$pdo->exec("CREATE TABLE expedientes (id INTEGER PRIMARY KEY, exp TEXT, actor TEXT, demandado TEXT, abogado_id INT, abogado_id_2 INT)");
$pdo->exec("CREATE TABLE avisos_boletin (id INTEGER PRIMARY KEY, expediente_id INT, fuente TEXT, fecha_publicacion TEXT, ia_fecha_acuerdo TEXT,
  documento_id INT, resumen TEXT, ia_resumen TEXT, estado TEXT, creado_en TEXT DEFAULT '2026-11-30 10:00:00')");
$pdo->exec("CREATE TABLE expediente_documentos (id INTEGER PRIMARY KEY, expediente_id INT, nombre_archivo TEXT, categoria TEXT, ia_resumen TEXT, ia_fecha_acuerdo TEXT, creado_en TEXT DEFAULT '2026-10-01 10:00:00')");
$pdo->exec("INSERT INTO usuarios VALUES (1,'Admin','administrador',1),(2,'Lindsay','abogado',1),(3,'Otro','abogado',1)");
$pdo->exec("INSERT INTO expedientes VALUES (10,'824/2026','Ana','Empresa A',2,NULL),(11,'300/2026','Oscar','Sepomex',3,2),(12,'99/2026','Luis','Empresa C',3,NULL)");
// Avisos: 1 de ayer (CDMX), 1 descartado, 1 viejo, 1 con fecha IA = ayer (sin fecha_publicacion), con documento 50
$pdo->exec("INSERT INTO avisos_boletin (id,expediente_id,fuente,fecha_publicacion,ia_fecha_acuerdo,documento_id,resumen,ia_resumen,estado) VALUES
 (1,10,'cdmx_local','2026-11-30',NULL,NULL,'texto boletin','Se admite la demanda','nuevo'),
 (2,11,'federal_laboral','2026-11-30',NULL,NULL,'x',NULL,'descartado'),
 (3,11,'federal_laboral','2026-10-01',NULL,NULL,'viejo',NULL,'nuevo'),
 (4,11,'federal_laboral',NULL,'2026-11-30',50,'Acuerdo No. 7',NULL,'revisado')");
// Documentos: Edomex dictado ayer con 3 archivos (cuenta 1), uno ligado al aviso 4 (no repetir), uno viejo, una promoción (no cuenta)
$pdo->exec("INSERT INTO expediente_documentos (id,expediente_id,nombre_archivo,categoria,ia_resumen,ia_fecha_acuerdo) VALUES
 (50,11,'Acuerdo_No_7.pdf','acuerdo','res',NULL),
 (51,12,'Acuerdo_EDOMEX_18440-2026_dictado_30-11-2026_doc_1_de_3_Exp_99-2026.pdf','acuerdo','Se señala audiencia',NULL),
 (52,12,'Acuerdo_EDOMEX_18440-2026_dictado_30-11-2026_doc_2_de_3_Exp_99-2026.pdf','acuerdo',NULL,NULL),
 (53,12,'Acuerdo_EDOMEX_10598-2026_dictado_02-07-2026_doc_1_de_1_Exp_99-2026.pdf','acuerdo',NULL,NULL),
 (54,12,'Promocion_EDOMEX_1-2026_presentada_30-11-2026_doc_1_de_1_Exp_99-2026.pdf','promocion',NULL,NULL),
 (55,10,'otro.pdf','acuerdo','Se tiene por contestada',  '2026-11-30')");
$ok = 0; $mal = 0;
$t = function (string $n, bool $c) use (&$ok, &$mal) { if ($c) { $ok++; } else { $mal++; echo "FALLA: $n\n"; } };
$todos = acuerdos_del_dia($pdo, '2026-11-30');
$ids = array_map(fn($a) => $a['tipo'] . $a['id'], $todos);
$t('total 4 (aviso1, aviso4, doc51, doc55)', count($todos) === 4);
$t('aviso 1 sí', in_array('aviso1', $ids)); $t('aviso 4 por fecha IA', in_array('aviso4', $ids));
$t('descartado no', !in_array('aviso2', $ids)); $t('viejo no', !in_array('aviso3', $ids));
$t('doc 50 no se repite (es del aviso 4)', !in_array('documento50', $ids));
$t('Edomex 3 archivos = 1', in_array('documento51', $ids) && !in_array('documento52', $ids));
$t('promoción no', !in_array('documento54', $ids)); $t('acuerdo viejo no', !in_array('documento53', $ids));
$t('doc con fecha IA sí', in_array('documento55', $ids));
$t('resumen IA preferido', $todos[array_search('aviso1', $ids)]['resumen'] === 'Se admite la demanda');
$lind = array_map(fn($a) => $a['exp'], acuerdos_del_dia($pdo, '2026-11-30', 2));
$t('Lindsay: 824 y 300 (abogado 2)', count($lind) === 3 && in_array('300/2026', $lind) && !in_array('99/2026', $lind));
$t('otro día vacío', count(acuerdos_del_dia($pdo, '2026-11-29')) === 0);
$t('línea celular', str_contains(acuerdos_dia_linea($todos[0]), 'Exp.'));
// Atrasados: resumen del 30-nov (ventana 30-nov 08:00 a 1-dic 08:00).
$pdo->exec("INSERT INTO avisos_boletin (id,expediente_id,fuente,fecha_publicacion,ia_fecha_acuerdo,documento_id,resumen,ia_resumen,estado,creado_en) VALUES
 (10,10,'federal_laboral','2026-11-26',NULL,NULL,'tarde',NULL,'nuevo','2026-11-30 19:00:00'),
 (11,11,'cdmx_local',NULL,NULL,NULL,'sin fecha',NULL,'nuevo','2026-12-01 07:00:00'),
 (12,11,'cdmx_local','2026-09-01',NULL,NULL,'muy viejo',NULL,'nuevo','2026-11-30 20:00:00'),
 (13,11,'cdmx_local','2026-11-25',NULL,NULL,'fuera de ventana',NULL,'nuevo','2026-12-01 09:00:00')");
$pdo->exec("INSERT INTO expediente_documentos VALUES
 (60,12,'Acuerdo_EDOMEX_20000-2026_dictado_27-11-2026_doc_1_de_2_Exp_99-2026.pdf','acuerdo',NULL,NULL,'2026-11-30 21:00:00'),
 (61,12,'Acuerdo_EDOMEX_20000-2026_dictado_27-11-2026_doc_2_de_2_Exp_99-2026.pdf','acuerdo',NULL,NULL,'2026-11-30 21:00:00'),
 (62,12,'Acuerdo_EDOMEX_1-2026_dictado_02-07-2026_doc_1_de_1_Exp_99-2026.pdf','acuerdo',NULL,NULL,'2026-11-30 21:00:00')");
$atr = acuerdos_atrasados($pdo, '2026-11-30');
$ia = array_map(fn($a) => $a['tipo'] . $a['id'] . ':' . $a['motivo'], $atr);
$t('tarde (federal del 26-nov)', in_array('aviso10:tarde', $ia));
$t('sin fecha', in_array('aviso11:sin_fecha', $ia));
$t('muy viejo no (backfill)', !in_array('aviso12:tarde', $ia));
$t('fuera de ventana no', count(array_filter($ia, fn($x) => str_starts_with($x, 'aviso13'))) === 0);
$t('Edomex tarde 2 archivos = 1', in_array('documento60:tarde', $ia) && count(array_filter($ia, fn($x) => str_starts_with($x, 'documento61'))) === 0);
$t('Edomex viejo no', count(array_filter($ia, fn($x) => str_starts_with($x, 'documento62'))) === 0);
$t('del día no se repite en atrasados', count(array_filter($ia, fn($x) => str_starts_with($x, 'aviso1:'))) === 0);
$t('línea tarde', str_contains(acuerdos_dia_linea($atr[array_search('aviso10:tarde', $ia)]), 'LLEGÓ TARDE'));
$t('Lindsay atrasados (300 y 824)', count(acuerdos_atrasados($pdo, '2026-11-30', 2)) === 2);
echo "Pruebas acuerdos del día: $ok bien, $mal mal.\n";
exit($mal ? 1 : 0);
