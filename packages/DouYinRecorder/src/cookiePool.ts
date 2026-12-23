/**
 * 抖音多 Cookie 账号池
 *
 * - 来源：全局配置 recorder.douyin.cookiePool
 *   每行一个账号，支持以下写法（向下兼容旧版纯 Cookie 行）：
 *     `账号备注 | sessionid=...; ...`
 *     `[disabled] 账号备注 | sessionid=...; ...`（停用，不参与分配）
 *     `!账号备注 | sessionid=...; ...`（停用简写）
 *     `sessionid=...; ...`（无备注，旧版纯 Cookie）
 *   `#` 开头为注释行。
 * - 分配：优先按直播间号（channelId）哈希选择初始账号，让多个直播间均匀分散到不同账号；
 *   同一房间随后固定在当前账号上（避免房间多次请求跳 Cookie 导致设备指纹不一致），
 *   只有当前账号失效/风控冷却时才切到下一条。
 * - 冷却：账号维度（全房间共享）指数冷却 5min → 15min → 60min；成功一次清零。
 *   全部账号冷却时取最早解冻的一条兜底，避免完全停止巡检。
 * - 健康状态：内存统计失败/成功次数、最近使用、最近错误、测活结果；重启后重置。
 * - 可选定时测活：设置环境变量 DOUYIN_COOKIE_PROBE_INTERVAL_MS（毫秒，≥60000）开启，
 *   默认关闭；测活地址可用 DOUYIN_COOKIE_PROBE_URL 覆盖。
 */

import crypto from "node:crypto";
import { isRiskControlError } from "./riskControl.js";
import { DOUYIN_UA, DOUYIN_CLIENT_HINTS } from "./douyin_headers.js";

export interface CookiePoolRecorder {
  id: string;
  channelId?: string;
  auth?: string;
  cookiePool?: string;
}

export interface CookiePoolEntry {
  name?: string;
  cookie: string;
  enabled: boolean;
}

export interface CookiePoolAccountView {
  id: string;
  name: string;
  cookie: string;
  enabled: boolean;
}

interface CookieHealth {
  /** 连续风控失败次数（决定冷却档位，成功后清零） */
  failures: number;
  cooldownUntil: number;
  lastUsedAt: number;
  lastSuccessAt: number;
  lastFailureAt: number;
  lastError?: string;
  /** 累计成功 / 失败次数（不清零） */
  successCount: number;
  failureCount: number;
  lastProbeAt: number;
  lastProbeOk?: boolean;
  lastProbeError?: string;
}

interface ProbeResult {
  ok: boolean | undefined;
  error?: string;
}

export interface CookiePoolProbeSummary {
  skipped?: boolean;
  reason?: string;
  at: number;
  checked: number;
  ok: number;
  failed: number;
  inconclusive: number;
  errors?: string[];
}

const COOLDOWN_LADDER_MS = [5 * 60e3, 15 * 60e3, 60 * 60e3];
const DISABLED_PREFIX = "[disabled]";
/** 注册的录制器超过该时长未活跃则不再计入状态，避免已删除房间残留 */
const REGISTRY_TTL_MS = 30 * 60e3;
const DEFAULT_PROBE_URL = "https://live.douyin.com/webcast/user/me/?aid=6383";
const PROBE_TIMEOUT_MS = 10_000;

const healthMap = new Map<string, CookieHealth>();
/** recorderId -> 当前固定使用的 Cookie（固定账号，避免同房间请求跳 Cookie） */
const cursorMap = new Map<string, string>();
const recorderRegistry = new Map<string, { recorder: CookiePoolRecorder; lastSeenAt: number }>();

// ---------------------------------------------------------------------------
// 解析与序列化
// ---------------------------------------------------------------------------

