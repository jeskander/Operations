// The shared theme of Theatres, On Call, Operations and Clinic. Do not edit outside Theatres:
// the canonical copy is theatres/theme/, and scripts/sync-theme.sh copies it to the others.
//
// The choice (System, Light or Dark) is kept on this device. The page always carries the
// result as <html data-theme="light|dark">, set before anything paints by THEME_SCRIPT.

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "theme";
/** Fired on window when the choice changes, from Settings or the shortcut. */
export const THEME_EVENT = "themechange";

/** The page colour behind the browser bar, per theme. */
const BAR = { light: "#f1f1ef", dark: "#17181b" };

/**
 * Runs in <head> before the page paints: applies the choice, follows the device while the
 * choice is System, and toggles light/dark on Cmd/Ctrl+Shift+L.
 * ("op-theme" is Operations' key from before the shared theme.)
 */
export const THEME_SCRIPT = `(function(){try{
var K=${JSON.stringify(THEME_KEY)},E=${JSON.stringify(THEME_EVENT)},B=${JSON.stringify(BAR)},d=document.documentElement,q=matchMedia("(prefers-color-scheme: dark)");
function choice(){var c=localStorage.getItem(K)||localStorage.getItem("op-theme");return c==="light"||c==="dark"?c:"system"}
function apply(){var c=choice(),t=c==="system"?(q.matches?"dark":"light"):c;d.dataset.theme=t;var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",B[t])}
apply();
q.addEventListener("change",apply);
window.addEventListener(E,apply);
window.addEventListener("storage",function(e){if(e.key===K)apply()});
document.addEventListener("DOMContentLoaded",apply);
document.addEventListener("keydown",function(e){if((e.metaKey||e.ctrlKey)&&e.shiftKey&&!e.altKey&&(e.key==="l"||e.key==="L")){e.preventDefault();localStorage.setItem(K,d.dataset.theme==="dark"?"light":"dark");window.dispatchEvent(new Event(E))}});
}catch(e){}})();`;

export function readTheme(): ThemeChoice {
  try {
    const c = localStorage.getItem(THEME_KEY) ?? localStorage.getItem("op-theme");
    return c === "light" || c === "dark" ? c : "system";
  } catch {
    return "system";
  }
}

export function writeTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
    localStorage.removeItem("op-theme");
  } catch {}
  window.dispatchEvent(new Event(THEME_EVENT));
}
