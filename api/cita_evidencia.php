<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/citas_helpers.php';
require_once __DIR__ . '/mercadopago_helpers.php';

// (5-dic-2026, decisión del Lic., contracargo 190880267359) "Evidencia para contracargo":
// un PDF con todo lo que demuestra que la asesoría se contrató y se dio: operación de
// Mercado Pago, servicio contratado, teléfonos, fecha y hora, constancia enviada y la
// plática completa de WhatsApp con hora de cada mensaje. Se sube tal cual a la
// reclamación de Mercado Pago.
// Uso: cita_evidencia.php?id=1258  |  ?operacion=190880267359  |  ?telefono=5554768417
// Solo el Administrador o el abogado de esa cita. Si el servidor no tiene dompdf,
// sale la misma hoja en HTML para "Imprimir → Guardar como PDF".
$user = require_login();
$pdo = db();

$id = (int)($_GET['id'] ?? 0);
$operacion = preg_replace('/\D/', '', (string)($_GET['operacion'] ?? ''));
$telefono = preg_replace('/\D/', '', (string)($_GET['telefono'] ?? ''));

$sel = 'SELECT c.*, u.nombre AS abogado_nombre FROM citas_asesoria c LEFT JOIN usuarios u ON u.id = c.usuario_id';
if ($id > 0) {
    $st = $pdo->prepare("$sel WHERE c.id = :v");
    $st->execute([':v' => $id]);
} elseif ($operacion !== '') {
    $st = $pdo->prepare("$sel WHERE c.mp_payment_id = :v ORDER BY c.id DESC LIMIT 1");
    $st->execute([':v' => $operacion]);
} elseif (strlen($telefono) >= 10) {
    $st = $pdo->prepare("$sel WHERE c.telefono LIKE :v AND c.pagado_en IS NOT NULL ORDER BY c.id DESC LIMIT 1");
    $st->execute([':v' => '%' . substr($telefono, -10)]);
} else {
    fail('Indica ?id=, ?operacion= o ?telefono=', 400);
}
$cita = $st->fetch();
if (!$cita) fail('No encontré esa asesoría.', 404);
if ($user['rol'] !== 'administrador' && (int)$cita['usuario_id'] !== (int)$user['id']) {
    fail('No tienes acceso a esta cita.', 403);
}

$tel = (string)$cita['telefono'];
$conv = $pdo->prepare('SELECT direccion, texto, creado_en FROM whatsapp_conversaciones WHERE telefono = :t ORDER BY creado_en ASC, id ASC');
$conv->execute([':t' => $tel]);
$mensajes = $conv->fetchAll();

$h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
$dt = function (?string $s): string {
    if (!$s) return '—';
    $t = strtotime($s);
    return $t ? date('d/m/Y H:i:s', $t) : $s;
};
$servicio = citas_descripcion_servicio((string)$cita['fecha'], (string)$cita['hora_inicio'], $tel);
$estadoTxt = [
    'confirmada' => 'Pagada y confirmada', 'pendiente_pago' => 'Pendiente de pago',
    'cancelada' => 'Cancelada', 'expirada' => 'Expirada',
][$cita['estado']] ?? $cita['estado'];

$filas = [
    'Operación de Mercado Pago' => $cita['mp_payment_id'] ?: '—',
    'Referencia externa (núm. de cita)' => $cita['id'],
    'Monto' => '$' . number_format((float)$cita['monto'], 2) . ' MXN',
    'Fecha y hora del pago' => $dt($cita['pagado_en'] ?? null),
    'Servicio contratado' => $servicio,
    'Cliente' => trim(($cita['nombre_cliente'] ?? '') . ' — tel. ' . citas_telefono_legible($tel), ' —'),
    // Siempre el Lic.: usuarios.nombre puede ser "Administrador" (5-dic, evidencia del contracargo 190880267359).
    'Abogado que dio la asesoría' => 'Lic. Rubén Buerhend — tel. ' . citas_telefono_legible(CITAS_TELEFONO_ABOGADO),
    'Fecha y hora acordadas' => citas_formatear_fecha_hora((string)$cita['fecha'], (string)$cita['hora_inicio']),
    // El webhook cancela la cita cuando llega el contracargo: no es que no se diera.
    'Estado de la cita' => ($cita['estado'] === 'cancelada' && !empty($cita['pagado_en']))
        ? 'Pagada el ' . $dt($cita['pagado_en']) . ' (el sistema la canceló después, al recibir el contracargo)'
        : $estadoTxt,
    'Resultado de la llamada' => !empty($cita['no_contesto_en'])
        ? 'El cliente NO contestó 2 llamadas a la hora acordada (registrado el ' . $dt($cita['no_contesto_en']) . ')'
        : (!empty($cita['atendida']) ? ('Asesoría realizada' . (!empty($cita['atendida_en']) ? ' (registrado el ' . $dt($cita['atendida_en']) . ')' : '')) : 'Sin registrar'),
    'Aviso enviado al cliente por WhatsApp' => !empty($cita['constancia_enviada_en']) ? $dt($cita['constancia_enviada_en']) : '—',
    'Respuesta del cliente al aviso' => !empty($cita['constancia_respuesta'])
        ? (['si' => 'Confirmó que SÍ recibió la asesoría', 'no' => 'Dijo que NO', 'mensaje' => 'Respondió'][$cita['constancia_respuesta']] ?? $cita['constancia_respuesta'])
          . ' — ' . $dt($cita['constancia_respuesta_en'] ?? null) . ': "' . ($cita['constancia_respuesta_texto'] ?? '') . '"'
        : '—',
];

