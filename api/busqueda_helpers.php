<?php
declare(strict_types=1);
require_once __DIR__ . '/terminos_helpers.php';

// Búsqueda con IA en Expedientes (29 nov 2026, decisión del Lic.): además de
// los datos capturados (que arma el frontend), la IA recibe de cada
// expediente lo que el sistema YA tiene guardado, en versión corta:
//  - Términos por desahogar y audiencias (la MISMA lista de terminos_helpers:
//    las fechas de vencimiento salen de ahí, la IA nunca calcula plazos).
//  - Otras fechas agendadas (fecha_programada de etapas).
//  - Acción sugerida y urgencia del Informe ejecutivo (no el informe entero).
//  - Resumen IA del último acuerdo (aviso de boletín no descartado o documento
//    de acuerdo). Nunca lee los PDF.
//  - Preguntas al abogado pendientes.
// Todo en una línea por expediente para que el costo no se dispare.

const BUSQUEDA_MAX_RESUMEN_ACUERDO = 350;
const BUSQUEDA_MAX_ACCION = 220;

function busqueda_recortar(?string $t, int $max): string
{
    $t = trim(preg_replace('/\s+/u', ' ', (string)$t));
    if (mb_strlen($t) <= $max) return $t;
    return rtrim(mb_substr($t, 0, $max - 1)) . '…';
}

/** Ids (de los recibidos) a los que el usuario tiene acceso. */
function busqueda_ids_permitidos(PDO $pdo, array $user, array $ids): array
{
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), fn($i) => $i > 0)));
    if (!$ids) return [];
    $in = implode(',', $ids);
    if (($user['rol'] ?? '') === 'administrador') {
        $rows = $pdo->query("SELECT id FROM expedientes WHERE id IN ($in)")->fetchAll();
    } else {
        $st = $pdo->prepare("SELECT id FROM expedientes WHERE id IN ($in) AND (abogado_id = :u1 OR abogado_id_2 = :u2)");
        $st->execute([':u1' => (int)$user['id'], ':u2' => (int)$user['id']]);
        $rows = $st->fetchAll();
    }
    return array_map(fn($r) => (int)$r['id'], $rows);
}

/**
 * Texto extra por expediente: [id => "Términos: ... | Agendado: ... | ..."].
 * $terminos = salida de terminos_por_desahogar() (se pasa para poder probar).
 */
