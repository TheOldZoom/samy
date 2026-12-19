# Samy TODO

## Core

- [x] Finish Prisma integration
- [x] Add graceful shutdown
- [x] Add Gateway error/reconnect handling
- [x] Finish interaction routing
  - [x] Autocomplete
  - [x] Buttons
  - [x] Selects
  - [x] Modals
- [x] Add cooldowns
- [ ] Implement command category architecture
  - [ ] Define and register command categories
  - [ ] Associate commands with categories
  - [ ] Support category-based command discovery and filtering
- [ ] Implement modular feature architecture
  - [ ] Create a centralized module registry
  - [ ] Support module initialization and cleanup
  - [ ] Allow modules to register commands, events, and services
  - [ ] Support module-specific configuration
  - [ ] Support module dependencies
  - [ ] Support per-server module activation and deactivation
  - [ ] Support per-server command activation and deactivation
  - [ ] Enforce module and command availability during execution
  - [ ] Persist module and command settings in the database
  - [ ] Synchronize configuration changes between the bot and dashboard

## Commands

### Utilities

- [x] `/ping` Check if the bot is online
- [x] `/user` View information about a user
- [x] `/server` View information about the server
- [x] `/emoji` View information about an emoji
- [x] `/avatar` View a user's avatar
- [x] `/banner` View a user's banner
- [x] `/afk` Set or remove your AFK status
- [x] `/weather` Check the weather for a location
- [x] `/translate` Translate text between languages
- [x] `/calc` Calculate a mathematical expression
- [x] `/convert` Convert between units and currencies
- [x] `/timezone` Manage and compare timezones
- [x] `/shorten` Shorten or expand a URL
- [x] `/text` Encode and transform text
  - [x] `base64` Encode or decode Base64 text
  - [x] `hash` Generate a hash from text
  - [x] `reverse` Reverse text
  - [x] `mock` Generate mock text
  - [x] `ascii` Convert text to ASCII
- [x] `/invites` View invite stats and the invite leaderboard
- [x] `/urban` Search Urban Dictionary
- [x] `/builder` Build a message
- [x] `/verify` Start or manage verification
- [ ] `/unicode` Search and inspect Unicode characters
- [x] `/color` View and convert colors

### Fun

- [x] `/fun` Random content and fun commands
  - [x] `ship` Check the compatibility between two users
  - [x] `joke` Get a random joke
  - [x] `meme` Get a random meme
  - [x] `dog` Get a random dog
  - [x] `fact` Get a random fact
  - [x] `cat` Get a random cat
- [ ] `/roll` Roll a random number
- [ ] `/coinflip` Flip a coin
- [ ] `/choose` Choose between multiple options

### Social

- [x] `/family` Manage family relationships
  - [x] `marry` Manage marriages between users
  - [x] `adopt` Adopt a user
  - [x] `related` Check related users
  - [x] `unadopt` Remove an adoption
  - [x] `tree` View a family tree
- [ ] `/hug` Hug a user
- [ ] `/pat` Pat a user
- [ ] `/wave` Wave at a user
- [ ] `/highfive` High-five a user
- [x] `/birthday` Manage birthday settings
- [ ] `/confess` Send and manage anonymous confessions

### Moderation

- [x] `/ban` Ban a user
- [x] `/unban` Unban a user
- [x] `/kick` Kick a user
- [x] `/mute` Temporarily mute a user
- [x] `/unmute` Remove a user's mute
- [x] `/imute` Manage indefinite mutes
- [x] `/iunmute` Remove an indefinite mute
- [x] `/rmute` Manage restricted mutes
- [x] `/runmute` Remove a restricted mute
- [x] `/jail` Jail a member
- [x] `/unjail` Release a member from jail
- [x] `/softban` Soft-ban a user
- [x] `/warn` Warn a user
- [x] `/warnings` List, remove, or clear warnings
- [x] `/cases` View moderation cases
- [x] `/notes` Manage member notes
- [x] `/purge` Delete messages
- [x] `/slowmode` Set channel slowmode
- [x] `/nick` Change a member's nickname
- [x] `/nuke` Recreate a channel
- [x] `/lock` Lock a channel
- [x] `/unlock` Unlock a channel
- [x] `/lockdown` Toggle server-wide lockdown
- [x] `/hide` Hide or unhide a channel
- [x] `/say` Send a message as the bot
- [ ] `/automod` Configure automatic moderation

### Server

- [x] `/config` Manage server configuration
- [x] `/bump` Bump the server

