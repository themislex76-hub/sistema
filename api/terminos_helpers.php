<?php
declare(strict_types=1);
require_once __DIR__ . '/expediente_helpers.php';

// "Términos por desahogar" (28 nov 2026, decisión del Lic.): UNA sola lista,
// calculada aquí en el servidor, que usan tanto la pantalla del sistema
// (api/terminos_list.php) como los avisos al celular
// (api/cron_terminos_avisos.php) -- así lo que se ve y lo que se avisa nunca
// se desalinean.
//
// Criterios fijados por el Lic.:
// - El plazo se cuenta desde la FECHA DEL ACUERDO / documento capturada en la
//   etapa (no desde la notificación): colchón, para que sobren días.
// - Cómputo: empieza el día siguiente y cuenta solo días hábiles (sin sábados,
//   domingos ni el calendario de "Días inhábiles") -- mismo método que
//   addBusinessDays() en assets/app.js.
// - Lo ven el abogado (1 y 2) y el Administrador.
// - Aviso al celular cuando falten 2 días hábiles o menos; audiencias, 3 días
//   hábiles antes.
//
// Fuentes:
// 1. Etapas capturadas (según expedientes.representamos):
//    actora    -> Réplica y objeciones (8 días, Art. 873-B LFT) desde "Contestación recibida".
//    demandada -> Contestación (15 días, Art. 873-A LFT) desde "Emplazamiento";
//                 Contrarréplica (5 días, Art. 873-C LFT) desde "Objeciones y réplica".
// 2. Audiencia preliminar / de juicio con "Fecha agendada" -> Preparar audiencia.
// 3. Pestaña Amparo (amparo directo, 15 días desde la notificación de la sentencia; y desde
//    6-dic-2026 las instancias: revisión, queja, reclamación, adhesivo, indirecto, ADR).
// 4. Pestaña Pendientes (a mano o puestos por la IA desde los acuerdos).

const TERMINOS_DIAS_VENCIDO_VISIBLE = 30;   // un término vencido se deja de mostrar a los 30 días naturales
const TERMINOS_AVISO_HABILES = 2;
const TERMINOS_AVISO_AUDIENCIA_HABILES = 3;

// [etapa que inicia, etapa que lo cumple, días hábiles, parte que lo desahoga, texto, fundamento, regex para no duplicar con un pendiente]
const TERMINOS_DESDE_ETAPAS = [
    ['emplazamiento', 'contestacion_recibida', 15, 'demandada', 'Contestar la demanda', 'Art. 873-A LFT', '/contesta/iu'],
    ['contestacion_recibida', 'objeciones_replica', 8, 'actora', 'Réplica y objeciones', 'Art. 873-B LFT', '/(?<!contra)(?<!contrar)r[ée]plica|objeci/iu'],
    ['objeciones_replica', 'contrarreplica', 5, 'demandada', 'Contrarréplica', 'Art. 873-C LFT', '/contrarr[ée]plica/iu'],
];

// Orden de las etapas del juicio (ETAPAS_DEF en assets/app.js): si ya hay una
// etapa POSTERIOR capturada, el término automático ya pasó (datos viejos sin
// capturar) y no se muestra.
const TERMINOS_ORDEN_ETAPAS = [
    'demanda_presentada', 'prevencion', 'demanda_admitida', 'emplazamiento', 'contestacion_recibida',
    'objeciones_replica', 'contrarreplica', 'manifestaciones_3dias', 'audiencia_preliminar',
    'audiencia_juicio', 'sentencia', 'amparo_directo', 'amparo_resuelto', 'ejecucion',
];

const TERMINOS_AUDIENCIAS = [
    'audiencia_preliminar' => 'Preparar audiencia preliminar',
    'audiencia_juicio' => 'Preparar audiencia de juicio',
];

function terminos_dias_inhabiles(PDO $pdo): array
{
    $set = [];
    foreach ($pdo->query("SELECT fecha FROM dias_inhabiles WHERE ambito <> 'asesorias'")->fetchAll(PDO::FETCH_COLUMN) as $f) {
        $set[substr((string)$f, 0, 10)] = true;
    }
    return $set;
}

function terminos_es_habil(DateTimeImmutable $d, array $inhabiles): bool
{
    return (int)$d->format('N') < 6 && !isset($inhabiles[$d->format('Y-m-d')]);
}

