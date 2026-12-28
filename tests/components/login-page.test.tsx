import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import LoginPage from '@/app/(auth)/login/page';

// `LoginForm` is a client component that calls `useRouter()` and next-auth's `signIn()`, neither of
// which runs in a static render. What the page itself decides is the `callbackUrl` it hands down,
// so the form is replaced by a probe that renders that prop into the markup.
vi.mock('@/app/(auth)/login/login-form', () => ({
  LoginForm: ({ callbackUrl }: { callbackUrl: string }): JSX.Element => (
    <div data-callback-url={callbackUrl} />
  ),
}));

/** The `callbackUrl` the page handed `LoginForm` for one query value. */
function callbackUrlFor(callbackUrl: string | string[] | undefined): string {
  const html = renderToStaticMarkup(<LoginPage searchParams={{ callbackUrl }} />);
  const match = /data-callback-url="([^"]*)"/.exec(html);
  if (!match?.[1]) {
    throw new Error(`The page rendered no callbackUrl: ${html}`);
  }

  return match[1];
}

/**
 * The login page sanitises the `callbackUrl` query value before `LoginForm` navigates to it after
 * a successful sign-in, so a crafted link can never send the visitor to another origin.
 */
describe('LoginPage callbackUrl sanitisation', () => {
  it('passes a same-origin path through unchanged', () => {
    expect(callbackUrlFor('/account/orders')).toBe('/account/orders');
    expect(callbackUrlFor('/account/orders?page=2#items')).toBe('/account/orders?page=2#items');
  });

  it('keeps a percent-encoded path, which is still a path on this origin', () => {
    expect(callbackUrlFor('/%09/evil.example')).toBe('/%09/evil.example');
  });

  it('falls back to / when the parameter is absent or empty', () => {
    expect(callbackUrlFor(undefined)).toBe('/');
    expect(callbackUrlFor('')).toBe('/');
  });

  it.each([
    ['a protocol-relative target', '//evil.example'],
    ['a backslash path', '/\\evil.example'],
    ['an absolute URL', 'https://evil.example/'],
    ['a scheme with no authority', 'javascript:alert(1)'],
    ['a relative word with no leading slash', 'account/orders'],
  ])('falls back to / for %s', (_label, value) => {
    expect(callbackUrlFor(value)).toBe('/');
  });

  // The URL parser deletes tab, line feed and carriage return before it parses, so these values
  // pass a text check on the leading slash and still resolve to http://evil.example/, which the
  // app router treats as an external location and hard-navigates to after sign-in.
  it.each([
    ['a tab', '/\t/evil.example'],
    ['a line feed', '/\n/evil.example'],
    ['a carriage return', '/\r/evil.example'],
    ['a CRLF pair', '/\r\n/evil.example'],
    ['an embedded tab', '/account\t/orders'],
    ['a NUL character', '/\u0000/evil.example'],
    ['a DEL character', '/\u007f/evil.example'],
  ])('falls back to / for a callbackUrl carrying %s', (_label, value) => {
    expect(callbackUrlFor(value)).toBe('/');
  });

  it('reads the first value when the parameter repeats', () => {
    expect(callbackUrlFor(['/account/orders', '//evil.example'])).toBe('/account/orders');
    expect(callbackUrlFor(['//evil.example', '/account/orders'])).toBe('/');
  });
});
