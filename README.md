<div align="center">

![license](https://img.shields.io/badge/license-MIT-d4a24c?style=for-the-badge)
![node](https://img.shields.io/badge/node-22.12%2B-d4a24c?style=for-the-badge&logo=node.js&logoColor=white)
![database](https://img.shields.io/badge/database-one%20json%20file-d4a24c?style=for-the-badge)
[![stars](https://img.shields.io/github/stars/izzv/beadle?style=for-the-badge&color=d4a24c)](https://github.com/izzv/beadle/stargazers)

<br>

<img src="assets/wordmark.svg" alt="beadle" width="300">

**A moderation bot that keeps its own records.**

<br>
</div>

## Contents

- [Why](#why)
- [Features](#features)
- [Getting started](#getting-started)
- [Permissions](#permissions)
- [Commands](#commands)
- [Prefix commands](#prefix-commands)
- [Settings](#settings)
- [Automod](#automod)
- [Anti-nuke](#anti-nuke)
- [Raid guard](#raid-guard)
- [How it works](#how-it-works)
- [What it does not do](#what-it-does-not-do)
- [Docker](#docker)
- [Contributing](#contributing)
- [License](#license)

## Why

Moderation bots are the part of a server nobody looks at until something goes
wrong. When it does, you want to know who did what, why, and how long it lasts,
without opening a dashboard somebody else hosts.

beadle does that. Every action becomes a numbered case with a reason, an actor
and a length. The cases live in one json file you can open, grep, back up or
delete. There is no database server, no web panel, no account to make, and no
per-server subscription.

## Features

- **Slash and prefix, one behaviour.** Every command works as `/ban` or
  `?ban`, with the same checks, cases and log lines. The prefix is a setting.
- **Cases, not chat logs.** Every ban, kick, timeout, warning, note and purge is
  a numbered case. `/case 12` shows it in full, months later.
- **Reasons that can be fixed.** `/reason 12 typo in the rule name` rewrites a
  case; `/deletecase` strikes it from the record without reusing the number.
- **Temporary bans.** `/ban duration:7d` lifts itself. A sweep every
  `SWEEP_INTERVAL` seconds checks the file, unbans what is due, and writes an
  `unban` case for it, so the record stays honest.
- **Warnings that escalate.** Set a threshold and an action; the warning that
  reaches it applies the timeout, kick or ban, and the warnings it used are
  marked spent so it does not happen twice. Warnings older than `warndecay`
  days stop counting, so three mistakes over three years is not a kick.
- **Hierarchy that holds.** Nobody moderates themselves, the owner or the bot,
  and a role at or above someone's highest is out of reach for them and for
  beadle. It refuses before Discord has to.
- **Notes nobody else sees.** `/note` is staff-only, kept on the record, never
  messaged to the person it is about.
- **A log channel that tells the story.** Every action posts an embed with the
  case number, the reason and the length, including automod removals and
  expiries.
- **Automod with an off switch per filter.** Invites, links, mention floods,
  spam windows, repeats, caps and emoji floods. Each is a setting, and the whole
  layer has its own master switch. Channels and roles you exempt are never
  filtered, so `#memes` can have its links.
- **A raid guard.** Turn it on and accounts younger than you allow are kicked on
  arrival, with the reason logged. Turn on `raidauto` and it comes on by itself
  when a burst of accounts joins, for thirty minutes at a time.
- **Anti-nuke.** Deleting channels or roles, or banning people, in bulk costs the
  actor every role they have. Handing out a dangerous permission is enough on its
  own. Either way it puts a case in the log channel, or a DM to the owner when
  there is none. Beadle is not fooled by a compromised admin account, and a role
  you trust is never counted. The counts survive a restart.
- **Escalation from automod.** Five removed messages in an hour is a ten minute
  timeout, automatically, with its own case.
- **`/doctor`.** One reply listing the log channel, roles, filters, appeal link,
  bot permissions and the message content intent, saying which are missing.
- **One json file.** `data/beadle.db` is json, named that way because that is
  what everyone looks for. A dated copy is kept in `data/backups` each day the
  bot starts, and `/export` hands you the cases whenever you want them.

## Getting started

1. Make an application at
   [discord.com/developers/applications](https://discord.com/developers/applications).
2. **Bot** → reset the token → copy it.
3. **Bot** → **Privileged Gateway Intents** → turn on **Server Members** and
   **Message Content**. Automod cannot read anything without the second one, and
   `/doctor` says so if it is off.
4. **OAuth2** → invite it with the `bot` and `applications.commands` scopes.
   Permissions are below, or just use `1099914374166`.
5. Install and run it:

```bash
git clone https://github.com/izzv/beadle.git
cd beadle
npm install
cp .env.example .env   # token and client id
npm run deploy         # registers the slash commands
npm start
```

6. In the server, run `/config logs` with the channel you want cases posted to,
   then `/doctor`. The bot works before that, but nobody sees what it did.

Global commands can take an hour to appear the first time. Put a `GUILD_ID` in
`.env` while you set things up and `npm run deploy` registers into that server
instantly instead.

## Permissions

| permission | why |
| --- | --- |
| View Channels | it has to see the channels it moderates |
| Send Messages | replies, and the log channel |
| Embed Links | case embeds |
| Read Message History | purge, and the automod checks |
| Manage Messages | deleting what automod catches, purging |
| Manage Channels | `/lock`, `/unlock`, `/slowmode` |
| Manage Roles | `/role`, and stripping a nuker's roles |
| Manage Nicknames | `/nick` |
| View Audit Log | anti-nuke counts who did what |
| Kick Members | `/kick`, the raid guard |
| Ban Members | `/ban`, `/softban`, `/unban`, temporary bans |
| Moderate Members | `/timeout`, `/untimeout` |

That is the integer `1099914374294` for an invite link. It does not need
Administrator, but it does need the two intents above.

## Commands

| command | what it does | who |
| --- | --- | --- |
| `/ban user [reason] [duration] [delete]` | ban for good, or for as long as you say | staff |
| `/unban user [reason]` | lift a ban, by id or name | staff |
| `/kick user [reason]` | remove someone without banning them | staff |
| `/softban user [reason]` | ban then unban, clearing a week of their messages | staff |
| `/timeout user duration [reason]` | mute for up to 28 days | staff |
| `/untimeout user [reason]` | lift a mute | staff |
| `/warn user [reason]` | add a warning, and escalate if it is the one that reaches the line | staff |
| `/warnings user` | what they are carrying, and what happens at the threshold | staff |
| `/delwarn number` | take one warning off the record | staff |
| `/note user note` | remember something about someone, privately | staff |
| `/history user` | every case they have, newest first | staff |
| `/case number` | one case in full | staff |
| `/reason number reason` | rewrite a case's reason | staff |
| `/deletecase number` | strike a case, keeping the number | staff |
| `/purge count [user] [contains] [bots]` | look through up to 500 messages and delete the ones that match | staff |
| `/slowmode seconds [channel]` | set a channel's rate limit, 0 turns it off | staff |
| `/lock [channel] [reason]` | stop `@everyone` from talking | staff |
| `/unlock [channel] [reason]` | let them talk again | staff |
| `/role add\|remove user role` | give or take a role | staff |
| `/nick user [name]` | change or clear a nickname | staff |
| `/modstats [user]` | how many cases someone has taken | staff |
| `/config setting [value]` | everything in the table below except the filters | Manage Server |
| `/automod setting [value]` | the filters, and the channels and roles they skip | Manage Server |
| `/export [format]` | download this server's cases as `json` or `csv` | Manage Server |
| `/doctor` | says what is missing or broken in the setup | Manage Server |
| `/help` | every command, and the prefix in this server | everyone |
| `/about` | version, uptime, source link | everyone |

Staff means Moderate Members, or the role set with `/config staff`. Discord's
default permissions hide the staff commands from everyone else, so members
never see a command they cannot use.

Every command in that table also works as a plain-text command with the prefix
this server sets. See [prefix commands](#prefix-commands).

## Prefix commands

The prefix is `?` until a server changes it with `/config prefix`, and every
slash command has a prefix form. People who moderate all day type faster than
they click, and a prefix keeps the same case numbers, reasons and hierarchy
checks.

```
?ban @someone 7d 3600 posting invites
?timeout @someone 10m cooling off
?warn @someone second warning for the same thing
?purge 50 @someone spam
?case 12
?reason 12 was actually the wrong member
```

The arguments go in the same order the slash command shows, with three rules:

- a mention or an id both work for people, channels and roles
- the last argument of a command can be a whole sentence without quotes
- anything before that which needs spaces goes in `"quotes"`

So `?ban @someone 7d 3600 "posting invites in #general"` is the careful form of
the first example. `/help` at any time shows the list, and the prefix it is on.

A word after the prefix that is not a command is left alone. Somebody typing
`?` or `?what` in a conversation gets no reply, because that is chat, not a
command with an argument missing.

Mentioning the bot works instead of the prefix: `<@beadle> kick @someone bye`.
That is useful when somebody forgets the prefix, and it costs nothing.

Prefix replies are ordinary messages, not ephemeral ones, so whoever ran the
command sees the case number in the channel. Automod never filters a message
that starts with the prefix, and the staff checks are the same ones the slash
commands use, so nobody gains a way around them by typing instead of clicking.

A prefix of `?` and a prefix of `!` behave the same; `/config prefix` takes up
to three characters and refuses anything with a space in it.

## Settings

All of these are per server. The filter settings, `invites` through
`exemptroles`, are `/automod`; everything else, including the master `automod`
switch, is `/config`. Both work as a prefix command too, like
`?automod links off`.

| setting | default | what it does |
| --- | --- | --- |
| `logs` | none | every action posts here with its case number |
| `staff` | none | a second role allowed to moderate |
| `prefix` | `?` | what starts a plain-text command, up to three characters |
| `dm` | on | message the person when something is done to them |
| `appeal` | none | where to appeal, shown in that message |
| `colour` | `#d4a24c` | the colour on informational embeds |
| `automod` | on | the whole automod layer |
| `invites` | on | delete messages with a server invite |
| `links` | off | delete messages with a link |
| `linkallow` | `tenor.com,giphy.com` | domains the link filter lets through |
| `spam` | `6` | messages inside the window that count as spam, 0 is off |
| `spamwindow` | `8` | how many seconds that window is |
| `mentions` | `6` | mentions in one message before it is removed, 0 is off |
| `caps` | `70` | percentage of capitals that counts as shouting, 0 is off |
| `emojis` | `10` | emojis in one message before it is removed, 0 is off |
| `duplicates` | on | the same message three times in a row |
| `exemptchannels` | none | channels automod never looks at |
| `exemptroles` | none | roles automod never looks at |
| `warnthreshold` | `3` | warnings that trigger the action below, 0 is off |
| `warnaction` | `timeout` | `timeout`, `kick`, `ban` or `none` |
| `warntimeout` | `60` | minutes the timeout lasts when warnings reach the line |
| `warndecay` | `30` | days a warning counts toward that line, 0 keeps them forever |
| `antinuke` | on | watch the audit log for someone deleting or banning in bulk |
| `nukethreshold` | `5` | destructive actions that trip it, 0 is off |
| `nukewindow` | `60` | seconds those actions are counted over |
| `trusted` | none | a role anti-nuke never counts, for your cleanup crew |
| `raid` | off | kick accounts younger than `minage` on arrival |
| `raidauto` | off | turn the raid guard on by itself when a burst of accounts joins |
| `raidjoins` | `8` | joins inside the window that count as a raid |
| `raidwindow` | `20` | seconds those joins are counted over |
| `minage` | `7` | days an account needs while raid mode is on |

`/config` with no value clears a channel, role or text setting, and shows the
error for a number or a switch. The two exemption lists take mentions or ids:
`/automod exemptchannels #memes #bot-spam` replaces the list, and
`/automod exemptchannels` on its own clears it.

## Automod

Messages are checked in a fixed order, and the first filter that matches is the
reason recorded: invites, links, mentions, spam, repeats, caps, emojis. That
means a message that is both shouting and an invite is recorded as an invite,
which is the more useful reason to read later.

Removals are cases of type `automod`, posted to the log channel with the filter
and what it saw (`12 emojis in one message`). People with Manage Messages, and
the staff role, are never filtered. Bots are never filtered either.

`exemptchannels` and `exemptroles` are the per-server version of that. A channel
on the list skips every filter, and so does anyone with a role on the list. That
is how `#memes` keeps its links and how your event host posts their invite
without a case, without handing them Manage Messages.

Five removals for the same person inside an hour applies a ten minute timeout
with its own case. That number is deliberate and not a setting: it is high
enough that a busy conversation does not trip it, and low enough that someone
pasting invites stops.

The link filter allows anything on `linkallow`, including subdomains, so
`tenor.com` lets `cdn.tenor.com` through. Everything else is a link.

## Anti-nuke

Somebody with a moderator role can delete a server in under a minute. Anti-nuke
is the answer to that: beadle reads the audit log, counts deleted channels,
deleted roles and bans per person, and when one person passes
`nukethreshold` inside `nukewindow` seconds, they lose every role and the log
channel gets a case that says what they did. Granting `Administrator`,
`Manage Guild`, `Manage Roles`, `Manage Channels`, `Ban Members` or
`Manage Webhooks` to a role does not wait for a threshold: one grant costs the
actor their roles and gets its own `escalation` case, because that is how a
stolen account takes a server without deleting anything. Deletes and bans still
need `nukethreshold` of them inside the window.

```
/config antinuke on          (the default)
/config nukethreshold 5      (0 turns it off)
/config nukewindow 60        (10 to 300 seconds)
```

Worth knowing before you rely on it:

- Beadle counts by whoever the audit log names, so it works against any client,
  not just commands it saw.
- It never counts its own actions, so a `/purge` or a `/ban` by beadle cannot
  trip it.
- `/config trusted` is the release valve: anyone with that role is never counted
  and never stripped. Give it to whoever does real cleanups — an admin deleting
  a category of dead channels on purpose should not lose their roles for it.
- If no log channel is set, the case still goes to the guild owner by DM. A
  nuke is not something to find out about later because `/config logs` was
  never run, and the DM says exactly that.
- The server owner cannot be stripped. Their actions are still written to the
  log as a case, and nothing else happens.
- Stripping roles is the response on purpose: it is the one punishment that
  leaves the person in the server, so a false positive during a busy raid costs
  a role list, not an account.
- Counts are written to the same json file as the cases, so a restart in the
  middle of a raid picks up where it left off instead of starting from zero.
  Anything older than the window is dropped on the way in.
- A permission grant is acted on immediately, whatever `nukethreshold` is set
  to, and the case names the role and the permissions. Removing a permission, or
  saving a role whose permissions did not change, is not a grant and is ignored.
  `/config antinuke off` is the only thing that turns this off.
- It needs View Audit Log, and Manage Roles to do the stripping. `/doctor`
  lists both with the rest.

## Raid guard

`/config raid on` kicks accounts younger than `minage` days as they join, and
writes a case for each. That is for the raid you can see coming.

`/config raidauto on` is for the one you cannot. Beadle counts joins per
server; when `raidjoins` accounts arrive inside `raidwindow` seconds it turns
the guard on by itself for thirty minutes, writes a `raidmode` case saying how
many joined, and messages the owner if there is no log channel to say it in.
The next thirty minutes of joins are checked against `minage`, and the guard
turns itself off again when the window runs out.

```
/config raidauto on
/config raidjoins 8      (3 to 100)
/config raidwindow 20    (5 to 300 seconds)
/config minage 7
```

Worth knowing:

- It is off by default. Turning it on means a busy launch or a front-page post
  that brings eight people in twenty seconds will kick the accounts that are
  too new, so set `raidjoins` and `minage` for your server first.
- `/config raid off` while it is on stops it immediately, and the automatic
  guard will not fight you back until the next burst.
- Kicks need Kick Members, and a role above theirs. `/doctor` says if either is
  missing.

## How it works

`data/beadle.db` holds two things: settings per server, and cases per server
with a counter. It is written on a 250ms timer, atomically, so a burst of cases
is one write and a crash mid-write leaves the old file alone. Every successful
write leaves the version before it in `data/beadle.db.bak`.

If the file is corrupt the bot refuses to boot and says which file and why,
rather than starting empty and writing over it. That is the one behaviour worth
knowing before you deploy it: a broken file is a stop, not a fresh start.

Each time the bot starts on an existing file it copies that file to
`data/backups/beadle-YYYY-MM-DD.db`, once per day, and keeps the newest seven.
The `.bak` file is the previous write; the dated folder is the version from
before the day went wrong.

Temporary bans are checked by a timer, not by sleeping until they are due, so a
restart does not lose them. When a ban is due the bot marks it expired, unbans
the id, and writes an `unban` case that names the ban it came from. If the ban
was already lifted by hand, the case still gets written and the log says so.

Cases are never deleted. `/deletecase` marks a case removed and keeps its number,
so `#12` means the same thing forever. `/delwarn` does the same for warnings,
which is why a warning can stop counting without the history losing it.

## What it does not do

Deliberately, for now:

- no web dashboard
- no tickets or support channels
- no music, levels or economy
- no appeal portal, only a link to yours
- no translations

If you need a dashboard, [Sapphire](https://sapphirejs.dev) or
[Discord Tickets](https://discordtickets.app) do more. beadle is the one you can
read in an afternoon.

## Docker

```bash
docker build -t beadle .
docker run -d --env-file .env \
  -v "$PWD/data:/app/data" \
  beadle
```

Or `docker compose up -d`, which does the same thing with `docker-compose.yml`.

The volume matters. Without it you lose every case when the container is
replaced, and the cases are the point.

## Contributing

Issues and pull requests are welcome. `npm run check` runs the tests without a
token, a database or a Discord connection, so run that before sending anything.
The tests cover the parts where being wrong is quiet: lengths, hierarchy,
filters, case numbering, escalation and the file.

## License

MIT, see [LICENSE](LICENSE). Not affiliated with or endorsed by Discord Inc.
