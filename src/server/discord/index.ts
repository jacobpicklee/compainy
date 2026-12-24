// Connects compAIny to the owner's Discord server, if they have set that up. It's an extra:
// whatever goes wrong with Discord, the companies go on working.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApplicationCommandOptionType, ApplicationCommandType, GatewayDispatchEvents, InteractionType } from "discord-api-types/v10";
import type { APIInteraction, GatewayMessageCreateDispatchData } from "discord-api-types/v10";
import { z } from "zod";
import type { Basement } from "../basement/index.ts";
import type { Engine } from "../engine/index.ts";
import { messageOf } from "../errors.ts";
import { openDiscord, refusal, saidOf } from "./api.ts";
import { type Addresses, standing } from "./basement.ts";
import { Bot } from "./bot.ts";
import { connect } from "./gateway.ts";

const settings = z.object({ token: z.string().min(1), guildId: z.string().regex(/^\d+$/) });
export type DiscordSettings = z.infer<typeof settings>;

const fileOf = (home: string) => join(home, "discord.json");

export function saveSettings(home: string, value: DiscordSettings) {
  // Whoever has the token is the bot.
  writeFileSync(fileOf(home), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(fileOf(home), 0o600);
}

const AGAIN_MS = 30_000;

export interface DiscordOptions {
  engine: Engine;
  /** compAIny's data folder. */
  home: string;
  /** Missing when it couldn't open. */
  basement: Basement | undefined;
  addresses: () => Promise<Addresses>;
}

/** Returns what ends it. */
export function startDiscord({ engine, home, basement, addresses }: DiscordOptions): () => Promise<void> {
  if (!existsSync(fileOf(home))) return async () => {};
  basement?.onDiscord(standing(false));
  let stopped = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  let close = async () => {};

  const start = async () => {
    try {
      const { token, guildId } = settings.parse(JSON.parse(readFileSync(fileOf(home), "utf8")));
      const discord = await openDiscord(token, guildId);
      if (stopped) return;
      const bot = new Bot({ engine, discord, basement, addresses });
      const disconnect = connect({
        token,
        onReady: () => {
          console.log("Discord: connected.");
          basement?.onDiscord(standing(true));
          bot.ready();
        },
        onLost: () => basement?.onDiscord(standing(false)),
        onEvent: (type, data) => {
          if (type === GatewayDispatchEvents.MessageCreate) {
            const message = data as GatewayMessageCreateDispatchData;
            if (message.guild_id === guildId) bot.said(saidOf(message));
          } else if (type === GatewayDispatchEvents.InteractionCreate) interact(bot, data as APIInteraction);
        },
      });
      close = async () => {
        disconnect();
        await bot.stop();
      };
    } catch (error) {
      if (stopped) return;
      if (refusal(error) || error instanceof z.ZodError || error instanceof SyntaxError) {
        console.error(`Discord: can't connect. Run \`bun run discord\` to set it up again. ${messageOf(error)}`);
        return;
      }
      // Such as when the Mac has just started and isn't online yet.
      console.warn(`Discord: can't be reached, trying again shortly: ${messageOf(error)}`);
      again = setTimeout(start, AGAIN_MS);
    }
  };
  void start();

  return async () => {
    stopped = true;
    clearTimeout(again);
    await close();
  };
}

function interact(bot: Bot, interaction: APIInteraction) {
  const by = interaction.member?.user.id ?? "";
  if (interaction.type === InteractionType.MessageComponent) void bot.pressed(interaction, by, interaction.message.id, interaction.data.custom_id);
  if (interaction.type === InteractionType.ApplicationCommand && interaction.data.type === ApplicationCommandType.ChatInput) {
    const option = interaction.data.options?.[0];
    void bot.command(interaction, by, interaction.channel?.id ?? "", interaction.data.name, option?.type === ApplicationCommandOptionType.String ? option.value : undefined);
  }
  if (interaction.type === InteractionType.ModalSubmit) {
    const texts = interaction.data.components.flatMap((row) => ("components" in row ? row.components : [])).flatMap((item) => ("value" in item ? [item.value] : []));
    void bot.submitted(interaction, by, interaction.data.custom_id, texts.join("\n"));
  }
}
