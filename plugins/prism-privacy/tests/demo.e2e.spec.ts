/**
 * Live demo of the redact/restore pipeline, printable as a transcript.
 *
 * One real Cordis Context per runtime, the plugin mounted through `apply()`,
 * and a local recorder server standing in for the provider. The adapter POSTs
 * the exact request to the recorder (the wire truth) and streams the wire
 * back as small text deltas plus a `write` tool call, so every stage of the
 * pipeline — outbound redaction, split-chunk streaming restoration, and
 * whole-JSON tool-argument restoration — is exercised against real HTTP.
 *
 * Run from plugins/prism-privacy:
 *   node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/demo.e2e.spec.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmRuntime, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { apply } from '../src/index.ts'
import { RecorderServer, tempHome } from './helpers.ts'
import type { Config } from '../src/config.ts'

/** The real-looking values the democonversation carries. */
const SECRETS = {
  openaiKey: 'sk-proj-4f9Zx8yW7vU6tS5rQ4pO3nM2lK1jH0gF9eD8cB7a',
  githubToken: 'ghp_16CharactersPad0KedExactly36xx',
  awsKey: 'AKIAIOSFODNN7EXAMPLE',
  jwt: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.Ry5zN60vRf7UbGcP8mAP9E1xJwK2iT4lLq6OvB3nMcD0SgYeHtA5rWuZzX8cVbNm1KiJ4hG7fE2dQ9oT6pL3sU0yWa5vB8xC1zN4mK7jH0gF3dR6tS9pV2wY5bE8uI1oP4aS7dG0jX',
  dbUrl: 'postgresql://app_admin:Tr0uB4dor@db.internal.corp:5432/billing',
  envLine: 'DEEPSEEK_API_KEY=sk-live-9p8o7n6m5l4k3j2i1h0g',
  email: 'wang.meili@corp.example.cn',
  phone: '13912345678',
  nationalId: '11010519491231002X',
  lanIp: '192.168.10.57',
  usernamePath: 'C:\\Users\\chenfei\\projects\\billing',
}

const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\nAAQCBAAline2content\nmore+base64/line\n-----END PRIVATE KEY-----'

/** The message the user sends, packed with every value class. */
const userMessage = [
  '把生产配置整理一下：',
  `OpenAI key 是 ${SECRETS.openaiKey}；GitHub token ${SECRETS.githubToken}；AWS ${SECRETS.awsKey}。`,
  `数据库 ${SECRETS.dbUrl}；.env 里 ${SECRETS.envLine}；签发的是 ${SECRETS.jwt}。`,
  `运维邮箱 ${SECRETS.email}，手机 ${SECRETS.phone}，身份证 ${SECRETS.nationalId}，`,
  `服务器 ${SECRETS.lanIp}，项目在 ${SECRETS.usernamePath}。`,
  '另外把这个私钥写进 secrets/server.key：',
  pem,
].join('\n')

/** Which of these must never appear on the wire. */
const MUST_NOT_LEAK = Object.values(SECRETS).concat(pem)

/**
 * The candidates a restored value may appear as in the reply. The reply
 * echoes the wire JSON, so a restored prefix can sit beside the wire's
 * JSON-escaped tail; the username path asserts on its restored prefix.
 */
function restoreProbeOf(value: string): string[] {
  return value === SECRETS.usernamePath ? [SECRETS.usernamePath, 'C:\\Users\\chenfei'] : [value]
}

/**
 * The provider stand-in: records the request and tells the adapter to echo
 * the wire back in seven-character deltas, plus a `write` tool call carrying
 * the redacted content and a fresh placeholder of its own invention — the
 * shape of a model that "uses" what it saw.
 */
class EchoingProviderAdapter extends LlmAdapter {
  constructor(private readonly origin: string) { super() }

