import { expect, spyOn, test } from "bun:test";
import { DefaultRestOptions } from "@discordjs/rest";
import { type Discord, openDiscord } from "./api.ts";

/** What is asked of Discord, without asking it. */
async function asked(work: (api: Discord) => Promise<unknown>) {
  const requests: { url: string; init: RequestInit }[] = [];
  const spy = spyOn(DefaultRestOptions, "makeRequest").mockImplementation((async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return Response.json({ id: "7", owner_id: "1" });
  }) as never);
  try {
    await work(await openDiscord("token", "5"));
  } finally {
    spy.mockRestore();
  }
  // Without the three from connecting.
  return requests.slice(3);
}

test("Discord gets pictures as files, each with its caption as the description", async () => {
  const [{ url, init }] = (await asked(async (api) =>
    expect(await api.post({ id: "8", token: "t" }, { content: "Look", thread: "9", pictures: [{ bytes: new Uint8Array([1, 2]), caption: "A phone" }] })).toBe("7"),
  )) as [{ url: string; init: RequestInit }];
  expect(url).toContain("/webhooks/8/t?wait=true&thread_id=9");
  const form = init.body as FormData;
  expect(JSON.parse(form.get("payload_json") as string)).toMatchObject({ content: "Look", attachments: [{ id: 0, description: "A phone" }] });
  const file = form.get("files[0]") as File;
  expect([file.name, file.type, [...(await file.bytes())]]).toEqual(["1.png", "image/png", [1, 2]]);
});

test("commands are only for this server, and answers only for who asked", async () => {
  const press = { id: "10", token: "p" };
  const requests = await asked(async (api) => {
    await api.setCommands([{ name: "mode", description: "How", option: { name: "level", description: "What", required: true, choices: [{ name: "Assist", value: "assist" }] } }]);
    await api.reply(press, "Sure?", { buttons: [{ id: "yes", label: "Yes", look: "bad" }, { url: "https://example.com", label: "Look" }] });
    await api.reply(press, "Paused", { open: true });
    await api.replace(press, "Done");
    await api.edit({ id: "8", token: "t" }, "9", { content: "Over" });
  });
  const [commands, reply, open, replaced, edited] = requests.map(({ url, init }) => ({ method: init.method, url, body: JSON.parse(init.body as string) }));
  expect(commands).toMatchObject({ method: "PUT", url: expect.stringContaining("/applications/7/guilds/5/commands"), body: [{ name: "mode", type: 1, default_member_permissions: "0", options: [{ type: 3, name: "level", required: true }] }] });
  expect(reply).toMatchObject({ url: expect.stringContaining("/interactions/10/p/callback"), body: { type: 4, data: { flags: 68, components: [{ components: [{ custom_id: "yes", style: 4 }, { url: "https://example.com", style: 5 }] }] } } });
  expect(open!.body.data.flags).toBe(4);
  expect(replaced!.body).toMatchObject({ type: 7, data: { content: "Done", components: [] } });
  expect(edited).toMatchObject({ method: "PATCH", url: expect.stringContaining("/webhooks/8/t/messages/9"), body: { content: "Over", components: [] } });
});
