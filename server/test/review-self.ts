import { reviewSite } from "../src/tools/reviewTools.js";

/**
 * Helix reviewing Helix. Every surface, both viewports, both colour schemes —
 * dark is where contrast quietly fails, and a modal is where a design system
 * quietly stops being followed.
 */
const ctx: any = {
  cwd: process.cwd(),
  sessionId: "self",
  signal: new AbortController().signal,
  progress: (s: string) => process.stdout.write(s),
  log: console.log,
  spawn: async () => "",
};

const SURFACES: { name: string; clicks?: string[] }[] = [
  { name: "app" },
  { name: "settings", clicks: ['[aria-label="Settings"]'] },
  { name: "settings/agent", clicks: ['[aria-label="Settings"]', ".settings__navitem:nth-child(2)"] },
  { name: "settings/permissions", clicks: ['[aria-label="Settings"]', ".settings__navitem:nth-child(3)"] },
  { name: "settings/browser", clicks: ['[aria-label="Settings"]', ".settings__navitem:nth-child(4)"] },
  { name: "settings/skills", clicks: [`[aria-label="Settings"]`, ".settings__navitem:nth-child(5)"] },
  { name: "settings/memory", clicks: [`[aria-label="Settings"]`, ".settings__navitem:nth-child(7)"] },
  { name: "settings/usage", clicks: [`[aria-label="Settings"]`, ".settings__navitem:nth-child(8)"] },
  { name: "settings/tools", clicks: ['[aria-label="Settings"]', ".settings__navitem:nth-child(6)"] },
  { name: "settings/about", clicks: ['[aria-label="Settings"]', ".settings__navitem:nth-child(9)"] },
];

let errors = 0;
let warnings = 0;

for (const surface of SURFACES) {
  for (const viewport of ["desktop", "mobile"] as const) {
    for (const scheme of ["light", "dark"] as const) {
      const r = await reviewSite.run(
        { url: `http://127.0.0.1:7777/?theme=${scheme}`, viewport, scheme, wait_ms: 700, clicks: surface.clicks },
        ctx,
      );
      const e = Number(/ERRORS ((d+))/.exec(r.output)?.[1] ?? 0);
      const w = Number(/WARNINGS ((d+))/.exec(r.output)?.[1] ?? 0);
      errors += e;
      warnings += w;
      const header = `${surface.name} · ${viewport} · ${scheme}`;
      if (e || w) console.log(`
===== ${header} =====
` + r.output);
      else console.log(`  clean  ${header}`);
    }
  }
}

console.log(`
${errors} error(s), ${warnings} warning(s) across ${SURFACES.length * 4} renders.`);
process.exit(errors || warnings ? 1 : 0);
