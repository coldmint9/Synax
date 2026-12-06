

















import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DATA_ROOT } from '../services/local-node/infrastructure/runtime/env.js'
import {
  decideSessionRetirement,
  DEFAULT_RETIRE_DAYS,
} from '../services/local-node/modules/agent-runtime/session-storage-retirement.js'

interface Options {
  root: string
  retireDays: number
  top: number
  apply: boolean
  json: boolean
}

export interface StoredSession {
  id: string
  directory: string
  bytes: number
  updatedAt: string | null
  status: string | null
  archivedAt: string | null
  deletedAt: string | null
}

export interface RetirementRow {
  session: StoredSession
  decision: ReturnType<typeof decideSessionRetirement>
}

function readOptions(argv: string[]): Options {
  const flag = (name: string): string | undefined => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`))
    if (inline) return inline.slice(name.length + 3)
    const index = argv.indexOf(`--${name}`)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const count = (name: string, fallback: number, minimum: number): number => {
    const raw = flag(name)
    if (raw === undefined) return fallback
    const value = Number(raw)
    if (!Number.isFinite(value) || value < minimum)
      throw new Error(`--${name} expects a number ≥ ${minimum}`)
    return Math.floor(value)
  }
  return {
    root: path.resolve(flag('root') ?? path.join(DATA_ROOT, 'runtime-sidecar', 'jsonl', 'sessions')),
    retireDays: count('retire-days', DEFAULT_RETIRE_DAYS, 0),
    top: count('top', 20, 1),
    apply: argv.includes('--apply'),
    json: argv.includes('--json'),
  }
}

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

function directoryBytes(directory: string): number {
  let total = 0
  const pending = [directory]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current) break
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(full)
      else if (entry.isFile()) total += statSync(full).size
    }
  }
  return total
}






export function readSession(directory: string): StoredSession | null {
  const summary = path.join(directory, 'list-summary.json')
  if (!existsSync(summary)) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(readFileSync(summary, 'utf8'))
  } catch {
    return null
  }
  const row = (parsed.row ?? parsed) as Record<string, unknown>
  const id = typeof row.s === 'string' ? row.s : null
  if (!id) return null
  const header = (row.h ?? {}) as Record<string, unknown>
  const metadata = (header.sessionMetadata ?? {}) as Record<string, unknown>
  const deleted = row.del === true ? (row.u as string | undefined) ?? null : null
  return {
    id,
    directory,
    bytes: directoryBytes(directory),
    updatedAt: typeof row.u === 'string' ? row.u : null,
    status: typeof header.status === 'string' ? header.status : null,
    archivedAt: typeof metadata.archivedAt === 'string' ? metadata.archivedAt : null,
    deletedAt: typeof metadata.deletedAt === 'string' ? metadata.deletedAt : deleted,
  }
}

export function listStoredSessions(root: string): StoredSession[] {
  if (!existsSync(root)) return []
  const sessions: StoredSession[] = []
  for (const bucket of readdirSync(root, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue
    const bucketDir = path.join(root, bucket.name)
    for (const entry of readdirSync(bucketDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const session = readSession(path.join(bucketDir, entry.name))
      if (session) sessions.push(session)
    }
  }
  return sessions
}

export function planRetirements(
  sessions: readonly StoredSession[],
  options: { retireDays?: number; now?: number } = {},
): RetirementRow[] {
  return sessions
    .map((session) => ({
      session,
      decision: decideSessionRetirement(session, options),
    }))
    .filter((row) => row.decision.retire)
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = readOptions([...argv])
  const sessions = listStoredSessions(options.root)
  const total = sessions.reduce((sum, session) => sum + session.bytes, 0)
  const retired = planRetirements(sessions, { retireDays: options.retireDays })

  if (options.json) {
    console.log(JSON.stringify({
      root: options.root,
      retireDays: options.retireDays,
      sessions: sessions.length,
      totalBytes: total,
      retired: retired.map((row) => ({
        id: row.session.id,
        bytes: row.session.bytes,
        reason: row.decision.reason,
      })),
    }, null, 2))
  } else {
    console.log('root=' + options.root)
    console.log('sessions=' + sessions.length + ' total=' + megabytes(total) + ' retireDays=' + options.retireDays)
    console.log('')
    console.log('== largest ==')
    for (const session of [...sessions].sort((left, right) => right.bytes - left.bytes).slice(0, options.top)) {
      console.log(
        '   ' + megabytes(session.bytes).padStart(10) +
        '  ' + session.id +
        '  status=' + (session.status ?? '?') +
        '  updated=' + (session.updatedAt ?? '?'),
      )
    }
    console.log('')
    console.log('== retired (' + retired.length + ', ' +
      megabytes(retired.reduce((sum, row) => sum + row.session.bytes, 0)) + ') ==')
    for (const row of retired.slice(0, options.top)) {
      console.log('   ' + megabytes(row.session.bytes).padStart(10) + '  ' + row.session.id + '  ' + row.decision.reason)
    }
  }

  if (!options.apply) {
    if (!options.json) console.log('Dry run. Re-run with --apply to delete the retired sessions listed above.')
    return
  }
  let freed = 0
  let removed = 0
  for (const row of retired) {
    try {
      rmSync(row.session.directory, { recursive: true, force: true })
      freed += row.session.bytes
      removed += 1
    } catch (error) {
      console.error('failed to remove ' + row.session.id + ': ' + (error as Error).message)
    }
  }
  console.log('removed=' + removed + ' freed=' + megabytes(freed))
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  main().catch((error: unknown) => {
    process.stderr.write('session-retirement-cleanup failed: ' + (error as Error).message + '\n')
    process.exitCode = 1
  })
}
