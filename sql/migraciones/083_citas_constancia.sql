-- (5-dic-2026, decisión del Lic.) Constancia de la asesoría: cuándo se marcó atendida
-- y cuándo se le mandó al cliente el WhatsApp "Tu asesoría telefónica se realizó...".
ALTER TABLE citas_asesoria
  ADD COLUMN atendida_en DATETIME NULL AFTER atendida,
  ADD COLUMN constancia_enviada_en DATETIME NULL AFTER atendida_en;
