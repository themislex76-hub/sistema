<?php
declare(strict_types=1);

// (6-dic-2026, decisión del Lic.) Alta y llenado de expedientes con IA.
//
// "Que con la pura demanda guarde los datos con los que cuenta y ya después con los
// documentos que vaya bajando vaya actualizando los datos que le faltan" -- y lo mismo
// con los datos iniciales que manda el cliente (texto copiado de WhatsApp, capturas,
// fotos, INE, CURP, constancia de semanas cotizadas del IMSS).
//
// Reglas (no cambiar sin el Lic.):
//  1. La IA solo llena datos ESCRITOS en el documento; nunca calcula ni deduce (no saca el
//     salario diario del mensual, no usa la fecha de alta del IMSS como fecha de ingreso).
//  2. Solo llena campos VACÍOS. Nunca borra ni cambia lo ya capturado.
//  3. Si el documento dice otra cosa de lo guardado (fechas, salarios, puesto, CURP, NSS,
//     expediente, Tribunal, renuncia, nombres), se PREGUNTA al abogado en "Preguntas al
//     abogado" (expediente_datos_diferencias). Textos largos (domicilios, relato, testigos)
//     solo quedan anotados en "Actividad de la IA": siempre vienen redactados distinto.
//  4. Los hechos laborales (salario, fechas, puesto, jornada, despido) solo se toman de
//     documentos de NUESTRA parte o del cliente. De la contraparte y de la autoridad solo
//     nombres, domicilio del demandado, expediente y Tribunal. De INE/CURP/IMSS solo lo
//     que esos documentos acreditan.
//  5. Todo queda en "Actividad de la IA" (expediente_historial con usuario_id NULL).

require_once __DIR__ . '/expediente_helpers.php';

const DATOS_IA_MODELO = 'claude-sonnet-5';
const DATOS_IA_INTENTOS_MAX = 3;
// Categorías de documento de las que se leen datos. Acuerdos, promociones, contestaciones y
// actas no: son de la autoridad o de la contraparte y serían cientos de lecturas pagadas.
const DATOS_IA_CATEGORIAS = ['demanda', 'constancia_no_conciliacion', 'datos_cliente', 'pruebas', 'otro'];

const TIPO_DEMANDA_DESPIDO = 'Demanda (despido / prestaciones)';

// tipo: texto | largo | fecha | monto | entero | hora | lista
// grupo: identidad (de cualquier documento), hechos (solo nuestra parte / cliente),
//        oficial (además de nuestra parte / cliente, de INE, CURP o IMSS)
// pregunta: si difiere de lo guardado, se pregunta al abogado
const DATOS_IA_CAMPOS = [
    'actor'              => ['label' => 'Nombre del trabajador (actor)', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'identidad', 'pregunta' => true],
    'demandado'          => ['label' => 'Nombre de la empresa (demandado)', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'identidad', 'pregunta' => true],
    'dom_demandado'      => ['label' => 'Domicilio de la empresa', 'tipo' => 'largo', 'max' => 2000, 'grupo' => 'identidad', 'pregunta' => false],
    'exp'                => ['label' => 'Número de expediente', 'tipo' => 'texto', 'max' => 60, 'grupo' => 'identidad', 'pregunta' => true],
    'tribunal'           => ['label' => 'Tribunal', 'tipo' => 'tribunal', 'max' => 255, 'grupo' => 'identidad', 'pregunta' => true],
    'giro_empresa'       => ['label' => 'Giro de la empresa', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'hechos', 'pregunta' => false],
    'puesto'             => ['label' => 'Puesto', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'hechos', 'pregunta' => true],
    'fecha_ingreso'      => ['label' => 'Fecha de ingreso', 'tipo' => 'fecha', 'grupo' => 'hechos', 'pregunta' => true],
    'fecha_baja'         => ['label' => 'Fecha de baja / despido', 'tipo' => 'fecha', 'grupo' => 'hechos', 'pregunta' => true],
    'salario_mensual'    => ['label' => 'Salario mensual', 'tipo' => 'monto', 'grupo' => 'hechos', 'pregunta' => true],
    'salario_diario'     => ['label' => 'Salario diario', 'tipo' => 'monto', 'grupo' => 'hechos', 'pregunta' => true],
    'sdi'                => ['label' => 'Salario diario integrado', 'tipo' => 'monto', 'grupo' => 'hechos', 'pregunta' => true],
    'telefono'           => ['label' => 'Teléfono', 'tipo' => 'texto', 'max' => 80, 'grupo' => 'hechos', 'pregunta' => false],
    'correo'             => ['label' => 'Email', 'tipo' => 'correo', 'max' => 190, 'grupo' => 'hechos', 'pregunta' => false],
    'curp'               => ['label' => 'CURP', 'tipo' => 'curp', 'grupo' => 'oficial', 'pregunta' => true],
    'numero_ine'         => ['label' => 'Clave de elector (de la credencial del INE)', 'tipo' => 'clave_elector', 'max' => 18, 'grupo' => 'oficial', 'pregunta' => true],
    'domicilio_actor'    => ['label' => 'Domicilio particular del trabajador', 'tipo' => 'largo', 'max' => 2000, 'grupo' => 'oficial', 'pregunta' => false],
    'estado_civil'       => ['label' => 'Estado civil', 'tipo' => 'texto', 'max' => 40, 'grupo' => 'hechos', 'pregunta' => true],
    'firmo_renuncia'     => ['label' => '¿Firmó renuncia?', 'tipo' => 'sino', 'grupo' => 'hechos', 'pregunta' => true],
    'relato_hechos'      => ['label' => 'Relatoría de los hechos del despido', 'tipo' => 'largo', 'max' => 6000, 'grupo' => 'hechos', 'pregunta' => false],
    'tipo_demanda'       => ['label' => 'Tipo de demanda', 'tipo' => 'lista', 'opciones' => [TIPO_DEMANDA_DESPIDO, 'Rescisión Art. 51', 'Prima de antigüedad'], 'grupo' => 'hechos', 'pregunta' => false],
    'tipo_asunto'        => ['label' => 'Tipo de asunto', 'tipo' => 'lista', 'opciones' => ['Despido', 'Rescisión (Art. 51 LFT)', 'Riesgo de trabajo', 'Designación de beneficiarios', 'Prima de antigüedad', 'Prestaciones'], 'grupo' => 'hechos', 'pregunta' => false],
    'quien_despidio'     => ['label' => 'Nombre de quien despidió', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'hechos', 'pregunta' => false],
    'puesto_despidio'    => ['label' => 'Puesto de quien despidió', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'hechos', 'pregunta' => false],
    'hora_despido'       => ['label' => 'Hora del despido', 'tipo' => 'texto', 'max' => 30, 'grupo' => 'hechos', 'pregunta' => false],
    'hora_entrada'       => ['label' => 'Hora de entrada', 'tipo' => 'hora', 'grupo' => 'hechos', 'pregunta' => false],
    'hora_salida'        => ['label' => 'Hora de salida', 'tipo' => 'hora', 'grupo' => 'hechos', 'pregunta' => false],
    'comida_inicio'      => ['label' => 'Comida, inicio', 'tipo' => 'hora', 'grupo' => 'hechos', 'pregunta' => false],
    'comida_fin'         => ['label' => 'Comida, fin', 'tipo' => 'hora', 'grupo' => 'hechos', 'pregunta' => false],
    'dias_laborados'     => ['label' => 'Días que laboraba', 'tipo' => 'texto', 'max' => 100, 'grupo' => 'hechos', 'pregunta' => false],
    'dias_laborados_num' => ['label' => 'Días laborados por semana', 'tipo' => 'entero', 'min' => 1, 'maxnum' => 7, 'grupo' => 'hechos', 'pregunta' => false],
    'tipo_jornada'       => ['label' => 'Tipo de jornada', 'tipo' => 'lista', 'opciones' => ['Diurna', 'Nocturna', 'Mixta'], 'grupo' => 'hechos', 'pregunta' => false],
    'testigos'           => ['label' => 'Testigos', 'tipo' => 'largo', 'max' => 2000, 'grupo' => 'hechos', 'pregunta' => false],
    'dom_testigos'       => ['label' => 'Domicilios de los testigos', 'tipo' => 'largo', 'max' => 2000, 'grupo' => 'hechos', 'pregunta' => false],
    'nss'                => ['label' => 'NSS (IMSS)', 'tipo' => 'nss', 'grupo' => 'oficial', 'pregunta' => true],
    'semanas_cotizadas'  => ['label' => 'Semanas cotizadas (IMSS)', 'tipo' => 'entero', 'min' => 0, 'maxnum' => 5000, 'grupo' => 'oficial', 'pregunta' => false],
    'salario_imss'       => ['label' => 'Salario registrado en el IMSS', 'tipo' => 'monto', 'grupo' => 'oficial', 'pregunta' => false],
    'fecha_alta_imss'    => ['label' => 'Fecha de alta en el IMSS', 'tipo' => 'fecha', 'grupo' => 'oficial', 'pregunta' => false],
    'patron_imss'        => ['label' => 'Patrón registrado en el IMSS', 'tipo' => 'texto', 'max' => 255, 'grupo' => 'oficial', 'pregunta' => false],
];