// (5-dic-2026, decisión del Lic.) Quién pagó según Mercado Pago: si coincide con el cliente, se cae el "yo no fui".
$pago = !empty($cita['mp_payment_id']) ? mercadopago_obtener_pago((string)$cita['mp_payment_id']) : null;
if ($pago) {
    $titular = trim((string)($pago['card']['cardholder']['name'] ?? ''));
    $pagador = trim(((string)($pago['payer']['first_name'] ?? '')) . ' ' . ((string)($pago['payer']['last_name'] ?? '')));
    $tarjeta = trim(((string)($pago['payment_method_id'] ?? '')) . (!empty($pago['card']['last_four_digits']) ? ' terminación ' . $pago['card']['last_four_digits'] : ''));
    $filas['Titular de la tarjeta (Mercado Pago)'] = $titular !== '' ? $titular : '—';
    if ($pagador !== '') $filas['Nombre del pagador (Mercado Pago)'] = $pagador;
    if (!empty($pago['payer']['email'])) $filas['Correo del pagador (Mercado Pago)'] = (string)$pago['payer']['email'];
    if ($tarjeta !== '') $filas['Medio de pago'] = $tarjeta;
    $filas['Estado del pago en Mercado Pago'] = trim(((string)($pago['status'] ?? '')) . ' ' . ((string)($pago['status_detail'] ?? '')));
    if (!empty($pago['date_approved'])) $filas['Pago aprobado (Mercado Pago)'] = $dt((string)$pago['date_approved']);
}

$tabla = '';
foreach ($filas as $k => $v) {
    $tabla .= '<tr><th>' . $h($k) . '</th><td>' . $h($v) . '</td></tr>';
}
$chat = '';
foreach ($mensajes as $m) {
    $quien = $m['direccion'] === 'entrante' ? 'Cliente (' . citas_telefono_legible($tel) . ')' : 'Expertos Laborales';
    $texto = trim((string)$m['texto']) !== '' ? nl2br($h($m['texto']))
        : ($m['direccion'] === 'entrante' ? '<i>(el cliente envió una imagen, audio o archivo)</i>' : '<i>(archivo enviado por el despacho)</i>');
    $clase = $m['direccion'] === 'entrante' ? 'in' : 'out';
    $chat .= '<div class="msg ' . $clase . '"><div class="meta">' . $h($dt($m['creado_en'])) . ' · ' . $h($quien) . '</div>' . $texto . '</div>';
}
if ($chat === '') $chat = '<p><i>No hay mensajes guardados con este número.</i></p>';

$generado = date('d/m/Y H:i');
$html = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Evidencia asesoría ' . $h($cita['id']) . '</title>
<style>
body{font-family:"DejaVu Sans",Arial,sans-serif;font-size:11px;color:#16233d;margin:24px;}
h1{font-size:17px;margin:0 0 4px;} h2{font-size:13px;margin:18px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px;}
.sub{color:#555;margin-bottom:12px;}
table{border-collapse:collapse;width:100%;} th,td{border:1px solid #ccc;padding:5px 7px;text-align:left;vertical-align:top;}
th{background:#f1f1f1;width:34%;}
.msg{border:1px solid #ddd;border-radius:4px;padding:5px 7px;margin:0 0 5px;page-break-inside:avoid;}
.msg.in{background:#fff;} .msg.out{background:#eef6ee;}
.meta{color:#666;font-size:9.5px;margin-bottom:2px;}
.nota{font-size:10px;color:#555;margin-top:14px;}
@media print{.noprint{display:none}}
</style></head><body>
<div class="noprint" style="margin-bottom:10px"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>
<h1>Evidencia de servicio prestado — Asesoría legal telefónica</h1>
<div class="sub">Expertos Laborales Abogados · expertoslaborales.com · Generado el ' . $h($generado) . '</div>
<h2>1. Datos de la operación y del servicio</h2>
<table>' . $tabla . '</table>
<h2>2. Conversación completa de WhatsApp con el cliente (' . count($mensajes) . ' mensajes, en orden y con hora)</h2>
' . $chat . '
<p class="nota">Registro tomado del sistema de mensajería del despacho (WhatsApp Business), número del cliente ' . $h(citas_telefono_legible($tel)) . '.
Horas en tiempo del centro de México. El servicio fue una llamada telefónica del ' . $h(citas_telefono_legible(CITAS_TELEFONO_ABOGADO)) . ' al ' . $h(citas_telefono_legible($tel)) . '.</p>
</body></html>';

$nombre = 'evidencia_asesoria_' . (int)$cita['id'] . ($cita['mp_payment_id'] ? '_op_' . preg_replace('/\D/', '', (string)$cita['mp_payment_id']) : '') . '.pdf';
$autoload = __DIR__ . '/vendor/autoload.php';
if (is_file($autoload) && ($_GET['formato'] ?? '') !== 'html') {
    require_once $autoload;
    $pdf = new \Dompdf\Dompdf(['isRemoteEnabled' => false, 'defaultFont' => 'DejaVu Sans']);
    $pdf->loadHtml(str_replace('<div class="noprint" style="margin-bottom:10px"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>', '', $html));
    $pdf->setPaper('letter', 'portrait');
    $pdf->render();
    header('Content-Type: application/pdf');
    header('Content-Disposition: inline; filename="' . $nombre . '"');
    echo $pdf->output();
    exit;
}
header('Content-Type: text/html; charset=utf-8');
echo $html;
