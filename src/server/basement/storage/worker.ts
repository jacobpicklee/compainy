// The program that walker.ts starts: reads questions from stdin, one JSON object a line, and
// answers them one after the other. Ends when its input closes.
import { readdirSync } from "node:fs";
import { empty, measure } from "./walk.ts";

export type Question =
  | { do: "measure"; path: string; skip: string[]; until: number }
  | { do: "list"; path: string }
  | { do: "empty"; path: string; dev: string; ino: string };

function answer(question: Question): unknown {
  switch (question.do) {
    case "measure":
      return measure(question.path, question.skip, question.until);
    case "list":
      return readdirSync(question.path, { withFileTypes: true }).map((entry) => ({ name: entry.name, folder: entry.isDirectory(), link: entry.isSymbolicLink() }));
    case "empty":
      return empty(question.path, question.dev, question.ino);
  }
}

for await (const line of console) {
  let reply: { answer: unknown } | { error: string };
  try {
    reply = { answer: answer(JSON.parse(line) as Question) };
  } catch (error) {
    reply = { error: String((error as { code?: string }).code ?? error) };
  }
  process.stdout.write(`${JSON.stringify(reply)}\n`);
}
