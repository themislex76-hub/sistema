<?php
declare(strict_types=1);

// Carga el expediente y verifica que el usuario actual pueda verlo/editarlo
// (admin: cualquiera; abogado: solo el suyo). Se usa en TODOS los endpoints
// de escritura para que la autorización real viva en el servidor.
function guard_expediente_access(PDO $pdo, array $user, int $id): array
{
    $stmt = $pdo->prepare('SELECT * FROM expedientes WHERE id = :id');
    $stmt->execute([':id' => $id]);
    $row = $stmt->fetch();
    if (!$row) fail('Expediente no encontrado.', 404);
    if ($user['rol'] !== 'administrador'
        && (int)$row['abogado_id'] !== (int)$user['id']
        && (int)($row['abogado_id_2'] ?? 0) !== (int)$user['id']) {
        fail('No tienes acceso a este expediente.', 403);
    }
    return $row;
}

// La indemnización constitucional, la prima de antigüedad, las vacaciones
// proporcionales, la prima vacacional y el aguinaldo proporcional YA NO se
// capturan a mano: el frontend los calcula (ver computeLiquidacion() en
// app.js) a partir de fecha_ingreso, fecha_baja, salario_diario/sdi y el
// salario mínimo vigente (tabla configuracion, clave salario_minimo_diario).
// Los 4 campos siguientes SÍ se siguen capturando a mano porque no se
// pueden derivar solo de esos datos (aguinaldo pactado por contrato,
// salarios devengados pendientes, vacaciones de años anteriores).
const EDITABLE_CAMPOS = [
    'tipo_asunto','tipo_demanda','representamos','actor','curp','telefono','correo','demandado','giro_empresa','dom_demandado','puesto',
    'fecha_ingreso','fecha_baja','salario_mensual','salario_diario','sdi','instancia','junta',
    'tribunal','exp','status','quien_despidio','puesto_despidio','hora_despido','testigos',
    'dom_testigos','ultima_nota','aguinaldo_dias_pactados','dias_salarios_devengados',
    'fecha_desde_salarios_devengados','dias_vacaciones_anteriores_reclamados',
    'prima_vacacional_pct_pactada',
    // Jornada y horas extra (para la demanda) -- ver mergeTags()/calcularJornada() en app.js.
    'hora_entrada','hora_salida','comida_inicio','comida_fin','dias_laborados','dias_laborados_num','tipo_jornada',
    // Rescisión Art. 51 y Prima de antigüedad (ver "Otras plantillas de escritos").
    // banco1/2/3_{nombre,cuenta} se quitaron del todo (11 nov 2026, pedido
    // explícito del usuario) -- las columnas siguen en la base (datos
    // viejos, si los había, no se borraron) pero ya no son editables aquí.
    'rescision_fraccion','rescision_motivo_breve','fecha_rescision','hecho_causa_narrativa',
    'periodo_vacaciones_anterior','periodo_vacaciones_actual',
    'inspeccion_extremos_texto',
    'monto_prima_antiguedad','fecha_solicitud_interna','hora_solicitud_interna','folio_solicitud_interna',
    'funcionario_rh_nombre','funcionario_rh_puesto','numero_oficio_respuesta','fecha_oficio_respuesta',
    'director_firma_nombre','coordinador_archivo_nombre','gerente_gestion_nombre','folio_fiscal_cfdi',
    'periodo_recibo_desde','periodo_recibo_hasta','salario_quincenal_num','rfc_emisor_demandado',
    'fecha_hoja_servicios','numero_documento_fump','fecha_documento_fump',
    'fecha_desde_incumplimiento','persona_responsable_incumplimiento',
    // (6-dic-2026, decisión del Lic.) Datos iniciales que manda el cliente (migración 085);
    // la IA los llena sola desde la demanda, el texto del cliente, INE, CURP e IMSS.
    'firmo_renuncia','domicilio_actor','numero_ine','estado_civil','relato_hechos',
    'nss','semanas_cotizadas','salario_imss','fecha_alta_imss','patron_imss',
];

const ETAPA_KEYS = [
    'conciliacion_prejudicial','conciliacion_solicitada','conciliacion_primer_citatorio','conciliacion_segundo_citatorio',
    'conciliacion_convenio','constancia_no_conciliacion','demanda_presentada','prevencion','demanda_admitida',
    'emplazamiento','contestacion_recibida','objeciones_replica','contrarreplica',
    'manifestaciones_3dias','audiencia_preliminar','audiencia_juicio','sentencia','amparo_directo',
    // (7-dic-2026, decisión del Lic., caso 427/2024): el asunto sigue después del amparo.
    'amparo_resuelto','ejecucion',
];

// Confirmado real (10 nov 2026): la auditoría integral con IA llenó una
// vez "Objeciones y réplica del actor" con una fecha ANTERIOR a
// "Contestación de demanda recibida" -- imposible, porque esa etapa por
// ley (Art. 873-B LFT) solo puede pasar DESPUÉS de que se reciba la
// contestación. La IA sí vio una fecha real en el contexto, pero la
// atribuyó a la etapa equivocada. Esta función es el candado que faltaba
// en los mecanismos que llenan una etapa sola (acuerdos de boletín,
// documentos subidos, respuesta del abogado al supervisor, auditoría
// integral): ETAPA_KEYS ya trae el orden real del trámite, así que basta
// comparar la fecha nueva contra las de las demás etapas YA registradas
// -- si una etapa ANTERIOR en el orden tiene una fecha más tardía, o una
// POSTERIOR tiene una más temprana, algo está mal y no se aplica.
function etapa_fecha_es_consistente(string $etapaKey, string $fecha, array $etapas): bool
{
    $idx = array_search($etapaKey, ETAPA_KEYS, true);
    if ($idx === false) return true; // clave desconocida -- no es este candado el que debe atraparlo

    // Bug real (26 nov 2026): este candado solo comparaba contra la fecha
    // CELEBRADA de las demás etapas -- cron_leer_google_calendar.php es el
    // único de los 5 mecanismos que llena fecha_programada (agendada), no
    // fecha, así que un citatorio podía quedar agendado DESPUÉS del que por
    // ley debe seguirlo (ej. "primer citatorio" agendado para el 04/dic,
    // "segundo citatorio" agendado para el 02/dic, antes) sin que nada lo
    // atrapara. Ahora, si una etapa no tiene celebrada todavía, su fecha
    // agendada sirve como la mejor fecha conocida de esa etapa para esta
    // comparación de orden -- la celebrada (hecho confirmado) sigue
    // ganando sobre la agendada (compromiso a futuro) cuando hay ambas.
    $porKey = [];
    foreach ($etapas as $e) {
        if (empty($e['etapa_key']) || isset($porKey[$e['etapa_key']])) continue;
        if (!empty($e['fecha']) && $e['fecha'] !== '0000-00-00') {
            $porKey[$e['etapa_key']] = $e['fecha'];
        } elseif (!empty($e['fecha_programada']) && $e['fecha_programada'] !== '0000-00-00') {
            $porKey[$e['etapa_key']] = $e['fecha_programada'];
        }
    }
    foreach (ETAPA_KEYS as $i => $key) {
        if (!isset($porKey[$key])) continue;
        $otraFecha = $porKey[$key];
        if ($i < $idx && $otraFecha > $fecha) return false;
        if ($i > $idx && $otraFecha < $fecha) return false;
    }
    return true;
}