function sanitizeAccountName(name: string): string {
  return name.replace(/[\r\n|#]+/g, " ").trim();
}

function cleanCookieText(cookie: string): string {
  return cookie
    .replace(/[\r\n]+/g, " ")
    .replace(/^cookie\s*:\s*/i, "")
    .trim();
}

function parsePoolLine(rawLine: string): CookiePoolEntry | null {
  let line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;

  let enabled = true;
  if (line.toLowerCase().startsWith(DISABLED_PREFIX)) {
    enabled = false;
    line = line.slice(DISABLED_PREFIX.length).trim();
  } else if (/^disabled\s*[:：]\s*/i.test(line)) {
    enabled = false;
    line = line.replace(/^disabled\s*[:：]\s*/i, "").trim();
  } else if (line.startsWith("!")) {
    enabled = false;
    line = line.slice(1).trim();
  }
  if (!line) return null;

  let name: string | undefined;
  let cookie = line;
  const sep = line.indexOf("|");
  if (sep > 0) {
    const left = line.slice(0, sep).trim();
    const right = line.slice(sep + 1).trim();
    if (left && right) {
      name = sanitizeAccountName(left) || undefined;
      cookie = right;
    }
  }
  cookie = cleanCookieText(cookie);
  if (!cookie) return null;
  return { name, cookie, enabled };
}

export function parseCookiePoolEntries(poolText?: string): CookiePoolEntry[] {
  if (!poolText) return [];
  const seen = new Set<string>();
  const entries: CookiePoolEntry[] = [];
  for (const rawLine of poolText.split(/\r?\n/)) {
    const entry = parsePoolLine(rawLine);
    if (!entry) continue;
    if (seen.has(entry.cookie)) continue;
    seen.add(entry.cookie);
    entries.push(entry);
  }
  return entries;
}

/** 仅取启用账号的 Cookie（保持旧版 parseCookiePool 语义） */
export function parseCookiePool(poolText?: string): string[] {
  return parseCookiePoolEntries(poolText)
    .filter((entry) => entry.enabled)
    .map((entry) => entry.cookie);
}

export function serializeCookiePoolEntries(entries: CookiePoolEntry[]): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const cookie = cleanCookieText(entry.cookie ?? "");
    if (!cookie || seen.has(cookie)) continue;
    seen.add(cookie);
    const name = sanitizeAccountName(entry.name ?? "");
    const body = name ? `${name} | ${cookie}` : cookie;
    lines.push(entry.enabled === false ? `${DISABLED_PREFIX} ${body}` : body);
  }
  return lines.join("\n");
}

