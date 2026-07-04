/**
 * Form Validators
 * Validation functions for form inputs
 */

/**
 * Validate a positive number
 */
export function validatePositiveNumber(value: string): string | null {
  const num = parseFloat(value);
  if (isNaN(num)) {
    return 'Must be a valid number';
  }
  if (num <= 0) {
    return 'Must be greater than 0';
  }
  return null;
}

/**
 * Validate a non-negative number
 */
export function validateNonNegativeNumber(value: string): string | null {
  const num = parseFloat(value);
  if (isNaN(num)) {
    return 'Must be a valid number';
  }
  if (num < 0) {
    return 'Must be 0 or greater';
  }
  return null;
}

/**
 * Validate a number in range
 */
export function validateRange(value: string, min: number, max: number): string | null {
  const num = parseFloat(value);
  if (isNaN(num)) {
    return 'Must be a valid number';
  }
  if (num < min || num > max) {
    return `Must be between ${min} and ${max}`;
  }
  return null;
}

/**
 * Validate required field
 */
export function validateRequired(value: string): string | null {
  if (!value || value.trim() === '') {
    return 'This field is required';
  }
  return null;
}

/**
 * Validate SOL quantity
 */
export function validateSOLQuantity(value: string): string | null {
  const error = validatePositiveNumber(value);
  if (error) return error;

  const num = parseFloat(value);
  if (num > 1000000) {
    return 'SOL quantity seems unusually large';
  }
  return null;
}

/**
 * Validate USDC amount
 */
export function validateUSDCAmount(value: string): string | null {
  const error = validatePositiveNumber(value);
  if (error) return error;

  const num = parseFloat(value);
  if (num > 10000000) {
    return 'USDC amount seems unusually large';
  }
  return null;
}

/**
 * Validate percentage (0-100)
 */
export function validatePercentage(value: string): string | null {
  return validateRange(value, 0, 100);
}

/**
 * Validate weight (can be any positive number for algorithm weights)
 */
export function validateWeight(value: string): string | null {
  return validateNonNegativeNumber(value);
}
