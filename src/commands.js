import {
  AttachmentBuilder,
  EmbedBuilder,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";

import {
  buildEmbed,
  dmBody,
  escalationAction,
  historyLines,
  labelOf,
} from "./cases.js";
import { diagnose, renderDiagnosis } from "./doctor.js";
import { csvOf, exportOf } from "./export.js";
import {
  BAN_MAX,
  TIMEOUT_MAX,
  TIMEOUT_MIN,
  expiry,
  formatDuration,
  parseDuration,
} from "./duration.js";
import { about, canBanId, refusal } from "./hierarchy.js";
import { createLogger } from "./logger.js";
import { buildFilter, clampCount, matches, summary, tooOld } from "./purge.js";
import { SETTINGS, colourOf, idList, parse } from "./settings.js";

const log = createLogger("commands");

const MOD = PermissionFlagsBits;
const CLEARABLE = new Set([
  "logs",
  "staff",
  "appeal",
  "colour",
  "linkallow",
  "trusted",
  "exemptchannels",
  "exemptroles",
]);
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });
const staff = (builder) => builder.setDefaultMemberPermissions(MOD.ModerateMembers);

export function isModerator(interaction, settings) {
  if (interaction.memberPermissions?.has(MOD.ModerateMembers)) return true;
  if (!settings.staff) return false;
  return Boolean(interaction.member?.roles?.cache?.has(settings.staff));
}

const AUTOMOD_SETTINGS = new Set([
  "automod",
  "invites",
  "links",
  "linkallow",
  "spam",
  "spamwindow",
  "mentions",
  "caps",
  "emojis",
  "duplicates",
  "exemptchannels",
  "exemptroles",
]);

function settingsCommand({ name, description, names }) {
  const builder = new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setDefaultMemberPermissions(MOD.ManageGuild);

  for (const settingName of names) {
    const setting = SETTINGS[settingName];

    builder.addSubcommand((subcommand) => {
      subcommand.setName(settingName).setDescription(setting.description);

      if (setting.type === "channel") {
        subcommand.addChannelOption((option) =>
          option.setName("value").setDescription(setting.description).setRequired(false),
        );
      }
      if (setting.type === "role") {
        subcommand.addRoleOption((option) =>
          option.setName("value").setDescription(setting.description).setRequired(false),
        );
      }
      if (setting.type === "integer") {
        subcommand.addIntegerOption((option) =>
          option
            .setName("value")
            .setDescription(setting.description)
            .setMinValue(setting.min)
            .setMaxValue(setting.max)
            .setRequired(false),
        );
      }
      if (setting.type === "boolean") {
        subcommand.addBooleanOption((option) =>
          option.setName("value").setDescription(setting.description).setRequired(false),
        );
      }
      if (setting.type === "string") {
        subcommand.addStringOption((option) =>
          option.setName("value").setDescription(setting.description).setMaxLength(setting.max).setRequired(false),
        );
      }
      if (setting.type === "channels" || setting.type === "roles") {
        subcommand.addStringOption((option) =>
          option
            .setName("value")
            .setDescription(setting.description)
            .setMaxLength(setting.length ?? 600)
            .setRequired(false),
        );
      }
      if (setting.type === "choice") {
        subcommand.addStringOption((option) =>
          option
            .setName("value")
            .setDescription(setting.description)
            .addChoices(...setting.choices.map((choice) => ({ name: choice, value: choice })))
            .setRequired(false),
        );
      }

      return subcommand;
    });
  }

  return builder;
}

function configCommand() {
  return settingsCommand({
    name: "config",
    description: "how beadle behaves in this server",
    names: Object.keys(SETTINGS).filter((name) => !AUTOMOD_SETTINGS.has(name)),
  });
}

function automodCommand() {
  return settingsCommand({
    name: "automod",
    description: "the filters, and the channels and roles they leave alone",
    names: Object.keys(SETTINGS).filter((name) => AUTOMOD_SETTINGS.has(name)),
  });
}

const reasonOption = (option) =>
  option.setName("reason").setDescription("shown to them and kept on the case").setMaxLength(400).setRequired(false);

