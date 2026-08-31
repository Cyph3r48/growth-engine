/**
 * Operator-editable configuration, including credentials.
 *
 * **The environment always wins.** A value set in env is never overridden by the
 * database, so a VPS behaves exactly as it did before this existed and there is no way
 * to change production credentials from a browser. What this adds is a way to paste a
 * key into a screen on your own machine instead of editing a dotfile and restarting.
 *
 * Secrets are encrypted at rest with a key derived from `SETTINGS_SECRET`, which itself
 * only ever comes from env. Without it, secrets cannot be stored at all — a key sitting
 * in plaintext in a database is worse than the dotfile it replaced.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { query, queryOne, currentWorkspaceId } from './db.js';

/** Settings the system knows about. Anything else is rejected. */
export const SETTING_KEYS = {
  ANTHROPIC_API_KEY: { secret: true, label: 'Anthropic API key' },
  ANTHROPIC_MODEL: { secret: false, label: 'Model' },
  LLM_PROVIDER: { secret: false, label: 'Provider' },
  OLLAMA_API_KEY: { secret: true, label: 'Ollama Cloud API key' },
  OLLAMA_MODEL: { secret: false, label: 'Ollama model' },
  GOOGLE_PLACES_API_KEY: { secret: true, label: 'Google Places API key' },
  ELEVENLABS_API_KEY: { secret: true, label: 'ElevenLabs API key' },
  ELEVENLABS_VOICE_ID: { secret: false, label: 'ElevenLabs voice' },
} as const;

export type SettingKey = keyof typeof SETTING_KEYS;

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTING_KEYS;
}

export class SettingsSecretMissing extends Error {
  constructor() {
    super(
      'SETTINGS_SECRET is not set, so credentials cannot be stored. Add any long random ' +
        'string to .env as SETTINGS_SECRET and restart — it encrypts stored keys at rest. ' +
        'Until then, put credentials in .env directly.',
    );
    this.name = 'SettingsSecretMissing';
  }
}

const SALT = 'growth-engine/settings/v1';

function derivedKey(): Buffer {
  const secret = process.env.SETTINGS_SECRET;
  if (!secret) throw new SettingsSecretMissing();
  return scryptSync(secret, SALT, 32);
}

function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivedKey(), iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}

function decrypt(stored: string): string {
  const [iv, tag, body] = stored.split(':');
  if (!iv || !tag || !body) throw new Error('Stored secret is malformed');
  const decipher = createDecipheriv('aes-256-gcm', derivedKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

interface SettingRow {
  key: string;
  value: string | null;
  value_encrypted: string | null;
  is_secret: boolean;
  updated_at: Date;
}

/**
 * Resolve a setting: environment first, then the database, then undefined.
 *
 * A decrypt failure is treated as "not set" rather than thrown. It means
 * SETTINGS_SECRET changed since the value was written, and the useful behaviour is to
 * fall back to whatever else is configured and let the settings screen show it needs
 * re-entering — not to take the whole pipeline down.
 */
export async function getSetting(key: SettingKey): Promise<string | undefined> {
  const fromEnv = process.env[key];
  if (fromEnv) return fromEnv;

  const row = await queryOne<SettingRow>(
    `SELECT * FROM settings WHERE workspace_id = $1 AND key = $2`,
    [currentWorkspaceId(), key],
  );
  if (!row) return undefined;
  if (!row.is_secret) return row.value ?? undefined;

  try {
    return decrypt(row.value_encrypted!);
  } catch {
    return undefined;
  }
}

export async function setSetting(key: SettingKey, value: string, by = 'human'): Promise<void> {
  const spec = SETTING_KEYS[key];
  const trimmed = value.trim();
  if (!trimmed) return void clearSetting(key);

  await query(
    `INSERT INTO settings (workspace_id, key, value, value_encrypted, is_secret, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (workspace_id, key) DO UPDATE SET
       value = EXCLUDED.value,
       value_encrypted = EXCLUDED.value_encrypted,
       is_secret = EXCLUDED.is_secret,
       updated_at = now(),
       updated_by = EXCLUDED.updated_by`,
    [
      currentWorkspaceId(),
      key,
      spec.secret ? null : trimmed,
      spec.secret ? encrypt(trimmed) : null,
      spec.secret,
      by,
    ],
  );
}

export async function clearSetting(key: SettingKey): Promise<void> {
  await query(`DELETE FROM settings WHERE workspace_id = $1 AND key = $2`, [
    currentWorkspaceId(),
    key,
  ]);
}

export interface SettingStatus {
  key: SettingKey;
  label: string;
  secret: boolean;
  /** Where the effective value comes from. `env` cannot be changed from the UI. */
  source: 'env' | 'database' | 'unset';
  /** Full value for non-secrets; last four characters for secrets; null when unset. */
  preview: string | null;
  updatedAt: string | null;
}

/**
 * What the settings screen renders. Never returns a stored secret — only its source and
 * a four-character tail, which is enough to tell two keys apart and not enough to use.
 */
export async function listSettings(): Promise<SettingStatus[]> {
  const rows = await query<SettingRow>(`SELECT * FROM settings WHERE workspace_id = $1`, [
    currentWorkspaceId(),
  ]);
  const byKey = new Map(rows.map((r) => [r.key, r]));

  return (Object.keys(SETTING_KEYS) as SettingKey[]).map((key) => {
    const spec = SETTING_KEYS[key];
    const fromEnv = process.env[key];
    const row = byKey.get(key);

    const mask = (value: string) =>
      spec.secret ? `••••${value.slice(-4)}` : value;

    if (fromEnv) {
      return {
        key, label: spec.label, secret: spec.secret,
        source: 'env' as const, preview: mask(fromEnv), updatedAt: null,
      };
    }
    if (row) {
      let plain: string | null = row.value;
      if (row.is_secret) {
        try {
          plain = decrypt(row.value_encrypted!);
        } catch {
          plain = null;
        }
      }
      return {
        key, label: spec.label, secret: spec.secret,
        source: plain === null ? ('unset' as const) : ('database' as const),
        preview: plain === null ? null : mask(plain),
        updatedAt: row.updated_at.toISOString(),
      };
    }
    return { key, label: spec.label, secret: spec.secret, source: 'unset' as const, preview: null, updatedAt: null };
  });
}

export function settingsSecretConfigured(): boolean {
  return Boolean(process.env.SETTINGS_SECRET);
}
