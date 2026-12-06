import type { RegisteredTool } from '../contracts.js';
import { contextReferenceTool } from '../context-projection.js';

export const workTools: RegisteredTool[] = [contextReferenceTool];
