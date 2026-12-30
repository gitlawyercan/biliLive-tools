<template>
  <div class="batch-row" :class="{ 'is-disabled': !row.enabled }">
    <div class="row-head">
      <n-checkbox :checked="row.enabled" @update:checked="setEnabled" />
      <div class="row-title">
        <div class="row-name">
          <span class="name">{{ row.data.remarks || "未命名直播间" }}</span>
          <n-tag size="small" :bordered="false">{{ row.data.providerId }}</n-tag>
          <span class="channel">{{ row.data.channelId }}</span>
        </div>
        <div class="url">{{ row.url }}</div>
      </div>
      <n-button size="small" quaternary type="primary" @click="row.expanded = !row.expanded">
        {{ row.expanded ? "收起参数" : "展开参数" }}
      </n-button>
    </div>

    <div v-if="row.error" class="row-error">{{ row.error }}</div>

    <div v-if="row.enabled" class="row-body">
      <div class="field-grid">
        <div class="field">
          <span class="field-label">备注</span>
          <n-input
            size="small"
            :value="row.data.remarks"
            placeholder="备注名称"
            @update:value="(val: string) => setRaw('remarks', val)"
          />
        </div>
        <div class="field">
          <span class="field-label">自动录制</span>
          <n-switch
            size="small"
            :checked="!row.data.disableAutoCheck"
            @update:checked="(val: boolean) => setRaw('disableAutoCheck', !val)"
          />
        </div>
        <div class="field">
          <span class="field-label">发送到 webhook</span>
          <n-switch
            size="small"
            :checked="row.data.sendToWebhook"
            @update:checked="(val: boolean) => setRaw('sendToWebhook', val)"
          />
        </div>
        <div class="field">
          <span class="field-label">画质</span>
          <n-select
            size="small"
            :value="row.data.quality"
            :options="providerQualityOptions"
            @update:value="(val: any) => setFollow('quality', val)"
          />
        </div>
        <div v-if="apiOptions.length > 0" class="field">
          <span class="field-label">接口</span>
          <n-select
            size="small"
            :value="row.data.api"
            :options="apiOptions"
            @update:value="(val: any) => setFollow('api', val)"
          />
        </div>
        <div class="field">
          <span class="field-label">单场时长(分)</span>
          <n-input-number
            size="small"
            :value="row.data.maxRecordMinutes"
            :min="0"
            :step="5"
            :precision="0"
            placeholder="不限制"
            style="width: 100%"
            @update:value="(val: any) => setFollow('maxRecordMinutes', val ?? 0)"
          />
        </div>
      </div>

      <div v-if="row.expanded" class="advanced">
        <template v-if="providerId === 'Bilibili'">
          <div class="section-title">B站专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">账号</span>
              <n-select
                size="small"
                :value="row.data.uid"
                :options="biliUserOptions"
                label-field="name"
                value-field="uid"
                clearable
                @update:value="(val: any) => setFollow('uid', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">流格式</span>
              <n-select
                size="small"
                :value="row.data.formatName"
                :options="biliStreamFormatOptions"
                @update:value="(val: any) => setFollow('formatName', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">编码</span>
              <n-select
                size="small"
                :value="row.data.codecName"
                :options="biliStreamCodecOptions"
                @update:value="(val: any) => setFollow('codecName', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">M3U8 代理</span>
              <n-switch
                size="small"
                :checked="row.data.useM3U8Proxy"
                @update:checked="(val: boolean) => setFollow('useM3U8Proxy', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">自定义 Host</span>
              <n-input
                size="small"
                :value="row.data.customHost"
                placeholder="例如 cn-jsyz-ct-03-32.bilivideo.com"
                clearable
                @update:value="(val: string) => setFollow('customHost', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">标题变化分段</span>
              <n-switch
                size="small"
                :checked="row.data.segmentOnTitleChange"
                @update:checked="(val: boolean) => setFollow('segmentOnTitleChange', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'DouYu'">
          <div class="section-title">斗鱼专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">账号</span>
              <n-select
                size="small"
                :value="row.data.uid"
                :options="douyuUserOptions"
                label-field="name"
                value-field="uid"
                clearable
                @update:value="(val: any) => setFollow('uid', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">线路</span>
              <n-select
                size="small"
                :value="row.data.source"
                :options="douyuSourceOptions"
                @update:value="(val: any) => setFollow('source', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">编码</span>
              <n-select
                size="small"
                :value="row.data.codecName"
                :options="douyuStreamCodecOptions"
                @update:value="(val: any) => setFollow('codecName', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'HuYa'">
          <div class="section-title">虎牙专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">线路</span>
              <n-select
                size="small"
                :value="row.data.source"
                :options="huyaSourceOptions"
                @update:value="(val: any) => setFollow('source', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'DouYin'">
          <div class="section-title">抖音专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">流格式</span>
              <n-select
                size="small"
                :value="row.data.formatName"
                :options="douyinStreamFormatOptions"
                @update:value="(val: any) => setFollow('formatName', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">Cookie</span>
              <n-input
                size="small"
                type="password"
                :value="row.data.cookie"
                placeholder="留空则跟随全局设置"
                @update:value="(val: string) => setFollow('cookie', val)"
              />
            </div>
            <div v-if="row.data.cookie" class="field">
              <span class="field-label">Cookie 模式</span>
              <n-select
                size="small"
                :value="row.data.cookieMode"
                :options="douyinCookieModeOptions"
                @update:value="(val: any) => setFollow('cookieMode', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">双屏直播流</span>
              <n-switch
                size="small"
                :checked="row.data.doubleScreen"
                @update:checked="(val: boolean) => setFollow('doubleScreen', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">独立代理</span>
              <n-input
                size="small"
                :value="row.data.proxy"
                placeholder="例如 http://127.0.0.1:7890"
                clearable
                @update:value="(val: string) => setFollow('proxy', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'Kuaishou'">
          <div class="section-title">快手专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">Cookie（可选）</span>
              <n-input
                size="small"
                type="password"
                :value="row.data.cookie"
                placeholder="留空使用匿名会话"
                @update:value="(val: string) => setFollow('cookie', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'XHS'">
          <div class="section-title">小红书专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">Cookie</span>
              <n-input
                size="small"
                type="password"
                :value="row.data.cookie"
                placeholder="留空则跟随全局设置"
                @update:value="(val: string) => setFollow('cookie', val)"
              />
            </div>
          </div>
        </template>

        <template v-else-if="providerId === 'TikTok'">
          <div class="section-title">TikTok 专属</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">流格式</span>
              <n-select
                size="small"
                :value="row.data.formatName"
                :options="douyinStreamFormatOptions"
                @update:value="(val: any) => setFollow('formatName', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">编码</span>
              <n-select
                size="small"
                :value="row.data.codecName"
                :options="biliStreamCodecOptions"
                @update:value="(val: any) => setFollow('codecName', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">Cookie</span>
              <n-input
                size="small"
                type="password"
                :value="row.data.cookie"
                placeholder="留空则跟随全局设置"
                @update:value="(val: string) => setFollow('cookie', val)"
              />
            </div>
          </div>
        </template>

        <div class="section-title">录制与文件</div>
        <div class="field-grid">
          <div class="field">
            <span class="field-label">录制器类型</span>
            <n-select
              size="small"
              :value="row.data.recorderType"
              :options="recorderTypeOptions"
              @update:value="(val: any) => setFollow('recorderType', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">视频格式</span>
            <n-select
              size="small"
              :value="row.data.videoFormat"
              :options="videoFormatOptions"
              @update:value="(val: any) => setFollow('videoFormat', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">分段(分钟)</span>
            <n-input
              size="small"
              :value="row.data.segment"
              placeholder="0 为不分段，支持 B/KB/MB/GB"
              @update:value="(val: string) => setFollow('segment', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">画质重试次数</span>
            <n-input-number
              size="small"
              :value="row.data.qualityRetry"
              :min="-1"
              :step="1"
              style="width: 100%"
              @update:value="(val: any) => setFollow('qualityRetry', val ?? 0)"
            />
          </div>
          <div class="field">
            <span class="field-label">保存封面</span>
            <n-switch
              size="small"
              :checked="row.data.saveCover"
              @update:checked="(val: boolean) => setFollow('saveCover', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">转封装为 MP4</span>
            <n-switch
              size="small"
              :checked="row.data.convert2Mp4"
              @update:checked="(val: boolean) => setFollow('convert2Mp4', val)"
            />
          </div>
          <div v-if="providerId === 'Bilibili' || providerId === 'DouYu'" class="field">
            <span class="field-label">仅录制音频</span>
            <n-switch
              size="small"
              :checked="row.data.onlyAudio"
              @update:checked="(val: boolean) => setRaw('onlyAudio', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">标题屏蔽词</span>
            <n-input
              size="small"
              :value="row.data.titleKeywords"
              placeholder="逗号分隔，或 /正则/ 格式"
              clearable
              @update:value="(val: string) => setRaw('titleKeywords', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">展示权重</span>
            <n-input-number
              size="small"
              :value="row.data.weight"
              :min="1"
              :step="1"
              style="width: 100%"
              @update:value="(val: any) => setRaw('weight', val ?? 10)"
            />
          </div>
          <div class="field">
            <span class="field-label">调试模式</span>
            <n-select
              size="small"
              :value="row.data.debugLevel"
              :options="recorderDebugLevelOptions"
              @update:value="(val: any) => setFollow('debugLevel', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">监控开始</span>
            <n-time-picker
              v-model:formatted-value="row.data.handleTime[0]"
              size="small"
              clearable
            />
          </div>
          <div class="field">
            <span class="field-label">监控结束</span>
            <n-time-picker
              v-model:formatted-value="row.data.handleTime[1]"
              size="small"
              clearable
            />
          </div>
        </div>

        <template v-if="!['XHS', 'Kuaishou'].includes(providerId)">
          <div class="section-title">弹幕</div>
          <div class="field-grid">
            <div class="field">
              <span class="field-label">弹幕录制</span>
              <n-switch
                size="small"
                :checked="!row.data.disableProvideCommentsWhenRecording"
                @update:checked="
                  (val: boolean) => setFollow('disableProvideCommentsWhenRecording', !val)
                "
              />
            </div>
            <div v-if="providerId !== 'TikTok'" class="field">
              <span class="field-label">保存礼物弹幕</span>
              <n-switch
                size="small"
                :checked="row.data.saveGiftDanma"
                @update:checked="(val: boolean) => setFollow('saveGiftDanma', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">保存高能弹幕</span>
              <n-switch
                size="small"
                :checked="row.data.saveSCDanma"
                @update:checked="(val: boolean) => setFollow('saveSCDanma', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">弹幕统计入库</span>
              <n-switch
                size="small"
                :checked="row.data.saveDanmaStats2DB"
                @update:checked="(val: boolean) => setFollow('saveDanmaStats2DB', val)"
              />
            </div>
            <div class="field">
              <span class="field-label">服务端时间戳</span>
              <n-switch
                size="small"
                :checked="row.data.useServerTimestamp"
                @update:checked="(val: boolean) => setFollow('useServerTimestamp', val)"
              />
            </div>
          </div>
        </template>

        <div class="section-title">通知</div>
        <div class="field-grid">
          <div class="field">
            <span class="field-label">录制开始通知</span>
            <n-switch
              size="small"
              :checked="row.data.liveStartNotification"
              @update:checked="(val: boolean) => setRaw('liveStartNotification', val)"
            />
          </div>
          <div class="field">
            <span class="field-label">录制结束通知</span>
            <n-switch
              size="small"
              :checked="row.data.liveEndNotification"
              @update:checked="(val: boolean) => setRaw('liveEndNotification', val)"
            />
          </div>
          <div v-if="providerId === 'Bilibili'" class="field">
            <span class="field-label">付费直播推送</span>
            <n-switch
              size="small"
              :checked="row.data.chargeLiveNotification"
              @update:checked="(val: boolean) => setRaw('chargeLiveNotification', val)"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from "pinia";
