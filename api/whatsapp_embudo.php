<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

// Embudo de WhatsApp por fecha, con rango elegible (mismos chips que "Ingresos por periodo"). Solo Administrador.
if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
require_admin();

// (19-dic-2026, pedido del Lic.) Columnas: WhatsApps atendidos, mensajes enviados y ventas (asesorías, cursos,
// documentos $49 y pesos; mismo conteo que ventas_por_dia.php). Se quitaron Propuestas/Contactados/Convertidos.
// ?live=1: solo desde las 8 pm del live (si aún no son las 8 pm, el live de anoche) hasta ahora.
$pdo = db();

$hoy = date('Y-m-d');

// Cuenta entre $ini (incluido) y $fin (excluido): atendidos, mensajes enviados y ventas.
function embudo_contar(PDO $pdo, string $ini, string $fin, bool $porDia): array
{
    $agr = $porDia ? 'DATE(%s)' : "'total'";
    $res = [];
    $poner = function (string $k, string $campo, $v) use (&$res) {
        if (!isset($res[$k])) {
            $res[$k] = ['numeros' => 0, 'enviados' => 0, 'asesorias' => 0, 'cursos' => 0, 'documentos' => 0, 'vendido' => 0.0];
        }
        $res[$k][$campo] = $v;
    };
    $p = [':d' => $ini, ':h' => $fin];

    $st = $pdo->prepare('SELECT ' . sprintf($agr, 'creado_en') . " AS k, COUNT(DISTINCT telefono) AS n
        FROM whatsapp_conversaciones WHERE direccion = 'entrante' AND creado_en >= :d AND creado_en < :h GROUP BY k");
    $st->execute($p);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $poner((string)$r['k'], 'numeros', (int)$r['n']);

    $st = $pdo->prepare('SELECT ' . sprintf($agr, 'creado_en') . " AS k, COUNT(*) AS n
        FROM whatsapp_conversaciones WHERE direccion = 'saliente' AND creado_en >= :d AND creado_en < :h GROUP BY k");
    $st->execute($p);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $poner((string)$r['k'], 'enviados', (int)$r['n']);

    $vendido = [];
    foreach (['asesorias' => 'citas_asesoria', 'cursos' => 'compras_curso', 'documentos' => 'compras_documento_calculo'] as $campo => $tabla) {
        try {
            $st = $pdo->prepare('SELECT ' . sprintf($agr, 'pagado_en') . " AS k, COUNT(*) AS n, COALESCE(SUM(monto),0) AS t
                FROM $tabla WHERE estado = 'confirmada' AND pagado_en >= :d AND pagado_en < :h GROUP BY k");
            $st->execute($p);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
                $poner((string)$r['k'], $campo, (int)$r['n']);
                $vendido[(string)$r['k']] = ($vendido[(string)$r['k']] ?? 0) + (float)$r['t'];
            }
        } catch (Throwable $e) {
            error_log('[whatsapp_embudo] ' . $tabla . ': ' . $e->getMessage());
        }
    }
    foreach ($vendido as $k => $t) $poner((string)$k, 'vendido', round($t, 2));
    return $res;
}

if (!empty($_GET['live'])) {
    $ahora = time();
    $inicio = date('Y-m-d 20:00:00', (int)date('G', $ahora) >= 20 ? $ahora : strtotime('-1 day', $ahora));
    $fin = date('Y-m-d H:i:s', $ahora + 60);
    $t = embudo_contar($pdo, $inicio, $fin, false)['total'] ?? null;
    respond([
        'live' => true,
        'desde' => $inicio,
        'hasta' => date('Y-m-d H:i:s', $ahora),
        'totales' => $t ?? ['numeros' => 0, 'enviados' => 0, 'asesorias' => 0, 'cursos' => 0, 'documentos' => 0, 'vendido' => 0.0],
    ]);
}

$desde = (string)($_GET['desde'] ?? '');
$hasta = (string)($_GET['hasta'] ?? '');
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $desde)) $desde = date('Y-m-d', strtotime('-29 days'));
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $hasta)) $hasta = $hoy;
if ($hasta > $hoy) $hasta = $hoy;
if ($desde < '2020-01-01') $desde = '2020-01-01';
if ($hasta < $desde) $hasta = $desde;

$hastaExclusiva = date('Y-m-d', strtotime($hasta . ' +1 day'));
$conteo = embudo_contar($pdo, $desde, $hastaExclusiva, true);

$porDia = [];
$cursor = new DateTimeImmutable($desde);
$fin = new DateTimeImmutable($hasta);
while ($cursor <= $fin) {
    $dia = $cursor->format('Y-m-d');
    $c = $conteo[$dia] ?? [];
    $porDia[] = [
        'dia' => $dia,
        'numeros' => (int)($c['numeros'] ?? 0),
        'enviados' => (int)($c['enviados'] ?? 0),
        'asesorias' => (int)($c['asesorias'] ?? 0),
        'cursos' => (int)($c['cursos'] ?? 0),
        'documentos' => (int)($c['documentos'] ?? 0),
        'vendido' => (float)($c['vendido'] ?? 0),
    ];
    $cursor = $cursor->modify('+1 day');
}

respond([
    'desde' => $desde,
    'hasta' => $hasta,
    'por_dia' => $porDia,
]);
