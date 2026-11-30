export const DEFAULTS = {
  logs: null,
  staff: null,
  prefix: "?",
  dm: true,
  appeal: null,
  colour: "#d4a24c",
  automod: true,
  invites: true,
  links: false,
  linkallow: "tenor.com,giphy.com",
  spam: 6,
  spamwindow: 8,
  mentions: 6,
  caps: 70,
  emojis: 10,
  duplicates: true,
  exemptchannels: null,
  exemptroles: null,
  warnthreshold: 3,
  warnaction: "timeout",
  warntimeout: 60,
  warndecay: 30,
  antinuke: true,
  nukethreshold: 5,
  nukewindow: 60,
  trusted: null,
  raid: false,
  raidauto: false,
  raidjoins: 8,
  raidwindow: 20,
  minage: 7,
};

export const SETTINGS = {
  logs: { type: "channel", description: "where every action is posted, with its case number" },
  prefix: {
    type: "string",
    max: 3,
    description: "what starts a plain-text command, like ?ban, up to three characters",
  },
  staff: { type: "role", description: "a second role that can use the moderation commands" },
  dm: { type: "boolean", description: "message the person when something is done to them" },
  appeal: { type: "string", max: 200, description: "where to send people to appeal, shown in that message" },
  colour: { type: "string", max: 7, description: "the colour on log embeds, hex like #d4a24c" },
  automod: { type: "boolean", description: "the whole automod layer, off leaves every filter off" },
  invites: { type: "boolean", description: "delete messages that contain a server invite" },
  links: { type: "boolean", description: "delete messages that contain a link" },
  linkallow: {
    type: "string",
    max: 300,
    description: "domains allowed through the link filter, comma separated",
  },
  spam: {
    type: "integer",
    min: 0,
    max: 20,
    unit: "messages",
    description: "messages inside the window that count as spam, 0 is off",
  },
  spamwindow: {
    type: "integer",
    min: 2,
    max: 60,
    unit: "seconds",
    description: "how long the window for that count is",
  },
  mentions: {
    type: "integer",
    min: 0,
    max: 25,
    unit: "mentions",
    description: "mentions in one message before it is removed, 0 is off",
  },
  caps: {
    type: "integer",
    min: 0,
    max: 100,
    unit: "%",
    description: "how much of a message has to be capitals, 0 is off",
  },
  emojis: {
    type: "integer",
    min: 0,
    max: 50,
    unit: "emojis",
    description: "emojis in one message before it is removed, 0 is off",
  },
  duplicates: { type: "boolean", description: "delete the same message sent three times in a row" },
  exemptchannels: {
    type: "channels",
    max: 25,
    length: 600,
    description: "channels automod leaves alone, mentioned or by id, separated by spaces",
  },
  exemptroles: {
    type: "roles",
    max: 25,
    length: 600,
    description: "roles automod leaves alone, mentioned or by id, separated by spaces",
  },
  warnthreshold: {
    type: "integer",
    min: 0,
    max: 20,
    unit: "warnings",
    description: "how many active warnings trigger the action below, 0 is off",
  },
  warnaction: {
    type: "choice",
    choices: ["timeout", "kick", "ban", "none"],
    description: "what happens when somebody reaches that many warnings",
  },
  warntimeout: {
    type: "integer",
    min: 1,
    max: 10_080,
    unit: "minutes",
    description: "how long the timeout for reaching them lasts",
  },
  warndecay: {
    type: "integer",
    min: 0,
    max: 365,
    unit: "days",
    description: "how long a warning counts toward the threshold, 0 means forever",
  },
  antinuke: {
    type: "boolean",
    description: "watch the audit log and strip whoever deletes things in bulk",
  },
  nukethreshold: {
    type: "integer",
    min: 0,
    max: 20,
    unit: "actions",
    description: "channel or role deletes, or bans, that trip it, 0 is off",
  },
  nukewindow: {
    type: "integer",
    min: 10,
    max: 300,
    unit: "seconds",
    description: "how long the actions are counted over",
  },
  trusted: {
    type: "role",
    description: "a role anti-nuke never counts, for people who clean up on purpose",
  },
  raid: { type: "boolean", description: "kick new accounts until you turn it off again" },
  raidauto: {
    type: "boolean",
    description: "turn the raid guard on by itself when a burst of accounts joins",
  },
  raidjoins: {
    type: "integer",
    min: 3,
    max: 100,
    unit: "joins",
    description: "joins inside the window that count as a raid",
  },
  raidwindow: {
    type: "integer",
    min: 5,
    max: 300,
    unit: "seconds",
    description: "how long those joins are counted over",
  },
  minage: {
    type: "integer",
    min: 1,
    max: 90,
    unit: "days",
    description: "how old an account has to be while raid mode is on",
  },
};

const HEX = /^#[0-9a-f]{6}$/i;

export function parse(name, raw) {
  const setting = SETTINGS[name];
  if (!setting) return { error: "there is no setting by that name" };

  if (setting.type === "boolean") return { value: Boolean(raw) };

  if (setting.type === "choice") {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!setting.choices.includes(value)) {
      return { error: `pick one of ${setting.choices.join(", ")}` };
    }
    return { value };
  }

  if (setting.type === "integer") {
    const number = Number(raw);
    if (!Number.isFinite(number)) return { error: "that has to be a whole number" };
    return { value: Math.min(setting.max, Math.max(setting.min, Math.round(number))) };
  }

  if (setting.type === "string") {
    const text = String(raw ?? "").trim();
    if (!text) return { error: "that cannot be empty" };
    if (text.length > setting.max) return { error: `keep it to ${setting.max} characters or fewer` };

    if (name === "colour") {
      const colour = text.startsWith("#") ? text : `#${text}`;
      if (!HEX.test(colour)) return { error: "use a hex colour like #d4a24c" };
      return { value: colour.toLowerCase() };
    }

    if (name === "appeal" && !/^https?:\/\/\S+$/i.test(text)) {
      return { error: "that has to start with http:// or https://" };
    }

    if (name === "prefix" && /\s/.test(text)) {
      return { error: "a prefix cannot contain a space" };
    }

    if (name === "linkallow") {
      const domains = text
        .split(",")
        .map((domain) => domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
        .filter(Boolean);

      if (!domains.length) return { error: "give at least one domain" };
      return { value: domains.join(",") };
    }

    return { value: text };
  }

  if (setting.type === "channels" || setting.type === "roles") {
    const text = String(raw ?? "");
    const ids = text
      .split(/[\s,]+/)
      .map((token) => token.replace(/[<#@&!>]/g, ""))
      .filter((token) => /^\d{5,25}$/.test(token));

    if (!ids.length) {
      return { error: setting.type === "channels" ? "mention at least one channel" : "mention at least one role" };
    }

    const unique = [...new Set(ids)];
    if (unique.length > setting.max) return { error: `keep it to ${setting.max} of them` };
    return { value: unique.join(",") };
  }

  const id = typeof raw === "string" ? raw.trim() : raw?.id;
  if (!id) return { error: "there is nothing to save" };
  return { value: String(id) };
}

export function colourOf(settings) {
  return Number.parseInt(String(settings.colour ?? DEFAULTS.colour).slice(1), 16);
}

export function idList(value) {
  return String(value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function allowedHosts(settings) {
  return String(settings.linkallow ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}
