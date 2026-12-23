import type { APIType, APIEndpoint, APIEndpointStatus, LoadBalancerConfig } from "../types.js";
import { getRoomInfo } from "../douyin_api.js";
import { classifyRiskDecision, isRiskControlError } from "../riskControl.js";
import {
  getNodeCooldownRemainingMs,
  isNodeCooledDown,
  reportNodeRisk,
} from "../nodeGuard.js";

export { isRiskControlError };

/** 风控指数退避档位：1min → 5min → 10min（封顶，避免长时间全端点不可用） */
const RISK_COOLDOWN_LADDER = [60e3, 5 * 60e3, 10 * 60e3];

/** 非风控连续失败的封禁时长上限，避免 failureCount 累加导致 Date 溢出 / 永久封禁 */
const MAX_ENDPOINT_BLOCK_MS = 10 * 60e3;

/** 错误摘要：去掉 HTML/多余空白并截断，避免把整页反爬 HTML 或 Cookie 写入日志 */
function summarizeError(error: unknown): string {
  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : String(error);
  const cleaned = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned;
}

/**
 * API 负载均衡器类
 * 实现多个 API 接口的负载均衡调用，具备失败重试和禁用机制
 */
export class APILoadBalancer {
  private endpoints: APIEndpointStatus[] = [];
  private config: LoadBalancerConfig;

  constructor(config?: Partial<LoadBalancerConfig>) {
    this.config = {
      maxFailures: 3, // 连续失败3次后禁用
      blockDuration: 3 * 60 * 1000, // 禁用3分钟
      retryMultiplier: 1.5, // 重试时间倍增
      healthCheckInterval: 30 * 1000, // 30秒健康检查
      ...config,
    };

    // 初始化可用的 API 端点
    this.initializeEndpoints();
  }

  /**
   * 初始化 API 端点配置
   */
  private initializeEndpoints(): void {
    const defaultEndpoints: APIEndpoint[] = [
      { name: "web", priority: 2, weight: 1 },
      { name: "webHTML", priority: 1, weight: 1 },
      { name: "mobile", priority: 6, weight: 1 },
      { name: "userHTML", priority: 4, weight: 1 },
    ];

    this.endpoints = defaultEndpoints.map((endpoint) => ({
      endpoint,
      failureCount: 0,
      lastFailureTime: 0,
      isBlocked: false,
      nextRetryTime: 0,
    }));
  }

  /**
   * 获取下一个可用的 API 端点
   * 使用加权轮询算法，优先选择权重高且未被禁用的端点
   * @param excluded 本轮调用中已经失败过的端点，避免同一轮重复打同一个端点
   */
  private getNextEndpoint(excluded: Set<APIType> = new Set()): APIEndpointStatus | null {
    const now = Date.now();

    // 清理过期的禁用状态与过期的风控冷却
    this.endpoints.forEach((status) => {
      if (status.isBlocked && now >= status.nextRetryTime) {
        status.isBlocked = false;
        status.nextRetryTime = 0;
        // 封锁到期后完全重置，避免旧 failureCount 继续把时长指数放大
        status.failureCount = 0;
      }
      if (status.riskCooldownUntil && now >= status.riskCooldownUntil) {
        status.riskCooldownUntil = undefined;
      }
    });

    // 获取可用的端点（风控冷却中 / 本轮已失败过的端点不参与调度）
    const availableEndpoints = this.endpoints.filter(
      (status) =>
        !status.isBlocked &&
        !status.riskCooldownUntil &&
        !excluded.has(status.endpoint.name),
    );

    if (availableEndpoints.length === 0) {
      // 所有端点都在冷却/封禁或本轮都已失败：直接返回 null，由调用方快速失败，
      // 不再从冷却中的端点里“保底”继续发请求，避免并发打爆风控等级。
      return null;
    }

    // 按优先级和权重排序
    availableEndpoints.sort((a, b) => {
      if (a.endpoint.priority !== b.endpoint.priority) {
        return a.endpoint.priority - b.endpoint.priority; // 优先级越小越好
      }
      return b.endpoint.weight - a.endpoint.weight; // 权重越大越好
    });

    // 使用加权随机选择
    const totalWeight = availableEndpoints.reduce((sum, status) => sum + status.endpoint.weight, 0);
    const random = Math.random() * totalWeight;

    let currentWeight = 0;
    for (const status of availableEndpoints) {
      currentWeight += status.endpoint.weight;
      if (random <= currentWeight) {
        return status;
      }
    }

    // 如果加权选择失败，返回第一个可用的
    return availableEndpoints[0];
  }

