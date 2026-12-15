// Draws every profile card twice (light and dark) into profile/cards/ and writes README.md.
// Cards are SVG images with CSS keyframe animation only: GitHub shows them as images, so no
// JavaScript, hover or outside files. Each card loops: build, hold, clear, build again.
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import * as icons from "simple-icons";
import subsetFont from "subset-font";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const config = JSON.parse(await readFile(join(here, "config.json"), "utf8"));

let data = null;
try {
  data = JSON.parse(await readFile(join(here, "data", "github.json"), "utf8"));
} catch {
  // no fetched data: sample data below, labelled on the cards
}
const sample = !data;
if (sample) data = sampleData();

const fontDir = join(root, "node_modules", "@fontsource", "jetbrains-mono", "files");
const FONTS = {
  400: await readFile(join(fontDir, "jetbrains-mono-latin-400-normal.woff2")),
  700: await readFile(join(fontDir, "jetbrains-mono-latin-700-normal.woff2")),
};

// ---------- colours ----------
const THEMES = {
  light: {
    name: "light",
    bg: "#FBF3EC", border: "#EAD3CC", text: "#1E0B0C", sub: "#7A5E5A",
    sq: ["#F1E2DD", "#F7C6BF", "#F08A80", "#E1141A", "#9A0B10"],
    accent: "#E1141A",
  },
  dark: {
    name: "dark",
    bg: "#140A0B", border: "#2E1A1C", text: "#FBF3EC", sub: "#A98F8B",
    sq: ["#24100F", "#5A0D12", "#9A1218", "#E1141A", "#FF5A5E"],
    accent: "#FF5A5E",
  },
};
const toRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) =>
  "#" + toRgb(a).map((v, i) => Math.round(v + (toRgb(b)[i] - v) * t).toString(16).padStart(2, "0")).join("");
function ramp(stops, n) {
  return Array.from({ length: n }, (_, k) => {
    const p = (k / (n - 1)) * (stops.length - 1);
    const i = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[i], stops[i + 1], p - i);
  });
}
// 7 shades for the avatar: empty, then 6 steps of "ink" (darker in light mode, brighter in dark mode)
for (const th of Object.values(THEMES)) th.shades = [th.sq[0], ...ramp(th.sq.slice(1), 6)];

// ---------- small helpers ----------
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (n) => +n.toFixed(2);
const num = (n) => n.toLocaleString("en-US");
const CHAR = 0.6; // JetBrains Mono advance width, in em
function rng(seedText) {
  let a = createHash("sha1").update(seedText).digest().readUInt32LE(0);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const day = (d) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const dayShort = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
function wrap(text, max) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if ((line + " " + word).trim().length > max) {
      lines.push(line);
      line = word;
    } else line = (line + " " + word).trim();
  }
  if (line) lines.push(line);
  return lines;
}

// ---------- animation ----------
// Every animated element gets a class like "pop37": kind "pop", starting 37 x 0.05 s into the loop.
// All kinds hold until 90% of the loop and clear by 95%, so the whole card clears together.
const HOLD = 90;
const GONE = 95;
const KINDS = {
  pop: (s, k) => [
    [s, "opacity:0;transform:scale(.3)"],
    [s + 0.22 * k, "opacity:1;transform:scale(1.15)"],
    [s + 0.4 * k, "opacity:1;transform:scale(1)"],
  ],
  fade: (s, k) => [[s, "opacity:0"], [s + 0.5 * k, "opacity:1"]],
  slide: (s, k) => [
    [s, "opacity:0;transform:translateX(-18px)"],
    [s + 0.5 * k, "opacity:1;transform:translateX(0)"],
  ],
  drop: (s, k) => [
    [s, "opacity:0;transform:translateY(-60px)"],
    [s + 0.28 * k, "opacity:1;transform:translateY(3px)"],
    [s + 0.42 * k, "opacity:1;transform:translateY(0)"],
  ],
  flip: (s, k) => [
    [s, "opacity:0;transform:scaleX(0)"],
    [s + 0.18 * k, "opacity:1;transform:scaleX(.15)"],
    [s + 0.45 * k, "opacity:1;transform:scaleX(1)"],
  ],
  type: (s, k) => [[s, "opacity:0"], [s + 0.04 * k, "opacity:1"]],
};

