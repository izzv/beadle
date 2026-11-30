import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AuditLogEvent, PermissionFlagsBits } from "discord.js";

import {
  KIND_LABELS,
  NukeWatch,
  categoryOf,
  dangerousGrants,
  escalationReason,
  nukeReason,
  ownerAlert,
  ownerNote,
  stripRefusal,
  trusted,
} from "../src/antinuke.js";

import {
  Recorder,
  capsRatio,
  countEmojis,
  exemptFromAutomod,
  hasDisallowedLink,
  hasInvite,
  hostsIn,
  inspect,
  repeated,
} from "../src/automod.js";
import {
  buildEmbed,
  dmBody,
  durationOf,
  escalationAction,
  historyLines,
  labelOf,
} from "../src/cases.js";
import { start } from "../src/bot.js";
import { commands, handlers } from "../src/commands.js";
import { config, problems } from "../src/config.js";
import { diagnose, renderDiagnosis } from "../src/doctor.js";
import { csvCell, csvOf, exportOf } from "../src/export.js";
import {
  BAN_MAX,
  TIMEOUT_MAX,
  formatDuration,
  parseDuration,
  timeLeft,
} from "../src/duration.js";
import { about, canBanId, refusal } from "../src/hierarchy.js";
import {
  cleanPayload,
  createAdapter,
  parsePrefix,
  resolveOptions,
} from "../src/prefix.js";
import { buildFilter, clampCount, matches, summary, tooOld } from "../src/purge.js";
import {
  JoinWatch,
  RAID_MINUTES,
  raidActive,
  raidAlert,
  raidReason,
} from "../src/raid.js";
import { DEFAULTS, SETTINGS, allowedHosts, colourOf, parse } from "../src/settings.js";
import { Store, backupOf } from "../src/store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(here, "..", name), "utf8");

let passed = 0;
const failures = [];

