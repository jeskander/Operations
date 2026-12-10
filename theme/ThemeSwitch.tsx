"use client";

// The shared theme of Theatres, On Call, Operations and Clinic. Do not edit outside Theatres:
// the canonical copy is theatres/theme/, and scripts/sync-theme.sh copies it to the others.

import { useEffect, useState } from "react";
import { readTheme, THEME_EVENT, writeTheme, type ThemeChoice } from "./theme";

const CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** System, Light or Dark, for this device. */
export default function ThemeSwitch({ hint = true }: { hint?: boolean }) {
  const [choice, setChoice] = useState<ThemeChoice>("system");

  useEffect(() => {
    const sync = () => setChoice(readTheme());
    sync();
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  return (
    <div>
      <div className="theme-switch" role="radiogroup" aria-label="Appearance">
        {CHOICES.map((c) => (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={choice === c.value}
            onClick={() => {
              setChoice(c.value);
              writeTheme(c.value);
            }}
          >
            {c.label}
          </button>
        ))}
      </div>
      {hint && <p className="theme-switch-hint">System follows this device. Cmd/Ctrl+Shift+L switches light and dark.</p>}
    </div>
  );
}