class Card {
  constructor(w, h, th, loop = 12) {
    Object.assign(this, { w, h, th, loop });
    this.chars = { 400: new Set(" "), 700: new Set(" ") };
    this.used = new Map();
    this.extraCss = "";
  }
  // animation class for an element that starts `delay` seconds into the loop
  a(kind, delay) {
    const step = Math.round(delay * 20);
    const name = `${kind}${step}`;
    this.used.set(name, { kind, step });
    return name;
  }
  // a class for squares that show at the start and fade out `delay` seconds in
  out(delay) {
    const step = Math.round(delay * 20);
    const name = `out${step}`;
    this.used.set(name, { kind: "out", step });
    return name;
  }
  text(x, y, str, { size = 16, weight = 400, fill = this.th.text, anchor = "start", cls = "", attrs = "" } = {}) {
    for (const ch of String(str)) this.chars[weight].add(ch);
    return `<text x="${f(x)}" y="${f(y)}" font-size="${size}"${weight === 700 ? ' font-weight="700"' : ""} fill="${fill}"${
      anchor === "start" ? "" : ` text-anchor="${anchor}"`
    }${cls ? ` class="${cls}"` : ""}${attrs ? " " + attrs : ""}>${esc(str)}</text>`;
  }
  // a <text> made of coloured runs: [[text, fill, weight], ...]
  runs(x, y, parts, { size = 16, cls = "" } = {}) {
    const spans = parts
      .map(([str, fill, weight = 400]) => {
        for (const ch of str) this.chars[weight].add(ch);
        return `<tspan fill="${fill}"${weight === 700 ? ' font-weight="700"' : ""}>${esc(str)}</tspan>`;
      })
      .join("");
    return `<text x="${f(x)}" y="${f(y)}" font-size="${size}" xml:space="preserve"${cls ? ` class="${cls}"` : ""}>${spans}</text>`;
  }
  // three squares and a path-like label at the top of a card
  head(label, right = "", { rightFill } = {}) {
    const { th } = this;
    let s = "";
    [th.sq[2], th.sq[3], th.sq[4]].forEach((fill, i) => {
      s += `<rect x="${32 + i * 16}" y="30" width="12" height="12" rx="2.5" fill="${fill}" class="${this.a("pop", 0.1 + i * 0.08)}"/>`;
    });
    s += this.text(90, 41, label, { size: 17, weight: 700, cls: this.a("slide", 0.3) });
    if (right) s += this.text(this.w - 32, 41, right, { size: 14, fill: rightFill ?? th.sub, anchor: "end", cls: this.a("fade", 0.4) });
    return s;
  }
  sampleTag() {
    return sample ? this.text(this.w - 32, this.h - 18, "Sample data", { size: 12, fill: this.th.accent, anchor: "end" }) : "";
  }
  async fontCss() {
    let css = "";
    for (const weight of [400, 700]) {
      if (this.chars[weight].size <= 1) continue;
      const sub = await subsetFont(FONTS[weight], [...this.chars[weight]].join(""), { targetFormat: "woff2" });
      css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${sub.toString("base64")}) format("woff2")}`;
    }
    return css;
  }
  animCss() {
    const k = 100 / this.loop; // percent of the loop per second
    let css = "";
    for (const [name, { kind, step }] of [...this.used].sort()) {
      const s = (step / 20) * k;
      let frames;
      if (kind === "out") {
        frames = [[0, "opacity:0"], [2, "opacity:1"], [s, "opacity:1"], [s + 0.3 * k, "opacity:0"], [100, "opacity:0"]];
      } else {
        frames = KINDS[kind](s, k);
        const last = frames.at(-1)[1];
        if (frames.at(-1)[0] >= HOLD) throw new Error(`${name} on a ${this.loop}s loop starts too late`);
        frames = [[0, frames[0][1]], ...frames, [HOLD, last], [GONE, last.replace("opacity:1", "opacity:0")], [100, last.replace("opacity:1", "opacity:0")]];
      }
      css += `@keyframes ${name}{${frames.map(([p, v]) => `${f(Math.min(p, 100))}%{${v}}`).join("")}}`;
      css += `.${name}{animation:${name} ${this.loop}s ease-out infinite both}`;
    }
    return css;
  }
  async svg(body, title) {
    const { w, h, th } = this;
    const css =
      (await this.fontCss()) +
      "text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}" +
      "[class]{transform-box:fill-box;transform-origin:center}" +
      this.animCss() +
      this.extraCss +
      "@media (prefers-reduced-motion:reduce){*{animation:none!important}}";
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">` +
      `<title>${esc(title)}</title><style>${css}</style>` +
      `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" fill="${th.bg}" stroke="${th.border}"/>` +
      body +
      `</svg>`
    );
  }
}

// a grid of empty squares, drawn once as a pattern
function emptyGrid(id, x, y, cols, rows, cell, size, rx, fill) {
  return (
    `<defs><pattern id="${id}" x="${f(x)}" y="${f(y)}" width="${f(cell)}" height="${f(cell)}" patternUnits="userSpaceOnUse">` +
    `<rect width="${f(size)}" height="${f(size)}" rx="${f(rx)}" fill="${fill}"/></pattern></defs>` +
    `<rect x="${f(x)}" y="${f(y)}" width="${f(cols * cell)}" height="${f(rows * cell)}" fill="url(#${id})"/>`
  );
}

// ---------- icons ----------
function icon(key, color, bg) {
  if (key.startsWith("si")) {
    const ic = icons[key];
    if (!ic) throw new Error(`simple-icons has no ${key}`);
    return `<path d="${ic.path}" fill="${color}"/>`;
  }
  const line = `fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round"`;
  switch (key) {
    case "radar":
      return `<circle cx="12" cy="12" r="10" ${line}/><circle cx="12" cy="12" r="5.5" ${line}/><path d="M12 12L19.5 5.5" ${line}/><circle cx="12" cy="12" r="1.8" fill="${color}"/><circle cx="16.5" cy="15" r="1.3" fill="${color}"/>`;
    case "atom":
      return `<ellipse cx="12" cy="12" rx="10.5" ry="4" ${line}/><ellipse cx="12" cy="12" rx="10.5" ry="4" transform="rotate(60 12 12)" ${line}/><ellipse cx="12" cy="12" rx="10.5" ry="4" transform="rotate(120 12 12)" ${line}/><circle cx="12" cy="12" r="2" fill="${color}"/>`;
    case "linkedin":
      return `<rect x="1" y="1" width="22" height="22" rx="4" fill="${color}"/><rect x="5" y="9.5" width="3" height="9" fill="${bg}"/><circle cx="6.5" cy="6.3" r="1.8" fill="${bg}"/><path d="M10.5 9.5h2.9v1.3c.5-.9 1.6-1.6 3-1.6 2.3 0 3.3 1.4 3.3 3.9v5.4h-3v-4.8c0-1.2-.4-1.9-1.4-1.9-1.1 0-1.8.8-1.8 2v4.7h-3z" fill="${bg}"/>`;
    case "globe":
      return `<circle cx="12" cy="12" r="10" ${line}/><ellipse cx="12" cy="12" rx="4.3" ry="10" ${line}/><path d="M2.5 9h19M2.5 15h19" ${line}/>`;
    default:
      return `<rect x="3" y="3" width="18" height="18" rx="4" ${line}/>`;
  }
}

