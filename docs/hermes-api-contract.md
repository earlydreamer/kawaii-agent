# Hermes API contract used by Agent Surface v0.1

This client uses the Hermes API server Runs API. It does not use the TUI Gateway
WebSocket, Session Chat Stream, OpenAI Chat Completions, Responses API, ACP, or
Hermes Kanban in v0.1.

## Profile-aware connection

Local attach uses `follow-active` by default. The resolver follows the same
precedence as Hermes Desktop:

1. `<runtime-root>/desktop/user-data/active-profile.json`, when valid;
2. `<runtime-root>/active_profile`;
3. `charlotte` as the local-client fallback when no pointer exists.

The selected profile's `.env` supplies `API_SERVER_HOST` and
`API_SERVER_PORT`. A profile switch changes the connection identity, so the
client does not reuse a session ID from another profile. Remote mode remains an
explicit URL connection and can optionally carry a profile label.

## Preflight

The main process sends:

```text
GET /v1/capabilities
Authorization: Bearer <API_SERVER_KEY>
```

The client requires these advertised feature flags:

- `run_submission`
- `run_status`
- `run_events_sse`
- `run_stop`
- `run_approval_response`
- `session_resources`

The API response is also used to show whether tool execution occurs on the
Hermes server. The client does not provide a split local-runtime mode.

## Session lifecycle

```text
GET  /api/sessions/{session_id}
POST /api/sessions
GET  /api/sessions/{session_id}/messages
```

If the stored session ID returns 404, the client creates one new session. The
Hermes session API remains the transcript source of truth; the client does not
create a second transcript database.

## Run lifecycle

Submit exactly once:

```http
POST /v1/runs
Authorization: Bearer <API_SERVER_KEY>
Content-Type: application/json

{"input":"...","session_id":"..."}
```

The response supplies a `run_id`. The client immediately subscribes:

```text
GET /v1/runs/{run_id}/events
```

Runs API SSE messages use JSON in `data:` fields. The client must not depend on
the SSE `event:` field being populated. Keepalive comments are ignored.

The client must never automatically resubmit `POST /v1/runs` after a network
failure. If the event stream is lost, it keeps the original `run_id`, retries
observation/status reads, and explicitly reports that intermediate activity
events may be missing.

Terminal statuses are:

- `completed`
- `failed`
- `cancelled`

## Run controls

```text
POST /v1/runs/{run_id}/stop
POST /v1/runs/{run_id}/approval
```

Approval choices are exactly `once`, `session`, `always`, and `deny`. v0.1
does not claim support for clarification, secret, sudo, subagent, or arbitrary
action event types through this transport.

## Event mapping

```text
message.delta          -> conversation.delta
tool.started           -> activity.started
tool.completed         -> activity.completed
approval.request       -> action.required
approval.responded     -> action.resolved
run.completed          -> run.completed
run.failed             -> run.failed
run.cancelled          -> run.cancelled
reasoning.available    -> diagnostic only; never user-facing text
```

The current Runs API tool lifecycle events do not provide a stable tool-call
correlation ID. Activity UI is therefore append-only and chronological rather
than pretending to pair concurrent tool calls perfectly.
