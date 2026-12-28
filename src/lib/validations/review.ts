import { z } from 'zod';

/**
 * Trims an optional text field and treats an empty string as absent, so the
 * review service stores `null` instead of a blank title.
 */
const optionalTrimmedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : v));

/**
 * Input contract for a review written against one purchased order item;
 * `.strict()` rejects unknown keys, so no card-shaped field can be submitted.
 */
export const reviewSchema = z
  .object({
    orderItemId: z.string().min(1),
    rating: z.coerce
      .number()
      .int()
      .min(1, 'Choose a rating from 1 to 5')
      .max(5, 'Choose a rating from 1 to 5'),
    title: optionalTrimmedText(120),
    body: z.string().trim().min(10, 'Write at least 10 characters').max(2000),
  })
  .strict();

export type ReviewInput = z.infer<typeof reviewSchema>;
