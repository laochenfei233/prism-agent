/** Vault, detector, redaction walker, streaming restorer, and salt behavior. */

import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectMatches, type DetectOptions } from '../src/detect.ts'
import { ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PrivacyEngine } from '../src/engine.ts'
import { loadSalt } from '../src/salt.ts'
import { StreamRestorer } from '../src/restore.ts'
import { redactJsonBody } from '../src/body.ts'
import { SecretVault } from '../src/vault.ts'
import { readField } from '../src/config.ts'
import { plainConfig } from './helpers.ts'

function engine(config = plainConfig()): PrivacyEngine {
  return new PrivacyEngine(randomBytes(32), config, readField)
}

const OPTIONS: DetectOptions = {
  secrets: true, emails: true, phones: true, nationalIds: true, lanIps: true,
  username: undefined, customLiterals: [], customPatterns: [],
}

describe('collectMatches', () => {
  it('matches provider-prefixed API keys and vaults their exact text', () => {
    const text = 'use sk-abc123def456ghi789jkl for the request'
    const hits = collectMatches(text, OPTIONS)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.value).toBe('sk-abc123def456ghi789jkl')
    expect(hits[0]?.kind).toBe('APIKEY')
  })

  it('matches PEM private key blocks whole', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890abcdef\nlongbase64line\n-----END RSA PRIVATE KEY-----'
    const hits = collectMatches(`key:\n${pem}\nend`, OPTIONS)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.value).toBe(pem)
    expect(hits[0]?.kind).toBe('PEMKEY')
  })

  it('matches three-part JWTs but not git SHAs or hex digests', () => {
    expect(collectMatches('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', OPTIONS)[0]?.kind).toBe('JWT')
    expect(collectMatches('commit 9c633368beabd6e6f4a3f2e1d0c9b8a7f6e5d4c3 is fine', OPTIONS)).toHaveLength(0)
    expect(collectMatches('sha256 = aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899', OPTIONS)).toHaveLength(0)
  })

  it('matches Bearer credentials and URL-embedded passwords', () => {
    expect(collectMatches('Authorization: Bearer abcdef1234567890abcdef', OPTIONS)[0]?.kind).toBe('BEARER')
    const url = 'postgres://admin:s3cr3tpw@db.internal:5432/app'
    const hits = collectMatches(`connect ${url} now`, OPTIONS)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.value).toBe('s3cr3tpw')
  })

  it('matches credential assignments but not reference suffixes or booleans', () => {
    const hits = collectMatches('DEEPSEEK_API_KEY="sk-live-1111222233334444"', OPTIONS)
    expect(hits[0]?.value).toBe('sk-live-1111222233334444')
    expect(collectMatches('DEEPSEEK_API_KEY_ENV=local', OPTIONS)).toHaveLength(0)
    expect(collectMatches('DEBUG_FLAG=true', OPTIONS)).toHaveLength(0)
  })

  it('matches JSON credential members', () => {
    const hits = collectMatches('{"apiKey": "value-12345678"}', OPTIONS)
    expect(hits[0]?.value).toBe('value-12345678')
  })

  it('matches emails, phones, national IDs, and LAN IPs by class', () => {
    expect(collectMatches('write to chen.fe@example.cn please', OPTIONS)[0]?.kind).toBe('EMAIL')
    expect(collectMatches('no docs@example.com or user@noreply.github.com here', OPTIONS)).toHaveLength(0)
    expect(collectMatches('call 13812345678 today', OPTIONS)[0]?.kind).toBe('PHONECN')
    // 12-digit and 10-digit runs are not phone numbers.
    expect(collectMatches('ts=138123456789 id=138123456', OPTIONS)).toHaveLength(0)
    const validId = '11010519491231002X'
    expect(collectMatches(`id ${validId} ok`, OPTIONS)[0]?.kind).toBe('IDNUM')
    expect(collectMatches('id 110105194912310021 bad', OPTIONS)).toHaveLength(0)
    expect(collectMatches('server 192.168.1.24 responded', OPTIONS)[0]?.kind).toBe('LANIP')
    expect(collectMatches('loopback 127.0.0.1 and 0.0.0.0 stay readable', OPTIONS)).toHaveLength(0)
    expect(collectMatches('version 172.16 is not an address alone', OPTIONS)).toHaveLength(0)
  })

  it('matches the OS username only inside home paths', () => {
    const hits = collectMatches('see C:\\Users\\chenfei\\notes and /home/chenfei/work', { ...OPTIONS, username: 'chenfei' })
    expect(hits.filter(hit => hit.kind === 'USERNAME')).toHaveLength(2)
    expect(collectMatches('plain chenfei word', { ...OPTIONS, username: 'chenfei' })).toHaveLength(0)
    expect(collectMatches('C:\\Users\\root\\x', { ...OPTIONS, username: 'root' })).toHaveLength(0)
  })

  it('honors matcher switches and custom rules', () => {
    expect(collectMatches('a@b.com', { ...OPTIONS, emails: false })).toHaveLength(0)
    const custom: DetectOptions = { ...OPTIONS, customLiterals: [{ value: 'my-secret-literal', kind: 'CUSTOM' }], customPatterns: [{ source: 'CLASSIFIED-[0-9]+', kind: 'CUSTOM' }] }
    expect(collectMatches('value my-secret-literal here', custom)[0]?.kind).toBe('CUSTOM')
    expect(collectMatches('tag CLASSIFIED-42 here', custom)[0]?.kind).toBe('CUSTOM')
  })
})

