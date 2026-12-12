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

// $_FILES['demanda'] y $_FILES['archivos']: uno o varios cada uno (6-dic: la demanda puede venir en
// varias fotos o PDF).
$archivos = [];
foreach (['demanda' => 'demanda', 'archivos' => 'datos_cliente'] as $campo => $cat) {
    if (!isset($_FILES[$campo])) continue;
    $f = $_FILES[$campo];
    if (!is_array($f['name'])) {
        if ($f['error'] !== UPLOAD_ERR_NO_FILE) $archivos[] = ['f' => $f, 'cat' => $cat];
        continue;
    }
    foreach ($f['name'] as $i => $nombre) {
        if ($f['error'][$i] === UPLOAD_ERR_NO_FILE) continue;
        $archivos[] = ['f' => ['name' => $nombre, 'tmp_name' => $f['tmp_name'][$i], 'error' => $f['error'][$i], 'size' => $f['size'][$i]], 'cat' => $cat];
    }
}
if (count($archivos) > 30) fail('Son demasiados archivos de una vez (máximo 30).', 400);
// (12-dic-2026) Los archivos de más de 1 MB ya no vienen aquí: la pantalla los manda después en pedazos
// (documentos_upload_pedazo.php, porque DonWeb corta subidas de más de ~2 MB); 'grandes' dice cuántos vienen.
$grandes = (int)($_POST['grandes'] ?? 0);
if (!$archivos && $texto === '' && $grandes <= 0) fail('Sube la demanda, algún documento o pega los datos del cliente.', 400);
if (mb_strlen($texto) > 60000) fail('El texto es demasiado largo (máximo 60,000 caracteres).', 400);

if ($id > 0) {
    guard_expediente_access($pdo, $user, $id);
} else {
    // Igual que expedientes_create.php
    // (6-dic-2026) El socio que lo crea queda asignado; el administrador elige socio.
    $abogadoId = $user['rol'] === 'administrador'
        ? expediente_validar_socio($pdo, $_POST['abogado_id'] ?? 0, 'socio asignado')
        : (int)$user['id'];
    $pdo->prepare('INSERT INTO expedientes (status, abogado_id) VALUES (:s, :a)')->execute([':s' => 'Status', ':a' => $abogadoId]);
    $id = (int)$pdo->lastInsertId();
    log_historial($pdo, $id, $user, 'expediente', null, 'Expediente creado con IA (demanda / datos del cliente)');
    log_historial($pdo, $id, $user, 'abogado_asignado', 'Sin asignar', expediente_nombre_usuario($pdo, $abogadoId));
    $avisarAsignacionNuevo = $abogadoId;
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

if (!empty($avisarAsignacionNuevo)) {
    require_once __DIR__ . '/expediente_helpers.php';
    expediente_avisar_asignacion($pdo, $id, $user, [['rol' => 'socio', 'antes' => null, 'despues' => (int)$avisarAsignacionNuevo]], true);
}
respond(['id' => $id, 'documentos' => $docs, 'errores' => $errores], 201);
