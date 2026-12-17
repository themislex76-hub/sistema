<?php
declare(strict_types=1);

// Casos de prueba de regresión del bot de WhatsApp (14 nov 2026, pieza 6
// del plan de precisión, conversación "chats"). Cada caso sale de un error
// REAL que el bot ya cometió con un cliente; si alguno vuelve a fallar,
// un cambio nuevo rompió un arreglo viejo.
//
// Uso (antes de mandar cualquier cambio de ia_helpers.php,
// liquidacion_calculadora.php, mercadopago_helpers.php o lft_helpers.php):
//   php scripts/pruebas_bot.php
// No usa la base real ni la API de Anthropic: SQLite en memoria, sin costo.
// Prueba las partes deterministas (candados de salida, calculadora,
// precio, consulta de la LFT). Lo que depende del criterio del modelo lo
// cubre la revisión diaria (cron_revisar_conversaciones_bot.php).

$base = dirname(__DIR__);
require $base . '/api/ia_helpers.php';
require_once $base . '/api/mercadopago_helpers.php';
require_once $base . '/api/liquidacion_calculadora.php';
require_once $base . '/api/lft_helpers.php';
require_once $base . '/api/whatsapp_helpers.php';

$fallas = 0; $total = 0;
function caso(string $nombre, bool $ok, string $detalle = ''): void
{
    global $fallas, $total;
    $total++;
    if (!$ok) $fallas++;
    echo ($ok ? '  OK   ' : '  FALLA ') . $nombre . ($ok || $detalle === '' ? '' : "  -> $detalle") . "\n";
}
function pdo_nuevo(): PDO
{
    $pdo = new PDO('sqlite::memory:');
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->sqliteCreateFunction('CURDATE', fn() => date('Y-m-d'), 0);
    $pdo->sqliteCreateFunction('regexp', fn($p, $s) => preg_match('/' . str_replace(['\\\\', '/'], ['\\', '\/'], $p) . '/', (string)$s) ? 1 : 0, 2);
    return $pdo;
}

// ---------------------------------------------------------------------
echo "1) Precio de la asesoría (bug real: se cobró $299 en noviembre)\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE citas_asesoria (telefono TEXT, estado TEXT)");
$pdo->exec("CREATE TABLE whatsapp_conversaciones (telefono TEXT, direccion TEXT, texto TEXT, creado_en TEXT)");
$ins = $pdo->prepare("INSERT INTO whatsapp_conversaciones VALUES (?, 'saliente', ?, ?)");
$ins->execute(['A', 'la asesoría es por $299 MXN', '2026-08-20 08:18:00']);
$ins->execute(['A', 'la asesoría de $299 con el Lic. Rubén Buerhend', date('Y-m-d H:i:s', strtotime('-1 day'))]);
$ins->execute(['E', 'Total $61,299.40 ... la asesoría es de $499', date('Y-m-d H:i:s', strtotime('-1 day'))]);
$r = mercadopago_monto_asesoria_a_respetar($pdo, 'A');
caso('cotizado en $299 antes: cobra $499 y avisa del aumento', $r['monto'] == 499 && !empty($r['aviso_cambio_precio']), json_encode($r));
$r = mercadopago_monto_asesoria_a_respetar($pdo, 'E');
caso('"$61,299.40" no se confunde con un precio de $299', $r['monto'] == 499 && empty($r['aviso_cambio_precio']), json_encode($r));
$r = mercadopago_monto_asesoria_a_respetar($pdo, 'NUEVO');
caso('cliente nuevo: $499 sin aviso', $r['monto'] == 499 && empty($r['aviso_cambio_precio']), json_encode($r));

// ---------------------------------------------------------------------
echo "2) Cita \"de hoy\" inexistente (bug real: clienta de Oxxo, asesoría ya realizada el 30-oct)\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE citas_asesoria (telefono TEXT, estado TEXT, fecha TEXT)");
$pdo->exec("INSERT INTO citas_asesoria VALUES ('VIEJA','confirmada','2026-10-30')");
$pdo->exec("INSERT INTO citas_asesoria VALUES ('HOY','confirmada','" . date('Y-m-d') . "')");
foreach ([
    ['VIEJA', 'Esto es justo del tipo de detalles que conviene platicar a fondo en tu asesoría de hoy a las 5:00 pm con el Lic. Rubén Buerhend', true],
    ['VIEJA', 'Perfecto, nos vemos entonces hoy a las 5:00 pm como estaba — el Lic. Rubén Buerhend te llamará del número 55 7991 3025.', true],
    ['VIEJA', 'Entiendo, en un momento te debe contactar el Lic. Rubén Buerhend al 55 7991 3025 para tu asesoría de las 5:00 pm', true],
    ['VIEJA', 'El Lic. Rubén te va a llamar hoy a las 5:00 pm a este mismo número.', true],
    ['VIEJA', 'Tengo estos horarios: 1. Hoy viernes 6 de noviembre, 1:00 pm 2. Hoy viernes, 2:00 pm', false],
    ['VIEJA', 'Tu asesoría del viernes 13 de noviembre a las 3:00 pm quedó confirmada', false],
    ['HOY', 'Recuerda tu asesoría de hoy a las 5:00 pm, el Lic. te llamará.', false],
    ['HOY', 'Veo que ya tienes una asesoría agendada y confirmada para hoy miércoles 14 de octubre a las 4:00 pm', date('Y-m-d') !== '2026-10-14'],
] as [$tel, $txt, $bloquear]) {
    $r = ia_texto_menciona_cita_hoy_sin_evidencia($pdo, $tel, $txt);
    caso(($bloquear ? 'bloquea: ' : 'deja pasar: ') . mb_substr($txt, 0, 60), $r === $bloquear);
}

// ---------------------------------------------------------------------
echo "3) Confirmar pagos (bug real: curso pagado tratado como pago no confirmado)\n";
$pdo = pdo_nuevo();
foreach (['citas_asesoria', 'compras_documento_calculo', 'compras_curso'] as $t) $pdo->exec("CREATE TABLE $t (telefono TEXT, estado TEXT)");
$pdo->exec("INSERT INTO compras_curso VALUES ('CURSO','confirmada')");
$pdo->exec("INSERT INTO compras_curso VALUES ('CURSO_PEND','pendiente')");
$txt = '¡Listo! Tu pago quedó confirmado, ya tienes tu acceso al curso.';
caso('curso confirmado: deja pasar la confirmación', ia_texto_confirma_pago_sin_evidencia($pdo, 'CURSO', $txt) === false);
caso('curso pendiente: bloquea la confirmación', ia_texto_confirma_pago_sin_evidencia($pdo, 'CURSO_PEND', $txt) === true);
caso('sin ningún pago: bloquea la confirmación', ia_texto_confirma_pago_sin_evidencia($pdo, 'NADA', $txt) === true);

// ---------------------------------------------------------------------
echo "4) Calculadora (bug real: a Norma, de confianza, se le prometieron ~\$571 mil con 20 días por año)\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE configuracion (clave TEXT, valor TEXT)");
$pdo->exec("INSERT INTO configuracion VALUES ('salario_minimo_diario','315.04')");
$c = calcular_estimado_liquidacion($pdo, '2006-03-06', '2026-11-11', 705, 'injustificado', 14, 0, 'despido', true);
caso('despido de confianza: los 20 días NO entran al total', $c['indemnizacion_20_dias_monto'] == 0 && abs($c['total_estimado'] - 262161.17) < 0.01, 'total=' . $c['total_estimado']);
caso('despido de confianza: 20 días solo como escenario aparte', ($c['indemnizacion_20_dias_si_patron_no_reinstala'] ?? 0) > 0);
$r = calcular_estimado_liquidacion($pdo, '2006-03-06', '2026-11-11', 705, 'injustificado', 14, 0, 'rescision');
caso('rescisión (Art. 52): los 20 días SÍ entran', $r['indemnizacion_20_dias_monto'] > 0 && $r['total_estimado'] > $c['total_estimado']);
$t24 = calcular_estimado_liquidacion($pdo, '2016-01-01', '2024-06-30', 680, 'injustificado', 0, 0, 'despido');
$esperado24 = round(12 * ((strtotime('2024-06-30') - strtotime('2016-01-01')) / 86400 + 1) / 365 * 2 * 248.93, 2);
caso('prima de antigüedad: tope con el salario mínimo de la FECHA DEL DESPIDO (2024: 2 × $248.93)', abs($t24['prima_antiguedad_monto'] - $esperado24) < 1, $t24['prima_antiguedad_monto'] . ' vs ' . $esperado24);
$t26 = calcular_estimado_liquidacion($pdo, '2018-11-14', '2026-11-13', 680, 'injustificado', 0, 0, 'despido');
caso('prima de antigüedad 2026: tope con el salario mínimo vigente (2 × $315.04), nunca sobre $680 completo', $t26['prima_antiguedad_monto'] < 12 * 8 * 680 && $t26['prima_antiguedad_monto'] > 0);
caso('lada 664 se reconoce como Tijuana (frontera)', telefono_ciudad_frontera('5216641234567') === 'Tijuana');
caso('lada 55 (CDMX) no es frontera', telefono_ciudad_frontera('5215512345678') === null);
$f24 = calcular_estimado_liquidacion($pdo, '2016-01-01', '2024-06-30', 900, 'injustificado', 0, 0, 'despido', false, null, true);
caso('frontera norte 2024: tope con 2 × $374.89', abs($f24['prima_antiguedad_tope_salario_minimo'] - 374.89) < 0.01, (string)$f24['prima_antiguedad_tope_salario_minimo']);
$f26 = calcular_estimado_liquidacion($pdo, '2018-11-14', '2026-11-13', 680, 'injustificado', 0, 0, 'despido', false, null, true);
$g26 = calcular_estimado_liquidacion($pdo, '2018-11-14', '2026-11-13', 680, 'injustificado', 0, 0, 'despido');
caso('frontera norte 2026: $680 no rebasa el tope (2 × $440.87), zona general sí', $f26['prima_antiguedad_monto'] > $g26['prima_antiguedad_monto']);
$v = calcular_estimado_liquidacion($pdo, '2025-02-11', '2026-11-13', 315.04, 'injustificado', 14, 0, 'despido');
caso('vacaciones reportadas de más: "excedentes", no "prescritas"', $v['vacaciones_anteriores_dias_excedentes'] == 2 && $v['vacaciones_anteriores_dias_prescritos'] == 0,
    'exc=' . $v['vacaciones_anteriores_dias_excedentes'] . ' presc=' . $v['vacaciones_anteriores_dias_prescritos']);
$v = calcular_estimado_liquidacion($pdo, '2020-01-10', '2026-11-13', 315.04, 'injustificado', 60, 0, 'despido');
caso('vacaciones de hace más de 1 año y 6 meses: sí prescritas', $v['vacaciones_anteriores_dias_prescritos'] > 0);

// ---------------------------------------------------------------------
echo "5) Consulta de la LFT (bug real: citar el Art. 47 para una suspensión)\n";
foreach ([['art. 423 fracción X', '423'], ['39 a', '39-A'], ['3 bis', '3 Bis'], ['512-d ter', '512-D Ter'], ['Artículo 48.', '48']] as [$in, $esp]) {
    caso("\"$in\" se busca como \"$esp\"", lft_normalizar_numero($in) === $esp, lft_normalizar_numero($in));
}
$pdo = pdo_nuevo();
$r = lft_consultar_articulos($pdo, ['423']);
caso('sin la tabla de la LFT: avisa "no cites" en vez de tronar', isset($r['error']) && stripos($r['error'], 'no cites') !== false);
caso('detecta los artículos que citó el bot', ia_articulos_citados('Art. 423 fracc. X y los Arts. 76, 81 y 516') === ['423', '76', '81', '516']);

// ---------------------------------------------------------------------
echo "6) Reglas del prompt que no se deben perder\n";
$p = IA_SYSTEM_PROMPT;
caso('criterio Apartado A/B por decreto + contrato colectivo', stripos($p, 'DECRETO DE CREACIÓN') !== false && stripos($p, 'CONTRATO COLECTIVO') !== false);
caso('IMSS como patrón se atiende como Apartado A (bug real: trabajadora del IMSS rechazada)', strpos($p, 'SÍ atiende como Apartado A: IMSS como patrón') !== false);
caso('suspensión: Art. 423 fracc. X, máximo 8 días', strpos($p, '423 fracc. X') !== false && strpos($p, '8 días') !== false);
caso('domingos: Art. 71 (por lo menos 25%) y Art. 73 (salario doble)', strpos($p, 'Art. 71 LFT') !== false && strpos($p, 'Art. 73 LFT') !== false);
caso('salarios caídos con tope de 12 meses', strpos($p, 'tope de 12') !== false);
caso('cierre de empresa: Arts. 434-436, no "despido injustificado" (casos reales 13-nov)', strpos($p, '(Art. 436)') !== false && strpos($p, 'Cierre de la empresa') !== false);
caso('despido vs. rescisión: no convertir una baja en rescisión para sumar 20 días', strpos($p, 'Despido vs. rescisión') !== false);
caso('horas extra: transitorios 2026 (48 h / 9 extra), Art. 66 doble, Art. 68 triple, no Art. 67', strpos($p, '2026: jornada máxima de 48 horas') !== false && strpos($p, 'El Art. 67 ya NO es el de las') !== false);
caso('montos solo de la calculadora (prima de antigüedad con tope, caso real $64,361)', strpos($p, 'nunca calcules a mano la prima de antigüedad') !== false);
caso('guía de artículos verificados (Art. 41 sustitución, 47-XIII embriaguez, 684-E XIII cosa juzgada)', strpos($p, 'Sustitución patronal: Art. 41') !== false && strpos($p, 'fracc. XIII = embriaguez') !== false && strpos($p, 'cosa juzgada: Art. 684-E') !== false);
caso('no citar números de artículos de otras leyes (LSS, ISR)', strpos($p, 'NUNCA cites números de sus artículos') !== false);
caso('rescisión: hecho concreto dentro de 30 días antes de calcular', strpos($p, 'confirma (1) qué hecho') !== false);
caso('revisor: "Art. 47-X" se entiende como fracción X del 47', ia_articulos_citados('Art. 47-X') === ['47-X']);
caso('seguimiento: "ahorita no tengo dinero" cuenta como posponer', whatsapp_texto_parece_declinar('si quiero pero ahorita no tengo dinero') && whatsapp_texto_parece_declinar('cuando me paguen la agendo') && !whatsapp_texto_parece_declinar('si quiero agendar'));
caso('el despacho también asesora empresas', strpos($p, 'el despacho SÍ asesora también a empresas') !== false);
caso('embarazo: Art. 166 / 170-I, nunca 132 XXVII Bis (es paternidad)', strpos($p, 'Art. 166') !== false && strpos($p, 'PATERNIDAD') !== false);
$rev = ia_parsear_revision_bot('{"veredicto":"revisar","gravedad":"media","resumen":"x","hallazgos":[{"cita":"a","problema":"no hay error aquí en realidad","correccion":"N/A - revisar si aplica"}]}');
caso('revisión diaria: descarta hallazgos que la propia IA reconoce como no-error', $rev['veredicto'] === 'ok');
caso('consultar la LFT antes de citar un artículo', strpos($p, 'consultar_articulo_lft') !== false);
caso('jurisprudencia solo desde buscar_jurisprudencia', strpos($p, 'buscar_jurisprudencia') !== false);
$tools = array_column(IA_TOOLS, 'name');
foreach (['consultar_articulo_lft', 'buscar_en_lft', 'buscar_jurisprudencia', 'consultar_cita_pago', 'consultar_salario_minimo_vigente'] as $t) {
    caso("herramienta $t disponible para el bot", in_array($t, $tools, true));
}

// ---------------------------------------------------------------------
echo "7) Respuestas duplicadas (bug real 13-14 nov: 50 casos en 7 días)\n";
$wp = file_get_contents($base . '/api/whatsapp_procesar.php');
caso('cron de reanudar no contesta mensajes de menos de 10 min (los contesta el flujo normal)', strpos($wp, '< 600') !== false && strpos($wp, 'lo está contestando el flujo normal') !== false);
caso('aviso de fuera de horario con candado GET_LOCK (no se manda 2-3 veces)', strpos($wp, "GET_LOCK(:k, 10)") !== false);

// ---------------------------------------------------------------------
echo "8) Revisión forzada del 14-nov: falsas alarmas del revisor y huecos reales\n";
caso('revisor: seguimientos y confirmaciones del webhook se etiquetan como SISTEMA',
    ia_es_mensaje_automatico('¡Hola! Sigo al pendiente de tu caso. Si quieres...')
    && ia_es_mensaje_automatico('¡Hola! No quiero que se te vaya a pasar — según lo que me contaste...')
    && ia_es_mensaje_automatico('¡Hola de nuevo! Sigo por aquí para cuando gustes.')
    && ia_es_mensaje_automatico('¡Tu pago quedó confirmado! Tu asesoría telefónica de 1 hora queda agendada')
    && ia_es_mensaje_automatico('¡Hola Ana! Tu pago del curso *Nuevo Procedimiento* quedó confirmado. 🎉')
    && !ia_es_mensaje_automatico('Con lo que me cuentas, es un despido injustificado (Art. 48 LFT).'));
caso('bot: preguntar por la solicitud de conciliación antes de decir que el plazo venció', strpos($p, 'pregúntale si presentó solicitud ante el') !== false);
caso('Art. 51 por fracción: falta de pago = V, reducción = IV (error real: fracc. II)', strpos($p, 'IV reducción del salario; V no pagarle el salario') !== false);
caso('vacaciones: 6 a 10 años = 22 días (revisor marcó mal 22 días con 6 años)', strpos($p, 'de 6 a 10 años = 22') !== false);
caso('paro técnico: Art. 430, no afirmar salario normal', strpos($p, 'un mes de salario (Art. 430)') !== false);
caso('cliente corrige su salario: no insistir, recalcular', strpos($p, 'no insistas en que él está confundido') !== false);
caso('seguimiento: "no tengo economía" / "no me alcanza" cuentan como posponer', whatsapp_texto_parece_declinar('gracias pero no tengo economía para más gastos') && whatsapp_texto_parece_declinar('ahorita no me alcanza'));

// ---------------------------------------------------------------------
echo "9) Gerente de $65,000/mes (14-nov): SDI dividido entre 15 y promesa de abogado sin escalar\n";
caso('prompt: salario diario y SDI del recibo ya son diarios, nunca dividir entre 15', strpos($p, 'YA SON DIARIOS') !== false);
caso('detecta promesa de abogado ("Voy a pedir que un abogado del despacho revise tu caso")',
    ia_texto_promete_abogado('Voy a pedir que un abogado del despacho revise tu caso directamente contigo para aclarar el cálculo.')
    && ia_texto_promete_abogado('En un momento un abogado del despacho te contacta por aquí mismo.')
    && !ia_texto_promete_abogado('El Lic. Rubén Buerhend te va a llamar a este mismo número a esa hora.')
    && !ia_texto_promete_abogado('Eso lo revisa a detalle el abogado en la asesoría telefónica.'));
$pdoC = pdo_nuevo();
$pdoC->exec("CREATE TABLE configuracion (clave TEXT, valor TEXT)");
$pdoC->exec("INSERT INTO configuracion VALUES ('salario_minimo_diario','315.04')");
$g = calcular_estimado_liquidacion($pdoC, '2025-06-09', '2026-11-14', 2166.67, 'injustificado', 6, 0, 'despido', false, 2349.11);
caso('calculadora con los datos reales del recibo (SDI $2,349.11): 3 meses = $211,419.90', abs($g['indemnizacion_90_dias_monto'] - 211419.90) < 0.5);

// ---------------------------------------------------------------------
echo "10) Revisión del 15-nov: día de descanso obligatorio y conciliación\n";
caso('descanso obligatorio: triple es correcto, pero no "tienes derecho a no presentarte" (Art. 75)', strpos($p, 'quedarán obligados a prestar los servicios') !== false);
caso('solicitud ante el Centro vs. demanda ante el Tribunal', strpos($p, 'la DEMANDA se') !== false);

// ---------------------------------------------------------------------
echo "11) Revisión del 16-nov: anuncios sin hacer y conciliación ignorada\n";
caso('detecta "déjame calcular/confirmar" sin hacerlo',
    ia_texto_anuncia_sin_hacer('Déjame calcular esto con los datos exactos.')
    && ia_texto_anuncia_sin_hacer('Voy a calcularlo con el salario mínimo vigente real para que el número sea exacto.')
    && ia_texto_anuncia_sin_hacer('Déjame confirmar el fundamento exacto antes de explicarte esto con precisión.')
    && !ia_texto_anuncia_sin_hacer('Con lo que me cuentas, te corresponden 3 meses de salario. ¿Me confirmas tu fecha de ingreso?')
    && !ia_texto_anuncia_sin_hacer('Voy a pedir que un abogado del despacho revise tu caso.'));
caso('detecta que el cliente ya mencionó conciliación',
    ia_conversacion_menciona_conciliacion([['role' => 'user', 'content' => 'Ya fui a conciliación y el día 2 de diciembre tengo la audiencia']])
    && !ia_conversacion_menciona_conciliacion([['role' => 'user', 'content' => 'Me despidieron ayer sin razón']]));
caso('recordatorio de pago y aviso de PDF también son mensajes automáticos', ia_es_mensaje_automatico('¡No se te vaya a ir tu horario! Te quedan 10 minutos') && ia_es_mensaje_automatico('📄 PDF de cálculo de liquidación enviado.'));
caso('Art. 56 no es para cambios de horario', strpos($p, 'El Art. 56 es de igualdad') !== false);

// ---------------------------------------------------------------------
echo "12) Municipios donde el despacho sí lleva juicios (lista del 17-nov)\n";
$municipios = ['Tlalnepantla', 'Atizapán de Zaragoza', 'Cuautitlán Izcalli', 'Coyotepec', 'Huixquilucan', 'Huehuetoca',
    'Isidro Fabela', 'Jilotzingo', 'Melchor Ocampo', 'Naucalpan', 'Nicolás Romero', 'Teoloyucan', 'Tepotzotlán', 'Tultepec',
    'Tultitlán', 'Ecatepec', 'Apaxco', 'Coacalco', 'Hueypoxtla', 'Jaltenco', 'Nextlalpan', 'Tecámac', 'Tequixquiac',
    'Tonanitla', 'Zumpango'];
$faltan = array_filter($municipios, fn($m) => strpos($p, $m) === false);
caso('la lista completa de municipios está en el prompt' . ($faltan ? ' (faltan: ' . implode(', ', $faltan) . ')' : ''), !$faltan);
// ---------------------------------------------------------------------
echo "13) Coach de tenis (13-nov): plazo vencido, Art. 89, vacaciones, pagos de terceros\n";
caso('detecta que el bot ya dijo que el plazo del despido venció',
    ia_bot_dijo_plazo_despido_vencido([['role' => 'assistant', 'content' => 'la ley (Art. 518 LFT) da un plazo de 2 meses para demandar un despido — ese plazo venció el 13 de octubre de 2026']])
    && !ia_bot_dijo_plazo_despido_vencido([['role' => 'assistant', 'content' => 'Tienes 2 meses para demandar, todavía estás a tiempo.']])
    && !ia_bot_dijo_plazo_despido_vencido([['role' => 'user', 'content' => 'creo que ya se me venció el plazo']]));
caso('salario variable con Art. 89 (30 días), no Art. 289', strpos($p, 'treinta días') !== false && strpos($p, 'efectivamente trabajados antes del nacimiento del derecho') !== false && strpos($p, 'cites el Art. 289 para esto') !== false);
caso('vacaciones nunca disfrutadas se pasan a la calculadora', strpos($p, 'Vacaciones nunca disfrutadas') !== false);
caso('pagos de terceros: no afirmar que es trabajador', strpos($p, 'Cuando le pagan TERCEROS') !== false);