function busqueda_contexto_extra(PDO $pdo, array $ids, array $terminos, ?string $hoy = null): array
{
    $hoy = $hoy ?? date('Y-m-d');
    if (!$ids) return [];
    $in = implode(',', array_map('intval', $ids));
    $partes = [];
    $add = function (int $id, string $txt) use (&$partes) { if ($txt !== '') $partes[$id][] = $txt; };

    // 1. Términos y audiencias (lista oficial de "Términos por desahogar").
    $porExp = [];
    $audiencias = [];
    foreach ($terminos as $t) {
        $eid = (int)$t['expediente_id'];
        if (!in_array($eid, $ids, true)) continue;
        $r = (int)$t['restantes'];
        $rest = $r < 0 ? 'VENCIDO hace ' . (-$r) . ' día(s) hábil(es)'
              : ($r === 0 ? 'vence HOY' : "quedan $r día(s) hábil(es)");
        $esAud = ($t['origen'] ?? '') === 'audiencia';
        $linea = busqueda_recortar((string)$t['que'], 120) . ($esAud ? ' — fecha ' : ' — vence ') . $t['vence']
            . (!empty($t['hora']) ? ' ' . $t['hora'] : '') . " ($rest)";
        if ($esAud) $audiencias[$eid][] = $linea;
        else $porExp[$eid][] = $linea;
    }
    foreach ($porExp as $eid => $l) $add($eid, 'Términos abiertos: ' . implode('; ', $l));
    foreach ($audiencias as $eid => $l) $add($eid, 'Audiencias agendadas: ' . implode('; ', $l));

    // 2. Otras fechas agendadas (etapas con fecha_programada futura que no son audiencias de la lista).
    $claveAud = array_keys(TERMINOS_AUDIENCIAS);
    $st = $pdo->query("SELECT expediente_id, etapa_key, fecha_programada, hora FROM expediente_etapas
                       WHERE expediente_id IN ($in) AND fecha IS NULL AND fecha_programada IS NOT NULL
                       ORDER BY fecha_programada");
    $agenda = [];
    foreach ($st->fetchAll() as $r) {
        $f = substr((string)$r['fecha_programada'], 0, 10);
        if ($f < $hoy || in_array($r['etapa_key'], $claveAud, true)) continue;
        $agenda[(int)$r['expediente_id']][] = str_replace('_', ' ', (string)$r['etapa_key']) . ' ' . $f
            . (!empty($r['hora']) ? ' ' . substr((string)$r['hora'], 0, 5) : '');
    }
    foreach ($agenda as $eid => $l) $add($eid, 'Otras fechas agendadas: ' . implode('; ', $l));

    // 3. Informe ejecutivo: solo acción sugerida y urgencia.
    foreach ($pdo->query("SELECT id, accion_sugerida_ia, urgencia_ia, resumen_ejecutivo_generado_en
                          FROM expedientes WHERE id IN ($in)")->fetchAll() as $r) {
        if (empty($r['accion_sugerida_ia'])) continue;
        $add((int)$r['id'], 'Acción sugerida (Informe ejecutivo'
            . (!empty($r['resumen_ejecutivo_generado_en']) ? ' del ' . substr((string)$r['resumen_ejecutivo_generado_en'], 0, 10) : '')
            . (!empty($r['urgencia_ia']) ? ', urgencia ' . $r['urgencia_ia'] : '') . '): '
            . busqueda_recortar((string)$r['accion_sugerida_ia'], BUSQUEDA_MAX_ACCION));
    }

    // 4. Último acuerdo con resumen de la IA (boletín no descartado o documento de acuerdo).
    $ultimo = [];
    $considerar = function (int $eid, ?string $f, ?string $txt, string $origen) use (&$ultimo) {
        if (trim((string)$txt) === '') return;
        $f = $f ? substr($f, 0, 10) : '';
        if (!isset($ultimo[$eid]) || $f > $ultimo[$eid]['f']) $ultimo[$eid] = ['f' => $f, 'txt' => $txt, 'origen' => $origen];
    };
    foreach ($pdo->query("SELECT expediente_id, COALESCE(ia_fecha_acuerdo, fecha_publicacion) AS f, ia_resumen
                          FROM avisos_boletin
                          WHERE expediente_id IN ($in) AND estado <> 'descartado' AND ia_resumen IS NOT NULL")->fetchAll() as $r) {
        $considerar((int)$r['expediente_id'], $r['f'], $r['ia_resumen'], 'boletín');
    }
    foreach ($pdo->query("SELECT expediente_id, COALESCE(ia_fecha_acuerdo, DATE(creado_en)) AS f, ia_resumen
                          FROM expediente_documentos
                          WHERE expediente_id IN ($in) AND ia_resumen IS NOT NULL
                            AND (categoria IN ('acuerdo','acuerdo_amparo') OR ia_categoria_sugerida IN ('acuerdo','acuerdo_amparo'))")->fetchAll() as $r) {
        $considerar((int)$r['expediente_id'], $r['f'], $r['ia_resumen'], 'documento');
    }
    foreach ($ultimo as $eid => $u) {
        $add($eid, 'Último acuerdo' . ($u['f'] !== '' ? ' (' . $u['f'] . ')' : '') . ': '
            . busqueda_recortar((string)$u['txt'], BUSQUEDA_MAX_RESUMEN_ACUERDO));
    }

    // 5. Preguntas al abogado sin contestar.
    foreach ($pdo->query("SELECT expediente_id, COUNT(*) AS n FROM supervisor_preguntas
                          WHERE expediente_id IN ($in) AND estado = 'pendiente' GROUP BY expediente_id")->fetchAll() as $r) {
        $add((int)$r['expediente_id'], 'Preguntas al abogado sin contestar: ' . (int)$r['n']);
    }

    $out = [];
    foreach ($partes as $eid => $l) $out[$eid] = implode(' | ', $l);
    return $out;
}
