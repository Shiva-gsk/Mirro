# Mirro — System Architecture

## 1. Goals and non-goals

### Goals
- Multi-user collaborative infinite canvas.
- Convergent edits under concurrency and offline/reconnect.
- Server-enforced workspace and board permissions.
- Durable board state, snapshots, and restorable history.
- Async AI features whose results become normal board edits.
- Support at least 10 concurrent editors architecturally; acceptance test includes six browsers.
- Support two realtime instances using Redis coordination.

### Initial non-goals
- Global multi-region active-active deployment.
- Arbitrary user-authored plugins or executable board content.
- Pixel-perfect Figma-level vector editing.
- Full text-document CRDT semantics inside every shape.
- Guaranteed semantic merge of two simultaneous edits to the same scalar field. Yjs provides deterministic convergence; product semantics must be explicit.

## 2. Service topology

```text
                         ┌──────────────────────┐
                         │ React Web Client     │
                         │ Canvas + Yjs + IDB    │
                         └──────┬────────┬──────┘
                                │ HTTPS  │ WebSocket
                 ┌──────────────┘        └──────────────┐
                 ▼                                      ▼
       ┌─────────────────┐                    ┌─────────────────┐
       │ API Service     │                    │ Realtime Service│
       │ Fastify         │◄── internal auth ─►│ Hocuspocus/Yjs  │
       └───────┬─────────┘                    └───────┬─────────┘
               │                                      │
               └──────────────┬───────────────────────┘
                              ▼
                     ┌────────────────┐
                     │ PostgreSQL     │
                     │ metadata,      │
                     │ updates,       │
                     │ snapshots      │
                     └────────────────┘
                              ▲
                              │
                     ┌────────┴───────┐
                     │ Redis          │
                     │ pub/sub + jobs │
                     └────────┬───────┘
                              │
                     ┌────────▼───────┐
                     │ AI Worker      │
                     │ Python         │
                     └────────────────┘
```

## 3. Responsibilities

### Web client
- Authentication UI and API calls.
- Canvas rendering and input handling.
- Local Yjs document and IndexedDB persistence.
- WebSocket connection and synchronization.
- Awareness cursors and participant presence.
- Per-user undo/redo.
- Displays comments, notifications, and AI job progress.
- Never decides authorization.

### API service
- Authentication/session issuance.
- Workspace, membership, board metadata and share-link management.
- Role checks for metadata, comments, and AI job creation.
- Evaluation session and object REST endpoints.
- Comment threads, mentions, notification records.
- Issues short-lived realtime credentials or signed claims.
- Calls the realtime mutation gateway for board object writes; does not maintain a second board state.

### Realtime service
- Authenticates WebSocket connections.
- Resolves board membership and role.
- Loads and owns active Yjs documents.
- Exposes controlled mutation commands for REST and AI.
- Validates mutations and applies them to Yjs.
- Persists incremental updates and snapshots.
- Broadcasts Yjs updates and Awareness.
- Coordinates multiple instances through Redis.
- Invalidates or closes sessions after permission revocation.

### AI worker
- Consumes durable jobs from BullMQ.
- Reads a consistent board snapshot or selected object payload.
- Produces validated structured proposals.
- Reports progress and terminal status.
- Does not connect to or mutate Yjs documents directly.
- Submits proposal to API/realtime application endpoint, where permission and stale-state checks run again.

### PostgreSQL
- Durable identity, workspace, board metadata, permissions, comments, notifications, AI job metadata.
- Durable Yjs update log and snapshots.
- Historical version metadata and snapshot references.

### Redis
- Cross-instance realtime fan-out.
- BullMQ queue and job coordination.
- Optional short-lived presence coordination if required.
- Never the only copy of board data or queued business intent.

## 4. Communication patterns

| From | To | Protocol | Purpose |
|---|---|---|---|
| Browser | API | HTTPS/JSON | Auth, metadata, comments, AI jobs, eval hooks |
| Browser | Realtime | WebSocket | Yjs sync and Awareness |
| API | Realtime | Internal authenticated HTTP/gRPC | Controlled board mutations and document reads |
| Realtime A | Redis | Pub/Sub | Cross-instance update fan-out |
| Realtime | PostgreSQL | SQL | Update log, snapshots |
| API | Redis/BullMQ | Queue | AI jobs |
| AI worker | API | Internal HTTPS | Job status and validated proposal application |

Internal endpoints must be private to the deployment network and authenticated with service credentials. Do not expose mutation gateway endpoints publicly.

## 5. Board lifecycle

1. API authenticates user and checks board membership.
2. Browser receives board metadata and short-lived realtime authorization.
3. Browser opens WebSocket for `board:<board_id>`.
4. Realtime service validates the credential and role.
5. Realtime service loads snapshot plus updates after the snapshot checkpoint.
6. Client synchronizes Yjs state and restores IndexedDB local state.
7. Client uses Awareness for cursors and presence.
8. Mutations are validated and applied through the mutation gateway.
9. Updates are persisted under the durability policy and fanned out to all instances.
10. On disconnect, local IndexedDB retains pending updates for reconnect.

## 6. Consistency and durability policy

- Yjs provides eventual convergence for accepted updates.
- The realtime service is the authority for accepting protected mutations.
- For server-mediated commands, respond success only after the update has been committed to PostgreSQL (or another explicitly documented durable WAL path).
- If persistence fails, do not send a success acknowledgement; surface retryable failure and keep the client mutation pending for retry/reconciliation.
- Redis messages are hints/fan-out, not durable acknowledgements.
- A client may optimistically render its own edit before server durability, but UI must distinguish pending from acknowledged if the implementation exposes this state.
- Use idempotent update identifiers or Yjs update deduplication to tolerate retries.

## 7. Multi-instance model

Each realtime instance may cache active Yjs documents. Updates accepted on one instance must:
1. Be durably persisted.
2. Be published to Redis with board ID, update ID, origin instance, and encoded update.
3. Be applied on other instances if not already applied.
4. Be broadcast to local clients.

Prevent echo loops by tagging origin instance and deduplicating update IDs. On instance restart, reconstruct state from PostgreSQL. Redis Pub/Sub loss must not lose durable updates; reconnecting clients perform state-vector synchronization.

## 8. Deployment shape

Local development uses Docker Compose:
- `web`
- `api`
- `realtime`
- `ai-worker`
- `postgres`
- `redis`

Production deployment may scale API and realtime independently. Keep health/readiness endpoints separate:
- Liveness: process is alive.
- Readiness: dependencies needed to serve requests are available.
- Realtime readiness should fail if it cannot safely load/persist documents.

## 9. Security boundaries

- Browser credentials are short-lived and scoped to board and user.
- API and realtime independently enforce roles.
- Internal service calls use service authentication.
- AI output is untrusted and validated.
- Share tokens are hashed at rest.
- Board content must not be included in logs unless explicitly enabled for local debugging.

## 10. Architecture decision records

Create an ADR before changing:
- CRDT engine or Yjs document schema.
- Realtime provider/server.
- Persistence durability model.
- Multi-instance fan-out.
- Object deletion semantics.
- Version restore semantics.
- Authentication or share-link model.
- AI application pipeline.
