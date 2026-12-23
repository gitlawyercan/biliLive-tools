/**
 * 抖音 Web 请求指纹（douyin_api / ttwidPool / ssrRoom / cdpFallback 共用）
 *
 * 原则：UA、Client Hints、browser_* 参数、os_*、硬件参数、version_code
 * 必须来自同一份 profile，避免“UA 是 Edge 130、browser_name 是 Chrome、参数是旧版本”
 * 这类自相矛盾特征。版本变更时优先用环境变量覆盖，不必改源码。
 *
 * 2026-12 起借鉴 CloakBrowser Manager 的 seed 指纹思路：
 *  - 每个 profile 由一个 5 位数字种子（DOUYIN_WEB_SEED）确定性地生成整套参数；
 *  - 同一个种子每次启动得到相同的浏览器版本、UA、Client Hints、屏幕分辨率、硬件参数、
 *    时区与 a_bogus 窗口指纹，避免每次请求重新随机导致设备画像漂移；
 *  - 默认版本/Client Hints 格式对齐本机真实 Chrome 158 抓包；
 *  - 想与 CloakBrowser 某个 profile 保持一致时，把它的 fingerprint_seed 填到
 *    DOUYIN_WEB_SEED 即可（仅对齐 HTTP 可见参数，不包含 Canvas/WebGL 等 JS 层指纹）。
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

function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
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
  /** Web 客户端版本参数（与真实抓包对齐：17.4.0 / 170400） */
  versionCode: string;
  versionName: string;
  updateVersionCode: string;
  webcastSdkVersion: string;
  /** 操作系统/内核/硬件信息，对齐真实 Web 请求的 query 字段 */
  osName: string;
  osVersion: string;
  engineName: string;
  engineVersion: string;
  cpuCoreNum: number;
  deviceMemory: number;
  platform: "PC";
  downlink: number;
  effectiveType: string;
  roundTripTime: number;
  browserOnline: boolean;
  timezone: string;
  screenWidth: number;
  screenHeight: number;
  language: string;
  /** 指纹种子（同 CloakBrowser fingerprint_seed 理念） */
  fingerprintSeed: number;
  /** a_bogus 使用的窗口/屏幕指纹，与 screenWidth/Height 同源且保持稳定 */
  abogusFp: string;
}

/**
 * 屏幕分辨率预设，与 CloakBrowser Manager 的屏幕选项保持一致（常见 Windows 分辨率），
 * 权重模拟真实桌面占比。
 */
const SCREEN_PRESETS: Array<{ width: number; height: number; weight: number }> = [
  { width: 1920, height: 1080, weight: 6 },
  { width: 1366, height: 768, weight: 3 },
  { width: 2560, height: 1440, weight: 2 },
  { width: 1536, height: 864, weight: 2 },
  { width: 1440, height: 900, weight: 1 },
  { width: 1280, height: 720, weight: 1 },
];

const CPU_CORE_PRESETS = [4, 8, 8, 8, 12, 16];
const DEVICE_MEMORY_PRESETS = [8, 8, 16, 16, 32];
const DOWNLINK_PRESETS = [10, 10, 10, 8, 6];
const RTT_PRESETS = [50, 50, 50, 40, 60];

/** 默认种子；CloakBrowser 的 fingerprint_seed 范围为 10000-99999 */
const DEFAULT_WEB_SEED = 62026;

/** 对齐本机真实 Chrome 158.0.8127.108 抓包的 UA / Client Hints 基线 */
const DEFAULT_BROWSER_VERSION = "158.0.0.0";

/** 确定性的 32 位 PRNG（mulberry32），保证同一种子跨平台/跨启动生成相同结果 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isValidSeed(raw: string): boolean {
  if (!/^\d+$/.test(raw)) return false;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 10000 && value <= 99999;
}

function parseFingerprintSeed(raw: string): number {
  if (isValidSeed(raw)) return Math.floor(Number(raw));
  return DEFAULT_WEB_SEED;
}

function pickWeighted<T extends { weight: number }>(items: T[], rand: () => number): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = rand() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item;
  }
  return items[0];
}

function pickOne<T>(items: T[], rand: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rand() * items.length))];
}

function inferFromUa(ua: string): { browserName?: string; browserVersion?: string } {
  const edge = ua.match(/\bEdg\/([\d.]+)/);
  if (edge) return { browserName: "Edge", browserVersion: edge[1] };
  const chrome = ua.match(/\bChrome\/([\d.]+)/);
  if (chrome) return { browserName: "Chrome", browserVersion: chrome[1] };
  return {};
}

/**
 * 生成与屏幕分辨率一致的 a_bogus 窗口指纹：
 * 原实现每次请求随机 inner/outer 尺寸，与 query 中的 screen_width/height 无关且不断变化；
 * 这里改为按种子和分辨率确定性地推导，模拟 Windows 上最大化 Chrome 窗口。
 */