// Igual que addBusinessDays(addDaysDate(fecha,1), n) del navegador: el día 1
// es el primer día hábil después de la fecha.
function terminos_sumar_habiles(string $fecha, int $n, array $inhabiles): string
{
    $d = new DateTimeImmutable($fecha);
    $cuenta = 0;
    while ($cuenta < $n) {
        $d = $d->modify('+1 day');
        if (terminos_es_habil($d, $inhabiles)) $cuenta++;
    }
    return $d->format('Y-m-d');
}

// Días hábiles que quedan de hoy al vencimiento (0 = vence hoy). Si ya venció,
// devuelve negativo en días naturales.
function terminos_habiles_restantes(string $hoy, string $vence, array $inhabiles): int
{
    if ($vence < $hoy) {
        return -(int)(new DateTimeImmutable($vence))->diff(new DateTimeImmutable($hoy))->days;
    }
    $d = new DateTimeImmutable($hoy);
    $n = 0;
    while ($d->format('Y-m-d') < $vence) {
        $d = $d->modify('+1 day');
        if (terminos_es_habil($d, $inhabiles)) $n++;
    }
    return $n;
}

function terminos_nivel(int $restantes): string
{
    if ($restantes <= 1) return 'rojo';
    if ($restantes <= 3) return 'naranja';
    if ($restantes <= 7) return 'amarillo';
    return 'verde';
}

/**
 * Lista de términos abiertos. $usuario = null => todos (cron / Administrador);
 * si no, solo los expedientes donde es abogado 1 o 2 (o todos si es admin).
 */
