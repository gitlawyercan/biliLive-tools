/**
 * 抖音房间状态探测：5 秒缓存 + 接口降级链
 *
 * 降级链：web(enter) → webHTML(直播页 SSR) → mobile → userHTML(用户页 SSR) → CDP 浏览器兜底
 * 用途：
 *  - 状态探测结果 5 秒内复用（并发合并为一次请求），避免多入口/多轮询重复打平台
 *  - 某接口被风控/验证页/解析失败阻塞时自动尝试下一级，不再对单接口无意义重试
 */
import crypto from "node:crypto";
import { getRoomInfo } from "./douyin_api.js";
import { globalLoadBalancer } from "./loadBalancer/loadBalancer.js";
import { findBrowserExecutable, getRoomInfoViaCdp, isCdpFallbackEnabled } from "./cdpFallback.js";
import { getNodeCooldownRemainingMs, isNodeCooledDown, reportNodeRisk } from "./nodeGuard.js";
import { summarizeErrorMessage } from "./riskControl.js";
import type { APIType } from "./types.js";

type RoomInfoResult = Awaited<ReturnType<typeof getRoomInfo>>;

export interface RoomInfoQueryOpts {
  auth?: string;
  api?: APIType;
  uid?: string | number;
  doubleScreen?: boolean;
  proxy?: string;
  /** 跳过 5 秒缓存，强制重新请求 */
  rejectCache?: boolean;
  /**
   * 必须取得 living=true 的结果才算成功（取流时使用）：
   * 某些接口会返回 living=false（未开播/状态字段差异/瞬时异常）而不抛错，
   * 此时继续尝试降级链中的其他接口交叉确认，避免把在播房间误判为未开播。
   */
  requireLiving?: boolean;
}

function cacheTtlMs(): number {
  const raw = process.env.DOUYIN_ROOM_CACHE_TTL_MS;
  if (raw == null || raw === "") return 5_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 5_000;
}

