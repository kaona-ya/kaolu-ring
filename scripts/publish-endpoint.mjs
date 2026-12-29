// Where scripts/publish-release.mjs sends the updates, and with which token. Pure functions,
// without network access, tested by scripts/check.mts. Same module as Kaolu Files and Kaolu Capture,
// except the token names, which are Wheel's.
//
// Addresses come from the environment only, there is no default one:
//   - KAONA_API_ADMIN_URL set: every PUT (installer, .sig, manifest) goes there. If it does not
//     answer, the script stops: no fallback to the public address.
//   - KAONA_API_ADMIN_URL unset or empty: the public address, KAONA_API_URL (required then).
//   - Token: KAONA_UPDATES_TOKEN_WHEEL (the app's own token), otherwise KAONA_UPDATES_TOKEN.
//     Otherwise the shared one, with a warning: UPDATES_TOKEN. Each one also has a _FILE form
//     (path to a file holding the token). No default location: none set, nothing is published.

import fs from "node:fs";

export const ADMIN_API_EXAMPLE = "https://admin.example.com:8443";
// The public address refuses bodies over 100 MB; the admin address takes up to 400 MB.
export const PUBLIC_DIRECT_LIMIT = 95 * 1024 * 1024;
export const ADMIN_DIRECT_LIMIT = 390 * 1024 * 1024;

const isLoopback = (host) => host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);

/**
 * Validates an address the token is sent to: https (http on loopback only, when allowed),
 * without credentials, path, query or fragment. Returns the origin (without a trailing /).
 * Throws if the address is unusable: a wrong address must never be used.
 */
function parseOrigin(raw, name, example, { loopbackHttp }) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error(`${name} invalide (attendu : ${example})`);
  }
  if (url.protocol !== "https:" && !(loopbackHttp && url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error(`${name} doit être en https${loopbackHttp ? " (http seulement vers 127.0.0.1)" : ""} : ${url.protocol}//${url.host}`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} ne doit pas contenir d'identifiants`);
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new Error(`${name} : l'origine seule, sans chemin (${example})`);
  }
  return url.origin;
}

export const parseAdminUrl = (raw) => parseOrigin(raw, "KAONA_API_ADMIN_URL", ADMIN_API_EXAMPLE, { loopbackHttp: true });
export const parsePublicUrl = (raw, name = "KAONA_API_URL") => parseOrigin(raw, name, "https://api.example.com", { loopbackHttp: false });
/** The update server as seen from the upload host. */
export const parseUploadApiUrl = (raw) => parseOrigin(raw, "KAONA_UPLOAD_API_URL", "http://127.0.0.1:3080", { loopbackHttp: true });

/** The SSH name of the upload host: `host` or `user@host`, in letters, digits, dots, dashes and underscores. */
export function parseUploadHost(raw) {
  const host = String(raw || "").trim();
  if (!/^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw new Error("KAONA_UPLOAD_HOST invalide (attendu : un nom SSH, server.example.com ou user@server.example.com)");
  }
  return host;
}

/**
 * Picks the publication address.
 * @returns {{ base: string, via: "admin" | "public", readBase: string }}
 *   base: where the PUTs go; readBase: the public address, for reads.
 */
export function resolvePublishTarget(env, { legacyVar = "KAONA_API_URL" } = {}) {
  const publicUrl = String(env[legacyVar] || "").trim();
  const admin = (env.KAONA_API_ADMIN_URL || "").trim();
  if (!publicUrl) throw new Error(`${legacyVar} non défini : adresse du serveur de mises à jour (voir .env.example).`);
  const readBase = parsePublicUrl(publicUrl, legacyVar);
  if (!admin) return { base: readBase, via: "public", readBase };
  return { base: parseAdminUrl(admin), via: "admin", readBase };
}

/**
 * The publication token and where it comes from (never its value in the logs).
 * @returns {{ token: string, source: string, warning?: string }} source: the variable, the file,
 *   or "" if none. warning: set when the token is the shared one (UPDATES_TOKEN or the file).
 */
export const TOKEN_NAMES = ["KAONA_UPDATES_TOKEN_WHEEL", "KAONA_UPDATES_TOKEN", "UPDATES_TOKEN"];

export function resolveUpdatesToken(env, { readFile = defaultReadFile } = {}) {
  const read = (name) => {
    const v = (env[name] || "").trim();
    if (v) return { token: v, source: name };
    const file = (env[`${name}_FILE`] || "").trim();
    if (!file) return null;
    const fromFile = (readFile(file) || "").trim();
    if (!fromFile) throw new Error(`${name}_FILE : fichier introuvable ou vide.`);
    return { token: fromFile, source: `${name}_FILE` };
  };
  for (const name of ["KAONA_UPDATES_TOKEN_WHEEL", "KAONA_UPDATES_TOKEN"]) {
    const got = read(name);
    if (got) return got;
  }
  const shared = read("UPDATES_TOKEN");
  if (shared) {
    return {
      ...shared,
      warning: `jeton commun (${shared.source}) : poser KAONA_UPDATES_TOKEN_WHEEL, le jeton commun doit être retiré du serveur.`,
    };
  }
  return { token: "", source: "" };
}

function defaultReadFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export function isDryRun(argv, env) {
  return argv.includes("--dry-run") || env.KAONA_DRY_RUN === "1";
}

/**
 * How a file goes up: "direct" (PUT to target.base) or "host" (scp to the server host, then curl there). KAONA_UPLOAD_VIA=direct|host forces one way.
 */
export function uploadRoute(size, target, env = {}) {
  const forced = String(env.KAONA_UPLOAD_VIA || "").trim();
  if (forced === "direct" || forced === "host") return forced;
  return size > (target.via === "admin" ? ADMIN_DIRECT_LIMIT : PUBLIC_DIRECT_LIMIT) ? "host" : "direct";
}

/** What the dry run prints: address and token source, never the token itself. */
export function describeTarget(app, target, tokenInfo) {
  const lines = [
    `[dry-run] appli : ${app}`,
    `[dry-run] publication (PUT) : ${target.base}/v1/updates/${app}/… (${target.via === "admin" ? "port admin" : "adresse publique"})`,
    `[dry-run] jeton : ${tokenInfo.token ? `présent (${tokenInfo.source})` : "absent"}`,
  ];
  if (tokenInfo.warning) lines.push(`[dry-run] ⚠ ${tokenInfo.warning}`);
  if (target.via === "public") {
    lines.push("[dry-run] KAONA_API_ADMIN_URL non défini : adresse publique, refusée si le serveur n'accepte plus les envois publics.");
  }
  return lines;
}
