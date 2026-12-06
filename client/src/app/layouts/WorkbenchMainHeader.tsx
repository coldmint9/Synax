import { FlowAvatar } from "../../features/flow/ui/flow-bits";
import { useWorkbenchMainFaces } from "./useWorkbenchMainFaces";

interface Props {
  title: string;
  subtitle?: string;
}





export function WorkbenchMainHeader({ title, subtitle }: Props) {
  const { members, interactive } = useWorkbenchMainFaces("chat");
  if (!title && !subtitle && members.length === 0) return null;
  return (
    <header
      className="workbench-main-head"
      data-view="chat"
      data-testid="workbench-main-head"
    >
      <div className="workbench-main-head__lead">
        {members.length > 0 ? (
          <div
            className={
              members.length > 1
                ? "workbench-main-head__faces workbench-main-head__faces--stack"
                : "workbench-main-head__faces"
            }
            aria-hidden="true"
          >
            {members.map((member) => (
              <FlowAvatar
                key={member.agentId}
                member={member}
                seed={member.agentId}
                size={members.length > 1 ? "sm" : undefined}
                interactive={interactive && members.length === 1}
              />
            ))}
          </div>
        ) : null}
        <div className="workbench-main-head__copy">
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
      </div>
    </header>
  );
}
