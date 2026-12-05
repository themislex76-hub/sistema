<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

// (4-dic-2026, OK del Lic.) Cuántas veces saltó cada etiqueta de ia_debug.log
// por día (candados del bot y demás). Cada candado que obliga al bot a
// corregir su respuesta cuesta OTRA llamada completa a la IA, así que los
// que más saltan son los que más gastan. Solo lee; no cambia nada.
// Uso: debug_candados_resumen.php (últimos 7 días) o ?dias=14
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$dias = max(1, min(31, (int)($_GET['dias'] ?? 7)));
$desde = (new DateTimeImmutable('today'))->modify('-' . ($dias - 1) . ' days')->format('Y-m-d');

$log = __DIR__ . '/ia_debug.log';
if (!file_exists($log)) { echo "No existe ia_debug.log\n"; exit; }

$conteo = [];   // etiqueta => [dia => n]
$fechas = [];
$fh = fopen($log, 'r');
while (($l = fgets($fh)) !== false) {
    $dia = substr($l, 0, 10);
    if ($dia < $desde || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $dia)) continue;
    if (!preg_match('/ \| \[([a-z0-9_]+)(?::([a-z0-9_]+))?/', $l, $m)) continue;
    $tag = $m[1] . (isset($m[2]) && $m[2] !== '' ? ':' . $m[2] : '');
    $conteo[$tag][$dia] = ($conteo[$tag][$dia] ?? 0) + 1;
    $fechas[$dia] = true;
}
fclose($fh);
ksort($fechas);
$fechas = array_keys($fechas);

// Llamadas del bot por día (para comparar), de ia_cache_stats.log.
$llamadas = [];
$stats = __DIR__ . '/ia_cache_stats.log';
if (file_exists($stats)) {
    $fh = fopen($stats, 'r');
    while (($l = fgets($fh)) !== false) {
        $dia = substr($l, 0, 10);
        if ($dia < $desde) continue;
        if (strpos($l, 'area=') !== false && strpos($l, 'area=bot') === false) continue;
        $llamadas[$dia] = ($llamadas[$dia] ?? 0) + 1;
    }
    fclose($fh);
}

uasort($conteo, fn($a, $b) => array_sum($b) <=> array_sum($a));

$ancho = 44;
echo "=== Etiquetas de ia_debug.log por día (desde $desde) ===\n\n";
echo str_pad('Etiqueta', $ancho);
foreach ($fechas as $f) echo str_pad(substr($f, 5), 7, ' ', STR_PAD_LEFT);
echo str_pad('Total', 8, ' ', STR_PAD_LEFT) . "\n";
echo str_pad('(llamadas del bot a la IA)', $ancho);
foreach ($fechas as $f) echo str_pad((string)($llamadas[$f] ?? 0), 7, ' ', STR_PAD_LEFT);
echo str_pad((string)array_sum($llamadas), 8, ' ', STR_PAD_LEFT) . "\n";
echo str_repeat('-', $ancho + 7 * count($fechas) + 8) . "\n";
foreach ($conteo as $tag => $porDia) {
    echo str_pad(mb_strimwidth($tag, 0, $ancho - 1, '…'), $ancho);
    foreach ($fechas as $f) echo str_pad((string)($porDia[$f] ?? 0), 7, ' ', STR_PAD_LEFT);
    echo str_pad((string)array_sum($porDia), 8, ' ', STR_PAD_LEFT) . "\n";
}