// ---------- 5x7 pixel font for the header name ----------
const PIXEL_FONT = {
  A: "01110 10001 10001 11111 10001 10001 10001", B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110", D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111", F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111", H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001", N: "10001 10001 11001 10101 10011 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110", P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101", R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110", V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010", X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100", Z: "11111 00001 00010 00100 01000 10000 11111",
  " ": "00000 00000 00000 00000 00000 00000 00000",
};

// ---------- avatar: 40x40 levels 0..6 ----------
const AV = 40;
async function avatarLevels() {
  const file = join(here, "avatar.jpg");
  try {
    await access(file);
  } catch {
    return null;
  }
  const { data: px } = await sharp(file)
    .resize(AV, AV, { fit: "cover", position: sharp.strategy.attention })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const border = [];
  for (let i = 0; i < AV; i++) border.push(px[i], px[(AV - 1) * AV + i], px[i * AV], px[i * AV + AV - 1]);
  border.sort((a, b) => a - b);
  const bgValue = border[border.length >> 1];
  const isBg = (v) => Math.abs(v - bgValue) < 22 && bgValue > 150;
  const fg = [...px].filter((v) => !isBg(v)).sort((a, b) => a - b);
  const lo = fg[Math.floor(fg.length * 0.03)] ?? 0;
  const hi = fg[Math.floor(fg.length * 0.97)] ?? 255;
  const norm = (v) => Math.min(1, Math.max(0, (v - lo) / Math.max(1, hi - lo)));
  const levels = (invert) =>
    [...px].map((v) => (isBg(v) ? 0 : 1 + Math.min(5, Math.floor((invert ? 1 - norm(v) : norm(v)) * 6))));
  // light mode: dark pixels get the strongest ink; dark mode: bright pixels do
  return { light: levels(true), dark: levels(false) };
}
function shieldLevels() {
  const rand = rng("shield" + config.username);
  const out = [];
  for (let y = 0; y < AV; y++)
    for (let x = 0; x < AV; x++) {
      const u = (x + 0.5) / AV;
      const v = (y + 0.5) / AV;
      const top = 0.12;
      const mid = 0.55;
      const tip = 0.92;
      const half = v < mid ? 0.34 : 0.34 * Math.cos(((v - mid) / (tip - mid)) * (Math.PI / 2));
      const inside = v >= top && v <= tip && Math.abs(u - 0.5) <= half;
      const edge = inside && (Math.abs(u - 0.5) > half - 0.06 || v < top + 0.06 || v > tip - 0.07);
      const hole =
        Math.hypot(u - 0.5, v - 0.42) < 0.085 ||
        (v > 0.44 && v < 0.67 && Math.abs(u - 0.5) < 0.035 + (v - 0.44) * 0.12);
      let lv = 0;
      if (edge) lv = 6;
      else if (inside && !hole) lv = 2 + Math.round((1 - (v - top) / (tip - top)) * 2) + (u < 0.5 ? 1 : 0);
      else if (!inside && rand() < 0.1) lv = 1;
      out.push(Math.min(6, lv));
    }
  return out;
}
const avatar = await avatarLevels();
const shield = avatar ? null : shieldLevels();

// ---------- data shaped for the cards ----------
function sampleData() {
  const r = rng("sample");
  const start = Date.UTC(2025, 11, 14);
  const calendar = Array.from({ length: 367 }, (_, i) => [
    new Date(start + i * 86400000).toISOString().slice(0, 10),
    r() < 0.3 ? 0 : Math.floor(r() * 20),
  ]);
  return {
    fetchedAt: "2026-12-15T00:00:00Z", createdAt: "2018-01-11T00:00:00Z", followers: 10, commits: 1200,
    pullRequests: 300, issues: 20, repos: 25, stars: 40, contributions: calendar.reduce((n, d) => n + d[1], 0),
    calendar, languages: { HTML: 600, Swift: 200, JavaScript: 100, Python: 60, TypeScript: 40 },
  };
}

const years = Math.floor((Date.parse(data.fetchedAt) - Date.parse(data.createdAt)) / (365.25 * 86400000));
const cal = data.calendar;
const nonZero = cal.map((d) => d[1]).filter((n) => n > 0).sort((a, b) => a - b);
const q = (p) => nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * p))] ?? 1;
const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
const levelOf = (n) => (n === 0 ? 0 : n <= q1 ? 1 : n <= q2 ? 2 : n <= q3 ? 3 : 4);
let longest = { len: 0, start: -1 };
for (let i = 0, run = 0; i < cal.length; i++) {
  run = cal[i][1] > 0 ? run + 1 : 0;
  if (run > longest.len) longest = { len: run, start: i - run + 1 };
}
let current = { len: 0, start: -1 };
{
  let i = cal.length - 1;
  if (cal[i][1] === 0) i--; // today may not have a contribution yet
  let j = i;
  while (j >= 0 && cal[j][1] > 0) j--;
  current = { len: i - j, start: j + 1 };
}

