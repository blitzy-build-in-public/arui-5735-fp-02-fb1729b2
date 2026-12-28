import { forwardRef } from 'react';
import type { ElementType, ForwardedRef, HTMLAttributes, ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

export type CardProps = {
  as?: ElementType;
  children?: ReactNode;
  className?: string;
} & HTMLAttributes<HTMLElement>;

export type CardHeaderProps = {
  title?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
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

/** Card header row: an optional `h2` title, extra content beneath it and a right-aligned action. */
export function CardHeader({ title, action, children, className }: CardHeaderProps): ReactElement {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-4 border-b border-border px-4 py-3',
        className,
      )}
    >
      <div className="min-w-0">
        {title ? <h2 className="text-lg font-medium text-text">{title}</h2> : null}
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
