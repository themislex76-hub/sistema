<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
$user = require_login();
$pdo = db();
$isAdmin = $user['rol'] === 'administrador';

$where = $isAdmin ? '1=1' : '(e.abogado_id = :uid1 OR e.abogado_id_2 = :uid2)';
$sql = "SELECT e.*, u.nombre AS abogado_nombre, u2.nombre AS abogado_2_nombre
        FROM expedientes e
        LEFT JOIN usuarios u ON u.id = e.abogado_id
        LEFT JOIN usuarios u2 ON u2.id = e.abogado_id_2
        WHERE $where
        ORDER BY e.id ASC";
$stmt = $pdo->prepare($sql);
if (!$isAdmin) $stmt->execute([':uid1' => $user['id'], ':uid2' => $user['id']]);
else $stmt->execute();
$expedientesRows = $stmt->fetchAll();

$ids = array_map(fn($r) => (int)$r['id'], $expedientesRows);

$etapasByCase = [];
$pagosByCase = [];
$prestacionesExtraByCase = [];
$pendientesByCase = [];
$notasByCase = [];
$historialByCase = [];
$ultimoAcuerdoByCase = [];
$iaByCase = [];

if ($ids) {
    $in = implode(',', array_fill(0, count($ids), '?'));

    $q = $pdo->prepare("SELECT * FROM expediente_etapas WHERE expediente_id IN ($in)");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $etapasByCase[$r['expediente_id']][$r['etapa_key']] = [
            'fecha' => $r['fecha'],
            'hora' => $r['hora'],
            'fecha_programada' => $r['fecha_programada'],
            'resultado' => $r['resultado'],
        ];
    }

    $q = $pdo->prepare("SELECT * FROM expediente_pagos WHERE expediente_id IN ($in) ORDER BY orden ASC, id ASC");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $pagosByCase[$r['expediente_id']][] = [
            'id' => (int)$r['id'],
            'fecha' => $r['fecha'],
            'hora' => $r['hora'] ?? null,
            'monto' => $r['monto'] !== null ? (float)$r['monto'] : null,
            'cobrado' => (bool)$r['cobrado'],
            'fecha_cobro' => $r['fecha_cobro'],
            'socio_liquidado' => (bool)$r['socio_liquidado'],
        ];
    }

    $q = $pdo->prepare("SELECT * FROM expediente_prestaciones_extra WHERE expediente_id IN ($in) ORDER BY orden ASC, id ASC");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $prestacionesExtraByCase[$r['expediente_id']][] = [
            'id' => (int)$r['id'],
            'concepto' => $r['concepto'],
            'monto' => $r['monto'] !== null ? (float)$r['monto'] : null,
        ];
    }

    $q = $pdo->prepare("SELECT * FROM expediente_pendientes WHERE expediente_id IN ($in) ORDER BY orden ASC, id ASC");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $pendientesByCase[$r['expediente_id']][] = [
            'id' => (int)$r['id'],
            'descripcion' => $r['descripcion'],
            'fecha_inicio' => $r['fecha_inicio'],
            'hora' => $r['hora'] ?? null,
            'dias' => $r['dias'],
            'tipo' => $r['tipo'],
            'cumplido' => (bool)$r['cumplido'],
        ];
    }

    // Fecha del último acuerdo (29 nov 2026): cuenta como "movimiento" real del
    // asunto para el aviso de "sin movimiento" (fechaUltimaActividad() en app.js).
    // Boletín no descartado (fecha del acuerdo o de publicación) y documentos de
    // acuerdo (fecha del acuerdo o, si no la tiene, el día que se subió).
    $q = $pdo->prepare("SELECT expediente_id, MAX(COALESCE(ia_fecha_acuerdo, fecha_publicacion)) AS f
                        FROM avisos_boletin WHERE expediente_id IN ($in) AND estado <> 'descartado' GROUP BY expediente_id");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        if ($r['f']) $ultimoAcuerdoByCase[$r['expediente_id']] = substr((string)$r['f'], 0, 10);
    }
    $q = $pdo->prepare("SELECT expediente_id, MAX(COALESCE(ia_fecha_acuerdo, DATE(creado_en))) AS f
                        FROM expediente_documentos WHERE expediente_id IN ($in)
                          AND (categoria IN ('acuerdo','acuerdo_amparo') OR ia_categoria_sugerida IN ('acuerdo','acuerdo_amparo'))
                        GROUP BY expediente_id");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $f = $r['f'] ? substr((string)$r['f'], 0, 10) : '';
        if ($f !== '' && $f > ($ultimoAcuerdoByCase[$r['expediente_id']] ?? '')) $ultimoAcuerdoByCase[$r['expediente_id']] = $f;
    }

    $q = $pdo->prepare("SELECT * FROM expediente_notas WHERE expediente_id IN ($in) ORDER BY creado_en ASC, id ASC");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $notasByCase[$r['expediente_id']][] = [
            'fecha' => $r['creado_en'],
            'usuario' => $r['usuario_nombre'],
            'texto' => $r['texto'],
        ];
    }

    // (6-dic-2026) Etiquetas del botón "Recientes": creado con IA / datos llenados por IA.
    // Se calcula para todos (el historial completo solo lo ve el Administrador).
    $q = $pdo->prepare("SELECT expediente_id,
            MAX(campo = 'expediente' AND despues LIKE 'Expediente creado con IA%') AS alta_ia,
            MAX(usuario_nombre = 'IA (datos del expediente)' AND campo NOT LIKE 'dato\\_ia\\_%') AS datos_ia
        FROM expediente_historial
        WHERE expediente_id IN ($in)
          AND (campo = 'expediente' OR usuario_nombre = 'IA (datos del expediente)')
        GROUP BY expediente_id");
    $q->execute($ids);
    foreach ($q->fetchAll() as $r) {
        $iaByCase[(int)$r['expediente_id']] = ['alta' => (bool)$r['alta_ia'], 'datos' => (bool)$r['datos_ia']];
    }

    if ($isAdmin) {
        $q = $pdo->prepare("SELECT * FROM expediente_historial WHERE expediente_id IN ($in) ORDER BY creado_en ASC, id ASC");
        $q->execute($ids);
        foreach ($q->fetchAll() as $r) {
            $historialByCase[$r['expediente_id']][] = [
                'ts' => $r['creado_en'],
                'usuario' => $r['usuario_nombre'],
                'campo' => $r['campo'],
                'antes' => $r['antes'],
                'despues' => $r['despues'],
            ];
        }
    }
}