describe('PrivacyEngine', () => {
  it('round-trips text: placeholder out, exact value back', () => {
    const e = engine()
    const secret = 'sk-abc123def456ghi789jkl'
    const redacted = e.redactText(`key is ${secret} in config`)
    expect(redacted).not.toContain(secret)
    expect(redacted).toMatch(/^key is __PV_[A-Z0-9]+_[0-9A-F]{8}__ in config$/)
    expect(e.restoreText(redacted)).toBe(`key is ${secret} in config`)
  })

  it('keeps one placeholder per value across engines with the same salt', () => {
    const salt = randomBytes(32)
    const first = new PrivacyEngine(salt, plainConfig(), readField)
    const second = new PrivacyEngine(salt, plainConfig(), readField)
    const placeholderOf = (text: string): string => text.match(/__PV_[A-Z0-9]+_[0-9A-F]{8}__/)?.[0] ?? ''
    // Two engines sharing one salt derive the same token for the same value.
    const a = placeholderOf(first.redactText('DEEPSEEK_API_KEY=abc12345xyz'))
    const b = placeholderOf(second.redactText('DEEPSEEK_API_KEY=abc12345xyz'))
    expect(a).toBe(b)
    // A different salt mints a different token.
    const third = new PrivacyEngine(randomBytes(32), plainConfig(), readField)
    expect(placeholderOf(third.redactText('DEEPSEEK_API_KEY=abc12345xyz'))).not.toBe(a)
  })

  it('re-matches an echoed value without its key context on later turns', () => {
    const e = engine()
    const first = e.redactText('DEEPSEEK_API_KEY=zzzz9999yyyy8888')
    const placeholder = first.match(/__PV_[A-Z0-9]+_[0-9A-F]{8}__/)?.[0] ?? ''
    const echoed = e.redactText('the user pasted zzzz9999yyyy8888 again')
    expect(echoed).toContain(placeholder)
    expect(e.restoreText(echoed)).toContain('zzzz9999yyyy8888')
  })

  it('counts redactions and restorations', () => {
    const e = engine()
    e.redactText('a@b.com and 192.168.0.1')
    expect(e.counters.redactions).toBe(2)
    e.restoreText('__PV_EMAIL_00000000__ __PV_LANIP_00000000__'.replace('__PV_EMAIL_00000000__', e.store.placeholderOf('EMAIL', 'a@b.com')).replace('__PV_LANIP_00000000__', e.store.placeholderOf('LANIP', '192.168.0.1')))
    expect(e.counters.restorations).toBeGreaterThanOrEqual(2)
  })

  it('respects the master switch', () => {
    const e = engine(plainConfig({ enabled: false }))
    expect(e.redactText('a@b.com sk-abc123def456ghi789jkl')).toBe('a@b.com sk-abc123def456ghi789jkl')
  })
})

describe('redactJsonBody', () => {
  it('redacts content strings and spares structural members', () => {
    const e = engine()
    const body = {
      model: 'deepseek-chat',
      stream: true,
      messages: [
        { role: 'system', content: 'you are a helper' },
        { role: 'user', content: [{ type: 'text', text: 'my key is sk-abc123def456ghi789jkl' }] },
      ],
      tools: [{ type: 'function', function: { name: 'write', parameters: {} } }],
    }
    const redacted = redactJsonBody(body, e) as typeof body
    expect(redacted.model).toBe('deepseek-chat')
    expect(redacted.stream).toBe(true)
    expect(redacted.tools).toBe(body.tools)
    const blocks = redacted.messages[1]?.content as Array<{ text: string }>
    expect(blocks[0]?.text).not.toContain('sk-abc123def456ghi789jkl')
    expect(redacted.messages[0]?.content).toBe('you are a helper')
    expect(e.restoreText(blocks[0]?.text ?? '')).toContain('sk-abc123def456ghi789jkl')
  })

  it('skips base64-shaped payloads and tool ids', () => {
    const e = engine()
    const payload = 'A'.repeat(400)
    const redacted = redactJsonBody({ media_type: 'image/png', data: payload, tool_use_id: 'toolu_01' }, e) as Record<string, string>
    expect(redacted.data).toBe(payload)
  })
})

