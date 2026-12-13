// A clickable try-out of the building: sample companies, the real office.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { isChristmas, type ChristmasSetting, type OfficeTheme } from "../../../shared/theme.ts";
import type { Column, Role } from "../../../shared/types.ts";
import { person as figureOf, type Look } from "../../office/art/art.ts";
import { Building } from "../../office/building.tsx";
import type { Use } from "../../office/layout.ts";
import { lookOf } from "../../office/looks.ts";
import { Room, type Teammate } from "../../office/room.tsx";
import { THEMES } from "../themes.ts";
import { useCompanies, isAsking, type Action, type Co, type Note, type Person } from "./sample.ts";

const ROLE: Record<Role, string> = { pm: "Project Manager", architect: "Architect", senior_dev: "Senior Developer", junior_dev: "Junior Developer", qa: "QA" };
const COLUMNS: [Column, string][] = [["inbox", "Inbox"], ["pm_review", "Being read"], ["design", "Design"], ["in_progress", "Building"], ["qa", "Testing"], ["approval", "For you"], ["done", "Done"]];
const looks = new Map<string, Look>();
const look = ({ role, seed }: Person) => {
  const key = `${role} ${seed}`;
  if (!looks.has(key)) looks.set(key, lookOf({ role, spriteSeed: seed }));
  return looks.get(key)!;
};

type Place = "street" | string;
type Near = { what: Use | "card" | "person" | "lease"; id?: string; n?: number } | null;

// ?at=guild&skip=8&christmas=off, and to try something out: &hour=21.5&theme=greenhouse&outside=space
const params = new URLSearchParams(location.search);
const themeOf = (co: Co): OfficeTheme | null => {
  const theme = THEMES[params.get("theme") ?? co.theme ?? ""] ?? null;
  const outside = params.get("outside") as OfficeTheme["outside"] | null;
  return theme && outside ? (outdoors[co.id] ??= { ...theme, outside }) : theme;
};
const outdoors: Record<string, OfficeTheme> = {};

function App() {
  const [all, act] = useCompanies();
  const [place, setPlace] = useState<Place>(params.get("at") ?? "street");
  const [near, setNear] = useState<Near>(null);
  const [doors, setDoors] = useState<"away" | "shut">("away");
  const [entering, setEntering] = useState<string | null>(null);
  const [skip, setSkip] = useState(Number(params.get("skip") ?? 0));
  const [party, setParty] = useState(0);
  const now = new Date(useMinute());
  const hour = (Number(params.get("hour") ?? now.getHours() + now.getMinutes() / 60) + skip) % 24;
  const christmas = isChristmas((params.get("christmas") ?? "auto") as ChristmasSetting, now);

  const go = (to: Place) => {
    if (doors === "shut") return;
    setNear(null);
    if (place === "street") setEntering(to);
    setTimeout(() => setDoors("shut"), place === "street" ? 260 : 0);
    setTimeout(() => {
      setPlace(to);
      setEntering(null);
    }, 900);
    setTimeout(() => setDoors("away"), 1250);
  };

  const co = all.find(({ id }) => id === place);
  return (
    <>
      {co ? (
        <Office key={co.id} co={co} all={all} act={act} hour={hour} christmas={christmas} near={near} setNear={setNear} go={go} onClock={() => setSkip(skip + 3)} onParty={() => setParty(party + 1)} />
      ) : (
        <Building
          hour={hour} christmas={christmas} entering={entering}
          storeys={all.map((co) => ({ id: co.id, name: co.name, lights: !co.paused, theme: themeOf(co), people: co.team.map((p) => ({ role: p.role, look: look(p), state: p.state, asking: isAsking(co, p.role) })) }))}
          labelOf={(id) => {
            const co = all.find((co) => co.id === id);
            return co ? `${co.name}. ${co.asks.length ? "Somebody is waiting for you" : "Nobody needs you"}` : "An empty floor. Start a company here";
          }}
          onFloor={(id) => (id === "new" ? setNear({ what: "lease" }) : go(id))}
        />
      )}
      {near?.what === "lease" && <Lease act={act} close={() => setNear(null)} />}
      <div className="doors" data-shut={doors === "shut" || undefined} aria-hidden="true"><i /><i /></div>
      {party > 0 && <Confetti key={party} />}
    </>
  );
}

