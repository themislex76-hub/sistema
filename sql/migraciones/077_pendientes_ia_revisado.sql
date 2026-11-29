-- 077 (28 nov 2026): cierre automático de términos cumplidos (cron_terminos_cierre_ia.php).
-- Cuándo revisó la IA por última vez este pendiente: solo se vuelve a preguntar
-- si después llegó un documento o acuerdo nuevo (ahorro de costo).
ALTER TABLE expediente_pendientes
  ADD COLUMN ia_revisado_en DATETIME NULL AFTER cumplido;
