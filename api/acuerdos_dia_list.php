<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/acuerdos_dia_helpers.php';

// Panel "Acuerdos del día" del Tablero (1 dic 2026). ?fecha=AAAA-MM-DD (por omisión, ayer).
// Administrador ve todos; abogado, solo los de sus expedientes (abogado 1 o 2).
if ($_SERVER['REQUEST_METHOD'] !== 'GET') fail('Método no permitido.', 405);
$user = require_login();
$fecha = (string)($_GET['fecha'] ?? '');
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) $fecha = date('Y-m-d', strtotime('-1 day'));
$pdo = db();
$uid = $user['rol'] === 'administrador' ? null : (int)$user['id'];
respond(['fecha' => $fecha, 'acuerdos' => acuerdos_del_dia($pdo, $fecha, $uid), 'atrasados' => acuerdos_atrasados($pdo, $fecha, $uid)]);