describe('StreamRestorer', () => {
  function engineWith(secret: string): PrivacyEngine {
    const e = engine()
    e.redactText(`secret ${secret}`)
    return e
  }

  it('restores a placeholder split across three text deltas', () => {
    const secret = 'sk-abc123def456ghi789jkl'
    const e = engineWith(secret)
    const placeholder = e.store.placeholderOf('APIKEY', secret)
    const restorer = new StreamRestorer(e)
    const chunks = [placeholder.slice(0, 6), placeholder.slice(6, 15), placeholder.slice(15)]
    let out = ''
    for (const piece of chunks) {
      // One block's deltas share its index; only the text splits.
      const restored = restorer.restore({ type: 'text-delta', index: 0, text: piece })
      if (restored.type !== 'text-delta') throw new Error('expected text-delta chunk')
      out += restored.text
    }
    const end = restorer.restore({ type: 'block-end', index: 0, block: { type: 'text', text: '' } })
    if (end.type !== 'block-end' || end.block.type !== 'text') throw new Error('expected text block')
    out += end.block.text
    expect(out).toBe(secret)
  })

  it('restores multiline PEM values inside tool-call JSON arguments', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nAA"BB\nline\n-----END PRIVATE KEY-----'
    const e = engineWith(pem)
    const placeholder = e.store.placeholderOf('PEMKEY', pem)
    const args = JSON.stringify({ file_path: '/x', content: `key=${placeholder}` })
    const restorer = new StreamRestorer(e)
    const restored = restorer.restore({ type: 'block-end', index: 2, block: { type: 'tool-call', id: ToolCallId('t1'), name: 'write', arguments: args } })
    if (restored.type !== 'block-end' || restored.block.type !== 'tool-call') throw new Error('expected tool-call block')
    const parsed = JSON.parse(restored.block.arguments) as { content: string }
    expect(parsed.content).toBe(`key=${pem}`)
  })

  it('restores quoted values in tool-call arguments only at block end', () => {
    const secret = 'pass"w0rd\\slash'
    const e = engineWith(secret)
    const placeholder = e.store.placeholderOf('CRED', secret)
    const restorer = new StreamRestorer(e)
    const args = `{"password":"${placeholder}"}`
    const mid = restorer.restore({ type: 'tool-call-delta', index: 3, id: ToolCallId('t2'), name: 'w', argumentsDelta: args.slice(0, 20) })
    const tail = restorer.restore({ type: 'tool-call-delta', index: 3, id: ToolCallId('t2'), name: 'w', argumentsDelta: args.slice(20) })
    // Fragments stream the placeholder verbatim, so the JSON stays parseable.
    if (mid.type !== 'tool-call-delta' || tail.type !== 'tool-call-delta') throw new Error('expected argument deltas')
    expect(mid.argumentsDelta + tail.argumentsDelta).toBe(args)
    const restored = restorer.restore({ type: 'block-end', index: 3, block: { type: 'tool-call', id: ToolCallId('t2'), name: 'w', arguments: args } })
    if (restored.type !== 'block-end' || restored.block.type !== 'tool-call') throw new Error('expected tool-call block')
    expect((JSON.parse(restored.block.arguments) as { password: string }).password).toBe(secret)
  })

  it('leaves text without placeholders byte-identical', () => {
    const restorer = new StreamRestorer(engine())
    const chunk: StreamChunk = { type: 'text-delta', index: 0, text: 'plain hello __ not a token' }
    expect(restorer.restore(chunk)).toBe(chunk)
  })
})

describe('SecretVault', () => {
  it('evicts beyond the ceiling and keeps the newest entries', () => {
    const vault = new SecretVault(randomBytes(32), 3)
    for (const value of ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc']) vault.placeholderOf('CRED', value)
    expect(vault.size).toBe(3)
    vault.placeholderOf('CRED', 'dddddddddd')
    expect(vault.size).toBe(3)
    expect(vault.knows(vault.placeholderOf('CRED', 'dddddddddd'))).toBe(true)
  })
})

describe('loadSalt', () => {
  it('persists and reuses one salt file in the home', () => {
    const home = mkdtempSync(join(tmpdir(), 'prism-privacy-salt-'))
    try {
      const first = loadSalt(home, true)
      expect(existsSync(join(home, '.prism-privacy-salt'))).toBe(true)
      const second = loadSalt(home, true)
      expect(second.equals(first)).toBe(true)
      expect(readFileSync(join(home, '.prism-privacy-salt'), 'utf8').trim()).toHaveLength(64)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('mints a fresh salt without persistence', () => {
    expect(loadSalt('/nonexistent-home-path-privacy', false).equals(loadSalt('/nonexistent-home-path-privacy', false))).toBe(false)
  })
})