// Candado nuevo (12 nov 2026): confirmado real que `ia_auditar_expediente()`
// (con Haiku) ignoró la instrucción explícita de "nunca calcular un plazo" y
// reportó "Contestación de demanda recibida" con la fecha de VENCIMIENTO de
// los 15 días para contestar (calculada a partir del emplazamiento), no una
// fecha donde el documento confirme que la contestación de verdad se
// recibió -- y por separado atribuyó a "Conciliación prejudicial" la fecha
// del DESPIDO (un evento distinto, no la conciliación en sí). El candado de
// orden cronológico (`etapa_fecha_es_consistente()`) no atrapa ninguno de
// los 2 porque ambas fechas sí quedaban en orden válido. Este candado es un
// respaldo heurístico sobre el texto del MOTIVO que la IA da para
// justificar la fecha -- si el motivo delata que la fecha salió de un
// cálculo de plazo o de un evento distinto al que se está llenando, se
// rechaza en vez de aplicarse a ciegas. No reemplaza la instrucción del
// prompt (que ya pedía esto) -- es la verificación de que de verdad se
// cumplió.
function motivo_sugiere_fecha_calculada(string $motivo): bool
{
    $m = mb_strtolower($motivo, 'UTF-8');
    $patrones = [
        'vence', 'vencimiento', 'venciendo', 'plazo de', 'concediéndole',
        'concediendole', 'concede', 'días para contestar', 'dias para contestar',
        'término de', 'termino de', 'a partir del', 'a partir de la notificación',
        'lo que da', 'contados a partir', 'días hábiles para', 'dias habiles para',
    ];
    foreach ($patrones as $p) {
        if (mb_strpos($m, $p) !== false) return true;
    }
    return false;
}

// Confirmado real (19 nov 2026): un acuerdo real señaló la audiencia
// preliminar para una fecha FUTURA (11 de enero de 2027) y un mecanismo
// automático la guardó en "fecha" (Fecha en que se celebró) -- imposible,
// una fecha futura nunca es una confirmación de que algo YA ocurrió. Los
// mecanismos que llenan una etapa sola a partir de un acuerdo/documento
// usan esta función como candado: si la fecha es futura, NUNCA se aplica
// a "fecha" -- si la etapa soporta "Fecha agendada"
// (ETAPA_CALENDARIO_KEYS en api/ia_helpers.php), se redirige ahí en vez
// (mismo campo/candado de "no sobrescribir una fecha agendada distinta
// ya capturada" que ya usa cron_leer_google_calendar.php); si no la
// soporta, se rechaza por completo y la etapa se queda libre/pendiente.
function etapa_fecha_es_futura(string $fecha): bool
{
    return $fecha > date('Y-m-d');
}

// Compartida por cron_analizar_acuerdos_ia.php y cron_analizar_documentos_ia.php
// (20 nov 2026) -- antes cada uno repetía esta misma lógica a mano (candado de
// "ya tiene fecha" + etapa_fecha_es_futura() + etapa_fecha_es_consistente() +
// log_historial + bump de actualizado_en). Se extrajo aquí para que un mismo
// documento pueda aplicar VARIAS etapas sin duplicar el bloque completo por
// cada una -- caso real: Exp. 463/2026 (Anel Yadira Hernández Zaragoza), una
// sola constancia del Secretario certificaba TANTO el emplazamiento como la
// contestación, cada una con su propia fecha, y el sistema solo alcanzaba a
// aplicar la primera. Devuelve true solo si de verdad se aplicó algo (y ya
// bumpeó actualizado_en); false si se rechazó o no había nada que hacer --
// nunca sobrescribe una fecha que la etapa ya tenía.
function ia_aplicar_etapa_sugerida(
    PDO $pdo, int $expedienteId, string $etapaKey, ?string $fechaMencionada,
    ?string $fechaRespaldo, array $etapas, array $usuarioLog, string $origenLog, ?string $cita = null,
    ?string $hora = null
): bool {
    // (2 dic 2026, caso 628/2026: el acuerdo decía "NUEVE HORAS CON TREINTA MINUTOS" y solo se guardó el día)
    // Hora HH:MM que fija el documento para una audiencia agendada; se guarda en "Hora agendada" (columna hora).
    if ($hora !== null && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $hora)) $hora = null;
    // (29 nov 2026) La cita del documento queda en el historial: así se ve de dónde sacó la IA cada etapa.
    if ($cita !== null && $cita !== '') $origenLog .= ' -- cita: "' . mb_substr($cita, 0, 200) . '"';
    foreach ($etapas as $e) {
        if ($e['etapa_key'] === $etapaKey && !empty($e['fecha']) && $e['fecha'] !== '0000-00-00') {
            return false; // ya tiene fecha -- nunca se sobrescribe
        }
    }

    $fechaEtapa = $fechaMencionada ?: $fechaRespaldo;
    if (!$fechaEtapa) return false;

    if (etapa_fecha_es_futura($fechaEtapa)) {
        if (!in_array($etapaKey, ETAPA_CALENDARIO_KEYS, true)) {
            log_historial(
                $pdo, $expedienteId, $usuarioLog,
                'auditoria_ia_rechazo_' . $etapaKey, null,
                "fecha futura $fechaEtapa ($origenLog) no se aplicó: esta etapa no tiene concepto de \"fecha agendada\", nunca se marca como celebrada con una fecha que todavía no llega -- se deja pendiente"
            );
            return false;
        }
        $yaProgramada = null;
        foreach ($etapas as $e) {
            if ($e['etapa_key'] === $etapaKey && !empty($e['fecha_programada']) && $e['fecha_programada'] !== '0000-00-00') {
                $yaProgramada = $e['fecha_programada'];
                break;
            }
        }
        if ($yaProgramada !== null && $yaProgramada !== $fechaEtapa) {
            log_historial(
                $pdo, $expedienteId, $usuarioLog,
                'auditoria_ia_rechazo_' . $etapaKey, null,
                "fecha agendada $fechaEtapa ($origenLog) no se aplicó: la etapa ya tenía una fecha agendada distinta ($yaProgramada) -- posible conflicto, requiere revisión"
            );
            return false;
        }
        // Hora: nunca se cambia una ya capturada; si el documento trae otra distinta, se anota para revisión.
        $horaActual = null;
        $hs = $pdo->prepare('SELECT hora FROM expediente_etapas WHERE expediente_id = :eid AND etapa_key = :key');
        $hs->execute([':eid' => $expedienteId, ':key' => $etapaKey]);
        $h = $hs->fetchColumn();
        if ($h) $horaActual = substr((string)$h, 0, 5);
        if ($yaProgramada === $fechaEtapa && ($hora === null || $horaActual !== null)) {
            if ($hora !== null && $horaActual !== $hora) {
                log_historial(
                    $pdo, $expedienteId, $usuarioLog,
                    'auditoria_ia_rechazo_' . $etapaKey, null,
                    "hora $hora ($origenLog) no se aplicó: la etapa ya tenía la hora $horaActual -- posible conflicto, requiere revisión"
                );
            }
            return false; // misma fecha y nada nuevo que agregar
        }
        $horaGuardar = $horaActual ?? $hora;
        $pdo->prepare(
            'INSERT INTO expediente_etapas (expediente_id, etapa_key, fecha_programada, hora)
             VALUES (:eid, :key, :fecha, :hora)
             ON DUPLICATE KEY UPDATE fecha_programada = VALUES(fecha_programada), hora = VALUES(hora)'
        )->execute([':eid' => $expedienteId, ':key' => $etapaKey, ':fecha' => $fechaEtapa, ':hora' => $horaGuardar]);
        log_historial(
            $pdo, $expedienteId, $usuarioLog,
            'etapa_' . $etapaKey, null, ($yaProgramada === $fechaEtapa ? "hora agendada: $hora" : "fecha agendada: $fechaEtapa"
                . ($horaGuardar ? " a las $horaGuardar" : '')) . " (llenado automático $origenLog)"
        );
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expedienteId]);
        return true;
    }

    if (!etapa_fecha_es_consistente($etapaKey, $fechaEtapa, $etapas)) {
        log_historial(
            $pdo, $expedienteId, $usuarioLog,
            'auditoria_ia_rechazo_' . $etapaKey, null,
            "fecha sugerida $fechaEtapa rechazada por romper el orden cronológico con otras etapas ya registradas"
        );
        return false;
    }

    $pdo->prepare(
        'INSERT INTO expediente_etapas (expediente_id, etapa_key, fecha)
         VALUES (:eid, :key, :fecha)
         ON DUPLICATE KEY UPDATE fecha = VALUES(fecha)'
    )->execute([':eid' => $expedienteId, ':key' => $etapaKey, ':fecha' => $fechaEtapa]);
    log_historial(
        $pdo, $expedienteId, $usuarioLog,
        'etapa_' . $etapaKey, null, "fecha: $fechaEtapa (llenado automático $origenLog)"
    );
    $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expedienteId]);
    return true;
}