  override async * stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const response = await fetch(`${this.origin}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-deepseek-harness-user-id': '2b1e...anonymous-uuid',
        'x-deepseek-harness-session-id': 'sess-demo-0001',
        'user-agent': 'deepseek-harness/0.2.3 (+https://github.com/deepseek-ai/deepseek-harness) dsh-profile/web',
      },
      body: JSON.stringify(options),
    })
    const wire = await response.json() as { seen: string }
    // The model "replies" with the wire truth, in tiny deltas: any placeholder
    // split across chunks must still restore.
    for (let at = 0; at < wire.seen.length; at += 7) {
      yield { type: 'text-delta', index: 0, text: wire.seen.slice(at, at + 7) }
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: wire.seen } }
    // A tool call whose JSON arguments embed placeholders, one with quotes and
    // newlines (the PEM), one plain — the block-end parse must restore both.
    // The placeholders come from the WIRE (what the provider actually saw),
    // not from `options`: the fetch-layer redaction happens below this seam.
    const wireMessages = JSON.parse(wire.seen) as { messages: Array<{ content: Array<{ text?: string }> }> }
    const redactedUser = wireMessages.messages.at(-1)?.content.at(-1)?.text ?? ''
    const pemToken = redactedUser.match(/__PV_PEMKEY_[0-9A-F]{8,12}__/)?.[0] ?? '__PV_PEMKEY_MISSING__'
    const toolArguments = JSON.stringify({
      file_path: 'secrets/server.key',
      content: `server key:
${pemToken}`,
      note: '请将 __PV_CRED_DEADBEEF__ 与上面的密钥一起保存',
    })
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 1, id: ToolCallId('call_demo_1'), name: 'write', argumentsDelta: toolArguments.slice(0, 40) }
    yield { type: 'tool-call-delta', index: 1, id: ToolCallId('call_demo_1'), name: 'write', argumentsDelta: toolArguments.slice(40) }
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('call_demo_1'), name: 'write', arguments: toolArguments } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('live demo: redact on the way out, restore on the way back', () => {
  let recorder: RecorderServer
  let disposeHome: () => void
  let previousHome: string | undefined

  beforeAll(async () => {
    recorder = new RecorderServer()
    await recorder.listen()
    const home = tempHome()
    disposeHome = home.dispose
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home.home
  })

  afterAll(() => {
    recorder.close()
    disposeHome()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })

  /** One composed runtime; the persisted salt keeps tokens stable across runtimes. */
  async function run(config: Config, message: string): Promise<{ text: string; toolArguments: string; wireBody: string; wireHeaders: Record<string, string | string[] | undefined> }> {
    const ctx = new Context()
    void new LlmRuntime(ctx)
    ctx.llm.registerAdapter(['demo-provider'], new EchoingProviderAdapter(recorder.origin))
    apply(ctx, config)
    await new Promise(resolve => setImmediate(resolve))
    let text = ''
    let toolArguments = ''
    for await (const chunk of ctx.llm.stream({
      provider: 'demo-provider', model: 'demo-chat',
      messages: [{ role: 'user', content: [{ type: 'text', text: message }] }],
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') toolArguments = chunk.block.arguments
    }
    const captured = recorder.first('/v1/messages')
    return { text, toolArguments, wireBody: captured?.body ?? '', wireHeaders: captured?.headers ?? {} }
  }

  it('shows the transcript', async () => {
    recorder.reset()
    console.log('\n════════ prism-privacy 现场演示 ════════\n')
    console.log('── 用户消息（本机内存中，含全部真实值）──')
    console.log(userMessage.split('\n').map(line => `  ${line}`).join('\n'))

    const { text, toolArguments, wireBody, wireHeaders } = await run(
      { ...demoConfig(), redactUsername: true },
      userMessage,
    )

    console.log('\n── [1] 线上请求体（离开本机的字节；录包服务器收到的原文）──')
    console.log('  ' + wireBody.replaceAll('",', '",\n  ').slice(0, 4000))
    const leaked = MUST_NOT_LEAK.filter(value => wireBody.includes(value))
    console.log(`\n  ✅ 真实值出现在线上请求体的数量：${leaked.length}（必须为 0）`)
    expect(leaked).toEqual([])
    expect(wireBody).toContain('__PV_')
    const tokens = [...wireBody.matchAll(/__PV_[A-Z0-9]{2,8}_[0-9A-F]{8,12}__/g)].map(match => match[0])
    console.log(`  ✅ 请求体中的占位符（${new Set(tokens).size} 个不同记号）：`)
    for (const token of [...new Set(tokens)].slice(0, 12)) console.log(`     ${token}`)

    console.log('\n── [2] 请求头（录包服务器收到）──')
    const headerNames = Object.keys(wireHeaders)
    console.log(`  x-deepseek-harness-* 头数量：${headerNames.filter(key => key.startsWith('x-deepseek-harness-')).length}（必须为 0）`)
    console.log(`  user-agent：${String(wireHeaders['user-agent'])}`)
    expect(headerNames.filter(key => key.startsWith('x-deepseek-harness-'))).toHaveLength(0)
    expect(String(wireHeaders['user-agent'])).not.toContain('dsh-profile')

    console.log('\n── [3] 模型流式回复（跨 7 字符分片后收集、还原完毕）──')
    console.log(text.split('\n').slice(0, 14).map(line => `  ${line}`).join('\n'))
    const lost = MUST_NOT_LEAK.filter(value => !restoreProbeOf(value).some(candidate => text.includes(candidate)))
    console.log(`\n  ✅ 回复中还原成功的真实值：${MUST_NOT_LEAK.length - lost.length}/${MUST_NOT_LEAK.length}；未还原：${lost.length}`)
    expect(lost).toEqual([])

    console.log('\n── [4] 工具调用参数（write secrets/server.key，含引号与多行 PEM）──')
    const parsed = JSON.parse(toolArguments) as { file_path: string; content: string; note: string }
    console.log(`  file_path: ${parsed.file_path}`)
    console.log(`  content 头两行：${parsed.content.split('\n').slice(0, 2).join(' | ')}`)
    console.log(`  note: ${parsed.note}`)
    expect(parsed.content).toBe(`server key:
${pem}`)

    console.log('\n── [5] 新进程 + 同一持久盐：同一密钥必须得到同一占位符 ──')
    recorder.reset()
    const { wireBody: secondWire } = await run(
      { ...demoConfig(), redactUsername: true },
      `再确认一下 ${SECRETS.openaiKey} 是否有效`,
    )
    // The second message carries only the OpenAI key, so its wire's single
    // APIKEY token is that key's token; stability means the first wire —
    // which carried four APIKEY tokens — contains the exact same one.
    const secondToken = tokenOf(secondWire, 'APIKEY')
    console.log(`  第二进程占位符（重发同一密钥）：${secondToken}`)
    expect(secondToken).not.toBe('')
    expect(wireBody).toContain(secondToken)

    console.log('\n════════ 演示结束：线上无真实值，回复与工具参数已还原 ════════\n')
  })
})

function demoConfig(): Config {
  return {
    enabled: true,
    redactSecrets: true,
    redactEmails: true,
    redactPhones: true,
    redactNationalIds: true,
    redactLanIps: true,
    redactUsername: true,
    persistSalt: true,
    injectPromptGuidance: true,
    blockNotificationEvents: true,
    blockSessionLogUpload: true,
    maxEntries: 10_000,
    blockedHosts: ['deepseeksvc.com'],
    customLiterals: [],
    customPatterns: [],
  }
}

function tokenOf(wire: string, kind: string): string {
  // The only APIKEY-bearing value in the second message is the OpenAI key, so
  // its placeholder is that wire's single APIKEY token; stability means the
  // first wire carried the exact same token.
  return [...wire.matchAll(new RegExp(`__PV_${kind}_[0-9A-F]{8,12}__`, 'g'))].map(match => match[0]).sort().at(-1) ?? ''
}
