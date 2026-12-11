-- 087 (11-dic-2026, OK del Lic.): ámbito "Solo asesorías" en Días inhábiles.
-- Un día con este ámbito solo cierra la agenda de asesorías del bot; los plazos
-- (terminos_helpers.php y app.js) lo ignoran. Correr en la base c1361311_exp.
ALTER TABLE dias_inhabiles
  MODIFY ambito ENUM('federal','cdmx','edomex','todos','asesorias') NOT NULL DEFAULT 'todos';
