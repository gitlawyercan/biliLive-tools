<!-- 抖音直播录制加固监控：节点熔断、限速预算、每分钟请求、风险类型统计与 SecSDK 签名调试 -->
<template>
  <div>
    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <div style="display: flex; align-items: center; gap: 10px">
          <span>抖音加固风控</span>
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
        <span>直播页 SSR 独立通道限频 / Web 参数指纹</span>
      </template>
      <div class="limit-grid">
        <div class="limit-item">
          <div class="limit-title">SSR 通道状态</div>
          <n-tag size="small" :type="ssrGuard.cooling ? 'error' : 'success'">
            {{
              ssrGuard.cooling
                ? `冷却中 剩余 ${formatCooldown(ssrGuard.cooldownRemainMs)}`
                : "正常"
            }}
          </n-tag>
          <div class="limit-sub">
            并发 {{ ssrGuard.active ?? 0 }} / {{ ssrGuard.config?.maxConcurrency ?? 1 }} · 风险等级
            {{ ssrGuard.riskLevel ?? 0 }} · 冷却档位
            {{ ssrCooldownLadderText }} 分钟
          </div>
          <div class="limit-sub">
            全局间隔 {{ ssrGuard.config?.minIntervalMs ?? 0 }}ms · 单房间间隔
            {{ Math.round((ssrGuard.config?.roomIntervalMs ?? 0) / 60000) }} 分钟 · 最近风险类型
            {{ ssrGuard.lastRiskType ?? "-" }}
          </div>
          <div class="limit-sub">
            最近调用 {{ formatTime(ssrGuard.metrics?.lastCallAt) }} · 最近成功
            {{ formatTime(ssrGuard.metrics?.lastSuccessAt) }} · 最近风险
            {{ formatTime(ssrGuard.lastRiskAt) }}
          </div>
          <div v-if="ssrGuard.lastError" class="limit-sub" :title="ssrGuard.lastError">
            最近错误：{{ ssrGuard.lastError }}
          </div>
        </div>
        <div class="limit-item">
          <div class="limit-title">SSR 调用统计</div>
          <div class="limit-sub">
            总调用 {{ ssrGuard.metrics?.totalCalls ?? 0 }} · 成功
            {{ ssrGuard.metrics?.successCalls ?? 0 }} · 失败
            {{ ssrGuard.metrics?.failedCalls ?? 0 }} · 风控
            {{ ssrGuard.metrics?.riskCount ?? 0 }}
          </div>
          <div class="limit-sub">
            限频跳过 {{ ssrGuard.metrics?.skippedRateLimited ?? 0 }} · 节点冷却跳过
            {{ ssrGuard.metrics?.skippedNodeCooldown ?? 0 }} · 跟踪房间
            {{ ssrGuard.trackedRooms ?? 0 }}
          </div>
        </div>
        <div class="limit-item">
          <div class="limit-title">Web 端参数指纹（webcast/room/web/enter）</div>
          <div class="stat-sub profile-lines">
            <div>
              浏览器：{{ webProfile.browserName ?? "-" }} {{ webProfile.browserVersion ?? "-" }}
              （{{ webProfile.browserPlatform ?? "-" }}）
            </div>
            <div>
              指纹种子：{{ webProfile.fingerprintSeed ?? "-" }}
              （{{ webProfile.seedSource === "env" ? "DOUYIN_WEB_SEED" : "默认" }}）
            </div>
            <div>
              客户端：version_name {{ webProfile.versionName ?? "-" }} · version_code
              {{ webProfile.versionCode ?? "-" }} · update_version_code
              {{ webProfile.updateVersionCode ?? "-" }}
            </div>
            <div>webcast_sdk_version：{{ webProfile.webcastSdkVersion ?? "-" }}</div>
            <div>
              语言 / 分辨率：{{ webProfile.language ?? "-" }} · {{ webProfile.screen ?? "-" }}
            </div>
            <div v-if="webProfile.hardware">硬件 / 时区：{{ webProfile.hardware }}</div>
            <div v-if="webProfile.os">系统 / 内核：{{ webProfile.os }}</div>
            <div
              v-if="webProfile.coherenceWarnings?.length"
              style="color: #d03050"
              :title="webProfile.coherenceWarnings.join('；')"
            >
              指纹自检：{{ webProfile.coherenceWarnings.join("；") }}
            </div>
            <div v-if="webProfile.envKeys?.length" :title="webProfile.envKeys.join(', ')">
              支持环境变量覆盖：{{ webProfile.envKeys.join("、") }}
            </div>
          </div>
        </div>
      </div>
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

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <span>抖音账号池（多账号 Cookie）</span>
          <span class="stat-sub">{{ poolSummaryText }}</span>
        </div>
      </template>
      <template #header-extra>
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
          <n-button size="small" quaternary :loading="poolLoading" @click="loadPool">
            重新加载
          </n-button>
          <n-button size="small" :loading="poolProbing" @click="probePool">立即测活</n-button>
          <n-button size="small" type="warning" @click="resetPoolCooldown">重置池冷却</n-button>
          <n-button size="small" type="primary" :loading="poolSaving" @click="savePool">
            保存账号池
          </n-button>
        </div>
      </template>

      <div v-if="poolAccounts.length === 0" class="empty-tip">
        还没有配置账号：点击下方「添加账号」粘贴抖音 Cookie。不配置时仍使用设置里的单 Cookie。
      </div>
      <div v-for="(row, index) in poolAccounts" :key="row._key" class="pool-row">
        <div class="pool-row-head">
          <n-switch v-model:value="row.enabled" size="small" />
          <n-input
            v-model:value="row.name"
            size="small"
            placeholder="备注名（如 账号A）"
            style="width: 150px"
          />
          <span class="pool-row-index">#{{ index + 1 }}</span>
          <div class="pool-row-status">
            <n-tag v-if="!row.enabled" size="small">已停用</n-tag>
            <template v-else-if="rowStatus(row)">
              <n-tag
                size="small"
                :type="statusTagType(rowStatus(row))"
                :title="statusTagTitle(rowStatus(row))"
              >
                {{ statusTagText(rowStatus(row)) }}
              </n-tag>
              <span class="stat-sub" :title="assignedRoomsTitle(rowStatus(row))">
                成功 {{ rowStatus(row).successCount }} · 失败 {{ rowStatus(row).failureCount }} ·
                分配 {{ rowStatus(row).assignedRoomCount }} 个直播间
              </span>
              <span class="stat-sub">
                最近使用 {{ formatTime(rowStatus(row).lastUsedAt) }} · 最近成功
                {{ formatTime(rowStatus(row).lastSuccessAt) }} · 测活
                {{ probeShortText(rowStatus(row)) }} · 标识
                {{ rowStatus(row).maskedCookie ?? "-" }}
              </span>
              <span
                v-if="rowStatus(row).lastError"
                class="stat-sub"
                :title="rowStatus(row).lastError"
              >
                · {{ shortPoolError(rowStatus(row).lastError) }}
              </span>
            </template>
            <n-tag v-else size="small" type="default">未保存</n-tag>
          </div>
          <n-button size="small" quaternary type="error" @click="removePoolAccount(index)">
            删除
          </n-button>
        </div>
        <n-input
          v-model:value="row.cookie"
          type="textarea"
          size="small"
          :autosize="{ minRows: 1, maxRows: 3 }"
          placeholder="粘贴完整 Cookie（sessionid=...; ...），仅保存在本地配置"
        />
      </div>

      <div class="pool-footer">
        <n-button size="small" dashed @click="addPoolAccount">+ 添加账号</n-button>
        <span class="stat-sub">
          启用 {{ enabledPoolCount }} / 共 {{ poolAccounts.length }} 个账号；新账号按直播间号哈希均匀分配，
          风控失败自动冷却并切下一条（5 → 15 → 60 分钟）
        </span>
      </div>
      <div class="stat-sub" style="margin-top: 6px">{{ probeStatusText }}</div>
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
      <template #header>
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <span>团播账号轮询（关注直播列表 → tuanboid.json）</span>
          <span class="stat-sub">{{ tuanboStatusText }}</span>
        </div>
      </template>
      <template #header-extra>
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
          <n-button size="small" quaternary :loading="tuanboLoading" @click="loadTuanboPoll">
            重新加载
          </n-button>
          <n-button size="small" :loading="tuanboRunning" @click="runTuanboNow">立即轮询</n-button>
          <n-button size="small" type="primary" :loading="tuanboSaving" @click="saveTuanboPoll">
            保存设置
          </n-button>
        </div>
      </template>

      <div style="display: flex; align-items: center; gap: 18px; flex-wrap: wrap; margin-bottom: 10px">
        <div style="display: flex; align-items: center; gap: 8px">
          <span class="stat-sub">启用轮询</span>
          <n-switch v-model:value="tuanboForm.enabled" size="small" />
        </div>
        <div style="display: flex; align-items: center; gap: 8px">
          <span class="stat-sub">轮询 Cookie</span>
          <n-select
            v-model:value="tuanboForm.cookie"
            size="small"
            style="width: 240px"
            :options="tuanboCookieOptions"
            placeholder="自动选择第一个启用账号"
            clearable
          />
        </div>
        <div style="display: flex; align-items: center; gap: 8px">
          <span class="stat-sub">轮询间隔（秒）</span>
          <n-input-number
            v-model:value="tuanboForm.interval"
            size="small"
            :min="30"
            :max="86400"
            :step="30"
            style="width: 140px"
          />
        </div>
      </div>
      <div class="stat-sub" style="margin-bottom: 4px">{{ tuanboDetailText }}</div>
      <div class="stat-sub">
        轮询用所选账号的登录 Cookie 拉取「关注页正在直播」列表，识别属于团播的账号并把团播主号写入数据目录的
        tuanboid.json；间隔最小 30 秒。
      </div>
    </n-card>

    <n-card size="small" :bordered="true" style="margin-bottom: 12px">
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
        自动签名状态：
        <n-tag size="small" :type="status?.secsdk?.enabled ? 'success' : 'warning'">
          {{ status?.secsdk?.enabled ? "已启用" : "未启用" }}
        </n-tag>
        · projectId {{ status?.secsdk?.projectId ?? 34 }} · salt
        {{ status?.secsdk?.saltConfigured ? "已配置" : "未配置" }}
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
import type {
  DouyinCookiePoolResponse,
  DouyinSecSdkSignResult,
} from "@renderer/apis/douyin";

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
const ssrGuard = computed<any>(() => ({
  ...(status.value?.ssrGuard ?? {}),
  cooling: (status.value?.ssrGuard?.cooldownRemainMs ?? 0) > 0,
}));
const ssrCooldownLadderText = computed(() => {
  const ladder: number[] = ssrGuard.value?.config?.cooldownLadderMs ?? [];
  return ladder.length ? ladder.map((ms) => Math.round(ms / 60000)).join(" → ") : "-";
});
const webProfile = computed<any>(() => status.value?.webProfile ?? {});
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
      "将清空节点冷却档位、限速队列、负载均衡端点状态、SSR 通道冷却/房间间隔与 5 秒房间状态缓存，不会清空历史指标。",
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

