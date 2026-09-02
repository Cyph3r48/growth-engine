/**
 * Settings — provider, model, and credentials.
 *
 * Two rules the screen has to make visible rather than just obey:
 *
 *   Environment wins. A value in `.env` can't be changed here, and the row says so
 *   instead of silently accepting an edit that will never take effect.
 *
 *   Stored secrets are never readable. The field always starts empty and shows a masked
 *   tail — enough to tell two keys apart, not enough to use one.
 */
import { useEffect, useState } from 'react';
import { api, type SettingStatus } from './api';
import { c, font, glass, eyebrow, displayTitle } from './theme';

/** Ollama Cloud's flash tier is free — its key is the explicit opt-in for model copy. */
const PROVIDERS = [
  { value: 'anthropic', label: 'Anthropic', ready: true },
  { value: 'ollama', label: 'Ollama Cloud', ready: true },
];

const MODELS = [
  { value: 'claude-opus-5', label: 'Claude Opus 5', note: 'default · best judgement on tone' },
  { value: 'claude-sonnet-5', label: 'Claude Sonnet 5', note: 'faster, cheaper' },
  { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', note: 'cheapest' },
];

export function Settings() {
  const [settings, setSettings] = useState<SettingStatus[]>([]);
  const [encryptionReady, setEncryptionReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const r = await api.getSettings();
      setSettings(r.settings);
      setEncryptionReady(r.encryptionReady);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => void load(), []);

  const save = async (key: string, value: string) => {
    try {
      const r = await api.setSetting(key, value);
      setSettings(r.settings);
      setEncryptionReady(r.encryptionReady);
      setError(null);
      setSaved(key);
      setTimeout(() => setSaved((s) => (s === key ? null : s)), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const find = (key: string) => settings.find((s) => s.key === key);
  const provider = find('LLM_PROVIDER')?.preview ?? 'anthropic';

  if (loading) return <p style={{ color: c.slate }}>Loading…</p>;

  return (
    <div style={{ maxWidth: 720 }}>
      <h1 style={{ ...displayTitle, margin: '0 0 6px', fontSize: 24 }}>Settings</h1>
      <p style={{ margin: '0 0 24px', fontSize: 13, color: c.slate }}>
        Credentials are encrypted before they're stored, and never sent back to this screen.
      </p>

      {error && <Banner tone="error">{error}</Banner>}

      {!encryptionReady && (
        <Banner tone="warn">
          <strong>SETTINGS_SECRET is not set</strong>, so API keys can't be stored here at
          all. Add any long random string to <code style={mono}>.env</code> as{' '}
          <code style={mono}>SETTINGS_SECRET</code> and restart the API — it's what encrypts
          stored keys at rest. Non-secret settings below still work.
        </Banner>
      )}

      <Section title="Model">
        <Choice
          label="Provider"
          value={find('LLM_PROVIDER')?.preview ?? 'anthropic'}
          options={PROVIDERS.map((p) => ({ ...p, disabled: !p.ready }))}
          locked={find('LLM_PROVIDER')?.source === 'env'}
          onChange={(v) => save('LLM_PROVIDER', v)}
        />
        <p style={hint}>
          Anthropic is fixture-gated — it costs money, so a test run never touches it.
          Ollama Cloud's flash tier is free; setting its key is the explicit opt-in for
          real model copy, including inside FIXTURE_MODE.
        </p>

        {provider === 'ollama' ? (
          <TextField
            label="Model"
            setting={find('OLLAMA_MODEL')}
            placeholder="glm-5.3-flash"
            locked={find('OLLAMA_MODEL')?.source === 'env'}
            onSave={(v) => save('OLLAMA_MODEL', v)}
          />
        ) : (
          <Choice
            label="Model"
            value={find('ANTHROPIC_MODEL')?.preview ?? 'claude-opus-5'}
            options={MODELS.map((m) => ({ value: m.value, label: `${m.label} — ${m.note}` }))}
            locked={find('ANTHROPIC_MODEL')?.source === 'env'}
            onChange={(v) => save('ANTHROPIC_MODEL', v)}
          />
        )}
      </Section>

      <Section title="Credentials">
        {(['OLLAMA_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_PLACES_API_KEY', 'ELEVENLABS_API_KEY'] as const).map((key) => {
          const s = find(key);
          if (!s) return null;
          return (
            <SecretField
              key={key}
              setting={s}
              saved={saved === key}
              disabled={!encryptionReady}
              onSave={(v) => save(key, v)}
              onClear={() => save(key, '')}
            />
          );
        })}
      </Section>
    </div>
  );
}

function SecretField({
  setting,
  saved,
  disabled,
  onSave,
  onClear,
}: {
  setting: SettingStatus;
  saved: boolean;
  disabled: boolean;
  onSave: (value: string) => void;
  onClear: () => void;
}) {
  const [value, setValue] = useState('');
  const fromEnv = setting.source === 'env';

  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 7 }}>
        <span style={{ fontSize: 13.5 }}>{setting.label}</span>
        <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>
          {setting.source === 'unset'
            ? 'not set'
            : `${setting.preview} · from ${setting.source === 'env' ? '.env' : 'settings'}`}
        </span>
        {saved && <span style={{ fontFamily: font.mono, fontSize: 11, color: c.mint }}>saved</span>}
      </div>

      {fromEnv ? (
        <p style={{ ...hint, margin: 0 }}>
          Set in <code style={mono}>.env</code>, which always wins. Remove it there to manage
          it here instead.
        </p>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="password"
            value={value}
            disabled={disabled}
            placeholder={disabled ? 'needs SETTINGS_SECRET' : 'paste key'}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && value.trim()) {
                onSave(value);
                setValue('');
              }
            }}
            style={{ ...field, flex: 1, opacity: disabled ? 0.5 : 1 }}
            aria-label={setting.label}
          />
          <button
            disabled={disabled || !value.trim()}
            onClick={() => {
              onSave(value);
              setValue('');
            }}
            style={{ ...button, opacity: disabled || !value.trim() ? 0.4 : 1 }}
          >
            Save
          </button>
          {setting.source === 'database' && (
            <button onClick={onClear} style={{ ...button, color: c.rose, borderColor: 'rgba(232,106,124,.4)' }}>
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function TextField({
  label,
  setting,
  placeholder,
  locked,
  onSave,
}: {
  label: string;
  setting: SettingStatus | undefined;
  placeholder: string;
  locked?: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState('');

  if (locked)
    return (
      <p style={{ ...hint, margin: 0 }}>
        Set in <code style={mono}>.env</code>, which always wins.
      </p>
    );

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 7 }}>
        <span style={{ fontSize: 13.5 }}>{label}</span>
        {setting && (
          <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>
            {setting.source === 'unset'
              ? `default: ${placeholder}`
              : `${setting.preview} · from ${setting.source === 'env' ? '.env' : 'settings'}`}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && value.trim()) {
              onSave(value.trim());
              setValue('');
            }
          }}
          style={{ ...field, flex: 1 }}
          aria-label={label}
        />
        <button
          disabled={!value.trim()}
          onClick={() => {
            onSave(value.trim());
            setValue('');
          }}
          style={{ ...button, opacity: value.trim() ? 1 : 0.4 }}
        >
          Save
        </button>
      </div>
    </div>
  );
}

function Choice({
  label,
  value,
  options,
  locked,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  locked?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 7 }}>
        <span style={{ fontSize: 13.5 }}>{label}</span>
        {locked && (
          <span style={{ fontFamily: font.mono, fontSize: 11, color: c.slate }}>set in .env</span>
        )}
      </div>
      <select
        value={value}
        disabled={locked}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...field, opacity: locked ? 0.5 : 1 }}
        aria-label={label}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ ...glass, padding: 24, marginBottom: 18 }}>
      <span style={eyebrow}>{title}</span>
      <div style={{ marginTop: 16 }}>{children}</div>
    </section>
  );
}

