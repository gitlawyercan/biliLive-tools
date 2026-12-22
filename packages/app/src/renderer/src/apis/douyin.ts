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

/**
 * 抖音加固状态：节点熔断、限速器、端点状态、ttwid 池、SecSDK、状态缓存、CDP 兜底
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
 * SecSDK 签名调试：输入 URL/query 与 uifid，返回规范化 query 与签名
 */
const signSecSdk = async (payload: DouyinSecSdkSignPayload): Promise<DouyinSecSdkSignResult> => {
  const res = await request.post(`/douyin/secsdk/sign`, payload);
  return res.data.payload;
};

export default {
  getStatus,
  getMetrics,
  resetGuard,
  signSecSdk,
};
