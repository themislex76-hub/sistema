<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/busqueda_helpers.php';

// Búsqueda de expedientes con lenguaje natural (ver ia_buscar_expedientes()
// en ia_helpers.php). El frontend ya arma, por cada expediente visible para
// el usuario en sesión, un resumen de texto con solo los campos ya
// capturados (resumenBusquedaCaso() en app.js) -- este endpoint solo le
// pasa la pregunta + esos resúmenes a la IA y regresa qué expedientes
// coinciden. No hay caché: cada búsqueda es una pregunta distinta.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
$user = require_login();
require_csrf();

$in = json_input();
$pregunta = trim((string)($in['pregunta'] ?? ''));
$casos = is_array($in['casos'] ?? null) ? $in['casos'] : [];

if ($pregunta === '') fail('Escribe una pregunta para buscar.', 400);
if (!$casos) respond(['resultados' => []]);

// Tope defensivo -- ningún despacho tiene hoy tantos expedientes activos
// como para acercarse a esto, pero evita un prompt descontrolado si algún
// día lo tiene.
$casos = array_slice($casos, 0, 500);

// 29 nov 2026: solo expedientes a los que el usuario tiene acceso, y a cada
// uno se le agrega lo que el sistema ya tiene guardado (términos, agenda,
// acción sugerida del Informe ejecutivo, último acuerdo, preguntas). Ver
// busqueda_helpers.php. Orden fijo por id para que la "memoria" (caché) de la
// IA sirva en búsquedas seguidas.
$pdo = db();
$permitidos = array_flip(busqueda_ids_permitidos($pdo, $user, array_map(fn($c) => (int)($c['id'] ?? 0), $casos)));
$casos = array_values(array_filter($casos, fn($c) => isset($permitidos[(int)($c['id'] ?? 0)])));
usort($casos, fn($a, $b) => (int)$a['id'] <=> (int)$b['id']);
if (!$casos) respond(['resultados' => [], 'respuesta' => '']);

$extra = busqueda_contexto_extra($pdo, array_map(fn($c) => (int)$c['id'], $casos), terminos_por_desahogar($pdo, $user));
foreach ($casos as &$c) {
    $c['resumen'] = (string)($c['resumen'] ?? '');
    if (!empty($extra[(int)$c['id']])) $c['resumen'] .= ' | ' . $extra[(int)$c['id']];
}
unset($c);

$r = ia_buscar_expedientes($pregunta, $casos);
if ($r === null) fail('No se pudo completar la búsqueda. Revisa ia_debug.log.', 502);

respond(['resultados' => $r['resultados'], 'respuesta' => $r['respuesta']]);
