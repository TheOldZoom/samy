import {
  fail,
  okay,
  snowflake,
  str,
  type Body,
  type Result,
} from "../http/private-response";

const discordApi = "https://discord.com/api/v10";
const guildCacheTtl = 5 * 60 * 1000;
const maxCachedUsers = 1000;

type DashboardGuild = {
  id: string;
  name: string;
  icon: string | null;
  banner: string | null;
  approximate_member_count?: number;
  permissions: string;
  owner: boolean;
};

type GuildCacheEntry = { expiresAt: number; guilds: DashboardGuild[] };
const guildCache = new Map<string, GuildCacheEntry>();
const guildLoads = new Map<
  string,
  Promise<
    | { guilds: DashboardGuild[] }
    | { error: { status: number; message: string } }
  >
>();

function cacheGuilds(userId: string, guilds: DashboardGuild[]) {
  const now = Date.now();
  for (const [id, entry] of guildCache) {
    if (entry.expiresAt <= now) guildCache.delete(id);
  }
  guildCache.delete(userId);
  if (guildCache.size >= maxCachedUsers) {
    const oldestUserId = guildCache.keys().next().value;
    if (oldestUserId) guildCache.delete(oldestUserId);
  }
  guildCache.set(userId, { expiresAt: now + guildCacheTtl, guilds });
}

function isAllowedRedirectUri(
  value: string,
  callbackPath = "/api/auth/callback",
) {
  let redirect: URL;
  try {
    redirect = new URL(value);
  } catch {
    return false;
  }
  const websiteOrigin = new URL(
    process.env.WEBSITE_ORIGIN ?? "https://samy.zoomhub.xyz",
  ).origin;
  return (
    [websiteOrigin, "http://localhost:3000", "http://127.0.0.1:3000"].includes(
      redirect.origin,
    ) &&
    redirect.pathname === callbackPath &&
    !redirect.search &&
    !redirect.hash &&
    redirect.toString() === value
  );
}

export async function exchangeDiscordCode(
  body: Body,
  callbackPath = "/api/auth/callback",
) {
  const code = str(body.code);
  const redirectUri = str(body.redirectUri);
  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !clientSecret)
    return fail(503, "Discord sign-in is not configured on the bot");
  if (
    !code ||
    code.length > 2048 ||
    !isAllowedRedirectUri(redirectUri, callbackPath)
  )
    return fail(400, "Invalid Discord sign-in request");

  const tokenResponse = await fetch(`${discordApi}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(7000),
  });
  if (tokenResponse.status === 429 || tokenResponse.status >= 500)
    return fail(503, "Discord sign-in is temporarily unavailable");
  if (!tokenResponse.ok)
    return fail(401, "Discord sign-in could not be verified");

  const token = (await tokenResponse.json()) as {
    access_token?: unknown;
    expires_in?: unknown;
  };
  if (
    typeof token.access_token !== "string" ||
    !token.access_token ||
    token.access_token.length > 8192 ||
    typeof token.expires_in !== "number" ||
    !Number.isFinite(token.expires_in) ||
    token.expires_in <= 0
  )
    return fail(503, "Discord returned an invalid sign-in response");

  const identity = await loadDiscordIdentity(token.access_token);
  if (!("user" in identity)) return identity;
  const { user } = identity;
  return {
    exchange: {
      user,
      accessToken: token.access_token,
      expiresIn: token.expires_in,
    },
  };
}

export async function verifyDiscordCommandSession(
  accessToken: string,
  applicationId: string,
  userId: string,
) {
  const signIn = "Sign in again to grant Discord command permissions";
  if (!accessToken || accessToken.length > 8192) return fail(401, signIn);
  const response = await fetch(`${discordApi}/oauth2/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
    signal: AbortSignal.timeout(7_000),
  });
  if (response.status === 401 || response.status === 403)
    return fail(401, signIn);
  if (!response.ok)
    return fail(
      503,
      "Discord could not verify your session. Try again shortly",
    );
  const authorization = (await response.json()) as {
    application?: { id?: string };
    user?: { id?: string };
    scopes?: unknown;
  };
  if (
    authorization.application?.id !== applicationId ||
    authorization.user?.id !== userId
  )
    return fail(
      403,
      "The Discord authorization does not match this dashboard session",
    );
  if (
    !Array.isArray(authorization.scopes) ||
    !authorization.scopes.includes("applications.commands.permissions.update")
  )
    return fail(401, signIn);
  return null;
}