export const commands = [
  staff(
    new SlashCommandBuilder()
      .setName("ban")
      .setDescription("ban someone, for a while or for good")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption((option) =>
        option
          .setName("duration")
          .setDescription(`how long, like 7d, 12h or 30m (up to ${formatDuration(BAN_MAX)})`)
          .setMinLength(2)
          .setMaxLength(20)
          .setRequired(false),
      )
      .addIntegerOption((option) =>
        option
          .setName("delete")
          .setDescription("how much of their recent history to remove with them")
          .addChoices(
            { name: "nothing", value: 0 },
            { name: "last hour", value: 3_600 },
            { name: "last 6 hours", value: 21_600 },
            { name: "last day", value: 86_400 },
            { name: "last 3 days", value: 259_200 },
            { name: "last week", value: 604_800 },
          )
          .setRequired(false),
      )
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("unban")
      .setDescription("lift a ban, including one of beadle's own")
      .addStringOption((option) =>
        option.setName("user").setDescription("their id, or name#0000").setRequired(true),
      )
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("kick")
      .setDescription("remove someone without banning them")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("softban")
      .setDescription("ban and immediately unban, which clears a week of their messages")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("timeout")
      .setDescription("mute someone for a while")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption((option) =>
        option
          .setName("duration")
          .setDescription("like 10m, 2h or 7d (up to 28d)")
          .setMinLength(2)
          .setMaxLength(20)
          .setRequired(true),
      )
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("untimeout")
      .setDescription("lift someone's mute")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("warn")
      .setDescription("warn someone; enough of these trigger the action set in /config")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("warnings")
      .setDescription("what someone is carrying, and how close that is to the line")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true)),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("delwarn")
      .setDescription("remove one warning by its case number")
      .addIntegerOption((option) =>
        option.setName("number").setDescription("the case number").setMinValue(1).setRequired(true),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("note")
      .setDescription("write a note on someone nobody but staff can see")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption((option) =>
        option.setName("note").setDescription("what to remember").setMaxLength(400).setRequired(true),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("history")
      .setDescription("every case someone has, newest first")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true)),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("case")
      .setDescription("look at one case in full")
      .addIntegerOption((option) =>
        option.setName("number").setDescription("the case number").setMinValue(1).setRequired(true),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("reason")
      .setDescription("rewrite the reason on a case")
      .addIntegerOption((option) =>
        option.setName("number").setDescription("the case number").setMinValue(1).setRequired(true),
      )
      .addStringOption((option) =>
        option.setName("reason").setDescription("what it should say").setMaxLength(400).setRequired(true),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("deletecase")
      .setDescription("strike a case from the record, keeping the number")
      .addIntegerOption((option) =>
        option.setName("number").setDescription("the case number").setMinValue(1).setRequired(true),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("purge")
      .setDescription("clear messages by count, person or text")
      .addIntegerOption((option) =>
        option.setName("count").setDescription("how many to look through, up to 500").setMinValue(1).setMaxValue(500).setRequired(true),
      )
      .addUserOption((option) => option.setName("user").setDescription("only theirs").setRequired(false))
      .addBooleanOption((option) =>
        option.setName("bots").setDescription("only messages from bots").setRequired(false),
      )
      .addStringOption((option) =>
        option.setName("contains").setDescription("only ones with this text").setMaxLength(100).setRequired(false),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("slowmode")
      .setDescription("set how often people can talk in a channel")
      .addIntegerOption((option) =>
        option
          .setName("seconds")
          .setDescription("0 turns it off, 21600 is the most Discord allows")
          .setMinValue(0)
          .setMaxValue(21_600)
          .setRequired(true),
      )
      .addChannelOption((option) => option.setName("channel").setDescription("defaults to this one").setRequired(false)),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("lock")
      .setDescription("stop everyone without a permission from talking here")
      .addChannelOption((option) => option.setName("channel").setDescription("defaults to this one").setRequired(false))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("unlock")
      .setDescription("let people talk here again")
      .addChannelOption((option) => option.setName("channel").setDescription("defaults to this one").setRequired(false))
      .addStringOption(reasonOption),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("role")
      .setDescription("give someone a role, or take it away")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("add")
          .setDescription("give a role")
          .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
          .addRoleOption((option) => option.setName("role").setDescription("which").setRequired(true)),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("remove")
          .setDescription("take a role away")
          .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
          .addRoleOption((option) => option.setName("role").setDescription("which").setRequired(true)),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("nick")
      .setDescription("change or clear someone's nickname")
      .addUserOption((option) => option.setName("user").setDescription("who").setRequired(true))
      .addStringOption((option) =>
        option.setName("name").setDescription("leave blank to clear it").setMaxLength(32).setRequired(false),
      ),
  ),

  staff(
    new SlashCommandBuilder()
      .setName("modstats")
      .setDescription("how many cases someone has taken, or this server has")
      .addUserOption((option) => option.setName("user").setDescription("defaults to you").setRequired(false)),
  ),

  new SlashCommandBuilder()
    .setName("export")
    .setDescription("download this server's cases as json or csv")
    .setDefaultMemberPermissions(MOD.ManageGuild)
    .addStringOption((option) =>
      option
        .setName("format")
        .setDescription("json keeps everything, csv opens in a spreadsheet")
        .addChoices({ name: "json", value: "json" }, { name: "csv", value: "csv" })
        .setRequired(false),
    ),

  new SlashCommandBuilder()
    .setName("doctor")
    .setDescription("check this server's setup against what beadle needs")
    .setDefaultMemberPermissions(MOD.ManageGuild),

  new SlashCommandBuilder()
    .setName("help")
    .setDescription("what beadle can do, and the prefix in this server"),

  new SlashCommandBuilder().setName("about").setDescription("what beadle is, and where its code lives"),
  configCommand(),
  automodCommand(),
].map((command) => command.toJSON());

async function announce({ interaction, settings, record }) {
  const channel = settings.logs
    ? interaction.guild?.channels?.cache?.get(settings.logs)
    : null;

  if (!channel?.send) return;

  await channel
    .send({
      embeds: [buildEmbed(record, { guildName: interaction.guild?.name, extra: record.source === "automod" ? "Automod" : null })],
    })
    .catch((error) => log.warn("could not post to the log channel", error));
}

async function tell({ settings, user, record }) {
  if (!settings.dm || !user?.send) return;
  await user.send(dmBody(record, settings)).catch(() => {});
}

async function writeCase({
  interaction,
  store,
  settings,
  type,
  target = null,
  targetId = null,
  targetTag = null,
  reason = null,
  durationMs = 0,
  expiresAt = null,
  channelId = null,
  count = 0,
  source = "command",
}) {
  const record = store.addCase({
    guildId: interaction.guildId,
    guildName: interaction.guild?.name ?? null,
    type,
    targetId: targetId ?? target?.id ?? null,
    targetTag: targetTag ?? target?.tag ?? target?.username ?? null,
    actorId: interaction.user.id,
    actorTag: interaction.user.tag ?? interaction.user.username ?? null,
    reason: reason ? String(reason).trim().slice(0, 400) : null,
    durationMs: durationMs || 0,
    expiresAt: expiresAt ?? null,
    channelId,
    count,
    source,
  });

  await announce({ interaction, settings, record });
  if (type !== "note") await tell({ settings, user: target, record });

  return record;
}

const mention = (user) => `${user}`;

async function targetMember(interaction, user) {
  return interaction.guild.members.fetch(user.id).catch(() => null);
}

async function ban({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);
  const guild = interaction.guild;

  if (member) {
    const wrong = refusal({
      target: about(member),
      actor: about(interaction.member),
      me: about(guild.members.me),
      ownerId: guild.ownerId,
      verb: "ban",
    });
    if (wrong) return interaction.reply(ephemeral(wrong));
  } else {
    const wrong = canBanId({ targetId: user.id, ownerId: guild.ownerId, meId: guild.members.me.id });
    if (wrong) return interaction.reply(ephemeral(wrong));
  }

  let ms = 0;
  const raw = interaction.options.getString("duration");

  if (raw) {
    const parsed = parseDuration(raw, { max: BAN_MAX, min: 60_000 });
    if (parsed.error) return interaction.reply(ephemeral(parsed.error));
    ms = parsed.ms;
  }

  const reason = interaction.options.getString("reason");

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await guild.members.ban(user.id, {
      reason: `${interaction.user.tag}: ${reason ?? "no reason given"}`,
      deleteMessageSeconds: interaction.options.getInteger("delete") ?? 0,
    });
  } catch (error) {
    log.error("discord refused the ban", error);
    return interaction.editReply("Discord refused the ban. Their role is probably above mine, or I am missing Ban Members.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "ban",
    target: user,
    reason,
    durationMs: ms,
    expiresAt: ms ? expiry(ms) : null,
  });

  return interaction.editReply(
    `Banned ${mention(user)}. Case ${record.number}${ms ? `, lifts in ${formatDuration(ms)}` : ", permanent"}.`,
  );
}

async function unban({ interaction, store, settings }) {
  const input = interaction.options.getString("user", true).trim();
  const guild = interaction.guild;
  const id = input.replace(/[<@!>]/g, "");

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let user;
  try {
    await guild.members.unban(id, `${interaction.user.tag}: ${interaction.options.getString("reason") ?? "no reason given"}`);
    user = await interaction.client.users.fetch(id).catch(() => null);
  } catch (error) {
    log.warn("could not unban", error);
    return interaction.editReply("Discord would not lift that ban. Check the id, and that they are actually banned.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "unban",
    target: user,
    targetId: id,
    targetTag: user?.tag ?? input,
    reason: interaction.options.getString("reason"),
  });

  return interaction.editReply(`The ban on ${user ?? `\`${id}\``} is lifted. Case ${record.number}.`);
}

async function kick({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);

  if (!member) return interaction.reply(ephemeral("They are not in this server."));

  const wrong = refusal({
    target: about(member),
    actor: about(interaction.member),
    me: about(interaction.guild.members.me),
    ownerId: interaction.guild.ownerId,
    verb: "kick",
  });
  if (wrong) return interaction.reply(ephemeral(wrong));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await member.kick(`${interaction.user.tag}: ${interaction.options.getString("reason") ?? "no reason given"}`);
  } catch (error) {
    log.error("discord refused the kick", error);
    return interaction.editReply("Discord refused the kick. Check that I have Kick Members and a role above theirs.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "kick",
    target: user,
    reason: interaction.options.getString("reason"),
  });

  return interaction.editReply(`Kicked ${mention(user)}. Case ${record.number}.`);
}

async function softban({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);
  const guild = interaction.guild;

  if (member) {
    const wrong = refusal({
      target: about(member),
      actor: about(interaction.member),
      me: about(guild.members.me),
      ownerId: guild.ownerId,
      verb: "softban",
    });
    if (wrong) return interaction.reply(ephemeral(wrong));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const reason = interaction.options.getString("reason");

  try {
    await guild.members.ban(user.id, {
      reason: `softban by ${interaction.user.tag}: ${reason ?? "no reason given"}`,
      deleteMessageSeconds: 604_800,
    });
    await guild.members.unban(user.id, "softban: the ban was only to clear their messages");
  } catch (error) {
    log.error("discord refused the softban", error);
    return interaction.editReply("Discord refused the softban halfway through. Check the audit log before trying again.");
  }

  const record = await writeCase({ interaction, store, settings, type: "softban", target: user, reason });

  return interaction.editReply(`Softbanned ${mention(user)}. Case ${record.number}.`);
}

async function timeout({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);

  if (!member) return interaction.reply(ephemeral("They are not in this server."));

  const wrong = refusal({
    target: about(member),
    actor: about(interaction.member),
    me: about(interaction.guild.members.me),
    ownerId: interaction.guild.ownerId,
    verb: "time out",
  });
  if (wrong) return interaction.reply(ephemeral(wrong));

  const parsed = parseDuration(interaction.options.getString("duration", true), {
    max: TIMEOUT_MAX,
    min: TIMEOUT_MIN,
  });
  if (parsed.error) return interaction.reply(ephemeral(parsed.error));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await member.timeout(parsed.ms, `${interaction.user.tag}: ${interaction.options.getString("reason") ?? "no reason given"}`);
  } catch (error) {
    log.error("discord refused the timeout", error);
    return interaction.editReply("Discord refused the timeout. Check that I have Moderate Members.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "timeout",
    target: user,
    reason: interaction.options.getString("reason"),
    durationMs: parsed.ms,
    expiresAt: expiry(parsed.ms),
  });

  return interaction.editReply(`Muted ${mention(user)} for ${formatDuration(parsed.ms)}. Case ${record.number}.`);
}

async function untimeout({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);

  if (!member) return interaction.reply(ephemeral("They are not in this server."));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await member.timeout(null, `${interaction.user.tag}: ${interaction.options.getString("reason") ?? "no reason given"}`);
  } catch (error) {
    log.error("discord refused to lift the timeout", error);
    return interaction.editReply("Discord refused. Check that I have Moderate Members.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "untimeout",
    target: user,
    reason: interaction.options.getString("reason"),
  });

  return interaction.editReply(`The mute on ${mention(user)} is lifted. Case ${record.number}.`);
}

async function warn({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);

  if (member) {
    const wrong = refusal({
      target: about(member),
      actor: about(interaction.member),
      me: about(interaction.guild.members.me),
      ownerId: interaction.guild.ownerId,
      verb: "warn",
    });
    if (wrong) return interaction.reply(ephemeral(wrong));
  }

  const reason = interaction.options.getString("reason");

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "warn",
    target: user,
    reason: reason ?? "no reason given",
  });

  const active = store
    .warnings(interaction.guildId, user.id, { decayDays: settings.warndecay })
    .filter((entry) => !entry.escalated);
  const action = escalationAction({ active: active.length, threshold: settings.warnthreshold, action: settings.warnaction });

  if (!action) {
    return interaction.reply(
      `Warned ${mention(user)}. That is ${active.length}${
        settings.warnthreshold > 0 ? ` of ${settings.warnthreshold}` : ""
      }. Case ${record.number}.`,
    );
  }

  await interaction.reply(
    `Warned ${mention(user)}, which is ${active.length} and reaches the line. Case ${record.number}. Applying ${action} now.`,
  );

  await escalate({ interaction, store, settings, member, user, action });

  for (const entry of active) store.updateCase(interaction.guildId, entry.number, { escalated: true });
}

async function escalate({ interaction, store, settings, member, user, action }) {
  const reason = `${action} after ${settings.warnthreshold} warnings`;
  const guild = interaction.guild;

  try {
    if (action === "timeout" && member) {
      const ms = settings.warntimeout * 60_000;
      await member.timeout(ms, reason);
      const record = await writeCase({
        interaction,
        store,
        settings,
        type: "timeout",
        target: user,
        reason,
        durationMs: ms,
        expiresAt: expiry(ms),
        source: "escalation",
      });
      return interaction.followUp(ephemeral(`Timed out for ${formatDuration(ms)}. Case ${record.number}.`)).catch(() => {});
    }

    if (action === "kick" && member) {
      await member.kick(reason);
      const record = await writeCase({
        interaction,
        store,
        settings,
        type: "kick",
        target: user,
        reason,
        source: "escalation",
      });
      return interaction.followUp(ephemeral(`Kicked. Case ${record.number}.`)).catch(() => {});
    }

    if (action === "ban") {
      await guild.members.ban(user.id, { reason });
      const record = await writeCase({
        interaction,
        store,
        settings,
        type: "ban",
        target: user,
        reason,
        source: "escalation",
      });
      return interaction.followUp(ephemeral(`Banned. Case ${record.number}.`)).catch(() => {});
    }
  } catch (error) {
    log.error(`could not apply the ${action} after warnings`, error);
    return interaction
      .followUp(ephemeral(`The ${action} failed. Check my permissions and role position.`))
      .catch(() => {});
  }

  return interaction.followUp(ephemeral("That warning action is on, but there was nothing to apply.")).catch(() => {});
}

async function warnings({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const active = store
    .warnings(interaction.guildId, user.id, { decayDays: settings.warndecay })
    .filter((entry) => !entry.escalated);

  const embed = new EmbedBuilder()
    .setColor(colourOf(settings))
    .setTitle(`Warnings · ${user.tag ?? user.username}`)
    .setDescription(historyLines(active, 20))
    .setFooter({
      text:
        settings.warnthreshold > 0
          ? `${active.length} of ${settings.warnthreshold}, then ${settings.warnaction}${
              settings.warndecay > 0 ? ` · nothing over ${settings.warndecay} days counts` : ""
            }`
          : `${active.length} active, escalation is off`,
    });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function delwarn({ interaction, store }) {
  const number = interaction.options.getInteger("number", true);
  const record = store.case(interaction.guildId, number);

  if (!record) return interaction.reply(ephemeral(`There is no case ${number} here.`));
  if (record.type !== "warn") return interaction.reply(ephemeral(`Case ${number} is a ${labelOf(record.type).toLowerCase()}, not a warning.`));
  if (record.deleted) return interaction.reply(ephemeral(`Case ${number} is already off the record.`));

  store.updateCase(interaction.guildId, number, {
    deleted: true,
    deletedBy: interaction.user.id,
    deletedAt: Date.now(),
  });

  return interaction.reply(ephemeral(`Warning ${number} is off the record. The number is not reused.`));
}

async function note({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const text = interaction.options.getString("note", true);

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "note",
    target: user,
    reason: text,
  });

  return interaction.reply(ephemeral(`Noted on ${user.tag ?? user.username}. Case ${record.number}.`));
}

async function history({ interaction, store }) {
  const user = interaction.options.getUser("user", true);
  const records = store.casesForUser(interaction.guildId, user.id);

  const embed = new EmbedBuilder()
    .setColor(colourOf(store.settings(interaction.guildId)))
    .setTitle(`History · ${user.tag ?? user.username}`)
    .setDescription(records.length ? historyLines(records, 15) : "Nothing on record.")
    .setFooter({ text: `${records.length} case${records.length === 1 ? "" : "s"} in this server` });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function caseView({ interaction, store, settings }) {
  const number = interaction.options.getInteger("number", true);
  const record = store.case(interaction.guildId, number);

  if (!record) return interaction.reply(ephemeral(`There is no case ${number} here.`));

  const embed = buildEmbed(record, {
    guildName: interaction.guild?.name,
    colour: colourOf(settings),
    extra: record.deleted ? `Removed by <@${record.deletedBy}>.` : null,
  });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function help({ interaction, settings }) {
  const lines = commands.map(
    (command) => `\`/${command.name}\` ${command.description}`,
  );

  const embed = new EmbedBuilder()
    .setColor(colourOf(settings))
    .setTitle("beadle")
    .setDescription(lines.join("\n"))
    .setFooter({
      text: `prefix here: ${settings.prefix ?? "?"} · every command above works with it too`,
    });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function reason({ interaction, store }) {
  const number = interaction.options.getInteger("number", true);
  const text = interaction.options.getString("reason", true);
  const record = store.case(interaction.guildId, number);

  if (!record) return interaction.reply(ephemeral(`There is no case ${number} here.`));
  if (record.deleted) return interaction.reply(ephemeral(`Case ${number} is off the record, so its reason is frozen.`));

  store.updateCase(interaction.guildId, number, {
    reason: text.slice(0, 400),
    editedBy: interaction.user.id,
    editedAt: Date.now(),
  });

  return interaction.reply(ephemeral(`Case ${number} now says what you wrote.`));
}

async function deletecase({ interaction, store }) {
  const number = interaction.options.getInteger("number", true);
  const record = store.case(interaction.guildId, number);

  if (!record) return interaction.reply(ephemeral(`There is no case ${number} here.`));
  if (record.deleted) return interaction.reply(ephemeral(`Case ${number} is already off the record.`));

  store.updateCase(interaction.guildId, number, {
    deleted: true,
    deletedBy: interaction.user.id,
    deletedAt: Date.now(),
  });

  return interaction.reply(ephemeral(`Case ${number} is off the record. The number is not reused.`));
}

async function collect(channel, count, filter) {
  const found = [];
  let before;

  while (found.length < count) {
    const batch = await channel.messages.fetch({
      limit: Math.min(100, count - found.length),
      ...(before ? { before } : {}),
    });

    if (!batch.size) break;

    for (const message of batch.values()) {
      if (matches(message, filter)) found.push(message);
    }

    before = batch.last()?.id;
    if (!before) break;
  }

  return found;
}

async function purge({ interaction, store, settings }) {
  const count = interaction.options.getInteger("count", true);
  const filter = buildFilter({
    userId: interaction.options.getUser("user")?.id ?? null,
    contains: interaction.options.getString("contains"),
    bots: interaction.options.getBoolean("bots"),
  });

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channel = interaction.channel;
  if (!channel?.messages?.fetch) return interaction.editReply("I cannot read messages in this channel.");

  let found;
  try {
    found = await collect(channel, clampCount(count), filter);
  } catch (error) {
    log.error("could not fetch messages to purge", error);
    return interaction.editReply("Discord would not hand me that channel's history. Check Read Message History.");
  }

  const doomed = found.filter((message) => !tooOld(message));
  let removed = 0;

  for (let index = 0; index < doomed.length; index += 100) {
    const chunk = doomed.slice(index, index + 100);
    try {
      const gone = await channel.bulkDelete(chunk, true);
      removed += gone.size;
    } catch (error) {
      log.warn("a purge chunk failed", error);
    }
  }

  if (!removed) {
    return interaction.editReply("Nothing matched, or everything it matched is older than two weeks.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "purge",
    channelId: channel.id,
    count: removed,
    reason: summary(removed, filter),
  });

  return interaction.editReply(`${summary(removed, filter)} Case ${record.number}.`);
}

async function slowmode({ interaction, store, settings }) {
  const seconds = interaction.options.getInteger("seconds", true);
  const channel = interaction.options.getChannel("channel") ?? interaction.channel;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await channel.setRateLimitPerUser(seconds, `${interaction.user.tag}: slowmode`);
  } catch (error) {
    log.error("could not set slowmode", error);
    return interaction.editReply("Discord refused. Check that I have Manage Channels in that channel.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "slowmode",
    channelId: channel.id,
    reason: seconds ? `${seconds} seconds` : "slowmode turned off",
  });

  return interaction.editReply(
    seconds ? `Slowmode in ${channel} is ${seconds}s. Case ${record.number}.` : `Slowmode in ${channel} is off. Case ${record.number}.`,
  );
}

