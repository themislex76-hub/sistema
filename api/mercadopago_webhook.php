<?php
declare(strict_types=1);

// Endpoint público (sin sesión) que Mercado Pago llama para avisar que un
// pago cambió de estado. Nunca hay que confiar en el contenido del aviso
// por sí solo — aquí solo se usa para saber QUÉ pago revisar; el estado
// real siempre se vuelve a preguntar directo a la API de Mercado Pago con
// nuestro propio Access Token (ver mercadopago_obtener_pago).

error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('log_errors', '1');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/mercadopago_helpers.php';
require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/citas_helpers.php';
require_once __DIR__ . '/prospectos_helpers.php';
require_once __DIR__ . '/push_helpers.php';
require_once __DIR__ . '/google_calendar_helpers.php';

// Mercado Pago acepta que el endpoint conteste rápido y sin cuerpo — si
// tarda o falla, reintenta la notificación más tarde.
function mp_webhook_responder(int $status = 200): void
{
    http_response_code($status);
    exit;
}

/**
 * Procesa el webhook de un pago de curso (external_reference con prefijo
 * "curso_compra_", ver mercadopago_crear_preferencia_curso). A diferencia
 * de una asesoría, comprar un curso no necesita que un humano haga nada
 * (no hay llamada que agendar) — el acceso se manda solo, por WhatsApp,
 * en cuanto se confirma el pago. Solo se avisa al abogado como aviso de
 * venta, sin pausar el bot ni requerir seguimiento manual.
 */
function mp_webhook_procesar_curso(PDO $pdo, array $pago, string $paymentId, string $externalReference): void
{
    $compraId = (int)substr($externalReference, strlen('curso_compra_'));
    if ($compraId <= 0) return;

    $stmt = $pdo->prepare('SELECT * FROM compras_curso WHERE id = :id LIMIT 1');
    $stmt->execute([':id' => $compraId]);
    $compra = $stmt->fetch();
    if (!$compra) return;

    $estadoPago = $pago['status'] ?? '';

    // Mismo criterio que con las asesorías: si se reembolsa después, se
    // refleja aquí para no dejar la compra marcada como "confirmada" para
    // siempre sin que haya un cobro real detrás.
    if (in_array($estadoPago, ['refunded', 'charged_back', 'cancelled'], true)) {
        $pdo->prepare("UPDATE compras_curso SET estado = 'cancelada' WHERE id = :id AND estado = 'confirmada'")
            ->execute([':id' => $compraId]);
        return;
    }

    if ($estadoPago !== 'approved') return;

    $info = CURSOS_CATALOGO[$compra['curso_slug']] ?? null;
    if ($info === null) return;

    // UPDATE atómico igual que en las citas: si Mercado Pago manda el
    // mismo aviso dos veces, solo el primero "gana" y manda el WhatsApp.
    $upd = $pdo->prepare(
        "UPDATE compras_curso SET estado = 'confirmada', mp_payment_id = :pago_id, pagado_en = NOW()
         WHERE id = :id AND estado != 'confirmada'"
    );
    $upd->execute([':pago_id' => $paymentId, ':id' => $compraId]);
    if ($upd->rowCount() === 0) return;

    // Algunos sitios de curso (ver 'producto_externo' en CURSOS_CATALOGO)
    // verifican el pago contra un identificador de producto fijo propio --
    // unos lo leen de metadata.producto (ya se manda al crear la
    // preferencia, ver mercadopago_crear_preferencia_curso), otros lo
    // leen directo de este mismo link como parámetro ?producto=. Se manda
    // en ambas formas cuando el valor está confirmado, para cubrir los
    // dos patrones sin tener que saber cuál usa cada sitio.
    $accesoLink = $info['sitio'] . '?' . $info['acceso_param'] . '=' . urlencode($paymentId) . '&pago=ok';
    if ($info['producto_externo'] !== null) {
        $accesoLink .= '&producto=' . urlencode($info['producto_externo']);
    }
    $saludo = $compra['nombre_cliente'] ? "¡Hola {$compra['nombre_cliente']}!" : '¡Hola!';
    $mensaje = "{$saludo} Tu pago del curso *{$info['titulo']}* quedó confirmado. 🎉\n\nAquí está tu acceso (de por vida, entra las veces que quieras):\n{$accesoLink}";

    // Promoción 28-nov-2026: compra 1 y se le regalan los otros 2. Si
    // faltan los accesos en el servidor, el cliente recibe su curso y se
    // avisa al abogado para que le mande los 2 de regalo a mano.
    $faltanRegalos = false;
    if (CURSOS_PROMO_REGALO_ACTIVA) {
        $regalo = cursos_regalo_texto((string)$compra['curso_slug']);
        if ($regalo !== null) {
            $mensaje .= "\n\n" . $regalo . "\n\nGuarda este mensaje.";
        } else {
            $faltanRegalos = true;
            $mensaje .= "\n\n🎁 Y de regalo te llevas los otros 2 cursos: en unos minutos te mando sus accesos por aquí.";
        }
    }
    $mensaje .= "\n\nCualquier duda sobre el contenido, aquí mismo nos puedes escribir.";

    whatsapp_enviar($compra['telefono'], $mensaje);
    $ins = $pdo->prepare(
        "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
    );
    $ins->execute([':t' => $compra['telefono'], ':texto' => $mensaje]);

    push_notificar_prospecto(
        $pdo, null,
        '¡Venta de curso confirmada!',
        ($compra['nombre_cliente'] ?: $compra['telefono']) . " compró \"{$info['titulo']}\" (\${$compra['monto']} MXN) — ya se le mandó el acceso por WhatsApp.",
        '/sistema/?abrir=' . urlencode($compra['telefono'])
    );
    if ($faltanRegalos) {
        push_notificar_prospecto(
            $pdo, null,
            'URGENTE: mandar a mano los 2 cursos de regalo',
            ($compra['nombre_cliente'] ?: $compra['telefono']) . ' pagó un curso, pero falta api/cursos_regalo_accesos.php en el servidor. Mándale tú los accesos de los otros 2 cursos.',
            '/sistema/?abrir=' . urlencode($compra['telefono'])
        );
    }
}

