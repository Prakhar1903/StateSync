# StateSync · Phase 1

StateSync implements the SNH-WD-01 dashboard builder. It syncs shared dashboard content and restores each demo user's workflow step, widget selection, canvas scroll position, and unfinished filter across browser profiles. The demo supports chart, KPI, and table widgets, three sample datasets, and local Publish confirmation.

## Run the app

Use Node.js 20.19+ with npm.

```bash
npm ci
npm run dev
```

Open [the development dashboard](http://localhost:5173). The sync server listens on port 1234. To verify offline reload, stop development and run the production build:

```bash
npm run build
npm run server
```

In a separate terminal, from the same directory:

```bash
npm run preview
```

Open [the production preview](http://localhost:4173). Load it once online and wait until `navigator.serviceWorker.controller` is truthy in the browser's developer console. Subsequent offline reloads can use the Workbox precache.

## Connect from another device

By default, the dashboard uses its page hostname and port 1234 for sync. It uses `ws:` on HTTP and `wss:` on HTTPS. On the same network, open the host machine's LAN address on port 5173 for development or 4173 for preview. Both the app port and the sync port must be reachable.

Set `VITE_STATESYNC_SERVER_URL` when starting Vite or building the production app to use a different sync address. The app uses that origin for WebSocket sync and uses its HTTP or HTTPS equivalent for durable writes. For HTTPS deployment, terminate TLS at a proxy that forwards WebSocket upgrades and the `/durable/` HTTP requests. Plain HTTP on a LAN can demonstrate online sync. Service workers require a secure context such as HTTPS or localhost.

```bash
PORT=5678 npm run server
```

```bash
VITE_STATESYNC_SERVER_URL=ws://192.168.1.10:5678 npm run build
npm run preview
```

Replace `192.168.1.10` with the host machine's address. Server data defaults to `server/data/`. Set `STATESYNC_DATA_DIR` before starting the server to use a separate data directory. Use fresh browser profiles with that directory for a clean demo.

## Two-browser demo

Use separate browser profiles or two devices. Tabs in the same profile can share browser storage.

1. In profile A, stay signed in as Alice. Choose a dataset, add a chart, and go to Configure. Select the chart, scroll the canvas, and type `region = West` without clicking Apply. Wait for **Online · Synced** and **0 pending**.
2. Open the app in profile B as Alice. Configure opens with the same chart selected, the saved canvas scroll position, and the draft in the Filter field. The chart still displays its previously applied filter.
3. Switch profile B to Bob. Bob sees the same chart and applied filter. His step, selection, scroll position, and draft come from his own session. Edit Bob's draft or change his step and confirm Alice stays where she was.
4. Apply Alice's filter in profile A. Profile B receives the shared filter while retaining Bob's session. Switch back to Alice in profile B to see Alice's session again.
5. For offline recovery, use the production preview and ensure service-worker control. In profile A, turn off networking, change Alice's draft and reload. Try reloading immediately after typing as well. Her draft and pending count survive. Reconnect, wait for **0 pending**, and switch profile B back to Alice to see the recovered draft. With browser networking enabled and the sync server stopped, the status instead reads **Online · Syncing**.

## State and acknowledgement

| Room | Contents |
| --- | --- |
| `dashboard:<dashboardId>` | Shared widget records and positions, nested widget config, dashboard name, and dataset. |
| `session:<userId>` | Dashboard ID, workflow step, selected widget, canvas scroll, one unfinished filter, and the server-supplied role. |
| `log:<dashboardId>` | Append-only events for widget adds, final drop positions, committed edits, selections, and step changes. Each record includes the user and browser device ID. |

The React app subscribes to `@statesync/core`. The engine exposes the Yjs documents, session accessors, the event array, network subscription, and cleanup. Await its `ready` promise before mutating state. It resolves after IndexedDB and the outgoing journal have hydrated, even when offline. The engine stores the three Yjs documents with `y-indexeddb`. A browser-local device ID survives account switching and reloads.

`pendingChanges` counts local Yjs transaction updates for the current account and dashboard that are awaiting confirmation. One click can update several rooms, and several batches can share one HTTP request. The browser journals each update in IndexedDB immediately. It waits roughly 300 ms after the latest draft edit before sending that session's pending updates. The WebSocket replicas receive standard Yjs sync frames and have no direct connection to the local editing transactions.

`POST /durable/<room>` accepts a binary Yjs update and returns HTTP 204 only after the server serializes the room write and atomically replaces the on-disk file. A successful WebSocket handshake alone leaves pending batches intact. If a response is lost, the engine resends the same Yjs operations after reconnecting or retrying. Yjs applies those operations idempotently, including event-log inserts. Each room persists independently.

Alice's editor and Bob's viewer labels are informational. The demo identities are supplied by the browser. Publish confirms the current view locally. The sample widgets accept plain-text filters and the `region = West` or `month = Jan` forms. Each user session stores one unfinished filter. Selecting another widget preserves it, while typing a new filter for a different widget replaces the session's draft. Switching away from an account with pending edits pauses upload of its journal until that account is opened again.

## Workspace

- `packages/statesync-core` contains the React-free state engine.
- `apps/dashboard` contains the four-step React dashboard and Workbox app shell.
- `server` hosts the Yjs WebSocket rooms and durable-write endpoint.
- `tests/` is kept empty for Phase 1.
