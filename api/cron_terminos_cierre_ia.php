<?php
declare(strict_types=1);

// Cron diario (Ferozo -> Tareas programadas, 6:50 am, antes del aviso de
// las 7:15). Cierra solo los términos de "Términos por desahogar" que ya se
// cumplieron (decisión del Lic., 28 nov 2026). Solo pendientes vencidos o que
// vencen en 2 días hábiles o menos.
// 1) Gratis: si la etapa que corresponde ya está capturada (ej. "firma de la
//    demanda" y ya hay "Demanda presentada").
// 2) IA barata (Haiku), solo si hay documentos/acuerdos posteriores a la fecha
//    del término y alguno es nuevo desde la última revisión. Usa los
//    resúmenes que la IA ya hizo (no relee PDF). Solo cierra con una cita
//    literal que el código verifica. Sin prueba, el término sigue abierto.
// Todo queda en "Actividad de la IA" (expediente_historial, usuario NULL).

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/terminos_helpers.php';
// La llave de la IA vive en anthropic_credentials.php (solo en el servidor). Sin
// ella el paso 1 (etapas, gratis) sigue funcionando y el paso 2 se salta.
if (file_exists(__DIR__ . '/anthropic_credentials.php')) require_once __DIR__ . '/anthropic_credentials.php';
$hayIa = defined('ANTHROPIC_API_KEY');

const CIERRE_IA_MAX_LLAMADAS = 25;          // tope diario de llamadas a la IA
const CIERRE_IA_MODELO = 'claude-haiku-4-5-20251001';

$pdo = db();
$hoy = date('Y-m-d');
$usuarioLog = ['id' => null, 'nombre' => 'IA (control de términos)'];
$cerradosEtapa = 0; $cerradosIa = 0; $llamadas = 0; $sinEvidencia = 0;

$marcar = function (array $t, string $motivo) use ($pdo, $usuarioLog) {
    $pdo->prepare('UPDATE expediente_pendientes SET cumplido = 1, ia_revisado_en = NOW() WHERE id = :id')->execute([':id' => $t['pendiente_id']]);
    log_historial($pdo, $t['expediente_id'], $usuarioLog, 'pendiente_ia', $t['pendiente_desc'], 'Marcado CUMPLIDO automáticamente: ' . $motivo);
    $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $t['expediente_id']]);
};

