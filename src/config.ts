/** Runtime settings, read once from the environment (and `.env` via `node --env-file-if-exists`). */
export interface AppConfig {
  anthropicApiKey: string;
  /** Messages API base URL, e.g. a proxy such as https://api.shopaikey.com. */
  anthropicBaseUrl: string;
  model: string;
  crmUrl: string;
  port: number;
  maxSessions: number;
  sessionIdleMs: number;
  /** Empty string means no code is required to start a session. */
  accessCode: string;
  tracesDir: string;
}

export class ConfigError extends Error {}

const DEFAULTS = {
  anthropicBaseUrl: 'https://api.anthropic.com',
  model: 'claude-haiku-5-5',
  crmUrl: 'https://demo.us.espocrm.com/',
  port: 7860,
  maxSessions: 3,
  sessionIdleMinutes: 10,
  tracesDir: 'traces',
} as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const anthropicApiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!anthropicApiKey) {
    throw new ConfigError('ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.');
  }
  const crmUrl = requireUrl('CRM_URL', env.CRM_URL?.trim() || DEFAULTS.crmUrl);
  const anthropicBaseUrl = requireUrl('ANTHROPIC_API_BASE', env.ANTHROPIC_API_BASE?.trim() || DEFAULTS.anthropicBaseUrl);
  return {
    anthropicApiKey,
    anthropicBaseUrl: anthropicBaseUrl.replace(/\/+$/, ''),
    model: env.ANTHROPIC_MODEL?.trim() || DEFAULTS.model,
    crmUrl: crmUrl.endsWith('/') ? crmUrl : `${crmUrl}/`,
    port: positiveInt('PORT', env.PORT, DEFAULTS.port),
    maxSessions: positiveInt('MAX_SESSIONS', env.MAX_SESSIONS, DEFAULTS.maxSessions),
    sessionIdleMs: positiveInt('SESSION_IDLE_MINUTES', env.SESSION_IDLE_MINUTES, DEFAULTS.sessionIdleMinutes) * 60_000,
    accessCode: env.ACCESS_CODE?.trim() ?? '',
    tracesDir: env.TRACES_DIR?.trim() || DEFAULTS.tracesDir,
  };
}

function requireUrl(name: string, value: string): string {
  try {
    new URL(value);
    return value;
  } catch {
    throw new ConfigError(`${name} is not a valid URL: ${value}`);
  }
}

function positiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new ConfigError(`${name} must be a positive integer, got "${raw}".`);
  return n;
}
