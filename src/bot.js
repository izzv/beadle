import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";

import {
  NukeWatch,
  categoryOf,
  dangerousGrants,
  escalationReason,
  nukeReason,
  ownerNote,
  stripRefusal,
  trusted,
} from "./antinuke.js";
import { Recorder, exemptFromAutomod, inspect } from "./automod.js";
import { buildEmbed } from "./cases.js";
import { commands, handleCommand } from "./commands.js";
import { config, problems } from "./config.js";
import { createLogger } from "./logger.js";
import { createAdapter, parsePrefix, resolveOptions } from "./prefix.js";
import { JoinWatch, RAID_MINUTES, raidActive, raidAlert, raidReason } from "./raid.js";
import { Store } from "./store.js";

const log = createLogger("beadle");

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function watchConsole(onStop) {
  const stdin = process.stdin;
  if (!stdin?.on) return;

  try {
    stdin.setEncoding?.("utf8");
    const stopWord = /^\s*(?:stop|shutdown|quit|exit|end|close)\b/im;
    let carry = "";

    stdin.on("data", (chunk) => {
      const text = carry + String(chunk ?? "");
      carry = text.slice(-16);
      if (text.includes("\u0003") || stopWord.test(text)) onStop();
    });
    stdin.on("error", () => {});
    stdin.resume?.();
  } catch {
    return;
  }
}

async function logLine({ guild, settings, record, extra = null }) {
  const channel = settings.logs ? guild.channels.cache.get(settings.logs) : null;
  if (!channel?.send) return false;

  await channel
    .send({ embeds: [buildEmbed(record, { guildName: guild.name, extra })] })
    .catch(() => {});

  return true;
}

async function dmOwner({ guild, client, text }) {
  if (!guild.ownerId || !text) return false;

  const owner = await client.users.fetch(guild.ownerId).catch(() => null);
  if (!owner?.send) return false;

  return owner
    .send(text)
    .then(() => true)
    .catch((error) => {
      log.warn("could not message the owner about a burst of trouble", error);
      return false;
    });
}

function exempt(message, settings) {
  if (message.author.bot) return true;
  if (message.member?.permissions?.has(PermissionFlagsBits.ManageMessages)) return true;
  if (settings.staff && message.member?.roles?.cache?.has(settings.staff)) return true;

  return exemptFromAutomod({
    member: message.member,
    channelId: message.channelId,
    settings,
  });
}

async function punishAutomod({ message, context, settings, hit, record }) {
  const recent = context.store
    .casesForUser(message.guildId, message.author.id)
    .filter((entry) => entry.type === "automod" && Date.now() - entry.at < 3_600_000);

  if (recent.length < 5) return null;

  const member = message.member;
  if (!member?.moderatable) return null;

  const ms = 10 * 60_000;

  try {
    await member.timeout(ms, `automod: ${recent.length} removed messages in an hour`);
  } catch {
    return null;
  }

  const timed = context.store.addCase({
    guildId: message.guildId,
    guildName: message.guild.name,
    type: "timeout",
    targetId: message.author.id,
    targetTag: message.author.tag ?? message.author.username,
    actorId: context.client.user.id,
    actorTag: context.client.user.tag ?? "beadle",
    reason: `automod: ${recent.length} removed messages in an hour, last one was ${hit.reason}`,
    durationMs: ms,
    expiresAt: Date.now() + ms,
    channelId: message.channelId,
    source: "automod",
  });

  await logLine({ guild: message.guild, settings, record: timed });
  return timed;
}

async function onMessage(message, context) {
  if (!message.inGuild()) return;

  const settings = context.store.settings(message.guildId);
  if (!settings.automod || exempt(message, settings)) return;

  const history = context.recorder.remember(
    message.guildId,
    message.author.id,
    message.content,
  );

  const hit = inspect({ content: message.content, message, history, settings });
  if (!hit) return;

  const removed = await message.delete().catch(() => null);
  if (!removed) return;

  const record = context.store.addCase({
    guildId: message.guildId,
    guildName: message.guild.name,
    type: "automod",
    targetId: message.author.id,
    targetTag: message.author.tag ?? message.author.username,
    actorId: context.client.user.id,
    actorTag: context.client.user.tag ?? "beadle",
    reason: `${hit.reason} (${hit.filter})`,
    channelId: message.channelId,
    source: "automod",
  });

  await logLine({ guild: message.guild, settings, record });
  await punishAutomod({ message, context, settings, hit, record });
}

async function onPrefix(message, context, parsed) {
  if (parsed.error) return message.reply(parsed.error);

  const payload = commands.find((command) => command.name === parsed.name);
  if (!payload) return null;

  const resolved = await resolveOptions(payload, parsed, {
    guild: message.guild,
    client: context.client,
  });

  if (resolved.error) return message.reply(resolved.error);

  const adapter = createAdapter({
    message,
    parsed,
    options: resolved.options,
    client: context.client,
  });

  return handleCommand(adapter, context);
}

