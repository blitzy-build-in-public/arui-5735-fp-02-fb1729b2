import type { ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

/** Props of {@link SearchBar}: field identity, landmark name, prefilled query term, class override. */
export type SearchBarProps = {
  /**
   * Input id, caller-supplied because more than one search bar renders on a page: the header's
   * bar sits beside the page's own bar on `/`, `/search` and the 404 route, and a duplicated id
   * would bind each `<label htmlFor>` to the first field and make the aria wiring ambiguous.
   */
  id?: string;
  /**
   * Accessible name of the `role="search"` landmark, caller-supplied so two search landmarks on
   * one page are distinguishable to assistive technology by name rather than by position.
   */
  ariaLabel?: string;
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
 *
 * The field's `Input` carries `flex-1 min-w-0`, which grows its wrapper to fill the row beside the
 * button and still lets it shrink below the input's intrinsic width inside the header's narrow
 * bar. `Input`'s `className` styles that wrapper, not the control, so the control keeps `w-full`.
 *
 * The input id and the landmark's accessible name are caller-supplied (defaulting to the header's
 * `site-search` / `Site search`) because a page can render more than one bar: the header mounts on
 * every page, and the home, search and 404 pages render their own, so each of those passes its own
 * pair. The component calls no hook, which lets it render from Server Components.
 */
export function SearchBar({
  id = 'site-search',
  ariaLabel = 'Site search',
  defaultValue,
  className,
}: SearchBarProps): ReactElement {
  return (
    <form
      action="/search"
      method="get"
      role="search"
      aria-label={ariaLabel}
      className={cn('w-full', className)}
    >
      <div className="flex items-end gap-2">
        <Input
          id={id}
          name="q"
          type="search"
          label="Search handmade crafts"
          labelHidden
          defaultValue={defaultValue ?? ''}
          autoComplete="off"
          className="flex-1 min-w-0"
        />
        <Button type="submit">Search</Button>
      </div>
    </form>
  );
}