/**
 * Procesa el webhook del documento membretado con el cálculo de
 * liquidación (external_reference con prefijo "doc_calculo_", ver
 * mercadopago_crear_preferencia_documento_calculo). El cálculo completo
 * ya se guardó en calculo_json al generar el link de pago -- así no
 * depende de que la conversación siga activa ni de volver a calcular
 * nada, el PDF se regenera con los mismos datos exactos que se le
 * mostraron a la persona cuando aceptó comprarlo.
 */
function mp_webhook_procesar_documento_calculo(PDO $pdo, array $pago, string $paymentId, string $externalReference): void
{
    $compraId = (int)substr($externalReference, strlen('doc_calculo_'));
    if ($compraId <= 0) return;

    $stmt = $pdo->prepare('SELECT * FROM compras_documento_calculo WHERE id = :id LIMIT 1');
    $stmt->execute([':id' => $compraId]);
    $compra = $stmt->fetch();
    if (!$compra) return;

    $estadoPago = $pago['status'] ?? '';

    if (in_array($estadoPago, ['refunded', 'charged_back', 'cancelled'], true)) {
        $pdo->prepare("UPDATE compras_documento_calculo SET estado = 'cancelada' WHERE id = :id AND estado = 'confirmada'")
            ->execute([':id' => $compraId]);
        return;
    }

    if ($estadoPago !== 'approved') return;

    $upd = $pdo->prepare(
        "UPDATE compras_documento_calculo SET estado = 'confirmada', mp_payment_id = :pago_id, pagado_en = NOW()
         WHERE id = :id AND estado != 'confirmada'"
    );
    $upd->execute([':pago_id' => $paymentId, ':id' => $compraId]);
    if ($upd->rowCount() === 0) return;

    // El texto de confirmación va como caption del PDF (un solo mensaje de
    // WhatsApp, un solo mensaje cobrable) en vez de mandarse aparte --
    // antes eran 2 mensajes separados para el mismo evento sin necesidad.
    //
    // Bug real detectado en producción: este bloque mandaba el mensaje de
    // "¡Tu pago quedó confirmado! Aquí tienes tu documento." a
    // whatsapp_conversaciones SIN importar si whatsapp_enviar_pdf_calculo()
    // de verdad logró mandar el PDF -- un cliente que pagó nunca recibió
    // el documento, pero en la pantalla de Conversaciones se veía como si
    // sí se le hubiera mandado ("aquí tienes tu documento"), porque ese
    // texto se guardaba igual aunque el envío real hubiera fallado. Ahora
    // se revisa el resultado real del envío antes de decidir qué mensaje
    // queda registrado, y si falló, se manda un mensaje de texto honesto
    // (el pago sí se confirmó, pero el documento no) y se avisa al
    // despacho para que lo mande a mano.
    $mensaje = '¡Tu pago quedó confirmado! Aquí tienes tu documento.';
    $calc = json_decode((string)$compra['calculo_json'], true);
    $pdfEnviado = false;
    if (is_array($calc)) {
        $pdfEnviado = whatsapp_enviar_pdf_calculo($compra['telefono'], $calc, (float)$compra['salario_diario'], (string)($compra['nombre_cliente'] ?? ''), $mensaje);
    }
    if (!$pdfEnviado) {
        // whatsapp_enviar_pdf_calculo() ya deja su propio registro de
        // éxito/fracaso en whatsapp_conversaciones (no duplicar aquí) --
        // solo falta avisarle al cliente que su pago sí se confirmó
        // aunque el documento no haya salido, y avisarle al despacho.
        whatsapp_enviar($compra['telefono'], 'Tu pago de $' . $compra['monto'] . ' MXN quedó confirmado. Tuvimos un problema técnico al mandarte el documento -- en breve te lo reenviamos por aquí mismo.');
        push_notificar_prospecto(
            $pdo, null,
            '⚠️ Documento de cálculo pagado pero NO se pudo mandar',
            ($compra['nombre_cliente'] ?: $compra['telefono']) . " pagó el documento (\${$compra['monto']} MXN) pero el envío del PDF falló -- mándaselo a mano.",
            '/sistema/?abrir=' . urlencode($compra['telefono'])
        );
        return;
    }

    push_notificar_prospecto(
        $pdo, null,
        '¡Venta de documento de cálculo confirmada!',
        ($compra['nombre_cliente'] ?: $compra['telefono']) . " compró el documento de cálculo (\${$compra['monto']} MXN).",
        '/sistema/?abrir=' . urlencode($compra['telefono'])
    );
}

