import { useState, type FormEvent } from "react";
import { GitBranchPlus } from "lucide-react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "../../shared/ui/ui/Dialog";
import { Field, Input, Label } from "../../shared/ui/ui/Field";
import { Button } from "../../shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import {
  agentRuntimeApi,
  type SessionGitBranches,
} from "../../adapters/transport/agentRuntime";






export function BranchCreateDialog({
  sessionId,
  rootId,
  from,
  onClose,
  onCreated,
}: {
  sessionId: string;
  rootId?: string;
  from: string;
  onClose: () => void;
  onCreated: (result: SessionGitBranches) => void;
}) {
  const zh = useLocale().locale === "zh";
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const branch = name.trim();
    if (!branch || submitting) return;
    if (branch !== name) {
      setError(zh ? "分支名称不能包含首尾空格" : "Remove leading or trailing spaces");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      onCreated(await agentRuntimeApi.createSessionBranch(sessionId, branch, rootId, from));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onClose={onClose} dismissible={!submitting}>
      <DialogContent size="sm">
          <form className="contents" onSubmit={(event) => void submit(event)}>
            <DialogTitle>
              {zh ? `从 ${from} 创建新分支` : `New branch from ${from}`}
            </DialogTitle>
            <DialogBody>
              <Field>
                <Label>{zh ? "分支名称" : "Branch name"}</Label>
                <Input
                  autoFocus
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError(null);
                  }}
                  placeholder="feature/…"
                  maxLength={1024}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={submitting}
                />
              </Field>
              {error && (
                <p role="alert" className="mt-2 text-xs leading-relaxed text-destructive [overflow-wrap:anywhere]">
                  {error}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" disabled={submitting} onClick={onClose}>
                {zh ? "取消" : "Cancel"}
              </Button>
              <Button
                type="submit"
                variant="primary"
                pending={submitting}
                disabled={!name.trim() || submitting}
              >
                <GitBranchPlus size={14} aria-hidden="true" />
                {zh ? "创建并签出" : "Create and check out"}
              </Button>
            </DialogFooter>
          </form>
      </DialogContent>
    </Dialog>
  );
}
