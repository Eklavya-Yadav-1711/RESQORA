const DEFAULT_ERROR_MESSAGE = 'Something went wrong. Please try again.';

export function safeErrorMessage(_error, fallback = DEFAULT_ERROR_MESSAGE) {
  return fallback;
}
