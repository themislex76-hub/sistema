<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/google_calendar_helpers.php';

// Sincronización con la cuenta de Google COMPARTIDA hecha desde el SERVIDOR
// (13-dic-2026, pedido del Lic.: "que no tengan acceso a la llave de Google
// compartida"). Antes, google_access_token_compartido.php le daba la llave
// al navegador de cualquier socio, y esa llave abre TODOS los calendarios de
// la cuenta. Ahora la llave nunca sale del servidor:
//   GET                      -> {compartido:true} si hay cuenta compartida conectada.
//   POST accion=subir        -> recibe hasta 25 eventos (y citas) del usuario;
//                               revisa que cada expediente sea suyo, elige el
//                               calendario según el abogado asignado (nunca el
//                               que diga el navegador) y los manda a Google.
//   POST accion=finalizar    -> borra de Google SOLO los eventos que este mismo
//                               usuario había sincronizado antes y ya no
//                               aplican, y guarda el estado nuevo.
// El id de cada evento lo calcula el servidor y ya NO lleva el usuario: si el
// Lic. y un socio sincronizan el mismo asunto, actualizan el mismo evento (antes
// quedaban repetidos en el calendario compartido).

const GSYNC_MAX_EVENTOS = 25;
const GSYNC_TIPOS = ['audiencia','pago','prescripcion','amparo','pendiente','atraso','vencida'];
const GSYNC_NOTA = "\n\nGenerado automáticamente por el sistema de Expertos Laborales — no lo edites aquí, los cambios no se reflejan de vuelta al sistema.";

$user = require_login();
$pdo = db();

function gsync_token(PDO $pdo): string
{
    $lectorId = $pdo->query('SELECT usuario_lector_id FROM google_calendarios_vigilados WHERE activo = 1 LIMIT 1')->fetchColumn();
    if (!$lectorId) fail('Todavía no hay ningún calendario de Google compartido configurado.', 409);
    $tok = google_obtener_access_token($pdo, (int)$lectorId);
    if ($tok === null) fail('La cuenta de Google compartida ya no está conectada.', 409);
    return $tok;
}

function gsync_mapa(PDO $pdo): array
{
    $mapa = [];
    foreach ($pdo->query('SELECT abogado_id, calendar_id FROM google_calendarios_vigilados WHERE activo = 1')->fetchAll() as $r) {
        $mapa[(int)$r['abogado_id']] = (string)$r['calendar_id'];
    }
    return $mapa;
}

function gsync_url(string $calendarId): string
{
    return 'https://www.googleapis.com/calendar/v3/calendars/' . rawurlencode($calendarId) . '/events';
}

function gsync_http(string $metodo, string $url, string $token, ?array $body = null): int
{
    $ch = curl_init($url);
    $opts = [
        CURLOPT_CUSTOMREQUEST => $metodo,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
    ];
    if ($body !== null) $opts[CURLOPT_POSTFIELDS] = json_encode($body, JSON_UNESCAPED_UNICODE);
    curl_setopt_array($ch, $opts);
    curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return $status;
}

// Crea el evento con id fijo; si ya existe (409) lo actualiza.
function gsync_push(string $calendarId, string $token, string $id, array $body): bool
{
    $st = gsync_http('POST', gsync_url($calendarId), $token, ['id' => $id] + $body);
    if ($st === 409) $st = gsync_http('PATCH', gsync_url($calendarId) . '/' . $id, $token, $body);
    return $st >= 200 && $st < 300;
}

