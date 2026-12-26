# HookRelay: Reliable Webhook Management Platform

HookRelay accepts events from an application and delivers them to registered webhook endpoints. If a receiver is down, the delivery is retried, and if it still fails, it can be replayed from the dashboard.

`Node.js` `Express.js` `React.js` `PostgreSQL` `Redis` `BullMQ` `Socket.IO` `OAuth 2.0` `JWT`

## The problem
An application must tell other systems when something happens, such as a successful payment. Sending that request directly makes the sender wait, and the event can be lost if the receiver is unavailable. HookRelay saves the event first and delivers it in the background.

## Architecture

```mermaid
flowchart TB
    subgraph Clients
        APP["Client application"]
        UI["React dashboard"]
    end
    subgraph API["API process (Express)"]
        ING["Event ingestion<br/>API key, rate limit, idempotency"]
        MGMT["Management API<br/>JWT and role checks"]
        LIVE["Socket.IO gateway"]
    end
    subgraph Data
        PG[("PostgreSQL<br/>permanent record")]
        Q[("Redis<br/>BullMQ queue, rate limits, pub/sub")]
    end
    subgraph WP["Worker process"]
        DEL["Delivery workers<br/>concurrency 10, HMAC signing"]
        REC["Recovery check<br/>every 30 seconds"]
    end
    EXT["Receiver endpoints"]

    APP -->|"POST /v1/events"| ING
    UI -->|"HTTPS / REST"| MGMT
    ING --> PG
    ING -->|"enqueue"| Q
    MGMT --> PG
    MGMT -->|"replay"| Q
    Q -->|"jobs"| DEL
    DEL -->|"signed POST, 5s timeout"| EXT
    DEL -->|"status"| PG
    DEL -->|"publish"| Q
    Q -->|"subscribe"| LIVE
    LIVE -->|"live update"| UI
    REC -->|"find old pending rows"| PG
    REC -->|"re-queue"| Q
```

The API and the worker run as separate processes, so a slow receiver does not hold up the request that submitted the event.

## Life of an event

```mermaid
sequenceDiagram
    participant C as Client app
    participant A as API
    participant P as PostgreSQL
    participant Q as Redis queue
    participant W as Worker
    participant R as Receiver
    C->>A: Event with API key and idempotency key
    A->>P: Save event and deliveries
    A->>Q: Queue each delivery
    A-->>C: 202 Accepted
    Q->>W: Next job
    W->>R: Signed request
    alt 2xx response
        W->>P: Mark delivered
    else error or timeout
        W->>P: Record attempt
        W-->>Q: Retry later, dead after 5 attempts
    end
```

## Failure handling

| What goes wrong | What the system does |
|---|---|
| Receiver is down or slower than 5 seconds | Retries with increasing delays |
| All 5 attempts fail | Marks the delivery `dead` for manual replay |
| Event is saved but queuing fails | Recovery check queues it later |
| Client sends the same event twice | Database constraint keeps one copy |
| Worker crashes during a delivery | BullMQ can run the job again, so receivers should check the event ID |

## Delivery flow

```mermaid
stateDiagram-v2
    [*] --> pending: event accepted
    pending --> delivered: 2xx response
    pending --> pending: failure, retry after 2s, 4s, 8s, 16s
    pending --> dead: 5th attempt fails
    dead --> pending: manual replay
    delivered --> [*]
```

## Features
- **Sign-in:** Google OAuth 2.0 with a JWT session in an HTTP-only cookie
- **Access control:** roles are assigned per workspace and checked on the server
- **Reliability:** background workers, 5 attempts with exponential backoff, manual replay
- **Duplicate protection:** idempotency keys enforced by a database constraint
- **Security:** hashed API keys, rate limit of 100 requests per minute, HMAC-SHA256 signatures
- **Live updates:** delivery status refreshes through Socket.IO

## Roles

| Action | Admin | Developer | Viewer |
|---|:-:|:-:|:-:|
| View deliveries | ✅ | ✅ | ✅ |
| Add endpoints and replay | ✅ | ✅ | ❌ |
| Create API keys and set roles | ✅ | ❌ | ❌ |

## Design decisions

| Decision | Reason |
|---|---|
| PostgreSQL **and** Redis | PostgreSQL is the permanent record; Redis holds pending work |
| Event and deliveries saved in one SQL statement | An event is never stored without its deliveries |
| Unique `(org_id, idem_key)` | Concurrent duplicate requests cannot create two events |
| Delivery ID used as the job ID | The same delivery is not queued twice at once |
| Recovery check every 30 seconds | Re-queues saved deliveries that are missing from Redis |
| Timestamp included in the signature | Receivers can verify the sender and reject old requests |

## API

| Method and path | Access | Purpose |
|---|---|---|
| `POST /v1/events` | API key | Accept an event |
| `GET /auth/google` | Public | Sign in |
| `GET /api/me` | Signed in | List workspaces and roles |
| `GET /api/orgs/:orgId/deliveries` | All roles | Latest 100 deliveries |
| `POST /api/orgs/:orgId/endpoints` | Admin, Developer | Register an endpoint |
| `POST /api/orgs/:orgId/deliveries/:id/replay` | Admin, Developer | Replay a failed delivery |
| `POST /api/orgs/:orgId/api-keys` | Admin | Create an API key |
| `POST /api/orgs/:orgId/members` | Admin | Set a member's role |

## Data model
`users` ↔ `memberships` (role) ↔ `orgs`. Each workspace has `endpoints`, `api_keys` and `events`, and each event has one `delivery` per endpoint.

## Project structure

```
client/src/main.jsx      React dashboard
server/src/app.js        API routes and live updates
server/src/auth.js       Google sign-in, JWT, role checks
server/src/worker.js     Delivery, signing, retries, recovery
server/src/core.js       Database, queue, URL checks
server/src/schema.sql    Tables and constraints
server/src/receiver.js   Test receiver that verifies signatures
```

## Run locally
Needs Node 20+ and Docker.

1. `docker compose up -d`
2. In Google Cloud Console, create an OAuth web client with redirect URI `http://localhost:5173/auth/callback`
3. `cd server && cp .env.example .env`, add the Google keys and a JWT secret, then `npm install`
4. Run `npm run api` and `npm run worker` in two terminals
5. `cd client && npm install && npm run dev`, then open http://localhost:5173

To try it, add the endpoint `http://localhost:4000`, run `SECRET=<secret> npm run receiver` in `server`, create an API key and send:

```bash
curl -X POST http://localhost:3000/v1/events \
  -H "x-api-key: <key>" \
  -H "idempotency-key: order-1" \
  -H "content-type: application/json" \
  -d '{"type":"order.paid","data":{"amount":499}}'
```

## Limitations and next steps
- Delivery is **at least once**, so receivers should ignore repeated event IDs.
- The URL check does not stop DNS rebinding.
- Sessions last one hour and there are no refresh tokens yet.
- Next: automated tests, per-endpoint concurrency limits and a cloud deployment.