const langTotal = Object.values(data.languages).reduce((a, b) => a + b, 0) || 1;
const langs = (() => {
  const sorted = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 4).map(([name, size]) => ({ name, size }));
  const rest = sorted.slice(4).reduce((n, [, s]) => n + s, 0);
  if (rest > 0) top.push({ name: "Other", size: rest });
  // whole squares that add up to 100 (largest remainder)
  const exact = top.map((l) => (l.size / langTotal) * 100);
  const squares = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - Math.floor(e), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; squares.reduce((a, b) => a + b, 0) < 100; k++) squares[order[k % order.length][1]]++;
  return top.map((l, i) => ({ ...l, pct: exact[i], squares: squares[i] }));
})();

// ---------- cards ----------
async function headerCard(th) {
  const c = new Card(1280, 420, th, 14);
  let b = "";
  // left: the avatar (or a shield when there is no photo) as a 40x40 grid of squares
  const AX = 40, AY = 40, CELL = 8.5, SZ = 7;
  b += emptyGrid("ae", AX, AY, AV, AV, CELL, SZ, 1.4, th.shades[0]);
  const lv = avatar ? avatar[th.name] : shield;
  b += `<defs><rect id="q" width="${f(SZ / CELL)}" height="${f(SZ / CELL)}" rx="${f(1.4 / CELL)}"/></defs>`;
  b += `<g transform="translate(${AX} ${AY}) scale(${CELL})">`;
  for (let level = 1; level <= 6; level++) {
    b += `<g fill="${th.shades[level]}">`;
    lv.forEach((l, i) => {
      if (l !== level) return;
      const x = i % AV, y = Math.floor(i / AV);
      b += `<use href="#q" x="${x}" y="${y}" class="${c.a("pop", 0.2 + (x + y) * 0.028)}"/>`;
    });
    b += `</g>`;
  }
  b += `</g>`;

  // right: the name in a 5x7 pixel font on a contribution grid
  const name = config.headerName.toUpperCase().replace(/[^A-Z ]/g, "").slice(0, 8);
  const cols = name.length * 6 + 1, rows = 9;
  const cell = Math.min(22, 790 / cols), size = cell * 0.8, rx = cell * 0.15;
  const gx = 450, gy = 46;
  const lit = new Set();
  [...name].forEach((ch, li) => {
    PIXEL_FONT[ch].split(" ").forEach((row, r) =>
      [...row].forEach((bit, col) => bit === "1" && lit.add(`${1 + li * 6 + col},${1 + r}`)),
    );
  });
  b += emptyGrid("ne", gx, gy, cols, rows, cell, size, rx, th.sq[0]);
  const rand = rng("name" + name);
  const colTime = (col) => 1.4 + col * 0.06;
  b += `<defs><rect id="n" width="${f(size)}" height="${f(size)}" rx="${f(rx)}"/></defs>`;
  // the random graph that shows first, then clears column by column
  const noise = { 1: [], 2: [], 3: [], 4: [] };
  for (let col = 0; col < cols; col++)
    for (let r = 0; r < rows; r++) {
      const p = rand();
      if (p < 0.42) continue;
      const level = p < 0.68 ? 1 : p < 0.85 ? 2 : p < 0.95 ? 3 : 4;
      noise[level].push(`<use href="#n" x="${f(gx + col * cell)}" y="${f(gy + r * cell)}" opacity="0" class="${c.out(colTime(col))}"/>`);
    }
  for (const level of [1, 2, 3, 4]) b += `<g fill="${th.sq[level]}">${noise[level].join("")}</g>`;
  // the name's squares light up left to right
  let litMarks = "";
  b += `<g fill="${th.accent}">`;
  for (const key of lit) {
    const [col, r] = key.split(",").map(Number);
    const x = f(gx + col * cell), y = f(gy + r * cell);
    b += `<use href="#n" x="${x}" y="${y}" class="${c.a("pop", colTime(col))}"/>`;
    litMarks += `<use href="#n" x="${x}" y="${y}"/>`;
  }
  b += `</g>`;
  // a soft light sweeps across the lit squares
  const gw = cols * cell;
  const k = 100 / c.loop;
  const s0 = f(colTime(cols) * k + 4), s1 = f(s0 + 1.3 * k);
  c.extraCss += `@keyframes sweep{0%,${s0}%{opacity:0;transform:translateX(0)}${f(s0 + 1)}%{opacity:1}${s1}%{opacity:1;transform:translateX(${f(gw + 220)}px)}${f(s1 + 0.5)}%,100%{opacity:0;transform:translateX(${f(gw + 220)}px)}}.sweep{animation:sweep ${c.loop}s linear infinite both}`;
  b +=
    `<defs><mask id="nm" maskUnits="userSpaceOnUse" x="0" y="0" width="1280" height="420"><g fill="#fff">${litMarks}</g></mask>` +
    `<linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>` +
    `<g mask="url(#nm)"><rect x="${gx - 220}" y="${gy}" width="220" height="${f(rows * cell)}" fill="url(#sg)" opacity="0" class="sweep"/></g>`;

  // name, role and location under the grid
  const ty = gy + rows * cell;
  const [role1, role2 = ""] = config.role.split(" · ");
  b += c.text(gx, ty + 50, config.fullName, { size: 30, weight: 700, cls: c.a("slide", 3.7) });
  b += c.text(gx, ty + 86, role1, { size: 20, fill: th.accent, weight: 700, cls: c.a("slide", 3.9) });
  if (role2) b += c.text(gx, ty + 114, role2, { size: 18, fill: th.text, cls: c.a("slide", 4.05) });
  b += `<rect x="${gx}" y="${ty + 132}" width="11" height="11" rx="2" fill="${th.accent}" class="${c.a("pop", 4.2)}"/>`;
  b += c.text(gx + 20, ty + 142, config.location, { size: 16, fill: th.sub, cls: c.a("slide", 4.2) });
  return c.svg(b, `${config.fullName}: ${config.role}. ${config.location}.`);
}

