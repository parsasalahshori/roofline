import { describe, expect, it } from 'vitest';
import { safeHref } from '../src/lib/safeUrl.ts';

describe('safeHref', () => {
  it.each([
    'https://example.com/privacy',
    'http://localhost:4500/policies/demo/terms',
    '/q/demo',
    '/policies/demo/privacy?lang=en#top',
  ])('keeps safe URL %s', (raw) => {
    expect(safeHref(raw)).toBeDefined();
  });

  it.each([
    'javascript:alert(1)',
    '  JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//evil.com',
    '//evil.com/path',
    '  //evil.com  ',
    '',
    '   ',
  ])('rejects dangerous or empty URL %s', (raw) => {
    expect(safeHref(raw)).toBeUndefined();
  });

  // Regression: WHATWG URL parsers strip ASCII tabs/newlines/CR and normalize backslashes,
  // turning '/\t/evil.com' or '/\n/evil.com' into '//evil.com' (open redirect).
  it.each([
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '/\\evil.com',
    '/foo\x00bar',
  ])('rejects control-character and backslash open-redirect bypasses (%j)', (raw) => {
    expect(safeHref(raw)).toBeUndefined();
  });
});
