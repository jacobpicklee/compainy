// A Discord server in memory, for the tests.
import { DiscordAPIError } from "@discordjs/rest";
import type { Button, Command, Discord, Hook, Interaction, Post, Said } from "./api.ts";

export const OWNER = "1";
export const press: Interaction = { id: "i", token: "t" };
export const refused = (status: number, code: number) => new DiscordAPIError({ code, message: "No" }, code, status, "POST", "url", { body: undefined, files: undefined });

export interface Posted extends Post {
  id: string;
  as: string;
  channel: string;
}

export class Pretend implements Discord {
  next = 100;
  offline = false;
  places: { id: string; name: string; topic?: string; parent?: string; isThread?: boolean; archived?: boolean }[] = [];
  hooks = new Map<string, { name: string; channel: string }>();
  posts: Posted[] = [];
  history: Said[] = [];
  reactions: string[] = [];
  whispers: string[] = [];
  asked: string[] = [];
  commands: Command[] = [];
  /** What the one who pressed or typed something was answered. */
  replies: { content: string; buttons?: Button[]; open?: boolean }[] = [];
  /** When the owner writes. */
  now = Date.now;
  private id = () => String(this.next++);
  private reach(place?: string) {
    if (this.offline) throw new Error("fetch failed");
    if (place && !this.places.some(({ id }) => id === place)) throw refused(404, 10003);
  }
  private place(fields: Omit<Pretend["places"][number], "id">) {
    const id = this.id();
    this.places.push({ id, ...fields });
    return id;
  }

  owner = async () => OWNER;
  channels = async () => (this.reach(), this.places.filter(({ isThread }) => !isThread).map(({ id }) => id));
  threads = async () => (this.reach(), this.places.filter(({ isThread, archived }) => isThread && !archived).map(({ id }) => id));
  createCategory = async (name: string) => (this.reach(), this.place({ name }));
  createChannel = async (parent: string, name: string, topic: string) => (this.reach(parent), this.place({ name, topic, parent }));
  renameCategory = async (id: string, name: string) => (this.reach(id), void Object.assign(this.places.find((place) => place.id === id)!, { name }));
  updateChannel = async (id: string, parent: string, name: string, topic: string) => (this.reach(id), this.reach(parent), void Object.assign(this.places.find((place) => place.id === id)!, { name, topic, parent }));
  async createHook(channel: string, name: string) {
    this.reach(channel);
    const id = this.id();
    this.hooks.set(id, { name, channel });
    return { id, token: "secret" };
  }
  updateHook = async (hook: Hook, name: string) => void (this.hooks.get(hook.id)!.name = name);
  async post(hook: Hook, post: Post) {
    const known = this.hooks.get(hook.id);
    this.reach();
    if (!known) throw refused(404, 10015);
    const channel = post.thread ?? known.channel;
    this.reach(channel);
    const id = this.id();
    this.posts.push({ ...post, id, as: known.name, channel });
    return id;
  }
  async edit(hook: Hook, message: string, { content, buttons }: Pick<Post, "content" | "buttons">) {
    const known = this.hooks.get(hook.id);
    this.reach();
    if (!known) throw refused(404, 10015);
    const post = this.posts.find(({ id, as }) => id === message && as === known.name);
    if (!post) throw refused(404, 10008);
    Object.assign(post, { content, buttons });
  }
  async removeButtons(_: Hook, message: string, _thread?: string) {
    this.reach();
    const post = this.posts.find(({ id }) => id === message)!;
    post.buttons = undefined;
  }
  say = async (channel: string, content: string) => (this.reach(channel), void this.posts.push({ id: this.id(), as: "bot", channel, content }));
  startThread = async (parent: string, _: string, name: string) => (this.reach(parent), this.place({ name, parent, isThread: true }));
  archive = async (thread: string) => void (this.places.find(({ id }) => id === thread)!.archived = true);
  typing = async () => {};
  react = async (_: string, message: string, emoji: string) => void this.reactions.push(`${emoji} ${message}`);
  messagesAfter = async (channel: string, after: string) => (this.reach(channel), this.history.filter((said) => said.channel === channel && Number(said.id) > Number(after)));
  setCommands = async (commands: Command[]) => void (this.reach(), (this.commands = commands));
  reply = async (_: Interaction, content: string, more = {}) => void this.replies.push({ content, ...more });
  replace = async (_: Interaction, content: string) => void this.replies.push({ content });
  acknowledge = async () => {};
  whisper = async (_: Interaction, content: string) => void this.whispers.push(content);
  ask = async (_: Interaction, id: string) => void this.asked.push(id);

  /** Discord removes a channel's threads and webhooks with it. */
  remove(channel: string) {
    const { id } = this.places.find(({ name }) => name === channel)!;
    this.places = this.places.filter((place) => place.id !== id && !(place.isThread && place.parent === id));
    for (const [hook, { channel }] of this.hooks) if (channel === id) this.hooks.delete(hook);
  }
  write(channel: string, text: string, author = OWNER): Said {
    const said = { id: this.id(), channel, author, at: this.now(), text, attachments: [] };
    this.history.push(said);
    return said;
  }
}
