import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { normalize, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { AgentRunChangeSummary, AgentRunFileChange } from '../context/coordination-contracts.js'
import { probeRepoStatusMode, statusOverrides } from '../git-repo-tuning.js'

const execFileAsync = promisify(execFile)










async function statusArgs(cwd: string): Promise<string[]> {
  const mode = await probeRepoStatusMode(cwd)
  return [
    ...statusOverrides(mode),
    'status',
    '--porcelain',
    '--ignore-submodules=dirty',
    '--untracked-files=normal',
  ]
}



function hasTrackedChanges(stdout: string): boolean {
  return stdout.split(/\r?\n/).some(line => line.trim() !== '' && !line.startsWith('??'))
}



const MAX_LINE_COUNT_FILES = 200


export interface CapturedFileChanges {
  fileChanges: AgentRunFileChange[]
  changeSummary: AgentRunChangeSummary
}



export async function captureFileChanges(workDir?: string | null): Promise<CapturedFileChanges> {
  if (!workDir || !workDir.trim()) return summarizeChanges([])
  try {
    return summarizeChanges(await captureGitChanges(workDir))
  } catch {
    return summarizeChanges([])
  }
}

async function captureGitChanges(workDir: string): Promise<AgentRunFileChange[]> {
  const cwd = resolve(workDir)
  const status = await git(cwd, await statusArgs(cwd))
  const statusChanges = parseGitStatus(status.stdout)
  const stats = hasTrackedChanges(status.stdout)
    ? parseNumstat((await git(cwd, ['diff', '--numstat', 'HEAD', '--'])).stdout)
    : new Map<string, { additions: number; deletions: number }>()
  const out = new Map<string, AgentRunFileChange>()

  for (const [path, changeType] of statusChanges) {
    const stat = stats.get(path)
    out.set(path, {
      path,
      changeType,
      additions: stat?.additions,
      deletions: stat?.deletions,
      source: 'git',
    })
  }

  for (const [path, stat] of stats) {
    if (out.has(path)) continue
    out.set(path, {
      path,
      changeType: 'modified',
      additions: stat.additions,
      deletions: stat.deletions,
      source: 'git',
    })
  }

  let counted = 0
  for (const change of out.values()) {
    if (change.changeType === 'added' && change.additions === undefined && counted < MAX_LINE_COUNT_FILES) {
      counted += 1
      change.additions = await countFileLines(cwd, change.path)
      change.deletions = change.deletions ?? 0
    }
  }

  return [...out.values()]
}








async function git(cwd: string, args: string[]) {
  return execFileAsync('git', args, { cwd, windowsHide: true, maxBuffer: 1024 * 1024 })
}

export function parseGitStatus(stdout: string): Map<string, AgentRunFileChange['changeType']> {
  const out = new Map<string, AgentRunFileChange['changeType']>()
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const code = line.slice(0, 2)
    const rawPath = line.slice(3).trim()
    if (!rawPath) continue
    const renamed = rawPath.includes(' -> ')
    const path = normalizePath(renamed ? rawPath.split(' -> ').pop() ?? rawPath : rawPath)
    if (!path) continue
    if (code.includes('D')) out.set(path, 'deleted')
    else if (code.includes('A') || code === '??') out.set(path, 'added')
    else if (code.includes('R') || renamed) out.set(path, 'renamed')
    else if (code.includes('M')) out.set(path, 'modified')
    else out.set(path, 'unknown')
  }
  return out
}

export function parseNumstat(stdout: string): Map<string, { additions: number; deletions: number }> {
  const out = new Map<string, { additions: number; deletions: number }>()
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const additions = parseStatInt(parts[0])
    const deletions = parseStatInt(parts[1])
    const path = normalizePath(parseNumstatPath(parts.slice(2).join('\t')))
    if (!path) continue
    out.set(path, { additions, deletions })
  }
  return out
}

function parseNumstatPath(raw: string): string {
  const trimmed = raw.trim()
  const arrow = trimmed.match(/^(?:\{.* => .*\}|.*) => (.*)$/)
  if (arrow?.[1]) return arrow[1].replace(/[{}]/g, '')
  return trimmed
}

function parseStatInt(raw: string): number {
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) ? n : 0
}

async function countFileLines(cwd: string, relativePath: string): Promise<number> {
  const full = resolve(cwd, relativePath)
  if (!isInside(cwd, full)) return 0
  try {
    const text = await readFile(full, 'utf-8')
    if (!text) return 0
    return text.split(/\r?\n/).length
  } catch {
    return 0
  }
}


export function summarizeChanges(fileChanges: AgentRunFileChange[]): CapturedFileChanges {
  const summary: AgentRunChangeSummary = {
    added: 0,
    modified: 0,
    deleted: 0,
    files: fileChanges.length,
    insertions: 0,
    deletions: 0,
  }
  for (const change of fileChanges) {
    if (change.changeType === 'added') summary.added += 1
    else if (change.changeType === 'deleted') summary.deleted += 1
    else if (change.changeType === 'modified' || change.changeType === 'renamed') summary.modified += 1
    summary.insertions += change.additions ?? 0
    summary.deletions += change.deletions ?? 0
  }
  return { fileChanges, changeSummary: summary }
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\//, '').trim()
}

function isInside(root: string, target: string): boolean {
  const rel = normalize(resolve(root))
  const child = normalize(target)
  return child === rel || child.startsWith(rel + sep)
}
