export interface DiffFile {
  name: string;
  note: string | null;
  added: number;
  removed: number;
  lines: { kind: "add" | "remove" | "hunk" | "same"; text: string }[];
}

/** Splits a unified git diff into files. */
export function parseDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let inHunk = false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      file = { name: /^diff --git "?a\/.*? "?b\/(.*?)"?$/.exec(line)?.[1] ?? line.slice(11), note: null, added: 0, removed: 0, lines: [] };
      files.push(file);
      inHunk = false;
    } else if (!file) {
      continue;
    } else if (line.startsWith("@@")) {
      inHunk = true;
      file.lines.push({ kind: "hunk", text: line });
    } else if (inHunk) {
      if (line.startsWith("+")) file.added++;
      if (line.startsWith("-")) file.removed++;
      file.lines.push({ kind: line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "same", text: line });
    } else if (line.startsWith("new file")) file.note = "new file";
    else if (line.startsWith("deleted file")) file.note = "deleted";
    else if (line.startsWith("rename from ")) file.note = `renamed from ${line.slice(12)}`;
    else if (line.startsWith("Binary files")) file.note = file.note ? `${file.note}, not text` : "not text";
  }
  return files;
}
