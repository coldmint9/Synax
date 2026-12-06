import { useCallback, useRef, useSyncExternalStore } from "react";
import { useLocale } from "../../shared/hooks/useLocale";

import { WelcomeTypewriter } from "../agent-workspace/WelcomeTypewriter";
import { WELCOME_TITLE_DELAY } from "../agent-workspace/welcomeTyping";
import { GREETING_PHASE_RULES, greetingPhaseAt } from "./greetingPhase";
import { activeGreetingPlugins, GREETING_PLUGINS, type GreetingPlugin } from "./greetingPlugin";
import { acquirePoller } from "../../shared/core/scheduler";
import "./homeGreeting.css";


const CLOCK_TICK_MS = 60_000;
const CLOCK_POLLER_KEY = "home-greeting-clock";







interface GreetingClock {
  at: number;
  notify: (() => void) | null;
}

const clocks = new Set<GreetingClock>();
let releaseClock: (() => void) | null = null;

function tickGreetingClocks() {
  const at = Date.now();
  for (const clock of clocks) {
    clock.at = at;
    clock.notify?.();
  }
}

function subscribeGreetingClock(clock: GreetingClock, notify: () => void) {
  clock.notify = notify;
  clocks.add(clock);
  if (clocks.size === 1) {
    releaseClock = acquirePoller(CLOCK_POLLER_KEY, CLOCK_TICK_MS, tickGreetingClocks, {
      onResume: tickGreetingClocks,
    });
  }
  return () => {
    clocks.delete(clock);
    if (clock.notify === notify) clock.notify = null;
    if (clocks.size > 0) return;
    releaseClock?.();
    releaseClock = null;
  };
}

const pad = (value: number) => String(value).padStart(2, "0");

interface Props {
  
  plugins?: readonly GreetingPlugin[];
}


export function HomeGreeting({ plugins = GREETING_PLUGINS }: Props) {
  const { locale, t } = useLocale();
  
  
  const clockRef = useRef<GreetingClock | null>(null);
  if (!clockRef.current) clockRef.current = { at: Date.now(), notify: null };
  const greetingClock = clockRef.current;
  const subscribe = useCallback(
    (notify: () => void) => subscribeGreetingClock(greetingClock, notify),
    [greetingClock],
  );
  const nowMs = useSyncExternalStore(subscribe, () => greetingClock.at, () => greetingClock.at);
  const now = new Date(nowMs);

  const phase = greetingPhaseAt(now);
  const rule = GREETING_PHASE_RULES[phase];
  const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const context = { locale, phase, now };
  const slots = activeGreetingPlugins(plugins, context);

  return (
    <div className="home-greeting" data-phase={phase}>
      <p className="home-greeting__meta">
        <span className="home-greeting__dot" aria-hidden="true" />
        <time dateTime={clock}>{clock}</time>
        <span>{t(rule.label)}</span>
      </p>
      <h1 className="home-greeting__title">
        <WelcomeTypewriter
          text={t(rule.anonymous)}
          delay={WELCOME_TITLE_DELAY}
        />
      </h1>
      <p className="home-greeting__guide">{t("greetingGuide")}</p>
      {slots.length > 0 && (
        <div className="home-greeting__slots">
          {slots.map((plugin) => (
            <div key={plugin.id} data-greeting-plugin={plugin.id}>
              {plugin.render(context)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
