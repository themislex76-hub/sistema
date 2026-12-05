-- (5-dic-2026, decisión del Lic.) Respuesta del cliente a la constancia ("¿Nos confirmas...? Responde SÍ o NO")
-- y botón "No contestó" (2 llamadas sin respuesta; puerta cerrada: sin devolución ni reprogramación).
ALTER TABLE citas_asesoria
  ADD COLUMN no_contesto_en DATETIME NULL AFTER constancia_enviada_en,
  ADD COLUMN constancia_respuesta VARCHAR(12) NULL AFTER no_contesto_en,
  ADD COLUMN constancia_respuesta_en DATETIME NULL AFTER constancia_respuesta,
  ADD COLUMN constancia_respuesta_texto VARCHAR(500) NULL AFTER constancia_respuesta_en;
