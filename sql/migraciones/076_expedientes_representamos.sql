-- 076 (28 nov 2026, decisión del Lic.): qué parte representa el despacho en
-- cada juicio. Hoy son actores en todos; algún día pueden ser demandados.
-- La IA que lee acuerdos lo usa para saber qué términos son "nuestros"
-- (pendiente automático + aviso al celular). NULL se trata como 'actora'.
ALTER TABLE expedientes
  ADD COLUMN representamos ENUM('actora','demandada') NULL DEFAULT 'actora' AFTER tipo_demanda;
UPDATE expedientes SET representamos = 'actora' WHERE representamos IS NULL;
