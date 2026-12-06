import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
}



function stateFile(): string {
  return path.join(app.getPath('userData'), 'window-state.json');
}

const DEFAULT_STATE: WindowState = { width: 1400, height: 900 };

export function loadWindowState(): WindowState {
  try {
    const raw = fs.readFileSync(stateFile(), 'utf-8');
    return { ...DEFAULT_STATE, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_STATE;
  }
}

export function saveWindowState(state: WindowState): void {
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(state));
  } catch {
    
  }
}
