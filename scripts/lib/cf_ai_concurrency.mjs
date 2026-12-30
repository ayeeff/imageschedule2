// scripts/lib/cf_ai_concurrency.mjs
//
// Auto-scaling AIMD concurrency controller for Cloudflare Workers AI
// (e.g. 5,000-cell NYC paid FLUX runs). Starts at a safe initial concurrency,
// ramps up additively on clean 200 OK responses, pauses ramp-up on latency
// spikes, and backs off multiplicatively on 429/5xx/timeout with shared
// cooldown — maximizing throughput with zero quality loss.
//
// Pure module: zero external dependencies, safe for both local and R2-native modes.

export const CF_AI_CONCURRENCY_DEFAULTS = Object.freeze({
  mode: "auto", // "auto" | positive integer
  initialConcurrency: 6,
  minConcurrency: 2,
  maxConcurrency: 32,
  rampSuccesses: 4,
  backoffFactor: 0.6,
  cooldownMs: 1500,
  maxCooldownMs: 60000,
  latencySpikeRatio: 2.2,
});

export function parseRetryAfterMs(headerValue, maxMs = CF_AI_CONCURRENCY_DEFAULTS.maxCooldownMs) {
  if (headerValue == null || headerValue === "") return 0;
  const s = String(headerValue).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const ms = Math.round(Number(s) * 1000);
    return Math.max(0, Math.min(maxMs, ms));
  }
  const ts = Date.parse(s);
  if (Number.isFinite(ts)) {
    const ms = Math.max(0, ts - Date.now());
    return Math.min(maxMs, ms);
  }
  return 0;
}

