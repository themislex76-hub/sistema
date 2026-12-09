<?php
declare(strict_types=1);

// (9-dic-2026, después de la caída del 8-dic: el bot estuvo 21 h sin contestar y nadie se enteró
// hasta que la gente se quejó en el live. Decisión del Lic.: "esto tiene que quedar super bien".)
//
// Alarmas al celular de los administradores cuando el bot NO puede contestar:
//   - 'fatal'   : el bot tronó (error de PHP) al procesar un mensaje.
//   - 'ia'      : la IA no pudo contestar (Anthropic caído, sin saldo, etc.).
//   - 'envio'   : WhatsApp rechazó la respuesta.
//   - 'atraso'  : hay 5+ personas esperando respuesta más de 10 min (cron_reanudar_horario.php).
// Cada tipo avisa máximo una vez cada 30 min (para no llenar el celular en plena caída).
// Todo queda en api/bot_alarma.log.
//
// Este archivo depende SOLO de db.php y push_helpers.php (que se cargan aquí mismo y con
// cuidado), para que la alarma funcione aunque otro archivo del bot esté roto o viejo.

const BOT_ALARMA_MINUTOS_ENTRE_AVISOS = 30;

function bot_alarma_log(string $linea): void
{
    @file_put_contents(__DIR__ . '/bot_alarma.log', date('c') . ' | ' . $linea . "\n", FILE_APPEND);
}

// Devuelve true si se mandó el push (o se intentó); false si se omitió por el tope de 30 min.
function bot_alarma(string $tipo, string $titulo, string $cuerpo, string $url = '/sistema/'): bool
{
    bot_alarma_log("[$tipo] $titulo | " . str_replace(["\r", "\n"], ' ', $cuerpo));

    $archivoEstado = __DIR__ . '/bot_alarma_estado.json';
    $estado = [];
    if (is_file($archivoEstado)) {
        $estado = json_decode((string)@file_get_contents($archivoEstado), true) ?: [];
    }
    $ultimo = (int)($estado[$tipo] ?? 0);
    if ($ultimo > 0 && (time() - $ultimo) < BOT_ALARMA_MINUTOS_ENTRE_AVISOS * 60) {
        return false;
    }
    $estado[$tipo] = time();
    @file_put_contents($archivoEstado, json_encode($estado));

    try {
        if (!function_exists('db')) {
            require_once __DIR__ . '/db.php';
        }
        if (!function_exists('push_notificar_prospecto')) {
            require_once __DIR__ . '/push_helpers.php';
        }
        push_notificar_prospecto(db(), null, $titulo, $cuerpo, $url);
    } catch (\Throwable $e) {
        bot_alarma_log("[$tipo] NO se pudo mandar el push: " . $e->getMessage());
    }
    return true;
}

// Cuando el bot truena a medio mensaje: guarda y manda al cliente el texto de emergencia
// ("Gracias por tu mensaje, en un momento te contesto.") para que no se quede en silencio.
// cron_reanudar_horario.php lo vuelve a intentar solo (ese texto no cuenta como respuesta real).
// Se manda con curl directo (sin whatsapp_helpers.php), por si ese archivo es el que falló.
function bot_alarma_avisar_cliente(string $telefono): void
{
    $telefono = preg_replace('/\D/', '', $telefono);
    if ($telefono === '') return;
    $texto = 'Gracias por tu mensaje, en un momento te contesto.'; // = IA_FALLBACK_TEXTO
    try {
        if (!function_exists('db')) {
            require_once __DIR__ . '/db.php';
        }
        $pdo = db();
        // No repetirlo si ya se le mandó en los últimos 30 min.
        $st = $pdo->prepare("SELECT COUNT(*) FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente'
                             AND texto = :x AND creado_en >= NOW() - INTERVAL 30 MINUTE");
        $st->execute([':t' => $telefono, ':x' => $texto]);
        if ((int)$st->fetchColumn() > 0) return;

        $cred = __DIR__ . '/whatsapp_credentials.php';
        if (!is_file($cred)) return;
        require_once $cred;
        $ch = curl_init('https://graph.facebook.com/v23.0/' . WHATSAPP_PHONE_ID . '/messages');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 15,
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . WHATSAPP_TOKEN, 'Content-Type: application/json'],
            CURLOPT_POSTFIELDS => json_encode([
                'messaging_product' => 'whatsapp',
                'to' => $telefono,
                'type' => 'text',
                'text' => ['body' => $texto],
            ]),
        ]);
        curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($status >= 200 && $status < 300) {
            $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :x, 'ia')")
                ->execute([':t' => $telefono, ':x' => $texto]);
        } else {
            bot_alarma_log("[aviso_cliente] tel=$telefono status=$status");
        }
    } catch (\Throwable $e) {
        bot_alarma_log("[aviso_cliente] tel=$telefono error=" . $e->getMessage());
    }
}

// Para usar en register_shutdown_function de los puntos de entrada (webhook/relay):
// si el script terminó por un error fatal, avisa al Lic. y al cliente.
function bot_alarma_revisar_fatal(): void
{
    $e = error_get_last();
    if (!$e || !in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR], true)) {
        return;
    }
    $tel = (string)($GLOBALS['bot_telefono_en_proceso'] ?? '');
    $detalle = $e['message'] . ' (' . basename((string)$e['file']) . ':' . $e['line'] . ')';
    bot_alarma('fatal', '🚨 El bot NO está contestando',
        'Falló al contestar' . ($tel !== '' ? " a $tel" : '') . ': ' . mb_strimwidth($detalle, 0, 220, '…')
        . ' -- Avísale a Claude con debug_ver_log_whatsapp.php / bot_alarma.log.');
    if ($tel !== '') {
        bot_alarma_avisar_cliente($tel);
    }
}

// Igual que la anterior pero para una excepción atrapada con try/catch.
function bot_alarma_excepcion(\Throwable $ex, string $telefono): void
{
    $detalle = get_class($ex) . ': ' . $ex->getMessage() . ' (' . basename($ex->getFile()) . ':' . $ex->getLine() . ')';
    bot_alarma('fatal', '🚨 El bot NO está contestando',
        "Falló al contestar a $telefono: " . mb_strimwidth($detalle, 0, 220, '…'));
    bot_alarma_avisar_cliente($telefono);
}