// (3-dic-2026, decisión del Lic.: hubo 2 pagos de asesoría rechazados la 1a noche con el bot contestando
// durante el live) Si Mercado Pago RECHAZA el pago de una asesoría apartada, se le avisa a la persona en ese
// momento con el motivo en palabras sencillas, se le dan otros CITAS_HOLD_MINUTOS para el MISMO horario (se
// reinicia creado_en) y se le reenvía el link (el mismo sirve: la preferencia de MP no se invalida por un
// rechazo). Una sola vez cada 10 minutos por teléfono (MP manda varios avisos por el mismo pago) y máximo 3.
const MP_PREFIJO_AVISO_RECHAZO = 'Tu banco no aceptó el pago de tu asesoría';
function mp_webhook_avisar_rechazo(PDO $pdo, int $citaId, string $detalle): void
{
    $stmt = $pdo->prepare("SELECT * FROM citas_asesoria WHERE id = :id AND estado = 'pendiente_pago' LIMIT 1");
    $stmt->execute([':id' => $citaId]);
    $cita = $stmt->fetch();
    if (!$cita || empty($cita['link_pago']) || (int)$cita['intentos_fallidos'] > 3) return;
    $ya = $pdo->prepare(
        "SELECT COUNT(*) FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente'
           AND texto LIKE :p AND creado_en >= NOW() - INTERVAL 10 MINUTE"
    );
    $ya->execute([':t' => $cita['telefono'], ':p' => MP_PREFIJO_AVISO_RECHAZO . '%']);
    if ((int)$ya->fetchColumn() > 0) return;

    $pdo->prepare("UPDATE citas_asesoria SET creado_en = NOW(), recordatorio_pago_enviado = 0 WHERE id = :id")
        ->execute([':id' => $citaId]);
    $monto = (float)($cita['monto'] ?? 0) > 0 ? number_format((float)$cita['monto'], 0) : '499';
    $horario = citas_formatear_fecha_hora((string)$cita['fecha'], substr((string)$cita['hora_inicio'], 0, 5));
    $mensaje = MP_PREFIJO_AVISO_RECHAZO . " (\$$monto): " . mp_motivo_rechazo_texto($detalle) . ".\n\n"
        . "No te preocupes, tu horario del $horario sigue apartado " . CITAS_HOLD_MINUTOS . " minutos más. "
        . "Puedes intentarlo de nuevo con otra tarjeta de débito o crédito, o con saldo de Mercado Pago, en este mismo link:\n"
        . $cita['link_pago'];
    whatsapp_enviar((string)$cita['telefono'], $mensaje);
    $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')")
        ->execute([':t' => $cita['telefono'], ':texto' => $mensaje]);
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [pago_rechazado_aviso] tel={$cita['telefono']} cita=$citaId motivo=$detalle\n", FILE_APPEND);
}