async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL ${name}`);
  }
}

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), "beadle-"));

const settled = { ...DEFAULTS, automod: true };

const person = (id, position) => ({ id, position });

await check("lengths read the way people type them", () => {
  assert.equal(parseDuration("10m").ms, 600_000);
  assert.equal(parseDuration("2h").ms, 7_200_000);
  assert.equal(parseDuration("1d").ms, 86_400_000);
  assert.equal(parseDuration("1h30m").ms, 5_400_000);
  assert.equal(parseDuration("3 days").ms, 259_200_000);
  assert.equal(parseDuration("45 seconds").ms, 45_000);
  assert.equal(parseDuration("5").ms, 300_000, "a bare number is minutes");
  assert.equal(parseDuration("1.5h").ms, 5_400_000);
});

await check("lengths that are not lengths are refused", () => {
  for (const input of ["", "soon", "10x", "0", "0m", "-5m", "m"]) {
    assert.ok(parseDuration(input).error, `${JSON.stringify(input)} should not parse`);
  }

  assert.match(parseDuration("10m 5").error, /do not understand/);
  assert.match(parseDuration("10x").error, /no unit called x/);
});

await check("a length is checked against what its action allows", () => {
  const short = parseDuration("30s", { min: 60_000 });
  assert.match(short.error, /shortest/);

  const long = parseDuration("30d", { max: TIMEOUT_MAX });
  assert.match(long.error, /longest/);
  assert.match(long.error, /28d/);

  assert.equal(parseDuration("20d", { max: TIMEOUT_MAX }).ms, 20 * 86_400_000);
  assert.equal(parseDuration("300d", { max: BAN_MAX }).error, undefined, "a year is allowed for a ban");
  assert.match(parseDuration("400d", { max: BAN_MAX }).error, /longest/);
});

await check("a length is printed back in two parts at most", () => {
  assert.equal(formatDuration(90_000), "1m 30s");
  assert.equal(formatDuration(3_600_000), "1h");
  assert.equal(formatDuration(86_340_000), "23h 59m");
  assert.equal(formatDuration(28 * 86_400_000), "28d");
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(Number.NaN), "0s");
  assert.equal(formatDuration(999), "1s");
});

await check("a ban that has run out reads as lifted, not as a length", () => {
  const now = Date.now();
  assert.equal(timeLeft(now + 60_000, now), "1m");
  assert.equal(timeLeft(now - 1, now), null);
  assert.equal(timeLeft(null), null);

  assert.equal(durationOf({ durationMs: 60_000, expiresAt: now + 30_000 }), "30s");
  assert.equal(durationOf({ durationMs: 60_000 }), "1m");
  assert.equal(durationOf({}), null);
});

await check("nobody moderates themselves, the bot or the owner", () => {
  const me = person("bot", 90);
  const actor = person("mod", 50);
  const base = { actor, me, ownerId: "owner" };

  assert.match(refusal({ ...base, target: person("mod", 10) }), /yourself/);
  assert.match(refusal({ ...base, target: person("bot", 10) }), /that is me/);
  assert.match(refusal({ ...base, target: person("owner", 10) }), /owner/);
  assert.equal(refusal({ ...base, target: person("member", 10) }), null);
});

await check("a role at or above yours is out of reach, for the bot too", () => {
  const base = { actor: person("mod", 50), me: person("bot", 90), ownerId: "owner" };

  assert.match(refusal({ ...base, target: person("x", 50) }), /not below yours/);
  assert.match(refusal({ ...base, target: person("x", 80) }), /not below yours/);
  assert.match(
    refusal({ ...base, target: person("x", 90) }),
    /not below yours|not above theirs/,
    "equal to me is refused too",
  );
  assert.equal(refusal({ ...base, target: person("x", 40) }), null);

  assert.match(refusal({ ...base, target: person("owner2", 1), ownerId: "owner2" }), /owner/);
  assert.equal(
    refusal({ ...base, actor: person("owner", 0), target: person("x", 89) }),
    null,
    "the owner outranks everyone, including their own role position",
  );
});

await check("a ban on someone who left still respects the owner and me", () => {
  assert.match(canBanId({ targetId: "bot", ownerId: "owner", meId: "bot" }), /me/);
  assert.match(canBanId({ targetId: "owner", ownerId: "owner", meId: "bot" }), /owner/);
  assert.equal(canBanId({ targetId: "gone", ownerId: "owner", meId: "bot" }), null);
  assert.equal(about({ id: "x", roles: { highest: { position: 7 } } }).position, 7);
});

await check("every setting has a default and a parser that knows it", () => {
  for (const [name, setting] of Object.entries(SETTINGS)) {
    assert.ok(name in DEFAULTS, `${name} has no default`);
    assert.ok(
      ["channel", "role", "channels", "roles", "integer", "boolean", "string", "choice"].includes(
        setting.type,
      ),
      `${name} type`,
    );
    assert.ok(setting.description?.length > 10, `${name} needs a description`);

    if (setting.type === "integer") {
      assert.ok(DEFAULTS[name] >= setting.min && DEFAULTS[name] <= setting.max, `${name} default is in range`);
      assert.equal(parse(name, 1_000_000).value, setting.max, `${name} clamps to its max`);
      assert.equal(parse(name, -1_000_000).value, setting.min, `${name} clamps to its min`);
    }

    if (setting.type === "choice") {
      assert.ok(setting.choices.includes(DEFAULTS[name]), `${name} default is one of its choices`);
    }
  }
});

await check("settings parse their own values", () => {
  assert.deepEqual(parse("colour", "d4a24c"), { value: "#d4a24c" });
  assert.match(parse("colour", "gold").error, /hex/);
  assert.match(parse("appeal", "discord.gg/x").error, /http/);
  assert.deepEqual(parse("appeal", "https://example.com/appeal"), { value: "https://example.com/appeal" });

  assert.deepEqual(parse("linkallow", "Example.com, https://tenor.com/gifs/"), { value: "example.com,tenor.com" });
  assert.match(parse("linkallow", "  ").error, /empty/);

  assert.deepEqual(parse("warnaction", "BAN"), { value: "ban" });
  assert.match(parse("warnaction", "explode").error, /pick one of/);

  assert.deepEqual(parse("dm", false), { value: false });
  assert.match(parse("nonsense", "x").error, /no setting/);

  assert.deepEqual(parse("logs", "<#123>"), { value: "<#123>" });
  assert.deepEqual(parse("staff", { id: "456" }), { value: "456" });

  assert.equal(DEFAULTS.trusted, null);
  assert.deepEqual(parse("trusted", { id: "789" }), { value: "789" });

  assert.equal(DEFAULTS.warndecay, 30);
  assert.equal(parse("warndecay", 1_000).value, 365);
  assert.equal(parse("warndecay", 0).value, 0, "0 means they never expire");

  assert.equal(DEFAULTS.raidauto, false);
  assert.equal(parse("raidjoins", 1_000).value, 100);

  assert.deepEqual(parse("exemptchannels", "<#11111> #22222 33333"), { value: "11111,22222,33333" });
  assert.deepEqual(parse("exemptroles", "<@&44444> <@&44444>"), { value: "44444" }, "one id is one entry");
  assert.match(parse("exemptroles", "<@&12>").error, /at least one role/, "a number too short to be an id is not one");
  assert.match(parse("exemptroles", "nobody").error, /at least one role/);
  assert.match(parse("exemptchannels", "  ").error, /at least one channel/);

  assert.equal(DEFAULTS.prefix, "?");
  assert.deepEqual(parse("prefix", "!"), { value: "!" });
  assert.deepEqual(parse("prefix", "b."), { value: "b." });
  assert.match(parse("prefix", "a b").error, /space/);
  assert.match(parse("prefix", "").error, /empty/);
  assert.match(parse("prefix", "abcd").error, /3 characters/);
});

await check("the colour reaches an embed as a number", () => {
  assert.equal(colourOf({ colour: "#d4a24c" }), 0xd4a24c);
  assert.equal(colourOf({}), 0xd4a24c);
  assert.equal(colourOf({ colour: "#ff0000" }), 0xff0000);
  assert.deepEqual(allowedHosts({ linkallow: "a.com, b.com" }), ["a.com", "b.com"]);
});

await check("case numbers count up per server and never restart", () => {
  const store = new Store(":memory:");

  const first = store.addCase({ guildId: "g1", type: "warn", targetId: "u" });
  const second = store.addCase({ guildId: "g1", type: "warn", targetId: "u" });
  const other = store.addCase({ guildId: "g2", type: "ban", targetId: "u" });

  assert.equal(first.number, 1);
  assert.equal(second.number, 2);
  assert.equal(other.number, 1, "servers count on their own");
  assert.equal(store.case("g1", 2).type, "warn");
  assert.equal(store.case("g1", 9), null);
  assert.deepEqual(store.casesFor("g1").map((record) => record.number), [1, 2]);
});

await check("warnings are warn cases, and a removed one stops counting", () => {
  const store = new Store(":memory:");

  store.addCase({ guildId: "g", type: "warn", targetId: "u" });
  store.addCase({ guildId: "g", type: "warn", targetId: "u" });
  store.addCase({ guildId: "g", type: "note", targetId: "u" });
  store.addCase({ guildId: "g", type: "warn", targetId: "someone else" });

  assert.equal(store.warnings("g", "u").length, 2);
  assert.equal(store.casesForUser("g", "u").length, 3, "history includes the note");

  store.updateCase("g", 1, { deleted: true });
  assert.equal(store.warnings("g", "u").length, 1);
  assert.equal(store.counts("g").total, 4, "a removed case is still a case");
  assert.equal(store.counts("g").byType.warn, 3);
});

await check("a restart reads back its cases and keeps counting", () => {
  const dir = temporary();
  const file = path.join(dir, "beadle.db");

  const first = new Store(file);
  first.updateSettings("g", { logs: "channel", warnthreshold: 5 });
  first.addCase({ guildId: "g", type: "ban", targetId: "u", reason: "spam" });
  first.addCase({ guildId: "g", type: "warn", targetId: "u" });
  first.close();

  const again = new Store(file);
  assert.equal(again.settings("g").logs, "channel");
  assert.equal(again.settings("g").warnthreshold, 5);
  assert.equal(again.case("g", 1).reason, "spam");
  assert.equal(again.addCase({ guildId: "g", type: "kick", targetId: "u" }).number, 3);

  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

await check("each write leaves the one before it as a backup", () => {
  const dir = temporary();
  const file = path.join(dir, "beadle.db");

  const first = new Store(file);
  first.updateSettings("g", { logs: "one" });
  first.close();
  assert.equal(fs.existsSync(backupOf(file)), false, "nothing to back up on the first write");

  const second = new Store(file);
  second.updateSettings("g", { logs: "two" });
  second.close();

  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).guilds.g.logs, "two");
  assert.equal(JSON.parse(fs.readFileSync(backupOf(file), "utf8")).guilds.g.logs, "one");

  fs.rmSync(dir, { recursive: true, force: true });
});

await check("a corrupt file stops the bot instead of starting empty", () => {
  const dir = temporary();
  const broken = path.join(dir, "beadle.db");
  fs.writeFileSync(broken, "{ this is not json");

  assert.throws(() => new Store(broken), /not valid json/);
  assert.equal(fs.readFileSync(broken, "utf8"), "{ this is not json", "the file is left alone");

  const wrong = path.join(dir, "wrong.db");
  fs.writeFileSync(wrong, "[]");
  assert.throws(() => new Store(wrong), /does not look like a beadle database/);

  fs.rmSync(dir, { recursive: true, force: true });
});

await check("a missing file is a fresh start, nested folders included", () => {
  const dir = temporary();
  const store = new Store(path.join(dir, "nested", "beadle.db"));

  assert.equal(store.counts("g").total, 0);
  store.updateSettings("g", { logs: "x" });
  assert.equal(store.close(), true);
  assert.ok(fs.existsSync(path.join(dir, "nested", "beadle.db")));

  fs.rmSync(dir, { recursive: true, force: true });
});

await check("the env decides whether automod starts on", () => {
  assert.equal(new Store(":memory:").settings("g").automod, true);
  assert.equal(new Store(":memory:", { automod: false }).settings("g").automod, false);

  const store = new Store(":memory:", { automod: false });
  store.updateSettings("g", { automod: true });
  assert.equal(store.settings("g").automod, true, "/config still wins");
});

await check("only a ban with a future end is waiting to be lifted", () => {
  const store = new Store(":memory:");
  const now = 1_000_000;

  store.addCase({ guildId: "g", type: "ban", targetId: "a", expiresAt: now + 60_000 });
  store.addCase({ guildId: "g", type: "ban", targetId: "b", expiresAt: now - 60_000 });
  store.addCase({ guildId: "g", type: "ban", targetId: "c" });
  store.addCase({ guildId: "g", type: "warn", targetId: "d", expiresAt: now - 1 });

  assert.equal(store.activeBans("g").length, 2, "a permanent ban has no end date to wait for");
  assert.deepEqual(store.dueBans(now).map((record) => record.targetId), ["b"]);

  store.updateCase("g", 2, { expired: true });
  assert.deepEqual(store.dueBans(now), [], "a ban already lifted is not lifted again");

  store.updateCase("g", 1, { deleted: true });
  assert.equal(store.activeBans("g").length, 0, "a struck case is not acted on");
});

await check("escalation only fires at the line, and only when it is on", () => {
  assert.equal(escalationAction({ active: 1, threshold: 3, action: "timeout" }), null);
  assert.equal(escalationAction({ active: 3, threshold: 3, action: "timeout" }), "timeout");
  assert.equal(escalationAction({ active: 9, threshold: 3, action: "ban" }), "ban");
  assert.equal(escalationAction({ active: 9, threshold: 0, action: "ban" }), null);
  assert.equal(escalationAction({ active: 9, threshold: 3, action: "none" }), null);
  assert.equal(escalationAction({ active: 9, threshold: Number.NaN, action: "ban" }), null);
});

await check("a case reads the same everywhere it is shown", () => {
  const record = {
    number: 12,
    type: "ban",
    targetId: "111",
    targetTag: "spammer#0001",
    actorId: "222",
    actorTag: "mod#0002",
    reason: "posted invites",
    durationMs: 86_400_000,
    at: Date.UTC(2026, 0, 2, 3, 4, 5),
  };

  assert.equal(labelOf("ban"), "Ban");
  assert.equal(labelOf("nonsense"), "Case");

  const lines = historyLines([record], 5);
  assert.match(lines, /#0012/);
  assert.match(lines, /2026-01-02/);
  assert.match(lines, /1d/);
  assert.doesNotMatch(lines, /removed/);
  assert.match(historyLines([{ ...record, deleted: true }]), /removed/);
  assert.equal(historyLines([]), "Nothing on record.");

  const embed = buildEmbed(record, { guildName: "Guild" }).toJSON();
  assert.equal(embed.title, "Ban · case 12");
  assert.equal(embed.description, "posted invites");
  assert.equal(embed.color, 0xed4245);
  assert.match(embed.footer.text, /Guild/);
  assert.ok(embed.fields.some((field) => field.name === "Member" && field.value.includes("111")));
});

await check("the message someone gets names the action and the case", () => {
  const record = {
    number: 4,
    type: "timeout",
    guildName: "Guild",
    reason: "cool off",
    durationMs: 600_000,
    expiresAt: Date.now() + 600_000,
  };

  const body = dmBody(record, { appeal: "https://example.com/appeal" });
  assert.match(body, /muted in \*\*Guild\*\*/);
  assert.match(body, /10m/);
  assert.match(body, /cool off/);
  assert.match(body, /https:\/\/example\.com\/appeal/);
  assert.match(body, /Case 4/);

  assert.match(dmBody({ ...record, type: "ban", expiresAt: null }, {}), /does not lift/);
  assert.match(dmBody({ ...record, type: "kick" }, {}), /removed from/);
  assert.doesNotMatch(dmBody({ ...record, type: "kick" }, {}), /appeal/, "no link unless one is set");
});

await check("purge counts are clamped to what Discord will take", () => {
  assert.equal(clampCount(1), 1);
  assert.equal(clampCount(0), 1);
  assert.equal(clampCount(-10), 1);
  assert.equal(clampCount(50), 50);
  assert.equal(clampCount(999), 999);
  assert.equal(clampCount(5_000), 1_000);
  assert.equal(clampCount("words"), 1);
  assert.equal(clampCount(3.6), 4);
});

await check("a purge filter picks the right messages", () => {
  const filter = buildFilter({ userId: "111", contains: "  SPAM  " });
  assert.equal(filter.contains, "spam", "the text is trimmed and lowered");

  const message = (id, bot, content) => ({ author: { id, bot }, content });

  assert.equal(matches(message("111", false, "buy spam now"), filter), true);
  assert.equal(matches(message("111", false, "hello"), filter), false);
  assert.equal(matches(message("222", false, "spam"), filter), false);

  const bots = buildFilter({ bots: true });
  assert.equal(matches(message("1", true, "x"), bots), true);
  assert.equal(matches(message("1", false, "x"), bots), false);

  const people = buildFilter({ bots: false });
  assert.equal(matches(message("1", true, "x"), people), false);

  const everything = buildFilter();
  assert.equal(everything.bots, null, "with no choice, bots are left alone either way");
  assert.equal(matches(message("1", true, "x"), everything), true);
});

await check("messages older than two weeks are left for Discord to age out", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  assert.equal(tooOld({ createdTimestamp: now - 15 * 86_400_000 }, now), true);
  assert.equal(tooOld({ createdTimestamp: now - 13 * 86_400_000 }, now), false);
  assert.equal(tooOld({ createdTimestamp: Number.NaN }, now), false);
});

await check("the purge summary says what it did", () => {
  assert.match(summary(1, buildFilter({ userId: "1" })), /\*\*1\*\* message from <@1>/);
  assert.match(summary(3, buildFilter({ userId: "1" })), /3\*\* messages/);
  assert.match(summary(3, buildFilter({ contains: "spam" })), /containing `spam`/);
  assert.match(summary(3, buildFilter({ bots: true })), /from bots only/);
  assert.match(summary(3, buildFilter({ bots: false })), /from people only/);
});

await check("invites are caught in the shapes Discord uses", () => {
  assert.equal(hasInvite("join discord.gg/abc123"), true);
  assert.equal(hasInvite("https://discord.com/invite/xyz"), true);
  assert.equal(hasInvite("discordapp.com/invite/xyz"), true);
  assert.equal(hasInvite("discord.gg"), false);
  assert.equal(hasInvite("join my server"), false);
});

await check("the link filter only stops links that are not allowed", () => {
  const allowed = ["tenor.com", "giphy.com"];

  assert.equal(hasDisallowedLink("look https://tenor.com/view/x", allowed), false);
  assert.equal(hasDisallowedLink("look https://cdn.tenor.com/x", allowed), false, "subdomains count");
  assert.equal(hasDisallowedLink("look https://example.com/x", allowed), true);
  assert.equal(hasDisallowedLink("look https://nottenor.com/x", allowed), true);
  assert.equal(hasDisallowedLink("nothing here", allowed), false);

  assert.deepEqual(hostsIn("a https://www.Example.com/x and https://b.test/y"), ["example.com", "b.test"]);
  assert.equal(hasDisallowedLink("https://", []), false, "a bare scheme is not a link");
});

await check("emojis, capitals and repeats are counted, not guessed", () => {
  assert.equal(countEmojis("hi 😀😀"), 2);
  assert.equal(countEmojis("hi <:wave:123> <a:spin:456>"), 2);
  assert.equal(countEmojis("hi <:wave:123> 😀"), 2);
  assert.equal(countEmojis("nothing"), 0);

  assert.equal(capsRatio("short"), 0, "a short message is never shouting");
  assert.equal(capsRatio("THIS IS ALL SHOUTING"), 1);
  assert.ok(capsRatio("HELLO there WORLD") > 0.4 && capsRatio("HELLO there WORLD") < 1);
  assert.equal(capsRatio("lower case words here"), 0);

  const history = [{ content: "same" }, { content: "Same " }];
  assert.equal(repeated(history, "same"), true);
  assert.equal(repeated([{ content: "same" }], "same"), false);
  assert.equal(repeated([{ content: "a" }, { content: "b" }], "a"), false);
  assert.equal(repeated(history, "   "), false);
});

await check("automod picks one reason, in a fixed order", () => {
  const settings = { ...settled };

  assert.deepEqual(inspect({ content: "discord.gg/abc", settings }), {
    filter: "invites",
    reason: "posted a server invite",
  });

  assert.equal(inspect({ content: "hello there", settings }), null);
  assert.equal(inspect({ content: "hello", settings: { ...settled, automod: false } }), null, "off means off");
  assert.equal(inspect({ content: "hello", settings: { ...settled, invites: false } })?.filter, undefined);

  const inviteAndCaps = inspect({ content: "DISCORD.GG/ABC", settings: { ...settled, caps: 10 } });
  assert.equal(inviteAndCaps.filter, "invites", "the first filter that matches wins");
});

await check("each automod filter can be switched off on its own", () => {
  assert.equal(inspect({ content: "https://example.com", settings: { ...settled, links: true } })?.filter, "links");
  assert.equal(
    inspect({ content: "https://example.com", settings: { ...settled, links: true, linkallow: "example.com" } }),
    null,
  );

  const many = { mentions: { users: { size: 7 }, roles: { size: 0 } } };
  assert.equal(inspect({ content: "hi", message: many, settings: { ...settled, mentions: 6 } })?.filter, "mentions");
  assert.equal(inspect({ content: "hi", message: many, settings: { ...settled, mentions: 0 } }), null);
  assert.equal(inspect({ content: "hi", message: many, settings: { ...settled, mentions: 10 } }), null);

  const loud = "THIS IS A VERY LOUD MESSAGE";
  assert.equal(inspect({ content: loud, settings: { ...settled, caps: 50 } })?.filter, "caps");
  assert.equal(inspect({ content: loud, settings: { ...settled, caps: 0 } }), null);

  const emojis = "😀".repeat(11);
  assert.equal(inspect({ content: emojis, settings: { ...settled, emojis: 10 } })?.filter, "emojis");
  assert.equal(inspect({ content: emojis, settings: { ...settled, emojis: 0 } }), null);
});

await check("spam is counted inside its window, not forever", () => {
  const now = 1_000_000;
  const settings = { ...settled, spam: 4, spamwindow: 5 };
  const history = [
    { at: now - 1_000, content: "a" },
    { at: now - 2_000, content: "b" },
    { at: now - 3_000, content: "c" },
  ];

  assert.equal(inspect({ content: "d", history, settings, now })?.filter, "spam");

  const stale = history.map((entry) => ({ ...entry, at: entry.at - 60_000 }));
  assert.equal(inspect({ content: "d", history: stale, settings, now }), null);

  assert.equal(inspect({ content: "d", history, settings: { ...settled, spam: 0 }, now }), null);
  assert.equal(
    inspect({ content: "d", history, settings: { ...settled, spam: 10 }, now }),
    null,
    "under the count is not spam",
  );
});

await check("repeats need three in a row, not two", () => {
  const now = 1_000_000;
  const settings = { ...settled, caps: 0, spam: 0 };
  const pair = [
    { at: now - 1_000, content: "buy now" },
    { at: now - 500, content: "buy now" },
  ];

  assert.equal(inspect({ content: "buy now", history: pair, settings, now })?.filter, "duplicates");
  assert.equal(inspect({ content: "buy now", history: pair.slice(0, 1), settings, now }), null);
  assert.equal(
    inspect({ content: "buy now", history: pair, settings: { ...settings, duplicates: false }, now }),
    null,
  );
});

await check("the recorder hands back what was said before, not what is being said", () => {
  const recorder = new Recorder({ window: 10_000, size: 3 });
  const now = 1_000_000;

  assert.deepEqual(recorder.remember("g", "u", "one", now), []);
  const history = recorder.remember("g", "u", "two", now + 1);
  assert.deepEqual(history.map((entry) => entry.content), ["one"]);

  recorder.remember("g", "u", "three", now + 2);
  const kept = recorder.remember("g", "u", "four", now + 3);
  assert.equal(kept.length, 2, "the cap counts the message being checked too");
  assert.deepEqual(kept.map((entry) => entry.content), ["two", "three"]);

  assert.deepEqual(recorder.remember("g", "u", "later", now + 60_000), [], "the old window is gone");
  recorder.forget("g", "u");
  assert.deepEqual(recorder.remember("g", "u", "new", now + 61_000), []);
});

await check("the doctor says what is missing and what is fine", () => {
  const rows = diagnose({ settings: { ...DEFAULTS, logs: null, staff: null, appeal: null } });
  const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]));

  assert.equal(byLabel["log channel"].ok, false);
  assert.equal(byLabel["staff role"].ok, true, "no staff role is a choice, not a fault");
  assert.equal(byLabel["warning escalation"].ok, true);
  assert.match(renderDiagnosis(rows), /things? to fix/);

  const healthy = diagnose({
    settings: { ...DEFAULTS, logs: "c", staff: "r", appeal: "https://example.com" },
  });
  assert.equal(healthy.every((row) => row.ok === true), true);
  assert.match(renderDiagnosis(healthy), /Everything checks out/);
});

await check("a deleted channel or role is named as gone", () => {
  const rows = diagnose({
    settings: { ...DEFAULTS, logs: "gone", staff: "gone", trusted: "gone", appeal: null },
    hasChannel: () => false,
    hasRole: () => false,
  });
  const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]));

  assert.match(byLabel["log channel"].detail, /gone/);
  assert.match(byLabel["staff role"].detail, /gone/);
  assert.match(byLabel["trusted role"].detail, /gone/);
  assert.equal(byLabel["trusted role"].ok, false);
  assert.equal(byLabel["log channel"].ok, false);
});

await check("the doctor checks the bot's own permissions and intents", () => {
  const rows = diagnose({
    settings: { ...DEFAULTS, logs: "c", appeal: "https://example.com" },
    bot: { can: () => false, contentIntent: false },
  });
  const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]));

  assert.equal(byLabel["bot can ban"].ok, false);
  assert.equal(byLabel["bot sees message content"].ok, false);
  assert.match(byLabel["bot sees message content"].detail, /Message Content/);
  assert.match(renderDiagnosis(rows), /things? to fix/);

  const unknown = diagnose({ settings: { ...DEFAULTS, logs: "c", appeal: "https://example.com" } });
  assert.equal(
    unknown.some((row) => row.label.startsWith("bot ")),
    false,
    "with no bot context it says nothing",
  );
  assert.equal(
    diagnose({ settings: { ...DEFAULTS, logs: "c" }, bot: { can: () => true, contentIntent: true } })
      .every((row) => row.ok === true),
    true,
  );
});

await check("the environment defaults are the ones .env.example lists", () => {
  const settings = config({});
  assert.equal(settings.dbFile, "data/beadle.db");
  assert.equal(settings.automod, true);
  assert.equal(settings.sweepSeconds, 30);
  assert.equal(settings.guildId, null);

  assert.equal(config({ AUTOMOD_DEFAULT: "off" }).automod, false);
  assert.equal(config({ AUTOMOD_DEFAULT: "yes" }).automod, true);
  assert.equal(config({ AUTOMOD_DEFAULT: "nonsense" }).automod, true, "nonsense falls back");
  assert.equal(config({ SWEEP_INTERVAL: "1" }).sweepSeconds, 5);
  assert.equal(config({ SWEEP_INTERVAL: "words" }).sweepSeconds, 30);

  assert.deepEqual(problems(config({})), ["DISCORD_TOKEN", "CLIENT_ID"]);
  assert.deepEqual(problems(config({ DISCORD_TOKEN: "t", CLIENT_ID: "c" })), []);
});

await check("every command is named, described and unique", () => {
  const names = commands.map((command) => command.name);
  assert.equal(new Set(names).size, names.length, "two commands with one name is a 400 from Discord");
  assert.deepEqual([...names].sort(), [
    "about",
    "automod",
    "ban",
    "case",
    "config",
    "deletecase",
    "delwarn",
    "doctor",
    "export",
    "help",
    "history",
    "kick",
    "lock",
    "modstats",
    "nick",
    "note",
    "purge",
    "reason",
    "role",
    "slowmode",
    "softban",
    "timeout",
    "unban",
    "unlock",
    "untimeout",
    "warn",
    "warnings",
  ]);

  for (const command of commands) {
    assert.ok(command.description?.length > 3, `${command.name} needs a description`);
    assert.ok(handlers[command.name], `${command.name} has no handler`);
  }

  for (const [name, handler] of Object.entries(handlers)) {
    if (["writeCase", "announce", "tell"].includes(name)) continue;
    assert.ok(typeof handler === "function", `${name} handler`);
    assert.ok(names.includes(name), `${name} has a handler but no command`);
  }
});

await check("the risky commands are staff only, and config is admin only", () => {
  const moderate = String(PermissionFlagsBits.ModerateMembers);
  const manage = String(PermissionFlagsBits.ManageGuild);

  for (const command of commands) {
    if (["config", "automod", "doctor", "export"].includes(command.name)) {
      assert.equal(command.default_member_permissions, manage, `${command.name} is admin only`);
      continue;
    }

    if (command.name === "about" || command.name === "help") {
      assert.equal(command.default_member_permissions, undefined, `${command.name} is for everyone`);
      continue;
    }

    assert.equal(command.default_member_permissions, moderate, `${command.name} is staff only`);
  }
});

await check("every setting has a subcommand that matches its type", () => {
  const subcommands = commands
    .filter((command) => command.name === "config" || command.name === "automod")
    .flatMap((command) => command.options);

  assert.deepEqual(
    subcommands.map((option) => option.name).sort(),
    Object.keys(SETTINGS).sort(),
    "every setting is reachable, and nothing else is",
  );

  for (const command of commands.filter((entry) => entry.name === "config" || entry.name === "automod")) {
    assert.ok(command.options.length <= 25, `${command.name} is over Discord's subcommand limit`);
  }

  for (const [name, setting] of Object.entries(SETTINGS)) {
    const option = subcommands.find((entry) => entry.name === name).options[0];
    assert.ok(!option.required, `${name} can be left out`);

    const expected = {
      channel: 7,
      role: 8,
      channels: 3,
      roles: 3,
      boolean: 5,
      integer: 4,
      string: 3,
      choice: 3,
    }[setting.type];

    assert.equal(option.type, expected, `${name} has the wrong option type`);

    if (setting.type === "integer") {
      assert.equal(option.min_value, setting.min, `${name} min`);
      assert.equal(option.max_value, setting.max, `${name} max`);
    }

    if (setting.type === "string") assert.equal(option.max_length, setting.max, `${name} length`);
    if (setting.type === "channels" || setting.type === "roles") {
      assert.equal(option.max_length, setting.length, `${name} length`);
    }

    if (setting.type === "choice") {
      assert.deepEqual(option.choices.map((choice) => choice.value), setting.choices);
    }
  }
});

