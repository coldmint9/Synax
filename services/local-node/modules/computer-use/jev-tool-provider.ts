import * as z from 'zod/v4';
import type { RegisteredTool, SessionToolProvider } from '../agent-runtime/contracts.js';
import { agentRuntimeStore } from '../agent-runtime/session-store.js';
import { CUA_SERVER_ID, getRuntimeCuaConfig } from '../../infrastructure/mcp/runtime-cua-config.js';
import { mcpClientManager } from '../../infrastructure/mcp/mcp-client-manager.js';
import { configuredJevProviderId, resolveJevCredentials } from './jev-credentials.js';
import { resolveComputerUseStrategy } from './strategy.js';
import { enableDirectFallback } from './fallback.js';
import { desktopVisualCandidates, visualCandidates } from './visual-regions.js';
import { LiveJevDecisionService, MockJevDecisionService, JevInvalidDecisionError, validateJevDecision, type Candidate, type JevDecisionService } from './jev-decision.js';
import { runDecisionRounds, ABSTAIN_CANDIDATE_ID, REOBSERVE_CANDIDATE_ID, type DecisionRoundsOutcome } from './decision-rounds.js';
import { resolveEffectiveComputerUseSettings } from './effective-settings.js';

const schema = z.object({
  goal: z.string().min(1).max(2000),
  pid: z.number().int().positive(),
  windowId: z.number().int().positive(),
  text: z.string().max(1000).optional(),
}).strict();







export const MAX_DECISION_ROUNDS = 2;

type CuaWindowObservation = {
  degraded?: unknown;
  error?: unknown;
  errors?: unknown;
  reason?: unknown;
  elements?: unknown;
};







export function describeCuaObservationFailure(structured: unknown): string | null {
  if (!structured || typeof structured !== 'object') {
    return 'CUA Driver returned no window observation. Grant the Synax Computer Use helper Accessibility and Screen Recording permissions in macOS System Settings, then retry Computer Use. Synax itself does not need these permissions.';
  }
  const state = structured as CuaWindowObservation;
  if (state.degraded === true) {
    const detail = [state.error, state.reason, state.errors]
      .flatMap(value => Array.isArray(value) ? value : [value])
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join('; ');
    return `CUA Driver is running in degraded mode${detail ? ` (${detail})` : ''}. Grant the Synax Computer Use helper Accessibility and Screen Recording permissions in macOS System Settings, then retry Computer Use. Synax itself does not need these permissions.`;
  }
  return null;
}






export class CuaObservationError extends Error {}

type DesktopCapture = { captureId: string; displayId: string };


const DESKTOP_CAPTURE_MAX_DIMENSION = 1280;





async function observeDesktopCapture(projectId: string | undefined, sessionId: string, signal?: AbortSignal): Promise<DesktopCapture | null> {
  const capture = await mcpClientManager.callTool(
    CUA_SERVER_ID, 'get_desktop_state', { max_image_dimension: DESKTOP_CAPTURE_MAX_DIMENSION }, projectId, sessionId, signal,
  );
  const state = capture.structuredContent as { capture_id?: unknown; display?: unknown } | undefined;
  const captureId = state?.capture_id;
  if (!capture.ok || typeof captureId !== 'string' || !captureId) return null;
  const displayId = typeof state?.display === 'string' && state.display.trim() ? state.display.trim() : 'primary';
  return { captureId, displayId };
}











async function desktopObservationCandidates(projectId: string | undefined, sessionId: string, signal?: AbortSignal): Promise<{ candidates: Candidate[]; capture: DesktopCapture } | null> {
  const capture = await observeDesktopCapture(projectId, sessionId, signal);
  if (!capture) return null;
  const parsed = await mcpClientManager.callTool(
    CUA_SERVER_ID, 'parse_visual_regions',
    { capture_id: capture.captureId, options: { kinds: ['text', 'icon'], min_confidence: 0.8, max_regions: 100 } },
    projectId, sessionId, signal,
  );
  if (!parsed.ok) return null;
  return { candidates: desktopVisualCandidates(parsed.structuredContent, capture.captureId, capture.displayId), capture };
}

function standaloneCandidates(reobserve: string): Candidate[] {
  return [{ id: REOBSERVE_CANDIDATE_ID, description: reobserve }, { id: ABSTAIN_CANDIDATE_ID, description: 'Stop: insufficient evidence' }];
}

