<?php
// Pruebas de "Nuevo expediente con IA / Llenar datos con IA" (api/datos_ia_helpers.php)
// con SQLite en memoria y respuestas de IA simuladas. Correr: php scripts/pruebas_datos_ia.php
declare(strict_types=1);
require __DIR__ . '/../api/helpers.php';
require __DIR__ . '/../api/datos_ia_helpers.php';

$fallas = 0;
$check = function (string $nombre, bool $ok) use (&$fallas) { echo ($ok ? '  OK   ' : '  FALLA ') . $nombre . "\n"; if (!$ok) $fallas++; };

$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$pdo->sqliteCreateFunction('NOW', fn() => date('Y-m-d H:i:s'), 0);
$cols = implode(', ', array_map(fn($k) => "$k TEXT", array_keys(DATOS_IA_CAMPOS)));
$pdo->exec("CREATE TABLE expedientes (id INTEGER PRIMARY KEY, representamos TEXT, abogado_id INT, abogado_id_2 INT, actualizado_en TEXT, $cols)");
$pdo->exec("CREATE TABLE expediente_historial (id INTEGER PRIMARY KEY, expediente_id INT, usuario_id INT, usuario_nombre TEXT, campo TEXT, antes TEXT, despues TEXT)");
$pdo->exec("CREATE TABLE supervisor_preguntas (id INTEGER PRIMARY KEY, expediente_id INT, clave TEXT, etapa_key TEXT, pregunta TEXT, estado TEXT DEFAULT 'pendiente')");
$pdo->exec("CREATE TABLE expediente_datos_diferencias (id INTEGER PRIMARY KEY, expediente_id INT, pregunta_id INT, documento_id INT, campo TEXT, valor_actual TEXT, valor_documento TEXT, estado TEXT DEFAULT 'pendiente')");
$pdo->exec("CREATE TABLE usuarios (id INTEGER PRIMARY KEY, rol TEXT, activo INT)"); // sin admins: no hay push en la prueba
$trib = DATOS_IA_TRIBUNALES;

echo "Normalización\n";
$check('fecha válida', datos_ia_normalizar_valor('fecha_ingreso', '2021-03-15') === '2021-03-15');
$check('fecha futura no', datos_ia_normalizar_valor('fecha_baja', '2099-01-01') === null);
$check('fecha mal formada no', datos_ia_normalizar_valor('fecha_baja', '15/03/2021') === null);
$check('monto con $ y comas', datos_ia_normalizar_valor('salario_mensual', '$12,500.50') === '12500.50');
$check('monto cero no', datos_ia_normalizar_valor('salario_mensual', '0') === null);
$check('CURP válida', datos_ia_normalizar_valor('curp', 'pelj800101hdfrpn09') === 'PELJ800101HDFRPN09');
$check('CURP inválida no', datos_ia_normalizar_valor('curp', 'ABC123') === null);
$check('Clave de elector válida', datos_ia_normalizar_valor('numero_ine', 'gmvl mr80070501m100') === 'GMVLMR80070501M100');
$check('CIC/OCR/CURP no son clave de elector', datos_ia_normalizar_valor('numero_ine', '1234567890123') === null && datos_ia_normalizar_valor('numero_ine', 'GOPJ800705HDFMRN09') === null);
$check('NSS 11 dígitos', datos_ia_normalizar_valor('nss', '1234-56-7890-1') === '12345678901');
$check('NSS corto no', datos_ia_normalizar_valor('nss', '12345') === null);
$check('hora 9:00 -> 09:00:00', datos_ia_normalizar_valor('hora_entrada', '9:00') === '09:00:00');
$check('renuncia "no"', datos_ia_normalizar_valor('firmo_renuncia', 'No') === 'No');
$check('renuncia "sí"', datos_ia_normalizar_valor('firmo_renuncia', 'Sí') === 'Sí');
$check('tipo demanda de la lista', datos_ia_normalizar_valor('tipo_demanda', 'rescision art. 51') === 'Rescisión Art. 51');
$check('tribunal fuera de catálogo no', datos_ia_normalizar_valor('tribunal', 'Juzgado inventado', $trib) === null);
$check('tribunal del catálogo sí', datos_ia_normalizar_valor('tribunal', '3 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX', $trib) === '3 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX');
$check('"no se menciona" no se guarda', datos_ia_normalizar_valor('puesto', 'No se menciona') === null);
$check('días por semana 8 no', datos_ia_normalizar_valor('dias_laborados_num', '8') === null);
$check('expediente 427/2024-I queda 427/2024', datos_ia_normalizar_valor('exp', '427/2024-I') === '427/2024');
$check('expediente con ceros y espacios', datos_ia_normalizar_valor('exp', 'Exp. 0427 / 2024') === '427/2024');
$check('folio sin número/año no se llena', datos_ia_normalizar_valor('exp', 'CDMX/CI/2026/27602') === null);