// ---------------------------------------------------------------------------
// 抖音账号池（多账号 Cookie）
// ---------------------------------------------------------------------------
interface PoolRow {
  _key: string;
  id?: string;
  savedCookie?: string;
  name: string;
  cookie: string;
  enabled: boolean;
}

let poolKeySeed = 0;
const poolAccounts = ref<PoolRow[]>([]);
const poolLoading = ref(false);
const poolSaving = ref(false);
const poolProbing = ref(false);

const poolSnapshot = computed<any>(() => status.value?.cookiePool ?? null);
const poolStatusMap = computed(() => {
  const map = new Map<string, any>();
  for (const account of poolSnapshot.value?.accounts ?? []) {
    map.set(account.id, account);
  }
  return map;
});
const enabledPoolCount = computed(
  () => poolAccounts.value.filter((row) => row.enabled).length,
);
const poolSummaryText = computed(() => {
  const summary = poolSnapshot.value?.summary;
  if (!summary) return "尚未加载";
  return `启用 ${summary.enabled}/${summary.total} · 冷却 ${summary.cooling} · 已分配 ${summary.assignedRooms} 个直播间`;
});
const probeStatusText = computed(() => {
  const probe = poolSnapshot.value?.probe;
  if (!probe) return "定时测活：状态未知";
  if (!probe.enabled) {
    return "定时测活：未开启（可选，设置环境变量 DOUYIN_COOKIE_PROBE_INTERVAL_MS=1800000 开启，最小 60000 毫秒；也可点击「立即测活」）";
  }
  const minutes = Math.max(1, Math.round((probe.intervalMs ?? 0) / 60000));
  const lastRun = probe.lastRunAt ? new Date(probe.lastRunAt).toLocaleString() : "尚未运行";
  const last = probe.lastResult;
  const lastText = last
    ? `，上次成功 ${last.ok} / 失败 ${last.failed} / 无法判定 ${last.inconclusive}`
    : "";
  return `定时测活：已开启，每 ${minutes} 分钟；上次 ${lastRun}${lastText}`;
});

