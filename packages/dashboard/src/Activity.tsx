/**
 * Agent activity (BUILD_SPEC §8.3): what is running, what is queued, what failed, and
 * the kill switch.
 *
 * The switch is at the top and it is the loudest thing on the screen because that is the
 * one moment someone reaches for this page in a hurry. It stops workers claiming new
 * work on every box, not just this one — jobs already running are left to finish, since
 * killing a render halfway produces a corrupt file and an attempt that has to be redone.
 */
import { useEffect, useState } from 'react';
import { api, type ActivityRow, type Job } from './api';
import { c } from './theme';
import { Empty, Panel, Pill, ScreenTitle, button, mono, relative, table, td, th } from './ui';

export function Activity({ onError }: { onError: (message: string | null) => void }) {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const data = await api.getActivity();
      setRows(data.activity);
      setJobs(data.jobs);
      setPaused(data.paused);
      onError(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  // Polled, not streamed. One operator watching one screen does not justify a socket,
  // and a five-second refresh is indistinguishable from live at this cadence.
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);

  const toggle = async () => {
    setBusy(true);
    try {
      await api.setPaused(!paused);
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const running = jobs.filter((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued');
  const failed = jobs.filter((j) => j.status === 'failed');

  return (
    <>
      <ScreenTitle
        title="Agent activity"
        subtitle={
          paused
            ? 'Paused — no worker on any box is claiming new work.'
            : `${running.length} running · ${queued.length} queued · ${failed.length} failed`
        }
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          padding: '14px 16px',
          marginBottom: 16,
          borderRadius: 14,
          border: `1px solid ${paused ? 'rgba(232,106,124,.45)' : c.line}`,
          background: paused ? 'rgba(232,106,124,.08)' : 'rgba(255,255,255,.02)',
        }}
      >
        <div>
          <div style={{ fontSize: 14, fontWeight: 600, color: paused ? '#F7C6CD' : c.paper }}>
            {paused ? 'Agents are paused' : 'Agents are running'}
          </div>
          <div style={{ fontSize: 12, color: c.slate, marginTop: 3 }}>
            {paused
              ? 'Anything already running will finish. Nothing new starts.'
              : 'Pausing stops every worker claiming new work, on every box.'}
          </div>
        </div>
        <button
          onClick={toggle}
          disabled={busy}
          style={{
            ...button,
            padding: '10px 18px',
            fontSize: 13,
            fontWeight: 600,
            color: paused ? '#08090A' : '#F7C6CD',
            background: paused ? c.mint : 'rgba(232,106,124,.16)',
            border: `1px solid ${paused ? c.mint : 'rgba(232,106,124,.5)'}`,
            opacity: busy ? 0.5 : 1,
          }}
        >
          {busy ? '…' : paused ? 'Resume agents' : 'Pause all agents'}
        </button>
      </div>

      {jobs.length > 0 && (
        <Panel title={`jobs · ${running.length + queued.length} open`}>
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>job</th><th style={th}>status</th><th style={th}>needs</th>
                <th style={th}>tries</th><th style={th}>queued</th><th style={th}>error</th>
              </tr>
            </thead>
            <tbody>
              {jobs.slice(0, 20).map((job) => (
                <tr key={job.id}>
                  <td style={{ ...td, ...mono }}>{job.kind}</td>
                  <td style={td}><JobPill status={job.status} /></td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{job.requires}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{job.attempts}/{job.max_attempts}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{relative(job.created_at)}</td>
                  <td style={{ ...td, fontSize: 11.5, color: job.last_error ? '#F7C6CD' : c.slate, maxWidth: 280 }}>
                    {job.last_error ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      <Panel title="run log">
        {!rows ? (
          <Empty>Loading…</Empty>
        ) : rows.length === 0 ? (
          <Empty>No agent has run yet. Every agent action lands here with its cost and duration.</Empty>
        ) : (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>when</th><th style={th}>agent</th><th style={th}>action</th>
                <th style={th}>service</th><th style={th}>took</th><th style={th}>cost</th>
                <th style={th}>result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td style={{ ...td, ...mono, color: c.slate, whiteSpace: 'nowrap' }}>{relative(row.created_at)}</td>
                  <td style={{ ...td, ...mono }}>{row.agent}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{row.action}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{row.service ?? '—'}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>
                    {row.duration_ms === null ? '—' : formatMs(row.duration_ms)}
                  </td>
                  <td style={{ ...td, ...mono, color: Number(row.cost_usd) > 0 ? c.paper : c.slate }}>
                    {Number(row.cost_usd) > 0 ? `$${Number(row.cost_usd).toFixed(4)}` : '—'}
                  </td>
                  <td style={{ ...td, fontSize: 11.5, maxWidth: 300 }}>
                    {row.status === 'ok' ? (
                      <span style={{ color: c.mint }}>ok</span>
                    ) : (
                      <span style={{ color: '#F7C6CD' }}>{row.error ?? 'error'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

function JobPill({ status }: { status: Job['status'] }) {
  const tone =
    status === 'running' ? c.lilac : status === 'failed' ? c.rose : status === 'done' ? c.mint : c.slate;
  return <Pill tone={tone}>{status}</Pill>;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}m`;
}