function terminos_por_desahogar(PDO $pdo, ?array $usuario, ?string $hoy = null, ?array $inhabiles = null, int $diasVencidoVisible = TERMINOS_DIAS_VENCIDO_VISIBLE): array
{
    $hoy = $hoy ?? date('Y-m-d');
    $inhabiles = $inhabiles ?? terminos_dias_inhabiles($pdo);

    $where = "e.concluido_manual = 0
              AND LOWER(COALESCE(e.status,'')) NOT LIKE '%pagado%'
              AND LOWER(COALESCE(e.status,'')) NOT LIKE '%ya no quiso%'";
    $params = [];
    if ($usuario !== null && ($usuario['rol'] ?? '') !== 'administrador') {
        $where .= ' AND (e.abogado_id = :u1 OR e.abogado_id_2 = :u2)';
        $params = [':u1' => (int)$usuario['id'], ':u2' => (int)$usuario['id']];
    }
    $stmt = $pdo->prepare(
        "SELECT e.id, e.exp, e.actor, e.demandado, e.representamos, e.abogado_id, e.abogado_id_2,
                e.amparo_activo, e.amparo_presentado, e.amparo_fecha_notif, e.amparo_instancias, e.amparo_tribunal, e.amparo_expediente,
                u.nombre AS abogado_nombre
         FROM expedientes e LEFT JOIN usuarios u ON u.id = e.abogado_id
         WHERE $where"
    );
    $stmt->execute($params);
    $exps = [];
    foreach ($stmt->fetchAll() as $r) $exps[(int)$r['id']] = $r;
    if (!$exps) return [];

    $in = implode(',', array_keys($exps));
    $etapas = [];
    foreach ($pdo->query("SELECT expediente_id, etapa_key, fecha, fecha_programada, hora FROM expediente_etapas WHERE expediente_id IN ($in)")->fetchAll() as $r) {
        $etapas[(int)$r['expediente_id']][$r['etapa_key']] = $r;
    }
    $pendientes = [];
    foreach ($pdo->query("SELECT * FROM expediente_pendientes WHERE expediente_id IN ($in) AND cumplido = 0 ORDER BY orden, id")->fetchAll() as $r) {
        $pendientes[(int)$r['expediente_id']][] = $r;
    }

    $lista = [];
    $limiteVencido = (new DateTimeImmutable($hoy))->modify('-' . $diasVencidoVisible . ' days')->format('Y-m-d');
    $agregar = function (array $exp, string $que, string $fundamento, string $desde, string $vence, string $origen, string $abrir, ?string $hora = null, ?array $pend = null, ?string $etapaCumple = null)
        use (&$lista, $hoy, $inhabiles, $limiteVencido) {
        if ($vence < $limiteVencido) return;
        $rest = terminos_habiles_restantes($hoy, $vence, $inhabiles);
        $lista[] = [
            'expediente_id' => (int)$exp['id'],
            'exp' => (string)($exp['exp'] ?? ''),
            'actor' => (string)($exp['actor'] ?? ''),
            'demandado' => (string)($exp['demandado'] ?? ''),
            'abogado' => (string)($exp['abogado_nombre'] ?? ''),
            'abogado_id' => (int)($exp['abogado_id'] ?? 0),
            'abogado_id_2' => (int)($exp['abogado_id_2'] ?? 0),
            'que' => $que,
            'fundamento' => $fundamento,
            'desde' => $desde,
            'vence' => $vence,
            'hora' => $hora,
            'restantes' => $rest,
            'nivel' => terminos_nivel($rest),
            'origen' => $origen,   // etapa | audiencia | amparo | pendiente
            'abrir' => $abrir,     // pestaña del expediente que hay que abrir
            'etapa_cumple' => $etapaCumple, // etapa que lo cumple (términos que salen de etapas)
            'pendiente_id' => $pend ? (int)$pend['id'] : null,
            'pendiente_desc' => $pend ? (string)$pend['descripcion'] : null,
            'pendiente_inicio' => $pend ? (string)$pend['fecha_inicio'] : null,
            'pendiente_tipo' => $pend ? (string)$pend['tipo'] : null,
            'pendiente_ia_revisado_en' => $pend['ia_revisado_en'] ?? null,
        ];
    };
    $fechaDe = fn(array $et, string $k) => !empty($et[$k]['fecha']) ? substr((string)$et[$k]['fecha'], 0, 10) : null;

    foreach ($exps as $id => $exp) {
        $et = $etapas[$id] ?? [];
        $pend = $pendientes[$id] ?? [];
        $parte = ($exp['representamos'] ?? null) === 'demandada' ? 'demandada' : 'actora';

        // 1. Desde etapas
        foreach (TERMINOS_DESDE_ETAPAS as [$inicio, $cumple, $dias, $quien, $que, $fund, $rx]) {
            if ($quien !== $parte) continue;
            $desde = $fechaDe($et, $inicio);
            if (!$desde || $fechaDe($et, $cumple)) continue;
            $posteriores = array_slice(TERMINOS_ORDEN_ETAPAS, array_search($cumple, TERMINOS_ORDEN_ETAPAS, true) + 1);
            foreach ($posteriores as $k) if ($fechaDe($et, $k)) continue 2;
            foreach ($pend as $p) if (preg_match($rx, (string)$p['descripcion'])) continue 2; // ya hay un pendiente (de la IA o a mano)
            $agregar($exp, "$que ($dias días hábiles)", $fund, $desde, terminos_sumar_habiles($desde, $dias, $inhabiles), 'etapa', 'etapas', null, null, $cumple);
        }

        // 2. Audiencias agendadas
        foreach (TERMINOS_AUDIENCIAS as $k => $que) {
            $e = $et[$k] ?? null;
            if (!$e || !empty($e['fecha']) || empty($e['fecha_programada'])) continue;
            $f = substr((string)$e['fecha_programada'], 0, 10);
            if ($f < $hoy) continue; // ya pasó sin registrar resultado: eso lo avisa la Agenda ("cita vencida")
            $agregar($exp, $que, '', '', $f, 'audiencia', 'etapas', $e['hora'] ? substr((string)$e['hora'], 0, 5) : null);
        }

        // 3. Amparo directo (pestaña Amparo)
        if (!empty($exp['amparo_activo']) && empty($exp['amparo_presentado']) && !empty($exp['amparo_fecha_notif'])) {
            $desde = substr((string)$exp['amparo_fecha_notif'], 0, 10);
            $agregar($exp, 'Promover amparo directo (15 días hábiles)', 'Art. 17 Ley de Amparo', $desde, terminos_sumar_habiles($desde, 15, $inhabiles), 'amparo', 'amparo');
        }

        // 3b. Instancias del amparo (6-dic-2026): revisión, queja, reclamación,
        // adhesivo, indirecto, amparo directo en revisión. Solo con fecha de
        // notificación capturada y sin palomita de "Ya se presentó".
        {
            foreach (amparo_instancias_decodificar($exp['amparo_instancias'] ?? null, $exp) as $n => $ins) {
                $def = AMPARO_INSTANCIA_TIPOS[$ins['tipo']] ?? null;
                if (!$def || $def[1] <= 0 || $ins['presentado'] || $ins['fecha_notif'] === '') continue;
                $que = 'Presentar ' . mb_strtolower($def[0]) . ' (' . $def[1] . ' días hábiles)'
                    . ($ins['expediente'] !== '' ? ' — ' . $ins['expediente'] : '');
                $agregar($exp, $que, $def[2], $ins['fecha_notif'], terminos_sumar_habiles($ins['fecha_notif'], $def[1], $inhabiles), 'amparo', 'amparo');
            }
        }

        // 4. Pendientes
        foreach ($pend as $p) {
            if (empty($p['fecha_inicio'])) continue;
            $desde = substr((string)$p['fecha_inicio'], 0, 10);
            if ($p['tipo'] === 'fecha_fija') {
                $vence = $desde;
            } else {
                $dias = (int)$p['dias'];
                if ($dias <= 0) continue;
                $vence = $p['tipo'] === 'naturales'
                    ? (new DateTimeImmutable($desde))->modify("+$dias days")->format('Y-m-d')
                    : terminos_sumar_habiles($desde, $dias, $inhabiles);
            }
            $que = trim(preg_replace('/^T[ée]rmino:\s*/u', '', (string)$p['descripcion']));
            $agregar($exp, $que !== '' ? $que : 'Pendiente sin descripción', '', $p['tipo'] === 'fecha_fija' ? '' : $desde, $vence, 'pendiente', 'pendientes', null, $p);
        }
    }

    usort($lista, fn($a, $b) => [$a['vence'], $a['expediente_id']] <=> [$b['vence'], $b['expediente_id']]);
    return $lista;
}

