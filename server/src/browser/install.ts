import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadChromium } from "./session.js";

/**
 * Getting a browser onto the machine.
 *
 * Playwright ships its driver as JavaScript and its browsers as a separate
 * ~150MB download kept in the user's profile. Bundling those into an installer
 * would triple its size for something most machines can fetch in a minute, and
 * would go stale the moment Playwright updated — so Helix ships the driver and
 * fetches the browser on first use.
 *
 * A developer with a terminal would run `npx playwright install chromium`. A
 * person who installed a .exe has no terminal and no npm, so the harness runs
 * the same command itself and reports progress.
 */

export type BrowserState = "ready" | "no-browser" | "no-playwright";

const require_ = createRequire(import.meta.url);

/** Where the Playwright CLI lives, wherever the app was installed to. */
function cliPath(): string | null {
  for (const spec of ["playwright/cli.js", "playwright-core/cli.js"]) {
    try {
      return require_.resolve(spec);
    } catch { /* try the next one */ }
  }
  return null;
}

/**
 * Is a browser actually launchable?
 *
 * "Playwright is installed" and "a browser is installed" are different
 * questions with different fixes, and reporting the wrong one sends the user
 * to reinstall something they already have.
 */
export async function browserState(): Promise<BrowserState> {
  const chromium = await loadChromium();
  if (!chromium) return "no-playwright";
  try {
    const exe = chromium.executablePath();
    return exe && fs.existsSync(exe) ? "ready" : "no-browser";
  } catch {
    // executablePath() throws when the registry has no entry for this revision.
    return "no-browser";
  }
}

export interface InstallProgress {
  (line: string): void;
}

let running: Promise<{ ok: boolean; message: string }> | null = null;

/**
 * Download Chromium. Concurrent callers share one download rather than racing
 * for the same files.
 */
export function installBrowser(onProgress: InstallProgress = () => {}): Promise<{ ok: boolean; message: string }> {
  if (running) return running;

  running = new Promise((resolve) => {
    const cli = cliPath();
    if (!cli) {
      return resolve({
        ok: false,
        message: "Playwright is not part of this build. Install it with: npm i -D playwright --workspace server",
      });
    }

    onProgress("Downloading Chromium (about 150MB)…");

    // In a packaged app the only Node on the machine is the one inside
    // Electron, which runs as plain Node when asked.
    const child = spawn(process.execPath, [cli, "install", "chromium"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      cwd: path.dirname(cli),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const tail: string[] = [];
    const take = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        tail.push(text);
        if (tail.length > 40) tail.shift();
        onProgress(text);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);

    child.on("error", (err) => {
      running = null;
      resolve({ ok: false, message: `Could not start the download: ${err.message}` });
    });

    child.on("exit", async (code) => {
      running = null;
      if (code !== 0) {
        return resolve({ ok: false, message: `The download failed (exit ${code}).\n${tail.slice(-6).join("\n")}` });
      }
      const state = await browserState();
      resolve(
        state === "ready"
          ? { ok: true, message: "Chromium installed. The browser tools are ready." }
          : { ok: false, message: `The download finished but no browser was found.\n${tail.slice(-6).join("\n")}` },
      );
    });
  });

  return running;
}

export const isInstalling = () => running !== null;
