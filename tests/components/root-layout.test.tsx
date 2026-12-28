import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import RootLayout from '@/app/layout';

/**
 * The root layout is a Server Component, so rendering it to static markup is how a test observes
 * what every route mounts around its own output: the document shell, the route's content in order,
 * and the single site footer after it.
 */
describe('RootLayout', () => {
  it('renders the route output inside the body ahead of the single site footer', () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <p id="route-output">route content</p>
      </RootLayout>,
    );

    expect(html).toContain('<html lang="en">');
    expect(html).toContain(
      '<body class="flex min-h-screen flex-col bg-surface font-sans text-text">',
    );
    expect(html.match(/<footer\b/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Footer"');
    expect(html.indexOf('id="route-output"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="route-output"')).toBeLessThan(html.indexOf('<footer'));
  });
});
