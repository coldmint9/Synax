import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { prepareTestProcessEnvironment } from "./environment.js";

prepareTestProcessEnvironment();
const root = mkdtempSync(path.join(os.tmpdir(), `Synax-vitest-${process.pid}-`));
process.env.DATA_ROOT = root;



afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
