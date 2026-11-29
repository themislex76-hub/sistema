-- (28 nov 2026) Fecha en que se DICTÓ el acuerdo, tal como la lee la IA del
-- documento (FECHA_ACUERDO). El revisor de términos cuenta desde aquí, nunca
-- desde el día en que se subió el PDF al sistema (caso real Exp. 300/2026).
ALTER TABLE expediente_documentos ADD COLUMN ia_fecha_acuerdo DATE NULL;
ALTER TABLE avisos_boletin ADD COLUMN ia_fecha_acuerdo DATE NULL;