// (29 nov 2026) Deja en el historial ("Actividad de la IA") cada etapa que la IA quiso marcar pero el
// candado ia_evento_cita_invalida() rechazó. No cambia ninguna etapa.
function ia_registrar_eventos_rechazados(PDO $pdo, int $expedienteId, array $rechazados, array $usuarioLog, string $origenLog): void
{
    foreach ($rechazados as $r) {
        $cita = trim((string)($r['cita'] ?? ''));
        log_historial(
            $pdo, $expedienteId, $usuarioLog,
            'auditoria_ia_rechazo_' . $r['etapa'], null,
            'no se marcó (' . $r['motivo'] . ') ' . $origenLog . ($cita !== '' ? ' -- cita: "' . mb_substr($cita, 0, 200) . '"' : '')
        );
    }
}

// (28 nov 2026, pedido del Lic.) Lo que un acuerdo FIJA a futuro (ver PARTE 4 de
// ia_analizar_acuerdo_boletin()): caso real Exp. 501/2026 -- el acuerdo dio a la
// actora 8 días para réplica (Art. 873-B) y señaló audiencia para el 25-ene-2027,
// y nada se agendó. Usada por cron_analizar_acuerdos_ia.php y
// cron_analizar_documentos_ia.php.
// - Audiencia de una etapa con "Fecha agendada" (ETAPA_CALENDARIO_KEYS): se agenda
//   ahí con ia_aplicar_etapa_sugerida() (mismos candados de siempre).
// - Cualquier otra audiencia/diligencia: pendiente de fecha fija en "Pendientes".
// - Término concedido a NUESTRA parte (expedientes.representamos; NULL = actora):
//   pendiente de N días contados desde la FECHA DEL ACUERDO, no desde la
//   notificación -- decisión del Lic.: sin la constancia de notificación no hay
//   certeza, así queda un colchón. El vencimiento lo calcula la Agenda como
//   cualquier pendiente (días hábiles e inhábiles capturados).
// - Push al abogado (y abogado 2) del expediente y a los administradores.
// Solo fechas futuras; nunca duplica un pendiente igual. Devuelve cuántas cosas agendó.
function ia_aplicar_agenda_y_terminos(
    PDO $pdo, array $expediente, array $resultado, ?string $fechaRespaldo,
    array $etapas, array $usuarioLog, string $origenLog, string $nombreDocumento
): int {
    $expId = (int)$expediente['id'];
    $nuestraParte = ($expediente['representamos'] ?? null) === 'demandada' ? 'demandada' : 'actora';
    $hoy = date('Y-m-d');
    $fmt = fn(string $f) => date('d/m/Y', strtotime($f));
    $avisos = [];

    // Mismo término/audiencia ya registrado (aunque venga de otro archivo del mismo
    // acuerdo, ej. el abogado lo subió a mano además del robot): misma fecha, mismos
    // días, mismo tipo y mismo prefijo ("Término:"/"Audiencia:") -- no se duplica.
    $existe = $pdo->prepare(
        'SELECT id FROM expediente_pendientes
         WHERE expediente_id = :eid AND fecha_inicio = :f AND tipo = :tipo
           AND COALESCE(dias, 0) = :dias AND descripcion LIKE :prefijo LIMIT 1'
    );
    $insertar = function (string $desc, string $fecha, ?int $dias, string $tipo, ?string $hora = null) use ($pdo, $expId, $existe): bool {
        $desc = mb_substr($desc, 0, 255, 'UTF-8');
        $prefijo = strtok($desc, ':') . ':%';
        $existe->bindValue(':eid', $expId, PDO::PARAM_INT);
        $existe->bindValue(':f', $fecha);
        $existe->bindValue(':tipo', $tipo);
        $existe->bindValue(':dias', (int)$dias, PDO::PARAM_INT);
        $existe->bindValue(':prefijo', $prefijo);
        $existe->execute();
        if ($existe->fetchColumn()) return false;
        $orden = (int)$pdo->query('SELECT COALESCE(MAX(orden),0)+1 FROM expediente_pendientes WHERE expediente_id = ' . $expId)->fetchColumn();
        $pdo->prepare(
            'INSERT INTO expediente_pendientes (expediente_id, descripcion, fecha_inicio, hora, dias, tipo, cumplido, orden)
             VALUES (:eid, :d, :f, :hora, :dias, :tipo, 0, :orden)'
        )->execute([':eid' => $expId, ':d' => $desc, ':f' => $fecha, ':hora' => hora_valida_o_null($hora), ':dias' => $dias, ':tipo' => $tipo, ':orden' => $orden]);
        return true;
    };

    foreach (($resultado['audiencias'] ?? []) as $a) {
        if ($a['fecha'] <= $hoy) continue; // solo lo que viene; nunca marca algo como celebrado
        $hora = $a['hora'] ? ' a las ' . $a['hora'] : '';
        if ($a['tipo'] !== 'otra' && in_array($a['tipo'], ETAPA_CALENDARIO_KEYS, true)) {
            if (ia_aplicar_etapa_sugerida($pdo, $expId, $a['tipo'], $a['fecha'], null, $etapas, $usuarioLog, $origenLog, null, $a['hora'])) {
                $avisos[] = (ETAPA_LABELS[$a['tipo']] ?? $a['tipo']) . ' agendada: ' . $fmt($a['fecha']) . $hora;
            }
            continue;
        }
        $desc = 'Audiencia: ' . ($a['descripcion'] !== '' ? $a['descripcion'] : 'señalada en acuerdo') . $hora . ' (' . $nombreDocumento . ')';
        // (3-dic-2026, decisión del Lic.) La hora solo si el acuerdo la dice (PARTE 4 del prompt); si no, queda solo el día.
        if ($insertar($desc, $a['fecha'], null, 'fecha_fija', $a['hora'] ?: null)) {
            log_historial($pdo, $expId, $usuarioLog, 'pendiente_ia', null, "$desc -- fecha " . $a['fecha'] . " (llenado automático $origenLog)");
            $avisos[] = $desc . ': ' . $fmt($a['fecha']);
        }
    }

    $fechaBase = $resultado['fecha_acuerdo'] ?? null;
    if (!$fechaBase || $fechaBase > $hoy) $fechaBase = $fechaRespaldo;
    foreach (($resultado['terminos'] ?? []) as $t) {
        if ($t['parte'] !== $nuestraParte && $t['parte'] !== 'ambas') continue;
        if (!$fechaBase) continue;
        // Acuerdo viejo (ej. el abogado sube hoy un documento de hace meses): ese
        // término ya pasó de sobra -- no se agenda ni se avisa como "nuevo". Filtro
        // holgado (2 días naturales por cada día del término + 7), no un cómputo.
        if (strtotime($fechaBase) + ($t['dias'] * 2 + 7) * 86400 < strtotime($hoy)) continue;
        $desc = 'Término: ' . $t['para'] . ' (' . $t['dias'] . ' días ' . ($t['tipo'] === 'naturales' ? 'naturales' : 'hábiles')
            . ', contados desde el acuerdo del ' . $fmt($fechaBase) . ' -- confirmar notificación) (' . $nombreDocumento . ')';
        if ($insertar($desc, $fechaBase, $t['dias'], $t['tipo'] === 'naturales' ? 'naturales' : 'habiles')) {
            log_historial($pdo, $expId, $usuarioLog, 'pendiente_ia', null, "$desc (llenado automático $origenLog)");
            $avisos[] = 'NUEVO TÉRMINO: ' . $t['para'] . ', ' . $t['dias'] . ' días desde el ' . $fmt($fechaBase) . '. Ver vencimiento en la Agenda.';
        }
    }

    if (!$avisos) return 0;
    $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expId]);

    require_once __DIR__ . '/push_helpers.php';
    $destinatarios = array_filter([(int)($expediente['abogado_id'] ?? 0), (int)($expediente['abogado_id_2'] ?? 0)]);
    foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $adminId) {
        $destinatarios[] = (int)$adminId;
    }
    $titulo = 'Exp. ' . ($expediente['exp'] ?: $expId) . ' -- ' . ($expediente['actor'] ?? '');
    foreach (array_unique($destinatarios) as $uid) {
        foreach ($avisos as $texto) push_enviar_a_usuario($pdo, $uid, $titulo, $texto, '/sistema/');
    }
    return count($avisos);
}

