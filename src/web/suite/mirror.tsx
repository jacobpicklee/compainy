// The mirror, where the owner picks what they look like.
import type { CSSProperties } from "react";
import { HAIRSTYLES, type OwnerLook } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Drawing } from "../near/face.tsx";
import { SaveRow, useEdits } from "../near/form.tsx";
import { Near } from "../near/near.tsx";
import { FIRST_LOOK, HAIR_COLOURS, lookOfOwner, SKINS, SUITS } from "./look.ts";

const HAIR_NAMES: Record<OwnerLook["hair"], string> = {
  bun: "Bun", long: "Long", side_part: "Side part", crop: "Short", curls: "Curls", shaggy: "Shaggy", messy: "Messy", mop: "Mop", ponytail: "Ponytail",
};
const COLOURS = [["hairColour", "Hair colour", HAIR_COLOURS], ["skin", "Skin", SKINS], ["suit", "Jacket", SUITS]] as const;

export function Mirror({ close }: { close(): void }) {
  const { status, live } = useApp();
  const form = useEdits<OwnerLook>(status?.settings.owner ?? FIRST_LOOK);
  const { values, set } = form;
  return (
    <Near kind="sheet slim" label="The mirror" close={close} back="Back to your suite" head={<h2>Looking sharp</h2>}>
      <form
        className="fields mirror"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async () => live.put({ type: "engine.status", status: await api.updateSettings({ owner: values }) }));
        }}
      >
        <div className="reflection"><Drawing look={lookOfOwner(values)} scale={4} /></div>
        <label>
          Hair
          <select value={values.hair} onChange={(event) => set({ hair: event.target.value as OwnerLook["hair"] })}>
            {HAIRSTYLES.map((hair) => <option key={hair} value={hair}>{HAIR_NAMES[hair]}</option>)}
          </select>
        </label>
        {COLOURS.map(([key, name, colours]) => (
          <fieldset key={key} className="swatches">
            <legend>{name}</legend>
            {colours.map((colour, i) => (
              <input key={colour} type="radio" name={key} aria-label={`${name} ${i + 1}`} checked={values[key] === colour} style={{ "--swatch": colour } as CSSProperties} onChange={() => set({ [key]: colour })} />
            ))}
          </fieldset>
        ))}
        <SaveRow form={form} />
      </form>
    </Near>
  );
}
