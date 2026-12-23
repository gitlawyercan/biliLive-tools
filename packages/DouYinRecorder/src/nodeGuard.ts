/**
 * 抖音节点级流量护栏
 *
 * 解决"56 个房间共享同一出口 IP、同一秒集中探测"导致的直播页验证码/节点级风控：
 *  1. 全局请求预算：全节点每秒最多 DOUYIN_MAX_RPS 个请求（默认 5 req/s）
 *  2. 房间启动限速：每秒最多启动 DOUYIN_MAX_ROOM_STARTS_PER_SEC 个房间检查（默认 2 间/秒）
 *  3. 节点级熔断：任一请求命中验证页/403/429/444/10011 等风控信号 → 节点进入冷却
 *     冷却档位 2 → 4 → 8 → 16 → 30 分钟（封顶）；同一冷却窗口内并发受限事件合并为一次，
 *     不重复升级；冷却结束且连续 30 分钟无触发后重置档位。
 *  4. 指标统计：每分钟请求数、熔断次数、各风控类型次数、最近触发记录，供监控看板与调试接口使用。
 *
 * 已建立的录制连接（ffmpeg / 弹幕 websocket）不受节点冷却影响，
 * 冷却只拦截新的房间探测与重连。
 */
import { classifyRiskDecision, summarizeErrorMessage, type RiskType } from "./riskControl.js";

function envNumber(name: string, fallback: number, min = 1): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

const MAX_REQUESTS_PER_SECOND = envNumber("DOUYIN_MAX_RPS", 5);
const MAX_ROOM_STARTS_PER_SECOND = envNumber("DOUYIN_MAX_ROOM_STARTS_PER_SEC", 2);
/** 节点熔断冷却档位（分钟）：2 → 4 → 8 → 16 → 30 */
const NODE_COOLDOWN_LADDER_MIN = [2, 4, 8, 16, 30];
const NODE_COOLDOWN_RESET_MS = 30 * 60 * 1000;
const METRIC_SERIES_SECONDS = 120;
const RECENT_TRIGGER_LIMIT = 20;

/**
 * 只有节点级风控类型才触发整节点熔断：
 *  - 403 / 444 / 429 / captcha：出口 IP 或设备级限制，影响全部房间
 *  - 10011：默认只冷却端点，60 秒内累计 3 次才升级为节点冷却
 * 其余类型（403-uifid / 403-signature / 403-validate / html-risk / empty 等）
 * 只做统计，分别由账号池冷却、端点冷却或降级链处理，不再冻结整个节点。
 */
const SOFT_RISK_WINDOW_MS = 60_000;
const SOFT_RISK_THRESHOLD = 3;
const softRiskHitTimestamps: number[] = [];
/** 同一个错误对象可能经过请求拦截器、负载均衡、降级链多层上报，只统计/处理一次 */
const reportedRiskErrors = new WeakSet<object>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 滑动窗口限速器：并发调用按到达顺序串行排队，
 * 任意 1 秒窗口内最多放行 max 个请求。
 */
class SlidingWindowLimiter {
  private timestamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(
    readonly limit: number,
    readonly windowMs = 1000,
  ) {}

  acquire(): Promise<void> {
    this.waiting++;
    const run = this.queue.then(() => this.waitForSlot());
    this.queue = run.catch(() => undefined);
    return run.finally(() => {
      this.waiting--;
    });
  }

  private async waitForSlot(): Promise<void> {
    for (;;) {
      const now = Date.now();
      while (this.timestamps.length > 0 && now - this.timestamps[0] >= this.windowMs) {
        this.timestamps.shift();
      }
      if (this.timestamps.length < this.limit) {
        this.timestamps.push(Date.now());
        return;
      }
      const waitMs = Math.max(5, this.windowMs - (now - this.timestamps[0]) + 5);
      await sleep(waitMs);
    }
  }

  getStatus() {
    const now = Date.now();
    while (this.timestamps.length > 0 && now - this.timestamps[0] >= this.windowMs) {
      this.timestamps.shift();
    }
    return {
      limit: this.limit,
      windowMs: this.windowMs,
      used: this.timestamps.length,
      waiting: this.waiting,
    };
  }

  reset(): void {
    this.timestamps = [];
  }
}

