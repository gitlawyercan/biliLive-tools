<!-- 抖音直播录制加固监控：节点熔断、限速预算、每分钟请求、风险类型统计与 SecSDK 签名调试 -->
<template>
  <div>
    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <div style="display: flex; align-items: center; gap: 10px">
          <span>抖音加固监控</span>
          <span style="font-size: 12px; color: var(--text-3, #999)">
            {{ lastUpdated ? `更新于 ${lastUpdated}` : "尚未加载" }}
          </span>
        </div>
      </template>
      <template #header-extra>
        <div style="display: flex; align-items: center; gap: 10px">
          <n-checkbox v-model:checked="autoRefresh">自动刷新(5s)</n-checkbox>
          <n-button size="small" :loading="loading" @click="refresh">刷新</n-button>
          <n-button size="small" type="warning" :loading="resetting" @click="resetGuard">
            重置冷却与缓存
          </n-button>
        </div>
      </template>

      <n-alert
        v-if="node?.node?.cooledDown"
        type="error"
        :bordered="false"
        style="margin-bottom: 10px"
      >
        节点风控冷却中：剩余 {{ node.node.remainingSeconds }} 秒（第 {{ node.node.level }} /
        {{ node.node.maxLevel }} 级，档位 {{ node.node.ladderMinutes.join("→") }} 分钟）
        <span v-if="node.node.lastRiskType">
          ，最近触发类型：{{ node.node.lastRiskType }}
        </span>
      </n-alert>
      <n-alert v-else type="success" :bordered="false" style="margin-bottom: 10px">
        节点正常：当前未处于风控冷却，限速与熔断处于工作状态
      </n-alert>

      <n-grid :cols="4" :x-gap="12" :y-gap="12" responsive="screen" item-responsive>
        <n-grid-item span="4 s:2 m:1">
          <div class="stat-card">
            <div class="stat-label">最近 1 分钟请求数</div>
            <div class="stat-value">{{ metrics?.requestsLastMinute ?? 0 }}</div>
            <div class="stat-sub">预算上限 {{ node?.limiters.requestPerSecond.limit ?? 5 }} req/s</div>
          </div>
        </n-grid-item>
        <n-grid-item span="4 s:2 m:1">
          <div class="stat-card">
            <div class="stat-label">节点熔断次数</div>
            <div class="stat-value">{{ node?.metrics.cooldownCount ?? 0 }}</div>
            <div class="stat-sub">合并的并发事件 {{ node?.metrics.mergedRiskEvents ?? 0 }}</div>
          </div>
        </n-grid-item>
        <n-grid-item span="4 s:2 m:1">
          <div class="stat-card">
            <div class="stat-label">累计请求 / 房间启动</div>
            <div class="stat-value">
              {{ node?.metrics.totalRequests ?? 0 }} / {{ node?.metrics.roomStarts ?? 0 }}
            </div>
            <div class="stat-sub">
              成功 {{ node?.metrics.successResponses ?? 0 }} · 失败
              {{ node?.metrics.failureResponses ?? 0 }}
            </div>
          </div>
        </n-grid-item>
        <n-grid-item span="4 s:2 m:1">
          <div class="stat-card">
            <div class="stat-label">状态缓存 / ttwid 池</div>
            <div class="stat-value">
              {{ status?.roomCache?.validEntries ?? 0 }} / {{ status?.ttwidPool?.length ?? 0 }}
            </div>
            <div class="stat-sub">
              缓存 TTL {{ status?.roomCache?.ttlMs ?? 5000 }}ms · CDP 兜底
              {{ status?.cdpFallback?.available ? "可用" : "不可用" }}
            </div>
          </div>
        </n-grid-item>
      </n-grid>
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <span>最近 60 秒请求分布（逐秒）</span>
      </template>
      <div class="bars">
        <div
          v-for="item in series"
          :key="item.second"
          class="bar-wrap"
          :title="`${item.time} · ${item.count} 次`"
        >
          <div class="bar" :style="{ height: barHeight(item.count) }"></div>
        </div>
      </div>
      <div class="bars-axis">
        <span>{{ series[0]?.time ?? "" }}</span>
        <span>每秒请求数（上限 {{ node?.limiters.requestPerSecond.limit ?? 5 }}/s）</span>
        <span>{{ series[series.length - 1]?.time ?? "" }}</span>
      </div>
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <span>限速预算与风险类型统计</span>
      </template>
      <div class="limit-grid">
        <div class="limit-item">
          <div class="limit-title">全节点请求预算</div>
          <n-progress
            type="line"
            :percentage="limitPercent(node?.limiters.requestPerSecond)"
            :status="node?.limiters.requestPerSecond.waiting > 0 ? 'warning' : 'success'"
          />
          <div class="limit-sub">
            当前窗口 {{ node?.limiters.requestPerSecond.used ?? 0 }} /
            {{ node?.limiters.requestPerSecond.limit ?? 5 }}，排队
            {{ node?.limiters.requestPerSecond.waiting ?? 0 }}
          </div>
        </div>
        <div class="limit-item">
          <div class="limit-title">房间启动限速</div>
          <n-progress
            type="line"
            :percentage="limitPercent(node?.limiters.roomStartPerSecond)"
            :status="node?.limiters.roomStartPerSecond.waiting > 0 ? 'warning' : 'success'"
          />
          <div class="limit-sub">
            当前窗口 {{ node?.limiters.roomStartPerSecond.used ?? 0 }} /
            {{ node?.limiters.roomStartPerSecond.limit ?? 2 }}，排队
            {{ node?.limiters.roomStartPerSecond.waiting ?? 0 }}
          </div>
        </div>
        <div class="limit-item">
          <div class="limit-title">风险类型统计</div>
          <div v-if="riskEntries.length === 0" class="limit-sub">暂无风控信号</div>
          <div v-else class="risk-tags">
            <n-tag v-for="[type, count] in riskEntries" :key="type" size="small" type="error">
              {{ type }} × {{ count }}
            </n-tag>
          </div>
        </div>
        <div class="limit-item">
          <div class="limit-title">状态码分布</div>
          <div v-if="statusEntries.length === 0" class="limit-sub">暂无请求记录</div>
          <div v-else class="risk-tags">
            <n-tag v-for="[code, count] in statusEntries" :key="code" size="small" type="info">
              {{ code }} × {{ count }}
            </n-tag>
          </div>
        </div>
      </div>
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <span>负载均衡端点状态</span>
      </template>
      <n-data-table
        :columns="endpointColumns"
        :data="status?.endpoints ?? []"
        :row-key="(row: any) => row.endpoint?.name"
        :pagination="false"
        size="small"
      />
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <span>最近风控触发记录</span>
      </template>
      <n-data-table
        :columns="triggerColumns"
        :data="triggerRows"
        :row-key="(row: any) => `${row.at}-${row.type}-${row.level}`"
        :pagination="false"
        :max-height="260"
        size="small"
      />
      <div v-if="triggerRows.length === 0" class="empty-tip">最近没有风控触发记录</div>
    </n-card>

    <n-card size="small" :bordered="true">
      <template #header>
        <span>SecSDK 签名调试（x-secsdk-web-signature）</span>
      </template>
      <div class="sign-form">
        <n-input
          v-model:value="signForm.url"
          placeholder="目标 URL（如 https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=xxx）"
          clearable
        />
        <n-input
          v-model:value="signForm.uifid"
          placeholder="uifid（Cookie 中的 UIFID / UIFID_TEMP，仅用于本地调试，不会保存）"
          clearable
        />
        <div class="sign-row">
          <n-input
            v-model:value="signForm.timestamp"
            placeholder="timestamp（可选，秒级；留空使用当前时间）"
            clearable
          />
          <n-input
            v-model:value="signForm.salt"
            placeholder="salt 临时覆盖（可选，换盐调试用）"
            clearable
          />
          <n-button type="primary" :loading="signing" @click="runSign">计算签名</n-button>
        </div>
      </div>
      <div v-if="signResult" class="sign-result">
        <div><b>timestamp：</b>{{ signResult.timestamp }}</div>
        <div><b>规范化 query：</b><pre>{{ signResult.canonicalQuery }}</pre></div>
        <div><b>签名原文 query：</b><pre>{{ signResult.signedQuery }}</pre></div>
        <div><b>signature：</b><code>{{ signResult.signature }}</code></div>
        <div><b>最终 URL：</b><pre>{{ signResult.url }}</pre></div>
        <div class="stat-sub">
          salt 来源：{{ signResult.saltOverride ? "请求临时覆盖" : signResult.saltConfigured ? "环境变量 DOUYIN_SECSDK_SALT" : "未配置" }}
        </div>
      </div>
      <div class="stat-sub" style="margin-top: 8px">
        SecSDK 盐值需从抖音前端 runtime_bundler_34.js 提取并配置到环境变量
        <code>DOUYIN_SECSDK_SALT</code>；直播 webcast 接口仍使用 a_bogus，不会叠加该签名。
      </div>
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { useConfirm } from "@renderer/hooks";
import { douyinApi } from "@renderer/apis";
import type { DouyinSecSdkSignResult } from "@renderer/apis/douyin";

