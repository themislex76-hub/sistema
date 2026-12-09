<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/whatsapp_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$in = json_input();
$telefono = trim((string)($in['telefono'] ?? ''));
$texto = trim((string)($in['texto'] ?? ''));
if ($telefono === '') fail('Falta el teléfono.', 400);
if ($texto === '') fail('Escribe un mensaje.', 400);

$pdo = db();
if ($user['rol'] !== 'administrador') {
    $chk = $pdo->prepare('SELECT asignado_a FROM prospectos WHERE telefono = :t');
    $chk->execute([':t' => $telefono]);
    $prospecto = $chk->fetch();
    if (!$prospecto || (int)$prospecto['asignado_a'] !== (int)$user['id']) {
        fail('No tienes acceso a este prospecto.', 403);
    }
}

if (!whatsapp_dentro_ventana_24h($pdo, $telefono)) {
    fail('Este número no ha escrito en las últimas 24 horas -- WhatsApp no deja que le escribas tú primero (solo lo sabrías horas después, cuando fallara la entrega en silencio). Pídele que te escriba cualquier cosa para reabrir la conversación, o llámalo directo.', 409);
}

// (9-dic-2026) WhatsApp no acepta más de 4,096 caracteres: un mensaje largo se manda en partes.
$trozos = (mb_strlen($texto) > 3900 && function_exists('whatsapp_partir_texto_largo')) ? whatsapp_partir_texto_largo($texto, 3900) : [$texto];
$stmt = $pdo->prepare(
    "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'humano')"
);
foreach ($trozos as $i => $trozo) {
    if (!whatsapp_enviar($telefono, $trozo)) {
        fail($i === 0
            ? 'No se pudo enviar el mensaje de WhatsApp. Revisa debug_ver_log_whatsapp.php para ver el motivo.'
            : 'Solo se mandó una parte del mensaje (' . $i . ' de ' . count($trozos) . '). Revisa debug_ver_log_whatsapp.php.', 502);
    }
    $stmt->execute([':t' => $telefono, ':texto' => $trozo]);
}

respond(['ok' => true]);
