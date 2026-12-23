/**
 * 直播页 SSR（https://live.douyin.com/{roomId}）独立限频与冷却
 *
 * 直播页 HTML/SSR 路径比 Web API 更重，也更容易触发验证码：
 *  - 全局最小间隔：默认 1 次 / 2 秒（DOUYIN_SSR_MIN_INTERVAL_MS）
 *  - 单房间最小间隔：默认 10 分钟（DOUYIN_SSR_ROOM_INTERVAL_MS）
 *  - 并发：默认最多 1 个（DOUYIN_SSR_MAX_CONCURRENCY）
 *  - SSR 通道命中验证码/HTML 风控时独立冷却 5 → 15 → 30 分钟（DOUYIN_SSR_COOLDOWN_* 可选）
 *  - 节点处于风控冷却时直接跳过 SSR
 *
 * 采用“立即拒绝”而非排队等待，避免大量房间同时降级到 SSR 时把请求堆积成雪崩；
 * 被拒绝时由降级链继续尝试 mobile / userHTML / CDP 或等待下一轮。
 */
import { isNodeCooledDown } from "./nodeGuard.js";
import { classifyRiskError, summarizeErrorMessage, type RiskType } from "./riskControl.js";

function envNumber(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

const SSR_MIN_INTERVAL_MS = envNumber("DOUYIN_SSR_MIN_INTERVAL_MS", 2000, 0);
const SSR_ROOM_INTERVAL_MS = envNumber("DOUYIN_SSR_ROOM_INTERVAL_MS", 10 * 60e3, 0);
const SSR_MAX_CONCURRENCY = envNumber("DOUYIN_SSR_MAX_CONCURRENCY", 1, 1);
const SSR_COOLDOWN_LADDER_MS = [
  envNumber("DOUYIN_SSR_COOLDOWN_1_MS", 5 * 60e3, 0),
  envNumber("DOUYIN_SSR_COOLDOWN_2_MS", 15 * 60e3, 0),
  envNumber("DOUYIN_SSR_COOLDOWN_3_MS", 30 * 60e3, 0),
];
const ROOM_MAP_LIMIT = 5000;

interface SsrGuardState {
  active: number;
  lastGlobalAt: number;
  cooldownUntil: number;
  riskLevel: number;
  lastRiskAt: number;
  lastRiskType?: RiskType;
  lastError?: string;
}

const state: SsrGuardState = {
  active: 0,
  lastGlobalAt: 0,
  cooldownUntil: 0,
  riskLevel: 0,
  lastRiskAt: 0,
};

const metrics = {
  totalCalls: 0,
  successCalls: 0,
  failedCalls: 0,
  riskCount: 0,
  skippedRateLimited: 0,
  skippedNodeCooldown: 0,
  lastCallAt: 0,
  lastSuccessAt: 0,
};

const roomLastAt = new Map<string, number>();

export interface SsrSlot {
  allowed: boolean;
  reason?: string;
  retryAfterMs?: number;
  release?: () => void;
}

function remainingSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

/** 尝试获取一次 SSR 调用名额；不允许时直接返回原因，由调用方继续降级 */
export function tryAcquireSsrSlot(roomKey: string): SsrSlot {
  const now = Date.now();
  if (isNodeCooledDown()) {
    metrics.skippedNodeCooldown++;
    return { allowed: false, reason: "节点风控冷却中，跳过直播页 SSR 探测" };
  }
  if (state.cooldownUntil > now) {
    const remain = state.cooldownUntil - now;
    metrics.skippedRateLimited++;
    return {
      allowed: false,
      reason: `直播页 SSR 通道冷却中，剩余 ${remainingSeconds(remain)}s`,
      retryAfterMs: remain,
    };
  }
  const lastRoom = roomLastAt.get(roomKey);
  if (lastRoom && SSR_ROOM_INTERVAL_MS > 0 && now - lastRoom < SSR_ROOM_INTERVAL_MS) {
    const remain = SSR_ROOM_INTERVAL_MS - (now - lastRoom);
    metrics.skippedRateLimited++;
    return {
      allowed: false,
      reason: `直播页 SSR 单房间间隔限制（剩余 ${remainingSeconds(remain)}s）`,
      retryAfterMs: remain,
    };
  }
  if (state.active >= SSR_MAX_CONCURRENCY) {
    metrics.skippedRateLimited++;
    return { allowed: false, reason: "直播页 SSR 并发已满，稍后重试" };
  }
  if (SSR_MIN_INTERVAL_MS > 0 && state.lastGlobalAt > 0 && now - state.lastGlobalAt < SSR_MIN_INTERVAL_MS) {
    const remain = SSR_MIN_INTERVAL_MS - (now - state.lastGlobalAt);
    metrics.skippedRateLimited++;
    return {
      allowed: false,
      reason: `直播页 SSR 全局频率限制（剩余 ${remainingSeconds(remain)}s）`,
      retryAfterMs: remain,
    };
  }

  state.active++;
  state.lastGlobalAt = now;
  roomLastAt.set(roomKey, now);
  if (roomLastAt.size > ROOM_MAP_LIMIT) {
    const cutoff = now - Math.max(SSR_ROOM_INTERVAL_MS, 60 * 60e3);
    for (const [key, at] of roomLastAt) {
      if (at < cutoff) roomLastAt.delete(key);
      if (roomLastAt.size <= ROOM_MAP_LIMIT * 0.8) break;
    }
  }
  metrics.totalCalls++;
  metrics.lastCallAt = now;

  let released = false;
  return {
    allowed: true,
    release: () => {
      if (released) return;
      released = true;
      state.active = Math.max(0, state.active - 1);
    },
  };
}

export function reportSsrSuccess(): void {
  const now = Date.now();
  metrics.successCalls++;
  metrics.lastSuccessAt = now;
  state.riskLevel = 0;
  state.cooldownUntil = 0;
  state.lastError = undefined;
  state.lastRiskType = undefined;
}

/**
 * 记录一次 SSR 请求/解析失败。
 * 只有验证码 / HTML 风控 / 403 / 429 / 444 等明确风控才冷却 SSR 通道；
 * 空响应、网络错误、JSON/HTML 结构异常只计数，不延长通道冷却。
 */
export function reportSsrFailure(error: unknown): void {
  const now = Date.now();
  metrics.failedCalls++;
  const type = classifyRiskError(error);
  state.lastError = summarizeErrorMessage(error);
  if (!type || type === "empty") return;

  metrics.riskCount++;
  state.lastRiskType = type;
  state.lastRiskAt = now;
  state.riskLevel = Math.min(state.riskLevel + 1, SSR_COOLDOWN_LADDER_MS.length);
  const delay = SSR_COOLDOWN_LADDER_MS[Math.min(state.riskLevel - 1, SSR_COOLDOWN_LADDER_MS.length - 1)];
  state.cooldownUntil = now + delay;
  console.warn(
    `[DouYin][SSR 通道] 命中 ${type}，暂停直播页 SSR ${Math.round(delay / 1000)}s（第 ${state.riskLevel} 级）：${state.lastError}`,
  );
}

export function getSsrGuardStatus() {
  const now = Date.now();
  return {
    config: {
      minIntervalMs: SSR_MIN_INTERVAL_MS,
      roomIntervalMs: SSR_ROOM_INTERVAL_MS,
      maxConcurrency: SSR_MAX_CONCURRENCY,
      cooldownLadderMs: SSR_COOLDOWN_LADDER_MS,
    },
    active: state.active,
    cooldownUntil: state.cooldownUntil > now ? state.cooldownUntil : 0,
    cooldownRemainMs: Math.max(0, state.cooldownUntil - now),
    riskLevel: state.riskLevel,
    lastRiskAt: state.lastRiskAt,
    lastRiskType: state.lastRiskType ?? null,
    lastError: state.lastError,
    metrics: {
      totalCalls: metrics.totalCalls,
      successCalls: metrics.successCalls,
      failedCalls: metrics.failedCalls,
      riskCount: metrics.riskCount,
      skippedRateLimited: metrics.skippedRateLimited,
      skippedNodeCooldown: metrics.skippedNodeCooldown,
      lastCallAt: metrics.lastCallAt,
      lastSuccessAt: metrics.lastSuccessAt,
    },
    trackedRooms: roomLastAt.size,
  };
}

export function resetSsrGuard(options: { resetMetrics?: boolean } = {}): void {
  state.active = 0;
  state.lastGlobalAt = 0;
  state.cooldownUntil = 0;
  state.riskLevel = 0;
  state.lastRiskAt = 0;
  state.lastRiskType = undefined;
  state.lastError = undefined;
  roomLastAt.clear();
  if (options.resetMetrics) {
    metrics.totalCalls = 0;
    metrics.successCalls = 0;
    metrics.failedCalls = 0;
    metrics.riskCount = 0;
    metrics.skippedRateLimited = 0;
    metrics.skippedNodeCooldown = 0;
    metrics.lastCallAt = 0;
    metrics.lastSuccessAt = 0;
  }
}
