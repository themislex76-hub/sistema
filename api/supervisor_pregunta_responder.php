<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';
require_once __DIR__ . '/ia_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

const TAMANO_MAXIMO_BYTES_SUPERVISOR = 20 * 1024 * 1024; // 20 MB, igual que documentos_upload.php
const EXTENSION_PERMITIDA_SUPERVISOR = ['pdf', 'jpg', 'jpeg', 'png'];

// Envío como multipart/form-data (no JSON) porque puede traer un archivo
// adjunto (foto/documento que el abogado sube como prueba de su respuesta,
// ej. una cédula de notificación).
$id = (int)($_POST['id'] ?? 0);
$respuesta = trim((string)($_POST['respuesta'] ?? ''));
if ($id <= 0) fail('Falta el id de la pregunta.', 400);

$archivoSubido = isset($_FILES['archivo']) && $_FILES['archivo']['error'] !== UPLOAD_ERR_NO_FILE;
if ($respuesta === '' && !$archivoSubido) fail('Escribe una respuesta o adjunta un documento.', 400);

$pdo = db();
$stmt = $pdo->prepare('SELECT * FROM supervisor_preguntas WHERE id = :id');
$stmt->execute([':id' => $id]);
$pregunta = $stmt->fetch();
if (!$pregunta) fail('Pregunta no encontrada.', 404);

// Mismo control de acceso que cualquier otro endpoint de escritura sobre
// un expediente -- administrador ve/edita todos, un abogado solo lo suyo.
guard_expediente_access($pdo, $user, (int)$pregunta['expediente_id']);

$rutaDocumento = null;
$mimeDocumento = null;
if ($archivoSubido) {
    $archivo = $_FILES['archivo'];
    if ($archivo['error'] !== UPLOAD_ERR_OK) fail('Error al subir el archivo (código ' . $archivo['error'] . ').', 400);
    if ($archivo['size'] <= 0 || $archivo['size'] > TAMANO_MAXIMO_BYTES_SUPERVISOR) fail('El archivo debe pesar entre 1 byte y 20 MB.', 400);
    $ext = strtolower(pathinfo((string)$archivo['name'], PATHINFO_EXTENSION));
    if (!in_array($ext, EXTENSION_PERMITIDA_SUPERVISOR, true)) fail('Solo se aceptan PDF, JPG o PNG.', 400);

    $nombreDisco = bin2hex(random_bytes(16)) . '.' . $ext;
    $destino = documentos_dir((int)$pregunta['expediente_id']) . '/' . $nombreDisco;
    if (!move_uploaded_file($archivo['tmp_name'], $destino)) fail('No se pudo guardar el archivo en el servidor.', 500);

    $finfo = finfo_open(FILEINFO_MIME_TYPE);
    $mimeDocumento = $finfo ? (finfo_file($finfo, $destino) ?: null) : null;
    if ($finfo) finfo_close($finfo);
    $rutaDocumento = $destino;

    $insDoc = $pdo->prepare(
        'INSERT INTO expediente_documentos (expediente_id, nombre_archivo, nombre_disco, tipo_mime, tamano_bytes, categoria, subido_por)
         VALUES (:eid, :nombre, :disco, :mime, :tamano, :categoria, :uid)'
    );
    $insDoc->execute([
        ':eid' => $pregunta['expediente_id'],
        ':nombre' => $archivo['name'],
        ':disco' => $nombreDisco,
        ':mime' => $mimeDocumento,
        ':tamano' => $archivo['size'],
        ':categoria' => 'otro',
        ':uid' => $user['id'],
    ]);
    if ($respuesta === '') $respuesta = '(el abogado adjuntó un documento/foto sin comentario de texto)';
}

// (6-dic-2026) Pregunta de un dato que no coincide (datos_ia_helpers.php): "documento", "dejar" o el dato correcto.
if ($pregunta['etapa_key'] === 'dato') {
    require_once __DIR__ . '/datos_ia_helpers.php';
    $rd = datos_ia_resolver_respuesta($pdo, $pregunta, $respuesta, $user) ?? ['aplicado' => false, 'entendido' => true, 'mensaje' => ''];
    if (!$rd['entendido']) fail($rd['mensaje'], 400); // la pregunta sigue abierta
    $pdo->prepare('UPDATE supervisor_preguntas SET respuesta = :r, estado = :s, respondido_por = :u, respondido_en = NOW() WHERE id = :id')
        ->execute([':r' => $respuesta, ':s' => $rd['aplicado'] ? 'aplicada' : 'respondida', ':u' => $user['id'], ':id' => $id]);
    respond(['ok' => true, 'aplicado' => $rd['aplicado'], 'mensaje' => $rd['mensaje']]);
}