import { useUserInfoStore, useDouyuUserStore } from "@renderer/stores";
import {
  qualityOptions as defaultQualityOptions,
  biliQualityOptions,
  douyuQualityOptions,
  huyaQualityOptions,
  douyinQualityOptions,
  tiktokQualityOptions,
  biliStreamFormatOptions,
  biliStreamCodecOptions,
  douyuStreamCodecOptions,
  douyuSourceOptions,
  huyaSourceOptions,
  videoFormatOptions,
  recorderTypeOptions,
  recorderDebugLevelOptions,
  douyinApiTypeOptions,
  douyinCookieModeOptions,
  douyinStreamFormatOptions,
  douyuApiTypeOptions,
  huyaApiTypeOptions,
  tiktokApiTypeOptions,
} from "@renderer/enums/recorder";

interface BatchRow {
  url: string;
  enabled: boolean;
  expanded: boolean;
  error?: string;
  data: Record<string, any>;
}

const props = defineProps<{ row: BatchRow }>();
const row = props.row;

// 这些字段在共享配置解析时会做「跟随全局」取值，一旦用户修改就写入 noGlobalFollowFields
const FOLLOW_FIELDS = new Set([
  "quality",
  "uid",
  "formatName",
  "codecName",
  "qualityRetry",
  "disableProvideCommentsWhenRecording",
  "saveGiftDanma",
  "saveSCDanma",
  "saveDanmaStats2DB",
  "saveCover",
  "convert2Mp4",
  "segment",
  "maxRecordMinutes",
  "douyinMaxRecordMinutes",
  "videoFormat",
  "recorderType",
  "cookie",
  "cookieMode",
  "doubleScreen",
  "proxy",
  "source",
  "api",
  "useM3U8Proxy",
  "customHost",
  "segmentOnTitleChange",
  "useServerTimestamp",
  "debugLevel",
]);

