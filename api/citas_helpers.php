<?php
declare(strict_types=1);

// Lógica para calcular horarios disponibles de asesoría (cruzando la
// disponibilidad semanal de cada abogado con lo que ya está apartado) y
// para crear/confirmar la cita una vez que el cliente elige un horario y
// paga. Ver disponibilidad_*.php (lo que cada abogado configura) y
// mercadopago_helpers.php (el link de pago).

// Minutos que se le da a un cliente para pagar antes de que el horario
// que apartó se libere de nuevo — evita que un horario quede "atorado"
// para siempre si alguien pide el link y nunca paga.
// (2-dic-2026, decisión del Lic.: muchos apartan a las 8-9 am y no alcanzan a pagar en 30 min) 60 minutos.
const CITAS_HOLD_MINUTOS = 60;

// Mínimo de horas de anticipación para poder apartar una cita, sin
// importar si viene del flujo normal del bot o de un agendado manual --
// se checa aquí mismo, en citas_crear_pendiente(), no solo al armar la
// lista de horarios a ofrecer (ver citas_calcular_horarios_disponibles),
// porque una conversación larga o un agendado manual podían colar una
// cita pegada a la hora actual.
const CITAS_ANTICIPACION_MINIMA_HORAS = 1;

const CITAS_DIA_SEMANA_ES = [1 => 'lunes', 2 => 'martes', 3 => 'miércoles', 4 => 'jueves', 5 => 'viernes', 6 => 'sábado', 7 => 'domingo'];
const CITAS_MES_ES = [1 => 'enero', 2 => 'febrero', 3 => 'marzo', 4 => 'abril', 5 => 'mayo', 6 => 'junio', 7 => 'julio', 8 => 'agosto', 9 => 'septiembre', 10 => 'octubre', 11 => 'noviembre', 12 => 'diciembre'];

function citas_formatear_hora(string $horaInicio): string
{
    [$h, $m] = explode(':', $horaInicio);
    $h = (int)$h;
    $ampm = $h >= 12 ? 'pm' : 'am';
    $h12 = $h % 12;
    if ($h12 === 0) $h12 = 12;
    $horaTxt = $m === '00' ? "{$h12}:00" : "{$h12}:{$m}";
    return "{$horaTxt} {$ampm}";
}

// (5-dic-2026, decisión del Lic., contracargo de la operación 190880267359) Datos del servicio para que en
// Mercado Pago quede identificado qué se contrató, cuándo y entre qué números fue la llamada.
const CITAS_TELEFONO_ABOGADO = '5579913025';

/** Últimos 10 dígitos de un teléfono (5215554768417 -> 5554768417). */
function citas_telefono_10(string $tel): string
{
    $d = preg_replace('/\D/', '', $tel) ?? '';
    return strlen($d) > 10 ? substr($d, -10) : $d;
}

/** "5579913025" -> "55 7991 3025". */
function citas_telefono_legible(string $tel): string
{
    $d = citas_telefono_10($tel);
    return strlen($d) === 10 ? substr($d, 0, 2) . ' ' . substr($d, 2, 4) . ' ' . substr($d, 6) : $d;
}

/** Texto del servicio para Mercado Pago (pedido por el Lic. 5-dic-2026). */
function citas_descripcion_servicio(string $fecha, string $horaInicio, string $telefonoCliente): string
{
    $f = new DateTimeImmutable($fecha);
    $dia = mb_substr(CITAS_DIA_SEMANA_ES[(int)$f->format('N')], 0, 3);
    $mes = mb_substr(CITAS_MES_ES[(int)$f->format('n')], 0, 3);
    return "Asesoría legal telefónica de máximo 1 hora con Lic. Rubén Buerhend el {$dia} {$f->format('d')}-{$mes}-{$f->format('Y')}"
        . ' a las ' . citas_formatear_hora(substr($horaInicio, 0, 5))
        . ' — llamada del ' . CITAS_TELEFONO_ABOGADO . ' al ' . citas_telefono_10($telefonoCliente);
}