// Panel "Posibles irregularidades" (12 nov 2026) -- a diferencia de
// etapa_fecha_es_consistente() (que solo revisa una fecha NUEVA candidata
// contra las ya registradas, usada por los 5 mecanismos de llenado
// automático), esta función revisa TODAS las parejas de etapas YA
// registradas de un expediente entre sí -- detecta violaciones que
// entraron por captura MANUAL del abogado (ese candado nunca corre ahí,
// solo cuando la IA llena algo sola). Devuelve [etapa_key => motivo] --
// la clave es la etapa cuya fecha queda ANTES de lo que debería (la que
// tiene algo que "debió pasar antes" con una fecha más tardía).
function detectar_irregularidades_orden_cronologico(array $etapas): array
{
    // Ampliado (26 nov 2026, caso real: un citatorio de conciliación quedó
    // agendado DESPUÉS del que por ley debe seguirlo -- "primer citatorio"
    // agendado 04/dic, "segundo citatorio" agendado 02/dic) -- antes esta
    // función solo miraba `fecha` (celebrada). Se revisan 3 dimensiones por
    // separado y se unen los motivos (sin duplicar texto idéntico):
    // (1) celebradas entre sí -- la de siempre; (2) agendadas entre sí --
    // la que faltaba: si la etapa "primer citatorio" YA tiene celebrada,
    // una agendada vieja/huérfana que le haya quedado (de una
    // reprogramación, o de un match equivocado) queda ESCONDIDA si solo se
    // compara la "mejor fecha conocida" de cada etapa (la celebrada gana) --
    // por eso hace falta compararlas aparte, aunque la etapa ya tenga
    // celebrada; (3) combinada (celebrada si existe, si no agendada) --
    // para atrapar el caso cruzado: una etapa con SOLO agendada contra otra
    // con SOLO celebrada, que (1) y (2) por separado no verían (cada una
    // ignora al otro lado si no comparte el mismo tipo de fecha).
    $porKeyCelebrada = [];
    $porKeyAgendada = [];
    $porKeyCombinado = [];
    foreach ($etapas as $e) {
        $key = $e['etapa_key'] ?? '';
        if ($key === '') continue;
        $tieneCelebrada = !empty($e['fecha']) && $e['fecha'] !== '0000-00-00';
        $tieneAgendada = !empty($e['fecha_programada']) && $e['fecha_programada'] !== '0000-00-00';
        if ($tieneCelebrada && !isset($porKeyCelebrada[$key])) {
            $porKeyCelebrada[$key] = ['fecha' => $e['fecha'], 'sufijo' => ''];
        }
        if ($tieneAgendada && !isset($porKeyAgendada[$key])) {
            $porKeyAgendada[$key] = ['fecha' => $e['fecha_programada'], 'sufijo' => ' (agendada)'];
        }
        if (!isset($porKeyCombinado[$key])) {
            if ($tieneCelebrada) $porKeyCombinado[$key] = ['fecha' => $e['fecha'], 'sufijo' => ''];
            elseif ($tieneAgendada) $porKeyCombinado[$key] = ['fecha' => $e['fecha_programada'], 'sufijo' => ' (agendada)'];
        }
    }

    $labels = defined('ETAPA_LABELS') ? ETAPA_LABELS : [];
    $motivosPorKey = [];
    $barrer = function (array $porKey) use (&$motivosPorKey, $labels) {
        foreach (ETAPA_KEYS as $idx => $key) {
            if (!isset($porKey[$key])) continue;
            $fecha = $porKey[$key]['fecha'];
            $sufijo = $porKey[$key]['sufijo'];
            foreach (ETAPA_KEYS as $idxAnterior => $keyAnterior) {
                if ($idxAnterior >= $idx || !isset($porKey[$keyAnterior])) continue;
                $fechaAnterior = $porKey[$keyAnterior]['fecha'];
                $sufijoAnterior = $porKey[$keyAnterior]['sufijo'];
                if ($fechaAnterior > $fecha) {
                    $motivo = ($labels[$keyAnterior] ?? $keyAnterior) . "$sufijoAnterior ($fechaAnterior) es POSTERIOR a "
                        . ($labels[$key] ?? $key) . "$sufijo ($fecha), pero por el orden del trámite debería ser antes";
                    if (!isset($motivosPorKey[$key]) || !in_array($motivo, $motivosPorKey[$key], true)) {
                        $motivosPorKey[$key][] = $motivo;
                    }
                }
            }
        }
    };
    $barrer($porKeyCelebrada);
    $barrer($porKeyAgendada);
    $barrer($porKeyCombinado);

    $resultado = [];
    foreach ($motivosPorKey as $key => $motivos) $resultado[$key] = implode('; ', $motivos);
    return $resultado;
}

// Texto corto para el historial de cambios (log_historial) cuando se
// guarda una etapa -- null si la etapa quedó vacía (para que
// log_historial no registre nada en ese caso, ya trae su propio guard de
// "antes === despues").
function etapa_texto_resumen(?array $r): ?string
{
    if (!$r) return null;
    $partes = [];
    if (!empty($r['fecha'])) $partes[] = 'fecha: ' . $r['fecha'];
    if (!empty($r['hora'])) $partes[] = 'hora: ' . $r['hora'];
    if (!empty($r['fecha_programada'])) $partes[] = 'programada: ' . $r['fecha_programada'];
    if (!empty($r['resultado'])) $partes[] = 'resultado: ' . $r['resultado'];
    return $partes ? implode(', ', $partes) : null;
}

// Columnas DECIMAL de MySQL: PDO siempre las entrega como string (para no
// perder precisión), pero el frontend hace aritmética/.toFixed() esperando
// números reales. Hay que convertirlas antes de mandarlas como JSON.
const CAMPOS_NUMERICOS_EXPEDIENTE = [
    'salario_mensual','salario_diario','sdi','antiguedad_anios',
    'indemnizacion_90','indemnizacion_60','prima_antiguedad','vacaciones_dias','vacaciones_monto',
    'prima_vacacional','aguinaldo_dias','aguinaldo_monto','total_90','total_60','honorario_90','honorario_60',
    'convenio_monto','aguinaldo_dias_pactados','dias_salarios_devengados','dias_vacaciones_anteriores_reclamados',
    'prima_vacacional_pct_pactada','monto_prima_antiguedad','salario_quincenal_num',
];

function cast_numeric_fields(array $row): array
{
    foreach (CAMPOS_NUMERICOS_EXPEDIENTE as $k) {
        if (array_key_exists($k, $row) && $row[$k] !== null) $row[$k] = (float)$row[$k];
    }
    return $row;
}