defineOptions({
  name: "DouyinGuard",
});

const notice = useNotification();
const confirm = useConfirm();

const status = ref<any>(null);
const metrics = ref<any>(null);
const loading = ref(false);
const resetting = ref(false);
const autoRefresh = ref(true);
const lastUpdated = ref("");
let timer: ReturnType<typeof setInterval> | null = null;

const node = computed(() => metrics.value?.nodeGuard ?? status.value?.nodeGuard ?? null);
const series = computed<any[]>(() => metrics.value?.requestsPerSecondSeries ?? []);
const riskEntries = computed<[string, number][]>(() =>
  Object.entries(node.value?.metrics?.riskTypeCounts ?? {}),
);
const statusEntries = computed<[string, number][]>(() =>
  Object.entries(node.value?.metrics?.statusCounts ?? {}),
);
const triggerRows = computed<any[]>(() => node.value?.recentTriggers ?? []);
const maxBar = computed(() => Math.max(1, ...series.value.map((item: any) => item.count ?? 0)));

const barHeight = (count: number): string => {
  if (!count) return "2px";
  return `${Math.max(4, Math.round((count / maxBar.value) * 56))}px`;
};

const limitPercent = (limiter: any): number => {
  if (!limiter || !limiter.limit) return 0;
  return Math.min(100, Math.round((limiter.used / limiter.limit) * 100));
};

