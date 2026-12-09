<?php
declare(strict_types=1);
// (8-dic-2026, caída del bot) Herramienta temporal: intenta contestar YA la
// conversación de un teléfono, igual que el botón "Reintentar", pero muestra
// en pantalla el error exacto si el bot truena. Solo Administrador.
// Uso: debug_probar_bot_ahora.php?telefono=52XXXXXXXXXX
// Se puede borrar cuando ya no haga falta.
ini_set('display_errors', '1');
error_reporting(E_ALL);
header('Content-Type: text/plain; charset=utf-8');
register_shutdown_function(function () {
    $e = error_get_last();
    if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        echo "\nERROR FATAL: {$e['message']}\nArchivo: {$e['file']} línea {$e['line']}\n";
    }
});
echo "Cargando archivos...\n";
require_once __DIR__ . '/config.php';
require_admin();
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/whatsapp_procesar.php';
echo "Archivos cargados OK.\n";

$telefono = preg_replace('/\D/', '', (string)($_GET['telefono'] ?? ''));
if ($telefono === '') { echo "Falta ?telefono=52...\n"; exit; }
echo "Probando contestar a $telefono ...\n";
try {
    // Mismo camino que cron_reanudar_horario.php (contesta lo pendiente; si escribió hace <10 min lo dice).
    $r = reanudar_conversacion_fuera_horario(db(), $telefono);
    echo "Resultado: " . json_encode($r, JSON_UNESCAPED_UNICODE) . "\n";
} catch (Throwable $e) {
    echo "\nEXCEPCIÓN: " . get_class($e) . ": " . $e->getMessage() . "\nArchivo: " . $e->getFile() . " línea " . $e->getLine() . "\n";
    echo $e->getTraceAsString() . "\n";
}
