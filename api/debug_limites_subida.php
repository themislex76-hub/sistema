<?php
declare(strict_types=1);
// (12-dic-2026) Revisión de por qué no suben documentos de más de ~2 MB.
// Muestra los límites de PHP que de verdad aplica el hosting, si leyó el .user.ini, el espacio libre,
// y trae un formulario de PRUEBA: el archivo se recibe y se descarta (no se guarda nada).
// Si al probar sale una página de error del hosting (413, 403...), el límite está ANTES de PHP.
// Solo Administrador. Borrarlo del servidor cuando se resuelva.
require_once __DIR__ . '/config.php';
require_admin();
header('Content-Type: text/html; charset=utf-8');

function h($v): string { return htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8'); }
$raiz = dirname(__DIR__);
$ini = [
    'upload_max_filesize' => ini_get('upload_max_filesize'),
    'post_max_size' => ini_get('post_max_size'),
    'memory_limit' => ini_get('memory_limit'),
    'max_execution_time' => ini_get('max_execution_time'),
    'max_input_time' => ini_get('max_input_time'),
    'file_uploads' => ini_get('file_uploads'),
    'display_errors' => ini_get('display_errors'),
    'user_ini.filename' => ini_get('user_ini.filename'),
    'user_ini.cache_ttl' => ini_get('user_ini.cache_ttl'),
    'upload_tmp_dir' => ini_get('upload_tmp_dir') ?: sys_get_temp_dir(),
];
$libre = @disk_free_space($raiz);
$userIniRaiz = is_file($raiz . '/.user.ini');
$userIniApi = is_file(__DIR__ . '/.user.ini');

$prueba = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $len = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if (empty($_FILES) && $len > 0) {
        $prueba = 'NO llegó el archivo: la petición pesaba ' . round($len / 1048576, 2) . ' MB y pasó de post_max_size.';
    } elseif (isset($_FILES['archivo'])) {
        $f = $_FILES['archivo'];
        $codigos = [0 => 'OK, llegó completo', 1 => 'pasó de upload_max_filesize', 2 => 'pasó del límite del formulario', 3 => 'llegó a medias', 4 => 'no se eligió archivo', 6 => 'no hay carpeta temporal', 7 => 'no se pudo escribir en disco (¿disco lleno?)', 8 => 'lo detuvo una extensión de PHP'];
        $prueba = 'Archivo "' . $f['name'] . '" (' . round(((int)$f['size']) / 1048576, 2) . ' MB): código ' . $f['error'] . ' = ' . ($codigos[$f['error']] ?? 'desconocido') . '. No se guardó nada.';
    }
}
?><!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Límites de subida</title>
<style>body{font-family:sans-serif;max-width:720px;margin:20px auto;padding:0 12px}td{padding:4px 10px;border-bottom:1px solid #ddd}.ok{background:#e6f7e6;padding:10px}</style></head><body>
<h2>Límites de subida del hosting</h2>
<table>
<?php foreach ($ini as $k => $v): ?><tr><td><?= h($k) ?></td><td><b><?= h($v === false ? '(no existe)' : $v) ?></b></td></tr><?php endforeach; ?>
<tr><td>.user.ini en la carpeta del sistema</td><td><b><?= $userIniRaiz ? 'SÍ está' : 'NO está' ?></b></td></tr>
<tr><td>.user.ini en la carpeta api</td><td><b><?= $userIniApi ? 'SÍ está' : 'NO está' ?></b></td></tr>
<tr><td>Espacio libre en disco</td><td><b><?= $libre === false ? '(no se pudo leer)' : round($libre / 1073741824, 2) . ' GB' ?></b></td></tr>
<tr><td>Versión de PHP</td><td><b><?= h(PHP_VERSION . ' (' . PHP_SAPI . ')') ?></b></td></tr>
</table>
<?php if ($prueba !== ''): ?><p class="ok"><b>Resultado de la prueba:</b> <?= h($prueba) ?></p><?php endif; ?>
<h3>Prueba de subida (no guarda nada)</h3>
<form method="post" enctype="multipart/form-data"><input type="file" name="archivo"> <button>Probar</button></form>
<p>Si al dar "Probar" sale una página de error del hosting en vez de esta página, el límite está antes de PHP.</p>
</body></html>