function useMinute() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// ---- The office ------------------------------------------------------------

interface OfficeProps {
  co: Co; all: Co[]; act: (action: Action) => void; hour: number; christmas: boolean;
  near: Near; setNear(near: Near): void; go(to: Place): void; onClock(): void; onParty(): void;
}

function Office({ co, all, act, hour, christmas, near, setNear, go, onClock, onParty }: OfficeProps) {
  const team = useMemo(
    () => co.team.map((p): Teammate => {
      const asking = isAsking(co, p.role);
      return { id: p.role, role: p.role, name: p.name, look: look(p), state: p.state, asking, about: `${p.name}, ${ROLE[p.role]}. ${asking ? "Waiting for you at your desk" : p.doing}` };
    }),
    [co.team, co.asks],
  );
  const notes = COLUMNS.map(([column]) => co.notes.filter((note) => note.column === column).map(({ colour }) => colour));
  const papers = co.asks.filter(({ kind }) => kind === "approval").length;
  const close = () => setNear(null);
  const labels: Record<Use, string> = {
    board: "The task board", lift: "The elevator, to other floors and the street", papers: papers ? "Papers on your desk to look at" : "Your tray, empty", computer: "Your computer",
    whiteboard: "The whiteboard, with the current plan", shelf: "The bookshelf, with finished work", news: "Today's paper", clock: "The clock", lights: co.paused ? "Turn the lights on and start work again" : "Turn the lights off and pause work",
  };
  const use = (what: Use) => (what === "lights" ? act({ do: "pause", id: co.id }) : what === "clock" ? onClock() : setNear({ what }));
  const focus = near ? (near.what === "person" ? near.id! : near.what === "card" ? "board" : near.what) : null;
  const props = { co, act, close };
  const card = near?.n !== undefined ? co.notes.find(({ n }) => n === near.n) : undefined;
  const approval = co.asks.find(({ kind }) => kind === "approval");
  const openCard = (n: number) => setNear({ what: "card", n });
  const asked = co.notes.find(({ n }) => n === approval?.card);
  const approved = () => {
    close();
    onParty();
  };

  return (
    <>
      <Room
        theme={themeOf(co)}
        team={team} labels={labels} notes={notes} papers={papers} paperwork={{ senior_dev: 2, junior_dev: 1, qa: 1 }} lights={!co.paused} hour={hour} christmas={christmas}
        handoff={co.handoff} saying={co.saying} focus={focus} liftOpen={near?.what === "lift"} onUse={use}
        onPerson={(id) => setNear({ what: "person", id })}
      />
      {near?.what === "board" && <Board {...props} open={openCard} />}
      {near?.what === "card" && card && <Sheet {...props} note={card} approved={approved} back={() => setNear({ what: "board" })} />}
      {near?.what === "papers" && (asked ? <Sheet {...props} note={asked} approved={approved} /> : <Near kind="tray" label="Your tray" close={close}><h2>Nothing to look at</h2><p>When the team finishes something, it lands here for you to approve.</p></Near>)}
      {near?.what === "person" && <Talk {...props} who={near.id as Role} open={(n) => setNear({ what: "papers", n })} />}
      {near?.what === "lift" && <Lift all={all} here={co.id} go={go} close={close} />}
      {near?.what === "computer" && <Computer {...props} />}
      {near?.what === "whiteboard" && <Whiteboard {...props} />}
      {near?.what === "shelf" && <Shelf {...props} open={openCard} />}
      {near?.what === "news" && <Paper {...props} hour={hour} />}
    </>
  );
}