const endpointColumns = [
  { title: "接口", key: "api", render: (row: any) => row.endpoint?.name ?? "-" },
  {
    title: "状态",
    key: "state",
    render: (row: any) => {
      const cool = row.riskCooldownUntil && row.riskCooldownUntil > Date.now();
      if (cool) return `风控冷却至 ${new Date(row.riskCooldownUntil).toLocaleTimeString()}`;
      if (row.isBlocked) return "封禁中";
      return "可用";
    },
  },
  { title: "失败计数", key: "failureCount" },
  { title: "风控等级", key: "riskFailLevel", render: (row: any) => row.riskFailLevel ?? 0 },
  {
    title: "下次重试",
    key: "nextRetryTime",
    render: (row: any) =>
      row.nextRetryTime ? new Date(row.nextRetryTime).toLocaleTimeString() : "-",
  },
];

const triggerColumns = [
  {
    title: "时间",
    key: "timestamp",
    width: 170,
    render: (row: any) => new Date(row.at).toLocaleString(),
  },
  { title: "类型", key: "type", width: 110 },
  { title: "档位", key: "level", width: 70 },
  {
    title: "冷却",
    key: "cooldownMs",
    width: 90,
    render: (row: any) => `${Math.round((row.cooldownMs ?? 0) / 60000)} 分钟`,
  },
  { title: "来源", key: "source", width: 160 },
  {
    title: "合并",
    key: "merged",
    width: 70,
    render: (row: any) => (row.merged ? "是" : "-"),
  },
  { title: "摘要", key: "message" },
];

const refresh = async () => {
  loading.value = true;
  try {
    const [s, m] = await Promise.all([douyinApi.getStatus(), douyinApi.getMetrics()]);
    status.value = s;
    metrics.value = m;
    lastUpdated.value = new Date().toLocaleTimeString();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    loading.value = false;
  }
};

const resetGuard = async () => {
  const [ok] = await confirm.warning({
    title: "确认重置？",
    content:
      "将清空节点冷却档位、限速队列、负载均衡端点状态与 5 秒房间状态缓存，不会清空历史指标。",
  });
  if (!ok) return;
  resetting.value = true;
  try {
    await douyinApi.resetGuard({ resetMetrics: false });
    notice.success({ title: "已重置节点冷却与缓存", duration: 2000 });
    await refresh();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    resetting.value = false;
  }
};

const signForm = ref({
  url: "",
  uifid: "",
  timestamp: "",
  salt: "",
});
const signResult = ref<DouyinSecSdkSignResult | null>(null);
const signing = ref(false);

const runSign = async () => {
  if (!signForm.value.url.trim()) {
    notice.warning({ title: "请输入目标 URL", duration: 2000 });
    return;
  }
  if (!signForm.value.uifid.trim()) {
    notice.warning({ title: "请输入 uifid", duration: 2000 });
    return;
  }
  signing.value = true;
  try {
    signResult.value = await douyinApi.signSecSdk({
      url: signForm.value.url.trim(),
      uifid: signForm.value.uifid.trim(),
      timestamp: signForm.value.timestamp.trim() || undefined,
      salt: signForm.value.salt.trim() || undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    signing.value = false;
  }
};

onMounted(() => {
  void refresh();
  timer = setInterval(() => {
    if (autoRefresh.value) void refresh();
  }, 5000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.stat-card {
  border: 1px solid var(--border-color, #efeff5);
  border-radius: 6px;
  padding: 12px;
  background: var(--card-color, transparent);
}
.stat-label {
  font-size: 12px;
  color: var(--text-3, #999);
}
.stat-value {
  font-size: 22px;
  font-weight: 600;
  margin: 4px 0;
}
.stat-sub {
  font-size: 12px;
  color: var(--text-3, #999);
}
.bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 64px;
  padding: 4px 0;
}
.bar-wrap {
  flex: 1;
  height: 100%;
  display: flex;
  align-items: flex-end;
  min-width: 2px;
}
.bar {
  width: 100%;
  background: var(--primary-color, #2080f0);
  border-radius: 2px 2px 0 0;
  transition: height 0.2s;
}
.bars-axis {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-3, #999);
}
.limit-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 14px;
}
.limit-title {
  font-size: 13px;
  margin-bottom: 6px;
}
.limit-sub {
  font-size: 12px;
  color: var(--text-3, #999);
  margin-top: 4px;
}
.risk-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.empty-tip {
  text-align: center;
  color: var(--text-3, #999);
  padding: 16px 0;
}
.sign-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sign-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.sign-row > * {
  flex: 1;
  min-width: 180px;
}
.sign-result {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.7;
}
.sign-result pre {
  margin: 2px 0 6px;
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.08);
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 12px;
}
</style>
