





















import { runSessionHomeGc, liveSessionHomeNames } from "../services/local-node/modules/agent-runtime/session-home-gc.js";

const GIB = 1024 ** 3;

type Args = {
  apply: boolean;
  force: boolean;
  json: boolean;
  keepDays: number;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, force: false, json: false, keepDays: 7 };
  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--apply") args.apply = true;
    else if (current === "--force") args.force = true;
    else if (current === "--json") args.json = true;
    else if (current === "--keep-days") {
      const value = Number(argv[index + 1]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--keep-days expects a non-negative number");
      }
      args.keepDays = value;
      index += 1;
    } else if (current.startsWith("--keep-days=")) {
      const value = Number(current.slice("--keep-days=".length));
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--keep-days expects a non-negative number");
      }
      args.keepDays = value;
    } else {
      throw new Error(`Unknown argument: ${current}`);
    }
  }
  return args;
}

function gigabytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(2)} GB`;
}

const args = parseArgs(process.argv.slice(2));

let liveNames: ReadonlySet<string> = new Set();
let verified = false;
try {
  liveNames = liveSessionHomeNames();
  verified = liveNames.size > 0;
} catch (error) {
  if (!args.json) {
    process.stderr.write(
      `live session set unavailable (${error instanceof Error ? error.message : String(error)})\n`,
    );
  }
}

const report = await runSessionHomeGc({
  dryRun: !args.apply,
  keepDays: args.keepDays,
  liveNames,
  maxDeletions: Number.POSITIVE_INFINITY,
  measureBytes: true,
});

if (args.json) {
  
  process.stdout.write(`${JSON.stringify({ ...report, liveSessions: liveNames.size, verified })}\n`);
} else {
  const rows = report.deleted.map((entry) => [
    entry.root,
    entry.name,
    entry.ageDays.toFixed(1),
    entry.bytes === undefined ? "-" : `${(entry.bytes / 1024 ** 2).toFixed(1)} MB`,
    entry.reason,
  ]);
  const header = ["root", "name", "age(d)", "size", "reason"];
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column].length)),
  );
  const line = (cells: string[]) =>
    cells.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd();

  process.stdout.write(`${line(header)}\n`);
  for (const row of rows.slice(0, 40)) process.stdout.write(`${line(row)}\n`);
  if (rows.length > 40) process.stdout.write(`... and ${rows.length - 40} more\n`);
  process.stdout.write(
    `\n${report.dryRun ? "dry run" : "collection"}: ${report.deleted.length} directories, ` +
      `${gigabytes(report.freedBytes)}; scanned ${report.scanned}, kept ${report.kept}, ` +
      `live sessions ${verified ? liveNames.size : "unverified"}\n`,
  );
  if (report.deleted.length === 0) process.stdout.write("nothing to collect\n");
}

if (args.apply && !verified && !args.force) {
  process.stderr.write(
    "\nrefusing to apply: the live session set could not be verified from this process.\n" +
      "Review the dry run above, then re-run with --force if the list is correct.\n",
  );
  process.exitCode = 1;
}