// (5-dic-2026, decisión del Lic.: "el mensaje completo con toda la información, que no haya lugar a dudas")
// Constancia y "no contestó" con fecha completa (con año) y hora de la cita. Dentro de las 24 h de WhatsApp
// va como texto libre ("hoy viernes ..."); fuera, con plantilla de Meta (mismo texto, "el viernes ...").
const CITAS_PREFIJO_CONSTANCIA = 'Tu asesoría legal telefónica de máximo 1 hora con el Lic. Rubén Buerhend se realizó con éxito';
const CITAS_FRASE_NO_CONTESTO = 'hora de tu asesoría legal telefónica pagada, el Lic. Rubén Buerhend te llamó 2 veces';
const CITAS_PLANTILLA_CONSTANCIA = 'constancia_asesoria';
const CITAS_PLANTILLA_NO_CONTESTO = 'asesoria_no_contesto';
// En Meta quedó dada de alta como "English" (5-dic) y no se puede cambiar: el texto SÍ es en español.
const CITAS_PLANTILLA_NO_CONTESTO_IDIOMA = 'en';

/** "viernes 5 de diciembre de 2026". */
function citas_fecha_larga(string $fecha): string
{
    $f = new DateTimeImmutable($fecha);
    return CITAS_DIA_SEMANA_ES[(int)$f->format('N')] . ' ' . $f->format('j') . ' de ' . CITAS_MES_ES[(int)$f->format('n')] . ' de ' . $f->format('Y');
}

/** Parámetros de las 2 plantillas: [fecha larga, hora, teléfono del cliente]. */
function citas_parametros_plantilla(string $fechaCita, string $horaInicio, string $telefonoCliente): array
{
    return [citas_fecha_larga($fechaCita), citas_formatear_hora(substr($horaInicio, 0, 5)), citas_telefono_legible($telefonoCliente)];
}

/** Constancia al marcar atendida. $plantilla=true da el texto tal como lo manda la plantilla de Meta. */
function citas_texto_constancia(string $fechaCita, string $horaInicio, string $telefonoCliente, ?string $hoy = null, bool $plantilla = false): string
{
    [$fechaL, $hora, $tel] = citas_parametros_plantilla($fechaCita, $horaInicio, $telefonoCliente);
    $cuando = (!$plantilla && $fechaCita === ($hoy ?? date('Y-m-d'))) ? 'hoy' : 'el';
    return CITAS_PREFIJO_CONSTANCIA . " {$cuando} {$fechaL}, a las {$hora}, con llamada del " . citas_telefono_legible(CITAS_TELEFONO_ABOGADO)
        . " a tu número {$tel}. Gracias por tu confianza.";
    // (6-dic-2026, decisión del Lic.) Sin "¿Nos confirmas...? Responde SÍ o NO". Si el cliente contesta por su
    // cuenta en 72 h, whatsapp_procesar.php igual atrapa "no me llamaron / se cortó" (push urgente y pausa).
}

/** Aviso de "no contestó" (puerta cerrada). */
function citas_texto_no_contesto(string $fechaCita, string $horaInicio, string $telefonoCliente, ?string $hoy = null, bool $plantilla = false): string
{
    [$fechaL, $hora, $tel] = citas_parametros_plantilla($fechaCita, $horaInicio, $telefonoCliente);
    $inicio = $plantilla ? 'Te informamos que el' : ($fechaCita === ($hoy ?? date('Y-m-d')) ? 'Hoy' : 'El');
    return "{$inicio} {$fechaL}, a las {$hora}, " . CITAS_FRASE_NO_CONTESTO . ' del ' . citas_telefono_legible(CITAS_TELEFONO_ABOGADO)
        . " a tu número {$tel} y no fue posible contactarte."
        . ' Como se indicó al confirmar tu pago, en ese caso no aplica devolución ni reprogramación.';
}

/**
 * Respuesta del cliente a "¿Nos confirmas que recibiste tu asesoría? Responde SÍ o NO".
 * 'no' si dice que no / que no le llamaron / que se cortó; 'si' si confirma claro; null si no es claro
 * (entonces lo contesta el bot normal). El "no" se revisa primero: "sí, pero no me llamaron" = no.
 */
function citas_clasificar_respuesta_constancia(string $texto): ?string
{
    $t = mb_strtolower(trim($texto));
    if ($t === '') return null;
    if (preg_match('/^\W*(no+|nop|nel)\W*$/u', $t)
        || preg_match('/\bno\s+(me\s+|nos\s+)?(llam|marc|recib|contest|habl|entr|lleg|realiz|hub|dio|dier)/u', $t)
        || preg_match('/\bnunca\s+(me\s+)?(llam|marc|recib|habl)|\bse\s+cort|\bni\s+me\s+llam|\bnadie\s+me\s+(llam|marc)|\bfalso\b|\bmentira/u', $t)
        || preg_match('/^\W*no[\s,.!]/u', $t)) {
        return 'no';
    }
    if (preg_match('/^\W*(s[ií]+|sip|claro|confirmo|correcto|as[ií]\s+es|afirmativo|efectivamente)\b/u', $t)
        || preg_match('/\b(s[ií]\s+la\s+recib|ya\s+la\s+recib|la\s+recib[ií]|s[ií]\s+me\s+llam|ya\s+me\s+llam)/u', $t)) {
        return 'si';
    }
    return null;
}

