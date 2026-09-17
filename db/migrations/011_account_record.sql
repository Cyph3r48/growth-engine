-- 011_account_record — WP-15: the account fields the Client Lifecycle spec asks for,
-- and the per-offer outcome the Planner will need.
--
-- The spec's account record is more than the sales record: package, start date, billing
-- status, renewal/anniversary date. plan/mrr/client_since already exist on businesses;
-- what was missing is what the billing side observes. Manual entry is the design — do
-- NOT wire a payment processor to this; the operator records what their own billing
-- says, and the churn + upsell rules read it.
--
-- `approvals.outcome` is deliberately NOT `approvals.status`: status records whether
-- *we* chose to put an offer in front of a client; outcome records what the *client*
-- said about it. The Planner would read one as the other — that confusion is why this
-- column exists as a distinct field.

ALTER TABLE businesses
  ADD COLUMN billing_status text NOT NULL DEFAULT 'current'
    CHECK (billing_status IN ('current', 'failed', 'cancelled')),
  ADD COLUMN renewal_at date;

ALTER TABLE approvals
  ADD COLUMN outcome text
    CHECK (outcome IS NULL OR outcome IN ('accepted', 'declined', 'no_response')),
  ADD COLUMN outcome_at timestamptz;