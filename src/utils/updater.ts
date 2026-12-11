import { UpdateInfo } from "../types";

export const APP_VERSION = "0.2.0";
export const APP_RELEASE_DATE = "2026-12-11";
const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/philippebaque/ShrinkVideo/releases/latest";

interface GitHubAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GitHubAsset[];
}

export function normalizeVersion(raw: string): number[] {
  return raw
    .trim()
    .replace(/^v/i, "")
    .split("-")[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewerVersion(latestRaw: string, currentRaw: string): boolean {
  const latest = normalizeVersion(latestRaw);
  const current = normalizeVersion(currentRaw);
  const maxLen = Math.max(latest.length, current.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = latest[i] ?? 0;
    const b = current[i] ?? 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

function pickDownloadUrl(release: GitHubReleaseResponse, platform: string): string {
  const fallback =
    release.html_url || "https://github.com/philippebaque/ShrinkVideo/releases/latest";
  const assets = release.assets ?? [];

  if (platform === "macos") {
    const dmg = assets.find((a) => a.name.toLowerCase().endsWith(".dmg"));
    if (dmg) return dmg.browser_download_url;
  } else if (platform === "windows") {
    const msi = assets.find((a) => a.name.toLowerCase().endsWith(".msi"));
    if (msi) return msi.browser_download_url;
    const exe = assets.find((a) => a.name.toLowerCase().endsWith(".exe"));
    if (exe) return exe.browser_download_url;
    const zip = assets.find((a) => a.name.toLowerCase().endsWith(".zip"));
    if (zip) return zip.browser_download_url;
  } else if (platform === "linux") {
    const appImage = assets.find((a) => a.name.toLowerCase().endsWith(".appimage"));
    if (appImage) return appImage.browser_download_url;
    const deb = assets.find((a) => a.name.toLowerCase().endsWith(".deb"));
    if (deb) return deb.browser_download_url;
  }

  return fallback;
}

export async function checkLatestRelease(platform: string): Promise<UpdateInfo | null> {
  const response = await fetch(GITHUB_LATEST_RELEASE_API, {
    headers: {
      Accept: "application/vnd.github+json",
    },
  });
  if (!response.ok) {
    return null;
  }
  const data = (await response.json()) as GitHubReleaseResponse;
  const tagName = data.tag_name ?? "";
  const cleanLatest = tagName.replace(/^v/i, "");
  if (!cleanLatest || !isNewerVersion(cleanLatest, APP_VERSION)) {
    return null;
  }

  return {
    currentVersion: APP_VERSION,
    latestVersion: cleanLatest,
    releaseUrl:
      data.html_url || "https://github.com/philippebaque/ShrinkVideo/releases/latest",
    downloadUrl: pickDownloadUrl(data, platform),
    releaseNotes: (data.body ?? "").trim(),
    publishedAt: data.published_at ?? "",
  };
}
