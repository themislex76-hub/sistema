<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
$user = require_login();

$expedienteId = (int)($_GET['expediente_id'] ?? 0);
if ($expedienteId <= 0) fail('Falta el expediente_id.', 400);

$pdo = db();
guard_expediente_access($pdo, $user, $expedienteId);

$stmt = $pdo->prepare(
    'SELECT d.id, d.expediente_id, d.nombre_archivo, d.tipo_mime, d.tamano_bytes, d.categoria, d.creado_en, d.ia_fecha_acuerdo,
            (SELECT MIN(a.fecha_publicacion) FROM avisos_boletin a WHERE a.documento_id = d.id AND a.estado != \'descartado\') AS fecha_aviso,
            d.ia_resumen, d.ia_etapa_sugerida, d.ia_aplicado, d.ia_categoria_sugerida,
            u.nombre AS subido_por_nombre
     FROM expediente_documentos d
     LEFT JOIN usuarios u ON u.id = d.subido_por
     WHERE d.expediente_id = :eid
     ORDER BY d.creado_en DESC'
);
$stmt->execute([':eid' => $expedienteId]);

$documentos = $stmt->fetchAll();
// (7-dic-2026, decisión del Lic.) Fecha del documento para ordenar y mostrar: la fecha que dio el PORTAL en el
// aviso del robot (dato del Tribunal, no de lectura); si no, la fecha del ACUERDO que leyó la IA; si no, la del nombre que pone el robot (_dictado_, _presentada_, _acordada_, _fecha_ DD-MM-AAAA);
// si no, el día en que se subió. Número de acuerdo/promoción para desempatar el mismo día.
foreach ($documentos as &$d) {
    $nombre = (string)$d['nombre_archivo'];
    $fecha = $d['fecha_aviso'] ?: ($d['ia_fecha_acuerdo'] ?: null);
    if (!$fecha && preg_match('/_(?:dictado|presentada|acordada|fecha)_(\d{2})-(\d{2})-(\d{4})/', $nombre, $m)) $fecha = "$m[3]-$m[2]-$m[1]";
    $d['fecha_documento'] = $fecha ?: substr((string)$d['creado_en'], 0, 10);
    $d['fecha_documento_es_del_acuerdo'] = $fecha ? 1 : 0;
    $d['numero_documento'] = preg_match('/(?:Acuerdo|Promocion)[A-Za-z_]*?_No_(\d+)/', $nombre, $m) ? (int)$m[1] : 0;
}
unset($d);
respond(['documentos' => $documentos]);
