import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import NotFound from '@/app/not-found';
import { EmptyState } from '@/components/ui/empty-state';

// The 404 route used to render "Page not found" twice: a visually hidden `<h1>` carried the heading
// while `EmptyState` drew the same sentence again as a paragraph, so assistive technology announced
// the message twice and the line a visitor reads was not a heading. The page now renders that one
// visible line as the document's heading, and these assertions hold the single announcement, its
// heading level and the rest of the page's content against the rendered document.

/** The one element whose whole trimmed text is the 404 message, failing on none or several. */
function requireSingleMessage(): HTMLElement {
  const matches = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter(
    (element) => (element.textContent ?? '').trim() === 'Page not found',
  );
  const [first] = matches;

  if (first === undefined || matches.length !== 1) {
    throw new Error(`Expected exactly one "Page not found" line, found ${matches.length}`);
  }

  return first;
}

/** The one element a selector matches, failing loudly when it matches none or several. */
function requireOne<T extends Element>(selector: string): T {
  const matches = Array.from(document.querySelectorAll<T>(selector));
  const [first] = matches;

  if (first === undefined || matches.length !== 1) {
    throw new Error(`Expected exactly one ${selector}, found ${matches.length}`);
  }

  return first;
}

describe('NotFound page', () => {
  it('renders "Page not found" once, as the visible level-one heading', () => {
    render(<NotFound />);

    const message = requireSingleMessage();

    expect(message.tagName).toBe('H1');
    expect(message).not.toHaveClass('sr-only');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBe(message);
  });

  it('keeps the description, both action links and the search form beside the message', () => {
    render(<NotFound />);

    expect(
      screen.getByText('The page you were looking for has moved or never existed.'),
    ).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Browse the catalogue' })).toHaveAttribute(
      'href',
      '/search',
    );

    const search = screen.getByRole('search', { name: 'Search the catalogue' });
    expect(search).toHaveAttribute('action', '/search');
    expect(search).toHaveAttribute('method', 'get');
    expect(screen.getByLabelText('Search handmade crafts')).toHaveAttribute(
      'id',
      'not-found-search',
    );
  });

  it('renders exactly one main landmark wrapping the page content', () => {
    render(<NotFound />);

    const main = requireOne<HTMLElement>('main');

    expect(main).toContainElement(requireSingleMessage());
  });

  // The empty cart, order, search, dispute, review, payout and revenue-chart states sit inside a
  // section that already carries a heading, so the primitive must keep drawing its title as a
  // paragraph unless the caller supplies a heading level.
  it('renders an EmptyState title as a paragraph when no heading level is supplied', () => {
    render(<EmptyState title="Nothing here yet" description="Check back later." />);

    expect(screen.getByText('Nothing here yet').tagName).toBe('P');
  });
});