$body = json_decode(file_get_contents('php://input') ?: '', true) ?: [];

// El aviso trae el id del pago ya sea en el cuerpo JSON (webhooks v2) o en
// la query string (formato IPN clásico) — se revisan ambos.
$tipo = $body['type'] ?? $body['topic'] ?? ($_GET['type'] ?? $_GET['topic'] ?? '');
$paymentId = (string)($body['data']['id'] ?? $_GET['data.id'] ?? $_GET['id'] ?? '');

if ($tipo !== 'payment' || $paymentId === '') {
    // Otros tipos de notificación (merchant_order, etc.) no aplican aquí.
    mp_webhook_responder(200);
}

$pago = mercadopago_obtener_pago($paymentId);
if ($pago === null) {
    // No se pudo confirmar con la API — respondemos error para que
    // Mercado Pago reintente el aviso más tarde.
    mp_webhook_responder(500);
}

$estadoPago = $pago['status'] ?? '';
$externalReference = (string)($pago['external_reference'] ?? '');
$pdo = db();

// Un pago de curso trae el prefijo "curso_compra_" en external_reference
// (ver mercadopago_crear_preferencia_curso) -- se procesa aparte, nunca se
// mezcla con la lógica de citas de abajo (que espera un id numérico puro).
if (str_starts_with($externalReference, 'curso_compra_')) {
    mp_webhook_procesar_curso($pdo, $pago, $paymentId, $externalReference);
    mp_webhook_responder(200);
}

// Documento membretado del cálculo ($49) -- mismo criterio que
// un curso: no hay llamada que agendar, el documento se manda solo por
// WhatsApp en cuanto se confirma el pago.
if (str_starts_with($externalReference, 'doc_calculo_')) {
    mp_webhook_procesar_documento_calculo($pdo, $pago, $paymentId, $externalReference);
    mp_webhook_responder(200);
}

$citaId = (int)$externalReference;

