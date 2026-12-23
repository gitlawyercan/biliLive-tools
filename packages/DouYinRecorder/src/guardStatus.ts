/**
 * 抖音加固状态聚合（供 HTTP 监控看板与调试接口使用）
 */
import { getMetricsSnapshot, getNodeGuardStatus, resetNodeGuard } from "./nodeGuard.js";
import { globalLoadBalancer } from "./loadBalancer/loadBalancer.js";
import { getTtwidPoolStatus } from "./ttwidPool.js";
import { getSecSdkStatus, signSecSdkUrl } from "./secsdk.js";
import { clearRoomInfoCache, getRoomInfoCacheStatus } from "./roomInfoCache.js";
import { getCdpFallbackStatus } from "./cdpFallback.js";
import { getCookiePoolSnapshot } from "./cookiePool.js";
import { getSsrGuardStatus, resetSsrGuard } from "./ssrGuard.js";
import { getDouyinWebProfileStatus } from "./douyin_headers.js";

export function getDouyinGuardStatus(options: { cookiePool?: string } = {}) {
  const guard = getNodeGuardStatus();
  return {
    nodeGuard: guard,
    endpoints: globalLoadBalancer.getEndpointStatus(),
    loadBalancerConfig: globalLoadBalancer.getConfig(),
    ttwidPool: getTtwidPoolStatus(),
    secsdk: getSecSdkStatus(),
    roomCache: getRoomInfoCacheStatus(),
    cdpFallback: getCdpFallbackStatus(),
    cookiePool: getCookiePoolSnapshot(options.cookiePool),
    ssrGuard: getSsrGuardStatus(),
    webProfile: getDouyinWebProfileStatus(),
  };
}

export function getDouyinMetrics() {
  return {
    ...getMetricsSnapshot(),
    endpoints: globalLoadBalancer.getEndpointStatus(),
    roomCache: getRoomInfoCacheStatus(),
    ttwidPool: getTtwidPoolStatus(),
    cdpFallback: getCdpFallbackStatus(),
    ssrGuard: getSsrGuardStatus(),
  };
}

export function resetDouyinGuard(options: { resetMetrics?: boolean } = {}) {
  resetNodeGuard({ resetMetrics: options.resetMetrics === true });
  globalLoadBalancer.resetAllEndpoints();
  clearRoomInfoCache();
  resetSsrGuard({ resetMetrics: options.resetMetrics === true });
  return getDouyinGuardStatus();
}

export interface SecSdkDebugSignInput {
  url?: string;
  query?: string;
  uifid?: string;
  timestamp?: number | string;
  salt?: string;
}

export function debugSignSecSdk(input: SecSdkDebugSignInput) {
  const rawUrl =
    input.url ??
    (input.query
      ? `https://www.douyin.com/aweme/v1/web/aweme/detail/?${String(input.query).replace(/^\?/, "")}`
      : "");
  const uifid = (input.uifid ?? "").trim();
  const saltOverride = typeof input.salt === "string" && input.salt.trim().length > 0;
  const timestamp =
    input.timestamp != null && String(input.timestamp).trim() !== ""
      ? Number(input.timestamp)
      : undefined;
  if (timestamp !== undefined && (!Number.isFinite(timestamp) || timestamp <= 0)) {
    throw new Error("timestamp 必须为正整数（秒级时间戳）");
  }
  const result = signSecSdkUrl(rawUrl, {
    uifid,
    timestamp,
    salt: saltOverride ? input.salt : undefined,
  });
  if (!result) {
    throw new Error(
      "签名失败：需要有效的目标 URL、uifid，以及已配置的 DOUYIN_SECSDK_SALT（或请求体临时传入 salt）",
    );
  }
  return {
    ...result,
    inputUrl: rawUrl,
    saltOverride,
    saltConfigured: getSecSdkStatus().saltConfigured,
  };
}

export { getSecSdkStatus, signSecSdkUrl };
