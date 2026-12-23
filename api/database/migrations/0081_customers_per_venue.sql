-- Run while writes are stopped. Fail BEFORE altering customers if a legacy profile
-- has multiple venues, or has no activity and its organization has no unique venue.
CREATE TEMPORARY TABLE customer_venue_map (
  customer_id BIGINT UNSIGNED PRIMARY KEY,
  venue_id BIGINT UNSIGNED NOT NULL,
  CONSTRAINT ck_customer_venue_unambiguous CHECK (venue_id > 0)
);

INSERT INTO customer_venue_map (customer_id, venue_id)
SELECT c.id, CASE
  WHEN a.first_venue <> a.last_venue THEN 0
  WHEN a.first_venue IS NOT NULL THEN a.first_venue
  WHEN org.venue_count = 1 THEN org.only_venue
  ELSE 0 END
FROM customers c
LEFT JOIN (
  SELECT organization_id, customer_id, MIN(venue_id) first_venue, MAX(venue_id) last_venue
  FROM (
    SELECT organization_id, customer_id, venue_id FROM visits WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM reservations WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM waitlist_entries WHERE customer_id IS NOT NULL
    UNION ALL SELECT organization_id, customer_id, venue_id FROM booking_referrers WHERE customer_id IS NOT NULL
  ) activity GROUP BY organization_id, customer_id
) a ON a.organization_id = c.organization_id AND a.customer_id = c.id
LEFT JOIN (
  SELECT organization_id, COUNT(*) venue_count, MIN(id) only_venue FROM venues GROUP BY organization_id
) org ON org.organization_id = c.organization_id;

ALTER TABLE customers ADD COLUMN venue_id BIGINT UNSIGNED NULL AFTER organization_id;
UPDATE customers c JOIN customer_venue_map m ON m.customer_id = c.id SET c.venue_id = m.venue_id;
ALTER TABLE customers
  MODIFY venue_id BIGINT UNSIGNED NOT NULL,
  DROP INDEX uq_customers_org_phone,
  ADD UNIQUE KEY uq_customers_venue_phone (organization_id, venue_id, phone_hmac),
  ADD CONSTRAINT fk_customers_venue FOREIGN KEY (organization_id, venue_id) REFERENCES venues (organization_id, id);
DROP TEMPORARY TABLE customer_venue_map;