async function aboutCard(th) {
  const items = config.about;
  const step = 46;
  const c = new Card(1280, 100 + items.length * step + 12, th, 12);
  let b = c.head(`~/${config.username.toLowerCase()}`, "git log --graph --oneline");
  const x0 = 58, y0 = 112;
  const yTop = y0 - 5, yBot = y0 + (items.length - 1) * step - 5;
  const L = yBot - yTop;
  const k = 100 / c.loop;
  const t0 = 0.5, per = 0.45;
  const ds = f(t0 * k), de = f((t0 + (items.length - 1) * per) * k);
  c.extraCss += `@keyframes draw{0%,${ds}%{stroke-dashoffset:${L};opacity:1}${de}%,${HOLD}%{stroke-dashoffset:0;opacity:1}${GONE}%,100%{stroke-dashoffset:0;opacity:0}}.draw{animation:draw ${c.loop}s linear infinite both}`;
  b += `<line x1="${x0}" y1="${yTop}" x2="${x0}" y2="${yBot}" stroke="${th.sq[2]}" stroke-width="3" stroke-dasharray="${L}" stroke-dashoffset="0" class="draw"/>`;
  items.forEach((it, i) => {
    const y = y0 + i * step;
    const t = t0 + i * per;
    const head = i === 0;
    b += `<rect x="${x0 - 8}" y="${y - 13}" width="16" height="16" rx="3" fill="${head ? th.accent : th.sq[3]}"${
      head ? ` stroke="${th.text}" stroke-width="2"` : ""
    } class="${c.a("pop", t)}"/>`;
    const hash = createHash("sha1").update(it.type + it.message).digest("hex").slice(0, 7);
    const parts = [[hash + " ", th.accent]];
    if (head) parts.push(["(HEAD -> main) ", th.accent, 700]);
    parts.push([it.type + ": ", th.text, 700], [it.message, th.text]);
    b += c.runs(92, y, parts, { size: 17, cls: c.a("slide", t + 0.08) });
    b += c.text(1248, y, it.date, { size: 15, fill: th.sub, anchor: "end", cls: c.a("fade", t + 0.15) });
  });
  return c.svg(b, `About ${config.fullName}, as a git log: ${items.map((it) => `${it.message} (${it.date})`).join("; ")}.`);
}

async function tilesCard(th, { label, right, items, perRow, tileH, draw, title }) {
  const gap = 16;
  const rows = Math.ceil(items.length / perRow);
  const tileW = (1280 - 64 - gap * (perRow - 1)) / perRow;
  const c = new Card(1280, 78 + rows * (tileH + gap) + 18, th, 12);
  let b = c.head(label, right);
  items.forEach((it, i) => {
    const x = 32 + (i % perRow) * (tileW + gap);
    const y = 78 + Math.floor(i / perRow) * (tileH + gap);
    b += `<g class="${c.a("flip", 0.35 + i * 0.12)}">`;
    b += `<rect x="${f(x)}" y="${y}" width="${f(tileW)}" height="${tileH}" rx="10" fill="${th.sq[0]}" stroke="${th.border}"/>`;
    b += `<rect x="${f(x + tileW - 16)}" y="${y + 8}" width="8" height="8" rx="1.5" fill="${th.sq[2 + (i % 3)]}"/>`;
    b += draw(c, it, x, y, tileW);
    b += `</g>`;
  });
  return c.svg(b, title);
}

const stackCard = (th) =>
  tilesCard(th, {
    label: "~/stack",
    right: `${config.stack.length} tools`,
    items: config.stack,
    perRow: 8,
    tileH: 120,
    title: `Tools I use: ${config.stack.map((s) => s.name).join(", ")}.`,
    draw: (c, it, x, y, w) =>
      `<g transform="translate(${f(x + w / 2 - 22)} ${y + 22}) scale(${f(44 / 24)})">${icon(it.icon, th.text, th.sq[0])}</g>` +
      c.text(x + w / 2, y + 100, it.name, { size: 15, anchor: "middle" }),
  });

const certsCard = (th) =>
  tilesCard(th, {
    label: "~/certifications",
    right: `${config.certifications.length} certified`,
    items: config.certifications,
    perRow: 4,
    tileH: 84,
    title: `Certifications: ${config.certifications.map((s) => `${s.name} (${s.issuer})`).join(", ")}.`,
    draw: (c, it, x, y) => {
      let s = "";
      // a small 3x3 badge of squares
      for (let i = 0; i < 9; i++)
        s += `<rect x="${f(x + 20 + (i % 3) * 13)}" y="${y + 22 + Math.floor(i / 3) * 13}" width="10" height="10" rx="2" fill="${
          [th.sq[4], th.sq[3], th.sq[2]][(i + Math.floor(i / 3)) % 3]
        }"/>`;
      s += c.text(x + 74, y + 38, it.name, { size: 20, weight: 700 });
      s += c.text(x + 74, y + 62, it.issuer, { size: 14, fill: th.sub });
      return s;
    },
  });