$errores = 0;
foreach (terminos_por_desahogar($pdo, null, $hoy) as $t) {
  try {
    if ($t['origen'] !== 'pendiente' || !$t['pendiente_id'] || $t['restantes'] > TERMINOS_AVISO_HABILES) continue;
    $eid = $t['expediente_id'];
    $inicio = substr((string)$t['pendiente_inicio'], 0, 10);
    // Un término de fecha fija (ej. "firma de demanda" el día X) se pudo cumplir antes de ese día.
    $desdeEvidencia = $t['pendiente_tipo'] === 'fecha_fija'
        ? date('Y-m-d', strtotime($inicio . ' -30 days')) : $inicio;

    // 1) Etapas (gratis)
    $et = [];
    $q = $pdo->prepare('SELECT etapa_key, fecha FROM expediente_etapas WHERE expediente_id = :e');
    $q->execute([':e' => $eid]);
    foreach ($q->fetchAll() as $r) $et[$r['etapa_key']] = $r;
    $porEtapa = terminos_cierre_por_etapa((string)$t['pendiente_desc'], $desdeEvidencia, $et);
    if ($porEtapa) { $marcar($t, 'la etapa ' . $porEtapa . ' ya está capturada.'); $cerradosEtapa++; continue; }

    // 2) IA, solo con evidencia posterior
    $evid = [];
    $q = $pdo->prepare("SELECT id, nombre_archivo, ia_resumen, DATE(creado_en) AS f, creado_en FROM expediente_documentos
                        WHERE expediente_id = :e AND DATE(creado_en) >= :d ORDER BY creado_en");
    $q->execute([':e' => $eid, ':d' => $desdeEvidencia]);
    $ultima = '';
    $docsOrigen = [];
    foreach ($q->fetchAll() as $r) {
        // Nunca usar como prueba el mismo documento que dio el término (su nombre va en la descripción).
        if ($r['nombre_archivo'] !== '' && mb_stripos((string)$t['pendiente_desc'], (string)$r['nombre_archivo']) !== false) {
            $docsOrigen[] = (int)$r['id'];
            continue;
        }
        $evid[] = ['id' => 'D' . $r['id'], 'fecha' => $r['f'], 'nombre' => $r['nombre_archivo'],
                   'texto' => 'Archivo "' . $r['nombre_archivo'] . '". ' . trim((string)$r['ia_resumen'])];
        $ultima = max($ultima, (string)$r['creado_en']);
    }
    $q = $pdo->prepare("SELECT id, documento_id, COALESCE(ia_resumen, resumen) AS txt, fecha_publicacion, creado_en FROM avisos_boletin
                        WHERE expediente_id = :e AND estado <> 'descartado' AND COALESCE(fecha_publicacion, DATE(creado_en)) >= :d
                        ORDER BY creado_en");
    $q->execute([':e' => $eid, ':d' => $desdeEvidencia]);
    foreach ($q->fetchAll() as $r) {
        if ($r['documento_id'] && in_array((int)$r['documento_id'], $docsOrigen, true)) continue; // el acuerdo que dio el término
        $evid[] = ['id' => 'A' . $r['id'], 'fecha' => (string)($r['fecha_publicacion'] ?: substr((string)$r['creado_en'], 0, 10)),
                   'nombre' => 'acuerdo/boletín', 'texto' => 'Acuerdo: ' . trim((string)$r['txt'])];
        $ultima = max($ultima, (string)$r['creado_en']);
    }
    if (!$evid) { $sinEvidencia++; continue; }
    if (!$hayIa) continue;
    if ($t['pendiente_ia_revisado_en'] && $ultima <= $t['pendiente_ia_revisado_en']) continue; // nada nuevo desde la última vez
    if ($llamadas >= CIERRE_IA_MAX_LLAMADAS) break;
    $evid = array_slice($evid, -12); // los 12 más recientes, para no inflar el costo

    $prompt = terminos_prompt_ia((string)$t['pendiente_desc'], $inicio, $evid);
    $llamadas++;
    $ch = curl_init('https://api.anthropic.com/v1/messages');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_TIMEOUT => 30,
        CURLOPT_HTTPHEADER => ['x-api-key: ' . ANTHROPIC_API_KEY, 'anthropic-version: 2023-06-01', 'content-type: application/json'],
        CURLOPT_POSTFIELDS => json_encode([
            'model' => CIERRE_IA_MODELO, 'max_tokens' => 200,
            'system' => $prompt['system'],
            'messages' => [['role' => 'user', 'content' => $prompt['user']]],
        ], JSON_UNESCAPED_UNICODE),
    ]);
    $raw = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $data = ($raw !== false && $status === 200) ? json_decode($raw, true) : null;
    $u = $data['usage'] ?? [];
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [terminos_cierre] exp=$eid pend={$t['pendiente_id']} status=$status"
        . ' input=' . ($u['input_tokens'] ?? 0) . ' output=' . ($u['output_tokens'] ?? 0) . "\n", FILE_APPEND);
    if (!$data) continue; // error: se reintenta mañana (no se marca revisado)

    $texto = '';
    foreach (($data['content'] ?? []) as $b) if (($b['type'] ?? '') === 'text') $texto .= $b['text'];
    $ok = terminos_validar_respuesta_ia($texto, $evid);
    if ($ok) {
        $marcar($t, 'la IA encontró la prueba en ' . $ok['nombre'] . ' (' . $ok['fecha'] . '): "' . $ok['cita'] . '".');
        $cerradosIa++;
    } else {
        $pdo->prepare('UPDATE expediente_pendientes SET ia_revisado_en = NOW() WHERE id = :id')->execute([':id' => $t['pendiente_id']]);
    }
  } catch (\Throwable $e) {
    // Un expediente con un problema no detiene la revisión de los demás.
    $errores++;
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [terminos_cierre] ERROR exp={$t['expediente_id']}: " . $e->getMessage() . "\n", FILE_APPEND);
  }
}

if (!$hayIa) echo "AVISO: falta api/anthropic_credentials.php, solo se revisaron etapas.\n";
echo "Cerrados por etapa: $cerradosEtapa. Cerrados por IA: $cerradosIa. Consultas a la IA: $llamadas. Sin documentos posteriores: $sinEvidencia. Errores: $errores.\n";
