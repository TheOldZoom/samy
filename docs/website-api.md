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

| Method                         | Path                                      | Description                            |
| ------------------------------ | ----------------------------------------- | -------------------------------------- |
| `POST`                         | `/internal/v1/messages/preview`           | Validate and preview a message script  |
| `POST`                         | `/internal/v1/auth/discord/exchange`      | Exchange a Discord OAuth code          |
| `POST`                         | `/internal/v1/users/guilds`               | Load a user's Discord servers          |
| `POST`                         | `/internal/v1/guilds/installations`       | Load dashboard server installations    |
| `GET`, `PUT`                   | `/internal/v1/users/settings`             | Read or update user settings           |
| `GET`, `PUT`, `POST`, `DELETE` | `/internal/v1/guilds/:guildId/:resource?` | Server dashboard resources and actions |

Private responses disable browser caching.

## Configuration

```dotenv
WEBSITE_API_HOST=127.0.0.1
WEBSITE_API_PORT=8787
WEBSITE_ORIGIN=https://samy.zoomhub.xyz
WEBSITE_API_SECRET=
```
