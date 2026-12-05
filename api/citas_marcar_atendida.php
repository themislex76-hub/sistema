<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/citas_helpers.php';
require_once __DIR__ . '/whatsapp_helpers.php';

// El abogado (o el Administrador) marca una asesoría como atendida una vez
// que ya dio la llamada — es lo que la saca de "Próximas asesorías
// agendadas". A propósito no se quita sola por fecha (ver citas_list.php):
// así ninguna cita pagada se pierde de vista si nadie confirma que se
// atendió.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$in = json_input();
$id = (int)($in['id'] ?? 0);
if ($id <= 0) fail('Falta el id de la cita.', 400);
// (5-dic-2026) 'atendida' (la llamada se dio) o 'no_contesto' (2 llamadas sin respuesta).
$resultado = ($in['resultado'] ?? 'atendida') === 'no_contesto' ? 'no_contesto' : 'atendida';

$pdo = db();
$stmt = $pdo->prepare('SELECT id, usuario_id, estado, telefono, fecha, hora_inicio, atendida FROM citas_asesoria WHERE id = :id');
$stmt->execute([':id' => $id]);
$cita = $stmt->fetch();
if (!$cita) fail('Cita no encontrada.', 404);

$esAdmin = $user['rol'] === 'administrador';
if (!$esAdmin && (int)$cita['usuario_id'] !== (int)$user['id']) {
    fail('No tienes acceso a esta cita.', 403);
}

// Bug real detectado en producción (nov-2026): se marcó como atendida
// una cita todavía en 'pendiente_pago' (sin pagar) -- eso la sacó de
// "Próximas asesorías agendadas" SIN liberar el horario (el sistema
// seguía viéndolo ocupado) y además le quitó la pausa al bot para ese
// cliente, como si la llamada ya se hubiera dado. Solo una cita
// realmente pagada (estado='confirmada') puede marcarse como atendida.
if ($cita['estado'] !== 'confirmada') {
    fail('Esta cita todavía no está pagada (estado: ' . $cita['estado'] . ') -- no se puede marcar como atendida. Si el horario ya no debe seguir ocupado, cancélala en vez de marcarla como atendida.', 409);
}

$upd = $pdo->prepare('UPDATE citas_asesoria SET atendida = 1, atendida_en = NOW()'
    . ($resultado === 'no_contesto' ? ', no_contesto_en = NOW()' : '') . ' WHERE id = :id');
$upd->execute([':id' => $id]);

// (5-dic-2026, decisión del Lic., contracargo 190880267359) Constancia por WhatsApp al cliente: queda por
// escrito que la llamada se dio, del número del Lic. al suyo. Solo una vez por cita.
$constancia = 'no_aplica';
if ($cita['telefono'] && (int)$cita['atendida'] === 0) {
    // (5-dic-2026, detalle del Lic.: "¿y si pagó hace más de 24 horas?") Fuera de las 24 h WhatsApp no deja mandar
    // texto libre (Meta lo acepta pero NO llega): entonces va la plantilla aprobada con el mismo texto.
    $f = (string)$cita['fecha']; $h = (string)$cita['hora_inicio']; $t = (string)$cita['telefono'];
    $esNo = $resultado === 'no_contesto';
    $ok = false; $via = '';
    try {
        if (whatsapp_dentro_ventana_24h($pdo, $t)) {
            $texto = $esNo ? citas_texto_no_contesto($f, $h, $t) : citas_texto_constancia($f, $h, $t);
            $ok = whatsapp_enviar($t, $texto); $via = 'texto';
        } else {
            $texto = $esNo ? citas_texto_no_contesto($f, $h, $t, null, true) : citas_texto_constancia($f, $h, $t, null, true);
            $ok = $esNo
                ? whatsapp_enviar_plantilla($t, CITAS_PLANTILLA_NO_CONTESTO, citas_parametros_plantilla($f, $h, $t), CITAS_PLANTILLA_NO_CONTESTO_IDIOMA)
                : whatsapp_enviar_plantilla($t, CITAS_PLANTILLA_CONSTANCIA, citas_parametros_plantilla($f, $h, $t));
            $via = 'plantilla';
        }
    } catch (\Throwable $e) { $ok = false; }
    if ($ok) {
        $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'humano')")
            ->execute([':t' => $t, ':texto' => $texto]);
        $pdo->prepare('UPDATE citas_asesoria SET constancia_enviada_en = NOW() WHERE id = :id')->execute([':id' => $id]);
        $constancia = 'enviada';
    } else {
        // Plantilla aún no aprobada en Meta, o falla de WhatsApp.
        $constancia = 'no_enviada';
    }
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [constancia_asesoria] cita=$id tel={$cita['telefono']} tipo=$resultado via=$via resultado=$constancia\n", FILE_APPEND);
}

// Bug real detectado en producción: al marcar la cita como atendida, el
// prospecto se quedaba con pausado_bot=1 para siempre -- la llamada ya se
// dio, ya no hay nada pendiente que un humano tenga que seguir, así que
// se reactiva el bot para que conteste solo si esa persona vuelve a
// escribir por otra cosa más adelante (igual que al marcar un prospecto
// como "Descartado" -- ver prospectos_update.php).
if ($cita['telefono']) {
    $pdo->prepare('UPDATE prospectos SET pausado_bot = 0 WHERE telefono = :t')->execute([':t' => $cita['telefono']]);
}

respond(['ok' => true, 'constancia' => $constancia]);
