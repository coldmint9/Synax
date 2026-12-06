import { createHash } from "node:crypto";
import type { FlowResultCheck, FlowThreadResult } from "../../../../packages/contracts/flow.js";

export interface FlowAcceptanceItem {
  id: string;
  label: string;
  needsEvidence?: true;
  waivedByMessageId?: string;
}

type Scope = { acceptance?: FlowAcceptanceItem[] };

export function namedCriteria(labels: readonly string[]): FlowAcceptanceItem[] {
  return [...new Set(labels.map(label => label.trim()).filter(Boolean))].map(label => ({
    id: `check-${createHash("sha256").update(label).digest("hex").slice(0, 16)}`,
    label,
    needsEvidence: true,
  }));
}


export function writtenCriteria(text: string, includeCommands = true): string[] {
  const declared = [...text.matchAll(/^\s*(?:验收(?:项|标准)?|acceptance criteria?)\s*[:：]\s*(.+)$/gimu)].map(match => match[1]!.trim());
  if (declared.length) return declared;
  const visual = /视觉(?:核对|验收|回归|验证)|(?:截取?|保存|提交|提供|输出|交付|生成)(?:.{0,14})(?:张.{0,8}(?:图|PNG)|截图)|(?:capture|verify) (?:.{0,25})screenshots?/iu;
  const verify = /(?:请|需要|必须|记得|然后|最后|先|再)(?:实际)?(?:跑|运行|执行|验证|核实|核对|复测|验收)|(?:跑|运行|执行|补上|补做)(?:.{0,25})(?:测试|用例|冒烟|回归|检查)|(?:验证|验收|复核)(?:以下|这些|能否|是否)|(?:run|perform) (?:.{0,25})(?:tests?|smoke checks?|verification)/iu;
  return text.split(/[。；;\n]/u).map(sentence => sentence.trim()).filter(sentence =>
    (visual.test(sentence) || (includeCommands && verify.test(sentence))) && !/(?:放弃|跳过|无需|不用|不需要|skip)/iu.test(sentence));
}



export function asksToAbandonAcceptance(text: string): boolean {
  return /(?:视觉核对|验收|验证|检查)(?:就此|直接|先行)?(?:放弃|跳过)|(?:就此放弃|跳过|免做|不做)(?:本次|剩余|这个|该项|视觉)*(?:验收|核对|验证|检查)|(?:skip|waive|abandon) (?:the |this |remaining |visual )*(?:acceptance|verification|check)/iu.test(text)
    && !/(?:不能|不得|禁止|不要|不要再|do not|never)\s*(?:自行|主动)?(?:跳过|放弃|skip|waive)/iu.test(text);
}

export function mergeAcceptance(existing: FlowAcceptanceItem[] = [], additions: FlowAcceptanceItem[]): FlowAcceptanceItem[] {
  const ids = new Set(existing.map(item => item.id));
  const added: FlowAcceptanceItem[] = [];
  for (const item of additions) {
    if (ids.has(item.id)) continue;
    ids.add(item.id);
    added.push(item);
  }
  return added.length ? [...existing, ...added] : existing;
}

export function acceptanceInstructions(items: FlowAcceptanceItem[]): string {
  if (!items.length) return "";
  return ["事项验收清单（在最终回复里逐项写实际执行方法和观察结果或产物路径）：",
    ...items.map(item => `${item.id} · ${item.label}${item.waivedByMessageId ? "（用户已明确跳过）" : ""}`),
  ].join("\n");
}

export function pendingAcceptance(record: Scope, result?: Pick<FlowThreadResult, "checks"> | null): string[] {
  const checks = result?.checks ?? [];
  return (record.acceptance ?? []).filter(item => {
    if (item.waivedByMessageId) return false;
    const matches = checks.filter(check => check.id === item.id);
    
    
    return matches.some(check => !acceptedCheck(item, check));
  }).map(item => item.id);
}

function acceptedCheck(item: FlowAcceptanceItem, check: FlowResultCheck): boolean {
  return check.status === "passed" && (!item.needsEvidence || Boolean(check.command.trim() && check.outputTail?.trim()));
}


export function withCurrentAcceptance(record: Scope, result: FlowThreadResult): FlowThreadResult {
  const pending = pendingAcceptance(record, result);
  if (!pending.length) return result;
  const reported = new Set(result.checks.map(check => check.id));
  const missingChecks = [...new Set([...(result.missingChecks ?? []), ...pending.filter(id => !reported.has(id))])];
  const unpassedChecks = [...new Set([...(result.unpassedChecks ?? []), ...pending.filter(id => reported.has(id))])];
  return {
    ...result,
    ...(result.outcome === "done" ? { outcome: "partial" } : {}),
    ...(missingChecks.length ? { missingChecks } : {}),
    ...(unpassedChecks.length ? { unpassedChecks } : {}),
  };
}

export function acceptanceLabels(record: Scope | undefined | null, ids: readonly string[]): string[] {
  return ids.map(id => {
    const label = record?.acceptance?.find(item => item.id === id)?.label;
    return label && label !== id ? `${label}（${id}）` : id;
  });
}