async function lockdown({ interaction, store, settings }, locked) {
  const channel = interaction.options.getChannel("channel") ?? interaction.channel;
  const reason = interaction.options.getString("reason");

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await channel.permissionOverwrites.edit(
      interaction.guild.roles.everyone,
      { SendMessages: locked ? false : null },
      { reason: `${interaction.user.tag}: ${locked ? "lock" : "unlock"}` },
    );
  } catch (error) {
    log.error("could not change the channel overwrite", error);
    return interaction.editReply("Discord refused. Check that I have Manage Channels in that channel.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: locked ? "lock" : "unlock",
    channelId: channel.id,
    reason,
  });

  return interaction.editReply(`${channel} is ${locked ? "locked" : "open again"}. Case ${record.number}.`);
}

async function roleChange({ interaction, store, settings, add }) {
  const user = interaction.options.getUser("user", true);
  const role = interaction.options.getRole("role", true);
  const member = await targetMember(interaction, user);

  if (!member) return interaction.reply(ephemeral("They are not in this server."));

  const wrong = refusal({
    target: about(member),
    actor: about(interaction.member),
    me: about(interaction.guild.members.me),
    ownerId: interaction.guild.ownerId,
    verb: add ? "give roles to" : "take roles from",
  });
  if (wrong) return interaction.reply(ephemeral(wrong));

  if (role.position >= interaction.guild.members.me.roles.highest.position) {
    return interaction.reply(ephemeral("That role sits at or above my highest one, so Discord would refuse."));
  }

  if (
    interaction.user.id !== interaction.guild.ownerId &&
    role.position >= interaction.member.roles.highest.position
  ) {
    return interaction.reply(ephemeral("That role sits at or above your highest one."));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (add) await member.roles.add(role, `${interaction.user.tag}: role add`);
    else await member.roles.remove(role, `${interaction.user.tag}: role remove`);
  } catch (error) {
    log.error("could not change roles", error);
    return interaction.editReply("Discord refused. Check Manage Roles and where my role sits.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "role",
    target: user,
    reason: `${add ? "added" : "removed"} ${role.name}`,
  });

  return interaction.editReply(
    `${add ? "Gave" : "Took"} ${role} ${add ? "to" : "from"} ${mention(user)}. Case ${record.number}.`,
  );
}