  /**
   * 记录 API 调用失败
   */
  private recordFailure(apiType: APIType, error: Error): void {
    const status = this.endpoints.find((s) => s.endpoint.name === apiType);
    if (!status) return;

    const now = Date.now();
    status.lastFailureTime = now;

    // 风控响应按解耦后的动作处理：仅带端点冷却动作的错误才让该端点退避。
    // 同一冷却窗口内的并发失败不重复升级、不延长冷却。
    const decision = classifyRiskDecision(error);
    if (decision) {
      const shouldCoolEndpoint =
        decision.actions.includes("cool_endpoint") ||
        decision.actions.includes("cool_endpoint_short");
      if (!shouldCoolEndpoint) return;

      if (status.riskCooldownUntil && now < status.riskCooldownUntil) {
        return;
      }

      if (decision.actions.includes("cool_endpoint")) {
        status.riskFailLevel = Math.min((status.riskFailLevel ?? 0) + 1, RISK_COOLDOWN_LADDER.length);
        const delay =
          RISK_COOLDOWN_LADDER[
            Math.min(status.riskFailLevel - 1, RISK_COOLDOWN_LADDER.length - 1)
          ];
        status.riskCooldownUntil = now + delay;
        status.failureCount = 0;
        status.isBlocked = false;
        status.nextRetryTime = 0;
        console.warn(
          `[DouYin][端点冷却] API ${apiType} 命中风控(${decision.type}/${decision.scope})，` +
            `冷却 ${Math.round(delay / 1000)}s（第 ${status.riskFailLevel} 级）：${summarizeError(error)}`,
        );
      } else {
        // 短冷却（60s）：用于账号/签名/空响应等不应升级为整端点长期封禁的问题
        const delay = 60e3;
        status.riskCooldownUntil = now + delay;
        status.failureCount = 0;
        status.isBlocked = false;
        status.nextRetryTime = 0;
        console.warn(
          `[DouYin][端点短冷却] API ${apiType} 命中 ${decision.type}/${decision.scope}，` +
            `冷却 ${Math.round(delay / 1000)}s：${summarizeError(error)}`,
        );
      }
      return;
    }

    // 已处于封禁窗口内时，忽略并发到达的失败，避免同一批请求把计数和时间无限放大
    if (status.isBlocked && now < status.nextRetryTime) {
      return;
    }

    status.failureCount++;

    if (status.failureCount >= this.config.maxFailures) {
      // 指数增长设上限并限制指数项，确保永远是一个有限、可恢复的时长
      const exponent = Math.min(
        Math.max(0, status.failureCount - this.config.maxFailures),
        4,
      );
      const rawDuration =
        this.config.blockDuration * Math.pow(this.config.retryMultiplier, exponent);
      const blockDuration = Number.isFinite(rawDuration)
        ? Math.min(rawDuration, MAX_ENDPOINT_BLOCK_MS)
        : MAX_ENDPOINT_BLOCK_MS;

      status.isBlocked = true;
      status.nextRetryTime = now + blockDuration;

      console.warn(
        `[DouYin][端点退避] API ${apiType} 连续失败 ${status.failureCount} 次，暂时禁用 ${Math.round(blockDuration / 1000)}s：${summarizeError(error)}`,
      );
    }
  }

