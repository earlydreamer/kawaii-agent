# Agent Surface

Agent Surface is a lightweight Electron desktop surface for a Hermes agent.
Hermes owns the agent loop, memory, tools, skills, permissions, and transcript;
this app owns the character window, conversation presentation, activity feed,
and approval surface.

## Current v0.1 boundary

- Electron + Vite + React + TypeScript
- Hermes API Server Runs API only
- one active Hermes session and one active run
- local attach or remote API connection
- local attach follows the active Hermes profile by default
- profile-aware endpoint resolution from each profile's `.env`
- conversation streaming
- append-only tool activity feed
- approval action window
- run stop and best-effort stream-gap status recovery
- PNG-ready character state surface with a built-in placeholder avatar
- transparent character window, Activity window, Action window, tray controls,
  click-through, and always-on-top

Not included: Hermes installation or process management, TUI Gateway WebSocket,
ACP, Codex, Kanban, web collaboration, Telegram, common SOUL editing, voice,
Live2D, file attachments, or multiple concurrent runs.

## Development

```powershell
npm install
npm run typecheck
npm test
npm start
```

The app does not start Hermes. For local attach, it follows Hermes Desktop's
profile precedence: `desktop/user-data/active-profile.json`, then the runtime
root `active_profile`, then Charlotte as the local fallback. The selected
profile's `.env` supplies `API_SERVER_HOST` and `API_SERVER_PORT`; the client
does not hardcode Charlotte's port for every profile. Remote connections use
the explicitly configured URL.

The API key is stored through Electron `safeStorage` when the operating system
supports it. The development environment can provide `HERMES_API_KEY`; the
client imports that value into `safeStorage` on startup without writing the
plaintext key to settings or logs.

The client preflights `GET /v1/capabilities` and requires the Runs API feature
flags documented in [docs/hermes-api-contract.md](docs/hermes-api-contract.md).

## Verification

```powershell
npm run typecheck
npm test
npm run package
```

The current test suite covers profile routing, active-profile precedence,
Hermes event mapping, bearer-auth request construction, run submission, SSE
parsing, and stream fixture behavior. A live Hermes smoke test requires the
Charlotte API key to be supplied through the process environment or settings.