const rowStatus = (row: PoolRow): any => {
  if (!row.id || !row.savedCookie || row.cookie.trim() !== row.savedCookie) return null;
  return poolStatusMap.value.get(row.id) ?? null;
};

const statusTagType = (info: any): "success" | "warning" | "error" | "default" => {
  if (!info) return "default";
  if (info.status === "cooling") return "error";
  if (info.status === "degraded") return "warning";
  return "success";
};

const formatTime = (ts?: number): string => {
  if (!ts) return "-";
  return new Date(ts).toLocaleString();
};

const statusTagTitle = (info: any): string => {
  if (!info) return "";
  const parts: string[] = [];
  if (info.cooldownUntil) parts.push(`冷却至 ${formatTime(info.cooldownUntil)}`);
  if (info.lastFailureAt) parts.push(`最近失败 ${formatTime(info.lastFailureAt)}`);
  if (info.lastProbeError) parts.push(`最近测活错误：${info.lastProbeError}`);
  return parts.join("；") || "账号状态正常";
};

const assignedRoomsTitle = (info: any): string => {
  const rooms: string[] = info?.assignedRooms ?? [];
  return rooms.length ? `已分配直播间：${rooms.join("、")}` : "尚未分配直播间";
};

const probeShortText = (info: any): string => {
  if (!info?.lastProbeAt) return "未测活";
  const result =
    info.lastProbeOk === true ? "成功" : info.lastProbeOk === false ? "失败" : "无法判定";
  return `${result}（${formatTime(info.lastProbeAt)}）`;
};