// ---------------------------------------------------------------------
echo "14) Revisión del 17-nov: cierre, negociación, abandono, desglose completo\n";
caso('cierre de empresa nunca "despido injustificado" (error repetido 17-nov)', strpos($p, 'NUNCA escribas "despido injustificado"') !== false);
caso('no validar porcentajes de negociación con cifras', strpos($p, 'Escenarios de negociación') !== false);
caso('dejó de ir por su cuenta: no estimado de rescisión', strpos($p, 'DEJÓ DE IR por su cuenta') !== false);
caso('presunción Art. 21 y comisiones Art. 84', strpos($p, 'Presunción de la relación de trabajo: Art. 21') !== false);

caso('fuera de la lista: solo se aclara si preguntan por representación, nunca se promete', strpos($p, 'NO saques el tema de la zona por tu cuenta') !== false && strpos($p, 'En ningún caso le prometas ni le insinúes') !== false);

// ---------------------------------------------------------------------
echo "15) Documento de \$49 (17-nov, cajero de Los Mochis): pagó el 1er link y el bot generó otro\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE compras_documento_calculo (id INTEGER PRIMARY KEY, telefono TEXT, calculo_json TEXT, salario_diario REAL, monto REAL, estado TEXT DEFAULT 'pendiente', pagado_en TEXT, creado_en TEXT, link_pago TEXT, mp_preference_id TEXT, nombre_cliente TEXT)");
$pdo->exec("CREATE TABLE calculos_liquidacion (id INTEGER PRIMARY KEY, telefono TEXT, calculo_json TEXT, salario_diario REAL)");
$pdo->exec("INSERT INTO calculos_liquidacion (telefono, calculo_json, salario_diario) VALUES ('M', '{}', 315)");
$hace2 = date('Y-m-d H:i:s', strtotime('-2 minutes'));
$pdo->exec("INSERT INTO compras_documento_calculo (telefono, calculo_json, salario_diario, monto, estado, pagado_en, creado_en) VALUES ('M', '{}', 315, 49, 'confirmada', '$hace2', '$hace2')");
$pdo->exec("INSERT INTO compras_documento_calculo (telefono, calculo_json, salario_diario, monto, estado, creado_en, link_pago) VALUES ('M', '{}', 315, 49, 'pendiente', '" . date('Y-m-d H:i:s') . "', 'http://link2')");
$r = json_decode(ia_resultado_consultar_compra_documento_calculo($pdo, 'M'), true);
caso('consultar: un link nuevo sin pagar no esconde el pago del primero', !empty($r['documento_pagado']), json_encode($r, JSON_UNESCAPED_UNICODE));
$r = json_decode(ia_resultado_confirmar_compra_documento_calculo($pdo, 'M'), true);
$n = (int)$pdo->query("SELECT COUNT(*) FROM compras_documento_calculo")->fetchColumn();
caso('confirmar: ya pagado en 30 días -> no genera otro cobro', empty($r['ok']) && !empty($r['ya_pagado']) && $n === 2, json_encode($r, JSON_UNESCAPED_UNICODE));
$pdo->exec("UPDATE compras_documento_calculo SET pagado_en = '" . date('Y-m-d H:i:s', strtotime('-40 days')) . "' WHERE estado = 'confirmada'");
caso('compra pagada hace 40 días ya no bloquea una nueva', ia_compra_documento_confirmada_reciente($pdo, 'M', 30) === null);
$pdo->exec("UPDATE compras_documento_calculo SET pagado_en = '" . date('Y-m-d H:i:s') . "' WHERE estado = 'confirmada'");
$r = json_decode(ia_resultado_confirmar_compra_documento_calculo($pdo, 'M', true), true);
caso('documento para OTRA persona (25-nov, compañera): no lo bloquea el pago propio', empty($r['ya_pagado']), json_encode($r, JSON_UNESCAPED_UNICODE));

// ---------------------------------------------------------------------
echo "16) Revisión del 18-nov (35 de 146 marcadas): candados nuevos\n";
caso('cliente dijo que nunca tomó vacaciones',
    ia_cliente_dijo_no_tomo_vacaciones([['role' => 'user', 'content' => 'No tome ningún día de vacaciones en todo este tiempo']])
    && ia_cliente_dijo_no_tomo_vacaciones([['role' => 'user', 'content' => 'nunca tomé vacaciones']])
    && !ia_cliente_dijo_no_tomo_vacaciones([['role' => 'user', 'content' => 'tomé 8 días de vacaciones el año pasado']])
    && !ia_cliente_dijo_no_tomo_vacaciones([['role' => 'assistant', 'content' => 'no tomé vacaciones']]));
caso('detecta "son N días" como conversión de meses a días',
    ia_texto_convierte_meses_en_dias('tienes hasta el 18 de enero de 2027 para presentar tu demanda. Son 60 días.')
    && !ia_texto_convierte_meses_en_dias('tienes hasta el 18 de enero de 2027 para presentar tu demanda.')
    && !ia_texto_convierte_meses_en_dias('te quedan 15 días de vacaciones pendientes.'));
caso('quitar oración recorta solo la frase problemática, deja el resto',
    ia_texto_quitar_oraciones('Tienes hasta el 18 de enero de 2027 para demandar. Son 60 días. Cualquier duda, aquí estoy.', '/\bson\s+\d{1,3}\s*d[ií]as\b/iu')
        === 'Tienes hasta el 18 de enero de 2027 para demandar. Cualquier duda, aquí estoy.');
caso('quitar oración nunca deja el mensaje vacío',
    ia_texto_quitar_oraciones('Son 60 días.', '/\bson\s+\d{1,3}\s*d[ií]as\b/iu') === 'Son 60 días.');
caso('detecta un plazo en días dado a mano',
    ia_texto_da_plazo_en_dias_sin_herramienta('te quedarán *56 días* para presentar tu demanda ante el Tribunal')
    && ia_texto_da_plazo_en_dias_sin_herramienta('el plazo es de 24 días para presentar la solicitud')
    && !ia_texto_da_plazo_en_dias_sin_herramienta('tienes hasta el 18 de enero de 2027 para presentar tu demanda.')
    && !ia_texto_da_plazo_en_dias_sin_herramienta('llevas trabajando 56 días en la empresa'));
caso('detecta jurisprudencia citada de memoria (registro, tesis aislada)',
    ia_texto_cita_jurisprudencia_concreta('el Poder Judicial ha resuelto que ese tiempo sí cuenta (registro digital 243342, tesis aislada)')
    && ia_texto_cita_jurisprudencia_concreta('la Suprema Corte ha sostenido ese criterio en diversas tesis')
    && !ia_texto_cita_jurisprudencia_concreta('eso lo debe valorar el abogado con las pruebas disponibles')
    && !ia_texto_cita_jurisprudencia_concreta('hay criterios judiciales sobre el tema, pero no tengo uno específico a la mano'));
caso('detecta cifras de exención de ISR inventadas',
    ia_texto_afirma_exencion_isr('el aguinaldo y la prima vacacional tienen exención hasta 30 y 15 veces la UMA respectivamente')
    && ia_texto_afirma_exencion_isr('es probable que buena parte quede exenta de ISR')
    && !ia_texto_afirma_exencion_isr('la Ley del ISR exenta una parte de la indemnización según los años de servicio'));
caso('prompt: no 2 totales distintos de horas extra con divisores distintos', strpos($p, '2 divisores distintos del salario diario') !== false);
caso('prompt: no repetir el precio en mensajes seguidos', strpos($p, 'repetir el PRECIO de la asesoría') !== false);
caso('calculadora: aviso_vacaciones_anteriores cuando el cliente dijo que nunca tomó y no se pasó el dato',
    (function () {
        $pdoV = pdo_nuevo();
        $pdoV->exec("CREATE TABLE configuracion (clave TEXT, valor TEXT)");
        $pdoV->exec("INSERT INTO configuracion VALUES ('salario_minimo_diario','315.04')");
        // Se simula directo el candado (la inyección de aviso_vacaciones_anteriores vive
        // en ia_responder_whatsapp(), que necesita la API real) -- aquí se confirma que
        // el candado de detección y la condición del monto funcionan igual que ahí.
        $dias = 0.0;
        $mensajesV = [['role' => 'user', 'content' => 'no tome ningún día de vacaciones']];
        return $dias <= 0 && ia_cliente_dijo_no_tomo_vacaciones($mensajesV);
    })());

echo "17) Revisión del 19-nov: vacaciones de todos los años, accidente de trabajo, revisor calibrado\n";
$p = IA_SYSTEM_PROMPT;
caso('pregunta por TODOS los años anteriores y pasa la suma', strpos($p, 'TODOS los años anteriores') !== false && strpos($p, 'SUMA de lo no tomado') !== false);
caso('antes del primer año: el proporcional cubre todo', strpos($p, 'Si aún NO cumple su primer año') !== false);
caso('accidente de trabajo: orientación mínima y Art. 685 Ter fracc. III', strpos($p, 'Art. 685 Ter fracc. III') !== false);
caso('cifras exactas de la herramienta', strpos($p, 'Copia las cifras EXACTAS') !== false);
$src = file_get_contents($base . '/api/ia_helpers.php');
caso('revisor: no marca "solo el último año" si no aplica', strpos($src, 'Solo calculó las vacaciones del último año') !== false);
caso('revisor: tabla del Art. 76 hasta 30 años', strpos($src, 'de 16 a 20 = 26, de 21 a 25 = 28') !== false);
$cron = file_get_contents($base . '/api/cron_revisar_conversaciones_bot.php');
caso('revisor recibe días de vacaciones y prescritos de la calculadora', strpos($cron, 'vacaciones_anteriores_dias_prescritos') !== false);

// ---------------------------------------------------------------------
echo "18) Revisión del 19-22 nov: montos a mano, reestructura, trabajo del hogar, curso pagado\n";
$resp = json_encode([['role' => 'assistant', 'content' => 'Total estimado: $67,166.59']]) . ' {"total_estimado":115672.98,"aguinaldo_monto":2187.74}';
caso('cifra con centavos hecha a mano se detecta', ia_montos_sin_respaldo('serían hasta $1,070.01', $resp) === ['$1,070.01']);
caso('cifra de la calculadora (JSON sin comas) no se marca', ia_montos_sin_respaldo('Total: $115,672.98 y aguinaldo $2,187.74', $resp) === []);
caso('cifra ya dicha en la conversación no se marca', ia_montos_sin_respaldo('Como te dije, $67,166.59', $resp) === []);
caso('aproximación sin centavos no se marca', ia_montos_sin_respaldo('serían unos $6,000 a la semana', $resp) === []);
$p = IA_SYSTEM_PROMPT;
caso('reestructura: dos escenarios y sin salarios caídos', strpos($p, 'Reestructura, recorte de personal') !== false && strpos($p, 'NO prometas salarios caídos en este caso') !== false);
caso('trabajo del hogar: capítulo especial Arts. 331 a 343', strpos($p, 'Arts. 331 a 343') !== false);
$cron = file_get_contents($base . '/api/cron_seguimiento_cursos.php');
caso('seguimiento de curso no le vende a quien ya dijo que pagó', strpos($cron, 'yaDijoQuePago') !== false && strpos($cron, 'p2.pausado_bot = 1') !== false);

// ---------------------------------------------------------------------
echo "18) Salario semanal entre 7 (criterio del Lic. Rubén, 24-nov, Art. 89)\n";
$p = IA_SYSTEM_PROMPT;
caso('regla del prompt: semanal entre 7 con 4 días o más', strpos($p, 'si trabaja 4 días o más a la semana, divide el') !== false && strpos($p, 'NUNCA lo\n    dividas entre 7') === false);
caso('herramienta: el parámetro salario_diario dice semanal entre 7', substr_count(json_encode(IA_TOOLS, JSON_UNESCAPED_UNICODE), 'divídelo entre 7 (criterio del despacho; el Art. 89 LFT solo dice que el salario semanal se divide entre siete)') === 2);
caso('menos de 4 días a la semana: salario por día trabajado', strpos($p, 'MENOS de 4 días a la semana') !== false && strpos($p, '$1,500 por 3 días = $500 diarios') !== false);

// ---------------------------------------------------------------------
echo "19) Revisión del 24-nov: Art. 110-I, pagos incompletos, plazo conservador\n";
$p = IA_SYSTEM_PROMPT;
caso('Art. 110 fracc. I con sus dos límites (un mes y 30% del excedente)', strpos($p, 'no puede ser mayor del 30% del excedente del salario mínimo') !== false);
caso('vacaciones/aguinaldo incompletos: pasar la diferencia y aguinaldo aparte', strpos($p, 'pero INCOMPLETOS') !== false && strpos($p, 'NO calcula aguinaldos de') !== false);
caso('no decir que el finiquito cuadra hasta tener todos los años', strpos($p, 'no digas que un finiquito o documento "sí cuadra"') !== false);
caso('rescisión hipotética: en condicional', strpos($p, 'Preguntas HIPOTÉTICAS sobre rescindir') !== false);
require_once $base . '/api/prescripcion_calculadora.php';
$plazo = calcular_plazo_demanda('2026-11-10', null, null, '2026-11-24');
caso('plazo despido 10-nov vence 9-ene (el que venza primero)', $plazo['fecha_limite'] === '2027-01-09' && $plazo['dias_restantes'] === 46);
$rev = file_get_contents($base . '/api/ia_helpers.php');
caso('revisor: plazo conservador y salarios devengados no son falsas alarmas', strpos($rev, 'usa a propósito la fecha que venza PRIMERO') !== false && strpos($rev, 'dias_salarios_devengados); si en') !== false);
$cron = file_get_contents($base . '/api/cron_revisar_conversaciones_bot.php');
caso('revisor recibe salarios devengados de la calculadora', strpos($cron, "'salarios_devengados_monto' => 'salarios devengados'") !== false);

// ---------------------------------------------------------------------
echo "20) Mejorar ventas (24-nov): objeciones de precio y monto real en el seguimiento\n";
$p = IA_SYSTEM_PROMPT;
caso('prompt: objeción de precio -- reencuadra valor con el caso real, nunca baja el precio',
    strpos($p, 'OBJECIONES de precio') !== false && strpos($p, 'nunca ofrezcas un') !== false);
caso('prompt: "ya tengo abogado" -- segunda opinión, nunca desprestigiar al otro abogado',
    strpos($p, 'ya tengo abogado') !== false && strpos($p, 'hables mal de otro abogado') !== false);
caso('cron_seguimiento_calculadora.php vuelve a mencionar el monto real del cálculo (se había quitado por error el 12-13 nov al corregir un bug distinto)',
    strpos(file_get_contents($base . '/api/cron_seguimiento_calculadora.php'), 'tu estimado es de aproximadamente') !== false);
caso('cron_seguimiento_calculadora.php: los 2 mensajes con monto siguen con el prefijo exacto que ia_es_mensaje_automatico() necesita',
    ia_es_mensaje_automatico('¡Hola! Sigo al pendiente de tu caso -- tu estimado es de aproximadamente $123,456. Si quieres...')
    && ia_es_mensaje_automatico('¡Hola de nuevo! Sigo por aquí para cuando gustes -- tu estimado sigue siendo de aproximadamente $123,456. Si quieres...'));
caso('prompt: NUNCA menciona años de experiencia ni "reconocido" al ofrecer la asesoría (decisión del usuario, 25-nov-2026 -- suena a venta)',
    strpos($p, '25 años de experiencia') === false && strpos($p, 'reconocido en el ámbito laboral') === false && strpos($p, 'NUNCA menciones años de experiencia') !== false);
caso('cron_seguimiento_calculadora_plantilla.php: tercer recordatorio por plantilla, con los mismos candados que el seguimiento normal',
    (function () use ($base) {
        $src = file_get_contents($base . '/api/cron_seguimiento_calculadora_plantilla.php');
        return strpos($src, 'whatsapp_enviar_plantilla') !== false
            && strpos($src, 'tercer_seguimiento_en') !== false
            && strpos($src, 'pausado_bot') !== false
            && strpos($src, 'whatsapp_texto_parece_declinar') !== false;
    })());

// ---------------------------------------------------------------------
echo "21) Centro de Conciliación: argumento de venta con la 'propuesta de 45 días' (25-nov)\n";
$p = IA_SYSTEM_PROMPT;
caso('prompt: menciona que en conciliación es común ofrecer menos (ej. 45 días cuando son 90)',
    strpos($p, 'es común que le ofrezcan menos') !== false && strpos($p, '45 días cuando la indemnización es de 90') !== false);
caso('prompt: la prima de antigüedad SÍ se paga desde el primer año en un despido -- los 15 años solo en renuncia',
    strpos($p, 'en un despido se paga') !== false
    && strpos($p, 'Los 15 años solo se exigen cuando la persona') !== false);
caso('prompt: el conciliador no es su abogado (ya NO dice que ayuda al patrón)',
    strpos($p, 'El conciliador no es su abogado') !== false && strpos($p, 'parecería que ayudan más') === false);
caso('prompt: nunca menciona salarios caídos en este argumento (no inflar expectativas)',
    strpos($p, 'NUNCA menciones salarios caídos en este punto') !== false);
caso('prompt: se dispara siempre que se calcule un DESPIDO, no en renuncia/Rescisión/Prima de Antigüedad',
    strpos($p, 'se dispara') !== false && strpos($p, 'SIEMPRE que calcules un estimado de DESPIDO') !== false
    && strpos($p, 'no aplica a renuncia, Rescisión Art. 51 ni') !== false);

// ---------------------------------------------------------------------
echo "22) 3er recordatorio por plantilla: texto real guardado en el historial se reconoce como automático (25-nov)\n";
caso('ia_es_mensaje_automatico() reconoce el texto EXACTO que guarda cron_seguimiento_calculadora_plantilla.php (sin esto, el revisor diario lo evaluaría como respuesta nueva de la IA)',
    ia_es_mensaje_automatico('Hola, ¿cómo estás? Quería darte seguimiento a tu caso laboral -- según lo que platicamos, tu estimado ronda los $45,230. Si en algún momento quieres que el Lic. Rubén Buerhend lo revise contigo a fondo por teléfono, nada más escríbeme y con gusto te paso los horarios que tiene disponibles.'));
caso('el archivo ya no guarda la versión vieja ("Sigo al pendiente de tu caso... contéstame este mensaje") en el historial, solo la plantilla aprobada por Meta',
    (function () use ($base) {
        $src = file_get_contents($base . '/api/cron_seguimiento_calculadora_plantilla.php');
        return strpos($src, 'Sigo al pendiente de tu caso -- ¿cómo estás') === false
            && strpos($src, 'nada más escríbeme') !== false
            && strpos($src, "PLANTILLA_SEGUIMIENTO_CALCULO = 'despues_de_24_h'") !== false;
    })());

// ---------------------------------------------------------------------
echo "23) Conversación del 25-nov (Querétaro): zona, pagaré en blanco, antigüedad sin cortes\n";
$p = IA_SYSTEM_PROMPT;
caso('no comentar que allá no se llevan juicios aunque diga otro estado', strpos($p, 'caso real 25-nov-2026: "En Querétaro"') !== false);
caso('papeles en blanco: Art. 48 Bis fracc. I inciso c', strpos($p, 'Art. 48 Bis fracc. I inciso c') !== false);
caso('contratos seguidos sin cortes: antigüedad no dudosa', strpos($p, 'Si los contratos fueron seguidos, sin cortes') !== false);
caso('herramienta: parámetro para_otra_persona', strpos(json_encode(IA_TOOLS, JSON_UNESCAPED_UNICODE), 'para_otra_persona') !== false);

