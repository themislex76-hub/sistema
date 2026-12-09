<?php
declare(strict_types=1);
// (9-dic-2026, después de la caída del 8-dic: se mandó ia_helpers.php que llamaba a una función
// nueva de whatsapp_helpers.php, y en el servidor seguía el whatsapp_helpers.php viejo).
//
// CORRER ANTES DE MANDAR CUALQUIER ZIP:
//   php scripts/verificar_zip.php api/ia_helpers.php api/whatsapp_procesar.php ...
//   php scripts/verificar_zip.php --servidor=/ruta/versiones.txt api/ia_helpers.php ...
//
// Qué hace:
//  1. php -l a cada archivo del zip.
//  2. Busca cada función y constante que usan esos archivos y en qué OTRO archivo está definida
//     (y los require_once). Esos son archivos de los que depende el zip.
//  3. Si se da --servidor (lo que el Lic. pega de api/debug_version_archivos.php), compara la huella
//     de cada dependencia con la del repo: si es distinta, el archivo del servidor está viejo
//     (o es otro) y hay que METERLO AL ZIP o confirmar que no hace falta. Sale con código 1.
//  4. Sin --servidor: lista las dependencias con la fecha de su último cambio en git, para
//     compararlas a mano con lo que dice CLAUDE.md que ya se subió.

$raiz = dirname(__DIR__);
chdir($raiz);
$servidor = null;
$zip = [];
foreach (array_slice($argv, 1) as $a) {
    if (strpos($a, '--servidor=') === 0) {
        $servidor = substr($a, 11);
    } else {
        $zip[] = ltrim($a, './');
    }
}
if (!$zip) {
    fwrite(STDERR, "Uso: php scripts/verificar_zip.php [--servidor=versiones.txt] archivo1 archivo2 ...\n");
    exit(2);
}

$malo = false;
foreach ($zip as $f) {
    if (!is_file($f)) { echo "NO EXISTE: $f\n"; $malo = true; continue; }
    if (substr($f, -4) === '.php') {
        exec('php -l ' . escapeshellarg($f) . ' 2>&1', $out, $rc);
        if ($rc !== 0) { echo "ERROR DE SINTAXIS: $f\n"; $malo = true; }
    }
}

// Índice: función/constante => archivo que la define (solo api/*.php).
$defFun = [];
$defConst = [];
foreach (glob('api/*.php') as $f) {
    if (strpos($f, '.example.') !== false) continue;
    $toks = token_get_all((string)file_get_contents($f));
    $n = count($toks);
    $profClase = 0;
    for ($i = 0; $i < $n; $i++) {
        $t = $toks[$i];
        if (!is_array($t)) continue;
        if ($t[0] === T_FUNCTION) {
            for ($j = $i + 1; $j < $n && is_array($toks[$j]) && $toks[$j][0] === T_WHITESPACE; $j++);
            if ($j < $n && is_array($toks[$j]) && $toks[$j][0] === T_STRING) {
                $defFun[strtolower($toks[$j][1])] ??= $f;
            }
        } elseif ($t[0] === T_CONST) {
            for ($j = $i + 1; $j < $n && is_array($toks[$j]) && $toks[$j][0] === T_WHITESPACE; $j++);
            if ($j < $n && is_array($toks[$j]) && $toks[$j][0] === T_STRING) {
                $defConst[$toks[$j][1]] ??= $f;
            }
        } elseif ($t[0] === T_STRING && $t[1] === 'define') {
            for ($j = $i + 1; $j < $n && (!is_array($toks[$j]) || $toks[$j][0] === T_WHITESPACE); $j++) {
                if ($toks[$j] === '(') continue;
                break;
            }
            if ($j < $n && is_array($toks[$j]) && $toks[$j][0] === T_CONSTANT_ENCAPSED_STRING) {
                $defConst[trim($toks[$j][1], "'\"")] ??= $f;
            }
        }
    }
}