// ¿Este término toca avisarlo hoy al celular?
function terminos_toca_aviso(array $t): bool
{
    if ($t['restantes'] < -3) return false; // vencido hace más de 3 días: ya no se insiste por celular
    $umbral = $t['origen'] === 'audiencia' ? TERMINOS_AVISO_AUDIENCIA_HABILES : TERMINOS_AVISO_HABILES;
    return $t['restantes'] <= $umbral;
}

function terminos_texto_restantes(int $r): string
{
    if ($r < 0) return 'VENCIÓ hace ' . (-$r) . ' día(s)';
    if ($r === 0) return 'VENCE HOY';
    if ($r === 1) return 'vence mañana (1 día hábil)';
    return "quedan $r días hábiles";
}

// ---------------------------------------------------------------------------
// Cierre automático de términos ya cumplidos (28 nov 2026, decisión del Lic.;
// cron_terminos_cierre_ia.php, 6:50). Solo pendientes vencidos o que vencen en
// 2 días hábiles o menos. Paso 1 gratis (etapas); paso 2 con la IA barata y
// SOLO con documentos/acuerdos posteriores a la fecha del término y una cita
// textual que el código verifica. Sin prueba, el término se queda abierto.
// ---------------------------------------------------------------------------

// [regex sobre la descripción del pendiente, etapa que lo cumple, ¿basta que la etapa exista sin importar la fecha?]
// El orden importa: la PRIMERA regla que coincide decide. "Demanda" va al final y
// solo si el término no habla de contestación/réplica/objeciones/amparo/alegatos
// (bug real 28-nov: "réplica respecto de la contestación de demanda" del 501/2026
// se cerró como si fuera "firma de demanda").
const TERMINOS_CIERRE_POR_ETAPA = [
    ['/contrarr[ée]plica/iu', 'contrarreplica', false, null],
    ['/(?<!contra)(?<!contrar)r[ée]plica|objeci|objetar/iu', 'objeciones_replica', false, null],
    ['/contestaci[óo]n|contestar/iu', 'contestacion_recibida', false, null],
    ['/amparo|alegato/iu', '', false, null], // sin etapa propia (salvo amparo directo, abajo): solo la IA
    ['/demanda/iu', 'demanda_presentada', true, '/(firma|presentar|present[oó]|interponer|radicar)/iu'],
];

// Paso 1 (sin IA). Devuelve la etiqueta de la etapa que prueba el cumplimiento, o null.
function terminos_cierre_por_etapa(string $descripcion, string $fechaInicio, array $etapasExp): ?string
{
    if (preg_match('/manifestaci|vista/iu', $descripcion)) return null; // "vista de la contrarréplica" no es la contrarréplica
    if (preg_match('/amparo directo/iu', $descripcion)) {
        $f = !empty($etapasExp['amparo_directo']['fecha']) ? substr((string)$etapasExp['amparo_directo']['fecha'], 0, 10) : null;
        return ($f && $f >= $fechaInicio) ? 'amparo_directo (' . $f . ')' : null;
    }
    foreach (TERMINOS_CIERRE_POR_ETAPA as [$rx, $etapa, $cualquierFecha, $rxExtra]) {
        if (!preg_match($rx, $descripcion)) continue;
        if ($etapa === '') return null;
        if ($rxExtra && !preg_match($rxExtra, $descripcion)) continue;
        $f = !empty($etapasExp[$etapa]['fecha']) ? substr((string)$etapasExp[$etapa]['fecha'], 0, 10) : null;
        if ($f && ($cualquierFecha || $f >= $fechaInicio)) return $etapa . ' (' . $f . ')';
        return null; // la primera regla que coincide decide
    }
    return null;
}

