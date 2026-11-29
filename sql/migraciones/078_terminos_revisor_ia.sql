-- 078 (28 nov 2026): revisor de términos con IA (cron_terminos_cierre_ia.php).
-- Marca qué acuerdos/documentos ya revisó la IA buscando términos faltantes
-- (cada uno se revisa una sola vez -> costo bajo).
ALTER TABLE avisos_boletin ADD COLUMN ia_terminos_revisado_en DATETIME NULL;
ALTER TABLE expediente_documentos ADD COLUMN ia_terminos_revisado_en DATETIME NULL;