await check("the options a moderator actually types are optional or required on purpose", () => {
  const ban = commands.find((command) => command.name === "ban");
  const byName = Object.fromEntries(ban.options.map((option) => [option.name, option]));

  assert.equal(byName.user.required, true);
  assert.equal(byName.reason.required, false, "a reason is nice, not mandatory");
  assert.equal(byName.duration.required, false, "no duration is a permanent ban");
  assert.deepEqual(byName.delete.choices.map((choice) => choice.value), [0, 3_600, 21_600, 86_400, 259_200, 604_800]);

  const timeout = commands.find((command) => command.name === "timeout");
  assert.equal(timeout.options.find((option) => option.name === "duration").required, true);

  const purge = commands.find((command) => command.name === "purge");
  const count = purge.options.find((option) => option.name === "count");
  assert.equal(count.required, true);
  assert.equal(count.max_value, 500, "the count is capped at what the collector will take");

  const role = commands.find((command) => command.name === "role");
  assert.deepEqual(role.options.map((option) => option.name), ["add", "remove"]);
});

await check("every command answers to the prefix, not just a few", () => {
  for (const command of commands) {
    const parsed = parsePrefix(commands, `?${command.name}`, { prefix: "?" });
    assert.equal(parsed.name, command.name, `${command.name} has no prefix form`);
  }
});