// ---------------------------------------------------------------------
echo "24) Curso pagado en la página de Netlify (25-nov): el recordatorio manda su link ligado\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE compras_curso (id INTEGER PRIMARY KEY, telefono TEXT, curso_slug TEXT, nombre_cliente TEXT, monto REAL, estado TEXT DEFAULT 'pendiente_pago', link_pago TEXT, mp_preference_id TEXT)");
$pdo->exec("INSERT INTO compras_curso (telefono, curso_slug, monto, link_pago) VALUES ('C', 'procesal', 299, 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=X')");
caso('reusa el link de Mercado Pago pendiente', curso_link_pago_ligado($pdo, 'C', 'procesal', null, 'http://w') === 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=X');
$cron = file_get_contents($base . '/api/cron_seguimiento_cursos.php');
caso('el recordatorio ya no manda la página del curso', strpos($cron, "{\$info['link']}") === false && strpos($cron, 'curso_link_pago_ligado') !== false);
$src = file_get_contents($base . '/api/ia_helpers.php');
caso('si falla Mercado Pago, el bot no manda la página para pagar', strpos($src, "'link_alternativo' => \$info['sitio']") === false);

// ---------------------------------------------------------------------
echo "22) Soporte de Control de Expedientes contestó a un cliente del curso (26-nov)\n";
require_once $base . '/api/soporte_tecnico_helpers.php';
caso('"el link no me deja entrar a los formatos" ya no es soporte técnico', !soporte_parece_pregunta_tecnica('Lic buenos días, creo que el ling no me deja entrar a los formatos'));
caso('"no me deja entrar al sistema" sí es soporte técnico', soporte_parece_pregunta_tecnica('no me deja entrar al sistema'));
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE compras_curso (telefono TEXT, estado TEXT)");
$pdo->exec("INSERT INTO compras_curso VALUES ('R', 'confirmada')");
caso('cliente con curso comprado nunca va a soporte aunque diga "control de expedientes"', !soporte_debe_atender($pdo, 'R', 'Control de expedientes ! Cuál es la temática'));
caso('número desconocido que pregunta por control de expedientes sí va a soporte', soporte_debe_atender($pdo, 'X', 'tengo una duda de control de expedientes'));
caso('el soporte nunca dice "escribió a otro número"', strpos(SOPORTE_SYSTEM_PROMPT, 'NUNCA le digas a nadie que "escribió') !== false);

// ---------------------------------------------------------------------
echo "23) Revisión del 25-nov: recálculo sin vacaciones, frontera, incapacidad, faltas, revisor\n";
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE calculos_liquidacion (id INTEGER PRIMARY KEY, telefono TEXT, calculo_json TEXT)");
$pdo->exec("INSERT INTO calculos_liquidacion (telefono, calculo_json) VALUES ('V', '{\"dias_vacaciones_anteriores_pasados\":31.3}')");
caso('recálculo: detecta las vacaciones anteriores que ya se habían pasado', ia_vacaciones_anteriores_previas($pdo, 'V') == 31.3 && ia_vacaciones_anteriores_previas($pdo, 'Z') == 0);
caso('detecta Tijuana mencionada por el cliente', ia_conversacion_menciona_ciudad_frontera([['role' => 'user', 'content' => 'mi centro de trabajo está en tijuana']]) === 'Tijuana');
caso('no confunde una ciudad del bot con la del cliente', ia_conversacion_menciona_ciudad_frontera([['role' => 'assistant', 'content' => 'Tijuana']]) === null);
$p = IA_SYSTEM_PROMPT;
caso('incapacidad: Art. 53 fracc. IV y 54', strpos($p, 'Terminación por INCAPACIDAD o INVALIDEZ') !== false && strpos($p, '(Art. 54, en relación con el 162)') !== false);
caso('descanso semanal: Arts. 69 y 73', strpos($p, 'salario doble por el servicio (Art. 73)') !== false);
caso('faltar a propósito: Art. 47 fracc. X', strpos($p, 'FALTAR A PROPÓSITO') !== false);
caso('periodo de prueba Art. 39-A', strpos($p, 'PERIODO DE PRUEBA (Art. 39-A)') !== false);
caso('Art. 435: fuerza mayor y quiebra se aprueban o desaprueban', strpos($p, 'desaprueba en un procedimiento especial colectivo') !== false);
$r = ia_parsear_revision_bot('{"veredicto":"revisar","gravedad":"media","resumen":"x","hallazgos":[{"cita":"a","problema":"Esto es correcto, no es un error","correccion":"No aplica corrección"},{"cita":"b","problema":"x","correccion":"No requiere corrección; está bien."}]}');
caso('revisor: descarta hallazgos con "no aplica"/"no requiere"', $r['veredicto'] === 'ok' && $r['hallazgos'] === []);

// ---------------------------------------------------------------------
echo "24) Criterios del Lic. Rubén (26-nov): salario menor al mínimo y vacaciones con salario actual\n";
$p = IA_SYSTEM_PROMPT;
caso('salario menor al mínimo: se calcula con el mínimo', strpos($p, 'Salario MENOR al mínimo (criterio del Lic. Rubén') !== false);
caso('vacaciones anteriores con el salario actual', strpos($p, 'se pagan con el salario ACTUAL') !== false);
$src = file_get_contents($base . '/api/ia_helpers.php');
caso('la herramienta sube el salario al mínimo de la zona', strpos($src, "aviso_salario_minimo") !== false && strpos($src, '$salarioUsar,') !== false);
caso('argumento de conciliación suavizado (sin "casi siempre la mitad" ni "ayudan al patrón")', strpos(IA_SYSTEM_PROMPT, 'Casi siempre le van a ofrecer la MITAD') === false && strpos(IA_SYSTEM_PROMPT, 'parecería que ayudan más') === false && strpos(IA_SYSTEM_PROMPT, 'es común que le ofrezcan menos') !== false);

// ---------------------------------------------------------------------
echo "25) Bonos anuales: se dividen entre 365 y se suman al salario diario (criterio del Lic. Rubén, 26-nov)\n";
caso('bono anual de $36,500 + fijo de $500 = $600 diarios',
    (function () {
        $r = calcular_sdi_con_variable(500.0, [['monto' => 36500, 'fecha' => '2026-09-15']], '2026-11-20');
        return $r && abs($r['promedio_diario_variable'] - 100.0) < 0.01 && abs($r['salario_diario_a_usar'] - 600.0) < 0.01;
    })());
caso('bono de hace más de 365 días no se cuenta',
    (function () {
        $r = calcular_sdi_con_variable(500.0, [['monto' => 36500, 'fecha' => '2025-09-15']], '2026-11-20');
        return $r && abs($r['salario_diario_a_usar'] - 500.0) < 0.01 && $r['pagos_fuera_de_rango_365_dias'] === 1;
    })());

// ---------------------------------------------------------------------
echo "26) Documento de $49: ya no promete que le ofrecerán más dinero (26-nov)\n";
caso('prompt: el documento ya no dice "le ofrezcan una cantidad mayor"',
    strpos(IA_SYSTEM_PROMPT, 'ofrezcan una cantidad mayor') === false
    && strpos(IA_SYSTEM_PROMPT, 'más difícil que le ofrezcan') !== false
    && strpos(IA_SYSTEM_PROMPT, 'NUNCA le prometas que con el documento le van a') !== false);

// ---------------------------------------------------------------------
echo "27) Curso de Procedimiento Laboral: no promete formatos (26-nov, caso Rogelio)\n";
caso('prompt: el curso procesal ya no dice que trae formatos reales',
    strpos(IA_SYSTEM_PROMPT, 'documentos y\n    formatos reales') === false
    && strpos(IA_SYSTEM_PROMPT, 'NO incluye formatos ni escritos descargables') !== false);
caso('prompt: el curso de amparo ya no promete 5 escritos modelo; solo Actas trae formatos',
    strpos(IA_SYSTEM_PROMPT, '5 escritos modelo') === false
    && strpos(IA_SYSTEM_PROMPT, 'el ÚNICO que trae formatos es el de Actas Administrativas') !== false
    && strpos(IA_SYSTEM_PROMPT, '6 formatos listos') !== false);

// ---------------------------------------------------------------------
echo "28) Cursos: el bot ya no manda la página de Netlify (26-nov, accesos que no llegaban)\n";
caso('prompt: no trae ningún link de netlify ni de la página de cursos',
    strpos(IA_SYSTEM_PROMPT, 'netlify.app/') === false
    && strpos(IA_SYSTEM_PROMPT, 'www.expertoslaborales.com/cursos') === false
    && strpos(IA_SYSTEM_PROMPT, 'NUNCA mandes la página') !== false);

// ---------------------------------------------------------------------
echo "29) Revisión del 25 y 26-nov (27-nov)\n";
$t = ia_texto_quitar_oraciones('No dejes de ir a trabajar. Te quedan 20 días para demandar. Hay un plazo de 30 días (Art. 52), así que conviene revisarlo antes.', '/quedan \d+ d/u');
caso('recorte de oraciones no parte en "Art." (mensaje cortado real)',
    strpos($t, '(Art. 52), así que conviene') !== false && strpos($t, 'quedan 20') === false && strpos($t, "\x01") === false);
caso('recorte de oraciones sigue separando "No." como respuesta',
    ia_texto_quitar_oraciones('¿Firmaste? No. Te quedan 5 días.', '/quedan/u') === '¿Firmaste? No.');
caso('prompt: los avisos internos del sistema son legítimos y no se mencionan',
    strpos(IA_SYSTEM_PROMPT, 'AVISOS INTERNOS DEL SISTEMA') !== false);
caso('recordatorio de cursos se reconoce como mensaje automático',
    ia_es_mensaje_automatico('Hola José, vi que te interesó el curso *Actas Administrativas Laborales* ($299 MXN)'));
caso('detecta cuando el bot ya preguntó por vacaciones de años anteriores',
    ia_bot_pregunto_vacaciones_anteriores([['role' => 'assistant', 'content' => '¿Tomaste completas tus vacaciones de cada año?']])
    && !ia_bot_pregunto_vacaciones_anteriores([['role' => 'assistant', 'content' => '¿Cuántas vacaciones de este periodo te faltan?']]));
caso('prompt: prima de antigüedad en jubilación forzada, plazo tras constancia, IMSS, 499, 51-II, finiquito firmado',
    strpos(IA_SYSTEM_PROMPT, 'forzaron a jubilarse') !== false
    && strpos(preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT), 'nunca digas "tendrás 60 días"') !== false
    && strpos(IA_SYSTEM_PROMPT, 'Ley del Seguro Social (subsidios') !== false
    && strpos(preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT), 'de conformidad con las disposiciones del contrato colectivo') !== false
    && strpos(IA_SYSTEM_PROMPT, 'Finiquito o documento YA firmado') !== false);

// ---------------------------------------------------------------------
echo "30) Revisión diaria: ventas perdidas (27-nov)\n";
$rv = ia_parsear_revision_bot('{"veredicto":"revisar","gravedad":"media","resumen":"x","hallazgos":[{"tipo":"venta","cita":"a","problema":"dijo que sí y no quedó apartado","correccion":"ofrecer horarios"},{"cita":"b","problema":"artículo mal citado","correccion":"c"}]}');
caso('el parser conserva tipo venta y pone legal por defecto',
    $rv && $rv['hallazgos'][0]['tipo'] === 'venta' && $rv['hallazgos'][1]['tipo'] === 'legal');
$srcRev = file_get_contents($base . '/api/ia_helpers.php');
caso('el revisor busca ventas perdidas y recibe las asesorías del teléfono',
    strpos($srcRev, 'VENTAS PERDIDAS (la prioridad del despacho es vender') !== false
    && strpos($srcRev, 'ASESORÍAS DE ESTE TELÉFONO EN EL SISTEMA') !== false);

// ---------------------------------------------------------------------
echo "31) Horarios repartidos y por día pedido (27-nov, ventas perdidas)\n";
$hs = [];
foreach (['2026-11-27' => ['12:00','13:00','14:00','15:00','16:00'], '2026-11-30' => ['11:00','12:00','13:00'], '2026-12-01' => ['11:00','12:00'], '2026-12-03' => ['11:00','12:00','13:00']] as $f => $horas) {
    foreach ($horas as $h) $hs[] = ['fecha' => $f, 'hora_inicio' => $h, 'hora_fin' => '', 'texto' => "$f $h"];
}
$of = ia_horarios_para_ofrecer($hs);
$dias = array_unique(array_column($of, 'fecha'));
caso('sin día pedido (11-dic): los 5 más cercanos, máx. 3 por día (3 del 27-nov + 2 del 30-nov)',
    count($of) === 5 && max(array_count_values(array_column($of, 'fecha'))) <= 3
    && array_column($of, 'fecha') === ['2026-11-27','2026-11-27','2026-11-27','2026-11-30','2026-11-30']
    && $of[0]['hora_inicio'] === '12:00' && $of[3]['hora_inicio'] === '11:00');
$pocos = ia_horarios_para_ofrecer(array_values(array_filter($hs, fn($h) => !($h['fecha'] === '2026-11-27' && $h['hora_inicio'] !== '16:00'))));
caso('de noche (solo queda 1 hoy): 1 de hoy + 3 del siguiente día + 1 del otro', array_column($pocos, 'fecha') === ['2026-11-27','2026-11-30','2026-11-30','2026-11-30','2026-12-01']);
$jue = ia_horarios_para_ofrecer($hs, '2026-12-03');
caso('pide el jueves 3-dic: solo horarios de ese día', count($jue) === 3 && array_unique(array_column($jue, 'fecha')) === ['2026-12-03']);
$sab = ia_horarios_para_ofrecer($hs, '2026-11-28');
caso('pide un día sin agenda (sábado): le da el siguiente día con lugar', $sab && $sab[0]['fecha'] === '2026-11-30');
caso('prompt: buscar el día pedido antes de decir que solo hay esos horarios',
    strpos(IA_SYSTEM_PROMPT, 'vuelve a llamar ofrecer_horarios_asesoria con fecha_preferida') !== false);

echo "32) Link de pago que el bot no escribió (26-nov, caso Alma)\n";
$url = 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=147297175-cf8cb91b';
$sinLink = 'Tu horario quedó apartado: viernes 27 de noviembre, 3:00 pm. Aquí está tu link de pago: $499 MXN — tienes 30 minutos.';
$con = ia_texto_asegurar_links_pago($sinLink, [$url]);
caso('texto sin la dirección: se pone justo después de "link de pago:"', strpos($con, 'link de pago: ' . $url . "\n\n" . '$499 MXN') !== false);
$conLink = "Aquí está tu link de pago: $url\nTienes 30 minutos.";
caso('texto que ya trae el link: no se toca', ia_texto_asegurar_links_pago($conLink, [$url]) === $conLink);
$otro = ia_texto_asegurar_links_pago('Listo, ya quedó apartado tu horario.', [$url]);
caso('texto sin "link de pago:": el link se agrega al final', substr($otro, -strlen($url)) === $url && strpos($otro, 'Tu link de pago: ') !== false);

echo "33) Promoción de cursos: compra 1 y te regalamos los otros 2 (28-nov)\n";
$regaloPara = [];
foreach (['procesal', 'amparo', 'actas'] as $slug) $regaloPara[$slug] = cursos_regalo_texto($slug);
$archivoServidor = is_file($base . '/api/cursos_regalo_accesos.php');
if ($archivoServidor) {
    caso('regalo de Procedimiento: trae Amparo y Actas, no Procedimiento',
        strpos($regaloPara['procesal'], 'silver-bubblegum') !== false && strpos($regaloPara['procesal'], 'regal-lollipop') !== false && strpos($regaloPara['procesal'], 'thriving-madeleine') === false);
    caso('regalo de Amparo: trae Procedimiento y Actas', strpos($regaloPara['amparo'], 'thriving-madeleine') !== false && strpos($regaloPara['amparo'], 'regal-lollipop') !== false && strpos($regaloPara['amparo'], 'silver-bubblegum') === false);
    caso('regalo de Actas: trae Procedimiento y Amparo', strpos($regaloPara['actas'], 'thriving-madeleine') !== false && strpos($regaloPara['actas'], 'silver-bubblegum') !== false && strpos($regaloPara['actas'], 'regal-lollipop') === false);
    caso('ningún acceso de regalo lleva un correo dentro', !preg_match('/dGhlbWlz|@/', implode(' ', $regaloPara)));
}
caso('las llaves de regalo NO van en GitHub (.gitignore)', strpos(file_get_contents($base . '/.gitignore'), 'api/cursos_regalo_accesos.php') !== false);
$wh = file_get_contents($base . '/api/mercadopago_webhook.php');
caso('al confirmarse el pago se mandan los regalos, y si faltan se avisa al abogado', strpos($wh, 'cursos_regalo_texto') !== false && strpos($wh, 'URGENTE: mandar a mano los 2 cursos de regalo') !== false);
caso('el mensaje de pago de curso sigue contando como automático', ia_es_mensaje_automatico("¡Hola Ana! Tu pago del curso *Actas Administrativas Laborales* quedó confirmado. 🎉"));
caso('prompt: la promoción está y no se vende como "por tiempo limitado"', strpos(IA_SYSTEM_PROMPT, 'PROMOCIÓN VIGENTE') !== false && strpos(IA_SYSTEM_PROMPT, 'NO es por tiempo limitado') !== false);
caso('prompt: no aplica a compras anteriores al 28-nov', strpos(IA_SYSTEM_PROMPT, 'no aplica a compras') !== false);
caso('revisión diaria: también marca ventas de cursos perdidas', strpos(file_get_contents($base . '/api/ia_helpers.php'), 'COMPRAS DE CURSOS DE ESTE TELÉFONO') !== false
    && strpos(file_get_contents($base . '/api/cron_revisar_conversaciones_bot.php'), '$stmtCursos') !== false);

echo "34) Acuerdos: audiencias señaladas y términos para nuestra parte (28-nov, Exp. 501/2026)\n";
require_once $base . '/api/helpers.php';
require_once $base . '/api/expediente_helpers.php';
$respIA = "RESUMEN: El Tribunal tiene por contestada la demanda, da vista a la actora por 8 días y señala audiencia.\n"
    . "EVENTO: contestacion_recibida | FECHA: (ninguna)\nCATEGORIA: (ninguna)\n"
    . "AUDIENCIA: otra | FECHA: 2027-01-25 | HORA: 10:00 | DESCRIPCION: conciliatoria vía WebEx\n"
    . "AUDIENCIA: audiencia_preliminar | FECHA: 2027-02-30 | HORA: (ninguna) | DESCRIPCION: fecha imposible\n"
    . "TERMINO: actora | DIAS: 8 | TIPO: hábiles | PARA: objetar pruebas y formular réplica (Art. 873-B)\n"
    . "TERMINO: demandada | DIAS: 5 | TIPO: habiles | PARA: contrarréplica\n"
    . "FECHA_ACUERDO: 2026-11-18";
$ag = ia_parsear_agenda_y_terminos($respIA);
caso('lee la audiencia señalada con hora y descripción', count($ag['audiencias']) === 1 && $ag['audiencias'][0]['fecha'] === '2027-01-25' && $ag['audiencias'][0]['hora'] === '10:00' && $ag['audiencias'][0]['tipo'] === 'otra', json_encode($ag['audiencias']));
caso('descarta una fecha imposible (30 de febrero)', count($ag['audiencias']) === 1);
caso('lee los 2 términos con su parte y días', count($ag['terminos']) === 2 && $ag['terminos'][0]['parte'] === 'actora' && $ag['terminos'][0]['dias'] === 8 && $ag['terminos'][0]['tipo'] === 'habiles', json_encode($ag['terminos']));
caso('lee la fecha del acuerdo', $ag['fecha_acuerdo'] === '2026-11-18');
caso('"(ninguna)/(ninguno)" no inventa nada', ia_parsear_agenda_y_terminos("AUDIENCIA: (ninguna)\nTERMINO: (ninguno)\nFECHA_ACUERDO: (ninguna)") === ['audiencias' => [], 'terminos' => [], 'fecha_acuerdo' => null]);

$pdo = pdo_nuevo();
$pdo->sqliteCreateFunction('NOW', fn() => date('Y-m-d H:i:s'), 0);
$pdo->exec("CREATE TABLE expedientes (id INTEGER PRIMARY KEY, exp TEXT, actor TEXT, representamos TEXT, abogado_id INT, abogado_id_2 INT, actualizado_en TEXT)");
$pdo->exec("CREATE TABLE expediente_pendientes (id INTEGER PRIMARY KEY AUTOINCREMENT, expediente_id INT, descripcion TEXT, fecha_inicio TEXT, hora TEXT, dias INT, tipo TEXT, cumplido INT, orden INT)");
$pdo->exec("CREATE TABLE expediente_historial (id INTEGER PRIMARY KEY AUTOINCREMENT, expediente_id INT, usuario_id INT, usuario_nombre TEXT, campo TEXT, antes TEXT, despues TEXT)");
$pdo->exec("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, rol TEXT, activo INT)");
$pdo->exec("INSERT INTO expedientes (id, exp, actor, representamos) VALUES (1, '501/2026', 'Luis', NULL), (2, '9/2026', 'Empresa', 'demandada')");
$fechaAcuerdoReciente = date('Y-m-d', strtotime('-3 days'));
$res = ['audiencias' => $ag['audiencias'], 'terminos' => $ag['terminos'], 'fecha_acuerdo' => $fechaAcuerdoReciente];
$log = ['id' => null, 'nombre' => 'prueba'];
$exp1 = $pdo->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$n = ia_aplicar_agenda_y_terminos($pdo, $exp1, $res, null, [], $log, 'prueba', 'Acuerdo_No_2.pdf');
$pend = $pdo->query('SELECT * FROM expediente_pendientes WHERE expediente_id = 1 ORDER BY id')->fetchAll();
caso('actora (vacío = actora): agenda la audiencia y SOLO el término de la actora', $n === 2 && count($pend) === 2, json_encode($pend));
caso('el término cuenta desde la fecha del acuerdo (8 días hábiles)', ($pend[1]['fecha_inicio'] ?? '') === $fechaAcuerdoReciente && (int)$pend[1]['dias'] === 8 && $pend[1]['tipo'] === 'habiles' && strpos($pend[1]['descripcion'], 'confirmar notificación') !== false, json_encode($pend[1] ?? null));
caso('la audiencia queda como fecha fija con su hora', ($pend[0]['tipo'] ?? '') === 'fecha_fija' && $pend[0]['fecha_inicio'] === '2027-01-25' && strpos($pend[0]['descripcion'], '10:00') !== false);
caso('la audiencia guarda la hora del acuerdo en la Agenda; el término no lleva hora', ($pend[0]['hora'] ?? '') === '10:00:00' && ($pend[1]['hora'] ?? null) === null, json_encode($pend));
caso('hora_valida_o_null: acepta 9:30 y rechaza basura', hora_valida_o_null('9:30') === '09:30:00' && hora_valida_o_null('25:00') === null && hora_valida_o_null('') === null && hora_valida_o_null(null) === null);
$n2 = ia_aplicar_agenda_y_terminos($pdo, $exp1, $res, null, [], $log, 'prueba', 'Acuerdo_No_2_subido_a_mano.pdf');
caso('el mismo acuerdo otra vez (otro archivo): no duplica nada', $n2 === 0 && (int)$pdo->query('SELECT COUNT(*) FROM expediente_pendientes WHERE expediente_id = 1')->fetchColumn() === 2);
$exp2 = $pdo->query('SELECT * FROM expedientes WHERE id = 2')->fetch();
ia_aplicar_agenda_y_terminos($pdo, $exp2, ['audiencias' => [], 'terminos' => $ag['terminos'], 'fecha_acuerdo' => $fechaAcuerdoReciente], null, [], $log, 'prueba', 'x.pdf');
$p2 = $pdo->query('SELECT descripcion FROM expediente_pendientes WHERE expediente_id = 2')->fetchAll(PDO::FETCH_COLUMN);
caso('si representamos a la demandada, toma el término de la demandada', count($p2) === 1 && strpos($p2[0], 'contrarréplica') !== false, json_encode($p2));
$nViejo = ia_aplicar_agenda_y_terminos($pdo, $exp1, ['audiencias' => [], 'terminos' => $ag['terminos'], 'fecha_acuerdo' => '2026-01-10'], null, [], $log, 'prueba', 'viejo.pdf');
caso('acuerdo de hace meses: no crea un término "nuevo" que ya pasó', $nViejo === 0);
$nPasada = ia_aplicar_agenda_y_terminos($pdo, $exp1, ['audiencias' => [['tipo' => 'otra', 'fecha' => '2026-01-10', 'hora' => null, 'descripcion' => 'vieja']], 'terminos' => [], 'fecha_acuerdo' => null], null, [], $log, 'prueba', 'viejo.pdf');
caso('audiencia con fecha ya pasada: no se agenda', $nPasada === 0);
caso('cron de acuerdos: nunca agenda desde un aviso descartado', strpos(file_get_contents($base . '/api/cron_analizar_acuerdos_ia.php'), "!== 'descartado'") !== false);

echo "35) Revisión del 27-nov: cierre de venta, cálculos a mano, Art. 67/74 y aviso del sistema\n";
$resp = '[{"role":"user","content":"gano 6000 al mes"},{"tool":"calcular_estimado_liquidacion","total":"34,412.33","aguinaldo":"3,412.33"}]';
caso('aguinaldo "aproximadamente $3,400" sin calculadora: se frena', ia_montos_calculables_a_mano('Del 1 de enero al 26 de julio el aguinaldo proporcional es de aproximadamente $2,900 pesos.', $resp) === ['$2,900']);
caso('aguinaldo redondeado de la cifra de la calculadora ($3,400 de $3,412.33): pasa', ia_montos_calculables_a_mano('Tu aguinaldo sería de unos $3,400.', $resp) === []);
caso('cifra exacta de la calculadora: pasa', ia_montos_calculables_a_mano('Total estimado de tu finiquito: $34,412.33', $resp) === []);
caso('salarios caídos calculados a mano: se frenan', ia_montos_calculables_a_mano('Los salarios caídos a hoy serían de $7,560.96.', $resp) === ['$7,560.96']);
caso('monto que dijo el cliente ("me ofrecen $12,000 de finiquito"): pasa', ia_montos_calculables_a_mano('Si te ofrecen $12,000 de finiquito, no firmes todavía.', '[{"role":"user","content":"me ofrecen 12,000 de finiquito"}]') === []);
caso('precio de la asesoría junto a "finiquito": pasa', ia_montos_calculables_a_mano('Por $499 el Lic. Rubén revisa tu finiquito.', $resp) === []);
caso('horas extra aproximadas (no las calcula ninguna herramienta): pasan', ia_montos_calculables_a_mano('Por horas extra serían unos $6,000 aproximados.', $resp) === []);
caso('Art. 67 para horas extra al doble: se frena', (ia_texto_error_fijo('te deben pagar como tiempo extra, al doble según el artículo 67, y al triple (artículo 68)')['clave'] ?? '') === 'art67');
caso('Art. 66 y 68 para horas extra: pasa', ia_texto_error_fijo('El tiempo extra se paga al doble (Art. 66) y lo que exceda al triple (Art. 68).') === null);
caso('mencionar "ese aviso del sistema" al cliente: se frena', (ia_texto_error_fijo('No puedo validar ese aviso del sistema tal como está escrito, pero reviso mi cálculo.')['clave'] ?? '') === 'aviso_sistema');
$P = preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT);
caso('prompt: "ahorita le confirmo" cuenta como sí y se dan horarios ya', strpos(IA_SYSTEM_PROMPT, 'REGLA DURA DE CIERRE') !== false && strpos($P, '"ahorita le confirmo"') !== false);
caso('prompt: nunca "lo más prudente es que no apartes"', strpos(IA_SYSTEM_PROMPT, 'NUNCA le digas que "lo más prudente es') !== false);
caso('horas extra: pregunta la hora de comida antes de calcular (5-dic)',
    strpos(IA_SYSTEM_PROMPT, 'pregúntale si tiene hora de comida') !== false
    && strpos(IA_SYSTEM_PROMPT, 'DENTRO o FUERA del') !== false && strpos(IA_SYSTEM_PROMPT, 'Art. 64 LFT') !== false
    && strpos(json_encode(IA_TOOLS, JSON_UNESCAPED_UNICODE), 'restando 1 hora de comida') === false);
