-- (6-dic-2026, decisión del Lic.) Varias instancias del amparo: amparo directo,
-- adhesivo, indirecto, revisión, queja, reclamación y hasta la SCJN (amparo directo
-- en revisión). Hasta 5 renglones por expediente, guardados como JSON:
-- [{"tipo":"revision","organo":"...","expediente":"RR 45/2027","fecha_notif":"2027-01-10",
--   "fecha_presentacion":"","presentado":false}, ...]
-- El renglón 1 se sigue copiando a amparo_tribunal / amparo_expediente.
ALTER TABLE expedientes
  ADD COLUMN amparo_instancias TEXT NULL;

-- El amparo que ya estaba capturado (amparo_tribunal / amparo_expediente) se muestra
-- solo como renglón 1 mientras amparo_instancias esté vacío (lo hace el PHP, sin
-- funciones JSON de MySQL).
