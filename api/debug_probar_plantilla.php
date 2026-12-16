<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/whatsapp_helpers.php';

// Herramienta temporal: manda una plantilla aprobada a un número dado,
// AHORA MISMO -- útil para diagnosticar problemas con una plantilla
// específica (ver el error real en whatsapp_send_debug.log) o para
// mandarle a un cliente real, fuera de la ventana de 24h, un aviso
// mientras el bot todavía no tiene esto integrado a un botón del panel
// (por ejemplo, avisar que se le está llamando y no contesta). Solo
// Administrador. Se puede borrar cuando ya no haga falta.
//
// Uso: debug_probar_plantilla.php?telefono=5215512345678&plantilla=recordatorio_1_hora&p1=Juan&p2=12:00%20pm
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$telefono = trim((string)($_GET['telefono'] ?? ''));
if ($telefono === '') {
    echo "Falta el parámetro telefono. Uso: debug_probar_plantilla.php?telefono=5215512345678&plantilla=NOMBRE&p1=...&p2=...\n";
    exit;
}

$plantilla = trim((string)($_GET['plantilla'] ?? 'recordatorio_1_hora'));
$parametros = [];
for ($i = 1; $i <= 5; $i++) {
    if (isset($_GET["p{$i}"]) && trim((string)$_GET["p{$i}"]) !== '') {
        $parametros[] = trim((string)$_GET["p{$i}"]);
    }
}
if (!$parametros) {
    $parametros = ['Prueba', '12:00 pm'];
}

echo "Mandando {$plantilla} a {$telefono} con parámetros: " . implode(' | ', $parametros) . "\n";
$ok = whatsapp_enviar_plantilla($telefono, $plantilla, $parametros);
echo $ok ? "OK -- la API aceptó el envío.\n" : "FALLÓ -- revisa la última línea de whatsapp_send_debug.log para el detalle exacto.\n";

// (16-dic-2026, pedido del Lic.) Si se mandó, queda también en el chat de esa
// persona (como mensaje 'humano'), para que tenga la constancia en Conversaciones.
if ($ok) {
    $textosConocidos = [
        'sin_respuesta_llamada' => 'Hola {1}, tu asesoría legal agendada para hoy a las {2} no se pudo realizar porque no logramos comunicarnos contigo por teléfono. Vamos a intentar llamarte de nuevo en los próximos minutos a este mismo número.',
        'recordatorio_1_hora' => 'Hola {1}, tu asesoría con el Lic. Rubén Buerhend es en 1 hora, a las {2} — te va a llamar del número 55 7991 3025 — guárdalo para que reconozcas la llamada.',
    ];
    if (isset($textosConocidos[$plantilla])) {
        $textoChat = $textosConocidos[$plantilla];
        foreach ($parametros as $i => $valor) {
            $textoChat = str_replace('{' . ($i + 1) . '}', $valor, $textoChat);
        }
    } else {
        $textoChat = "[Plantilla {$plantilla}] " . implode(' | ', $parametros);
    }
    try {
        db()->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'humano')"
        )->execute([':t' => $telefono, ':texto' => $textoChat]);
        echo "Guardado en el chat de {$telefono}.\n";
    } catch (Throwable $e) {
        echo "Se mandó, pero no se pudo guardar en el chat: " . $e->getMessage() . "\n";
    }
}