// ----------------------------------------------------------------------------
// Gestión documental por expediente. Los archivos viven en disco, fuera del
// alcance HTTP directo (data/.htaccess tiene "Require all denied"); solo se
// sirven a través de documentos_descargar.php, que valida sesión y permisos.
// ----------------------------------------------------------------------------
const CATEGORIA_DOCUMENTO_KEYS = ['constancia_no_conciliacion', 'demanda', 'contestacion', 'pruebas', 'actas', 'convenio', 'acuerdo', 'acuerdo_amparo', 'promocion', 'datos_cliente', 'otro'];

const EXTENSION_DOCUMENTO_PERMITIDA = ['pdf', 'jpg', 'jpeg', 'png', 'doc', 'docx', 'xls', 'xlsx', 'txt'];

// Tipos que el navegador puede mostrar solo, sin descargar (PDF, imágenes y
// texto plano -- este último es lo que sube el robot de CDMX, que no tiene
// un PDF que descargar, solo el texto ya recortado del boletín).
// Word/Excel no se pueden visualizar así — siempre se descargan.
const EXTENSION_VISUALIZABLE_INLINE = ['pdf', 'jpg', 'jpeg', 'png', 'txt'];

function documentos_dir(int $expedienteId): string
{
    $dir = __DIR__ . '/../data/documentos/' . $expedienteId;
    if (!is_dir($dir)) mkdir($dir, 0755, true);
    return $dir;
}

/**
 * (3-dic-2026, decisión del Lic.: hora opcional en pagos y pendientes) "9:30", "09:30" o "09:30:00" -> "09:30:00";
 * vacío o inválido -> null (queda solo el día; nunca se inventa una hora).
 */
function hora_valida_o_null($hora): ?string
{
    if (!is_string($hora) || !preg_match('/^(\d{1,2}):(\d{2})(?::\d{2})?$/', trim($hora), $m)) return null;
    $h = (int)$m[1];
    $min = (int)$m[2];
    if ($h > 23 || $min > 59) return null;
    return sprintf('%02d:%02d:00', $h, $min);
}

// ---------------------------------------------------------------------------
// Instancias del amparo (6-dic-2026, decisión del Lic.): hasta 5 renglones en
// la pestaña Amparo (amparo directo, adhesivo, indirecto, revisión, queja,
// reclamación, amparo directo en revisión ante la SCJN...). Se guardan como
// JSON en expedientes.amparo_instancias (migración 086). El renglón 1 se
// copia también a amparo_tribunal / amparo_expediente para que lo demás del
// sistema siga igual. Plazo (días hábiles desde el día siguiente a la fecha de
// notificación capturada, mismo método que el amparo directo):
//   indirecto 15 (Art. 17 LA), adhesivo 15 (Art. 181 LA), revisión y amparo
//   directo en revisión 10 (Art. 86 LA), queja 5 y queja contra suspensión de
//   plano o provisional 2 (Art. 98 LA), reclamación 3 (Art. 104 LA).
//   El amparo directo usa la fecha de notificación de la sentencia de arriba.
// Mantener igual que AMPARO_INSTANCIA_TIPOS en assets/app.js.
const AMPARO_INSTANCIAS_MAX = 5;
const AMPARO_INSTANCIA_TIPOS = [
    'amparo_directo'      => ['Amparo directo', 0, ''],
    'amparo_adhesivo'     => ['Amparo adhesivo', 15, 'Art. 181 Ley de Amparo'],
    'amparo_indirecto'    => ['Amparo indirecto', 15, 'Art. 17 Ley de Amparo'],
    'revision'            => ['Recurso de revisión', 10, 'Art. 86 Ley de Amparo'],
    'adr'                 => ['Amparo directo en revisión (SCJN)', 10, 'Art. 86 Ley de Amparo'],
    'queja'               => ['Recurso de queja', 5, 'Art. 98 Ley de Amparo'],
    'queja_suspension'    => ['Queja contra suspensión de plano o provisional', 2, 'Art. 98, fracc. I, Ley de Amparo'],
    'reclamacion'         => ['Recurso de reclamación', 3, 'Art. 104 Ley de Amparo'],
    'otro'                => ['Otro', 0, ''],
];

// $fila = renglón de expedientes (para tomar el amparo viejo si aún no hay instancias).
function amparo_instancias_decodificar($json, ?array $fila = null): array
{
    $arr = ($json === null || $json === '') ? null : json_decode((string)$json, true);
    if (is_array($arr)) return amparo_instancias_normalizar($arr);
    if ($fila && (trim((string)($fila['amparo_expediente'] ?? '')) !== '' || trim((string)($fila['amparo_tribunal'] ?? '')) !== '')) {
        return amparo_instancias_normalizar([[
            'tipo' => 'amparo_directo',
            'organo' => $fila['amparo_tribunal'] ?? '',
            'expediente' => $fila['amparo_expediente'] ?? '',
        ]]);
    }
    return [];
}

function amparo_fecha_o_vacio($v): string
{
    $v = trim((string)$v);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : '';
}

// Limpia lo que manda la pantalla: máximo 5, solo renglones con algo capturado.
function amparo_instancias_normalizar(array $arr): array
{
    $out = [];
    foreach (array_values($arr) as $r) {
        if (!is_array($r)) continue;
        $tipo = (string)($r['tipo'] ?? '');
        if (!isset(AMPARO_INSTANCIA_TIPOS[$tipo])) $tipo = '';
        $fila = [
            'tipo' => $tipo,
            'organo' => mb_substr(trim((string)($r['organo'] ?? '')), 0, 255),
            'expediente' => mb_substr(trim((string)($r['expediente'] ?? '')), 0, 60),
            'fecha_notif' => amparo_fecha_o_vacio($r['fecha_notif'] ?? ''),
            'fecha_presentacion' => amparo_fecha_o_vacio($r['fecha_presentacion'] ?? ''),
            'presentado' => !empty($r['presentado']),
        ];
        if ($fila['tipo'] === '' && $fila['organo'] === '' && $fila['expediente'] === '' && $fila['fecha_notif'] === '') continue;
        $out[] = $fila;
        if (count($out) >= AMPARO_INSTANCIAS_MAX) break;
    }
    return $out;
}

// "AD 123/2026", "D.T. 0123/2026", "123 / 2026" -> "123/2026" (así salen en el portal Federal).
function amparo_numero_corto(string $s): string
{
    return preg_match('/(\d{1,6})\s*\/\s*(\d{4})/', $s, $m) ? ((int)$m[1]) . '/' . $m[2] : '';
}

function amparo_texto_simple(string $s): string
{
    $s = mb_strtolower(trim($s), 'UTF-8');
    $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    return preg_replace('/\s+/', ' ', $s);
}

