<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$pdo = db();
// (6-dic-2026, decisión del Lic.) El socio que lo crea queda asignado; el administrador elige socio.
$in = json_input();
$abogadoId = $user['rol'] === 'administrador'
    ? expediente_validar_socio($pdo, $in['abogado_id'] ?? 0, 'socio asignado')
    : (int)$user['id'];

$stmt = $pdo->prepare('INSERT INTO expedientes (status, abogado_id) VALUES (:status, :abogado_id)');
$stmt->execute([':status' => 'Status', ':abogado_id' => $abogadoId]);
$id = (int)$pdo->lastInsertId();

log_historial($pdo, $id, $user, 'expediente', null, 'Expediente creado');
log_historial($pdo, $id, $user, 'abogado_asignado', 'Sin asignar', expediente_nombre_usuario($pdo, $abogadoId));
expediente_avisar_asignacion($pdo, $id, $user, [['rol' => 'socio', 'antes' => null, 'despues' => $abogadoId]], true);

respond(['id' => $id], 201);
