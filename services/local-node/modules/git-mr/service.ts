import { loadSourcePolicy } from "./branch-policy.js";
import { reconcile } from "./recovery.js";
import { assertMergeContentPolicy } from './content-policy.js';
import { conflictFilePacket, CONFLICT_PACKET_BYTES, type ConflictPacketInput } from './conflict-packet.js';
import { resolveHunks, type ConflictResolution } from './conflict-hunks.js';
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { WorkspaceLocation } from "../workspace-location.js";
import { GitMrStore, gitMrStore } from "./store.js";
import { GitMrError } from "./errors.js";
import { ensureNoSpotlightIndex } from "../git-repo-tuning.js";
import {
  inspect,
  type Repo,
  branchOid,
  assertBranchPolicy,
  git,
  worktrees,
  ensureClean,
  repoPath,
  hostPath,
  MAX_FILE_BYTES,
} from "./repository.js";
import { listFiles, readFile, readFileSlice, writeFile, invalidateMergeFileIndex, releaseMergeFileCaches } from "./files.js";
import type {
  MergeRequest,
  MergeRequestInput,
  MergeFileSave,
  MergeProposal,
  MergeFileSliceInput,
} from "./contracts.js";

const terminal = new Set(["merged", "noop", "cancelled"]);
export type MergeMutationGuard = () => Promise<void>;
export class GitMrService {
  constructor(
    readonly store: GitMrStore = gitMrStore,
    private readonly worktreeBusy: (
      directory: string,
    ) => Promise<boolean> = async () => false,
  ) {}
  async get(projectId: string, id: string) {
    const mr = await this.store.get(projectId, id);
    
    if ((mr.status as string) === "check_failed") mr.status = "ready";
    if (
      ["preparing", "applying"].includes(mr.status) &&
      !(await this.store.operationActive(mr.commonDir))
    )
      return {
        ...mr,
        status: "interrupted" as const,
        error:
          "The previous operation stopped. Reconcile the retained Git state to resume.",
      };
    return mr;
  }
  async list(projectId: string) {
    const records = await this.store.list<MergeRequest>("requests", projectId);
    return (
      await Promise.all(records.map((record) => this.get(projectId, record.id)))
    ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async create(
    projectId: string,
    location: WorkspaceLocation,
    input: MergeRequestInput,
  ) {
    if (!input.sources.length || input.sources.length > 30)
      throw new GitMrError(
        "Select between 1 and 30 source branches.",
        "INVALID_INPUT",
        400,
      );
    assertBranchPolicy(input.target, input.sources);
    const repo = await inspect(location);
    const targetOid = await branchOid(repo, input.target);
    const steps = await Promise.all(
      input.sources.map(async (branch) => ({
        branch,
        oid: await branchOid(repo, branch),
        status: "pending" as const,
      })),
    );
    for (const step of steps) {
      const base = await git(repo, ["merge-base", targetOid, step.oid], {
        allowFailure: true,
      });
      if (base.status !== 0)
        throw new GitMrError(
          "Branches must have a common ancestor.",
          "UNRELATED_HISTORIES",
          400,
        );
    }
    const mr: MergeRequest = {
      ...repo,
      id: randomUUID(),
      projectId,
      rootId: input.rootId,
      title: input.title,
      target: input.target,
      targetOid,
      strategy: input.strategy,
      steps,
      status: "draft",
      version: 1,
      currentStep: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      events: [],
      autoFinalize: input.autoFinalize ?? false,
      allowCheckedOutTarget: input.allowCheckedOutTarget ?? false,
    };
    await this.checkBranchAncestry(mr);
    await this.store.write("requests", mr);
    return mr;
  }
  



  async targetCheckout(location: WorkspaceLocation, target: string) {
    const repo = await inspect(location);
    const checkedOut = await this.targetCheckouts(repo, target);
    if (checkedOut.length > 1)
      throw new GitMrError(
        "Target is checked out in multiple worktrees.",
        "TARGET_BUSY",
      );
    if (!checkedOut.length) return null;
    const directory = checkedOut[0].path;
    if (await this.worktreeBusy(hostPath(repo, directory)))
      throw new GitMrError(
        "An agent is using the target worktree.",
        "TARGET_BUSY",
      );
    await ensureClean(repo, directory);
    return { directory };
  }
  private async targetCheckouts(repo: Repo, target: string) {
    return (await worktrees(repo)).filter(
      (item) => item.branch === `refs/heads/${target}`,
    );
  }
  private async checkBranchAncestry(mr: MergeRequest) {
    assertBranchPolicy(
      mr.target,
      mr.steps.map((step) => step.branch),
    );
    const policy = await loadSourcePolicy(mr, mr.target);
    for (const step of mr.steps) {
      const reason = await policy(step.branch, step.oid);
      if (reason) throw new GitMrError(reason, "BRANCH_POLICY");
    }
  }

  private async current(mr: MergeRequest) {
    if ((await branchOid(mr, mr.target)) !== mr.targetOid)
      throw new GitMrError(
        "Target moved since this MR was created. Create a fresh MR.",
        "STALE_PLAN",
      );
    for (const step of mr.steps)
      if ((await branchOid(mr, step.branch)) !== step.oid)
        throw new GitMrError(
          `Source ${step.branch} moved. Create a fresh MR.`,
          "STALE_PLAN",
        );
    await this.checkBranchAncestry(mr);
  }
  private async mutate(
    projectId: string,
    id: string,
    expectedVersion: number,
    action: (mr: MergeRequest) => Promise<void>,
    guard?: MergeMutationGuard,
  ) {
    const original = await this.get(projectId, id);
    return this.store.exclusive(original.commonDir, async () => {
      const mr = await this.get(projectId, id);
      if (mr.version !== expectedVersion)
        throw new GitMrError("MR changed; refresh and retry.", "STALE_VERSION");
      await guard?.();
      try {
        await action(mr);
      } catch (error) {
        if (["preparing", "checking", "applying"].includes(mr.status))
          mr.status = mr.status === "applying" ? "interrupted" : "failed";
        mr.error = error instanceof Error ? error.message : String(error);
        await this.store.save(mr, mr.error);
        throw error;
      }
      mr.error = undefined;
      return this.store.save(mr);
    });
  }
  async prepare(projectId: string, id: string, version: number, guard?: MergeMutationGuard) {
    return this.mutate(projectId, id, version, async (mr) => {
      if (mr.status !== "draft")
        throw new GitMrError("Only a draft can be prepared.", "INVALID_STATE");
      await this.current(mr);
      mr.status = "preparing";
      await this.store.save(mr, "Preparing an isolated merge worktree.");
      const common = (
        await git(mr, [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ])
      ).stdout.trim();
      mr.worktree = repoPath(mr).join(common, "synax-mr-worktrees", mr.id);
      await fs.mkdir(path.dirname(hostPath(mr, mr.worktree)), {
        recursive: true,
      });
      await this.store.save(mr);
      await git(mr, ["worktree", "add", "--detach", mr.worktree, mr.targetOid]);
      await ensureNoSpotlightIndex(hostPath(mr, mr.worktree));
      await this.advance(mr);
      if ((mr.status as string) === "ready" && mr.autoFinalize)
        await this.publish(mr);
    }, guard);
  }
  private async noOsMetadata(mr: MergeRequest) {
    const tree = (
      await git(mr, ["ls-files", "-z"], { cwd: mr.worktree })
    ).stdout.split("\0");
    if (tree.some((file) => file.split("/").at(-1) === ".DS_Store"))
      throw new GitMrError(
        ".DS_Store must never be tracked. Remove it from the source branch first.",
        "BRANCH_POLICY",
      );
    await assertMergeContentPolicy(mr);
  }
  private async anchor(mr: MergeRequest) {
    const current = (
      await git(mr, ["rev-parse", "HEAD"], { cwd: mr.worktree })
    ).stdout.trim();
    await git(mr, ["update-ref", `refs/synax/mr/${mr.id}/candidate`, current]);
    mr.candidateOid = current;
  }
  private async commitStep(mr: MergeRequest) {
    const step = mr.steps[mr.currentStep];
    const conflicts = (
      await git(mr, ["ls-files", "-u", "-z"], { cwd: mr.worktree })
    ).stdout;
    if (conflicts)
      throw new GitMrError(
        "Resolve all conflicts before continuing.",
        "UNRESOLVED_CONFLICTS",
      );
    await this.noOsMetadata(mr);
    const staged = await git(mr, ["diff", "--cached", "--quiet"], {
      cwd: mr.worktree,
      allowFailure: true,
    });
    if (staged.status !== 0 && staged.status !== 1)
      throw new GitMrError("Unable to inspect staged changes.");
    if (mr.strategy === "squash" && staged.status === 0) step.status = "noop";
    else {
      await git(
        mr,
        [
          "commit",
          "-m",
          `Merge ${step.branch} into ${mr.target} (Synax ${mr.id})`,
        ],
        { cwd: mr.worktree },
      );
      step.status = "completed";
    }
    await ensureClean(mr, mr.worktree!);
    await this.anchor(mr);
    step.outputOid = mr.candidateOid;
    mr.currentStep++;
    await this.store.save(mr, `${step.branch}: ${step.status}`);
  }
  private async advance(mr: MergeRequest) {
    const cwd = mr.worktree!;
    while (mr.currentStep < mr.steps.length) {
      const step = mr.steps[mr.currentStep];
      await this.current(mr);
      await ensureClean(mr, cwd);
      const head = (
        await git(mr, ["rev-parse", "HEAD"], { cwd })
      ).stdout.trim();
      step.inputOid = head;
      if (
        (
          await git(mr, ["merge-base", "--is-ancestor", step.oid, head], {
            allowFailure: true,
          })
        ).status === 0
      ) {
        step.status = "noop";
        step.outputOid = head;
        mr.currentStep++;
        continue;
      }
      step.status = "merging";
      mr.status = "preparing";
      await this.store.save(mr, `Merging ${step.branch}.`);
      const args =
        mr.strategy === "ff_only"
          ? ["merge", "--ff-only", step.oid]
          : mr.strategy === "squash"
            ? ["merge", "--squash", step.oid]
            : ["merge", "--no-ff", "--no-commit", step.oid];
      const result = await git(
        mr,
        ["-c", "merge.conflictStyle=diff3", ...args],
        { cwd, allowFailure: true },
      );
      invalidateMergeFileIndex(mr.id);
      const unresolved = (await git(mr, ["ls-files", "-u", "-z"], { cwd }))
        .stdout;
      if (unresolved) {
        step.status = "conflicted";
        mr.status = "conflicted";
        await this.store.save(mr, `Resolve conflicts in ${step.branch}.`);
        return;
      }
      if (result.status !== 0)
        throw new GitMrError(
          result.stderr || result.stdout,
          "MERGE_FAILED",
          400,
        );
      if (mr.strategy === "ff_only") {
        await this.noOsMetadata(mr);
        step.status = "completed";
        await this.anchor(mr);
        step.outputOid = mr.candidateOid;
        mr.currentStep++;
      } else await this.commitStep(mr);
    }
    await this.anchor(mr);
    await ensureClean(mr, cwd);
    await this.noOsMetadata(mr);
    mr.candidateTree = (
      await git(mr, ["rev-parse", "HEAD^{tree}"], { cwd })
    ).stdout.trim();
    mr.status = mr.candidateOid === mr.targetOid ? "noop" : "ready";
    await this.store.save(
      mr,
      "All source branches prepared; target has not been changed.",
    );
  }
  async continue(projectId: string, id: string, version: number, guard?: MergeMutationGuard) {
    return this.mutate(projectId, id, version, async (mr) => {
      if (mr.status !== "conflicted")
        throw new GitMrError(
          "MR is not waiting for conflict resolution.",
          "INVALID_STATE",
        );
      await this.current(mr);
      await this.commitStep(mr);
      await this.advance(mr);
      if ((mr.status as string) === "ready" && mr.autoFinalize)
        await this.publish(mr);
    }, guard);
  }
  async files(projectId: string, id: string) {
    return listFiles(await this.get(projectId, id));
  }
  async conflictPacket(projectId: string, id: string, input: ConflictPacketInput = {}, signal?: AbortSignal) {
    const mr = await this.get(projectId, id);
    const files = (await listFiles(mr, signal)).filter(file => file.conflicted);
    const selected = input.fileId ? files.filter(file => file.id === input.fileId) : files;
    if (input.fileId && !selected.length) throw new GitMrError('Conflict file not found.', 'NOT_FOUND', 404);
    const offset = input.offset ?? 0, limit = input.limit ?? 10, hunkOffset = input.hunkOffset ?? 0;
    if (![offset, hunkOffset].every(value => Number.isSafeInteger(value) && value >= 0) || !Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new GitMrError('Invalid conflict packet page.', 'INVALID_INPUT', 400);
    const packets: ReturnType<typeof conflictFilePacket>[] = [];
    let bytes = 2048;
    for (const summary of selected.slice(offset, offset + limit)) {
      signal?.throwIfAborted();
      const packet = conflictFilePacket(await this.file(projectId, id, summary.id, signal), hunkOffset);
      while (Buffer.byteLength(JSON.stringify(packet)) > CONFLICT_PACKET_BYTES - 2048 && packet.hunks.length > 1) {
        packet.hunks.pop(); packet.nextHunkOffset = hunkOffset + packet.hunks.length;
      }
      const size = Buffer.byteLength(JSON.stringify(packet));
      if (bytes + size > CONFLICT_PACKET_BYTES && packets.length) break;
      packets.push(packet); bytes += size;
    }
    return { mrVersion: mr.version, target: mr.target, source: mr.steps[mr.currentStep]?.branch,
      totalFiles: files.length, files: packets,
      nextOffset: offset + packets.length < selected.length ? offset + packets.length : null };
  }

  async resolveBatch(projectId: string, id: string, version: number, files: ConflictResolution[], guard?: MergeMutationGuard) {
    if (!files.length || files.length > 20 || new Set(files.map(file => file.fileId)).size !== files.length)
      throw new GitMrError('Provide 1–20 distinct conflict files.', 'INVALID_INPUT', 400);
    return this.mutate(projectId, id, version, async mr => {
      if (mr.status !== 'conflicted') throw new GitMrError('No active conflicts to resolve.', 'INVALID_STATE');
      await this.current(mr);
      
      const prepared = [];
      let bytes = 0;
      for (const decision of files) {
        const file = await this.file(projectId, id, decision.fileId);
        if (file.path.split('/').at(-1) === '.DS_Store') throw new GitMrError('.DS_Store must never be tracked.', 'BRANCH_POLICY');
        if (!file.conflicted || file.revision !== decision.expectedRevision)
          throw new GitMrError(`Conflict changed: ${file.path}. Reload the packet.`, 'STALE_DRAFT');
        if (decision.choice && (decision.hunks?.length || file.kind === 'text'))
          throw new GitMrError('Use hunk decisions for text; whole-file choices are only for structural/binary conflicts.', 'INVALID_INPUT', 400);
        if (file.reason?.startsWith('Submodule')) throw new GitMrError(file.reason, 'UNSUPPORTED_CONFLICT');
        const save: MergeFileSave = decision.choice
          ? { expectedRevision: file.revision, choice: decision.choice, resolve: true }
          : { expectedRevision: file.revision, ...resolveHunks(file, decision.hunks ?? []) };
        const size = Buffer.byteLength(save.content ?? ''); bytes += size;
        if (size > MAX_FILE_BYTES || bytes > 8 * MAX_FILE_BYTES)
          throw new GitMrError('Resolution batch exceeds the text editing budget.', 'FILE_TOO_LARGE');
        const raw = await readFile(mr, file.id);
        if ((await this.visibleFileRevision(id, file.id, raw.revision)).revision !== decision.expectedRevision)
          throw new GitMrError(`Conflict changed while preparing the batch: ${file.path}.`, 'STALE_DRAFT');
        prepared.push({ file, save: { ...save, expectedRevision: raw.revision } });
      }
      let applied = 0;
      try {
        for (const { file, save } of prepared) {
          await writeFile(mr, file.id, save, guard);
          applied++;
          await this.store.save(mr, `${save.resolve ? 'Resolved' : 'Updated conflict blocks'}: ${file.path}`);
        }
      } catch (error) {
        
        if (applied) await this.store.save(mr, `Batch interrupted after ${applied}/${prepared.length} files; completed decisions retained.`);
        throw error;
      }
    }, guard);
  }

  private async visibleFileRevision(id: string, fileId: string, revision: string) {
    const draft = await this.store.read<{ contentRevision: string; revision: string; state: unknown }>('drafts', `${id}-${fileId}`).catch(() => null);
    const matching = draft?.contentRevision === revision;
    return { revision: matching ? createHash('sha256').update(revision + draft!.revision).digest('hex') : revision,
      resolutionState: matching ? draft!.state : undefined };
  }
  async file(projectId: string, id: string, fileId: string, signal?: AbortSignal) {
    const mr = await this.get(projectId, id);
    const file = await readFile(mr, fileId, false, signal);
    const draft = await this.visibleFileRevision(id, fileId, file.revision);
    return {
      ...file,
      revision: draft.revision,
      targetLabel: `${mr.target} · ${mr.steps[mr.currentStep]?.inputOid?.slice(0, 8) ?? mr.targetOid.slice(0, 8)}`,
      sourceLabel: `${mr.steps[mr.currentStep]?.branch ?? "累计结果"} · ${mr.steps[mr.currentStep]?.oid.slice(0, 8) ?? mr.candidateOid?.slice(0, 8) ?? ""}`,
      resolutionState: draft.resolutionState,
    };
  }
  async fileSlice(projectId: string, id: string, fileId: string, input: MergeFileSliceInput, signal?: AbortSignal) {
    const slice = await readFileSlice(await this.get(projectId, id), fileId, input, signal);
    const visible = await this.visibleFileRevision(id, fileId, slice.revision);
    if (visible.revision !== input.expectedRevision) throw new GitMrError('The file changed. Reload before reading another page.', 'STALE_DRAFT');
    return { ...slice, revision: visible.revision };
  }
  async saveFile(
    projectId: string,
    id: string,
    fileId: string,
    input: MergeFileSave,
    expectedVersion?: number,
    guard?: MergeMutationGuard,
  ) {
    const original = await this.get(projectId, id);
    if (
      input.resolutionState !== undefined &&
      Buffer.byteLength(JSON.stringify(input.resolutionState)) > 100 * 1024
    )
      throw new GitMrError(
        "Resolution state exceeds 100 KB.",
        "INVALID_INPUT",
        400,
      );
    return this.store.exclusive(original.commonDir, async () => {
      const mr = await this.get(projectId, id);
      await guard?.();
      if (expectedVersion !== undefined && mr.version !== expectedVersion)
        throw new GitMrError("MR changed; refresh before saving.", "STALE_VERSION");
      const visible = await this.file(projectId, id, fileId);
      if (visible.revision !== input.expectedRevision)
        throw new GitMrError(
          "The conflict draft or its decisions changed. Reload first.",
          "STALE_DRAFT",
        );
      const raw = await readFile(mr, fileId);
      const before = await writeFile(mr, fileId, {
        ...input,
        expectedRevision: raw.revision,
      }, guard);
      await this.store.save(
        mr,
        `${input.resolve ? "Resolved" : "Saved draft"}: ${before.path}`,
      );
      const next = await readFile(mr, fileId).catch(() => null);
      if (next)
        await this.store.write("drafts", {
          id: `${mr.id}-${fileId}`,
          contentRevision: next.revision,
          revision: randomUUID(),
          state: input.resolutionState,
        });
      try {
        return await this.file(projectId, id, fileId);
      } catch (error) {
        if (
          input.resolve &&
          error instanceof GitMrError &&
          error.code === "NOT_FOUND"
        )
          return {
            ...before,
            conflicted: false,
            result:
              input.content ??
              (input.choice === "target"
                ? before.target
                : input.choice === "source"
                  ? before.source
                  : ""),
            revision: randomUUID(),
          };
        throw error;
      }
    });
  }
  private async verifyCandidate(mr: MergeRequest) {
    if (!mr.worktree || !mr.candidateOid || !mr.candidateTree)
      throw new GitMrError(
        "No completed candidate is available.",
        "INVALID_STATE",
      );
    await ensureClean(mr, mr.worktree);
    const head = (
      await git(mr, ["rev-parse", "HEAD"], { cwd: mr.worktree })
    ).stdout.trim();
    if (head !== mr.candidateOid)
      throw new GitMrError(
        "Candidate changed outside this merge request.",
        "STALE_CANDIDATE",
      );
  }
  private async publish(mr: MergeRequest, guard?: MergeMutationGuard) {
    await this.current(mr);
    await this.verifyCandidate(mr);
    await this.noOsMetadata(mr);
    if (
      (
        await git(
          mr,
          ["merge-base", "--is-ancestor", mr.targetOid, mr.candidateOid!],
          { allowFailure: true },
        )
      ).status !== 0
    )
      throw new GitMrError(
        "Candidate is not a descendant of the target.",
        "INVALID_CANDIDATE",
      );
    const checkedOut = await this.targetCheckouts(mr, mr.target);
    if (checkedOut.length > 1)
      throw new GitMrError(
        "Target is checked out in multiple worktrees.",
        "TARGET_BUSY",
      );
    if (checkedOut.length) {
      if (!mr.allowCheckedOutTarget)
        throw new GitMrError(
          "Target is checked out. Explicitly allow application in its clean worktree when creating the MR.",
          "TARGET_BUSY",
        );
      const directory = checkedOut[0].path;
      if (await this.worktreeBusy(hostPath(mr, directory)))
        throw new GitMrError(
          "An agent is using the target worktree.",
          "TARGET_BUSY",
        );
      await ensureClean(mr, directory);
      const symbolic = (
        await git(mr, ["symbolic-ref", "-q", "HEAD"], {
          cwd: directory,
          allowFailure: true,
        })
      ).stdout.trim();
      if (symbolic !== `refs/heads/${mr.target}`)
        throw new GitMrError(
          "Target worktree switched branches. Refresh before applying.",
          "TARGET_BUSY",
        );
      const head = (
        await git(mr, ["rev-parse", "HEAD"], { cwd: directory })
      ).stdout.trim();
      if (head !== mr.targetOid)
        throw new GitMrError("Target worktree changed.", "STALE_PLAN");
      await git(mr, [
        "update-ref",
        `refs/synax/mr/${mr.id}/before`,
        mr.targetOid,
      ]);
      mr.application = {
        candidateOid: mr.candidateOid!,
        targetOid: mr.targetOid,
        startedAt: new Date().toISOString(),
      };
      mr.status = "applying";
      await this.store.save(
        mr,
        "Applying verified candidate in target worktree.",
      );
      await guard?.();
      await git(mr, ["merge", "--ff-only", mr.candidateOid!], {
        cwd: directory,
      });
      if ((await branchOid(mr, mr.target)) !== mr.candidateOid)
        throw new GitMrError(
          "Target changed during application. Inspect the worktree before recovery.",
          "APPLICATION_RACE",
        );
      await ensureClean(mr, directory);
    } else {
      mr.application = {
        candidateOid: mr.candidateOid!,
        targetOid: mr.targetOid,
        startedAt: new Date().toISOString(),
      };
      mr.status = "applying";
      await this.store.save(mr, "Updating target ref with expected old OID.");
      const commands = [
        `start`,
        ...mr.steps.map(
          (step) => `verify refs/heads/${step.branch} ${step.oid}`,
        ),
        `create refs/synax/mr/${mr.id}/before ${mr.targetOid}`,
        `update refs/heads/${mr.target} ${mr.candidateOid} ${mr.targetOid}`,
        "prepare",
        "commit",
        "",
      ];
      await guard?.();
      await git(mr, ["update-ref", "--stdin"], { stdin: commands.join("\n") });
    }
    mr.status = "merged";
    await this.store.save(mr, `Merged into ${mr.target}: ${mr.candidateOid}`);
    await releaseMergeFileCaches(mr.id).catch(() => undefined);
  }
  async finalize(projectId: string, id: string, version: number, options: { guard?: MergeMutationGuard } = {}) {
    return this.mutate(projectId, id, version, async (mr) => {
      if (mr.status !== "ready")
        throw new GitMrError("MR is not ready to merge.", "INVALID_STATE");
      await this.publish(mr, options.guard);
    }, options.guard);
  }
  async cancel(projectId: string, id: string, version: number) {
    return this.mutate(projectId, id, version, async (record) => {
      if (terminal.has(record.status))
        throw new GitMrError(
          "This merge request is already finished.",
          "INVALID_STATE",
        );
      
      if (
        record.application &&
        record.currentStep === record.steps.length &&
        record.application.candidateOid !== record.application.targetOid &&
        (await branchOid(record, record.target)) ===
          record.application.candidateOid
      ) {
        record.status = "merged";
        await this.store.save(
          record,
          "Target already contains the candidate; recorded actual completion.",
        );
        return;
      }
      record.status = "cancelled";
      await this.store.save(
        record,
        "Cancelled; isolated worktree retained for inspection.",
      );
    });
  }
  async resume(projectId: string, id: string, version: number, guard?: MergeMutationGuard) {
    return this.mutate(projectId, id, version, async (mr) => {
      if (
        ![
          "failed",
          "interrupted",
          "preparing",
          "checking",
          "applying",
          
          "draft",
        ].includes(mr.status)
      )
        throw new GitMrError(
          "This MR does not need recovery.",
          "INVALID_STATE",
        );
      await reconcile(mr);
      invalidateMergeFileIndex(mr.id);
      await releaseMergeFileCaches(mr.id).catch(() => undefined);
      if (mr.status === "interrupted") await this.advance(mr);
      await this.store.save(
        mr,
        mr.status === "draft"
          ? "Merge draft has not started yet; its worker begins the merge."
          : "Reconciled the saved operation with actual Git state.",
      );
    }, guard);
  }
  
  async discard(projectId: string, id: string) {
    const original = await this.get(projectId, id);
    return this.store.exclusive(original.commonDir, async () => {
      const mr = await this.get(projectId, id);
      if (mr.status !== 'cancelled') throw new GitMrError('Only a cancelled merge can be discarded.', 'INVALID_STATE');
      if (mr.worktree) {
        const common = (await git(mr, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim();
        const expected = repoPath(mr).join(common, 'synax-mr-worktrees', mr.id);
        if (repoPath(mr).normalize(mr.worktree) !== repoPath(mr).normalize(expected))
          throw new GitMrError('The candidate path is not owned by this merge.', 'UNSAFE_PATH');
        if (await this.worktreeBusy(hostPath(mr, mr.worktree))) throw new GitMrError('The candidate still has an active owner.', 'TARGET_BUSY');
        const present = (await worktrees(mr)).some(item => repoPath(mr).normalize(item.path) === repoPath(mr).normalize(mr.worktree!));
        if (present) await git(mr, ['worktree', 'remove', '--force', mr.worktree]);
        else if (await fs.stat(hostPath(mr, mr.worktree)).then(() => true, () => false))
          throw new GitMrError('Unregistered candidate path requires inspection before deletion.', 'RECOVERY_REQUIRED');
        mr.worktree = undefined;
      }
      await git(mr, ['update-ref', '-d', `refs/synax/mr/${mr.id}/candidate`]);
      mr.candidateOid = undefined; mr.candidateTree = undefined;
      invalidateMergeFileIndex(mr.id);
      await releaseMergeFileCaches(mr.id).catch(() => undefined);
      return this.store.save(mr, 'Cancelled merge candidate worktree removed.');
    });
  }
  async propose(
    projectId: string,
    id: string,
    input: {
      fileId: string;
      revision: string;
      content: string;
      rationale: string;
    },
  ) {
    const mr = await this.get(projectId, id);
    if (mr.status !== "conflicted")
      throw new GitMrError(
        "Proposals require an active conflict.",
        "INVALID_STATE",
      );
    const file = await this.file(projectId, id, input.fileId);
    if (file.revision !== input.revision)
      throw new GitMrError("File changed since it was read.", "STALE_DRAFT");
    if (file.kind !== "text")
      throw new GitMrError(
        "Only text conflict proposals are supported.",
        "UNSUPPORTED_CONFLICT",
      );
    if (input.content.length > 2 * 1024 * 1024)
      throw new GitMrError("Proposal too large.", "INVALID_INPUT", 400);
    const proposal: MergeProposal = {
      ...input,
      id: randomUUID(),
      mrId: id,
      createdAt: new Date().toISOString(),
    };
    await this.store.write("proposals", { ...proposal, projectId });
    return proposal;
  }
  async proposals(projectId: string, id: string) {
    await this.get(projectId, id);
    return this.store.proposals(projectId, id);
  }
  async applyProposal(
    projectId: string,
    id: string,
    proposalId: string,
    version: number,
  ) {
    const proposal = (await this.proposals(projectId, id)).find(
      (item) => item.id === proposalId,
    );
    if (!proposal)
      throw new GitMrError("Proposal not found.", "NOT_FOUND", 404);
    const mr = await this.get(projectId, id);
    if (mr.version !== version)
      throw new GitMrError("MR changed; refresh first.", "STALE_VERSION");
    return this.saveFile(projectId, id, proposal.fileId, {
      expectedRevision: proposal.revision,
      content: proposal.content,
      resolve: false,
    }, version);
  }
}
export const gitMrService = new GitMrService(gitMrStore, async (directory) => {
  const { agentRuntimeStore } =
    await import("../agent-runtime/session-store.js");
  const sessions = agentRuntimeStore.listSessions({
    limit: Number.MAX_SAFE_INTEGER,
  });
  return sessions.some((session) => {
    if (!session.activeRunId) return false;
    const backend = session.sessionMetadata?.backend as
      | { workDir?: string; workspaceRoots?: { path: string }[] }
      | undefined;
    return [
      backend?.workDir,
      ...(backend?.workspaceRoots ?? []).map((root) => root.path),
    ].some(
      (candidate) =>
        candidate && path.resolve(candidate) === path.resolve(directory),
    );
  });
});