// Catálogo de Tribunales de CDMX y Edomex (copia de TRIBUNALES_LOCALES_MX y
// TRIBUNALES_FEDERALES_MX de assets/app.js, 6-dic-2026). Si se agrega uno allá, agregarlo aquí.
// Se suman los de la tabla tribunales_custom. La IA solo puede elegir uno EXACTO de la lista.
const DATOS_IA_TRIBUNALES = [
    "1 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "2 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "3 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "4 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "5 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "6 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "7 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "8 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "9 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "TRIBUNAL LABORAL FEDERAL DE ASUNTOS COLECTIVOS, CON SEDE EN LA CIUDAD DE MÉXICO.",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DÉCIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOPRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOTERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOCUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOQUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE ECATEPEC",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO, CON RESIDENCIA EN NEZAHUALCÓYOTL",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO, CON RESIDENCIA EN TEOTIHUACÁN",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA, CON RESIDENCIA EN NAUCALPAN",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA, CON RESIDENCIA EN CUAUTITLÁN IZCALLI",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA, CON RESIDENCIA EN XONACATLÁN",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA, CON RESIDENCIA EN XONACATLÁN",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA",
    "TRIBUNAL LABORAL ITINERANTE DEL ESTADO DE MÉXICO",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "DÉCIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "DÉCIMO PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ",
];

function datos_ia_tribunales(PDO $pdo): array
{
    $lista = DATOS_IA_TRIBUNALES;
    try {
        foreach ($pdo->query('SELECT nombre FROM tribunales_custom')->fetchAll(PDO::FETCH_COLUMN) as $n) {
            if (is_string($n) && $n !== '' && !in_array($n, $lista, true)) $lista[] = $n;
        }
    } catch (\Throwable $e) {
        // sin la tabla, solo el catálogo fijo
    }
    return $lista;
}

function datos_ia_log(string $txt): void
{
    file_put_contents(__DIR__ . '/ia_debug.log', date('c') . ' | [datos_ia] ' . $txt . "\n", FILE_APPEND);
}

/** Texto de un .docx (Word) sin formato, o null si no se puede leer. */
function datos_ia_texto_docx(string $ruta): ?string
{
    if (!class_exists('ZipArchive')) return null;
    $zip = new ZipArchive();
    if ($zip->open($ruta) !== true) return null;
    $xml = $zip->getFromName('word/document.xml');
    $zip->close();
    if (!is_string($xml) || $xml === '') return null;
    $xml = preg_replace('#</w:p>#', "\n", $xml);
    $xml = preg_replace('#<w:tab/>#', "\t", (string)$xml);
    $texto = html_entity_decode(strip_tags((string)$xml), ENT_QUOTES | ENT_XML1, 'UTF-8');
    $texto = trim(preg_replace("/\n{3,}/", "\n\n", $texto));
    return $texto !== '' ? $texto : null;
}

