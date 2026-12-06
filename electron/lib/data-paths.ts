import { app } from "electron";
import path from "node:path";
import { RELEASE_DATA_ROOT_DIR_NAME } from "./app-profile.js";







export function getDataRoot(): string {
  if (process.env.DATA_ROOT) return path.resolve(process.env.DATA_ROOT);
  return path.join(app.getPath("home"), ".synax", RELEASE_DATA_ROOT_DIR_NAME);
}

export function getResourcePath(...segments: string[]): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  return path.resolve(app.getAppPath(), ...segments);
}
