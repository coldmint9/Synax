import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const files = {
  package: resolve(root, "package.json"),
  clientPackage: resolve(root, "client/package.json"),
  lock: resolve(root, "package-lock.json"),
  clientLock: resolve(root, "client/package-lock.json"),
};

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function readVersion(envFile, envKey) {
  const match = readFileSync(envFile, "utf8").match(new RegExp(`^${envKey}=(\\d+\\.\\d+\\.\\d+)$`, "m"));
  if (!match) throw new Error(`${envFile} must contain ${envKey}=x.y.z`);
  return match[1];
}

function bump(version, kind) {
  const [major, minor, patch] = version.split(".").map(Number);
  return kind === "patch" ? `${major}.${minor}.${patch + 1}` : `${major}.${minor + 1}.0`;
}

export function syncVersion(version, envFile, envKey) {
  const packageJson = readJson(files.package);
  const clientPackage = readJson(files.clientPackage);
  const lock = readJson(files.lock);
  const clientLock = readJson(files.clientLock);

  packageJson.version = version;
  clientPackage.version = version;
  lock.version = version;
  lock.packages[""].version = version;
  lock.packages.client.version = version;
  clientLock.version = version;
  clientLock.packages[""].version = version;

  writeFileSync(envFile, `${envKey}=${version}\n`);
  writeJson(files.package, packageJson);
  writeJson(files.clientPackage, clientPackage);
  writeJson(files.lock, lock);
  writeJson(files.clientLock, clientLock);

  for (const file of ["runtime-sidecar/Cargo.toml", "runtime-sidecar/Cargo.lock"]) {
    const path = resolve(root, file);
    writeFileSync(path, readFileSync(path, "utf8").replace(
      /(name = "synax-runtime-sidecar"\r?\nversion = ")[^"]+(")/,
      (_match, prefix, suffix) => `${prefix}${version}${suffix}`,
    ));
  }

  for (const file of [
    "cli/main.ts",
    "client/src/app/pages/AboutPage.tsx",
    "services/local-node/infrastructure/mcp/mcp-client-manager.ts",
    "services/local-node/infrastructure/runtime/app-version.ts",
  ]) {
    const path = resolve(root, file);
    const source = readFileSync(path, "utf8");
    const updated = source
      .replace(/CLI_VERSION = "\d+\.\d+\.\d+"/, `CLI_VERSION = "${version}"`)
      .replace(/const VERSION = "\d+\.\d+\.\d+"/, `const VERSION = "${version}"`)
      .replace(/APP_VERSION = "\d+\.\d+\.\d+"/, `APP_VERSION = "${version}"`)
      .replace(/version: "\d+\.\d+\.\d+"/g, `version: "${version}"`);
    writeFileSync(path, updated);
  }
}

export function runReleaseVersion({ envFile, envKey, command }) {
  if (!["sync", "patch", "minor"].includes(command)) {
    throw new Error(`Usage: [patch|minor|sync] (${envKey})`);
  }

  const envPath = resolve(root, envFile);
  const current = readVersion(envPath, envKey);
  const version = command === "sync" ? current : bump(current, command);
  syncVersion(version, envPath, envKey);
  console.log(`${envKey}=${version}`);
}
