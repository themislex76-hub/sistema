<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

// (11-dic-2026, pedido del Lic.) "Ventas por día" en Ingresos por periodo:
// asesorías, documentos $49 y cursos PAGADOS por día (fecha de pago), cuántas
// personas apartaron horario ese día y si hubo live. Solo Administrador.
// ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD (máximo 92 días; por omisión, este mes).
if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
require_admin();

$hoy = date('Y-m-d');
$desde = (string)($_GET['desde'] ?? date('Y-m-01'));
$hasta = (string)($_GET['hasta'] ?? $hoy);
$ok = static fn(string $f): bool => (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $f) && strtotime($f) !== false;
if (!$ok($desde) || !$ok($hasta)) fail('Fechas inválidas.', 400);
if ($hasta > $hoy) $hasta = $hoy;
if ($desde > $hasta) $desde = $hasta;
if ((strtotime($hasta) - strtotime($desde)) / 86400 > 92) {
    $desde = date('Y-m-d', strtotime($hasta . ' -92 days'));
}

$pdo = db();
$dias = [];
for ($t = strtotime($desde); $t <= strtotime($hasta); $t += 86400) {
    $f = date('Y-m-d', $t);
    $dias[$f] = [
        'fecha' => $f,
        'asesorias' => ['n' => 0, 'total' => 0.0],
        'documentos' => ['n' => 0, 'total' => 0.0],
        'cursos' => ['n' => 0, 'total' => 0.0],
        'apartaron' => 0,
        'live' => false,
    ];
}
$hastaFin = $hasta . ' 23:59:59';
$params = [':d' => $desde . ' 00:00:00', ':h' => $hastaFin];

$ventas = [
    'asesorias' => 'citas_asesoria',
    'documentos' => 'compras_documento_calculo',
    'cursos' => 'compras_curso',
];
foreach ($ventas as $clave => $tabla) {
    try {
        $st = $pdo->prepare("SELECT DATE(pagado_en) AS dia, COUNT(*) AS n, COALESCE(SUM(monto),0) AS total
                             FROM $tabla
                             WHERE estado = 'confirmada' AND pagado_en BETWEEN :d AND :h
                             GROUP BY dia");
        $st->execute($params);
        foreach ($st->fetchAll() as $r) {
            if (isset($dias[$r['dia']])) $dias[$r['dia']][$clave] = ['n' => (int)$r['n'], 'total' => (float)$r['total']];
        }
    } catch (Throwable $e) {
        error_log('[ventas_por_dia] ' . $tabla . ': ' . $e->getMessage());
    }
}

try {
    $st = $pdo->prepare("SELECT DATE(creado_en) AS dia, COUNT(DISTINCT telefono) AS n
                         FROM citas_asesoria WHERE creado_en BETWEEN :d AND :h GROUP BY dia");
    $st->execute($params);
    foreach ($st->fetchAll() as $r) {
        if (isset($dias[$r['dia']])) $dias[$r['dia']]['apartaron'] = (int)$r['n'];
    }
} catch (Throwable $e) {
    error_log('[ventas_por_dia] apartaron: ' . $e->getMessage());
}

try {
    $st = $pdo->prepare('SELECT fecha FROM tiktok_lives WHERE fecha BETWEEN :d AND :h');
    $st->execute([':d' => $desde, ':h' => $hasta]);
    foreach ($st->fetchAll() as $r) {
        if (isset($dias[$r['fecha']])) $dias[$r['fecha']]['live'] = true;
    }
} catch (Throwable $e) {
    // sin tabla de lives: no se marca ningún día
}

respond(['desde' => $desde, 'hasta' => $hasta, 'hoy' => $hoy, 'dias' => array_values($dias)]);