/** 规范化接口/界面传入的账号数组 */
export function normalizeCookiePoolEntries(input: unknown): CookiePoolEntry[] {
  if (!Array.isArray(input)) return [];
  const entries: CookiePoolEntry[] = [];
  for (const item of input) {
    if (typeof item === "string") {
      const parsed = parsePoolLine(item);
      if (parsed) entries.push(parsed);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const raw = item as { name?: unknown; cookie?: unknown; enabled?: unknown };
    const cookie = cleanCookieText(typeof raw.cookie === "string" ? raw.cookie : "");
    if (!cookie) continue;
    entries.push({
      name: sanitizeAccountName(typeof raw.name === "string" ? raw.name : "") || undefined,
      cookie,
      enabled: raw.enabled !== false,
    });
  }
  return entries;
}

export function getCookieAccountId(cookie: string): string {
  return crypto.createHash("sha1").update(cookie, "utf8").digest("hex").slice(0, 12);
}

function maskCookie(cookie: string): string {
  if (cookie.length <= 16) return `${cookie.slice(0, 4)}…`;
  return `${cookie.slice(0, 12)}…${cookie.slice(-6)}`;
}

export function getCookiePoolAccounts(poolText?: string): CookiePoolAccountView[] {
  return parseCookiePoolEntries(poolText).map((entry) => ({
    id: getCookieAccountId(entry.cookie),
    name: entry.name ?? "",
    cookie: entry.cookie,
    enabled: entry.enabled,
  }));
}

// ---------------------------------------------------------------------------
// 健康状态与账号选择
// ---------------------------------------------------------------------------

function getHealth(cookie: string): CookieHealth {
  let state = healthMap.get(cookie);
  if (!state) {
    state = {
      failures: 0,
      cooldownUntil: 0,
      lastUsedAt: 0,
      lastSuccessAt: 0,
      lastFailureAt: 0,
      successCount: 0,
      failureCount: 0,
      lastProbeAt: 0,
    };
    healthMap.set(cookie, state);
  }
  return state;
}

function summarizeError(error: unknown): string {
  const raw =
    typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}

/** FNV-1a 哈希：把直播间号稳定映射到账号下标，用于初始均匀分配 */
export function hashRoomToIndex(roomKey: string, size: number): number {
  if (size <= 0) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < roomKey.length; i++) {
    hash ^= roomKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % size;
}

function getRoomKey(recorder: CookiePoolRecorder): string {
  return String(recorder.channelId || recorder.id || "");
}

function findAccountName(cookie: string, poolText?: string): string {
  const matched = parseCookiePoolEntries(poolText).find((entry) => entry.cookie === cookie);
  return matched?.name || "未命名账号";
}

function selectCookie(
  recorder: CookiePoolRecorder,
  pool: string[],
  now: number,
  touch: boolean,
): string | undefined {
  if (pool.length === 0) return undefined;

  let startIndex = hashRoomToIndex(getRoomKey(recorder), pool.length);
  const cursor = cursorMap.get(recorder.id);
  if (cursor) {
    const idx = pool.indexOf(cursor);
    if (idx !== -1) startIndex = idx;
  }

  for (let offset = 0; offset < pool.length; offset++) {
    const cookie = pool[(startIndex + offset) % pool.length];
    const state = getHealth(cookie);
    if (state.cooldownUntil <= now) {
      if (touch) {
        cursorMap.set(recorder.id, cookie);
        state.lastUsedAt = now;
      }
      return cookie;
    }
  }

  // 全部处于冷却：取最早解冻的一条兜底，避免完全停止检查
  let best = pool[0];
  let bestUntil = getHealth(best).cooldownUntil;
  for (const cookie of pool) {
    const until = getHealth(cookie).cooldownUntil;
    if (until < bestUntil) {
      best = cookie;
      bestUntil = until;
    }
  }
  if (touch) {
    cursorMap.set(recorder.id, best);
    getHealth(best).lastUsedAt = now;
  }
  return best;
}

/** 取当前应使用的 Cookie。池为空（或全部停用）时回退单 Cookie（recorder.auth）。 */
export function getActiveCookie(recorder: CookiePoolRecorder): string | undefined {
  const pool = parseCookiePool(recorder.cookiePool);
  if (pool.length === 0) return recorder.auth;

  registerCookiePoolRecorder(recorder);
  ensureProbeLoop();
  return selectCookie(recorder, pool, Date.now(), true);
}

/** 仅供状态展示：返回当前会选中的 Cookie，不更新最近使用时间/游标 */
export function peekActiveCookie(recorder: CookiePoolRecorder): string | undefined {
  const pool = parseCookiePool(recorder.cookiePool);
  if (pool.length === 0) return recorder.auth;
  return selectCookie(recorder, pool, Date.now(), false);
}

export function registerCookiePoolRecorder(recorder: CookiePoolRecorder): void {
  if (!recorder?.id) return;
  recorderRegistry.set(recorder.id, { recorder, lastSeenAt: Date.now() });
}

function advanceCursor(recorder: CookiePoolRecorder, cookie: string): void {
  const pool = parseCookiePool(recorder.cookiePool);
  if (pool.length <= 1) return;
  const idx = pool.indexOf(cookie);
  if (idx === -1) return;
  cursorMap.set(recorder.id, pool[(idx + 1) % pool.length]);
}

export function reportCookieSuccess(_recorderId: string, cookie?: string): void {
  if (!cookie) return;
  const state = getHealth(cookie);
  const now = Date.now();
  state.successCount++;
  state.failures = 0;
  state.cooldownUntil = 0;
  state.lastError = undefined;
  state.lastSuccessAt = now;
}

function markCookieFailure(cookie: string, error: unknown, now: number): number {
  const state = getHealth(cookie);
  state.failures++;
  state.failureCount++;
  state.lastFailureAt = now;
  state.lastError = summarizeError(error);
  const ladder = COOLDOWN_LADDER_MS[Math.min(state.failures - 1, COOLDOWN_LADDER_MS.length - 1)];
  state.cooldownUntil = now + ladder;
  return ladder;
}

export function reportCookieFailure(
  recorder: CookiePoolRecorder,
  cookie: string | undefined,
  error: unknown,
): void {
  if (!cookie) return;
  const now = Date.now();
  const ladder = markCookieFailure(cookie, error, now);
  const state = getHealth(cookie);
  const accountName = findAccountName(cookie, recorder.cookiePool);
  console.warn(
    `[DouYin][cookiePool][${accountName}] Cookie 失效/风控，冷却 ${Math.round(ladder / 1000)}s（第 ${state.failures} 次）: ${(state.lastError ?? "").slice(0, 120)}`,
  );

  // 切到当前账号的下一条启用账号，下次检查直接换号
  advanceCursor(recorder, cookie);
}

/** 保存账号池后调用：清空游标（重新按直播间号哈希分配），并清理已移除账号的健康记录 */
export function resetCookiePoolRuntime(poolText?: string): void {
  cursorMap.clear();
  if (poolText === undefined) {
    healthMap.clear();
    return;
  }
  const cookies = new Set(parseCookiePoolEntries(poolText).map((entry) => entry.cookie));
  for (const key of [...healthMap.keys()]) {
    if (!cookies.has(key)) healthMap.delete(key);
  }
}

export function resetAllCookiePoolRuntime(): void {
  cursorMap.clear();
  healthMap.clear();
  probeLastRunAt = 0;
  probeLastSummary = null;
}

// ---------------------------------------------------------------------------
// 状态快照（供 /douyin/status 与账号池接口使用）
// ---------------------------------------------------------------------------

function getRegistryRecorders(now: number): CookiePoolRecorder[] {
  const result: CookiePoolRecorder[] = [];
  for (const [id, entry] of recorderRegistry) {
    if (now - entry.lastSeenAt > REGISTRY_TTL_MS) {
      recorderRegistry.delete(id);
      continue;
    }
    result.push(entry.recorder);
  }
  return result;
}

function latestPoolTextFromRegistry(): string {
  for (const entry of recorderRegistry.values()) {
    const text = entry.recorder.cookiePool ?? "";
    if (text.trim()) return text;
  }
  return "";
}

export function getCookiePoolSnapshot(poolText?: string) {
  const now = Date.now();
  const effectivePoolText = poolText ?? latestPoolTextFromRegistry();
  const entries = parseCookiePoolEntries(effectivePoolText);
  const poolCookies = new Set(entries.map((entry) => entry.cookie));

  // 当前每个账号被分配到了哪些直播间（按各录制器实际选中的 Cookie 归组）
  const assignments = new Map<string, Set<string>>();
  const recorders = getRegistryRecorders(now);
  for (const recorder of recorders) {
    const active = peekActiveCookie(recorder);
    if (!active || !poolCookies.has(active)) continue;
    const roomKey = getRoomKey(recorder);
    let rooms = assignments.get(active);
    if (!rooms) {
      rooms = new Set<string>();
      assignments.set(active, rooms);
    }
    rooms.add(roomKey);
  }

  const accounts = entries.map((entry) => {
    const state = healthMap.get(entry.cookie);
    const cooling = entry.enabled && !!state && state.cooldownUntil > now;
    const degraded = entry.enabled && !cooling && !!state && state.failures > 0;
    const rooms = assignments.get(entry.cookie);
    return {
      id: getCookieAccountId(entry.cookie),
      name: entry.name ?? "",
      enabled: entry.enabled,
      maskedCookie: maskCookie(entry.cookie),
      status: !entry.enabled
        ? "disabled"
        : cooling
          ? "cooling"
          : degraded
            ? "degraded"
            : "healthy",
      failures: state?.failures ?? 0,
      successCount: state?.successCount ?? 0,
      failureCount: state?.failureCount ?? 0,
      cooldownUntil: cooling && state ? state.cooldownUntil : 0,
      cooldownRemainMs: cooling && state ? Math.max(0, state.cooldownUntil - now) : 0,
      lastUsedAt: state?.lastUsedAt ?? 0,
      lastSuccessAt: state?.lastSuccessAt ?? 0,
      lastFailureAt: state?.lastFailureAt ?? 0,
      lastError: state?.lastError,
      lastProbeAt: state?.lastProbeAt ?? 0,
      lastProbeOk: state?.lastProbeOk,
      lastProbeError: state?.lastProbeError,
      assignedRoomCount: rooms?.size ?? 0,
      assignedRooms: rooms ? [...rooms].slice(0, 30) : [],
    };
  });

  const assignedRoomSet = new Set<string>();
  for (const rooms of assignments.values()) {
    for (const room of rooms) assignedRoomSet.add(room);
  }

  return {
    summary: {
      total: accounts.length,
      enabled: accounts.filter((account) => account.enabled).length,
      disabled: accounts.filter((account) => !account.enabled).length,
      cooling: accounts.filter((account) => account.status === "cooling").length,
      degraded: accounts.filter((account) => account.status === "degraded").length,
      assignedRooms: assignedRoomSet.size,
      registeredRecorders: recorders.length,
    },
    accounts,
    probe: getCookiePoolProbeStatus(),
  };
}

// ---------------------------------------------------------------------------
// 可选定时测活（默认关闭，按需通过环境变量开启）
// ---------------------------------------------------------------------------

interface ProbeConfig {
  enabled: boolean;
  intervalMs: number;
  url: string;
}

function getProbeConfig(): ProbeConfig {
  const rawInterval = process.env.DOUYIN_COOKIE_PROBE_INTERVAL_MS;
  const parsed = rawInterval ? Number(rawInterval) : 0;
  const enabled = Number.isFinite(parsed) && parsed >= 60_000;
  const url = (process.env.DOUYIN_COOKIE_PROBE_URL ?? DEFAULT_PROBE_URL).trim() || DEFAULT_PROBE_URL;
  return {
    enabled,
    intervalMs: enabled ? parsed : 0,
    url,
  };
}

let probeTimer: ReturnType<typeof setInterval> | null = null;
let probeTimerKey = "";
let probeRunning = false;
let probeLastRunAt = 0;
let probeLastSummary: CookiePoolProbeSummary | null = null;

function ensureProbeLoop(): void {
  const cfg = getProbeConfig();
  if (!cfg.enabled) {
    if (probeTimer) clearInterval(probeTimer);
    probeTimer = null;
    probeTimerKey = "";
    return;
  }
  const key = `${cfg.intervalMs}|${cfg.url}`;
  if (probeTimer && probeTimerKey === key) return;
  if (probeTimer) clearInterval(probeTimer);
  probeTimerKey = key;
  probeTimer = setInterval(() => {
    void probeCookiePoolNow();
  }, cfg.intervalMs);
  (probeTimer as unknown as { unref?: () => void }).unref?.();
}

export function getCookiePoolProbeStatus() {
  const cfg = getProbeConfig();
  return {
    enabled: cfg.enabled,
    intervalMs: cfg.intervalMs,
    running: probeRunning,
    lastRunAt: probeLastRunAt,
    lastResult: probeLastSummary,
    envIntervalKey: "DOUYIN_COOKIE_PROBE_INTERVAL_MS",
    envUrlKey: "DOUYIN_COOKIE_PROBE_URL",
    url: cfg.url,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeSingleCookie(cookie: string, url: string): Promise<ProbeResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    let origin = "https://live.douyin.com";
    try {
      origin = new URL(url).origin;
    } catch {
      // 保留默认 origin
    }
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        Cookie: cookie,
        "User-Agent": DOUYIN_UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: `${origin}/`,
        Origin: origin,
        ...DOUYIN_CLIENT_HINTS,
      },
    });
    const text = await res.text();
    if ([401, 403, 429, 444].includes(res.status)) {
      return { ok: false, error: `HTTP ${res.status} ${summarizeError(text).slice(0, 100)}` };
    }
    if (!res.ok) {
      return { ok: undefined, error: `HTTP ${res.status}（服务端异常，不记失败）` };
    }
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, error: "测活响应不是 JSON（Cookie 可能已失效或被风控页拦截）" };
    }
    // passport 等接口错误结构：{ message, data: { error_code, description } }
    if (json?.data?.error_code) {
      return {
        ok: false,
        error: json.data.description || `error_code=${json.data.error_code}`,
      };
    }
    const statusMsg = String(
      json?.status_msg ?? json?.message ?? json?.data?.message ?? "",
    );
    if (statusMsg && isRiskControlError(statusMsg)) {
      return { ok: false, error: `测活命中风控：${statusMsg.slice(0, 120)}` };
    }
    const statusCode = json?.status_code;
    if (typeof statusCode === "number" && statusCode !== 0) {
      if (statusCode === 20003) {
        return {
          ok: false,
          error: "Cookie 已失效或未登录（status_code=20003）",
        };
      }
      return {
        ok: false,
        error: statusMsg ? `status_code=${statusCode}（${statusMsg}）` : `status_code=${statusCode}`,
      };
    }
    // 兼容 /webcast/user/me（data.id）、profile/self（user.uid）等不同返回结构
    const userId =
      json?.data?.id ??
      json?.data?.user_id ??
      json?.data?.uid ??
      json?.user?.uid ??
      json?.user?.user_id ??
      json?.user_id;
    if (!userId) {
      return {
        ok: false,
        error: statusMsg || "测活响应中没有用户标识（Cookie 可能已失效/未登录）",
      };
    }
    return { ok: true };
  } catch (error) {
    const msg =
      error instanceof Error && error.name === "AbortError"
        ? "测活请求超时"
        : summarizeError(error);
    return { ok: undefined, error: msg };
  } finally {
    clearTimeout(timeout);
  }
}

