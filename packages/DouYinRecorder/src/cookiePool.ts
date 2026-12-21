/**
 * 抖音多 Cookie 池与失效冷却
 *
 * - 来源：全局配置 recorder.douyin.cookiePool（每行一条 Cookie，可含 # 注释）
 * - 轮换：按房间维度轮询，优先选择未冷却的 Cookie
 * - 测活：每次真实检查/获取流成功即记成功、风控失败记失败并进入指数冷却
 *   （5min → 15min → 60min），下次检查自动切到下一条 Cookie
 */

export interface CookiePoolRecorder {
  id: string;
  auth?: string;
  cookiePool?: string;
}

interface CookieHealth {
  failures: number;
  cooldownUntil: number;
  lastUsedAt: number;
  lastError?: string;
}

const COOLDOWN_LADDER_MS = [5 * 60e3, 15 * 60e3, 60 * 60e3];
const healthMap = new Map<string, CookieHealth>();
const cursorMap = new Map<string, number>();

export function parseCookiePool(poolText?: string): string[] {
  if (!poolText) return [];
  const seen = new Set<string>();
  const cookies: string[] = [];
  for (const rawLine of poolText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    line = line.replace(/^cookie\s*:\s*/i, "").trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    cookies.push(line);
  }
  return cookies;
}

function healthKey(recorderId: string, cookie: string): string {
  return `${recorderId}:${cookie}`;
}

function getHealth(recorderId: string, cookie: string): CookieHealth {
  const key = healthKey(recorderId, cookie);
  let state = healthMap.get(key);
  if (!state) {
    state = { failures: 0, cooldownUntil: 0, lastUsedAt: 0 };
    healthMap.set(key, state);
  }
  return state;
}

/**
 * 取当前应使用的 Cookie。池为空时回退单 Cookie（recorder.auth）。
 */
export function getActiveCookie(recorder: CookiePoolRecorder): string | undefined {
  const pool = parseCookiePool(recorder.cookiePool);
  if (pool.length === 0) return recorder.auth;

  const now = Date.now();
  const start = cursorMap.get(recorder.id) ?? 0;
  for (let offset = 0; offset < pool.length; offset++) {
    const index = (start + offset) % pool.length;
    const cookie = pool[index];
    const state = getHealth(recorder.id, cookie);
    if (state.cooldownUntil <= now) {
      state.lastUsedAt = now;
      // 游标只在失效切换时前进：同一房间同一时段尽量固定使用一条 Cookie，
      // 避免同一个房间的多次请求随机跳 Cookie 触发指纹不一致。
      return cookie;
    }
  }

  // 全部处于冷却：取最早解冻的一条兜底，避免完全停止检查
  let best = pool[0];
  let bestUntil = getHealth(recorder.id, best).cooldownUntil;
  for (const cookie of pool) {
    const until = getHealth(recorder.id, cookie).cooldownUntil;
    if (until < bestUntil) {
      best = cookie;
      bestUntil = until;
    }
  }
  const state = getHealth(recorder.id, best);
  state.lastUsedAt = now;
  return best;
}

export function reportCookieSuccess(recorderId: string, cookie?: string): void {
  if (!cookie) return;
  const state = getHealth(recorderId, cookie);
  state.failures = 0;
  state.cooldownUntil = 0;
  state.lastError = undefined;
}

export function reportCookieFailure(
  recorder: CookiePoolRecorder,
  cookie: string | undefined,
  error: unknown,
): void {
  if (!cookie) return;
  const state = getHealth(recorder.id, cookie);
  state.failures++;
  state.lastError = error instanceof Error ? error.message : String(error);
  const ladder = COOLDOWN_LADDER_MS[Math.min(state.failures - 1, COOLDOWN_LADDER_MS.length - 1)];
  state.cooldownUntil = Date.now() + ladder;
  console.warn(
    `[DouYin][cookiePool] Cookie 失效/风控，冷却 ${Math.round(ladder / 1000)}s（第 ${state.failures} 次）: ${state.lastError.slice(0, 120)}`,
  );

  // 切到下一条 Cookie，下次检查直接换号
  const pool = parseCookiePool(recorder.cookiePool);
  if (pool.length > 1) {
    const index = pool.indexOf(cookie);
    if (index !== -1) cursorMap.set(recorder.id, (index + 1) % pool.length);
  }
}

/** 诊断用：返回某个房间的池状态 */
export function getCookiePoolStatus(recorder: CookiePoolRecorder) {
  const pool = parseCookiePool(recorder.cookiePool);
  const now = Date.now();
  return pool.map((cookie) => {
    const state = getHealth(recorder.id, cookie);
    return {
      cookie: `${cookie.slice(0, 18)}…`,
      failures: state.failures,
      coolingDown: state.cooldownUntil > now,
      cooldownRemainMs: Math.max(0, state.cooldownUntil - now),
      lastUsedAt: state.lastUsedAt,
    };
  });
}