// Si el abogado hace una devolución directo en el panel de Mercado Pago
// (fuera de este sistema, como pasa hoy), MP manda este mismo webhook de
// nuevo con el mismo pago pero status='refunded' -- antes esto se
// ignoraba en silencio, así que la cita se quedaba "confirmada" para
// siempre en nuestro sistema aunque ya no hubiera cobro real detrás. Eso
// causó un caso real: un cliente reembolsado escribió después y el bot,
// al ver la cita todavía "confirmada" en la base de datos, le reafirmó
// una cita que ya no debía existir, chocando con otro horario. Cancelar
// aquí automáticamente evita que eso se repita, sin que nadie tenga que
// acordarse de cancelarla también aquí después de reembolsar en Mercado Pago.
if (in_array($estadoPago, ['refunded', 'charged_back', 'cancelled'], true) && $citaId > 0) {
    $upd = $pdo->prepare("UPDATE citas_asesoria SET estado = 'cancelada' WHERE id = :id AND estado = 'confirmada'");
    $upd->execute([':id' => $citaId]);
    mp_webhook_responder(200);
}

if ($estadoPago !== 'approved') {
    // Pago rechazado, pendiente, etc. — no hay nada que confirmar
    // todavía. Si llega un aviso posterior con "approved" se procesa
    // entonces. Antes de salir, se guarda el motivo real del rechazo
    // (status_detail que manda Mercado Pago -- tarjeta rechazada, fondos
    // insuficientes, código de seguridad, etc.) para poder diagnosticar
    // después por qué alguien no logra pagar, en vez de solo saber que
    // no pagó.
    if ($citaId > 0) {
        $pdo->prepare(
            'UPDATE citas_asesoria SET ultimo_estado_pago = :estado, ultimo_motivo_rechazo = :detalle, intentos_fallidos = intentos_fallidos + 1 WHERE id = :id'
        )->execute([
            ':estado' => $estadoPago,
            ':detalle' => (string)($pago['status_detail'] ?? ''),
            ':id' => $citaId,
        ]);
        if ($estadoPago === 'rejected') {
            mp_webhook_avisar_rechazo($pdo, $citaId, (string)($pago['status_detail'] ?? ''));
        }
    }
    mp_webhook_responder(200);
}

if ($citaId <= 0) {
    mp_webhook_responder(200);
}

$stmt = $pdo->prepare('SELECT * FROM citas_asesoria WHERE id = :id LIMIT 1');
$stmt->execute([':id' => $citaId]);
$cita = $stmt->fetch();

if (!$cita) {
    mp_webhook_responder(200);
}

// Bug real detectado en producción (caso Rosa Isela, sep-2026): el link de
// pago de Mercado Pago no expira solo -- si alguien paga días después de
// que su horario original ya pasó (aquí, tras platicarlo directo con un
// abogado por un problema con el pago), este webhook confirmaba la cita
// IGUAL para la fecha/hora original ya vencida, mandándole al cliente "tu
// asesoría queda agendada para el lunes 7 de septiembre" cuando ya era 12
// de septiembre. Si el horario original ya pasó, NO se le asigna un
// horario nuevo por su cuenta (a propósito -- el sistema no sabe si a esa
// hora le funciona, ver el caso de Rosa Isela pidiendo que no le cambien
// su descanso): se le mandan los horarios reales disponibles para que
// ELLA elija, igual que en el flujo normal de agendar antes de pagar.
$citaYaPaso = strtotime($cita['fecha'] . ' ' . $cita['hora_inicio']) < time();

// Bug real detectado en producción (nov-2026): el link de pago de
// Mercado Pago dura hasta 2 días, pero el apartado del horario solo dura
// CITAS_HOLD_MINUTOS (60 minutos desde el 2-dic-2026) -- si alguien paga tarde, para una
// fecha que TODAVÍA no pasa, el horario que apartó ya pudo habérselo
// quedado otra persona mientras tanto (confirmada o también apartada de
// nuevo). Confirmar esta cita igual habría dejado dos citas distintas
// para el mismo abogado/horario. Se trata exactamente igual que "ya
// pasó": se le pide a la clienta elegir de nuevo, en vez de confirmarle
// un horario que ya no es solo suyo.
$stmtOcupado = $pdo->prepare(
    "SELECT 1 FROM citas_asesoria
     WHERE usuario_id = :uid AND fecha = :fecha AND hora_inicio = :hora
       AND id != :id AND estado IN ('confirmada', 'pendiente_pago')
     LIMIT 1"
);
$stmtOcupado->execute([
    ':uid' => $cita['usuario_id'],
    ':fecha' => $cita['fecha'],
    ':hora' => $cita['hora_inicio'],
    ':id' => $citaId,
]);
$horarioYaOcupadoPorOtra = (bool)$stmtOcupado->fetchColumn();
$citaYaPaso = $citaYaPaso || $horarioYaOcupadoPorOtra;

