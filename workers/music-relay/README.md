# Music relay

Samy uses this Worker for self-hosted ListenBrainz-compatible, GNU FM, Koito, and Maloja servers. Official ListenBrainz, Last.fm, Libre.fm, and stats.fm requests go directly from Samy. The Worker accepts authenticated music operations and makes read-only requests to the selected provider.

For Koito cover art, the Worker issues HTTPS links for the image paths returned by the instance. Links expire after 30 days and work without browser or Discord credentials. The Worker serves the cover without exposing the instance address in the link.

## Deployment

1. From the Samy repo, deploy with `npx wrangler@4 deploy --config workers/music-relay/wrangler.jsonc`.
2. Install a random secret of at least 32 characters with `npx wrangler@4 secret put MUSIC_RELAY_SECRET --config workers/music-relay/wrangler.jsonc`.
3. Start Samy with `MUSIC_RELAY_URL` set to the Worker HTTPS origin, the same `MUSIC_RELAY_SECRET`, and a separate `MUSIC_ENCRYPTION_KEY` consisting of 32 random bytes encoded as hex. For example, generate each value separately with `openssl rand -hex 32`. Keep the encryption key stable so saved provider credentials remain readable.
4. Apply the Prisma migration and roll out the bot and website. The existing private bot API secret secures Account settings.

Use the deployed Cloudflare Worker for real self-hosted provider requests. Cloudflare's public-address enforcement applies on the deployed edge. Keep invocation logging for sensitive requests disabled.

## Verify before rollout

Use HTTPS test origins you control, including one Cloudflare-proxied origin and one direct origin. Have each return a valid ListenBrainz response with at least one completed listen while recording its peer address and request headers. Run `/scrobble link` against both and confirm the original bot IP is absent from the peer address and forwarding headers. Confirm an unauthorized relay call, a private destination, and an upstream redirect are rejected. Then stop the test relay and confirm Samy reports a private availability error and makes no direct request to the test origins.