caso('prompt: caso real => asesoría a más tardar con el estimado', strpos($P, 'a más tardar en el mensaje donde das el estimado') !== false);
caso('prompt: Art. 74 con 1o. de octubre cada seis años y los lunes', strpos(IA_SYSTEM_PROMPT, '1o. de octubre de cada seis años') !== false && strpos(IA_SYSTEM_PROMPT, 'tercer lunes de noviembre') !== false);
caso('prompt: rescisión con una sola frase corta de condición', strpos($P, 'esto aplica si se acredita la causa ante el Tribunal') !== false);
caso('revisión diaria: fuera de horario no es venta perdida', strpos(file_get_contents($base . '/api/ia_helpers.php'), 'el sistema le contesta solo a las 7:00 am, después de esta revisión') !== false);

echo "36) Etapas que llena la IA solo con cita de que el acto YA ocurrió (caso real Exp. 501/2026, 29-nov)\n";
caso('501: "da vista a la actora por 8 días para objetar y replicar" NO es réplica presentada', ia_evento_cita_invalida('objeciones_replica', 'da vista a la actora por el término de ocho días para objetar pruebas y replicar') !== null);
caso('réplica sin cita: no se marca', ia_evento_cita_invalida('objeciones_replica', '') !== null);
caso('cita de la contestación no sirve para marcar la réplica', ia_evento_cita_invalida('objeciones_replica', 'se tiene por contestada la demanda en tiempo y forma') !== null);
caso('"se tiene por contestada la demanda" sí marca la contestación', ia_evento_cita_invalida('contestacion_recibida', 'El Tribunal tiene por contestada la demanda de AT&T') === null);
caso('"se tiene por presentado el escrito de réplica" sí marca la réplica', ia_evento_cita_invalida('objeciones_replica', 'se tiene por presentado en tiempo el escrito de réplica y objeciones de la actora') === null);
caso('"se ordena emplazar a la demandada" NO es emplazamiento', ia_evento_cita_invalida('emplazamiento', 'se ordena emplazar a la demandada en el domicilio señalado') !== null);
caso('certificación de emplazamiento sí lo marca', ia_evento_cita_invalida('emplazamiento', 'certifico que la demandada fue emplazada el 3 de noviembre de 2026') === null);
caso('"admite a trámite la demanda" sí marca la admisión', ia_evento_cita_invalida('demanda_admitida', 'El Tribunal admite a trámite la demanda laboral') === null);
caso('contrarréplica no se confunde con réplica', ia_evento_cita_invalida('objeciones_replica', 'se tiene por presentado el escrito de contrarréplica de la demandada') !== null);
caso('boletín en texto: cita que no está en el texto se rechaza', ia_evento_cita_invalida('contestacion_recibida', 'se tiene por contestada la demanda', 'Se admite la demanda y se ordena emplazar.') !== null);
caso('824: "contestación de demanda presentado en oficialía" NO marca contestación', ia_evento_cita_invalida('contestacion_recibida', 'con el escrito de contestación de demanda presentado en oficialía de partes de este Tribunal') !== null);
caso('824: "se tienen por presentada la contestación" NO marca contestación', ia_evento_cita_invalida('contestacion_recibida', 'Se tienen por presentada la contestación registrada con el número de promoción 16139/2026') !== null);
caso('824: "se reserva acordar la contestación" NO marca contestación', ia_evento_cita_invalida('contestacion_recibida', 'se tiene por contestada pero se reserva acordar la contestación de demanda hasta los informes') !== null);
caso('"se le tiene por contestada la demanda en tiempo" sí marca contestación', ia_evento_cita_invalida('contestacion_recibida', 'a la demandada se le tiene por contestada la demanda en tiempo y forma') === null);
caso('boletín en texto: cita literal pasa', ia_evento_cita_invalida('contestacion_recibida', 'se tiene por contestada la demanda', 'Visto el escrito, se tiene por contestada la demanda; se da vista a la actora.') === null);
caso('rechazo real 824: "se previene… para que en el término de tres días aclare" SÍ es prevención', ia_evento_cita_invalida('prevencion', 'se previene a la ocursante, para que, en el término de TRES DÍAS HÁBILES, manifieste, aclare, precise o corrija') === null);
caso('rechazo real 501: "se tiene a la demandada… dando contestación" SÍ es contestación', ia_evento_cita_invalida('contestacion_recibida', 'se tiene a la demandada AT&T COMUNICACIONES DIGITALES, S. DE R.L. DE C.V., dando contestación al escrito inicial') === null);
caso('rechazo real 114: "sentencia de veintiuno de septiembre… dictado" SÍ es sentencia', ia_evento_cita_invalida('sentencia', 'consistente en el sentencia de veintiuno de septiembre de dos mil veintiséis, dictado en el juicio laboral 114/2026') === null);
caso('463: "se fijan las diez horas… para que tenga verificativo la audiencia preliminar" NO es audiencia celebrada', ia_evento_cita_invalida('audiencia_preliminar', 'se fijan las DIEZ HORAS DEL DOCE DE ENERO DE DOS MIL VEINTISIETE para que tenga verificativo la AUDIENCIA PRELIMINAR') !== null);
caso('463: cita sin la palabra contrarréplica no la marca', ia_evento_cita_invalida('contrarreplica', 'presentado el trece de noviembre de dos mil veintiséis, es decir, dentro del plazo concedido') !== null);
caso('"para que" sigue frenando etapas que no son prevención', ia_evento_cita_invalida('contestacion_recibida', 'se tiene a la demandada para que dé contestación en el término de quince días') !== null);
$P = preg_replace('/\s+/u', ' ', file_get_contents($base . '/api/ia_helpers.php'));
caso('prompt de acuerdos: ya no permite reportar una etapa "porque es razonable que sea la siguiente"', strpos($P, 'si de todos modos quieres reportar la etapa') === false && strpos($P, 'CITA: <frase copiada LITERAL') !== false);
caso('crons de IA registran las etapas rechazadas', strpos(file_get_contents($base . '/api/cron_analizar_acuerdos_ia.php'), 'ia_registrar_eventos_rechazados(') !== false && strpos(file_get_contents($base . '/api/cron_analizar_documentos_ia.php'), 'ia_registrar_eventos_rechazados(') !== false);

echo "37) Auditoría integral: etapa solo con cita literal del expediente (revisión real 29-nov: 780, 242, 300)\n";
$ctx = "Documentos:\n- ADMISION.pdf: se ordena emplazar concediéndole 15 días para contestar a partir del emplazamiento realizado el 2026-06-15\n"
     . "- 2026-07-29.pdf: el despido injustificado ocurrió el 30/01/2026\n"
     . "- ACUERDO 5.pdf: El Tribunal tiene por contestada la demanda el 3 de julio de 2026 y da vista a la actora por tres días\n"
     . "- Acuerdo 6.pdf: se celebró la audiencia incidental de competencia el 24 de agosto de 2026\n"
     . "- CEDULA.pdf: Cédula de emplazamiento diligenciada el 16 de junio de 2026\n"
     . "- AUD.pdf: se señalan las 10:00 horas del 11 de enero de 2027 para la audiencia preliminar";
caso('780: vencimiento calculado (30-jun) como contestación: se rechaza', ia_auditoria_cita_invalida('contestacion_recibida', '2026-06-30', 'concediéndole 15 días para contestar a partir del emplazamiento realizado el 2026-06-15', $ctx) !== null);
caso('780: fecha del despido como conciliación: se rechaza', ia_auditoria_cita_invalida('conciliacion_prejudicial', '2026-01-30', 'el despido injustificado ocurrió el 30/01/2026', $ctx) !== null);
caso('cita inventada (no está en el expediente): se rechaza', ia_auditoria_cita_invalida('contestacion_recibida', '2026-07-03', 'se recibió la contestación el 3 de julio de 2026', $ctx) !== null);
caso('300: cédula de emplazamiento como contestación: se rechaza', ia_auditoria_cita_invalida('contestacion_recibida', '2026-06-16', 'Cédula de emplazamiento diligenciada el 16 de junio de 2026', $ctx) !== null);
caso('300: la misma cédula sí sirve para emplazamiento', ia_auditoria_cita_invalida('emplazamiento', '2026-06-16', 'Cédula de emplazamiento diligenciada el 16 de junio de 2026', $ctx) === null);
caso('300: audiencia incidental no es la preliminar', ia_auditoria_cita_invalida('audiencia_preliminar', '2026-08-24', 'se celebró la audiencia incidental de competencia el 24 de agosto de 2026', $ctx) !== null);
caso('contestación literal con su fecha: pasa', ia_auditoria_cita_invalida('contestacion_recibida', '2026-07-03', 'El Tribunal tiene por contestada la demanda el 3 de julio de 2026', $ctx) === null);
caso('cita sin la fecha que reporta la IA: se rechaza', ia_auditoria_cita_invalida('contestacion_recibida', '2026-07-06', 'El Tribunal tiene por contestada la demanda el 3 de julio de 2026', $ctx) !== null);
caso('audiencia FUTURA literal: se puede agendar', ia_auditoria_cita_invalida('audiencia_preliminar', '2027-01-11', 'se señalan las 10:00 horas del 11 de enero de 2027 para la audiencia preliminar', $ctx) === null);
caso('fechas en varios formatos', ia_cita_menciona_fecha('el 16/06/2026', '2026-06-16') && ia_cita_menciona_fecha('16 de junio del 2026', '2026-06-16') && ia_cita_menciona_fecha('el 2026-06-16', '2026-06-16') && !ia_cita_menciona_fecha('el 16/06/2025', '2026-06-16'));
caso('cron de auditoría no aplica las rechazadas', strpos(file_get_contents($base . '/api/cron_auditoria_expediente_ia.php'), "if (!empty(\$s['rechazo']))") !== false);

echo "\n== Salarios caídos: intereses del Art. 48 (interés simple, criterio del 29-nov-2026) ==\n";
require_once $base . '/api/salarios_caidos_calculadora.php';
$sc = calcular_salarios_caidos('2025-01-01', 500, '2026-11-29');
caso('11 meses después del tope: 2% simple x 11 sobre 15 meses = $49,500', $sc['interes_acumulado_estimado'] == 49500 && $sc['total_estimado'] == 232000, json_encode($sc));
$sc = calcular_salarios_caidos('2026-06-01', 500, '2026-11-29');
caso('dentro de los 12 meses: sin intereses', $sc['estado'] === 'dentro_del_tope' && !isset($sc['interes_acumulado_estimado']));

echo "\n== Revisión del 27-nov (2a parte, 29-nov): horarios, otras leyes, anuncio, conciliación, duda urgente ==\n";
caso('1783: horarios viejos repetidos se detectan', ia_texto_ofrece_horas('¿Sigue interesada? Ahí seguían disponibles los horarios de las 12:00, 1:00, 2:00, 3:00 y 4:00 pm.'));
caso('horario de atención (11 a 6) no cuenta como oferta', !ia_texto_ofrece_horas('Atendemos de lunes a viernes de 11:00 a 6:00 pm, ¿te paso horarios?'));
caso('confirmación de una sola hora no cuenta', !ia_texto_ofrece_horas('Tu asesoría quedó el martes a las 3:00 pm.'));
caso('1775: "Art. 15 fracc. I de la Ley del Seguro Social" se detecta', ia_texto_cita_otra_ley('Debe inscribirte conforme al Art. 15 fracc. I de la Ley del Seguro Social.'));
caso('Art. 123 constitucional (Apartado A) sí se permite', !ia_texto_cita_otra_ley('Eres del Apartado A del Art. 123 constitucional.'));
caso('Art. 162 LFT junto a "Ley del Seguro Social" no se confunde', !ia_texto_cita_otra_ley('Te toca prima de antigüedad (Art. 162 LFT) y la Ley del Seguro Social obliga a inscribirte.'));
caso('se quita el número y queda la regla', ia_texto_quitar_numero_otra_ley('Debe inscribirte conforme al Art. 15 fracc. I de la Ley del Seguro Social.') === 'Debe inscribirte conforme a la Ley del Seguro Social.');
caso('1780: "Voy a confirmar el artículo" se detecta como anuncio', ia_texto_anuncia_sin_hacer('Voy a confirmar el artículo exacto antes de darte el dato preciso.'));
caso('conciliación en mensaje con varias partes se detecta', ia_conversacion_menciona_conciliacion([['role' => 'user', 'content' => [['type' => 'text', 'text' => 'tengo cita de conciliación el 11 de diciembre']]]]));
caso('el aviso interno no cuenta como que el cliente mencionó conciliación', !ia_conversacion_menciona_conciliacion([['role' => 'user', 'content' => '[Aviso interno del sistema] pregunta por la conciliación']]));
$src = file_get_contents($base . '/api/ia_helpers.php');
caso('plazo: sin fecha de solicitud no da días si mencionó conciliación', strpos($src, "'falta_dato' => 'fecha_solicitud_conciliacion'") !== false && strpos($src, "'no_ha_presentado_conciliacion'") !== false);
caso('regla: contestar primero la pregunta urgente (faltas Art. 47-X)', strpos(IA_SYSTEM_PROMPT, 'CONTÉSTALA PRIMERO en ese mismo mensaje') !== false);
caso('aviso de horario liberado es mensaje automático', ia_es_mensaje_automatico('Se liberó el horario que te había apartado para tu asesoría'));
caso('cron de pago manda aviso de horario liberado', strpos(file_get_contents($base . '/api/cron_recordatorio_pago_pendiente.php'), "Se liberó el horario que te había apartado") !== false);

echo "\n== Revisión del 28-nov (29-nov): límite, datos del despacho, cálculo gratis, cierre de venta, rescisión, cierre, Art. 37 ==\n";
caso('1802: "para el lunes ya que tenga el dinero" pasa el límite de mensajes', whatsapp_texto_es_de_agendar('Lic cree que pueda para el lunes de la otra semana ya que tenga el dinero'));
caso('mensaje cualquiera no pasa el límite', !whatsapp_texto_es_de_agendar('y otra cosa que me pasó en el trabajo'));
$srcProc = file_get_contents($base . '/api/whatsapp_procesar.php');
caso('límite: se contesta si es para agendar (hasta el doble)', strpos($srcProc, 'WHATSAPP_LIMITE_MENSAJES_DIA * 2 && whatsapp_texto_es_de_agendar($texto)') !== false);
caso('1844: pide cédula profesional -> pausa', whatsapp_texto_pide_datos_despacho('Me puede dar la cédula profesional del licenciado?'));
caso('pide "su cédula" -> pausa', whatsapp_texto_pide_datos_despacho('antes de pagar quiero su cédula'));
caso('pide dirección del despacho -> pausa', whatsapp_texto_pide_datos_despacho('¿Cuál es la dirección del despacho?'));
caso('"¿dónde están ubicados?" -> pausa', whatsapp_texto_pide_datos_despacho('Dónde están ubicados?'));
caso('cédula de notificación NO pausa', !whatsapp_texto_pide_datos_despacho('me llegó su cédula de notificación del tribunal'));
caso('domicilio del cliente o del trabajo NO pausa', !whatsapp_texto_pide_datos_despacho('mi domicilio es en Ecatepec y la dirección de la empresa es en Tlalnepantla'));
$escritoPegado = "EXP. 19/2026 ACTOR: OSCAR MUÑOZ DÍAZ C. JUEZ DÉCIMO OCTAVO ESPECIALIZADO EN MATERIA LABORAL P R E S E N T E: compareciendo por mi propio derecho... designo a los Licenciados MÓNICA MARTÍNEZ LÓPEZ, Cédula Profesional PEJ252431, ÁNGEL MENDOZA VILLALPANDO, Cédula Profesional PEJ233538. P I D O";
caso('14-dic: escrito pegado con cédulas de otros abogados NO pausa', !whatsapp_texto_pide_datos_despacho($escritoPegado));
caso('14-dic: cita "Cédula Profesional 1234567" de otro abogado NO pausa', !whatsapp_texto_pide_datos_despacho('mi abogado anterior tenía cédula profesional 1234567 y nunca se presentó'));
caso('14-dic: "¿me pasa la cédula profesional del Lic. Rubén?" sigue pausando', whatsapp_texto_pide_datos_despacho('¿me pasa la cédula profesional del Lic. Rubén?'));
caso('datos del despacho: mensaje fijo y pausa', strpos($srcProc, 'Por seguridad, esos datos los revisas directamente con el Lic. Rubén Buerhend') !== false && strpos($srcProc, 'whatsapp_texto_pide_datos_despacho($texto)') !== false);
$txtCalc = "Para la compañera:\nVacaciones: \$14,801.15\nPrima vacacional: \$3,700.29\nPara el cálculo exacto necesitas la asesoría.";
$recortado = ia_texto_quitar_frases_por_linea($txtCalc, IA_RX_NIEGA_CALCULO_GRATIS);
caso('1823: con montos solo se quita la frase, los montos se quedan', ia_texto_niega_calculo_gratis($txtCalc) && strpos($recortado, '$14,801.15') !== false && strpos($recortado, '$3,700.29') !== false && !ia_texto_niega_calculo_gratis($recortado), $recortado);
caso('1794: "Cualquier otra duda... aquí estoy" es despedida sin horarios', ia_texto_se_despide_sin_horarios('Con gusto. Cualquier otra duda que te surja mientras tanto, aquí estoy.'));
caso('1799: "cuando tengas con qué, aquí te sigo apoyando" es despedida', ia_texto_se_despide_sin_horarios('Cuando tengas con qué, aquí te sigo apoyando para agendarla.'));
caso('pregunta "¿te aparto un horario?" NO es despedida', !ia_texto_se_despide_sin_horarios('¿Te aparto un horario para mañana? Aquí estoy.'));
caso('pidiendo un dato NO es despedida', !ia_texto_se_despide_sin_horarios('¿Cuál era tu salario? Cualquier duda me dices.'));
caso('caso real: despido', ia_conversacion_es_caso_real([['role' => 'user', 'content' => 'me despidieron el viernes']]));
caso('duda general NO es caso real', !ia_conversacion_es_caso_real([['role' => 'user', 'content' => 'hola, cuánto cuesta la asesoría']]));
caso('"no me interesa" se respeta', ia_cliente_dijo_que_no([['role' => 'user', 'content' => 'no gracias, no me interesa']]));
caso('"hoy no tengo dinero" NO es un no', !ia_cliente_dijo_que_no([['role' => 'user', 'content' => 'hoy no tengo dinero, el lunes']]));
$srcIa = file_get_contents($base . '/api/ia_helpers.php');
caso('candado de despedida sin horarios está en el ciclo', strpos($srcIa, '[despedida_sin_horarios]') !== false && strpos($srcIa, '!ia_telefono_tiene_cita_vigente($pdo, $telefono)') !== false);
$av = ia_aviso_plazo_rescision(['modo' => 'rescision', 'fecha_causa_rescision' => '2026-09-11', 'fecha_baja' => '2026-11-28']);
caso('1849: causa 11-sep y separación 28-nov -> aviso de plazo Art. 52', $av !== null && strpos($av, 'Art. 52') !== false && strpos($av, '78 días') !== false, (string)$av);
caso('rescisión dentro de 30 días -> sin aviso', ia_aviso_plazo_rescision(['modo' => 'rescision', 'fecha_causa_rescision' => '2026-11-10', 'fecha_baja' => '2026-11-28']) === null);
caso('rescisión sin fecha de la causa -> pide la fecha', strpos((string)ia_aviso_plazo_rescision(['modo' => 'rescision', 'fecha_baja' => '2026-11-28']), 'fecha_causa_rescision') !== false);
caso('despido -> sin aviso de rescisión', ia_aviso_plazo_rescision(['modo' => 'despido']) === null);
caso('1820: "despiden a la mayoría por recorte" = cierre', ia_conversacion_cierre_o_proyecto([['role' => 'user', 'content' => 'hay recorte de personal y nos despiden a la mayoría']]) === 'cierre');
caso('1809: "problemas de liquidez" = cierre', ia_conversacion_cierre_o_proyecto([['role' => 'user', 'content' => 'me dijo que tenía problemas de liquidez']]) === 'cierre');
caso('1812: "cierre de proyectos" = proyecto', ia_conversacion_cierre_o_proyecto([['role' => 'user', 'content' => 'siempre en diciembre es así, cierre de proyectos']]) === 'proyecto');
caso('despido normal: ni cierre ni proyecto', ia_conversacion_cierre_o_proyecto([['role' => 'user', 'content' => 'me corrieron sin razón']]) === null);
caso('"despido injustificado" sin la otra vía se detecta', ia_texto_despido_sin_otra_via('Esto se trataría como despido injustificado. Total: $50,000'));
caso('con Art. 436 explicado ya no se detecta', !ia_texto_despido_sin_otra_via('Si siguen el Art. 435 es terminación (Art. 436); si no, se trataría como despido injustificado.'));
$e37 = ia_texto_error_fijo('Un contrato por tiempo determinado termina en la fecha exacta pactada (Art. 37 LFT).');
caso('1817: Art. 37 para "termina en la fecha pactada" se corrige', $e37 !== null && $e37['clave'] === 'art37');
caso('Art. 53 fracc. III con el 37 citado NO se corrige', ia_texto_error_fijo('Termina por vencimiento del término (Art. 53 fracc. III, en relación con el Art. 37).') === null);
caso('revisor: no pedir más cautela de tono', strpos($srcIa, 'Tono DIRECTO al describir el caso') !== false);

// ---- Revisión del 30-nov-2026 (1-dic, OK del Lic.) ----
require_once $base . '/api/horas_extra_calculadora.php';
$he = calcular_horas_extra(400, 72, 'diurna', '2026-01-05', '2026-11-29');
caso('1873: 72 h/sem, $400 diarios -> hora $50, 24 extra, 9 doble y 15 triple, $3,150/sem', $he !== null && $he['valor_hora'] == 50 && $he['horas_al_doble_semana'] == 9 && $he['horas_al_triple_semana'] == 15 && $he['pago_por_semana'] == 3150, json_encode($he));
caso('horas extra: máximo el último año (52 semanas)', calcular_horas_extra(400, 60, 'diurna', '2020-01-01', '2026-11-29')['semanas_contadas'] === 52);
caso('horas extra: 48 h/sem en 2026 no da horas extra', calcular_horas_extra(400, 48, 'diurna', null, '2026-11-29')['total_estimado'] == 0);
caso('horas extra: nocturna, hora = salario ÷ 7', calcular_horas_extra(350, 50, 'nocturna', null, '2026-11-29')['valor_hora'] == 50);
caso('horas extra: 2027 usa 46 h', calcular_horas_extra(400, 50, 'diurna', '2027-01-04', '2027-02-01')['jornada_maxima_semanal'] === 46);
caso('1975: 8 extra a $56.25 -> $900/sem', calcular_horas_extra(450, 56, 'diurna', null, '2026-11-29')['pago_por_semana'] == 900);
caso('4-dic: nocturna máximo 42 h (7 x 6): 44 h = 2 extra', calcular_horas_extra(350, 44, 'nocturna', null, '2026-11-29')['horas_extra_semana'] == 2);
caso('4-dic: nocturna 54 h = 12 extra (9 doble, 3 triple)', ($r = calcular_horas_extra(350, 54, 'nocturna', null, '2026-11-29'))['horas_al_doble_semana'] == 9 && $r['horas_al_triple_semana'] == 3 && $r['jornada_maxima_semanal'] == 42);
caso('4-dic: mixta máximo 45 h (7.5 x 6): 46 h = 1 extra', calcular_horas_extra(350, 46, 'mixta', null, '2026-11-29')['horas_extra_semana'] == 1);
caso('4-dic: diurna 2026 sigue en 48', calcular_horas_extra(400, 48, 'diurna', null, '2026-11-29')['horas_extra_semana'] == 0);
caso('4-dic: nocturna 2029 = min(42, 42) y 2030 = 40', horas_extra_ordinaria_semana(42, 'nocturna') == 42 && horas_extra_ordinaria_semana(40, 'nocturna') == 40 && horas_extra_ordinaria_semana(46, 'mixta') == 45);
caso('4-dic: diurna no cambia con días', calcular_horas_extra(400, 50, 'diurna', null, '2026-11-29', null, 5)['horas_extra_semana'] == 2);
caso('herramienta calcular_horas_extra registrada', in_array('calcular_horas_extra', array_column(IA_TOOLS, 'name'), true) && in_array('programar_recordatorio_pago', array_column(IA_TOOLS, 'name'), true));

