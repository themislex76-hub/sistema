-- (30 nov 2026, pedido del Lic.) El robot Federal ahora también baja las
-- promociones de las partes (columna "Archivo Promoción" del Portal) y las
-- guarda en Documentos con esta categoría nueva.
ALTER TABLE expediente_documentos
  MODIFY COLUMN categoria ENUM(
    'constancia_no_conciliacion','demanda','contestacion','pruebas','actas',
    'convenio','acuerdo','acuerdo_amparo','promocion','otro'
  ) NOT NULL DEFAULT 'otro';
