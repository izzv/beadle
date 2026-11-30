import { idList } from "./settings.js";

const INVITE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/[a-z0-9-]+/i;
const LINK = /https?:\/\/[^\s<>()]+/gi;
const CUSTOM_EMOJI = /<a?:[a-z0-9_]+:\d+>/gi;

export function hostsIn(text) {
  const hosts = [];
  for (const match of String(text ?? "").matchAll(LINK)) {
    try {
      hosts.push(new URL(match[0]).hostname.toLowerCase().replace(/^www\./, ""));
    } catch {
      continue;
    }
  }
  return hosts;
}

export function hasInvite(text) {
  return INVITE.test(String(text ?? ""));
}

export function hasDisallowedLink(text, allowed = []) {
  const hosts = hostsIn(text);
  if (!hosts.length) return false;

  return hosts.some(
    (host) => !allowed.some((domain) => host === domain || host.endsWith(`.${domain}`)),
  );
}

export function countEmojis(text) {
  const source = String(text ?? "");
  const custom = (source.match(CUSTOM_EMOJI) ?? []).length;
  const unicode = (
    source.match(
      /[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}\u{2b00}-\u{2bff}\u{1f000}-\u{1f0ff}]/gu,
    ) ?? []
  ).length;

  return custom + unicode;
}

export function capsRatio(text) {
  const letters = String(text ?? "").replace(/[^a-z]/gi, "");
  if (letters.length < 12) return 0;
  const capitals = letters.replace(/[^A-Z]/g, "").length;
  return capitals / letters.length;
}

export function mentionCount(message) {
  const users = message?.mentions?.users?.size ?? message?.mentions?.users?.length ?? 0;
  const roles = message?.mentions?.roles?.size ?? message?.mentions?.roles?.length ?? 0;
  return users + roles;
}

export function repeated(history, content) {
  const text = String(content ?? "").trim().toLowerCase();
  if (!text) return false;

  const recent = history.slice(-2).map((entry) => String(entry.content ?? "").trim().toLowerCase());
  return recent.length === 2 && recent.every((entry) => entry === text);
}

export function spamCount(history, settings, now = Date.now()) {
  const window = Number(settings.spamwindow) * 1_000;
  if (!Number.isFinite(window) || window <= 0) return 0;

  return history.filter((entry) => now - Number(entry.at) <= window).length;
}

export function exemptFromAutomod({ member = null, channelId = null, settings = null } = {}) {
  if (!settings) return false;

  const channels = idList(settings.exemptchannels);
  if (channelId && channels.includes(String(channelId))) return true;

  const roles = idList(settings.exemptroles);
  if (!roles.length) return false;

  return roles.some((id) => member?.roles?.cache?.has(id));
}

export function inspect({ content, message = null, history = [], settings, now = Date.now() }) {
  if (!settings?.automod) return null;

  const text = String(content ?? "");

  if (settings.invites && hasInvite(text)) {
    return { filter: "invites", reason: "posted a server invite" };
  }

  if (settings.links && hasDisallowedLink(text, String(settings.linkallow ?? "").split(","))) {
    return { filter: "links", reason: "posted a link that is not on the allowed list" };
  }

  if (settings.mentions > 0) {
    const mentions = mentionCount(message);
    if (mentions > settings.mentions) {
      return { filter: "mentions", reason: `mentioned ${mentions} people or roles at once` };
    }
  }

  if (settings.spam > 0) {
    const count = spamCount(history, settings, now);
    if (count + 1 >= settings.spam) {
      return { filter: "spam", reason: `${count + 1} messages in ${settings.spamwindow} seconds` };
    }
  }

  if (settings.duplicates && repeated(history, text)) {
    return { filter: "duplicates", reason: "sent the same message three times" };
  }

  if (settings.caps > 0) {
    const ratio = capsRatio(text);
    if (ratio * 100 >= settings.caps) {
      return { filter: "caps", reason: `${Math.round(ratio * 100)}% of it was capitals` };
    }
  }

  if (settings.emojis > 0) {
    const count = countEmojis(text);
    if (count > settings.emojis) {
      return { filter: "emojis", reason: `${count} emojis in one message` };
    }
  }

  return null;
}

export class Recorder {
  constructor({ window = 60_000, size = 12 } = {}) {
    this.window = window;
    this.size = size;
    this.entries = new Map();
  }

  remember(guildId, userId, content, now = Date.now()) {
    const key = `${guildId}:${userId}`;
    const list = this.entries.get(key) ?? [];
    list.push({ at: now, content: String(content ?? "").slice(0, 300) });

    const kept = list.filter((entry) => now - entry.at <= this.window).slice(-this.size);
    this.entries.set(key, kept);

    return kept.slice(0, -1);
  }

  forget(guildId, userId) {
    this.entries.delete(`${guildId}:${userId}`);
  }

  sweep(now = Date.now()) {
    for (const [key, list] of this.entries) {
      const kept = list.filter((entry) => now - entry.at <= this.window);
      if (kept.length) this.entries.set(key, kept);
      else this.entries.delete(key);
    }
  }
}
