<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/liquidacion_calculadora.php';
require_once __DIR__ . '/whatsapp_helpers.php';

// Herramienta temporal: recalcula un cálculo de liquidación con la
// herramienta REAL del sistema (no a mano) y manda el PDF corregido por
// WhatsApp -- para cuando el bot ya mandó un PDF con cifras equivocadas y
// hay que reemplazarlo. Manda un PDF por cada llamada (un modo a la vez):
// si el cliente pidió despido y rescisión, llama esto dos veces. Solo
// Administrador. Se puede borrar cuando ya no haga falta.
//
// Uso: debug_enviar_pdf_calculo.php?telefono=52XXXXXXXXXX
//        &fecha_ingreso=2025-08-25&fecha_baja=2026-10-01
//        &salario_diario=682.11&tipo=injustificado
//        &dias_vacaciones_anteriores=6&dias_salarios_devengados=0
//        &modo=despido&nombre=Fulano&sdi=456.17&aguinaldo_dias=30
// Primero muestra solo la vista previa; para mandarlo de verdad agrega &enviar=1.
// O, para mandar tal cual un cálculo que ya dio el bot: ?calculo_id=N[&nombre=Fulano][&enviar=1]
require_admin();
header('Content-Type: text/plain; charset=utf-8');

$telefono = trim((string)($_GET['telefono'] ?? ''));
$fechaIngreso = trim((string)($_GET['fecha_ingreso'] ?? ''));
$fechaBaja = trim((string)($_GET['fecha_baja'] ?? ''));
$salarioDiario = (float)($_GET['salario_diario'] ?? 0);
$tipo = trim((string)($_GET['tipo'] ?? 'injustificado'));
$diasVacAnt = (float)($_GET['dias_vacaciones_anteriores'] ?? 0);
$diasSalDev = (float)($_GET['dias_salarios_devengados'] ?? 0);
$modo = trim((string)($_GET['modo'] ?? 'despido'));
$nombre = trim((string)($_GET['nombre'] ?? ''));
// SDI real del recibo de nómina, si lo hay -- ver REGLA DURA
// correspondiente en ia_helpers.php. Solo se usa si es mayor al mínimo
// que calcularía la herramienta sola.
// Aguinaldo pactado (días al año, ej. 30 = un mes). Sin esto, 15 (mínimo de ley).
$aguinaldoDiasAnuales = isset($_GET['aguinaldo_dias']) && (float)$_GET['aguinaldo_dias'] > 0 ? (float)$_GET['aguinaldo_dias'] : 15;
$sdiReportado = isset($_GET['sdi']) && (float)$_GET['sdi'] > 0 ? (float)$_GET['sdi'] : null;

// (14-dic-2026) Con &calculo_id=N se manda EXACTO el cálculo que ya le dio el bot (el que se guardó en
// calculos_liquidacion), sin volver a capturar fechas ni salario -- igual que cuando alguien compra el
// documento de $49. El teléfono se toma del cálculo si no viene en la liga.
$calculoId = (int)($_GET['calculo_id'] ?? 0);
if ($calculoId > 0) {
    $st = db()->prepare('SELECT telefono, calculo_json, salario_diario, creado_en FROM calculos_liquidacion WHERE id = :id');
    $st->execute([':id' => $calculoId]);
    $fila = $st->fetch();
    $calcGuardado = $fila ? json_decode((string)$fila['calculo_json'], true) : null;
    if (!is_array($calcGuardado)) {
        echo "No encontré el cálculo $calculoId.\n";
        exit;
    }
    if ($telefono === '') $telefono = (string)$fila['telefono'];
    echo "=== Cálculo guardado #{$calculoId} del {$fila['creado_en']} (tel {$telefono}) ===\n";
    foreach ($calcGuardado as $clave => $valor) {
        if (is_bool($valor)) $valor = $valor ? 'true' : 'false';
        if (is_scalar($valor)) echo "{$clave}: {$valor}\n";
    }
    echo "\n";
    if (($_GET['enviar'] ?? '') !== '1') {
        echo "VISTA PREVIA -- todavía NO se mandó nada al cliente.\n"
            . "Si las cifras están bien, abre la misma liga agregando al final: &enviar=1\n";
        exit;
    }
    $enviado = whatsapp_enviar_pdf_calculo($telefono, $calcGuardado, (float)$fila['salario_diario'], $nombre);
    echo $enviado
        ? "PDF enviado correctamente a {$telefono}.\n"
        : "NO se pudo enviar el PDF -- revisa whatsapp_send_debug.log en el servidor (fuera de 24 h WhatsApp no deja mandarlo).\n";
    exit;
}

if ($telefono === '' || $fechaIngreso === '' || $fechaBaja === '' || $salarioDiario <= 0) {
    echo "Faltan datos. Uso: debug_enviar_pdf_calculo.php?telefono=52XXXXXXXXXX"
        . "&fecha_ingreso=AAAA-MM-DD&fecha_baja=AAAA-MM-DD&salario_diario=000.00"
        . "&tipo=injustificado&dias_vacaciones_anteriores=0&dias_salarios_devengados=0"
        . "&modo=despido&nombre=Fulano\n";
    exit;
}

$pdo = db();
$calc = calcular_estimado_liquidacion(
    $pdo,
    $fechaIngreso,
    $fechaBaja,
    $salarioDiario,
    $tipo,
    $diasVacAnt,
    $diasSalDev,
    $modo,
    false,
    $sdiReportado,
    false,
    $aguinaldoDiasAnuales
);

if ($calc === null) {
    echo "Datos inválidos (revisa fechas y salario) -- no se calculó nada, no se mandó ningún PDF.\n";
    exit;
}

echo "=== Cálculo recalculado con la herramienta real (modo={$modo}) ===\n";
foreach ($calc as $clave => $valor) {
    if (is_bool($valor)) $valor = $valor ? 'true' : 'false';
    echo "{$clave}: {$valor}\n";
}
echo "\n";

// Vista previa primero (15-nov-2026): antes el PDF salía en cuanto se
// abría la liga -- así llegó al cliente un PDF con una cifra equivocada
// sin que nadie pudiera revisarla antes. Ahora solo se manda si la liga
// trae &enviar=1; sin eso, solo muestra el cálculo.
if (($_GET['enviar'] ?? '') !== '1') {
    echo "VISTA PREVIA -- todavía NO se mandó nada al cliente.\n"
        . "Si las cifras están bien, abre la misma liga agregando al final: &enviar=1\n";
    exit;
}

$enviado = whatsapp_enviar_pdf_calculo($telefono, $calc, $salarioDiario, $nombre);

echo $enviado
    ? "PDF enviado correctamente a {$telefono}.\n"
    : "NO se pudo enviar el PDF -- revisa whatsapp_send_debug.log en el servidor.\n";