const formatCooldown = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.ceil((ms ?? 0) / 1000));
  if (totalSeconds >= 60) {
    return `${Math.floor(totalSeconds / 60)}分${totalSeconds % 60}秒`;
  }
  return `${totalSeconds}秒`;
};

const statusTagText = (info: any): string => {
  if (!info) return "";
  if (info.status === "cooling") return `冷却中 剩余 ${formatCooldown(info.cooldownRemainMs)}`;
  if (info.status === "degraded") return `曾失败（连续 ${info.failures} 次）`;
  if (info.assignedRoomCount > 0) return `正常使用中（${info.assignedRoomCount} 个房间）`;
  return "正常（空闲）";
};

const shortPoolError = (message?: string): string => {
  if (!message) return "";
  const text = message.replace(/\s+/g, " ").trim();
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

const applyPoolResponse = (res: DouyinCookiePoolResponse) => {
  poolAccounts.value = (res.accounts ?? []).map((account) => ({
    _key: `saved-${account.id}-${++poolKeySeed}`,
    id: account.id,
    savedCookie: account.cookie,
    name: account.name ?? "",
    cookie: account.cookie,
    enabled: account.enabled !== false,
  }));
  if (res.status && status.value) {
    status.value = { ...status.value, cookiePool: res.status };
  }
};

const loadPool = async () => {
  poolLoading.value = true;
  try {
    const res = await douyinApi.getCookiePool();
    applyPoolResponse(res);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: `加载账号池失败：${message}`, duration: 3000 });
  } finally {
    poolLoading.value = false;
  }
};