// Dependencias de los archivos del zip.
$deps = []; // archivo => [nombres...]
foreach ($zip as $f) {
    if (substr($f, -4) !== '.php' || !is_file($f)) continue;
    $src = (string)file_get_contents($f);
    if (preg_match_all("/require(?:_once)?\\s*\\(?\\s*__DIR__\\s*\\.\\s*'\\/([a-z0-9_]+\\.php)'/i", $src, $m)) {
        foreach ($m[1] as $req) {
            $deps['api/' . $req]['(require_once)'] = true;
        }
    }
    $toks = token_get_all($src);
    $n = count($toks);
    for ($i = 0; $i < $n; $i++) {
        $t = $toks[$i];
        if (!is_array($t) || $t[0] !== T_STRING) continue;
        // Anterior significativo
        for ($p = $i - 1; $p >= 0 && is_array($toks[$p]) && $toks[$p][0] === T_WHITESPACE; $p--);
        $prev = $p >= 0 ? $toks[$p] : null;
        if (is_array($prev) && in_array($prev[0], [T_FUNCTION, T_CONST, T_OBJECT_OPERATOR, T_DOUBLE_COLON, T_NEW, T_NULLSAFE_OBJECT_OPERATOR ?? -1], true)) continue;
        for ($q = $i + 1; $q < $n && is_array($toks[$q]) && $toks[$q][0] === T_WHITESPACE; $q++);
        $sig = $q < $n ? $toks[$q] : null;
        $nombre = $t[1];
        if ($sig === '(') {
            $donde = $defFun[strtolower($nombre)] ?? null;
            if ($donde && $donde !== $f) $deps[$donde][$nombre . '()'] = true;
        } elseif (isset($defConst[$nombre]) && $defConst[$nombre] !== $f) {
            $deps[$defConst[$nombre]][$nombre] = true;
        }
    }
}
foreach ($zip as $f) unset($deps[$f]);
ksort($deps);

$hashesServidor = [];
if ($servidor !== null) {
    foreach (file($servidor, FILE_IGNORE_NEW_LINES) ?: [] as $l) {
        if (preg_match('/^(\S+)\s+([0-9a-f]{12})\b/', trim($l), $m)) $hashesServidor[$m[1]] = $m[2];
    }
    if (!$hashesServidor) { echo "No se leyó ninguna huella de $servidor\n"; exit(2); }
}

echo "\nArchivos del zip: " . implode(', ', $zip) . "\n";
echo "Dependencias (archivos que NO van en el zip pero el zip necesita):\n";
$faltan = [];
foreach ($deps as $archivo => $nombres) {
    $lista = implode(', ', array_slice(array_keys($nombres), 0, 6)) . (count($nombres) > 6 ? ', …' : '');
    if (!is_file($archivo)) {
        echo "  ?  $archivo (no está en el repo: solo en el servidor) <- $lista\n";
        continue;
    }
    $fecha = trim((string)shell_exec('git log -1 --format=%cd --date=format:%Y-%m-%d ' . escapeshellarg($archivo) . ' 2>/dev/null'));
    if ($servidor !== null) {
        $local = substr(sha1_file($archivo), 0, 12);
        $remoto = $hashesServidor[$archivo] ?? null;
        if ($remoto === null) {
            echo "  !! $archivo NO ESTÁ en el servidor <- $lista\n";
            $faltan[] = $archivo;
        } elseif ($remoto !== $local) {
            echo "  !! $archivo DISTINTO en el servidor (último cambio en git $fecha) <- $lista\n";
            $faltan[] = $archivo;
        } else {
            echo "  ok $archivo\n";
        }
    } else {
        echo "  -  $archivo (último cambio en git: $fecha) <- $lista\n";
    }
}
if ($servidor !== null) {
    echo $faltan
        ? "\nOJO: estas dependencias están distintas/viejas en el servidor. Agrégalas al zip o confirma que no hace falta:\n  " . implode("\n  ", $faltan) . "\n"
        : "\nTodo bien: el servidor tiene la misma versión de todas las dependencias.\n";
    if ($faltan) $malo = true;
} else {
    echo "\n(Sin --servidor no se puede saber qué tiene el servidor. Pídele al Lic. api/debug_version_archivos.php.)\n";
}
exit($malo ? 1 : 0);