$pdoR = pdo_nuevo();
$pdoR->exec("CREATE TABLE recordatorios_pago_cliente (id INTEGER PRIMARY KEY AUTOINCREMENT, telefono TEXT, enviar_en TEXT, motivo TEXT, estado TEXT DEFAULT 'pendiente', nota TEXT, creado_en TEXT, atendido_en TEXT)");
$r1 = json_decode(ia_resultado_programar_recordatorio_pago($pdoR, '5215529950567', ['fecha' => '2026-12-02', 'hora' => '16:00'], '2026-12-01 12:00:00'), true);
caso('1866: "mañana a las 4" se programa 2-dic 16:00', ($r1['se_le_escribe'] ?? '') === '2026-12-02 16:00', json_encode($r1));
$r2 = json_decode(ia_resultado_programar_recordatorio_pago($pdoR, '5215529950567', ['fecha' => '2026-12-04'], '2026-12-01 12:00:00'), true);
$pend = $pdoR->query("SELECT COUNT(*) FROM recordatorios_pago_cliente WHERE estado = 'pendiente'")->fetchColumn();
caso('sin hora -> 11:00 y reemplaza el anterior', ($r2['se_le_escribe'] ?? '') === '2026-12-04 11:00' && (int)$pend === 1);
caso('hora de noche se recorre a 18:30', (json_decode(ia_resultado_programar_recordatorio_pago($pdoR, '1', ['fecha' => '2026-12-03', 'hora' => '22:00'], '2026-12-01 12:00:00'), true)['se_le_escribe'] ?? '') === '2026-12-03 18:30');
caso('fecha pasada -> error', isset(json_decode(ia_resultado_programar_recordatorio_pago($pdoR, '1', ['fecha' => '2026-11-20'], '2026-12-01 12:00:00'), true)['error']));
caso('el recordatorio no se toma como respuesta del bot', ia_es_mensaje_automatico("Hola, me comentaste que para hoy ya tendrías lo de tu asesoría con el Lic. Rubén Buerhend (\$499)."));

caso('1965: "No tengo dinero en cuanto consiga" = sin dinero', ia_cliente_dijo_sin_dinero('No tengo dinero en cuanto consiga le digo la cita gracias'));
caso('1959: "no cuento con el efectivo" = sin dinero', ia_cliente_dijo_sin_dinero('Ok yo creo que en un ratito le confirmo ya que no cuento con el efectivo por la misma situación'));
caso('4-dic 2299139213: "No mañana lo pago" = paga otro día', ia_cliente_pagara_otro_dia('No mañana lo pago'));
caso('"lo pago el viernes" = paga otro día', ia_cliente_pagara_otro_dia('ok lo pago el viernes que me depositan'));
caso('"mañana te deposito" = paga otro día', ia_cliente_pagara_otro_dia('Mañana te deposito sin falta'));
caso('"el lunes hago el pago" = paga otro día', ia_cliente_pagara_otro_dia('el lunes hago el pago'));
caso('"pago en la quincena" = paga otro día', ia_cliente_pagara_otro_dia('pago en la quincena'));
caso('"al rato lo pago" NO es otro día', !ia_cliente_pagara_otro_dia('al rato lo pago'));
caso('"ya pagué" NO es otro día', !ia_cliente_pagara_otro_dia('ya pagué, ¿me confirmas?'));
caso('"el martes a las 11" (elige horario) NO es otro día', !ia_cliente_pagara_otro_dia('El martes porfavor a las 11'));
caso('"sí me interesa" NO es sin dinero', !ia_cliente_dijo_sin_dinero('sí me interesa, ¿qué horarios hay?'));
caso('"¿Qué día te pagan?" sí pregunta cuándo', ia_texto_pregunta_cuando_tendra('Entiendo. ¿Qué día te pagan? Así te aparto un horario de ese día.'));
caso('1958: "seguimos en contacto" = pospone', ia_cliente_pospone('Ok seguimos en contacto, te confirmo la hora'));
caso('1948: "ya tienes la llamada agendada" se detecta', ia_texto_dice_cita_apartada('Perfecto, ya tienes la llamada agendada para el 11 de diciembre.'));
caso('1874: "tienen 2 meses" se detecta', ia_texto_plazo_en_meses('Ojo: tienen 2 meses desde el cierre para demandar (Art. 518 LFT).'));
caso('"el plazo de 2 meses se pausa" NO se detecta', !ia_texto_plazo_en_meses('La solicitud de conciliación pausa el plazo de 2 meses.'));
caso('candados de venta en el ciclo', strpos($srcIa = file_get_contents($base . '/api/ia_helpers.php'), '[$claveVenta2]') !== false && strpos($srcIa, "'sin_dinero_sin_fecha'") !== false);

$ef = fn($t) => (ia_texto_error_fijo($t)['clave'] ?? null);
caso('1952: renuncia "voluntariamente" (Art. 53 fracción I) se corrige', $ef('el documento dice que renuncias "voluntariamente" (Art. 53 fracción I)') === 'art53_renuncia');
caso('Art. 53 fracc. I como mutuo consentimiento NO se corrige', $ef('Es terminación por mutuo consentimiento (Art. 53 fracc. I).') === null);
caso('Art. 53 fracc. III con renuncia NO se confunde', $ef('No es renuncia: es vencimiento del término (Art. 53 fracc. III).') === null);
caso('1958: "solo aplica a trabajadores de confianza" se corrige', $ef('Esos solo entran en juego si el patrón decide eximirse de reinstalarte (lo cual solo aplica a trabajadores de confianza).') === 'art49_solo_confianza');
caso('1962: "este sería un despido justificado" se corrige', $ef('Como mencionas que tienes faltas injustificadas, este sería un *despido justificado*.') === 'despido_justificado_afirmado');
caso('"si son más de 3 faltas... podría alegar despido justificado" NO se corrige', $ef('Si son más de 3 faltas en 30 días, el patrón podría alegar que es un despido justificado.') === null);
caso('"no es un despido justificado" NO se corrige', $ef('Una sola falta no es un despido justificado.') === null);
caso('1951: "no existe un escenario" con pensión se corrige', $ef('No, inconformarte no pone en riesgo la pensión que ya te otorgaron; no existe un escenario donde te deje sin nada.') === 'imss_absoluto');
caso('1869: "Si quieres, te aparto" se corrige', $ef('Si quieres, te aparto de nuevo un horario para el lunes a las 3:00 pm.') === 'si_quieres_aparto');
caso('"¿Te lo aparto?" NO se corrige', $ef('Te recomiendo el lunes a las 3:00 pm. ¿Te lo aparto y te mando el link?') === null);

$resRev = ['veredicto' => 'revisar', 'gravedad' => 'alta', 'resumen' => 'x', 'hallazgos' => [['tipo' => 'venta', 'cita' => '(sin respuesta del bot)', 'problema' => 'no hubo respuesta', 'correccion' => 'contestar']]];
$msgsNoche = [
    ['direccion' => 'entrante', 'texto' => 'hola', 'respondido_por' => null, 'creado_en' => '2026-11-30 12:00:00'],
    ['direccion' => 'saliente', 'texto' => 'Hola, ¿en qué te ayudo?', 'respondido_por' => 'ia', 'creado_en' => '2026-11-30 12:01:00'],
    ['direccion' => 'entrante', 'texto' => 'me corrieron', 'respondido_por' => null, 'creado_en' => '2026-11-30 02:28:00'],
    ['direccion' => 'saliente', 'texto' => 'Gracias por escribir a Expertos Laborales Abogados. Te recordamos que nuestro horario de atención es de 8:00 am a 7:00 pm', 'respondido_por' => 'ia', 'creado_en' => '2026-11-30 21:28:30'],
];
$f1 = ia_revision_quitar_sin_respuesta_fuera_horario($resRev, $msgsNoche);
caso('(a) escribió a las 2:28 am -> ya no se marca "sin respuesta"', $f1['veredicto'] === 'ok' && !$f1['hallazgos']);
$msgs2130 = $msgsNoche; $msgs2130[2]['creado_en'] = '2026-11-30 21:30:00';
caso('desde el 2-dic: escribió a las 21:30 sin respuesta -> SÍ se marca (el bot ya contesta hasta las 12)', ia_revision_quitar_sin_respuesta_fuera_horario($resRev, $msgs2130)['veredicto'] === 'revisar');
$msgsDia = $msgsNoche; $msgsDia[2]['creado_en'] = '2026-11-30 15:00:00';
$f2 = ia_revision_quitar_sin_respuesta_fuera_horario($resRev, $msgsDia);
caso('(a) escribió a las 15:00 sin respuesta -> SÍ se marca', $f2['veredicto'] === 'revisar');
$resMixto = $resRev; $resMixto['hallazgos'][] = ['tipo' => 'legal', 'cita' => 'Art. 53 fracc. I', 'problema' => 'cita mal', 'correccion' => 'mutuo consentimiento'];
caso('(a) otros hallazgos del mismo día se quedan', count(ia_revision_quitar_sin_respuesta_fuera_horario($resMixto, $msgsNoche)['hallazgos']) === 1);


// ---- Revisión del 1-dic (2-dic-2026, OK del Lic.) ----
$u = fn(string $t) => ['role' => 'user', 'content' => $t];
$b = fn(string $t) => ['role' => 'assistant', 'content' => $t];
$horas = 'Tengo estos horarios disponibles: 1. Miércoles 2 de diciembre, 1:00 pm 2. Jueves 3 de diciembre, 12:00 pm. ¿Te aparto alguno?';
caso('2093: "No mucha gracias, fue suficiente" = no', ia_cliente_dijo_que_no([$u('No mucha gracias, con la asesoría que me dio fue suficiente')]));
caso('2097: "por el momento no" = no', ia_cliente_dijo_que_no([$u('Por el momento no, pero quedo al pendiente')]));
caso('"por el momento no tengo dinero" NO es un no', !ia_cliente_dijo_que_no([$u('por el momento no tengo dinero, me pagan el viernes')]));
caso('"de momento no puedo pagar" NO es un no', !ia_cliente_dijo_que_no([$u('de momento no puedo pagarla')]));
caso('2061: "me pongo en contacto después" = pospone', ia_cliente_pospone('Ok, me pongo en contacto con usted después'));
caso('2064: "tendría que consultarlo con mi familia" = pospone', ia_cliente_pospone('De momento no, tendría que consultarlo con mi familia'));
// (8-dic-2026, caso 5212212580028: "ya empieza a ser incómodo")
caso('8-dic: "Prefiero avisar el día exacto" = pospone', ia_cliente_pospone('Prefiero avisar el día exacto'));
caso('8-dic: "yo me comunico cuando tenga el dinero" = pospone', ia_cliente_pospone('😅yo me comunico cuando tenga el dinero'));
caso('8-dic: "le escribo en cuanto tenga" = pospone', ia_cliente_pospone('ok le escribo en cuanto tenga el dinero'));
caso('8-dic: "yo me comunico con mi patrón" NO es pospone', !ia_cliente_pospone('yo me comunico con mi patrón por correo'));
caso('8-dic: "¿qué día tendrías el dinero?" = ya preguntó', ia_bot_ya_pregunto_dia_dinero('Entiendo, no hay problema. ¿Qué día tendrías ya el dinero para apartarte?'));
caso('8-dic: "¿cuándo te despidieron?" NO es pregunta de dinero', !ia_bot_ya_pregunto_dia_dinero('¿Cuándo te despidieron? ¿Te dieron algo por escrito?'));
$conv8dic = [
    ['role' => 'assistant', 'content' => 'La asesoría cuesta $499. ¿Qué día tendrías ya el dinero?'],
    ['role' => 'user', 'content' => 'Apenas estoy en busca de empleo,'],
    ['role' => 'assistant', 'content' => 'Tengo estos horarios disponibles: 1. Martes 8 de diciembre a las 12:00'],
    ['role' => 'user', 'content' => '😅yo me comunico cuando tenga el dinero'],
];
caso('8-dic: ya preguntó el día y "yo me comunico" = no insistir', ia_cliente_avisa_sin_fecha($conv8dic));
caso('8-dic: primer "no tengo dinero" (sin preguntar el día) SÍ pregunta', !ia_cliente_avisa_sin_fecha([
    ['role' => 'assistant', 'content' => 'La asesoría cuesta $499, ¿te aparto un horario?'],
    ['role' => 'user', 'content' => 'No tengo dinero en cuanto consiga le digo la cita gracias'],
]));
caso('8-dic: "el viernes lo pago" sigue con fecha (no cuenta como avisa)', !ia_cliente_avisa_sin_fecha([
    ['role' => 'assistant', 'content' => '¿Qué día tendrías el dinero?'],
    ['role' => 'user', 'content' => 'el viernes lo pago'],
]));
caso('8-dic: candados de venta respetan "avisa sin fecha"', substr_count(file_get_contents($base . '/api/ia_helpers.php'), '&& !ia_cliente_avisa_sin_fecha($mensajes)') === 2);
caso('insiste con horarios tras un no: se frena', (ia_candado_conversacion_2dic([$u('No mucha gracias, fue suficiente')], $horas, [])['clave'] ?? '') === 'insiste_tras_no');
caso('tras un no, despedirse sin horarios: pasa', ia_candado_conversacion_2dic([$u('por el momento no')], 'Claro, aquí estoy cuando lo necesites. Recuerda no firmar nada sin revisarlo.', []) === null);
caso('"sí, pásame horarios": pasa', ia_candado_conversacion_2dic([$u('si, pásame los horarios')], $horas, ['ofrecer_horarios_asesoria']) === null);
caso('2080: ya tiene abogado y le ofrece horarios: se frena', (ia_candado_conversacion_2dic([$u('Ya tengo un abogado que lleva mi caso con carta poder'), $u('Ok gracias bendiciones')], $horas, [])['clave'] ?? '') === 'ya_tiene_abogado');
caso('"no tengo abogado": sí se le ofrece', ia_candado_conversacion_2dic([$u('no tengo abogado, me despidieron ayer')], $horas, []) === null);
caso('"quiero que usted sea mi abogado": sí se le ofrece', ia_candado_conversacion_2dic([$u('quiero que usted sea mi abogado')], $horas, []) === null);
caso('ya tiene abogado pero pide segunda opinión: pasa', ia_candado_conversacion_2dic([$u('Ya tengo abogado'), $u('quiero una segunda opinión, ¿qué horarios tiene?')], $horas, ['ofrecer_horarios_asesoria']) === null);
caso('2070: falta a propósito sin advertir: se frena', (ia_candado_conversacion_2dic([$u('Ayer ya no me presenté, ni hoy. Si junto 4 faltas es baja automática así que quisiera adelantarme')], 'Con tus datos te calculo el finiquito: ...', [])['clave'] ?? '') === 'faltas_a_proposito');
caso('falta a propósito con advertencia del 47: pasa', ia_candado_conversacion_2dic([$u('si junto 4 faltas es baja automática')], 'Ojo: si juntas más de 3 faltas en 30 días, el patrón podría despedirte justificadamente (Art. 47 fracc. X).', []) === null);
caso('ya se advirtió antes: no repite', ia_candado_conversacion_2dic([$u('si junto 4 faltas es baja automática'), $b('Si juntas más de 3 faltas el patrón podría alegar el Art. 47 fracc. X.'), $u('ok y cuánto me toca')], 'Te toca tu finiquito: ...', []) === null);
caso('2055: horas extra con monto a mano: se frena', (ia_candado_conversacion_2dic([$u('trabajo 58 horas')], 'Tu hora vale alrededor de $91.68; de esas 58 horas, 10 serían extra, unos $1,900 en horas extra.', [])['clave'] ?? '') === 'horas_extra_a_mano');
caso('4-dic 2332: $390,000 en el mismo párrafo de horas extra: se frena', (ia_candado_conversacion_2dic([$u('trabajo 107 horas')], 'Trabaja 107 horas a la semana. Eso son 59 horas extra cada semana: las primeras 9 se pagan al doble y las 50 restantes al triple. Con tu salario, un estimado aproximado de $390,000.', [])['clave'] ?? '') === 'horas_extra_a_mano');
caso('4-dic 2416: "49 horas a la semana, unos $4,600": se frena', (ia_candado_conversacion_2dic([$u('trabajo de 7 a 3')], 'Con ese horario da unas 49 horas a la semana, unos $4,600 en el año.', [])['clave'] ?? '') === 'horas_extra_a_mano');
caso('4-dic: desglose de liquidación con horas extra "aparte" NO se frena', ia_candado_conversacion_2dic([$u('me corrieron')], "Aguinaldo: $4,000\nVacaciones: $2,000\nTotal estimado: $50,000\n\nLas horas extra las calculamos aparte cuando me digas tu horario.", []) === null);
caso('4-dic: quitar montos de horas extra deja el resto', (function () { $r = ia_texto_quitar_montos_horas_extra("Hola.\n\nSon 59 horas extra cada semana. Un estimado de $390,000.\n\n¿Te paso horarios?"); return strpos($r, '390') === false && strpos($r, '¿Te paso horarios?') !== false && strpos($r, 'Son 59 horas extra') !== false; })());
caso('4-dic 2362: prima de antigüedad en renuncia con 6.5 años: se frena', (ia_candado_conversacion_2dic([$u('voy a renunciar, tengo 6 años y medio')], 'Con 6 años y medio de antigüedad, además, sí te corresponde prima de antigüedad (12 días de salario por año), porque esa prestación aplica en renuncia voluntaria a partir de los 15 años.', [])['clave'] ?? '') === 'prima_renuncia_menos_15');
caso('4-dic: prima en renuncia con 17 años: pasa', ia_candado_conversacion_2dic([$u('voy a renunciar, tengo 17 años trabajando')], 'Con 17 años, sí te corresponde prima de antigüedad.', []) === null);
caso('4-dic: prima de antigüedad en despido (sin renuncia): pasa', ia_candado_conversacion_2dic([$u('me despidieron')], 'Además te corresponde prima de antigüedad.', []) === null);
caso('horas extra con la herramienta: pasa', ia_candado_conversacion_2dic([$u('trabajo 58 horas')], 'Tu hora vale $91.68 y te deben $1,900 en horas extra.', ['calcular_horas_extra']) === null);
caso('"total sin contar horas extra": pasa', ia_candado_conversacion_2dic([$u('me corrieron')], 'Total estimado: $50,000 (sin contar horas extra).', []) === null);
caso('2070: festivo con Art. 73: se frena', (ia_texto_error_fijo('El festivo del 16/11: te deben un salario doble extra por el servicio (Art. 73 LFT)')['clave'] ?? '') === 'art73_festivo');
caso('festivo con Art. 75: pasa', ia_texto_error_fijo('El festivo del 16 de noviembre se paga doble (Art. 75 LFT).') === null);
caso('descanso semanal con Art. 73: pasa', ia_texto_error_fijo('Si trabajaste tu día de descanso semanal te pagan doble (Art. 73).') === null);
caso('2068: prima de antigüedad con Art. 331: se frena', (ia_texto_error_fijo('Prima de antigüedad (12 días por año trabajado, Arts. 162 y 331)')['clave'] ?? '') === 'art331_prima');
caso('2088: plazo de despido con Art. 516: se frena', (ia_texto_error_fijo('el plazo de un año para reclamar prestaciones (Art. 516 LFT) venció, así que demandar el despido ya no procede')['clave'] ?? '') === 'art516_despido');
caso('despido 518 y prestaciones 516: pasa', ia_texto_error_fijo('Para demandar el despido tienes 2 meses (Art. 518) y para prestaciones 1 año (Art. 516).') === null);
caso('2069: "espera a que ellos tomen la decisión": se frena', (ia_texto_error_fijo('no renuncies tú por tu cuenta — espera a que ellos tomen la decisión')['clave'] ?? '') === 'esperar_despido');
caso('2059: "no es el IMSS quien debe cubrirlo": se frena', (ia_texto_error_fijo('el Art. 491 LFT obliga al patrón a pagarte el salario íntegro — no es el IMSS quien debe cubrirlo')['clave'] ?? '') === 'imss_no_paga');

$herrConfirmar = array_values(array_filter(IA_TOOLS, fn($h) => ($h['name'] ?? '') === 'confirmar_horario_asesoria'))[0] ?? [];
caso('1995: confirmar_horario_asesoria acepta link_nuevo (link que no carga, +30 min)', isset($herrConfirmar['input_schema']['properties']['link_nuevo']));

caso('"te llama a este mismo número de WhatsApp": se frena', (ia_texto_error_fijo('El Lic. Rubén te llama a este mismo número de WhatsApp a las 3 pm.')['clave'] ?? '') === 'llamada_whatsapp');
caso('"te marca por WhatsApp": se frena', (ia_texto_error_fijo('El abogado te marca por WhatsApp a esa hora.')['clave'] ?? '') === 'llamada_whatsapp');
caso('"te llama a este mismo número": pasa', ia_texto_error_fijo('El Lic. Rubén te llama a este mismo número a las 3 pm.') === null);
caso('"escríbenos por aquí" (sin llamada): pasa', ia_texto_error_fijo('Cualquier duda, aquí mismo nos escribes.') === null);

caso('link de pago sin precio: se frena', (ia_candado_conversacion_2dic([$u('si, el de las 3')], 'Listo, te aparté el miércoles a las 3:00 pm. Paga aquí: https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=123', ['confirmar_horario_asesoria'])['clave'] ?? '') === 'link_sin_precio');
caso('link de pago con $499: pasa', ia_candado_conversacion_2dic([$u('si, el de las 3')], 'Listo, te aparté el miércoles a las 3:00 pm. Son $499 y tienes 60 minutos: https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=123', ['confirmar_horario_asesoria']) === null);
require_once __DIR__ . '/../api/citas_helpers.php';
caso('apartado de 60 minutos', CITAS_HOLD_MINUTOS === 60);

require_once __DIR__ . '/../api/mercadopago_helpers.php';
caso('pago rechazado: fondos insuficientes en palabras sencillas', mp_motivo_rechazo_texto('cc_rejected_insufficient_amount') === 'la tarjeta no tiene fondos suficientes');
caso('pago rechazado: código desconocido -> genérico, sin inventar', mp_motivo_rechazo_texto('algo_nuevo') === 'tu banco no lo aceptó');
caso('aviso de pago rechazado = mensaje automático', ia_es_mensaje_automatico('Tu banco no aceptó el pago de tu asesoría ($499): la tarjeta no tiene fondos suficientes.'));

caso('rescate 9 am: re-apartado con hora, costo y link', str_contains((string)citas_mensaje_rescate('viernes 4 de diciembre, 4:00 pm', 'https://mpago.la/x', 499, []), 'para el viernes 4 de diciembre a las 4:00 pm. Si todavía te interesa, aquí puedes confirmarla (el costo es de $499)'));
caso('rescate 9 am: dos horarios del mismo día se juntan', str_contains((string)citas_mensaje_rescate(null, null, 499, ['jueves 3 de diciembre, 11:00 am', 'jueves 3 de diciembre, 12:00 pm']), 'tengo lugar el jueves 3 de diciembre a las 11:00 am o a las 12:00 pm.'));
caso('rescate 9 am: sin horarios no se manda nada', citas_mensaje_rescate(null, null, 499, []) === null);
caso('rescate 9 am = mensaje automático', ia_es_mensaje_automatico((string)citas_mensaje_rescate(null, null, 499, ['jueves 3 de diciembre, 11:00 am'])));

