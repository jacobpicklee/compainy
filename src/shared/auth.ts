// How the website proves it belongs to the owner. Agents' commands can reach the
// server's port too, so being on this computer isn't enough.
// - The API wants "Authorization: Bearer <key>".
// - The WebSocket can't send headers from a browser, so it offers two subprotocols:
//   SOCKET_PROTOCOL, and KEY_PROTOCOL followed by the key. The server only ever
//   answers with the first, so it never repeats the key.
// - The owner gets the key in a link's fragment, which browsers don't send anywhere.

export const SOCKET_PROTOCOL = "compainy";
export const KEY_PROTOCOL = "compainy.key.";

/** 32 random bytes as base64url, which is allowed in headers, subprotocols and links. */
export const KEY_PATTERN = /^[\w-]{43}$/;

// 127.0.0.1 and not localhost: localhost can also mean ::1, where an agent could
// serve a page of its own on the same port and be handed the key.
export const localAddress = (port: number) => `http://127.0.0.1:${port}`;
export const keyLink = (address: string, key: string) => `${address}/#key=${key}`;
