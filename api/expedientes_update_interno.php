<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$in = json_input();
$id = (int)($in['id'] ?? 0);
if ($id <= 0) fail('Falta el id del expediente.', 400);

$pdo = db();
$row = guard_expediente_access($pdo, $user, $id);

$notas = (string)($in['notas'] ?? '');
$cobroPendiente = !empty($in['cobro_pendiente']);
$concluido = !empty($in['concluido_manual']);
$abogadoId = array_key_exists('abogado_id', $in) && $in['abogado_id'] !== '' && $in['abogado_id'] !== null
    ? (int)$in['abogado_id'] : null;
$abogadoId2 = array_key_exists('abogado_id_2', $in) && $in['abogado_id_2'] !== '' && $in['abogado_id_2'] !== null
    ? (int)$in['abogado_id_2'] : null;

// (6-dic-2026, decisión del Lic.) "Socio asignado" solo lo cambia un administrador;
// el "Segundo socio" (auxiliar), el administrador o el socio asignado.
$esAdmin = $user['rol'] === 'administrador';
$antes1 = $row['abogado_id'] !== null ? (int)$row['abogado_id'] : null;
$antes2 = ($row['abogado_id_2'] ?? null) !== null ? (int)$row['abogado_id_2'] : null;
if ((int)($abogadoId ?? 0) !== (int)($antes1 ?? 0)) {
    if (!$esAdmin) fail('Solo un administrador puede cambiar el socio asignado.', 403);
    if ($abogadoId !== null) expediente_validar_socio($pdo, $abogadoId, 'socio asignado');
}
if ((int)($abogadoId2 ?? 0) !== (int)($antes2 ?? 0)) {
    if (!$esAdmin && (int)$user['id'] !== (int)($antes1 ?? 0)) {
        fail('Solo el administrador o el socio asignado pueden cambiar el segundo socio.', 403);
    }
    if ($abogadoId2 !== null) expediente_validar_socio($pdo, $abogadoId2, 'segundo socio');
}
if ($abogadoId2 !== null && $abogadoId2 === $abogadoId) $abogadoId2 = null; // el mismo en las dos casillas

$stmt = $pdo->prepare(
    'UPDATE expedientes SET notas_internas = :notas, cobro_pendiente = :cp, concluido_manual = :cm, abogado_id = :abogado, abogado_id_2 = :abogado2 WHERE id = :id'
);
$stmt->execute([
    ':notas' => $notas, ':cp' => $cobroPendiente ? 1 : 0, ':cm' => $concluido ? 1 : 0,
    ':abogado' => $abogadoId, ':abogado2' => $abogadoId2, ':id' => $id,
]);

if ((int)($row['abogado_id'] ?? 0) !== (int)($abogadoId ?? 0)) {
    $before = $row['abogado_id'] ? nombre_usuario($pdo, (int)$row['abogado_id']) : 'Sin asignar';
    $after = $abogadoId ? nombre_usuario($pdo, $abogadoId) : 'Sin asignar';
    log_historial($pdo, $id, $user, 'abogado_asignado', $before, $after);
}
if ((int)($row['abogado_id_2'] ?? 0) !== (int)($abogadoId2 ?? 0)) {
    $before = $row['abogado_id_2'] ? nombre_usuario($pdo, (int)$row['abogado_id_2']) : 'Sin asignar';
    $after = $abogadoId2 ? nombre_usuario($pdo, $abogadoId2) : 'Sin asignar';
    log_historial($pdo, $id, $user, 'segundo_abogado_asignado', $before, $after);
}

$cambiosAsignacion = [];
if ((int)($abogadoId ?? 0) !== (int)($antes1 ?? 0)) $cambiosAsignacion[] = ['rol' => 'socio', 'antes' => $antes1, 'despues' => $abogadoId];
if ((int)($abogadoId2 ?? 0) !== (int)($antes2 ?? 0)) $cambiosAsignacion[] = ['rol' => 'segundo', 'antes' => $antes2, 'despues' => $abogadoId2];
expediente_avisar_asignacion($pdo, $id, $user, $cambiosAsignacion);

respond(['ok' => true]);

function nombre_usuario(PDO $pdo, int $id): string
{
    $s = $pdo->prepare('SELECT nombre FROM usuarios WHERE id = :id');
    $s->execute([':id' => $id]);
    $r = $s->fetch();
    return $r ? $r['nombre'] : ('#' . $id);
}