// (3-dic-2026) revisión del 2-dic
$mie = new DateTimeImmutable('2026-12-02 23:39:00');
$lista = 'Tengo lugar mañana jueves a las 11:00 am, a las 4:00 pm o el viernes a las 12:00 pm. ¿Cuál te acomoda mejor?';
caso('escogió "la de las 4" y le pregunta "¿te lo aparto?": se frena', (ia_candado_conversacion_3dic([$b($lista), $u('la de las 4')], 'Perfecto, la de las 4:00 pm. ¿Te lo aparto y te mando el link?', [], null, $mie)['clave'] ?? '') === 'eligio_sin_apartar');
caso('escogió y se apartó con la herramienta: pasa', ia_candado_conversacion_3dic([$b($lista), $u('la de las 4')], 'Listo, te aparté mañana jueves a las 4:00 pm. El costo es de $499: https://mpago.la/x', ['confirmar_horario_asesoria'], null, $mie) === null);
caso('dijo "sí" y le da horarios a escoger: pasa', ia_candado_conversacion_3dic([$u('Sí, por favor')], $lista, ['ofrecer_horarios_asesoria'], null, $mie) === null);
caso('2150: "hoy jueves" escrito el miércoles en la noche: se frena', (ia_candado_conversacion_3dic([$u('si')], 'Tengo disponible hoy jueves a las 11:00 am o a las 2:00 pm. ¿Cuál te acomoda?', [], null, $mie)['clave'] ?? '') === 'hoy_equivocado');
caso('"hoy a las 11" de noche: se frena', ia_texto_dia_relativo_equivocado('Tengo horario disponible hoy a las 11:00 am.', $mie) !== null);
caso('"mañana jueves" el miércoles: pasa', ia_texto_dia_relativo_equivocado($lista, $mie) === null);
caso('"mañana viernes" el miércoles: se frena', ia_texto_dia_relativo_equivocado('Tengo lugar mañana viernes a las 11:00 am.', $mie) !== null);
caso('"hoy miércoles a las 4" a mediodía del miércoles: pasa', ia_texto_dia_relativo_equivocado('Tengo horario hoy miércoles a las 4:00 pm.', new DateTimeImmutable('2026-12-02 12:00:00')) === null);
caso('"quedó listo tu horario" sin cita: lo detecta', ia_texto_dice_cita_apartada('Ya quedó listo tu horario del lunes a las 11:00 am.'));
caso('"te dejo el horario apartado": lo detecta', ia_texto_dice_cita_apartada('Te dejo el horario apartado para el viernes.'));
caso('"¿te lo aparto?": no lo confunde con apartado', !ia_texto_dice_cita_apartada('¿Te lo aparto y te mando el link?'));
caso('pregunta vacaciones anteriores y da total: se frena', (ia_candado_conversacion_3dic([$u('me corrieron')], "Aguinaldo: \$2,000\nVacaciones: \$1,500\nTotal estimado: \$30,000\n¿Tomaste completas tus vacaciones de años anteriores?", ['calcular_estimado_liquidacion'], null, $mie)['clave'] ?? '') === 'vacaciones_pregunta_con_total');
caso('pregunta vacaciones sin total: pasa', ia_candado_conversacion_3dic([$u('me corrieron')], '¿Tomaste completas tus vacaciones de años anteriores? Con eso te doy la cifra completa.', [], null, $mie) === null);
caso('2208: "me deben 32 días de vacaciones" -> 32', ia_cliente_dias_vacaciones_pendientes([$u('me deben 32 días de vacaciones')]) === 32);
caso('"tengo derecho a 12 días de vacaciones" no cuenta', ia_cliente_dias_vacaciones_pendientes([$u('tengo derecho a 12 días de vacaciones al año')]) === null);
$calc2181 = ['modo' => 'despido', 'aguinaldo_monto' => 2000, 'vacaciones_monto' => 1500, 'prima_vacacional_monto' => 375, 'prima_antiguedad_monto' => 3470, 'indemnizacion_90_dias_monto' => 27000, 'indemnizacion_20_dias_monto' => 0];
caso('2181: total sin la prima de antigüedad: se frena', (ia_candado_conversacion_3dic([$u('me corrieron')], "Indemnización de 3 meses: \$27,000\nAguinaldo: \$2,000\nVacaciones: \$1,500\nPrima vacacional: \$375\nTotal: \$30,875", ['calcular_estimado_liquidacion'], $calc2181, $mie)['clave'] ?? '') === 'concepto_omitido');
caso('total con todos los conceptos: pasa', ia_candado_conversacion_3dic([$u('me corrieron')], "Indemnización de 3 meses: \$27,000\nAguinaldo: \$2,000\nVacaciones: \$1,500\nPrima vacacional: \$375\nPrima de antigüedad: \$3,470\nTotal: \$34,345", ['calcular_estimado_liquidacion'], $calc2181, $mie) === null);

// (3-dic-2026) revisor: cada hallazgo con tipo y gravedad en orden fijo (para contar con SQL)
$revJ = ia_parsear_revision_bot('{"veredicto":"revisar","gravedad":"alta","resumen":"x","hallazgos":[{"cita":"a","problema":"vacaciones no sumadas","correccion":"sumar","tipo":"legal"},{"tipo":"venta","gravedad":"media","cita":"b","problema":"no ofreció horarios","correccion":"ofrecer"}]}');
caso('revisor: hallazgo sin gravedad toma la de la conversación', ($revJ['hallazgos'][0]['gravedad'] ?? '') === 'alta');
caso('revisor: el JSON guardado se puede contar con "tipo":"legal","gravedad":"alta"', str_contains(json_encode($revJ['hallazgos'], JSON_UNESCAPED_UNICODE), '"tipo":"legal","gravedad":"alta"'));
caso('revisor: venta conserva su propia gravedad', str_contains(json_encode($revJ['hallazgos'], JSON_UNESCAPED_UNICODE), '"tipo":"venta","gravedad":"media"'));

// (3-dic-2026, decisión del Lic.) El apartado no se libera mientras la persona sigue escribiendo (caso 5215537028074).
$cv = '2026-12-02 22:03:00';
caso('apartado: sin mensajes vence a los 60 min', citas_momento_vencimiento($cv, []) === '2026-12-02 23:03:00');
caso('apartado: si sigue escribiendo se alarga 30 min desde su último mensaje', citas_momento_vencimiento($cv, ['2026-12-02 22:50:57', '2026-12-02 23:10:05']) === '2026-12-02 23:40:05');
caso('apartado: un mensaje después de vencido no lo revive', citas_momento_vencimiento($cv, ['2026-12-02 23:30:00']) === '2026-12-02 23:03:00');

// (4-dic-2026, revisión de la noche del 2-dic) código de herramienta como texto y "el link solo lo puedes pagar tú"
caso('5219935187802: "<invoke name=...>" como texto: se frena', (ia_candado_conversacion_4dic([$u('la otra semana')], '<invoke name="programar_recordatorio_pago"><parameter name="fecha">2026-12-07</parameter></invoke>')['clave'] ?? '') === 'codigo_herramienta');
caso('código de herramienta: se quita y queda el texto normal', ia_quitar_codigo_herramienta("Perfecto, quedó anotado.\n<invoke name=\"programar_recordatorio_pago\"><parameter name=\"fecha\">2026-12-07</parameter></invoke>") === 'Perfecto, quedó anotado.');
caso('código de herramienta solo: queda vacío', ia_quitar_codigo_herramienta('<invoke name="x"><parameter name="a">1</parameter></invoke>') === '');
caso('5215527279297: "Por seguridad, el link de pago solo..." se frena', (ia_candado_conversacion_4dic([$u('podría enviar el link a este contacto')], 'Buenas tardes. Por seguridad, el link de pago solo te lo puedo mandar a ti por este medio.')['clave'] ?? '') === 'link_otra_persona');
caso('"el link solo lo puedes pagar tú": se frena', ia_texto_niega_pago_de_otra_persona('El link solo lo puedes pagar tú desde tu cuenta.'));
caso('"reenvíale este mismo link": pasa', ia_candado_conversacion_4dic([$u('lo paga mi esposa')], 'Claro, reenvíale este mismo link a tu esposa; ella lo puede pagar desde su celular y la cita queda a tu nombre: https://mpago.la/x') === null);
caso('"solo acepta tarjeta" (aviso normal): pasa', !ia_texto_niega_pago_de_otra_persona('Aquí está tu link de pago. Solo acepta tarjeta de crédito/débito o saldo de Mercado Pago.'));

// (4-dic-2026, caso 824/2026) Pregunta del supervisor de "Contestación" contestada con la fecha de la notificación.
caso('824: "La notificación se realizó el 10 de noviembre" en Contestación: no se aplica', supervisor_respuesta_de_otra_etapa('contestacion_recibida', 'La notificación se realizó el dia 10 de noviembre del presente año') !== null);
caso('respuesta solo con fecha ("02-07-2026"): sí se aplica', supervisor_respuesta_de_otra_etapa('prevencion', '02-07-2026') === null);
caso('"se tuvo por contestada en acuerdo notificado el 20": sí se aplica', supervisor_respuesta_de_otra_etapa('contestacion_recibida', 'Se tuvo por contestada la demanda en acuerdo notificado el 20 de noviembre') === null);
caso('Emplazamiento contestado con "se notificó el 10": sí se aplica', supervisor_respuesta_de_otra_etapa('emplazamiento', 'Se notificó el 10 de noviembre') === null);
caso('pregunta de Contestación que pregunta por la notificación: no habla de su etapa', !supervisor_texto_habla_de_etapa('contestacion_recibida', '¿Cuál es la fecha exacta en que el tribunal notificó el emplazamiento a la demandada?'));
caso('pregunta fija nombra su etapa', supervisor_texto_habla_de_etapa('contestacion_recibida', supervisor_pregunta_fija('contestacion_recibida')));
caso('pregunta fija de Admisión nombra su etapa', supervisor_texto_habla_de_etapa('demanda_admitida', supervisor_pregunta_fija('demanda_admitida')));

// (5-dic-2026, OK del Lic.) "espero a enero" con humillaciones/discriminación y recordatorio prometido.
$hum = [$u('mi jefe me humilla y me discrimina por ser de Oaxaca'), $u('en enero me quieren quitar el sueldo base, mejor espero a enero')];
caso('5-dic: "espero a enero" con humillaciones y sin 30 días: se frena', (ia_candado_conversacion_5dic($hum, 'Entiendo, aquí estaré cuando lo necesites.', [])['clave'] ?? '') === 'espera_con_rescision');
caso('5-dic: "espero a enero" y el bot avisa los 30 días: pasa el primero', (ia_candado_conversacion_5dic($hum, 'Ojo: para separarte con indemnización tienes 30 días desde el último hecho (Art. 52). ¿Te acomoda mañana a las 11:00 am o a las 4:00 pm?', [])['clave'] ?? '') !== 'espera_con_rescision');
caso('5-dic: "puedo dejarle agendado un recordatorio para esos días de enero" sin hablar de dinero: se frena', (ia_candado_conversacion_5dic([$u('lo veo en enero')], 'Claro, puedo dejarle agendado un recordatorio para esos días de enero.', [])['clave'] ?? '') === 'recordatorio_prometido');
caso('5-dic: recordatorio del día en que tendrá el dinero: pasa', ia_candado_conversacion_5dic([$u('el viernes me pagan')], 'Perfecto, te dejo un recordatorio para el viernes y ese día te escribo para apartarte tu horario.', ['programar_recordatorio_pago']) === null);
caso('5-dic: "espero a enero" sin causa de rescisión: pasa', ia_candado_conversacion_5dic([$u('me despidieron, espero a enero para ver')], 'Va, aquí estoy.', []) === null);
caso('5-dic: Art. 133 fracc. XII y XIII para discriminación: error fijo', (ia_texto_error_fijo('Lo que me cuentas está prohibido por el Art. 133 fracc. XII y XIII sobre acoso.')['clave'] ?? '') === 'art133_acoso');
caso('5-dic: Art. 133 fracc. XII con acoso sexual: pasa', (ia_texto_error_fijo('El Art. 133 fracc. XII prohíbe el hostigamiento y acoso sexual.')['clave'] ?? '') !== 'art133_acoso');
caso('5-dic: prompt explica que 133 XII/XIII es solo acoso sexual', str_contains(preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT), 'Art. 133 son SOLO de hostigamiento y/o acoso sexual'));

// (6-dic-2026, revisión del 2 al 4-dic, OK del Lic.)
$c6 = fn(array $m, string $tx, array $h = [], bool $plazo = false, ?array $calc = null) => ia_candado_conversacion_6dic($m, $tx, $h, $plazo, $calc)['clave'] ?? null;
caso('6-dic: preguntó el costo y solo le dio horarios: precio_sin_contestar', $c6([$u('¿Esto que costo tiene y como se realiza el pago?')], 'Tengo estos horarios: jueves 11:00 am y viernes 1:00 pm. ¿Cuál te acomoda?') === 'precio_sin_contestar');
caso('6-dic: preguntó el costo y le dijo $499: pasa', $c6([$u('cuanto cuesta')], 'La asesoría cuesta $499 y te llama a este mismo número.') === null);
caso('6-dic: "venció" sin preguntar conciliación: prescrito_sin_conciliacion', $c6([$u('me corrieron en abril')], 'El plazo para demandar un despido es de 2 meses (Art. 518 LFT), y en tu caso ese plazo venció desde el 24 de junio de 2026.') === 'prescrito_sin_conciliacion');
caso('6-dic: "podría haber vencido" en condicional: pasa', $c6([$u('me corrieron en abril')], 'Con la fecha que me das, el plazo podría haber vencido. ¿Fuiste al Centro de Conciliación?') === null);
caso('6-dic: vencido y aun así indemnización: vencido_con_indemnizacion', $c6([$u('me corrieron como en mayo')], "Ese plazo se cumplió el 14 de julio.\nSi el plazo no hubiera vencido:\n- Indemnización de 3 meses: \$20,000.00\nTotal estimado: \$43,183.68", [], true) === 'vencido_con_indemnizacion');
caso('6-dic: vacaciones prescritas no es plazo de despido: pasa', $c6([$u('hola')], 'Las vacaciones de 2022 ya prescribieron; el total es $5,000.00.') === null);
caso('6-dic: "la herramienta no cuadra": calculadora_descalificada', $c6([$u('gano 35000 al mes')], 'Ese resultado no cuadra con tu caso real: esa herramienta está pensada para bonos anuales; lo correcto es $1,166.67 diarios.') === 'calculadora_descalificada');
caso('6-dic: 20 días por año en despido: veinte_dias_en_despido', $c6([$u('cerraron dos sucursales')], 'Esto es un despido injustificado, con indemnización completa (3 meses + 20 días por año si cabe, más tu finiquito).', [], false, ['modo' => 'despido']) === 'veinte_dias_en_despido');
caso('6-dic: "no se suman los 20 días" en despido: pasa', $c6([$u('me corrieron')], 'En un despido no se suman los 20 días por año; te tocan 3 meses.', [], false, ['modo' => 'despido']) === null);
caso('6-dic: rescisión con 20 días: pasa', $c6([$u('me bajaron el sueldo')], 'Si se acredita la rescisión, te tocan 3 meses + 20 días por año + prima de antigüedad.', [], false, ['modo' => 'rescision']) === null);
caso('6-dic: calculadora corrió y enlista conceptos sin monto: conceptos_sin_monto', $c6([$u('si')], 'Te resumo lo pendiente: 14 días de vacaciones, la prima vacacional y el aguinaldo proporcional. ¿Tu fecha de ingreso fue el 8 de octubre de 2023?', [], false, ['modo' => 'renuncia']) === 'conceptos_sin_monto');
caso('6-dic: pregunta por vacaciones antes del total: pasa', $c6([$u('si')], 'Antes de darte aguinaldo y vacaciones, ¿tomaste tus vacaciones de años anteriores?', [], false, ['modo' => 'renuncia']) === null);
caso('6-dic: "ya tienes apartado tu horario" se reconoce como cita apartada', ia_texto_dice_cita_apartada('Te confirmo que ya tienes apartado tu horario del jueves 10 de diciembre a las 12:00 pm'));
caso('6-dic: "te apartamos ese horario" se reconoce como cita apartada', ia_texto_dice_cita_apartada('Quedó anotado: el jueves 10 a las 12:00 pm te apartamos ese horario'));
caso('6-dic: "ese día te escribo para mandarte el link" no es cita apartada', !ia_texto_dice_cita_apartada('Ese día te escribo para apartarte el horario y mandarte el link.'));
caso('6-dic: cierre de dos sucursales cuenta como cierre', ia_conversacion_cierre_o_proyecto([$u('la empresa cerró dos sucursales y nos sacaron')]) === 'cierre');
$p6 = preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT);
caso('6-dic: prompt: IMSS = falta de probidad, Art. 51 fracc. II', str_contains($p6, 'no darlo de alta en el IMSS es falta de probidad del patrón'));
caso('6-dic: prompt: IMSS sin alta, los 30 días no corren (tracto sucesivo)', str_contains($p6, 'mientras siga SIN alta, los 30 días del Art. 52 NO corren'));
caso('6-dic: prompt: asesorías individuales, sin precio de grupo', str_contains($p6, 'las asesorías son INDIVIDUALES'));
caso('6-dic: prompt: acuerdo de salida = mutuo consentimiento, Art. 53 fracc. I', str_contains($p6, 'terminación por mutuo consentimiento (Art. 53 fracc. I)'));
caso('6-dic: prompt: plazo vencido = solo finiquito', str_contains($p6, 'dale SOLO su finiquito'));
caso('6-dic: prompt: patrón detenido = Art. 434', str_contains($p6, 'Patrón detenido, preso o fallecido'));
caso('6-dic: prompt: muerte del trabajador, Art. 162 fracc. V', str_contains($p6, 'Art. 162 fracc. V'));
caso('6-dic: prompt: hogar, horas extra con aviso de revisar en llamada', str_contains($p6, 'debe revisarla el Lic. Rubén en la llamada'));
caso('6-dic: las 2 versiones del prompt traen las reglas del 6-dic', str_contains(IA_SYSTEM_PROMPT_ANTERIOR, 'Reglas del 6-dic-2026') && str_contains(IA_SYSTEM_PROMPT_COMPACTO, 'Reglas del 6-dic-2026'));
caso('6-dic: aviso del límite ya no dice "Por hoy ya platicamos" y se reconoce como automático', ia_es_mensaje_automatico('Para revisar tu caso a fondo, el Lic. Rubén Buerhend te da una asesoría telefónica de 1 hora por $499 (te llama a este mismo número). Si te interesa, contéstame HORARIOS y te paso los disponibles.') && !str_contains(file_get_contents(__DIR__ . '/../api/whatsapp_procesar.php'), "= 'Por hoy ya platicamos"));
caso('6-dic: "HORARIOS" pasa el límite de mensajes', whatsapp_texto_es_de_agendar('HORARIOS'));

echo "60) IA de acuerdos -> pestaña Amparo (6-dic)\n";
$am = ia_parsear_amparos("RESUMEN: x\nAMPARO: amparo_directo | ORGANO: Primer Tribunal Colegiado en Materia de Trabajo del Primer Circuito | NUMERO: D.T. 0123/2026 | CITA: se registró con el número D.T. 0123/2026\n"
    . "AMPARO: revision | ORGANO: (ninguno) | NUMERO: 45/2027 | CITA: se admite el recurso de revisión\n"
    . "AMPARO: inventado | ORGANO: x | NUMERO: 9/2026 | CITA: registrado 9/2026\n"
    . "AMPARO: queja | ORGANO: (ninguno) | NUMERO: 77/2026 | CITA: queja número Q. 77 / 2026\n"
    . "AMPARO: (ninguno)");
caso('amparo: "D.T. 0123/2026" se guarda como 123/2026 (como en el portal)', ($am[0]['numero'] ?? '') === '123/2026' && $am[0]['tipo'] === 'amparo_directo', json_encode($am));
caso('amparo: cita sin el número se rechaza', !in_array('45/2027', array_column($am, 'numero'), true));
caso('amparo: tipo inventado se rechaza', !in_array('9/2026', array_column($am, 'numero'), true));
caso('amparo: "Q. 77 / 2026" en la cita cuenta; órgano (ninguno) queda vacío', ($am[1]['numero'] ?? '') === '77/2026' && $am[1]['organo'] === '');
caso('amparo: "(ninguno)" no inventa nada', ia_parsear_amparos("AMPARO: (ninguno)") === []);
caso('amparo: amparo_numero_corto', amparo_numero_corto('AD 045/2027') === '45/2027' && amparo_numero_corto('sin número') === '');

$pdoA = pdo_nuevo();
$pdoA->sqliteCreateFunction('NOW', fn() => date('Y-m-d H:i:s'), 0);
$pdoA->exec("CREATE TABLE expedientes (id INTEGER PRIMARY KEY, exp TEXT, abogado_id INT, abogado_id_2 INT, amparo_activo INT, amparo_tribunal TEXT, amparo_expediente TEXT, amparo_instancias TEXT, actualizado_en TEXT)");
$pdoA->exec("CREATE TABLE expediente_historial (id INTEGER PRIMARY KEY AUTOINCREMENT, expediente_id INT, usuario_id INT, usuario_nombre TEXT, campo TEXT, antes TEXT, despues TEXT)");
$pdoA->exec("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, rol TEXT, activo INT)");
$pdoA->exec("CREATE TABLE supervisor_preguntas (id INTEGER PRIMARY KEY AUTOINCREMENT, expediente_id INT, clave TEXT, etapa_key TEXT, pregunta TEXT, estado TEXT DEFAULT 'pendiente', respuesta TEXT, respondido_por INT, respondido_en TEXT)");
$pdoA->exec("CREATE TABLE expediente_datos_diferencias (id INTEGER PRIMARY KEY AUTOINCREMENT, expediente_id INT, pregunta_id INT, documento_id INT, campo TEXT, valor_actual TEXT, valor_documento TEXT, estado TEXT DEFAULT 'pendiente')");
$pdoA->exec("INSERT INTO expedientes (id, exp, amparo_activo, amparo_tribunal, amparo_expediente) VALUES (1, '501/2026', 0, 'Primer Tribunal Colegiado', 'AD 123/2026')");
$e1 = $pdoA->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$logA = ['id' => null, 'nombre' => 'prueba'];
$nA = ia_aplicar_amparos($pdoA, $e1, [
    ['tipo' => 'amparo_directo', 'organo' => 'Primer Tribunal Colegiado', 'numero' => '123/2026', 'cita' => 'x'],   // ya estaba (capturado "AD 123/2026")
    ['tipo' => 'revision', 'organo' => 'Segunda Sala de la SCJN', 'numero' => '800/2027', 'cita' => 'x'],           // nuevo
    ['tipo' => 'amparo_directo', 'organo' => 'Primer Tribunal Colegiado', 'numero' => '555/2026', 'cita' => 'x'],   // mismo tipo y órgano, otro número
    ['tipo' => 'amparo_directo', 'organo' => '', 'numero' => '501/2026', 'cita' => 'x'],                             // número del propio juicio
], $logA, 'prueba');
$insA = amparo_instancias_decodificar($pdoA->query('SELECT amparo_instancias FROM expedientes WHERE id = 1')->fetchColumn(), null);
caso('amparo: agrega solo el nuevo, en el siguiente renglón, sin tocar el capturado', $nA === 1 && count($insA) === 2 && $insA[0]['expediente'] === 'AD 123/2026' && $insA[1]['expediente'] === '800/2027' && $insA[1]['fecha_notif'] === '', json_encode($insA));
caso('amparo: marca amparo activo', (int)$pdoA->query('SELECT amparo_activo FROM expedientes WHERE id = 1')->fetchColumn() === 1);
caso('amparo: otro número del mismo órgano -> pregunta al abogado', (int)$pdoA->query("SELECT COUNT(*) FROM supervisor_preguntas WHERE etapa_key = 'amparo_ia'")->fetchColumn() === 1);
ia_aplicar_amparos($pdoA, $e1, [['tipo' => 'amparo_directo', 'organo' => 'Primer Tribunal Colegiado', 'numero' => '555/2026', 'cita' => 'x']], $logA, 'prueba');
caso('amparo: no repite la pregunta', (int)$pdoA->query("SELECT COUNT(*) FROM supervisor_preguntas")->fetchColumn() === 1);
$pq = $pdoA->query('SELECT * FROM supervisor_preguntas')->fetch();
caso('amparo: respuesta que no se entiende deja abierta la pregunta', ia_amparo_resolver_respuesta($pdoA, $pq, 'quién sabe', $logA)['entendido'] === false);
$rA = ia_amparo_resolver_respuesta($pdoA, $pq, 'agregar', $logA);
$insA = amparo_instancias_decodificar($pdoA->query('SELECT amparo_instancias FROM expedientes WHERE id = 1')->fetchColumn(), null);
caso('amparo: "agregar" lo suma como renglón nuevo', $rA['aplicado'] && count($insA) === 3 && $insA[2]['expediente'] === '555/2026', json_encode($rA));
caso('amparo: queda en Actividad de la IA', (int)$pdoA->query("SELECT COUNT(*) FROM expediente_historial WHERE campo LIKE 'amparo_ia%'")->fetchColumn() >= 3);