await check("a prefix command is split into a name and its arguments", () => {
  const parsed = parsePrefix(commands, "?ban <@111> 7d 3600 spamming", { prefix: "?" });

  assert.equal(parsed.error, undefined);
  assert.equal(parsed.name, "ban");
  assert.deepEqual(parsed.options, { user: "111", duration: "7d", delete: 3600, reason: "spamming" });
});

await check("prefix commands read the shapes people actually type", () => {
  const at = (text) => parsePrefix(commands, text, { prefix: "?" });

  assert.equal(at("?timeout <@111> 10m being loud").options.reason, "being loud");
  assert.equal(at('?ban <@!111> 7d 0 "spam and ads"').options.reason, "spam and ads");
  assert.equal(at("?kick 111222333444555666 bye").options.user, "111222333444555666", "a bare id works");
  assert.match(at("?kick 111 bye").error, /mention them or give their id/, "a number too short to be an id is not one");

  const yes = at("?purge 10 <@111> yes hello there");
  assert.equal(yes.options.bots, true);
  assert.equal(yes.options.contains, "hello there", "the last argument takes the rest of the line");
  assert.equal(at("?purge 10 <@111> no hello").options.bots, false);

  assert.deepEqual(at("?role add <@1> <@&2>"), {
    name: "role",
    subcommand: "add",
    options: { user: "1", role: "2" },
  });
  assert.deepEqual(at("?config logs <#5>"), {
    name: "config",
    subcommand: "logs",
    options: { value: "5" },
  });
});

