#!/usr/bin/env node
// Generates the WordPress.org plugin-directory assets under .wordpress-org/.
//
// DERIVED FROM the Cinatra design system (spec wins over artifacts):
//   - logo geometry -> design assets/logo/next/mark.svg + wordmark.svg (the
//                      decided mark and wordmark), and the .compact.svg forms
//                      (same geometry, relative path commands) for the icons
//   - lockup rule   -> the gap from the mark to the wordmark is 0.328 of the
//                      mark height (data-gap on the mark master); the wordmark
//                      box is the ink box the plugin widget uses, at the height
//                      ratio the widget header uses (10.37 / 14)
//   - colour rule   -> ink only: the logo takes the fill of its master, on a
//                      neutral white ground. No brand colour, no gold.
//   - tagline       -> design tokens/brand.json voice.tagline
//
// The four WordPress.org directory dimensions have NO bespoke recipe in the
// design system, so each asset applies the rules above to the WordPress.org
// canvas, at the sizes and safe areas of the earlier assets:
//   icon-128 / icon-256  -> the mark, ink, centred on a white square with a
//        neutral hairline border. The mark spans 79% of the canvas, so it
//        stays clear of the circular mask WordPress applies.
//   banner-772 / banner-1544 -> the horizontal lockup (mark + wordmark), ink,
//        centred on white, with the tagline in neutral grey tracked capitals.
//
// Screenshots are NOT generated. wp.org screenshots must be real browser
// captures of a live WordPress install; synthetic mock-ups misrepresent the
// product, so none are shipped until a real capture exists (later release).
//
// Run from the wordpress-plugin repo root (no deps to install here; the script
// resolves sharp + opentype.js from the design system checkout's node_modules):
//   DESIGN_REPO=/path/to/your/cinatra-design-checkout node tools/generate-wordpress-org-assets.mjs
// Defaults DESIGN_REPO to a sibling ../design checkout (run `npm install` there once).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// This repo (wordpress-plugin) carries no JS deps. The rendering deps
// (sharp, opentype.js) and the brand masters both live in the Cinatra design
// system checkout, so we resolve them from DESIGN_REPO/node_modules at runtime —
// the script is self-contained against a design checkout and needs nothing
// installed here.
const root = process.env.WP_PLUGIN_ROOT || join(here, "..");
const DESIGN = process.env.DESIGN_REPO || join(root, "..", "design");
if (!existsSync(join(DESIGN, "assets/logo/next/mark.svg"))) {
  console.error(
    `Design system checkout not found at ${DESIGN}. Set DESIGN_REPO=/path/to/your/cinatra-design-checkout`
  );
  process.exit(1);
}

// Resolve sharp + opentype.js from the design checkout's node_modules. ESM bare
// imports resolve relative to THIS file (which has no node_modules), so we go
// through createRequire anchored at the design checkout and import the resolved
// absolute path.
const designRequire = createRequire(join(DESIGN, "package.json"));
async function fromDesign(pkg) {
  let resolved;
  try {
    resolved = designRequire.resolve(pkg);
  } catch {
    console.error(
      `Cannot resolve "${pkg}" from ${DESIGN}. Run \`npm install\` in the design checkout first.`
    );
    process.exit(1);
  }
  return (await import(pathToFileURL(resolved).href)).default;
}
const sharp = await fromDesign("sharp");
const opentype = await fromDesign("opentype.js");

// ---- ink-only colour rule ---------------------------------------------------
const tokens = JSON.parse(readFileSync(join(DESIGN, "tokens/brand.json"), "utf8"));
const TOKENS_VERSION = tokens.meta.version;
const GROUND = "#ffffff"; // neutral white ground
const MUTED = "#737373"; // neutral grey for the tagline (no hue)
const HAIRLINE = "rgba(0,0,0,0.12)"; // neutral hairline around the icon

