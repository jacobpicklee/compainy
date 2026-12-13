import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { childEnvironment } from "./environment.ts";

const folder = { root: "/private/tmp/t", cache: "/private/tmp/t/cache", guard: "/private/tmp/t/guard" };

test("nothing that could bill someone or leak reaches the agent", () => {
  const parent = {
    PATH: "/bin", HOME: "/Users/o", USER: "o",
    ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "k", ANTHROPIC_BASE_URL: "http://x", ANTHROPIC_CUSTOM_HEADERS: "x",
    CLAUDE_CODE_OAUTH_TOKEN: "k", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1",
    AWS_SECRET_ACCESS_KEY: "k", GITHUB_TOKEN: "k", SSH_AUTH_SOCK: "/s", NODE_OPTIONS: "--x", SOMETHING_NEW: "1",
  };
  const env = childEnvironment(parent, folder);
  for (const name of Object.keys(parent).slice(3)) expect(env).not.toHaveProperty(name);
  expect(env).toMatchObject({ PATH: "/private/tmp/t/guard:/bin", HOME: "/Users/o", USER: "o" });
  expect(env.CLAUDE_CODE_TMPDIR).toBe(folder.root);
});

test("commands get 10 minutes, or up to 30 when asked", () => {
  expect(childEnvironment({}, folder)).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: "600000", BASH_MAX_TIMEOUT_MS: "1800000" });
});

test("cargo uses the owner's crates only when they are opened", () => {
  expect(childEnvironment({}, folder).CARGO_HOME).toBe("/private/tmp/t/cache/cargo");
  expect(childEnvironment({}, folder, [`${homedir()}/.cargo/registry`])).not.toHaveProperty("CARGO_HOME");
});
