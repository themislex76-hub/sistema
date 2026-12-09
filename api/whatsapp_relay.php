<?php
declare(strict_types=1);

// (9-dic-2026) Alarma si el bot truena: push al Lic. + aviso al cliente (bot_alarma_helpers.php).
// Se registra ANTES de cargar los demás archivos para atrapar también errores al cargarlos.
// Si por error este archivo no se sube, el bot sigue contestando igual (solo sin alarma).
if (is_file(__DIR__ . '/bot_alarma_helpers.php')) {
    require_once __DIR__ . '/bot_alarma_helpers.php';
    register_shutdown_function('bot_alarma_revisar_fatal');
}

// Endpoint público (sin sesión) que recibe los mensajes de WhatsApp desde
// el puente externo (Cloudflare Worker) en vez de directo de Meta — se usa
// cuando el hosting bloquea las peticiones POST que Meta manda directo
// (WAF automático de hostings compartidos). Ver docs/DEPLOY_CPANEL.md.
//
// El puente ya validó la firma de Meta por su cuenta; aquí solo
// verificamos una llave compartida propia (WHATSAPP_RELAY_KEY) para
// confirmar que la petición viene realmente de nuestro puente y no de
// cualquiera que adivine la URL.

error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('log_errors', '1');

// Mismo motivo que en whatsapp_webhook.php: el puente de Cloudflare (o el
// hosting) puede desconectarse antes de que termine todo el flujo (IA +
// retraso natural + envío del PDF del cálculo) -- sin esto PHP mata el
// script a la mitad, normalmente justo antes de mandar el PDF. Mismo
// ajuste de 120 a 200s que en whatsapp_webhook.php, por el mismo motivo
// (tope del retraso natural subido de 28s a 75s).
ignore_user_abort(true);
set_time_limit(200);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/whatsapp_procesar.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    exit;
}

$credentialsFile = __DIR__ . '/whatsapp_credentials.php';
if (!file_exists($credentialsFile)) {
    http_response_code(500);
    exit;
}
require_once $credentialsFile;

$sent = $_SERVER['HTTP_X_RELAY_KEY'] ?? '';
if ($sent === '' || !hash_equals(WHATSAPP_RELAY_KEY, $sent)) {
    file_put_contents(__DIR__ . '/whatsapp_relay_debug.log', date('c')
        . ' | RECHAZADO -- llave X-Relay-Key no coincide (o vino vacía)' . "\n", FILE_APPEND);
    http_response_code(403);
    exit;
}

$in = json_decode((string)file_get_contents('php://input'), true) ?: [];
$mensajes = $in['mensajes'] ?? [];

file_put_contents(__DIR__ . '/whatsapp_relay_debug.log', date('c')
    . ' | RECIBIDO -- ' . count($mensajes) . ' mensaje(s)' . "\n", FILE_APPEND);

// El puente de Cloudflare (scripts/cloudflare_worker_whatsapp.js) espera
// (await) esta respuesta antes de contestarle a Meta — si el
// procesamiento real (llamada a la IA + el retraso natural de 20-28s)
// tarda de más, Meta puede darse por vencido y REINTENTAR mandar el mismo
// mensaje, lo que antes causaba que la IA contestara el mismo mensaje
// varias veces (se detectó en producción: la misma pregunta contestada
// 2-3 veces, con respuestas distintas entre sí). Por eso se responde AQUÍ
// MISMO, de inmediato, y el procesamiento real sigue corriendo después en
// segundo plano (fastcgi_finish_request corta la conexión con el cliente
// pero el script PHP sigue vivo — ignore_user_abort de arriba evita que
// lo maten a la mitad).
http_response_code(200);
echo 'OK';
if (function_exists('fastcgi_finish_request')) {
    fastcgi_finish_request();
} else {
    // Sin PHP-FPM no hay una forma tan limpia de cortar la conexión y
    // seguir corriendo — se manda como mejor esfuerzo. No es tan
    // confiable como fastcgi_finish_request, pero es mejor que nada.
    if (ob_get_level() > 0) { ob_end_flush(); }
    flush();
}

$pdo = db();

foreach ($mensajes as $m) {
    $nombrePerfil = isset($m['nombre']) && $m['nombre'] !== '' ? (string)$m['nombre'] : null;
    $tipo = (string)($m['tipo'] ?? '');
    $msgReconstruido = [
        'id' => (string)($m['id'] ?? ''),
        'from' => (string)($m['telefono'] ?? ''),
        'type' => $tipo,
        'text' => ['body' => (string)($m['texto'] ?? '')],
    ];
    // El puente de Cloudflare manda el objeto de media (id, caption,
    // mime_type, filename) tal cual lo dio Meta bajo 'imagen'/'documento'
    // -- se reconstruye aquí la misma forma que procesar_media_entrante()
    // espera encontrar en $msg['image'] / $msg['document'].
    if ($tipo === 'image' && !empty($m['imagen']) && is_array($m['imagen'])) {
        $msgReconstruido['image'] = $m['imagen'];
    }
    if ($tipo === 'document' && !empty($m['documento']) && is_array($m['documento'])) {
        $msgReconstruido['document'] = $m['documento'];
    }
    $GLOBALS['bot_telefono_en_proceso'] = (string)($msgReconstruido['from'] ?? '');
    try {
        procesar_mensaje_entrante($pdo, $msgReconstruido, $nombrePerfil);
    } catch (\Throwable $ex) {
        if (function_exists('bot_alarma_excepcion')) bot_alarma_excepcion($ex, (string)($msgReconstruido['from'] ?? ''));
    }
    $GLOBALS['bot_telefono_en_proceso'] = '';
}
// La respuesta ya se mandó arriba, antes de procesar — no hay nada más
// que responder aquí, el script solo termina de correr en silencio.
