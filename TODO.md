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
- [x] Implement command category architecture
  - [x] Define and register command categories
  - [x] Associate commands with categories
  - [x] Support category-based command discovery and filtering
- [x] Implement modular feature architecture
  - [x] Create a centralized module registry
  - [x] Support module initialization and cleanup
  - [x] Allow modules to register commands, events, and services
  - [x] Support module-specific configuration
  - [x] Support module dependencies
  - [x] Support per-server module activation and deactivation
  - [x] Support per-server command activation and deactivation
  - [x] Enforce module and command availability during execution
  - [x] Persist module and command settings in the database
  - [x] Synchronize configuration changes between the bot and dashboard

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
- [x] `/invoke` Configure and test custom moderation responses and DMs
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
- [x] `/confess` Send and manage anonymous confessions

### Moderation

- [x] `/ban` Ban a user
- [x] `/unban` Unban a user
- [x] `/kick` Kick a user
- [x] `/mute` Temporarily mute a user
- [x] `/unmute` Remove a user's mute
- [x] `/imute` Restrict posting images
- [x] `/iunmute` Remove an image mute
- [x] `/rmute` Restrict adding reactions
- [x] `/runmute` Remove a reaction mute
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
- [x] `/automod` Manage saved rules, exemptions, strikes, and rule tests
- [x] **Report Message** Submit a report from the Discord message menu

### Server

- [x] `/config` Open the server dashboard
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

- [x] Migrate existing stateful features to the module architecture
  - [x] Moderation
  - [x] Verification
  - [x] Invite tracking
  - [x] AFK
  - [x] Family relationships
  - [x] Server bumping
  - [x] Mention links

### Welcome DMs

- [x] Implement welcome DMs
  - [x] Enable or disable welcome DMs
  - [x] Configure welcome messages from the dashboard

### Dashboard-configured features

- [x] Configure welcome and leave announcements per channel under Member messages
- [x] Configure server log categories, destinations, and exclusions under Server logs
- [x] Enable or disable analytics under General
- [x] Publish or unpublish a server listing under Showcase
- [x] Manage activation for Welcome, Leave, Server Logs, Analytics, Showcase, Confessions, and Message Reports from Modules

### AutoMod

- [x] Implement automod that works standalone and alongside Discord's built-in AutoMod
  - [x] Standalone rules (enforced by Samy itself)
    - [x] Spam (message rate and duplicate messages)
    - [x] Mass mentions
    - [x] Invite links
    - [x] Links and domain allow/block lists
    - [x] Banned words and regex patterns
    - [x] Excessive caps, emojis, and zalgo/repeated characters
    - [x] Attachment and sticker limits
  - [x] Discord AutoMod integration
    - [x] Create, edit, and delete native AutoMod rules from Samy (keyword, spam, mention spam, keyword presets)
    - [x] Choose per rule whether it runs natively on Discord or through Samy's standalone engine
    - [x] Discover existing Discord rules and support adopting them as managed drafts
    - [x] Listen to `AutoModerationActionExecution` and feed native triggers into the same pipeline
    - [x] Avoid double-handling when a message is already blocked by a native rule
    - [x] Run eligible Samy actions and escalation after Discord rule matches
    - [ ] Automatically fall back to Samy enforcement when a Discord rule cannot run and the detector is supported by Samy
  - [x] Shared actions and escalation
    - [x] Actions: delete, warn, timeout, kick, ban, jail, log only
    - [x] Strike system with configurable thresholds and expiry
    - [x] Create one numbered moderation case per AutoMod incident and add warnings to the warnings list
    - [x] Optional DM to the user with the reason
  - [x] Exceptions and logging
    - [x] Exempt roles, channels, and users (per rule and global)
    - [x] Ignore members with Manage Server or the bot's higher roles
    - [x] Send AutoMod incident summaries to the configured moderation log channel
  - [x] Commands
    - [x] `/automod` with `rules`, `enable`, `disable`, `exempt`, `strikes`, and `test` subcommands
  - [x] Manage automod rules, actions, and exemptions from the dashboard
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

- [x] Implement a server boost thanks system
  - [x] Configure boost thanks messages
  - [x] Configure the announcement channel
  - [x] Manage settings from the dashboard

### Sticky Messages

- [x] Implement sticky messages
  - [x] Support channel-specific sticky messages
  - [x] Configure sticky messages from the dashboard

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

- [x] Improve the existing mention-links system
  - [x] Add master and per-platform switches for supported link previews
  - [x] Add user, role, and channel exclusion lists
  - [x] Manage settings from the dashboard

### Anti-Raid

- [ ] Implement anti-raid protection
  - [x] Configure join-burst and new-account thresholds for verification flags
  - [x] Review verification flags in the dashboard and send them to a configured log channel
  - [ ] Detect mass joins and new accounts independently of verification
  - [ ] Configurable mitigation actions
  - [ ] Log server-wide raid detections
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

- [x] Implement a birthday system
  - [x] Allow users to set or remove their birthdays
  - [x] Configure birthday announcements and channels
  - [x] Support birthday roles
  - [x] Support user timezones
  - [x] Manage settings from the dashboard

### Confessions

- [x] Implement an anonymous confession system
  - [x] Configure confession channels
  - [x] Support anonymous submissions
  - [x] Support confession moderation and approval
  - [x] Add cooldowns and abuse prevention
  - [x] Manage settings from the dashboard

### Message Reports

- [x] Group reports for the same message and let moderators review, dismiss, or remove it in Discord
- [x] Configure a reports channel and send a test notice from the dashboard
- [x] Create a private reports channel with saved Moderator Roles selected by default

## Website & Dashboard

### Module Management

- [x] Add a centralized module management page
  - [x] Display all available modules
  - [x] Enable or disable individual modules per server
  - [x] Display module names, descriptions, icons, and activation status
  - [x] Provide access to module-specific settings
  - [x] Display module dependencies and requirements
  - [x] Disable associated commands and functionality when a module is disabled
  - [x] Preserve module configuration when disabled
  - [x] Apply configuration changes without restarting the bot

### Command Management

- [x] Add a centralized command management page
  - [x] Register AutoMod in the module registry with Anti-Raid and Moderation as related modules
  - [x] Display all available commands grouped by category
  - [x] Enable or disable individual commands per server
  - [x] Enable or disable entire command categories
  - [x] Display command names, descriptions, and associated modules
  - [x] Support searching and filtering commands
  - [x] Support bulk command activation and deactivation
  - [x] Configure command-specific role and channel restrictions
  - [x] Configure command-specific cooldowns
  - [x] Indicate when a command is unavailable because its parent module is disabled
  - [x] Preserve individual command settings when a module or category is disabled
  - [x] Protect essential configuration commands from being disabled

### Moderator Roles

- [x] Configure Moderator Roles for moderation commands, confession reviews, and report moderation
- [x] Queue Discord command visibility updates with rate-limit retries and per-command results
- [ ] Verify Discord command visibility and execution in a live test server with separate accounts

### Configuration Management

- [x] Apply saved dashboard settings in the bot without a restart
- [ ] Push settings changes to other open dashboard sessions
- [x] Validate configuration changes on the backend
- [x] Enforce server management permissions
- [x] Record configuration changes in an audit log
- [x] Support resetting Mention Links and welcome announcement settings to their defaults
- [ ] Extend reset-to-default controls to the remaining module settings
- [x] Provide confirmation prompts for destructive actions
