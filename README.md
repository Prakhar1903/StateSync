# StateSync · Phase 3

StateSync implements the SNH-WD-01 dashboard builder with Yjs durable sync, server-issued identity and room permissions, cross-device and crash session recovery, field conflict resolution, inspectable outbox actions, deterministic replay, network simulation, live sync/recovery metrics, seeded durable stress testing, and single-use QR device handoff.

## Run the app

Use Node.js 20.19+ with npm.

### Split development / preview mode

```bash
npm ci
npm run dev
```

Open [the development dashboard](http://localhost:5173) (or add `?demo=1` for the demo toolbar). The sync server listens on port `1234`.

To run the production preview with Workbox service-worker precaching:

```bash
npm run build
npm run server
```

In a separate terminal:

```bash
npm run preview
```

Open [the production preview](http://localhost:4173/?demo=1). Wait until `navigator.serviceWorker.controller` is truthy before testing offline reload or tab crash recovery.

### Same-origin demo (`npm run demo`)

Build and serve the dashboard, HTTP API, and WebSockets from a single origin on `PORT` (default `1234`):

```bash
STATESYNC_DATA_DIR=/tmp/statesync-demo npm run demo
```

Open `http://localhost:1234/?demo=1`. HTTP and WebSocket URLs are automatically derived from `location.origin` (`http:`/`ws:` or `https:`/`wss:`).

### Protected HTTPS tunnel setup

When exposing the same-origin demo to a physical phone over the internet, isolate demo state and gate access before starting the server:

1. Use an isolated data directory so your local demo data stays separate:
   ```bash
   export STATESYNC_DATA_DIR=/tmp/statesync-tunnel-demo
   export STATESYNC_ACCESS_KEY="<strong-random-gate-key>"
   ```
2. Keep the seeded passwordless `POST /login` behind an access gate:
   - Setting `STATESYNC_ACCESS_KEY` requires callers of `POST /login` to supply matching `accessKey` or `X-Demo-Gate`.
   - In addition, place the server behind an authenticated HTTPS reverse proxy or tunnel (for example Cloudflare Tunnel with Cloudflare Access, Tailscale Funnel/Serve, or Caddy/Nginx with TLS + Basic/OIDC auth) forwarding HTTP and WebSocket upgrades (`Connection: Upgrade`) to `http://127.0.0.1:1234`.
3. Start the server with `npm run demo` and open `https://<your-protected-tunnel-host>/?demo=1`. Use **Continue on another device** to generate a single-use, 2-minute QR code for your phone.

## Phase 3 Demo Tools (`?demo=1`)

- **Replay**: Versioned event schema (`schemaVersion: 3`) with a pure replay reducer (`packages/statesync-core/src/replay.js`). Pre-existing Phase 1/2 dashboards automatically receive a starting checkpoint in `log:<dashboardId>` (`replayMeta`) with older history labeled incomplete; new dashboards start cleanly from frame 0. Shared history records `chooseDataset`, `addWidget`, `moveWidget`, `editWidget`, `deleteWidget`, and `resolveConflict` using server-assigned `committedSeq` ordering and client timestamps. The replay canvas applies recorded dashboard updates to an isolated Yjs document to preserve the original merge behavior; private `session:<userId>` history (`sessionHistory`) records per-device step, selection, scroll, drafts, focus, `resume` markers, and effective network transitions.
- **Network simulation**: Switch between **Online**, **Offline**, **Slow** (configurable delay and jitter applied to both sends and responses across WebSockets and HTTP), and seeded **Flaky** (3–8 s intervals). Shows a **Simulated** badge whenever active; real browser disconnects take precedence over simulated Online.
- **Metrics**: Tracks unsimulated **Server RTT** (`GET /ping`) over a rolling 60-second window (latest, avg, p95, sparkline), socket catch-up, durable queue drain, offline duration, unique offline actions queued/acknowledged, remote document updates applied, conflicts detected/resolved, Resume-to-render latency, and the latest completed stress report (`GET /stress-report`), with JSON export and Reset.
- **QR Handoff**: **Continue on another device** waits for the source session's durable HTTP `204` acknowledgement before issuing a single-use, 192-bit user-bound code (`POST /handoff`, 2-minute TTL) and showing **Ready to scan**. Redeeming on the receiving device runs `POST /handoff/redeem` atomically before normal login, strips `?handoff=` from the URL, keeps the receiver's own `statesync-device` ID, and enters the **Resume** banner flow.

## Verification

Run the automated unit/integration test suite and production build:

```bash
node --test --test-force-exit tests/*.test.mjs
npm run build
```

Run the seeded durable stress test (defaults to `--seed 1 --cycles 100`):

```bash
npm run test:stress -- --seed 101 --cycles 100
npm run test:stress -- --seed 202 --cycles 100
npm run test:stress -- --seed 303 --cycles 100
```

Each stress run drives 3 isolated editor clients through seeded add, edit, move, and delete operations across offline/online cycles plus injected dropped `204` acknowledgements, reconciles every issued `actionId` against server receipts, verifies convergence against a fresh client and replay reducer, and writes `server/stress-report.json`.

## Workspace

- `packages/statesync-core`: React-free state engine (`documentState`, `sessionState`, `eventLog`, `conflicts`, `recovery`, `publishState`, `replay`, `networkSim`, `metrics`, `provider`, `identity`, `outbox`).
- `apps/dashboard`: React dashboard, Workbox PWA shell, and `?demo=1` toolbar (`ReplayPanel`, `NetworkPanel`, `MetricsPanel`, `HandoffPanel`).
- `server`: Auth, permissions, durable storage (`store.js`), replay checkpoints/`commitMeta`, `/ping`, `/stress-report`, `/handoff`, and static demo serving.
- `scripts/stress.mjs`: Seeded durable stress runner (`npm run test:stress`).
- `tests`: Automated Node tests (`stage1`–`stage7` and `p3-stage1`–`p3-stage5`).
