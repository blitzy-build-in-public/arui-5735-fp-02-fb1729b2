import type { ReactElement } from 'react';

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AdminNav } from '@/components/layout/admin-nav';
import { SellerNav } from '@/components/layout/seller-nav';
import { SiteFooter } from '@/components/layout/site-footer';

type SectionNavCase = {
  name: string;
  currentLabel: string;
  labels: string[];
  element: ReactElement;
};

const SECTION_NAVS: SectionNavCase[] = [
  {
    name: 'Seller',
    currentLabel: 'Orders',
    labels: ['Dashboard', 'Products', 'Orders', 'Payouts', 'Settings'],
    element: <SellerNav current="orders" />,
  },
  {
    name: 'Admin',
    currentLabel: 'Disputes',
    labels: ['Users', 'Disputes', 'Settings'],
    element: <AdminNav current="disputes" />,
  },
];

const FOOTER_LABELS = ['Home', 'Search', 'Start selling'];

/** Whether a class attribute carries a pressed-state `active:` utility among its tokens. */
function hasActiveState(className: string): boolean {
  return className.split(/\s+/).some((token) => token.startsWith('active:'));
}

describe.each(SECTION_NAVS)('$name nav', ({ name, currentLabel, labels, element }) => {
  it('renders one link per list item inside the navigation landmark', () => {
    render(element);

    const nav = screen.getByRole('navigation', { name });
    const list = within(nav).getByRole('list');

    expect(list.tagName).toBe('UL');
    expect(list.parentElement).toBe(nav);

    const items = within(list).getAllByRole('listitem');
    const itemLinkLabels = items.map((item) => within(item).getByRole('link').textContent);

    expect(itemLinkLabels).toEqual(labels);
  });

  it('exposes only the current destination as the current page', () => {
    render(element);

    const nav = screen.getByRole('navigation', { name });
    const links = within(nav).getAllByRole('link');
    const current = within(nav).getByRole('link', { name: currentLabel });

    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveClass('bg-brand-50', 'font-medium', 'text-brand-700');

    const others = links.filter((link) => link !== current);

    expect(others).toHaveLength(labels.length - 1);
    for (const link of others) {
      expect(link).not.toHaveAttribute('aria-current');
      expect(link).not.toHaveClass('bg-brand-50');
      expect(link).not.toHaveClass('text-brand-700');
    }
  });

  it('gives every link an active state', () => {
    render(element);

    const links = within(screen.getByRole('navigation', { name })).getAllByRole('link');

    expect(links).toHaveLength(labels.length);
    expect(links.filter((link) => !hasActiveState(link.className))).toHaveLength(0);
  });
});

describe('SiteFooter', () => {
  it('renders its three links as a list inside the footer navigation', () => {
    render(<SiteFooter />);

    const footer = screen.getByRole('contentinfo');
    const nav = within(footer).getByRole('navigation', { name: 'Footer' });
    const list = within(nav).getByRole('list');

    expect(list.tagName).toBe('UL');
    expect(list.parentElement).toBe(nav);

    const items = within(list).getAllByRole('listitem');
    const itemLinkLabels = items.map((item) => within(item).getByRole('link').textContent);

    expect(itemLinkLabels).toEqual(FOOTER_LABELS);
  });

  it('gives every link an active state', () => {
    render(<SiteFooter />);

    const links = within(screen.getByRole('navigation', { name: 'Footer' })).getAllByRole('link');

    expect(links).toHaveLength(FOOTER_LABELS.length);
    expect(links.filter((link) => !hasActiveState(link.className))).toHaveLength(0);
  });
});
