<div align="center">

# Samy

**Discord's open-source all-in-one app.**

Moderation, utilities, server management, and more, all in one bot.

[![Website](https://img.shields.io/badge/Website-samy.zoomhub.xyz-000000?logo=googlechrome&logoColor=white)](https://samy.zoomhub.xyz/)
[![Add to Discord](https://img.shields.io/badge/Add%20to%20Discord-5865F2?logo=discord&logoColor=white)](https://samy.zoomhub.xyz/invite)
[![Docs](https://img.shields.io/badge/Docs-000000?logo=readthedocs&logoColor=white)](https://samy.zoomhub.xyz/docs)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPLv3-blue.svg)](LICENSE)

[Add to your server](https://samy.zoomhub.xyz/invite) · [Documentation](https://samy.zoomhub.xyz/docs) · [Support Server](https://samy.zoomhub.xyz/discord)

</div>

---

## About

Samy is an open-source Discord bot built for moderation, server management, utilities, and fun.

## Features

- **Moderation** - ban, kick, mute, jail, warn, purge, lockdown, and moderation cases
- **Server logs** - configurable per-category Discord log channels
- **Invite tracking** - join attribution, leave tracking, and invite leaderboards
- **Analytics** - opt-out guild analytics with configurable retention (365 days by default)
- **Server Management** - welcome and leave messages, link previews, and server configuration
- **Confessions** - anonymous submissions with optional moderator approval and configurable cooldowns
- **Message Builder** - create messages, embeds, and Components V2
- **Utilities** - weather, translation, timezones, unit conversion, colors, and text tools
- **User and Server Info** - view profiles, avatars, banners, emojis, and server information
- **Social** - AFK statuses, marriages, adoptions, family trees, and user shipping
- **Fun** - memes, jokes, facts, cats, and dogs

and more..

## Tech Stack

Samy is built with:

- **[TypeScript](https://www.typescriptlang.org/)** - language
- **[Bun](https://bun.sh/)** - runtime and package manager
- **[Discord.js](https://discord.js.org/)** - Discord API wrapper
- **[Prisma](https://www.prisma.io/)** - ORM
- **[PostgreSQL](https://www.postgresql.org/)** - database

## Status

> Samy is currently in **active development**. Features may change, break, or be incomplete.

- **Website:** [samy.zoomhub.xyz](https://samy.zoomhub.xyz/)
- **Support:** [samy.zoomhub.xyz/discord](https://samy.zoomhub.xyz/discord)
- **Roadmap:** planned features and progress are tracked in [`TODO.md`](TODO.md)
- **Suggestions:** have an idea or feature request? [Open an issue](https://github.com/TheOldZoom/samy/issues)

## Commands

Use `/` in Discord to browse Samy's commands.

Use `/config` in a server to open its dashboard. The command requires Manage Server.

Use `/fm` to share what you’re playing or last listened to. Use `/scrobble` for recent listens, top lists, and connection setup. The [music setup guide](docs/music.md) covers connecting a provider, customizing your messages, and deploying the relay for self-hosted providers.

For the full command list, visit the [Samy command documentation](https://samy.zoomhub.xyz/commands).

Administrators can grant Samy moderation access in **Dashboard → Moderation → Moderator Roles**. Save the roles, then select **Sync Discord commands** to update visibility in Discord.

For self-hosted deployments, apply the database migrations before rolling out the bot and dashboard. Discord sign-in requests the command permissions needed for sync. Existing sessions may need to sign in again. [Discord command permissions](https://docs.discord.com/developers/interactions/application-commands#permissions)

Server administrators can enable `/confess` in the dashboard under **Community → Confessions**. In approval mode, Samy sends notices to the selected review channel. Members with access to that channel can open a private review if they have **Manage Messages** there or a configured **Moderator Role**. Samy uses the configured `WEBSITE_API_SECRET` to track cooldowns without storing author IDs.

Enable **Automatically create threads** to start a discussion under each published confession. Give Samy **Create Public Threads** in the channel where it posts confessions.

New confession posts include a **Submit anonymously** button that opens the same form as `/confess`.

To enable **Report Message**, open **Moderation → Reports** in the dashboard. Pick an existing channel or create a private `#reports` channel, then enable reporting and save. Members can report messages and confessions from the Discord message menu. Moderators review, dismiss, and remove reported messages in Discord.

The public website API, opt-in server showcase, and deployment settings are documented in [docs/website-api.md](docs/website-api.md).

For information about building embeds and Components V2 messages, see the [scripting guide](docs/scripting.md).

## Contributing

Contributions, bug reports, and suggestions are welcome.

Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before contributing. It covers the development workflow, branches, commits, pull requests, testing, formatting, and deployment.

For questions or help, visit the [Samy Support Server](https://samy.zoomhub.xyz/discord).

## License

Samy is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Modified versions of Samy must also be released under the AGPL-3.0 license. If you run a modified version as a service, its source code must be available to its users.
