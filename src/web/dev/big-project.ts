// A card in a large Rust workspace, for checking that the website copes with
// long names, long documents, many tasks and a large diff.

export const BIG_NAME = "Lanternfish Deep-Sea Rendering Workspace and Asset Pipeline Cooperative";
export const BIG_PATH = "/Volumes/Work Drive/Projects 2026/lanternfish-renderer/lanternfish-workspace-with-thirteen-crates";
export const BIG_TITLE = "Stream terrain tiles from disk while the camera moves, so large worlds open in under two seconds and memory stays below 1.5 GB";

const CRATES = ["core", "math", "ecs", "assets", "stream", "terrain", "render", "shaders", "audio", "input", "editor", "cli", "bench"];

export const BIG_REQUIREMENTS = `## Goal

A world of any size opens quickly and never fills memory. Today \`lanternfish_terrain::World::load\` reads every tile before the first frame: 41 seconds and 9.8 GB for the Mariana sample.

${["Opening a world", "Moving around", "Memory", "When something goes wrong", "Tools", "Documentation"]
  .map(
    (part, p) => `## ${p + 1}. ${part}

${[1, 2, 3, 4, 5].map((n) => `${n}. The \`lanternfish_${CRATES[(p * 2 + n) % CRATES.length]}\` crate must keep its public functions working for existing callers, and any new behaviour is covered by a test that runs in under a second on a laptop without a graphics card.`).join("\n")}

This matters because people open the same world many times a day. A short wait, repeated, is what they complain about most, and the editor has to stay usable while tiles arrive in the background.`,
  )
  .join("\n\n")}

## Limits

| Measure | Today | Wanted | How it's measured |
|---|---|---|---|
| Time to first frame, Mariana sample | 41 s | under 2 s | \`cargo run -p lanternfish_bench --release -- open mariana\` |
| Peak memory, ten-minute flight | 9.8 GB | under 1.5 GB | \`cargo run -p lanternfish_bench --release -- flight --minutes 10\` |
| Longest stall | 380 ms | under 8 ms | same run, 99.9th percentile |

## Not included

- Streaming over a network.
- Changing the tile format on disk. Worlds saved by version 0.9 must open without converting.`;

export const BIG_DESIGN = `## Approach

A new \`TileStreamer\` in \`lanternfish_stream\` owns a fixed pool of buffers and two reader threads. The renderer asks for tiles by priority and draws a coarse parent until the fine tile arrives.

\`\`\`rust
pub struct TileStreamer<S: TileSource> { source: Arc<S>, pool: BufferPool, wanted: BinaryHeap<Request>, ready: crossbeam_channel::Receiver<(TileId, TileBuffer)> }
\`\`\`

| Crate | Change |
|---|---|
${CRATES.map((crate) => `| \`lanternfish_${crate}\` | ${crate === "stream" ? "New: `TileStreamer`, `BufferPool`, `TileSource`" : "Uses the streamer through `TileSource`, no other change"} |`).join("\n")}

## Order of work

The streamer comes first, then terrain and rendering in parallel, then the editor and the benchmark.`;

export const BIG_TASKS = [
  "Add a fixed-size buffer pool to lanternfish_stream that never allocates after start-up, with a test that counts allocations",
  "Read tiles on two background threads in priority order and cancel requests the camera has already left behind",
  "Replace the eager loop in lanternfish_terrain::World::load with requests to TileStreamer, keeping World::load for existing callers",
  "Draw the coarse parent tile while a fine tile is still loading, and blend between them over 200 ms to hide the change",
  "Upload tiles to the graphics card in slices of at most 2 ms per frame so that a burst of arrivals can't cause a stall",
  "Show a placeholder and one clear warning in the editor when a tile is missing or damaged, instead of closing the world",
  "Teach lanternfish_bench to open a world, fly a recorded path and report time to first frame, peak memory and stalls",
  "Document TileStreamer and the new memory limit in docs/streaming.md and link it from the workspace README",
];

export const BIG_ACCEPTANCE = [
  "cargo test --workspace --all-features passes with no new warnings from clippy",
  "The Mariana sample opens and the first frame is on screen in under two seconds on the reference laptop",
  "A world saved by version 0.9 opens without converting, checked with crates/lanternfish_terrain/tests/fixtures/v0_9_small_world.lft",
];

export const BIG_REPORT = `## What you get

Worlds now open in **1.6 seconds** instead of 41, and a ten-minute flight peaks at **1.2 GB**. Terrain further away looks coarse for a moment, then sharpens.

## How it was checked

- 412 tests pass across the 13 crates, 37 of them new.
- The longest stall in a ten-minute flight was 6.1 ms.

## Worth knowing

Very slow disks still show coarse terrain for a second or two after a sharp turn. A larger read-ahead would help, at the cost of memory. That would be a new card.`;

/** About 4,000 lines over 24 files. One of them has over 1,500. */
export const BIG_PATCH = Array.from({ length: 24 }, (_, f) => {
  const crate = CRATES[f % CRATES.length];
  const name = `crates/lanternfish_${crate}/src/${["streaming/tile_streamer", "lib", "budget"][f % 3]}_${f}.rs`;
  const groups = f === 3 ? 190 : 13;
  const body = Array.from({ length: groups }, (_, g) =>
    [
      `@@ -${g * 20 + 1},5 +${g * 20 + 1},7 @@ impl TileStreamer`,
      `     pub fn request_${g}(&mut self, id: TileId, priority: Priority) -> Result<(), StreamError> {`,
      `-        let tile = self.source.read_blocking(id)?;`,
      `-        self.tiles.insert(id, tile);`,
      `+        let buffer = self.pool.take().ok_or(StreamError::PoolExhausted { wanted: id, in_use: self.pool.in_use(), capacity: self.pool.capacity() })?;`,
      `+        self.wanted.push(Request { id, priority, buffer });`,
      `+        self.wake.notify_one();`,
      `         Ok(())`,
      `     }`,
    ].join("\n"),
  ).join("\n");
  return `diff --git a/${name} b/${name}\nindex 3b1c2aa..9f04e1d 100644\n--- a/${name}\n+++ b/${name}\n${body}\n`;
}).join("");
