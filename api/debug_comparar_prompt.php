<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/whatsapp_procesar.php';

// (4-dic-2026, OK del Lic.) Comparación de las instrucciones del bot: la
// versión de siempre (IA_SYSTEM_PROMPT_ANTERIOR) contra la versión compacta
// (IA_SYSTEM_PROMPT_COMPACTO, más barata), con las MISMAS conversaciones
// reales de los últimos días. Para cada una toma el último mensaje del
// cliente que el bot contestó y pide a la IA la respuesta con cada versión.
// NO ejecuta herramientas (no aparta citas, no genera links, no manda nada a
// nadie): solo muestra lo que el bot contestaría o qué herramienta pediría.
// Procesa 3 conversaciones por vuelta y se recarga sola hasta llegar a 20.
// ?reiniciar=1 empieza de nuevo. Solo Administrador. Costo ~USD 1-2.
require_admin();
@set_time_limit(300);
require_once __DIR__ . '/anthropic_credentials.php';

const COMPARAR_TOTAL = 20;
const COMPARAR_POR_VUELTA = 3;
$archivo = __DIR__ . '/../data/comparacion_prompt.json';

if (isset($_GET['reiniciar'])) @unlink($archivo);
$estado = file_exists($archivo) ? (json_decode((string)file_get_contents($archivo), true) ?: []) : [];
$estado += ['casos' => [], 'usd' => 0.0];

