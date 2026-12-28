import { forwardRef } from 'react';
import type { ElementType, ForwardedRef, HTMLAttributes, ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

export type CardProps = {
  as?: ElementType;
  children?: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLElement>;

/** Heading level a card title renders at, independent of the title's text size. */
export type CardHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type CardHeaderProps = {
  title?: ReactNode;
  headingLevel?: CardHeadingLevel;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
};

/** Static tag map: a lookup keeps the rendered tag a known element type under strict indexing. */
const headingTags: Record<CardHeadingLevel, 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'> = {
  1: 'h1',
  2: 'h2',
  3: 'h3',
  4: 'h4',
  5: 'h5',
  6: 'h6',
};

export type CardBodyProps = {
  children?: ReactNode;
  className?: string;
};

export type CardFooterProps = {
  children?: ReactNode;
  className?: string;
};

/** Props a dynamically chosen card element must accept, including the forwarded ref. */
type CardTagProps = HTMLAttributes<HTMLElement> & {
  ref?: ForwardedRef<HTMLElement>;
  className?: string;
};

/**
 * The layout primitive for every panel, form and metric tile of the product: a bordered surface
 * container whose rendered element `as` selects (`div` by default; `article`, `section` or `form`
 * where the content calls for it).
 */
export const Card = forwardRef<HTMLElement, CardProps>(function Card(
  { as: Component = 'div', children, className, ...rest },
  ref,
): ReactElement {
  const Tag = Component as ElementType<CardTagProps>;

  return (
    <Tag
      ref={ref}
      className={cn('rounded-lg border border-border bg-surface shadow-sm', className)}
      {...rest}
    >
      {children}
    </Tag>
  );
});

Card.displayName = 'Card';

/**
 * Card header row: an optional title rendered at `headingLevel` (`h2` by default, so a card can
 * sit at its place in the page's heading outline without its text size changing), extra content
 * beneath it and a right-aligned action.
 */
export function CardHeader({
  title,
  headingLevel = 2,
  action,
  children,
  className,
}: CardHeaderProps): ReactElement {
  const TitleHeading = headingTags[headingLevel];

  return (
    <div
      className={cn(
        'flex items-start justify-between gap-4 border-b border-border px-4 py-3',
        className,
      )}
    >
      <div className="min-w-0">
        {title ? (
          <TitleHeading className="text-lg font-medium text-text">{title}</TitleHeading>
        ) : null}
        {children}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** Card body: the padded content region between the header and the footer. */
export function CardBody({ children, className }: CardBodyProps): ReactElement {
  return <div className={cn('p-4', className)}>{children}</div>;
}

/** Card footer: the bottom action row separated from the body by a top border. */
export function CardFooter({ children, className }: CardFooterProps): ReactElement {
  return (
    <div
      className={cn(
        'flex items-center gap-2 border-t border-border px-4 py-3',
        className,
      )}
    >
      {children}
    </div>
  );
}
