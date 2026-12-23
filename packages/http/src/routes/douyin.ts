import Router from "@koa/router";
import { appConfig } from "../index.js";
import {
  debugSignSecSdk,
  getDouyinGuardStatus,
  getDouyinMetrics,
  resetDouyinGuard,
} from "@bililive-tools/douyin-recorder/guardStatus.js";
import {
  getCookiePoolAccounts,
  getCookiePoolSnapshot,
  normalizeCookiePoolEntries,
  parseCookiePoolEntries,
  probeCookiePoolNow,
  resetAllCookiePoolRuntime,
  resetCookiePoolRuntime,
  serializeCookiePoolEntries,
} from "@bililive-tools/douyin-recorder/cookiePool.js";
import type { CookiePoolEntry } from "@bililive-tools/douyin-recorder/cookiePool.js";

const router = new Router({
  prefix: "/douyin",
});

function readCookiePoolText(): string {
  const raw = appConfig.get("recorder.douyin.cookiePool");
  return typeof raw === "string" ? raw : "";
}

function getCookiePoolPayload(poolText: string) {
  return {
    accounts: getCookiePoolAccounts(poolText),
    poolText,
    status: getCookiePoolSnapshot(poolText),
  };
}

/**
 * 抖音加固状态：节点熔断、限速器、负载均衡端点、ttwid 池、SecSDK、状态缓存、CDP 兜底、账号池
 */
router.get("/status", async (ctx) => {
  ctx.body = { payload: getDouyinGuardStatus({ cookiePool: readCookiePoolText() }) };
});

/**
 * 监控指标：每分钟请求数、熔断次数、风险类型统计、状态码分布、最近触发记录
 */
router.get("/metrics", async (ctx) => {
  ctx.body = { payload: getDouyinMetrics() };
});

/**
 * 重置节点冷却/限速队列/端点状态/状态缓存；resetMetrics=true 时同时清空指标
 */
router.post("/guard/reset", async (ctx) => {
  const body = (ctx.request.body ?? {}) as { resetMetrics?: boolean };
  ctx.body = { payload: resetDouyinGuard({ resetMetrics: body.resetMetrics === true }) };
});

// ---------------------------------------------------------------------------
// 抖音账号池管理（多账号 Cookie 池）
// ---------------------------------------------------------------------------

/**
 * 账号池列表 + 实时健康状态
 */
router.get("/cookie-pool", async (ctx) => {
  const poolText = readCookiePoolText();
  ctx.body = { payload: getCookiePoolPayload(poolText) };
});

/**
 * 保存账号池：body { accounts: [{ name?, cookie, enabled? }] } 或 { poolText }
 * 保存为全局配置 recorder.douyin.cookiePool 的文本格式：
 *   `账号名 | cookie`
 *   `[disabled] 账号名 | cookie`
 */
router.post("/cookie-pool", async (ctx) => {
  const body = (ctx.request.body ?? {}) as { accounts?: unknown; poolText?: unknown };
  let entries: CookiePoolEntry[];
  if (Array.isArray(body.accounts)) {
    entries = normalizeCookiePoolEntries(body.accounts);
  } else if (typeof body.poolText === "string") {
    entries = parseCookiePoolEntries(body.poolText);
  } else {
    ctx.status = 400;
    ctx.body = { message: "请求体需要 accounts 数组或 poolText" };
    return;
  }

  const poolText = serializeCookiePoolEntries(entries);
  appConfig.set("recorder.douyin.cookiePool", poolText);
  // 清空游标让新的账号顺序重新按直播间号哈希分配；保留仍存在账号的健康记录
  resetCookiePoolRuntime(poolText);
  ctx.body = { payload: getCookiePoolPayload(poolText) };
});

/**
 * 清空账号池的冷却、失败计数、测活结果与房间分配游标
 */
router.post("/cookie-pool/reset", async (ctx) => {
  resetAllCookiePoolRuntime();
  const poolText = readCookiePoolText();
  ctx.body = { payload: getCookiePoolPayload(poolText) };
});

/**
 * 手动触发一次账号池测活（不论是否开启定时测活）
 */
router.post("/cookie-pool/probe", async (ctx) => {
  const poolText = readCookiePoolText();
  const result = await probeCookiePoolNow(poolText);
  ctx.body = {
    payload: {
      result,
      status: getCookiePoolSnapshot(poolText),
    },
  };
});

/**
 * SecSDK 签名调试接口：输入 URL（或 query）与 uifid，返回规范化 query 与签名
 * 便于换盐或换算法时快速核对签名原文是否与实际发送 URL 一致
 */
router.post("/secsdk/sign", async (ctx) => {
  const body = (ctx.request.body ?? {}) as {
    url?: string;
    query?: string;
    uifid?: string;
    timestamp?: number | string;
    salt?: string;
  };
  try {
    const payload = debugSignSecSdk(body);
    ctx.body = { payload };
  } catch (error) {
    ctx.status = 400;
    ctx.body = {
      message: error instanceof Error ? error.message : String(error),
    };
  }
});

export default router;
