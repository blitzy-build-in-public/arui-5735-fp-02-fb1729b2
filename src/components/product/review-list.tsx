import { StarRating } from '@/components/ui/star-rating';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

/** Props of `ReviewList`: the reviews to render, in the order the caller loaded them. */
export type ReviewListProps = {
  reviews: {
    id: string;
    rating: number;
    title?: string | null;
    body: string;
    authorName: string;
    createdAt: string | Date;
  }[];
  className?: string;
};

/**
 * Renders a product's public reviews as a card per review, or the shared empty state when there are
 * none.
 *
 * Purely presentational: the page loads the reviews and owns pagination, so this component neither
 * fetches nor pages. Review bodies are buyer-typed plain text rendered with `whitespace-pre-line`
 * so their line breaks survive — never HTML, which is why no markup is stored or injected. Each
 * review opens with the display-mode `StarRating`, whose `role="img"` label carries the rating as
 * text.
 */
export function ReviewList({ reviews, className }: ReviewListProps) {
  if (reviews.length === 0) {
    return (
      <EmptyState
        className={className}
        title="No reviews yet"
        description="Reviews come from buyers after delivery."
      />
    );
  }

  return (
    <ul className={cn('space-y-4', className)}>
      {reviews.map((review) => (
        <li key={review.id} className="rounded-lg border border-border bg-surface p-4">
          <StarRating value={review.rating} />
          {review.title ? <h3 className="mt-2 font-medium text-text">{review.title}</h3> : null}
          <p className="mt-2 whitespace-pre-line text-text">{review.body}</p>
          <p className="mt-2 text-sm text-text-muted">
            {review.authorName} · {formatDate(review.createdAt)}
          </p>
        </li>
      ))}
    </ul>
  );
}