export function makeCandidates(structured: unknown, pid: number, windowId: number, text?: string): Candidate[] {
  if (!structured || typeof structured !== 'object') return standaloneCandidates('Reobserve the window');
  const state = structured as { snapshot_id?: unknown; elements?: unknown };
  const snapshotId = typeof state.snapshot_id === 'string' ? state.snapshot_id : undefined;
  const elements = Array.isArray(state.elements) ? state.elements : [];
  const result: Candidate[] = [];
  if (snapshotId) for (const raw of elements.slice(0, 80)) {
    if (!raw || typeof raw !== 'object') continue;
    const element = raw as Record<string, unknown>;
    const index = element.element_index;
    const label = typeof element.label === 'string' ? element.label.trim().slice(0, 120) : '';
    const role = typeof element.role === 'string' ? element.role.toLowerCase() : '';
    if (!Number.isInteger(index) || (index as number) < 0 || !label) continue;
    if (['button', 'checkbox', 'radio', 'link', 'menu item'].some(kind => role.includes(kind))) {
      result.push({ id: `click_${index}`, label, description: `Click ${label} (${role})`, tool: 'click', route: 'semantic', args: { pid, window_id: windowId, snapshot_id: snapshotId, element_index: index, delivery_mode: 'background' } });
    }
    if (text && ['text field', 'textfield', 'input', 'textbox'].some(kind => role.includes(kind))) {
      result.push({ id: `type_${index}`, label, description: `Type the user-provided text into ${label}`, tool: 'type_text', route: 'semantic', args: { pid, window_id: windowId, snapshot_id: snapshotId, element_index: index, text, delivery_mode: 'background' } });
    }
    if (result.length >= 30) break;
  }
  return [...result,
    { id: REOBSERVE_CANDIDATE_ID, description: 'Reobserve the current window' },
    { id: ABSTAIN_CANDIDATE_ID, description: 'Stop without taking an action' },
  ];
}


export type ComputerUseRoundObservation = {
  scope: 'window' | 'desktop';
  capture: DesktopCapture | null;
  
  windowObservationError: string | null;
  candidates: Candidate[];
};

type RoundObservationParams = {
  projectId: string | undefined;
  sessionId: string;
  pid: number;
  windowId: number;
  text: string | undefined;
  perception: 'disabled' | 'auto' | 'required';
  signal: AbortSignal | undefined;
};







