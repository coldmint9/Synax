import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { validateCuaArtifact } from "./validate-cua-artifact.js";

const root = join(import.meta.dirname, "..");
const serverDist = join(root, "server-dist");
const src = join(root, "node_modules");

const generatedDirectoryCleanup = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 100,
} as const;
mkdirSync(join(serverDist, "file-generation"), { recursive: true });
cpSync(join(root, "services/local-node/modules/agent-runtime/file-generation/bootstrap.py"), join(serverDist, "file-generation/bootstrap.py"));
mkdirSync(join(serverDist, "python-execution"), { recursive: true });
cpSync(join(root, "services/local-node/modules/agent-runtime/python-execution/guard.py"), join(serverDist, "python-execution/guard.py"));
mkdirSync(join(serverDist, "video-input"), { recursive: true });
cpSync(join(root, "services/local-node/modules/agent-runtime/video-input/video-frames.py"), join(serverDist, "video-input/video-frames.py"));
mkdirSync(join(serverDist, "image-input"), { recursive: true });
cpSync(join(root, "services/local-node/modules/agent-runtime/image-input/heic-to-jpeg.py"), join(serverDist, "image-input/heic-to-jpeg.py"));


writeFileSync(
  join(serverDist, "package.json"),
  JSON.stringify({ name: "synax-server", private: true }),
);
console.log("  wrote server-dist/package.json");

const dest = join(serverDist, "node_modules");
await rm(dest, generatedDirectoryCleanup);
mkdirSync(dest, { recursive: true });


const isSourceMap = (source: string): boolean => source.endsWith(".map");

const ripgrepPackage = "@vscode/ripgrep-universal";
const ripgrepSource = join(src, ripgrepPackage);

const ripgrepPlatformBin = join("bin", `${process.platform}-${process.arch}`);
mkdirSync(join(dest, "@vscode"), { recursive: true });
cpSync(ripgrepSource, join(dest, ripgrepPackage), {
  recursive: true,
  
  dereference: true,
  filter: (source) => {
    if (isSourceMap(source)) return false;
    const path = relative(ripgrepSource, source);
    if (path !== "bin" && !path.startsWith(`bin${sep}`)) return true;
    return (
      path === "bin" ||
      path === ripgrepPlatformBin ||
      path.startsWith(`${ripgrepPlatformBin}${sep}`)
    );
  },
});
console.log(`  copied ${ripgrepPackage}`);


const dynamicPackages = [
  "playwright-core",
  "node-pty",
];

const nodePtyPlatform = `${process.platform}-${process.arch}`;
for (const pkg of dynamicPackages) {
  const sourceDir = join(src, pkg);
  cpSync(sourceDir, join(dest, pkg), {
    recursive: true,
    dereference: true,
    filter: (source) => {
      if (isSourceMap(source)) return false;
      if (pkg !== "node-pty") return true;
      const path = relative(sourceDir, source);
      if (path !== "prebuilds" && !path.startsWith(`prebuilds${sep}`)) return true;
      const platformDir = join("prebuilds", nodePtyPlatform);
      return path === "prebuilds" || path === platformDir || path.startsWith(`${platformDir}${sep}`);
    },
  });
  console.log(`  copied ${pkg}`);
}


const copiedRuntime = new Set<string>();
function copyRuntimePackage(
  name: string,
  sourceParent = src,
  destParent = dest,
): void {
  const sourceDir = join(sourceParent, name);
  const targetDir = join(destParent, name);
  if (copiedRuntime.has(targetDir)) return;
  if (!existsSync(sourceDir))
    throw new Error(`Missing packaged runtime dependency: ${sourceDir}`);
  copiedRuntime.add(targetDir);
  mkdirSync(destParent, { recursive: true });
  cpSync(sourceDir, targetDir, {
    recursive: true,
    
    dereference: true,
    filter: (source) =>
      !isSourceMap(source) &&
      !source.startsWith(`${join(sourceDir, "node_modules")}${sep}`) &&
      source !== join(sourceDir, "node_modules"),
  });
  const manifest = JSON.parse(
    readFileSync(join(sourceDir, "package.json"), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  
  for (const dependency of [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ]) {
    const nested = join(sourceDir, "node_modules", dependency);
    if (existsSync(nested))
      copyRuntimePackage(
        dependency,
        join(sourceDir, "node_modules"),
        join(targetDir, "node_modules"),
      );
    
    
    
    else if (existsSync(join(src, dependency)))
      copyRuntimePackage(dependency, src, destParent);
  }
}
copyRuntimePackage("trash");
copyRuntimePackage("pdfjs-dist");
copyRuntimePackage("@napi-rs/canvas");

const cuaHelperModules = join(root, "synax-computer-use-dist", "node_modules");
mkdirSync(cuaHelperModules, { recursive: true });
copyRuntimePackage("@trycua/cua-driver", src, cuaHelperModules);

copyRuntimePackage("@ubjs/core", src, cuaHelperModules);
copyRuntimePackage("@ubjs/node", src, cuaHelperModules);
for (const name of readdirSync(join(src, "@trycua")).filter(name => name.startsWith("cua-driver-")))
  copyRuntimePackage(`@trycua/${name}`, src, cuaHelperModules);
for (const name of readdirSync(join(src, "@ubjs")).filter(name => name.startsWith("node-")))
  copyRuntimePackage(`@ubjs/${name}`, src, cuaHelperModules);

validateCuaArtifact({
  helperRoot: join(root, "synax-computer-use-dist"),
  platform: process.platform,
  arch: process.arch,
  requireDriver: false,
});



const mcpSource = join(root, "electron/resources/mcp");
await rm(join(serverDist, "mcp"), generatedDirectoryCleanup);
cpSync(mcpSource, join(serverDist, "mcp"), {
  recursive: true,
  filter: source => !source.endsWith(".test.ts") && !source.endsWith(".DS_Store") && !source.endsWith("__pycache__"),
});


await rm(join(serverDist, "skills/builtin"), generatedDirectoryCleanup);
cpSync(join(root, "services/local-node/skills/builtin"), join(serverDist, "skills/builtin"), {
  recursive: true,
  filter: (source) => !["node_modules", ".DS_Store"].includes(basename(source)),
});
cpSync(join(root, "services/local-node/modules/agent-runtime/synax/builtin/AGENTS.md"), join(serverDist, "instructions/AGENTS.md"));

await rm(join(serverDist, "flow-roles/builtin"), generatedDirectoryCleanup);

await rm(join(serverDist, "prototypes/tree-embedding-bench"), generatedDirectoryCleanup);
for (const name of ["analyzer-worker.cjs", "scan-pipeline-worker.thread.cjs"]) {
  rmSync(join(serverDist, "workers", name), { force: true });
}
await rm(join(serverDist, "migrations"), generatedDirectoryCleanup);

mkdirSync(join(serverDist, "workers"), { recursive: true });
for (const name of ["owned-process-runner.cjs", "process-guardian.cjs"]) {
  cpSync(
    join(root, "services/worker/jobs", name),
    join(serverDist, "workers", name),
  );
}
console.log("native modules ready.");
