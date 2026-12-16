# Samy TODO

## Core

[x] Finish Prisma integration
[x] Add graceful shutdown
[x] Add Gateway error/reconnect handling
[x] Finish interaction routing

[x] Autocomplete
[x] Buttons
[x] Selects
[x] Modals

[x] Add cooldowns

## Commands

### Utilities

[x] `/ping` Check if the bot is online
[ ] `/status` View the bot's current status
[x] `/user` View information about a user
[x] `/server` View information about the server
[x] `/emoji` View information about an emoji
[x] `/avatar` View a user's avatar
[x] `/banner` View a user's banner
[x] `/afk` Set or remove your AFK status
[x] `/weather` Check the weather for a location
[x] `/translate` Translate text between languages
[x] `/calc` Calculate a mathematical expression
[x] `/convert` Convert between units and currencies
[x] `/timezone` Manage and compare timezones
[x] `/shorten` Shorten or expand a URL
[x] `/text` Encode and transform text
[x] `base64` Encode or decode Base64 text
[x] `hash` Generate a hash from text
[x] `reverse` Reverse text
[x] `mock` Generate mock text
[x] `ascii` Convert text to ASCII
[x] `/invites` View invite stats and the invite leaderboard
[x] `/urban` Search Urban Dictionary
[x] `/builder` Build a message
[x] `/verify` Start or manage verification

[ ] `/unicode` Search and inspect Unicode characters
[x] `/color` View and convert colors

### Fun

[x] `/fun` Random content and fun commands
[x] `ship` Check the compatibility between two users
[x] `joke` Get a random joke
[x] `meme` Get a random meme
[x] `dog` Get a random dog
[x] `fact` Get a random fact
[x] `cat` Get a random cat
[ ] `/roll` Roll a random number
[ ] `/coinflip` Flip a coin
[ ] `/choose` Choose between multiple options

### Social

[x] `/family` Manage family relationships
[x] `marry` Manage marriages between users
[x] `adopt` Adopt a user
[x] `related` Check related users
[x] `unadopt` Remove an adoption
[x] `tree` View a family tree
[ ] `/hug` Hug a user
[ ] `/pat` Pat a user
[ ] `/wave` Wave at a user
[ ] `/highfive` High-five a user
[ ] `/birthday` Manage birthday settings
[ ] `/confess` Send and manage anonymous confessions

### Moderation

[x] `/ban` Ban a user
[x] `/unban` Unban a user
[x] `/kick` Kick a user
[x] `/mute` Temporarily mute a user
[x] `/unmute` Remove a user's mute
[x] `/imute` Manage indefinite mutes
[x] `/iunmute` Remove an indefinite mute
[x] `/rmute` Manage restricted mutes
[x] `/runmute` Remove a restricted mute
[x] `/jail` Jail a member
[x] `/unjail` Release a member from jail
[x] `/softban` Soft-ban a user
[x] `/warn` Warn a user
[x] `/warnings` List, remove, or clear warnings
[x] `/cases` View moderation cases
[x] `/notes` Manage member notes
[x] `/purge` Delete messages
[x] `/slowmode` Set channel slowmode
[x] `/nick` Change a member's nickname
[x] `/nuke` Recreate a channel
[x] `/lock` Lock a channel
[x] `/unlock` Unlock a channel
[x] `/lockdown` Toggle server-wide lockdown
[x] `/hide` Hide or unhide a channel
[x] `/say` Send a message as the bot

### Server

[x] `/config` Manage server configuration
[x] `/bump` Bump the server

### Integrations

[ ] `/github` View GitHub users and repositories
[ ] `/spotify` Search Spotify and view music
[ ] `/steam` View Steam users and games
[ ] `/chesscom` View Chess.com users and games
[ ] `/lyrics` Search for song lyrics
[ ] `/npm` Search and inspect npm packages

## Planned Features

[ ] Join DMs with dashboard settings

- [ ] Enable or disable welcome DMs and configure their message in the dashboard

[ ] Advanced leveling system with dashboard settings

- [ ] Award XP for messages and voice activity, with configurable rates and server multiplier
- [ ] Configure level-up announcements, destination channel, and message
- [ ] Configure level role rewards, including stacked rewards, prestige roles, and XP boost roles
- [ ] Exclude selected roles and channels from earning XP
- [ ] Add advanced leveling features such as `/level`, `/credits`, and `/boosters`, with configurable rank cards
- [ ] Add a leveling leaderboard accessible through a bot command and the website
- [ ] Provide a clearly confirmed option to reset server XP

[ ] Boost thanks system with configurable dashboard messages and channel

[ ] Sticky messages configurable per channel from the dashboard

[ ] Social alerts for new posts from followed accounts on Kick, Reddit, TikTok, Twitch, X (Twitter) and YouTube

- [ ] Let servers add and manage accounts to follow and choose where notifications are sent

[ ] Improve the mention-links system with dashboard controls

- [ ] Add master and per-platform switches for supported link previews
- [ ] Add user, role, and channel exclusion lists
- [ ] Show a preview of how supported links will appear

[ ] Anti-raid protection with configurable mass-join and new-account checks, logging, and trusted-user exceptions

[ ] Ticket system with configurable panels, support roles, categories, open-ticket limits, claiming, and transcripts

[ ] Giveaway system with creation, entry, editing, cancellation, ending, and winner rerolls

[ ] Self-assignable role panels configurable from the dashboard

[ ] Autoroles to assign configured roles when members join

- [ ] Support multiple roles and separate rules for human members and bots
- [ ] Allow delayed assignment or assignment after verification
- [ ] Configure eligible members and exclusions
- [ ] Manage autorole rules from the dashboard
- [ ] Validate role hierarchy and report assignment failures

[ ] User reminders with scheduling, listing, and cancellation
