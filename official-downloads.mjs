// The publisher catalog is deployment-controlled. Never normalize or fetch these URLs.
const STEAM_WINDOWS_INSTALLER = 'https://cdn.fastly.steamstatic.com/client/installer/SteamSetup.exe';
const noOfficialDownload = () => null;
const validId = id => typeof id === 'string' && id.length === 32 && /^[a-f0-9]{32}$/.test(id);

/**
 * Read the optional CLOUDSITE_OFFICIAL_DOWNLOADS map once at startup.
 * Malformed configuration disables only the official channel (no raw config is logged).
 * The returned function accepts a catalog record, never request input or an upstream URL.
 */
export function parseOfficialDownloads(raw) {
  if (typeof raw !== 'string' || raw.length > 32768) return noOfficialDownload;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return noOfficialDownload; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return noOfficialDownload;
  const entries = Object.entries(parsed);
  if (entries.length > 128 ||
      entries.some(([id, url]) => !validId(id) || url !== STEAM_WINDOWS_INSTALLER)) {
    return noOfficialDownload;
  }
  const approved = new Map(entries);
  return item => item?.visible === true && validId(item.id)
    ? (approved.get(item.id) ?? null)
    : null;
}