echo "Diferencias\n";
$check('mismo nombre con acentos/mayúsculas no difiere', !datos_ia_difiere('actor', 'JUAN PEREZ', 'Juan Pérez'));
$check('nombre más completo no difiere', !datos_ia_difiere('actor', 'Juan Pérez', 'Juan Pérez López'));
$check('expediente con sufijo no difiere', !datos_ia_difiere('exp', '123/2026', '123/2026-I'));
$check('salario distinto difiere', datos_ia_difiere('salario_mensual', '12000.00', '15000.00'));
$check('salario igual con centavos no difiere', !datos_ia_difiere('salario_mensual', '12000', '12000.00'));
$check('fecha distinta difiere', datos_ia_difiere('fecha_ingreso', '2020-01-01', '2021-01-01'));
$check('puesto distinto difiere', datos_ia_difiere('puesto', 'Chofer', 'Cajera'));

echo "Origen del documento\n";
$p = datos_ia_campos_permitidos('contraparte', 'actora');
$check('contraparte: sin salario', !in_array('salario_mensual', $p, true));
$check('contraparte: sí nombre del demandado', in_array('demandado', $p, true));
$p = datos_ia_campos_permitidos('oficial', 'actora');
$check('IMSS/INE: sí NSS y CURP', in_array('nss', $p, true) && in_array('curp', $p, true));
$check('IMSS/INE: no fecha de ingreso', !in_array('fecha_ingreso', $p, true));
$p = datos_ia_campos_permitidos('cliente', 'actora');
$check('cliente: todo', in_array('fecha_ingreso', $p, true) && in_array('relato_hechos', $p, true));
$p = datos_ia_campos_permitidos('nuestra_parte', 'demandada');
$check('representamos a la empresa: no hechos laborales', !in_array('salario_mensual', $p, true));

echo "Respuesta de la IA\n";
$r = datos_ia_parsear_respuesta("```json\n{\"origen\":\"cliente\",\"datos\":{\"actor\":{\"valor\":\"Ana\",\"cita\":\"Nombre: Ana\"},\"inventado\":{\"valor\":\"x\"}}}\n```");
$check('JSON con ``` se entiende', $r !== null && $r['origen'] === 'cliente' && ($r['datos']['actor']['valor'] ?? '') === 'Ana');
$check('campo que no existe se ignora', $r !== null && !isset($r['datos']['inventado']));
$check('texto sin JSON = null', datos_ia_parsear_respuesta('no pude leer') === null);

echo "Aplicar al expediente\n";
$pdo->exec("INSERT INTO expedientes (id, representamos, salario_mensual, puesto) VALUES (1, 'actora', '12000.00', 'Chofer')");
$res = datos_ia_aplicar($pdo, 1, [
    'origen' => 'cliente', 'tribunal_texto' => null,
    'datos' => [
        'actor' => ['valor' => 'Lesly Pamela Cervantes', 'cita' => 'Nombre del trabajador: Lesly Pamela Cervantes'],
        'fecha_ingreso' => ['valor' => '2020-02-10', 'cita' => 'Fecha de ingreso: 10/02/2020'],
        'salario_mensual' => ['valor' => '15000', 'cita' => 'Salario mensual: $15,000'],
        'puesto' => ['valor' => 'chofer', 'cita' => 'Puesto: chofer'],
        'curp' => ['valor' => 'MAL', 'cita' => 'CURP MAL'],
        'estado_civil' => ['valor' => 'Soltera', 'cita' => 'Estado civil: soltera'],
    ],
], 10, 'el texto del cliente', $trib);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$check('llena el nombre vacío', $e['actor'] === 'Lesly Pamela Cervantes');
$check('llena la fecha de ingreso vacía', $e['fecha_ingreso'] === '2020-02-10');
$check('NO cambia el salario ya guardado', $e['salario_mensual'] === '12000.00');
$check('salario distinto -> 1 pregunta', $res['preguntas'] === 1);
$check('puesto igual (otra mayúscula) no pregunta', (int)$pdo->query("SELECT COUNT(*) FROM supervisor_preguntas WHERE pregunta LIKE '%Puesto%'")->fetchColumn() === 0);
$check('CURP inválida no se guarda', $e['curp'] === null);
$check('queda en Actividad de la IA (usuario NULL)', (int)$pdo->query('SELECT COUNT(*) FROM expediente_historial WHERE usuario_id IS NULL AND campo = "actor"')->fetchColumn() === 1);

$res2 = datos_ia_aplicar($pdo, 1, ['origen' => 'cliente', 'datos' => ['salario_mensual' => ['valor' => '15000', 'cita' => 'x']]], 11, 'otro doc', $trib);
$check('la misma diferencia no se pregunta dos veces', $res2['preguntas'] === 0);