// ---------------------------------------------------------------------------
// Normalización y validación de lo que regresa la IA
// ---------------------------------------------------------------------------

function datos_ia_sin_acentos(string $s): string
{
    $s = mb_strtolower(trim($s), 'UTF-8');
    $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    $s = preg_replace('/[^a-z0-9]+/', ' ', $s);
    return trim((string)preg_replace('/\s+/', ' ', (string)$s));
}

/** Valor limpio para guardar, o null si no es válido para ese campo. */
function datos_ia_normalizar_valor(string $campo, $valor, array $tribunales = []): ?string
{
    $def = DATOS_IA_CAMPOS[$campo] ?? null;
    if ($def === null || $valor === null) return null;
    if (is_bool($valor) || is_array($valor)) return null;
    $v = trim((string)$valor);
    if ($v === '' || preg_match('/^\(?(no se (sabe|menciona|indica)|sin dato|n\/?a|null|ninguno)\)?$/iu', $v)) return null;

    // (6-dic-2026, decisión del Lic., caso 427/2024-I) El número de expediente se guarda
    // solo como "número/año" (427/2024): así lo muestran los portales y así comparan
    // todos los robots. Si no trae número/año (ej. un folio del Centro de Conciliación),
    // no se llena.
    if ($campo === 'exp') {
        if (!preg_match('/(?<!\d)(\d{1,6})\s*\/\s*(\d{4})(?!\d)/', $v, $m)) return null;
        return ((int)$m[1]) . '/' . $m[2];
    }

    switch ($def['tipo']) {
        case 'fecha':
            if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return null;
            if ((int)$m[1] < 1950 || $v > date('Y-m-d')) return null; // nunca fechas futuras
            return $v;
        case 'monto':
            $n = str_replace([',', '$', ' ', 'MXN', 'M.N.'], '', $v);
            if (!is_numeric($n)) return null;
            $f = (float)$n;
            if ($f <= 0 || $f > 10000000) return null;
            return number_format($f, 2, '.', '');
        case 'entero':
            if (!preg_match('/^\d{1,5}$/', $v)) return null;
            $i = (int)$v;
            if ($i < ($def['min'] ?? 0) || $i > ($def['maxnum'] ?? 99999)) return null;
            return (string)$i;
        case 'hora':
            if (!preg_match('/^(\d{1,2}):(\d{2})$/', $v, $m)) return null;
            if ((int)$m[1] > 23 || (int)$m[2] > 59) return null;
            return sprintf('%02d:%02d:00', (int)$m[1], (int)$m[2]);
        case 'curp':
            $c = strtoupper(preg_replace('/\s+/', '', $v));
            return preg_match('/^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/', $c) ? $c : null;
        case 'clave_elector':
            // (10-dic-2026, pedido del Lic.) Clave de elector de la credencial del INE: 18 caracteres
            // (6 letras, 6 dígitos de fecha de nacimiento, 2 de la entidad, H/M y 3 de homoclave).
            // No el CIC, el OCR, el folio ni el número de emisión.
            $c = strtoupper(preg_replace('/\s+/', '', $v));
            return preg_match('/^[A-Z]{6}\d{8}[HM][A-Z0-9]{3}$/', $c) ? $c : null;
        case 'nss':
            $c = preg_replace('/\D+/', '', $v);
            return strlen($c) === 11 ? $c : null;
        case 'correo':
            $c = mb_strtolower($v);
            return filter_var($c, FILTER_VALIDATE_EMAIL) ? mb_substr($c, 0, $def['max']) : null;
        case 'sino':
            $c = datos_ia_sin_acentos($v);
            if (in_array($c, ['si', 'sí', 'si firmo'], true)) return 'Sí';
            if (in_array($c, ['no', 'no firmo'], true)) return 'No';
            return null;
        case 'lista':
            foreach ($def['opciones'] as $op) {
                if (datos_ia_sin_acentos($op) === datos_ia_sin_acentos($v)) return $op;
            }
            return null;
        case 'tribunal':
            return in_array($v, $tribunales, true) ? $v : null; // exacto del catálogo o nada
        case 'largo':
        case 'texto':
        default:
            $v = preg_replace("/[ \t]+/", ' ', $v);
            return mb_substr((string)$v, 0, $def['max'] ?? 255);
    }
}

/** true si el valor del documento dice OTRA cosa que el guardado (no solo otra redacción). */
function datos_ia_difiere(string $campo, ?string $actual, string $nuevo): bool
{
    if ($actual === null || trim($actual) === '') return false;
    $tipo = DATOS_IA_CAMPOS[$campo]['tipo'] ?? 'texto';
    if ($tipo === 'monto') return abs((float)$actual - (float)$nuevo) > 0.5;
    if ($tipo === 'entero') return (int)$actual !== (int)$nuevo;
    if ($tipo === 'fecha') return substr($actual, 0, 10) !== $nuevo;
    if ($tipo === 'hora') return substr($actual, 0, 5) !== substr($nuevo, 0, 5);
    if ($tipo === 'curp' || $tipo === 'nss') return strtoupper(preg_replace('/\W+/', '', $actual)) !== strtoupper(preg_replace('/\W+/', '', $nuevo));
    $a = datos_ia_sin_acentos($actual);
    $b = datos_ia_sin_acentos($nuevo);
    if ($a === $b) return false;
    // "Juan Pérez" vs "Juan Pérez López", "123/2026" vs "123/2026-I": la misma cosa más completa.
    if ($a !== '' && $b !== '' && (str_contains($a, $b) || str_contains($b, $a))) return false;
    return true;
}

/** Valor como lo lee una persona ("$12,000.00", "15/03/2024"). */
function datos_ia_mostrar(string $campo, ?string $v): string
{
    if ($v === null || $v === '') return '(vacío)';
    $tipo = DATOS_IA_CAMPOS[$campo]['tipo'] ?? 'texto';
    if ($tipo === 'monto') return '$' . number_format((float)$v, 2);
    if ($tipo === 'fecha' && preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $v, $m)) return "$m[3]/$m[2]/$m[1]";
    if ($tipo === 'hora') return substr($v, 0, 5);
    return mb_strlen($v) > 160 ? mb_substr($v, 0, 160) . '…' : $v;
}

