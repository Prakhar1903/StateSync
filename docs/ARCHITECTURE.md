# StateSync Architecture

StateSync separates collaborative document state, per-user continuity session state, and append-only audit/replay history into distinct CRDT rooms bridged by a React-free core engine (`statesync`) and an optional React adapter (`statesync/react`).

## System Topology

```mermaid
flowchart TB
  subgraph Client["Browser Client (Dashboard or Loan App)"]
    UI["App UI (React / Vanilla DOM)"]
    ReactEntry["statesync/react Hooks & Components\n(useStateSync, useSessionField, useConflicts,\nResumeBanner, StatusBar, ConflictPanel)"]
    Core["statesync Core Engine (React-free)\ndocumentState · fieldState · sessionState\ndomTrackers (track, trackScroll, trackInputs, onResume)\nconflicts · recovery · replay · networkSim · metrics"]
    Provider["Durable Sync Provider (provider.js)\ny-indexeddb cache · IndexedDB outbox (300ms draft debounce)\ny-websocket read-replica · HTTP POST /durable/ uploader"]

    UI --> ReactEntry
    ReactEntry --> Core
    UI --> Core
    Core --> Provider
  end

  subgraph Server["Node.js StateSync Server (server/src/)"]
    Auth["Auth & Roles (permissions.js)\nHMAC tokens · users.json · accessGate"]
    PermGate["Single Room Policy (canAccessRoom)\ndashboard:/log: read-all, write editor/admin\nsession:/private: owner-only read & write"]
    WS["y-websocket Server\nIncoming write gate (sync step 2 / update)"]
    HTTP["HTTP Endpoints\n/login · /me · /admin/role · /handoff\nPOST /durable/:room · /durable/receipts\n/ping · /stress-report"]
    Store["Atomic Store (store.js)\nYjs room .bin snapshots · receipts.json\nreplayMeta checkpoint · commitMeta committedSeq"]

    HTTP --> Auth --> PermGate --> Store
    WS --> Auth --> PermGate --> Store
  end

  Provider -- "WS reads + awareness" --> WS
  Provider -- "HTTP POST updates + X-StateSync-Action-Ids -> 204 receipt" --> HTTP

  subgraph LogReplay["Event Log & Replay Pipeline"]
    SharedLog["Shared Log Room (log:* / private:*-log.*)\nOrdered by server committedSeq"]
    SessionLog["Session Room (session:*)\nStep, select, scroll, drafts, network & Resume markers"]
    Replay["Pure Replay Reducer (replay.js)\nCheckpoint + committedSeq + session timeline"]

    Store --> SharedLog --> Replay
    Store --> SessionLog --> Replay
  end
```

## Room Naming & App Isolation

Every client specifies `{ appId, docId, scope, userId, serverUrl }`:

| App / Scope | Document Room | Session Room | Log Room | Server Access Policy |
|---|---|---|---|---|
| `dashboard` (`scope: 'shared'`) | `dashboard:studio` | `session:<userId>` | `log:studio` | `dashboard`/`log`: read any authenticated user, write `editor`/`admin`; `session`: owner-only |
| `loan-app` (`scope: 'private'`) | `private:loan-app-application.<userId>` | `session:loan-app.<userId>` | `private:loan-app-application-log.<userId>` | All three rooms owner-only (`user.userId === <userId>`) |

Local IndexedDB caches (`${cachePrefix}:${roomName}`) and outbox scopes (`[appId, userId, docId]` for non-dashboard apps) isolate applications cleanly on the same origin.

## Write & Recovery Lifecycle

1. **Edits (`documentState` / `fieldState`)** mutate the active `Y.Doc` inside a local transaction that captures minimal `dashboardUpdate` bytes and records `{ editId, baseEditId, clientId, proposedValue }` in `editHistory`.
2. **Drafts & Trackers (`domTrackers` / `sessionState`)** buffer uncommitted form/session changes at a 300ms deadline (`draftDelay = 300`) and enforce privacy filtering via `isTrackableInput()`.
3. **Upload & Receipts (`provider.js`)** send merged updates over `POST /durable/<room>` with `Authorization: Bearer <token>` and `X-StateSync-Action-Ids`; WebSockets remain read-only replicas for shared convergence so offline/simulated modes never leak premature writes.
4. **Role Downgrade & Epoch Reset** reconcile un-receipted shared edits against `/durable/receipts` and discard stale browser IndexedDB caches when the server's `demo-epoch` rotates on reset.
