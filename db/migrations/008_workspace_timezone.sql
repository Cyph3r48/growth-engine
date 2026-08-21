-- 008 — a timezone per market.
--
-- "After hours" is the entire product. It is also the one fact about a call that cannot
-- be derived without knowing where the business is: 7pm in the-target-market and 7pm in
-- the-second-market are two hours apart, and a single hardcoded zone would mis-label every
-- Florida call by exactly the amount that matters most.

ALTER TABLE workspaces
  ADD COLUMN timezone text NOT NULL DEFAULT 'America/Denver';

UPDATE workspaces SET timezone = 'America/New_York' WHERE slug = 'workspace-jax';
