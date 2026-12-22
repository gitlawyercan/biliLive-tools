/**
 * 抖音风控响应识别、分类与 UIFID 兼容辅助
 *
 * 2026-11 起抖音 Web 详情接口前置 Argus 网关：除 a_bogus 外，还会校验
 * Cookie 中的 UIFID / UIFID_TEMP、s_v_web_id（verifyFp）以及请求头里的
 * uifid 等设备信息；缺失时返回 "Uifid Not Found" / "Blocked by
 * ArgusSecurityPlugin" / "Signature Not Found" / "Validate Error"。
 * 这里统一识别并分类这类响应，供节点熔断、负载均衡、监控看板与房间冷却使用。
 */

export type RiskType =
  | "403-uifid"
  | "403-signature"
  | "403-validate"
  | "403"
  | "444"
  | "10011"
  | "captcha"
  | "html-risk"
  | "429"
  | "empty"
  | "other";

/** 从 Cookie 串中提取 UIFID / UIFID_TEMP 原值（用于请求头 uifid） */
export function getUifidFromCookie(cookie?: string): string | undefined {
  if (!cookie) return undefined;
  for (const key of ["UIFID", "UIFID_TEMP"]) {
    const matched = cookie.match(new RegExp(`(?:^|;\\s*)${key}=([^;]+)`, "i"));
    if (matched?.[1]) return matched[1].trim();
  }
  return undefined;
}

/** 把 UIFID 同步到 axios 请求头（仅当 Cookie 里存在时） */
export function attachUifidHeader(headers: any, cookie?: string): void {
  const uifid = getUifidFromCookie(cookie);
  if (!uifid || !headers) return;
  if (typeof headers.set === "function") {
    headers.set("uifid", uifid);
  } else if (!headers.uifid) {
    headers.uifid = uifid;
  }
}

/** 提取错误文本（兼容 axios 错误响应体，供风控识别使用，不用于日志明文输出） */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const extra = error as Error & { response?: { status?: number; data?: unknown }; code?: string };
    let text = error.message ?? "";
    const data = extra.response?.data;
    if (typeof data === "string") {
      text += ` ${data.slice(0, 2000)}`;
    } else if (data && typeof data === "object") {
      try {
        text += ` ${JSON.stringify(data).slice(0, 2000)}`;
      } catch {
        // ignore
      }
    }
    if (extra.response?.status) text += ` status ${extra.response.status}`;
    if (extra.code) text += ` ${extra.code}`;
    return text;
  }
  if (error && typeof error === "object") {
    try {
      return JSON.stringify(error).slice(0, 2000);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/** 错误摘要：去掉 HTML/多余空白并截断，避免把整页反爬 HTML 或 Cookie 写入日志 */
export function summarizeErrorMessage(error: unknown, maxLen = 180): string {
  const raw = errorText(error)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
}

/**
 * 对错误做风控分类（用于监控指标与不同错误类型的不同处理）。
 * 返回 null 表示不像风控响应，属于普通网络/解析错误。
 */
export function classifyRiskError(error: unknown): RiskType | null {
  const lower = errorText(error).toLowerCase();
  if (!lower) return null;

  if (lower.includes("uifid not found") || lower.includes("uifid")) {
    return "403-uifid";
  }
  if (
    lower.includes("signature not found") ||
    lower.includes("x-secsdk-web-signature") ||
    lower.includes("secsdk")
  ) {
    return "403-signature";
  }
  if (lower.includes("validate error")) {
    return "403-validate";
  }
  if (
    lower.includes("captcha") ||
    lower.includes("验证码") ||
    lower.includes("verify_required") ||
    lower.includes("verifyfp")
  ) {
    return "captcha";
  }
  if (lower.includes("10011") || lower.includes("当前服务繁忙") || lower.includes("request params error")) {
    return "10011";
  }
  if (lower.includes("444")) {
    return "444";
  }
  if (lower.includes("429") || lower.includes("too many requests")) {
    return "429";
  }
  if (
    lower.includes("argus-csp-token") ||
    lower.includes("argussecurityplugin") ||
    lower.includes("userhtml页面没有正常加载") ||
    (lower.includes("userhtml") && lower.includes("没有正常加载")) ||
    lower.includes("blocked by")
  ) {
    return "html-risk";
  }
  if (lower.includes("403")) {
    return "403";
  }
  if (lower.includes("empty response") || lower.includes("响应为空") || lower.includes("no room data")) {
    return "empty";
  }
  if (isRiskControlError(error)) {
    return "other";
  }
  return null;
}

/** 是否为抖音风控/限流类响应（而不是普通网络错误） */
export function isRiskControlError(error: unknown): boolean {
  const lower = errorText(error).toLowerCase();
  if (!lower) return false;
  const patterns = [
    "10011",
    "444",
    "429",
    "too many requests",
    "verify_required",
    "403",
    "当前服务繁忙",
    "request params error",
    "uifid",
    "argussecurityplugin",
    "argus-csp-token",
    "signature not found",
    "validate error",
    "x-secsdk-web-signature",
    "userhtml页面没有正常加载",
    "verifyfp",
    "captcha",
    "需要验证码",
    "验证码",
    "blocked by",
    "当前请求人数过多",
    "网络繁忙",
  ];
  return patterns.some((pattern) => lower.includes(pattern));
}

/** 是否属于 UIFID / Argus / SecSDK 类缺失或失效（提示需要重新浏览器登录/刷新 Cookie/更新签名） */
export function isUifidRiskError(error: unknown): boolean {
  const lower = errorText(error).toLowerCase();
  return (
    lower.includes("uifid") ||
    lower.includes("argus") ||
    lower.includes("signature not found") ||
    lower.includes("validate error") ||
    lower.includes("secsdk")
  );
}