async function onAudit(entry, guild, context) {
  if (!guild) return;

  const settings = context.store.settings(guild.id);
  if (!settings.antinuke) return;

  const kind = categoryOf(entry.action);
  if (!kind) return;

  const grants = kind === "escalation" ? dangerousGrants(entry.changes) : [];
  if (kind === "escalation" && !grants.length) return;

  const actorId = entry.executorId;
  if (!actorId || actorId === context.client.user.id) return;

  const fetched = settings.trusted
    ? await guild.members.fetch(actorId).catch(() => null)
    : null;

  if (trusted({ roleId: settings.trusted, member: fetched })) return;

  const verdict =
    kind === "escalation"
      ? { count: grants.length, trigger: true }
      : context.watch.record(guild.id, actorId, kind, {
          threshold: settings.nukethreshold,
          windowMs: settings.nukewindow * 1_000,
        });

  if (kind !== "escalation" && verdict.count) {
    context.store.setWatchState(context.watch.snapshot());
  }

  if (!verdict.trigger) return;

  const reason =
    kind === "escalation"
      ? escalationReason({ grants, roleName: entry.target?.name ?? null })
      : nukeReason({ count: verdict.count, kind, windowSeconds: settings.nukewindow });

  const me = guild.members.me;
  const member = fetched ?? (await guild.members.fetch(actorId).catch(() => null));

  const refusal = member
    ? stripRefusal({
        actorId,
        ownerId: guild.ownerId,
        meId: context.client.user.id,
        canManageRoles: me?.permissions.has(PermissionFlagsBits.ManageRoles),
        mePosition: me?.roles.highest.position,
        targetPosition: member.roles.highest.position,
      })
    : "they are not in the server any more";

  let stripped = false;

  if (!refusal && member) {
    stripped = await member.roles
      .set([], `antinuke: ${reason}`)
      .then(() => true)
      .catch((error) => {
        log.error("could not strip a nuker's roles", error);
        return false;
      });
  }

  const record = context.store.addCase({
    guildId: guild.id,
    guildName: guild.name,
    type: kind === "escalation" ? "escalation" : "antinuke",
    targetId: actorId,
    targetTag: member?.user.tag ?? actorId,
    actorId: context.client.user.id,
    actorTag: context.client.user.tag ?? "beadle",
    reason,
    count: kind === "escalation" ? 0 : verdict.count,
    source: "antinuke",
  });

  log.warn(`${record.targetTag} tripped anti-nuke in ${guild.name}: ${record.reason}`);

  const extra = stripped
    ? "Their roles were stripped. Give back what they should have once you have looked."
    : `Their roles were not stripped: ${refusal ?? "the change failed"}.`;

  const logged = await logLine({ guild, settings, record, extra });

  if (!logged) {
    await dmOwner({
      guild,
      client: context.client,
      text: ownerNote({
        record,
        extra,
        headline: kind === "escalation" ? "a permission grant was caught" : "anti-nuke tripped",
      }),
    });
  }
}

async function onJoin(member, context) {
  const guild = member.guild;
  const settings = context.store.settings(guild.id);

  const burst = settings.raidauto
    ? context.raid.join(guild.id, {
        threshold: settings.raidjoins,
        windowMs: settings.raidwindow * 1_000,
      })
    : null;

  let raiding = raidActive({ settings, until: context.store.raidUntil(guild.id) });

  if (burst?.trigger && !raiding) {
    const until = Date.now() + RAID_MINUTES * 60_000;
    context.store.setRaidUntil(guild.id, until);
    raiding = true;

    const record = context.store.addCase({
      guildId: guild.id,
      guildName: guild.name,
      type: "raidmode",
      targetId: null,
      targetTag: null,
      actorId: context.client.user.id,
      actorTag: context.client.user.tag ?? "beadle",
      reason: raidReason({
        count: burst.count,
        windowSeconds: settings.raidwindow,
        until,
      }),
      count: burst.count,
      source: "raid",
    });

    log.warn(`${guild.name} is being joined in a burst, raid guard on for ${RAID_MINUTES} minutes`);

    const logged = await logLine({ guild, settings, record });

    if (!logged) {
      await dmOwner({
        guild,
        client: context.client,
        text: raidAlert({
          guildName: guild.name,
          count: burst.count,
          windowSeconds: settings.raidwindow,
          until,
        }),
      });
    }
  }

  if (!raiding) return;

  const ageDays = (Date.now() - member.user.createdTimestamp) / 86_400_000;
  if (ageDays >= settings.minage) return;

  const reason =
    `raid guard: the account is ${Math.max(0, Math.floor(ageDays))} days old, ` +
    `and this server wants ${settings.minage}`;

  await member
    .send(`You were removed from **${member.guild.name}** because your account is too new for it right now.`)
    .catch(() => {});

  try {
    await member.kick(reason);
  } catch (error) {
    log.warn(`could not kick a new account in ${member.guild.name}`, error);
    return;
  }

  const record = context.store.addCase({
    guildId: member.guild.id,
    guildName: member.guild.name,
    type: "raid",
    targetId: member.user.id,
    targetTag: member.user.tag ?? member.user.username,
    actorId: context.client.user.id,
    actorTag: context.client.user.tag ?? "beadle",
    reason,
    source: "raid",
  });

  await logLine({ guild: member.guild, settings, record });
}

