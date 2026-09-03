# WP-12 — Deployment

The plan, grounded in the operator's answers (2026-09-02) and the spec in
`docs/BUILD_PLAN.md` WP-12 + `docs/ARCHITECTURE.md`. Execution starts when VPS1's
address lands (below) and the operator says go.

## Operator answers, recorded

- **Q1** VPS naming: both boxes are "SMC-v3". SSH keys on this desktop reach both
  servers — confirmed. `~/.ssh/config` already has `Host vps2` (redacted-public-ip-2, root,
  key `redacted-ssh-key-1`). **VPS1 has no config entry — its address is the one missing input.**
- **Q2** `videos.<domain>` = same as the sending domain. The sending domain itself is
  still undecided (blocker #4), so nginx ships with a placeholder vhost and the real
  name drops in when it's chosen. Nothing else blocks on it.
- **Q3** `.env` reaches the boxes by hand: the coordinator generates the contents,
  the operator places them at `/etc/growth-engine/.env` (mode 0600). No keys transit
  a chat transcript — that is how the 08-16 incident happened.
- **Q4** Renders run on the desktop (primary render worker, already capability-gated).
  VPS2 keeps Hermes/SMC/n8n and adds only the nginx video host; per ARCHITECTURE.md it
  stays a *secondary*, never-required worker. If the pipeline stalls when the desktop
  sleeps, the design is wrong — the job queue already tolerates that.

## Box map

| Box | Runs | Notes |
|---|---|---|
| **VPS1** (KVM2 · 2 vCPU · 8 GB) | Postgres, API + dashboard, MCP server, sweep timers, nightly pg_dump source | small coordination box; renders never run here |
| **VPS2** (`vps2`, KVM4 · 4 vCPU · 16 GB) | nginx → `packages/web` (landing pages `/a/{token}`), pg_dump destination | existing Hermes/SMC/n8n/Cyph3r untouched |
| **Desktop** (this box) | primary render worker (`WORKER_CAPABILITIES=render`), development | renders are pull-based; desktop optional, never required |

**Public surface: only `videos.<domain>` on VPS2.** The dashboard and API bind to
127.0.0.1 on VPS1 and the operator reaches them over an SSH tunnel
(`ssh -L 4000:localhost:4000 vps1`) — there is no public auth on the dashboard and
none is planned; it is a single-operator surface. MCP is reachable only from VPS2
(Hermes), authenticated by `MCP_TOKEN`.

## Environment

`.env` at `/etc/growth-engine/.env`, mode 0600, `EnvironmentFile=` in every unit.
Coordinator generates; operator places. Per box:

- **VPS1**: `DATABASE_URL` (local Postgres), `WORKSPACE=workspace`,
  `SETTINGS_SECRET`, `TRACKING_SALT`, `MCP_TOKEN`, `BUDGET_WARN_AT`,
  `PLACES_COST_SEARCH_USD` / `PLACES_COST_DETAILS_USD` (once read off a real bill).
  Provider/API keys go in via the **Settings screen** on the deployed dashboard, not
  `.env` — that is the whole point of encrypted settings.
  ⚠️ **`SETTINGS_SECRET` must be the same value as the desktop's** if the desktop
  database is carried over (below), or every stored secret becomes undecryptable.
- **VPS2** (`packages/web`): `DATABASE_URL` pointing at VPS1 Postgres (VPS2 can reach
  VPS1 per spec), `TRACKING_SALT` (same value — watch tokens hash with it).
- **Desktop worker**: `DATABASE_URL` → VPS1, `WORKER_CAPABILITIES=render`,
  `RENDER_CONCURRENCY=2` (measured: ~1.5–2 GB per Chromium instance).

**First deploy carries the desktop's data** (`pg_dump` desktop → VPS1 restore): the
20 real businesses, the queue, the audits — the pipeline's state is real already.

## Units, timers, CI

- `growth-engine-api.service`, `growth-engine-mcp.service` (VPS1),
  `growth-engine-web.service` (VPS2) — all `Restart=on-failure`, `EnvironmentFile` as
  above. Node 22, repo cloned to `/opt/growth-engine`, `npm ci` at root
  (`packages/video` never installs on VPS1 — that is what keeps Chromium off the
  small box).
- **Sweep timers on VPS1** (the "nothing schedules the sweeps" gap this WP owns):
  daily `npm run sweep` (lifecycle), weekly `npm run sweep -- --upsell`.
- **CI**: `.github/workflows/ci.yml` — `npm run typecheck` on every push. Cheap, and
  it catches the error class agents produce most often. (Live from this commit.)
- **Backups**: nightly `pg_dump` VPS1 → VPS2 over SSH, 30-day retention, **plus one
  restore test actually run and recorded** — the spec's emphasis, not boilerplate.

## First-deploy runbook (one command: `scripts/deploy.sh`, written at execution)

1. VPS1: Node 22 + Postgres, clone (private repo — deploy key), `npm ci`, `npm run
   migrate`, restore the desktop's data dump, operator places `.env`, install units +
   timers, verify API locally.
2. VPS2: clone, `npm ci` for `packages/web`, web unit, nginx placeholder vhost
   (certbot when the domain lands), verify `/a/{token}` with a test token.
3. Desktop: worker repointed at VPS1, render one queued video end to end — the real test.
4. Hermes (already on VPS2): point its MCP config at VPS1 with `MCP_TOKEN`.
5. Backups: timer, retention, the restore test.

## Open items

- [ ] **VPS1 address** (IP/host) — add an ssh config entry like `vps2`'s.
- [ ] The sending/video domain (blocker #4 — rides with WP-9).
- [ ] Restore test after the first real backup.