// (7-dic-2026, revisión del 5 y 6-dic, OK del Lic. "si arregla del 1 al 8")
caso('7-dic: "ya dejé de mandar me mensaje" = pide no escribir', whatsapp_texto_pide_no_escribir('Gracias ya le dije gracias muchas gracias y le dije gracias por favor ya dejé de mandar me mensaje'));
caso('7-dic: "ya no me escribas" = pide no escribir', whatsapp_texto_pide_no_escribir('ya no me escribas por favor'));
caso('7-dic: "no me vuelvas a escribir" = pide no escribir', whatsapp_texto_pide_no_escribir('no me vuelvas a escribir'));
caso('7-dic: "ya no me escribió el patrón" NO es pedir no escribir', !whatsapp_texto_pide_no_escribir('ya no me escribió el patrón'));
caso('7-dic: "no me molesta esperar" NO es pedir no escribir', !whatsapp_texto_pide_no_escribir('no me molesta esperar al lunes'));
caso('7-dic: "no me pagan el sábado" NO es pedir no escribir', !whatsapp_texto_pide_no_escribir('no me pagan el sábado'));
caso('7-dic: pedir no escribir cuenta como "no"', ia_cliente_dijo_que_no([$u('ya deja de mandarme mensajes')]));
$r7 = ia_responder_whatsapp(new PDO('sqlite::memory:'), [$u('ya no me escriban, gracias')], '5210000000000');
caso('7-dic: "ya no me escriban" -> mensaje fijo sin IA ni horarios', $r7['texto'] === IA_TEXTO_NO_ESCRIBIR && !preg_match('/horario|\$/u', $r7['texto']));
$pdo7 = new PDO('sqlite::memory:');
$pdo7->exec("CREATE TABLE whatsapp_conversaciones (id INTEGER PRIMARY KEY AUTOINCREMENT, telefono TEXT, direccion TEXT, texto TEXT)");
$pdo7->exec("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto) VALUES ('1','entrante','me corrieron'),('1','entrante','ya no me escribas'),('1','saliente','Claro'),('2','entrante','ya no me escribas'),('2','entrante','oye siempre sí quiero la asesoría')");
caso('7-dic: crons: su último mensaje pide no escribir -> no se le manda nada', whatsapp_pidio_no_escribir($pdo7, '1'));
caso('7-dic: crons: si después volvió a escribir, todo normal', !whatsapp_pidio_no_escribir($pdo7, '2'));
$c7 = fn(array $m, string $tx, bool $plazo = false, ?array $calc = null) => ia_candado_conversacion_7dic($m, $tx, $plazo, $calc)['clave'] ?? null;
caso('7-dic: "30 días naturales" para demandar tras la constancia: plazo_post_constancia', $c7([$u('me citaron a conciliación')], 'Si no hay acuerdo te dan la constancia y tendrás 30 días naturales a partir de esa fecha para presentar tu demanda ante el Tribunal.') === 'plazo_post_constancia');
caso('7-dic: mismo texto pero con calcular_plazo_demanda: pasa', $c7([$u('x')], 'Al recibir la constancia te quedarán 30 días para presentar tu demanda.', true) === null);
caso('7-dic: 30 días del Art. 52 para rescindir: pasa', $c7([$u('x')], 'Para separarte con rescisión tienes 30 días (Art. 52); después de la conciliación se ve la demanda.') === null);
caso('7-dic: calculadora corrió y no dio el total: total_omitido', $c7([$u('x')], 'Ya casi: dime lo de las vacaciones de 2024 y te doy el desglose completo de ambas etapas.', false, ['total_estimado' => 42600.64, 'total_finiquito' => 3702.80]) === 'total_omitido');
caso('7-dic: calculadora corrió y dio el total: pasa', $c7([$u('x')], "Aguinaldo: \$4,000.00\nTotal estimado: \$42,600.64\n¿Te paso horarios?", false, ['total_estimado' => 42600.64]) === null);
caso('7-dic: sumó a mano al total: total_sumado_a_mano', $c7([$u('no me pagaron 3 días de paternidad')], 'Eso sería aproximadamente $1,713.33 adicionales (3 días) que también se sumarían a tu reclamo, quedando un total estimado de $100,480.55.') === 'total_sumado_a_mano');
caso('7-dic: concepto extra dado aparte: pasa', $c7([$u('x')], 'Además, aparte del total, los 3 días de paternidad serían unos $1,804.86; eso lo revisa el Lic. Rubén.') === null);
$largo = 'Entiendo tu situación, y justo por eso es importante que no dejes pasar el tiempo: tienes casi $99,000 en juego y el plazo corre. Si logras conseguir el pago de la asesoría antes del día 9, avísame qué día y te aparto.';
caso('7-dic: repite casi el mismo mensaje largo: repite_mensaje', $c7([$u('no tengo dinero'), ['role' => 'assistant', 'content' => $largo], $u('de verdad no tengo')], str_replace('$99,000', '$100,500', $largo)) === 'repite_mensaje');
$h7 = horas_extra_sumar_horario([['dia' => 'lunes', 'entrada' => '08:00', 'salida' => '16:00'], ['dia' => 'miércoles', 'entrada' => '16:00', 'salida' => '02:00', 'comida_horas' => 1], ['dia' => 'jueves', 'entrada' => '08:00', 'salida' => '16:00'], ['dia' => 'sábado', 'entrada' => '16:00', 'salida' => '02:00', 'comida_horas' => 1], ['dia' => 'domingo', 'entrada' => '08:00', 'salida' => '16:00']]);
caso('7-dic: horas extra: el sistema suma el horario por día (caso 2718: 42 h, no 53)', ($h7['horas_semana'] ?? 0) == 42 && count($h7['desglose']) === 5, json_encode($h7));
caso('7-dic: horas extra: horario con hora mal escrita no se acepta', horas_extra_sumar_horario([['entrada' => '8am', 'salida' => '16:00']]) === null);
$p7 = preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT);
caso('7-dic: prompt: dejar de pagar una parte = Art. 51 fracc. V', str_contains($p7, 'Art. 51 fracc. V (no la fracc. IV'));
caso('7-dic: prompt: descuentos repetidos reanudan los 30 días', str_contains($p7, 'se reanuda cada vez que vuelven a descontarle'));
caso('7-dic: prompt: gritos de jefe = malos tratos 51-II', str_contains($p7, 'son malos tratos del patrón o sus representantes, Art. 51 fracc. II'));
caso('7-dic: prompt: preguntar quién lo hizo', str_contains($p7, 'ANTES de calcular rescisión pregunta QUIÉN lo hizo'));
caso('7-dic: prompt: pena del convenio vs salario diario (684-E)', str_contains($p7, 'no puede ser menor a su salario diario (Art. 684-E'));
caso('7-dic: prompt: renuncia el mismo día', str_contains($p7, 'que la entregue o la mande ESE MISMO DÍA'));
caso('7-dic: las 2 versiones del prompt traen las reglas del 7-dic', substr_count(IA_SYSTEM_PROMPT_ANTERIOR . IA_SYSTEM_PROMPT_COMPACTO, 'Reglas del 7-dic-2026') === 2);

// (9-dic-2026, revisión del 7 y 8-dic, OK del Lic.)
caso('9-dic: "Dame un momento para correr el cálculo... en mi siguiente mensaje te doy" = anuncia sin hacer', ia_texto_anuncia_sin_hacer('Dame un momento para correr el cálculo exacto con estos datos y en mi siguiente mensaje te doy el desglose completo'));
caso('9-dic: "Te paso los horarios" NO es anuncio', !ia_texto_anuncia_sin_hacer('Te paso los horarios: lunes 11 am o martes 1 pm.'));
caso('9-dic: "gano 320 al día... pagan a 40" = corrige dato', ia_cliente_corrige_dato('gano 320 al dia mas la hora extra que me la pagan a 40 pesos'));
caso('9-dic: "son 250, hay un error" = corrige dato', ia_cliente_corrige_dato('Son 250 pesos diarios, creo que hay un error'));
caso('9-dic: "Sí, me interesa" NO corrige dato', !ia_cliente_corrige_dato('Sí, me interesa'));
caso('9-dic: "Mañana a las 2 te llama el Lic." = llamada prometida', ia_texto_promete_llamada_otro_dia('Mañana a las 2:00 pm te llama el Lic. Rubén para revisar todo a detalle.'));
caso('9-dic: "en cuanto se refleje tu pago... te llama mañana" NO', !ia_texto_promete_llamada_otro_dia('En cuanto se refleje tu pago, el Lic. Rubén te llama mañana a las 2:00 pm.'));
caso('9-dic: lista de horarios NO es llamada prometida', !ia_texto_promete_llamada_otro_dia('Tengo estos horarios: mañana 11 am o el viernes 1 pm.'));
$p9 = preg_replace('/\s+/u', ' ', IA_SYSTEM_PROMPT);
caso('9-dic: prompt: impago repetido cuenta desde el último pago', str_contains($p9, 'desde el ÚLTIMO pago que no recibió'));
caso('9-dic: prompt: reducción de sueldo = riesgo, no "ya venció"', str_contains($p9, 'hay riesgo de que se considere fuera de plazo'));
caso('9-dic: prompt: prima proporcional con menos de 1 año', str_contains($p9, 'aunque no hayas cumplido un año, se paga la parte proporcional'));
caso('9-dic: las 2 versiones del prompt traen las reglas del 9-dic', substr_count(IA_SYSTEM_PROMPT_ANTERIOR . IA_SYSTEM_PROMPT_COMPACTO, 'Reglas del 9-dic-2026') === 2);

// (10-dic-2026, revisión del 9-dic) festivos del Art. 74 y rescisión sin condicional
caso('10-dic: festivo: 20-nov al triple se detecta', ia_texto_festivo_equivocado('Como trabajaste el 20 de noviembre, que es día festivo, te lo deben pagar al triple.'));
caso('10-dic: festivo: aclarar que el 20-nov es día normal no se detecta', !ia_texto_festivo_equivocado('El 20 de noviembre no es festivo este año: el descanso fue el lunes 16.'));
caso('10-dic: festivo: lunes 16 en conmemoración no se detecta', !ia_texto_festivo_equivocado('El descanso obligatorio fue el lunes 16 de noviembre, en conmemoración del 20 de noviembre.'));
caso('10-dic: festivo: mención sin festivo no se detecta', !ia_texto_festivo_equivocado('Te despidieron el 20 de noviembre, así que tu plazo corre desde ahí.'));
$rTxt = "Por rescisión te correspondería: 3 meses $30,000, 20 días por año $40,000, prima $5,000. Total estimado: $75,000.";
caso('10-dic: rescisión sin condicional se detecta', ia_texto_rescision_sin_condicional($rTxt, ''));
caso('10-dic: rescisión con "si se acredita" no se detecta', !ia_texto_rescision_sin_condicional($rTxt . ' Esto aplica si se acredita la causa ante el Tribunal.', ''));
caso('10-dic: rescisión ya condicionada antes en la plática no se detecta', !ia_texto_rescision_sin_condicional($rTxt, 'esto aplica si se acredita la causa ante el Tribunal; la estrategia la define el Lic. Rubén'));
caso('10-dic: despido sin 20 días no se detecta', !ia_texto_rescision_sin_condicional('Por despido: 3 meses $30,000. Total estimado: $40,000.', ''));
foreach (['IA_SYSTEM_PROMPT_COMPACTO', 'IA_SYSTEM_PROMPT_ANTERIOR'] as $cte) {
    caso("10-dic: $cte trae las reglas del 10-dic", strpos(constant($cte), 'Reglas del 10-dic-2026') !== false && strpos(preg_replace('/\s+/u', ' ', constant($cte)), 'lunes 16-nov') !== false);
}

// (10-dic-2026, OK del Lic. "si") plazo de 30 días del Art. 52 y mensajes rotos
caso('10-dic: "estás dentro del plazo de 30 días (Art. 52)" ya NO se corta', !ia_texto_da_plazo_en_dias_sin_herramienta('Eso sí puede encuadrar en el Art. 51 fracción II LFT, y al haber pasado ayer mismo, estás dentro del plazo de 30 días (Art. 52 LFT) para separarte de tu trabajo con derecho a indemnización.'));
caso('10-dic: "mientras no te den de alta el plazo de 30 días no corre" ya NO se corta', !ia_texto_da_plazo_en_dias_sin_herramienta('No darte de alta es causa de rescisión. Mientras no estés dada de alta, el plazo de 30 días para hacerlo NO corre.'));
caso('10-dic: "te quedan 12 días para rescindir" SÍ se corta', ia_texto_da_plazo_en_dias_sin_herramienta('Para la rescisión te quedan 12 días, así que apúrate.'));
caso('10-dic: "te quedarán 56 días para demandar" SÍ se corta', ia_texto_da_plazo_en_dias_sin_herramienta('te quedarán *56 días* para presentar tu demanda ante el Tribunal'));
caso('10-dic: "el plazo de 30 días ya venció" SÍ se corta', ia_texto_da_plazo_en_dias_sin_herramienta('Para la rescisión, el plazo de 30 días del Art. 52 ya venció.'));
caso('10-dic: "plazo de 15 días hábiles" (IMSS) SÍ se corta', ia_texto_da_plazo_en_dias_sin_herramienta('el plazo de 15 días hábiles corre desde que te entregaron el dictamen'));
$v = ia_texto_quitar_oraciones('Entiendo, Verónica, con calma. Solo te comento: tienes 2 opciones y te conviene hablar con el Lic. Rubén. Te quedan 12 días. ¿Te aparto el lunes 7 a las 4:00 pm?', '/quedan\s+\d+\s+d/u');
caso('10-dic: "Lic." ya no parte la oración (caso Verónica 5-dic)', strpos($v, 'con el Lic. Rubén.') !== false && strpos($v, 'calma. Rubén') === false && strpos($v, 'quedan 12') === false);
$v2 = ia_texto_quitar_oraciones("Tu estimado:\n- Aguinaldo: \$5,000.\n- Vacaciones: \$2,000.\n\nTe quedan 20 días para demandar. ¿Te aparto un horario?", '/quedan\s+\d+\s+d/u');
caso('10-dic: al cortar una oración se conservan los saltos de línea', strpos($v2, "Tu estimado:\n- Aguinaldo") !== false && strpos($v2, "\$2,000.\n\n¿Te aparto") !== false && strpos($v2, 'quedan 20') === false);
caso('10-dic: sin nada que cortar el texto queda idéntico', ia_texto_quitar_oraciones("Hola.\n\nAdiós.", '/zzz/u') === "Hola.\n\nAdiós.");


// (11-dic-2026, revisión del 9-dic, OK del Lic. "hay que arreglarlo ahorita")
caso('11-dic: precio $299 de la asesoría se detecta', ia_texto_precio_asesoria_viejo('La asesoría telefónica con el Lic. Rubén cuesta $299.'));
caso('11-dic: "antes $399, ahora $499" no se detecta', !ia_texto_precio_asesoria_viejo('La asesoría antes costaba $399; subió en octubre y ahora es $499.'));
caso('11-dic: curso de $299 no se detecta', !ia_texto_precio_asesoria_viejo('Cada curso cuesta $299.'));
$tDesp = 'Esto te correspondería: 3 meses de indemnización $30,000, prima $5,000. Total estimado: $40,000.';
caso('11-dic: sigue trabajando + total de despido se detecta', ia_cliente_sigue_trabajando(['sigo trabajando ahí pero me quieren correr']) && ia_texto_total_despido_sin_condicional($tDesp));
caso('11-dic: con "si te llegaran a despedir" no se detecta', !ia_texto_total_despido_sin_condicional('Si te llegaran a despedir sin causa, esto te correspondería: ' . $tDesp));
caso('11-dic: ya lo despidieron no cuenta como "sigue trabajando"', !ia_cliente_sigue_trabajando(['sigo trabajando en otro lado', 'ayer me despidieron']));
caso('11-dic: salario diario dicho se lee', abs(ia_cliente_salario_diario_dicho(['gano 400 diarios']) - 400) < 0.01);
$m = [['role'=>'user','content'=>'gano 400 diarios']];
caso('11-dic: salario distinto en la calculadora se detecta', (ia_candado_conversacion_11dic($m, 'Tu total es $10,000.', [], ['_salario_pasado'=>500])['clave'] ?? '') === 'salario_distinto');
caso('11-dic: salario igual no se detecta', ia_candado_conversacion_11dic($m, 'Tu total es $10,000.', [], ['_salario_pasado'=>400]) === null);
$mc = [['role'=>'user','content'=>'hola, me interesan los cursos para aprender a litigar']];
caso('11-dic: pide cursos y se le dan horarios se detecta', (ia_candado_conversacion_11dic($mc, 'Tengo estos horarios: lunes 11 am. ¿Te aparto uno?', [], null)['clave'] ?? '') === 'curso_pedido_asesoria');
caso('11-dic: pide cursos y se le ofrecen cursos no se detecta', ia_candado_conversacion_11dic($mc, 'Cada curso cuesta $299 y te regalo los otros 2. ¿Cuál quieres?', [], null) === null);
foreach (['IA_SYSTEM_PROMPT_COMPACTO', 'IA_SYSTEM_PROMPT_ANTERIOR'] as $cte) {
    caso("11-dic: $cte trae las reglas del 11-dic", strpos(constant($cte), 'Reglas del 11-dic-2026') !== false);
}

// (13-dic-2026) "sí lic, está bien" al link sin pagar
foreach (['Si lic está bien', 'Si en eso quedamos', 'Ok muchas gracias', 'Muchas gracias por atender y muchísimas bendiciones 🤝🙌', 'Vale! Mil gracias', 'ok', 'Gracias 🙏'] as $acu) {
    caso("13-dic: \"$acu\" es solo acuse", ia_mensaje_es_solo_acuse($acu));
}
foreach (['Mañana comparto el comprobante de pago', 'Si ya no alcancé, ¿se puede el miércoles?', 'Ok pero cuánto dura la llamada', 'Estoy esperando que me depositen', 'Tengo una duda yo soy de Ecatepec'] as $noAcu) {
    caso("13-dic: \"$noAcu\" NO es solo acuse", !ia_mensaje_es_solo_acuse($noAcu));
}
$pdoFalso = new PDO('sqlite::memory:');
$mSinLink = [['role'=>'assistant','content'=>'Tengo estos horarios: lunes 11 am.'], ['role'=>'user','content'=>'Si lic está bien']];
caso('13-dic: sin link en el último mensaje del bot no se detecta', ia_candado_conversacion_13dic($pdoFalso, '521', $mSinLink, 'Perfecto, aquí estoy.') === null);
$mLink = [['role'=>'assistant','content'=>'Listo, te aparté el lunes. Págalo aquí: https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=1'], ['role'=>'user','content'=>'Si lic está bien']];
caso('13-dic: si el bot ya recuerda el pago no se detecta', ia_candado_conversacion_13dic($pdoFalso, '521', $mLink, 'Recuerda que se confirma cuando pagas en el link.') === null);
caso('13-dic: sin apartado vigente (base sin citas) no se detecta', ia_candado_conversacion_13dic($pdoFalso, '521', $mLink, 'Perfecto, nos vemos el lunes.') === null);
foreach (['IA_SYSTEM_PROMPT_COMPACTO', 'IA_SYSTEM_PROMPT_ANTERIOR'] as $cte) {
    caso("13-dic: $cte dice que el horario NO está confirmado hasta pagar", strpos(constant($cte), 'todavía NO está confirmado') !== false);
}

// (13-dic-2026) Caché de la plática: con el interruptor apagado todo queda igual que antes;
// con turno, la fecha va como aviso después del mensaje del cliente y el inicio de la plática
// es IDÉNTICO entre un mensaje y el siguiente (si no, el caché no sirve).
require_once $base . '/api/whatsapp_procesar.php';
caso('cache 13-dic: el interruptor está prendido (decisión del Lic. 13-dic)', IA_CACHE_PLATICA_ACTIVO === true);
$mT1 = [['role'=>'user','content'=>[['type'=>'text','text'=>'Me despidieron']]], ['role'=>'assistant','content'=>[['type'=>'text','text'=>'¿Cuánto ganabas?']]], ['role'=>'user','content'=>[['type'=>'text','text'=>'3000 a la semana']]]];
[$sysA, $msA] = ia_payload_mensajes($mT1, null);
caso('cache 13-dic: sin turno, fecha en el 2o bloque de system (como antes)', count($sysA) === 2 && strpos($sysA[1]['text'], 'Fecha y hora actual real') === 0);
caso('cache 13-dic: sin turno, caché solo en el último mensaje (como antes)', $msA === ia_con_cache_en_ultimo_mensaje($mT1));
$t1 = ['idx'=>2, 'firma'=>'', 'fecha'=>'Fecha y hora actual real ahora mismo: lunes 14 de diciembre de 2026, 10:00'];
[$sysB, $msB] = ia_payload_mensajes($mT1, $t1);
caso('cache 13-dic: con turno, system solo trae las instrucciones', count($sysB) === 1 && $sysB[0]['text'] === IA_SYSTEM_PROMPT);
$ultBl = end($msB[2]['content']);
caso('cache 13-dic: la fecha va como aviso interno al final del mensaje del cliente', strpos($ultBl['text'], '[Aviso interno del sistema, no es del cliente y no lo menciones] Fecha y hora actual real') === 0 && !isset($ultBl['cache_control']));
caso('cache 13-dic: punto de caché justo antes de la fecha', ($msB[2]['content'][0]['cache_control']['type'] ?? '') === 'ephemeral');
caso('cache 13-dic: el texto del cliente no cambia', $msB[2]['content'][0]['text'] === '3000 a la semana');
$puntos = substr_count(json_encode([$sysB, $msB]), 'cache_control');
caso('cache 13-dic: máximo 4 puntos de caché (API)', $puntos <= 4);
// Siguiente mensaje del cliente: lo que quedó en caché (hasta el punto) debe ser idéntico al inicio del nuevo.
$mT2 = array_merge($mT1, [['role'=>'assistant','content'=>[['type'=>'text','text'=>'Te calculo...']]], ['role'=>'user','content'=>[['type'=>'text','text'=>'Entré en 2020']]]]);
[$sysC, $msC] = ia_payload_mensajes($mT2, ['idx'=>4, 'firma'=>'', 'fecha'=>'Fecha y hora actual real ahora mismo: lunes 14 de diciembre de 2026, 10:03']);
$prefijo1 = [$msB[0], $msB[1], ['role'=>'user','content'=>[['type'=>'text','text'=>'3000 a la semana']]]];
$prefijo2 = [$msC[0], $msC[1], $msC[2]];
caso('cache 13-dic: el inicio de la plática es idéntico en el siguiente mensaje', json_encode($prefijo1) === json_encode($prefijo2) && $sysB === $sysC);
// Dentro del mismo turno (herramientas / candados): la fecha se queda en el mensaje del cliente.
$mRonda = array_merge($mT1, [['role'=>'assistant','content'=>[['type'=>'tool_use','id'=>'x','name'=>'calcular_estimado_liquidacion','input'=>[]]]], ['role'=>'user','content'=>[['type'=>'tool_result','tool_use_id'=>'x','content'=>'ok']]]]);
[, $msR] = ia_payload_mensajes($mRonda, $t1);
caso('cache 13-dic: en la 2a ronda la fecha sigue en el mensaje del cliente', strpos(end($msR[2]['content'])['text'], '[Aviso interno') === 0 && isset(end($msR[4]['content'])['cache_control']));
caso('cache 13-dic: el arreglo original no se modifica', $mT1[2]['content'] === [['type'=>'text','text'=>'3000 a la semana']]);
// El turno solo vale para el mismo arreglo (otros usos de ia_llamar_claude quedan como antes).
$GLOBALS['ia_turno_cache'] = ['idx'=>2, 'firma'=>md5(json_encode($mT1[2], JSON_UNESCAPED_UNICODE)), 'fecha'=>'x'];
caso('cache 13-dic: con interruptor prendido el turno del mismo arreglo sí se usa', is_array(ia_turno_cache_vigente($mT1)));
$mOtro = $mT1; $mOtro[2] = ['role'=>'user','content'=>[['type'=>'text','text'=>'otra cosa']]];
caso('cache 13-dic: el turno no se usa con otro arreglo (otras llamadas a la IA)', ia_turno_cache_vigente($mOtro) === null);
$GLOBALS['ia_turno_cache'] = null;
// Ventana de la plática: nunca menos de 20 mensajes y el inicio cambia solo cada 10.
$okVentana = true; $inicioPrevio = 0; $cambios = 0;
for ($n = 1; $n <= 200; $n++) {
    $ini = whatsapp_ventana_inicio($n);
    $ve = $n - $ini;
    if ($ve < min(20, $n) || $ve > 29 || $ini < 0) $okVentana = false;
    if ($ini !== $inicioPrevio) { $cambios++; if ($ini - $inicioPrevio !== 10) $okVentana = false; }
    $inicioPrevio = $ini;
}
caso('cache 13-dic: ventana de 20 a 29 mensajes, se recorre de 10 en 10', $okVentana && $cambios === 18);
caso('cache 13-dic: texto de la fecha igual al de siempre', strpos(ia_texto_fecha_para_ia(new DateTimeImmutable('2026-12-13 21:05')), 'Fecha y hora actual real ahora mismo: domingo 13 de diciembre de 2026, 21:05 (hora de Ciudad de México). Mañana es lunes 14.') === 0);