/** Something from the room, held close. Clicking next to it or pressing Escape puts it back. */
function Near({ kind, label, close, children, talking }: { kind: string; label: string; close(): void; children: ReactNode; talking?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={talking ? "near clear" : "near"} aria-label={label} onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => event.target === event.currentTarget && close()}>
      <div className={`prop ${kind}`} tabIndex={-1} autoFocus>
        {!talking && <PutBack close={close} />}
        {children}
      </div>
    </dialog>
  );
}

const PutBack = ({ close }: { close(): void }) => <button type="button" className="put-back" onClick={close} aria-label="Back to the office">×</button>;

const Face = ({ person, pose = "standing", scale = 2, crop }: { person: Person; pose?: "standing"; scale?: number; crop?: number }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const { picture } = figureOf(look(person), pose);
  const height = crop ?? picture.height;
  useLayoutEffect(() => {
    const pen = ref.current!.getContext("2d")!;
    pen.clearRect(0, 0, 99, 99);
    pen.drawImage(picture, 0, 0);
  }, [picture]);
  return <canvas ref={ref} className="face" width={picture.width} height={height} style={{ width: picture.width * scale, height: height * scale }} aria-hidden="true" />;
};

// ---- The task board --------------------------------------------------------

type Shown = { co: Co; act(action: Action): void; close(): void };

