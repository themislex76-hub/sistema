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
// (3-dic-2026, decisión del Lic.) Primero se liberan los vencidos (con la gracia de quien sigue escribiendo) y
// el aviso de "te quedan 10 minutos" solo sale cuando a la persona le quedan ~10 min de su gracia (lleva 20 min sin escribir): si sigue platicando
// con el bot, su apartado se alarga solo (CITAS_GRACIA_ACTIVO_MINUTOS) y no se le interrumpe.
citas_expirar_pendientes_vencidas($pdo);
$stmt = $pdo->prepare(
    "SELECT c.* FROM citas_asesoria c
     WHERE c.estado = 'pendiente_pago' AND c.recordatorio_pago_enviado = 0 AND c.link_pago IS NOT NULL
       AND c.creado_en <= NOW() - INTERVAL :minutos MINUTE
       AND c.creado_en >= NOW() - INTERVAL 1 DAY
       AND NOT EXISTS (SELECT 1 FROM whatsapp_conversaciones w
                       WHERE w.telefono = c.telefono AND w.direccion = 'entrante'
                         AND w.creado_en >= NOW() - INTERVAL " . (CITAS_GRACIA_ACTIVO_MINUTOS - 10) . " MINUTE)"
);
$stmt->execute([':minutos' => $minutosAviso]);
$citas = $stmt->fetchAll();
// (4-dic-2026, OK del Lic.) De 12 a 7 no se manda "te quedan 10 minutos" (caso real: le llegó a la 1 am a quien
// apartó a las 12:01). Lo que venza de madrugada lo cubre el rescate de las 9.
if (!bot_contesta_ahora()) {
    $citas = [];
}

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
    // (7-dic-2026, decisión del Lic.) También si pidió que ya no le escribamos.
    if (($prospecto && (int)$prospecto['pausado_bot'] === 1) || whatsapp_pidio_no_escribir($pdo, $cita['telefono'])) {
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
// (3-dic-2026) La ventana se mide desde que de verdad venció (citas_momento_vencimiento), no desde creado_en:
// a quien siguió escribiendo se le alargó el apartado.
$stmtLib = $pdo->prepare(
    "SELECT * FROM citas_asesoria
     WHERE estado = 'expirada' AND link_pago IS NOT NULL
       AND creado_en <= NOW() - INTERVAL " . (CITAS_HOLD_MINUTOS + 2) . " MINUTE
       AND creado_en >= NOW() - INTERVAL 6 HOUR
     ORDER BY creado_en DESC"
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
// (3-dic-2026, decisión del Lic.) "Se liberó" UNA sola vez por persona: si ya se le mandó en las últimas 24 h
// (por ejemplo la noche anterior, antes del rescate de las 9 am), no se repite.
$stmtYaAvisado = $pdo->prepare(
    "SELECT COUNT(*) FROM whatsapp_conversaciones
     WHERE telefono = :t AND direccion = 'saliente' AND texto LIKE :p AND creado_en >= NOW() - INTERVAL 1 DAY"
);
$stmtEntrantes = $pdo->prepare(
    "SELECT creado_en FROM whatsapp_conversaciones
     WHERE telefono = :t AND direccion = 'entrante' AND creado_en >= :c ORDER BY creado_en"
);
$stmtEscribio = $pdo->prepare(
    "SELECT COUNT(*) FROM whatsapp_conversaciones
     WHERE telefono = :t AND direccion = 'entrante' AND creado_en >= :v"
);
$vistos = [];
if (!bot_contesta_ahora()) {
    // (3-dic-2026, decisión del Lic.) De 12 a 7 no le escribimos a nadie; lo vencido de madrugada lo cubre el rescate de las 9.
    $liberadas = [];
}
foreach ($liberadas as $cita) {
    $tel = (string)$cita['telefono'];
    if (isset($vistos[$tel])) continue;
    $vistos[$tel] = true;
    $stmtEntrantes->execute([':t' => $tel, ':c' => $cita['creado_en']]);
    $vencio = citas_momento_vencimiento((string)$cita['creado_en'], $stmtEntrantes->fetchAll(PDO::FETCH_COLUMN));
    $tVencio = strtotime($vencio);
    // Solo entre 2 y 60 minutos después de que de verdad venció.
    if (time() < $tVencio + 120 || time() > $tVencio + 3600) { unset($vistos[$tel]); continue; }

    $stmtOtra->execute([':t' => $tel, ':id' => $cita['id'], ':c' => $cita['creado_en']]);
    if ((int)$stmtOtra->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtYaAvisado->execute([':t' => $tel, ':p' => $prefijoLiberado . '%']);
    if ((int)$stmtYaAvisado->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtEscribio->execute([':t' => $tel, ':v' => $vencio]);
    if ((int)$stmtEscribio->fetchColumn() > 0) { $libOmitidos++; continue; }
    $stmtPausado->execute([':t' => $tel]);
    $prospecto = $stmtPausado->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) { $libOmitidos++; continue; }
    if (whatsapp_pidio_no_escribir($pdo, $tel)) { $libOmitidos++; continue; } // (7-dic) pidió que ya no le escribamos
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

// ---------------------------------------------------------------------
// (1-dic-2026, revisión del bot 1866/1965/1968, OK del Lic.) "El viernes
// tengo el dinero": el bot lo anota con programar_recordatorio_pago
// (tabla recordatorios_pago_cliente, migración 081) y aquí se le escribe
// ese día. Mismo cron (cada 10 min): no hay que dar de alta nada nuevo.
// No se manda si: ya pagó o apartó horario después de anotarlo, el bot
// está pausado, dijo que no, o es fuera de horario (se espera a las 8).
// Fuera de la ventana de 24 h de WhatsApp se usa la plantilla aprobada
// despues_de_24_h (pide el monto del último cálculo); sin cálculo, se omite.
// ---------------------------------------------------------------------
$recEnviados = 0; $recOmitidos = 0; $recFallidos = 0;
try {
    $stmtRec = $pdo->query(
        "SELECT * FROM recordatorios_pago_cliente
         WHERE estado = 'pendiente' AND enviar_en <= NOW()
         ORDER BY enviar_en LIMIT 30"
    );
    $recordatorios = $stmtRec->fetchAll();
} catch (Throwable $e) {
    $recordatorios = [];
    echo "Recordatorios de 'el día que tenga el dinero': falta la migración 081 (" . $e->getMessage() . ").\n";
}
if ($recordatorios && !dentro_de_horario_atencion()) {
    echo count($recordatorios) . " recordatorio(s) de pago esperando el horario de atención.\n";
    $recordatorios = [];
}
$marcarRec = $pdo->prepare("UPDATE recordatorios_pago_cliente SET estado = :e, nota = :n, atendido_en = NOW() WHERE id = :id");
$stmtCitaDespues = $pdo->prepare(
    "SELECT COUNT(*) FROM citas_asesoria WHERE telefono = :t
       AND (estado = 'confirmada' AND (pagado_en >= :c OR fecha >= CURDATE())
            OR estado = 'pendiente_pago' AND creado_en >= :c2)"
);
$stmtUltimoEntrante = $pdo->prepare(
    "SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 1"
);
$stmtMonto = $pdo->prepare("SELECT monto_total FROM calculos_liquidacion WHERE telefono = :t ORDER BY id DESC LIMIT 1");
foreach ($recordatorios as $r) {
    $tel = (string)$r['telefono'];
    // Se atrasó más de un día (cron caído): ya no tiene sentido.
    if (strtotime((string)$r['enviar_en']) < time() - 26 * 3600) {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'se pasó la fecha', ':id' => $r['id']]);
        $recOmitidos++;
        continue;
    }
    $stmtCitaDespues->execute([':t' => $tel, ':c' => $r['creado_en'], ':c2' => $r['creado_en']]);
    if ((int)$stmtCitaDespues->fetchColumn() > 0) {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'ya apartó o pagó', ':id' => $r['id']]);
        $recOmitidos++;
        continue;
    }
    $stmtPausado->execute([':t' => $tel]);
    $prospecto = $stmtPausado->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'bot pausado (humano enterado)', ':id' => $r['id']]);
        $recOmitidos++;
        continue;
    }
    if (whatsapp_pidio_no_escribir($pdo, $tel)) {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'pidió que ya no le escribamos', ':id' => $r['id']]);
        $recOmitidos++;
        continue;
    }
    $stmtUltimoEntrante->execute([':t' => $tel]);
    $ultimoTexto = (string)($stmtUltimoEntrante->fetchColumn() ?: '');
    if ($ultimoTexto !== '' && whatsapp_texto_parece_declinar($ultimoTexto)) {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'dijo que no', ':id' => $r['id']]);
        $recOmitidos++;
        continue;
    }

    if (whatsapp_dentro_ventana_24h($pdo, $tel)) {
        $mensaje = "Hola, me comentaste que para hoy ya tendrías lo de tu asesoría con el Lic. Rubén Buerhend ($499). "
            . "¿Te aparto un horario? Contéstame y te paso los que tiene libres.";
        $ok = whatsapp_enviar($tel, $mensaje);
        if ($ok) {
            $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')")
                ->execute([':t' => $tel, ':texto' => $mensaje]);
        }
    } else {
        $stmtMonto->execute([':t' => $tel]);
        $monto = $stmtMonto->fetchColumn();
        if ($monto === false || (float)$monto <= 0) {
            $marcarRec->execute([':e' => 'omitido', ':n' => 'fuera de 24 h y sin cálculo para la plantilla', ':id' => $r['id']]);
            $recOmitidos++;
            continue;
        }
        $ok = whatsapp_enviar_plantilla($tel, 'despues_de_24_h', [number_format((float)$monto, 0, '.', ',')]);
        if ($ok) {
            $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')")
                ->execute([':t' => $tel, ':texto' => 'Hola, ¿cómo estás? Quería darte seguimiento a tu caso laboral -- según lo que platicamos, tu estimado ronda los $' . number_format((float)$monto, 0, '.', ',') . '. (plantilla despues_de_24_h, recordatorio del día en que tendría el dinero)']);
        }
    }
    if ($ok) {
        $marcarRec->execute([':e' => 'enviado', ':n' => null, ':id' => $r['id']]);
        $recEnviados++;
    } else {
        $marcarRec->execute([':e' => 'omitido', ':n' => 'falló el envío', ':id' => $r['id']]);
        $recFallidos++;
    }
}
echo "Recordatorios 'el día que tenga el dinero': $recEnviados enviado(s), $recOmitidos omitido(s), $recFallidos fallido(s).\n";