/** Campos que se pueden tomar de un documento según de quién es. */
function datos_ia_campos_permitidos(string $origen, string $representamos): array
{
    $permitidos = [];
    foreach (DATOS_IA_CAMPOS as $k => $d) {
        $ok = $d['grupo'] === 'identidad';
        if ($representamos !== 'demandada') {
            if (in_array($origen, ['nuestra_parte', 'cliente'], true)) $ok = true;
            if ($origen === 'oficial' && $d['grupo'] === 'oficial') $ok = true;
        }
        // El nombre del trabajador también se puede tomar de su INE/CURP/IMSS.
        if ($origen === 'oficial' && $k === 'actor') $ok = true;
        if ($ok) $permitidos[] = $k;
    }
    return $permitidos;
}

// ---------------------------------------------------------------------------
// Lectura con IA
// ---------------------------------------------------------------------------

function datos_ia_prompt(array $expediente, array $tribunales, string $nombreArchivo, string $categoria): string
{
    $representamos = ($expediente['representamos'] ?? null) === 'demandada' ? 'la parte DEMANDADA (la empresa)' : 'la parte ACTORA (el trabajador)';
    $campos = [];
    foreach (DATOS_IA_CAMPOS as $k => $d) {
        $extra = '';
        if ($d['tipo'] === 'fecha') $extra = ' (AAAA-MM-DD)';
        if ($d['tipo'] === 'monto') $extra = ' (solo el número, sin $ ni comas)';
        if ($d['tipo'] === 'hora') $extra = ' (HH:MM en 24 horas)';
        if ($d['tipo'] === 'entero') $extra = ' (número entero)';
        if ($d['tipo'] === 'sino') $extra = ' ("Sí" o "No")';
        if ($d['tipo'] === 'lista') $extra = ' (EXACTAMENTE uno de: ' . implode(' | ', $d['opciones']) . ')';
        if ($d['tipo'] === 'tribunal') $extra = ' (EXACTAMENTE uno de la LISTA DE TRIBUNALES de abajo)';
        $campos[] = "- $k: {$d['label']}$extra";
    }
    $ctx = [];
    foreach (['actor' => 'Actor', 'demandado' => 'Demandado', 'exp' => 'Expediente'] as $k => $l) {
        if (!empty($expediente[$k])) $ctx[] = "$l: {$expediente[$k]}";
    }

    return 'Eres el asistente jurídico interno de un despacho de derecho laboral en México. Te doy un documento '
        . 'de un expediente: puede ser la demanda, los datos iniciales que mandó el cliente (texto copiado de WhatsApp, '
        . 'capturas de pantalla, fotos), su INE, su CURP, su constancia de semanas cotizadas del IMSS, recibos, '
        . 'una constancia de no conciliación u otro documento. El despacho representa a ' . $representamos . '.'
        . "\n\nTu tarea: sacar los datos del expediente que estén ESCRITOS en el documento."
        . "\n\nREGLAS (obligatorias):"
        . "\n1. Solo datos escritos literalmente en el documento. Si un dato no está, NO lo pongas. Nunca inventes, "
        . 'calcules ni deduzcas: no saques el salario diario del mensual ni al revés; si el documento da un salario '
        . 'semanal o quincenal, no lo conviertas (no llenes salario_mensual ni salario_diario).'
        . "\n2. fecha_ingreso y fecha_baja: solo las que el trabajador o la demanda dan como inicio y fin de la relación. "
        . 'La fecha de alta del IMSS va SOLO en fecha_alta_imss, nunca en fecha_ingreso. Si solo dice mes y año, no la pongas.'
        . "\n3. salario_imss, semanas_cotizadas, fecha_alta_imss, patron_imss y nss: solo de la constancia o reporte del IMSS "
        . '(o si el cliente los escribe). patron_imss es el nombre o razón social del patrón registrado.'
        . "\n4. demandado: el nombre de la(s) empresa(s) o patrón(es) demandados, como aparecen; si son varios, sepáralos con coma."
        . "\n5. relato_hechos: copia el relato del despido (cómo, cuándo, dónde, quién) tal como viene, sin resumir ni "
        . 'agregar nada, máximo 5000 caracteres. En una demanda, es la parte de hechos que narra el despido.'
        . "\n6. tipo_demanda y tipo_asunto: solo de una demanda o de lo que diga el cliente: despido o prestaciones = "
        . '"' . TIPO_DEMANDA_DESPIDO . '" y "Despido" (o "Prestaciones" si no hubo despido); rescisión por causa del patrón '
        . '(art. 51 LFT) = "Rescisión Art. 51" y "Rescisión (Art. 51 LFT)"; prima de antigüedad = "Prima de antigüedad" en ambos.'
        . "\n7. tribunal: solo si el documento nombra al Tribunal y corresponde a uno de la lista; copia el nombre EXACTO de la "
        . 'lista. Si no coincide con ninguno, no lo pongas y escribe lo que dice el documento en tribunal_texto.'
        . "\n8. exp: el número de expediente judicial del Tribunal, SOLO número y año (ej. 123/2026, sin letras ni terminaciones como -I o -1), no un folio del Centro de Conciliación."
        . "\n9. dias_laborados: en texto (ej. \"lunes a sábado\"); dias_laborados_num: cuántos días son por semana."
        . "\n10. firmo_renuncia: solo si el documento dice expresamente si firmó o no una renuncia."
        . "\n11. numero_ine: es la CLAVE DE ELECTOR de la credencial del INE (renglón \"CLAVE DE ELECTOR\", 18 caracteres: 6 letras, 8 dígitos, H o M y 3 caracteres, ej. GMVLMR80070501M100). Solo de la credencial del INE o si el cliente la escribe. NUNCA el CIC, el OCR, el folio, el número de emisión, la sección ni la CURP."
        . "\n12. Para CADA dato pon en \"cita\" el fragmento literal del documento de donde sale (máximo 200 caracteres)."
        . "\n\nORIGEN del documento (uno): \"nuestra_parte\" (escrito del despacho o de la parte que representamos, como "
        . 'nuestra demanda), "cliente" (datos, mensajes, capturas o relato que manda el cliente), "oficial" (INE, CURP, '
        . 'constancia o reporte del IMSS), "autoridad" (acuerdo, constancia del Centro de Conciliación o del Tribunal), '
        . '"contraparte" (escrito o documento de la otra parte), "otro".'
        . "\n\nCAMPOS:\n" . implode("\n", $campos)
        . "\n\nLISTA DE TRIBUNALES:\n" . implode("\n", $tribunales)
        . ($ctx ? "\n\nDatos que ya tiene el expediente (solo para que ubiques el asunto; NO los copies):\n" . implode("\n", $ctx) : '')
        . "\n\nNombre del archivo: " . $nombreArchivo . ($categoria ? " (guardado como: $categoria)" : '')
        . "\n\nResponde SOLO con un JSON, sin texto antes ni después, así:\n"
        . '{"origen":"cliente","tipo_documento":"mensaje de WhatsApp con datos iniciales","tribunal_texto":null,'
        . '"datos":{"actor":{"valor":"Juan Pérez López","cita":"Nombre del trabajador: Juan Pérez López"}}}'
        . "\nIncluye en \"datos\" solo los campos que encontraste.";
}

