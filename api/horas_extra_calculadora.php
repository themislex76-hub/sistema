<?php
declare(strict_types=1);

// Estimado de horas extra NO pagadas (1-dic-2026, método confirmado por el
// Lic. Rubén Buerhend, revisión 1873: "trabajo 72 h a la semana, ¿cuál es el
// cálculo exactamente?"):
//
// - Valor de la hora = salario diario ÷ jornada diaria (8 diurna, 7 nocturna,
//   7.5 mixta, Art. 61).
// - Horas extra por semana = horas trabajadas en la semana − jornada máxima
//   semanal del año (reforma DOF 01-05-2026, gradual por sus transitorios:
//   2026 = 48 h y hasta 9 extra al doble; 2027 = 46/9; 2028 = 44/10;
//   2029 = 42/11; 2030 en adelante = 40/12). Antes de 2026 se usa 48/9.
// - Dentro del límite semanal se pagan al DOBLE (Art. 66); las que lo
//   rebasan, al TRIPLE (Art. 68).
// - Periodo: como máximo el último año (prescripción, Art. 516), o menos si
//   trabajó así menos tiempo.
//
// - Máximo semanal por tipo de jornada (4-dic-2026, criterio del Lic.): jornada
//   diaria (Art. 61: 8 diurna, 7 nocturna, 7.5 mixta) x 6 días (Art. 69: un día
//   de descanso por cada seis de trabajo), sin pasar del máximo semanal del año
//   (Art. 59). 2026: diurna 48, nocturna 42, mixta 45. Lo que exceda son horas
//   extra. Repartir las horas dentro de ese máximo se presume pactado (Art. 59;
//   2a./J. 174/2006 SCJN), por eso no se cuenta día por día.
//
// Es un ESTIMADO: hay que probar el horario, y si le pagaron algo de esas
// horas se descuenta. Nunca se suma al total de la calculadora de liquidación.

const HORAS_EXTRA_LIMITES = [
    // año => [jornada máxima semanal, horas extra semanales al doble]
    2026 => [48, 9],
    2027 => [46, 9],
    2028 => [44, 10],
    2029 => [42, 11],
    2030 => [40, 12],
];
const HORAS_EXTRA_DIAS_LABORABLES = 6; // Art. 69
const HORAS_EXTRA_JORNADA_DIARIA = ['diurna' => 8.0, 'nocturna' => 7.0, 'mixta' => 7.5];

function horas_extra_limites_anio(int $anio): array
{
    if ($anio < 2026) return HORAS_EXTRA_LIMITES[2026];
    if ($anio > 2030) return HORAS_EXTRA_LIMITES[2030];
    return HORAS_EXTRA_LIMITES[$anio];
}

/**
 * (4-dic-2026, criterio del Lic.) Jornada máxima de la semana = jornada diaria (Art. 61) x 6 días (Art. 69),
 * sin pasar del máximo semanal del año (Art. 59). 2026: diurna 48, nocturna 42, mixta 45.
 */
function horas_extra_ordinaria_semana($maxSemanaAnio, string $tipo)
{
    $porTipo = (HORAS_EXTRA_JORNADA_DIARIA[$tipo] ?? 8.0) * HORAS_EXTRA_DIAS_LABORABLES;
    $r = min((float)$maxSemanaAnio, $porTipo);
    return ($r == (int)$r) ? (int)$r : $r;
}

/**
 * (7-dic-2026, revisión 2718, OK del Lic.) Suma en PHP las horas de la semana a partir del horario de
 * cada día (el bot sumaba a mano y llegó a 53 h donde había ~42). Cada día: entrada y salida "HH:MM"
 * (si la salida es menor o igual que la entrada, terminó al día siguiente) y comida_horas = horas de
 * comida que SÍ puede pasar fuera del trabajo (si no puede salir, 0: cuenta como jornada, Art. 64).
 * Devuelve ['horas_semana' => float, 'desglose' => [...]] o null si algún día no sirve.
 */
function horas_extra_sumar_horario(array $dias): ?array
{
    $total = 0.0;
    $desglose = [];
    foreach ($dias as $d) {
        if (!is_array($d)) return null;
        $ent = trim((string)($d['entrada'] ?? ''));
        $sal = trim((string)($d['salida'] ?? ''));
        if (!preg_match('/^(\d{1,2}):(\d{2})$/', $ent, $a) || !preg_match('/^(\d{1,2}):(\d{2})$/', $sal, $b)) return null;
        $mEnt = (int)$a[1] * 60 + (int)$a[2];
        $mSal = (int)$b[1] * 60 + (int)$b[2];
        if ($mEnt >= 1440 || $mSal > 1440) return null;
        if ($mSal <= $mEnt) $mSal += 1440;
        $comida = max(0.0, (float)($d['comida_horas'] ?? 0));
        $horas = ($mSal - $mEnt) / 60 - $comida;
        if ($horas <= 0 || $horas > 24) return null;
        $total += $horas;
        $desglose[] = ['dia' => (string)($d['dia'] ?? ''), 'entrada' => $ent, 'salida' => $sal,
            'comida_fuera_horas' => $comida, 'horas' => round($horas, 2)];
    }
    if (!$desglose || $total > 168) return null;
    return ['horas_semana' => round($total, 2), 'desglose' => $desglose];
}

