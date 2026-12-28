// SPDX-License-Identifier: MIT OR Apache-2.0
//
// /sitemap.xml: every page a search engine should index, at its canonical URL.
// Built from the same lists the pages are, so a new language, help topic or
// post appears here by itself. Left out: the 404 page, and /docs, which
// redirects to its first topic.
import { posts } from "../blogs";
import { docSlugs } from "../docs";
import { canonicalUrl, defaultLocale, localeInfo, locales } from "../i18n/locales";

// Pages with a translation in every language.
const translated = [
  "/",
  "/downloads.html",
  "/blogs.html",
  "/feedback.html",
  "/privacy.html",
  "/terms.html",
  ...docSlugs.map((slug) => `/docs/${slug}.html`),
];

// Pages whose only canonical URL is the English one.
const englishOnly = ["/app.html", ...posts.map((p) => `/blogs/${p.slug}.html`)];

const alternates = (path: string) =>
  [
    ...locales.map((l) => [localeInfo[l].htmlLang, canonicalUrl(l, path)]),
    ["x-default", canonicalUrl(defaultLocale, path)],
  ]
    .map(([hreflang, href]) => `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}"/>`)
    .join("");

export function GET() {
  const urls = [
    ...translated.flatMap((path) =>
      locales.map((l) => `<url><loc>${canonicalUrl(l, path)}</loc>${alternates(path)}</url>`),
    ),
    ...englishOnly.map((path) => `<url><loc>${canonicalUrl(defaultLocale, path)}</loc></url>`),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join("\n")}
</urlset>
`;
  return new Response(xml, { headers: { "Content-Type": "application/xml" } });
}