async function statsCard(th) {
  const c = new Card(630, 360, th, 12);
  let b = c.head("~/stats", sample ? "" : "");
  const towers = [
    ["contribs", data.contributions],
    ["commits", data.commits],
    ["PRs", data.pullRequests],
    ["repos", data.repos],
    ["years", years],
  ];
  const maxBlocks = 7;
  const maxV = Math.max(...towers.map((t) => t[1]));
  const colW = (630 - 64) / towers.length;
  const base = 286, blk = 22, stepY = 25;
  towers.forEach(([label, v], i) => {
    const n = Math.max(1, Math.round((maxBlocks * Math.log10(v + 1)) / Math.log10(maxV + 1)));
    const cx = 32 + colW * i + colW / 2;
    for (let j = 0; j < n; j++) {
      const level = 1 + Math.min(3, Math.floor((j / maxBlocks) * 4));
      b += `<rect x="${f(cx - blk / 2)}" y="${base - (j + 1) * stepY + 3}" width="${blk}" height="${blk}" rx="3" fill="${th.sq[level]}" class="${c.a(
        "drop",
        0.4 + i * 0.3 + j * 0.09,
      )}"/>`;
    }
    const top = base - n * stepY;
    b += c.text(cx, top - 6, num(v), { size: 18, weight: 700, anchor: "middle", cls: c.a("pop", 0.6 + i * 0.3 + n * 0.09) });
    b += c.text(cx, base + 24, label, { size: 14, fill: th.sub, anchor: "middle", cls: c.a("fade", 0.5 + i * 0.3) });
  });
  b += `<line x1="32" y1="${base + 1}" x2="598" y2="${base + 1}" stroke="${th.border}" stroke-width="2"/>`;
  b += c.text(32, 342, "contribs, commits, PRs: last 12 months", { size: 12, fill: th.sub, cls: c.a("fade", 2.2) });
  b += c.sampleTag();
  return c.svg(b, `GitHub stats: ${towers.map(([l, v]) => `${num(v)} ${l}`).join(", ")}.`);
}

async function languagesCard(th) {
  const c = new Card(630, 360, th, 12);
  let b = c.head("~/languages", "1 square = 1%");
  const colors = [th.sq[4], th.sq[3], th.sq[2], th.sq[1], th.sub];
  const cell = 24, size = 20, gx = 32, gy = 82;
  b += emptyGrid("le", gx, gy, 10, 10, cell, size, 3, th.sq[0]);
  const fills = langs.flatMap((l, i) => Array(l.squares).fill(colors[i]));
  fills.forEach((fill, k) => {
    b += `<rect x="${gx + (k % 10) * cell}" y="${gy + Math.floor(k / 10) * cell}" width="${size}" height="${size}" rx="3" fill="${fill}" class="${c.a(
      "pop",
      0.4 + k * 0.024,
    )}"/>`;
  });
  langs.forEach((l, i) => {
    const y = 104 + i * 40;
    const t = 0.6 + i * 0.2;
    b += `<rect x="300" y="${y - 13}" width="16" height="16" rx="3" fill="${colors[i]}" class="${c.a("pop", t)}"/>`;
    b += c.text(328, y, l.name, { size: 17, cls: c.a("slide", t) });
    b += c.text(598, y, `${l.pct < 1 ? "<1" : Math.round(l.pct)}%`, { size: 17, weight: 700, anchor: "end", cls: c.a("fade", t + 0.1) });
  });
  b += c.sampleTag();
  return c.svg(b, `Languages in my public repos: ${langs.map((l) => `${l.name} ${Math.round(l.pct)}%`).join(", ")}.`);
}

async function streakCard(th) {
  const c = new Card(1280, 310, th, 14);
  let b = c.head("~/streak", `${num(data.contributions)} contributions in the last year`);
  const cell = 15, size = 12, gx = 32, gy = 96;
  const firstDow = new Date(cal[0][0] + "T00:00:00Z").getUTCDay();
  const pos = (i) => ({ col: Math.floor((i + firstDow) / 7), row: (i + firstDow) % 7 });
  const weeks = pos(cal.length - 1).col + 1;
  b += emptyGrid("se", gx, gy, weeks, 7, cell, size, 2.5, th.sq[0]);
  // month labels
  let lastLabelCol = -9;
  cal.forEach(([d], i) => {
    if (d.endsWith("-01")) {
      const { col } = pos(i);
      if (col - lastLabelCol > 2) {
        b += c.text(gx + col * cell, gy - 10, new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), {
          size: 12, fill: th.sub, cls: c.a("fade", 0.3),
        });
        lastLabelCol = col;
      }
    }
  });
  const byLevel = { 1: "", 2: "", 3: "", 4: "" };
  cal.forEach(([, n], i) => {
    const lv = levelOf(n);
    if (!lv) return;
    const { col, row } = pos(i);
    byLevel[lv] += `<rect x="${gx + col * cell}" y="${gy + row * cell}" width="${size}" height="${size}" rx="2.5" class="${c.a("pop", 0.3 + col * 0.03)}"/>`;
  });
  for (const lv of [1, 2, 3, 4]) b += `<g fill="${th.sq[lv]}">${byLevel[lv]}</g>`;
  // the longest streak lights up one day at a time
  const lit = th.text;
  const stepT = Math.min(0.06, 3 / Math.max(1, longest.len));
  b += `<g fill="${lit}">`;
  for (let d = 0; d < longest.len; d++) {
    const { col, row } = pos(longest.start + d);
    b += `<rect x="${gx + col * cell}" y="${gy + row * cell}" width="${size}" height="${size}" rx="2.5" class="${c.a("pop", 2.4 + d * stepT)}"/>`;
  }
  b += `</g>`;
  // legend
  const ly = gy + 7 * cell + 26;
  b += c.text(gx, ly, "less", { size: 12, fill: th.sub });
  [0, 1, 2, 3, 4].forEach((lv, i) => (b += `<rect x="${gx + 40 + i * 16}" y="${ly - 11}" width="12" height="12" rx="2.5" fill="${th.sq[lv]}"/>`));
  b += c.text(gx + 126, ly, "more", { size: 12, fill: th.sub });
  b += `<rect x="${gx + 180}" y="${ly - 11}" width="12" height="12" rx="2.5" fill="${lit}"/>`;
  b += c.text(gx + 200, ly, "longest streak", { size: 12, fill: th.sub });

  // numbers on the right
  const rx = 880;
  const range = (s) => (s.len ? `${dayShort(cal[s.start][0])} - ${dayShort(cal[s.start + s.len - 1][0])}` : "none yet");
  const stats = [
    [num(data.contributions), "total contributions", `${day(cal[0][0])} - ${day(cal.at(-1)[0])}`, th.accent],
    [`${current.len} day${current.len === 1 ? "" : "s"}`, "current streak", range(current), th.text],
    [`${longest.len} day${longest.len === 1 ? "" : "s"}`, "longest streak", range(longest), th.text],
  ];
  stats.forEach(([big, label, sub], i) => {
    const y = 100 + i * 66;
    const t = 1.6 + i * 0.25;
    b += c.text(rx, y, big, { size: 26, weight: 700, fill: stats[i][3], cls: c.a("slide", t) });
    b += c.text(rx, y + 21, label, { size: 14, fill: th.text, cls: c.a("fade", t + 0.1) });
    b += c.text(rx, y + 39, sub, { size: 13, fill: th.sub, cls: c.a("fade", t + 0.15) });
  });
  b += c.sampleTag();
  return c.svg(
    b,
    `${num(data.contributions)} contributions in the last year. Current streak ${current.len} days, longest streak ${longest.len} days (${range(longest)}).`,
  );
}

