export const ALLOWED_ENVIRONMENTS = ['local', 'dev', 'stg', 'prod'] as const;
export type AppEnvironment = (typeof ALLOWED_ENVIRONMENTS)[number];

/**
 * Resolves and validates the current application environment from runtime
 * config (`window.__APP_CONFIG__.APP_ENV`) or build-time fallback
 * (`NEXT_PUBLIC_APP_ENV`), defaulting to `'local'`.
 */
export function getAppEnvironment(): AppEnvironment {
  const rawEnv =
    (typeof window !== 'undefined' && window.__APP_CONFIG__?.APP_ENV) ||
    process.env.NEXT_PUBLIC_APP_ENV ||
    'local';

  if (!ALLOWED_ENVIRONMENTS.includes(rawEnv as AppEnvironment)) {
    throw new Error(
      `Invalid APP_ENV: '${rawEnv}'. Accepted values are: ${ALLOWED_ENVIRONMENTS.join(', ')}.`
    );
  }

  return rawEnv as AppEnvironment;
}

/**
 * Returns true when running in a non-release development environment (`local` or `dev`).
 */
export function isDevEnvironment(): boolean {
  const env = getAppEnvironment();
  return env === 'local' || env === 'dev';
}