export type DiscordIdentity = {
  id: string;
  username: string;
  avatar: string | null;
  displayName: string;
  banner: string | null;
  accentColor: number | null;
};

export async function loadDiscordIdentity(accessToken: string) {
  const response = await fetch(`${discordApi}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
    signal: AbortSignal.timeout(7000),
  });
  if (response.status === 429 || response.status >= 500)
    return fail(503, "Discord sign-in is temporarily unavailable");
  if (!response.ok) return fail(401, "Discord identity could not be verified");

  const user = (await response.json()) as Record<string, unknown>;
  const { id, username, avatar, global_name, banner, accent_color } = user;
  if (
    !snowflake(id) ||
    typeof id !== "string" ||
    typeof username !== "string" ||
    !(typeof avatar === "string" || avatar === null)
  )
    return fail(503, "Discord returned an invalid identity response");

  return {
    user: {
      id,
      username,
      avatar,
      displayName:
        typeof global_name === "string" && global_name ? global_name : username,
      banner: typeof banner === "string" ? banner : null,
      accentColor:
        typeof accent_color === "number" &&
        Number.isInteger(accent_color) &&
        accent_color >= 0 &&
        accent_color <= 0xffffff
          ? accent_color
          : null,
    } satisfies DiscordIdentity,
  };
}

export async function exchangeDiscordVerificationCode(body: Body) {
  const result = await exchangeDiscordCode(body, "/api/verification/callback");
  if (!("exchange" in result)) return result;
  return okay({ user: { id: result.exchange.user.id } });
}

async function loadDiscordUserGuilds(
  accessToken: string,
): Promise<
  { guilds: DashboardGuild[] } | { error: { status: number; message: string } }
> {
  const unavailable = (message: string, status = 503) => ({
    error: { status, message },
  });
  const response = await fetch(
    `${discordApi}/users/@me/guilds?limit=200&with_counts=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
    },
  );
  if (response.status === 401)
    return unavailable("Discord session expired", 401);
  if (response.status === 429 || response.status >= 500)
    return unavailable("Discord servers are temporarily unavailable");
  if (!response.ok) return unavailable("Discord servers could not be loaded");

  const responseGuilds = (await response.json()) as unknown;
  if (!Array.isArray(responseGuilds))
    return unavailable("Discord returned an invalid server list");

  return {
    guilds: responseGuilds.flatMap((entry): DashboardGuild[] => {
      if (!entry || typeof entry !== "object") return [];
      const guild = entry as Record<string, unknown>;
      const id = guild.id;
      if (
        typeof id !== "string" ||
        !snowflake(id) ||
        typeof guild.name !== "string" ||
        typeof guild.permissions !== "string" ||
        !/^\d+$/.test(guild.permissions) ||
        typeof guild.owner !== "boolean"
      )
        return [];

      if (!guild.owner && !(BigInt(guild.permissions) & (32n | 8n))) return [];
      return [
        {
          id,
          name: guild.name,
          icon: typeof guild.icon === "string" ? guild.icon : null,
          banner: typeof guild.banner === "string" ? guild.banner : null,
          ...(typeof guild.approximate_member_count === "number"
            ? { approximate_member_count: guild.approximate_member_count }
            : {}),
          permissions: guild.permissions,
          owner: guild.owner,
        },
      ];
    }),
  };
}

export async function discordUserGuilds(
  userId: string,
  body: Body,
): Promise<Result> {
  if (!snowflake(userId)) return fail(400, "User ID required");
  const accessToken = str(body.accessToken);
  if (!accessToken || accessToken.length > 8192)
    return fail(401, "Discord session expired");

  const cached = guildCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    guildCache.delete(userId);
    guildCache.set(userId, cached);
    return okay({ guilds: cached.guilds });
  }
  if (cached) guildCache.delete(userId);

  let load = guildLoads.get(userId);
  if (!load) {
    load = loadDiscordUserGuilds(accessToken);
    guildLoads.set(userId, load);
  }
  try {
    const result = await load;
    if ("error" in result)
      return fail(result.error.status, result.error.message);
    cacheGuilds(userId, result.guilds);
    return okay({ guilds: result.guilds });
  } finally {
    if (guildLoads.get(userId) === load) guildLoads.delete(userId);
  }
}
