<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/expediente_helpers.php';

// Llamado por los robots de monitoreo (por ahora solo Federal) cuando
// encuentran un acuerdo nuevo y logran descargar su PDF -- lo guarda en el
// mismo almacén de documentos que ya usa cada expediente (pestaña
// "Documentos"), para que el aviso pueda enlazarlo directo (ver
// avisos_ingest.php, parámetro documento_id) sin que nadie tenga que
// entrar al portal de origen a mano.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
require_robot_key();

const TAMANO_MAXIMO_BYTES_ROBOT = 20 * 1024 * 1024; // 20 MB, igual que la subida manual

$in = json_input();
$expedienteId = (int)($in['expediente_id'] ?? 0);
$nombreOriginal = trim((string)($in['nombre_archivo'] ?? ''));
$contenidoBase64 = (string)($in['contenido_base64'] ?? '');
$categoria = (string)($in['categoria'] ?? 'acuerdo');

if ($expedienteId <= 0) fail('Falta el expediente_id.', 400);
if ($nombreOriginal === '') fail('Falta el nombre del archivo.', 400);
if ($contenidoBase64 === '') fail('Falta el contenido del archivo.', 400);
if (!in_array($categoria, CATEGORIA_DOCUMENTO_KEYS, true)) $categoria = 'otro';

$ext = strtolower(pathinfo($nombreOriginal, PATHINFO_EXTENSION));
if (!in_array($ext, EXTENSION_DOCUMENTO_PERMITIDA, true)) {
    fail('Tipo de archivo no permitido. Solo se aceptan: ' . implode(', ', EXTENSION_DOCUMENTO_PERMITIDA) . '.', 400);
}

$contenido = base64_decode($contenidoBase64, true);
if ($contenido === false || $contenido === '') fail('El contenido del archivo no es un base64 válido.', 400);
if (strlen($contenido) > TAMANO_MAXIMO_BYTES_ROBOT) fail('El archivo pesa más de 20 MB.', 400);

$pdo = db();
$existeExpediente = $pdo->prepare('SELECT id FROM expedientes WHERE id = :id');
$existeExpediente->execute([':id' => $expedienteId]);
if (!$existeExpediente->fetch()) fail('El expediente no existe.', 404);

// (30 nov 2026) Candado contra copias: si ya existe en este expediente un
// archivo con el mismo nombre (y, si no es promoción, el mismo tamaño), no se
// guarda otra vez y se regresa el que ya estaba. Caso real: el Acuerdo No. 3
// del amparo 1146/2026 quedó 13 veces (dos robots Federal encimados y
// conexiones cortadas después de guardar).
if ($categoria === 'promocion') {
    $ya = $pdo->prepare("SELECT id FROM expediente_documentos WHERE expediente_id = :eid AND categoria = 'promocion' AND nombre_archivo = :n ORDER BY id LIMIT 1");
    $ya->execute([':eid' => $expedienteId, ':n' => $nombreOriginal]);
} else {
    $ya = $pdo->prepare('SELECT id FROM expediente_documentos WHERE expediente_id = :eid AND nombre_archivo = :n AND tamano_bytes = :t ORDER BY id LIMIT 1');
    $ya->execute([':eid' => $expedienteId, ':n' => $nombreOriginal, ':t' => strlen($contenido)]);
}
$idYa = $ya->fetchColumn();
if ($idYa) respond(['id' => (int)$idYa, 'ya_existia' => true]);

// (1 dic 2026, pedido del Lic.) Mismo ARCHIVO con otro nombre: el robot del Tribunal Electrónico de
// Edomex baja todo el Árbol (acuerdos incluidos) y el robot de correo baja los mismos acuerdos con otro
// nombre. Si en el expediente ya hay un archivo del mismo tamaño y contenido idéntico (sha256), no se
// guarda otra vez (ni la IA lo vuelve a leer) y se regresa el que ya estaba.
$mismoTamano = $pdo->prepare('SELECT id, nombre_disco FROM expediente_documentos WHERE expediente_id = :eid AND tamano_bytes = :t ORDER BY id');
$mismoTamano->execute([':eid' => $expedienteId, ':t' => strlen($contenido)]);
$hashNuevo = hash('sha256', $contenido);
foreach ($mismoTamano->fetchAll() as $doc) {
    $ruta = documentos_dir($expedienteId) . '/' . $doc['nombre_disco'];
    if (is_file($ruta) && hash_file('sha256', $ruta) === $hashNuevo) {
        respond(['id' => (int)$doc['id'], 'ya_existia' => true, 'mismo_contenido' => true]);
    }
}

$nombreDisco = bin2hex(random_bytes(16)) . '.' . $ext;
$destino = documentos_dir($expedienteId) . '/' . $nombreDisco;
if (file_put_contents($destino, $contenido) === false) {
    fail('No se pudo guardar el archivo en el servidor.', 500);
}

$finfo = finfo_open(FILEINFO_MIME_TYPE);
$tipoMime = $finfo ? (finfo_file($finfo, $destino) ?: null) : null;
if ($finfo) finfo_close($finfo);

$stmt = $pdo->prepare(
    'INSERT INTO expediente_documentos (expediente_id, nombre_archivo, nombre_disco, tipo_mime, tamano_bytes, categoria, subido_por)
     VALUES (:eid, :nombre, :disco, :mime, :tamano, :categoria, NULL)'
);
$stmt->execute([
    ':eid' => $expedienteId,
    ':nombre' => $nombreOriginal,
    ':disco' => $nombreDisco,
    ':mime' => $tipoMime,
    ':tamano' => strlen($contenido),
    ':categoria' => $categoria,
]);

// (1 dic 2026) Se toma el id ANTES del UPDATE de abajo: después del UPDATE, lastInsertId() regresa 0 y el robot
// creía que no se había guardado (caso real Edomex: "data":{"id":0} aunque el archivo sí quedó).
$nuevoId = (int)$pdo->lastInsertId();

// Mismo motivo que documentos_upload.php: un acuerdo nuevo subido por un
// robot es justo el tipo de novedad que el Informe Ejecutivo debe reflejar
// -- sin este UPDATE, expedientes.actualizado_en nunca se movía con esto.
$pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expedienteId]);

respond(['id' => $nuevoId], 201);