await check("the prefix is whatever the server set, and a mention always works", () => {
  assert.equal(parsePrefix(commands, "!warn <@1> hi", { prefix: "!" }).name, "warn");
  assert.equal(parsePrefix(commands, "?warn <@1> hi", { prefix: "!" }), null, "the wrong prefix is chat");
  assert.equal(parsePrefix(commands, "?WARN <@1> hi", { prefix: "?" }).name, "warn");
  assert.equal(parsePrefix(commands, "<@999> kick <@1> bye", { prefix: "?", botId: "999" }).name, "kick");

  assert.equal(parsePrefix(commands, "hello there", { prefix: "?" }), null);
  assert.equal(parsePrefix(commands, "?", { prefix: "?" }), null, "a bare prefix is not a command");
  assert.equal(parsePrefix(commands, "?nope", { prefix: "?" }), null, "an unknown word is chat, not an error");
  assert.equal(parsePrefix(commands, "? nope", { prefix: "?" }), null);
  assert.equal(parsePrefix(commands, "<@999> hello", { prefix: "?", botId: "999" }), null);
  assert.equal(parsePrefix(commands, "", { prefix: "?" }), null);
});

await check("a bad prefix command says which argument is wrong", () => {
  const at = (text) => parsePrefix(commands, text, { prefix: "?" });

  assert.match(at("?ban").error, /user is missing/, "a real command with no arguments still explains itself");
  assert.match(at("?delwarn abc").error, /number: has to be a whole number/);
  assert.match(at("?purge 9999").error, /count: cannot be over 500/);
  assert.match(at("?purge 5 <@1> maybe").error, /bots: has to be on or off/);
  assert.match(at("?role").error, /needs one of: add, remove/);
  assert.match(at("?case 3 4").error, /more after the last argument/);
  assert.match(at("?kick nothing").error, /user: mention them or give their id/);
});