/**
 * Cita de este teléfono que espera respuesta: constancia o "no contestó" enviado en las últimas 72 h
 * y sin respuesta guardada. Devuelve la fila o null.
 */
function citas_esperando_respuesta_constancia(PDO $pdo, string $telefono): ?array
{
    $st = $pdo->prepare(
        "SELECT id, telefono, fecha, no_contesto_en, constancia_enviada_en FROM citas_asesoria
         WHERE telefono = :t AND constancia_enviada_en IS NOT NULL AND constancia_respuesta IS NULL
           AND constancia_enviada_en >= :desde
         ORDER BY constancia_enviada_en DESC LIMIT 1"
    );
    $st->execute([':t' => $telefono, ':desde' => date('Y-m-d H:i:s', time() - 72 * 3600)]);
    $r = $st->fetch();
    return $r ?: null;
}

function citas_formatear_fecha_hora(string $fecha, string $horaInicio): string
{
    $f = new DateTimeImmutable($fecha);
    $diaSemana = CITAS_DIA_SEMANA_ES[(int)$f->format('N')];
    $mes = CITAS_MES_ES[(int)$f->format('n')];
    return "{$diaSemana} {$f->format('j')} de {$mes}, " . citas_formatear_hora($horaInicio);
}

/**
 * Marca como "expirada" cualquier cita pendiente de pago cuyo tiempo de
 * espera (CITAS_HOLD_MINUTOS) ya pasó — así el horario vuelve a estar
 * libre y no queda una cita fantasma visible como "pendiente" para
 * siempre. Se llama de paso cada vez que se calculan horarios u ocupación.
 */
// (3-dic-2026, decisión del Lic., caso 5215537028074: se le liberó el horario MIENTRAS le mandaba sus datos al bot)
// Si la persona escribió en los últimos CITAS_GRACIA_ACTIVO_MINUTOS, su apartado NO se libera todavía: se alarga
// solo hasta que deje de escribir ese tiempo. El link de Mercado Pago dura 2 días, así que sigue sirviendo.
const CITAS_GRACIA_ACTIVO_MINUTOS = 30;

function citas_expirar_pendientes_vencidas(PDO $pdo): void
{
    $stmt = $pdo->prepare(
        "UPDATE citas_asesoria c SET c.estado = 'expirada'
         WHERE c.estado = 'pendiente_pago' AND c.creado_en <= :limite
           AND NOT EXISTS (SELECT 1 FROM whatsapp_conversaciones w
                           WHERE w.telefono = c.telefono AND w.direccion = 'entrante' AND w.creado_en >= :activo)"
    );
    $stmt->execute([
        ':limite' => date('Y-m-d H:i:s', time() - CITAS_HOLD_MINUTOS * 60),
        ':activo' => date('Y-m-d H:i:s', time() - CITAS_GRACIA_ACTIVO_MINUTOS * 60),
    ]);
}

/**
 * Momento en que de verdad venció el apartado: CITAS_HOLD_MINUTOS después de creado, alargado mientras la
 * persona siguió escribiendo (cada mensaje le da CITAS_GRACIA_ACTIVO_MINUTOS más; 30 porque el caso real tardó 18 min en mandar sus datos). $entrantes = horas de sus
 * mensajes (Y-m-d H:i:s), en orden. Devuelve Y-m-d H:i:s.
 */
function citas_momento_vencimiento(string $creadoEn, array $entrantes): string
{
    $limite = strtotime($creadoEn) + CITAS_HOLD_MINUTOS * 60;
    foreach ($entrantes as $m) {
        $t = strtotime((string)$m);
        if ($t === false || $t < strtotime($creadoEn)) continue;
        if ($t > $limite) break;
        $limite = max($limite, $t + CITAS_GRACIA_ACTIVO_MINUTOS * 60);
    }
    return date('Y-m-d H:i:s', $limite);
}