async function projectsHeadCard(th) {
  const c = new Card(1280, 86, th, 12);
  let b = "";
  [th.sq[2], th.sq[3], th.sq[4]].forEach((fill, i) => {
    b += `<rect x="${32 + i * 18}" y="31" width="14" height="14" rx="3" fill="${fill}" class="${c.a("pop", 0.1 + i * 0.08)}"/>`;
  });
  b += c.runs(98, 50, [["$ ", th.accent, 700], ["ls ~/projects", th.text, 700]], { size: 24, cls: c.a("slide", 0.35) });
  b += c.text(1248, 49, `${config.projects.length} projects`, { size: 15, fill: th.sub, anchor: "end", cls: c.a("fade", 0.5) });
  return c.svg(b, "Projects");
}

async function projectCard(th, p, index) {
  const c = new Card(630, 172, th, 12);
  let b = "";
  b += c.text(32, 50, p.name, { size: 22, weight: 700, cls: c.a("slide", 0.3) });
  // an arrow in a square, top right
  b += `<g class="${c.a("pop", 0.5)}"><rect x="570" y="28" width="28" height="28" rx="6" fill="${th.sq[0]}" stroke="${th.border}"/><path d="M579 47l10-10m-7 0h7v7" fill="none" stroke="${th.accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  wrap(p.description, 56)
    .slice(0, 2)
    .forEach((line, i) => (b += c.text(32, 84 + i * 23, line, { size: 16, fill: th.sub, cls: c.a("fade", 0.6 + i * 0.12) })));
  const y = 146;
  b += `<rect x="32" y="${y - 12}" width="13" height="13" rx="2.5" fill="${th.accent}" class="${c.a("pop", 1)}"/>`;
  b += c.text(53, y, p.language, { size: 14, cls: c.a("fade", 1) });
  let x = 53 + p.language.length * 14 * CHAR + 22;
  p.tags.forEach((tag, i) => {
    const w = tag.length * 13 * CHAR + 20;
    b += `<g class="${c.a("pop", 1.15 + i * 0.12)}"><rect x="${f(x)}" y="${y - 17}" width="${f(w)}" height="24" rx="6" fill="${th.sq[0]}" stroke="${th.border}"/>`;
    b += c.text(x + w / 2, y, tag, { size: 13, fill: th.text, anchor: "middle" }) + `</g>`;
    x += w + 8;
  });
  // a row of squares along the bottom edge, filling in
  for (let i = 0; i < 6; i++)
    b += `<rect x="${f(598 - (6 - i) * 14 + 2)}" y="${y - 11}" width="10" height="10" rx="2" fill="${th.sq[1 + ((i + index) % 4)]}" class="${c.a(
      "pop",
      1.4 + i * 0.08,
    )}"/>`;
  return c.svg(b, `${p.name}: ${p.description} (${p.language})`);
}

async function linkCard(th, l, index) {
  const c = new Card(300, 72, th, 12);
  let b = "";
  b += `<g class="${c.a("pop", 0.2 + index * 0.15)}"><g transform="translate(22 22) scale(${f(28 / 24)})">${icon(l.icon, th.text, th.bg)}</g></g>`;
  b += c.text(66, 44, l.name, { size: 21, weight: 700, cls: c.a("slide", 0.35 + index * 0.15) });
  for (let i = 0; i < 3; i++)
    b += `<rect x="${236 + i * 14}" y="30" width="10" height="10" rx="2" fill="${th.sq[2 + i]}" class="${c.a("pop", 0.6 + index * 0.15 + i * 0.1)}"/>`;
  return c.svg(b, l.name);
}