/**
 * Lee un archivo (pdf, jpg, png, txt, docx) con la IA y regresa
 * ['origen'=>..., 'tipo_documento'=>..., 'tribunal_texto'=>..., 'datos'=>[campo=>['valor','cita']]]
 * o null si falló (se reintenta después).
 */
function ia_extraer_datos_expediente(string $ruta, ?string $tipoMime, string $nombreArchivo, string $categoria, array $expediente, array $tribunales): ?array
{
    $cred = __DIR__ . '/anthropic_credentials.php';
    if (!file_exists($cred)) {
        datos_ia_log('falta anthropic_credentials.php');
        return null;
    }
    require_once $cred;
    if (!is_file($ruta)) return null;

    $ext = strtolower(pathinfo($nombreArchivo ?: $ruta, PATHINFO_EXTENSION));
    $prompt = datos_ia_prompt($expediente, $tribunales, $nombreArchivo, $categoria);
    $bloques = [];
    if ($ext === 'pdf' || $tipoMime === 'application/pdf') {
        $bloques[] = ['type' => 'document', 'source' => ['type' => 'base64', 'media_type' => 'application/pdf', 'data' => base64_encode((string)file_get_contents($ruta))]];
        $bloques[] = ['type' => 'text', 'text' => $prompt];
    } elseif (in_array($ext, ['jpg', 'jpeg', 'png'], true)) {
        $media = $ext === 'png' ? 'image/png' : 'image/jpeg';
        $bloques[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => $media, 'data' => base64_encode((string)file_get_contents($ruta))]];
        $bloques[] = ['type' => 'text', 'text' => $prompt];
    } else {
        $texto = $ext === 'docx' ? datos_ia_texto_docx($ruta) : ($ext === 'txt' ? (string)file_get_contents($ruta) : null);
        if ($texto === null || trim($texto) === '') return ['origen' => 'otro', 'tipo_documento' => 'no legible', 'tribunal_texto' => null, 'datos' => [], 'no_legible' => true];
        $bloques[] = ['type' => 'text', 'text' => $prompt . "\n\nTEXTO DEL DOCUMENTO:\n" . mb_substr($texto, 0, 150000)];
    }

    $payload = [
        'model' => DATOS_IA_MODELO,
        'max_tokens' => 4000,
        'thinking' => ['type' => 'disabled'],
        'messages' => [['role' => 'user', 'content' => $bloques]],
    ];
    $ch = curl_init('https://api.anthropic.com/v1/messages');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => ['x-api-key: ' . ANTHROPIC_API_KEY, 'anthropic-version: 2023-06-01', 'content-type: application/json'],
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE),
        CURLOPT_TIMEOUT => 110, // una demanda completa tarda más que un acuerdo
    ]);
    $raw = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($raw === false || $status !== 200) {
        datos_ia_log("error IA status=$status curl=$err body=" . mb_substr((string)$raw, 0, 500));
        return null;
    }
    $data = json_decode((string)$raw, true);
    $texto = '';
    foreach (($data['content'] ?? []) as $b) {
        if (($b['type'] ?? '') === 'text') $texto .= $b['text'];
    }
    return datos_ia_parsear_respuesta($texto);
}

/** JSON de la IA -> arreglo, o null si no se entiende. */
function datos_ia_parsear_respuesta(string $texto): ?array
{
    $texto = trim($texto);
    $texto = preg_replace('/^```(?:json)?\s*|\s*```$/', '', $texto);
    $ini = strpos((string)$texto, '{');
    $fin = strrpos((string)$texto, '}');
    if ($ini === false || $fin === false) return null;
    $j = json_decode(substr((string)$texto, $ini, $fin - $ini + 1), true);
    if (!is_array($j)) return null;
    $origen = in_array($j['origen'] ?? '', ['nuestra_parte', 'cliente', 'oficial', 'autoridad', 'contraparte', 'otro'], true) ? $j['origen'] : 'otro';
    $datos = [];
    foreach ((is_array($j['datos'] ?? null) ? $j['datos'] : []) as $k => $d) {
        if (!isset(DATOS_IA_CAMPOS[$k])) continue;
        if (is_array($d)) {
            $datos[$k] = ['valor' => $d['valor'] ?? null, 'cita' => is_string($d['cita'] ?? null) ? mb_substr($d['cita'], 0, 300) : null];
        } elseif (is_scalar($d)) {
            $datos[$k] = ['valor' => $d, 'cita' => null];
        }
    }
    return [
        'origen' => $origen,
        'tipo_documento' => is_string($j['tipo_documento'] ?? null) ? mb_substr($j['tipo_documento'], 0, 120) : '',
        'tribunal_texto' => is_string($j['tribunal_texto'] ?? null) ? mb_substr($j['tribunal_texto'], 0, 255) : null,
        'datos' => $datos,
    ];
}