await check("prefix arguments become the objects the handlers expect", async () => {
  const guild = {
    members: { fetch: async (id) => ({ id, user: { id, tag: `u${id}#0001` } }) },
    channels: { cache: new Map([["5", { id: "5", name: "logs" }]]) },
    roles: { cache: new Map([["2", { id: "2", name: "staff" }]]) },
  };
  const client = { users: { fetch: async (id) => ({ id, tag: `u${id}#0001` }) } };
  const role = commands.find((command) => command.name === "role");

  const resolved = await resolveOptions(role, parsePrefix(commands, "?role add <@1> <@&2>", { prefix: "?" }), {
    guild,
    client,
  });

  assert.equal(resolved.options.get("user").tag, "u1#0001");
  assert.equal(resolved.options.get("role").name, "staff");

  const missing = await resolveOptions(
    role,
    parsePrefix(commands, "?role add <@1> <@&9>", { prefix: "?" }),
    { guild, client },
  );
  assert.match(missing.error, /cannot find/);

  const channel = await resolveOptions(
    commands.find((command) => command.name === "slowmode"),
    parsePrefix(commands, "?slowmode 5 <#5>", { prefix: "?" }),
    { guild, client },
  );
  assert.equal(channel.options.get("channel").name, "logs");
});

await check("an adapter makes a message look like an interaction", async () => {
  const sent = [];
  const message = {
    guildId: "g",
    guild: {},
    channel: { send: async (payload) => sent.push(payload) },
    channelId: "c",
    author: { id: "9" },
    member: { permissions: { has: () => true } },
    reply: async (payload) => {
      sent.push(payload);
      return { edit: async (next) => sent.push(next) };
    },
  };

  const parsed = parsePrefix(commands, "?note <@1> keeps spamming", { prefix: "?" });
  const adapter = createAdapter({
    message,
    parsed,
    options: new Map([
      ["user", { id: "1" }],
      ["note", "keeps spamming"],
    ]),
    client: {},
  });

  assert.equal(adapter.commandName, "note");
  assert.equal(adapter.guildId, "g");
  assert.equal(adapter.user.id, "9");
  assert.equal(adapter.inGuild(), true);
  assert.equal(adapter.isChatInputCommand(), true);
  assert.equal(adapter.options.getString("note"), "keeps spamming");
  assert.equal(adapter.options.getUser("user", true).id, "1");

  await adapter.reply({ content: "done", flags: 64 });
  assert.deepEqual(sent[0], { content: "done" }, "the ephemeral flag has no meaning in a channel");

  await adapter.deferReply();
  assert.equal(sent[1].content, "on it…", "a placeholder goes out first");
  assert.equal(adapter.deferred, true);

  await adapter.editReply("edited");
  assert.deepEqual(sent[2], { content: "edited" });

  assert.deepEqual(cleanPayload("plain"), { content: "plain" });
});

await check("/help lists every command and the prefix in use", async () => {
  let replied;
  const interaction = {
    reply: async (payload) => {
      replied = payload;
    },
  };

  await handlers.help({ interaction, settings: { ...DEFAULTS, prefix: "!" } });

  const embed = replied.embeds[0].toJSON();
  for (const command of commands) {
    assert.ok(embed.description.includes(`\`/${command.name}\``), `${command.name} is missing from /help`);
  }
  assert.match(embed.footer.text, /prefix here: !/);
});

await check("anti-nuke counts what ends a server, including a quiet permission grant", () => {
  assert.equal(categoryOf(AuditLogEvent.ChannelDelete), "channel");
  assert.equal(categoryOf(AuditLogEvent.RoleDelete), "role");
  assert.equal(categoryOf(AuditLogEvent.MemberBanAdd), "ban");
  assert.equal(categoryOf(AuditLogEvent.RoleUpdate), "escalation");
  assert.equal(categoryOf(AuditLogEvent.MessageDelete), null);
  assert.equal(categoryOf(AuditLogEvent.MemberKick), null, "a kick is not a nuke");
  assert.equal(categoryOf(undefined), null);
  assert.equal(KIND_LABELS.channel, "channels deleted");
  assert.equal(KIND_LABELS.escalation, "permission grants");
});

await check("a permission grant counts, and a role rename does not", () => {
  const bit = (name) => String(PermissionFlagsBits[name]);

  assert.deepEqual(dangerousGrants([{ key: "name", old: "a", new: "b" }]), []);
  assert.deepEqual(
    dangerousGrants([{ key: "permissions", old: "0", new: bit("Administrator") }]),
    ["Administrator"],
  );
  assert.deepEqual(
    dangerousGrants([{ key: "permissions", old: bit("Administrator"), new: bit("Administrator") }]),
    [],
    "a permission they already had is not a grant",
  );
  assert.deepEqual(
    dangerousGrants([{ key: "permissions", old: bit("Administrator"), new: "0" }]),
    [],
    "taking a permission away is not an escalation",
  );

  const both = dangerousGrants([
    { key: "permissions", old: "0", new: String(PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageWebhooks) },
  ]);
  assert.deepEqual(both.sort(), ["Administrator", "ManageWebhooks"]);

  assert.deepEqual(dangerousGrants([{ key: "permissions" }]), []);
  assert.deepEqual(dangerousGrants(null), []);
  assert.deepEqual(dangerousGrants([{ key: "permissions", old: "0", new: "nonsense" }]), []);
});

await check("the counter trips at the threshold and not before", () => {
  const watch = new NukeWatch();
  const options = { threshold: 3, windowMs: 60_000 };
  const at = (now) => watch.record("g", "actor", "channel", { ...options, now });

  assert.equal(at(0).trigger, false);
  assert.equal(at(1_000).trigger, false);

  const trip = at(2_000);
  assert.equal(trip.trigger, true);
  assert.equal(trip.count, 3);

  const again = at(3_000);
  assert.equal(again.trigger, false, "one nuke is one alert");
  assert.equal(again.repeat, true);
});

await check("the window forgets, and every person, server and kind counts alone", () => {
  const watch = new NukeWatch();
  const options = { threshold: 2, windowMs: 10_000 };
  const at = (guild, actor, kind, now) => watch.record(guild, actor, kind, { ...options, now });

  assert.equal(at("g", "a", "role", 0).trigger, false);
  assert.equal(at("g", "b", "role", 0).trigger, false);
  assert.equal(at("g", "a", "role", 1_000).trigger, true, "two for one person trips it");
  assert.equal(at("g", "b", "ban", 1_000).trigger, false, "kinds count apart");
  assert.equal(at("other", "a", "role", 1_000).trigger, false, "servers count apart");

  watch.sweep(60_000);
  assert.equal(at("g", "a", "role", 60_000).trigger, false, "the old ones left the window");
  assert.equal(at("g", "a", "role", 60_001).trigger, true, "and two fresh ones trip it again");
});

await check("a threshold of zero turns it off, and a sweep forgets stale counts", () => {
  const watch = new NukeWatch();

  assert.equal(watch.record("g", "a", "channel", { threshold: 0 }).trigger, false);
  assert.equal(watch.record("g", "a", "channel", { threshold: 0 }).count, 0);

  const options = { threshold: 2, windowMs: 1_000 };
  watch.record("g", "a", "channel", { ...options, now: 0 });
  watch.sweep(5_000);

  assert.equal(
    watch.record("g", "a", "channel", { ...options, now: 5_000 }).trigger,
    false,
    "an old count does not come back",
  );
  assert.equal(watch.record("g", "a", "channel", { ...options, now: 5_001 }).trigger, true);

  watch.reset();
  assert.equal(watch.record("g", "a", "channel", { ...options, now: 5_002 }).trigger, false);
});

