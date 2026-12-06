


























import { existsSync, readdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DATA_ROOT } from '../services/local-node/infrastructure/runtime/env.js'


export const DEFAULT_SCOPE_LIMIT_MB = 20
const TERMINAL_SCOPE_PREFIX = 'terminals:'

export interface TerminalScope {
  name: string
  directory: string
  bytes: number
  files: number
}

export interface CompactOptions {
  root: string
  limitBytes: number
  apply: boolean
  confirmedStopped: boolean
  now: number
}

function directorySize(directory: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  const pending = [directory]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current) break
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(full)
      else if (entry.isFile()) {
        bytes += statSync(full).size
        files += 1
      }
    }
  }
  return { bytes, files }
}


export function listTerminalScopes(root: string): TerminalScope[] {
  if (!existsSync(root)) return []
  const scopes: TerminalScope[] = []
  for (const bucket of readdirSync(root, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue
    const bucketDir = path.join(root, bucket.name)
    for (const entry of readdirSync(bucketDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(TERMINAL_SCOPE_PREFIX)) continue
      const directory = path.join(bucketDir, entry.name)
      scopes.push({ name: entry.name, directory, ...directorySize(directory) })
    }
  }
  return scopes.sort((left, right) => right.bytes - left.bytes)
}


export function selectOversized(scopes: readonly TerminalScope[], limitBytes: number): TerminalScope[] {
  return scopes.filter((scope) => scope.bytes >= limitBytes)
}


export function backupName(scope: TerminalScope, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-').replace('Z', '')
  return `${scope.directory}.bak-${stamp}`
}

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function compactTerminalScopes(options: CompactOptions): {
  scopes: TerminalScope[]
  retired: Array<{ scope: TerminalScope; backup: string }>
  bytes: number
} {
  const scopes = listTerminalScopes(options.root)
  const oversized = selectOversized(scopes, options.limitBytes)
  const total = scopes.reduce((sum, scope) => sum + scope.bytes, 0)
  console.log(`root=${options.root}`)
  console.log(`scopes=${scopes.length} total=${megabytes(total)} limit=${megabytes(options.limitBytes)}`)
  console.log('')
  console.log('== oversize ==')
  for (const scope of oversized) {
    console.log('   ' + megabytes(scope.bytes).padStart(10) + '  ' + scope.files + ' files  ' + scope.name)
  }
  if (oversized.length === 0) console.log('   (none)')

  if (!options.apply) {
    console.log('')
    console.log('Dry run. Re-run with --apply --confirmed-stopped (Synax quit) to retire the scopes listed above.')
    return { scopes, retired: [], bytes: 0 }
  }
  if (!options.confirmedStopped) {
    throw new Error('--apply requires --confirmed-stopped: quit Synax first, it is the only writer of these files.')
  }
  const retired: Array<{ scope: TerminalScope; backup: string }> = []
  let bytes = 0
  for (const scope of oversized) {
    const backup = backupName(scope, options.now)
    renameSync(scope.directory, backup)
    retired.push({ scope, backup })
    bytes += scope.bytes
    console.log('retired ' + scope.name + ' -> ' + path.basename(backup))
  }
  console.log('retired=' + retired.length + ' reclaimed=' + megabytes(bytes))
  console.log('Backups keep every byte; remove them once the app runs clean.')
  return { scopes, retired, bytes }
}

function main(argv: readonly string[]): void {
  const flag = (name: string): string | undefined => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`))
    if (inline) return inline.slice(name.length + 3)
    const index = argv.indexOf(`--${name}`)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const limitMb = Number(flag('limit-mb') ?? DEFAULT_SCOPE_LIMIT_MB)
  if (!Number.isFinite(limitMb) || limitMb < 1) throw new Error('--limit-mb expects a number ≥ 1')
  const limitBytes = Math.floor(limitMb * 1024 * 1024)
  const explicit = flag('root')
  
  
  
  const roots = explicit
    ? [path.resolve(explicit)]
    : [
        path.join(DATA_ROOT, 'runtime-sidecar', 'jsonl', 'sessions'),
        path.join(DATA_ROOT, 'runtime-sidecar', 'sessions'),
      ].filter((directory) => existsSync(directory))
  for (const root of roots.length
    ? roots
    : [path.join(DATA_ROOT, 'runtime-sidecar', 'jsonl', 'sessions')])
    compactTerminalScopes({
      root,
      limitBytes,
      apply: argv.includes('--apply'),
      confirmedStopped: argv.includes('--confirmed-stopped'),
      now: Date.now(),
    })
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write('terminal-scope-compact failed: ' + (error as Error).message + '\n')
    process.exitCode = 1
  }
}