function gsync_texto($v, int $max): string
{
    $t = is_string($v) ? trim($v) : '';
    return mb_substr($t, 0, $max);
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    gsync_token($pdo);
    respond(['compartido' => true]);
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido.', 405);
require_csrf();

$in = json_input();
$accion = (string)($in['accion'] ?? '');

if ($accion === 'subir') {
    if (!empty($in['inicio'])) $_SESSION['gsync_ids'] = [];
    if (!isset($_SESSION['gsync_ids']) || !is_array($_SESSION['gsync_ids'])) $_SESSION['gsync_ids'] = [];

    $eventos = is_array($in['eventos'] ?? null) ? $in['eventos'] : [];
    $citasIds = is_array($in['citas'] ?? null) ? $in['citas'] : [];
    if (count($eventos) + count($citasIds) > GSYNC_MAX_EVENTOS) fail('Demasiados eventos en un solo envío.', 400);

    $token = gsync_token($pdo);
    $mapa = gsync_mapa($pdo);
    $esAdmin = $user['rol'] === 'administrador';
    $hechos = 0; $fallos = 0;

    // Expedientes del envío, de una sola consulta.
    $expIds = [];
    foreach ($eventos as $e) { if (is_array($e)) $expIds[(int)($e['expediente_id'] ?? 0)] = true; }
    unset($expIds[0]);
    $exps = [];
    if ($expIds) {
        $ph = implode(',', array_fill(0, count($expIds), '?'));
        $st = $pdo->prepare("SELECT id, abogado_id, abogado_id_2 FROM expedientes WHERE id IN ($ph)");
        $st->execute(array_keys($expIds));
        foreach ($st->fetchAll() as $r) $exps[(int)$r['id']] = $r;
    }

    foreach ($eventos as $e) {
        if (!is_array($e)) { $fallos++; continue; }
        $expId = (int)($e['expediente_id'] ?? 0);
        $tipo = (string)($e['tipo'] ?? '');
        $idx = (int)($e['idx'] ?? 0);
        $fecha = (string)($e['fecha'] ?? '');
        $hora = (string)($e['hora'] ?? '');
        $exp = $exps[$expId] ?? null;
        $suyo = $exp && ($esAdmin || (int)$exp['abogado_id'] === $user['id'] || (int)($exp['abogado_id_2'] ?? 0) === $user['id']);
        if (!$suyo || !in_array($tipo, GSYNC_TIPOS, true) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) { $fallos++; continue; }
        if ($hora !== '' && !preg_match('/^\d{2}:\d{2}$/', $hora)) $hora = '';

        $calendarId = $mapa[(int)$exp['abogado_id']] ?? ($mapa[(int)($exp['abogado_id_2'] ?? 0)] ?? 'primary');
        $id = 'ela' . substr(hash('sha256', 'compartido|' . $tipo . '|' . $expId . '|' . $idx), 0, 40);
        $cuando = $hora !== ''
            ? ['dateTime' => $fecha . 'T' . $hora . ':00', 'timeZone' => 'America/Mexico_City']
            : ['date' => $fecha];
        $body = [
            'summary' => gsync_texto($e['summary'] ?? '', 250),
            'description' => gsync_texto($e['description'] ?? '', 2000) . GSYNC_NOTA,
            'start' => $cuando,
            'end' => $cuando,
            'extendedProperties' => ['private' => ['generado_por_sistema' => '1']],
        ];
        $_SESSION['gsync_ids'][$id] = true;
        if (gsync_push($calendarId, $token, $id, $body)) $hechos++; else $fallos++;
    }

    // Citas de asesoría pagadas: el servidor arma el evento con los datos de
    // la base; solo las del propio usuario (el Administrador, todas).
    foreach ($citasIds as $cid) {
        $st = $pdo->prepare("SELECT * FROM citas_asesoria WHERE id = :id AND estado = 'confirmada'");
        $st->execute([':id' => (int)$cid]);
        $c = $st->fetch();
        if (!$c || (!$esAdmin && (int)$c['usuario_id'] !== $user['id'])) { $fallos++; continue; }
        $id = google_cita_event_id((int)$c['usuario_id'], (int)$c['id']);
        $body = [
            'summary' => '[Asesoría] ' . ($c['nombre_cliente'] ?: $c['telefono']),
            'description' => 'Llamada telefónica de la asesoría pagada ($' . number_format((float)$c['monto'], 0) . ' MXN). Teléfono: ' . $c['telefono'] . '.' . GSYNC_NOTA,
            'start' => ['dateTime' => $c['fecha'] . 'T' . substr((string)$c['hora_inicio'], 0, 5) . ':00', 'timeZone' => 'America/Mexico_City'],
            'end' => ['dateTime' => $c['fecha'] . 'T' . substr((string)$c['hora_fin'], 0, 5) . ':00', 'timeZone' => 'America/Mexico_City'],
            'extendedProperties' => ['private' => ['generado_por_sistema' => '1']],
        ];
        $_SESSION['gsync_ids'][$id] = true;
        if (gsync_push('primary', $token, $id, $body)) $hechos++; else $fallos++;
    }

    respond(['hechos' => $hechos, 'fallos' => $fallos]);
}

if ($accion === 'finalizar') {
    // Solo cuenta lo que el servidor mismo sincronizó en esta corrida.
    $actuales = array_keys(is_array($_SESSION['gsync_ids'] ?? null) ? $_SESSION['gsync_ids'] : []);
    unset($_SESSION['gsync_ids']);

    $st = $pdo->prepare('SELECT evento_id FROM google_calendar_sync WHERE usuario_id = :id');
    $st->execute([':id' => $user['id']]);
    $previos = $st->fetchAll(PDO::FETCH_COLUMN);
    $obsoletos = array_values(array_filter(
        array_diff($previos, $actuales),
        fn($id) => (bool)preg_match('/^ela[0-9a-f]{40}$/', (string)$id)
    ));

    $borrados = 0;
    if ($obsoletos) {
        $token = gsync_token($pdo);
        $calendarios = array_unique(array_merge(['primary'], array_values(gsync_mapa($pdo))));
        foreach ($obsoletos as $id) {
            foreach ($calendarios as $cal) {
                $s = gsync_http('DELETE', gsync_url($cal) . '/' . $id, $token);
                if ($s >= 200 && $s < 300) { $borrados++; break; }
            }
        }
    }

    $pdo->beginTransaction();
    $pdo->prepare('DELETE FROM google_calendar_sync WHERE usuario_id = :id')->execute([':id' => $user['id']]);
    $ins = $pdo->prepare('INSERT INTO google_calendar_sync (usuario_id, evento_id) VALUES (:uid, :eid)');
    foreach ($actuales as $id) $ins->execute([':uid' => $user['id'], ':eid' => $id]);
    $pdo->commit();

    respond(['borrados' => $borrados]);
}

fail('Acción no válida.', 400);
