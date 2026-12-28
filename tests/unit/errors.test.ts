import { describe, expect, it } from 'vitest';

import {
  DomainError,
  OwnershipError,
  PaymentError,
  StockConflictError,
  UploadValidationError,
  type DomainErrorCode,
} from '@/lib/errors';

/** The constructor shape every built-in subclass shares. */
type DomainErrorConstructor =
  | typeof StockConflictError
  | typeof OwnershipError
  | typeof PaymentError
  | typeof UploadValidationError;

/** The built-in subclasses with their documented code and default user-facing message. */
const BUILT_IN_ERRORS: Array<[string, DomainErrorConstructor, DomainErrorCode, string]> = [
  [
    'StockConflictError',
    StockConflictError,
    'STOCK_CONFLICT',
    'The requested quantity is no longer available.',
  ],
  [
    'OwnershipError',
    OwnershipError,
    'OWNERSHIP_DENIED',
    'You do not have access to this resource.',
  ],
  [
    'PaymentError',
    PaymentError,
    'PAYMENT_FAILED',
    'The payment could not be completed. Please try again.',
  ],
  [
    'UploadValidationError',
    UploadValidationError,
    'UPLOAD_VALIDATION_FAILED',
    'This file is not accepted. Please upload a valid image.',
  ],
];

describe('DomainError', () => {
  it('carries its code, its message and the name of the class that was built', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('DomainError');
    expect(error.code).toBe('CUSTOM_CODE');
    expect(error.message).toBe('Something the user can act on.');
  });

  it('serializes to the code and the message only', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(error.toJSON()).toEqual({
      code: 'CUSTOM_CODE',
      message: 'Something the user can act on.',
    });
    expect(Object.keys(error.toJSON())).toEqual(['code', 'message']);
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'CUSTOM_CODE',
      message: 'Something the user can act on.',
    });
  });

  it('adds no cause property when none is supplied', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(Object.hasOwn(error, 'cause')).toBe(false);
    expect('cause' in error).toBe(false);
  });

  it('keeps a cause off the enumerable surface so it never reaches a log line', () => {
    const cause = new Error('provider payload with raw failure detail');
    const error = new DomainError('CUSTOM_CODE', 'User-facing sentence.', { cause });

    expect(error.cause).toBe(cause);
    const descriptor = Object.getOwnPropertyDescriptor(error, 'cause');
    expect(descriptor?.value).toBe(cause);
    expect(descriptor?.enumerable).toBe(false);
    expect(Object.keys(error)).not.toContain('cause');
    expect(Object.keys({ ...error })).not.toContain('cause');
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'CUSTOM_CODE',
      message: 'User-facing sentence.',
    });
    expect(JSON.stringify(error)).not.toContain('raw failure detail');
  });

  it('names a caller-defined subclass after the class that was constructed', () => {
    class RefundError extends DomainError {
      constructor(message = 'The refund could not be completed.') {
        super('REFUND_FAILED', message);
      }
    }

    const error = new RefundError();

    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(RefundError);
    expect(error.name).toBe('RefundError');
    expect(error.code).toBe('REFUND_FAILED');
    expect(error.message).toBe('The refund could not be completed.');
  });
});

describe('built-in domain errors', () => {
  it.each(BUILT_IN_ERRORS)(
    '%s is a DomainError carrying code %s and a user-facing default message',
    (name, ErrorClass, expectedCode, expectedMessage) => {
      const error = new ErrorClass();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(error.name).toBe(name);
      expect(error.code).toBe(expectedCode);
      expect(error.message).toBe(expectedMessage);
      expect(error.toJSON()).toEqual({ code: expectedCode, message: expectedMessage });
    },
  );

  it.each(BUILT_IN_ERRORS)(
    '%s keeps its code and class name when given a specific message',
    (name, ErrorClass, expectedCode) => {
      const error = new ErrorClass('Only 2 of this variant are left.');

      expect(error.name).toBe(name);
      expect(error.code).toBe(expectedCode);
      expect(error.message).toBe('Only 2 of this variant are left.');
    },
  );

  it('uses the four documented codes, one per built-in subclass', () => {
    const documented: DomainErrorCode[] = [
      'STOCK_CONFLICT',
      'OWNERSHIP_DENIED',
      'PAYMENT_FAILED',
      'UPLOAD_VALIDATION_FAILED',
    ];
    const builtInCodes = BUILT_IN_ERRORS.map(([, ErrorClass]) => new ErrorClass().code);

    expect(builtInCodes).toHaveLength(documented.length);
    expect(new Set(builtInCodes)).toEqual(new Set(documented));
  });

  it('propagates a cause through a subclass without making it enumerable', () => {
    const cause = new Error('card_declined');
    const error = new PaymentError(undefined, { cause });

    expect(error.message).toBe('The payment could not be completed. Please try again.');
    expect(error.code).toBe('PAYMENT_FAILED');
    expect(error.cause).toBe(cause);
    expect(Object.hasOwn(error, 'cause')).toBe(true);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('card_declined');
  });
});
