import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

/**
 * Load .env from the repo root as well as the current directory. Running
 * `npm run dev --workspace server` sets cwd to server/, so a root-level .env
 * would otherwise be invisible — a silent "no API key" that looks like a bug
 * in the provider layer.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
for (const p of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(here, "../../.env"),
  path.resolve(here, "../../../.env"),
]) {
  dotenv.config({ path: p, override: false, quiet: true });
}
