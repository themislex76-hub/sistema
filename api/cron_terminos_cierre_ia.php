<?php
declare(strict_types=1);

// REVISOR DE TÉRMINOS (Ferozo -> Tareas programadas, 6:50 am, antes del aviso
// de las 7:15). Decisión del Lic. (28 nov 2026): la IA revisa todo, y debe ser
// MUY confiable. El peor error es cerrar un término que no se presentó, así
// que ante cualquier duda NO se cierra y se pregunta al abogado.
//
// A) Términos que faltan: lee los acuerdos analizados en los últimos 10 días
//    (una sola vez cada uno) y agrega los términos concedidos a NUESTRA parte
//    que no estén registrados -- solo con cita literal del acuerdo que incluya
//    el número de días (el código la verifica), contados desde la fecha del
//    acuerdo, y solo si no hay un acuerdo posterior (ver candados abajo).
// B) Cierres: pendientes vencidos o a 2 días hábiles o menos. La regla de
//    etapa solo SUGIERE; la IA confirma. Si no, busca prueba en documentos,
//    acuerdos posteriores y respuestas del abogado (nunca el acuerdo que dio el
//    término), con cita literal que diga que se presentó. Cada cierre se avisa
//    al abogado con la prueba.
// C) Vencido sin prueba: pregunta en "Preguntas al abogado" (una por término).
// D) Preguntas de términos que ya se resolvieron: se cierran solas.
// Todo queda en "Actividad de la IA" y en ia_debug.log ([terminos_...]).

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/push_helpers.php';
require_once __DIR__ . '/terminos_helpers.php';
if (file_exists(__DIR__ . '/anthropic_credentials.php')) require_once __DIR__ . '/anthropic_credentials.php';
$hayIa = defined('ANTHROPIC_API_KEY');

const REVISOR_MAX_FALTANTES = 20;   // acuerdos revisados por día
const REVISOR_MAX_CIERRES = 25;     // consultas de cierre por día

$pdo = db();
$hoy = date('Y-m-d');
$usuarioLog = ['id' => null, 'nombre' => 'IA (control de términos)'];
$c = ['faltantes_revisados' => 0, 'terminos_agregados' => 0, 'cerrados' => 0, 'consultas_cierre' => 0,
      'preguntas' => 0, 'preguntas_cerradas' => 0, 'errores' => 0];