// ---------------------------------------------------------------------------
// Aplicar al expediente
// ---------------------------------------------------------------------------

/**
 * Llena los campos vacíos y pregunta por los que no coinciden.
 * Regresa ['llenados'=>[label...], 'preguntas'=>int, 'diferencias_anotadas'=>int, 'ignorados'=>[campo...]].
 */
function datos_ia_aplicar(PDO $pdo, int $expedienteId, array $resultado, ?int $documentoId, string $fuente, array $tribunales): array
{
    $res = ['llenados' => [], 'preguntas' => 0, 'diferencias_anotadas' => 0, 'ignorados' => []];
    $st = $pdo->prepare('SELECT * FROM expedientes WHERE id = :id');
    $st->execute([':id' => $expedienteId]);
    $exp = $st->fetch();
    if (!$exp) return $res;

    $representamos = ($exp['representamos'] ?? null) === 'demandada' ? 'demandada' : 'actora';
    $origen = (string)($resultado['origen'] ?? 'otro');
    $permitidos = datos_ia_campos_permitidos($origen, $representamos);
    $usuarioIa = ['id' => null, 'nombre' => 'IA (datos del expediente)'];
    $sets = [];
    $params = [':id' => $expedienteId];

    foreach (($resultado['datos'] ?? []) as $campo => $d) {
        if (!in_array($campo, $permitidos, true)) {
            $res['ignorados'][] = $campo;
            continue;
        }
        $nuevo = datos_ia_normalizar_valor($campo, $d['valor'] ?? null, $tribunales);
        if ($nuevo === null) continue;
        $label = DATOS_IA_CAMPOS[$campo]['label'];
        $cita = trim((string)($d['cita'] ?? ''));
        $actual = $exp[$campo] ?? null;
        $actualVacio = $actual === null || trim((string)$actual) === '' || $actual === '0000-00-00';

        if ($actualVacio) {
            $sets[] = "`$campo` = :$campo";
            $params[":$campo"] = $nuevo;
            log_historial($pdo, $expedienteId, $usuarioIa, $campo, null, "$label: " . datos_ia_mostrar($campo, $nuevo) . " (leído de $fuente" . ($cita !== '' ? ': "' . mb_substr($cita, 0, 200) . '"' : '') . ')');
            $res['llenados'][] = $label;
            continue;
        }
        if (!datos_ia_difiere($campo, (string)$actual, $nuevo)) continue;

        if (!DATOS_IA_CAMPOS[$campo]['pregunta']) {
            log_historial($pdo, $expedienteId, $usuarioIa, 'dato_ia_diferencia_' . $campo, (string)$actual,
                "$label: $fuente dice otra cosa (" . datos_ia_mostrar($campo, $nuevo) . '); no se cambió, revísalo si importa');
            $res['diferencias_anotadas']++;
            continue;
        }
        if (datos_ia_preguntar_diferencia($pdo, $exp, $campo, (string)$actual, $nuevo, $cita, $documentoId, $fuente)) {
            $res['preguntas']++;
        }
    }

    // Si el Tribunal no está en el catálogo, se deja anotado lo que dice el documento.
    if (empty($exp['tribunal']) && !isset($params[':tribunal']) && !empty($resultado['tribunal_texto'])) {
        log_historial($pdo, $expedienteId, $usuarioIa, 'dato_ia_tribunal_sin_catalogo', null,
            "$fuente menciona el Tribunal \"{$resultado['tribunal_texto']}\", que no está en el catálogo; elígelo en Editar datos.");
    }

    if ($sets) {
        $sets[] = 'actualizado_en = NOW()';
        $pdo->prepare('UPDATE expedientes SET ' . implode(', ', $sets) . ' WHERE id = :id')->execute($params);
    } elseif ($res['preguntas'] || $res['diferencias_anotadas']) {
        $pdo->prepare('UPDATE expedientes SET actualizado_en = NOW() WHERE id = :id')->execute([':id' => $expedienteId]);
    }
    return $res;
}