function applyProbeResult(cookie: string, result: ProbeResult): void {
  const now = Date.now();
  const state = getHealth(cookie);
  state.lastProbeAt = now;
  state.lastProbeOk = result.ok;
  state.lastProbeError = result.error;
  if (result.ok === true) {
    state.successCount++;
    state.failures = 0;
    state.cooldownUntil = 0;
    state.lastError = undefined;
    state.lastSuccessAt = now;
  } else if (result.ok === false) {
    markCookieFailure(cookie, new Error(result.error || "测活失败"), now);
  }
  // 网络错误等无法判定的情况只记录 lastProbeError，不冷却账号
}

async function probeCookiePoolOnce(poolText?: string): Promise<CookiePoolProbeSummary> {
  probeRunning = true;
  const effectiveText = poolText ?? latestPoolTextFromRegistry();
  const cookies = parseCookiePool(effectiveText);
  const cfg = getProbeConfig();
  const summary: CookiePoolProbeSummary = {
    at: Date.now(),
    checked: 0,
    ok: 0,
    failed: 0,
    inconclusive: 0,
    errors: [],
  };
  try {
    for (let i = 0; i < cookies.length; i++) {
      const cookie = cookies[i];
      const result = await probeSingleCookie(cookie, cfg.url);
      applyProbeResult(cookie, result);
      summary.checked++;
      if (result.ok === true) summary.ok++;
      else if (result.ok === false) summary.failed++;
      else summary.inconclusive++;
      if (result.error && summary.errors && summary.errors.length < 5) {
        const account = findAccountName(cookie, effectiveText);
        summary.errors.push(`${account}: ${result.error}`);
      }
      // 账号间错峰，避免测活本身触发风控
      if (i < cookies.length - 1) await sleep(600 + Math.random() * 400);
    }
  } finally {
    probeRunning = false;
    probeLastRunAt = Date.now();
    probeLastSummary = summary;
  }
  return summary;
}

/** 手动触发一次账号池测活（未开启定时测活也可用）；进行中时返回 skipped 提示 */
export async function probeCookiePoolNow(poolText?: string): Promise<CookiePoolProbeSummary> {
  if (probeRunning) {
    return {
      skipped: true,
      reason: "测活正在进行中，请稍后再试",
      at: Date.now(),
      checked: 0,
      ok: 0,
      failed: 0,
      inconclusive: 0,
    };
  }
  return probeCookiePoolOnce(poolText);
}