function terminos_normalizar(string $t): string
{
    $t = mb_strtolower($t, 'UTF-8');
    $t = strtr($t, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    return trim(preg_replace('/[^a-z0-9]+/', ' ', $t));
}

// Paso 2: arma la pregunta para la IA. $evidencias = [['id'=>'D12','fecha'=>..,'texto'=>..], ...]
function terminos_prompt_ia(string $descripcion, string $fechaInicio, array $evidencias): array
{
    $lineas = ["Término pendiente: \"$descripcion\" (desde el $fechaInicio).", '', 'Documentos y acuerdos del expediente posteriores a esa fecha:'];
    foreach ($evidencias as $e) $lineas[] = "[{$e['id']}] ({$e['fecha']}) {$e['texto']}";
    return [
        'system' => 'Eres el control de términos de un despacho laboral en México. Te doy UN término pendiente y los '
            . 'resúmenes de documentos y acuerdos posteriores del mismo expediente. Decide si alguno PRUEBA que ese '
            . 'escrito o actuación YA SE PRESENTÓ o ya se hizo (ej. un acuse, un escrito presentado, un acuerdo que '
            . 'tiene por presentado/desahogado ese escrito, o que tiene por perdido el derecho). Si solo se menciona '
            . 'el plazo, se ordena hacerlo o hay duda, NO está cumplido. Nunca supongas. Responde SOLO un JSON: '
            . '{"cumplido": true|false, "id": "<id del documento que lo prueba o vacío>", "cita": "<frase copiada '
            . 'LITERAL de ese resumen, 4 a 20 palabras, o vacío>"}',
        'user' => implode("\n", $lineas),
    ];
}

// Valida la respuesta de la IA: el id debe existir y la cita debe estar literal en su texto.
const TERMINOS_RX_PRUEBA_PRESENTADO = '/(presentad|se present|lo present|ya present|se tiene por|se le tiene por|se tuvo por|acuse|sello|recibid|exhibid|desahogad|precluy|preclus|perdido su derecho|por perdido|se recibe|se agrega|promovid|interpuest|ingresad|radicad|entregad|folio de)/';

function terminos_validar_respuesta_ia(?string $raw, array $evidencias): ?array
{
    if ($raw === null || !preg_match('/\{.*\}/s', $raw, $m)) return null;
    $j = json_decode($m[0], true);
    if (!is_array($j) || empty($j['cumplido'])) return null;
    $id = (string)($j['id'] ?? '');
    $cita = trim((string)($j['cita'] ?? ''));
    $n = count(preg_split('/\s+/', $cita));
    if ($cita === '' || $n < 4) return null;
    // La cita debe decir que YA se presentó/desahogó, no solo repetir lo que el acuerdo ordena.
    if (!preg_match(TERMINOS_RX_PRUEBA_PRESENTADO, terminos_normalizar($cita))) return null;
    foreach ($evidencias as $e) {
        if ($e['id'] !== $id) continue;
        if (!str_contains(terminos_normalizar($e['texto']), terminos_normalizar($cita))) return null;
        return ['id' => $id, 'cita' => $cita, 'fecha' => $e['fecha'], 'nombre' => $e['nombre'] ?? ''];
    }
    return null;
}

// ---------------------------------------------------------------------------
// Revisor de términos con IA -- versión "muy confiable" (28 nov 2026, Lic.):
// - Ningún cierre sin que la IA lo confirme (las reglas de etapa solo sugieren).
// - Modelo preciso (el mismo que lee acuerdos), pocas consultas al día.
// - Cada cierre se avisa al abogado con la prueba.
// - Términos faltantes: solo con cita literal del acuerdo que incluya el número de días.
// - Vencido sin prueba: pregunta en "Preguntas al abogado".
// ---------------------------------------------------------------------------
const TERMINOS_IA_MODELO = 'claude-sonnet-5';

function terminos_ia_llamar(string $system, string $user, string $etiqueta, int $maxTokens = 400): ?string
{
    if (function_exists('terminos_ia_simulada')) return terminos_ia_simulada($system, $user, $etiqueta); // solo pruebas
    if (!defined('ANTHROPIC_API_KEY')) return null;
    $ch = curl_init('https://api.anthropic.com/v1/messages');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_TIMEOUT => 60,
        CURLOPT_HTTPHEADER => ['x-api-key: ' . ANTHROPIC_API_KEY, 'anthropic-version: 2023-06-01', 'content-type: application/json'],
        CURLOPT_POSTFIELDS => json_encode([
            'model' => TERMINOS_IA_MODELO, 'max_tokens' => $maxTokens,
            'system' => $system,
            'messages' => [['role' => 'user', 'content' => $user]],
        ], JSON_UNESCAPED_UNICODE),
    ]);
    $raw = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $data = ($raw !== false && $status === 200) ? json_decode((string)$raw, true) : null;
    $u = $data['usage'] ?? [];
    @file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [terminos_$etiqueta] status=$status input=" . ($u['input_tokens'] ?? 0)
        . ' output=' . ($u['output_tokens'] ?? 0) . "\n", FILE_APPEND);
    if (!$data) return null;
    $texto = '';
    foreach (($data['content'] ?? []) as $b) if (($b['type'] ?? '') === 'text') $texto .= $b['text'];
    return $texto;
}