### Integrations

- [ ] `/github` View GitHub users and repositories
- [ ] `/spotify` Search Spotify and view music
- [ ] `/steam` View Steam users and games
- [ ] `/chesscom` View Chess.com users and games
- [ ] `/lyrics` Search for song lyrics
- [ ] `/npm` Search and inspect npm packages

### Voice

- [ ] `/tts` Manage text-to-speech
  - [ ] `join` Join a voice channel
  - [ ] `leave` Disconnect from a voice channel
  - [ ] `say` Read text aloud
  - [ ] `skip` Skip the current message
  - [ ] `voice` Change your TTS voice
  - [ ] `language` Change your TTS language
  - [ ] `speed` Change your speaking speed

## Modules

### Existing Features

- [ ] Migrate existing stateful features to the module architecture
  - [ ] Moderation
  - [ ] Verification
  - [ ] Invite tracking
  - [ ] AFK
  - [ ] Family relationships
  - [ ] Server bumping
  - [ ] Mention links

### Welcome DMs

- [ ] Implement welcome DMs
  - [ ] Enable or disable welcome DMs
  - [ ] Configure welcome messages from the dashboard

### Automod

- [ ] Implement automod that works standalone and alongside Discord's built-in AutoMod
  - [ ] Standalone rules (enforced by Samy itself)
    - [ ] Spam (message rate and duplicate messages)
    - [ ] Mass mentions
    - [ ] Invite links
    - [ ] Links and domain allow/block lists
    - [ ] Banned words and regex patterns
    - [ ] Excessive caps, emojis, and zalgo/repeated characters
    - [ ] Attachment and sticker limits
  - [ ] Discord AutoMod integration
    - [ ] Create, edit, and delete native AutoMod rules from Samy (keyword, spam, mention spam, keyword presets)
    - [ ] Choose per rule whether it runs natively on Discord or through Samy's standalone engine
    - [ ] Sync existing native AutoMod rules into the database
    - [ ] Listen to `AutoModerationActionExecution` and feed native triggers into the same pipeline
    - [ ] Avoid double-handling when a message is already blocked by a native rule
    - [ ] Fall back to standalone enforcement for checks Discord can't do (e.g. custom actions, escalation)
  - [ ] Shared actions and escalation
    - [ ] Actions: delete, warn, timeout, kick, ban, jail, log only
    - [ ] Strike system with configurable thresholds and expiry
    - [ ] Create `/warn`-compatible moderation cases for every automod action
    - [ ] Optional DM to the user with the reason
  - [ ] Exceptions and logging
    - [ ] Exempt roles, channels, and users (per rule and global)
    - [ ] Ignore members with Manage Server or the bot's higher roles
    - [ ] Send automod logs to a configurable channel
  - [ ] Commands
    - [ ] `/automod` with `rules`, `enable`, `disable`, `exempt`, `strikes`, and `test` subcommands
  - [ ] Manage automod rules, actions, and exemptions from the dashboard
  - Design notes
    - One pipeline, two sources. Standalone checks (from `messageCreate`) and native triggers (from `autoModerationActionExecution`) should both produce the same "violation" event, which then goes through exemptions, strikes, cases, and logging. That keeps it simple and avoids two parallel systems.
    - Native rules are limited. Discord caps how many keyword rules a server can have and only supports a few actions (block, alert, timeout). Anything beyond that, such as strikes, kick/ban/jail, or case creation, has to run in Samy, which is why the native event feeds into the shared pipeline.
    - Required permission and intent. Managing native rules needs the Manage Server permission for the bot, and receiving native execution events needs the `AutoModerationExecution` gateway intent.

### Leveling

- [ ] Implement an advanced leveling system
  - [ ] Award XP for messages and voice activity, with configurable rates and server multiplier
  - [ ] Configure level-up announcements, destination channel, and message
  - [ ] Configure level role rewards, including stacked rewards, prestige roles, and XP boost roles
  - [ ] Exclude selected roles and channels from earning XP
  - [ ] Add advanced leveling features such as `/level`, `/credits`, and `/boosters`, with configurable rank cards
  - [ ] Add a leveling leaderboard accessible through a bot command and the website
  - [ ] Provide a clearly confirmed option to reset server XP
  - [ ] Manage leveling settings from the dashboard

### Boost Thanks

- [ ] Implement a server boost thanks system
  - [ ] Configure boost thanks messages
  - [ ] Configure the announcement channel
  - [ ] Manage settings from the dashboard

### Sticky Messages

