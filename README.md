# StateSync · Phase 2

StateSync implements the SNH-WD-01 dashboard builder with server-issued identity, enforced room permissions across HTTP and WebSocket transports, cross-device and crash session recovery, field-level conflict detection and resolution, an inspectable action outbox, and offline role-downgrade reconciliation.

## Run the app

Use Node.js 20.19+ with npm.

```bash
npm ci
npm run dev
```

Open [the development dashboard](http://localhost:5173). The sync server listens on port 1234. To verify offline reload and crash recovery, stop development and run the production build:

```bash
npm run build
npm run server
```

In a separate terminal, from the same directory:

```bash
npm run preview
```

Open [the production preview](http://localhost:4173). Load it once online and wait until `navigator.serviceWorker.controller` is truthy in the browser's developer console. Subsequent offline reloads can use the Workbox precache.

Set `STATESYNC_DATA_DIR` before starting the server to use a separate data directory.

## Identity and permissions

On first startup, the server seeds `users.json` in `STATESYNC_DATA_DIR` (default `server/data/`) with `alice` (`editor`), `bob` (`viewer`), and `carol` (`admin`), plus a persistent HMAC secret (`auth-secret`):

- `POST /login` issues an HMAC-SHA256 signed `{ userId, issuedAt }` token.
- `GET /me` authenticates the bearer token and resolves the user's current role from `users.json` (returning the user list when `carol` is verified as `admin`).
- `POST /admin/role` allows a verified `admin` to update another user's role; changes are serialized and persisted atomically to `users.json` before returning `200`, and `session:<userId>` is synced.
- `POST /durable/<room>` and WebSocket upgrades share a single room-access policy (`canAccessRoom` / `auth.authorizeRoom`):
  - `session:<ownerId>`: read and write permitted only when `userId === ownerId`.
  - `dashboard:<id>` and `log:<id>`: read and awareness permitted for all authenticated users; writes require `editor` or `admin` evaluated against the live users map on every request and incoming WebSocket `SyncStep2` / `Update` frame.
- Viewers see a **View only** badge with shared mutation controls disabled, while navigation, widget selection, and canvas scrolling stay usable in the viewer's own session without enqueuing shared-log writes.

## Demonstrated flows

1. **Multi-device Alice & Resume banner**: Sign in as Alice on two browser profiles (distinct `statesync-device` IDs). Edit both widget title and filter (persisted independently with `draftFocus` and 300 ms outbound debounce), scroll the canvas, and wait for **0 pending**. Opening a second profile displays the **Resume** banner with the remote device label, step, and unsaved change count (`2 unsaved changes`); clicking **Resume** restores the step, selected widget, canvas scroll after mount, draft text, and focused field without creating new user-action events. **Start fresh** clears recovery state, drafts, and pending Publish progress while preserving the shared dashboard and committed outbox edits across reloads.
2. **Three-checkpoint Publish**: Publish tracks an attempt ID through `validate → snapshot → confirm` in `session:<userId>` `pendingAction`. Interrupting after `validate` syncs `nextStep: "snapshot"`, allowing another device to resume directly at **Create snapshot** without repeating validation.
3. **Crash recovery (production preview with Service Worker)**: Force-closing Alice's tab during typing (tested both 40 ms and 0 ms after the final keystroke inside the 300 ms debounce window across 6 trials) recovered the full draft text (`0` lost characters), selected widget, step, and scroll via `y-indexeddb` and the strict-durability `statesync-outbox`.
4. **Concurrent field conflicts (`ConflictPanel`)**: Two offline devices editing the same widget field (`title` or `filter`) converge on a single stable `conflictId` upon reconnect, displaying **This device**, **Other device**, and **Merged result** (actual Yjs value). All three resolution choices (**Use this device**, **Use other device**, **Keep merged**) persist a synced resolution record and close the card on both devices. Sequential edits, position moves, retries, and edits to different fields produce zero conflict cards.
5. **Inspectable pending actions & durable receipts**: Clicking the pending pill opens the **Pending actions** inspector showing one row per user action (`actionId`, description, timestamp, linked event-log entry, and durable batch counts across rooms). Dropping a `204` response after server persistence triggers an idempotent retry using `X-StateSync-Action-Ids` and clears the row once without duplicating widgets or log events.
6. **Offline role downgrade & cold offline reload**: On reconnect, uploads pause until `GET /me` resolves. If Alice was downgraded to `viewer`, shared writes are locked before leaving the browser, outstanding actions are reconciled against `GET /durable/receipts`, unpersisted proposals are saved to the persistent **Not applied** list (surviving reloads), and shared rooms reset from server-confirmed state while retaining Alice's permitted session view. On a cold offline reload, Alice restores her view and drafts in read-only mode until `GET /me` succeeds online.

## Verification

Run the automated test suite and production build:

```bash
node --test --test-force-exit tests/*.test.mjs
npm run build
```

## Workspace

- `packages/statesync-core`: React-free Yjs state engine, identity client, outbox/receipt reconciliation, recovery controller, and conflict detector.
- `apps/dashboard`: Four-step React dashboard, `ResumeBanner`, `ConflictPanel`, `PendingPanel`, `NotAppliedPanel`, and Workbox PWA shell.
- `server`: Authenticated Yjs WebSocket rooms, durable-write endpoint with `receipts.json`, and `users.json` role management.
- `tests`: Automated Node tests (`stage1-identity.test.mjs` through `stage7-downgrade.test.mjs`).
