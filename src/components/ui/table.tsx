import { forwardRef } from 'react';
import type {
  HTMLAttributes,
  TableHTMLAttributes,
  TdHTMLAttributes,
  ThHTMLAttributes,
} from 'react';

import { cn } from '@/lib/cn';

export type TableProps = {
  scrollLabel?: string;
  className?: string;
} & TableHTMLAttributes<HTMLTableElement>;
export type THeadProps = { className?: string } & HTMLAttributes<HTMLTableSectionElement>;
export type TBodyProps = { className?: string } & HTMLAttributes<HTMLTableSectionElement>;
export type TrProps = { className?: string } & HTMLAttributes<HTMLTableRowElement>;
export type ThProps = { className?: string } & ThHTMLAttributes<HTMLTableCellElement>;
export type TdProps = { className?: string } & TdHTMLAttributes<HTMLTableCellElement>;

/**
 * Renders a semantic `<table>` inside a fixed horizontal scroll container, merging a caller's
 * `className` onto the table element rather than the wrapper.
 *
 * The wrapper is a focusable, labelled horizontal scroll region, so off-screen columns are
 * reachable by keyboard; `scrollLabel` names it, defaulting to the table's own `aria-label` when
 * present and otherwise to "Scrollable table".
 *
 * These are thin wrappers over the native table elements — paging, sorting and filtering belong to
 * the server query and the page's `Pagination`, so no client-side grid logic, state or data
 * handling belongs here.
 */
export const Table = forwardRef<HTMLTableElement, TableProps>(function Table(
  { className, children, scrollLabel, ...rest },
  ref,
) {
  const regionLabel = scrollLabel ?? rest['aria-label'] ?? 'Scrollable table';

  return (
    <div role="region" aria-label={regionLabel} tabIndex={0} className="overflow-x-auto">
      <table
        ref={ref}
        className={cn('w-full border-collapse text-left text-sm', className)}
        {...rest}
      >
        {children}
      </table>
    </div>
  );
});
Table.displayName = 'Table';

/** Renders the table's header section with a strong bottom border and muted text colour. */
export const THead = forwardRef<HTMLTableSectionElement, THeadProps>(function THead(
  { className, children, ...rest },
  ref,
) {
  return (
    <thead
      ref={ref}
      className={cn('border-b border-border-strong text-text-muted', className)}
      {...rest}
    >
      {children}
    </thead>
  );
});
THead.displayName = 'THead';

/** Renders the table's body section with dividers between its rows. */
export const TBody = forwardRef<HTMLTableSectionElement, TBodyProps>(function TBody(
  { className, children, ...rest },
  ref,
) {
  return (
    <tbody ref={ref} className={cn('divide-y divide-border', className)} {...rest}>
      {children}
    </tbody>
  );
});
TBody.displayName = 'TBody';

/** Renders a table row with a muted hover background. */
export const Tr = forwardRef<HTMLTableRowElement, TrProps>(function Tr(
  { className, children, ...rest },
  ref,
) {
  return (
    <tr ref={ref} className={cn('hover:bg-surface-muted', className)} {...rest}>
      {children}
    </tr>
  );
});
Tr.displayName = 'Tr';

/** Renders a column header cell, defaulting `scope` to "col" so every header names its column. */
export const Th = forwardRef<HTMLTableCellElement, ThProps>(function Th(
  { className, scope, children, ...rest },
  ref,
) {
  return (
    <th
      ref={ref}
      scope={scope ?? 'col'}
      className={cn('px-3 py-2 font-medium', className)}
      {...rest}
    >
      {children}
    </th>
  );
});
Th.displayName = 'Th';

/** Renders a table data cell, aligned to the top of its row in the body text colour. */
export const Td = forwardRef<HTMLTableCellElement, TdProps>(function Td(
  { className, children, ...rest },
  ref,
) {
  return (
    <td
      ref={ref}
      className={cn('px-3 py-2 align-top text-text', className)}
      {...rest}
    >
      {children}
    </td>
  );
});
Td.displayName = 'Td';
