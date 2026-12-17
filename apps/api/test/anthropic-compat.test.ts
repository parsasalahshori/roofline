import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.ts';
import { describeConnection, resetConnectionHealth } from '../src/connections/registry.ts';
import { failureReason, anthropicFor } from '../src/providers/anthropic/index.ts';
import { buildClients } from '../src/providers/anthropic/client.ts';
import { isPlainMode, resetPlainMode } from '../src/providers/anthropic/compat.ts';
import { createAnswer } from '../src/providers/anthropic/answer.ts';
import { createDraftTexts } from '../src/providers/anthropic/draft-texts.ts';
import { createExtractClaimReply } from '../src/providers/anthropic/extract-claim.ts';
import { LlmUnavailableError, type JobFacts } from '../src/providers/llm.ts';

/*
 * A plain key must work (key-ready plan T2): a 400 that names an unsupported field is retried once without the
 * beta-only fields and remembered; a refusal reaches the connections registry with the API's own reason.
 */

const fx = (n: string) => readFileSync(new URL(`./fixtures/anthropic/${n}`, import.meta.url), 'utf8');
const config = {
  ANTHROPIC_API_KEY: 'sk-ant-test-fake',
  FRONT_DESK_ROUTER_MODEL: 'claude-haiku-5-5',
  FRONT_DESK_ANSWER_MODEL: 'claude-opus-5-5',
  AGENT_DRAFT_MODEL: 'claude-opus-5-5',
  AGENT_EXTRACT_MODEL: 'claude-haiku-5-5',
} as unknown as Config;

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function fakeFetch(respond: (body: Body, n: number) => Response) {
  const calls: { body: Body; headers: Headers }[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ body, headers: new Headers(init?.headers) });
    return respond(body, calls.length);
  }) as typeof fetch;
  return { f, calls };
}
const reply = (name: string, status: number) => new Response(fx(name), { status, headers: { 'content-type': 'application/json' } });
const job = (jobId: string): JobFacts => ({ jobId, customerFirstName: 'Dana', companyName: 'Test Roofing', repFirstName: 'Sam', address: null, facts: {} });

beforeEach(() => {
  resetPlainMode();
  resetConnectionHealth();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a plain key', () => {
  it('draftTexts: a 400 naming the beta field is retried once without the beta-only fields, and remembered', async () => {
    const { f, calls } = fakeFetch((body) => (body.fallbacks !== undefined ? reply('bad-request-beta.json', 400) : reply('draft-response.json', 200)));
    const draft = createDraftTexts(buildClients(config, f)!);

    const first = await draft({ instruction: 'claims_ask_filed', facts: [job('j1'), job('j2')] });
    expect(first.texts.map((t) => t.jobId)).toEqual(['j1', 'j2']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body.fallbacks).toBe('default');
    expect(calls[0]!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    // The retry has no beta, no fallbacks, no effort; the structured-output format stays.
    expect(calls[1]!.body.fallbacks).toBeUndefined();
    expect(calls[1]!.headers.get('anthropic-beta')).toBeNull();
    expect(calls[1]!.body.output_config.effort).toBeUndefined();
    expect(calls[1]!.body.output_config.format.type).toBe('json_schema');
    expect(calls[1]!.body.system[0].cache_control.ttl).toBeUndefined();
    expect(isPlainMode()).toBe(true);

    // Remembered: the next call goes out plain at once (one request, not two).
    await draft({ instruction: 'claims_ask_filed', facts: [job('j1'), job('j2')] });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.body.fallbacks).toBeUndefined();
  });

  it('extractClaimReply (no beta call) is retried the same way', async () => {
    const { f, calls } = fakeFetch((body) => (body.output_config?.effort !== undefined ? reply('bad-request-beta.json', 400) : reply('extract-response.json', 200)));
    const extract = createExtractClaimReply(buildClients(config, f)!);
    const out = await extract({ text: 'claim 12345 with Acme', now: new Date('2026-10-12T15:00:00Z'), timeZone: 'America/Chicago' });
    expect(out.facts).toBeDefined();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.output_config.effort).toBeUndefined();
  });

  it('a 400 that is not about a field is not retried', async () => {
    const { f, calls } = fakeFetch(() => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }), { status: 400 }));
    const draft = createDraftTexts(buildClients(config, f)!);
    await expect(draft({ instruction: 'claims_ask_filed', facts: [job('j1')] })).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(calls).toHaveLength(1);
    expect(isPlainMode()).toBe(false);
  });
});

describe('a plain key, streamed answers', () => {
  it('Front Desk answer: a 400 on the beta field is retried once without it', async () => {
    const { f, calls } = fakeFetch((body) =>
      body.fallbacks !== undefined ? reply('bad-request-beta.json', 400) : new Response(fx('answer-text.sse'), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const events: { type: string }[] = [];
    const input = { companyId: 'co-1', companyBlock: 'Company: Test Roofing', history: [{ role: 'user' as const, content: 'hello' }], tools: [] as never, signal: new AbortController().signal };
    for await (const e of createAnswer(buildClients(config, f)!)(input)) events.push(e);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.fallbacks).toBeUndefined();
    expect(events.at(-1)!.type).toBe('done');
    expect(isPlainMode()).toBe(true);
  });
});

describe('the connections registry hears about the model', () => {
  it('a refusal is reported with the API sentence and carried in the error; a good call clears it', async () => {
    let n = 0;
    const { f } = fakeFetch(() => (++n === 1 ? reply('model-not-found.json', 404) : reply('draft-response.json', 200)));
    const llm = anthropicFor(config, f)!;

    const err = await llm.draftTexts({ instruction: 'claims_ask_filed', facts: [job('j1')] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(failureReason(err)).toBe('404: model: claude-opus-5-5');
    const refused = await describeConnection({ config: { ...config, DEMO_MODE: false, FAKE_PROVIDERS: false } as unknown as Config }, 'anthropic');
    expect(refused.state).toBe('refused');
    expect(refused.lastError?.message).toBe('404: model: claude-opus-5-5');

    await llm.draftTexts({ instruction: 'claims_ask_filed', facts: [job('j1'), job('j2')] });
    const ok = await describeConnection({ config: { ...config, DEMO_MODE: false, FAKE_PROVIDERS: false } as unknown as Config }, 'anthropic');
    expect(ok.state).toBe('connected');
    expect(ok.lastError).toBeNull();
  });
});
