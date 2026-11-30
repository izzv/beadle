import "dotenv/config";

import { REST, Routes } from "discord.js";

import { commands } from "../src/commands.js";
import { config, problems } from "../src/config.js";

const settings = config();
const missing = problems(settings);

if (missing.length) {
  console.error(`missing ${missing.join(", ")} in .env`);
  process.exit(1);
}

const rest = new REST({ version: "10" }).setToken(settings.token);

const route = settings.guildId
  ? Routes.applicationGuildCommands(settings.clientId, settings.guildId)
  : Routes.applicationCommands(settings.clientId);

const registered = await rest.put(route, { body: commands });

console.log(
  `registered ${registered.length} command${registered.length === 1 ? "" : "s"} ` +
    `${settings.guildId ? `in server ${settings.guildId}` : "globally"}`,
);