function Banner({ tone, children }: { tone: 'error' | 'warn'; children: React.ReactNode }) {
  const palette =
    tone === 'error'
      ? { bg: 'rgba(232,106,124,.1)', border: 'rgba(232,106,124,.4)', fg: '#F7C6CD' }
      : { bg: 'rgba(255,182,72,.08)', border: 'rgba(255,182,72,.35)', fg: '#FFD79A' };

  return (
    <div
      style={{
        borderRadius: 12,
        padding: '12px 16px',
        marginBottom: 18,
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.fg,
        fontSize: 13,
        lineHeight: 1.55,
      }}
    >
      {children}
    </div>
  );
}

const field: React.CSSProperties = {
  background: 'rgba(255,255,255,.04)',
  border: `1px solid ${c.line}`,
  borderRadius: 8,
  color: c.paper,
  padding: '9px 11px',
  font: 'inherit',
  fontSize: 13.5,
  width: '100%',
};

const button: React.CSSProperties = {
  padding: '9px 16px',
  borderRadius: 8,
  background: 'rgba(255,255,255,.05)',
  border: `1px solid ${c.line}`,
  color: c.paper,
  fontSize: 13,
  flex: 'none',
};

const hint: React.CSSProperties = {
  margin: '0 0 14px',
  fontSize: 12,
  color: c.slate,
  lineHeight: 1.55,
};

const mono: React.CSSProperties = { fontFamily: font.mono, color: c.lilac };
