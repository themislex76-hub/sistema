<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

// Herramienta temporal: lee ia_cache_stats.log (que anota ia_llamar_claude()
// en cada llamada exitosa a la API de Claude) y muestra un resumen para
// confirmar si el caché de prompts (system+tools con TTL de 1h, más el
// breakpoint sobre el historial de mensajes) está funcionando de verdad en
// producción. Solo Administrador. Se puede borrar junto con el log y el
// bloque que lo escribe en ia_helpers.php cuando ya no haga falta medirlo.
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$logFile = __DIR__ . '/ia_cache_stats.log';
if (!file_exists($logFile)) {
    echo "No existe ia_cache_stats.log todavía — significa que no ha habido\n"
        . "ninguna llamada exitosa a la IA desde que se subió el archivo con este log.\n";
    exit;
}

$lineas = file($logFile, FILE_IGNORE_NEW_LINES);
$total = count($lineas);

$sumaRead = 0;
$sumaCreation = 0;
$sumaInput = 0;
$sumaOutput = 0;
foreach ($lineas as $linea) {
    if (preg_match('/cache_read=(\d+) \| cache_creation=(\d+) \| input=(\d+) \| output=(\d+)/', $linea, $m)) {
        $sumaRead += (int)$m[1];
        $sumaCreation += (int)$m[2];
        $sumaInput += (int)$m[3];
        $sumaOutput += (int)$m[4];
    }
}

$totalPrefijoCacheable = $sumaRead + $sumaCreation;
$porcentajeAcierto = $totalPrefijoCacheable > 0 ? round($sumaRead / $totalPrefijoCacheable * 100, 1) : 0;

echo "=== Resumen de caché de prompts — {$total} llamadas registradas ===\n\n"
    . "Tokens leídos desde caché (cache_read, ~10% del precio normal):     " . number_format($sumaRead) . "\n"
    . "Tokens escritos al caché (cache_creation, precio doble por 1h TTL): " . number_format($sumaCreation) . "\n"
    . "Tokens normales sin caché (input, precio completo):                " . number_format($sumaInput) . "\n"
    . "Tokens de respuesta generados (output):                            " . number_format($sumaOutput) . "\n\n"
    . "% de acierto de caché (de lo que SÍ es cacheable — system+tools+historial): {$porcentajeAcierto}%\n"
    . "(entre más cerca de 100%, mejor está funcionando; si sale muy bajo casi\n"
    . "siempre, puede ser que el tráfico esté muy espaciado — más de 1 hora entre\n"
    . "mensajes — o que algo esté rompiendo el caché de nuevo.)\n\n"
    . ia_cache_stats_por_dia($lineas) . "\n"
    . "=== Últimas 30 llamadas (más reciente al final) ===\n"
    . implode("\n", array_slice($lineas, -30)) . "\n";

/**
 * (4-dic-2026, OK del Lic.) Gasto por día y por parte (bot / revisión), en
 * dólares aproximados con el precio de lista por millón de tokens. Las
 * líneas viejas sin "area=" son del bot (era lo único que escribía aquí).
 * Lo demás (acuerdos, documentos, términos, auditoría...) NO se anota aquí:
 * es la diferencia contra el total del día en la consola de Anthropic.
 */
function ia_cache_stats_por_dia(array $lineas): string
{
    // USD por millón: entrada, salida, caché leída, caché escrita.
    $precios = [
        'claude-sonnet-5'   => [2.0, 10.0, 0.20, 4.0],
        'claude-sonnet-5-5' => [2.0, 10.0, 0.10, 4.0],
    ];
    $dias = [];
    foreach ($lineas as $l) {
        if (!preg_match('/^(\d{4}-\d{2}-\d{2})T.*?model=([\w.-]*)(?: \| area=(\w+))? \| cache_read=(\d+) \| cache_creation=(\d+) \| input=(\d+) \| output=(\d+)(?: \| cc_1h=(\d+) \| cc_5m=(\d+))?/', $l, $m)) continue;
        [$dia, $modelo, $area, $cr, $cc, $in, $out] = array_slice($m, 1, 7);
        $area = $area !== '' ? $area : 'bot';
        $p = $precios[$modelo] ?? $precios['claude-sonnet-5'];
        // (13-dic-2026) Escribir al caché cuesta distinto según cuánto dura: 1 h = 2x
        // ($4/M, las instrucciones del bot) y 5 min = 1.25x ($2.5/M, la plática y la
        // revisión). Antes todo el bot se contaba a $4/M y salía inflado. Las líneas
        // nuevas traen cc_1h/cc_5m; en las viejas se estima: si no se leyó nada del
        // caché se escribieron las instrucciones (1 h), si no, fue la plática (5 min).
        if (isset($m[8]) && $m[8] !== '') {
            $costoEscritura = (int)$m[8] * $p[3] + (int)$m[9] * 2.5;
        } else {
            $precioEscritura = ($area === 'revision' || (int)$cr > 0) ? 2.5 : $p[3];
            $costoEscritura = (int)$cc * $precioEscritura;
        }
        $usd = ($in * $p[0] + $out * $p[1] + $cr * $p[2] + $costoEscritura) / 1e6;
        $k = "$dia|$area";
        $dias[$k] = $dias[$k] ?? ['dia' => $dia, 'area' => $area, 'n' => 0, 'tok' => 0, 'usd' => 0.0];
        $dias[$k]['n']++;
        $dias[$k]['tok'] += $cr + $cc + $in + $out;
        $dias[$k]['usd'] += $usd;
    }
    ksort($dias);
    $dias = array_slice($dias, -30);
    $out = "=== Gasto aproximado por día (USD, precio de lista) ===\n"
        . str_pad('Fecha', 12) . str_pad('Parte', 10) . str_pad('Llamadas', 10, ' ', STR_PAD_LEFT)
        . str_pad('Tokens (M)', 12, ' ', STR_PAD_LEFT) . str_pad('USD', 9, ' ', STR_PAD_LEFT) . "\n";
    foreach ($dias as $d) {
        $out .= str_pad($d['dia'], 12) . str_pad($d['area'], 10) . str_pad((string)$d['n'], 10, ' ', STR_PAD_LEFT)
            . str_pad(number_format($d['tok'] / 1e6, 1), 12, ' ', STR_PAD_LEFT)
            . str_pad(number_format($d['usd'], 2), 9, ' ', STR_PAD_LEFT) . "\n";
    }
    return $out . "(La revisión se anota desde la madrugada del 5-dic. Lo que falte contra la consola de Anthropic = acuerdos, documentos, términos, auditoría y demás.)\n";
}