function buildAbogusFp(screenWidth: number, screenHeight: number, seed: number): string {
  const rand = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const taskbar = 40;
  const availWidth = screenWidth;
  const availHeight = Math.max(600, screenHeight - taskbar);
  const outerWidth = screenWidth;
  const outerHeight = availHeight;
  const border = 8 + Math.floor(rand() * 9);
  const topChrome = 78 + Math.floor(rand() * 20);
  const innerWidth = Math.max(800, outerWidth - border);
  const innerHeight = Math.max(600, outerHeight - topChrome);
  return [
    innerWidth,
    innerHeight,
    outerWidth,
    outerHeight,
    0,
    0,
    0,
    0,
    screenWidth,
    screenHeight,
    availWidth,
    availHeight,
    innerWidth,
    innerHeight,
    24,
    24,
    "Win32",
  ].join("|");
}

function buildDefaultUa(browserName: string, browserVersion: string): string {
  const major = browserVersion.split(".")[0] || "158";
  if (browserName.toLowerCase() === "edge") {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36 Edg/${browserVersion}`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browserVersion} Safari/537.36`;
}

function buildBrandList(browserName: string, browserVersion: string): string {
  const major = browserVersion.split(".")[0] || "158";
  if (browserName.toLowerCase() === "edge") {
    return `"Microsoft Edge";v="${major}", "Chromium";v="${major}", "Not.A/Brand";v="24"`;
  }
  // 对齐 Chrome 158 真实请求头：Chromium 在前、GREASE 在中间、Google Chrome 在最后
  return `"Chromium";v="${major}", "Not.A/Brand";v="24", "Google Chrome";v="${major}"`;
}

/**
 * 指纹自检：环境变量手工覆盖各字段时，容易拼出 UA/CH/query 版本不一致的组合。
 * 返回冲突列表（空数组表示一致），在监控页可看到。
 */
function validateCoherence(input: {
  ua: string;
  browserName: string;
  browserVersion: string;
  browserPlatform: string;
  secChUa: string;
  platformLabel: string;
}): string[] {
  const warnings: string[] = [];
  const { ua, browserName, browserVersion, browserPlatform, secChUa, platformLabel } = input;
  const major = browserVersion.split(".")[0];
  const isEdge = browserName.toLowerCase() === "edge";
  if (!ua.includes(`Chrome/${major}`)) {
    warnings.push(`UA 与 browser_version 主版本不一致（期望 Chrome/${major}）`);
  }
  if (isEdge && !ua.includes("Edg/")) {
    warnings.push("browser_name 为 Edge 但 UA 不含 Edg/");
  }
  if (!isEdge && ua.includes("Edg/")) {
    warnings.push("browser_name 为 Chrome 但 UA 含 Edg/");
  }
  if (!secChUa.includes(`v="${major}"`)) {
    warnings.push(`sec-ch-ua 与 browser_version 主版本不一致（期望 v="${major}"）`);
  }
  const expectPlatform = browserPlatform.toLowerCase() === "win32" ? "Windows" : browserPlatform;
  if (platformLabel !== expectPlatform) {
    warnings.push(`sec-ch-ua-platform(${platformLabel}) 与 browser_platform(${browserPlatform}) 不一致`);
  }
  return warnings;
}

function buildDouyinWebProfile(): DouyinWebProfile {
  const fingerprintSeed = parseFingerprintSeed(envStr("DOUYIN_WEB_SEED", ""));
  const seedRng = mulberry32(fingerprintSeed);
  const preset = pickWeighted(SCREEN_PRESETS, seedRng);

  const uaEnv = envStr("DOUYIN_WEB_UA", "");
  const inferred = uaEnv ? inferFromUa(uaEnv) : {};
  const browserName = envStr("DOUYIN_WEB_BROWSER_NAME", inferred.browserName ?? "Chrome");
  const browserVersion = envStr(
    "DOUYIN_WEB_BROWSER_VERSION",
    inferred.browserVersion ?? DEFAULT_BROWSER_VERSION,
  );
  const browserPlatform = envStr("DOUYIN_WEB_BROWSER_PLATFORM", "Win32");
  const ua = envStr("DOUYIN_WEB_UA", buildDefaultUa(browserName, browserVersion));
  const secChUa = envStr("DOUYIN_WEB_CH_UA", buildBrandList(browserName, browserVersion));
  const platformLabel = browserPlatform.toLowerCase() === "win32" ? "Windows" : browserPlatform;

  const screenWidth = envInt("DOUYIN_WEB_SCREEN_WIDTH", preset.width);
  const screenHeight = envInt("DOUYIN_WEB_SCREEN_HEIGHT", preset.height);
  const abogusFp = envStr(
    "DOUYIN_WEB_ABOGUS_FP",
    buildAbogusFp(screenWidth, screenHeight, fingerprintSeed),
  );

  // 硬件/网络画像与 seed 绑定，同一 profile 保持稳定
  const hardwareRng = mulberry32((fingerprintSeed ^ 0x85ebca6b) >>> 0);
  const cpuCoreNum = envInt("DOUYIN_WEB_CPU_CORE_NUM", pickOne(CPU_CORE_PRESETS, hardwareRng));
  const deviceMemory = envInt("DOUYIN_WEB_DEVICE_MEMORY", pickOne(DEVICE_MEMORY_PRESETS, hardwareRng));
  const downlink = envFloat("DOUYIN_WEB_DOWNLINK", pickOne(DOWNLINK_PRESETS, hardwareRng));
  const roundTripTime = envInt("DOUYIN_WEB_RTT", pickOne(RTT_PRESETS, hardwareRng));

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
    webcastSdkVersion: envStr("DOUYIN_WEBCAST_SDK_VERSION", "170400"),
    osName: envStr("DOUYIN_WEB_OS_NAME", "Windows"),
    osVersion: envStr("DOUYIN_WEB_OS_VERSION", "10"),
    engineName: envStr("DOUYIN_WEB_ENGINE_NAME", "Blink"),
    engineVersion: envStr("DOUYIN_WEB_ENGINE_VERSION", browserVersion),
    cpuCoreNum,
    deviceMemory,
    platform: "PC",
    downlink,
    effectiveType: envStr("DOUYIN_WEB_EFFECTIVE_TYPE", "4g"),
    roundTripTime,
    browserOnline: envStr("DOUYIN_WEB_BROWSER_ONLINE", "true") !== "false",
    timezone: envStr("DOUYIN_WEB_TIMEZONE", "Asia/Shanghai"),
    screenWidth,
    screenHeight,
    language: envStr("DOUYIN_WEB_LANGUAGE", "zh-CN"),
    fingerprintSeed,
    abogusFp,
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
    fingerprintSeed: profile.fingerprintSeed,
    seedSource: isValidSeed(envStr("DOUYIN_WEB_SEED", "")) ? "env" : "default",
    hardware: `CPU ${profile.cpuCoreNum} 核 / 内存 ${profile.deviceMemory}GB / ${profile.timezone}`,
    os: `${profile.osName} ${profile.osVersion} · ${profile.engineName} ${profile.engineVersion}`,
    coherenceWarnings: validateCoherence({
      ua: profile.ua,
      browserName: profile.browserName,
      browserVersion: profile.browserVersion,
      browserPlatform: profile.browserPlatform,
      secChUa: profile.clientHints["sec-ch-ua"],
      platformLabel: profile.clientHints["sec-ch-ua-platform"].replace(/^"|"$/g, ""),
    }),
    envKeys: [
      "DOUYIN_WEB_SEED",
      "DOUYIN_WEB_UA",
      "DOUYIN_WEB_BROWSER_NAME",
      "DOUYIN_WEB_BROWSER_VERSION",
      "DOUYIN_WEB_BROWSER_PLATFORM",
      "DOUYIN_WEB_CH_UA",
      "DOUYIN_WEB_VERSION_CODE",
      "DOUYIN_WEB_VERSION_NAME",
      "DOUYIN_WEB_UPDATE_VERSION_CODE",
      "DOUYIN_WEBCAST_SDK_VERSION",
      "DOUYIN_WEB_SCREEN_WIDTH",
      "DOUYIN_WEB_SCREEN_HEIGHT",
      "DOUYIN_WEB_LANGUAGE",
      "DOUYIN_WEB_TIMEZONE",
      "DOUYIN_WEB_CPU_CORE_NUM",
      "DOUYIN_WEB_DEVICE_MEMORY",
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
  "Accept-Language": "zh-CN,zh;q=0.9",
  "Upgrade-Insecure-Requests": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-user": "?1",
  ...DOUYIN_CLIENT_HINTS,
} as const;
