-- 082 (3-dic-2026, pedido del Lic.): hora opcional en pagos programados y pendientes/términos.
-- Correr en c1361311_exp ANTES de subir los archivos.
ALTER TABLE expediente_pagos ADD COLUMN hora TIME NULL AFTER fecha;
ALTER TABLE expediente_pendientes ADD COLUMN hora TIME NULL AFTER fecha_inicio;