const addPoolAccount = () => {
  poolAccounts.value.push({
    _key: `new-${++poolKeySeed}`,
    name: `账号${poolAccounts.value.length + 1}`,
    cookie: "",
    enabled: true,
  });
};

const removePoolAccount = (index: number) => {
  poolAccounts.value.splice(index, 1);
};

const savePool = async () => {
  const validRows = poolAccounts.value.filter((row) => row.cookie.trim().length > 0);
  if (poolAccounts.value.length > 0 && validRows.length === 0) {
    notice.warning({ title: "Cookie 不能为空，请填写或删除空行", duration: 2500 });
    return;
  }
  const skipped = poolAccounts.value.length - validRows.length;
  poolSaving.value = true;
  try {
    const res = await douyinApi.saveCookiePool(
      validRows.map((row) => ({
        name: row.name.trim(),
        cookie: row.cookie.trim(),
        enabled: row.enabled,
      })),
    );
    applyPoolResponse(res);
    if (skipped > 0) {
      notice.info({ title: `已忽略 ${skipped} 个空 Cookie 行`, duration: 2500 });
    }
    notice.success({ title: `已保存 ${res.accounts.length} 个抖音账号`, duration: 2000 });
    await refresh();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    poolSaving.value = false;
  }
};

const resetPoolCooldown = async () => {
  const [ok] = await confirm.warning({
    title: "确认重置账号池状态？",
    content:
      "将清空所有账号的冷却、失败计数、测活结果与直播间分配游标，下一次检查会重新按直播间号哈希分配账号。",
  });
  if (!ok) return;
  try {
    const res = await douyinApi.resetCookiePool();
    if (status.value) status.value = { ...status.value, cookiePool: res.status };
    notice.success({ title: "已重置账号池冷却与分配", duration: 2000 });
    await refresh();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  }
};

const probePool = async () => {
  poolProbing.value = true;
  try {
    const res = await douyinApi.probeCookiePool();
    if (res.status && status.value) {
      status.value = { ...status.value, cookiePool: res.status };
    }
    const result = res.result;
    if (result.skipped) {
      notice.info({ title: result.reason || "测活正在进行中", duration: 2500 });
    } else if (result.checked === 0) {
      notice.info({ title: "没有启用中的账号可测活", duration: 2500 });
    } else {
      const title = `测活完成：成功 ${result.ok}，失败 ${result.failed}，无法判定 ${result.inconclusive}`;
      if (result.failed > 0) notice.warning({ title, duration: 3500 });
      else notice.success({ title, duration: 2500 });
    }
    await refresh();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    poolProbing.value = false;
  }
};

// ---------------------------------------------------------------------------
// 团播账号轮询（关注直播列表 → tuanboid.json）
// ---------------------------------------------------------------------------
const tuanboForm = ref<{ enabled: boolean; cookie: string | null; interval: number }>({
  enabled: false,
  cookie: null,
  interval: 300,
});
const tuanboState = ref<any>(null);
const tuanboLoading = ref(false);
const tuanboSaving = ref(false);
const tuanboRunning = ref(false);

