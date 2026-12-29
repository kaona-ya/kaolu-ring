#!/usr/bin/env node
// The service addresses a package ships in electron/services.local.json (ignored by git).
//
//   node scripts/services-config.mjs write            writes the file from the environment, then .env.local
//   node scripts/services-config.mjs check <app.asar> reads it back from a built package
//
// Both stop with an error when an address is missing or refused by electron/services.cjs: without
// them the app can neither look for updates nor sign in. KAONA_ALLOW_NO_SERVICES=1 allows a
// package without online services. The addresses themselves are never printed.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { localEnv } from "./local-env.mjs";
import { readAsarFile } from "./pack-asar.mjs";

const require = createRequire(import.meta.url);
const { ENV_NAMES, resolveServices } = require("../electron/services.cjs");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEYS = Object.keys(ENV_NAMES);
export const LOCAL_FILE = path.join(ROOT, "electron", "services.local.json");
export const PACKED_FILE = "electron/services.local.json";

/** The variables whose address is absent or refused in `services`. */
export function missingServices(services) {
  return KEYS.filter((key) => !services[key]).map((key) => ENV_NAMES[key]);
}

function requireAll(services, where, env) {
  const missing = missingServices(services);
  if (missing.length && env.KAONA_ALLOW_NO_SERVICES !== "1") {
    throw new Error(`${where}: missing or invalid ${missing.join(", ")} (see .env.example).`);
  }
  return missing;
}

/** Writes the addresses of `env`, or of the file already there, and returns the missing ones. */
export function writeServicesConfig({ env = localEnv(), file = LOCAL_FILE } = {}) {
  const services = resolveServices({ env, file });
  const missing = requireAll(services, "services.local.json", env);
  const values = Object.fromEntries(KEYS.filter((key) => services[key]).map((key) => [key, services[key]]));
  if (Object.keys(values).length) fs.writeFileSync(file, JSON.stringify(values, null, 2) + "\n");
  return missing;
}

/** Reads the addresses out of a built app.asar, the way the installed app does. */
export function checkPackagedServices(asar, { env = process.env } = {}) {
  let packed = {};
  try {
    packed = JSON.parse(readAsarFile(asar, PACKED_FILE).toString("utf8"));
  } catch {
    // Absent or unreadable: every address is missing
  }
  const asEnv = Object.fromEntries(KEYS.map((key) => [ENV_NAMES[key], packed?.[key]]));
  return requireAll(resolveServices({ env: asEnv, file: "" }), path.basename(asar), env);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, asar] = process.argv.slice(2);
  try {
    if (mode !== "write" && !(mode === "check" && asar)) throw new Error("Usage: services-config.mjs write | check <app.asar>");
    const missing = mode === "write" ? writeServicesConfig() : checkPackagedServices(asar);
    console.log(missing.length ? `services: ${missing.length} address(es) left out on request` : "services: every address present");
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  }
}
