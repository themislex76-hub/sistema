<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/whatsapp_procesar.php';

// (13-dic-2026, OK del Lic.) Prueba del caché de la plática ANTES de prenderlo
// (IA_CACHE_PLATICA_ACTIVO). Con 20 conversaciones reales de los últimos días,
// para el último mensaje del cliente que el bot contestó pide a la IA:
//  1) "Como hoy": fecha en el system y los últimos 20 mensajes.
//  2) "Nuevo": fecha como aviso interno junto al mensaje del cliente y ventana
//     de 10 en 10. Antes se manda (sin mostrar) el turno ANTERIOR del cliente con
//     la versión nueva, como si contestara rápido, para ver si la plática SÍ se
//     reutiliza del caché y cuánto cuesta cada versión.
// NO ejecuta herramientas (no aparta, no genera links, no manda nada a nadie).
// 3 conversaciones por vuelta; se recarga sola. ?reiniciar=1 empieza de nuevo.
// Solo Administrador. Costo ~USD 1-2. No cambia nada del bot en vivo.
require_admin();
@set_time_limit(300);
require_once __DIR__ . '/anthropic_credentials.php';

const CC_TOTAL = 20;
const CC_POR_VUELTA = 3;
$archivo = __DIR__ . '/../data/comparacion_cache.json';

if (isset($_GET['reiniciar'])) @unlink($archivo);
$estado = file_exists($archivo) ? (json_decode((string)file_get_contents($archivo), true) ?: []) : [];
$estado += ['casos' => [], 'usd_hoy' => 0.0, 'usd_nuevo' => 0.0, 'usd_previo' => 0.0];

function cc_llamar(array $system, array $mensajes, int $maxTokens = 4000): array
{
    $payload = [
        'model' => IA_MODELO_BOT,
        'max_tokens' => $maxTokens,
        'system' => $system,
        'tools' => IA_TOOLS,
        'messages' => $mensajes,
    ];
    if (IA_MODELO_BOT_ESFUERZO !== null) {
        $payload['thinking'] = ['type' => 'adaptive'];
        $payload['output_config'] = ['effort' => IA_MODELO_BOT_ESFUERZO];
    } else {
        $payload['thinking'] = ['type' => 'disabled'];
    }
    $ch = curl_init('https://api.anthropic.com/v1/messages');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => [
            'x-api-key: ' . ANTHROPIC_API_KEY,
            'anthropic-version: 2023-06-01',
            'content-type: application/json',
        ],
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE),
        CURLOPT_TIMEOUT => 90,
    ]);
    $raw = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $data = json_decode((string)$raw, true);
    if ($status !== 200 || !is_array($data)) {
        return ['texto' => '(error de la IA: HTTP ' . $status . ')', 'herramientas' => [], 'usd' => 0.0, 'cache_read' => 0, 'escrito' => 0];
    }
    $texto = '';
    $herr = [];
    foreach (($data['content'] ?? []) as $b) {
        if (($b['type'] ?? '') === 'text') $texto .= $b['text'];
        if (($b['type'] ?? '') === 'tool_use') $herr[] = $b['name'] . ' ' . json_encode($b['input'] ?? [], JSON_UNESCAPED_UNICODE);
    }
    $u = $data['usage'] ?? [];
    $cr = (int)($u['cache_read_input_tokens'] ?? 0);
    $cc = (int)($u['cache_creation_input_tokens'] ?? 0);
    $c1h = (int)($u['cache_creation']['ephemeral_1h_input_tokens'] ?? 0);
    $c5m = (int)($u['cache_creation']['ephemeral_5m_input_tokens'] ?? 0);
    $in = (int)($u['input_tokens'] ?? 0);
    $out = (int)($u['output_tokens'] ?? 0);
    @file_put_contents(__DIR__ . '/ia_cache_stats.log', date('c') . ' | model=' . IA_MODELO_BOT . ' | area=comparacion'
        . " | cache_read=$cr | cache_creation=$cc | input=$in | output=$out | cc_1h=$c1h | cc_5m=$c5m\n", FILE_APPEND);
    $usd = ($in * 2 + $out * 10 + $cr * 0.2 + $c1h * 4 + $c5m * 2.5) / 1e6;
    return ['texto' => trim($texto), 'herramientas' => $herr, 'usd' => $usd, 'cache_read' => $cr, 'escrito' => $cc];
}

