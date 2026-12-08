# StateSync

Offline-first workspace synchronization, cross-device session recovery, concurrent field conflict resolution, server-authoritative permissions, and deterministic replay packaged as a reusable library (`statesync` + `statesync/react`) with two independent apps: **Dashboard Studio** and **Loan Application**.

Local-first collaboration fails users when reloads drop half-typed drafts, offline edits silently overwrite teammates without explanation, or session/navigation state collides across devices and apps. StateSync fixes this with a React-free Yjs + IndexedDB outbox core engine that persists every permitted action durably with HTTP `204` receipts while keeping each user's navigation, scroll, and opt-in draft state cleanly recoverable across devices and reloads.

## Demo Walkthroughs (20s GIF Placeholders)

The clips below show real runs in isolated Chromium profiles.

| Cross-device draft recovery | Offline conflict resolution | Replay from the seed |
| --- | --- | --- |
| ![Loan draft restored in a second browser profile](docs/assets/resume.gif) | ![Two offline edits resolve to one field value](docs/assets/conflict.gif) | ![Replay moves from the three-widget seed to the next edit](docs/assets/replay.gif) |

## Architecture

See [Architecture documentation](docs/ARCHITECTURE.md) for room schemas, access rules, and client/server flows.

```mermaid
flowchart LR
  App["Apps: Dashboard Studio & Loan Form"] --> React["statesync/react\nHooks + ResumeBanner, StatusBar, ConflictPanel"]
  App --> Core["statesync Core\nCRDT State · Trackers · Conflicts · Replay"]
  React --> Core
  Core --> Outbox["IndexedDB Cache & Durable Outbox (300ms draft debounce)"]
  Outbox -- "POST /durable/:room (204 ack)" --> Server["Node Server\nAuth · Permissions · Store"]
  Server -- "WebSocket Replica Sync" --> Core
  Server --> Log["Shared Event Log + committedSeq -> Replay"]
```

## Capabilities Mapped to Brief

| Brief Requirement | Implementation |
|---|---|
| **1. Real-Time & Offline Durable Sync** | Yjs CRDT docs paired with IndexedDB local persistence (`y-indexeddb`), durable HTTP outbox with action receipts (`POST /durable/:room`), and read-only WebSocket replicas. |
| **2. Cross-Device & Crash Recovery** | Per-user `session:` rooms capturing step, selection, scroll, and opt-in inputs (`track`, `trackScroll`, `trackInputs`, `onResume`) plus single-use QR device handoff (`/handoff`). |
| **3. Conflict Detection & Resolution** | Shared `fieldVersions` + causal `editHistory` tracking concurrent same-field edits across Dashboard widgets and `editField()` maps, resolved via `<ConflictPanel />`. |
| **4. Server-Authoritative Permissions** | Single `canAccessRoom()` policy enforced on both HTTP uploads and WebSocket upgrades/frames, HMAC tokens, admin role changes (`/admin/role`), and owner-only `private:` scopes. |
| **5. Deterministic Replay & Simulation** | Versioned event log (`schemaVersion: 3`) with server `committedSeq` ordering, pure reducer (`replay.js`), offline/slow/flaky network simulator, and live sync/RTT metrics. |
| **6. Reusable Library & Second App** | Publishable-style `statesync` package (zero React deps in core) + `statesync/react` entry powering both Dashboard Studio and a 5-step Loan Application form in **145 lines** of integration code (`wc -l apps/application-form/src/App.jsx`). |

## Library Usage

```js
import { createStateSync } from 'statesync'

const ss = createStateSync({ appId: 'loan-app', docId: 'application', scope: 'private', userId, serverUrl, token })
ss.track('workflowStep', { get: () => step, set: setStep })
ss.trackScroll('#canvas')
ss.trackInputs('form') // opt-in via data-statesync-track; never captures password, file, hidden, or autocomplete="cc-*"
ss.onResume(state => { /* restore app-specific state without recording new edit events */ })
ss.logEvent(op, payload)
```

React entry (`statesync/react`) exposes `StateSyncProvider`, `useStateSync`, `useSessionField`, `useNetworkStatus`, `useConflicts`, `useFields`, `useIdentity`, `useRecovery`, `useReplay`, `useMetrics`, `useNetworkSim`, `<ResumeBanner />`, `<StatusBar />`, and `<ConflictPanel />`.

