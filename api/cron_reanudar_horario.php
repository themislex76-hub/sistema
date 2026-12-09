<?php
declare(strict_types=1);

// Script pensado para correr solo, vía un Cron Job (Tareas programadas en
// DonWeb/cPanel) cada 15-30 minutos, todos los días — NO se abre desde el
// navegador ni tiene sesión.
//
// Contesta automáticamente a quien escribió fuera de horario y solo
// recibió el aviso automático (ver WHATSAPP_MENSAJE_FUERA_HORARIO en
// whatsapp_procesar.php) — en cuanto abre el horario de atención, le
// contesta la pregunta real que se quedó pendiente, sin esperar a que el
// cliente vuelva a escribir. Fuera de horario no hace nada (se
// auto-limita con dentro_de_horario_atencion()).
//
// Config del Cron Job: comando "php /ruta/completa/a/este/archivo.php",
// frecuencia cada 15-30 minutos, todos los días.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/whatsapp_procesar.php';

// Bug real detectado en producción (revisando TODAS las respuestas del
// 15-sep): decenas de números distintos recibieron dos "Buenos días..."
// casi idénticos, a 0-3 segundos uno del otro, todos entre las 8:15 y
// las 8:17 am -- justo cuando abre el horario de atención y hay un
// backlog grande acumulado de toda la noche. Este script llama a la IA
// completa UNA VEZ POR CADA número pendiente, en fila -- si el backlog es
// grande, la corrida puede tardar más que el intervalo del Cron Job
// (15-30 min), y la SIGUIENTE corrida arranca antes de que la anterior
// termine, encuentra los mismos números todavía "pendientes" (la
// anterior no ha alcanzado a contestarles) y los vuelve a contestar por
// su cuenta -- dos respuestas de IA distintas para el mismo mensaje,
// multiplicado por todo el backlog. Un candado de archivo (flock) evita
// que dos corridas de este script se traslapen: si ya hay una en curso,
// esta simplemente no hace nada y el siguiente Cron Job (15-30 min
// después) retoma lo que haya quedado pendiente.
$lockHandle = fopen(__DIR__ . '/cron_reanudar_horario.lock', 'c');
if ($lockHandle === false || !flock($lockHandle, LOCK_EX | LOCK_NB)) {
    echo "Ya hay una corrida de este cron en curso -- se omite esta para no duplicar respuestas.\n";
    exit;
}

if (!bot_contesta_ahora()) {
    echo "Fuera de horario de atención — no se hace nada en esta corrida.\n";
    exit;
}

$pdo = db();

// Números donde el mensaje entrante más reciente es más nuevo que la
// última respuesta REAL (cualquier "saliente" que no sea el aviso
// automático) — o sea, tienen algo pendiente sin contestar de verdad. No
// se puede usar solo "el último mensaje es el aviso": si el cliente
// siguió escribiendo después del aviso (pasa seguido — sigue platicando
// aunque nadie le conteste), el último mensaje ya sería suyo, no el
// aviso, y se perdería su pregunta. En cuanto se le conteste de verdad,
// este número deja de aparecer aquí solo.
$stmt = $pdo->prepare(
    "SELECT telefono FROM whatsapp_conversaciones
     GROUP BY telefono
     HAVING MAX(CASE WHEN direccion = 'entrante' THEN id ELSE 0 END) >
            MAX(CASE WHEN direccion = 'saliente' AND texto <> :texto AND texto <> :texto_viejo AND texto NOT LIKE :fallback THEN id ELSE 0 END)"
);
// (9-dic-2026) El "Gracias por tu mensaje, en un momento te contesto." (IA_FALLBACK_TEXTO, sale cuando
// el bot falló) tampoco cuenta como respuesta real: aquí se le vuelve a contestar solo.
$stmt->execute([':texto' => WHATSAPP_MENSAJE_FUERA_HORARIO, ':texto_viejo' => WHATSAPP_MENSAJE_FUERA_HORARIO_VIEJO,
    ':fallback' => IA_FALLBACK_TEXTO . '%']);
$telefonos = $stmt->fetchAll(PDO::FETCH_COLUMN);

// (9-dic-2026, después de la caída del 8-dic) ALARMA DE ATRASO: si 5 o más personas llevan de 10 min
// a 3 h esperando respuesta (sin contar prospectos pausados ni un simple "gracias/ok"), algo está mal:
// push urgente a los administradores (máx. una vez cada 30 min, ver bot_alarma_helpers.php).
$esperando = [];
if ($telefonos) {
    $stUlt = $pdo->prepare("SELECT texto, TIMESTAMPDIFF(SECOND, creado_en, NOW()) AS seg FROM whatsapp_conversaciones
                            WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 1");
    $stPaus = $pdo->prepare('SELECT pausado_bot FROM prospectos WHERE telefono = :t LIMIT 1');
    $stBloq = $pdo->prepare('SELECT 1 FROM numeros_bloqueados WHERE telefono = :t');
    $stUltSal = $pdo->prepare("SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' ORDER BY id DESC LIMIT 1");
    foreach ($telefonos as $tel) {
        $stUlt->execute([':t' => $tel]);
        $u = $stUlt->fetch();
        if (!$u || (int)$u['seg'] < 600 || (int)$u['seg'] > 3 * 3600) continue;
        if (function_exists('whatsapp_texto_es_cierre_simple') && whatsapp_texto_es_cierre_simple((string)$u['texto'])) continue;
        $stPaus->execute([':t' => $tel]);
        if ((int)$stPaus->fetchColumn() === 1) continue;
        $stBloq->execute([':t' => $tel]);
        if ($stBloq->fetchColumn()) continue;
        // Escribió de 12 a 7 y recibió el aviso de horario: no es falla, se le contesta a las 7.
        $stUltSal->execute([':t' => $tel]);
        if (in_array((string)$stUltSal->fetchColumn(), [WHATSAPP_MENSAJE_FUERA_HORARIO, WHATSAPP_MENSAJE_FUERA_HORARIO_VIEJO], true)) continue;
        $esperando[] = (string)$tel;
    }
}
if (count($esperando) >= 5) {
    if (function_exists('bot_alarma')) bot_alarma('atraso', '🚨 ' . count($esperando) . ' personas sin respuesta del bot',
        'Llevan más de 10 min esperando (ej. ' . implode(', ', array_slice($esperando, 0, 3)) . '). '
        . 'Se están reintentando solas; si sigue, abre debug_whatsapp_sin_responder.php y avísale a Claude.');
}
echo count($esperando) . " persona(s) esperando más de 10 min.\n";

$contestados = 0;
$omitidos = 0;

foreach ($telefonos as $telefono) {
    try {
        $r = reanudar_conversacion_fuera_horario($pdo, (string)$telefono);
    } catch (\Throwable $ex) {
        // (9-dic-2026) Antes una falla aquí detenía todo el cron en el primer número.
        if (function_exists('bot_alarma')) bot_alarma('fatal', '🚨 El bot NO está contestando',
            "Falló al reintentar a $telefono: " . mb_strimwidth(get_class($ex) . ': ' . $ex->getMessage(), 0, 220, '…'));
        $r = ['ok' => false, 'motivo' => 'ERROR: ' . $ex->getMessage()];
    }
    if ($r['ok']) {
        $contestados++;
        echo "$telefono | CONTESTADO\n";
    } else {
        $omitidos++;
        echo "$telefono | omitido | " . $r['motivo'] . "\n";
    }
}

echo "\n" . count($telefonos) . " candidato(s), $contestados contestado(s), $omitidos omitido(s).\n";