// Versión de hoy: fecha en un 2o bloque de system, caché en el último mensaje.
function cc_payload_hoy(array $mensajes, string $fecha): array
{
    return [[
        ['type' => 'text', 'text' => IA_SYSTEM_PROMPT, 'cache_control' => ['type' => 'ephemeral', 'ttl' => '1h']],
        ['type' => 'text', 'text' => $fecha],
    ], ia_con_cache_en_ultimo_mensaje($mensajes)];
}

// Versión nueva: la misma función que usará el bot en vivo.
function cc_payload_nuevo(array $mensajes, string $fecha): array
{
    $idx = array_key_last($mensajes);
    return ia_payload_mensajes($mensajes, ['idx' => $idx, 'firma' => '', 'fecha' => $fecha]);
}

function cc_fecha(string $creadoEn): string
{
    try {
        return ia_texto_fecha_para_ia(new DateTimeImmutable($creadoEn));
    } catch (Throwable $e) {
        return ia_texto_fecha_para_ia();
    }
}

$pdo = db();
$hechos = array_column($estado['casos'], 'telefono');
$cols = 'id, direccion, texto, creado_en, media_ruta, media_mime';

if (count($estado['casos']) < CC_TOTAL) {
    $st = $pdo->query("SELECT telefono, MAX(id) AS mx FROM whatsapp_conversaciones
        WHERE direccion = 'saliente' AND respondido_por = 'ia' AND creado_en >= NOW() - INTERVAL 3 DAY
        GROUP BY telefono ORDER BY mx DESC LIMIT 80");
    $candidatos = $st->fetchAll();
    $nuevos = 0;
    foreach ($candidatos as $c) {
        if (count($estado['casos']) >= CC_TOTAL || $nuevos >= CC_POR_VUELTA) break;
        $tel = (string)$c['telefono'];
        if (in_array($tel, $hechos, true)) continue;
        $hechos[] = $tel;
        // Último mensaje del cliente que el bot sí contestó.
        $q = $pdo->prepare("SELECT id, creado_en FROM whatsapp_conversaciones
            WHERE telefono = :t AND direccion = 'entrante' AND id < :mx ORDER BY id DESC LIMIT 1");
        $q->execute([':t' => $tel, ':mx' => (int)$c['mx']]);
        $ent = $q->fetch();
        if (!$ent) continue;
        // Turno anterior del cliente: el último mensaje suyo ANTES de la respuesta previa del bot.
        $q = $pdo->prepare("SELECT MAX(id) FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' AND id < :id");
        $q->execute([':t' => $tel, ':id' => (int)$ent['id']]);
        $salPrevia = (int)$q->fetchColumn();
        $prevId = 0;
        $prevFecha = '';
        if ($salPrevia > 0) {
            $q = $pdo->prepare("SELECT id, creado_en FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' AND id < :id ORDER BY id DESC LIMIT 1");
            $q->execute([':t' => $tel, ':id' => $salPrevia]);
            $p = $q->fetch();
            if ($p) { $prevId = (int)$p['id']; $prevFecha = (string)$p['creado_en']; }
        }
        if ($prevId === 0) continue; // sin turno anterior no se puede medir el caché

        $msHoy = ia_mensajes_desde_historial(whatsapp_historial_para_ia($pdo, $tel, $cols, (int)$ent['id'], false));
        $msNuevo = ia_mensajes_desde_historial(whatsapp_historial_para_ia($pdo, $tel, $cols, (int)$ent['id'], true));
        $msPrevio = ia_mensajes_desde_historial(whatsapp_historial_para_ia($pdo, $tel, $cols, $prevId, true));
        if (!$msHoy || end($msHoy)['role'] !== 'user' || !$msPrevio || end($msPrevio)['role'] !== 'user') continue;

        $q = $pdo->prepare("SELECT texto FROM whatsapp_conversaciones
            WHERE telefono = :t AND id > :id AND direccion = 'saliente' AND id <= :mx ORDER BY id ASC LIMIT 4");
        $q->execute([':t' => $tel, ':id' => (int)$ent['id'], ':mx' => (int)$c['mx']]);
        $real = implode("\n\n", $q->fetchAll(PDO::FETCH_COLUMN));
        $fecha = cc_fecha((string)$ent['creado_en']);

        [$sysH, $mH] = cc_payload_hoy($msHoy, $fecha);
        $hoy = cc_llamar($sysH, $mH);
        // Turno anterior con la versión nueva (deja la plática en caché, como en vivo).
        [$sysP, $mP] = cc_payload_nuevo($msPrevio, cc_fecha($prevFecha));
        $previo = cc_llamar($sysP, $mP, 1);
        [$sysN, $mN] = cc_payload_nuevo($msNuevo, $fecha);
        $nuevo = cc_llamar($sysN, $mN);

        $ultimo = '';
        $cont = end($msHoy)['content'];
        foreach ((is_string($cont) ? [['type' => 'text', 'text' => $cont]] : $cont) as $bl) {
            if (($bl['type'] ?? '') === 'text') $ultimo .= $bl['text'] . ' ';
        }
        $estado['casos'][] = [
            'telefono' => $tel, 'fecha' => (string)$ent['creado_en'], 'cliente' => trim($ultimo), 'real' => $real,
            'hoy' => $hoy, 'nuevo' => $nuevo, 'msj_hoy' => count($msHoy), 'msj_nuevo' => count($msNuevo),
            'plática_reusada' => max(0, $nuevo['cache_read'] - $hoy['cache_read']),
        ];
        $estado['usd_hoy'] += $hoy['usd'];
        $estado['usd_nuevo'] += $nuevo['usd'];
        $estado['usd_previo'] += $previo['usd'];
        $nuevos++;
        file_put_contents($archivo, json_encode($estado, JSON_UNESCAPED_UNICODE));
    }
    if ($nuevos === 0) $estado['sin_mas'] = true;
    file_put_contents($archivo, json_encode($estado, JSON_UNESCAPED_UNICODE));
}

// Señales automáticas de problema en la respuesta nueva.
function cc_alertas(string $texto): array
{
    $a = [];
    if (preg_match('/aviso (interno|del sistema)|\[aviso|sistema del despacho/iu', $texto)) $a[] = 'menciona el aviso interno';
    if (preg_match('/fecha y hora actual|hora actual real/iu', $texto)) $a[] = 'repite el texto de la fecha';
    return $a;
}

$n = count($estado['casos']);
$sigue = $n < CC_TOTAL && empty($estado['sin_mas']);
header('Content-Type: text/html; charset=utf-8');
$h = fn($s) => nl2br(htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'));
echo '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
if ($sigue) echo '<meta http-equiv="refresh" content="1">';
echo '<title>Prueba del caché de la plática</title><style>
body{font-family:system-ui;margin:16px;line-height:1.45;font-size:14px;background:#f6f6f4}
.caso{background:#fff;border:1px solid #ddd;border-radius:10px;padding:12px;margin-bottom:16px}
.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.col{border:1px solid #eee;border-radius:8px;padding:8px;background:#fcfcfb}
.col h4{margin:0 0 6px 0;font-size:13px}.herr{color:#6b3f00;font-size:12px;font-family:monospace;word-break:break-all}
.cli{background:#e8f0fe;border-radius:8px;padding:8px;margin:6px 0 10px}.mal{color:#b00020;font-weight:bold}
.res{background:#fff;border:2px solid #1a73e8;border-radius:10px;padding:12px;margin-bottom:16px}
@media(max-width:800px){.cols{grid-template-columns:1fr}}
</style>';
echo '<h2>Prueba: caché de la plática (como hoy vs. nuevo)</h2>';
echo '<p>Interruptor en el bot en vivo: <b>' . (IA_CACHE_PLATICA_ACTIVO ? 'PRENDIDO' : 'APAGADO (el bot sigue como siempre)') . '</b>. '
    . 'Conversaciones probadas: <b>' . $n . '</b> de ' . CC_TOTAL . ($sigue ? ' (procesando… se recarga sola)' : '')
    . '. <a href="?reiniciar=1">Empezar de nuevo</a></p>';
$reusadas = count(array_filter($estado['casos'], fn($c) => ($c['plática_reusada'] ?? 0) > 0));
$alertas = 0;
foreach ($estado['casos'] as $c) if (cc_alertas($c['nuevo']['texto'])) $alertas++;
echo '<div class="res"><b>Resumen</b><br>'
    . 'Costo de contestar estas ' . $n . ' respuestas: como hoy <b>USD ' . number_format($estado['usd_hoy'], 3) . '</b> · nuevo <b>USD '
    . number_format($estado['usd_nuevo'], 3) . '</b>'
    . ($estado['usd_hoy'] > 0 ? ' (<b>' . round(100 - $estado['usd_nuevo'] / $estado['usd_hoy'] * 100) . '% menos</b>, si el cliente contesta dentro de 5 min)' : '')
    . '<br>Plática reutilizada del caché: <b>' . $reusadas . ' de ' . $n . '</b> respuestas'
    . '<br>Respuestas nuevas con alerta (mencionan el aviso o la fecha): <b' . ($alertas ? ' class="mal"' : '') . '>' . $alertas . '</b>'
    . '<br><small>Gasto total de esta prueba (incluye preparar el caché): USD '
    . number_format($estado['usd_hoy'] + $estado['usd_nuevo'] + $estado['usd_previo'], 2)
    . '. Las respuestas cambian un poco de palabras en cada corrida aunque sea la misma versión: fíjese en que digan lo mismo, '
    . 'sobre todo fechas, "hoy/mañana", horarios y montos.</small></div>';
foreach ($estado['casos'] as $i => $c) {
    echo '<div class="caso"><b>#' . ($i + 1) . '</b> · …' . htmlspecialchars(substr($c['telefono'], -4)) . ' · ' . htmlspecialchars($c['fecha'])
        . ' · mensajes que ve la IA: hoy ' . (int)$c['msj_hoy'] . ', nuevo ' . (int)$c['msj_nuevo']
        . ' · plática reutilizada: ' . number_format((int)$c['plática_reusada']) . ' tokens'
        . '<div class="cli"><b>Cliente:</b> ' . $h($c['cliente']) . '</div><div class="cols">';
    foreach ([['Lo que contestó en realidad', ['texto' => $c['real'], 'herramientas' => []]], ['Como hoy (nueva corrida)', $c['hoy']], ['Nuevo (con caché)', $c['nuevo']]] as $k => [$titulo, $r]) {
        echo '<div class="col"><h4>' . $titulo . (isset($r['usd']) ? ' · USD ' . number_format($r['usd'], 4) : '') . '</h4>';
        if ($k === 2) foreach (cc_alertas($r['texto']) as $al) echo '<div class="mal">⚠ ' . htmlspecialchars($al) . '</div>';
        echo ($r['texto'] !== '' ? $h($r['texto']) : '<i>(sin texto)</i>');
        foreach ($r['herramientas'] as $t) echo '<div class="herr">🔧 ' . htmlspecialchars($t) . '</div>';
        echo '</div>';
    }
    echo '</div></div>';
}
