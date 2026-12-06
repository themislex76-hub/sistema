-- (6-dic-2026, decisión del Lic.) Alta de expedientes con IA: con la demanda, los datos
-- iniciales que manda el cliente (texto, capturas, fotos, INE, CURP, constancia de semanas
-- cotizadas del IMSS) la IA llena sola los datos del expediente, y cada documento que
-- llegue después completa los que falten. Nunca sobrescribe; si un dato no coincide,
-- pregunta al abogado.

-- 1) Datos iniciales que pide el despacho y que no existían.
ALTER TABLE expedientes
  ADD COLUMN domicilio_actor TEXT NULL,
  ADD COLUMN numero_ine VARCHAR(40) NULL,
  ADD COLUMN estado_civil VARCHAR(40) NULL,
  ADD COLUMN relato_hechos TEXT NULL,
  ADD COLUMN nss VARCHAR(20) NULL,
  ADD COLUMN semanas_cotizadas INT NULL,
  ADD COLUMN salario_imss DECIMAL(12,2) NULL,
  ADD COLUMN fecha_alta_imss DATE NULL,
  ADD COLUMN patron_imss VARCHAR(255) NULL;

-- 2) Categoría nueva para lo que manda el cliente (INE, CURP, IMSS, capturas, texto).
ALTER TABLE expediente_documentos
  MODIFY COLUMN categoria ENUM(
    'constancia_no_conciliacion','demanda','contestacion','pruebas','actas',
    'convenio','acuerdo','acuerdo_amparo','promocion','datos_cliente','otro'
  ) NOT NULL DEFAULT 'otro';

-- 3) Marca de "ya se leyeron los datos de este documento".
ALTER TABLE expediente_documentos
  ADD COLUMN ia_datos_revisado_en DATETIME NULL,
  ADD COLUMN ia_datos_intentos TINYINT UNSIGNED NOT NULL DEFAULT 0;

-- Documentos que ya estaban: solo se releen demandas y constancias de no conciliación
-- (para completar los juicios activos); lo demás se marca como ya revisado para no
-- pagar la lectura de cientos de acuerdos viejos.
UPDATE expediente_documentos
SET ia_datos_revisado_en = NOW()
WHERE categoria NOT IN ('demanda', 'constancia_no_conciliacion');

-- 4) Diferencias entre un documento y lo ya guardado (se pregunta al abogado).
CREATE TABLE expediente_datos_diferencias (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  expediente_id INT UNSIGNED NOT NULL,
  pregunta_id INT UNSIGNED NULL,
  documento_id INT UNSIGNED NULL,
  campo VARCHAR(60) NOT NULL,
  valor_actual TEXT NULL,
  valor_documento TEXT NOT NULL,
  estado ENUM('pendiente','aplicada','conservada') NOT NULL DEFAULT 'pendiente',
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_dif_expediente (expediente_id),
  KEY idx_dif_pregunta (pregunta_id),
  CONSTRAINT fk_dif_expediente FOREIGN KEY (expediente_id) REFERENCES expedientes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
