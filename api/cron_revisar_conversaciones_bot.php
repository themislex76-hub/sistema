<?php
declare(strict_types=1);

// Revisión automática diaria de las conversaciones del bot de WhatsApp
// (14 nov 2026, pieza 5 del plan de precisión pedido por el usuario: "el
// bot tiene que dar la asesoría completa, pero más precisa"). Una IA
// revisora lee cada conversación del día anterior en la que contestó el
// bot y la compara contra la LFT oficial (lft_articulos) y los criterios
// del despacho; lo que marque con algún error aparece en Equipo →
// "Conversaciones del bot a revisar". NUNCA le escribe nada al cliente ni
// corrige nada sola.
//
// Cron Job (cPanel): una vez al día, en la madrugada:
//   php /ruta/completa/a/api/cron_revisar_conversaciones_bot.php
// También se puede abrir la URL directo (mismo patrón que los demás
// crons). Parámetro opcional ?fecha=AAAA-MM-DD (o 1er argumento en
// línea de comandos) para revisar otro día; por defecto, ayer.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/push_helpers.php';

const REVISION_BOT_LOTE = 40;          // conversaciones por corrida (costo acotado)
const REVISION_BOT_CONTEXTO_PREVIO = 12; // mensajes de días anteriores como contexto

$fecha = $argv[1] ?? ($_GET['fecha'] ?? null);
if (!$fecha || !preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$fecha)) {
    $fecha = date('Y-m-d', strtotime('-1 day'));
}

$pdo = db();

// Solo conversaciones donde el CLIENTE escribió ese día y el BOT le
// contestó (excluye recordatorios/plantillas sueltas sin conversación).
$stmt = $pdo->prepare(
    "SELECT c.telefono
     FROM whatsapp_conversaciones c
     WHERE c.creado_en >= :ini AND c.creado_en < DATE_ADD(:ini2, INTERVAL 1 DAY)
     GROUP BY c.telefono
     HAVING SUM(c.direccion = 'entrante') > 0
        AND SUM(c.direccion = 'saliente' AND c.respondido_por = 'ia') > 0
     ORDER BY MAX(c.creado_en) DESC"
);
$stmt->execute([':ini' => $fecha, ':ini2' => $fecha]);
$telefonos = $stmt->fetchAll(PDO::FETCH_COLUMN);

$yaRevisado = $pdo->prepare('SELECT 1 FROM bot_revisiones WHERE telefono = :t AND fecha = :f');
$msgsDia = $pdo->prepare(
    "SELECT direccion, texto, respondido_por, creado_en FROM whatsapp_conversaciones
     WHERE telefono = :t AND creado_en >= :ini AND creado_en < DATE_ADD(:ini2, INTERVAL 1 DAY)
     ORDER BY creado_en, id"
);
$msgsPrevios = $pdo->prepare(
    'SELECT direccion, texto, respondido_por, creado_en FROM whatsapp_conversaciones
     WHERE telefono = :t AND creado_en < :ini
     ORDER BY creado_en DESC, id DESC LIMIT ' . REVISION_BOT_CONTEXTO_PREVIO
);
// Cálculos reales de la calculadora oficial ese día: así el revisor sabe si
// las cifras del bot salieron de la herramienta o las hizo a mano (sin esto
// marcaba "no consta que usó la herramienta" en casi todos los cálculos).
$stmtCalc = $pdo->prepare(
    "SELECT creado_en, monto_total, calculo_json FROM calculos_liquidacion
     WHERE telefono = :t AND creado_en >= :ini AND creado_en < DATE_ADD(:ini2, INTERVAL 1 DAY)
     ORDER BY id"
);
$resumenCalculo = function (?string $json): string {
    $c = $json ? json_decode($json, true) : null;
    if (!is_array($c)) return '';
    $partes = [];
    foreach ([
        'salario_diario' => 'salario diario', 'sdi_usado' => 'SDI', 'aguinaldo_monto' => 'aguinaldo',
        'vacaciones_monto' => 'vacaciones', 'prima_vacacional_monto' => 'prima vacacional',
        'prima_antiguedad_monto' => 'prima de antigüedad', 'indemnizacion_90_dias_monto' => '3 meses',
        'indemnizacion_20_dias_monto' => '20 días por año', 'indemnizacion_un_mes_art54_monto' => 'un mes (Art. 54)', 'salarios_devengados_monto' => 'salarios devengados',
        'total_finiquito' => 'finiquito',
    ] as $k => $etq) {
        if (isset($c[$k]) && is_numeric($c[$k]) && (float)$c[$k] > 0) $partes[] = "$etq $" . number_format((float)$c[$k], 2);
    }
    // Días de vacaciones y lo que la calculadora descartó (20-nov-2026): sin
    // esto el revisor no podía saber si el bot sí pasó las vacaciones de
    // años anteriores y marcaba "solo calculó el último año" a ciegas.
    if (!empty($c['antiguedad_texto'])) $partes[] = 'antigüedad ' . $c['antiguedad_texto'];
    if (isset($c['vacaciones_dias'])) $partes[] = 'días de vacaciones contados ' . $c['vacaciones_dias'];
    foreach (['vacaciones_anteriores_dias_prescritos' => 'días de vacaciones anteriores PRESCRITOS (descartados por la calculadora)',
              'vacaciones_anteriores_dias_excedentes' => 'días de vacaciones anteriores EXCEDENTES (reportó más de lo que da la ley)'] as $k => $etq) {
        if (isset($c[$k]) && (float)$c[$k] > 0) $partes[] = "$etq " . $c[$k];
    }
    return implode(', ', $partes);
};
$guardar = $pdo->prepare(
    'INSERT INTO bot_revisiones (telefono, fecha, veredicto, gravedad, resumen, hallazgos)
     VALUES (:t, :f, :v, :g, :r, :h)'
);