async function footerCard(th) {
  const c = new Card(1280, 168, th, 12);
  let b = "";
  const size = 18, cw = size * CHAR, x0 = 32;
  b += c.text(x0, 52, "$", { size, weight: 700, fill: th.accent, cls: c.a("type", 0.2) });
  const cmd = "git push origin main";
  [...cmd].forEach((ch, i) => {
    if (ch !== " ") b += c.text(x0 + (i + 2) * cw, 52, ch, { size, cls: c.a("type", 0.4 + i * 0.06) });
  });
  const label = "Writing objects: ";
  b += c.text(x0, 92, label, { size: 16, fill: th.sub, cls: c.a("type", 1.8) });
  const bx = x0 + label.length * 16 * CHAR, n = 32, cell = 17;
  b += emptyGrid("fe", bx, 79, n, 1, cell, 13, 2.5, th.sq[0]);
  for (let i = 0; i < n; i++)
    b += `<rect x="${f(bx + i * cell)}" y="79" width="13" height="13" rx="2.5" fill="${th.sq[1 + Math.min(3, Math.floor((i / n) * 4))]}" class="${c.a("pop", 2 + i * 0.07)}"/>`;
  b += c.text(bx + n * cell + 10, 92, "100%, done.", { size: 16, fill: th.sub, cls: c.a("type", 4.3) });
  b += c.text(x0, 132, "Everything up-to-date", { size: 20, weight: 700, fill: th.accent, cls: c.a("type", 4.8) });
  c.extraCss += `@keyframes blink{0%,49%{opacity:1}50%,100%{opacity:0}}.blink{animation:blink 1.1s steps(1) infinite}`;
  b += `<g class="${c.a("type", 4.9)}"><rect x="${x0 + 22 * 20 * CHAR}" y="115" width="11" height="20" fill="${th.accent}" class="blink"/></g>`;
  return c.svg(b, "git push origin main. Everything up-to-date.");
}

// ---------- write everything ----------
const outDir = join(here, "cards");
await mkdir(outDir, { recursive: true });
const cards = [];
async function emit(name, make, alt) {
  for (const th of Object.values(THEMES)) await writeFile(join(outDir, `${name}-${th.name}.svg`), await make(th));
  cards.push({ name, alt });
  return name;
}

await emit("header", headerCard, `${config.fullName}: ${config.role}`);
await emit("about", aboutCard, `About me as a git log: ${config.about.map((a) => a.message).join("; ")}`);
await emit("stack", stackCard, `Tools: ${config.stack.map((s) => s.name).join(", ")}`);
await emit("certifications", certsCard, `Certifications: ${config.certifications.map((s) => s.name).join(", ")}`);
await emit("stats", statsCard, `${num(data.contributions)} contributions, ${num(data.commits)} commits and ${num(data.pullRequests)} pull requests in the last year`);
await emit("languages", languagesCard, `Languages: ${langs.map((l) => `${l.name} ${Math.round(l.pct)}%`).join(", ")}`);
await emit("streak", streakCard, `Contribution graph: longest streak ${longest.len} days`);
await emit("projects", projectsHeadCard, "Projects");
for (const [i, p] of config.projects.entries()) await emit(`project-${i + 1}`, (th) => projectCard(th, p, i), `${p.name}: ${p.description}`);
for (const [i, l] of config.links.entries()) await emit(`link-${i + 1}`, (th) => linkCard(th, l, i), l.name);
await emit("footer", footerCard, "git push origin main: Everything up-to-date");

const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" alt="${esc(alt)}" width="${width}"></picture>`;
const altOf = (name) => cards.find((c) => c.name === name).alt;
const full = (name) => pic(name, altOf(name), "100%");
const linked = (url, name, width) => `<a href="${esc(url)}">${pic(name, altOf(name), width)}</a>`;

const readme = [
  `<!-- Made by profile/render.mjs from profile/config.json. Edit that file, not this one. -->`,
  `<div align="center">`,
  ``,
  full("header"),
  full("about"),
  full("stack"),
  full("certifications"),
  `${pic("stats", altOf("stats"), "49%")} ${pic("languages", altOf("languages"), "49%")}`,
  full("streak"),
  full("projects"),
  `${linked(config.projects[0].link, "project-1", "49%")} ${linked(config.projects[1].link, "project-2", "49%")}`,
  `${linked(config.projects[2].link, "project-3", "49%")} ${linked(config.projects[3].link, "project-4", "49%")}`,
  config.links.map((l, i) => linked(l.url, `link-${i + 1}`, "23%")).join(" "),
  full("footer"),
  ``,
  `</div>`,
  ``,
].join("\n");
await writeFile(join(root, "README.md"), readme);

if (process.argv.includes("--preview")) {
  const page = (scheme) =>
    `<section style="color-scheme:${scheme};background:${scheme === "dark" ? "#0d1117" : "#fff"};padding:24px"><h2 style="font:600 14px system-ui;color:${
      scheme === "dark" ? "#e6edf3" : "#1f2328"
    }">${scheme}</h2><div style="width:830px">${readme.replace(/<picture>.*?<\/picture>/gs, (m) =>
      m.replace(/<source[^>]*>/, "").replace(/-light\.svg/, `-${scheme}.svg`),
    )}</div></section>`;
  await writeFile(
    join(root, "preview.html"),
    `<!doctype html><meta charset="utf-8"><title>Profile preview</title><body style="margin:0;display:flex;gap:0;align-items:flex-start">${page("light")}${page("dark")}</body>`,
  );
}
console.log(`Rendered ${cards.length} cards (${sample ? "sample" : "real"} data) and README.md.`);