$expedientes = [];
foreach ($expedientesRows as $r) {
    $id = (int)$r['id'];
    $case = cast_numeric_fields($r);
    unset($case['abogado_nombre'], $case['abogado_2_nombre']);
    $case['id'] = $id;
    $case['abogado'] = $r['abogado_nombre'];
    $case['abogado_id'] = $r['abogado_id'] !== null ? (int)$r['abogado_id'] : null;
    $case['abogado_2'] = $r['abogado_2_nombre'];
    $case['abogado_id_2'] = $r['abogado_id_2'] !== null ? (int)$r['abogado_id_2'] : null;

    $case['meta'] = [
        'notas' => $r['notas_internas'] ?? '',
        'cobro_pendiente' => (bool)$r['cobro_pendiente'],
        'concluido_manual' => (bool)$r['concluido_manual'],
        'amparo_activo' => (bool)$r['amparo_activo'],
        'amparo_presentado' => (bool)$r['amparo_presentado'],
        'amparo_fecha_notif' => $r['amparo_fecha_notif'] ?? '',
        'amparo_tribunal' => $r['amparo_tribunal'] ?? '',
        'amparo_expediente' => $r['amparo_expediente'] ?? '',
        'amparo_notas' => $r['amparo_notas'] ?? '',
        'amparo_instancias' => amparo_instancias_decodificar($r['amparo_instancias'] ?? null, $r),
        'creado_en' => $r['creado_en'] ?? '',
        'alta_ia' => $iaByCase[$id]['alta'] ?? false,
        'datos_ia' => $iaByCase[$id]['datos'] ?? false,
        'convenio_manual' => [
            'activo' => (bool)$r['convenio_activo'],
            'monto' => $r['convenio_monto'] !== null ? (float)$r['convenio_monto'] : '',
            'fecha_pago' => $r['convenio_fecha_pago'] ?? '',
        ],
        'etapas' => $etapasByCase[$id] ?? new stdClass(),
        'pagos' => $pagosByCase[$id] ?? [],
        'prestaciones_extra' => $prestacionesExtraByCase[$id] ?? [],
        'pendientes' => $pendientesByCase[$id] ?? [],
        'notas_bitacora' => $notasByCase[$id] ?? [],
        'historial' => $historialByCase[$id] ?? [],
        'ultimo_acuerdo_fecha' => $ultimoAcuerdoByCase[$id] ?? '',
    ];

    // Estas columnas ya viven aparte en meta.*; no duplicarlas en el nivel superior.
    foreach (['notas_internas','cobro_pendiente','concluido_manual','amparo_activo','amparo_presentado',
              'amparo_fecha_notif','amparo_tribunal','amparo_expediente','amparo_notas','amparo_instancias','convenio_activo','convenio_monto','convenio_fecha_pago',
              'codigo_acceso','portal_intentos_fallidos','portal_bloqueado_hasta','creado_en','actualizado_en'] as $k) {
        unset($case[$k]);
    }

    $expedientes[] = $case;
}

$equipoStmt = $pdo->query('SELECT id, nombre, rol FROM usuarios WHERE activo = 1 ORDER BY nombre ASC');
$equipo = [];
foreach ($equipoStmt->fetchAll() as $r) {
    $equipo[] = ['id' => (int)$r['id'], 'nombre' => $r['nombre'], 'rol' => $r['rol']];
}

respond([
    'expedientes' => $expedientes,
    'equipo' => $equipo,
]);
