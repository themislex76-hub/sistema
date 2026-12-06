<?php
declare(strict_types=1);
// (6-dic-2026, decisión del Lic.) "Nuevo expediente con IA" y "Llenar datos con IA".
// Recibe la demanda, los documentos del cliente (INE, CURP, IMSS, capturas, fotos, Word)
// y/o el texto que mandó el cliente. Si no trae id, crea el expediente. Guarda todo en
// Documentos y regresa los ids; la pantalla luego pide leer cada uno con
// expedientes_datos_ia_leer.php (uno por uno, para no pasar del tiempo del servidor).
// Si algo no se alcanza a leer, el cron de documentos lo termina solo.
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/datos_ia_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$pdo = db();
$id = (int)($_POST['id'] ?? 0);
$texto = trim((string)($_POST['texto'] ?? ''));

// $_FILES['demanda'] (uno) y $_FILES['archivos'] (varios)
$archivos = [];
if (isset($_FILES['demanda']) && $_FILES['demanda']['error'] !== UPLOAD_ERR_NO_FILE) {
    $archivos[] = ['f' => $_FILES['demanda'], 'cat' => 'demanda'];
}
if (isset($_FILES['archivos']) && is_array($_FILES['archivos']['name'])) {
    foreach ($_FILES['archivos']['name'] as $i => $nombre) {
        if ($_FILES['archivos']['error'][$i] === UPLOAD_ERR_NO_FILE) continue;
        $archivos[] = ['f' => [
            'name' => $nombre, 'tmp_name' => $_FILES['archivos']['tmp_name'][$i], 'error' => $_FILES['archivos']['error'][$i],
            'size' => $_FILES['archivos']['size'][$i],
        ], 'cat' => 'datos_cliente'];
    }
}
if (!$archivos && $texto === '') fail('Sube la demanda, algún documento o pega los datos del cliente.', 400);
if (mb_strlen($texto) > 60000) fail('El texto es demasiado largo (máximo 60,000 caracteres).', 400);

if ($id > 0) {
    guard_expediente_access($pdo, $user, $id);
} else {
    // Igual que expedientes_create.php
    $abogadoId = $user['rol'] === 'administrador' ? null : $user['id'];
    $pdo->prepare('INSERT INTO expedientes (status, abogado_id) VALUES (:s, :a)')->execute([':s' => 'Status', ':a' => $abogadoId]);
    $id = (int)$pdo->lastInsertId();
    log_historial($pdo, $id, $user, 'expediente', null, 'Expediente creado con IA (demanda / datos del cliente)');
}

$docs = [];
$errores = [];
foreach ($archivos as $a) {
    try {
        $docs[] = ['id' => datos_ia_guardar_archivo($pdo, $id, $a['f'], $a['cat'], $user), 'nombre' => $a['f']['name']];
    } catch (RuntimeException $e) {
        $errores[] = $e->getMessage();
    }
}
if ($texto !== '') {
    try {
        $docs[] = ['id' => datos_ia_guardar_texto($pdo, $id, $texto, $user), 'nombre' => 'Texto del cliente'];
    } catch (RuntimeException $e) {
        $errores[] = $e->getMessage();
    }
}
$pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $id]);

respond(['id' => $id, 'documentos' => $docs, 'errores' => $errores], 201);
