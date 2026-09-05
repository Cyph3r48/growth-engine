-- 009 — one pending audit draft per business, enforced by the database.
--
-- The audit agent checks for a pending draft before building (7d08edd), but two
-- concurrent runs can both pass that check and both insert. The database is the only
-- referee neither run can lie to: the second INSERT fails and its transaction rolls
-- back. The delete prunes drafts stacked by the old bug, keeping the newest pending
-- one per business.

DELETE FROM approvals a
  USING approvals b
 WHERE a.kind = 'audit' AND a.status = 'pending'
   AND b.kind = 'audit' AND b.status = 'pending'
   AND a.workspace_id = b.workspace_id
   AND a.place_id = b.place_id
   AND (a.created_at, a.id) < (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_pending_audit
  ON approvals (workspace_id, place_id)
  WHERE kind = 'audit' AND status = 'pending';