function comparar_llamar(string $system, array $mensajes, string $fechaTexto): array
{
    $payload = [
        'model' => IA_MODELO_BOT,
        'max_tokens' => 4000,
        'system' => [
            ['type' => 'text', 'text' => $system, 'cache_control' => ['type' => 'ephemeral', 'ttl' => '1h']],
            ['type' => 'text', 'text' => $fechaTexto],
        ],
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
        return ['texto' => '(error de la IA: HTTP ' . $status . ')', 'herramientas' => [], 'usd' => 0.0, 'cache_read' => 0];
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
    $in = (int)($u['input_tokens'] ?? 0);
    $out = (int)($u['output_tokens'] ?? 0);
    @file_put_contents(__DIR__ . '/ia_cache_stats.log', date('c') . ' | model=' . IA_MODELO_BOT . ' | area=comparacion'
        . " | cache_read=$cr | cache_creation=$cc | input=$in | output=$out\n", FILE_APPEND);
    $usd = ($in * 2 + $out * 10 + $cr * 0.2 + $cc * 4) / 1e6;
    return ['texto' => trim($texto), 'herramientas' => $herr, 'usd' => $usd, 'cache_read' => $cr + $cc + $in];
}

$pdo = db();
$hechos = array_column($estado['casos'], 'telefono');

if (count($estado['casos']) < COMPARAR_TOTAL) {
    $st = $pdo->query("SELECT telefono, MAX(id) AS mx FROM whatsapp_conversaciones
        WHERE direccion = 'saliente' AND respondido_por = 'ia' AND creado_en >= NOW() - INTERVAL 3 DAY
        GROUP BY telefono ORDER BY mx DESC LIMIT 60");
    $candidatos = $st->fetchAll();
    $nuevos = 0;
    foreach ($candidatos as $c) {
        if (count($estado['casos']) >= COMPARAR_TOTAL || $nuevos >= COMPARAR_POR_VUELTA) break;
        $tel = (string)$c['telefono'];
        if (in_array($tel, $hechos, true)) continue;
        // Último mensaje del cliente que el bot sí contestó.
        $q = $pdo->prepare("SELECT id, creado_en FROM whatsapp_conversaciones
            WHERE telefono = :t AND direccion = 'entrante' AND id < :mx ORDER BY id DESC LIMIT 1");
        $q->execute([':t' => $tel, ':mx' => (int)$c['mx']]);
        $ent = $q->fetch();
        if (!$ent) { $hechos[] = $tel; continue; }
        $q = $pdo->prepare('SELECT direccion, texto, media_ruta, media_mime FROM whatsapp_conversaciones
            WHERE telefono = :t AND id <= :id ORDER BY id DESC LIMIT 20');
        $q->execute([':t' => $tel, ':id' => (int)$ent['id']]);
        $historial = array_reverse($q->fetchAll());
        $mensajes = ia_mensajes_desde_historial($historial);
        if (!$mensajes || end($mensajes)['role'] !== 'user') { $hechos[] = $tel; continue; }
        $q = $pdo->prepare("SELECT texto FROM whatsapp_conversaciones
            WHERE telefono = :t AND id > :id AND direccion = 'saliente' AND id <= :mx ORDER BY id ASC LIMIT 4");
        $q->execute([':t' => $tel, ':id' => (int)$ent['id'], ':mx' => (int)$c['mx']]);
        $real = implode("\n\n", $q->fetchAll(PDO::FETCH_COLUMN));
        $fechaTexto = 'Fecha y hora actual real ahora mismo: ' . (string)$ent['creado_en']
            . ' (hora de Ciudad de México). Úsala siempre como referencia de "hoy".';
        $a = comparar_llamar(IA_SYSTEM_PROMPT_ANTERIOR, $mensajes, $fechaTexto);
        $b = comparar_llamar(IA_SYSTEM_PROMPT_COMPACTO, $mensajes, $fechaTexto);
        $ultimo = '';
        foreach (end($mensajes)['content'] as $bl) if (($bl['type'] ?? '') === 'text') $ultimo .= $bl['text'] . ' ';
        $estado['casos'][] = [
            'telefono' => $tel, 'fecha' => (string)$ent['creado_en'], 'cliente' => trim($ultimo),
            'real' => $real, 'anterior' => $a, 'compacto' => $b,
        ];
        $estado['usd'] += $a['usd'] + $b['usd'];
        $hechos[] = $tel;
        $nuevos++;
        file_put_contents($archivo, json_encode($estado, JSON_UNESCAPED_UNICODE));
    }
    if ($nuevos === 0) $estado['sin_mas'] = true;
    file_put_contents($archivo, json_encode($estado, JSON_UNESCAPED_UNICODE));
}

$n = count($estado['casos']);
$sigue = $n < COMPARAR_TOTAL && empty($estado['sin_mas']);
header('Content-Type: text/html; charset=utf-8');
$h = fn($s) => nl2br(htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'));
echo '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
if ($sigue) echo '<meta http-equiv="refresh" content="1">';
echo '<title>Comparar instrucciones del bot</title><style>
body{font-family:system-ui;margin:16px;line-height:1.45;font-size:14px;background:#f6f6f4}
.caso{background:#fff;border:1px solid #ddd;border-radius:10px;padding:12px;margin-bottom:16px}
.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.col{border:1px solid #eee;border-radius:8px;padding:8px;background:#fcfcfb}
.col h4{margin:0 0 6px 0;font-size:13px}.herr{color:#6b3f00;font-size:12px;font-family:monospace;word-break:break-all}
.cli{background:#e8f0fe;border-radius:8px;padding:8px;margin:6px 0 10px}
@media(max-width:800px){.cols{grid-template-columns:1fr}}
</style>';
echo '<h2>Instrucciones del bot: de siempre vs. compactas</h2>';
$tamA = mb_strlen(IA_SYSTEM_PROMPT_ANTERIOR);
$tamB = mb_strlen(IA_SYSTEM_PROMPT_COMPACTO);
echo '<p>Tamaño: de siempre ' . number_format($tamA) . ' caracteres; compactas ' . number_format($tamB)
    . ' (' . round(100 - $tamB / max(1, $tamA) * 100) . '% menos). En uso ahora: <b>'
    . (IA_USAR_PROMPT_COMPACTO ? 'compactas' : 'de siempre') . '</b>.</p>';
echo '<p>Conversaciones comparadas: <b>' . $n . '</b> de ' . COMPARAR_TOTAL
    . ($sigue ? ' (procesando… la página se recarga sola)' : '') . '. Gasto de esta prueba: USD ' . number_format($estado['usd'], 2)
    . '. La IA no ejecuta herramientas aquí: solo se ve qué pediría. <a href="?reiniciar=1">Empezar de nuevo</a></p>';
foreach ($estado['casos'] as $i => $c) {
    echo '<div class="caso"><b>#' . ($i + 1) . '</b> · …' . htmlspecialchars(substr($c['telefono'], -4)) . ' · ' . htmlspecialchars($c['fecha'])
        . '<div class="cli"><b>Cliente:</b> ' . $h($c['cliente']) . '</div><div class="cols">';
    foreach ([['Lo que contestó en realidad', ['texto' => $c['real'], 'herramientas' => []]], ['De siempre (nueva corrida)', $c['anterior']], ['Compactas', $c['compacto']]] as [$titulo, $r]) {
        echo '<div class="col"><h4>' . $titulo . '</h4>' . ($r['texto'] !== '' ? $h($r['texto']) : '<i>(sin texto)</i>');
        foreach ($r['herramientas'] as $t) echo '<div class="herr">🔧 ' . htmlspecialchars($t) . '</div>';
        echo '</div>';
    }
    echo '</div></div>';
}