const requestLimiter = new SlidingWindowLimiter(MAX_REQUESTS_PER_SECOND);
const roomStartLimiter = new SlidingWindowLimiter(MAX_ROOM_STARTS_PER_SECOND);

/** 请求获取一个全节点请求预算名额（≤5 req/s） */
export function acquireRequestSlot(): Promise<void> {
  return requestLimiter.acquire();
}

/** 请求获取一个房间启动名额（≤2 间/秒） */
export function acquireRoomStartSlot(): Promise<void> {
  return roomStartLimiter.acquire();
}

interface NodeGuardState {
  /** 已升级到的冷却档位（0 表示正常，1=2min ... 5=30min） */
  level: number;
  cooldownUntil: number;
  lastTriggerAt: number;
  lastCooldownEndAt: number;
  lastRiskType: RiskType | null;
  lastRiskMessage: string;
}

const state: NodeGuardState = {
  level: 0,
  cooldownUntil: 0,
  lastTriggerAt: 0,
  lastCooldownEndAt: 0,
  lastRiskType: null,
  lastRiskMessage: "",
};

interface Metrics {
  totalRequests: number;
  successResponses: number;
  failureResponses: number;
  statusCounts: Record<string, number>;
  cooldownCount: number;
  mergedRiskEvents: number;
  riskTypeCounts: Record<string, number>;
  roomStarts: number;
  /** 秒级请求计数（仅保留最近 120 秒） */
  secondBuckets: Map<number, number>;
}

const metrics: Metrics = {
  totalRequests: 0,
  successResponses: 0,
  failureResponses: 0,
  statusCounts: {},
  cooldownCount: 0,
  mergedRiskEvents: 0,
  riskTypeCounts: {},
  roomStarts: 0,
  secondBuckets: new Map(),
};

interface TriggerRecord {
  at: number;
  timestamp: string;
  type: RiskType;
  level: number;
  cooldownMs: number;
  cooldownUntil: string;
  source: string;
  message: string;
  merged?: boolean;
}

const recentTriggers: TriggerRecord[] = [];

function pruneBuckets(now = Date.now()): void {
  const cutoff = Math.floor(now / 1000) - METRIC_SERIES_SECONDS;
  for (const key of metrics.secondBuckets.keys()) {
    if (key < cutoff) metrics.secondBuckets.delete(key);
  }
}

/** 记录一次实际发出的请求（用于每分钟请求数统计） */
export function recordRequestMetric(count = 1): void {
  const now = Date.now();
  metrics.totalRequests += count;
  const second = Math.floor(now / 1000);
  metrics.secondBuckets.set(second, (metrics.secondBuckets.get(second) ?? 0) + count);
  pruneBuckets(now);
}

/** 记录一次房间检查启动 */
export function recordRoomStartMetric(): void {
  metrics.roomStarts++;
}

/** 记录一次 HTTP 响应状态（供监控看板统计） */
export function recordResponseMetric(status?: number): void {
  if (status == null) {
    metrics.failureResponses++;
    metrics.statusCounts["network-error"] = (metrics.statusCounts["network-error"] ?? 0) + 1;
    return;
  }
  if (status >= 200 && status < 400) {
    metrics.successResponses++;
  } else {
    metrics.failureResponses++;
  }
  const key = String(status);
  metrics.statusCounts[key] = (metrics.statusCounts[key] ?? 0) + 1;
}

function pruneExpiredCooldown(now = Date.now()): void {
  if (state.cooldownUntil > 0 && now >= state.cooldownUntil) {
    state.lastCooldownEndAt = state.cooldownUntil;
    state.cooldownUntil = 0;
  }
}

/** 当前节点是否处于风控冷却期 */
export function isNodeCooledDown(): boolean {
  pruneExpiredCooldown();
  return state.cooldownUntil > Date.now();
}

/** 节点冷却剩余时长（毫秒），未冷却返回 0 */
export function getNodeCooldownRemainingMs(): number {
  pruneExpiredCooldown();
  return Math.max(0, state.cooldownUntil - Date.now());
}

/**
 * 上报一次风控信号。
 * 返回节点是否处于冷却中（含本次触发/命中已有冷却窗口）。
 * 非风控错误直接忽略；同一冷却窗口内的并发事件只做合并计数，不重复升级。
 */