const providerId = computed(() => row.data.providerId);
const { userList } = storeToRefs(useUserInfoStore());
const { userList: douyuUserList } = storeToRefs(useDouyuUserStore());
const biliUserOptions = computed(() => userList.value ?? []);
const douyuUserOptions = computed(() => douyuUserList.value ?? []);

const providerQualityOptions = computed(() => {
  switch (providerId.value) {
    case "Bilibili":
      return biliQualityOptions;
    case "DouYu":
      return douyuQualityOptions;
    case "HuYa":
      return huyaQualityOptions;
    case "DouYin":
      return douyinQualityOptions;
    case "TikTok":
      return tiktokQualityOptions;
    default:
      return defaultQualityOptions;
  }
});

const apiOptions = computed(() => {
  switch (providerId.value) {
    case "DouYu":
      return douyuApiTypeOptions;
    case "HuYa":
      return huyaApiTypeOptions;
    case "DouYin":
      return douyinApiTypeOptions;
    case "TikTok":
      return tiktokApiTypeOptions;
    default:
      return [];
  }
});

const ensureFollowList = (): string[] => {
  if (!Array.isArray(row.data.noGlobalFollowFields)) {
    row.data.noGlobalFollowFields = [];
  }
  return row.data.noGlobalFollowFields;
};

