<template>
  <n-modal v-model:show="showModal" :show-icon="false" :closable="false">
    <n-card
      style="width: 1040px; max-width: calc(100vw - 32px)"
      :bordered="false"
      size="huge"
      role="dialog"
      aria-modal="true"
      class="card batch-add-card"
    >
      <h3 class="modal-title">批量添加直播间</h3>

      <div class="result-summary">
        <n-statistic label="解析成功" :value="successCount" class="success-stat">
          <template #suffix>
            <span style="color: #52c41a">个</span>
          </template>
        </n-statistic>
        <n-statistic label="解析失败" :value="failedCount" class="failed-stat">
          <template #suffix>
            <span style="color: #ff4d4f">个</span>
          </template>
        </n-statistic>
      </div>

      <div v-if="rows.length > 0" class="rows-toolbar">
        <n-checkbox
          :checked="allEnabled"
          :indeterminate="indeterminate"
          @update:checked="toggleAll"
        >
          全选（可添加 {{ enabledCount }} / {{ rows.length }} 个）
        </n-checkbox>
        <span class="toolbar-tip">
          每个直播间可单独修改备注与参数；未修改的参数继续跟随全局设置，展开可查看全部高级参数
        </span>
      </div>

      <div class="results-list-content">
        <BatchRecorderRow v-for="row in rows" :key="row.key" :row="row"></BatchRecorderRow>

        <div v-if="failedResults.length > 0" class="failed-section">
          <div class="results-header">
            <h4>解析失败的链接</h4>
            <n-button size="small" type="warning" @click="copyFailedUrls">
              复制失败链接
            </n-button>
          </div>
          <div v-for="(result, index) in failedResults" :key="index" class="failed-item">
            <div class="result-url">{{ result.url }}</div>
            <div class="error-message">错误：{{ result.error }}</div>
          </div>
        </div>
      </div>

      <template #footer>
        <div class="footer">
          <n-button class="btn" @click="cancel">取消</n-button>
          <n-button
            v-if="rows.length > 0"
            type="primary"
            class="btn"
            :loading="adding"
            :disabled="enabledCount === 0"
            @click="addRecorders"
          >
            添加 ({{ enabledCount }}个)
          </n-button>
        </div>
      </template>
    </n-card>
  </n-modal>
</template>

<script setup lang="ts">
import { recoderApi } from "@renderer/apis";
import { useAppConfig } from "@renderer/stores";
import { storeToRefs } from "pinia";
import { cloneDeep } from "lodash-es";
import BatchRecorderRow from "./batchRecorderRow.vue";

import type { BatchResolveChannelResult } from "@biliLive-tools/http/types/recorder.js";

const notice = useNotification();
const { appConfig } = storeToRefs(useAppConfig());

type ParseResult = BatchResolveChannelResult;

interface BatchRow {
  key: string;
  url: string;
  enabled: boolean;
  expanded: boolean;
  error?: string;
  data: Record<string, any>;
}

interface Props {
  results: ParseResult[];
}

const showModal = defineModel<boolean>("visible", { required: true, default: false });
const props = defineProps<Props>();
const emits = defineEmits<{
  (event: "completed"): void;
}>();

const adding = ref(false);
const rows = ref<BatchRow[]>([]);

const successResults = computed(() => props.results.filter((result) => result.success));
const failedResults = computed(() => props.results.filter((result) => !result.success));
const successCount = computed(() => successResults.value.length);
const failedCount = computed(() => failedResults.value.length);
const enabledCount = computed(() => rows.value.filter((row) => row.enabled).length);
const allEnabled = computed(() => rows.value.length > 0 && rows.value.every((row) => row.enabled));
const indeterminate = computed(
  () => rows.value.some((row) => row.enabled) && !allEnabled.value,
);

/**
 * 将解析结果中的「跟随全局」字段填充为当前全局生效值，便于在行内准确展示；
 * 未修改的字段不会写入 noGlobalFollowFields，保存后仍继续跟随全局。
 */
