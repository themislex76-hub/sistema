<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/mercadopago_helpers.php';

// Herramienta temporal (14-dic-2026, caso Adiv, cita 1548): averigua por qué el aviso de Mercado Pago
// de un pago no llegó. SOLO LECTURA: consulta el pago y su preferencia en MP y busca en los logs del
// servidor. Solo Administrador. Uso: ?pago=195279348398  Se puede borrar cuando ya no haga falta.
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$pagoId = preg_replace('/\D/', '', (string)($_GET['pago'] ?? ''));
if ($pagoId === '') { echo "Falta ?pago=<número de operación>\n"; exit; }

$token = mercadopago_token();
$get = function (string $url) use ($token): array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token]]);
    $raw = curl_exec($ch);
    $st = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$st, json_decode((string)$raw, true) ?: []];
};

[$st, $p] = $get('https://api.mercadopago.com/v1/payments/' . $pagoId);
echo "1) PAGO $pagoId (HTTP $st)\n";
foreach (['status', 'status_detail', 'external_reference', 'date_created', 'date_approved', 'date_last_updated',
          'transaction_amount', 'notification_url', 'payment_type_id', 'payment_method_id'] as $k) {
    echo "   $k: " . (is_scalar($p[$k] ?? null) ? $p[$k] : json_encode($p[$k] ?? null)) . "\n";
}
$prefId = (string)($p['metadata']['preference_id'] ?? $p['preference_id'] ?? '');

if ($prefId === '' && ctype_digit((string)($p['external_reference'] ?? ''))) {
    $st2 = db()->prepare('SELECT mp_preference_id FROM citas_asesoria WHERE id = :id');
    $st2->execute([':id' => (int)$p['external_reference']]);
    $prefId = (string)($st2->fetchColumn() ?: '');
}
echo "\n2) PREFERENCIA (link de pago) " . ($prefId ?: '(no encontrada)') . "\n";
if ($prefId !== '') {
    [$st3, $pr] = $get('https://api.mercadopago.com/checkout/preferences/' . urlencode($prefId));
    echo "   HTTP $st3 | notification_url: " . ($pr['notification_url'] ?? '(vacío)') . " | external_reference: " . ($pr['external_reference'] ?? '') . "\n";
}

echo "\n3) LOG DE MERCADO PAGO (líneas con ese pago o del día del pago)\n";
$dia = substr((string)($p['date_approved'] ?? $p['date_created'] ?? ''), 0, 10);
$log = __DIR__ . '/mercadopago_debug.log';
$n = 0;
if (is_file($log)) {
    foreach (file($log) as $l) {
        if (strpos($l, $pagoId) !== false || ($dia !== '' && strpos($l, $dia) === 0)) { echo '   ' . substr($l, 0, 400); $n++; }
    }
}
echo $n ? "" : "   (nada: el sistema nunca falló al consultar ese pago => el aviso de MP no llegó)\n";

echo "\n4) ERRORES DE PHP del servidor ese día que mencionen mercadopago\n";
$n = 0;
foreach ([__DIR__ . '/error_log', dirname(__DIR__) . '/error_log'] as $f) {
    if (!is_file($f)) continue;
    foreach (file($f) as $l) {
        if (stripos($l, 'mercadopago') !== false && ($dia === '' || strpos($l, date('d-M-Y', strtotime($dia))) !== false)) {
            echo '   ' . substr($l, 0, 400); $n++;
        }
    }
}
echo $n ? "" : "   (ninguno)\n";
