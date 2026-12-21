export const commandCategories = {
  utility: "Utilities",
  fun: "Fun",
  social: "Social",
  moderation: "Moderation",
  server: "Server",
  integrations: "Integrations",
  voice: "Voice",
} as const;

export type CommandCategory = keyof typeof commandCategories;

export function commandCategory(value: string): CommandCategory {
  return Object.hasOwn(commandCategories, value)
    ? (value as CommandCategory)
    : "utility";
}

export interface ModuleDefinition {
  name: string;
  description: string;
  icon: string;
  defaultEnabled: boolean;
  commands?: readonly string[];
  commandCategory?: CommandCategory;
  components?: readonly string[];
  settings?: string;
  requirements?: readonly string[];
  dependencies?: readonly ModuleId[];
  related?: readonly (ModuleId | "anti-raid")[];
  adminOnly?: boolean;
  userScoped?: boolean;
}

export type ModuleId =
  | "automod"
  | "moderation"
  | "verification"
  | "invites"
  | "afk"
  | "family"
  | "bumping"
  | "mention-links"
  | "birthdays"
  | "welcome-dms"
  | "boost-thanks"
  | "sticky-messages"
  | "welcome"
  | "leave"
  | "server-logs"
  | "analytics"
  | "showcase"
  | "confessions"
  | "reports"
  | "music";

export const modules: Record<ModuleId, ModuleDefinition> = {
  music: {
    name: "Music",
    description: "Share your playback and view your listening history.",
    icon: "music",
    defaultEnabled: true,
    userScoped: true,
    commands: ["fm", "scrobble"],
    components: ["music"],
  },
  automod: {
    name: "AutoMod",
    description:
      "Test and manage automatic moderation rules and review incidents.",
    icon: "shield",
    defaultEnabled: true,
    commands: ["automod"],
    settings: "automod",
    requirements: [
      "Manage Server",
      "Additional Discord permissions vary by action",
    ],
    related: ["anti-raid", "moderation"],
  },
  moderation: {
    name: "Moderation",
    description: "Manage punishments, cases, notes, and channel permissions.",
    icon: "shield",
    defaultEnabled: true,
    commandCategory: "moderation",
    components: ["warnings", "notes", "cases", "nuke"],
    settings: "moderation",
    requirements: [
      "Discord permissions vary by action",
      "Manage Roles for role-based punishments",
    ],
    adminOnly: true,
  },
  verification: {
    name: "Verification",
    description: "Verify members with Discord OAuth and flag suspicious joins.",
    icon: "verification",
    defaultEnabled: true,
    commands: ["verify"],
    components: ["verification"],
    settings: "verification",
    requirements: [
      "Manage Roles",
      "Discord OAuth configured on the bot and website",
    ],
    adminOnly: true,
  },
  invites: {
    name: "Invite tracking",
    description: "Attribute member joins to invites and track their usage.",
    icon: "ticket",
    defaultEnabled: true,
    commands: ["invites"],
    settings: "invites",
    requirements: ["Manage Server for invite attribution"],
  },
  afk: {
    name: "AFK",
    description:
      "Let members set an away status and notify people who mention them.",
    icon: "moon",
    defaultEnabled: true,
    commands: ["afk"],
  },
  family: {
    name: "Family relationships",
    description: "Let members marry, adopt, and view family trees.",
    icon: "heart",
    defaultEnabled: true,
    commands: ["family"],
    components: ["family"],
  },
  bumping: {
    name: "Server bumping",
    description: "Let members bump this server in Samy's public directory.",
    icon: "store",
    defaultEnabled: true,
    commands: ["bump"],
    settings: "showcase",
    requirements: ["A published server listing"],
  },
  "mention-links": {
    name: "Mention links",
    description: "Preview supported posts when a message mentions Samy.",
    icon: "link",
    defaultEnabled: false,
    settings: "mention-links",
  },
  birthdays: {
    name: "Birthdays",
    description:
      "Celebrate member birthdays with announcements and a birthday role.",
    icon: "cake",
    defaultEnabled: true,
    commands: ["birthday"],
    settings: "birthdays",
    requirements: [
      "Send Messages for announcements",
      "Manage Roles for birthday roles",
    ],
  },
  "welcome-dms": {
    name: "Welcome DMs",
    description: "Send a private welcome message to new members.",
    icon: "mail",
    defaultEnabled: false,
    settings: "welcome-dms",
    requirements: ["New members must accept DMs from server members"],
  },
  "boost-thanks": {
    name: "Boost thanks",
    description:
      "Thank members in a channel when they start boosting this server.",
    icon: "sparkles",
    defaultEnabled: false,
    settings: "boost-thanks",
    requirements: ["Send Messages in the announcement channel"],
  },
  "sticky-messages": {
    name: "Sticky messages",
    description: "Repost a message at the bottom of an active channel.",
    icon: "pin",
    defaultEnabled: false,
    settings: "sticky-messages",
    requirements: ["View Channel and Send Messages in each configured channel"],
  },
  welcome: {
    name: "Welcome messages",
    description: "Welcome new members in configured channels.",
    icon: "hand",
    defaultEnabled: true,
    settings: "welcome-leave",
  },
  leave: {
    name: "Leave messages",
    description: "Send a farewell when members leave.",
    icon: "door",
    defaultEnabled: true,
    settings: "welcome-leave",
  },
  "server-logs": {
    name: "Server Logs",
    description: "Post selected server activity to configured log channels.",
    icon: "scroll",
    defaultEnabled: true,
    settings: "logs",
  },
  analytics: {
    name: "Analytics",
    description: "Collect server activity for dashboard analytics.",
    icon: "chart",
    defaultEnabled: true,
    settings: "general",
  },
  showcase: {
    name: "Showcase",
    description: "Publish this server in Samy’s public directory.",
    icon: "store",
    defaultEnabled: false,
    settings: "showcase",
  },
  confessions: {
    name: "Confessions",
    description: "Accept anonymous confessions and configure moderator review.",
    icon: "message-lock",
    defaultEnabled: false,
    settings: "confessions",
    adminOnly: true,
  },
  reports: {
    name: "Message Reports",
    description: "Let members report messages to moderators.",
    icon: "report",
    defaultEnabled: false,
    settings: "reports",
    adminOnly: true,
  },
};

export const moduleIds = Object.keys(modules) as ModuleId[];

export function moduleForCommand(name: string, category: CommandCategory) {
  return (
    moduleIds.find((id) => modules[id].commands?.includes(name)) ??
    moduleIds.find((id) => modules[id].commandCategory === category)
  );
}

export function moduleForComponent(feature: string) {
  return moduleIds.find((id) => modules[id].components?.includes(feature));
}

export function moduleDependencies(
  id: ModuleId,
  visited = new Set<ModuleId>(),
) {
  const dependencies = new Set<ModuleId>();
  for (const dependency of modules[id].dependencies ?? []) {
    if (
      !Object.hasOwn(modules, dependency) ||
      id === dependency ||
      visited.has(dependency)
    ) {
      throw new Error(
        `Invalid module dependency: ${id} requires ${dependency}`,
      );
    }
    for (const nested of moduleDependencies(
      dependency,
      new Set([...visited, id]),
    )) {
      dependencies.add(nested);
    }
    dependencies.add(dependency);
  }
  return dependencies;
}
