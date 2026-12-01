<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/push_helpers.php';

// (1 dic 2026, pedido del Lic.) Un robot local pide mandar un aviso al celular de los
// administradores. Primer uso: el robot del Tribunal Electrónico de Edomex avisa cuando la
// sesión que el Lic. abrió a mano (el portal tiene "No soy un robot", que NO se brinca) ya
// venció y hay que volver a entrar con entrar.bat. El robot manda el aviso UNA vez por sesión.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
require_robot_key();

$in = json_input();
$robot = trim((string)($in['robot'] ?? ''));
$titulo = trim((string)($in['titulo'] ?? ''));
$mensaje = trim((string)($in['mensaje'] ?? ''));
if (!in_array($robot, ['edomex_tribunal'], true)) fail('Robot desconocido.', 400);
if ($titulo === '' || $mensaje === '') fail('Falta título o mensaje.', 400);

$pdo = db();
$admins = $pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN);
foreach ($admins as $uid) {
    push_enviar_a_usuario($pdo, (int)$uid, mb_substr($titulo, 0, 120), mb_substr($mensaje, 0, 500), '/sistema/');
}
file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [robot_aviso] robot=$robot avisados=" . count($admins) . ' | ' . mb_substr($mensaje, 0, 200) . "\n", FILE_APPEND);
respond(['ok' => true, 'avisados' => count($admins)]);
