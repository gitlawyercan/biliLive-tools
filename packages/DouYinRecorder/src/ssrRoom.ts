/**
 * 直播页 SSR 独立通道（解析 https://live.douyin.com/{webRoomId} 内嵌状态）
 *
 * 与 Web API 请求池隔离：
 *  - 使用独立 axios 实例，不占用全节点 API 请求预算（ttwid/cookie 池也不混用）
 *  - 统一经过 ssrGuard 的全局间隔 / 单房间间隔 / 并发 / 通道冷却限频
 *  - 所有错误加 `[SSR-CHANNEL]` 前缀，riskControl 会识别为通道级错误，
 *    只冷却 webHTML 端点/SSR 通道，不熔断整个节点、不冷却账号池
 */
import { URL } from "url";
import axios from "axios";
import { get__ac_signature } from "./utils.js";
import { DOUYIN_DOCUMENT_HEADERS, DOUYIN_UA } from "./douyin_headers.js";
import { parseRoomInfoFromHtml } from "./htmlParser.js";
import { reportSsrFailure, reportSsrSuccess, tryAcquireSsrSlot } from "./ssrGuard.js";

import type { RoomInfo } from "./types.js";

const SSR_CHANNEL_PREFIX = "[SSR-CHANNEL]";

const ssrRequester = axios.create({
  timeout: 12e3,
  proxy: false,
  headers: {
    "User-Agent": DOUYIN_UA,
  },
});

function parseProxyConfig(proxy?: string): any {
  if (!proxy) return undefined;
  try {
    const parsed = new URL(proxy);
    if (!parsed.hostname) return undefined;
    const protocol = parsed.protocol.replace(":", "") || "http";
    const port = Number(parsed.port) || (protocol === "https" ? 443 : 80);
    const config: any = { protocol, host: parsed.hostname, port };
    if (parsed.username) {
      config.auth = {
        username: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
      };
    }
    return config;
  } catch {
    console.warn("[DouYin][SSR] 无法解析代理地址，已忽略：", proxy);
    return undefined;
  }
}

function withProxy(config: any = {}, proxy?: string): any {
  const proxyConfig = parseProxyConfig(proxy);
  if (!proxyConfig) return config;
  return { ...config, proxy: proxyConfig };
}

function generateNonce(): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let nonce = "";
  for (let i = 0; i < 21; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}

function summarizeError(error: unknown): string {
  const raw =
    typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
  return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);
}

function wrapSsrError(error: unknown): Error {
  const message = summarizeError(error);
  const wrapped = new Error(
    message.startsWith(SSR_CHANNEL_PREFIX) ? message : `${SSR_CHANNEL_PREFIX} ${message}`,
  );
  (wrapped as Error & { cause?: unknown }).cause = error;
  return wrapped;
}

/**
 * 独立 SSR 探测接口：解析直播页 RSC 数据。
 * 调用了限频守卫则直接抛错，由降级链继续尝试下一个接口。
 */
export async function getRoomInfoBySsr(
  webRoomId: string,
  opts: {
    auth?: string;
    proxy?: string;
  } = {},
): Promise<RoomInfo> {
  const slot = tryAcquireSsrSlot(webRoomId);
  if (!slot.allowed) {
    throw new Error(`${SSR_CHANNEL_PREFIX} 直播页 SSR 已跳过：${slot.reason ?? "触发限频"}`);
  }

  try {
    const url = `https://live.douyin.com/${webRoomId}`;
    const ua = DOUYIN_UA;
    const nonce = generateNonce();

    let cookies: string | undefined;
    if (opts.auth) {
      cookies = opts.auth;
    } else {
      const timestamp = Math.floor(Date.now() / 1000);
      const signed = get__ac_signature(timestamp, url, nonce, ua);
      cookies = `__ac_nonce=${nonce}; __ac_signature=${signed}; __ac_referer=__ac_blank`;
    }

    const res = await ssrRequester.get(
      url,
      withProxy(
        {
          headers: {
            "User-Agent": ua,
            // 从首页进入房间页：带首页 Referer、sec-fetch-site 为 same-origin
            Referer: "https://live.douyin.com/",
            "sec-fetch-site": "same-origin",
            ...DOUYIN_DOCUMENT_HEADERS,
            cookie: cookies,
          },
        },
        opts.proxy,
      ),
    );

    const info = parseRoomInfoFromHtml(
      typeof res.data === "string" ? res.data : String(res.data ?? ""),
    );
    reportSsrSuccess();
    return info;
  } catch (error) {
    reportSsrFailure(error);
    throw wrapSsrError(error);
  } finally {
    slot.release?.();
  }
}