  /**
   * 记录 API 调用成功
   */
  private recordSuccess(apiType: APIType): void {
    const status = this.endpoints.find((s) => s.endpoint.name === apiType);
    if (!status) return;

    // 成功一次即完全恢复该端点（清零风控等级与失败计数）
    status.failureCount = 0;
    status.isBlocked = false;
    status.nextRetryTime = 0;
    status.riskCooldownUntil = undefined;
    status.riskFailLevel = 0;
  }

  /**
   * 使用负载均衡策略调用 getRoomInfo
   */
  async callWithLoadBalance(
    webRoomId: string,
    opts: {
      auth?: string;
      doubleScreen?: boolean;
      uid?: string | number;
      proxy?: string;
    } = {},
  ): Promise<{
    living: boolean;
    roomId: string;
    owner: string;
    title: string;
    streams: any[];
    sources: any[];
    avatar: string;
    cover: string;
    liveId: string;
    uid: string;
  }> {
    // 节点级熔断：冷却期间直接快速失败，不再尝试任何端点
    if (isNodeCooledDown()) {
      throw new Error(
        `抖音节点风控冷却中，剩余 ${Math.ceil(getNodeCooldownRemainingMs() / 1000)}s，暂缓探测`,
      );
    }

    const maxAttempts = this.endpoints.length;
    const tried = new Set<APIType>();
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const endpointStatus = this.getNextEndpoint(tried);

      if (!endpointStatus) {
        break;
      }

      const apiType = endpointStatus.endpoint.name;
      tried.add(apiType);

      try {
        const result = await getRoomInfo(webRoomId, {
          ...opts,
          api: apiType,
        });

        // 调用成功，记录成功状态
        this.recordSuccess(apiType);
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        this.recordFailure(apiType, lastError);
        // 上报节点级熔断（同一冷却窗口内并发失败自动合并，不重复升级）
        reportNodeRisk(lastError, `loadBalancer:${apiType}`);

        console.warn(
          `[DouYin][负载均衡] API ${apiType} 失败(${attempt + 1}/${maxAttempts})：${summarizeError(lastError)}`,
        );
      }
    }

    if (!lastError) {
      throw new Error("所有 API 端点都不可用，请稍后重试");
    }
    throw new Error(`所有 API 调用都失败了。最后一个错误: ${summarizeError(lastError)}`);
  }

  /**
   * 获取当前端点状态（用于调试和监控）
   */
  getEndpointStatus(): APIEndpointStatus[] {
    return this.endpoints.map((status) => ({ ...status }));
  }

  /**
   * 手动重置某个端点的状态
   */
  resetEndpoint(apiType: APIType): void {
    const status = this.endpoints.find((s) => s.endpoint.name === apiType);
    if (status) {
      status.failureCount = 0;
      status.lastFailureTime = 0;
      status.isBlocked = false;
      status.nextRetryTime = 0;
      status.riskCooldownUntil = undefined;
      status.riskFailLevel = 0;
    }
  }

  /**
   * 重置所有端点状态
   */
  resetAllEndpoints(): void {
    this.endpoints.forEach((status) => {
      status.failureCount = 0;
      status.lastFailureTime = 0;
      status.isBlocked = false;
      status.nextRetryTime = 0;
      status.riskCooldownUntil = undefined;
      status.riskFailLevel = 0;
    });
  }

  /**
   * 更新端点配置
   */
  updateEndpointConfig(apiType: APIType, updates: Partial<APIEndpoint>): void {
    const status = this.endpoints.find((s) => s.endpoint.name === apiType);
    if (status) {
      Object.assign(status.endpoint, updates);
    }
  }

  /**
   * 获取负载均衡器配置
   */
  getConfig(): LoadBalancerConfig {
    return { ...this.config };
  }

  /**
   * 更新负载均衡器配置
   */
  updateConfig(updates: Partial<LoadBalancerConfig>): void {
    Object.assign(this.config, updates);
  }
}

// 创建全局单例实例
export const globalLoadBalancer = new APILoadBalancer();
