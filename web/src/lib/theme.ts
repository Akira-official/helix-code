export type Theme = "light" | "dark" | "system";

/**
 * The theme lives on the root element as `data-theme`, which is what
 * tokens.css keys off. It is also mirrored into localStorage so the first
 * paint after a reload is already correct — waiting for /api/settings would
 * flash the light palette at anyone using dark.
 */
const KEY = "helix.theme";

const valid = (v: unknown): v is Theme => v === "light" || v === "dark" || v === "system";

export function readTheme(): Theme {
  // ?theme= wins, so a screenshot or a review run can pin a scheme without
  // touching anyone's saved preference on a shared machine.
  const asked = new URLSearchParams(location.search).get("theme");
  if (valid(asked)) return asked;
  const stored = localStorage.getItem(KEY);
  return valid(stored) ? stored : "system";
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEY, theme);
}

/** Whether the page is *currently* rendering dark, whatever the setting says. */
export function isDark(theme: Theme = readTheme()) {
  return theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
}
