/**
 * Assemble a self-contained tree for the packager.
 *
 * The repository is an npm workspace, so its `node_modules` is hoisted, shared
 * and full of build tooling — pointing a packager at it ships a Vite toolchain
 * and a test runner inside the installer, or prunes them and takes a runtime
 * dependency with it. Staging sidesteps the whole question: copy exactly what
 * runs, declare exactly what it needs, and let npm resolve that on its own.
 *
 * The layout mirrors the repository (`server/dist`, `web/dist`) because the
 * server resolves the web client relative to its own file.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const stage = path.resolve(here, "..", "stage");

const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const rootPkg = read(path.join(repo, "package.json"));
const serverPkg = read(path.join(repo, "server", "package.json"));
const desktopPkg = read(path.resolve(here, "..", "package.json"));

/* ---- the sources must be built first, or we would ship a stale app ---- */
for (const required of ["server/dist/index.js", "web/dist/index.html"]) {
  if (!fs.existsSync(path.join(repo, required))) {
    console.error(`Missing ${required}. Run "npm run build" at the repository root first.`);
    process.exit(1);
  }
}

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

const copy = (from, to) => fs.cpSync(path.join(repo, from), path.join(stage, to), { recursive: true });
copy("server/dist", "server/dist");
copy("web/dist", "web/dist");
fs.cpSync(path.resolve(here, "..", "src"), path.join(stage, "src"), { recursive: true });
fs.cpSync(path.resolve(here, "..", "build"), path.join(stage, "build"), { recursive: true });

/*
 * Runtime dependencies only.
 *
 * Playwright is listed even though the harness imports it lazily: the browser
 * tools are half of what Helix is for, and a desktop user has no npm to run.
 * The browser binaries themselves are not bundled — they live in the user's
 * profile and are shared with any other Playwright install on the machine.
 */
const dependencies = {
  ...serverPkg.dependencies,
  playwright: serverPkg.devDependencies.playwright,
};

fs.writeFileSync(
  path.join(stage, "package.json"),
  `${JSON.stringify(
    {
      name: "helix",
      productName: "Helix",
      version: desktopPkg.version,
      description: rootPkg.description,
      main: "src/main.js",
      author: "Helix",
      license: "UNLICENSED",
      private: true,
      dependencies,
    },
    null,
    2,
  )}\n`,
);

console.log("staged:", Object.keys(dependencies).join(", "));
// --ignore-scripts on purpose: Playwright's postinstall downloads ~150MB of
// browsers into the *build* machine's profile, which is neither what we ship
// nor what the user's machine needs. Helix installs them on demand instead.
execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts"], {
  cwd: stage,
  stdio: "inherit",
});

const size = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath ?? entry.path, entry.name)).size;
  }
  return total;
};
console.log(`stage ready — ${(size(stage) / 1024 / 1024).toFixed(0)}MB at ${stage}`);
