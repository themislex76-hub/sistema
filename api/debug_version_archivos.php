<?php
declare(strict_types=1);
// (9-dic-2026, después de la caída del 8-dic por un archivo viejo en el servidor)
// Lista cada archivo .php/.js del sistema con su "huella" (sha1) y la fecha en que se subió.
// El Lic. pega este resultado y Claude lo compara con scripts/verificar_zip.php ANTES de mandar
// un zip: así se sabe qué archivos del servidor están viejos y hay que incluirlos.
// No muestra contenido ni contraseñas, solo nombres y huellas. Solo Administrador.
require_once __DIR__ . '/config.php';
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$raiz = dirname(__DIR__);
$archivos = array_merge(glob(__DIR__ . '/*.php') ?: [], glob($raiz . '/assets/*.js') ?: [], [$raiz . '/sw.js', $raiz . '/index.html']);
echo "VERSIONES DEL SERVIDOR " . date('Y-m-d H:i:s') . "\n";
foreach ($archivos as $f) {
    if (!is_file($f)) continue;
    $rel = ltrim(str_replace($raiz, '', $f), '/');
    if (preg_match('/credentials|credenciales|regalo_accesos/i', $rel)) continue;
    echo $rel . ' ' . substr(sha1_file($f), 0, 12) . ' ' . date('Y-m-d H:i', (int)filemtime($f)) . "\n";
}
echo "FIN\n";
