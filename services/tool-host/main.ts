






import { runToolHostEntry } from "./entrypoint.js";

void runToolHostEntry().catch((error: unknown) => {
  process.stderr.write(
    `[tool-host] failed to start: ${
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    }\n`,
  );
  process.exit(1);
});