// ---- logo masters (the decided mark and wordmark) ---------------------------
// Each master is one <svg> with one evenodd <path>; the fill on the <svg> root
// is the ink. The geometry is read from the file, never copied in here.
function readMaster(rel) {
  const file = join(DESIGN, rel);
  const src = readFileSync(file, "utf8");
  const root = src.match(/<svg[^>]*>/);
  const vb = root && root[0].match(/viewBox="([\d.\- ]+)"/);
  const fill = root && root[0].match(/\sfill="(#[0-9a-fA-F]{3,6})"/);
  const paths = [...src.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (!vb || !fill || paths.length !== 1)
    throw new Error(`${file}: expected one <svg> with viewBox and fill, and one <path>`);
  const box = vb[1].trim().split(/\s+/).map(Number);
  if (box.length !== 4 || box.some(Number.isNaN)) throw new Error(`${file}: malformed viewBox`);
  const gap = root[0].match(/data-gap="([\d.]+)"/);
  return { d: paths[0], box, fill: fill[1].toLowerCase(), gap: gap ? Number(gap[1]) : null };
}
const MARK = readMaster("assets/logo/next/mark.svg");
const MARK_COMPACT = readMaster("assets/logo/next/mark.compact.svg");
const WORDMARK = readMaster("assets/logo/next/wordmark.svg");
const INK = MARK.fill;
for (const m of [MARK_COMPACT, WORDMARK])
  if (m.fill !== INK) throw new Error(`logo masters disagree on the ink: ${m.fill} vs ${INK}`);
if (MARK.gap === null) throw new Error("mark master carries no data-gap");
// The wordmark ink box and its height relative to the mark, as the plugin
// widget header draws the lockup (assets/cinatra-widget.js: WORDMARK_VIEWBOX,
// wordmark 49.6 x 10.37 next to a 14 px mark).
const WORDMARK_BOX = [4, -69, 338, 70.66];
const WORDMARK_HEIGHT_RATIO = 10.37 / 14;

// ---- fonts (caption / tagline -> outlined JetBrains Mono bold) --------------
const toAB = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const mono = opentype.parse(
  toAB(readFileSync(join(DESIGN, "scripts/.fontcache/JetBrainsMono-700.ttf")))
);
function outlined(font, text, size, { letterSpacing = 0 } = {}) {
  const p = font.getPath(text, 0, 0, size, { kerning: true, letterSpacing });
  const b = p.getBoundingBox();
  return { d: p.toPathData(2), w: b.x2 - b.x1, x1: b.x1, y1: b.y1, y2: b.y2 };
}
const r2 = (n) => Math.round(n * 100) / 100;

// ---- ink-only conformance gate ----------------------------------------------
// Every fill and stroke is the ink, the white ground, the neutral grey, the
// neutral hairline or none. Any other colour (gold, a brand hue) fails the run.
const ALLOWED = new Set([INK, GROUND, MUTED, HAIRLINE, "none"]);
function conform(svg) {
  for (const m of svg.matchAll(/\s(?:fill|stroke)="([^"]+)"/g))
    if (!ALLOWED.has(m[1].toLowerCase()))
      throw new Error(`ink-only rule violation: colour ${m[1]} in a generated asset`);
  return svg;
}
function caption(text, size, fill, letterSpacing = 0.18) {
  if (fill === INK)
    throw new Error("the tagline is set in the neutral grey, not in the ink of the logo");
  const o = outlined(mono, text.toUpperCase(), size, { letterSpacing });
  return {
    ...o,
    path: (x, y) =>
      `<path fill="${fill}" transform="translate(${r2(x)} ${r2(y)})" d="${o.d}"/>`,
  };
}

// ---- icon (WordPress.org directory icon) ------------------------------------
// The compact mark (square, 192 units) on a white 512 canvas with a neutral
// hairline, inset 8 with a 16-unit stroke for sharp 128/256 downsampling. The
// mark spans 405 units (79% of the canvas, the width of the earlier icon), so
// it stays inside the circular mask WordPress applies.
const ICON_MARK = 405;
function iconSvg() {
  const s = ICON_MARK / MARK_COMPACT.box[2];
  const o = (512 - ICON_MARK) / 2;
  return conform(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">` +
      `<rect x="8" y="8" width="496" height="496" fill="${GROUND}" stroke="${HAIRLINE}" stroke-width="16"/>` +
      `<g transform="translate(${r2(o)} ${r2(o)}) scale(${s.toFixed(5)}) translate(${-MARK_COMPACT.box[0]} ${-MARK_COMPACT.box[1]})">` +
      `<path fill="${INK}" fill-rule="evenodd" d="${MARK_COMPACT.d}"/></g>` +
      `</svg>`
  );
}

// ---- banner (WordPress.org directory banner) --------------------------------
// The horizontal lockup: the mark, a gap of data-gap x the mark height, and the
// wordmark, its ink box centred on the mark. Tagline below in tracked capitals.
function lockupWidth(h) {
  const wh = h * WORDMARK_HEIGHT_RATIO;
  return h + MARK.gap * h + WORDMARK_BOX[2] * (wh / WORDMARK_BOX[3]);
}
function placeLockup(x, y, h) {
  const ms = h / MARK.box[3];
  const wh = h * WORDMARK_HEIGHT_RATIO;
  const ws = wh / WORDMARK_BOX[3];
  const wx = x + h + MARK.gap * h;
  const wy = y + (h - wh) / 2;
  return (
    `<g transform="translate(${r2(x)} ${r2(y)}) scale(${ms.toFixed(5)}) translate(${-MARK.box[0]} ${-MARK.box[1]})">` +
    `<path fill="${INK}" fill-rule="evenodd" d="${MARK.d}"/></g>` +
    `<g transform="translate(${r2(wx)} ${r2(wy)}) scale(${ws.toFixed(5)}) translate(${-WORDMARK_BOX[0]} ${-WORDMARK_BOX[1]})">` +
    `<path fill="${INK}" fill-rule="evenodd" d="${WORDMARK.d}"/></g>`
  );
}
// The one product claim; the banner states it verbatim (the mono caption is set in
// capitals by caption(), a display style, not a variant of the words).
const PRODUCT_CLAIM = "The Open Source Agentic Teams Workspace";
function bannerSvg(W, H) {
  const tagline = tokens.voice.tagline;
  if (tagline !== PRODUCT_CLAIM)
    throw new Error(
      `Design token voice.tagline is "${tagline}", not the product claim "${PRODUCT_CLAIM}" — update the design checkout (DESIGN_REPO) first`
    );
  const lockH = Math.min(H * 0.34, 120);
  const lockW = lockupWidth(lockH);
  const x = (W - lockW) / 2;
  const y = (H - lockH) / 2 - H * 0.06;
  // Caption: tracked mono capitals, fitted so it never runs wider than the lockup.
  let size = Math.max(16, H * 0.052);
  let cap = caption(tagline, size, MUTED, 0.22);
  if (cap.w > lockW) {
    size = size * (lockW / cap.w);
    cap = caption(tagline, size, MUTED, 0.22);
  }
  const tag = cap.path((W - cap.w) / 2, y + lockH + H * 0.14);
  return conform(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">` +
      `<rect width="${W}" height="${H}" fill="${GROUND}"/>` +
      `${placeLockup(x, y, lockH)}${tag}` +
      `</svg>`
  );
}


// ---- emit + provenance ------------------------------------------------------
const OUT = join(root, ".wordpress-org");
mkdirSync(OUT, { recursive: true });
const entries = [];
async function png(svg, w, h) {
  return sharp(Buffer.from(svg), { density: 300 }).resize(w, h).png().toBuffer();
}
async function emit(name, svg, w, h, meta) {
  const data = await png(svg, w, h);
  writeFileSync(join(OUT, name), data);
  entries.push({
    path: `.wordpress-org/${name}`,
    ...meta,
    dimensions: `${w}x${h}`,
    tokensVersion: TOKENS_VERSION,
    sha256: createHash("sha256").update(data).digest("hex"),
    generatedBy: "node tools/generate-wordpress-org-assets.mjs",
  });
  console.log("wrote", name, `${w}x${h}`, `${(data.length / 1024).toFixed(1)}KB`);
}

const icon = iconSvg();
await emit("icon-128x128.png", icon, 128, 128, {
  source: "design assets/logo/next/mark.compact.svg",
  colorway: "ink mark on white, neutral hairline border",
});
await emit("icon-256x256.png", icon, 256, 256, {
  source: "design assets/logo/next/mark.compact.svg",
  colorway: "ink mark on white, neutral hairline border",
});
await emit("banner-772x250.png", bannerSvg(772, 250), 772, 250, {
  source: "design assets/logo/next/mark.svg + wordmark.svg",
  colorway: "ink lockup on white + neutral grey tagline",
});
await emit("banner-1544x500.png", bannerSvg(1544, 500), 1544, 500, {
  source: "design assets/logo/next/mark.svg + wordmark.svg",
  colorway: "ink lockup on white + neutral grey tagline",
});

// No screenshots are generated. wp.org screenshots must be real browser captures
// of a live WordPress install; synthetic mock-ups misrepresent the product.
// They will be added in a later release once captured.

const manifest = {
  meta: {
    name: "Cinatra WordPress.org directory asset manifest",
    description:
      "Provenance for the WordPress.org plugin-directory assets in .wordpress-org/. Derived from the Cinatra design system (masters + tokens + brand spec); regenerate with tools/generate-wordpress-org-assets.mjs — never hand-edit.",
    designSource: "Cinatra design system",
    note: "icon + banner derive from the design system masters. The logo is ink only: the decided mark (icon) and the mark with the wordmark (banner) in the ink of the masters, on a neutral white ground; no brand colour. screenshot-1.png, screenshot-2.png and screenshot-3.png are real captures of the plugin running in a live wp-admin (assistant in action, account sign-in, and the connect/settings page), not generated assets; their captions live in readme.txt under == Screenshots ==.",
  },
  entries,
};
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nOK — ${entries.length} WordPress.org assets generated; manifest written.`);
