import type { I18nKey } from "../../shared/lib/i18n";


export type GreetingPhase = "dawn" | "morning" | "noon" | "afternoon" | "evening" | "late";

export interface GreetingPhaseRule {
  
  from: number;
  
  to: number;
  label: I18nKey;
  anonymous: I18nKey;
}


export const GREETING_PHASE_ORDER = [
  "dawn",
  "morning",
  "noon",
  "afternoon",
  "evening",
  "late",
] as const satisfies readonly GreetingPhase[];






export const GREETING_PHASE_RULES: Record<GreetingPhase, GreetingPhaseRule> = {
  dawn: {
    from: 5,
    to: 8,
    label: "greetingPhaseDawn",
    anonymous: "greetingDawn",
  },
  morning: {
    from: 8,
    to: 11,
    label: "greetingPhaseMorning",
    anonymous: "greetingMorning",
  },
  noon: {
    from: 11,
    to: 14,
    label: "greetingPhaseNoon",
    anonymous: "greetingNoon",
  },
  afternoon: {
    from: 14,
    to: 18,
    label: "greetingPhaseAfternoon",
    anonymous: "greetingAfternoon",
  },
  evening: {
    from: 18,
    to: 23,
    label: "greetingPhaseEvening",
    anonymous: "greetingEvening",
  },
  late: {
    from: 23,
    to: 5,
    label: "greetingPhaseLate",
    anonymous: "greetingLate",
  },
};

function inside(rule: GreetingPhaseRule, hour: number): boolean {
  return rule.from < rule.to
    ? hour >= rule.from && hour < rule.to
    : hour >= rule.from || hour < rule.to;
}


export function greetingPhaseAt(date: Date): GreetingPhase {
  const hour = date.getHours();
  for (const phase of GREETING_PHASE_ORDER) {
    if (inside(GREETING_PHASE_RULES[phase], hour)) return phase;
  }
  return "late";
}
