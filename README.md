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

For the full command list, visit the [Samy command documentation](https://samy.zoomhub.xyz/commands).

The public website API, opt-in server showcase, and deployment settings are documented in [docs/website-api.md](docs/website-api.md).

The website's Discord OAuth exchange, user-server lookup, and member verification run through the bot API. Set `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` on the bot, and configure the same `DISCORD_CLIENT_ID` on the website for browser redirects. When using Docker Compose, put the bot credentials in the project `.env`; Compose forwards them to the bot container. These private routes require `WEBSITE_API_SECRET`; set the same random secret (at least 24 characters) as `BOT_API_SECRET` on the website. Other private website API routes accept requests without a key when it is unset, so keep the API bound to loopback or a trusted private network.

Member verification is configured with `/config verification` or the website dashboard. Members can use `/verify` or click the button in a standalone verification message posted from the dashboard; saving the panel channel does not post it, and it is not included in join or welcome messages. Samy privately returns a single-use website link. The website requires Cloudflare Turnstile and Discord identity confirmation before the bot assigns the configured role. Set Turnstile keys on the website and register `/api/verification/callback` in Discord OAuth settings. See [website API documentation](docs/website-api.md) for the private verification endpoints and configuration details.

For information about building embeds and Components V2 messages, see the [scripting guide](docs/scripting.md).

## Contributing

Contributions, bug reports, and suggestions are welcome.

Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before contributing. It covers the development workflow, branches, commits, pull requests, testing, formatting, and deployment.

For questions or help, visit the [Samy Support Server](https://samy.zoomhub.xyz/discord).

## License

Samy is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Modified versions of Samy must also be released under the AGPL-3.0 license. If you run a modified version as a service, its source code must be available to its users.
