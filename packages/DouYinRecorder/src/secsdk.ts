/**
 * 抖音 SecSDK URL 签名（Argus 网关 x-secsdk-web-signature）
 *
 * 2026-09 起抖音部分 Web 详情接口（/aweme/ 等）在 Argus 网关后校验：
 *   - query 参数 uifid（来自 Cookie 的 UIFID / UIFID_TEMP）
 *   - query 参数 timestamp（10 位秒级）
 *   - query 参数 x-secsdk-web-signature
 * 签名原文：md5(`${uifid}_${timestamp}_${SALT}_${signedQuery}`)，32 位小写 hex。
 *
 * 盐值按 project-id=34（douyin_web）区分，需从抖音前端 runtime_bundler_34.js 中提取，
 * 换盐后会返回 "Signature Not Found" / "Validate Error"。由于盐值会随平台更新，
 * 这里不硬编码，通过环境变量 DOUYIN_SECSDK_SALT 注入（或测试时显式传入 salt）。
 *
 * 注意：直播 webcast 接口使用 a_bogus 签名，追加额外 query 会破坏 a_bogus 校验，
 * 因此只对明确需要 SecSDK 的 Web 接口（/aweme/ 等，排除 /webcast/）生效。
 */
import crypto from "node:crypto";

export const SECSDK_PROJECT_ID = 34;

/** 获取当前配置的 SecSDK 盐值（空表示未配置，不追加签名以免触发 Validate Error） */
export function getSecSdkSalt(): string {
  return (process.env.DOUYIN_SECSDK_SALT ?? "").trim();
}

export function isSecSdkEnabled(): boolean {
  if (process.env.DOUYIN_SECSDK_DISABLED === "1") return false;
  return getSecSdkSalt().length > 0;
}

/** 按 SecSDK 规范化规则 quote：safe = '*-._'（比 encodeURIComponent 多编码 !'()~） */
function quoteSecSdk(value: string): string {
  return encodeURIComponent(value).replace(/[!'()~]/g, (ch) => {
    return `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

/** 规范化原始 query：按 & 切分，键/值 decode 后用 quote(safe='*-._') 重新编码并按原顺序连接 */
export function normalizeQueryForSecSdk(rawQuery: string): string {
  const clean = rawQuery.startsWith("?") ? rawQuery.slice(1) : rawQuery;
  if (!clean) return "";
  return clean
    .split("&")
    .filter((pair) => pair.length > 0)
    .map((pair) => {
      const idx = pair.indexOf("=");
      const rawKey = idx === -1 ? pair : pair.slice(0, idx);
      const rawValue = idx === -1 ? "" : pair.slice(idx + 1);
      return `${quoteSecSdk(safeDecode(rawKey))}=${quoteSecSdk(safeDecode(rawValue))}`;
    })
    .join("&");
}

export interface SecSdkSignResult {
  /** 随签名一起下发的 uifid */
  uifid: string;
  /** 秒级 timestamp（同时写入 query 与签名原文） */
  timestamp: number;
  /** 去掉旧 uifid/timestamp/x-secsdk-web-signature 后的规范化 query（不含签名参数） */
  canonicalQuery: string;
  /** 追加 uifid 与 timestamp 后的 query（签名原文里的 signedQuery，不含 x-secsdk-web-signature） */
  signedQuery: string;
  /** 32 位小写 md5 签名 */
  signature: string;
  /** 完整最终 URL */
  url: string;
}

/**
 * 对 URL 计算 SecSDK 签名并返回最终 URL。
 * 缺少 salt 或 uifid 时返回 null（调用方应保持原 URL）。
 */
export function signSecSdkUrl(
  url: string,
  options: { uifid?: string; timestamp?: number; salt?: string } = {},
): SecSdkSignResult | null {
  const salt = (options.salt ?? getSecSdkSalt()).trim();
  const uifid = (options.uifid ?? "").trim();
  if (!salt || !uifid) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const rawQuery = parsed.search.replace(/^\?/, "");
  const filteredPairs = rawQuery
    .split("&")
    .filter((pair) => pair.length > 0)
    .filter((pair) => {
      const idx = pair.indexOf("=");
      const key = safeDecode(idx === -1 ? pair : pair.slice(0, idx));
      return !["uifid", "timestamp", "x-secsdk-web-signature"].includes(key);
    })
    .join("&");

  const canonicalQuery = normalizeQueryForSecSdk(filteredPairs);
  const timestamp = Math.floor(options.timestamp ?? Date.now() / 1000);
  const signedQuery = `${canonicalQuery ? `${canonicalQuery}&` : ""}uifid=${quoteSecSdk(uifid)}&timestamp=${timestamp}`;
  const signature = crypto
    .createHash("md5")
    .update(`${uifid}_${timestamp}_${salt}_${signedQuery}`, "utf8")
    .digest("hex");
  const finalUrl = `${parsed.origin}${parsed.pathname}?${signedQuery}&x-secsdk-web-signature=${signature}`;

  return {
    uifid,
    timestamp,
    canonicalQuery,
    signedQuery,
    signature,
    url: finalUrl,
  };
}

/**
 * 仅对确实需要 SecSDK 的 Web 接口启用签名：
 * 抖音 Web 域名下的 /aweme/、/web/ 接口；直播 webcast 接口走 a_bogus，必须排除。
 */
export function shouldApplySecSdk(url: string): boolean {
  try {
    const u = new URL(url);
    if (!/(^|\.)douyin\.com$/.test(u.hostname)) return false;
    if (u.pathname.includes("/webcast/")) return false;
    return u.pathname.startsWith("/aweme/") || u.pathname.startsWith("/web/");
  } catch {
    return false;
  }
}

/**
 * 在需要 SecSDK 的 URL 上追加签名，返回最终 URL；不满足条件时原样返回。
 */
export function attachSecSdkSignature(url: string, uifid?: string): string {
  if (!uifid || !isSecSdkEnabled() || !shouldApplySecSdk(url)) return url;
  const result = signSecSdkUrl(url, { uifid });
  return result?.url ?? url;
}

/** 签名能力状态（诊断用，不暴露盐值） */
export function getSecSdkStatus() {
  return {
    enabled: isSecSdkEnabled(),
    saltConfigured: getSecSdkSalt().length > 0,
    projectId: SECSDK_PROJECT_ID,
    envKey: "DOUYIN_SECSDK_SALT",
    description:
      "抖音 Web 详情接口 Argus 网关 x-secsdk-web-signature 签名；盐值需从抖音前端 runtime_bundler_34.js 提取并通过环境变量配置；直播 webcast 接口仍使用 a_bogus，不叠加 SecSDK。",
  };
}
