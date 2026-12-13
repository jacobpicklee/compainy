import { useState } from "react";
import { Problem, useAction } from "../ui.tsx";

/**
 * A form over something that may change underneath it: fields the owner touched
 * keep their text, the others follow the latest value.
 */
export function useEdits<T extends object>(source: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const values: T = { ...source, ...edits };
  const changed = (Object.keys(edits) as (keyof T)[]).some((key) => edits[key] !== source[key]);
  return {
    values,
    changed,
    saved: saved && !changed,
    busy: action.busy,
    error: action.error,
    set: (change: Partial<T>) => {
      setEdits({ ...edits, ...change });
      setSaved(false);
    },
    save: (work: () => Promise<void>) =>
      action.run(async () => {
        await work();
        setEdits({});
        setSaved(true);
      }),
  };
}

export function SaveRow({ form }: { form: { changed: boolean; saved: boolean; busy: boolean; error: string | null } }) {
  return (
    <>
      <Problem text={form.error} />
      <div className="buttons">
        <button className="ink" disabled={!form.changed || form.busy}>{form.busy ? "Saving…" : "Save"}</button>
        <span role="status" className="help">{form.saved && "Saved"}</span>
      </div>
    </>
  );
}
