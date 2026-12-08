# Website API integration

Samy's Bun process hosts a read-only HTTP API for the independently deployed website. It starts after Discord login and stops before the client shuts down. API startup or request failures are logged without stopping the bot. The API binds to `127.0.0.1:8787` by default. In a sharded deployment, only the process containing shard 0 binds the HTTP port; metrics are collected across shard processes through `broadcastEval`.

## Configuration

| Variable           | Default                    | Purpose                                                                        |
| ------------------ | -------------------------- | ------------------------------------------------------------------------------ |
| `WEBSITE_API_HOST` | `127.0.0.1`                | Bind address. Use `0.0.0.0` only behind private networking or a trusted proxy. |
| `WEBSITE_API_PORT` | `8787`                     | HTTP port.                                                                     |
| `WEBSITE_ORIGIN`   | `https://samy.zoomhub.xyz` | Allowed browser CORS origin.                                                   |

The Docker Compose service binds the API host inside the container and publishes its port on host loopback. The website uses `BOT_API_URL` for server-side access.

## Endpoints

All routes are GET-only and return `{ "data": ..., "updatedAt": "ISO timestamp" }`. Errors return `{ "error": { "code": "...", "message": "..." } }` with an appropriate HTTP status. Unknown query parameters are rejected. Requests are limited to 120 per IP per minute. Public snapshots refresh every 30 seconds. Handler idle timeout is 10 seconds and snapshot requests time out after 5 seconds.

| Route                      | Data                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/v1/health`           | Process alive and Discord readiness; returns 503 when not ready.                                                                                             |
| `/api/v1/status`           | Bot/gateway status, application ID for a verified invite, uptime, latency, and shard counts.                                                                 |
| `/api/v1/stats`            | Server count, aggregate member counts, cached channel count, public command count, successful command executions, uptime, gateway latency, and shard counts. |
| `/api/v1/commands`         | Public slash command definitions and declared options, permissions, and cooldowns.                                                                           |
| `/api/v1/servers/popular`  | Only opted-in guilds: name, icon, banner, description, and member count. No invite or private channel information.                                           |
| `/api/v1/commands/popular` | Successful command execution totals, sorted by usage.                                                                                                        |

`aggregateMemberCount` is the sum of Discord guild member counts and is **not a unique-user count**. `channelCount` counts cached channels. Gateway latency is an average across running shard processes. The command usage table starts at zero on migration; it has no historical backfill.

## Public server listings

A guild administrator with Discord's `ManageGuild` permission controls listing through `/config showcase enable`, `/config showcase disable`, and `/config showcase status`. The setting defaults to off. Enabling explicitly authorizes publication of the guild's name, icon, banner, description, and member count. The setting is saved in `GuildConfig.publicShowcaseEnabled`. Removing a listing takes effect after the current API snapshot expires, within 30 seconds. No server invite is generated or exposed.

## Database migration and code changes

Apply `prisma/migrations/20261208200000_website_integration/migration.sql` with `bunx prisma migrate deploy` before using the new configuration command or tracking usage. The migration adds `GuildConfig.publicShowcaseEnabled` with a false default and creates `CommandUsage(commandKey, count)`. No existing guild is listed by default.

- `src/api/server.ts` adds the Bun HTTP API, rate limit, CORS allowlist, caching, shard collection, and structured responses.
- `src/index.ts` starts and stops the API with the bot lifecycle.
- `src/classes/Command.ts` assigns each loaded command its source category for live documentation.
- `src/interaction/Router.ts` increments only successful slash command executions, without storing user IDs.
- `src/interaction/commands/server/config.ts` adds the administrator-only showcase controls.
- `.env.example` and `docker-compose.yaml` add API configuration and loopback port publishing.

No Discord client, bot token, or database connection is required for the website's command metadata export. The static export is maintained in the website repository and updated from the real command modules when the source checkout is available during its build.