// ---------------------------------------------------------------------
// (3-dic-2026, decisión del Lic.: "la prioridad es vender") RESCATE de las 9 am: a quien apartó AYER y no
// pagó (la 1a noche con el bot en el live: 13 apartaron, 1 pagó). Antes solo recibía UNA vez "Se liberó el
// horario" y los seguimientos de la calculadora lo saltaban por haber apartado. Si su horario sigue libre y
// en el futuro, se le vuelve a apartar (misma cita, mismo link, otros CITAS_HOLD_MINUTOS); si no, se le
// ofrecen 2 horarios reales. Una vez por persona. No a quien ya pagó, volvió a apartar, está pausado, dijo
// que no, tiene recordatorio de "el día que tenga el dinero" o está fuera de la ventana de 24 h.
// ---------------------------------------------------------------------
// (13-dic-2026, OK del Lic.) APAGADO: del 3 al 12-dic se rescató a 141 personas, contestaron 21 y pagaron 2.
// Molesta a quien ya no contesta (calidad del número en Meta) y cambiaba la hora del apartado. Volver a prender = true.
if (!defined('CITAS_RESCATE_9AM_ACTIVO')) define('CITAS_RESCATE_9AM_ACTIVO', false);
if (CITAS_RESCATE_9AM_ACTIVO && (int)date('G') === 9) {
    require_once __DIR__ . '/ia_helpers.php';
    $stmtRes = $pdo->query(
        "SELECT * FROM citas_asesoria
         WHERE estado = 'expirada' AND link_pago IS NOT NULL
           AND creado_en >= CURDATE() - INTERVAL 1 DAY AND creado_en < CURDATE() + INTERVAL 7 HOUR
         ORDER BY creado_en DESC"
    );
    $resEnviados = 0; $resOmitidos = 0; $resVistos = [];
    $stmtDespues = $pdo->prepare(
        "SELECT COUNT(*) FROM citas_asesoria WHERE telefono = :t AND id <> :id
           AND (creado_en > :c OR (estado = 'confirmada' AND fecha >= CURDATE()))"
    );
    $stmtYaRes = $pdo->prepare(
        "SELECT COUNT(*) FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' AND texto LIKE :p AND creado_en >= :c"
    );
    $stmtUlt = $pdo->prepare("SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 1");
    // (4-dic-2026, OK del Lic.) Si ya está platicando con el bot esta mañana, el rescate no se le encima
    // (caso real: dijo a las 8:46 "en el transcurso del día hago el depósito" y a las 9:00 le llegó el rescate).
    $stmtActivo = $pdo->prepare("SELECT COUNT(*) FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' AND creado_en >= NOW() - INTERVAL 2 HOUR");
    $stmtOcup = $pdo->prepare(
        "SELECT 1 FROM citas_asesoria WHERE usuario_id = :u AND fecha = :f AND hora_inicio = :h AND id <> :id
           AND estado IN ('confirmada', 'pendiente_pago') LIMIT 1"
    );
    foreach ($stmtRes->fetchAll() as $cita) {
        $tel = (string)$cita['telefono'];
        if (isset($resVistos[$tel])) continue;
        $resVistos[$tel] = true;
        $stmtDespues->execute([':t' => $tel, ':id' => $cita['id'], ':c' => $cita['creado_en']]);
        if ((int)$stmtDespues->fetchColumn() > 0) { $resOmitidos++; continue; }
        $stmtYaRes->execute([':t' => $tel, ':p' => CITAS_PREFIJO_RESCATE . '%', ':c' => $cita['creado_en']]);
        if ((int)$stmtYaRes->fetchColumn() > 0) { $resOmitidos++; continue; }
        $stmtActivo->execute([':t' => $tel]);
        if ((int)$stmtActivo->fetchColumn() > 0) { $resOmitidos++; continue; }
        $stmtPausado->execute([':t' => $tel]);
        $p = $stmtPausado->fetch();
        if ($p && (int)$p['pausado_bot'] === 1) { $resOmitidos++; continue; }
        if (whatsapp_pidio_no_escribir($pdo, $tel)) { $resOmitidos++; continue; } // (7-dic) pidió que ya no le escribamos
        $stmtUlt->execute([':t' => $tel]);
        $ult = (string)($stmtUlt->fetchColumn() ?: '');
        if (ia_cliente_dijo_que_no([['role' => 'user', 'content' => $ult]])) { $resOmitidos++; continue; }
        try {
            $rp = $pdo->prepare("SELECT COUNT(*) FROM recordatorios_pago_cliente WHERE telefono = :t AND estado = 'pendiente'");
            $rp->execute([':t' => $tel]);
            if ((int)$rp->fetchColumn() > 0) { $resOmitidos++; continue; }
        } catch (Throwable $e) { /* sin migración 081: se sigue */ }
        if (!whatsapp_dentro_ventana_24h($pdo, $tel)) { $resOmitidos++; continue; }

        // ¿Su mismo horario sigue libre y en el futuro (con la anticipación mínima)?
        $horario = null;
        $inicio = strtotime($cita['fecha'] . ' ' . $cita['hora_inicio']);
        if ($inicio > time() + CITAS_ANTICIPACION_MINIMA_HORAS * 3600) {
            $stmtOcup->execute([':u' => $cita['usuario_id'], ':f' => $cita['fecha'], ':h' => $cita['hora_inicio'], ':id' => $cita['id']]);
            if (!$stmtOcup->fetchColumn()) {
                $upd = $pdo->prepare(
                    "UPDATE citas_asesoria SET estado = 'pendiente_pago', creado_en = NOW(), recordatorio_pago_enviado = 0
                     WHERE id = :id AND estado = 'expirada'"
                );
                try {
                    $upd->execute([':id' => $cita['id']]);
                    if ($upd->rowCount() === 1) $horario = citas_formatear_fecha_hora((string)$cita['fecha'], substr((string)$cita['hora_inicio'], 0, 5));
                } catch (Throwable $e) { $horario = null; }
            }
        }
        $alts = [];
        if ($horario === null) {
            foreach (citas_calcular_horarios_disponibles($pdo, 12, 2) as $h) $alts[] = $h['texto'];
        }
        $mensaje = citas_mensaje_rescate($horario, $horario !== null ? (string)$cita['link_pago'] : null, (float)($cita['monto'] ?? 0), $alts);
        if ($mensaje === null) { $resOmitidos++; continue; }
        if (whatsapp_enviar($tel, $mensaje)) {
            $resEnviados++;
            $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')")
                ->execute([':t' => $tel, ':texto' => $mensaje]);
            file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [rescate_9am] tel=$tel cita={$cita['id']} " . ($horario !== null ? 'reapartado' : 'horarios') . "\n", FILE_APPEND);
        } elseif ($horario !== null) {
            $pdo->prepare("UPDATE citas_asesoria SET estado = 'expirada' WHERE id = :id AND estado = 'pendiente_pago'")->execute([':id' => $cita['id']]);
        }
    }
    echo "Rescate 9 am: $resEnviados enviado(s), $resOmitidos omitido(s).\n";
}