/** Crea la pregunta al abogado (una sola vez por campo y valor). true si se creó. */
function datos_ia_preguntar_diferencia(PDO $pdo, array $exp, string $campo, string $actual, string $nuevo, string $cita, ?int $documentoId, string $fuente): bool
{
    $eid = (int)$exp['id'];
    $clave = 'dato_' . substr(md5($campo . '|' . datos_ia_sin_acentos($nuevo)), 0, 30);
    $ya = $pdo->prepare('SELECT 1 FROM supervisor_preguntas WHERE expediente_id = :e AND clave = :k');
    $ya->execute([':e' => $eid, ':k' => $clave]);
    if ($ya->fetch()) return false;

    $label = DATOS_IA_CAMPOS[$campo]['label'];
    $pregunta = "El dato \"$label\" guardado es " . datos_ia_mostrar($campo, $actual) . ", pero $fuente dice "
        . datos_ia_mostrar($campo, $nuevo) . ($cita !== '' ? ' ("' . mb_substr($cita, 0, 200) . '")' : '') . '. '
        . '¿Cuál es el correcto? Conteste "documento" para cambiarlo a ' . datos_ia_mostrar($campo, $nuevo)
        . ', "dejar" para conservar el actual, o escriba el dato correcto.';
    $pdo->prepare('INSERT INTO supervisor_preguntas (expediente_id, clave, etapa_key, pregunta) VALUES (:e, :k, :et, :p)')
        ->execute([':e' => $eid, ':k' => $clave, ':et' => 'dato', ':p' => $pregunta]);
    $pid = (int)$pdo->lastInsertId();
    $pdo->prepare('INSERT INTO expediente_datos_diferencias (expediente_id, pregunta_id, documento_id, campo, valor_actual, valor_documento)
                   VALUES (:e, :p, :d, :c, :a, :n)')
        ->execute([':e' => $eid, ':p' => $pid, ':d' => $documentoId, ':c' => $campo, ':a' => $actual, ':n' => $nuevo]);
    log_historial($pdo, $eid, ['id' => null, 'nombre' => 'IA (datos del expediente)'], 'dato_ia_pregunta_' . $campo, $actual,
        "$label: guardado " . datos_ia_mostrar($campo, $actual) . ", $fuente dice " . datos_ia_mostrar($campo, $nuevo) . ' -- se preguntó al abogado');

    // Aviso al celular del abogado, abogado 2 y administradores (mismo criterio que términos).
    try {
        require_once __DIR__ . '/push_helpers.php';
        $dest = array_filter([(int)($exp['abogado_id'] ?? 0), (int)($exp['abogado_id_2'] ?? 0)]);
        foreach ($pdo->query("SELECT id FROM usuarios WHERE rol = 'administrador' AND activo = 1")->fetchAll(PDO::FETCH_COLUMN) as $a) $dest[] = (int)$a;
        foreach (array_unique($dest) as $uid) {
            push_enviar_a_usuario($pdo, $uid, '🧑‍⚖️ Dato que no coincide', 'Exp. ' . ($exp['exp'] ?: $eid) . ': ' . mb_substr($pregunta, 0, 300), '/sistema/?pregunta=' . $pid);
        }
    } catch (\Throwable $e) {
        datos_ia_log('push falló: ' . $e->getMessage());
    }
    return true;
}

/**
 * Lee un documento de expediente_documentos y aplica sus datos. Lo "aparta" primero para que
 * el cron y la pantalla no lo lean dos veces. Regresa el resumen o null si otro proceso ya lo
 * tomó / falló la IA (en ese caso se libera para reintentarlo, hasta DATOS_IA_INTENTOS_MAX).
 */
function datos_ia_procesar_documento(PDO $pdo, int $documentoId): ?array
{
    $ap = $pdo->prepare('UPDATE expediente_documentos SET ia_datos_revisado_en = NOW(), ia_datos_intentos = ia_datos_intentos + 1
                         WHERE id = :id AND ia_datos_revisado_en IS NULL AND ia_datos_intentos < ' . DATOS_IA_INTENTOS_MAX);
    $ap->execute([':id' => $documentoId]);
    if ($ap->rowCount() === 0) return null;

    $st = $pdo->prepare('SELECT d.*, e.actor, e.demandado, e.exp, e.representamos FROM expediente_documentos d
                         JOIN expedientes e ON e.id = d.expediente_id WHERE d.id = :id');
    $st->execute([':id' => $documentoId]);
    $doc = $st->fetch();
    if (!$doc) return null;

    $tribunales = datos_ia_tribunales($pdo);
    $ruta = documentos_dir((int)$doc['expediente_id']) . '/' . $doc['nombre_disco'];
    $r = ia_extraer_datos_expediente($ruta, $doc['tipo_mime'], (string)$doc['nombre_archivo'], (string)$doc['categoria'], $doc, $tribunales);
    if ($r === null) {
        $pdo->prepare('UPDATE expediente_documentos SET ia_datos_revisado_en = NULL WHERE id = :id')->execute([':id' => $documentoId]);
        datos_ia_log("doc=$documentoId exp={$doc['expediente_id']} falló la lectura (intento " . ((int)$doc['ia_datos_intentos']) . ')');
        return null;
    }
    $fuente = 'el documento "' . $doc['nombre_archivo'] . '"';
    $aplicado = datos_ia_aplicar($pdo, (int)$doc['expediente_id'], $r, $documentoId, $fuente, $tribunales);
    $aplicado['origen'] = $r['origen'];
    $aplicado['tipo_documento'] = $r['tipo_documento'];
    $aplicado['no_legible'] = !empty($r['no_legible']);
    datos_ia_log("doc=$documentoId exp={$doc['expediente_id']} origen={$r['origen']} llenados=" . count($aplicado['llenados'])
        . " preguntas={$aplicado['preguntas']} anotadas={$aplicado['diferencias_anotadas']} ignorados=" . implode(',', $aplicado['ignorados']));
    return $aplicado;
}

/**
 * Guarda un archivo subido ($_FILES) en Documentos. Regresa el id del documento.
 * Lanza RuntimeException con un mensaje para la persona si algo no es válido.
 */
function datos_ia_guardar_archivo(PDO $pdo, int $expedienteId, array $archivo, string $categoria, array $user): int
{
    if (($archivo['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        throw new RuntimeException('Error al subir "' . ($archivo['name'] ?? '') . '" (código ' . ($archivo['error'] ?? '?') . ').');
    }
    if ($archivo['size'] <= 0 || $archivo['size'] > 20 * 1024 * 1024) {
        throw new RuntimeException('"' . $archivo['name'] . '" debe pesar entre 1 byte y 20 MB.');
    }
    $nombre = (string)$archivo['name'];
    $ext = strtolower(pathinfo($nombre, PATHINFO_EXTENSION));
    if (!in_array($ext, EXTENSION_DOCUMENTO_PERMITIDA, true)) {
        throw new RuntimeException('"' . $nombre . '": tipo de archivo no permitido. Se aceptan: ' . implode(', ', EXTENSION_DOCUMENTO_PERMITIDA) . '.');
    }
    $disco = bin2hex(random_bytes(16)) . '.' . $ext;
    $destino = documentos_dir($expedienteId) . '/' . $disco;
    if (!move_uploaded_file($archivo['tmp_name'], $destino)) throw new RuntimeException('No se pudo guardar "' . $nombre . '" en el servidor.');
    return datos_ia_registrar_documento($pdo, $expedienteId, $nombre, $disco, $destino, (int)$archivo['size'], $categoria, $user);
}

/** Guarda un texto pegado (datos del cliente) como .txt en Documentos. */
function datos_ia_guardar_texto(PDO $pdo, int $expedienteId, string $texto, array $user): int
{
    $disco = bin2hex(random_bytes(16)) . '.txt';
    $destino = documentos_dir($expedienteId) . '/' . $disco;
    if (file_put_contents($destino, $texto) === false) throw new RuntimeException('No se pudo guardar el texto en el servidor.');
    $nombre = 'Datos del cliente (texto) ' . date('Y-m-d H.i') . '.txt';
    return datos_ia_registrar_documento($pdo, $expedienteId, $nombre, $disco, $destino, strlen($texto), 'datos_cliente', $user);
}

function datos_ia_registrar_documento(PDO $pdo, int $expedienteId, string $nombre, string $disco, string $destino, int $tamano, string $categoria, array $user): int
{
    $finfo = finfo_open(FILEINFO_MIME_TYPE);
    $mime = $finfo ? (finfo_file($finfo, $destino) ?: null) : null;
    if ($finfo) finfo_close($finfo);
    $pdo->prepare('INSERT INTO expediente_documentos (expediente_id, nombre_archivo, nombre_disco, tipo_mime, tamano_bytes, categoria, subido_por)
                   VALUES (:e, :n, :d, :m, :t, :c, :u)')
        ->execute([':e' => $expedienteId, ':n' => $nombre, ':d' => $disco, ':m' => $mime, ':t' => $tamano, ':c' => $categoria, ':u' => $user['id']]);
    $id = (int)$pdo->lastInsertId();
    log_historial($pdo, $expedienteId, $user, 'documento', null, "Subido para leer con IA: $nombre");
    return $id;
}

// ---------------------------------------------------------------------------
// Respuesta del abogado a una pregunta de dato que no coincide
// ---------------------------------------------------------------------------

/**
 * Si la pregunta es de un dato (etapa_key 'dato'), aplica la respuesta:
 * "documento" -> valor del documento; "dejar" -> se conserva; otro texto -> si es un valor
 * válido para el campo, se guarda ese. Regresa ['aplicado'=>bool, 'mensaje'=>string] o null
 * si no es una pregunta de dato.
 */
function datos_ia_resolver_respuesta(PDO $pdo, array $pregunta, string $respuesta, array $user): ?array
{
    if (($pregunta['etapa_key'] ?? '') !== 'dato') return null;
    $st = $pdo->prepare("SELECT * FROM expediente_datos_diferencias WHERE pregunta_id = :p AND estado = 'pendiente' LIMIT 1");
    $st->execute([':p' => $pregunta['id']]);
    $dif = $st->fetch();
    if (!$dif) return ['aplicado' => false, 'entendido' => true, 'mensaje' => 'Respuesta guardada.'];

    $campo = $dif['campo'];
    $eid = (int)$dif['expediente_id'];
    $r = datos_ia_sin_acentos($respuesta);
    $valor = null;
    $estado = null;
    if (preg_match('/\b(dejar|deja|dejalo|conservar|conserva|se queda|actual|no cambi\w*|esta bien)\b/', $r)) {
        $estado = 'conservada';
    } elseif (preg_match('/\b(documento|cambia\w*|cambialo|el nuevo|el del documento|actualiza\w*)\b/', $r)) {
        $estado = 'aplicada';
        $valor = $dif['valor_documento'];
    } else {
        $propio = datos_ia_normalizar_valor($campo, datos_ia_valor_escrito($campo, $respuesta), datos_ia_tribunales($pdo));
        if ($propio !== null) {
            $estado = 'aplicada';
            $valor = $propio;
        }
    }
    if ($estado === null) return ['aplicado' => false, 'entendido' => false, 'mensaje' => 'No entendí la respuesta: conteste "documento", "dejar" o escriba el dato correcto (ej. "es 15/03/2024", "es $12,000", "el correcto es Chofer").'];

    if ($estado === 'aplicada') {
        $ex = $pdo->prepare("SELECT `$campo` FROM expedientes WHERE id = :id");
        $ex->execute([':id' => $eid]);
        $antes = $ex->fetchColumn();
        $pdo->prepare("UPDATE expedientes SET `$campo` = :v, actualizado_en = NOW() WHERE id = :id")->execute([':v' => $valor, ':id' => $eid]);
        log_historial($pdo, $eid, $user, $campo, $antes === false || $antes === null ? null : (string)$antes, (string)$valor);
    }
    $pdo->prepare('UPDATE expediente_datos_diferencias SET estado = :s WHERE id = :id')->execute([':s' => $estado, ':id' => $dif['id']]);
    $label = DATOS_IA_CAMPOS[$campo]['label'] ?? $campo;
    return [
        'aplicado' => $estado === 'aplicada',
        'entendido' => true,
        'mensaje' => $estado === 'aplicada' ? "$label cambiado a " . datos_ia_mostrar($campo, (string)$valor) . '.' : "$label se queda como estaba.",
    ];
}

/** Convierte lo que escribió el abogado al formato del campo ("15/03/2024" -> "2024-03-15"). */
function datos_ia_valor_escrito(string $campo, string $texto): string
{
    $t = trim($texto);
    $tipo = DATOS_IA_CAMPOS[$campo]['tipo'] ?? 'texto';
    if ($tipo === 'fecha' && preg_match('/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/', $t, $m)) {
        return sprintf('%04d-%02d-%02d', (int)$m[3], (int)$m[2], (int)$m[1]);
    }
    if ($tipo === 'monto' && preg_match('/\$?\s*([\d,]+(?:\.\d{1,2})?)/', $t, $m)) return str_replace(',', '', $m[1]);
    if ($tipo === 'sino') return $t;
    if (in_array($tipo, ['texto', 'largo'], true)) {
        // En un dato de texto solo cuenta si lo dice claro ("es Chofer", "el correcto es ..."): una
        // respuesta como "no sé, lo reviso" nunca debe quedar guardada como el puesto.
        return preg_match('/^(?:el\s+correcto\s+es|lo\s+correcto\s+es|es|correcto)\s*:?\s+(.+)$/iu', $t, $m) ? trim($m[1], " .\"'") : '';
    }
    return $t;
}
