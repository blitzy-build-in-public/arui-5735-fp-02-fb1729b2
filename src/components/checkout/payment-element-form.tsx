'use client';

import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useRouter } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export type PaymentElementFormProps = {
  clientSecret: string;
  orderId: string;
  publishableKey: string;
  className?: string;
};

type PaymentElementFormInnerProps = { orderId: string };

function PaymentElementFormInner({ orderId }: PaymentElementFormInnerProps): JSX.Element {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!stripe || !elements || isSubmitting) return;
    setErrorMessage(null);
    setIsSubmitting(true);
    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/checkout/success?orderId=${orderId}`,
      },
      redirect: 'if_required',
    });
    if (error) {
      setErrorMessage(error.message || 'Your payment could not be completed. Please try again.');
      setIsSubmitting(false);
      return;
    }
    router.push(`/checkout/success?orderId=${orderId}`);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <PaymentElement />
      {errorMessage ? <Alert tone="danger">{errorMessage}</Alert> : null}
      <Button type="submit" isLoading={isSubmitting} disabled={!stripe || !elements || isSubmitting}>
        Pay now
      </Button>
    </form>
  );
}

/** Renders the Stripe Payment Element and confirms the order's PaymentIntent. */
export function PaymentElementForm({
  clientSecret,
  orderId,
  publishableKey,
  className,
}: PaymentElementFormProps): JSX.Element {
  const stripePromise = useMemo(() => loadStripe(publishableKey), [publishableKey]);
  return (
    <div className={cn('w-full', className)}>
      <Elements stripe={stripePromise} options={{ clientSecret }}>
        <PaymentElementFormInner orderId={orderId} />
      </Elements>
    </div>
  );
}