- [ ] Implement sticky messages
  - [ ] Support channel-specific sticky messages
  - [ ] Configure sticky messages from the dashboard

### Social Alerts

- [ ] Implement social media notifications
  - [ ] Kick
  - [ ] Reddit
  - [ ] TikTok
  - [ ] Twitch
  - [ ] X (Twitter)
  - [ ] YouTube
  - [ ] Let servers add and manage accounts to follow
  - [ ] Configure notification channels and messages
  - [ ] Manage followed accounts from the dashboard

### Mention Links

- [ ] Improve the existing mention-links system
  - [ ] Add master and per-platform switches for supported link previews
  - [ ] Add user, role, and channel exclusion lists
  - [ ] Show a preview of how supported links will appear
  - [ ] Manage settings from the dashboard

### Anti-Raid

- [ ] Implement anti-raid protection
  - [ ] Configurable mass-join detection
  - [ ] Configurable new-account checks
  - [ ] Configurable mitigation actions
  - [ ] Raid detection logging
  - [ ] Trusted-user and role exceptions
  - [ ] Manage settings from the dashboard

### Tickets

- [ ] Implement a ticket system
  - [ ] Configurable ticket panels
  - [ ] Configurable support roles and categories
  - [ ] Open-ticket limits
  - [ ] Ticket claiming
  - [ ] Ticket transcripts
  - [ ] Manage ticket settings and panels from the dashboard

### Giveaways

- [ ] Implement a giveaway system
  - [ ] Giveaway creation
  - [ ] Giveaway entry
  - [ ] Giveaway editing
  - [ ] Giveaway cancellation
  - [ ] Automatic and manual ending
  - [ ] Winner rerolls
  - [ ] Manage giveaways from the dashboard

### Self-Assignable Roles

- [ ] Implement self-assignable role panels
  - [ ] Support buttons and select menus
  - [ ] Configure role panels from the dashboard

### Autoroles

- [ ] Implement automatic role assignment when members join
  - [ ] Support multiple roles and separate rules for human members and bots
  - [ ] Allow delayed assignment or assignment after verification
  - [ ] Configure eligible members and exclusions
  - [ ] Manage autorole rules from the dashboard
  - [ ] Validate role hierarchy and report assignment failures

### Reminders

- [ ] Implement user reminders
  - [ ] Schedule reminders
  - [ ] List reminders
  - [ ] Cancel reminders
  - [ ] Persist reminders across bot restarts

### Birthdays

- [ ] Implement a birthday system
  - [ ] Allow users to set or remove their birthdays
  - [ ] Configure birthday announcements and channels
  - [ ] Support birthday roles
  - [ ] Support user timezones
  - [ ] Manage settings from the dashboard

### Confessions

- [ ] Implement an anonymous confession system
  - [ ] Configure confession channels
  - [ ] Support anonymous submissions
  - [ ] Support confession moderation and approval
  - [ ] Add cooldowns and abuse prevention
  - [ ] Manage settings from the dashboard

## Website & Dashboard

### Module Management

- [ ] Add a centralized module management page
  - [ ] Display all available modules
  - [ ] Enable or disable individual modules per server
  - [ ] Display module names, descriptions, icons, and activation status
  - [ ] Provide access to module-specific settings
  - [ ] Display module dependencies and requirements
  - [ ] Disable associated commands and functionality when a module is disabled
  - [ ] Preserve module configuration when disabled
  - [ ] Apply configuration changes without restarting the bot

### Command Management

- [ ] Add a centralized command management page
  - [ ] Register Automod in the module registry with Anti-Raid and Moderation as related modules
  - [ ] Display all available commands grouped by category
  - [ ] Enable or disable individual commands per server
  - [ ] Enable or disable entire command categories
  - [ ] Display command names, descriptions, and associated modules
  - [ ] Support searching and filtering commands
  - [ ] Support bulk command activation and deactivation
  - [ ] Configure command-specific role and channel restrictions
  - [ ] Configure command-specific cooldowns
  - [ ] Indicate when a command is unavailable because its parent module is disabled
  - [ ] Preserve individual command settings when a module or category is disabled
  - [ ] Protect essential configuration commands from being disabled

### Configuration Management

- [ ] Synchronize dashboard settings with the bot in real time
- [ ] Validate configuration changes on the backend
- [ ] Enforce server management permissions
- [ ] Record configuration changes in an audit log
- [ ] Support resetting individual module settings to their defaults
- [ ] Provide confirmation prompts for destructive actions
