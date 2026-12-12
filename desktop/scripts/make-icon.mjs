/**
 * Build the application icon from the Helix mark.
 *
 * The mark is defined once, here, as SVG; Chromium renders it at each size and
 * the results are packed into a real multi-resolution .ico. Letting the
 * packager guess an icon from a single PNG produces a soft 16px tray icon,
 * which is the one size a Windows user actually looks at all day.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "..", "build");
fs.mkdirSync(outDir, { recursive: true });

/** Sizes Windows actually asks for, smallest first. */
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const svg = (px) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="${px <= 32 ? 6 : 7}" fill="#0B0B0A"/>
  <g stroke="#FF5A00" fill="none" stroke-linecap="round">
    <path d="M11 5c9 4 9 18 0 22M21 5c-9 4-9 18 0 22" stroke-width="${px <= 32 ? 3 : 2.6}"/>
    <path d="M13 11h6M13 21h6" stroke-width="${px <= 32 ? 2.4 : 2}" opacity=".55"/>
  </g>
</svg>`;

const browser = await chromium.launch();
const pngs = [];
for (const size of SIZES) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(
    `<style>html,body{margin:0;padding:0;background:transparent}</style>${svg(size)}`,
    { waitUntil: "load" },
  );
  pngs.push({ size, data: await page.screenshot({ omitBackground: true, type: "png" }) });
  await page.close();
}
await browser.close();

// The largest one doubles as the source image for any packager that wants a PNG.
fs.writeFileSync(path.join(outDir, "icon.png"), pngs.at(-1).data);

/**
 * ICO container. Each entry may hold a whole PNG rather than a DIB, which is
 * what every Windows since Vista prefers and what keeps 256px sharp.
 */
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);            // reserved
header.writeUInt16LE(1, 2);            // type: icon
header.writeUInt16LE(pngs.length, 4);  // image count

const directory = Buffer.alloc(16 * pngs.length);
let offset = header.length + directory.length;
pngs.forEach(({ size, data }, i) => {
  const at = i * 16;
  directory.writeUInt8(size >= 256 ? 0 : size, at + 0);  // width  (0 means 256)
  directory.writeUInt8(size >= 256 ? 0 : size, at + 1);  // height
  directory.writeUInt8(0, at + 2);                       // palette size
  directory.writeUInt8(0, at + 3);                       // reserved
  directory.writeUInt16LE(1, at + 4);                    // colour planes
  directory.writeUInt16LE(32, at + 6);                   // bits per pixel
  directory.writeUInt32LE(data.length, at + 8);
  directory.writeUInt32LE(offset, at + 12);
  offset += data.length;
});

const ico = path.join(outDir, "icon.ico");
fs.writeFileSync(ico, Buffer.concat([header, directory, ...pngs.map((p) => p.data)]));
console.log(`icon.ico  ${SIZES.join(", ")}px  ${(fs.statSync(ico).size / 1024).toFixed(1)}kB`);