## Quick Start

Requires Node.js 20.19+ and npm.

### Development & Demo Data

```bash
npm install
npm run seed        # Seeds Alice (editor), Bob (viewer), Carol (admin) + "Sales Dashboard" (3 widgets)
npm run dev         # Starts sync server (:1234), Dashboard (:5173), and Loan App (:5174, proxied at :5173/loan/)
```

Before a rehearsal, close the demo tabs and stop the server. Reset the demo data and the default stress report:

```bash
npm run demo:reset
```

Seed and reset accept an empty directory or an existing seed directory with a `demo-epoch` marker. Each app clears its browser cache when it detects the new demo epoch.

### Same-Origin Production Demo (`npm run demo`)

Builds both apps and serves everything from a single origin (`http://localhost:1234`) backed by `server/demo-data/`:

```bash
npm run demo
```

- Dashboard Studio: `http://localhost:1234/?demo=1`
- Loan Application Form: `http://localhost:1234/loan/?demo=1`

## Plain JavaScript example

In a browser bundle, register an input and restore it using the core entry point. The selectors refer to your app's existing HTML.

```js
import { createStateSync } from 'statesync'

const ss = createStateSync({ appId: 'notes-example', userId, serverUrl, token })
const note = document.querySelector('#note')
const tracked = ss.track('note', {
  get: () => note.value,
  set: value => { note.value = value },
})

await ss.ready
note.addEventListener('input', () => tracked.capture())
document.querySelector('#resume').addEventListener('click', () => ss.resumeRecovery())
// Call ss.destroy() when this view is removed.
```

## Verification & Stress Test

Run all automated tests (Phase 2–4 unit/integration suite, package isolation without React, privacy filter checks, owner-only scopes, and seed/reset) and production builds:

```bash
node --test --test-force-exit tests/*.test.mjs
npm run build
npx playwright install chromium
npm run test:browser
```

Run the deterministic multi-client durable stress test:

```bash
npm run test:stress -- --seed 101 --cycles 100
```

Outputs `server/stress-report.json`, verifying zero lost edits, reconciliation of injected dropped `204` receipts, client convergence, and exact match with the replay reducer.

## Design Decisions

- **Document vs. Session vs. Event Log**: Shared documents (`dashboard:*` / `private:*`) store collaborative canvas and field state; private session rooms (`session:*`) hold ephemeral per-user continuity state (`workflowStep`, `selectedWidgetId`, `canvasScroll`, `drafts`, `tracked`) so one user's viewport or step never hijacks another's; log rooms (`log:*` / `private:*-log.*`) append versioned audit records stamped with server `committedSeq` for exact time-travel replay.
- **CRDT Choice (`Yjs` + HTTP Outbox / WS Read Replica)**: Yjs merges concurrent offline document mutations deterministically while avoiding WebSocket "fire-and-forget" draft leaks. All browser mutations enter an IndexedDB outbox first and require an explicit server `POST /durable/:room` HTTP `204` receipt before leaving the pending queue.
- **Server-Authoritative Permissions**: `canAccessRoom()` checks authenticated identity, role (`editor`/`admin` vs `viewer`), and room ownership (`session:` and `private:`) before accepting HTTP durable uploads or WebSocket sync writes. Viewers downgraded mid-session reconcile pending local actions against server receipts and preserve unapplied proposals in a non-blocking review list.
- **Why Drafts Debounce at 300ms**: Uncommitted input drafts tag transactions with `draftOrigin` (`draftDelay = 300ms`) so rapid typing coalesces locally in IndexedDB and avoids flooding the outbox/network on every keystroke while still persisting quickly enough for tab-crash or cross-device recovery.

## Limitations

- Edits made on a device after it goes offline exist only on that device until it reconnects.
- Same-field concurrent edits have one automatic winner (Yjs last-writer-wins) and are shown in `<ConflictPanel />` so users can choose `mine`, `theirs`, or `merged`.
- The second device must sign in itself (or scan an explicit single-use handoff QR code generated while online).
- Credentials and payment fields (`type="password"`, `type="file"`, `type="hidden"`, `autocomplete="cc-*"`, and inputs without opt-in `data-statesync-track`) are never captured.
