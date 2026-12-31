/**
 * 抖音团播账号轮询的调度层（配置读取、Cookie 选择、定时循环、运行状态）
 *
 * 配置项（appConfig，recorder.douyin.*）：
 *  - tuanboPollEnabled  是否开启轮询（默认 false）
 *  - tuanboPollCookie   轮询使用的账号（账号池账号 id 或备注名；留空取第一个启用账号）
 *  - tuanboPollInterval 轮询间隔（秒，默认 300，最小 30）
 */
import { appConfig } from "../config.js";
import logger from "../utils/log.js";
import { getCookiePoolAccounts } from "@bililive-tools/douyin-recorder/cookiePool.js";
import {
  pollTuanboAccounts,
  getTuanboFilePath,
  type TuanboPollResult,
} from "@bililive-tools/douyin-recorder/tuanboPoll.js";

export interface TuanboPollConfig {
  enabled: boolean;
  cookie: string;
  interval: number;
}

export interface TuanboPollRuntimeState {
  running: boolean;
  lastRunAt?: number;
  lastError?: string;
  lastAccount?: string;
  lastResult?: {
    file: string;
    followedLive: number;
    roomsChecked: number;
    tuanboFound: number;
    newFound: number;
    failedRooms: string[];
  };
}

const DEFAULT_INTERVAL_SECONDS = 300;
const MIN_INTERVAL_SECONDS = 30;

const runtime: TuanboPollRuntimeState = { running: false };
let loopStarted = false;

export function getTuanboPollConfig(): TuanboPollConfig {
  const enabled = appConfig.get("recorder.douyin.tuanboPollEnabled") === true;
  const rawCookie = appConfig.get("recorder.douyin.tuanboPollCookie");
  const rawInterval = Number(appConfig.get("recorder.douyin.tuanboPollInterval"));
  const interval =
    Number.isFinite(rawInterval) && rawInterval > 0
      ? Math.max(MIN_INTERVAL_SECONDS, Math.floor(rawInterval))
      : DEFAULT_INTERVAL_SECONDS;
  return {
    enabled,
    cookie: typeof rawCookie === "string" ? rawCookie.trim() : "",
    interval,
  };
}

export function saveTuanboPollConfig(input: {
  enabled?: boolean;
  cookie?: string;
  interval?: number;
}): TuanboPollConfig {
  if (typeof input.enabled === "boolean") {
    appConfig.set("recorder.douyin.tuanboPollEnabled", input.enabled);
  }
  if (typeof input.cookie === "string") {
    appConfig.set("recorder.douyin.tuanboPollCookie", input.cookie.trim());
  }
  if (typeof input.interval === "number" && Number.isFinite(input.interval)) {
    const interval = Math.max(MIN_INTERVAL_SECONDS, Math.floor(input.interval));
    appConfig.set("recorder.douyin.tuanboPollInterval", interval);
  }
  return getTuanboPollConfig();
}

export function getTuanboPollRuntime(): TuanboPollRuntimeState & {
  file: string;
  config: TuanboPollConfig;
} {
  return {
    ...runtime,
    file: getTuanboFilePath(),
    config: getTuanboPollConfig(),
  };
}

/** 解析本次轮询使用的 Cookie（按配置的账号 id/备注名 → 第一个启用账号 → 单 Cookie 兜底） */
export function resolveTuanboPollCookie(selected?: string): {
  cookie: string;
  account?: string;
} {
  const poolText = appConfig.get("recorder.douyin.cookiePool");
  const accounts = typeof poolText === "string" && poolText.trim()
    ? getCookiePoolAccounts(poolText)
    : [];
  const key = (selected ?? getTuanboPollConfig().cookie ?? "").trim();
  let account = key
    ? accounts.find((item) => item.id === key || item.name === key)
    : undefined;
  if (!account) {
    account = accounts.find((item) => item.enabled) ?? accounts[0];
  }
  if (account?.cookie) {
    return { cookie: account.cookie, account: account.name || account.id };
  }
  const single = appConfig.get("recorder.douyin.cookie");
  if (typeof single === "string" && single.trim()) {
    return { cookie: single.trim(), account: "单 Cookie" };
  }
  return { cookie: "" };
}

/** 立即执行一次团播轮询（不影响定时节奏） */
export async function runTuanboPollOnce(options: {
  cookie?: string;
  account?: string;
  dataDir?: string;
} = {}): Promise<TuanboPollResult> {
  if (runtime.running) {
    throw new Error("团播轮询正在进行中，请稍候");
  }
  runtime.running = true;
  try {
    const resolved = options.cookie
      ? { cookie: options.cookie, account: options.account || "手动" }
      : resolveTuanboPollCookie();
    if (!resolved.cookie) {
      throw new Error("未找到可用于轮询的抖音 Cookie（请先在账号池中添加/启用账号）");
    }
    const proxy = appConfig.get("recorder.douyin.proxy");
    const result = await pollTuanboAccounts({
      cookie: resolved.cookie,
      account: resolved.account,
      proxy: typeof proxy === "string" ? proxy : undefined,
      dataDir: options.dataDir,
    });
    runtime.lastRunAt = Date.now();
    runtime.lastError = undefined;
    runtime.lastAccount = resolved.account;
    runtime.lastResult = {
      file: result.file,
      followedLive: result.followedLive,
      roomsChecked: result.roomsChecked,
      tuanboFound: result.tuanboFound,
      newFound: result.newFound,
      failedRooms: result.failedRooms,
    };
    return result;
  } catch (error) {
    runtime.lastRunAt = Date.now();
    runtime.lastError = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    runtime.running = false;
  }
}

/** 启动团播轮询定时循环（每 5 秒检查一次配置与到期时间，支持运行中热改配置） */
export function startTuanboPollLoop(): void {
  if (loopStarted) return;
  loopStarted = true;
  const timer = setInterval(() => {
    void (async () => {
      try {
        const config = getTuanboPollConfig();
        if (!config.enabled || runtime.running) return;
        const now = Date.now();
        if (runtime.lastRunAt && now - runtime.lastRunAt < config.interval * 1000) return;
        const result = await runTuanboPollOnce();
        logger.info(
          `抖音团播轮询完成：关注直播 ${result.followedLive} 条，核对房间 ${result.roomsChecked} 个，发现团播 ${result.tuanboFound} 个（新增 ${result.newFound}），文件 ${result.file}`,
        );
      } catch (error) {
        logger.warn(
          "抖音团播轮询失败：",
          error instanceof Error ? error.message : String(error),
        );
      }
    })();
  }, 5000);
  if (typeof timer.unref === "function") timer.unref();
}
