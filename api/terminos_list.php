<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/terminos_helpers.php';

// Pantalla "Términos por desahogar" y panel del Tablero (ver terminos_helpers.php).
// El abogado ve los suyos (abogado 1 o 2); el Administrador, todos.
if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
$user = require_login();

respond(['terminos' => terminos_por_desahogar(db(), $user)]);
