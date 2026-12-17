# Website API

Samy exposes two HTTP API surfaces using Hono:

- Public routes under `/api/v1`
- Private website routes under `/internal/v1`

The API process is started alongside the Discord client by
[`src/api/server.ts`](../src/api/server.ts). Public routes
are read-only and private routes support the configured website dashboard.

## Public routes

| Method | Path                            | Description                    |
| ------ | ------------------------------- | ------------------------------ |
| `GET`  | `/api/v1/health`                | Bot readiness and health       |
| `GET`  | `/api/v1/commands`              | Public command catalogue       |
| `GET`  | `/api/v1/stats`                 | Aggregate bot statistics       |
| `GET`  | `/api/v1/status`                | Discord and shard status       |
| `GET`  | `/api/v1/servers/popular`       | Public showcase servers        |
| `GET`  | `/api/v1/commands/popular`      | Popular commands               |
| `GET`  | `/api/v1/servers/:guildId`      | Public server showcase details |
| `GET`  | `/api/v1/servers/:guildId/join` | Public server invite details   |

Public responses use a short public cache policy. Requests are limited per
remote address, and the API only permits the configured website origin for
cross-origin requests.

## Private routes

Private routes require `WEBSITE_API_SECRET` in loopback or trusted-network
deployments. Set the same secret as `BOT_API_SECRET` in the website
configuration. The secret must contain at least 24 characters and is accepted
through a `Bearer` authorization header.

| Method                         | Path                                                        | Description                                          |
| ------------------------------ | ----------------------------------------------------------- | ---------------------------------------------------- |
| `POST`                         | `/internal/v1/messages/preview`                             | Validate and preview a message script                |
| `POST`                         | `/internal/v1/auth/discord/exchange`                        | Exchange a Discord OAuth code                        |
| `POST`                         | `/internal/v1/users/guilds`                                 | Load a user's Discord servers                        |
| `POST`                         | `/internal/v1/guilds/installations`                         | Load dashboard server installations                  |
| `GET`, `PUT`                   | `/internal/v1/users/settings`                               | Read or update user settings                         |
| `GET`, `PUT`, `POST`, `DELETE` | `/internal/v1/guilds/:guildId/:resource?`                   | Server dashboard resources and actions               |
| `POST`                         | `/internal/v1/guilds/:guildId/verification-panel`           | Post the configured verification message             |
| `GET`                          | `/internal/v1/guilds/:guildId/moderation-jobs?jobId=:jobId` | Read queued jail or lockdown progress                |
| `POST`                         | `/internal/v1/verification/inspect`                         | Check a one-time verification link                   |
| `POST`                         | `/internal/v1/verification/discord/exchange`                | Exchange a verification OAuth code for identity only |
| `POST`                         | `/internal/v1/verification/complete`                        | Consume a link and assign the configured role        |

The guild dashboard resources also include:

| Method                 | Path                                                               | Description                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`, `PATCH`, `POST` | `/internal/v1/guilds/:guildId/logs`                                | Read or update log settings; `POST` creates and configures all log channels and webhooks                                                                                        |
| `GET`                  | `/internal/v1/guilds/:guildId/log-activity?page=&limit=&category=` | Read paginated recent log entries                                                                                                                                               |
| `GET`                  | `/internal/v1/guilds/:guildId/invites`                             | Read the invite leaderboard and recent joins                                                                                                                                    |
| `GET`, `PATCH`         | `/internal/v1/guilds/:guildId/analytics`                           | Read or update analytics enablement and retention (365 days by default)                                                                                                         |
| `GET`                  | `/internal/v1/guilds/:guildId/analytics-summary?range=7d`          | Read analytics for 1–1,095 UTC calendar days, or use `range=all` for the configured retention period. The range includes today and is capped at the server’s retention setting. |

Every guild route rechecks the requesting Discord member's Manage Server permission.
Log-channel setup also requires Manage Channels for the requester and Samy.
Samy creates per-channel webhooks for log delivery when it has Manage Webhooks,
and falls back to normal bot messages when webhooks are unavailable.
These routes validate guild and setting inputs; invalid channels or roles are rejected.

Private responses disable browser caching.

Dashboard jail setup and lockdown changes return `202 Accepted` with a job ID
instead of waiting for every Discord permission update. Poll the moderation
jobs endpoint for queue position, progress, estimated time remaining, and
completion or failure details. Job records are held in memory for one hour;
they are not resumed if the bot process restarts.

Verification endpoints always require `WEBSITE_API_SECRET`, even if other
private API routes are left unauthenticated. Configure `TURNSTILE_SECRET_KEY`
and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` on the website and register
`/api/verification/callback` in Discord OAuth settings. Server administrators can select verification enablement, role, alert channel,
and account-age/join-burst checks and thresholds through `/config verification`
or the dashboard. In the dashboard, choose a panel channel and explicitly click
**Send verification message** to post a standalone Verify button there. Saving
the channel does not post the message, and it is not included in join or welcome
messages. Clicking the button privately gives a member a single-use website link.
Turnstile and Discord identity confirmation cannot be disabled. Risk flags are
sent to the configured private channel and displayed in the dashboard review
queue; flags do not prevent verification or role assignment.

## Configuration

```dotenv
WEBSITE_API_HOST=127.0.0.1
WEBSITE_API_PORT=8787
WEBSITE_ORIGIN=https://samy.zoomhub.xyz
WEBSITE_API_SECRET=
```
