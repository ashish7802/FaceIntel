export type CircuitState = 'closed' | 'open' | 'half_open';

export interface ProviderHealthSnapshot {
  providerId: string;
  circuitState: CircuitState;
  consecutiveFailures: number;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  cooldownUntil: string | null;
}

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 60_000;

const healthMap = new Map<
  string,
  {
    consecutiveFailures: number;
    lastError: string | null;
    lastSuccessAt: number | null;
    lastFailureAt: number | null;
    openUntilMs: number | null;
  }
>();

function getOrInit(providerId: string) {
  let state = healthMap.get(providerId);
  if (!state) {
    state = {
      consecutiveFailures: 0,
      lastError: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      openUntilMs: null,
    };
    healthMap.set(providerId, state);
  }
  return state;
}

export function canCallProvider(providerId: string, nowMs = Date.now()): {
  allowed: boolean;
  circuitState: CircuitState;
} {
  const s = getOrInit(providerId);
  if (s.openUntilMs !== null) {
    if (nowMs < s.openUntilMs) {
      return { allowed: false, circuitState: 'open' };
    }
    return { allowed: true, circuitState: 'half_open' };
  }
  return { allowed: true, circuitState: 'closed' };
}

export function recordProviderSuccess(providerId: string, nowMs = Date.now()): void {
  const s = getOrInit(providerId);
  s.consecutiveFailures = 0;
  s.lastError = null;
  s.lastSuccessAt = nowMs;
  s.openUntilMs = null;
}

export function recordProviderFailure(providerId: string, errorMessage: string, nowMs = Date.now()): void {
  const s = getOrInit(providerId);
  s.consecutiveFailures += 1;
  s.lastError = errorMessage;
  s.lastFailureAt = nowMs;
  if (s.consecutiveFailures >= FAILURE_THRESHOLD) {
    s.openUntilMs = nowMs + COOLDOWN_MS;
  }
}

export function getProviderHealthSnapshot(providerId: string, nowMs = Date.now()): ProviderHealthSnapshot {
  const s = getOrInit(providerId);
  const { circuitState } = canCallProvider(providerId, nowMs);
  return {
    providerId,
    circuitState,
    consecutiveFailures: s.consecutiveFailures,
    lastError: s.lastError,
    lastSuccessAt: s.lastSuccessAt ? new Date(s.lastSuccessAt).toISOString() : null,
    lastFailureAt: s.lastFailureAt ? new Date(s.lastFailureAt).toISOString() : null,
    cooldownUntil: s.openUntilMs && nowMs < s.openUntilMs ? new Date(s.openUntilMs).toISOString() : null,
  };
}

export function resetProviderHealthForTests(): void {
  healthMap.clear();
}
