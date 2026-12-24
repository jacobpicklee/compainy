import { afterAll, expect, spyOn, test } from "bun:test";
import { access } from "./access.ts";

Object.assign(globalThis, { location: { hostname: "127.0.0.1" } });
const { api, basement } = await import("./api.ts");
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

test("the admin password goes as the raw body, only there, and is wiped afterwards", async () => {
  let sent = "";
  fetching.mockImplementationOnce((async (_: unknown, options: RequestInit) => {
    sent = new TextDecoder().decode(options.body as Uint8Array<ArrayBuffer>);
    return Response.json({ id: "o1" });
  }) as unknown as typeof fetch);
  const password = new TextEncoder().encode("hunter2 é");
  await basement.approveAsAdmin("o1", password, 3, ["i0", "i2"]);
  expect(sent).toBe("hunter2 é");
  const [address, options] = fetching.mock.lastCall!;
  expect(address).toBe("/api/basement/orders/o1/sudo");
  expect(options?.headers).toMatchObject({ "content-type": "application/octet-stream", "x-card-rev": "3", "x-items": "i0,i2" });
  expect(JSON.stringify([address, options?.headers])).not.toContain("hunter2");
  expect([...password].every((byte) => byte === 0)).toBe(true);
});

test("the admin password is also wiped when the server says no", async () => {
  fetching.mockResolvedValueOnce(Response.json({ error: "That isn't the password." }, { status: 403 }));
  const password = new TextEncoder().encode("wrong");
  await expect(basement.approveAsAdmin("o1", password, 1)).rejects.toMatchObject({ status: 403 });
  expect([...password].every((byte) => byte === 0)).toBe(true);
});

test("an answer without a body is fine", async () => {
  fetching.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await basement.stop()).toBeNull();
});