/**
 * Calcula hasta $maxOpciones horarios de 1 hora disponibles en los
 * próximos $diasAdelante días, cruzando la disponibilidad semanal de
 * todos los abogados activos con lo que ya está confirmado o apartado
 * (pendiente de pago y aún dentro de la ventana de espera). No le importa
 * al cliente qué abogado le toca — el sistema asigna el primero libre al
 * momento de confirmar (ver citas_crear_pendiente).
 * Devuelve un arreglo de ['fecha'=>'Y-m-d', 'hora_inicio'=>'H:i', 'hora_fin'=>'H:i', 'texto'=>'lunes 10 de agosto, 9:00 am'].
 */
// (3-dic-2026, decisión del Lic.: "que se puedan vender asesorías una hora antes, tres horas es mucho") Antes 3 h.
function citas_calcular_horarios_disponibles(PDO $pdo, int $diasAdelante = 12, int $maxOpciones = 5, int $anticipacionMinimaHoras = CITAS_ANTICIPACION_MINIMA_HORAS): array
{
    citas_expirar_pendientes_vencidas($pdo);

    $stmt = $pdo->query(
        "SELECT d.usuario_id, d.dia_semana, d.hora_inicio, d.hora_fin
         FROM disponibilidad_asesorias d
         JOIN usuarios u ON u.id = d.usuario_id
         WHERE u.activo = 1
         ORDER BY d.dia_semana, d.hora_inicio"
    );
    $bloquesPorDia = [];
    foreach ($stmt->fetchAll() as $r) {
        $bloquesPorDia[(int)$r['dia_semana']][] = $r;
    }
    if (!$bloquesPorDia) return [];

    $stmt = $pdo->prepare(
        "SELECT usuario_id, fecha, hora_inicio FROM citas_asesoria
         WHERE estado IN ('confirmada', 'pendiente_pago')"
    );
    $stmt->execute();
    $ocupados = [];
    foreach ($stmt->fetchAll() as $r) {
        $ocupados[$r['usuario_id'] . '|' . $r['fecha'] . '|' . substr($r['hora_inicio'], 0, 5)] = true;
    }

    // Días inhábiles (ver "Días inhábiles" en el sistema) -- el despacho no
    // atiende asesorías telefónicas ese día sin importar el ámbito
    // (federal/cdmx/edomex), así que cualquier fecha marcada ahí se excluye
    // por completo, aunque el abogado tenga disponibilidad semanal
    // configurada para ese día de la semana. Antes esta tabla solo se usaba
    // para calcular plazos legales, nunca para bloquear la agenda de
    // asesorías -- por eso se seguían vendiendo citas en días feriados.
    $stmtInhabiles = $pdo->prepare('SELECT DISTINCT fecha FROM dias_inhabiles WHERE fecha BETWEEN :desde AND :hasta');
    $stmtInhabiles->execute([
        ':desde' => date('Y-m-d'),
        ':hasta' => date('Y-m-d', strtotime("+{$diasAdelante} days")),
    ]);
    $diasInhabiles = array_flip($stmtInhabiles->fetchAll(PDO::FETCH_COLUMN));

    $ahora = new DateTimeImmutable();
    $limiteMinimo = $ahora->modify("+{$anticipacionMinimaHoras} hours");
    $hoy = new DateTimeImmutable('today');
    $opciones = [];

    for ($i = 0; $i < $diasAdelante; $i++) {
        $fechaObj = $hoy->modify("+{$i} day");
        $diaSemana = (int)$fechaObj->format('N');
        if (empty($bloquesPorDia[$diaSemana])) continue;
        $fechaStr = $fechaObj->format('Y-m-d');
        if (isset($diasInhabiles[$fechaStr])) continue;
        $vistosEsteDia = [];

        foreach ($bloquesPorDia[$diaSemana] as $bloque) {
            $cursor = DateTimeImmutable::createFromFormat('H:i:s', $bloque['hora_inicio']);
            $finBloque = DateTimeImmutable::createFromFormat('H:i:s', $bloque['hora_fin']);
            while (true) {
                $finSlot = $cursor->modify('+1 hour');
                if ($finSlot > $finBloque) break;
                $horaSlot = $cursor->format('H:i');
                if (!isset($vistosEsteDia[$horaSlot])) {
                    $slotDateTime = DateTimeImmutable::createFromFormat('Y-m-d H:i', "$fechaStr $horaSlot");
                    $libre = !isset($ocupados[$bloque['usuario_id'] . '|' . $fechaStr . '|' . $horaSlot])
                        && $slotDateTime >= $limiteMinimo;
                    if ($libre) {
                        $vistosEsteDia[$horaSlot] = true;
                        $opciones[] = [
                            'fecha' => $fechaStr,
                            'hora_inicio' => $horaSlot,
                            'hora_fin' => $finSlot->format('H:i'),
                            'texto' => citas_formatear_fecha_hora($fechaStr, $horaSlot),
                        ];
                        if (count($opciones) >= $maxOpciones) return $opciones;
                    }
                }
                $cursor = $cursor->modify('+1 hour');
            }
        }
    }

    return $opciones;
}