function Board({ co, act, close, open }: Shown & { open(n: number): void }) {
  const [writing, setWriting] = useState(false);
  const lanes = useRef<HTMLDivElement>(null);
  useEffect(() => void lanes.current!.querySelector("[data-asking]")?.scrollIntoView({ block: "nearest", inline: "center" }), []);
  return (
    <Near kind="cork" label="Task board" close={close}>
      <div ref={lanes} className="lanes" tabIndex={0} role="group" aria-label="Task board">
        {COLUMNS.map(([column, name]) => (
          <section key={column}>
            <h2>{name}</h2>
            {column === "inbox" && !writing && <button type="button" className="note blank" onClick={() => setWriting(true)}>+<br />New card</button>}
            {column === "inbox" && writing && (
              <form className="note writing" onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                act({ do: "add", id: co.id, title: String(form.get("title")), want: String(form.get("want")) });
                setWriting(false);
              }}>
                <label>What do you want?<input name="title" required autoFocus autoComplete="off" /></label>
                <label>Anything to know?<textarea name="want" rows={3} /></label>
                <button className="ink">Pin it up</button>
              </form>
            )}
            {co.notes.filter((note) => note.column === column).map((note) => (
              <button key={note.n} type="button" className="note" data-asking={co.asks.some(({ card }) => card === note.n) || undefined} style={{ "--note": note.colour, "--tilt": `${((note.n * 37) % 5) - 2}deg` } as CSSProperties} onClick={() => open(note.n)}>
                {note.title}
                <span className="on-it">
                  {co.asks.some(({ card }) => card === note.n) && <b>Waiting for you</b>}
                </span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </Near>
  );
}

// ---- A card, or work to approve --------------------------------------------

function Sheet({ co, act, close, note, approved, back }: Shown & { note: Note; approved(): void; back?(): void }) {
  const ask = co.asks.find(({ card, kind }) => card === note.n && kind === "approval");
  const question = co.asks.find(({ card, kind }) => card === note.n && kind === "question");
  const [changing, setChanging] = useState(false);
  const nameOf = (who: Role | "you") => (who === "you" ? "You" : co.team.find(({ role }) => role === who)!.name);
  return (
    <Near kind="sheet" label={note.title} close={back ?? close}>
      <p className="small">Card {note.n}, {COLUMNS.find(([column]) => column === note.column)![1].toLowerCase()}</p>
      <h2>{note.title}</h2>
      <p className="want">{note.want || "No details."}</p>
      {note.result && <><h3>What you get</h3><ul>{note.result.map((line) => <li key={line}>{line}</li>)}</ul></>}
      {note.check && <p className="checked">{note.check}</p>}
      {note.plan && !note.result && <><h3>The plan</h3><ul>{note.plan.map((line) => <li key={line}>{line}</li>)}</ul></>}
      {question && <Question co={co} act={act} who={question.who} done={close} />}
      {note.said.length > 0 && (
        <><h3>Said about it</h3>
          <ul className="said">{note.said.map(({ who, text }, i) => <li key={i}><b>{nameOf(who)}</b> {text}</li>)}</ul></>
      )}
      {ask && !changing && (
        <div className="stamps">
          <button type="button" className="stamp yes" onClick={() => { act({ do: "approve", id: co.id, card: note.n }); approved(); }}>Approve</button>
          <button type="button" className="stamp no" onClick={() => setChanging(true)}>Ask for changes</button>
        </div>
      )}
      {(changing || (!ask && !question && note.column !== "done")) && (
        <Say label={changing ? "What should change?" : "Write on this card"} send={changing ? "Send it back" : "Add"} onSay={(text) => {
          act(changing ? { do: "approve", id: co.id, card: note.n, changes: text } : { do: "comment", id: co.id, card: note.n, text });
          if (changing) close();
        }} />
      )}
    </Near>
  );
}

function Say({ label, send, onSay }: { label: string; send: string; onSay(text: string): void }) {
  return (
    <form className="say" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      onSay(String(new FormData(form).get("text")));
      form.reset();
    }}>
      <label>{label}<input name="text" required autoComplete="off" /></label>
      <button className="ink">{send}</button>
    </form>
  );
}

function Question({ co, act, who, done }: { co: Co; act(action: Action): void; who: Role; done(): void }) {
  const ask = co.asks.find((ask) => ask.who === who)!;
  const answer = (text: string) => {
    act({ do: "answer", id: co.id, who, text });
    done();
  };
  return (
    <div className="question">
      <p>{ask.text}</p>
      <div className="choices">{ask.choices?.map((choice) => <button key={choice} type="button" className="ink" onClick={() => answer(choice)}>{choice}</button>)}</div>
      <Say label="Or in your own words" send="Answer" onSay={answer} />
    </div>
  );
}

// ---- Talking to somebody ---------------------------------------------------

function Talk({ co, act, close, who, open }: Shown & { who: Role; open(n: number): void }) {
  const person = co.team.find(({ role }) => role === who)!;
  const ask = co.asks.find((ask) => ask.who === who);
  const card = co.notes.find(({ n }) => n === ask?.card);
  return (
    <Near kind="talk" label={`Talking to ${person.name}`} close={close} talking>
      <div className="talker"><Face person={person} scale={6} crop={46} /></div>
      <div className="words">
        <PutBack close={close} />
        <h2>{person.name} <span>{ROLE[who]}</span></h2>
        {ask?.kind === "question" ? <><p className="small">About “{card?.title}”</p><Question co={co} act={act} who={who} done={close} /></> : ask ? (
          <><p>{ask.text}</p><button type="button" className="ink" onClick={() => open(ask.card)}>Let me see</button></>
        ) : (
          <><p>{person.doing}.</p><Say label={`Say something to ${person.name}`} send="Say it" onSay={(text) => { act({ do: "write", id: co.id, who, text }); close(); }} /></>
        )}
      </div>
    </Near>
  );
}

// ---- The rest of the room --------------------------------------------------

function Lift({ all, here, go, close }: { all: Co[]; here: string; go(to: Place): void; close(): void }) {
  return (
    <Near kind="panel" label="Elevator" close={close}>
      <ol>
        {[...all].reverse().map((co, i) => (
          <li key={co.id}>
            <button type="button" data-lit={co.asks.length > 0 || undefined} aria-current={co.id === here || undefined} onClick={() => (co.id === here ? close() : go(co.id))}>
              <b>{all.length - i}</b><span>{co.name}{co.asks.length > 0 && <span className="sr-only">, somebody is waiting for you</span>}</span>
            </button>
          </li>
        ))}
        <li><button type="button" onClick={() => go("street")}><b>S</b><span>Street</span></button></li>
      </ol>
    </Near>
  );
}

function Computer({ co, act, close }: Shown) {
  return (
    <Near kind="monitor" label="Your computer" close={close}>
      <div className="screen">
        <h2>{co.name}</h2>
        <p>{co.folder}</p>
        <h3>Used today</h3>
        <div className="meter" role="img" aria-label={`About $${co.used.toFixed(2)} of $${co.limit}`}><i style={{ width: `${Math.min(100, (co.used / co.limit) * 100)}%` }} /></div>
        <p>About ${co.used.toFixed(2)} of ${co.limit}. An estimate, not a bill.</p>
        <label>Stop for the day at ${co.limit}<input type="range" min={5} max={100} step={5} value={co.limit} onChange={(event) => act({ do: "limit", id: co.id, limit: Number(event.target.value) })} /></label>
        <h3>Team</h3>
        <ul>{co.team.map((person) => <li key={person.role}><span>{person.name}</span> {person.about}</li>)}</ul>
      </div>
    </Near>
  );
}

function Whiteboard({ co, close }: Shown) {
  const note = co.notes.find(({ column, plan }) => plan && (column === "in_progress" || column === "design")) ?? co.notes.find(({ plan }) => plan);
  return (
    <Near kind="white" label="Whiteboard" close={close}>
      {note ? <><h2>{note.title}</h2><ol>{note.plan!.map((line) => <li key={line}>{line}</li>)}</ol></> : <h2>Nothing drawn yet</h2>}
    </Near>
  );
}

const SPINES = ["#b2463c", "#3f74b8", "#4a8a43", "#c88a2d", "#7a5ab0", "#2f7d7a"];
function Shelf({ co, close, open }: Shown & { open(n: number): void }) {
  const done = co.notes.filter(({ column }) => column === "done");
  return (
    <Near kind="shelf" label="Finished work" close={close}>
      <div className="books">
        {done.length === 0 && <p>The shelf is empty. Finished cards go here.</p>}
        {done.map(({ n, title }) => <button key={n} type="button" style={{ "--spine": SPINES[n % SPINES.length], height: `${250 + ((n * 53) % 50)}px` } as CSSProperties} onClick={() => open(n)}><span>{title}</span></button>)}
      </div>
    </Near>
  );
}

function Paper({ co, close, hour }: Shown & { hour: number }) {
  const [first, ...rest] = co.news;
  const ago = (at: number) => {
    const minutes = Math.round((Date.now() - at) / 60_000);
    return minutes < 1 ? "Just now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
  };
  return (
    <Near kind="paper" label="Today's paper" close={close}>
      <p className="masthead">{co.name} {hour < 12 ? "Morning Post" : "Evening Post"}</p>
      <h2>{first!.text}</h2>
      <p className="small">{ago(first!.at)}</p>
      <ul>{rest.map(({ at, text }) => <li key={at + text}>{text} <span className="small">{ago(at)}</span></li>)}</ul>
    </Near>
  );
}

function Lease({ act, close }: { act(action: Action): void; close(): void }) {
  return (
    <Near kind="sheet" label="Start a company" close={close}>
      <h2>Start a company</h2>
      <p>This floor is empty. Give it a name and a project to work on, and a team of five moves in.</p>
      <form className="say tall" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        act({ do: "new", name: String(form.get("name")), folder: String(form.get("folder")) });
        close();
      }}>
        <label>Name on the front<input name="name" required maxLength={24} autoFocus autoComplete="off" /></label>
        <label>Project folder<input name="folder" required defaultValue="~/Code/" autoComplete="off" /></label>
        <button className="ink">Move in</button>
      </form>
    </Near>
  );
}

function Confetti() {
  const bits = useMemo(() => Array.from({ length: 70 }, (_, i) => ({
    left: `${Math.random() * 100}%`, background: ["#ff6f91", "#f6d55c", "#7fcf6a", "#6fb1e6", "#cbb5ea"][i % 5], animationDelay: `${Math.random() * 0.7}s`, animationDuration: `${1.8 + Math.random() * 1.4}s`,
  })), []);
  return <div className="confetti" aria-hidden="true">{bits.map((style, i) => <i key={i} style={style} />)}</div>;
}

createRoot(document.getElementById("root")!).render(<App />);