await check("who can be stripped, and who cannot", () => {
  const base = {
    actorId: "a",
    ownerId: "owner",
    meId: "bot",
    canManageRoles: true,
    mePosition: 90,
    targetPosition: 10,
  };

  assert.equal(stripRefusal(base), null);
  assert.match(stripRefusal({ ...base, actorId: "bot" }), /me/);
  assert.match(stripRefusal({ ...base, actorId: "owner" }), /owner/);
  assert.match(stripRefusal({ ...base, canManageRoles: false }), /Manage Roles/);
  assert.match(stripRefusal({ ...base, targetPosition: 90 }), /not below mine/);
  assert.match(stripRefusal({ ...base, actorId: null }), /no one/);
});

await check("a trusted role keeps its people out of anti-nuke entirely", () => {
  const member = { roles: { cache: { has: (id) => id === "trusted" } } };

  assert.equal(trusted({ roleId: "trusted", member }), true);
  assert.equal(trusted({ roleId: "other", member }), false);
  assert.equal(trusted({ roleId: null, member }), false, "no role set means everyone is counted");
  assert.equal(trusted({ roleId: "trusted", member: null }), false, "somebody who left has no roles to trust");
  assert.equal(trusted({ roleId: "trusted", member: {} }), false);
});

await check("the owner hears about a nuke when there is nowhere to log it", () => {
  const text = ownerAlert({
    record: {
      number: 7,
      guildName: "Guild",
      targetId: "1",
      targetTag: "nuke#0001",
      reason: "5 channels deleted in 60 seconds",
    },
    extra: "Their roles were stripped.",
  });

  assert.match(text, /\*\*Guild\*\*/);
  assert.match(text, /nuke#0001/);
  assert.match(text, /5 channels deleted in 60 seconds/);
  assert.match(text, /roles were stripped/i);
  assert.match(text, /\/config logs/);
  assert.match(text, /Case 7/);
  assert.equal(ownerAlert({ record: { number: 1 }, extra: null }).includes("undefined"), false);
});

await check("the anti-nuke case says what tripped it", () => {
  assert.equal(
    nukeReason({ count: 5, kind: "channel", windowSeconds: 60 }),
    "5 channels deleted in 60 seconds",
  );
  assert.equal(nukeReason({ count: 2, kind: "ban", windowSeconds: 30 }), "2 bans in 30 seconds");
  assert.match(nukeReason({ count: 1, kind: "nonsense", windowSeconds: 5 }), /destructive actions/);
});

await check("one permission grant is enough, and the case says which", () => {
  assert.equal(
    escalationReason({ grants: ["Administrator"], roleName: "Moderator" }),
    'granted Administrator to the role "Moderator"',
  );
  assert.equal(
    escalationReason({ grants: ["ManageRoles", "ManageWebhooks"], roleName: "Helper" }),
    'granted ManageRoles, ManageWebhooks to the role "Helper"',
  );
  assert.equal(escalationReason({ grants: ["BanMembers"] }), "granted BanMembers");
  assert.match(escalationReason({}), /a dangerous permission/);

  const text = ownerNote({
    record: { number: 3, guildName: "Guild", targetTag: "admin#0001", reason: "granted Administrator" },
    extra: "Their roles were stripped.",
    headline: "a permission grant was caught",
  });

  assert.match(text, /a permission grant was caught/);
  assert.doesNotMatch(text, /destructive actions/, "one grant is not a count to explain");
  assert.match(text, /Case 3/);

  const source = read("src/bot.js");
  assert.match(
    source,
    /kind === "escalation"\s*\n?\s*\? \{ count: grants\.length, trigger: true \}/,
    "a grant does not wait for a threshold",
  );
  assert.match(source, /type: kind === "escalation" \? "escalation" : "antinuke"/);
});

await check("nuke counts are written down, so a restart does not clear the danger", () => {
  const watch = new NukeWatch();
  const options = { threshold: 3, windowMs: 60_000 };

  watch.record("g", "actor", "channel", { ...options, now: 1_000 });
  watch.record("g", "actor", "channel", { ...options, now: 2_000 });

  const state = watch.snapshot();
  const restored = new NukeWatch().restore(JSON.parse(JSON.stringify(state)), 2_500);
  assert.equal(restored.record("g", "actor", "channel", { ...options, now: 3_000 }).trigger, true);

  const stale = new NukeWatch().restore(state, 10 * 60_000);
  assert.equal(
    stale.record("g", "actor", "channel", { ...options, now: 10 * 60_000 }).trigger,
    false,
    "counts from an old run fall out of the window",
  );

  const store = new Store(":memory:");
  assert.deepEqual(store.watchState(), {}, "nothing to wait for at first");
  assert.equal(store.setWatchState(state), true);
  assert.deepEqual(store.watchState(), state);
  assert.equal(store.setWatchState(state), false, "the same counts are not written twice");
});

await check("a burst of joins turns the raid guard on by itself", () => {
  const joins = new JoinWatch();
  const options = { threshold: 3, windowMs: 20_000 };
  const at = (now) => joins.join("g", { ...options, now });

  assert.equal(at(0).trigger, false);
  assert.equal(at(1_000).trigger, false);

  const burst = at(2_000);
  assert.equal(burst.trigger, true);
  assert.equal(burst.count, 3);

  assert.equal(joins.join("other", { ...options, now: 2_000 }).trigger, false, "servers count apart");
  assert.equal(joins.join("g", { ...options, threshold: 0, now: 2_001 }).trigger, false);

  joins.sweep(25_000);
  assert.equal(at(25_000).trigger, false, "the burst that is over does not count");

  assert.equal(raidActive({ settings: { raid: false }, until: 0 }), false);
  assert.equal(raidActive({ settings: { raid: true }, until: 0 }), true);
  assert.equal(raidActive({ settings: { raid: false }, until: 50_000, now: 10_000 }), true);
  assert.equal(raidActive({ settings: { raid: false }, until: 5_000, now: 10_000 }), false, "the window ends");

  const until = 1_800_000;
  const reason = raidReason({ count: 9, windowSeconds: 20, until });
  assert.match(reason, /9 accounts/);
  assert.match(reason, /20 seconds/);
  assert.match(reason, /raid guard is on until/);

  const alert = raidAlert({ guildName: "Guild", count: 9, windowSeconds: 20, until });
  assert.match(alert, /\*\*Guild\*\*/);
  assert.match(alert, /<t:1800:t>/);
  assert.match(alert, /\/config logs/);
  assert.ok(RAID_MINUTES > 0);
});

await check("anti-nuke is wired to the audit log, one guard, and the sweep", () => {
  const source = read("src/bot.js");

  assert.match(source, /Events\.GuildAuditLogEntryCreate/);
  assert.match(source, /stripRefusal\(/);
  assert.match(source, /roles\s*\n?\s*\.set\(\s*\[\]/);
  assert.match(source, /context\.watch\.sweep\(\)/);
  assert.match(source, /source: "antinuke"/);
  assert.match(source, /trusted\(\{ roleId: settings\.trusted/);
  assert.match(source, /dangerousGrants\(entry\.changes\)/);
  assert.match(source, /setWatchState\(context\.watch\.snapshot\(\)\)/);
  assert.match(source, /context\.raid\.join\(/);
  assert.match(source, /text: ownerNote\(/);
  assert.match(source, /text: raidAlert\(/);
  assert.match(
    source,
    /logLine\(\{ guild, settings, record, extra \}\)/,
    "the log line carries whether the strip worked",
  );
});

await check("warnings stop counting after their decay, and stay on the record", () => {
  const store = new Store(":memory:");
  const now = Date.UTC(2026, 5, 1);
  const day = 86_400_000;

  store.addCase({ guildId: "g", type: "warn", targetId: "u", at: now - 45 * day });
  store.addCase({ guildId: "g", type: "warn", targetId: "u", at: now - 5 * day });
  store.addCase({ guildId: "g", type: "warn", targetId: "u", at: now - 1 * day, deleted: true });

  assert.equal(store.warnings("g", "u").length, 2, "with no decay every live one counts");
  assert.equal(store.warnings("g", "u", { decayDays: 30, now }).length, 1);
  assert.equal(store.casesForUser("g", "u").length, 3, "the old warning is still on the record");
});

await check("automod leaves the channels and roles you exempt alone", () => {
  const everyone = { roles: { cache: { has: () => false } } };
  const settings = { ...DEFAULTS, exemptchannels: "111,222", exemptroles: "333" };

  assert.equal(exemptFromAutomod({ channelId: "111", member: everyone, settings }), true);
  assert.equal(exemptFromAutomod({ channelId: "999", member: everyone, settings }), false);

  const helper = { roles: { cache: { has: (id) => id === "333" } } };
  assert.equal(exemptFromAutomod({ channelId: "999", member: helper, settings }), true);

  assert.equal(exemptFromAutomod({ channelId: "999", member: everyone, settings: DEFAULTS }), false);
  assert.equal(exemptFromAutomod({}), false);
  assert.equal(exemptFromAutomod({ channelId: "111", settings: { exemptchannels: null } }), false);
});

await check("cases export as json and csv", () => {
  const records = [
    {
      number: 1,
      at: Date.UTC(2026, 0, 2),
      type: "warn",
      targetId: "1",
      targetTag: "a#0001",
      reason: 'said "hi", loudly',
      deleted: false,
    },
    { number: 2, at: Date.UTC(2026, 0, 3), type: "ban", targetId: "2", reason: "line\nbreak" },
  ];

  const csv = csvOf(records);
  assert.match(csv.split("\n")[0], /^number,at,type,/);
  assert.match(csv, /"said ""hi"", loudly"/, "a comma and a quote are quoted properly");
  assert.match(csv, /2026-01-02T00:00:00.000Z/, "dates are readable");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell("plain"), "plain");

  const json = exportOf({
    guildId: "g",
    settings: { ...DEFAULTS, logs: "c", guildId: "g" },
    records,
    now: 0,
  });

  assert.equal(json.guildId, "g");
  assert.equal(json.count, 2);
  assert.equal(json.cases.length, 2);
  assert.equal(json.settings.guildId, undefined, "the guild id lives at the top, not in settings");
  assert.equal(json.exportedAt, "1970-01-01T00:00:00.000Z");
});

await check("a dated backup is kept once a day, and old ones are pruned", () => {
  const dir = temporary();
  const file = path.join(dir, "beadle.db");

  const first = new Store(file);
  first.updateSettings("g", { logs: "x" });
  first.close();

  const second = new Store(file);
  second.close();

  const folder = path.join(dir, "backups");
  const today = new Date().toISOString().slice(0, 10);
  const todayFile = path.join(folder, `beadle-${today}.db`);
  assert.ok(fs.existsSync(todayFile), "booting a live file keeps a dated copy");

  for (const day of ["2020-01-01", "2020-01-02", "2020-01-03"]) {
    fs.writeFileSync(path.join(folder, `beadle-${day}.db`), "{}");
  }

  new Store(file, { backups: 2 }).close();

  const kept = fs.readdirSync(folder).sort();
  assert.equal(kept.length, 2, "only the newest ones are kept");
  assert.deepEqual(kept, [`beadle-2020-01-03.db`, `beadle-${today}.db`]);
  assert.equal(fs.existsSync(todayFile), true, "today survives the prune");

  fs.rmSync(dir, { recursive: true, force: true });
});

await check("the source files carry no comments", () => {
  const files = [
    "index.js",
    "src/antinuke.js",
    "src/automod.js",
    "src/bot.js",
    "src/cases.js",
    "src/commands.js",
    "src/config.js",
    "src/doctor.js",
    "src/duration.js",
    "src/export.js",
    "src/hierarchy.js",
    "src/logger.js",
    "src/prefix.js",
    "src/purge.js",
    "src/raid.js",
    "src/settings.js",
    "src/store.js",
    "scripts/check.js",
    "scripts/deploy.js",
  ];

  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /^\s*(?:\/\/|\/\*)/m, `${file} has a comment`);
    assert.doesNotMatch(source, /\s\/\/\s/m, `${file} has a trailing comment`);
  }
});

await check("the README documents every command and setting", () => {
  const readme = read("README.md");

  for (const command of commands) {
    assert.match(readme, new RegExp("`/" + command.name), `README never mentions /${command.name}`);
  }

  for (const name of Object.keys(SETTINGS)) {
    assert.match(readme, new RegExp("`" + name + "`"), `README never mentions ${name}`);
  }

  assert.match(readme, /npm run check/);
  assert.match(readme, /github\.com\/izzv\/beadle/);
});

await check("the docker build cannot copy secrets or runtime files", () => {
  const ignored = read(".dockerignore").split("\n").map((line) => line.trim());
  for (const entry of [".env", "node_modules", "data", ".git"]) {
    assert.ok(ignored.includes(entry), `.dockerignore is missing ${entry}`);
  }

  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /npm ci --omit=dev/);
  assert.match(dockerfile, /VOLUME \["\/app\/data"\]/);
});

await check(".env.example documents every variable the code reads", () => {
  const example = read(".env.example");
  for (const key of ["DISCORD_TOKEN", "CLIENT_ID", "GUILD_ID", "DB_FILE", "AUTOMOD_DEFAULT", "SWEEP_INTERVAL"]) {
    assert.match(example, new RegExp(`^${key}=`, "m"), `${key} is missing from .env.example`);
  }
});

await check("a start names the variable that is missing", async () => {
  const keys = ["DISCORD_TOKEN", "CLIENT_ID"];
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    lines.push(String(chunk));
    return write.call(process.stderr, chunk, ...rest);
  };

  for (const key of keys) delete process.env[key];

  try {
    assert.equal(await start(), 1, "start() tells index.js it failed");
    assert.match(lines.join(""), /DISCORD_TOKEN, CLIENT_ID/);
    assert.match(lines.join(""), /copy \.env\.example to \.env/);
  } finally {
    process.stderr.write = write;
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

await check("a corrupt file stops the bot before it talks to Discord", async () => {
  const dir = temporary();
  const file = path.join(dir, "beadle.db");
  fs.writeFileSync(file, "{ this is not json");

  const keys = ["DISCORD_TOKEN", "CLIENT_ID", "DB_FILE"];
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const lines = [];
  const write = process.stderr.write;

  process.env.DISCORD_TOKEN = "test-token";
  process.env.CLIENT_ID = "123456789";
  process.env.DB_FILE = file;
  process.stderr.write = (chunk, ...rest) => {
    lines.push(String(chunk));
    return write.call(process.stderr, chunk, ...rest);
  };

  try {
    assert.equal(await start(), 1);
    assert.match(lines.join(""), /not valid json/);
    assert.equal(fs.readFileSync(file, "utf8"), "{ this is not json", "and leaves the file alone");
  } finally {
    process.stderr.write = write;
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

if (failures.length) {
  console.log("");
  for (const { name, error } of failures) {
    console.log(`FAILED ${name}`);
    console.log(`  ${error?.message ?? error}`);
  }
  console.log("");
  console.log(`${passed} passed, ${failures.length} failed`);
  process.exit(1);
}

console.log("");
console.log(`${passed} checks passed`);
