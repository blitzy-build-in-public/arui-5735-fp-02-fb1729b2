import type { ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

/** Props of {@link SearchBar}: the prefilled query term and a form class override merged last. */
export type SearchBarProps = {
  /** Current query term, prefilled from the `q` search param on the results page. */
  defaultValue?: string;
  /** Caller class list for the form element, appended last so it can override layout utilities. */
  className?: string;
};

/**
 * Site-wide search form that submits q to /search as a plain GET request.
 *
 * A native form submission keeps search working without JavaScript and puts the query in the URL,
 * so a result set is shareable and pageable. The label is rendered for assistive technology only
 * (`labelHidden`), which names the field without adding visual clutter beside the compact control.
 */
export function SearchBar({ defaultValue, className }: SearchBarProps): ReactElement {
  return (
    <form action="/search" method="get" role="search" className={cn('w-full', className)}>
      <div className="flex items-end gap-2">
        <Input
          id="site-search"
          name="q"
          type="search"
          label="Search handmade crafts"
          labelHidden
          defaultValue={defaultValue ?? ''}
          autoComplete="off"
        />
        <Button type="submit">Search</Button>
      </div>
    </form>
  );
}