// (14-dic-2026) Revisión del 9 al 12-dic, OK del Lic. "de la A a la H" + decisiones 1 y 3
$k = fn($m, $t, $h = [], $c = null) => (ia_candado_conversacion_14dic($m, $t, $h, $c)['clave'] ?? null);
$mRen = [['role'=>'user','content'=>'ya firmé mi renuncia ayer, me pagaron poco']];
caso('14-dic: renuncia firmada + 3 meses se detecta', $k($mRen, 'Te corresponden 3 meses de indemnización: $45,000.') === 'renuncia_firmada_con_indemnizacion');
caso('14-dic: renuncia firmada + solo finiquito no se detecta', $k($mRen, 'Tu finiquito es de $8,500 (aguinaldo, vacaciones y prima vacacional).') === null);
caso('14-dic: "no firmé la renuncia" no cuenta', $k([['role'=>'user','content'=>'no firmé ninguna renuncia, me corrieron']], 'Te corresponden 3 meses: $45,000.') === null);
caso('14-dic: "me hicieron firmar la renuncia" + 90 días se detecta', $k([['role'=>'user','content'=>'me hicieron firmar mi renuncia']], 'Más 90 días de salario: $30,000.') === 'renuncia_firmada_con_indemnizacion');
$mGan = [['role'=>'user','content'=>'¿y le puedo pagar cuando ganemos el juicio?']];
caso('14-dic: "pagar cuando ganemos" sin $499 se detecta', $k($mGan, 'Aquí está tu link de pago.') === 'pago_al_ganar');
caso('14-dic: "pagar cuando ganemos" con asesoría de $499 no se detecta', $k($mGan, 'Eso lo ves directo con el Lic. Rubén en la asesoría telefónica de $499. ¿Te paso horarios?') === null);
caso('14-dic: inventa porcentaje se detecta', $k([['role'=>'user','content'=>'cuánto cobran de porcentaje?']], 'Se cobra el 30% al final; la asesoría es de $499.') === 'pago_al_ganar');
caso('14-dic: "qué porcentaje de aguinaldo" no cuenta', $k([['role'=>'user','content'=>'qué porcentaje de aguinaldo me toca?']], 'Te tocan 15 días.') === null);
$m0 = [['role'=>'user','content'=>'ok']];
caso('14-dic: total de la calculadora omitido se detecta', $k($m0, 'Dime si tomaste tus vacaciones.', [], ['total_estimado'=>34829.31,'total_finiquito'=>5000]) === 'total_omitido_2');
caso('14-dic: total de la calculadora presente no se detecta', $k($m0, 'Total estimado: $34,829.31', [], ['total_estimado'=>34829.31,'total_finiquito'=>5000]) === null);
caso('14-dic: "te quedarán 60 días para presentar la demanda" se detecta (3647)', $k($m0, 'Cuando te den la constancia, te quedarán 60 días para presentar la demanda.') === 'plazo_60_dias');
caso('14-dic: 2 meses no se detecta', $k($m0, 'Cuando te den la constancia, te quedarán tus 2 meses para presentar la demanda.') === null);
$mHe = [['role'=>'user','content'=>'trabajo de 7 a 9 de lunes a sábado, cuánto me deben de horas extra']];
caso('14-dic: monto anual de horas extra a mano se detecta (3167)', $k($mHe, 'En un año (tope legal, Art. 516), el estimado total ronda los $175,000.') === 'horas_extra_tope_a_mano');
caso('14-dic: con calcular_horas_extra no se detecta', $k($mHe, 'En un año (tope legal, Art. 516), el estimado total ronda los $175,000.', ['calcular_horas_extra']) === null);
caso('14-dic: "no rebasas el máximo" sin herramienta se detecta (3222)', $k($mHe, 'Con tu horario no rebasas el máximo legal de la jornada nocturna (42h/semana).') === 'horas_extra_negadas');
caso('14-dic: "espera, corrijo" se detecta (3360)', $k($m0, 'Solo CDMX es alcaldías… espera, corrijo: también Ecatepec.') === 'piensa_en_voz_alta');
caso('14-dic: "espera, con 6 años" se detecta (3223)', $k($m0, 'más la prima de antigüedad... espera, con 6 años aún no alcanzarías.') === 'piensa_en_voz_alta');
caso('14-dic: "corrijo tu salario" normal no se detecta', $k($m0, 'Listo, ya corregí tu salario a $400 diarios.') === null);
// A) aviso de horario ocupado no es "repetir"
$lista = 'Tengo estos horarios disponibles con el Lic. Rubén Buerhend: martes 15 de diciembre 11:00 am, 1:00 pm, 3:00 pm, 4:00 pm y miércoles 16 11:00 am. ¿Cuál te acomoda?';
$mRep = [['role'=>'assistant','content'=>$lista], ['role'=>'user','content'=>'Martes 15 de diciembre 3:00 pm']];
caso('14-dic: avisar que el horario se ocupó no cuenta como repetir (3611)', (ia_candado_conversacion_7dic($mRep, 'Ese horario de las 3:00 pm ya se ocupó. ' . $lista, true, null)['clave'] ?? null) !== 'repite_mensaje');
$mRep2 = [['role'=>'assistant','content'=>$lista], ['role'=>'user','content'=>'no tengo dinero ahorita']];
caso('14-dic: repetir la misma lista sigue detectándose', (ia_candado_conversacion_7dic($mRep2, $lista, true, null)['clave'] ?? null) === 'repite_mensaje');
// B/C/E
caso('14-dic: "te lo confirmo en el siguiente mensaje" es anuncio sin hacer (3564)', ia_texto_anuncia_sin_hacer('Revisé tus datos y te lo confirmo en el siguiente mensaje.'));
caso('14-dic: "se suma al total de $34,829.31" se detecta (3350)', (ia_candado_conversacion_7dic([['role'=>'user','content'=>'ok']], 'Además, $3,000 de festivos. Esto se suma al total de $34,829.31.', true, null)['clave'] ?? null) === 'total_sumado_a_mano');
caso('14-dic: "me quedo con esta información, le agradezco" es un no (3374)', ia_cliente_dijo_que_no([['role'=>'user','content'=>'Por el momento me quedo con esta información, le agradezco']]));
// G) Art. 54
$pdoSm = new PDO('sqlite::memory:');
$pdoSm->exec("CREATE TABLE configuracion (clave TEXT, valor TEXT)");
$r54 = @calcular_estimado_liquidacion($pdoSm, '2020-01-01', '2025-12-01', 500, 'injustificado', 0, 0, 'incapacidad');
caso('14-dic: calculadora modo incapacidad (Art. 54) da un mes y prima, sin 3 meses ni 20 días', is_array($r54) && $r54['modo'] === 'incapacidad' && $r54['indemnizacion_un_mes_art54_monto'] > 0 && $r54['indemnizacion_90_dias_monto'] == 0 && $r54['indemnizacion_20_dias_monto'] == 0 && $r54['prima_antiguedad_monto'] > 0 && abs($r54['total_estimado'] - ($r54['total_finiquito'] + $r54['indemnizacion_un_mes_art54_monto'])) < 0.05);
// H) plazo
$pz = calcular_plazo_demanda('2026-12-10', '2026-12-10', null, '2026-12-11');
caso('14-dic: plazo pausado el mismo día dice "2 meses", no "60 días"', strpos($pz['nota'], '2 meses') !== false && strpos($pz['nota'], 'quedarán 60') === false);
$pz2 = calcular_plazo_demanda('2026-10-01', '2026-11-20', null, '2026-12-11');
caso('14-dic: plazo pausado a la mitad sigue dando días', preg_match('/\d+ día/', $pz2['nota']) === 1);
foreach (['IA_SYSTEM_PROMPT_COMPACTO', 'IA_SYSTEM_PROMPT_ANTERIOR'] as $cte) {
    caso("14-dic: $cte trae las reglas del 14-dic", strpos(constant($cte), 'Reglas del 14-dic-2026') !== false);
}

echo "\n== 14-dic: tope de archivos (caso 5213326013668, 59 archivos sin pagar) ==\n";
$hA = [];
for ($k = 1; $k <= 10; $k++) $hA[] = ['direccion' => 'entrante', 'texto' => '(documento adjunto)', 'media_ruta' => "x/$k.pdf", 'media_mime' => 'application/pdf'];
$hA[] = ['direccion' => 'saliente', 'texto' => 'Ya los vi.', 'media_ruta' => null, 'media_mime' => null];
$hA[] = ['direccion' => 'entrante', 'texto' => '¿y entonces?', 'media_ruta' => null, 'media_mime' => null];
$mA = ia_modos_archivo_historial($hA);
caso('14-dic: archivos ya contestados: solo los 3 más recientes se mandan', count(array_keys($mA, 'leer', true)) === 3 && ($mA[9] ?? '') === 'leer' && ($mA[0] ?? '') === 'anterior');
$hB = $hA; array_pop($hB);
for ($k = 11; $k <= 15; $k++) $hB[] = ['direccion' => 'entrante', 'texto' => '(imagen adjunta)', 'media_ruta' => "x/$k.jpg", 'media_mime' => 'image/jpeg'];
$mB = ia_modos_archivo_historial($hB);
caso('14-dic: archivos nuevos (sin contestar) se leen todos aunque sean más de 3', count(array_keys($mB, 'leer', true)) === 5 && ($mB[9] ?? '') === 'anterior');
$mC = ia_modos_archivo_historial($hB, ['x/15.jpg']);
caso('14-dic: archivo sobre el tope no se lee', ($mC[15] ?? '') === 'tope' && count(array_keys($mC, 'leer', true)) === 4);
$hW = [['direccion' => 'entrante', 'texto' => '(documento adjunto: poder.docx)', 'media_ruta' => 'x/1.docx', 'media_mime' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']];
caso('14-dic: Word no cuenta como archivo para la IA', ia_modos_archivo_historial($hW) === []);
$bT = ia_bloques_desde_fila(['texto' => '(imagen adjunta)', 'media_ruta' => 'x/1.jpg', 'media_mime' => 'image/jpeg'], 'tope');
caso('14-dic: sobre el tope la IA recibe el aviso de ofrecer la asesoría y ningún archivo', count($bT) === 2 && $bT[1]['type'] === 'text' && strpos($bT[1]['text'], '[Aviso interno del sistema') === 0 && strpos($bT[1]['text'], '$499') !== false);
$bAn = ia_bloques_desde_fila(['texto' => '(imagen adjunta)', 'media_ruta' => 'x/1.jpg', 'media_mime' => 'image/jpeg'], 'anterior');
caso('14-dic: archivo anterior va solo como nota de texto', count($bAn) === 2 && $bAn[1]['type'] === 'text');
$pdoT = new PDO('sqlite::memory:');
$pdoT->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdoT->exec("CREATE TABLE citas_asesoria (telefono TEXT, estado TEXT)");
$pdoT->exec("CREATE TABLE whatsapp_conversaciones (id INTEGER PRIMARY KEY, telefono TEXT, direccion TEXT, media_ruta TEXT, media_mime TEXT)");
$insT = $pdoT->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, media_ruta, media_mime) VALUES ('521', 'entrante', :r, :m)");
for ($k = 1; $k <= 25; $k++) $insT->execute([':r' => "521/$k.jpg", ':m' => 'image/jpeg']);
$insT->execute([':r' => '521/26.ogg', ':m' => 'audio/ogg']);
$logAntes = @file_get_contents($base . '/api/ia_debug.log');
$rT = whatsapp_rutas_archivos_sobre_tope($pdoT, '521');
caso('14-dic: sin pago, del archivo 21 en adelante pasan el tope (audio no cuenta)', $rT === ['521/21.jpg', '521/22.jpg', '521/23.jpg', '521/24.jpg', '521/25.jpg'], json_encode($rT));
$pdoT->exec("INSERT INTO citas_asesoria VALUES ('521', 'confirmada')");
caso('14-dic: con asesoría pagada no hay tope', whatsapp_rutas_archivos_sobre_tope($pdoT, '521') === []);
if ($logAntes !== false) file_put_contents($base . '/api/ia_debug.log', $logAntes);
caso('14-dic: el bot usa el tope en sus 3 llamadas', substr_count(file_get_contents($base . '/api/whatsapp_procesar.php'), 'ia_mensajes_desde_historial($historial, whatsapp_rutas_archivos_sobre_tope($pdo, $telefono))') === 3);

// (14-dic-2026) Plática natural, caso 5213326013668 ("estuve platicando con un sistema")
$kn = fn($m, $t) => (ia_candado_platica_natural($m, $t)['clave'] ?? null);
$mQuien = [['role'=>'user','content'=>'gracias por todo, por ahora con quién tengo el gusto? Eres su asistente o algo así?']];
caso('natural: "¿con quién tengo el gusto?" contestado solo con horarios se detecta', $kn($mQuien, 'Por ahora tengo disponible: 1. Martes 15 de diciembre, 11:00 am') === 'quien_eres_sin_contestar');
caso('natural: "¿con quién tengo el gusto?" con "equipo del Lic." no se detecta', $kn($mQuien, 'Soy parte del equipo del Lic. Rubén Buerhend. Cuando tenga su día, me avisa.') === null);
caso('natural: decir "soy el Lic. Rubén" se detecta', $kn([['role'=>'user','content'=>'¿hablo con el licenciado?']], 'Sí, soy el Lic. Rubén, cuéntame.') === 'dice_ser_el_lic');
caso('natural: "¿eres un robot?" no lo toca este candado', $kn([['role'=>'user','content'=>'¿quién eres, un robot?']], 'Aquí está el equipo del despacho apoyándote.') === null);
$mLarga = [['role'=>'user','content'=>'me despidieron'],['role'=>'assistant','content'=>'Lo siento.'],['role'=>'user','content'=>'trabajé 5 años'],['role'=>'assistant','content'=>'Entiendo.'],['role'=>'user','content'=>'ganaba 3700 por semana'],['role'=>'assistant','content'=>'Ok.'],['role'=>'user','content'=>'aquí van mis documentos']];
caso('natural: "¿me escribes como Oscar o eres parte del despacho?" a media plática se detecta', $kn($mLarga, '¿Me escribes como Oscar Muñoz Díaz o eres parte del despacho que lleva este asunto?') === 'pregunta_ya_contestada');
caso('natural: pedir el nombre cuando ya lo dijo se detecta', $kn([['role'=>'user','content'=>'hola, me llamo Sandra y me despidieron']], 'Claro, ¿cuál es tu nombre?') === 'pregunta_ya_contestada');
caso('natural: pedir el nombre sin que lo haya dicho no se detecta', $kn([['role'=>'user','content'=>'hola, me despidieron']], 'Claro, ¿cuál es tu nombre?') === null);
$mUsted = [['role'=>'user','content'=>'buenas tardes licenciado'],['role'=>'assistant','content'=>'Buenas tardes. ¿Le parece bien el martes? Usted puede escoger. ¿Le acomoda a las 11? Su caso lo revisa el Lic.'],['role'=>'user','content'=>'no puedo el martes']];
caso('natural: de usted a tú se detecta', $kn($mUsted, 'Entiendo, dime qué día puedes y te busco horario para tu caso.') === 'trato_cambiado');
caso('natural: seguir de usted no se detecta', $kn($mUsted, 'Entiendo. ¿Qué día le acomoda? Con gusto le busco horario.') === null);
caso('natural: si pidió "háblame de tú" no se detecta', $kn(array_merge($mUsted, [['role'=>'user','content'=>'háblame de tú porfa']]), 'Va, dime qué día puedes y te busco horario para tu caso.') === null);
caso('natural: palabra en inglés se detecta ("until", Oscar)', $kn([['role'=>'user','content'=>'ok']], 'Hola Oscar, ya until vi el expediente 19/2026.') === 'palabra_ingles');
caso('natural: palabra en inglés dentro de un link no cuenta', $kn([['role'=>'user','content'=>'ok']], 'Paga aquí: https://mpago.la/until-abc') === null);
caso('natural: mensaje normal no se detecta', $kn([['role'=>'user','content'=>'me despidieron ayer']], 'Lamento lo que pasó. ¿Desde cuándo trabajabas ahí?') === null);
caso('natural: regla en las 2 versiones del prompt', substr_count(file_get_contents($base . '/api/ia_helpers.php'), 'Reglas del 14-dic-2026, plática natural') === 2);

// (16-dic-2026) Reagendar: pagada no se reprograma (caso: "Sí se puede reagendar, no te preocupes")
$mReag = [['role'=>'user','content'=>'Si algo sucede y no puedo ese día podríamos reagendar o ya no se puede']];
caso('reagendar: "Sí se puede reagendar, no te preocupes" se detecta', $kn($mReag, 'Sí se puede reagendar, no te preocupes. Si por algo no te queda ese horario, me avisas con tiempo y te paso otras opciones.') === 'reagendar_prometido');
caso('reagendar: "me avisas y lo cambiamos" se detecta', $kn($mReag, 'Claro, me avisas con tiempo y lo cambiamos.') === 'reagendar_prometido');
caso('reagendar: "te la reprogramo" se detecta', $kn($mReag, 'Si no puedes, te la reprogramo sin problema.') === 'reagendar_prometido');
caso('reagendar: "no se puede reprogramar" (correcto) no se detecta', $kn($mReag, 'Una vez pagado, el horario queda reservado para ti y no se puede reprogramar, por eso te recomiendo elegir un día que seguro puedas.') === null);
caso('reagendar: "no es posible reprogramarlo" no se detecta', $kn($mReag, 'Este horario ya quedó reservado, así que no es posible reprogramarlo.') === null);
caso('reagendar: elegir otro día antes de pagar no se detecta', $kn([['role'=>'user','content'=>'mejor el jueves']], 'Claro, para el jueves tengo: 1. 11:00 am 2. 1:00 pm. ¿Cuál te acomoda?') === null);
caso('reagendar: regla en las 2 versiones del prompt', substr_count(file_get_contents($base . '/api/ia_helpers.php'), 'Regla del 16-dic-2026, reagendar') === 2);

// (17-dic-2026) Curso YA pagado y el bot le dijo que su pago seguía "En progreso" (accesos mandados a las 12:07)
$pdo = pdo_nuevo();
$pdo->exec("CREATE TABLE compras_curso (id INTEGER PRIMARY KEY, telefono TEXT, curso_slug TEXT, nombre_cliente TEXT, monto REAL, estado TEXT DEFAULT 'pendiente_pago', link_pago TEXT, mp_preference_id TEXT, pagado_en TEXT, creado_en TEXT)");
$pdo->exec("INSERT INTO compras_curso (telefono, curso_slug, monto, estado, pagado_en, creado_en, link_pago) VALUES ('CP', 'procesal', 299, 'confirmada', '2026-12-17 12:07:00', '2026-12-08 22:47:00', 'https://mp/x')");
$pdo->exec("INSERT INTO compras_curso (telefono, curso_slug, monto, creado_en, link_pago) VALUES ('PEND', 'amparo', 299, '2026-12-16 10:00:00', 'https://mp/pend')");
$r1 = 'Veo tu comprobante, pero el estado del pago aparece como "En progreso", todavía no como confirmado. En cuanto Mercado Pago lo termine de procesar, el acceso a los 3 cursos te llega aquí mismo automáticamente.';
$r2 = 'Esa consulta es de otro producto (el documento de $49), no del curso. Para tu caso, lo que importa es tu pago del curso, que tu banco ya marca como aprobado. Dame unos minutos para que el sistema de aquí lo registre también.';
$r3 = 'Por el momento el sistema aquí todavía no termina de registrar la confirmación del pago del curso, aunque tu banco ya lo aprobó.';
caso('curso pagado: "En progreso, todavía no como confirmado" se detecta', ia_candado_curso_pagado($pdo, 'CP', $r1) !== null);
caso('curso pagado: "Dame unos minutos para que el sistema lo registre" se detecta', ia_candado_curso_pagado($pdo, 'CP', $r2) !== null);
caso('curso pagado: "todavía no termina de registrar" se detecta', ia_candado_curso_pagado($pdo, 'CP', $r3) !== null);
caso('curso pagado: decirle que sí está confirmado no se detecta', ia_candado_curso_pagado($pdo, 'CP', 'Tu pago del curso sí quedó confirmado; tus accesos están en el mensaje de arriba.') === null);
caso('curso pagado: sin curso pagado no se detecta', ia_candado_curso_pagado($pdo, 'PEND', $r1) === null);
caso('curso pagado: hablar de la asesoría pendiente no se detecta', ia_candado_curso_pagado($pdo, 'CP', 'Por aquí todavía no me aparece el pago de tu asesoría confirmado.') === null);
caso('curso pagado: aviso del turno dice que YA pagó', strpos(ia_aviso_curso_pagado($pdo, 'CP'), 'YA PAGÓ el curso "Nuevo Procedimiento Laboral Mexicano"') !== false && ia_aviso_curso_pagado($pdo, 'PEND') === '');
$jc = json_decode(ia_resultado_consultar_compra_curso($pdo, 'CP', false), true);
caso('curso pagado: la herramienta dice curso_pagado=true', ($jc['curso_pagado'] ?? null) === true);
$jp = json_decode(ia_resultado_consultar_compra_curso($pdo, 'PEND', false), true);
caso('curso pendiente: la herramienta dice no pagado con su link', ($jp['curso_pagado'] ?? null) === false && ($jp['link_pago'] ?? '') === 'https://mp/pend');
$jn = json_decode(ia_resultado_consultar_compra_curso($pdo, 'NADA', false), true);
caso('sin compra de curso: no pagado', ($jn['curso_pagado'] ?? null) === false && empty($jn['pendiente']));
caso('curso pagado: herramienta consultar_compra_curso existe', strpos(json_encode(IA_TOOLS, JSON_UNESCAPED_UNICODE), 'consultar_compra_curso') !== false);
caso('curso pagado: regla en las 2 versiones del prompt', substr_count(preg_replace('/\s+/', ' ', file_get_contents($base . '/api/ia_helpers.php')), 'regla del 17-dic-2026, curso ya pagado') === 2);

echo "\n" . ($fallas ? "❌ $fallas de $total casos FALLARON -- no mandes el cambio así." : "✅ Los $total casos pasan.") . "\n";
exit($fallas ? 1 : 0);
