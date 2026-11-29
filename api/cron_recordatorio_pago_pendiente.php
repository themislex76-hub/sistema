<?php
declare(strict_types=1);

// Script pensado para correr solo, vía un Cron Job (Tareas programadas en
// DonWeb/cPanel) cada 5-10 minutos — NO se abre desde el navegador ni
// tiene sesión. Muchos clientes piden el link de pago de la asesoría y
// nunca lo completan dentro de los 30 minutos que tienen (CITAS_HOLD_MINUTOS
// en citas_helpers.php) antes de que el horario se libere — este script les
// manda un recordatorio cuando les quedan ~10 minutos, para bajar esa tasa
// de abandono.
//
// Config del Cron Job: comando "php /ruta/completa/a/este/archivo.php",
// frecuencia cada 5-10 minutos, todos los días.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/citas_helpers.php';

$pdo = db();

// CITAS_HOLD_MINUTOS son 30 — se manda el aviso cuando ya pasaron 20
// minutos desde que se creó la cita pendiente (o sea, quedan ~10 minutos).
// El límite superior (35 min) es solo por seguridad, para no mandar un
// recordatorio de un horario que técnicamente ya expiró si el cron se
// atrasó un poco.
$minutosAviso = CITAS_HOLD_MINUTOS - 10;
$stmt = $pdo->prepare(
    "SELECT * FROM citas_asesoria
     WHERE estado = 'pendiente_pago' AND recordatorio_pago_enviado = 0 AND link_pago IS NOT NULL
       AND creado_en <= NOW() - INTERVAL :minutos MINUTE
       AND creado_en >= NOW() - INTERVAL " . (CITAS_HOLD_MINUTOS + 5) . " MINUTE"
);
$stmt->execute([':minutos' => $minutosAviso]);
$citas = $stmt->fetchAll();

$enviados = 0;
$fallidos = 0;
$omitidos = 0;
$minutosRestantes = 10;

// Si ya hay un humano enterado de esta conversación (escaló como reclamo,
// se atoró, o cualquier otro motivo que haya pausado el bot), mandar este
// recordatorio genérico de "no se te vaya tu horario" es contraproducente
// -- se detectó en producción: a un cliente que ya había reclamado que no
// le confirmaban su pago le siguió llegando este mismo recordatorio,
// como si nada hubiera pasado, y eso solo lo enoja más. Se salta el envío
// (pero igual se marca como atendido, para no reintentarlo después).
$stmtPausado = $pdo->prepare('SELECT pausado_bot FROM prospectos WHERE telefono = :t LIMIT 1');

foreach ($citas as $cita) {
    $stmtPausado->execute([':t' => $cita['telefono']]);
    $prospecto = $stmtPausado->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) {
        $omitidos++;
        $upd = $pdo->prepare('UPDATE citas_asesoria SET recordatorio_pago_enviado = 1 WHERE id = :id');
        $upd->execute([':id' => $cita['id']]);
        continue;
    }

    // Muy poco probable que pase aquí (el cliente acaba de escribir hace
    // ~20 minutos para pedir el link), pero por consistencia con el resto
    // del sistema se revisa igual -- si de plano no se puede, no tiene
    // caso reintentar más tarde (el horario ya se habrá liberado), así que
    // solo se marca como atendido sin más.
    if (!whatsapp_dentro_ventana_24h($pdo, $cita['telefono'])) {
        $omitidos++;
        $upd = $pdo->prepare('UPDATE citas_asesoria SET recordatorio_pago_enviado = 1 WHERE id = :id');
        $upd->execute([':id' => $cita['id']]);
        continue;
    }

    $mensaje = "¡No se te vaya a ir tu horario! Te quedan {$minutosRestantes} minutos para completar el pago de tu asesoría antes de que se libere. Aquí está tu link de nuevo:\n{$cita['link_pago']}\n\nSolo acepta tarjeta de crédito/débito o saldo de Mercado Pago.";

    if (whatsapp_enviar($cita['telefono'], $mensaje)) {
        $enviados++;
        $upd = $pdo->prepare('UPDATE citas_asesoria SET recordatorio_pago_enviado = 1 WHERE id = :id');
        $upd->execute([':id' => $cita['id']]);

        $ins = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
        );
        $ins->execute([':t' => $cita['telefono'], ':texto' => $mensaje]);
    } else {
        $fallidos++;
    }
}

