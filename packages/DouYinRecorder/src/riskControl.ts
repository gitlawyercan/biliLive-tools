/**
 * 抖音风控响应识别与 UIFID 兼容辅助
 *
 * 2026-11 起抖音 Web 详情接口前置 Argus 网关：除 a_bogus 外，还会校验
 * Cookie 中的 UIFID / UIFID_TEMP、s_v_web_id（verifyFp）以及请求头里的
 * uifid 等设备信息；缺失时返回 "Uifid Not Found" / "Blocked by
 * ArgusSecurityPlugin"。这里统一识别这类响应，供负载均衡与房间冷却使用。
 */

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

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** 是否为抖音风控/限流类响应（而不是普通网络错误） */
export function isRiskControlError(error: unknown): boolean {
  const msg = errorText(error);
  if (!msg) return false;
  const patterns = [
    "10011",
    "444",
    "verify_required",
    "403",
    "当前服务繁忙",
    "Request params error",
    "Uifid Not Found",
    "ArgusSecurityPlugin",
    "argus-csp-token",
    "userhtml页面没有正常加载",
    "uifid",
    "verifyFp",
    "captcha",
    "需要验证码",
    "验证码",
    "Blocked by",
  ];
  const lower = msg.toLowerCase();
  return patterns.some((pattern) => lower.includes(pattern.toLowerCase()));
}

/** 是否属于 UIFID / Argus 类缺失或失效（提示需要重新浏览器登录/刷新 Cookie） */
export function isUifidRiskError(error: unknown): boolean {
  const lower = errorText(error).toLowerCase();
  return lower.includes("uifid") || lower.includes("argus");
}
