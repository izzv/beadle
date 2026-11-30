const MENTION_USER = /^<@!?(\d+)>$/;
const MENTION_CHANNEL = /^<#(\d+)>$/;
const MENTION_ROLE = /^<@&(\d+)>$/;
const SNOWFLAKE = /^\d{5,25}$/;

const OPTION_STRING = 3;
const OPTION_INTEGER = 4;
const OPTION_BOOLEAN = 5;
const OPTION_USER = 6;
const OPTION_CHANNEL = 7;
const OPTION_ROLE = 8;
const OPTION_SUBCOMMAND = 1;

const TRUTHY = ["on", "yes", "true", "1"];
const FALSY = ["off", "no", "false", "0"];

export function splitTokens(text) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;

  while ((match = pattern.exec(String(text ?? ""))) !== null) {
    tokens.push({ value: match[1] ?? match[2] ?? match[3], quoted: match[3] === undefined });
  }

  return tokens;
}

function idFrom(token, pattern) {
  const text = String(token ?? "").trim();
  const mention = text.match(pattern);
  if (mention) return mention[1];
  if (SNOWFLAKE.test(text)) return text;
  return null;
}

function readOne(option, token) {
  if (option.type === OPTION_INTEGER) {
    const number = Number(token);
    if (!Number.isInteger(number)) return { error: "has to be a whole number" };
    if (option.min_value !== undefined && number < option.min_value) {
      return { error: `cannot be under ${option.min_value}` };
    }
    if (option.max_value !== undefined && number > option.max_value) {
      return { error: `cannot be over ${option.max_value}` };
    }
    return { value: number };
  }

  if (option.type === OPTION_BOOLEAN) {
    const word = String(token).toLowerCase();
    if (TRUTHY.includes(word)) return { value: true };
    if (FALSY.includes(word)) return { value: false };
    return { error: "has to be on or off" };
  }

  if (option.type === OPTION_USER) {
    const id = idFrom(token, MENTION_USER);
    return id ? { value: id } : { error: "mention them or give their id" };
  }

  if (option.type === OPTION_CHANNEL) {
    const id = idFrom(token, MENTION_CHANNEL);
    return id ? { value: id } : { error: "mention the channel or give its id" };
  }

  if (option.type === OPTION_ROLE) {
    const id = idFrom(token, MENTION_ROLE);
    return id ? { value: id } : { error: "mention the role or give its id" };
  }

  return { value: String(token) };
}

export function parseArguments(options, tokens) {
  const values = {};

  for (let position = 0; position < options.length; position += 1) {
    const option = options[position];

    if (!tokens.length) {
      if (option.required) return { error: `${option.name} is missing` };
      continue;
    }

    const last = position === options.length - 1;
    if (option.type === OPTION_STRING && last && !tokens[0].quoted) {
      values[option.name] = tokens.map((token) => token.value).join(" ");
      return { values };
    }

    const token = tokens.shift();
    const parsed = readOne(option, token.value);
    if (parsed.error) return { error: `${option.name}: ${parsed.error}` };
    values[option.name] = parsed.value;
  }

  if (tokens.length) {
    return { error: `there is more after the last argument: ${tokens.map((token) => token.value).join(" ")}` };
  }

  return { values };
}

