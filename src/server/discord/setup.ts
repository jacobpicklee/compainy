// `bun run discord`: connects compAIny to a bot and a server of the owner's.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { REST } from "@discordjs/rest";
import { ApplicationFlags, PermissionFlagsBits, Routes } from "discord-api-types/v10";
import { messageOf } from "../errors.ts";
import { refusal } from "./api.ts";
import { saveSettings } from "./index.ts";

/** What the bot needs on the server. It isn't an admin. */
const RIGHTS = [
  "ViewChannel", "ManageChannels", "ManageWebhooks", "SendMessages", "SendMessagesInThreads", "CreatePublicThreads", "ManageThreads",
  "ReadMessageHistory", "AddReactions", "EmbedLinks", "AttachFiles",
] as const;

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}
const ask = (question: string) => prompt(question)?.trim() || stop("Nothing was changed.");

console.log(`1. Open https://discord.com/developers/applications, make a "New Application", and under "Bot" choose "Reset Token".
2. On Discord, switch on Settings > Advanced > Developer Mode. Then right-click your server and choose "Copy Server ID".
`);
Bun.spawnSync(["stty", "-echo"], { stdin: "inherit" });
const token = ask("The bot's token (it isn't shown):");
Bun.spawnSync(["stty", "echo"], { stdin: "inherit" });
console.log();
const guildId = ask("The server's ID:");
if (!/^\d{15,22}$/.test(guildId)) stop("That isn't a server ID. It's a long number. Nothing was changed.");

const rest = new REST({ version: "10" }).setToken(token);
try {
  const app = (await rest.get(Routes.currentApplication())) as { id: string; flags?: number };
  // Without this, messages arrive without their text.
  await rest.patch(Routes.currentApplication(), { body: { flags: (app.flags ?? 0) | ApplicationFlags.GatewayMessageContentLimited } });
  const home = process.env.COMPAINY_HOME || join(homedir(), ".compainy");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  saveSettings(home, { token, guildId });
  const isThere = await rest.get(Routes.guild(guildId)).then(() => true, (error) => (refusal(error) ? false : Promise.reject(error)));
  const rights = RIGHTS.reduce((sum, name) => sum | PermissionFlagsBits[name], 0n);
  const link = `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot%20applications.commands&permissions=${rights}&guild_id=${guildId}&disable_guild_select=true`;
  if (!isThere) console.log(`\nOpen this link to add the bot to your server:\n\n  ${link}`);
  console.log(`\n${isThere ? "The bot is on your server. Restart" : "Once it's there, restart"} compAIny, and your companies and the basement get their channels.`);
  // A bot that was added long ago may not have been allowed them.
  if (isThere) console.log(`\nIf /status and the other commands don't show up there, open this link once:\n\n  ${link}`);
} catch (error) {
  stop(refusal(error)?.code === 0 || /401|Unauthorized/i.test(messageOf(error)) ? "Discord doesn't know that token. Nothing was changed." : `That didn't work: ${messageOf(error)}`);
}
