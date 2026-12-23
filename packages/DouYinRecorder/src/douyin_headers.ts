/**
 * 抖音 Web 请求指纹（douyin_api / ttwidPool / ssrRoom 共用）
 *
 * 原则：UA、Client Hints、browser_* 参数、version_code、webcast_sdk_version
 * 必须来自同一份 profile，避免“UA 是 Edge 130、browser_name 是 Chrome、参数是旧版本”
 * 这类自相矛盾特征。版本变更时优先用环境变量覆盖，不必改源码。
 */
import process from "node:process";

function envStr(name: string, fallback: string): string {
  const value = process.env[name];
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  return fallback;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export interface DouyinWebProfile {
  /** 浏览器 UA，同时用于 a_bogus 签名与请求头 */
  ua: string;
  browserName: string;
  browserVersion: string;
  browserPlatform: string;
  clientHints: {
    "sec-ch-ua": string;
    "sec-ch-ua-mobile": string;
    "sec-ch-ua-platform": string;
  };
  /** Web 客户端版本参数（2026-11 抓包基线：17.4.0 / webcast sdk 2450） */
  versionCode: string;
  versionName: string;
  updateVersionCode: string;
  webcastSdkVersion: string;
  screenWidth: number;
  screenHeight: number;
  language: string;
}

const DEFAULT_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0";

function buildDouyinWebProfile(): DouyinWebProfile {
  const ua = envStr("DOUYIN_WEB_UA", DEFAULT_WEB_UA);
  const browserName = envStr("DOUYIN_WEB_BROWSER_NAME", "Edge");
  const browserVersion = envStr("DOUYIN_WEB_BROWSER_VERSION", "130.0.0.0");
  const browserPlatform = envStr("DOUYIN_WEB_BROWSER_PLATFORM", "Win32");
  const major = browserVersion.split(".")[0] || "130";
  const defaultBrand =
    browserName.toLowerCase() === "chrome"
      ? `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not=A?Brand";v="24"`
      : `"Microsoft Edge";v="${major}", "Chromium";v="${major}", "Not=A?Brand";v="24"`;
  const secChUa = envStr("DOUYIN_WEB_CH_UA", defaultBrand);
  const platformLabel = browserPlatform.toLowerCase() === "win32" ? "Windows" : browserPlatform;
  return {
    ua,
    browserName,
    browserVersion,
    browserPlatform,
    clientHints: {
      "sec-ch-ua": secChUa,
      "sec-ch-ua-mobile": envStr("DOUYIN_WEB_CH_MOBILE", "?0"),
      "sec-ch-ua-platform": envStr("DOUYIN_WEB_CH_PLATFORM", `"${platformLabel}"`),
    },
    versionCode: envStr("DOUYIN_WEB_VERSION_CODE", "170400"),
    versionName: envStr("DOUYIN_WEB_VERSION_NAME", "17.4.0"),
    updateVersionCode: envStr("DOUYIN_WEB_UPDATE_VERSION_CODE", "170400"),
    webcastSdkVersion: envStr("DOUYIN_WEBCAST_SDK_VERSION", "2450"),
    screenWidth: envInt("DOUYIN_WEB_SCREEN_WIDTH", 1920),
    screenHeight: envInt("DOUYIN_WEB_SCREEN_HEIGHT", 1080),
    language: envStr("DOUYIN_WEB_LANGUAGE", "zh-CN"),
  };
}

const WEB_PROFILE = buildDouyinWebProfile();

/** 获取当前 Web 指纹 profile（只读副本） */
export function getDouyinWebProfile(): DouyinWebProfile {
  return { ...WEB_PROFILE, clientHints: { ...WEB_PROFILE.clientHints } };
}

/** 诊断信息：暴露当前 Web profile 版本，不包含 Cookie/签名等敏感值 */
export function getDouyinWebProfileStatus() {
  const profile = getDouyinWebProfile();
  return {
    browserName: profile.browserName,
    browserVersion: profile.browserVersion,
    browserPlatform: profile.browserPlatform,
    versionCode: profile.versionCode,
    versionName: profile.versionName,
    updateVersionCode: profile.updateVersionCode,
    webcastSdkVersion: profile.webcastSdkVersion,
    language: profile.language,
    screen: `${profile.screenWidth}x${profile.screenHeight}`,
    envKeys: [
      "DOUYIN_WEB_UA",
      "DOUYIN_WEB_BROWSER_NAME",
      "DOUYIN_WEB_BROWSER_VERSION",
      "DOUYIN_WEB_VERSION_CODE",
      "DOUYIN_WEB_VERSION_NAME",
      "DOUYIN_WEB_UPDATE_VERSION_CODE",
      "DOUYIN_WEBCAST_SDK_VERSION",
    ],
  };
}

export const DOUYIN_UA = WEB_PROFILE.ua;

/** Client Hints 请求头（与 UA / browser_* 严格同源） */
export const DOUYIN_CLIENT_HINTS = WEB_PROFILE.clientHints;

/** 文档级导航请求头（访问 HTML 页面时使用） */
export const DOUYIN_DOCUMENT_HEADERS = {
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Upgrade-Insecure-Requests": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-user": "?1",
  ...DOUYIN_CLIENT_HINTS,
} as const;