export function parsePrefix(payloads, content, { prefix = "?", botId = null } = {}) {
  const text = String(content ?? "").trim();
  if (!text) return null;

  let rest = null;

  if (prefix && text.startsWith(prefix)) {
    rest = text.slice(prefix.length).trim();
  } else if (botId) {
    const mention = new RegExp(`^<@!?${botId}>\\s*`);
    if (mention.test(text)) rest = text.replace(mention, "").trim();
  }

  if (!rest) return null;

  const tokens = splitTokens(rest);
  const nameToken = tokens.shift();
  if (!nameToken) return null;

  const name = nameToken.value.toLowerCase();
  const payload = payloads.find((command) => command.name === name);
  if (!payload) return { name: null, error: `there is no command called \`${nameToken.value}\`` };

  let subcommand = null;
  let options = payload.options ?? [];

  if (options.some((option) => option.type === OPTION_SUBCOMMAND)) {
    const picked = tokens.shift();
    const match = picked
      ? options.find((option) => option.type === OPTION_SUBCOMMAND && option.name === picked.value.toLowerCase())
      : null;

    if (!match) {
      const names = options.map((option) => option.name).join(", ");
      return { name, error: `${name} needs one of: ${names}` };
    }

    subcommand = match.name;
    options = match.options ?? [];
  }

  const parsed = parseArguments(options, tokens);
  if (parsed.error) return { name, subcommand, error: parsed.error };

  return { name, subcommand, options: parsed.values };
}

export function specOf(payload, subcommand) {
  const sub = (payload.options ?? []).find(
    (option) => option.type === OPTION_SUBCOMMAND && option.name === subcommand,
  );
  return sub ? (sub.options ?? []) : (payload.options ?? []);
}

export async function resolveOptions(payload, parsed, { guild, client }) {
  const options = new Map();

  for (const option of specOf(payload, parsed.subcommand)) {
    const raw = parsed.options?.[option.name];
    if (raw === undefined) continue;

    if (option.type === OPTION_USER) {
      const member = await guild.members.fetch(raw).catch(() => null);
      const user = member?.user ?? (await client.users.fetch(raw).catch(() => null));
      if (!user) return { error: `I cannot find \`${raw}\`, so nothing was done.` };
      options.set(option.name, user);
      continue;
    }

    if (option.type === OPTION_CHANNEL) {
      const channel = guild.channels.cache.get(raw);
      if (!channel) return { error: `I cannot see <#${raw}>, so nothing was done.` };
      options.set(option.name, channel);
      continue;
    }

    if (option.type === OPTION_ROLE) {
      const role = guild.roles.cache.get(raw);
      if (!role) return { error: `I cannot find <@&${raw}>, so nothing was done.` };
      options.set(option.name, role);
      continue;
    }

    options.set(option.name, raw);
  }

  return { options };
}

export function cleanPayload(payload) {
  if (typeof payload === "string") return { content: payload };
  if (!payload || typeof payload !== "object") return { content: String(payload ?? "") };

  const { flags, ...rest } = payload;
  return rest;
}

export function createAdapter({ message, parsed, options = new Map(), client }) {
  let placeholder = null;
  let replied = false;

  const pick = (name, required = false) => {
    const value = options.get(name) ?? null;
    if (!value && required) throw new Error(`the ${name} argument is missing`);
    return value;
  };

  return {
    commandName: parsed.name,
    guildId: message.guildId,
    guild: message.guild,
    channel: message.channel,
    channelId: message.channelId,
    user: message.author,
    member: message.member,
    memberPermissions: message.member?.permissions ?? null,
    client,
    get deferred() {
      return Boolean(placeholder);
    },
    get replied() {
      return replied;
    },
    inGuild: () => Boolean(message.guild),
    isChatInputCommand: () => true,
    options: {
      getSubcommand: () => parsed.subcommand,
      getUser: (name, required) => pick(name, required),
      getString: (name, required) => pick(name, required),
      getInteger: (name, required) => pick(name, required),
      getBoolean: (name, required) => pick(name, required),
      getChannel: (name, required) => pick(name, required),
      getRole: (name, required) => pick(name, required),
    },
    reply: async (payload) => {
      replied = true;
      return message.reply(cleanPayload(payload));
    },
    deferReply: async () => {
      placeholder = await message.reply({ content: "on it…" });
      return placeholder;
    },
    editReply: async (payload) => {
      replied = true;
      if (placeholder) return placeholder.edit(cleanPayload(payload));
      return message.reply(cleanPayload(payload));
    },
    followUp: async (payload) => message.channel.send(cleanPayload(payload)),
  };
}