const applyGlobalDefaults = (data: Record<string, any>) => {
  const g: any = appConfig.value?.recorder ?? {};
  const provider = data.providerId;
  const setIfDefined = (key: string, value: any) => {
    if (value !== undefined && value !== null) data[key] = value;
  };

  setIfDefined("segment", g.segment);
  setIfDefined("saveCover", g.saveCover);
  setIfDefined("convert2Mp4", g.convert2Mp4);
  setIfDefined("qualityRetry", g.qualityRetry);
  setIfDefined(
    "disableProvideCommentsWhenRecording",
    g.disableProvideCommentsWhenRecording,
  );
  setIfDefined("saveGiftDanma", g.saveGiftDanma);
  setIfDefined("saveSCDanma", g.saveSCDanma);
  setIfDefined("saveDanmaStats2DB", g.saveDanmaStats2DB);
  setIfDefined("videoFormat", g.videoFormat);
  setIfDefined("recorderType", g.recorderType);
  setIfDefined("useServerTimestamp", g.useServerTimestamp);
  setIfDefined("debugLevel", g.debugLevel);

  if (provider === "Bilibili") {
    setIfDefined("quality", g.bilibili?.quality);
    setIfDefined("uid", g.bilibili?.uid);
    setIfDefined("formatName", g.bilibili?.formatName);
    setIfDefined("codecName", g.bilibili?.codecName);
    setIfDefined("useM3U8Proxy", g.bilibili?.useM3U8Proxy);
    setIfDefined("customHost", g.bilibili?.customHost);
    setIfDefined("segmentOnTitleChange", g.bilibili?.segmentOnTitleChange);
  } else if (provider === "DouYu") {
    setIfDefined("quality", g.douyu?.quality);
    setIfDefined("uid", g.douyu?.uid);
    setIfDefined("source", g.douyu?.source);
    setIfDefined("api", g.douyu?.api);
    setIfDefined("codecName", g.douyu?.codecName);
  } else if (provider === "HuYa") {
    setIfDefined("quality", g.huya?.quality);
    setIfDefined("source", g.huya?.source);
    setIfDefined("api", g.huya?.api);
  } else if (provider === "DouYin") {
    setIfDefined("quality", g.douyin?.quality);
    setIfDefined("formatName", g.douyin?.formatName);
    setIfDefined("api", g.douyin?.api);
    setIfDefined("cookieMode", g.douyin?.cookieMode ?? "all");
    setIfDefined("proxy", g.douyin?.proxy);
    setIfDefined("doubleScreen", g.douyin?.doubleScreen);
  } else if (provider === "Kuaishou") {
    setIfDefined("quality", g.kuaishou?.quality ?? "highest");
  } else if (provider === "XHS") {
    setIfDefined("quality", g.quality);
  } else if (provider === "TikTok") {
    setIfDefined("quality", g.tiktok?.quality);
    setIfDefined("formatName", g.tiktok?.formatName);
    setIfDefined("codecName", g.tiktok?.codecName);
    setIfDefined("api", g.tiktok?.api);
  } else {
    setIfDefined("quality", g.quality);
  }

  if (!Array.isArray(data.noGlobalFollowFields)) data.noGlobalFollowFields = [];
  if (!Array.isArray(data.handleTime)) data.handleTime = [null, null];
  data.remarks = data.remarks ?? "";
  // 单场录制时长上限（全平台通用）：独立字段，兼容旧版抖音专属字段
  if (data.maxRecordMinutes === undefined) {
    data.maxRecordMinutes = data.douyinMaxRecordMinutes ?? 0;
  }
};

const initRows = () => {
  rows.value = props.results
    .filter((result) => result.success && result.data)
    .map((result, index) => {
      const data = cloneDeep(result.data) as Record<string, any>;
      applyGlobalDefaults(data);
      return {
        key: `${index}-${result.url}`,
        url: result.url,
        enabled: true,
        expanded: false,
        data,
      };
    });
};

const toggleAll = (value: boolean) => {
  rows.value.forEach((row) => {
    row.enabled = value;
  });
};

const addRecorders = async () => {
  if (enabledCount.value === 0) return;
  adding.value = true;

  try {
    let successAddCount = 0;
    const failedRows: BatchRow[] = [];

    for (const row of rows.value) {
      if (!row.enabled) continue;
      row.error = undefined;
      try {
        const payload = cloneDeep(row.data);
        if (typeof payload.remarks === "string") payload.remarks = payload.remarks.trim();
        await recoderApi.add(payload as any);
        successAddCount++;
      } catch (error: any) {
        const message = error?.message || String(error);
        row.error = `添加失败：${message}`;
        failedRows.push(row);
      }
    }

    emits("completed");

    if (failedRows.length > 0) {
      // 保留失败行方便修改后重试，已成功的从列表移除避免重复添加
      rows.value = failedRows;
      notice.error({
        title: `已添加 ${successAddCount} 个，失败 ${failedRows.length} 个`,
        content: failedRows.map((row) => row.error).filter(Boolean).join("\n"),
        duration: 10000,
      });
      return;
    }

    notice.success({
      title: "批量添加完成",
      content: `成功添加 ${successAddCount} 个直播间`,
      duration: 3000,
    });
    showModal.value = false;
  } finally {
    adding.value = false;
  }
};

const cancel = () => {
  showModal.value = false;
};

const copyFailedUrls = async () => {
  const urls = failedResults.value.map((result) => result.url).join("\n");
  try {
    await navigator.clipboard.writeText(urls);
    notice.success({
      title: "复制成功",
      content: `已复制 ${failedResults.value.length} 个失败的链接`,
      duration: 1000,
    });
  } catch (error) {
    notice.error({
      title: "复制失败",
      content: "无法访问剪贴板",
      duration: 3000,
    });
  }
};

watch(showModal, (val) => {
  if (val) initRows();
});

watch(
  () => props.results,
  () => {
    if (showModal.value) initRows();
  },
);
</script>

<style scoped lang="less">
.footer {
  text-align: right;
  .btn + .btn {
    margin-left: 10px;
  }
}

.modal-title {
  margin: 0 0 10px;
}

.result-summary {
  display: flex;
  gap: 40px;
  justify-content: center;
  margin-bottom: 12px;

  .success-stat {
    :deep(.n-statistic-value__content) {
      color: #52c41a;
    }
  }

  .failed-stat {
    :deep(.n-statistic-value__content) {
      color: #ff4d4f;
    }
  }
}

.rows-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;

  .toolbar-tip {
    color: var(--text-secondary);
    font-size: 12px;
  }
}

.results-list-content {
  max-height: calc(100vh - 360px);
  min-height: 160px;
  overflow-y: auto;
  padding-right: 4px;
}

.failed-section {
  margin-top: 12px;

  .results-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  h4 {
    margin: 0;
  }
}

.failed-item {
  border: 1px solid var(--border-secondary);
  border-radius: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
}

.result-url {
  font-size: 12px;
  color: var(--text-secondary);
  word-break: break-all;
  margin-bottom: 4px;
}

.error-message {
  font-size: 12px;
  color: #ff4d4f;
}
</style>