$admins = array_map('intval', $pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN));
$log = function (string $m) { @file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [terminos_revisor] $m\n", FILE_APPEND); };

$avisar = function (int $eid, string $titulo, string $texto, string $url = '/sistema/?terminos=1', bool $conAdmins = true) use ($pdo, $admins) {
    $e = $pdo->prepare('SELECT abogado_id, abogado_id_2 FROM expedientes WHERE id = :id');
    $e->execute([':id' => $eid]);
    $r = $e->fetch() ?: [];
    $dest = array_filter([(int)($r['abogado_id'] ?? 0), (int)($r['abogado_id_2'] ?? 0)]);
    if ($conAdmins) $dest = array_merge($dest, $admins);
    foreach (array_unique($dest) as $uid) push_enviar_a_usuario($pdo, (int)$uid, $titulo, $texto, $url);
};

if (!$hayIa) {
    echo "AVISO: falta api/anthropic_credentials.php. Sin IA no se cierra ni se agrega nada (solo preguntas al abogado).\n";
}

// ---------------------------------------------------------------- A) Faltantes
// (28 nov 2026, caso real Exp. 300/2026: "réplica" de un acuerdo viejo cuando el
// tribunal ya se había declarado incompetente) Candados antes de registrar un
// término nuevo:
//  1. Se cuenta desde la FECHA DEL ACUERDO leída del documento (o la de
//     publicación del boletín), NUNCA desde el día en que se subió el PDF.
//     Sin fecha: no se registra y se pregunta al abogado.
//  2. Si hay un acuerdo POSTERIOR en el expediente, no se registra.
//  3. Si el término ya pasó de sobra, no se registra.
//  4. La IA ve el estado actual del asunto (Informe ejecutivo + acuerdos) y no
//     propone nada si el trámite cambió o hay duda.
if ($hayIa) {
  try {
    $cands = [];
    foreach ($pdo->query("SELECT a.id, a.expediente_id, a.ia_resumen AS txt, COALESCE(a.ia_fecha_acuerdo, a.fecha_publicacion) AS f,
                                 'aviso' AS fuente, a.documento_id, d.nombre_archivo, d.categoria
                          FROM avisos_boletin a JOIN expedientes e ON e.id = a.expediente_id
                          LEFT JOIN expediente_documentos d ON d.id = a.documento_id
                          WHERE a.ia_resumen IS NOT NULL AND a.estado <> 'descartado' AND a.ia_terminos_revisado_en IS NULL
                            AND a.ia_analizado_en >= NOW() - INTERVAL 10 DAY AND e.concluido_manual = 0
                          ORDER BY a.ia_analizado_en LIMIT " . REVISOR_MAX_FALTANTES)->fetchAll() as $r) $cands[] = $r;
    foreach ($pdo->query("SELECT d.id, d.expediente_id, d.ia_resumen AS txt, d.ia_fecha_acuerdo AS f, 'documento' AS fuente,
                                 NULL AS documento_id, d.nombre_archivo, COALESCE(NULLIF(d.categoria, 'otro'), d.ia_categoria_sugerida) AS categoria
                          FROM expediente_documentos d JOIN expedientes e ON e.id = d.expediente_id
                          WHERE d.ia_resumen IS NOT NULL AND d.ia_terminos_revisado_en IS NULL
                            AND (d.categoria IN ('acuerdo','acuerdo_amparo') OR d.ia_categoria_sugerida IN ('acuerdo','acuerdo_amparo'))
                            AND d.ia_analizado_en >= NOW() - INTERVAL 10 DAY AND e.concluido_manual = 0
                            AND d.id NOT IN (SELECT documento_id FROM avisos_boletin WHERE documento_id IS NOT NULL)
                          ORDER BY d.ia_analizado_en LIMIT " . REVISOR_MAX_FALTANTES)->fetchAll() as $r) $cands[] = $r;

    foreach (array_slice($cands, 0, REVISOR_MAX_FALTANTES) as $a) {
        try {
            $eid = (int)$a['expediente_id'];
            $tabla = $a['fuente'] === 'aviso' ? 'avisos_boletin' : 'expediente_documentos';
            $marcarRevisado = fn() => $pdo->prepare("UPDATE $tabla SET ia_terminos_revisado_en = NOW() WHERE id = :id")->execute([':id' => $a['id']]);
            $fechaBase = $a['f'] ? substr((string)$a['f'], 0, 10) : null;
            if ($fechaBase && $fechaBase > $hoy) $fechaBase = null; // fecha futura = mal leída
            $nombreDoc = (string)($a['nombre_archivo'] ?? '');
            $etiquetaAcuerdo = $a['fuente'] === 'aviso'
                ? 'acuerdo/boletín' . ($fechaBase ? ' del ' . $fechaBase : '') . ($nombreDoc !== '' ? ' (' . $nombreDoc . ')' : '')
                : 'documento ' . $nombreDoc;

            // Candado 2: acuerdo posterior (sin gastar IA).
            $posterior = terminos_acuerdo_posterior($pdo, $eid, $a['fuente'], (int)$a['id'], $fechaBase,
                terminos_numero_acuerdo($nombreDoc), $a['documento_id'] ? (int)$a['documento_id'] : null, $a['categoria'] ?? null);
            if ($posterior !== null) {
                $log("faltantes: $etiquetaAcuerdo exp=$eid omitido, hay acuerdo posterior ($posterior)");
                $marcarRevisado();
                continue;
            }

            $exp = $pdo->prepare('SELECT representamos, exp, actor, resumen_ejecutivo FROM expedientes WHERE id = :id');
            $exp->execute([':id' => $eid]);
            $ex = $exp->fetch();
            $parte = ($ex['representamos'] ?? null) === 'demandada' ? 'demandada' : 'actora';
            $existentes = $pdo->prepare('SELECT descripcion FROM expediente_pendientes WHERE expediente_id = :e ORDER BY id DESC LIMIT 40');
            $existentes->execute([':e' => $eid]);
            $lista = $existentes->fetchAll(PDO::FETCH_COLUMN);
            foreach (terminos_por_desahogar($pdo, null, $hoy) as $t) if ($t['expediente_id'] === $eid && $t['origen'] === 'etapa') $lista[] = $t['que'];

            // Candado 4: estado actual del asunto para la IA.
            $ctx = [];
            $informe = trim((string)($ex['resumen_ejecutivo'] ?? ''));
            if ($informe !== '') {
                $j = json_decode($informe, true); // puede venir guardado como JSON
                if (is_array($j)) $informe = trim(implode(' ', array_filter(array_map(fn($v) => is_string($v) ? $v : '', $j))));
                if ($informe !== '') $ctx[] = 'Informe ejecutivo: ' . mb_substr($informe, 0, 1500);
            }
            $acs = [];
            $q = $pdo->prepare("SELECT id, documento_id, COALESCE(ia_fecha_acuerdo, fecha_publicacion) AS f, COALESCE(ia_resumen, resumen) AS txt
                                FROM avisos_boletin WHERE expediente_id = :e AND estado <> 'descartado'");
            $q->execute([':e' => $eid]);
            foreach ($q->fetchAll() as $r) {
                $esEste = ($a['fuente'] === 'aviso' && (int)$r['id'] === (int)$a['id']);
                $acs[] = ['f' => (string)($r['f'] ?? ''), 'txt' => trim((string)$r['txt']), 'este' => $esEste, 'doc' => (int)($r['documento_id'] ?? 0)];
            }
            $q = $pdo->prepare("SELECT id, nombre_archivo, ia_fecha_acuerdo AS f, ia_resumen AS txt FROM expediente_documentos
                                WHERE expediente_id = :e AND ia_resumen IS NOT NULL
                                  AND (categoria IN ('acuerdo','acuerdo_amparo') OR ia_categoria_sugerida IN ('acuerdo','acuerdo_amparo'))");
            $q->execute([':e' => $eid]);
            $docsEnAvisos = array_filter(array_column($acs, 'doc'));
            foreach ($q->fetchAll() as $r) {
                if (in_array((int)$r['id'], $docsEnAvisos, true)) continue; // ya va como acuerdo/boletín
                $esEste = ($a['fuente'] === 'documento' && (int)$r['id'] === (int)$a['id']);
                $acs[] = ['f' => (string)($r['f'] ?? ''), 'txt' => 'Archivo "' . $r['nombre_archivo'] . '". ' . trim((string)$r['txt']), 'este' => $esEste, 'doc' => 0];
            }
            usort($acs, fn($x, $y) => strcmp($x['f'] ?: '0000', $y['f'] ?: '0000'));
            $acs = array_slice($acs, -12);
            if ($acs) {
                $ctx[] = "Acuerdos del expediente (del más viejo al más reciente):\n" . implode("\n", array_map(
                    fn($x) => '- ' . ($x['f'] ?: 'fecha desconocida') . ($x['este'] ? ' [ESTE ES EL QUE REVISAS]' : '') . ': ' . mb_substr($x['txt'], 0, 400), $acs));
            }

            $prompt = terminos_prompt_faltantes((string)$a['txt'], $parte, $lista, implode("\n\n", $ctx));
            $raw = terminos_ia_llamar($prompt['system'], $prompt['user'], 'faltantes', 600);
            if ($raw === null) continue; // error de la IA: se reintenta mañana
            $c['faltantes_revisados']++;
            foreach (terminos_validar_faltantes($raw, (string)$a['txt']) as $nt) {
                // Candado 1: sin fecha del acuerdo no se registra; se pregunta al abogado (una vez).
                if (!$fechaBase) {
                    $clave = 'terminofecha_' . substr(md5($a['fuente'] . $a['id'] . '|' . $nt['para'] . '|' . $nt['dias']), 0, 24);
                    $ya = $pdo->prepare('SELECT 1 FROM supervisor_preguntas WHERE expediente_id = :e AND clave = :k');
                    $ya->execute([':e' => $eid, ':k' => $clave]);
                    if ($ya->fetch()) continue;
                    $pregunta = 'El ' . $etiquetaAcuerdo . ' dice: "' . mb_substr($nt['cita'], 0, 250) . '" (' . $nt['dias'] . ' días '
                        . ($nt['tipo'] === 'naturales' ? 'naturales' : 'hábiles') . ' para: ' . mb_substr($nt['para'], 0, 120) . '). '
                        . 'No encontré la FECHA de ese acuerdo, así que NO lo registré como término. Si sigue corriendo, regístralo en '
                        . 'Pendientes con la fecha del acuerdo; si ya pasó o ya no aplica, contesta "ya no aplica".';
                    $pdo->prepare('INSERT INTO supervisor_preguntas (expediente_id, clave, etapa_key, pregunta) VALUES (:e, :k, :et, :p)')
                        ->execute([':e' => $eid, ':k' => $clave, ':et' => 'termino', ':p' => $pregunta]);
                    $pid = (int)$pdo->lastInsertId();
                    $avisar($eid, '🧑‍⚖️ ¿Término sin fecha?', 'Exp. ' . ($ex['exp'] ?? $eid) . ': ' . $pregunta, '/sistema/?pregunta=' . $pid, false);
                    $log("faltantes: $etiquetaAcuerdo exp=$eid sin fecha del acuerdo -> pregunta al abogado");
                    $c['preguntas']++;
                    continue;
                }
                // Candado 3: término que ya pasó de sobra.
                if (terminos_acuerdo_ya_paso($fechaBase, $nt['dias'], $hoy)) {
                    $log("faltantes: $etiquetaAcuerdo exp=$eid término de {$nt['dias']} días ya pasó, no se registra");
                    continue;
                }
                // No duplicar: mismo número de días con inicio a 7 días o menos de distancia.
                $dup = $pdo->prepare('SELECT COUNT(*) FROM expediente_pendientes WHERE expediente_id = :e AND dias = :d
                                      AND fecha_inicio BETWEEN DATE_SUB(:f1, INTERVAL 7 DAY) AND DATE_ADD(:f2, INTERVAL 7 DAY)');
                $dup->execute([':e' => $eid, ':d' => $nt['dias'], ':f1' => $fechaBase, ':f2' => $fechaBase]);
                if ((int)$dup->fetchColumn() > 0) continue;
                $fuente = $a['fuente'] === 'aviso' ? 'acuerdo/boletín del ' . $fechaBase : ('documento ' . $nombreDoc);
                $desc = terminos_descripcion_faltante($nt['para'], $nt['dias'], $nt['tipo'], $fechaBase, $fuente);
                $orden = (int)$pdo->query('SELECT COALESCE(MAX(orden),0)+1 FROM expediente_pendientes WHERE expediente_id = ' . $eid)->fetchColumn();
                $pdo->prepare('INSERT INTO expediente_pendientes (expediente_id, descripcion, fecha_inicio, dias, tipo, cumplido, orden)
                               VALUES (:e, :d, :f, :n, :t, 0, :o)')
                    ->execute([':e' => $eid, ':d' => $desc, ':f' => $fechaBase, ':n' => $nt['dias'], ':t' => $nt['tipo'], ':o' => $orden]);
                log_historial($pdo, $eid, $usuarioLog, 'pendiente_ia', null, $desc . ' -- cita: "' . $nt['cita'] . '"');
                $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $eid]);
                $avisar($eid, 'Exp. ' . ($ex['exp'] ?? $eid) . ' -- término nuevo detectado',
                    'NUEVO TÉRMINO: ' . $nt['para'] . ', ' . $nt['dias'] . ' días desde el acuerdo del ' . date('d/m/Y', strtotime($fechaBase)) . '. Revísalo en Términos por desahogar.');
                $c['terminos_agregados']++;
            }
            $marcarRevisado();
        } catch (\Throwable $e) {
            $c['errores']++; $log('ERROR faltantes ' . $a['fuente'] . '=' . $a['id'] . ': ' . $e->getMessage());
        }
    }
  } catch (\Throwable $e) {
    // Ej. falta correr la migración 078 o 079: los demás pasos siguen funcionando.
    $c['errores']++; $log('ERROR faltantes (¿falta la migración 078 o 079?): ' . $e->getMessage());
    echo "AVISO: no se pudieron revisar acuerdos nuevos (¿falta correr el SQL 078 o 079?).\n";
  }
}

// ---------------------------------------------------------------- B) Cierres
$marcar = function (array $t, string $motivo) use ($pdo, $usuarioLog, $avisar) {
    $pdo->prepare('UPDATE expediente_pendientes SET cumplido = 1, ia_revisado_en = NOW() WHERE id = :id')->execute([':id' => $t['pendiente_id']]);
    log_historial($pdo, $t['expediente_id'], $usuarioLog, 'pendiente_ia', $t['pendiente_desc'], 'Marcado CUMPLIDO automáticamente: ' . $motivo);
    $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $t['expediente_id']]);
    $avisar($t['expediente_id'], 'Exp. ' . ($t['exp'] ?: $t['expediente_id']) . ' -- término marcado cumplido por la IA',
        mb_substr($t['que'], 0, 120) . ' -- Prueba: ' . mb_substr($motivo, 0, 300) . ' Si NO se presentó, desmárcalo en Pendientes.');
};

if ($hayIa) {
    foreach (terminos_por_desahogar($pdo, null, $hoy) as $t) {
        try {
            if ($t['origen'] !== 'pendiente' || !$t['pendiente_id'] || $t['restantes'] > TERMINOS_AVISO_HABILES) continue;
            if ($c['consultas_cierre'] >= REVISOR_MAX_CIERRES) break;
            $eid = $t['expediente_id'];
            $desc = (string)$t['pendiente_desc'];
            $inicio = substr((string)$t['pendiente_inicio'], 0, 10);
            $desdeEvidencia = $t['pendiente_tipo'] === 'fecha_fija' ? date('Y-m-d', strtotime($inicio . ' -30 days')) : $inicio;

            // 1) Regla de etapa: solo sugiere; la IA confirma.
            $et = [];
            $q = $pdo->prepare('SELECT etapa_key, fecha FROM expediente_etapas WHERE expediente_id = :e');
            $q->execute([':e' => $eid]);
            foreach ($q->fetchAll() as $r) $et[$r['etapa_key']] = $r;
            $porEtapa = terminos_cierre_por_etapa($desc, $desdeEvidencia, $et);
            // (29 nov 2026) Una etapa que llenó la IA no basta para cerrar: se busca prueba en documentos (paso 2).
            if ($porEtapa && terminos_etapa_la_lleno_ia($pdo, $eid, strtok($porEtapa, ' '))) {
                $log("cierre: exp=$eid etapa $porEtapa la llenó la IA, no sirve sola como prueba; se busca en documentos");
                $porEtapa = null;
            }
            if ($porEtapa) {
                $etapaKey = strtok($porEtapa, ' ');
                $etapaTexto = '"' . (ETAPA_LABELS[$etapaKey] ?? $etapaKey) . '" con fecha ' . substr($porEtapa, strlen($etapaKey) + 2, 10);
                $p = terminos_prompt_confirmar_etapa($desc, $etapaTexto);
                $c['consultas_cierre']++;
                if (terminos_confirmacion_ok(terminos_ia_llamar($p['system'], $p['user'], 'confirmar_etapa', 50))) {
                    $marcar($t, 'la etapa ' . $etapaTexto . ' ya está capturada (confirmado por la IA).');
                    $c['cerrados']++;
                    continue;
                }
            }

            // 2) Prueba en documentos, acuerdos posteriores y respuestas del abogado.
            $evid = []; $ultima = ''; $docsOrigen = [];
            $q = $pdo->prepare("SELECT id, nombre_archivo, categoria, ia_resumen, DATE(creado_en) AS f, creado_en FROM expediente_documentos
                                WHERE expediente_id = :e AND DATE(creado_en) >= :d ORDER BY creado_en");
            $q->execute([':e' => $eid, ':d' => $desdeEvidencia]);
            foreach ($q->fetchAll() as $r) {
                if ($r['nombre_archivo'] !== '' && mb_stripos($desc, mb_substr((string)$r['nombre_archivo'], 0, 100)) !== false) { $docsOrigen[] = (int)$r['id']; continue; }
                $textoDoc = 'Archivo "' . $r['nombre_archivo'] . '". ' . trim((string)$r['ia_resumen']);
                if ($r['categoria'] === 'promocion' && str_starts_with((string)$r['nombre_archivo'], 'Promocion')) {
                    // (30 nov 2026) Promoción bajada por el robot: cuenta su fecha de PRESENTACIÓN, no la
                    // de subida (el robot baja también las viejas). Una presentada antes del término no
                    // prueba nada; sin resumen de la IA todavía, tampoco. (Una promoción que subió el
                    // abogado a mano se trata como cualquier documento.)
                    $pres = promocion_fecha_presentacion((string)$r['nombre_archivo']);
                    if ($pres === null || $pres < $desdeEvidencia || trim((string)$r['ia_resumen']) === '') continue;
                    $r['f'] = $pres;
                    $textoDoc = (str_contains((string)$r['nombre_archivo'], '_acordada_')
                        ? 'Promoción que el Tribunal acordó el ' . $pres . ' (según el Buzón CDMX). '
                        : 'Promoción presentada ante el Tribunal el ' . $pres . ' (según el Portal). ') . trim((string)$r['ia_resumen']);
                }
                $evid[] = ['id' => 'D' . $r['id'], 'fecha' => $r['f'], 'nombre' => $r['nombre_archivo'],
                           'texto' => $textoDoc];
                $ultima = max($ultima, (string)$r['creado_en']);
            }
            $q = $pdo->prepare("SELECT id, documento_id, COALESCE(ia_resumen, resumen) AS txt, fecha_publicacion, creado_en FROM avisos_boletin
                                WHERE expediente_id = :e AND estado <> 'descartado' AND COALESCE(fecha_publicacion, DATE(creado_en)) >= :d
                                ORDER BY creado_en");
            $q->execute([':e' => $eid, ':d' => $desdeEvidencia]);
            foreach ($q->fetchAll() as $r) {
                if ($r['documento_id'] && in_array((int)$r['documento_id'], $docsOrigen, true)) continue;
                if ($r['fecha_publicacion'] && mb_stripos($desc, 'acuerdo/boletín del ' . (string)$r['fecha_publicacion']) !== false) continue; // el acuerdo que dio el término
                $evid[] = ['id' => 'A' . $r['id'], 'fecha' => (string)($r['fecha_publicacion'] ?: substr((string)$r['creado_en'], 0, 10)),
                           'nombre' => 'acuerdo/boletín', 'texto' => 'Acuerdo: ' . trim((string)$r['txt'])];
                $ultima = max($ultima, (string)$r['creado_en']);
            }
            $q = $pdo->prepare("SELECT id, respuesta, DATE(respondido_en) AS f, respondido_en FROM supervisor_preguntas
                                WHERE expediente_id = :e AND clave = :k AND respuesta IS NOT NULL");
            $q->execute([':e' => $eid, ':k' => terminos_clave($t)]);
            foreach ($q->fetchAll() as $r) {
                $evid[] = ['id' => 'R' . $r['id'], 'fecha' => (string)$r['f'], 'nombre' => 'respuesta del abogado',
                           'texto' => 'Respuesta del abogado: ' . trim((string)$r['respuesta'])];
                $ultima = max($ultima, (string)$r['respondido_en']);
            }
            if (!$evid) continue;
            if ($t['pendiente_ia_revisado_en'] && $ultima <= $t['pendiente_ia_revisado_en']) continue; // nada nuevo
            $evid = array_slice($evid, -12);

            $p = terminos_prompt_ia($desc, $inicio, $evid);
            $c['consultas_cierre']++;
            $raw = terminos_ia_llamar($p['system'], $p['user'], 'cierre', 300);
            if ($raw === null) continue; // error: se reintenta mañana
            $ok = terminos_validar_respuesta_ia($raw, $evid);
            if ($ok) {
                $marcar($t, 'la IA encontró la prueba en ' . $ok['nombre'] . ' (' . $ok['fecha'] . '): "' . $ok['cita'] . '".');
                $c['cerrados']++;
            } else {
                $pdo->prepare('UPDATE expediente_pendientes SET ia_revisado_en = NOW() WHERE id = :id')->execute([':id' => $t['pendiente_id']]);
            }
        } catch (\Throwable $e) {
            $c['errores']++; $log('ERROR cierre exp=' . $t['expediente_id'] . ': ' . $e->getMessage());
        }
    }
}

// ---------------------------------------------------------------- C) Preguntas
$abiertos = terminos_por_desahogar($pdo, null, $hoy, null, 100000); // sin límite de antigüedad, para D)
$clavesAbiertas = [];
foreach ($abiertos as $t) {
    $clave = terminos_clave($t);
    $clavesAbiertas[$clave] = true;
    if ($t['restantes'] >= 0 || $t['restantes'] < -TERMINOS_DIAS_VENCIDO_VISIBLE) continue;
    if (!in_array($t['origen'], ['pendiente', 'etapa', 'amparo'], true)) continue;
    try {
        $ya = $pdo->prepare('SELECT 1 FROM supervisor_preguntas WHERE expediente_id = :e AND clave = :k');
        $ya->execute([':e' => $t['expediente_id'], ':k' => $clave]);
        if ($ya->fetch()) continue;
        $pregunta = 'El término "' . mb_substr($t['que'], 0, 200) . '" venció el ' . date('d/m/Y', strtotime($t['vence']))
            . ' y el sistema no encontró prueba de que se presentó. ¿Ya se presentó? Si sí, dime la fecha'
            . ($t['origen'] === 'pendiente' ? ' (o márcalo como Cumplido en Pendientes)' : '') . '; si no, ¿qué pasó?';
        // etapa_key: la etapa que lo cumple (así la respuesta con fecha se aplica sola); "termino" si no hay etapa.
        $etapaKey = $t['origen'] === 'etapa' ? (string)$t['etapa_cumple'] : 'termino';
        $pdo->prepare('INSERT INTO supervisor_preguntas (expediente_id, clave, etapa_key, pregunta) VALUES (:e, :k, :et, :p)')
            ->execute([':e' => $t['expediente_id'], ':k' => $clave, ':et' => $etapaKey, ':p' => $pregunta]);
        $pid = (int)$pdo->lastInsertId();
        $avisar($t['expediente_id'], '🧑‍⚖️ Término vencido sin prueba', 'Exp. ' . ($t['exp'] ?: $t['expediente_id']) . ': ' . $pregunta,
            '/sistema/?pregunta=' . $pid, false);
        $c['preguntas']++;
    } catch (\Throwable $e) {
        $c['errores']++; $log('ERROR pregunta exp=' . $t['expediente_id'] . ': ' . $e->getMessage());
    }
}

// ---------------------------------------------------------------- D) Preguntas ya resueltas
foreach ($pdo->query("SELECT id, clave FROM supervisor_preguntas WHERE clave LIKE 'termino\\_%' AND estado = 'pendiente'")->fetchAll() as $p) {
    if (isset($clavesAbiertas[$p['clave']])) continue;
    $pdo->prepare("UPDATE supervisor_preguntas SET estado = 'respondida', respuesta = :r, respondido_en = NOW() WHERE id = :id")
        ->execute([':r' => '(Se cerró sola: el término ya no está pendiente en el sistema.)', ':id' => $p['id']]);
    $c['preguntas_cerradas']++;
}

echo "Acuerdos revisados: {$c['faltantes_revisados']}. Términos nuevos agregados: {$c['terminos_agregados']}. "
    . "Cerrados (con prueba): {$c['cerrados']}. Consultas de cierre: {$c['consultas_cierre']}. "
    . "Preguntas nuevas al abogado: {$c['preguntas']}. Preguntas cerradas solas: {$c['preguntas_cerradas']}. Errores: {$c['errores']}.\n";
