# Set up music in Samy

## Connect your listening account

1. Play a track and confirm it appears in your provider’s listening history. Samy requires at least one completed listen to link an account.
2. Run `/scrobble link` in Discord or open **Account settings → Music** on the Samy website. `/scrobble settings` opens that page.
3. Choose your provider and enter the details below. Each Discord account can have one active music connection.
4. Run `/fm` to see what’s playing or what you last played. Use `/scrobble recent` for the latest listens and `/scrobble top` for all-time artist, album, or track rankings.

| Provider                          | What to enter                                                                                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Libre.fm**                      | Your public Libre.fm username. Leave the API key blank.                                                                                                                                                                                          |
| **Last.fm**                       | Your Last.fm username and your own [Last.fm API key](https://www.last.fm/api/account/create). The key owner needs [Last.fm Pro for read access](https://support.last.fm/t/api-update-pro-will-not-be-required-to-use-scrobbling-methods/121188). |
| **ListenBrainz**                  | Your public ListenBrainz username or your user token.                                                                                                                                                                                            |
| **Self-hosted ListenBrainz**      | The server’s HTTPS URL and your username or user token. The instance needs to expose the ListenBrainz read API.                                                                                                                                  |
| **Self-hosted Libre.fm (GNU FM)** | The server’s HTTPS URL and your username. Enter an API key if the instance requires one.                                                                                                                                                         |
| **Koito**                         | The instance’s HTTPS URL and an API token if its login gate is enabled.                                                                                                                                                                          |
| **Maloja**                        | The instance’s HTTPS URL and an API token if required. `/fm` shows the last completed listen.                                                                                                                                                    |
| **stats.fm**                      | Your stats.fm username. Leave the API key blank. Public profiles are read without authentication.                                                                                                                                              |

For a self-hosted provider, enter a public HTTPS hostname reachable from the Cloudflare Worker on port 443. Samy accepts the GNU FM base URL with or without `/2.0/`.

## Customize `/fm`

Under **Account settings → Music → /fm messages**, choose **Now playing** or **Last played**, then select **Edit message**. The editor opens Samy’s Components V2 template when you haven’t saved a custom message. If you have a custom message, select **Preview default** to see Samy’s template and **Edit default** to start from it. Each state supports Text, Embed, and Components V2. The preview uses your listening activity when available. Select **Refresh playback** to fetch the latest track.

Use **Insert variable** to add values such as `{track}`, `{artist}`, `{album}`, `{duration}`, and `{time.full}`. This Last played text template shows the timestamp, track, and artist.

```text
Last played · {time.full}
{track} by {artist}
```

`{time}` and `{time.full}` use Discord’s native timestamps: `<t:unix:R>` for relative time and `<t:unix:F>` for the full date and time, shown in each viewer’s timezone. You can also write Discord timestamp markup directly with `{timestamp}` in Unix seconds, such as `<t:{timestamp}:R>`. For a Components V2 section, enter `{artwork}` in **Thumbnail URL** for the track’s cover or paste a direct HTTPS image link. Koito covers use links served by the music Worker. The text stays visible when the provider omits a cover. Other members can look up your music profile after you enable sharing in Account settings or run `/scrobble share enabled:true`.

The default card shows available scrobble counts. Last.fm, Koito, and stats.fm can supply track, artist, album, and listener totals. ListenBrainz and Maloja provide the listener total. Libre.fm and compatible GNU FM servers provide the listener total and may expose additional per-user counts. Use `{artist.plays}`, `{album.plays}`, `{track.plays}`, and `{listener.plays}` to place individual counts in your own message. Samy looks up optional metadata only when a variable in the active template needs it.

## Configure your Samy deployment

1. Apply the database migrations. If you run the bot from source, regenerate the Prisma client before starting it.

   ```sh
   bunx prisma migrate deploy --config prisma7.config.ts
   bunx prisma generate --config prisma7.config.ts
   ```

2. Set `MUSIC_ENCRYPTION_KEY` to 32 random bytes encoded as 64 hexadecimal characters. Generate one with `openssl rand -hex 32` and keep it stable so Samy can read saved provider keys and tokens.
3. For self-hosted providers, deploy the [music relay Worker](../workers/music-relay/README.md). Set `MUSIC_RELAY_URL` to its HTTPS origin and use the same `MUSIC_RELAY_SECRET` in Samy and Cloudflare. Hosted Libre.fm, Last.fm, ListenBrainz, and stats.fm use direct requests and work without the Worker.
4. To enable website settings, configure the same private API secret as `WEBSITE_API_SECRET` on the bot and `BOT_API_SECRET` on the website. Then start or redeploy the bot and site.

If the Music page returns HTTP 503 after an update, run `bunx prisma migrate status --config prisma7.config.ts` against the database your bot uses and apply any pending migrations. If linking says the account has no completed listens, check whether the track is visible in the connected provider’s history.