export function reportNodeRisk(error: unknown, source = "unknown"): boolean {
  const decision = classifyRiskDecision(error);
  if (!decision) return false;

  // 同一个错误对象只统计一次（拦截器 / 负载均衡 / 降级链会重复上报同一个 error）
  if (error && typeof error === "object") {
    if (reportedRiskErrors.has(error)) return isNodeCooledDown();
    reportedRiskErrors.add(error);
  }

  const type = decision.type;
  const now = Date.now();
  metrics.riskTypeCounts[type] = (metrics.riskTypeCounts[type] ?? 0) + 1;

  // 非节点级风控：只计数并交给端点冷却 / 账号冷却 / 降级链处理，不冻结整节点
  if (!decision.actions.includes("trip_node")) {
    if (!decision.actions.includes("soft_node")) {
      return false;
    }
    while (
      softRiskHitTimestamps.length > 0 &&
      now - softRiskHitTimestamps[0] > SOFT_RISK_WINDOW_MS
    ) {
      softRiskHitTimestamps.shift();
    }
    softRiskHitTimestamps.push(now);
    if (softRiskHitTimestamps.length < SOFT_RISK_THRESHOLD) {
      return false;
    }
    softRiskHitTimestamps.length = 0;
  }

  // 命中已有冷却窗口：合并事件，不重复升级
  if (now < state.cooldownUntil) {
    metrics.mergedRiskEvents++;
    const last = recentTriggers[recentTriggers.length - 1];
    if (last) last.merged = true;
    return true;
  }

  // 冷却结束且连续 30 分钟无触发，重置冷却档位
  if (state.level > 0 && now - Math.max(state.lastTriggerAt, state.lastCooldownEndAt) >= NODE_COOLDOWN_RESET_MS) {
    state.level = 0;
  }

  state.level = Math.min(state.level + 1, NODE_COOLDOWN_LADDER_MIN.length);
  const cooldownMs = NODE_COOLDOWN_LADDER_MIN[state.level - 1] * 60 * 1000;
  state.cooldownUntil = now + cooldownMs;
  state.lastTriggerAt = now;
  state.lastCooldownEndAt = state.cooldownUntil;
  state.lastRiskType = type;
  state.lastRiskMessage = summarizeErrorMessage(error);

  metrics.cooldownCount++;
  const record: TriggerRecord = {
    at: now,
    timestamp: new Date(now).toISOString(),
    type,
    level: state.level,
    cooldownMs,
    cooldownUntil: new Date(state.cooldownUntil).toISOString(),
    source,
    message: state.lastRiskMessage,
  };
  recentTriggers.push(record);
  if (recentTriggers.length > RECENT_TRIGGER_LIMIT) {
    recentTriggers.splice(0, recentTriggers.length - RECENT_TRIGGER_LIMIT);
  }

  console.warn(
    `[DouYin][节点熔断] 检测到风控信号(${type})，节点进入冷却 ${cooldownMs / 60000} 分钟` +
      `（第 ${state.level} 级，档位 2→4→8→16→30 分钟，source=${source}）：${state.lastRiskMessage}`,
  );
  return true;
}

/** 是否为"节点风控冷却中"错误（用于调用方静默跳过自动检查，不记为房间失败） */
export function isNodeCooldownError(error: unknown): boolean {
  const msg =
    typeof error === "string" ? error : error instanceof Error ? error.message : String(error ?? "");
  return msg.includes("节点风控冷却中") || msg.includes("抖音节点风控冷却");
}

/** 最近 60 秒请求数 */
export function getRequestsLastMinute(): number {
  const nowSec = Math.floor(Date.now() / 1000);
  pruneBuckets();
  let sum = 0;
  for (const [sec, count] of metrics.secondBuckets) {
    if (sec > nowSec - 60) sum += count;
  }
  return sum;
}

/** 最近 N 秒的逐秒请求数（从旧到新） */
export function getRequestSeries(seconds = 60): Array<{ second: number; time: string; count: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const start = nowSec - seconds + 1;
  const list: Array<{ second: number; time: string; count: number }> = [];
  for (let sec = start; sec <= nowSec; sec++) {
    list.push({
      second: sec,
      time: new Date(sec * 1000).toISOString().slice(11, 19),
      count: metrics.secondBuckets.get(sec) ?? 0,
    });
  }
  return list;
}

