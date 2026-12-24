// What the bot asks Discord to do, in our own words. The tests have a pretend one.
import { DiscordAPIError, REST } from "@discordjs/rest";
import {
  ApplicationCommandOptionType, ApplicationCommandType, ButtonStyle, ChannelType, ComponentType, MessageFlags, OverwriteType, PermissionFlagsBits, Routes, TextInputStyle, ThreadAutoArchiveDuration,
} from "discord-api-types/v10";
import type {
  APIActionRowComponent, APIButtonComponent, APIChannel, APIMessage, APIThreadChannel, RESTGetAPIGuildResult, RESTPostAPIGuildChannelJSONBody,
  RESTPostAPIWebhookWithTokenJSONBody, RESTPutAPIApplicationGuildCommandsJSONBody,
} from "discord-api-types/v10";

/** Discord asks every bot to name itself. */
const USER_AGENT = "compAIny (https://discord.com, 1.0)";

export interface Hook {
  id: string;
  token: string;
}
export type Button =
  /** The id comes back when it is pressed. */
  | { id: string; label: string; look: "good" | "bad" | "plain" }
  /** Opens a page. */
  | { url: string; label: string };
/** What can be typed after a slash. */
export interface Command {
  name: string;
  description: string;
  /** One choice to make. The value comes back. */
  option?: { name: string; description: string; required: boolean; choices: { name: string; value: string }[] };
}
export interface Post {
  content: string;
  thread?: string;
  buttons?: Button[];
  /** PNGs, at most 10. */
  pictures?: { bytes: Uint8Array; caption: string }[];
  /** Somebody to notify, who has to be named in the text. */
  mention?: string;
}
/** Something written in a channel or a thread. */
export interface Said {
  id: string;
  /** Of the channel or the thread. */
  channel: string;
  author: string;
  /** When it was written. */
  at: number;
  text: string;
  attachments: { name: string; url: string; size: number; isText: boolean }[];
}
/** How an interaction on Discord is answered. The first answer has to come within three seconds. */
export interface Interaction {
  id: string;
  token: string;
}

export interface Discord {
  /** Who owns the server. Only they are listened to. */
  owner(): Promise<string>;
  /** Ids of the channels that are there, without threads. */
  channels(): Promise<string[]>;
  /** Ids of the threads that aren't archived. */
  threads(): Promise<string[]>;
  /** Only the server's owner and the bot can see what's in it. */
  createCategory(name: string): Promise<string>;
  renameCategory(category: string, name: string): Promise<void>;
  createChannel(category: string, name: string, topic: string): Promise<string>;
  /** Moves it into the category too. */
  updateChannel(channel: string, category: string, name: string, topic: string): Promise<void>;
  createHook(channel: string, name: string, face: Buffer): Promise<Hook>;
  updateHook(hook: Hook, name: string, face: Buffer): Promise<void>;
  /** Posts as whoever the hook belongs to. Returns the message's id. */
  post(hook: Hook, post: Post): Promise<string>;
  /** Changes the text and the buttons of a message. */
  edit(hook: Hook, message: string, post: Pick<Post, "content" | "buttons">): Promise<void>;
  removeButtons(hook: Hook, message: string, thread?: string): Promise<void>;
  /** Posts as the bot itself. */
  say(channel: string, content: string): Promise<void>;
  startThread(channel: string, message: string, name: string): Promise<string>;
  archive(thread: string): Promise<void>;
  typing(channel: string): Promise<void>;
  react(channel: string, message: string, emoji: string): Promise<void>;
  /** Oldest first, at most 100. */
  messagesAfter(channel: string, after: string): Promise<Said[]>;
  /** Only on this server, and in place of those that were there. */
  setCommands(commands: Command[]): Promise<void>;
  /** Answers a command or a press with a message, which only the one who asked sees unless it's `open` to all. */
  reply(interaction: Interaction, content: string, more?: { buttons?: Button[]; open?: boolean }): Promise<void>;
  /** Puts this text in the place of the message whose button was pressed. */
  replace(interaction: Interaction, content: string): Promise<void>;
  /** Takes note of a press without showing anything. */
  acknowledge(interaction: Interaction): Promise<void>;
  /** Tells only the one who pressed, after `acknowledge`. */
  whisper(interaction: Interaction, content: string): Promise<void>;
  /** Asks for a text, with a label of at most 45 characters. It comes back with `id`. */
  ask(interaction: Interaction, id: string, title: string, label: string): Promise<void>;
}

