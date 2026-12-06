<?php
declare(strict_types=1);

// Script pensado para correr solo, vía un Cron Job (cada 15-30 minutos,
// junto con cron_analizar_acuerdos_ia.php) -- NO se abre desde el
// navegador ni tiene sesión. Lee con IA CUALQUIER documento que un
// abogado suba a mano en la pestaña "Documentos" (constancias, convenios,
// pruebas, cédulas de notificación, fotos...), para que se vea un
// resumen de qué trata sin tener que abrirlo -- pedido explícito del
// usuario ("sería excelente que en documentos se agregue un resumen del
// documento a un lado para ver de qué se trata").
//
// Si el documento ya llegó de un robot de boletín (tiene un aviso ligado
// en avisos_boletin, ya analizado por cron_analizar_acuerdos_ia.php), NO
// se vuelve a mandar a la IA -- se copia ese resultado, para no pagar dos
// veces por el mismo archivo.
//
// Solo puede leer PDF, JPG y PNG (lo único que la API de Anthropic recibe
// como documento/imagen nativo) -- Word/Excel/txt se marcan como
// analizados sin resumen, para no reintentarlos en cada corrida.
//
// Mismo principio de siempre sobre llenar la bitácora de "Etapas del
// juicio" sola: si la IA sugiere una etapa Y el documento menciona una
// fecha literal, y esa etapa todavía no tiene fecha capturada, se llena
// sola (nunca sobrescribe lo que el abogado ya registró a mano). A
// diferencia del cron de boletín, aquí NUNCA se usa la fecha de SUBIDA
// como respaldo -- un documento se puede subir mucho después de que pasó
// lo que acredita, así que sin fecha explícita en el documento no se
// aplica nada solo (el resumen sigue siendo útil aunque no se aplique).
//
// Config del Cron Job: comando "php /ruta/completa/a/este/archivo.php",
// frecuencia: cada 15-30 minutos.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/expediente_helpers.php';
require_once __DIR__ . '/ia_helpers.php';

const LOTE_MAXIMO = 15;
const EXTENSIONES_LEGIBLES = ['pdf', 'jpg', 'jpeg', 'png'];

$pdo = db();

