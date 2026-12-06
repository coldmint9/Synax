import type { FlowMember } from "../../../../packages/contracts/flow.js";


type MemberDuties = Partial<Pick<FlowMember, "role" | "instructions">>;

export function declaresCoordinationDuty(member?: MemberDuties | null): boolean {
  if (!member) return false;
  
  const duty = /^(?:(?:你(?:的(?:主要)?(?:任务|职责|角色|工作))?|我的职责)\s*(?:是|为|就是|在于)?\s*)?(?:(?:只|主要|专门)?(?:负责|担任|承担|做|进行)\s*)?(?:项目经理|项目统筹|统筹|分派任务|调度团队|协调团队分工|(?:you (?:are|act as) (?:a |the )?)?(?:project manager|team coordinator)\b)/iu;
  return [member.role, member.instructions].some(text => text?.split(/[。；;！!\n]/u).some(clause => duty.test(clause.trim())));
}

export function coordinatesExecution(member: FlowMember | undefined): boolean {
  return Boolean(member?.capabilities?.some((capability) => capability.id === "dispatch")) || declaresCoordinationDuty(member);
}


export function hasCustomDuties(member: FlowMember | undefined): boolean {
  return !!member && !!(member.instructions?.trim() || member.capabilities?.length ||
    member.role?.trim() && !["默认能力", "Default capability"].includes(member.role.trim()));
}