// (6-dic-2026) Número de amparo que no coincide (ia_amparo_preguntar()): "agregar" o "dejar".
if ($pregunta['etapa_key'] === 'amparo_ia') {
    $ra = ia_amparo_resolver_respuesta($pdo, $pregunta, $respuesta, $user);
    if (!$ra['entendido']) fail($ra['mensaje'], 400);
    $pdo->prepare('UPDATE supervisor_preguntas SET respuesta = :r, estado = :s, respondido_por = :u, respondido_en = NOW() WHERE id = :id')
        ->execute([':r' => $respuesta, ':s' => $ra['aplicado'] ? 'aplicada' : 'respondida', ':u' => $user['id'], ':id' => $id]);
    respond(['ok' => true, 'aplicado' => $ra['aplicado'], 'mensaje' => $ra['mensaje']]);
}

$etapaPregunta = in_array($pregunta['etapa_key'], ETAPA_KEYS, true) ? $pregunta['etapa_key'] : null;
$resultado = ia_interpretar_respuesta_supervisor($pregunta['pregunta'], $respuesta, date('Y-m-d'), $rutaDocumento, $mimeDocumento, $etapaPregunta);
$fechaMencionada = $resultado['fecha_mencionada'] ?? null;

// (4-dic-2026, caso 824/2026) La fecha solo se registra si la respuesta confirma ESA etapa: la abogada contestó
// "la notificación se realizó el 10 de noviembre" a la pregunta de Contestación y el 10-nov quedó como contestación.
if ($fechaMencionada && $etapaPregunta !== null) {
    $motivoNo = supervisor_respuesta_de_otra_etapa($etapaPregunta, $respuesta);
    if ($motivoNo === null && ($resultado['etapa_confirmada'] ?? null) === false) {
        $motivoNo = 'la IA no encontró en la respuesta que esta etapa ya ocurriera en esa fecha';
    }
    if ($motivoNo !== null) {
        log_historial(
            $pdo, (int)$pregunta['expediente_id'], $user,
            'auditoria_ia_rechazo_' . $etapaPregunta, null,
            "fecha $fechaMencionada (respuesta del abogado al supervisor) no se aplicó: $motivoNo -- queda solo como respuesta"
        );
        file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [supervisor_respuesta_otra_etapa] pregunta=$id etapa=$etapaPregunta"
            . " fecha=$fechaMencionada | $motivoNo\n", FILE_APPEND);
        $fechaMencionada = null;
    }
}

