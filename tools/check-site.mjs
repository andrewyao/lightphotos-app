// SPDX-License-Identifier: MIT OR Apache-2.0
//
// Checks the built site in dist/: every internal link and asset resolves, the
// sitemap lists exactly the pages that are their own canonical URL, and every
// page that is served carries a complete link preview.
//
//   pnpm build && node tools/check-site.mjs
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://lightphotos.app";
const dist = fileURLToPath(new URL("../dist", import.meta.url));

const problems = [];
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const redirects = new Set(
  readFileSync(join(dist, "_redirects"), "utf8").split("\n").filter((l) => l.startsWith("/")).map((l) => l.split(/\s+/)[0]),
);
const resolves = (path) =>
  path === "/" || redirects.has(path) || isFile(join(dist, path)) || isFile(join(dist, `${path}.html`));

const canonicals = new Set([`${SITE}/app`]);
// The web app's own page is copied in from the app repo, not built here.
const pages = globSync("**/*.html", { cwd: dist }).filter((f) => f !== "app.html");
for (const file of pages) {
  const html = readFileSync(join(dist, file), "utf8");
  const bad = (msg) => problems.push(`${file}: ${msg}`);

  for (const [, url] of html.matchAll(/\s(?:href|src|poster)="(\/[^"]*)"/g)) {
    if (!resolves(url.replace(/[?#].*/, ""))) bad(`broken link ${url}`);
  }

  if (redirects.has(`/${file}`)) continue; // Pages redirects before this file is served.

  const own = SITE + (file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`);
  const canonical = html.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
  if (canonical === own) canonicals.add(own);

  const meta = Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );
  for (const key of ["og:title", "og:description", "og:locale", "og:image", "og:image:alt", "twitter:card"]) {
    if (!meta[key]) bad(`no ${key}`);
  }
  if (!resolves((meta["og:image"] ?? "").replace(SITE, ""))) bad("preview image is missing");
  if (canonical && meta["og:url"] !== canonical) bad("og:url is not the canonical URL");
}

const listed = [...readFileSync(join(dist, "sitemap.xml"), "utf8").matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
if (new Set(listed).size !== listed.length) problems.push("sitemap.xml: duplicate entries");
for (const url of canonicals) if (!listed.includes(url)) problems.push(`sitemap.xml: missing ${url}`);
for (const url of listed) if (!canonicals.has(url)) problems.push(`sitemap.xml: ${url} is not a canonical page`);

for (const p of problems) console.log(p);
console.log(`${pages.length} pages, ${listed.length} sitemap entries, ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
