import "dotenv/config";

import { start } from "./src/bot.js";

const code = await start();
if (typeof code === "number" && code !== 0) process.exit(code);