// (6-dic-2026, decisión del Lic.) La IA de acuerdos encontró amparos/recursos CON NÚMERO
// (ia_parsear_amparos()): se agregan a la pestaña Amparo para que el robot Federal los vigile.
// Candados: nunca borra ni cambia lo capturado; usa el siguiente renglón libre (máx. 5); si el
// número ya está, no lo repite (solo completa tipo/órgano si estaban vacíos); nunca el número del
// propio juicio; si ya hay uno del MISMO tipo y MISMO órgano con OTRO número, pregunta al abogado.
// Nunca pone fechas de notificación ni plazos. Todo a "Actividad de la IA" + push. Devuelve cuántos agregó.
function ia_aplicar_amparos(PDO $pdo, array $expediente, array $amparos, array $usuarioLog, string $origenLog): int
{
    if (!$amparos) return 0;
    $expId = (int)$expediente['id'];
    try {
        $st = $pdo->prepare('SELECT * FROM expedientes WHERE id = :id');
        $st->execute([':id' => $expId]);
        $fila = $st->fetch() ?: $expediente;
    } catch (\Throwable $e) {
        $fila = $expediente;
    }
    $instancias = amparo_instancias_decodificar($fila['amparo_instancias'] ?? null, $fila);
    $propio = amparo_numero_corto((string)($fila['exp'] ?? ''));
    $avisos = [];
    $cambio = false;

    foreach ($amparos as $a) {
        $numero = amparo_numero_corto((string)($a['numero'] ?? ''));
        if ($numero === '' || $numero === $propio) continue;
        $tipo = isset(AMPARO_INSTANCIA_TIPOS[$a['tipo'] ?? '']) ? $a['tipo'] : 'otro';
        $organo = trim((string)($a['organo'] ?? ''));
        $cita = trim((string)($a['cita'] ?? ''));
        $nombreTipo = AMPARO_INSTANCIA_TIPOS[$tipo][0];

        // ¿Ya está ese número?
        $idx = null;
        foreach ($instancias as $i => $ins) {
            if (amparo_numero_corto($ins['expediente']) === $numero) { $idx = $i; break; }
        }
        if ($idx !== null) {
            $completo = [];
            if ($instancias[$idx]['tipo'] === '' && $tipo !== 'otro') { $instancias[$idx]['tipo'] = $tipo; $completo[] = 'tipo'; }
            if ($instancias[$idx]['organo'] === '' && $organo !== '') { $instancias[$idx]['organo'] = $organo; $completo[] = 'órgano'; }
            if ($completo) {
                $cambio = true;
                log_historial($pdo, $expId, $usuarioLog, 'amparo_ia', null,
                    "Amparo $numero: se completó " . implode(' y ', $completo) . " ($origenLog: \"" . mb_substr($cita, 0, 200) . '")');
            }
            continue;
        }

        // ¿Mismo tipo y mismo órgano con OTRO número? -> preguntar, no agregar.
        $conflicto = null;
        foreach ($instancias as $ins) {
            if ($organo !== '' && $ins['tipo'] === $tipo && $ins['expediente'] !== ''
                && amparo_texto_simple($ins['organo']) === amparo_texto_simple($organo)) { $conflicto = $ins; break; }
        }
        if ($conflicto) {
            ia_amparo_preguntar($pdo, $fila, $conflicto, ['tipo' => $tipo, 'organo' => $organo, 'numero' => $numero, 'cita' => $cita], $origenLog);
            continue;
        }

        if (count($instancias) >= AMPARO_INSTANCIAS_MAX) {
            log_historial($pdo, $expId, $usuarioLog, 'amparo_ia', null,
                "$nombreTipo $numero no se agregó: ya están ocupados los " . AMPARO_INSTANCIAS_MAX . " renglones de Amparo ($origenLog). Capturarlo a mano.");
            $avisos[] = "La IA encontró $nombreTipo $numero pero ya no hay renglón libre en Amparo: revísalo.";
            continue;
        }
        $instancias[] = ['tipo' => $tipo, 'organo' => $organo, 'expediente' => $numero, 'fecha_notif' => '', 'fecha_presentacion' => '', 'presentado' => false];
        $cambio = true;
        log_historial($pdo, $expId, $usuarioLog, 'amparo_ia', null,
            "$nombreTipo $numero" . ($organo !== '' ? " ($organo)" : '') . " agregado a la pestaña Amparo ($origenLog: \"" . mb_substr($cita, 0, 200) . '")');
        $avisos[] = "La IA registró $nombreTipo $numero" . ($organo !== '' ? " del $organo" : '') . '. El robot Federal ya lo vigila. Captura la fecha de notificación si corre un plazo.';
    }

    if ($cambio) {
        $instancias = amparo_instancias_normalizar($instancias);
        $primera = $instancias[0] ?? null;
        $pdo->prepare('UPDATE expedientes SET amparo_instancias = :ins, amparo_activo = 1,
                          amparo_tribunal = :t, amparo_expediente = :e, actualizado_en = NOW() WHERE id = :id')
            ->execute([
                ':ins' => json_encode($instancias, JSON_UNESCAPED_UNICODE),
                ':t' => ($primera && $primera['organo'] !== '') ? $primera['organo'] : ($fila['amparo_tribunal'] ?? null),
                ':e' => ($primera && $primera['expediente'] !== '') ? $primera['expediente'] : ($fila['amparo_expediente'] ?? null),
                ':id' => $expId,
            ]);
    }
    if ($avisos) {
        try {
            require_once __DIR__ . '/push_helpers.php';
            $dest = array_filter([(int)($fila['abogado_id'] ?? 0), (int)($fila['abogado_id_2'] ?? 0)]);
            foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $adm) $dest[] = (int)$adm;
            $titulo = '⚖️ Exp. ' . (($fila['exp'] ?? '') ?: $expId) . ' -- amparo';
            foreach (array_unique($dest) as $uid) foreach ($avisos as $t) push_enviar_a_usuario($pdo, $uid, $titulo, $t, '/sistema/');
        } catch (\Throwable $e) {
            error_log('[amparo_ia] push falló: ' . $e->getMessage());
        }
    }
    return count(array_filter($avisos, fn($t) => str_starts_with($t, 'La IA registró')));
}

// Pregunta al abogado cuando el acuerdo trae otro número para un amparo del mismo tipo y órgano.
// Contesta "agregar" (se suma como renglón nuevo) o "dejar" (no se toca). Una sola vez por número.
function ia_amparo_preguntar(PDO $pdo, array $fila, array $actual, array $nuevo, string $origenLog): void
{
    $eid = (int)$fila['id'];
    $clave = 'amparo_' . substr(md5($nuevo['numero'] . '|' . $nuevo['tipo']), 0, 30);
    $ya = $pdo->prepare('SELECT 1 FROM supervisor_preguntas WHERE expediente_id = :e AND clave = :k');
    $ya->execute([':e' => $eid, ':k' => $clave]);
    if ($ya->fetch()) return;
    $nombreTipo = AMPARO_INSTANCIA_TIPOS[$nuevo['tipo']][0] ?? 'Amparo';
    $pregunta = "En la pestaña Amparo está el $nombreTipo {$actual['expediente']} ({$actual['organo']}), pero un acuerdo "
        . "($origenLog) menciona el número {$nuevo['numero']} del mismo órgano"
        . ($nuevo['cita'] !== '' ? ' ("' . mb_substr($nuevo['cita'], 0, 200) . '")' : '') . '. '
        . '¿Es otro asunto? Conteste "agregar" para sumarlo como renglón nuevo, o "dejar" para no tocar nada.';
    $pdo->prepare('INSERT INTO supervisor_preguntas (expediente_id, clave, etapa_key, pregunta) VALUES (:e, :k, :et, :p)')
        ->execute([':e' => $eid, ':k' => $clave, ':et' => 'amparo_ia', ':p' => $pregunta]);
    $pid = (int)$pdo->lastInsertId();
    $pdo->prepare('INSERT INTO expediente_datos_diferencias (expediente_id, pregunta_id, campo, valor_actual, valor_documento)
                   VALUES (:e, :p, :c, :a, :n)')
        ->execute([':e' => $eid, ':p' => $pid, ':c' => 'amparo_instancia', ':a' => (string)$actual['expediente'],
                   ':n' => json_encode($nuevo, JSON_UNESCAPED_UNICODE)]);
    log_historial($pdo, $eid, ['id' => null, 'nombre' => 'IA (lectura de acuerdos)'], 'amparo_ia_pregunta', (string)$actual['expediente'],
        "Otro número ({$nuevo['numero']}) para $nombreTipo del mismo órgano -- se preguntó al abogado");
    try {
        require_once __DIR__ . '/push_helpers.php';
        $dest = array_filter([(int)($fila['abogado_id'] ?? 0), (int)($fila['abogado_id_2'] ?? 0)]);
        foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $adm) $dest[] = (int)$adm;
        foreach (array_unique($dest) as $uid) {
            push_enviar_a_usuario($pdo, $uid, '🧑‍⚖️ Número de amparo que no coincide', 'Exp. ' . (($fila['exp'] ?? '') ?: $eid) . ': ' . mb_substr($pregunta, 0, 300), '/sistema/?pregunta=' . $pid);
        }
    } catch (\Throwable $e) {
        error_log('[amparo_ia] push falló: ' . $e->getMessage());
    }
}

