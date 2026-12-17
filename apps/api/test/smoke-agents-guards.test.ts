import { describe, expect, test } from 'vitest';
import { main, syntheticFacts } from '../src/scripts/smoke/agents.ts';
import { DRAFT_KINDS } from '../src/providers/llm.ts';

// The smoke itself is run by hand, never from the suite: these checks only exercise the guards, which stop it before any provider.

const io = () => {
  const lines: string[] = [];
  return { lines, io: { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) } };
};

describe('smoke:agents guards', () => {
  test('refuses without --confirm-real-providers, before reading any setting', async () => {
    const out = io();
    expect(await main([], {}, out.io)).toBe(1);
    expect(out.lines.join(' ')).toContain('--confirm-real-providers');
  });

  test('refuses with the flag when the settings cannot be used (and FAKE_PROVIDERS is checked right after they load)', async () => {
    const out = io();
    const env = { DATABASE_URL_TENANT: 'x' } as NodeJS.ProcessEnv;
    expect(await main(['--confirm-real-providers'], { ...env, FAKE_PROVIDERS: '1' }, out.io)).toBe(1);
    expect(out.lines).toHaveLength(1);
  });

  test('has synthetic facts for every draft kind and no real customer data', () => {
    for (const kind of DRAFT_KINDS) {
      const f = syntheticFacts(kind);
      expect(f.companyName).toBe('Example Roofing');
      expect(Object.keys(f.facts).length).toBeGreaterThan(0);
    }
  });
});