$aplicado = false;
if ($fechaMencionada && in_array($pregunta['etapa_key'], ETAPA_KEYS, true)) {
    // Nunca sobrescribe una etapa que ya tiene fecha capturada -- mismo
    // principio que cron_analizar_acuerdos_ia.php con los acuerdos de
    // boletín.
    $etapasStmt = $pdo->prepare('SELECT etapa_key, fecha, fecha_programada FROM expediente_etapas WHERE expediente_id = :eid');
    $etapasStmt->execute([':eid' => $pregunta['expediente_id']]);
    $etapasExistentes = $etapasStmt->fetchAll();
    $filaExistente = null;
    foreach ($etapasExistentes as $e) {
        if ($e['etapa_key'] === $pregunta['etapa_key']) { $filaExistente = $e; break; }
    }
    $tieneFecha = $filaExistente && !empty($filaExistente['fecha']) && $filaExistente['fecha'] !== '0000-00-00';

    // Confirmado real (19 nov 2026): una fecha futura nunca es una
    // confirmación de que la etapa YA ocurrió (ej. el abogado contesta
    // "está agendada para el 11 de enero" en vez de confirmar lo ya
    // pasado) -- nunca se aplica a "fecha"; se redirige a "fecha
    // agendada" si la etapa lo soporta, o se rechaza.
    if (!$tieneFecha && etapa_fecha_es_futura($fechaMencionada)) {
        if (in_array($pregunta['etapa_key'], ETAPA_CALENDARIO_KEYS, true)) {
            $yaProgramada = $filaExistente && !empty($filaExistente['fecha_programada']) && $filaExistente['fecha_programada'] !== '0000-00-00'
                ? $filaExistente['fecha_programada'] : null;
            if ($yaProgramada === null || $yaProgramada === $fechaMencionada) {
                $pdo->prepare(
                    'INSERT INTO expediente_etapas (expediente_id, etapa_key, fecha_programada)
                     VALUES (:eid, :key, :fecha)
                     ON DUPLICATE KEY UPDATE fecha_programada = VALUES(fecha_programada)'
                )->execute([':eid' => $pregunta['expediente_id'], ':key' => $pregunta['etapa_key'], ':fecha' => $fechaMencionada]);
                log_historial(
                    $pdo, (int)$pregunta['expediente_id'], $user,
                    'etapa_' . $pregunta['etapa_key'], null, "fecha agendada: $fechaMencionada (confirmado por el abogado al supervisor de IA)"
                );
                $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $pregunta['expediente_id']]);
                $aplicado = true;
            } else {
                log_historial(
                    $pdo, (int)$pregunta['expediente_id'], $user,
                    'auditoria_ia_rechazo_' . $pregunta['etapa_key'], null,
                    "fecha agendada $fechaMencionada (respuesta del abogado al supervisor) no se aplicó: la etapa ya tenía una fecha agendada distinta ($yaProgramada) -- posible conflicto, requiere revisión"
                );
            }
        } else {
            log_historial(
                $pdo, (int)$pregunta['expediente_id'], $user,
                'auditoria_ia_rechazo_' . $pregunta['etapa_key'], null,
                "fecha futura $fechaMencionada (respuesta del abogado al supervisor) no se aplicó: esta etapa no tiene concepto de \"fecha agendada\", nunca se marca como celebrada con una fecha que todavía no llega -- se deja pendiente"
            );
        }
        $tieneFecha = true; // ya se decidió qué hacer -- no caer al bloque normal de abajo
    }

    // Mismo candado que en los demás mecanismos que llenan una etapa sola
    // (confirmado real que la IA puede atribuir una fecha a la etapa
    // equivocada, rompiendo el orden del trámite) -- aquí el riesgo es
    // menor porque la etapa ya viene fija (es la de la pregunta), pero
    // la fecha sigue siendo interpretada por IA de texto libre.
    if (!$tieneFecha && !etapa_fecha_es_consistente($pregunta['etapa_key'], $fechaMencionada, $etapasExistentes)) {
        log_historial(
            $pdo, (int)$pregunta['expediente_id'], $user,
            'auditoria_ia_rechazo_' . $pregunta['etapa_key'], null,
            "fecha sugerida $fechaMencionada (respuesta del abogado al supervisor) rechazada por romper el orden cronológico con otras etapas ya registradas"
        );
        $tieneFecha = true; // reutiliza la misma rama de "no aplicar" de abajo
    }

    if (!$tieneFecha) {
        $pdo->prepare(
            'INSERT INTO expediente_etapas (expediente_id, etapa_key, fecha)
             VALUES (:eid, :key, :fecha)
             ON DUPLICATE KEY UPDATE fecha = VALUES(fecha)'
        )->execute([':eid' => $pregunta['expediente_id'], ':key' => $pregunta['etapa_key'], ':fecha' => $fechaMencionada]);

        log_historial(
            $pdo, (int)$pregunta['expediente_id'], $user,
            'etapa_' . $pregunta['etapa_key'], null, "fecha: $fechaMencionada (confirmado por el abogado al supervisor de IA)"
        );
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $pregunta['expediente_id']]);
        $aplicado = true;
    }
}

$pdo->prepare(
    'UPDATE supervisor_preguntas
     SET respuesta = :resumen, fecha_aplicada = :fecha, estado = :estado, respondido_por = :uid, respondido_en = NOW()
     WHERE id = :id'
)->execute([
    ':resumen' => $respuesta,
    ':fecha' => $aplicado ? $fechaMencionada : null,
    ':estado' => $aplicado ? 'aplicada' : 'respondida',
    ':uid' => $user['id'],
    ':id' => $id,
]);

respond(['ok' => true, 'aplicado' => $aplicado]);
