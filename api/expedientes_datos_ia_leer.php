<?php
declare(strict_types=1);
// (6-dic-2026) Lee con IA UN documento ya guardado y llena los datos vacíos del expediente
// (ver datos_ia_helpers.php). Uno por llamada para no pasar del tiempo del servidor.
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/datos_ia_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();
@set_time_limit(180);

$in = json_input();
$docId = (int)($in['documento_id'] ?? 0);
if ($docId <= 0) fail('Falta el documento.', 400);

$pdo = db();
$st = $pdo->prepare('SELECT expediente_id, nombre_archivo, ia_datos_revisado_en FROM expediente_documentos WHERE id = :id');
$st->execute([':id' => $docId]);
$doc = $st->fetch();
if (!$doc) fail('Documento no encontrado.', 404);
guard_expediente_access($pdo, $user, (int)$doc['expediente_id']);

$r = datos_ia_procesar_documento($pdo, $docId);
if ($r === null) {
    respond(['ok' => false, 'mensaje' => $doc['ia_datos_revisado_en'] ? 'Ya se había leído.' : 'No se pudo leer ahorita; el sistema lo vuelve a intentar solo en unos minutos.']);
}
respond(['ok' => true] + $r);