// (6-dic-2026, decisión del Lic.) Datos del expediente desde los documentos: la demanda, lo
// que manda el cliente (texto, capturas, INE, CURP, IMSS) y lo que se suba después llenan
// solos los campos vacíos; si algo no coincide se pregunta al abogado. Ver datos_ia_helpers.php.
// Va antes del análisis de siempre porque ese termina el script cuando no hay pendientes.
// Espera 3 minutos tras la subida: la pantalla de "Nuevo expediente con IA" los lee sola.
const DATOS_IA_LOTE_CRON = 4;
try {
    require_once __DIR__ . '/datos_ia_helpers.php';
    $cats = "'" . implode("','", DATOS_IA_CATEGORIAS) . "'";
    $pend = $pdo->query(
        "SELECT id FROM expediente_documentos
         WHERE ia_datos_revisado_en IS NULL AND ia_datos_intentos < " . DATOS_IA_INTENTOS_MAX . "
           AND categoria IN ($cats)
           AND (subido_por IS NOT NULL OR categoria IN ('demanda', 'constancia_no_conciliacion'))
           AND creado_en < DATE_SUB(NOW(), INTERVAL 3 MINUTE)
         ORDER BY id ASC LIMIT " . DATOS_IA_LOTE_CRON
    )->fetchAll(PDO::FETCH_COLUMN);
    $datosLeidos = 0;
    $datosLlenados = 0;
    $datosPreguntas = 0;
    foreach ($pend as $did) {
        $r = datos_ia_procesar_documento($pdo, (int)$did);
        if ($r === null) continue;
        $datosLeidos++;
        $datosLlenados += count($r['llenados']);
        $datosPreguntas += $r['preguntas'];
    }
    // Lo que no se puede leer por su tipo (xlsx, doc viejo) no se vuelve a intentar.
    $pdo->exec("UPDATE expediente_documentos SET ia_datos_revisado_en = NOW()
                WHERE ia_datos_revisado_en IS NULL AND categoria NOT IN ($cats)");
    echo "Datos del expediente: " . count($pend) . " documento(s), $datosLeidos leído(s), $datosLlenados dato(s) llenado(s), $datosPreguntas pregunta(s) al abogado.\n";
} catch (\Throwable $e) {
    error_log('datos_ia en cron (¿falta migración 085?): ' . $e->getMessage());
    echo "Datos del expediente: no se pudo (¿falta la migración 085?).\n";
}

$stmt = $pdo->prepare(
    "SELECT d.id, d.expediente_id, d.nombre_archivo, d.nombre_disco, d.tipo_mime, d.categoria,
            ab.id AS aviso_id, ab.ia_resumen AS aviso_ia_resumen, ab.ia_etapa_sugerida AS aviso_ia_etapa,
            ab.ia_fecha_mencionada AS aviso_ia_fecha, ab.ia_aplicado AS aviso_ia_aplicado
     FROM expediente_documentos d
     LEFT JOIN avisos_boletin ab ON ab.documento_id = d.id
     WHERE d.ia_analizado_en IS NULL AND (ab.id IS NULL OR ab.ia_analizado_en IS NOT NULL)
     ORDER BY d.creado_en ASC
     LIMIT " . LOTE_MAXIMO
);
$stmt->execute();
$documentos = $stmt->fetchAll();

if (!$documentos) {
    echo "Sin documentos pendientes de analizar.\n";
    exit;
}

$analizados = 0;
$copiados = 0;
$aplicados = 0;
$omitidos = 0;
$fallidos = 0;
$sugerenciasCategoria = 0;

foreach ($documentos as $doc) {
    // Caso 1: ya viene de un robot de boletín y ya se analizó ahí --
    // copiar en vez de volver a pagar por la misma lectura.
    if ($doc['aviso_id']) {
        $pdo->prepare(
            'UPDATE expediente_documentos
             SET ia_resumen = :resumen, ia_etapa_sugerida = :etapa, ia_fecha_mencionada = :fecha, ia_aplicado = :aplicado, ia_analizado_en = NOW()
             WHERE id = :id'
        )->execute([
            ':resumen' => $doc['aviso_ia_resumen'],
            ':etapa' => $doc['aviso_ia_etapa'],
            ':fecha' => $doc['aviso_ia_fecha'],
            ':aplicado' => $doc['aviso_ia_aplicado'],
            ':id' => $doc['id'],
        ]);
        try { // (28 nov 2026) también la fecha del acuerdo (migración 079)
            $pdo->prepare('UPDATE expediente_documentos d JOIN avisos_boletin a ON a.id = :aid SET d.ia_fecha_acuerdo = a.ia_fecha_acuerdo WHERE d.id = :id')
                ->execute([':aid' => $doc['aviso_id'], ':id' => $doc['id']]);
        } catch (\Throwable $e) {
            error_log('ia_fecha_acuerdo (¿falta migración 079?): ' . $e->getMessage());
        }
        // El resumen copiado también es información nueva para el Informe
        // Ejecutivo (lee expediente_documentos.ia_resumen) -- sin esto,
        // un documento sin etapa que llenar nunca quedaba reflejado ahí
        // (mismo hueco real que en cron_analizar_acuerdos_ia.php).
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $doc['expediente_id']]);
        $copiados++;
        continue;
    }

    $ext = strtolower(pathinfo($doc['nombre_archivo'], PATHINFO_EXTENSION));
    if (!in_array($ext, EXTENSIONES_LEGIBLES, true)) {
        // Word/Excel/txt -- no se puede leer con este mecanismo. Se marca
        // analizado para no reintentarlo cada corrida.
        $pdo->prepare('UPDATE expediente_documentos SET ia_analizado_en = NOW() WHERE id = :id')->execute([':id' => $doc['id']]);
        $omitidos++;
        continue;
    }

    $ruta = documentos_dir((int)$doc['expediente_id']) . '/' . $doc['nombre_disco'];

    $expStmt = $pdo->prepare('SELECT * FROM expedientes WHERE id = :id');
    $expStmt->execute([':id' => $doc['expediente_id']]);
    $expediente = $expStmt->fetch();
    if (!$expediente) continue; // expediente borrado -- no debería pasar, pero no truena el lote por esto

    $etapasStmt = $pdo->prepare('SELECT etapa_key, fecha, fecha_programada FROM expediente_etapas WHERE expediente_id = :id');
    $etapasStmt->execute([':id' => $doc['expediente_id']]);
    $etapas = $etapasStmt->fetchAll();

    $resultado = ia_analizar_acuerdo_boletin($ruta, $doc['tipo_mime'], $expediente, $etapas, $doc['nombre_archivo'], $doc['categoria']);
    $analizados++;
    if (!$resultado) {
        $fallidos++;
        continue; // se reintenta en la siguiente corrida (ia_analizado_en se queda NULL)
    }

    // (30 nov 2026, pedido del Lic.) Promoción de una parte (robot Federal): solo resumen.
    // Nunca llena etapas, agenda ni términos. Si es de la CONTRAPARTE y se presentó hace
    // 15 días o menos (las viejas que se bajan para ponerse al día no avisan), push al
    // abogado, abogado 2 y administradores.
    if ($doc['categoria'] === 'promocion') {
        $pdo->prepare('UPDATE expediente_documentos SET ia_resumen = :r, ia_aplicado = 0, ia_analizado_en = NOW() WHERE id = :id')
            ->execute([':r' => $resultado['resumen'], ':id' => $doc['id']]);
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $doc['expediente_id']]);
        $nuestra = ($expediente['representamos'] ?? null) === 'demandada' ? 'demandada' : 'actora';
        $promovente = $resultado['promovente'] ?? null;
        $presentada = promocion_fecha_presentacion((string)$doc['nombre_archivo']);
        $reciente = $presentada !== null && $presentada >= date('Y-m-d', strtotime('-15 days'));
        if ($reciente && $promovente !== null && $promovente !== $nuestra) {
            require_once __DIR__ . '/push_helpers.php';
            $dest = array_filter([(int)($expediente['abogado_id'] ?? 0), (int)($expediente['abogado_id_2'] ?? 0)]);
            foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $adminId) {
                $dest[] = (int)$adminId;
            }
            $titulo = 'Exp. ' . ($expediente['exp'] ?: $doc['expediente_id']) . ' -- ' . ($expediente['actor'] ?? '');
            $cuandoTxt = str_contains((string)$doc['nombre_archivo'], '_acordada_') ? 'acordada el ' : 'presentada el ';
            $cuerpo = 'PROMOCIÓN DE LA CONTRAPARTE (' . $cuandoTxt . date('d/m/Y', strtotime($presentada)) . '): '
                . mb_substr((string)$resultado['resumen'], 0, 300) . ' Está en Documentos.';
            foreach (array_unique($dest) as $uid) push_enviar_a_usuario($pdo, $uid, $titulo, $cuerpo, '/sistema/');
            file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [promocion_contraparte] exp={$doc['expediente_id']} doc={$doc['id']} promovente=$promovente avisados=" . count(array_unique($dest)) . "\n", FILE_APPEND);
        }
        continue;
    }

    // Un mismo documento puede confirmar VARIAS etapas a la vez (ej. una
    // constancia del Secretario que certifica tanto el emplazamiento como
    // la contestación, cada una con su propia fecha -- caso real 20 nov
    // 2026, Exp. 463/2026, Anel Yadira Hernández Zaragoza) -- se procesan
    // todas con el mismo candado (ia_aplicar_etapa_sugerida(), en
    // api/expediente_helpers.php). A diferencia del cron de boletín, aquí
    // se exige una fecha mencionada LITERALMENTE en el documento -- nunca
    // se usa la fecha de subida como respaldo (un documento se sube
    // cuando sea, no necesariamente el mismo día de lo que acredita).
    $eventosDetectados = [];
    if ($resultado['etapa_sugerida']) {
        $eventosDetectados[] = ['etapa' => $resultado['etapa_sugerida'], 'fecha' => $resultado['fecha_mencionada'], 'cita' => $resultado['cita'] ?? null];
    }
    foreach (($resultado['eventos_adicionales'] ?? []) as $ev) {
        $eventosDetectados[] = $ev;
    }

    $aplicado = false;
    $usuarioLog = ['id' => null, 'nombre' => 'IA (lectura automática de documento)'];
    foreach ($eventosDetectados as $ev) {
        if (ia_aplicar_etapa_sugerida(
            $pdo, (int)$doc['expediente_id'], $ev['etapa'], $ev['fecha'],
            null, $etapas, $usuarioLog, "a partir de '{$doc['nombre_archivo']}'",
            $ev['cita'] ?? null
        )) {
            $aplicado = true;
            $aplicados++;
        }
    }

    // (29 nov 2026) Etapas que la IA quiso marcar sin cita que pruebe que ya ocurrió: no se marcan y
    // quedan en "Actividad de la IA" para que el abogado las vea.
    ia_registrar_eventos_rechazados($pdo, (int)$doc['expediente_id'], $resultado['eventos_rechazados'] ?? [], $usuarioLog, "a partir de '{$doc['nombre_archivo']}'");

    // (28 nov 2026) Audiencias señaladas y términos para nuestra parte -> Agenda,
    // Pendientes y push (ver ia_aplicar_agenda_y_terminos()). Sin fecha de respaldo:
    // aquí solo cuenta la fecha del acuerdo que la IA lea en el documento.
    // (6-dic-2026) Amparos/recursos con número -> pestaña Amparo (el robot Federal los busca en la siguiente corrida).
    try {
        ia_aplicar_amparos($pdo, $expediente, $resultado['amparos'] ?? [], $usuarioLog, "'{$doc['nombre_archivo']}'");
    } catch (\Throwable $e) {
        file_put_contents(__DIR__ . '/ia_debug.log', date('c') . ' | [amparo_ia] error: ' . $e->getMessage() . "\n", FILE_APPEND);
    }
    $agendados = ia_aplicar_agenda_y_terminos(
        $pdo, $expediente, $resultado, null, $etapas, $usuarioLog,
        "a partir de '{$doc['nombre_archivo']}'", (string)$doc['nombre_archivo']
    );
    if ($agendados) $aplicados += $agendados;

    // Sugerencia de categoría (11 nov 2026, pedido explícito del usuario)
    // -- solo tiene sentido cuando se guardó bajo el cajón genérico 'otro'
    // (si el abogado ya eligió algo específico, no se le molesta con una
    // sugerencia). NUNCA se aplica sola -- a diferencia de una fecha de
    // etapa, hoy no hay forma de deshacer una recategorización mal hecha
    // desde la UI salvo borrando el documento, así que el abogado confirma
    // con un tap en la pestaña "Documentos" (ver documentos_recategorizar.php).
    $categoriaSugerida = ($doc['categoria'] === 'otro') ? $resultado['categoria_sugerida'] : null;

    $pdo->prepare(
        'UPDATE expediente_documentos
         SET ia_resumen = :resumen, ia_etapa_sugerida = :etapa, ia_fecha_mencionada = :fecha, ia_aplicado = :aplicado, ia_categoria_sugerida = :cat_sug, ia_analizado_en = NOW()
         WHERE id = :id'
    )->execute([
        ':resumen' => $resultado['resumen'],
        ':etapa' => $resultado['etapa_sugerida'],
        ':fecha' => $resultado['fecha_mencionada'],
        ':aplicado' => $aplicado ? 1 : 0,
        ':cat_sug' => $categoriaSugerida,
        ':id' => $doc['id'],
    ]);

    // (28 nov 2026) Fecha del acuerdo para el revisor de términos. Aparte, para
    // que si falta la migración 079 no se caiga el análisis.
    if (!empty($resultado['fecha_acuerdo']) && $resultado['fecha_acuerdo'] <= date('Y-m-d')) {
        try {
            $pdo->prepare('UPDATE expediente_documentos SET ia_fecha_acuerdo = :f WHERE id = :id')
                ->execute([':f' => $resultado['fecha_acuerdo'], ':id' => $doc['id']]);
        } catch (\Throwable $e) {
            error_log('ia_fecha_acuerdo (¿falta migración 079?): ' . $e->getMessage());
        }
    }
    if ($categoriaSugerida) $sugerenciasCategoria++;

    // Mismo bump que en cron_analizar_acuerdos_ia.php: el resumen en sí ya
    // es novedad para el Informe Ejecutivo, aunque no se haya llenado
    // ninguna etapa sola.
    if (!$aplicado) {
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $doc['expediente_id']]);
    }
}

echo count($documentos) . " documento(s) en el lote, " . $analizados . " analizado(s) con IA, "
    . $copiados . " copiado(s) de su aviso de boletín, " . $omitidos . " omitido(s) (formato no legible), "
    . $aplicados . " etapa(s) llenada(s) sola(s), " . $sugerenciasCategoria . " sugerencia(s) de categoría pendiente(s) de confirmar, "
    . $fallidos . " fallido(s) (se reintentan después).\n";
