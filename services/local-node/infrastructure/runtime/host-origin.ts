import fs from 'node:fs'
import path from 'node:path'
import { resolveDataRoot } from './data-root.js'

















export const HOST_ORIGIN_FILE_NAME = 'runtime-host-origin'





export const HOST_ORIGIN_ENV = 'SYNAX_TERMINAL_HOST_ORIGIN'


const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d+$/


export function normalizeHostOrigin(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && LOOPBACK_ORIGIN.test(trimmed) ? trimmed : undefined
}

export function publishedHostOriginPath(
  dataRoot: string = resolveDataRoot(),
): string {
  return path.join(dataRoot, HOST_ORIGIN_FILE_NAME)
}






export function publishHostOrigin(
  origin: string,
  dataRoot: string = resolveDataRoot(),
): void {
  const normalized = normalizeHostOrigin(origin)
  if (!normalized) throw new Error(`Not a loopback runtime origin: ${origin}`)
  fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 })
  const file = publishedHostOriginPath(dataRoot)
  const staging = `${file}.${process.pid}.tmp`
  fs.writeFileSync(staging, `${normalized}\n`, { mode: 0o600 })
  fs.renameSync(staging, file)
}


export function readPublishedHostOrigin(
  dataRoot: string = resolveDataRoot(),
): string | undefined {
  try {
    return normalizeHostOrigin(
      fs.readFileSync(publishedHostOriginPath(dataRoot), 'utf8'),
    )
  } catch {
    return undefined
  }
}