const setFollow = (field: string, value: any) => {
  row.data[field] = value;
  if (FOLLOW_FIELDS.has(field)) {
    const list = ensureFollowList();
    if (!list.includes(field)) list.push(field);
  }
};

const setRaw = (field: string, value: any) => {
  row.data[field] = value;
};

const setEnabled = (value: boolean) => {
  row.enabled = value;
};

</script>

<style scoped lang="less">
.batch-row {
  border: 1px solid var(--border-secondary);
  border-radius: 6px;
  padding: 10px 12px;
  margin-bottom: 10px;
  background: var(--bg-primary);
  transition: opacity 0.2s;

  &.is-disabled {
    opacity: 0.55;
  }
}

.row-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.row-title {
  flex: 1;
  min-width: 0;
}

.row-name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;

  .name {
    font-weight: 600;
    font-size: 14px;
  }

  .channel {
    color: var(--text-secondary);
    font-size: 12px;
  }
}

.url {
  margin-top: 2px;
  color: var(--text-secondary);
  font-size: 12px;
  word-break: break-all;
}

.row-error {
  margin: 6px 0 0 28px;
  color: #d03050;
  font-size: 12px;
}

.row-body {
  margin-top: 8px;
  padding-left: 28px;
}

.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.field-label {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 18px;
}

.advanced {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-secondary);
}

.section-title {
  margin: 10px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);

  &:first-child {
    margin-top: 0;
  }
}
</style>
