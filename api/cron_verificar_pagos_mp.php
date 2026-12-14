<?php
declare(strict_types=1);

// Red de seguridad de pagos (14-dic-2026, OK del Lic.; caso Adiv 5214421814100: pagó $499
// aprobado en Mercado Pago y el aviso de MP nunca llegó al sistema -> la cita quedó
// "expirada" y otra persona ocupó su horario).
//
// Cada 10 minutos le pregunta DIRECTO a Mercado Pago qué pagos se aprobaron en los últimos
// días y, si alguno es de una cita / curso / documento que aquí NO está confirmado, hace lo
// mismo que habría hecho el aviso de MP: llama a mercadopago_webhook.php con ese pago (que
// vuelve a consultar el pago real en MP y confirma, manda el WhatsApp de confirmación,
// guarda el prospecto, pausa el bot y avisa al celular; si el horario ya lo tiene otra
// persona le manda horarios libres para que elija). El webhook no repite nada si ya estaba
// confirmado, así que correr esto de más nunca duplica mensajes.
//
// Solo LEE en Mercado Pago (no cobra ni devuelve nada).
// Cron en Ferozo: cada 10 minutos ("*/10 * * * *").
// Abierto a mano: ?dias=N (máx. 30) para revisar más atrás; ?solo_ver=1 para solo listar
// sin confirmar nada.

error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('log_errors', '1');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/mercadopago_helpers.php';
require_once __DIR__ . '/push_helpers.php';

if (PHP_SAPI !== 'cli') {
    header('Content-Type: text/plain; charset=utf-8');
}

const PAGOS_MP_WEBHOOK_URL = 'https://sistema.expertoslaborales.com/sistema/api/mercadopago_webhook.php';

/**
 * Dice a qué registro del sistema corresponde un pago (por su external_reference) y si
 * ya está confirmado. Devuelve null si no es de este sistema (ej. cursos de Netlify).
 */
function pagos_mp_registro(PDO $pdo, string $ref): ?array
{
    if (str_starts_with($ref, 'curso_compra_')) {
        $tabla = 'compras_curso';
        $id = (int)substr($ref, strlen('curso_compra_'));
        $tipo = 'curso';
    } elseif (str_starts_with($ref, 'doc_calculo_')) {
        $tabla = 'compras_documento_calculo';
        $id = (int)substr($ref, strlen('doc_calculo_'));
        $tipo = 'documento $49';
    } elseif (ctype_digit($ref)) {
        $tabla = 'citas_asesoria';
        $id = (int)$ref;
        $tipo = 'asesoría';
    } else {
        return null;
    }
    if ($id <= 0) return null;
    $st = $pdo->prepare("SELECT id, telefono, estado, mp_payment_id FROM $tabla WHERE id = :id LIMIT 1");
    $st->execute([':id' => $id]);
    $fila = $st->fetch();
    if (!$fila) return null;
    return ['tipo' => $tipo, 'id' => $id, 'telefono' => (string)$fila['telefono'], 'estado' => (string)$fila['estado'],
        'mp_payment_id' => (string)($fila['mp_payment_id'] ?? '')];
}

/** Hace llegar al webhook el mismo aviso que manda Mercado Pago. */
function pagos_mp_avisar_webhook(string $paymentId): int
{
    $ch = curl_init(PAGOS_MP_WEBHOOK_URL . '?type=payment&data.id=' . urlencode($paymentId));
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode(['type' => 'payment', 'data' => ['id' => $paymentId]]),
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 60,
    ]);
    curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return $status;
}

$dias = max(1, min(30, (int)($_GET['dias'] ?? 3)));
$soloVer = !empty($_GET['solo_ver']);

$pdo = db();
$hasta = new DateTimeImmutable('now');
$desde = $hasta->modify("-{$dias} days");

$pagos = mercadopago_buscar_pagos_aprobados($desde, $hasta);
if ($pagos === null) {
    echo "No se pudo consultar Mercado Pago (ver api/mercadopago_debug.log).\n";
    exit;
}

$sinConfirmar = 0;
$recuperados = [];
foreach ($pagos as $p) {
    $reg = pagos_mp_registro($pdo, (string)($p['external_reference'] ?? ''));
    if ($reg === null || $reg['estado'] === 'confirmada') continue;
    // Si ya tiene número de pago, el aviso de MP SÍ llegó en su momento y después alguien la
    // canceló a mano (o se devolvió): no se revive.
    if ($reg['mp_payment_id'] !== '') continue;
    $sinConfirmar++;
    $linea = "{$reg['tipo']} #{$reg['id']} tel {$reg['telefono']} estaba '{$reg['estado']}', pago {$p['id']} \${$p['transaction_amount']} aprobado {$p['date_approved']}";
    if ($soloVer) {
        echo "SIN CONFIRMAR: $linea\n";
        continue;
    }
    $http = pagos_mp_avisar_webhook((string)$p['id']);
    $reg2 = pagos_mp_registro($pdo, (string)$p['external_reference']);
    $quedo = $reg2['estado'] ?? '?';
    echo "RECUPERADO: $linea -> ahora '$quedo' (http $http)\n";
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [pago_recuperado] $linea -> '$quedo' http=$http\n", FILE_APPEND);
    $recuperados[] = $reg['tipo'] . ' ' . $reg['telefono'] . ($quedo === 'confirmada' ? '' : " (quedó '$quedo', revisar)");
}

if ($recuperados) {
    push_notificar_prospecto(
        $pdo, null,
        '⚠️ Pago recuperado: Mercado Pago no avisó',
        count($recuperados) . ' pago(s) aprobado(s) que no habían llegado al sistema: ' . implode('; ', $recuperados)
            . '. Ya se confirmaron; revisa que el horario no haya chocado.',
        '/sistema/'
    );
}

echo "Pagos aprobados en MP (últimos $dias días): " . count($pagos) . ". Sin confirmar aquí: $sinConfirmar."
    . ($soloVer ? " (solo ver)" : " Recuperados: " . count($recuperados)) . "\n";