/**
 * $salarioDiario: pesos. $horasSemana: horas que trabaja en una semana
 * normal (ya sin la hora de comida). $tipoJornada: diurna/nocturna/mixta.
 * $fechaInicio: desde cuándo trabaja ese horario (o su ingreso), Y-m-d,
 * opcional. $fechaFin: hasta cuándo (baja) o vacío = hoy.
 * Devuelve null si los datos no sirven.
 */
function calcular_horas_extra(float $salarioDiario, float $horasSemana, string $tipoJornada = 'diurna', ?string $fechaInicio = null, ?string $fechaFin = null, ?string $hoy = null): ?array
{
    if ($salarioDiario <= 0 || $horasSemana <= 0 || $horasSemana > 168) return null;
    $tipo = strtolower(trim($tipoJornada));
    if (!isset(HORAS_EXTRA_JORNADA_DIARIA[$tipo])) $tipo = 'diurna';
    $jornadaDiaria = HORAS_EXTRA_JORNADA_DIARIA[$tipo];
    $valorHora = $salarioDiario / $jornadaDiaria;

    try {
        $fin = ($fechaFin !== null && trim($fechaFin) !== '') ? new DateTimeImmutable($fechaFin) : new DateTimeImmutable($hoy ?? 'today');
    } catch (Throwable $e) {
        return null;
    }
    $limiteInicio = $fin->modify('-1 year');
    $supuesto = false;
    $inicio = $limiteInicio;
    if ($fechaInicio !== null && trim($fechaInicio) !== '') {
        try {
            $ini = new DateTimeImmutable($fechaInicio);
        } catch (Throwable $e) {
            return null;
        }
        if ($ini > $fin) return null;
        if ($ini > $limiteInicio) $inicio = $ini;
    } else {
        $supuesto = true;
    }

    $dias = (int)$inicio->diff($fin)->format('%a');
    $semanas = min(52, intdiv($dias, 7));

    // Semana por semana, con los límites del año en que empieza cada una.
    $total = 0.0;
    $porAnio = [];
    $cursor = $inicio;
    for ($i = 0; $i < $semanas; $i++) {
        $anio = (int)$cursor->format('Y');
        [$maxSemana, $maxDoble] = horas_extra_limites_anio($anio);
        $maxSemana = horas_extra_ordinaria_semana($maxSemana, $tipo);
        $extra = max(0.0, $horasSemana - $maxSemana);
        $dobles = min($extra, (float)$maxDoble);
        $triples = $extra - $dobles;
        $pago = $valorHora * 2 * $dobles + $valorHora * 3 * $triples;
        $total += $pago;
        if (!isset($porAnio[$anio])) {
            $porAnio[$anio] = ['anio' => $anio, 'jornada_maxima_semanal' => $maxSemana, 'horas_extra_semana' => round($extra, 2),
                'horas_al_doble_semana' => round($dobles, 2), 'horas_al_triple_semana' => round($triples, 2),
                'pago_por_semana' => round($pago, 2), 'semanas' => 0];
        }
        $porAnio[$anio]['semanas']++;
        $cursor = $cursor->modify('+7 days');
    }

    [$maxHoy, $dobleHoy] = horas_extra_limites_anio((int)$fin->format('Y'));
    $maxHoy = horas_extra_ordinaria_semana($maxHoy, $tipo);
    $extraHoy = max(0.0, $horasSemana - $maxHoy);
    $doblesHoy = min($extraHoy, (float)$dobleHoy);
    $triplesHoy = $extraHoy - $doblesHoy;

    return [
        'tipo_jornada' => $tipo,
        'valor_hora' => round($valorHora, 2),
        'horas_trabajadas_semana' => $horasSemana,
        'jornada_maxima_semanal' => $maxHoy,
        'horas_extra_semana' => round($extraHoy, 2),
        'horas_al_doble_semana' => round($doblesHoy, 2),
        'horas_al_triple_semana' => round($triplesHoy, 2),
        'pago_por_semana' => round($valorHora * 2 * $doblesHoy + $valorHora * 3 * $triplesHoy, 2),
        'semanas_contadas' => $semanas,
        'periodo' => $inicio->format('Y-m-d') . ' a ' . $fin->format('Y-m-d'),
        'periodo_supuesto' => $supuesto,
        'detalle_por_anio' => array_values($porAnio),
        'total_estimado' => round($total, 2),
        'instruccion' => $extraHoy <= 0
            ? 'Con esas horas no rebasa la jornada máxima semanal de su tipo de jornada: no hay horas extra que reclamar por este concepto. Díselo con claridad. Si algún día trabaja más horas que su jornada diaria, explícale que, mientras la semana no pase del máximo, la ley presume que ese reparto de horas se pactó (Art. 59); el Lic. Rubén revisa su caso en la asesoría.'
            : 'Da el resultado como ESTIMADO APARTE, nunca sumado al total de la calculadora de liquidación. Explica en 2-3 líneas: valor de su hora, cuántas horas extra hace a la semana, cuántas van al doble (Art. 66) y cuántas al triple (Art. 68), y el total del periodo (máximo el último año, Art. 516). Aclara que hay que poder probar ese horario y que si le pagaron algo de esas horas se descuenta; el Lic. Rubén lo revisa a detalle en la asesoría.'
                . ($supuesto ? ' No te dijo desde cuándo trabaja ese horario: el total supone el último año completo; dilo así o pregúntale desde cuándo.' : ''),
    ];
}