async function observeComputerUseRound(params: RoundObservationParams): Promise<ComputerUseRoundObservation> {
  const { projectId, sessionId, pid, windowId, text, perception, signal } = params;
  const observer = await mcpClientManager.callTool(CUA_SERVER_ID, 'get_window_state', { pid, window_id: windowId, include_screenshot: false, max_elements: 80 }, projectId, sessionId, signal);
  const observationFailure = observer.ok
    ? describeCuaObservationFailure(observer.structuredContent)
    : (observer.error ?? 'Cua observation failed');
  if (observationFailure) {
    
    if (perception === 'disabled')
      throw new CuaObservationError(`${observationFailure} The capture-bound desktop fallback needs visual perception: set Computer Use perception to auto or required to let Jev act on visual regions.`);
    const fallback = await desktopObservationCandidates(projectId, sessionId, signal)
      .catch((error: unknown) => {
        throw new CuaObservationError(
          `${observationFailure} Desktop fallback also failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      });
    
    if (!fallback) throw new CuaObservationError(observationFailure);
    return {
      scope: 'desktop',
      capture: fallback.capture,
      windowObservationError: observationFailure,
      candidates: [...fallback.candidates, ...standaloneCandidates('Reobserve the primary desktop')],
    };
  }
  let candidates = makeCandidates(observer.structuredContent, pid, windowId, text);
  if (perception !== 'disabled' && !candidates.some(candidate => candidate.tool)) {
    const tools = mcpClientManager.getCachedTools(CUA_SERVER_ID, projectId, sessionId);
    const parser = tools.find(tool => tool.name === 'parse_visual_regions');
    const click = tools.find(tool => tool.name === 'click');
    const captureBound = !!click?.inputSchema &&
      JSON.stringify(click.inputSchema).includes('capture_id');
    if (!parser || !captureBound) {
      if (perception === 'required') throw new CuaObservationError('Cua capture-bound visual perception is unavailable');
    } else {
      const capture = await mcpClientManager.callTool(CUA_SERVER_ID, 'get_window_state',
        { pid, window_id: windowId, include_accessibility_tree: false },
        projectId, sessionId, signal);
      const captureId = (capture.structuredContent as { capture_id?: unknown } | undefined)?.capture_id;
      if (!capture.ok || typeof captureId !== 'string') {
        if (perception === 'required') throw new CuaObservationError(capture.error ?? 'Cua capture unavailable');
      } else {
        const parsed = await mcpClientManager.callTool(CUA_SERVER_ID, 'parse_visual_regions',
          { capture_id: captureId, options: { kinds: ['text', 'icon'], min_confidence: 0.8, max_regions: 100 } },
          projectId, sessionId, signal);
        if (!parsed.ok) {
          if (perception === 'required') throw new CuaObservationError(parsed.error ?? 'Cua visual parsing unavailable');
        } else {
          
          candidates = [...candidates, ...visualCandidates(parsed.structuredContent, captureId, pid, windowId)];
        }
      }
    }
  }
  return { scope: 'window', capture: null, windowObservationError: null, candidates };
}

export const jevSessionToolProvider: SessionToolProvider = {
  id: 'synax-computer-use-jev',
  getTools(sessionId) {
    const session = agentRuntimeStore.tryGetSession(sessionId);
    if (!session || !getRuntimeCuaConfig()) return [];
    const settings = resolveEffectiveComputerUseSettings(session.projectId);
    try { if (resolveComputerUseStrategy(settings) !== 'jev') return []; } catch { return []; }
    const tool: RegisteredTool = {
      id: 'computer.use', label: 'Computer Use (Jev)', category: 'mcp', mutability: 'task', resumeBehavior: 'wait_permission',
      description: 'Observe the target Cua window, resolve the goal to one semantic action, execute it, and reobserve to verify. A goal that names exactly one candidate label is resolved by the runtime itself because the Jev judge only chooses among candidates and never executes. Semantic accessibility elements are the only primary route; capture-bound pixel candidates are a downgraded fallback that appears only when the snapshot offers no actionable element, is labelled as such, and can be refused by the background-only runtime. Requires TypeSafe Jev API configuration. Does not access arbitrary coordinates.',
      progressiveDetails: 'Accepts { goal, pid, windowId, text? }. Use the exact process/window IDs from a current Cua observation; stale or inaccessible windows may fail. text is only for the requested typing action. A single side-effect action per call. An `abstain` decision takes no action; a `reobserve` decision makes the runtime take a fresh observation and decide again within a bounded budget, then reports `jev_reobserve_exhausted` instead of stalling. An unexecutable or reported outcome lists the actionable candidate ids so the next step can address a real element. If Direct Cua fallback is returned, wait for its tools to mount on the next step and use those available tool names. Window-scoped grounding failures fall back to a capture-bound primary-desktop observation whose click candidates are labelled last-resort desktop pixel actions and carry scope:"desktop"; that fallback requires perception auto or required, and the result reports the scope and the route of the executed action. Requires the Cua runtime and a configured Jev provider connection.',
      inputSchema: schema,
      async execute(input) {
        const args = schema.parse(input.args);
        input.abortSignal?.throwIfAborted();
        const configured = resolveEffectiveComputerUseSettings(session.projectId);
        if (resolveComputerUseStrategy(configured) !== 'jev' || !getRuntimeCuaConfig()) throw new Error('Jev Computer Use is unavailable');
        const credentials = resolveJevCredentials();
        const mock = process.env.NODE_ENV !== 'production' && process.env.SYNAX_JEV_MOCK === '1';
        if (!credentials && !mock) {
          const providerId = configuredJevProviderId();
          throw new Error(providerId
            ? `Jev is enabled with provider "${providerId}" but that provider connection has no API key: add one under Settings -> Providers, or set TYPESAFE_API_KEY`
            : 'Jev is enabled but no Jev API key is configured: set it in Settings -> Computer Use, or set TYPESAFE_API_KEY for the API sidecar');
        }
        const roundParams: RoundObservationParams = {
          projectId: session.projectId, sessionId, pid: args.pid, windowId: args.windowId,
          text: args.text, perception: configured.perception, signal: input.abortSignal,
        };
        const first = await observeComputerUseRound(roundParams);
        const client: JevDecisionService = mock
          ? new MockJevDecisionService()
          : new LiveJevDecisionService({
              apiKey: credentials!.apiKey,
              ...(credentials!.baseURL ? { baseURL: credentials!.baseURL } : {}),
              ...(credentials!.model ? { model: credentials!.model } : {}),
            });
        const timeout = AbortSignal.timeout(15_000);
        const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, timeout]) : timeout;
        let outcome: DecisionRoundsOutcome<ComputerUseRoundObservation>;
        try {
          outcome = await runDecisionRounds<ComputerUseRoundObservation>({
            goal: args.goal,
            maxRounds: MAX_DECISION_ROUNDS,
            observe: round => round === 1 ? Promise.resolve(first) : observeComputerUseRound(roundParams),
            candidatesFor: observation => observation.candidates,
            decide: async ({ observation, candidates }) => {
              const compactObservation = JSON.stringify({
                pid: args.pid,
                window_id: args.windowId,
                scope: observation.scope,
                ...(observation.capture ? { display_id: observation.capture.displayId } : {}),
                ...(observation.windowObservationError ? { window_observation_error: observation.windowObservationError } : {}),
                elements: candidates.filter(candidate => candidate.tool).map(candidate => ({ id: candidate.id, description: candidate.description })),
              }).slice(0, 12_000);
              return validateJevDecision(await client.choose({ goal: args.goal, observation: compactObservation, candidates }, signal), candidates);
            },
          });
        } catch (error) {
          if (error instanceof CuaObservationError || error instanceof JevInvalidDecisionError || configured.jev?.fallback !== 'direct' || input.abortSignal?.aborted) throw error;
          enableDirectFallback(sessionId);
          return {
            result: { acted: false, fallback: 'direct', reason: 'Jev unavailable; use Direct Cua tools after they are mounted on the next step.' },
            displaySummary: 'Jev unavailable; Direct Cua fallback enabled for this session', artifacts: [],
          };
        }
        if (outcome.kind !== 'action') {
          const exhausted = outcome.kind === 'exhausted';
          return {
            result: {
              acted: false,
              scope: first.scope,
              rounds: outcome.rounds,
              reason: exhausted ? 'jev_reobserve_exhausted' : 'jev_abstained',
              candidates: first.candidates.filter(candidate => candidate.tool).map(candidate => candidate.id).slice(0, 20),
            },
            displaySummary: exhausted
              ? `Jev asked to reobserve ${outcome.rounds} times without choosing an action; the window was observed again and no candidate was selected`
              : 'Jev abstained: the observation holds no candidate it can justify acting on',
            artifacts: [],
          };
        }
        const selected = outcome.candidate;
        const observed = outcome.observation;
        signal.throwIfAborted();
        const route = selected.route ?? 'semantic';
        const executed = await mcpClientManager.callTool(CUA_SERVER_ID, selected.tool, selected.args, session.projectId, sessionId, signal);
        if (!executed.ok) {
          const detail = executed.error ?? 'Cua action failed; reobserve before retrying';
          throw new Error(route === 'semantic'
            ? detail
            : `${detail} That action used a ${route === 'desktop-pixel' ? 'primary-desktop' : 'window'} pixel route, which the background-only runtime can refuse; reobserve and prefer a semantic element.`);
        }
        const after = observed.scope === 'desktop'
          ? await mcpClientManager.callTool(CUA_SERVER_ID, 'get_desktop_state', { max_image_dimension: DESKTOP_CAPTURE_MAX_DIMENSION }, session.projectId, sessionId, input.abortSignal)
          : await mcpClientManager.callTool(CUA_SERVER_ID, 'get_window_state', { pid: args.pid, window_id: args.windowId, include_screenshot: false, max_elements: 80 }, session.projectId, sessionId, input.abortSignal);
        const afterFailure = after.ok ? describeCuaObservationFailure(after.structuredContent) : (after.error ?? 'Cua observation failed');
        const verified = after.ok && !afterFailure;
        const decider = outcome.decidedBy === 'goal_match' ? 'matched from the goal' : 'selected by Jev';
        return {
          result: {
            acted: true, scope: observed.scope, route, selected: selected.id,
            decidedBy: outcome.decidedBy, rounds: outcome.rounds, confidence: outcome.confidence,
            action: executed.structuredContent, after: after.structuredContent,
            verification: verified ? 'fresh_observation' : 'unverified',
            ...(verified ? {} : { observationError: afterFailure }),
          },
          displaySummary: `${selected.id} ${decider}; ${verified ? (observed.scope === 'desktop' ? 'fresh primary-desktop capture taken' : 'fresh window state captured') : 'post-action verification unavailable'}`,
          artifacts: [],
        };
      },
    };
    return [tool];
  },
  getHooks: () => [],
};
