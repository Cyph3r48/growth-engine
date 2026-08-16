-- 004_settings — operator-editable configuration, including credentials.
--
-- The standing rule is "secrets from env only". This relaxes it deliberately and
-- narrowly: one operator running this on their own machine wants to paste a key into a
-- screen, not edit a dotfile and restart a process.
--
-- The relaxation is bounded three ways:
--   * env always wins. A key in the environment is never overridden by this table, so
--     production and the VPSs keep behaving exactly as before.
--   * secret values are encrypted at rest with a key derived from SETTINGS_SECRET,
--     which itself only ever comes from env. No SETTINGS_SECRET, no stored secrets.
--   * the API never returns a stored secret — only whether one is set, and a masked
--     preview of its last four characters.

CREATE TABLE settings (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key           text NOT NULL,
  -- Plaintext for non-secret settings (provider, model). NULL when the value is secret.
  value         text,
  -- iv:tag:ciphertext, base64. NULL when the value is not secret.
  value_encrypted text,
  is_secret     boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text,

  PRIMARY KEY (workspace_id, key),
  CONSTRAINT settings_has_exactly_one_value CHECK (num_nonnulls(value, value_encrypted) = 1),
  CONSTRAINT settings_secret_is_encrypted CHECK (NOT is_secret OR value_encrypted IS NOT NULL),
  CONSTRAINT settings_plain_is_not_secret CHECK (is_secret OR value IS NOT NULL)
);