async function nick({ interaction, store, settings }) {
  const user = interaction.options.getUser("user", true);
  const member = await targetMember(interaction, user);

  if (!member) return interaction.reply(ephemeral("They are not in this server."));

  const wrong = refusal({
    target: about(member),
    actor: about(interaction.member),
    me: about(interaction.guild.members.me),
    ownerId: interaction.guild.ownerId,
    verb: "rename",
  });
  if (wrong) return interaction.reply(ephemeral(wrong));

  const name = interaction.options.getString("name")?.trim() || null;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await member.setNickname(name, `${interaction.user.tag}: nickname`);
  } catch (error) {
    log.error("could not change the nickname", error);
    return interaction.editReply("Discord refused. Check Manage Nicknames and where my role sits.");
  }

  const record = await writeCase({
    interaction,
    store,
    settings,
    type: "nick",
    target: user,
    reason: name ? `nickname set to ${name}` : "nickname cleared",
  });

  return interaction.editReply(
    name ? `${mention(user)} is now ${name}. Case ${record.number}.` : `${mention(user)}'s nickname is cleared. Case ${record.number}.`,
  );
}

async function modstats({ interaction, store }) {
  const user = interaction.options.getUser("user") ?? interaction.user;
  const taken = store.casesBy(interaction.guildId, user.id).filter((record) => record.source !== "automod");
  const counts = store.counts(interaction.guildId);

  const byType = {};
  for (const record of taken) byType[record.type] = (byType[record.type] ?? 0) + 1;

  const lines = Object.entries(byType)
    .map(([type, count]) => `${labelOf(type)}: **${count}**`)
    .join(" · ");

  const embed = new EmbedBuilder()
    .setColor(colourOf(store.settings(interaction.guildId)))
    .setTitle(`Cases · ${user.tag ?? user.username}`)
    .setDescription(lines || "No cases taken yet.")
    .setFooter({ text: `${counts.total} case${counts.total === 1 ? "" : "s"} in this server` });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

function describe(name, value) {
  const setting = SETTINGS[name];
  if (setting.type === "channel") return `<#${value}>`;
  if (setting.type === "role") return `<@&${value}>`;
  if (setting.type === "channels") return idList(value).map((id) => `<#${id}>`).join(", ");
  if (setting.type === "roles") return idList(value).map((id) => `<@&${id}>`).join(", ");
  if (setting.type === "boolean") return value ? "on" : "off";
  if (setting.type === "integer") return `${value}${setting.unit ? ` ${setting.unit}` : ""}`;
  return `\`${value}\``;
}

function readOption(interaction, setting) {
  if (setting.type === "channel") return interaction.options.getChannel("value")?.id ?? null;
  if (setting.type === "role") return interaction.options.getRole("value")?.id ?? null;
  if (setting.type === "boolean") return interaction.options.getBoolean("value");
  if (setting.type === "integer") return interaction.options.getInteger("value");
  return interaction.options.getString("value");
}

async function configure({ interaction, store }) {
  const name = interaction.options.getSubcommand();
  const setting = SETTINGS[name];
  if (!setting) return interaction.reply(ephemeral("There is no setting by that name any more."));

  const value = readOption(interaction, setting);

  if (value === null) {
    if (CLEARABLE.has(name)) {
      store.updateSettings(interaction.guildId, { [name]: null });
      return interaction.reply(ephemeral(`\`${name}\` is cleared.`));
    }
    return interaction.reply(ephemeral(`Give a value: \`/config ${name}\`.`));
  }

  const parsed = parse(name, value);
  if (parsed.error) return interaction.reply(ephemeral(parsed.error));

  store.updateSettings(interaction.guildId, { [name]: parsed.value });
  return interaction.reply(ephemeral(`\`${name}\` is now ${describe(name, parsed.value)}.`));
}

async function doctor({ interaction, store }) {
  const me = interaction.guild.members.me;

  const can = (permission) => {
    if (!me) return undefined;
    return me.permissions.has(MOD[permission]);
  };

  const rows = diagnose({
    settings: store.settings(interaction.guildId),
    hasChannel: (id) => interaction.guild.channels.cache.has(id),
    hasRole: (id) => interaction.guild.roles.cache.has(id),
    bot: { can, contentIntent: interaction.client.options.intents.has(GatewayIntentBits.MessageContent) },
  });

  return interaction.reply({ content: renderDiagnosis(rows), flags: MessageFlags.Ephemeral });
}

async function exportCases({ interaction, store, settings }) {
  const format = (interaction.options.getString("format") ?? "json").toLowerCase();
  const records = store.casesFor(interaction.guildId);

  const text =
    format === "csv"
      ? csvOf(records)
      : JSON.stringify(exportOf({ guildId: interaction.guildId, settings, records }), null, 2);

  const name = `beadle-${interaction.guildId}-${new Date().toISOString().slice(0, 10)}.${format}`;
  const file = new AttachmentBuilder(Buffer.from(text, "utf8"), { name });

  return interaction.reply({
    content: `${records.length} case${records.length === 1 ? "" : "s"} in ${name}.`,
    files: [file],
    flags: MessageFlags.Ephemeral,
  });
}

async function aboutCommand({ interaction, client }) {
  const guilds = client.guilds.cache.size;
  const uptime = formatDuration(Date.now() - client.readyTimestamp);

  const embed = new EmbedBuilder()
    .setColor(0xd4a24c)
    .setTitle("beadle")
    .setDescription(
      "A moderation bot that keeps its own records. Bans, kicks, timeouts, warnings, notes, cases, " +
        "a logger and an automod layer, all in one json file you can read.",
    )
    .addFields(
      { name: "Up", value: uptime, inline: true },
      { name: "Servers", value: String(guilds), inline: true },
      { name: "Source", value: "[github.com/izzv/beadle](https://github.com/izzv/beadle)", inline: false },
    )
    .setFooter({ text: "MIT · not affiliated with Discord" });

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

export const handlers = {
  ban,
  unban,
  kick,
  softban,
  timeout,
  untimeout,
  warn,
  warnings,
  delwarn,
  note,
  history,
  case: caseView,
  reason,
  deletecase,
  purge,
  slowmode,
  lock: (context) => lockdown(context, true),
  unlock: (context) => lockdown(context, false),
  role: (context) =>
    roleChange({ ...context, add: context.interaction.options.getSubcommand(true) === "add" }),
  nick,
  modstats,
  config: configure,
  automod: configure,
  export: exportCases,
  doctor,
  help,
  about: aboutCommand,
};

const judged = new Set([
  "ban",
  "unban",
  "kick",
  "softban",
  "timeout",
  "untimeout",
  "warn",
  "warnings",
  "delwarn",
  "note",
  "history",
  "case",
  "reason",
  "deletecase",
  "purge",
  "slowmode",
  "lock",
  "unlock",
  "role",
  "nick",
  "modstats",
]);

export async function handleCommand(interaction, context) {
  const handler = handlers[interaction.commandName];
  if (!handler) return interaction.reply(ephemeral("That command is not registered here any more."));

  if (!interaction.inGuild()) {
    return interaction.reply(ephemeral("beadle only works inside a server."));
  }

  const settings = context.store.settings(interaction.guildId);

  if (
    ["config", "automod", "doctor", "export"].includes(interaction.commandName) &&
    !interaction.memberPermissions?.has(MOD.ManageGuild)
  ) {
    return interaction.reply(ephemeral("You need Manage Server for that."));
  }

  if (judged.has(interaction.commandName) && !isModerator(interaction, settings)) {
    return interaction.reply(
      ephemeral("You need Moderate Members for that, or the staff role this server set with `/config staff`."),
    );
  }

  return handler({ ...context, interaction, settings });
}

export { writeCase, announce, tell };
