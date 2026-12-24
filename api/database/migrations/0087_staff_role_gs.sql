-- migrate:up transaction:false
ALTER TABLE booking_referrers
  DROP CHECK ck_booking_referrers_role,
  ADD CONSTRAINT ck_booking_referrers_role CHECK (
    (kind = 'SHAREHOLDER' AND staff_role IS NULL)
    OR (kind = 'STAFF' AND staff_role IN ('LT', 'PV', 'BAR', 'TN', 'KHO', 'QL', 'GS')));

-- migrate:down
-- irreversible: migrations are forward-only. Restore a backup or fix forward.
