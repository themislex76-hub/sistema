<?php
declare(strict_types=1);

// Cron diario (Ferozo -> Tareas programadas, 7:15 am). Avisa por push al
// abogado 1, abogado 2 y Administradores los términos por desahogar que
// están por vencer: 2 días hábiles o menos (audiencias: 3 días hábiles antes)
// y los vencidos de los últimos 3 días. Misma lista que la pantalla
// "Términos por desahogar" (terminos_por_desahogar()).
// Un solo envío por día aunque el cron se corra dos veces (archivo
// terminos_avisos_ultimo.txt).

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/push_helpers.php';
require_once __DIR__ . '/terminos_helpers.php';

$hoy = date('Y-m-d');
$marca = __DIR__ . '/terminos_avisos_ultimo.txt';
if (empty($_GET['forzar']) && is_file($marca) && trim((string)file_get_contents($marca)) === $hoy) {
    echo "Ya se avisó hoy ($hoy).\n";
    exit;
}

$pdo = db();
$admins = array_map('intval', $pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN));

$porUsuario = [];
$total = 0;
foreach (terminos_por_desahogar($pdo, null, $hoy) as $t) {
    if (!terminos_toca_aviso($t)) continue;
    $total++;
    $linea = ($t['restantes'] <= 0 ? '🔴 ' : '⏰ ') . $t['que'] . ' -- Exp. ' . ($t['exp'] ?: $t['expediente_id'])
        . ' ' . $t['actor'] . ': ' . terminos_texto_restantes($t['restantes'])
        . ' (' . date('d/m/Y', strtotime($t['vence'])) . ($t['hora'] ? ' ' . $t['hora'] : '') . ')';
    $destinos = array_unique(array_filter(array_merge([$t['abogado_id'], $t['abogado_id_2']], $admins)));
    foreach ($destinos as $uid) $porUsuario[$uid][] = $linea;
}

foreach ($porUsuario as $uid => $lineas) {
    push_enviar_a_usuario($pdo, (int)$uid, 'Términos por desahogar (' . count($lineas) . ')', push_armar_cuerpo($lineas), '/sistema/?terminos=1');
}
file_put_contents($marca, $hoy);
echo "Términos por avisar: $total. Usuarios avisados: " . count($porUsuario) . ".\n";
