<?php
declare(strict_types=1);

// (1 dic 2026, pedido del Lic.) Resumen diario de acuerdos: los acuerdos cuya FECHA DE PUBLICACIÓN O DE
// DICTADO es el día indicado (no la fecha en que el robot los bajó: así los acuerdos viejos con los que los
// robots se ponen al día no se cuentan como "de hoy"). Fuentes:
//  1) avisos_boletin (robots CDMX/Federal/Edomex correo y capturas a mano), no descartados, con
//     fecha_publicacion o ia_fecha_acuerdo = ese día;
//  2) Documentos categoría "acuerdo" que no vienen de un aviso (robot del Tribunal Electrónico de Edomex),
//     con ia_fecha_acuerdo o "_dictado_DD-MM-AAAA_" en el nombre = ese día.
// Lo usan el panel del Tablero (acuerdos_dia_list.php) y el aviso al celular de las 8:00
// (cron_acuerdos_del_dia.php), así los dos muestran exactamente lo mismo.

const ACUERDOS_DIA_FUENTE = [
    'cdmx_local' => 'Boletín CDMX',
    'edomex_local' => 'Edomex',
    'federal_laboral' => 'Federal',
    'otro' => 'Captura',
];

/**
 * @return array<int, array<string, mixed>> acuerdos de ese día; si $usuarioId no es null, solo de sus expedientes
 *         (abogado 1 o abogado 2).
 */
function acuerdos_del_dia(PDO $pdo, string $fecha, ?int $usuarioId = null): array
{
    $filtroA = $usuarioId ? ' AND (e.abogado_id = :ua1 OR e.abogado_id_2 = :ua2)' : '';
    $sqlA = "SELECT a.id, a.expediente_id, a.fuente, a.fecha_publicacion, a.ia_fecha_acuerdo, a.documento_id,
                    COALESCE(NULLIF(a.ia_resumen, ''), a.resumen) AS resumen, a.estado,
                    e.exp, e.actor, e.demandado, e.abogado_id, e.abogado_id_2, u.nombre AS abogado
             FROM avisos_boletin a
             JOIN expedientes e ON e.id = a.expediente_id
             LEFT JOIN usuarios u ON u.id = e.abogado_id
             WHERE a.estado <> 'descartado' AND (a.fecha_publicacion = :f1 OR a.ia_fecha_acuerdo = :f2) $filtroA
             ORDER BY e.exp";
    $st = $pdo->prepare($sqlA);
    $p = [':f1' => $fecha, ':f2' => $fecha];
    if ($usuarioId) { $p[':ua1'] = $usuarioId; $p[':ua2'] = $usuarioId; }
    $st->execute($p);
    $out = [];
    $docsDeAvisos = [];
    foreach ($st->fetchAll() as $r) {
        if ($r['documento_id']) $docsDeAvisos[(int)$r['documento_id']] = true;
        $out[] = [
            'tipo' => 'aviso',
            'id' => (int)$r['id'],
            'expediente_id' => (int)$r['expediente_id'],
            'exp' => $r['exp'], 'actor' => $r['actor'], 'demandado' => $r['demandado'],
            'abogado_id' => (int)$r['abogado_id'], 'abogado_id_2' => (int)($r['abogado_id_2'] ?? 0), 'abogado' => $r['abogado'],
            'fuente' => ACUERDOS_DIA_FUENTE[$r['fuente']] ?? $r['fuente'],
            'fecha' => $fecha,
            'resumen' => trim((string)$r['resumen']),
            'documento_id' => $r['documento_id'] ? (int)$r['documento_id'] : null,
            'revisado' => $r['estado'] === 'revisado',
        ];
    }

    $dictado = '%_dictado_' . date('d-m-Y', strtotime($fecha)) . '_%';
    $filtroD = $usuarioId ? ' AND (e.abogado_id = :ud1 OR e.abogado_id_2 = :ud2)' : '';
    $sqlD = "SELECT d.id, d.expediente_id, d.nombre_archivo, d.ia_resumen,
                    e.exp, e.actor, e.demandado, e.abogado_id, e.abogado_id_2, u.nombre AS abogado
             FROM expediente_documentos d
             JOIN expedientes e ON e.id = d.expediente_id
             LEFT JOIN usuarios u ON u.id = e.abogado_id
             WHERE d.categoria = 'acuerdo' AND (d.ia_fecha_acuerdo = :f3 OR d.nombre_archivo LIKE :dic) $filtroD
             ORDER BY e.exp, d.id";
    $st = $pdo->prepare($sqlD);
    $p = [':f3' => $fecha, ':dic' => $dictado];
    if ($usuarioId) { $p[':ud1'] = $usuarioId; $p[':ud2'] = $usuarioId; }
    $st->execute($p);
    $vistos = [];
    foreach ($st->fetchAll() as $r) {
        if (isset($docsDeAvisos[(int)$r['id']])) continue; // ya salió como aviso
        // Un acuerdo con varios archivos ("_doc_2_de_3_") se cuenta una sola vez.
        $base = preg_replace('/_doc_\d+_de_\d+_/', '_', (string)$r['nombre_archivo']);
        $k = $r['expediente_id'] . '|' . $base;
        if (isset($vistos[$k])) continue;
        $vistos[$k] = true;
        $out[] = [
            'tipo' => 'documento',
            'id' => (int)$r['id'],
            'expediente_id' => (int)$r['expediente_id'],
            'exp' => $r['exp'], 'actor' => $r['actor'], 'demandado' => $r['demandado'],
            'abogado_id' => (int)$r['abogado_id'], 'abogado_id_2' => (int)($r['abogado_id_2'] ?? 0), 'abogado' => $r['abogado'],
            'fuente' => stripos((string)$r['nombre_archivo'], 'EDOMEX') !== false ? 'Tribunal Electrónico Edomex' : 'Documento',
            'fecha' => $fecha,
            'resumen' => trim((string)($r['ia_resumen'] ?? '')) ?: 'Acuerdo ' . $r['nombre_archivo'] . ' (aún sin resumen de la IA).',
            'documento_id' => (int)$r['id'],
            'revisado' => false,
        ];
    }
    usort($out, fn($a, $b) => strnatcmp((string)$a['exp'], (string)$b['exp']));
    return $out;
}

/** Línea corta para el aviso al celular. */
function acuerdos_dia_linea(array $a): string
{
    $res = preg_replace('/\s+/', ' ', (string)$a['resumen']);
    if (mb_strlen($res) > 140) $res = mb_substr($res, 0, 137) . '...';
    return '📄 Exp. ' . ($a['exp'] ?: $a['expediente_id']) . ' ' . $a['actor'] . ' (' . $a['fuente'] . '): ' . $res;
}