$horariosParaElegir = $citaYaPaso ? citas_calcular_horarios_disponibles($pdo, 12, 5) : [];

// El UPDATE solo afecta una fila si todavía NO estaba confirmada — esto es
// atómico a nivel de base de datos, así que aunque Mercado Pago mande el
// mismo aviso dos veces casi al mismo tiempo (le pasa seguido), solo uno de
// los dos avisos puede "ganar" la carrera y mandar el WhatsApp de
// confirmación. El otro ve rowCount() = 0 y no hace nada más.
// La fecha/hora NO se toca aquí a propósito cuando ya pasó -- se deja tal
// cual quedó registrada, así "Próximas asesorías agendadas" la sigue
// mostrando marcada como vencida ("¡Ya pasó!") hasta que alguien la
// actualice a mano con la fecha real que elija la clienta.
// monto se guarda aquí con el transaction_amount REAL que confirma
// Mercado Pago, no con el que se calculó al momento de generar el link
// (ver mercadopago_monto_asesoria_a_respetar) -- así el dato queda
// blindado contra cualquier bug futuro en ese cálculo: lo que se guarda
// es lo que Mercado Pago dice que de verdad se cobró. Bug real detectado
// en producción: la columna 'monto' de citas_asesoria nunca se llenaba
// en ningún punto del flujo (ni al crear la cita ni aquí), así que se
// quedaba siempre en su DEFAULT de la tabla (299.00) sin importar el
// precio real cobrado -- el cobro en Mercado Pago sí era correcto, pero
// los reportes del sistema mostraban el precio viejo para todo mundo.
$stmt = $pdo->prepare(
    "UPDATE citas_asesoria SET estado = 'confirmada', mp_payment_id = :pago_id, pagado_en = NOW(), monto = :monto
     WHERE id = :id AND estado != 'confirmada'"
);
$stmt->execute([':pago_id' => $paymentId, ':id' => $citaId, ':monto' => (float)($pago['transaction_amount'] ?? 0)]);

if ($stmt->rowCount() === 0) {
    // Ya estaba confirmada (aviso duplicado) o perdió la carrera contra otro
    // aviso simultáneo — no hay que volver a mandar el WhatsApp.
    mp_webhook_responder(200);
}

// Si el horario original ya pasó, no hay ninguna fecha válida que mostrar
// como "agendada" -- ver los mensajes de abajo, que usan $citaYaPaso en
// vez de $horarioTexto en ese caso.
$horarioTexto = $citaYaPaso
    ? 'pendiente de que la clienta elija nueva fecha'
    : citas_formatear_fecha_hora($cita['fecha'], substr($cita['hora_inicio'], 0, 5));

// Mientras el bot ofrecía horarios y generaba el link de pago solo, esta
// persona nunca se guardó en Prospectos (para no llenarle la lista al
// despacho con interesados que no habían pagado todavía) — ya que sí pagó,
// recién aquí se registra, con los datos reales de la cita, y se pausa el
// bot (a partir de aquí un humano se encarga de preparar y hacer la llamada).
//
// Bug real detectado en producción: como este es el PRIMER guardado del
// prospecto, el "Resumen del caso" se quedaba solo con "Asesoría pagada...
// y agendada para..." — sin ningún dato de qué le pasó a la persona,
// aunque ya lo hubiera contado con detalle en la conversación (el abogado
// llegaba a la llamada sin haber leído nada real del caso). Se rescata el
// primer mensaje real que mandó el cliente (la descripción original de su
// caso) para que el resumen sí diga algo útil.
$stmtPrimerMsg = $pdo->prepare(
    "SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY creado_en ASC LIMIT 1"
);
$stmtPrimerMsg->execute([':t' => $cita['telefono']]);
$primerMensaje = trim((string)($stmtPrimerMsg->fetchColumn() ?: ''));