export interface NodeGuardStatus {
  node: {
    cooledDown: boolean;
    remainingMs: number;
    remainingSeconds: number;
    level: number;
    maxLevel: number;
    cooldownUntil: string | null;
    lastTriggerAt: string | null;
    lastRiskType: RiskType | null;
    lastRiskMessage: string;
    ladderMinutes: number[];
  };
  limiters: {
    requestPerSecond: ReturnType<SlidingWindowLimiter["getStatus"]>;
    roomStartPerSecond: ReturnType<SlidingWindowLimiter["getStatus"]>;
  };
  metrics: {
    totalRequests: number;
    requestsLastMinute: number;
    requestsPerMinute: ReturnType<typeof getRequestSeries>;
    successResponses: number;
    failureResponses: number;
    statusCounts: Record<string, number>;
    cooldownCount: number;
    mergedRiskEvents: number;
    riskTypeCounts: Record<string, number>;
    roomStarts: number;
  };
  recentTriggers: TriggerRecord[];
}

export function getNodeGuardStatus(): NodeGuardStatus {
  pruneExpiredCooldown();
  const remainingMs = Math.max(0, state.cooldownUntil - Date.now());
  return {
    node: {
      cooledDown: remainingMs > 0,
      remainingMs,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      level: state.level,
      maxLevel: NODE_COOLDOWN_LADDER_MIN.length,
      cooldownUntil: state.cooldownUntil ? new Date(state.cooldownUntil).toISOString() : null,
      lastTriggerAt: state.lastTriggerAt ? new Date(state.lastTriggerAt).toISOString() : null,
      lastRiskType: state.lastRiskType,
      lastRiskMessage: state.lastRiskMessage,
      ladderMinutes: NODE_COOLDOWN_LADDER_MIN,
    },
    limiters: {
      requestPerSecond: requestLimiter.getStatus(),
      roomStartPerSecond: roomStartLimiter.getStatus(),
    },
    metrics: {
      totalRequests: metrics.totalRequests,
      requestsLastMinute: getRequestsLastMinute(),
      requestsPerMinute: getRequestSeries(60),
      successResponses: metrics.successResponses,
      failureResponses: metrics.failureResponses,
      statusCounts: { ...metrics.statusCounts },
      cooldownCount: metrics.cooldownCount,
      mergedRiskEvents: metrics.mergedRiskEvents,
      riskTypeCounts: { ...metrics.riskTypeCounts },
      roomStarts: metrics.roomStarts,
    },
    recentTriggers: [...recentTriggers],
  };
}

/** 指标快照（/douyin/metrics 使用） */
export function getMetricsSnapshot() {
  pruneExpiredCooldown();
  pruneBuckets();
  return {
    nodeGuard: getNodeGuardStatus(),
    requestsLastMinute: getRequestsLastMinute(),
    totalRequests: metrics.totalRequests,
    cooldownCount: metrics.cooldownCount,
    mergedRiskEvents: metrics.mergedRiskEvents,
    riskTypeCounts: { ...metrics.riskTypeCounts },
    statusCounts: { ...metrics.statusCounts },
    roomStarts: metrics.roomStarts,
    requestsPerSecondSeries: getRequestSeries(60),
  };
}

/** 重置节点冷却状态与限额队列；可选同时清空指标 */
export function resetNodeGuard(options: { resetMetrics?: boolean } = {}): void {
  state.level = 0;
  state.cooldownUntil = 0;
  state.lastTriggerAt = 0;
  state.lastCooldownEndAt = 0;
  state.lastRiskType = null;
  state.lastRiskMessage = "";
  requestLimiter.reset();
  roomStartLimiter.reset();
  softRiskHitTimestamps.length = 0;
  if (options.resetMetrics) {
    metrics.totalRequests = 0;
    metrics.successResponses = 0;
    metrics.failureResponses = 0;
    metrics.statusCounts = {};
    metrics.cooldownCount = 0;
    metrics.mergedRiskEvents = 0;
    metrics.riskTypeCounts = {};
    metrics.roomStarts = 0;
    metrics.secondBuckets.clear();
    recentTriggers.length = 0;
  }
}
