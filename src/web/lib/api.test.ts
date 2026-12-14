import { afterAll, expect, spyOn, test } from "bun:test";
import { access } from "./access.ts";

Object.assign(globalThis, { location: { hostname: "127.0.0.1" } });
const { api } = await import("./api.ts");
const fetching = spyOn(globalThis, "fetch");
afterAll(() => {
  fetching.mockRestore();
  Reflect.deleteProperty(globalThis, "location");
});

test("a picture comes as a file, with the key in a header and never in the address", async () => {
  const key = "k".repeat(43);
  access.useKey(key);
  fetching.mockResolvedValueOnce(new Response("pixels", { headers: { "content-type": "image/png" } }));
  const file = await api.picture("a/1");
  expect([file.type, await file.text()]).toEqual(["image/png", "pixels"]);
  const [address, options] = fetching.mock.lastCall!;
  expect(address).toBe("/api/pictures/a%2F1");
  expect(options?.headers).toEqual({ authorization: `Bearer ${key}` });
});

test("a picture that isn't there is an error like any other", async () => {
  fetching.mockResolvedValueOnce(Response.json({ error: "That picture doesn't exist." }, { status: 404 }));
  await expect(api.picture("gone")).rejects.toMatchObject({ message: "That picture doesn't exist.", status: 404 });
});