$resumenPago = $citaYaPaso
    ? "Asesoría pagada (\${$cita['monto']} MXN) -- el pago llegó después de la fecha original ({$cita['fecha']} {$cita['hora_inicio']}), ya vencida. Se le mandaron horarios disponibles para que elija uno nuevo; falta confirmar con ella cuál eligió y actualizar la cita."
    : "Asesoría pagada (\${$cita['monto']} MXN) y agendada para {$horarioTexto}.";
$resumenCompleto = $primerMensaje !== ''
    ? $resumenPago . ' Consulta original del cliente: "' . mb_strimwidth($primerMensaje, 0, 300, '…') . '"'
    : $resumenPago;

guardar_prospecto($pdo, $cita['telefono'], $cita['nombre_cliente'], [
    'tipo' => 'asesoria_paga',
    'estado' => '',
    'nombre' => $cita['nombre_cliente'] ?? '',
    'resumen' => $resumenCompleto,
], true, true);

// Se avisa al Administrador (no al abogado que le tocó la cita -- pedido
// explícito del usuario: él coordina con el abogado directamente).
$notaPush = $citaYaPaso ? ' (pago llegó tarde, la fecha original ya pasó -- se le mandaron horarios para que elija, falta confirmar cuál con ella)' : '';
push_notificar_prospecto(
    $pdo, null,
    '¡Pago confirmado!',
    ($cita['nombre_cliente'] ?: $cita['telefono']) . ' — asesoría agendada para ' . $horarioTexto . $notaPush,
    '/sistema/?abrir=' . urlencode($cita['telefono'])
);

// Se agenda sola en el Google Calendar del abogado que le tocó la cita —
// sin esto, solo se sincronizaba cuando alguien entraba al sistema y le
// daba clic a "Sincronizar ahora". Si no hay una fecha válida todavía
// (la clienta no ha elegido su nuevo horario), no hay nada que
// sincronizar por ahora -- se hace cuando se actualice la cita a mano.
if (!$citaYaPaso) {
    google_sincronizar_cita_pagada($pdo, $cita, $horarioTexto);
}

if ($citaYaPaso) {
    if ($horariosParaElegir) {
        $listaHorarios = '';
        foreach ($horariosParaElegir as $i => $h) {
            $listaHorarios .= ($i + 1) . ". {$h['texto']}\n";
        }
        $mensaje = "¡Tu pago quedó confirmado! Como la fecha que teníamos agendada ya pasó, aquí tienes los horarios disponibles para tu asesoría -- dime cuál te acomoda mejor:\n{$listaHorarios}En cuanto me confirmes cuál prefieres, te la agendamos.";
    } else {
        $mensaje = '¡Tu pago quedó confirmado! Como tu cita original ya había pasado y no encontramos horarios disponibles en este momento, un abogado del despacho te va a contactar directo por este mismo WhatsApp para coordinar un nuevo horario para tu asesoría telefónica de 1 hora.';
    }
} else {
    $mensaje = "¡Tu pago quedó confirmado! Tu asesoría telefónica de 1 hora queda agendada para el {$horarioTexto}. El Lic. Rubén Buerhend te va a llamar a este mismo número a esa hora — por favor ten tu teléfono a la mano.\n\nImportante: este horario ya quedó reservado especialmente para ti, así que no es posible reprogramarlo antes de la cita. Y si no fue posible contactarte en 2 intentos a la hora acordada, tampoco aplica devolución del pago ni reprogramación.\n\nCualquier cosa antes, aquí mismo nos puedes escribir.";
}
whatsapp_enviar($cita['telefono'], $mensaje);

$stmt = $pdo->prepare(
    "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
);
$stmt->execute([':t' => $cita['telefono'], ':texto' => $mensaje]);

mp_webhook_responder(200);