/**
 * Aparta un horario (fecha + hora_inicio, ya validados contra lo que se le
 * ofreció al cliente) asignando el primer abogado que de verdad siga
 * libre en ese momento — se vuelve a checar aquí por si dos clientes
 * eligen el mismo horario casi al mismo tiempo. Crea la cita en
 * 'pendiente_pago' y regresa su id, o null si ya nadie está libre en ese
 * horario (hay que ofrecer otros).
 */
function citas_crear_pendiente(PDO $pdo, string $telefono, string $fecha, string $horaInicio, ?string $nombreCliente): ?int
{
    citas_expirar_pendientes_vencidas($pdo);

    $fechaObj = DateTimeImmutable::createFromFormat('Y-m-d', $fecha);
    if (!$fechaObj) return null;

    $slotDateTime = DateTimeImmutable::createFromFormat('Y-m-d H:i', "$fecha $horaInicio");
    $limiteMinimo = (new DateTimeImmutable())->modify('+' . CITAS_ANTICIPACION_MINIMA_HORAS . ' hours');
    if (!$slotDateTime || $slotDateTime < $limiteMinimo) return null;

    $diaSemana = (int)$fechaObj->format('N');

    // Si dos clientes (o dos procesamientos casi simultáneos del MISMO
    // cliente -- ver whatsapp_procesar.php) eligen el mismo horario casi
    // al mismo tiempo, sin un candado real ambos podían pasar el checeo
    // de "¿ya está ocupado?" antes de que cualquiera hubiera insertado su
    // cita, y los dos terminaban apartando el mismo horario -- se detectó
    // en producción: el bot le confirmó un horario a un cliente y
    // segundos después le avisó que "se acababa de ocupar". FOR UPDATE
    // sobre las filas de disponibilidad de este abogado/horario (que
    // siempre existen de antemano, a diferencia de las citas) hace que la
    // segunda transacción espere a que la primera termine, y entonces sí
    // vea el cupo ya tomado.
    $pdo->beginTransaction();
    try {
        // :hora_a y :hora_b llevan el mismo valor — con
        // PDO::ATTR_EMULATE_PREPARES en false (como usa este sistema, ver
        // db.php) no se puede reutilizar el mismo parámetro con nombre dos
        // veces en la misma consulta.
        $stmt = $pdo->prepare(
            "SELECT d.usuario_id, d.hora_fin
             FROM disponibilidad_asesorias d
             JOIN usuarios u ON u.id = d.usuario_id
             WHERE u.activo = 1 AND d.dia_semana = :dia
               AND d.hora_inicio <= :hora_a AND d.hora_fin >= ADDTIME(:hora_b, '01:00:00')
             ORDER BY d.usuario_id
             FOR UPDATE"
        );
        $stmt->execute([':dia' => $diaSemana, ':hora_a' => $horaInicio . ':00', ':hora_b' => $horaInicio . ':00']);
        $candidatos = $stmt->fetchAll();
        if (!$candidatos) {
            $pdo->rollBack();
            return null;
        }

        $stmt = $pdo->prepare(
            "SELECT usuario_id FROM citas_asesoria
             WHERE fecha = :fecha AND hora_inicio = :hora AND estado IN ('confirmada', 'pendiente_pago')"
        );
        $stmt->execute([':fecha' => $fecha, ':hora' => $horaInicio . ':00']);
        $ocupadosEnEsteSlot = array_column($stmt->fetchAll(), 'usuario_id');

        $usuarioLibre = null;
        foreach ($candidatos as $c) {
            if (!in_array($c['usuario_id'], $ocupadosEnEsteSlot)) {
                $usuarioLibre = $c;
                break;
            }
        }
        if (!$usuarioLibre) {
            $pdo->rollBack();
            return null;
        }

        // Bug real detectado en producción: si el mismo teléfono pedía varios
        // horarios distintos en la misma conversación (porque los primeros
        // que pidió se ocuparon antes de que confirmara), cada intento
        // dejaba su PROPIA cita en 'pendiente_pago' con su PROPIO link de
        // pago -- nada cancelaba las anteriores. El recordatorio automático
        // de pago pendiente (cron_recordatorio_pago_pendiente.php) podía
        // entonces reenviar el link de un horario VIEJO que el cliente ya
        // había dejado atrás, y si lo pagaba, el sistema confirmaba ESE
        // horario viejo en vez del que de verdad había quedado en la
        // conversación (caso real: se le ofreció un horario de las 4 pm y,
        // al pagar, se le agendó a las 12 pm). Para que nunca haya más de
        // un horario "apartado" vigente por teléfono, se cancela aquí
        // cualquier otra cita pendiente de pago de este mismo número antes
        // de crear la nueva -- así solo el link más reciente sigue siendo
        // válido y es el único que el recordatorio puede reenviar.
        $pdo->prepare(
            "UPDATE citas_asesoria SET estado = 'cancelada' WHERE telefono = :telefono AND estado = 'pendiente_pago'"
        )->execute([':telefono' => $telefono]);

        $horaFin = (new DateTimeImmutable($horaInicio))->modify('+1 hour')->format('H:i:s');
        $stmt = $pdo->prepare(
            "INSERT INTO citas_asesoria (telefono, usuario_id, fecha, hora_inicio, hora_fin, nombre_cliente, estado)
             VALUES (:telefono, :usuario_id, :fecha, :hora_inicio, :hora_fin, :nombre, 'pendiente_pago')"
        );
        try {
            $stmt->execute([
                ':telefono' => $telefono,
                ':usuario_id' => $usuarioLibre['usuario_id'],
                ':fecha' => $fecha,
                ':hora_inicio' => $horaInicio . ':00',
                ':hora_fin' => $horaFin,
                ':nombre' => $nombreCliente,
            ]);
        } catch (\PDOException $e) {
            // Último respaldo contra el doble-booking (ver migración
            // 047_citas_slot_unico.sql): el candado FOR UPDATE de arriba
            // ya debería evitarlo, pero por si acaso una carrera se le
            // cuela, el índice único uq_citas_slot_ocupado en la base de
            // datos hace IMPOSIBLE insertar dos citas activas para el
            // mismo abogado/fecha/hora -- si esto choca contra ese
            // índice, es que alguien más ganó la carrera justo ahora, no
            // un error real.
            if ($e->getCode() === '23000') {
                $pdo->rollBack();
                return null;
            }
            throw $e;
        }
        $citaId = (int)$pdo->lastInsertId();
        $pdo->commit();
        return $citaId;
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

// (3-dic-2026, decisión del Lic.) Rescate a las 9 am de quien apartó AYER y no pagó. El Lic. pidió que sea
// "muy amable y cálida, que no sientan que les estamos vendiendo". Texto mostrado al Lic. 3-dic (pendiente su OK).
const CITAS_PREFIJO_RESCATE = '¡Buenos días! 😊 Vi que ayer ya no alcanzaste a completar tu pago';
function citas_mensaje_rescate(?string $horarioTexto, ?string $link, float $monto, array $alternativas): ?string
{
    $costo = '$' . number_format($monto > 0 ? $monto : 499, 0);
    if ($horarioTexto !== null && $link) {
        return CITAS_PREFIJO_RESCATE . ', no te preocupes, a veces pasa. Para que no te quedes sin tu asesoría, te guardé tu lugar con el Lic. Rubén Buerhend para el '
            . str_replace(', ', ' a las ', $horarioTexto) . '. Si todavía te interesa, aquí puedes confirmarla (el costo es de ' . $costo . ') y te la tengo apartada una hora: '
            . $link . '. Y si ese horario ya no te queda, con toda confianza dime y te busco otro que te acomode mejor.';
    }
    $alts = array_values(array_slice($alternativas, 0, 2));
    if (!$alts) return null;
    $lista = 'el ' . str_replace(', ', ' a las ', $alts[0]);
    if (count($alts) === 2) {
        [$dia0] = explode(', ', $alts[0], 2);
        [$dia1, $hora1] = array_pad(explode(', ', $alts[1], 2), 2, '');
        $lista .= ($dia0 === $dia1 && $hora1 !== '') ? ' o a las ' . $hora1 : ' o el ' . str_replace(', ', ' a las ', $alts[1]);
    }
    return CITAS_PREFIJO_RESCATE . ', no te preocupes, a veces pasa. Si todavía quieres platicar tu caso con el Lic. Rubén Buerhend, tengo lugar '
        . $lista . '. Dime cuál te acomoda y te lo guardo.';
}