$stmtCursos = $pdo->prepare(
    "SELECT curso_slug, creado_en, estado, pagado_en FROM compras_curso
     WHERE telefono = :t ORDER BY id DESC LIMIT 5"
);

$stmtCitas = $pdo->prepare(
    "SELECT creado_en, fecha, hora_inicio AS hora, estado, pagado_en FROM citas_asesoria
     WHERE telefono = :t ORDER BY id DESC LIMIT 5"
);

$revisadas = 0; $conProblema = 0; $fallidas = 0; $saltadas = 0; $altas = [];
foreach ($telefonos as $tel) {
    if ($revisadas + $fallidas >= REVISION_BOT_LOTE) break;
    $yaRevisado->execute([':t' => $tel, ':f' => $fecha]);
    if ($yaRevisado->fetchColumn()) { $saltadas++; continue; }

    $msgsDia->execute([':t' => $tel, ':ini' => $fecha, ':ini2' => $fecha]);
    $mensajes = $msgsDia->fetchAll();
    $msgsPrevios->execute([':t' => $tel, ':ini' => $fecha]);
    $previos = array_reverse($msgsPrevios->fetchAll());

    $calculos = [];
    try {
        $stmtCalc->execute([':t' => $tel, ':ini' => $fecha, ':ini2' => $fecha]);
        foreach ($stmtCalc->fetchAll() as $fc) {
            $calculos[] = ['creado_en' => $fc['creado_en'], 'monto_total' => $fc['monto_total'], 'detalle' => $resumenCalculo($fc['calculo_json'] ?? null)];
        }
    } catch (Throwable $e) {
        $calculos = [];
    }

    // 27-nov-2026: asesorías del teléfono, para detectar ventas perdidas.
    $citas = [];
    try {
        $stmtCitas->execute([':t' => $tel]);
        $citas = $stmtCitas->fetchAll();
    } catch (Throwable $e) {
        $citas = [];
    }

    // 28-nov-2026: compras de cursos, para detectar ventas de cursos perdidas.
    $cursos = [];
    try {
        $stmtCursos->execute([':t' => $tel]);
        $cursos = $stmtCursos->fetchAll();
    } catch (Throwable $e) {
        $cursos = [];
    }

    $res = ia_revisar_conversacion_bot($pdo, $mensajes, $previos, $calculos, $citas, $cursos);
    if ($res === null) { $fallidas++; continue; }
    // 1-dic-2026: quien escribió después de las 7 pm se contesta a las 8 am (no es falla del bot).
    $res = ia_revision_quitar_sin_respuesta_fuera_horario($res, $mensajes);

    $guardar->execute([
        ':t' => $tel, ':f' => $fecha, ':v' => $res['veredicto'], ':g' => $res['gravedad'],
        ':r' => $res['resumen'] ?: null,
        ':h' => $res['hallazgos'] ? json_encode($res['hallazgos'], JSON_UNESCAPED_UNICODE) : null,
    ]);
    $revisadas++;
    if ($res['veredicto'] === 'revisar') {
        $conProblema++;
        if ($res['gravedad'] === 'alta') $altas[] = $tel . ': ' . ($res['resumen'] ?: 'error grave');
    }
}

// Aviso al Administrador solo si hay errores graves (los demás se ven en el panel).
if ($altas) {
    $admins = $pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN);
    foreach ($admins as $adminId) {
        push_enviar_a_usuario(
            $pdo, (int)$adminId, '🤖 Bot: ' . count($altas) . ' conversación(es) con error grave',
            push_armar_cuerpo($altas), '/sistema/?revision_bot=1'
        );
    }
}

$msg = "Revisión del bot ($fecha): " . count($telefonos) . " conversación(es) del día, $revisadas revisada(s) con IA, "
    . "$conProblema con algo que revisar (" . count($altas) . " grave(s)), $saltadas ya revisada(s) antes, $fallidas fallida(s).";
if (PHP_SAPI !== 'cli') header('Content-Type: text/plain; charset=utf-8');
echo $msg . "\n";