$res3 = datos_ia_aplicar($pdo, 1, ['origen' => 'contraparte', 'datos' => [
    'fecha_baja' => ['valor' => '2026-10-01', 'cita' => 'la actora renunció el 1 de octubre'],
    'demandado' => ['valor' => 'Transportes del Valle SA de CV', 'cita' => 'Transportes del Valle SA de CV'],
]], 12, 'la contestación', $trib);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$check('contraparte: NO llena la fecha de baja', $e['fecha_baja'] === null && in_array('fecha_baja', $res3['ignorados'], true));
$check('contraparte: sí llena el nombre del demandado', $e['demandado'] === 'Transportes del Valle SA de CV');

$res4 = datos_ia_aplicar($pdo, 1, ['origen' => 'oficial', 'datos' => [
    'fecha_alta_imss' => ['valor' => '2020-06-01', 'cita' => 'Fecha de alta 01/06/2020'],
    'fecha_ingreso' => ['valor' => '2020-06-01', 'cita' => 'alta'],
    'nss' => ['valor' => '12345678901', 'cita' => 'NSS 12345678901'],
]], 13, 'la constancia del IMSS', $trib);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$check('IMSS: guarda fecha de alta aparte', $e['fecha_alta_imss'] === '2020-06-01' && $e['fecha_ingreso'] === '2020-02-10');
$check('IMSS: no toca la fecha de ingreso ni pregunta por ella', in_array('fecha_ingreso', $res4['ignorados'], true) && $res4['preguntas'] === 0);

echo "Respuesta del abogado\n";
$preg = $pdo->query("SELECT * FROM supervisor_preguntas WHERE etapa_key = 'dato' LIMIT 1")->fetch();
$u = ['id' => 1, 'nombre' => 'Lic.'];
$x = datos_ia_resolver_respuesta($pdo, $preg, 'no sé, lo reviso', $u);
$check('respuesta que no se entiende no cambia nada', $x['entendido'] === false);
$x = datos_ia_resolver_respuesta($pdo, $preg, 'documento', $u);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 1')->fetch();
$check('"documento" aplica el valor del documento', $x['aplicado'] === true && $e['salario_mensual'] === '15000.00');

$pdo->exec("INSERT INTO expedientes (id, representamos, fecha_baja, puesto) VALUES (2, 'actora', '2026-10-01', 'Cajera')");
datos_ia_aplicar($pdo, 2, ['origen' => 'nuestra_parte', 'datos' => [
    'fecha_baja' => ['valor' => '2026-10-03', 'cita' => 'fui despedida el 3 de octubre'],
    'puesto' => ['valor' => 'Gerente', 'cita' => 'Puesto: Gerente'],
]], 20, 'la demanda', $trib);
$pf = $pdo->query("SELECT p.* FROM supervisor_preguntas p JOIN expediente_datos_diferencias d ON d.pregunta_id = p.id WHERE d.campo = 'fecha_baja'")->fetch();
$x = datos_ia_resolver_respuesta($pdo, $pf, 'es el 02/10/2026', $u);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 2')->fetch();
$check('fecha escrita por el abogado se guarda', $x['aplicado'] === true && $e['fecha_baja'] === '2026-10-02');
$pp = $pdo->query("SELECT p.* FROM supervisor_preguntas p JOIN expediente_datos_diferencias d ON d.pregunta_id = p.id WHERE d.campo = 'puesto'")->fetch();
$x = datos_ia_resolver_respuesta($pdo, $pp, 'dejar', $u);
$e = $pdo->query('SELECT * FROM expedientes WHERE id = 2')->fetch();
$check('"dejar" conserva el dato', $x['aplicado'] === false && $x['entendido'] === true && $e['puesto'] === 'Cajera');

echo "Word (.docx)\n";
$tmp = sys_get_temp_dir() . '/prueba_datos_ia.docx';
if (class_exists('ZipArchive')) {
    $z = new ZipArchive(); $z->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE);
    $z->addFromString('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Nombre: Ana &amp; Co</w:t></w:r></w:p><w:p><w:r><w:t>Salario: 9000</w:t></w:r></w:p></w:body></w:document>');
    $z->close();
    $t = datos_ia_texto_docx($tmp);
    $check('lee el texto de un Word', $t !== null && str_contains($t, 'Nombre: Ana & Co') && str_contains($t, 'Salario: 9000'));
    @unlink($tmp);
} else {
    echo "  (sin ZipArchive, se omite)\n";
}

echo $fallas ? "\n$fallas FALLA(S)\n" : "\nTodo bien.\n";
exit($fallas ? 1 : 0);
