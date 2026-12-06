import { runReleaseVersion } from "./release-version-sync.mjs";

runReleaseVersion({
  envFile: ".env.version",
  envKey: "SYNAX_VERSION",
  command: process.argv[2] ?? "sync",
});
