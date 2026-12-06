import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  HOST_ORIGIN_FILE_NAME,
  normalizeHostOrigin,
  publishedHostOriginPath,
  publishHostOrigin,
  readPublishedHostOrigin,
} from './host-origin.js'

let dataRoot: string

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-host-origin-'))
})

afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true })
})

describe('host origin publication', () => {
  it('publishes the bound loopback origin where a forked child can read it', () => {
    publishHostOrigin('http://127.0.0.1:49152', dataRoot)

    expect(readPublishedHostOrigin(dataRoot)).toBe('http://127.0.0.1:49152')
    expect(fs.readFileSync(publishedHostOriginPath(dataRoot), 'utf8')).toBe(
      'http://127.0.0.1:49152\n',
    )
  })

  it('leaves no staging file behind and keeps the file owner-only', () => {
    publishHostOrigin('http://127.0.0.1:3210', dataRoot)
    publishHostOrigin('http://127.0.0.1:3211', dataRoot)

    expect(fs.readdirSync(dataRoot)).toEqual([HOST_ORIGIN_FILE_NAME])
    expect(readPublishedHostOrigin(dataRoot)).toBe('http://127.0.0.1:3211')
    if (process.platform !== 'win32') {
      expect(fs.statSync(publishedHostOriginPath(dataRoot)).mode & 0o777).toBe(0o600)
    }
  })

  it('refuses to publish an address that is not the local runtime', () => {
    for (const origin of [
      'http://portal.example.com:8080',
      'https://127.0.0.1:8080',
      'http://127.0.0.1',
      'http://localhost:8080',
      '',
    ]) {
      expect(() => publishHostOrigin(origin, dataRoot)).toThrow(/loopback/)
    }
    expect(readPublishedHostOrigin(dataRoot)).toBeUndefined()
  })

  it('reports nothing for a missing, empty or foreign file', () => {
    expect(readPublishedHostOrigin(dataRoot)).toBeUndefined()

    const file = publishedHostOriginPath(dataRoot)
    fs.writeFileSync(file, '   \n')
    expect(readPublishedHostOrigin(dataRoot)).toBeUndefined()

    
    
    fs.writeFileSync(file, 'http://10.0.0.8:8080\n')
    expect(readPublishedHostOrigin(dataRoot)).toBeUndefined()
  })

  it('creates the data root when nothing has written there yet', () => {
    const nested = path.join(dataRoot, 'v3')

    publishHostOrigin('http://127.0.0.1:3210', nested)

    expect(readPublishedHostOrigin(nested)).toBe('http://127.0.0.1:3210')
  })

  it('accepts only a loopback origin after trimming', () => {
    expect(normalizeHostOrigin('  http://127.0.0.1:8080 \n')).toBe(
      'http://127.0.0.1:8080',
    )
    expect(normalizeHostOrigin(undefined)).toBeUndefined()
    expect(normalizeHostOrigin('http://[::1]:8080')).toBeUndefined()
  })
})
