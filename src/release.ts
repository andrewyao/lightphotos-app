// SPDX-License-Identifier: MIT OR Apache-2.0
//
// Download sizes, read once per site build from the newest GitHub release, the
// same one the download links resolve to. The visitor's browser never asks
// GitHub. If the API is unreachable, rate-limited or missing a build, every
// size falls back to the release below, so the page never mixes two releases.
const LATEST = "https://api.github.com/repos/andrewyao/lightphotos/releases/latest";

// v0.1.41, in bytes.
const FALLBACK = {
  "lightphotos-macos-arm64.dmg": 9757419,
  "lightphotos-macos-x86_64.dmg": 10793930,
  "lightphotos-windows-x86_64.zip": 18874278,
  "lightphotos-linux-x86_64.tar.gz": 20222106,
  "lightphotos-linux-arm64.tar.gz": 18990239,
};

export type ReleaseFile = keyof typeof FALLBACK;
const files = Object.keys(FALLBACK) as ReleaseFile[];

async function latestSizes(): Promise<typeof FALLBACK> {
  const res = await fetch(LATEST, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "website-build" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const { assets } = (await res.json()) as { assets: { name: string; size: number }[] };
  const latest = { ...FALLBACK };
  for (const file of files) {
    const size = assets.find((a) => a.name === file)?.size;
    if (!size || !Number.isInteger(size) || size < 0) throw new Error(`no size for ${file}`);
    latest[file] = size;
  }
  return latest;
}

const sizes = await latestSizes().catch((e: Error) => {
  console.warn(`[release sizes] using the committed sizes: ${e.message}`);
  return FALLBACK;
});

// Decimal megabytes, as Finder and GitHub's own page count them.
export const downloadSize = (file: ReleaseFile) => `${(sizes[file] / 1e6).toFixed(1)} MB`;
