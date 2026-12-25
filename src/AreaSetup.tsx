import { useState } from "react";
import type { DrawKind } from "./Preview";

/** What the person wants before they draw: an area or a line, for what, and what to call it. */
export type AreaPlan = { kind: DrawKind; label: string; name: string };

const LABELS: [string, string][] = [
  ["person", "People"],
  ["car", "Cars"],
  ["dog", "Dogs"],
  ["cat", "Cats"],
];
const NAMES: Record<DrawKind, string[]> = {
  zone: ["Driveway", "Gate", "Door", "Cot"],
  line: ["Gate", "Door", "Stairs"],
};

type Props = {
  plan: AreaPlan | null;
  onPlan: (p: AreaPlan | null) => void;
  hasLights: boolean;
  onLights: () => void;
};

/** "Only the driveway", "who crossed the gate": say what you mean, then drag it on the picture. */
export function AreaSetup({ plan, onPlan, hasLights, onLights }: Props) {
  const [own, setOwn] = useState("");
  const start = (kind: DrawKind) => {
    setOwn("");
    onPlan({ kind, label: "person", name: NAMES[kind][0]! });
  };

  if (!plan) {
    return (
      <div className="cam-toolbar" role="group" aria-label="set up an area">
        <button type="button" className="mesh-btn" onClick={() => start("zone")}>
          Watch one area only
        </button>
        <button type="button" className="mesh-btn" onClick={() => start("line")}>
          Notice who crosses a line
        </button>
        <button type="button" className="mesh-btn" disabled={hasLights} onClick={onLights}>
          Notice the lights
        </button>
      </div>
    );
  }
  return (
    <div className="cam-plan" role="group" aria-label={plan.kind === "zone" ? "new area" : "new line"}>
      <p className="cam-h">What should it notice there?</p>
      <div className="cam-toolbar">
        {LABELS.map(([label, text]) => (
          <button key={label} type="button" className="mesh-btn" aria-pressed={plan.label === label} onClick={() => onPlan({ ...plan, label })}>
            {text}
          </button>
        ))}
      </div>
      <p className="cam-h">What is it called?</p>
      <div className="cam-toolbar">
        {NAMES[plan.kind].map((name) => (
          <button
            key={name}
            type="button"
            className="mesh-btn"
            aria-pressed={plan.name === name && !own}
            onClick={() => {
              setOwn("");
              onPlan({ ...plan, name });
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <input
        value={own}
        maxLength={32}
        placeholder="or type a name"
        aria-label="your own name for it"
        onChange={(e) => {
          setOwn(e.target.value);
          onPlan({ ...plan, name: e.target.value.trim() || NAMES[plan.kind][0]! });
        }}
      />
      <p className="cam-warn" role="status">
        {plan.kind === "zone"
          ? `Now drag a box on the picture around the ${plan.name}.`
          : `Now drag a line on the picture across the ${plan.name}. The arrow shows which way counts as “in”.`}
      </p>
      <button type="button" className="mesh-btn" onClick={() => onPlan(null)}>
        Cancel
      </button>
    </div>
  );
}