/** Why Discord refused, or null when it wasn't Discord, such as a lost connection. */
export const refusal = (error: unknown): { code: number; gone: boolean } | null =>
  error instanceof DiscordAPIError && error.status < 500
    ? { code: Number(error.code), gone: error.status === 404 }
    : null;

export const saidOf = (message: Pick<APIMessage, "id" | "channel_id" | "author" | "timestamp" | "content" | "attachments">): Said => ({
  id: message.id,
  channel: message.channel_id,
  author: message.author.id,
  at: Date.parse(message.timestamp),
  text: message.content,
  attachments: message.attachments.map(({ filename, url, size, content_type }) => ({ name: filename, url, size, isText: /^text\//.test(content_type ?? "") })),
});

const image = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;
// Discord doesn't let webhooks use its own name.
const allowed = (name: string) => name.replace(/discord|clyde/gi, (word) => `${word[0]}.`).slice(0, 80);
const NO_MENTIONS = { parse: [] };

const row = (buttons: Button[]): APIActionRowComponent<APIButtonComponent> => ({
  type: ComponentType.ActionRow,
  components: buttons.map((button) =>
    "url" in button
      ? { type: ComponentType.Button, label: button.label, url: button.url, style: ButtonStyle.Link }
      : { type: ComponentType.Button, label: button.label, custom_id: button.id, style: ({ good: ButtonStyle.Success, bad: ButtonStyle.Danger, plain: ButtonStyle.Secondary } as const)[button.look] },
  ),
});

export async function openDiscord(token: string, guildId: string): Promise<Discord> {
  const rest = new REST({ version: "10", userAgentAppendix: USER_AGENT }).setToken(token);
  rest.on("error", () => {});
  const app = (await rest.get(Routes.currentApplication())) as { id: string };
  const me = (await rest.get(Routes.user())) as { id: string };
  const guild = (await rest.get(Routes.guild(guildId))) as RESTGetAPIGuildResult;
  const channel = async (body: RESTPostAPIGuildChannelJSONBody) => ((await rest.post(Routes.guildChannels(guildId), { body })) as APIChannel).id;
  const privately = [
    { id: guildId, type: OverwriteType.Role, allow: "0", deny: String(PermissionFlagsBits.ViewChannel) },
    { id: me.id, type: OverwriteType.Member, allow: String(PermissionFlagsBits.ViewChannel), deny: "0" },
  ];

  return {
    owner: async () => guild.owner_id,
    channels: async () => ((await rest.get(Routes.guildChannels(guildId))) as APIChannel[]).map(({ id }) => id),
    threads: async () => ((await rest.get(Routes.guildActiveThreads(guildId))) as { threads: APIThreadChannel[] }).threads.map(({ id }) => id),
    createCategory: (name) => channel({ name, type: ChannelType.GuildCategory, permission_overwrites: privately }),
    renameCategory: async (id, name) => void (await rest.patch(Routes.channel(id), { body: { name } })),
    createChannel: (category, name, topic) => channel({ name, topic, type: ChannelType.GuildText, parent_id: category, permission_overwrites: privately }),
    updateChannel: async (id, category, name, topic) => void (await rest.patch(Routes.channel(id), { body: { name, topic, parent_id: category } })),
    async createHook(id, name, face) {
      const hook = (await rest.post(Routes.channelWebhooks(id), { body: { name: allowed(name), avatar: image(face) } })) as Required<Hook>;
      return { id: hook.id, token: hook.token };
    },
    updateHook: async (hook, name, face) => void (await rest.patch(Routes.webhook(hook.id), { body: { name: allowed(name), avatar: image(face) } })),
    async post(hook, { content, thread, buttons, mention, pictures = [] }) {
      const body: RESTPostAPIWebhookWithTokenJSONBody = {
        content,
        flags: MessageFlags.SuppressEmbeds,
        allowed_mentions: mention ? { users: [mention] } : NO_MENTIONS,
        ...(buttons && { components: [row(buttons)] }),
        ...(pictures.length && { attachments: pictures.map(({ caption }, id) => ({ id, description: caption })) }),
      };
      const files = pictures.map(({ bytes }, i) => ({ name: `${i + 1}.png`, data: bytes, contentType: "image/png" }));
      const query = new URLSearchParams({ wait: "true", ...(thread && { thread_id: thread }) });
      return ((await rest.post(Routes.webhook(hook.id, hook.token), { body, files, query, auth: false })) as APIMessage).id;
    },
    edit: async (hook, message, { content, buttons }) =>
      void (await rest.patch(Routes.webhookMessage(hook.id, hook.token, message), { body: { content, components: buttons?.length ? [row(buttons)] : [], allowed_mentions: NO_MENTIONS }, auth: false })),
    removeButtons: async (hook, message, thread) =>
      void (await rest.patch(Routes.webhookMessage(hook.id, hook.token, message), {
        body: { components: [], allowed_mentions: NO_MENTIONS },
        query: new URLSearchParams(thread && { thread_id: thread }),
        auth: false,
      })),
    say: async (id, content) => void (await rest.post(Routes.channelMessages(id), { body: { content, flags: MessageFlags.SuppressEmbeds, allowed_mentions: NO_MENTIONS } })),
    startThread: async (id, message, name) =>
      ((await rest.post(Routes.threads(id, message), { body: { name: name.slice(0, 100), auto_archive_duration: ThreadAutoArchiveDuration.OneWeek } })) as APIChannel).id,
    archive: async (thread) => void (await rest.patch(Routes.channel(thread), { body: { archived: true } })),
    typing: async (id) => void (await rest.post(Routes.channelTyping(id))),
    react: async (id, message, emoji) => void (await rest.put(Routes.channelMessageOwnReaction(id, message, encodeURIComponent(emoji)))),
    messagesAfter: async (id, after) =>
      ((await rest.get(Routes.channelMessages(id), { query: new URLSearchParams({ after, limit: "100" }) })) as APIMessage[]).map(saidOf).sort((a, b) => compareIds(a.id, b.id)),
    async setCommands(commands) {
      const body = commands.map(({ name, description, option }) => ({
        name, description, type: ApplicationCommandType.ChatInput,
        // Hidden from everybody but the owner and admins, and only the owner is answered.
        default_member_permissions: "0",
        ...(option && { options: [{ ...option, type: ApplicationCommandOptionType.String }] }),
      }));
      await rest.put(Routes.applicationGuildCommands(app.id, guildId), { body: body as RESTPutAPIApplicationGuildCommandsJSONBody });
    },
    // 4: a new message. 7: another text in the place of this one.
    reply: async ({ id, token }, content, { buttons, open = false } = {}) =>
      void (await rest.post(Routes.interactionCallback(id, token), {
        body: { type: 4, data: { content, flags: MessageFlags.SuppressEmbeds | (open ? 0 : MessageFlags.Ephemeral), allowed_mentions: NO_MENTIONS, ...(buttons && { components: [row(buttons)] }) } },
        auth: false,
      })),
    replace: async ({ id, token }, content) => void (await rest.post(Routes.interactionCallback(id, token), { body: { type: 7, data: { content, components: [], allowed_mentions: NO_MENTIONS } }, auth: false })),
    // 6: nothing changes on the screen. 9: a window with a text box.
    acknowledge: async ({ id, token }) => void (await rest.post(Routes.interactionCallback(id, token), { body: { type: 6 }, auth: false })),
    whisper: async ({ token }, content) => void (await rest.post(Routes.webhook(app.id, token), { body: { content, flags: MessageFlags.Ephemeral, allowed_mentions: NO_MENTIONS }, auth: false })),
    ask: async (interaction, id, title, label) =>
      void (await rest.post(Routes.interactionCallback(interaction.id, interaction.token), {
        auth: false,
        body: {
          type: 9,
          data: {
            custom_id: id,
            title: title.slice(0, 45),
            components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.TextInput, custom_id: "text", label, style: TextInputStyle.Paragraph, required: true, max_length: 4000 }] }],
          },
        },
      })),
  };
}

/** Discord's ids grow with time, and are too big for numbers. */
export const compareIds = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
