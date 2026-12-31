import request from "./request";

export interface DouyinSecSdkSignPayload {
  url?: string;
  query?: string;
  uifid?: string;
  timestamp?: string | number;
  salt?: string;
}

export interface DouyinSecSdkSignResult {
  uifid: string;
  timestamp: number;
  canonicalQuery: string;
  signedQuery: string;
  signature: string;
  url: string;
  inputUrl: string;
  saltOverride: boolean;
  saltConfigured: boolean;
}

export interface DouyinCookieAccount {
  id?: string;
  name?: string;
  cookie: string;
  enabled?: boolean;
}

export interface DouyinCookieAccountView extends DouyinCookieAccount {
  id: string;
  name: string;
  enabled: boolean;
}

export interface DouyinCookiePoolResponse {
  accounts: DouyinCookieAccountView[];
  poolText: string;
  status: any;
}

export interface DouyinCookiePoolProbeResponse {
  result: {
    skipped?: boolean;
    reason?: string;
    at: number;
    checked: number;
    ok: number;
    failed: number;
    inconclusive: number;
    errors?: string[];
  };
  status: any;
}

/**
 * 抖音加固状态：节点熔断、限速器、端点状态、ttwid 池、SecSDK、状态缓存、CDP 兜底、账号池
 */
const getStatus = async (): Promise<any> => {
  const res = await request.get(`/douyin/status`);
  return res.data.payload;
};

/**
 * 监控指标：每分钟请求数、熔断次数、风险类型统计、状态码分布、最近触发记录
 */
const getMetrics = async (): Promise<any> => {
  const res = await request.get(`/douyin/metrics`);
  return res.data.payload;
};

/**
 * 重置节点冷却/限速队列/端点状态/状态缓存
 */
const resetGuard = async (payload: { resetMetrics?: boolean } = {}): Promise<any> => {
  const res = await request.post(`/douyin/guard/reset`, payload);
  return res.data.payload;
};

/**
 * 账号池列表与健康状态
 */
const getCookiePool = async (): Promise<DouyinCookiePoolResponse> => {
  const res = await request.get(`/douyin/cookie-pool`);
  return res.data.payload;
};

/**
 * 保存账号池（备注名、Cookie、启用状态）
 */
const saveCookiePool = async (
  accounts: DouyinCookieAccount[],
): Promise<DouyinCookiePoolResponse> => {
  const res = await request.post(`/douyin/cookie-pool`, { accounts });
  return res.data.payload;
};

/**
 * 清空账号池冷却/失败计数/房间分配游标
 */
const resetCookiePool = async (): Promise<DouyinCookiePoolResponse> => {
  const res = await request.post(`/douyin/cookie-pool/reset`, {});
  return res.data.payload;
};

/**
 * 手动触发一次账号池测活
 */
const probeCookiePool = async (): Promise<DouyinCookiePoolProbeResponse> => {
  const res = await request.post(`/douyin/cookie-pool/probe`, {});
  return res.data.payload;
};

/**
 * SecSDK 签名调试：输入 URL/query 与 uifid，返回规范化 query 与签名
 */
const signSecSdk = async (payload: DouyinSecSdkSignPayload): Promise<DouyinSecSdkSignResult> => {
  const res = await request.post(`/douyin/secsdk/sign`, payload);
  return res.data.payload;
};

/**
 * 抖音团播轮询：配置与运行状态
 */
export interface DouyinTuanboPollConfig {
  enabled: boolean;
  cookie: string;
  interval: number;
}

export interface DouyinTuanboPollState {
  running?: boolean;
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
  file?: string;
  config?: DouyinTuanboPollConfig;
}

export interface DouyinTuanboPollPayload {
  config: DouyinTuanboPollConfig;
  state: DouyinTuanboPollState;
}

/**
 * 读取团播轮询配置与状态
 */
const getTuanboPoll = async (): Promise<DouyinTuanboPollPayload> => {
  const res = await request.get(`/douyin/tuanbo-poll`);
  return res.data.payload;
};

/**
 * 保存团播轮询配置（cookie 为账号池账号 id/备注名；留空自动取第一个启用账号）
 */
const saveTuanboPoll = async (payload: {
  enabled?: boolean;
  cookie?: string;
  interval?: number;
}): Promise<DouyinTuanboPollPayload> => {
  const res = await request.post(`/douyin/tuanbo-poll`, payload);
  return res.data.payload;
};

/**
 * 立即执行一次团播轮询
 */
const runTuanboPoll = async (): Promise<{
  result: {
    at: string;
    file: string;
    account?: string;
    followedLive: number;
    roomsChecked: number;
    tuanboFound: number;
    newFound: number;
    failedRooms: string[];
    roomCount: number;
  };
  state: DouyinTuanboPollState;
}> => {
  const res = await request.post(`/douyin/tuanbo-poll/run`, {});
  return res.data.payload;
};

export default {
  getStatus,
  getMetrics,
  resetGuard,
  getCookiePool,
  saveCookiePool,
  resetCookiePool,
  probeCookiePool,
  signSecSdk,
  getTuanboPoll,
  saveTuanboPoll,
  runTuanboPoll,
};