echo count($citas) . " cita(s) encontrada(s), $enviados enviado(s), $fallidos fallido(s), $omitidos omitido(s) por tener humano enterado.\n";

// ---------------------------------------------------------------------
// (29-nov-2026, revisión del bot, casos 1766 y 1769) Horario que se LIBERÓ
// porque no pagó a tiempo: nadie le volvía a escribir y la venta se perdía
// (uno tenía conciliación el 11-dic). Se le avisa UNA vez que se liberó y se
// le ofrece apartar otro. No se manda si: ya pagó o apartó otro horario
// después, el bot está pausado (humano enterado), ya se le avisó, la
// persona ya volvió a escribir después de que venció, o está fuera de la
// ventana de 24 h de WhatsApp. Usa el mismo cron (cada 10 min): no hay que
// dar de alta nada nuevo.
// ---------------------------------------------------------------------
citas_expirar_pendientes_vencidas($pdo);
$stmtLib = $pdo->prepare(
    "SELECT * FROM citas_asesoria
     WHERE estado = 'expirada' AND link_pago IS NOT NULL
       AND creado_en <= NOW() - INTERVAL " . (CITAS_HOLD_MINUTOS + 2) . " MINUTE
       AND creado_en >= NOW() - INTERVAL " . (CITAS_HOLD_MINUTOS + 60) . " MINUTE"
);
$stmtLib->execute();
$liberadas = $stmtLib->fetchAll();
$libEnviados = 0;
$libOmitidos = 0;
$prefijoLiberado = 'Se liberó el horario que te había apartado';
$stmtOtra = $pdo->prepare(
    "SELECT COUNT(*) FROM citas_asesoria
     WHERE telefono = :t AND id <> :id AND (creado_en > :c OR estado = 'confirmada')
       AND estado IN ('pendiente_pago', 'confirmada')"
);
$stmtYaAvisado = $pdo->prepare(
    "SELECT COUNT(*) FROM whatsapp_conversaciones
     WHERE telefono = :t AND direccion = 'saliente' AND texto LIKE :p AND creado_en >= :c"
);
$stmtEscribio = $pdo->prepare(
    "SELECT COUNT(*) FROM whatsapp_conversaciones
     WHERE telefono = :t AND direccion = 'entrante' AND creado_en >= :v"
);
$vistos = [];
foreach ($liberadas as $cita) {
    $tel = (string)$cita['telefono'];
    if (isset($vistos[$tel])) continue;
    $vistos[$tel] = true;
    $vencio = date('Y-m-d H:i:s', strtotime((string)$cita['creado_en']) + CITAS_HOLD_MINUTOS * 60);

    $stmtOtra->execute([':t' => $tel, ':id' => $cita['id'], ':c' => $cita['creado_en']]);
    if ((int)$stmtOtra->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtYaAvisado->execute([':t' => $tel, ':p' => $prefijoLiberado . '%', ':c' => $cita['creado_en']]);
    if ((int)$stmtYaAvisado->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtEscribio->execute([':t' => $tel, ':v' => $vencio]);
    if ((int)$stmtEscribio->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtPausado->execute([':t' => $tel]);
    $prospecto = $stmtPausado->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) { $libOmitidos++; continue; }
    if (!whatsapp_dentro_ventana_24h($pdo, $tel)) { $libOmitidos++; continue; }

    $mensaje = $prefijoLiberado . " para tu asesoría con el Lic. Rubén Buerhend, porque no se completó el pago a tiempo.\n\n"
        . "Si tuviste algún problema con el link o con la tarjeta, o prefieres otro día, contéstame y te aparto otro horario ahora mismo.";
    if (whatsapp_enviar($tel, $mensaje)) {
        $libEnviados++;
        $ins = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
        );
        $ins->execute([':t' => $tel, ':texto' => $mensaje]);
    } else {
        $fallidos++;
    }
}
echo count($liberadas) . " horario(s) liberado(s) sin pago, $libEnviados aviso(s) enviado(s), $libOmitidos omitido(s).\n";
