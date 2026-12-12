<?php
declare(strict_types=1);
// (12-dic-2026, pedido del Lic.) Subida de documentos EN PEDAZOS.
// El servidor de DonWeb corta con "408 Request Timeout" cualquier subida de más de ~2 MB
// (PHP ya acepta 64 MB; el corte es antes de PHP). Así que el navegador parte el archivo en
// pedazos de 1 MB y los manda uno por uno; aquí se guardan aparte y, al llegar el último,
// se juntan y el documento se registra igual que en documentos_upload.php.
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

const PEDAZO_TAMANO_MAXIMO_TOTAL = 20 * 1024 * 1024; // igual que documentos_upload.php
const PEDAZO_TAMANO_MAXIMO = 2 * 1024 * 1024;        // cada pedazo (el navegador manda 1 MB)
const PEDAZO_MAXIMO_CANTIDAD = 40;

$expedienteId = (int)($_POST['expediente_id'] ?? 0);
$categoria = (string)($_POST['categoria'] ?? 'otro');
$subidaId = (string)($_POST['subida_id'] ?? '');
$indice = (int)($_POST['indice'] ?? -1);
$total = (int)($_POST['total'] ?? 0);
$nombreOriginal = trim((string)($_POST['nombre'] ?? ''));
$tamanoTotal = (int)($_POST['tamano_total'] ?? 0);

if ($expedienteId <= 0) fail('Falta el expediente_id.', 400);
if (!preg_match('/^[a-f0-9]{32}$/', $subidaId)) fail('Identificador de subida inválido.', 400);
if ($total < 1 || $total > PEDAZO_MAXIMO_CANTIDAD || $indice < 0 || $indice >= $total) fail('Número de pedazo inválido.', 400);
if ($nombreOriginal === '') fail('Falta el nombre del archivo.', 400);
if ($tamanoTotal <= 0 || $tamanoTotal > PEDAZO_TAMANO_MAXIMO_TOTAL) fail('El archivo debe pesar entre 1 byte y 20 MB.', 400);
if (!in_array($categoria, CATEGORIA_DOCUMENTO_KEYS, true)) $categoria = 'otro';

$ext = strtolower(pathinfo($nombreOriginal, PATHINFO_EXTENSION));
if (!in_array($ext, EXTENSION_DOCUMENTO_PERMITIDA, true)) {
    fail('Tipo de archivo no permitido. Solo se aceptan: ' . implode(', ', EXTENSION_DOCUMENTO_PERMITIDA) . '.', 400);
}

$pdo = db();
guard_expediente_access($pdo, $user, $expedienteId);

if (!isset($_FILES['pedazo']) || $_FILES['pedazo']['error'] !== UPLOAD_ERR_OK) {
    fail('No llegó completo un pedazo del archivo (código ' . ($_FILES['pedazo']['error'] ?? 'sin archivo') . '). Intenta de nuevo.', 400);
}
if ($_FILES['pedazo']['size'] <= 0 || $_FILES['pedazo']['size'] > PEDAZO_TAMANO_MAXIMO) fail('Pedazo de tamaño inválido.', 400);

$dirExpediente = documentos_dir($expedienteId);
$dirPedazos = $dirExpediente . '/_pedazos_' . $subidaId;

// Limpieza: pedazos de subidas abandonadas hace más de un día.
if ($indice === 0) {
    foreach (glob($dirExpediente . '/_pedazos_*', GLOB_ONLYDIR) ?: [] as $viejo) {
        if (@filemtime($viejo) < time() - 86400) {
            foreach (glob($viejo . '/*') ?: [] as $f) @unlink($f);
            @rmdir($viejo);
        }
    }
}

if (!is_dir($dirPedazos) && !mkdir($dirPedazos, 0755, true) && !is_dir($dirPedazos)) {
    fail('No se pudo preparar la carpeta temporal en el servidor.', 500);
}
if (!move_uploaded_file($_FILES['pedazo']['tmp_name'], $dirPedazos . '/' . $indice)) {
    fail('No se pudo guardar un pedazo del archivo en el servidor.', 500);
}

if ($indice < $total - 1) {
    respond(['recibido' => $indice + 1, 'total' => $total]);
}

// Último pedazo: juntar todo.
$nombreDisco = bin2hex(random_bytes(16)) . '.' . $ext;
$destino = $dirExpediente . '/' . $nombreDisco;
$salida = fopen($destino, 'wb');
if (!$salida) fail('No se pudo crear el archivo en el servidor.', 500);
$faltan = [];
for ($i = 0; $i < $total; $i++) {
    $parte = $dirPedazos . '/' . $i;
    if (!is_file($parte)) { $faltan[] = $i + 1; continue; }
    $entrada = fopen($parte, 'rb');
    stream_copy_to_stream($entrada, $salida);
    fclose($entrada);
}
fclose($salida);
$borrarPedazos = function () use ($dirPedazos) {
    foreach (glob($dirPedazos . '/*') ?: [] as $f) @unlink($f);
    @rmdir($dirPedazos);
};
if ($faltan) {
    @unlink($destino);
    $borrarPedazos();
    fail('Faltaron pedazos del archivo (' . implode(', ', $faltan) . '). Vuelve a subirlo.', 400);
}
$tamanoReal = (int)filesize($destino);
$borrarPedazos();
if ($tamanoReal !== $tamanoTotal) {
    @unlink($destino);
    fail('El archivo no llegó completo (' . $tamanoReal . ' de ' . $tamanoTotal . ' bytes). Vuelve a subirlo.', 400);
}

$finfo = finfo_open(FILEINFO_MIME_TYPE);
$tipoMime = $finfo ? (finfo_file($finfo, $destino) ?: null) : null;
if ($finfo) finfo_close($finfo);

$stmt = $pdo->prepare(
    'INSERT INTO expediente_documentos (expediente_id, nombre_archivo, nombre_disco, tipo_mime, tamano_bytes, categoria, subido_por)
     VALUES (:eid, :nombre, :disco, :mime, :tamano, :categoria, :uid)'
);
$stmt->execute([
    ':eid' => $expedienteId,
    ':nombre' => $nombreOriginal,
    ':disco' => $nombreDisco,
    ':mime' => $tipoMime,
    ':tamano' => $tamanoReal,
    ':categoria' => $categoria,
    ':uid' => $user['id'],
]);
$nuevoId = (int)$pdo->lastInsertId(); // antes del UPDATE (que deja lastInsertId en 0)
// Desde "Nuevo con IA" / "Llenar datos con IA": misma nota que datos_ia_registrar_documento().
if (!empty($_POST['para_ia'])) log_historial($pdo, $expedienteId, $user, 'documento', null, 'Subido para leer con IA: ' . $nombreOriginal);

// Igual que documentos_upload.php: avisa al Informe Ejecutivo que hay algo nuevo que leer.
$pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expedienteId]);

respond(['id' => $nuevoId]);
