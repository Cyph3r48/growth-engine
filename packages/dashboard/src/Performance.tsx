/**
 * Performance (§8.4) and client health (§8.5).
 *
 * The chart that matters here is score calibration. A rising line means a high discovery
 * score really does predict a reply; **a flat line means the scorer is sorting on noise**,
 * and that is not fixed by nudging weights — it means the signals themselves are wrong.
 *
 * Every rate is shown with its denominator. At this volume "75%" is three leads out of
 * four, and a percentage without its count is how a scorer gets retuned on a sample of
 * four.
 */
import { useEffect, useState } from 'react';
import { api, type ClientHealth, type FunnelStep, type CalibrationBucket, type SegmentPerformance, type WatchBand } from './api';
import { c } from './theme';
import { Bar, Empty, Panel, Pill, Rate, ScreenTitle, button, mono, relative, table, td, th } from './ui';

export function Performance({ onError }: { onError: (message: string | null) => void }) {
  const [funnel, setFunnel] = useState<FunnelStep[]>([]);
  const [calibration, setCalibration] = useState<CalibrationBucket[]>([]);
  const [segments, setSegments] = useState<SegmentPerformance[]>([]);
  const [watch, setWatch] = useState<WatchBand[]>([]);
  const [clients, setClients] = useState<ClientHealth[]>([]);
  const [by, setBy] = useState<'finding_type' | 'vertical'>('finding_type');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const [perf, { clients }] = await Promise.all([api.getPerformance(by), api.getClients()]);
        setFunnel(perf.funnel);
        setCalibration(perf.calibration);
        setSegments(perf.segments);
        setWatch(perf.watch);
        setClients(clients);
        onError(null);
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    })();
  }, [by]);

  const top = funnel[0]?.reached ?? 0;
  const anyOutcome = calibration.some((b) => b.replied > 0 || b.booked > 0);

  return (
    <>
      <ScreenTitle
        title="Performance"
        subtitle={loading ? 'Loading…' : `${top} leads discovered · ${clients.length} clients`}
      />

      <Panel title="funnel">
        {funnel.length === 0 || top === 0 ? (
          <Empty>Nothing has moved through the pipeline yet.</Empty>
        ) : (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>stage</th><th style={th}>ever reached</th>
                <th style={th}>here now</th><th style={th}>from previous</th><th style={th} />
              </tr>
            </thead>
            <tbody>
              {funnel.map((step) => (
                <tr key={step.stage}>
                  <td style={{ ...td, ...mono }}>{step.stage.replace('_', ' ')}</td>
                  <td style={{ ...td, ...mono }}>{step.reached}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{step.current}</td>
                  <td style={{ ...td, ...mono, color: step.conversion === null ? c.slate : c.paper }}>
                    {step.conversion === null ? '—' : `${Math.round(step.conversion * 100)}%`}
                  </td>
                  <td style={{ ...td, width: '38%' }}><Bar fraction={top ? step.reached / top : 0} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="score calibration">
        {calibration.length === 0 ? (
          <Empty>No scored leads yet.</Empty>
        ) : (
          <>
            {!anyOutcome && (
              /* Say it plainly rather than drawing a flat line and letting it be read as
                 a finding — there are no outcomes yet, so there is nothing to calibrate. */
              <p style={{ margin: '0 0 12px', fontSize: 12, color: c.slate, lineHeight: 1.55 }}>
                No replies or bookings recorded yet, so there is nothing to calibrate against.
                This becomes readable once outreach has run. A rising line means the weights
                work; a flat one means the scorer is sorting on noise.
              </p>
            )}
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>score</th><th style={th}>leads</th>
                  <th style={th}>replied</th><th style={th}>booked</th><th style={th} />
                </tr>
              </thead>
              <tbody>
                {calibration.map((bucket) => (
                  <tr key={bucket.bucket}>
                    <td style={{ ...td, ...mono }}>{bucket.bucket}–{bucket.bucket + 9}</td>
                    <td style={{ ...td, ...mono, color: c.slate }}>{bucket.leads}</td>
                    <td style={{ ...td, ...mono }}><Rate value={bucket.replyRate} of={bucket.leads} /></td>
                    <td style={{ ...td, ...mono }}><Rate value={bucket.bookedRate} of={bucket.leads} /></td>
                    <td style={{ ...td, width: '34%' }}>
                      <Bar fraction={bucket.replyRate ?? 0} tone={c.mint} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Panel>

      <Panel
        title={`win rate by ${by.replace('_', ' ')}`}
        right={
          <button
            style={button}
            onClick={() => setBy(by === 'finding_type' ? 'vertical' : 'finding_type')}
          >
            show by {by === 'finding_type' ? 'vertical' : 'finding type'}
          </button>
        }
      >
        {segments.length === 0 ? (
          <Empty>No audits yet.</Empty>
        ) : (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>{by.replace('_', ' ')}</th><th style={th}>leads</th>
                <th style={th}>replied</th><th style={th}>booked</th><th style={th}>closed</th><th style={th}>mrr</th>
              </tr>
            </thead>
            <tbody>
              {segments.map((row) => (
                <tr key={row.segment}>
                  <td style={{ ...td, ...mono }}>{row.segment.replace(/_/g, ' ')}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{row.leads}</td>
                  <td style={{ ...td, ...mono }}>{row.replied}</td>
                  <td style={{ ...td, ...mono }}>{row.booked}</td>
                  <td style={{ ...td, ...mono }}>{row.closed}</td>
                  <td style={{ ...td, ...mono, color: row.mrr ? c.mint : c.slate }}>
                    {row.mrr ? `$${Number(row.mrr).toLocaleString()}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="watch-through vs reply">
        {watch.length === 0 ? (
          <Empty>No videos sent yet.</Empty>
        ) : (
          <table style={table}>
            <thead>
              <tr><th style={th}>watched</th><th style={th}>leads</th><th style={th}>replied</th><th style={th} /></tr>
            </thead>
            <tbody>
              {watch.map((band) => (
                <tr key={band.band}>
                  <td style={{ ...td, ...mono }}>{band.band}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{band.leads}</td>
                  <td style={{ ...td, ...mono }}><Rate value={band.replyRate} of={band.leads} /></td>
                  <td style={{ ...td, width: '34%' }}><Bar fraction={band.replyRate ?? 0} tone={c.lilacPale} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="client health">
        {clients.length === 0 ? (
          <Empty>No clients yet. Tenure, plan, call volume and the churn trend land here.</Empty>
        ) : (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>client</th><th style={th}>plan</th><th style={th}>mrr</th>
                <th style={th}>tenure</th><th style={th}>calls 30d</th><th style={th}>after hours</th>
                <th style={th}>trend</th><th style={th}>last call</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => (
                <tr key={client.placeId}>
                  <td style={td}>
                    {client.name}{' '}
                    {client.stage === 'churn_risk' && <Pill tone={c.rose}>churn risk</Pill>}
                    {client.stage === 'upsell_targeted' && <Pill tone={c.lilac}>offer queued</Pill>}
                  </td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{client.plan ?? '—'}</td>
                  <td style={{ ...td, ...mono }}>{client.mrr ? `$${client.mrr}` : '—'}</td>
                  <td style={{ ...td, ...mono, color: c.slate }}>
                    {client.tenureDays === null ? '—' : `${client.tenureDays}d`}
                  </td>
                  <td style={{ ...td, ...mono }}>{client.calls30d}</td>
                  <td style={{ ...td, ...mono, color: c.mint }}>{client.afterHours30d}</td>
                  <td style={{ ...td, ...mono }}><Trend now={client.calls30d} before={client.callsPrev30d} /></td>
                  <td style={{ ...td, ...mono, color: c.slate }}>{relative(client.lastCallAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

/** Direction only. A percentage change off a base of three calls is noise with a decimal point. */
function Trend({ now, before }: { now: number; before: number }) {
  if (before === 0) return <span style={{ color: c.slate }}>—</span>;
  const ratio = now / before;
  if (ratio < 0.5) return <span style={{ color: c.rose }}>▼ {before} → {now}</span>;
  if (ratio > 1.25) return <span style={{ color: c.mint }}>▲ {before} → {now}</span>;
  return <span style={{ color: c.slate }}>steady</span>;
}
