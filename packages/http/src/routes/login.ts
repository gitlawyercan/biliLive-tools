import Router from "@koa/router";
import logger from "@biliLive-tools/shared/utils/log.js";

import {
  createDouyinSession,
  getDouyinSession,
  cancelDouyinSession,
} from "../services/douyinLogin.js";

/**
 * Web（docker/browser）模式下的抖音扫码登录
 * 走无头 Chromium + CDP，作为纯 HTTP 签名请求被风控时的登录/换 Cookie 回退通道。
 */
const router = new Router({
  prefix: "/login",
});

router.get("/douyin/qrcode", async (ctx) => {
  try {
    const session = await createDouyinSession();
    ctx.body = {
      ok: true,
      data: {
        id: session.id,
        status: session.status,
        message: session.message,
        qrcode: session.qrcode,
      },
    };
  } catch (err: any) {
    logger.error("[douyin-login] 创建扫码会话失败:", err?.message);
    ctx.body = { ok: false, error: err?.message || "创建抖音扫码会话失败" };
  }
});

router.get("/douyin/check", async (ctx) => {
  const id = String(ctx.query.id || "");
  const session = getDouyinSession(id);
  if (!session) {
    ctx.body = { ok: true, data: { status: "expired", message: "会话不存在或已结束，请重新获取" } };
    return;
  }
  ctx.body = {
    ok: true,
    data: {
      status: session.status,
      message: session.message,
      qrcode: session.qrcode,
      cookie: session.cookie,
    },
  };
});

router.get("/douyin/cancel", async (ctx) => {
  const id = String(ctx.query.id || "");
  await cancelDouyinSession(id);
  ctx.body = { ok: true, data: null };
});

export default router;