export function parseCfAiConcurrencyArgs(argv = [], defaults = CF_AI_CONCURRENCY_DEFAULTS) {
  const arg = (name, def) => {
    const i = argv.indexOf("--" + name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
  };
  const rawMode = String(arg("concurrency", defaults.mode)).trim().toLowerCase();
  const maxC = Math.max(1, Math.min(128, parseInt(arg("max-concurrency", String(defaults.maxConcurrency)), 10) || defaults.maxConcurrency));
  const minRaw = parseInt(arg("min-concurrency", String(defaults.minConcurrency)), 10) || defaults.minConcurrency;
  const minC = Math.max(1, Math.min(maxC, minRaw));
  if (rawMode === "auto") {
    return { mode: "auto", minConcurrency: minC, maxConcurrency: maxC, initialConcurrency: Math.max(minC, Math.min(maxC, defaults.initialConcurrency)) };
  }
  const fixed = parseInt(rawMode, 10);
  if (!Number.isFinite(fixed) || fixed < 1) {
    throw new Error("bad --concurrency: " + rawMode + " (use auto or integer >= 1)");
  }
  const clamped = Math.max(1, Math.min(128, fixed));
  return { mode: "fixed", fixedConcurrency: clamped, minConcurrency: clamped, maxConcurrency: clamped, initialConcurrency: clamped };
}

export function createCfAiConcurrencyController(options = {}) {
  const cfg = { ...CF_AI_CONCURRENCY_DEFAULTS, ...options };
  const nowFn = typeof cfg.now === "function" ? cfg.now : () => Date.now();
  const isAuto = cfg.mode === "auto";
  const maxC = Math.max(1, Math.round(cfg.maxConcurrency));
  const minC = Math.max(1, Math.min(maxC, Math.round(cfg.minConcurrency)));
  let currentLimit = isAuto
    ? Math.max(minC, Math.min(maxC, Math.round(cfg.initialConcurrency)))
    : Math.max(1, Math.round(cfg.fixedConcurrency || cfg.initialConcurrency));

  let inFlight = 0;
  let cooldownUntil = 0;
  let consecutiveSuccesses = 0;
  let baselineLatencyMs = null;
  let ewmaLatencyMs = null;
  let peakLimit = currentLimit;
  let minObservedLimit = currentLimit;
  let totalDispatched = 0;
  let totalSuccesses = 0;
  let totalRateLimits = 0;
  let totalFailures = 0;
  let scaleUps = 0;
  let scaleDowns = 0;
  const waiters = [];
  let cooldownTimer = null;

  const notify = () => {
    while (waiters.length > 0) {
      const now = nowFn();
      if (inFlight >= currentLimit || now < cooldownUntil) {
        if (now < cooldownUntil && !cooldownTimer) {
          const delay = Math.max(5, cooldownUntil - now);
          cooldownTimer = setTimeout(() => {
            cooldownTimer = null;
            notify();
          }, delay);
          if (cooldownTimer.unref) cooldownTimer.unref();
        }
        break;
      }
      const w = waiters.shift();
      w();
    }
  };

  async function acquire() {
    while (inFlight >= currentLimit || nowFn() < cooldownUntil) {
      await new Promise((resolve) => {
        waiters.push(resolve);
        const now = nowFn();
        if (now < cooldownUntil && !cooldownTimer) {
          const delay = Math.max(5, cooldownUntil - now);
          cooldownTimer = setTimeout(() => {
            cooldownTimer = null;
            notify();
          }, delay);
          if (cooldownTimer.unref) cooldownTimer.unref();
        }
      });
    }
    inFlight++;
    totalDispatched++;
    let released = false;
    return {
      limitAtAcquire: currentLimit,
      release() {
        if (released) return;
        released = true;
        inFlight = Math.max(0, inFlight - 1);
        notify();
      },
    };
  }

  function recordSuccess(latencyMs = 0) {
    totalSuccesses++;
    const lat = Math.max(0, Number(latencyMs) || 0);
    if (lat > 0) {
      ewmaLatencyMs = ewmaLatencyMs === null ? lat : ewmaLatencyMs * 0.75 + lat * 0.25;
      baselineLatencyMs = baselineLatencyMs === null ? lat : Math.min(baselineLatencyMs * 0.98 + lat * 0.02, ewmaLatencyMs);
    }
    if (!isAuto) return currentLimit;
    consecutiveSuccesses++;
    const latencyHealthy = baselineLatencyMs === null || ewmaLatencyMs === null || ewmaLatencyMs <= baselineLatencyMs * cfg.latencySpikeRatio;
    if (consecutiveSuccesses >= cfg.rampSuccesses && latencyHealthy && currentLimit < maxC) {
      currentLimit++;
      if (currentLimit > peakLimit) peakLimit = currentLimit;
      scaleUps++;
      consecutiveSuccesses = 0;
      notify();
    }
    return currentLimit;
  }

  function recordRateLimit({ retryAfterMs = 0 } = {}) {
    totalRateLimits++;
    consecutiveSuccesses = 0;
    const waitMs = Math.max(cfg.cooldownMs, Math.min(cfg.maxCooldownMs, Number(retryAfterMs) || 0));
    cooldownUntil = Math.max(cooldownUntil, nowFn() + waitMs);
    if (isAuto && currentLimit > minC) {
      const next = Math.max(minC, Math.floor(currentLimit * cfg.backoffFactor));
      if (next < currentLimit) {
        currentLimit = next;
        if (currentLimit < minObservedLimit) minObservedLimit = currentLimit;
        scaleDowns++;
      }
    }
    return currentLimit;
  }

  function recordFailure() {
    totalFailures++;
    consecutiveSuccesses = 0;
  }

  function stats() {
    return {
      mode: isAuto ? "auto" : "fixed",
      initialConcurrency: isAuto ? Math.max(minC, Math.min(maxC, Math.round(cfg.initialConcurrency))) : currentLimit,
      minConcurrency: isAuto ? minC : currentLimit,
      maxConcurrency: isAuto ? maxC : currentLimit,
      currentLimit,
      inFlight,
      peakLimit,
      minObservedLimit,
      totalDispatched,
      totalSuccesses,
      totalRateLimits,
      totalFailures,
      scaleUps,
      scaleDowns,
      ewmaLatencyMs: ewmaLatencyMs !== null ? Math.round(ewmaLatencyMs) : null,
      baselineLatencyMs: baselineLatencyMs !== null ? Math.round(baselineLatencyMs) : null,
    };
  }

  return {
    acquire,
    recordSuccess,
    recordRateLimit,
    recordFailure,
    stats,
    get limit() { return currentLimit; },
    get inFlight() { return inFlight; },
  };
}

export async function runWithCfAiConcurrency({ items = [], controller, worker }) {
  if (!controller) throw new Error("cf_ai_concurrency: controller required");
  if (typeof worker !== "function") throw new Error("cf_ai_concurrency: worker function required");
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const results = new Array(list.length);
  let nextIdx = 0;
  const maxPool = Math.max(1, Math.min(list.length, controller.stats().maxConcurrency || 32));
  const runners = [];
  for (let w = 0; w < maxPool; w++) {
    runners.push((async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= list.length) break;
        results[idx] = await worker(list[idx], idx, controller);
      }
    })());
  }
  await Promise.all(runners);
  return results;
}