interface CacheEntry {
  value: RoomInfoResult;
  expiresAt: number;
  api: APIType;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<RoomInfoResult>>();

function hashAuth(auth?: string): string {
  if (!auth) return "anon";
  return crypto.createHash("sha1").update(auth).digest("hex").slice(0, 12);
}

function cacheKey(channelId: string, opts: RoomInfoQueryOpts): string {
  return [
    channelId,
    opts.api ?? "web",
    opts.uid ?? "",
    opts.doubleScreen === false ? "single" : "double",
    hashAuth(opts.auth),
    opts.proxy ?? "",
  ].join("|");
}

function buildFallbackChain(requested: APIType, hasUid: boolean): APIType[] {
  const chain: APIType[] = [];
  const push = (api: APIType) => {
    if (chain.includes(api)) return;
    if ((api === "mobile" || api === "userHTML") && !hasUid) return;
    chain.push(api);
  };
  push(requested);
  push("web");
  push("webHTML");
  push("mobile");
  push("userHTML");
  return chain;
}

/**
 * 带回退的 getRoomInfo：
 * 按请求的 api 优先，失败后依次降级；HTTP 接口全部失败后再尝试 CDP 兜底。
 */
export async function getRoomInfoWithFallback(
  channelId: string,
  opts: RoomInfoQueryOpts = {},
): Promise<RoomInfoResult> {
  const requested = (opts.api ?? "web") as APIType;
  const hasUid = opts.uid != null && String(opts.uid).length > 0;
  const errors: string[] = [];
  /** 可访问但未在播的结果；requireLiving 时会继续尝试其他接口确认 */
  let notLivingInfo: RoomInfoResult | null = null;

  if (isNodeCooledDown()) {
    throw new Error(
      `抖音节点风控冷却中，剩余 ${Math.ceil(getNodeCooldownRemainingMs() / 1000)}s，暂缓探测`,
    );
  }

  // balance 模式优先走负载均衡器（其内部已轮询全部 HTTP 端点）
  let chain: APIType[];
  if (requested === "balance") {
    try {
      const info = (await globalLoadBalancer.callWithLoadBalance(channelId, {
        auth: opts.auth,
        doubleScreen: opts.doubleScreen,
        uid: opts.uid,
        proxy: opts.proxy,
      })) as unknown as RoomInfoResult;
      if (!opts.requireLiving || info.living) {
        return info;
      }
      // 负载均衡返回未在播：仍用降级链交叉确认（取流场景）
      notLivingInfo = info;
      chain = buildFallbackChain("web", hasUid);
    } catch (error) {
      errors.push(`balance: ${summarizeErrorMessage(error, 100)}`);
      reportNodeRisk(error, "fallback:balance");
      // 负载均衡已尝试过全部 HTTP 端点，失败后直接进入 CDP 兜底
      chain = [];
    }
  } else {
    chain = buildFallbackChain(requested, hasUid);
  }

  let previousApi: APIType | null = null;
  for (const api of chain) {
    try {
      const info = await getRoomInfo(channelId, {
        auth: opts.auth,
        uid: opts.uid,
        doubleScreen: opts.doubleScreen,
        proxy: opts.proxy,
        api,
      });
      if (opts.requireLiving && !info.living) {
        // 该接口可访问但显示未开播：记录结果并由下一个接口交叉确认
        notLivingInfo = info;
        previousApi = api;
        continue;
      }
      if (previousApi) {
        console.warn(
          `[DouYin][降级链] 直播间 ${channelId} 由 ${previousApi} 降级到 ${api} 成功`,
        );
      }
      return info;
    } catch (error) {
      errors.push(`${api}: ${summarizeErrorMessage(error, 90)}`);
      reportNodeRisk(error, `fallback:${api}`);
      if (previousApi === null && requested !== "balance") {
        // 首次失败才输出降级提示，避免刷屏
        const nextApi = chain[chain.indexOf(api) + 1];
        if (nextApi) {
          console.warn(
            `[DouYin][降级链] 直播间 ${channelId} 接口 ${api} 失败（${summarizeErrorMessage(error, 80)}），尝试降级到 ${nextApi}`,
          );
        }
      }
      previousApi = api;
    }
  }

  // 最后一环：浏览器 CDP 兜底
  if (isCdpFallbackEnabled() && findBrowserExecutable()) {
    try {
      const info = (await getRoomInfoViaCdp(channelId)) as unknown as RoomInfoResult;
      if (!opts.requireLiving || info.living) {
        console.warn(
          `[DouYin][降级链] 直播间 ${channelId} HTTP 接口均失败，CDP 浏览器兜底成功`,
        );
        return info;
      }
      notLivingInfo = info;
    } catch (error) {
      errors.push(`cdp: ${summarizeErrorMessage(error, 90)}`);
      console.warn(
        `[DouYin][降级链] 直播间 ${channelId} CDP 兜底失败：${summarizeErrorMessage(error, 100)}`,
      );
    }
  }

  // 所有接口都可访问但均为未开播：返回最近一次未开播结果，由调用方按正常下播处理
  if (notLivingInfo) {
    return notLivingInfo;
  }
  throw new Error(`所有抖音接口均失败（${errors.join("；")}）`);
}

/**
 * 带 5 秒缓存与并发合并的房间信息探测（状态检测用）。
 */
export async function getRoomInfoCached(
  channelId: string,
  opts: RoomInfoQueryOpts = {},
): Promise<RoomInfoResult> {
  const key = cacheKey(channelId, opts);
  const now = Date.now();
  if (!opts.rejectCache) {
    const entry = cache.get(key);
    if (entry && entry.expiresAt > now) {
      return entry.value;
    }
  }
  const existing = inflight.get(key);
  if (existing) return existing;

  const request = (async () => {
    if (isNodeCooledDown()) {
      throw new Error(
        `抖音节点风控冷却中，剩余 ${Math.ceil(getNodeCooldownRemainingMs() / 1000)}s，暂缓探测`,
      );
    }
    const info = await getRoomInfoWithFallback(channelId, opts);
    cache.set(key, {
      value: info,
      expiresAt: Date.now() + cacheTtlMs(),
      api: info.api,
    });
    // 防止缓存无限增长
    if (cache.size > 500) {
      const cutoff = Date.now();
      for (const [k, v] of cache) {
        if (v.expiresAt <= cutoff || cache.size > 500) cache.delete(k);
        if (cache.size <= 400) break;
      }
    }
    return info;
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, request);
  return request;
}

/** 缓存状态（诊断用） */
export function getRoomInfoCacheStatus() {
  const now = Date.now();
  let valid = 0;
  for (const entry of cache.values()) {
    if (entry.expiresAt > now) valid++;
  }
  return {
    ttlMs: cacheTtlMs(),
    entries: cache.size,
    validEntries: valid,
    inflight: inflight.size,
  };
}

export function clearRoomInfoCache(): void {
  cache.clear();
  inflight.clear();
}
