// The basement mockup: the street with a basement under it, the server room, and everything
// in it that you can look at closely. Pretend data only (sample.ts). Where you are is in the
// hash (where.ts), so the packed page works as a single file.
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Held } from "./panels.tsx";
import { BasementRoom } from "./room.tsx";
import { basement, goLive, update, useBasement, type Basement } from "./sample.ts";
import { BasementStreet } from "./street.tsx";
import { go, THINGS, useWhere, type Thing } from "./where.ts";

function App() {
  const where = useWhere();
  const data = useBasement();
  useEffect(goLive, []);
  useEffect(() => {
    document.title = where.place === "street" ? "compAIny: the street" : where.thing ? `The basement: ${THINGS[where.thing]}` : "compAIny: the basement";
  }, [where]);
  if (where.place === "street") return <BasementStreet onBasement={() => go("basement")} />;
  const use = (thing: Thing) => {
    if (thing === "stop") return update((now) => ({ paused: !now.paused, tech: { ...now.tech, state: now.paused ? "idle" : "idle", doing: now.paused ? "Back to work" : "Paused by you" } }));
    go(thing);
  };
  return (
    <main>
      <h1 className="sr-only">The basement: tech support for this Mac</h1>
      <BasementRoom data={data} focus={where.thing} onUse={use} />
      {where.thing && <Held thing={where.thing} close={() => go("basement")} />}
    </main>
  );
}

// Published as an artifact, a new version reloads the page: what you changed in the pretend data comes back.
type Hot = { snapshot(take: () => unknown): void; ready?(start: (kept: unknown) => void): void; data?: unknown };
const hot = (window as { claude?: { hot?: Hot } }).claude?.hot;
hot?.snapshot(basement);
const start = (kept: unknown) => {
  if (kept && typeof kept === "object" && "metrics" in kept) update(() => kept as Basement);
  createRoot(document.getElementById("root")!).render(<App />);
};
if (hot?.ready) hot.ready(start);
else start(hot?.data);