async function sweep(context) {
  const due = context.store.dueBans();

  for (const record of due) {
    context.store.updateCase(record.guildId, record.number, { expired: true, expiredAt: Date.now() });

    const guild = context.client.guilds.cache.get(record.guildId);
    if (!guild) continue;

    try {
      await guild.members.unban(record.targetId, `temporary ban from case ${record.number} ran out`);
    } catch (error) {
      log.warn(`case ${record.number} was due, but the ban was already gone`, error);
    }

    const lifted = context.store.addCase({
      guildId: record.guildId,
      guildName: guild.name,
      type: "unban",
      targetId: record.targetId,
      targetTag: record.targetTag,
      actorId: context.client.user.id,
      actorTag: context.client.user.tag ?? "beadle",
      reason: `temporary ban from case ${record.number} ran out`,
      source: "expiry",
    });

    await logLine({ guild, settings: context.store.settings(record.guildId), record: lifted });
  }

  context.recorder.sweep();

  return due.length;
}

export async function start() {
  const env = config();
  const missing = problems(env);

  if (missing.length) {
    log.error(`missing ${missing.join(", ")} — copy .env.example to .env and fill it in`);
    return 1;
  }

  let store;
  try {
    store = new Store(env.dbFile, { automod: env.automod });
  } catch (error) {
    log.error(error?.message ?? String(error));
    return 1;
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.MessageContent,
    ],
  });

  const context = {
    client,
    store,
    env,
    recorder: new Recorder(),
    watch: new NukeWatch().restore(store.watchState()),
    raid: new JoinWatch(),
  };

  let stopping = false;

  const shutdown = async (why) => {
    if (stopping) return;
    stopping = true;
    log.info(`${why} received, closing down`);

    setTimeout(() => process.exit(0), 5_000).unref?.();

    try {
      store.close();
      await client.destroy();
    } catch (error) {
      log.warn("something did not let go on the way out", error);
    }

    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGHUP", () => void shutdown("SIGHUP"));
  watchConsole(() => void shutdown("console stop"));

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) return await handleCommand(interaction, context);
    } catch (error) {
      log.error(`interaction ${interaction.commandName} failed`, error);

      const reply = ephemeral("That did not work. The error is in the bot's log.");
      if (interaction.deferred || interaction.replied) await interaction.followUp(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
  });

  client.on(Events.MessageCreate, (message) => {
    if (!message.inGuild() || message.author.bot) return;

    const parsed = parsePrefix(commands, message.content, {
      prefix: store.settings(message.guildId).prefix,
      botId: client.user?.id,
    });

    if (parsed) {
      onPrefix(message, context, parsed).catch((error) => {
        log.error(`prefix command ${parsed.name ?? "?"} failed`, error);
        message
          .reply("That did not work. The error is in the bot's log.")
          .catch(() => {});
      });
      return;
    }

    onMessage(message, context).catch((error) => log.error("automod failed", error));
  });

  client.on(Events.GuildMemberAdd, (member) => {
    onJoin(member, context).catch((error) => log.error("raid guard failed", error));
  });

  client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => {
    onAudit(entry, guild, context).catch((error) => log.error("anti-nuke failed", error));
  });

  client.on(Events.Error, (error) => log.error("gateway error", error));
  client.on(Events.Warn, (message) => log.warn(message));

  await client.login(env.token);

  const timer = setInterval(() => {
    context.watch.sweep();
    context.raid.sweep();
    context.store.setWatchState(context.watch.snapshot());
    sweep(context).catch((error) => log.error("the sweep failed", error));
  }, env.sweepSeconds * 1_000);
  timer.unref?.();

  const lifted = await sweep(context).catch(() => 0);

  log.info(
    `up as ${client.user?.tag ?? "beadle"} · ${client.guilds.cache.size} server(s) · ` +
      `data in ${env.dbFile} · automod ${env.automod ? "on" : "off"}` +
      `${lifted ? ` · lifted ${lifted} ban${lifted === 1 ? "" : "s"}` : ""}`,
  );

  return new Promise(() => {});
}
