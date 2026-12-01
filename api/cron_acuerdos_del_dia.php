<?php
declare(strict_types=1);

// Cron diario (Ferozo -> Tareas programadas, 8:00 am; 1 dic 2026, pedido del Lic.): resumen de los acuerdos
// del DÍA ANTERIOR (fecha de publicación o de dictado = ayer) al celular de cada socio (abogado 1 y 2, solo
// sus expedientes) y de los administradores (todos). Si no hubo, se avisa igual "Ayer no hubo acuerdos"
// (decisión del Lic.: así se sabe que el sistema sí revisó). Un solo envío por día
// (acuerdos_dia_ultimo.txt). Pruebas: ?forzar=1 y ?fecha=AAAA-MM-DD.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/push_helpers.php';
require_once __DIR__ . '/acuerdos_dia_helpers.php';

$hoy = date('Y-m-d');
$fecha = (isset($_GET['fecha']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$_GET['fecha'])) ? (string)$_GET['fecha'] : date('Y-m-d', strtotime('-1 day'));
$marca = __DIR__ . '/acuerdos_dia_ultimo.txt';
if (empty($_GET['forzar']) && is_file($marca) && trim((string)file_get_contents($marca)) === $hoy) {
    echo "Ya se avisó hoy ($hoy).\n";
    exit;
}

$pdo = db();
$admins = array_map('intval', $pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN));
$acuerdos = acuerdos_del_dia($pdo, $fecha, null);
// Lo que se escaparía (llegó tarde o sin fecha) va AL PRINCIPIO del aviso, para que no se pierda.
$atrasados = acuerdos_atrasados($pdo, $fecha, null);
$dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
$etiqueta = $dias[(int)date('w', strtotime($fecha))] . ' ' . date('d/m/Y', strtotime($fecha));

// Quién recibe: administradores (todo) + cada socio con expedientes activos (solo lo suyo).
$porUsuario = [];
foreach ($admins as $uid) $porUsuario[$uid] = [];
$socios = $pdo->query("SELECT DISTINCT u.id FROM usuarios u JOIN expedientes e ON (e.abogado_id = u.id OR e.abogado_id_2 = u.id)
                       WHERE u.activo = 1")->fetchAll(PDO::FETCH_COLUMN);
foreach ($socios as $uid) $porUsuario[(int)$uid] = $porUsuario[(int)$uid] ?? [];
foreach (array_merge($atrasados, $acuerdos) as $a) {
    $linea = acuerdos_dia_linea($a);
    $destinos = array_unique(array_filter(array_merge([$a['abogado_id'], $a['abogado_id_2']], $admins)));
    foreach ($destinos as $uid) $porUsuario[(int)$uid][] = $linea;
}

$enviados = 0;
foreach ($porUsuario as $uid => $lineas) {
    if ($lineas) {
        $nAtr = count(array_filter($lineas, fn($l) => str_starts_with($l, '⚠️')));
        $titulo = 'Acuerdos del ' . $etiqueta . ' (' . count($lineas) . ')' . ($nAtr ? ' ⚠️ ' . $nAtr . ' llegaron tarde/sin fecha' : '');
        $cuerpo = push_armar_cuerpo($lineas);
    } else {
        $titulo = 'Acuerdos del ' . $etiqueta;
        $cuerpo = in_array($uid, $admins, true) ? 'No hubo acuerdos ese día.' : 'No hubo acuerdos de tus asuntos ese día.';
    }
    push_enviar_a_usuario($pdo, (int)$uid, $titulo, $cuerpo, '/sistema/?acuerdos=1');
    $enviados++;
}
if (empty($_GET['fecha'])) file_put_contents($marca, $hoy);
echo "Acuerdos del $fecha: " . count($acuerdos) . ". Llegaron tarde o sin fecha: " . count($atrasados) . ". Usuarios avisados: $enviados.\n";
