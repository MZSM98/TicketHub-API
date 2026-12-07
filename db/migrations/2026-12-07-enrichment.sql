-- Migración idempotente para bases MySQL ya inicializadas (ej. volumen persistente en Azure).
-- Uso: docker compose exec -T mysql mysql -uroot -p"$MYSQL_ROOT_PASSWORD" < db/migrations/2026-12-07-enrichment.sql

DELIMITER //

DROP PROCEDURE IF EXISTS tickethub_add_col //
CREATE PROCEDURE tickethub_add_col(
  IN p_db VARCHAR(64),
  IN p_table VARCHAR(64),
  IN p_col VARCHAR(64),
  IN p_def TEXT
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = p_db AND TABLE_NAME = p_table AND COLUMN_NAME = p_col
  ) THEN
    SET @sql = CONCAT('ALTER TABLE `', p_db, '`.`', p_table, '` ADD COLUMN `', p_col, '` ', p_def);
    PREPARE stmt FROM @sql;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END //

DROP PROCEDURE IF EXISTS tickethub_add_idx //
CREATE PROCEDURE tickethub_add_idx(
  IN p_db VARCHAR(64),
  IN p_table VARCHAR(64),
  IN p_idx VARCHAR(64),
  IN p_def TEXT
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = p_db AND TABLE_NAME = p_table AND INDEX_NAME = p_idx
  ) THEN
    SET @sql = CONCAT('ALTER TABLE `', p_db, '`.`', p_table, '` ADD ', p_def);
    PREPARE stmt FROM @sql;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END //

DELIMITER ;

-- 1. IdentityService
CALL tickethub_add_col('tickethub_identity', 'users', 'phone', 'VARCHAR(20) NULL AFTER employer_id');
CALL tickethub_add_col('tickethub_identity', 'users', 'birth_date', 'DATE NULL AFTER phone');
CALL tickethub_add_col('tickethub_identity', 'users', 'accepted_terms_at', 'DATETIME NULL AFTER birth_date');
CALL tickethub_add_col('tickethub_identity', 'users', 'tax_id', 'VARCHAR(20) NULL AFTER accepted_terms_at');
CALL tickethub_add_col('tickethub_identity', 'users', 'business_name', 'VARCHAR(200) NULL AFTER tax_id');
CALL tickethub_add_col('tickethub_identity', 'users', 'business_address', 'VARCHAR(255) NULL AFTER business_name');
CALL tickethub_add_col('tickethub_identity', 'users', 'business_city', 'VARCHAR(120) NULL AFTER business_address');
CALL tickethub_add_col('tickethub_identity', 'users', 'website_url', 'VARCHAR(255) NULL AFTER business_city');
CALL tickethub_add_col('tickethub_identity', 'users', 'organizer_description', 'VARCHAR(500) NULL AFTER website_url');
CALL tickethub_add_col('tickethub_identity', 'users', 'job_title', 'VARCHAR(80) NULL AFTER organizer_description');

-- 2. CatalogService
CALL tickethub_add_col('tickethub_catalog', 'venues', 'state', 'VARCHAR(120) NULL AFTER city');
CALL tickethub_add_col('tickethub_catalog', 'venues', 'country', 'VARCHAR(80) NULL AFTER state');
CALL tickethub_add_col('tickethub_catalog', 'venues', 'postal_code', 'VARCHAR(15) NULL AFTER country');
CALL tickethub_add_col('tickethub_catalog', 'venues', 'max_capacity', 'INT UNSIGNED NULL AFTER postal_code');
CALL tickethub_add_col('tickethub_catalog', 'venues', 'contact_phone', 'VARCHAR(20) NULL AFTER max_capacity');
CALL tickethub_add_col('tickethub_catalog', 'venues', 'access_notes', 'VARCHAR(500) NULL AFTER contact_phone');

CALL tickethub_add_col('tickethub_catalog', 'events', 'doors_open_at', 'DATETIME NULL AFTER starts_at');
CALL tickethub_add_col('tickethub_catalog', 'events', 'ends_at', 'DATETIME NULL AFTER doors_open_at');
CALL tickethub_add_col('tickethub_catalog', 'events', 'age_restriction', "ENUM('ALL_AGES','AGE_13_PLUS','AGE_16_PLUS','AGE_18_PLUS') NOT NULL DEFAULT 'ALL_AGES' AFTER ends_at");
CALL tickethub_add_col('tickethub_catalog', 'events', 'lineup', 'VARCHAR(500) NULL AFTER age_restriction');
CALL tickethub_add_col('tickethub_catalog', 'events', 'access_policy', 'VARCHAR(1000) NULL AFTER lineup');

CALL tickethub_add_col('tickethub_catalog', 'event_staff', 'assigned_gate', 'VARCHAR(80) NULL AFTER user_id');
CALL tickethub_add_col('tickethub_catalog', 'event_staff', 'shift_notes', 'VARCHAR(255) NULL AFTER assigned_gate');

-- 3. PurchaseService
ALTER TABLE tickethub_purchase.purchases
  MODIFY COLUMN status ENUM('CHECKOUT_PENDING', 'PAID', 'DECLINED') NOT NULL;
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'subtotal', 'DECIMAL(10, 2) NULL AFTER total');
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'service_fee', 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00 AFTER subtotal');
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'tax_amount', 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00 AFTER service_fee');
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'checkout_session_id', 'VARCHAR(255) NULL AFTER payment_reference');
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'checkout_url', 'VARCHAR(512) NULL AFTER checkout_session_id');
CALL tickethub_add_col('tickethub_purchase', 'purchases', 'checkout_expires_at', 'DATETIME NULL AFTER checkout_url');
CALL tickethub_add_idx('tickethub_purchase', 'purchases', 'uq_purchases_checkout_session', 'UNIQUE KEY uq_purchases_checkout_session (checkout_session_id)');

-- 4. TicketService
CALL tickethub_add_col('tickethub_ticket', 'tickets', 'access_gate', 'VARCHAR(80) NULL AFTER qr_key');

DROP PROCEDURE IF EXISTS tickethub_add_col;
DROP PROCEDURE IF EXISTS tickethub_add_idx;
