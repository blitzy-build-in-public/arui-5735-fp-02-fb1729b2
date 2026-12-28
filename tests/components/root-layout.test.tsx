import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import RootLayout, { metadata } from '@/app/layout';

/** The directory the shell's icon URLs resolve into: a root-relative URL is a file in `public/`. */
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');

/** One declared icon: a bare URL, or the descriptor the link tag is built from. */
type DeclaredEntry = string | URL | { url: string | URL; type?: string };

/** One icon the shell declares: its served URL and, when stated, the MIME type of its link tag. */
type DeclaredIcon = { url: string; type: string | undefined };

/**
 * Next's `metadata.icons` accepts a single URL, a list of them, or an `Icons` map, so the shell's
 * declaration is flattened to the icon list the head's link tags are built from.
 */
function readDeclaredIcons(): DeclaredIcon[] {
  const icons = metadata.icons;
  if (!icons) {
    return [];
  }

  let declared: DeclaredEntry | DeclaredEntry[] | undefined;
  if (Array.isArray(icons)) {
    declared = icons;
  } else if (typeof icons === 'string' || icons instanceof URL) {
    declared = icons;
  } else {
    declared = icons.icon;
  }
  const entries = Array.isArray(declared) ? declared : declared ? [declared] : [];

  return entries.map((entry) =>
    typeof entry === 'string' || entry instanceof URL
      ? { url: entry.toString(), type: undefined }
      : { url: entry.url.toString(), type: entry.type },
  );
}

/** The shell's declared icons, read once for the assertions below. */
const DECLARED_ICONS = readDeclaredIcons();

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

  /**
   * Every document renders the shell, so the shell is where the site icon is declared: a declared
   * URL with no asset behind it brings back the browser's 404 and its console error on every page
   * load, and an ICO without its directory header is rejected by the browser as an icon.
   */
  it('declares an icon for the browser fallback request for /favicon.ico', () => {
    const urls = DECLARED_ICONS.map((icon) => icon.url);

    expect(urls).toContain('/favicon.ico');
  });

  it.each(DECLARED_ICONS)('ships the asset $url resolves to', ({ url }) => {
    expect(url.startsWith('/')).toBe(true);

    const asset = readFileSync(path.join(PUBLIC_DIR, url));

    expect(asset.byteLength).toBeGreaterThan(0);
    if (url.endsWith('.ico')) {
      // ICO directory header: reserved 0, type 1 (icon), then the image count — a non-zero count
      // is what makes the file a usable icon rather than a renamed bitmap.
      expect([...asset.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
      expect(asset.readUInt16LE(4)).toBeGreaterThan(0);
    }
  });
});
