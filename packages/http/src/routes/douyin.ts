import Router from "@koa/router";
import {
  debugSignSecSdk,
  getDouyinGuardStatus,
  getDouyinMetrics,
  resetDouyinGuard,
} from "@bililive-tools/douyin-recorder/guardStatus.js";

const router = new Router({
  prefix: "/douyin",
});

/**
 * 抖音加固状态：节点熔断、限速器、负载均衡端点、ttwid 池、SecSDK、状态缓存、CDP 兜底
 */
router.get("/status", async (ctx) => {
  ctx.body = { payload: getDouyinGuardStatus() };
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