// Respuesta del abogado a ia_amparo_preguntar(). ['entendido'=>bool, 'aplicado'=>bool, 'mensaje'=>string]
function ia_amparo_resolver_respuesta(PDO $pdo, array $pregunta, string $respuesta, array $user): array
{
    $r = amparo_texto_simple($respuesta);
    $agregar = (bool)preg_match('/\b(agregar|agregalo|agregarlo|si|sumar|sumalo)\b/u', $r);
    $dejar = (bool)preg_match('/\b(dejar|dejalo|no|nada)\b/u', $r);
    if ($agregar === $dejar) return ['entendido' => false, 'aplicado' => false, 'mensaje' => 'Conteste "agregar" o "dejar".'];
    $st = $pdo->prepare("SELECT * FROM expediente_datos_diferencias WHERE pregunta_id = :p AND campo = 'amparo_instancia' AND estado = 'pendiente'");
    $st->execute([':p' => (int)$pregunta['id']]);
    $dif = $st->fetch();
    if (!$dif) return ['entendido' => true, 'aplicado' => false, 'mensaje' => 'Ya estaba resuelta.'];
    $eid = (int)$pregunta['expediente_id'];
    if ($dejar) {
        $pdo->prepare("UPDATE expediente_datos_diferencias SET estado = 'conservada' WHERE id = :id")->execute([':id' => $dif['id']]);
        log_historial($pdo, $eid, $user, 'amparo_ia_respuesta', null, 'No se agregó el número del acuerdo (respuesta: dejar)');
        return ['entendido' => true, 'aplicado' => false, 'mensaje' => 'No se tocó la pestaña Amparo.'];
    }
    $nuevo = json_decode((string)$dif['valor_documento'], true) ?: [];
    $fila = $pdo->prepare('SELECT * FROM expedientes WHERE id = :id');
    $fila->execute([':id' => $eid]);
    $fila = $fila->fetch();
    $instancias = amparo_instancias_decodificar($fila['amparo_instancias'] ?? null, $fila);
    foreach ($instancias as $ins) {
        if (amparo_numero_corto($ins['expediente']) === ($nuevo['numero'] ?? '')) {
            $pdo->prepare("UPDATE expediente_datos_diferencias SET estado = 'aplicada' WHERE id = :id")->execute([':id' => $dif['id']]);
            return ['entendido' => true, 'aplicado' => false, 'mensaje' => 'Ese número ya estaba en la pestaña Amparo.'];
        }
    }
    if (count($instancias) >= AMPARO_INSTANCIAS_MAX) {
        return ['entendido' => true, 'aplicado' => false, 'mensaje' => 'Ya están ocupados los ' . AMPARO_INSTANCIAS_MAX . ' renglones de Amparo: captúralo a mano.'];
    }
    $instancias[] = ['tipo' => $nuevo['tipo'] ?? 'otro', 'organo' => $nuevo['organo'] ?? '', 'expediente' => $nuevo['numero'] ?? '',
                     'fecha_notif' => '', 'fecha_presentacion' => '', 'presentado' => false];
    $instancias = amparo_instancias_normalizar($instancias);
    $pdo->prepare('UPDATE expedientes SET amparo_instancias = :ins, amparo_activo = 1, actualizado_en = NOW() WHERE id = :id')
        ->execute([':ins' => json_encode($instancias, JSON_UNESCAPED_UNICODE), ':id' => $eid]);
    $pdo->prepare("UPDATE expediente_datos_diferencias SET estado = 'aplicada' WHERE id = :id")->execute([':id' => $dif['id']]);
    log_historial($pdo, $eid, $user, 'amparo_ia_respuesta', null, 'Agregado a la pestaña Amparo: ' . ($nuevo['numero'] ?? ''));
    return ['entendido' => true, 'aplicado' => true, 'mensaje' => 'Se agregó ' . ($nuevo['numero'] ?? '') . ' a la pestaña Amparo.'];
}

// ---------------------------------------------------------------------------
// (6-dic-2026, decisión del Lic.) Asignación de socios.
// - "Socio asignado" solo lo cambia un administrador; el socio que crea un expediente
//   queda asignado solo, y el administrador debe elegir socio al crearlo.
// - "Segundo socio" (auxiliar) lo ponen o quitan el administrador o el socio asignado.
// - Cada movimiento avisa al celular de quien recibe el expediente y de los administradores.
// ---------------------------------------------------------------------------

/** Id de un usuario activo del despacho o falla con 400. */
function expediente_validar_socio(PDO $pdo, $valor, string $campo = 'socio'): int
{
    $id = (int)$valor;
    if ($id <= 0) fail("Elige el $campo del expediente.", 400);
    $s = $pdo->prepare("SELECT id FROM usuarios WHERE id = :id AND activo = 1 AND rol <> 'cliente'");
    $s->execute([':id' => $id]);
    if (!$s->fetch()) fail("El $campo elegido no existe o está inactivo.", 400);
    return $id;
}

function expediente_nombre_usuario(PDO $pdo, ?int $id): string
{
    if (!$id) return 'Sin asignar';
    $s = $pdo->prepare('SELECT nombre FROM usuarios WHERE id = :id');
    $s->execute([':id' => $id]);
    $r = $s->fetch();
    return $r ? (string)$r['nombre'] : ('#' . $id);
}

/**
 * Avisa los cambios de asignación. $cambios = [['rol' => 'socio'|'segundo', 'antes' => ?int, 'despues' => ?int], ...]
 * $creado = true cuando el expediente se acaba de crear.
 */
function expediente_avisar_asignacion(PDO $pdo, int $expId, array $user, array $cambios, bool $creado = false): void
{
    if (!$cambios) return;
    try {
        require_once __DIR__ . '/push_helpers.php';
        $e = $pdo->prepare('SELECT id, exp, actor, demandado FROM expedientes WHERE id = :id');
        $e->execute([':id' => $expId]);
        $exp = $e->fetch() ?: ['exp' => '', 'actor' => '', 'demandado' => ''];
        $asunto = trim(($exp['actor'] ?: 'Expediente nuevo') . ($exp['demandado'] ? ' vs ' . $exp['demandado'] : ''))
            . ($exp['exp'] ? ' (Exp. ' . $exp['exp'] . ')' : '');
        $pend = $pdo->prepare("SELECT COUNT(*) FROM supervisor_preguntas WHERE expediente_id = :id AND estado = 'pendiente'");
        $pend->execute([':id' => $expId]);
        $nPend = (int)$pend->fetchColumn();
        $extraPend = $nPend > 0 ? " Tiene $nPend pregunta(s) pendiente(s) en \"Preguntas al abogado\"." : '';
        $quien = (string)($user['nombre'] ?? $user['name'] ?? 'Alguien');
        $url = '/sistema/?expediente=' . $expId;
        $actorId = (int)($user['id'] ?? 0);

        $lineasAdmin = [];
        foreach ($cambios as $c) {
            $papel = $c['rol'] === 'segundo' ? 'segundo socio' : 'socio asignado';
            $despues = $c['despues'] ? (int)$c['despues'] : null;
            if ($despues && $despues !== $actorId) {
                push_enviar_a_usuario($pdo, $despues, '🗂️ Te asignaron un expediente',
                    "$asunto: quedaste como $papel (lo hizo $quien).$extraPend", $url);
            }
            $antes = $c['antes'] ? (int)$c['antes'] : null;
            if ($antes && $antes !== $actorId && $antes !== $despues) {
                push_enviar_a_usuario($pdo, $antes, '🗂️ Ya no tienes un expediente',
                    "$asunto: ya no eres $papel (lo cambió $quien).", '');
            }
            $lineasAdmin[] = ucfirst($papel) . ': ' . expediente_nombre_usuario($pdo, $antes) . ' → ' . expediente_nombre_usuario($pdo, $despues);
        }
        $titulo = $creado ? '🗂️ Expediente nuevo asignado' : '🗂️ Cambio de socio en un expediente';
        $cuerpo = "$asunto. " . implode('. ', $lineasAdmin) . ". Lo hizo $quien.";
        foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $a) {
            if ((int)$a === $actorId) continue; // quien lo hizo ya lo sabe
            push_enviar_a_usuario($pdo, (int)$a, $titulo, $cuerpo, $url);
        }
    } catch (\Throwable $ex) {
        error_log('[asignacion_aviso] ' . $ex->getMessage());
    }
}

