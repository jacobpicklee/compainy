import { expect, spyOn, test } from "bun:test";
import { DefaultRestOptions } from "@discordjs/rest";
import { openDiscord } from "./api.ts";

test("Discord gets pictures as files, each with its caption as the description", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const spy = spyOn(DefaultRestOptions, "makeRequest").mockImplementation((async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return Response.json({ id: "7", owner_id: "1" });
  }) as never);
  try {
    const api = await openDiscord("token", "5");
    expect(await api.post({ id: "8", token: "t" }, { content: "Look", thread: "9", pictures: [{ bytes: new Uint8Array([1, 2]), caption: "A phone" }] })).toBe("7");
  } finally {
    spy.mockRestore();
  }
  const { url, init } = requests.at(-1)!;
  expect(url).toContain("/webhooks/8/t?wait=true&thread_id=9");
  const form = init.body as FormData;
  expect(JSON.parse(form.get("payload_json") as string)).toMatchObject({ content: "Look", attachments: [{ id: 0, description: "A phone" }] });
  const file = form.get("files[0]") as File;
  expect([file.name, file.type, [...(await file.bytes())]]).toEqual(["1.png", "image/png", [1, 2]]);
});
