<?php
declare(strict_types=1);
require_once __DIR__ . '/config.php';

// DESACTIVADO 13-dic-2026 (pedido del Lic.): este archivo le daba al navegador
// de cualquier socio la llave de la cuenta de Google compartida, que abre
// TODOS los calendarios. La sincronización ahora la hace el servidor en
// google_sync_compartido.php y la llave ya no sale de ahí.
require_login();
fail('Ya no se usa: la sincronización con la cuenta compartida la hace el servidor.', 410);