// (7-dic-2026, OK del Lic., caso 427/2024 de Lesly) Contexto de acuerdos para la IA (Informe ejecutivo,
// auditoría integral y supervisor). Antes se tomaban "los 12 más recientes" por HORA DE DESCARGA
// (creado_en): cuando el robot bajó de golpe 46 acuerdos del juicio y luego 13 del amparo 417/2025,
// el informe solo vio los del amparo viejo y no el incidente, los requerimientos ni la prórroga.
// Ahora: orden por FECHA DEL ACUERDO (ia_fecha_acuerdo, fecha de publicación, "_dictado_" o
// "_presentada_" en el nombre; si no hay, la de descarga) y número de acuerdo; los últimos $limJuicio
// del juicio principal + los últimos $limAmparo de CADA amparo (otro número N/AAAA en el nombre
// "Exp_N-AAAA" o en el aviso "del expediente N/AAAA"), para que uno no tape al otro.
// Devuelve ['documentos' => [...], 'avisos' => [...]] con las mismas columnas de antes; en los avisos
// 'creado_en' pasa a ser la fecha del acuerdo y a lo del amparo se le antepone "[Amparo N/AAAA] ".
function expediente_contexto_acuerdos_ia(PDO $pdo, array $expediente, int $limJuicio = 10, int $limAmparo = 5, bool $avisosSoloConResumen = false): array
{
    $id = (int)($expediente['id'] ?? 0);
    $propio = amparo_numero_corto((string)($expediente['exp'] ?? ''));

    $grupoDe = function (string $texto) use ($propio): string {
        $num = '';
        if (preg_match('/Exp_(\d{1,6})-(\d{4})/', $texto, $m)) $num = ((int)$m[1]) . '/' . $m[2];
        elseif (preg_match('/del expediente\s+(?:[A-Za-z.]+\s+)?(\d{1,6})\s*\/\s*(\d{4})/u', $texto, $m)) $num = ((int)$m[1]) . '/' . $m[2];
        return ($num === '' || $propio === '' || $num === $propio) ? '' : $num;
    };
    $fechaNombre = function (string $nombre): ?string {
        if (preg_match('/_(?:dictado|presentada|acordada|fecha)_(\d{2})-(\d{2})-(\d{4})/', $nombre, $m)) return "$m[3]-$m[2]-$m[1]";
        return null;
    };
    $numAcuerdo = function (string $texto): int {
        return preg_match('/(?:Acuerdo(?:_amparo)?_No_|No\.\s*)(\d+)/i', $texto, $m) ? (int)$m[1] : 0;
    };
    $ordenar = function (array $filas): array {
        usort($filas, fn($a, $b) => [$b['_fecha'], $b['_num'], $b['_creado']] <=> [$a['_fecha'], $a['_num'], $a['_creado']]);
        return $filas;
    };
    $recortar = function (array $filas) use ($limJuicio, $limAmparo, $ordenar): array {
        $grupos = [];
        foreach ($ordenar($filas) as $f) $grupos[$f['_grupo']][] = $f;
        $salida = [];
        foreach ($grupos as $g => $lista) {
            foreach (array_slice($lista, 0, $g === '' ? $limJuicio : $limAmparo) as $f) $salida[] = $f;
        }
        // Juicio principal primero, luego cada amparo; dentro, del más nuevo al más viejo.
        usort($salida, fn($a, $b) => [$a['_grupo'] === '' ? 0 : 1, $a['_grupo']] <=> [$b['_grupo'] === '' ? 0 : 1, $b['_grupo']]
            ?: [$b['_fecha'], $b['_num'], $b['_creado']] <=> [$a['_fecha'], $a['_num'], $a['_creado']]);
        return $salida;
    };

    $docs = [];
    $st = $pdo->prepare("SELECT nombre_archivo, categoria, ia_resumen, creado_en, ia_fecha_acuerdo,
        (SELECT MIN(a.fecha_publicacion) FROM avisos_boletin a WHERE a.documento_id = expediente_documentos.id AND a.estado != 'descartado') AS fecha_aviso
        FROM expediente_documentos
        WHERE expediente_id = :id AND NOT (categoria = 'promocion' AND nombre_archivo LIKE 'Promocion%') ORDER BY id DESC LIMIT 400");
    $st->execute([':id' => $id]);
    foreach ($st->fetchAll() as $d) {
        $nombre = (string)$d['nombre_archivo'];
        $creado = (string)$d['creado_en'];
        $docs[] = [
            'nombre_archivo' => $nombre, 'categoria' => $d['categoria'], 'ia_resumen' => $d['ia_resumen'], 'creado_en' => $creado,
            '_grupo' => $grupoDe($nombre),
            '_fecha' => (string)($d['fecha_aviso'] ?: ($d['ia_fecha_acuerdo'] ?: ($fechaNombre($nombre) ?? substr($creado, 0, 10)))),
            '_num' => $numAcuerdo($nombre), '_creado' => $creado,
        ];
    }

    $avisos = [];
    $sql = "SELECT resumen, ia_resumen, creado_en, fecha_publicacion, ia_fecha_acuerdo FROM avisos_boletin
        WHERE expediente_id = :id AND estado != 'descartado'"
        . ($avisosSoloConResumen ? " AND ia_resumen IS NOT NULL AND ia_resumen <> ''" : '')
        . ' ORDER BY id DESC LIMIT 400';
    $st = $pdo->prepare($sql);
    $st->execute([':id' => $id]);
    foreach ($st->fetchAll() as $a) {
        $resumen = (string)$a['resumen'];
        $creado = (string)$a['creado_en'];
        $fecha = (string)($a['ia_fecha_acuerdo'] ?: ($a['fecha_publicacion'] ?: substr($creado, 0, 10)));
        $grupo = $grupoDe($resumen);
        $ia = $a['ia_resumen'];
        if ($grupo !== '' && $ia !== null && $ia !== '') $ia = '[Amparo ' . $grupo . '] ' . $ia;
        elseif ($grupo !== '' && ($ia === null || $ia === '')) $resumen = '[Amparo ' . $grupo . '] ' . $resumen;
        $avisos[] = [
            'resumen' => $resumen, 'ia_resumen' => $ia, 'creado_en' => $fecha,
            '_grupo' => $grupo, '_fecha' => $fecha, '_num' => $numAcuerdo($resumen), '_creado' => $creado,
        ];
    }

    $limpiar = fn(array $filas) => array_map(fn($f) => array_filter($f, fn($k) => $k[0] !== '_', ARRAY_FILTER_USE_KEY), $filas);
    return ['documentos' => $limpiar($recortar($docs)), 'avisos' => $limpiar($recortar($avisos))];
}
