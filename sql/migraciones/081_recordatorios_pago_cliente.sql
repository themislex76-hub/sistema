-- (1 dic 2026, revisión del bot 1866/1965/1968, OK del Lic.) Cuando la persona
-- dice "el viernes tengo el dinero" el bot lo anota aquí y el sistema le
-- escribe solo ese día (cron_recordatorio_pago_pendiente.php, cada 10 min).
CREATE TABLE IF NOT EXISTS recordatorios_pago_cliente (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  telefono VARCHAR(20) NOT NULL,
  enviar_en DATETIME NOT NULL,
  motivo VARCHAR(255) NULL,
  estado ENUM('pendiente','enviado','omitido') NOT NULL DEFAULT 'pendiente',
  nota VARCHAR(255) NULL,
  creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atendido_en DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_pendientes (estado, enviar_en),
  KEY idx_telefono (telefono)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