// (29 nov 2026, caso real Exp. 501/2026) ¿La fecha de esta etapa la puso la IA (no un abogado)? Entonces NO sirve
// para cerrar un término por la vía rápida: la IA había marcado "réplica presentada" leyendo el mismo acuerdo
// que daba el plazo para replicar, y el revisor cerró la réplica con eso. Si la etapa la llenó la IA, el cierre
// tiene que salir de un documento posterior que diga que se presentó (paso 2, con cita).
function terminos_etapa_la_lleno_ia(PDO $pdo, int $eid, string $etapaKey): bool
{
    $q = $pdo->prepare("SELECT usuario_id FROM expediente_historial WHERE expediente_id = :e AND campo = :c
                        AND despues LIKE 'fecha:%' ORDER BY id DESC LIMIT 1");
    $q->execute([':e' => $eid, ':c' => 'etapa_' . $etapaKey]);
    $r = $q->fetch();
    return $r !== false && $r['usuario_id'] === null;
}

// Confirmar un cierre sugerido por etapa: la IA solo responde si ESA etapa prueba ESE término.
function terminos_prompt_confirmar_etapa(string $descripcion, string $etapaTexto): array
{
    return [
        'system' => 'Eres el control de términos de un despacho laboral en México. Te doy UN término pendiente y UN dato '
            . 'capturado en el expediente (una etapa con su fecha). Responde si ese dato PRUEBA, sin lugar a duda, que ESE '
            . 'término específico ya se cumplió (el escrito que pide el término ya se presentó). Ejemplos: "firma de '
            . 'demanda" + "Demanda presentada" = sí; "réplica a la contestación de demanda" + "Demanda presentada" = NO '
            . '(son escritos distintos). Ante cualquier duda, NO. Responde SOLO JSON: {"cumplido": true|false}',
        'user' => "Término pendiente: \"$descripcion\"\nDato capturado: $etapaTexto",
    ];
}

function terminos_confirmacion_ok(?string $raw): bool
{
    if ($raw === null || !preg_match('/\{.*\}/s', $raw, $m)) return false;
    $j = json_decode($m[0], true);
    return is_array($j) && ($j['cumplido'] ?? null) === true;
}

const TERMINOS_NUMEROS = ['uno'=>1,'un'=>1,'dos'=>2,'tres'=>3,'cuatro'=>4,'cinco'=>5,'seis'=>6,'siete'=>7,'ocho'=>8,'nueve'=>9,
    'diez'=>10,'once'=>11,'doce'=>12,'trece'=>13,'catorce'=>14,'quince'=>15,'dieciseis'=>16,'diecisiete'=>17,
    'dieciocho'=>18,'diecinueve'=>19,'veinte'=>20,'treinta'=>30,'cuarenta y cinco'=>45,'sesenta'=>60];

// ¿El texto (normalizado) dice el número $n (en dígitos o con letra)?
function terminos_texto_dice_numero(string $textoNorm, int $n): bool
{
    if (preg_match('/(^|\D)' . $n . '(\D|$)/', $textoNorm)) return true;
    foreach (TERMINOS_NUMEROS as $palabra => $v) {
        if ($v === $n && preg_match('/\b' . $palabra . '\b/', $textoNorm)) return true;
    }
    return false;
}

// Términos que faltan: prompt.
// (28 nov 2026, caso real Exp. 300/2026) La IA ya NO lee el acuerdo suelto: recibe
// el estado actual del asunto (Informe ejecutivo) y la lista de acuerdos del
// expediente, para no revivir un término de un acuerdo viejo o de un trámite que
// cambió (incompetencia, remisión a otro tribunal, suspensión...).
function terminos_prompt_faltantes(string $resumen, string $nuestraParte, array $existentes, string $contexto = ''): array
{
    $lista = $existentes ? implode("\n", array_map(fn($d) => '- ' . $d, $existentes)) : '(ninguno)';
    $contexto = trim($contexto) !== '' ? $contexto : '(no hay más información del expediente)';
    return [
        'system' => 'Eres el control de términos de un despacho laboral en México. Te doy el resumen de UN acuerdo o '
            . "notificación, el estado actual del expediente y la lista de términos que el despacho ya tiene registrados. "
            . "Representamos a la parte $nuestraParte. "
            . 'Busca SOLO términos que ESTE acuerdo CONCEDE o FIJA a NUESTRA parte para hacer algo (ej. "se le concede un '
            . 'término de 8 días para que formule réplica", "15 días para alegatos") y que NO estén ya en la lista. No '
            . 'cuentes términos de la contraparte, ni del tribunal, ni audiencias. Si el resumen no dice el número de '
            . 'días de forma expresa, no lo incluyas. Nunca supongas ni calcules. '
            . 'MUY IMPORTANTE: antes de responder revisa el ESTADO ACTUAL DEL EXPEDIENTE y los acuerdos POSTERIORES. Si '
            . 'después de este acuerdo el trámite cambió (el tribunal se declaró incompetente, remitió el expediente a otro '
            . 'tribunal, se suspendió el procedimiento, hubo convenio, desistimiento o conclusión, o ya se desahogó, se tuvo '
            . 'por precluido o ya pasó la etapa de ese término), ese término YA NO está vigente: responde lista vacía. '
            . 'Ante cualquier duda de si sigue vigente, responde lista vacía. '
            . 'Responde SOLO JSON: {"terminos": [{"para": '
            . '"<qué hay que hacer, corto>", "dias": <número>, "tipo": "habiles"|"naturales", "cita": "<frase copiada '
            . 'LITERAL del resumen, que incluya el número de días>"}]} (lista vacía si no falta ninguno).',
        'user' => "Resumen del acuerdo que revisas:\n$resumen\n\nEstado actual del expediente:\n$contexto"
            . "\n\nTérminos ya registrados en el expediente:\n$lista",
    ];
}

// Número del acuerdo según el nombre del archivo del portal (ej.
// "Acuerdo_No_4_Exp_300-2026.pdf" -> 4). null si no lo trae.
function terminos_numero_acuerdo(string $nombreArchivo): ?int
{
    if (preg_match('/acuerdo[\s_\-]*(?:no|n[uú]m(?:ero)?)?\.?[\s_\-]*(\d{1,4})(?!\d)/iu', $nombreArchivo, $m)) return (int)$m[1];
    return null;
}

// Acuerdo viejo: el término ya pasó de sobra (mismo filtro holgado que
// ia_aplicar_agenda_y_terminos(): 2 días naturales por día del término + 7).
function terminos_acuerdo_ya_paso(string $fechaBase, int $dias, string $hoy): bool
{
    return strtotime($fechaBase) + ($dias * 2 + 7) * 86400 < strtotime($hoy);
}

// ¿Hay un acuerdo POSTERIOR en el expediente? Si sí, el término del acuerdo que
// se revisa ya no es "nuevo" y no se registra. Devuelve qué acuerdo es, o null.
// Solo cuenta evidencia clara:
// - acuerdo/boletín (no descartado) con fecha del acuerdo posterior; si no se
//   leyó la fecha del acuerdo, publicado más de 5 días después (el mismo
//   acuerdo se publica unos días después de dictarse);
// - documento de acuerdo con fecha del acuerdo posterior, o del mismo
//   expediente con número de acuerdo mayor (mismo tipo: laboral o amparo).
function terminos_acuerdo_posterior(PDO $pdo, int $eid, string $fuente, int $id, ?string $fechaBase, ?int $numero, ?int $docOrigenId = null, ?string $categoria = null): ?string
{
    if ($fechaBase) {
        $mas5 = date('Y-m-d', strtotime($fechaBase . ' +5 days'));
        $q = $pdo->prepare("SELECT id, ia_fecha_acuerdo, fecha_publicacion, documento_id FROM avisos_boletin
                            WHERE expediente_id = :e AND estado <> 'descartado'
                              AND ((ia_fecha_acuerdo IS NOT NULL AND ia_fecha_acuerdo > :f)
                                OR (ia_fecha_acuerdo IS NULL AND fecha_publicacion > :f5))");
        $q->execute([':e' => $eid, ':f' => $fechaBase, ':f5' => $mas5]);
        foreach ($q->fetchAll() as $r) {
            if ($fuente === 'aviso' && (int)$r['id'] === $id) continue;
            if ($docOrigenId && (int)$r['documento_id'] === $docOrigenId) continue;
            return 'acuerdo/boletín del ' . ($r['ia_fecha_acuerdo'] ?: $r['fecha_publicacion']);
        }
    }
    $q = $pdo->prepare("SELECT id, nombre_archivo, ia_fecha_acuerdo, COALESCE(NULLIF(categoria, 'otro'), ia_categoria_sugerida) AS cat FROM expediente_documentos
                        WHERE expediente_id = :e AND (categoria IN ('acuerdo','acuerdo_amparo') OR ia_categoria_sugerida IN ('acuerdo','acuerdo_amparo'))");
    $q->execute([':e' => $eid]);
    foreach ($q->fetchAll() as $r) {
        if ($fuente === 'documento' && (int)$r['id'] === $id) continue;
        if ($docOrigenId && (int)$r['id'] === $docOrigenId) continue;
        if ($fechaBase && $r['ia_fecha_acuerdo'] && $r['ia_fecha_acuerdo'] > $fechaBase) return 'documento ' . $r['nombre_archivo'];
        $n = terminos_numero_acuerdo((string)$r['nombre_archivo']);
        // Números de acuerdo solo se comparan dentro del mismo juicio (el amparo numera aparte).
        if ($numero !== null && $n !== null && $n > $numero && ($categoria === null || $r['cat'] === $categoria)) return 'documento ' . $r['nombre_archivo'];
    }
    return null;
}

// Valida términos faltantes: cita literal en el resumen y con el número de días.
function terminos_validar_faltantes(?string $raw, string $resumen): array
{
    if ($raw === null || !preg_match('/\{.*\}/s', $raw, $m)) return [];
    $j = json_decode($m[0], true);
    if (!is_array($j) || !is_array($j['terminos'] ?? null)) return [];
    $resNorm = terminos_normalizar($resumen);
    $ok = [];
    foreach ($j['terminos'] as $t) {
        if (!is_array($t)) continue;
        $dias = (int)($t['dias'] ?? 0);
        $para = trim((string)($t['para'] ?? ''));
        $cita = terminos_normalizar((string)($t['cita'] ?? ''));
        if ($dias < 1 || $dias > 90 || $para === '' || $cita === '' || count(explode(' ', $cita)) < 4) continue;
        if (!str_contains($resNorm, $cita)) continue;            // la frase debe estar en el resumen
        if (!terminos_texto_dice_numero($cita, $dias)) continue; // y decir el número de días
        $ok[] = ['para' => mb_substr($para, 0, 150), 'dias' => $dias, 'tipo' => ($t['tipo'] ?? '') === 'naturales' ? 'naturales' : 'habiles',
                 'cita' => trim((string)$t['cita'])];
    }
    return $ok;
}

// Clave estable de un término (no cambia aunque el abogado vuelva a guardar Pendientes).
function terminos_clave(array $t): string
{
    return 'termino_' . substr(md5($t['expediente_id'] . '|' . $t['que'] . '|' . $t['desde'] . '|' . $t['vence']), 0, 24);
}

// Descripción de un término detectado por el revisor, que SIEMPRE quepa en
// expediente_pendientes.descripcion (VARCHAR 255) sin cortar la fuente (se usa
// para no tomar ese mismo acuerdo como prueba de cumplimiento).
function terminos_descripcion_faltante(string $para, int $dias, string $tipo, string $fechaBase, string $fuente): string
{
    $fuente = mb_substr($fuente, 0, 110);
    $medio = ' (' . $dias . ' días ' . ($tipo === 'naturales' ? 'naturales' : 'hábiles') . ' desde el '
        . date('d/m/Y', strtotime($fechaBase)) . ', revisor IA -- confirmar) (' . $fuente . ')';
    $cabe = 255 - mb_strlen('Término: ') - mb_strlen($medio);
    return 'Término: ' . mb_substr(trim($para), 0, max(20, $cabe)) . $medio;
}