const tuanboCookieOptions = computed(() =>
  poolAccounts.value.map((row) => ({
    label: `${row.name || row.id || "未命名"}${row.enabled ? "" : "（已停用）"}`,
    value: row.name || row.id || "",
  })),
);

const tuanboStatusText = computed(() => {
  const st = tuanboState.value;
  if (!st) return "尚未加载";
  if (st.running) return "轮询进行中…";
  if (st.lastRunAt) return `上次轮询 ${new Date(st.lastRunAt).toLocaleString()}`;
  return "尚未运行";
});

const tuanboDetailText = computed(() => {
  const st = tuanboState.value;
  if (!st) return "";
  const parts: string[] = [];
  if (st.lastError) parts.push(`最近错误：${st.lastError}`);
  const last = st.lastResult;
  if (last) {
    parts.push(
      `关注直播 ${last.followedLive} 条 · 核对房间 ${last.roomsChecked} 个 · 发现团播 ${last.tuanboFound} 个（新增 ${last.newFound}）` +
        (last.failedRooms?.length ? ` · 失败房间 ${last.failedRooms.length} 个` : ""),
    );
  }
  if (st.lastAccount) parts.push(`轮询账号：${st.lastAccount}`);
  if (st.file) parts.push(`文件：${st.file}`);
  return parts.join("；");
});

const applyTuanboPayload = (payload: any) => {
  if (payload?.config) {
    tuanboForm.value = {
      enabled: payload.config.enabled === true,
      cookie: payload.config.cookie || null,
      interval: payload.config.interval ?? 300,
    };
  }
  if (payload?.state) tuanboState.value = payload.state;
};

const loadTuanboPoll = async () => {
  tuanboLoading.value = true;
  try {
    const res = await douyinApi.getTuanboPoll();
    applyTuanboPayload(res);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: `加载团播轮询配置失败：${message}`, duration: 3000 });
  } finally {
    tuanboLoading.value = false;
  }
};

const saveTuanboPoll = async () => {
  const interval = Number(tuanboForm.value.interval) || 300;
  if (interval < 30 || interval > 86400) {
    notice.warning({ title: "轮询间隔需在 30~86400 秒之间", duration: 2500 });
    return;
  }
  tuanboSaving.value = true;
  try {
    const res = await douyinApi.saveTuanboPoll({
      enabled: tuanboForm.value.enabled,
      cookie: tuanboForm.value.cookie || "",
      interval,
    });
    applyTuanboPayload(res);
    notice.success({ title: "团播轮询设置已保存", duration: 2000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: message, duration: 3000 });
  } finally {
    tuanboSaving.value = false;
  }
};

const runTuanboNow = async () => {
  tuanboRunning.value = true;
  try {
    const res = await douyinApi.runTuanboPoll();
    if (res.state) tuanboState.value = res.state;
    const r = res.result;
    notice.success({
      title: `轮询完成：发现团播 ${r.tuanboFound} 个（新增 ${r.newFound}）`,
      duration: 2500,
    });
    if (r.newFound > 0) await loadTuanboPoll();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notice.error({ title: `轮询失败：${message}`, duration: 3500 });
  } finally {
    tuanboRunning.value = false;
  }
};

onMounted(() => {
  void refresh();
  void loadPool();
  void loadTuanboPoll();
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
.pool-row {
  border: 1px solid var(--border-color, #efeff5);
  border-radius: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pool-row-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pool-row-index {
  font-size: 12px;
  color: var(--text-3, #999);
}
.pool-row-status {
  flex: 1;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pool-footer {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.profile-lines {
  display: flex;
  flex-direction: column;
  gap: 3px;
  line-height: 1.6;
  word-break: break-all;
}
</style>
