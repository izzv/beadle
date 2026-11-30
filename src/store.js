import fs from "node:fs";
import path from "node:path";

import { createLogger } from "./logger.js";
import { DEFAULTS } from "./settings.js";

const log = createLogger("store");

const empty = () => ({ guilds: {}, cases: {}, raid: {}, watch: {} });

const MAX_BACKUPS = 7;

export const backupOf = (file) => `${file}.bak`;

export class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreError";
  }
}

function plain(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function shape(value) {
  if (!plain(value)) return null;

  const data = empty();
  for (const key of Object.keys(data)) {
    if (value[key] === undefined) continue;
    if (!plain(value[key])) return null;
    data[key] = value[key];
  }

  for (const [guildId, at] of Object.entries(data.raid)) {
    if (Number.isFinite(Number(at))) data.raid[guildId] = Number(at);
    else delete data.raid[guildId];
  }

  if (!plain(data.watch)) data.watch = {};

  for (const [guildId, bucket] of Object.entries(data.cases)) {
    if (!plain(bucket)) return null;
    if (bucket.list !== undefined && !plain(bucket.list)) return null;
    if (bucket.counter !== undefined && !Number.isFinite(bucket.counter)) return null;
    data.cases[guildId] = {
      counter: Number(bucket.counter ?? 0),
      list: bucket.list ?? {},
    };
  }

  return data;
}

export class Store {
  constructor(file, { automod = DEFAULTS.automod, backups = MAX_BACKUPS } = {}) {
    this.file = file;
    this.defaultAutomod = automod;
    this.backups = backups;
    this.data = empty();
    this.timer = null;
    this.lastFailure = null;
    this.read();
    this.rotate();
  }

  rotate(now = Date.now()) {
    if (!this.file || this.file === ":memory:" || this.backups <= 0) return [];
    if (!fs.existsSync(this.file)) return [];

    const folder = path.join(path.dirname(this.file), "backups");
    const extension = path.extname(this.file);
    const base = path.basename(this.file, extension);
    const day = new Date(now).toISOString().slice(0, 10);
    const target = path.join(folder, `${base}-${day}${extension}`);

    try {
      fs.mkdirSync(folder, { recursive: true });
      if (!fs.existsSync(target)) fs.copyFileSync(this.file, target);

      const kept = fs
        .readdirSync(folder)
        .filter((name) => name.startsWith(`${base}-`) && name.endsWith(extension))
        .sort();

      for (const name of kept.slice(0, Math.max(0, kept.length - this.backups))) {
        fs.unlinkSync(path.join(folder, name));
      }

      return kept;
    } catch (error) {
      log.warn(`could not keep a dated backup of ${this.file}: ${error?.message ?? error}`);
      return [];
    }
  }

  read() {
    if (!this.file || this.file === ":memory:") return this.data;

    let raw;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return this.data;
      throw new StoreError(`could not read ${this.file}: ${error?.message ?? error}`);
    }

    const hint = `nothing was changed; fix it, or copy ${backupOf(this.file)} over it if there is one`;

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new StoreError(`${this.file} is not valid json (${error?.message ?? error}), ${hint}`);
    }

    const data = shape(parsed);
    if (!data) throw new StoreError(`${this.file} does not look like a beadle database, ${hint}`);

    this.data = data;
    return this.data;
  }

  flush() {
    if (!this.file || this.file === ":memory:") return true;

    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`);

      if (fs.existsSync(this.file)) {
        try {
          fs.copyFileSync(this.file, backupOf(this.file));
        } catch {
          log.warn(`could not refresh ${backupOf(this.file)}`);
        }
      }

      fs.renameSync(temporary, this.file);
      this.lastFailure = null;
      return true;
    } catch (error) {
      const message = error?.message ?? String(error);
      if (this.lastFailure !== message) {
        this.lastFailure = message;
        log.error(`could not write ${this.file}: ${message}`);
      }
      return false;
    }
  }

  save() {
    if (this.timer || !this.file || this.file === ":memory:") return;

    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 250);
    this.timer.unref?.();
  }

  close() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return this.flush();
  }

  settings(guildId) {
    const saved = this.data.guilds[guildId] ?? {};

    return {
      ...DEFAULTS,
      automod: this.defaultAutomod,
      ...saved,
      guildId,
    };
  }

  updateSettings(guildId, patch) {
    const next = { ...this.settings(guildId), ...patch, guildId };
    this.data.guilds[guildId] = next;
    this.save();
    return next;
  }

  bucket(guildId) {
    if (!this.data.cases[guildId]) this.data.cases[guildId] = { counter: 0, list: {} };
    return this.data.cases[guildId];
  }

  nextCaseNumber(guildId) {
    const bucket = this.bucket(guildId);
    bucket.counter += 1;
    this.save();
    return bucket.counter;
  }

  addCase(record) {
    const number = this.nextCaseNumber(record.guildId);
    const saved = { number, ...record, at: record.at ?? Date.now() };
    this.bucket(record.guildId).list[number] = saved;
    this.save();
    return saved;
  }

  case(guildId, number) {
    return this.bucket(guildId).list[number] ?? null;
  }

  updateCase(guildId, number, patch) {
    const current = this.case(guildId, number);
    if (!current) return null;

    const next = { ...current, ...patch, number };
    this.bucket(guildId).list[number] = next;
    this.save();
    return next;
  }

  casesFor(guildId) {
    return Object.values(this.bucket(guildId).list).sort((a, b) => a.number - b.number);
  }

  recent(guildId, count = 10) {
    return this.casesFor(guildId).slice(-count).reverse();
  }

  casesForUser(guildId, userId) {
    return this.casesFor(guildId).filter((record) => record.targetId === userId);
  }

  casesBy(guildId, userId) {
    return this.casesFor(guildId).filter((record) => record.actorId === userId);
  }

  warnings(guildId, userId, { decayDays = 0, now = Date.now() } = {}) {
    const cutoff = Number(decayDays) > 0 ? now - Number(decayDays) * 86_400_000 : null;

    return this.casesForUser(guildId, userId).filter(
      (record) =>
        record.type === "warn" &&
        !record.deleted &&
        (cutoff === null || Number(record.at) >= cutoff),
    );
  }

  raidUntil(guildId) {
    return Number(this.data.raid?.[guildId] ?? 0) || 0;
  }

  setRaidUntil(guildId, at) {
    if (!this.data.raid) this.data.raid = {};

    if (Number(at) > 0) this.data.raid[guildId] = Number(at);
    else delete this.data.raid[guildId];

    this.save();
    return this.raidUntil(guildId);
  }

  watchState() {
    return this.data.watch ?? {};
  }

  setWatchState(state) {
    const before = JSON.stringify(this.data.watch ?? {});
    const after = JSON.stringify(state ?? {});
    if (before === after) return false;

    this.data.watch = state ?? {};
    this.save();
    return true;
  }

  activeBans(guildId) {
    return this.casesFor(guildId).filter(
      (record) => record.type === "ban" && record.expiresAt && !record.expired && !record.deleted,
    );
  }

  dueBans(now = Date.now()) {
    return Object.keys(this.data.cases).flatMap((guildId) =>
      this.activeBans(guildId).filter((record) => record.expiresAt <= now),
    );
  }

  counts(guildId) {
    const all = this.casesFor(guildId);
    const byType = {};
    for (const record of all) byType[record.type] = (byType[record.type] ?? 0) + 1;

    return { total: all.length, byType };
  }
}
