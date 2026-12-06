#!/usr/bin/env node





const fs = require("node:fs");
const path = require("node:path");



if (process.platform !== "win32") process.exit(0);

const modules = path.join(__dirname, "..", "node_modules");

function patch(target, marker, pattern, replacement) {
  if (!fs.existsSync(target)) return false;
  const source = fs.readFileSync(target, "utf8");
  if (source.includes(marker)) return false;
  if (!source.includes(pattern)) {
    throw new Error(
      `Windows packaging compatibility patch no longer matches ${target}; review scripts/patch-electron-windows-build.cjs.`,
    );
  }
  fs.writeFileSync(target, source.replace(pattern, replacement));
  return true;
}

const forge = path.join(modules, "@electron-forge", "core", "dist", "api", "package.js");
const forgePattern =
  "const bins = await (0, fast_glob_1.default)(node_path_1.default.join(buildPath, '**/.bin/**/*'));";
const forgeReplacement =
  "const bins = await (0, fast_glob_1.default)(node_path_1.default.join(buildPath, '**/.bin/**/*').replaceAll('\\\\', '/'));" +
  " // synax-win-fast-glob";

const windowsSign = path.join(modules, "@electron", "windows-sign", "dist", "cjs", "files.js");
const signPattern = "const IS_SCRIPT_REGEX = /\\.(vbs|wsf|ps1)$/i;";
const signReplacement =
  "const IS_SCRIPT_REGEX = /$^/; // synax-skip-script-signing";

const changed =
  patch(forge, "synax-win-fast-glob", forgePattern, forgeReplacement) |
  patch(windowsSign, "synax-skip-script-signing", signPattern, signReplacement);
if (changed) console.log("Patched Windows desktop packaging dependencies.");