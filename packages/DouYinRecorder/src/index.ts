import path from "node:path";
import mitt from "mitt";
import {
  defaultFromJSON,
  defaultToJSON,
  genRecorderUUID,
  genRecordUUID,
  utils,
  createDownloader,
} from "@bililive-tools/manager";
import type {
  Recorder,
  RecorderCreateOpts,
  RecorderProvider,
  RecordHandle,
  Message,
} from "@bililive-tools/manager";

import { getInfo, getStream } from "./stream.js";
import { singleton } from "./utils.js";
import { resolveShortURL, parseUser } from "./douyin_api.js";
import {
  LIMIT_STOP_REASON,
  isExhausted,
  onSegmentEnd,
  onSegmentStart,
  shouldProbeNow,
  syncSession,
} from "./maxDuration.js";
import {
  getActiveCookie,
  registerCookiePoolRecorder,
  reportCookieFailure,
  reportCookieSuccess,
} from "./cookiePool.js";
import { classifyRiskDecision } from "./riskControl.js";
import { acquireRoomStartSlot, isNodeCooledDown, isNodeCooldownError, recordRoomStartMetric } from "./nodeGuard.js";

import DouYinDanmaClient from "douyin-danma-listener";
import { listenDanmaMessages } from "./danmaMessages.js";

import type { APIType } from "./types.js";

function createRecorder(opts: RecorderCreateOpts): Recorder {
  // 内部实现时，应该只有 proxy 包裹的那一层会使用这个 recorder 标识符，不应该有直接通过
  // 此标志来操作这个对象的地方，不然会跳过 proxy 的拦截。
  const recorder: Recorder = {
    id: opts.id ?? genRecorderUUID(),
    extra: opts.extra ?? {},
    // @ts-ignore
    ...mitt(),
    ...opts,

    availableStreams: [],
    availableSources: [],
    qualityRetry: opts.qualityRetry ?? 0,
    useServerTimestamp: opts.useServerTimestamp ?? true,
    cookieMode: opts.cookieMode ?? "all",
    state: "idle",
    cache: null as any,
    appendTimeline: null as any,

    getChannelURL() {
      return `https://live.douyin.com/${this.channelId}`;
    },
    async subscribeComments(listener: (message: Message) => void) {
      const info = await getInfo(this.channelId, {
        auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
        api: this.api as APIType,
        uid: this.uid,
        proxy: this.proxy,
      });
      if (!info.living || !info.liveId) throw new Error("直播间未开播，无法订阅弹幕");

      const client = new DouYinDanmaClient(info.liveId, {
        cookie: this.cookieMode === "stream" ? undefined : getActiveCookie(this),
      });
      const messages = listenDanmaMessages(
        client,
        { useServerTimestamp: this.useServerTimestamp },
        listener,
      );
      client.on("error", (error) => {
        this.emit("DebugLog", { type: "error", text: `弹幕连接失败: ${String(error)}` });
      });
      let subscribed = true;
      const unsubscribe = () => {
        if (!subscribed) return;
        subscribed = false;
        messages.dispose();
        client.close();
      };
      try {
        await client.connect();
      } catch (error) {
        unsubscribe();
        throw error;
      }
      return unsubscribe;
    },
    checkLiveStatusAndRecord: singleton(checkLiveStatusAndRecord),

    toJSON() {
      return defaultToJSON(provider, this);
    },

    async getLiveInfo() {
      const channelId = this.channelId;
      const info = await getInfo(channelId, {
        auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
        uid: this.uid,
        proxy: this.proxy,
      });
      return {
        channelId,
        ...info,
      };
    },
    async getStream() {
      const res = await getStream({
        channelId: this.channelId,
        quality: this.quality,
        streamPriorities: this.streamPriorities,
        sourcePriorities: this.sourcePriorities,
        strictQuality: false,
        auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
        formatPriorities: this.formatPriorities,
        doubleScreen: this.doubleScreen,
        api: this.api as APIType,
        uid: this.uid,
        proxy: this.proxy,
      });
      return res.currentStream;
    },
  };

  const recorderWithSupportUpdatedEvent = new Proxy(recorder, {
    set(obj, prop, value) {
      Reflect.set(obj, prop, value);

      if (typeof prop === "string") {
        obj.emit("Updated", [prop]);
      }

      return true;
    },
  });

  // 注册到账号池状态表：即使房间尚未开始检查，也能在监控面板看到分配关系
  registerCookiePoolRecorder(recorder);

  return recorderWithSupportUpdatedEvent;
}

const ffmpegOutputOptions: string[] = [];
const ffmpegInputOptions: string[] = ["-rw_timeout", "10000000", "-timeout", "10000000"];

// 房间级冷却退避：连续多轮检查失败后跳过若干轮，避免"整轮全打、越打越糟"。
// 手动开始录制不受冷却限制。
const roomCooldownMap = new Map<string, { consecutiveFailures: number; skipUntil: number }>();
const ROOM_COOLDOWN_THRESHOLD = 3;
/** 以默认检查间隔估算"轮"的时长（录制器无法直接感知调度间隔） */
const ROOM_ROUND_MS = 120_000;

/** 错误摘要：去掉 HTML/多余空白并截断，避免把整页反爬 HTML 或 Cookie 写进日志 */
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
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}

function recordRoomCheckFailure(channelId: string): void {
  const entry = roomCooldownMap.get(channelId) ?? { consecutiveFailures: 0, skipUntil: 0 };
  entry.consecutiveFailures++;
  if (entry.consecutiveFailures >= ROOM_COOLDOWN_THRESHOLD) {
    const rounds = entry.consecutiveFailures >= ROOM_COOLDOWN_THRESHOLD * 2 ? 5 : 2;
    entry.skipUntil = Date.now() + rounds * ROOM_ROUND_MS;
    console.warn(
      `[DouYin][房间冷却] ${channelId} 连续 ${entry.consecutiveFailures} 轮检查失败，` +
        `冷却约 ${Math.round((entry.skipUntil - Date.now()) / 1000)}s 后恢复`,
    );
  }
  roomCooldownMap.set(channelId, entry);
}

/**
 * 是否应计入房间级连续失败退避：
 *  - 节点级熔断 / 账号级失效 / 10011 限流 由节点熔断、账号池、降级链处理，不再叠房间退避
 *  - 其余（网络错误、解析失败、HTML 通道异常、空响应等）继续计房间失败
 */
function shouldCountRoomFailure(error: unknown): boolean {
  const decision = classifyRiskDecision(error);
  if (!decision) return true;
  if (decision.actions.includes("trip_node") || decision.actions.includes("soft_node")) {
    return false;
  }
  if (decision.actions.includes("cool_cookie") || decision.actions.includes("cool_endpoint_short")) {
    return false;
  }
  return true;
}

const checkLiveStatusAndRecord: Recorder["checkLiveStatusAndRecord"] = async function ({
  getSavePath,
  banLiveId,
  isManualStart,
  streamRetryHint,
}) {
  // 额度用尽后的降频闸门。必须放在 getInfo() 之前，否则每个检查周期
  // 仍会发一次请求。手动开始时放行，保证用户手点「开始录制」能立即生效。
  if (!isManualStart && isExhausted(this) && !shouldProbeNow(this.id)) {
    this.tempStopIntervalCheck = true;
    return null;
  }

  // 房间级冷却：连续多轮检查失败后跳过本轮（手动开始不受限）
  if (!isManualStart) {
    const cooldown = roomCooldownMap.get(this.channelId);
    if (cooldown && Date.now() < cooldown.skipUntil) {
      this.tempStopIntervalCheck = true;
      return null;
    }
  }

  // 节点级风控冷却：整节点暂停新的房间探测时静默跳过（不记为房间失败、不刷错误日志）
  if (!isManualStart && isNodeCooledDown()) {
    this.tempStopIntervalCheck = true;
    return null;
  }

  const activeCookie = this.cookieMode === "danma" ? undefined : getActiveCookie(this);

  // 如果已经在录制中,只在需要检查标题关键词时才获取最新信息
  if (this.recordHandle != null) {
    // 单场时长上限兜底。主停止由 onSegmentStart 的定时器负责，
    // 这里用于应对定时器被系统挂起或节流的情况。
    if (isExhausted(this)) {
      await this.recordHandle.stop(LIMIT_STOP_REASON);
      return null;
    }

    // 节点冷却期间不打断已建立的录制，仅跳过标题检查
    if (isNodeCooledDown()) {
      return this.recordHandle;
    }

    let shouldStop = false;
    try {
      shouldStop = await utils.checkTitleKeywordsWhileRecording(
        this,
        isManualStart,
        (channelId) =>
          getInfo(channelId, {
            auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
            api: this.api as APIType,
            uid: this.uid,
            proxy: this.proxy,
          }),
      );
    } catch (error) {
      if (isNodeCooldownError(error) && !isManualStart) {
        return this.recordHandle;
      }
      throw error;
    }
    if (shouldStop) {
      return null;
    }

    // 已经在录制中，直接返回
    return this.recordHandle;
  }

  // 房间启动限速（全节点 ≤2 间/秒），避免同一秒集中探测所有直播间触发节点级验证码
  await acquireRoomStartSlot();
  recordRoomStartMetric();

  // 获取直播间信息
  let isLiveRadio = false;
  try {
    const liveInfo = await getInfo(this.channelId, {
      auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
      api: this.api as APIType,
      uid: this.uid,
      proxy: this.proxy,
      rejectCache: true,
    });
    this.liveInfo = liveInfo;
    isLiveRadio = liveInfo.isLiveRadio;
    // 检查成功即清零房间失败计数与当前 Cookie 的失败记录
    roomCooldownMap.delete(this.channelId);
    reportCookieSuccess(this.id, activeCookie);
    this.emit("stateChange", { state: "idle" });

    // 场次边界同步：下播 / 换场次 → 重置额度；手动开始 → 重新授予额度。
    // 录制中不会执行到这里（前面已 early return），正好符合「录制中不重置额度」。
    syncSession({
      recorderId: this.id,
      liveId: liveInfo.liveId,
      living: liveInfo.living,
      isManualStart,
    });
  } catch (error) {
    // 节点风控冷却导致的跳过：静默等待冷却结束，不记为房间失败、不刷错误日志
    if (isNodeCooldownError(error) && !isManualStart) {
      this.tempStopIntervalCheck = true;
      return null;
    }
    if (activeCookie) {
      const decision = classifyRiskDecision(error);
      if (decision?.actions.includes("cool_cookie")) {
        reportCookieFailure(this, activeCookie, error);
      }
      if (decision?.type === "403-uifid") {
        console.warn(
          "[DouYin][UIFID] 当前 Cookie 缺少 UIFID/Argus 设备信息，建议在浏览器重新登录后更新 Cookie",
        );
      }
    }
    if (shouldCountRoomFailure(error)) {
      recordRoomCheckFailure(this.channelId);
    }
    this.emit("stateChange", {
      state: "check-error",
      msg: `检查失败，` + summarizeError(error),
    });
    throw new Error(summarizeError(error));
  }

  // 本场额度已用尽 —— 与「被 ban」等效：停掉本场检查，等下一场。
  // 下一场开播时场次变化，额度会被 syncSession 重置。
  if (isExhausted(this) || (this.liveInfo.liveId && this.liveInfo.liveId === banLiveId)) {
    this.tempStopIntervalCheck = true;
  } else {
    this.tempStopIntervalCheck = false;
  }
  if (this.tempStopIntervalCheck) return null;
  if (!this.liveInfo.living) return null;

  // 检查标题是否包含关键词
  if (utils.checkTitleKeywordsBeforeRecord(this.liveInfo.title, this, isManualStart)) return null;

  const qualityRetryLeft = (await this.cache.get("qualityRetryLeft")) ?? this.qualityRetry;
  const strictQuality = utils.shouldUseStrictQuality(
    qualityRetryLeft,
    this.qualityRetry,
    isManualStart,
  );

  let res: Awaited<ReturnType<typeof getStream>>;
  try {
    res = await getStream({
      channelId: this.channelId,
      quality: this.quality,
      streamPriorities: this.streamPriorities,
      sourcePriorities: this.sourcePriorities,
      strictQuality: strictQuality,
      auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
      formatPriorities: this.formatPriorities,
      doubleScreen: this.doubleScreen,
      api: this.api as APIType,
      uid: this.uid,
      proxy: this.proxy,
      isLiveRadio: isLiveRadio,
      preferAlternativeStream:
        streamRetryHint?.preferAlternativeStream === true &&
        streamRetryHint.liveId === this.liveInfo.liveId,
    });
    this.liveInfo.owner = res.owner;
    this.liveInfo.title = res.title;
    this.liveInfo.cover = res.cover;
    this.liveInfo.liveId = res.liveId;
    this.liveInfo.avatar = res.avatar;

    // 再检查一次，上一个接口可能不存在标题参数
    if (utils.checkTitleKeywordsBeforeRecord(this.liveInfo.title, this, isManualStart)) return null;
  } catch (err) {
    if (isNodeCooldownError(err) && !isManualStart) {
      this.tempStopIntervalCheck = true;
      return null;
    }
    // 状态探测判定在播但取流时发现实际已下播（常见于刚下播或不同接口状态短暂不一致），
    // 视为正常下播静默返回，不记为检查失败/房间冷却。
    if (err instanceof Error && err.message.includes("It must be called getStream when living")) {
      this.emit("stateChange", { state: "idle" });
      this.tempStopIntervalCheck = false;
      return null;
    }
    if (qualityRetryLeft > 0) await this.cache.set("qualityRetryLeft", qualityRetryLeft - 1);
    if (activeCookie) {
      const decision = classifyRiskDecision(err);
      if (decision?.actions.includes("cool_cookie")) {
        reportCookieFailure(this, activeCookie, err);
      }
    }

    this.emit("stateChange", {
      state: "check-error",
      msg: `检查失败，` + summarizeError(err),
    });
    throw new Error(summarizeError(err));
  }
  const { owner, title, liveStartTime, recordStartTime } = this.liveInfo;

  this.emit("stateChange", { state: "recording" });
  const { currentStream: stream, sources: availableSources, streams: availableStreams } = res;
  this.availableStreams = availableStreams.map((s) => s.desc);
  this.availableSources = availableSources.map((s) => s.name);
  this.usedStream = stream.name;
  this.usedSource = stream.source;

  let isEnded = false;
  const onEnd = (...args: unknown[]) => {
    if (isEnded) return;
    isEnded = true;
    this.emit("DebugLog", {
      type: "common",
      text: `record end, reason: ${JSON.stringify(args, (_, v) => (v instanceof Error ? v.stack : v))}`,
    });
    const reason = args[0] instanceof Error ? args[0].message : String(args[0]);
    this.recordHandle?.stop(reason);
  };

  const downloader = createDownloader(
    this.recorderType,
    {
      url: stream.url,
      outputOptions: ffmpegOutputOptions,
      inputOptions: ffmpegInputOptions,
      segment: this.segment ?? 0,
      getSavePath: (opts) =>
        getSavePath({
          owner,
          title: opts.title ?? title,
          startTime: opts.startTime,
          liveStartTime: liveStartTime,
          recordStartTime,
          extraMs: opts.extraMs,
        }),
      disableDanma: this.disableProvideCommentsWhenRecording,
      videoFormat: this.videoFormat ?? "auto",
      debugLevel: this.debugLevel ?? "none",
      onlyAudio: stream.onlyAudio,
      headers: {
        Origin: "https://live.douyin.com",
        Referer: "https://live.douyin.com/",
        // Cookie: this.auth,
      },
      proxy: this.proxy,
    },
    onEnd,
    async () => {
      const info = await getInfo(this.channelId, {
        auth: this.cookieMode === "danma" ? undefined : getActiveCookie(this),
        proxy: this.proxy,
      });
      return info;
    },
  );

  const handleVideoCreated = async ({ filename, title, cover, rawFilename }) => {
    this.emit("videoFileCreated", { filename, cover, rawFilename });

    if (title && this?.liveInfo) {
      this.liveInfo.title = title;
    }
    if (cover && this?.liveInfo) {
      this.liveInfo.cover = cover;
    }
    const extraDataController = downloader.getExtraDataController();
    extraDataController?.setMeta({
      room_id: this.channelId,
      platform: provider?.id,
      // liveStartTimestamp: liveInfo.startTime?.getTime(),
      // recordStopTimestamp: Date.now(),
      title: title,
      user_name: owner,
    });
  };
  downloader.on("videoFileCreated", handleVideoCreated);
  downloader.on("videoFileCompleted", (data) => {
    this.emit("videoFileCompleted", data);
  });
  downloader.on("DebugLog", (data) => {
    this.emit("DebugLog", data);
  });
  downloader.on("progress", (progress) => {
    if (this.recordHandle) {
      this.recordHandle.progress = progress;
    }
    this.emit("progress", progress);
  });

  const client = new DouYinDanmaClient(this.liveInfo.liveId, {
    cookie: this.cookieMode === "stream" ? undefined : getActiveCookie(this),
  });
  const messages = listenDanmaMessages(
    client,
    {
      useServerTimestamp: this.useServerTimestamp,
      saveGiftDanma: this.saveGiftDanma,
      canReceive: () => Boolean(downloader.getExtraDataController()),
      captureGiftDelivery: () => {
        const controller = downloader.getExtraDataController();
        return (message) => {
          this.emit("Message", message);
          controller?.addMessage(message);
        };
      },
    },
    (message) => {
      const extraDataController = downloader.getExtraDataController();
      if (!extraDataController) return;
      this.emit("Message", message);
      extraDataController.addMessage(message);
    },
  );
  client.on("reconnect", (attempts: number) => {
    this.appendTimeline({ text: `弹幕连接断开，正在重试: ${attempts}` });
    this.emit("DebugLog", {
      type: "common",
      text: `douyin ${this.channelId} danma has reconnect ${attempts}`,
    });
  });
  client.on("error", (err) => {
    this.emit("DebugLog", {
      type: "common",
      text: `douyin ${this.channelId} danma error: ${String(err)}`,
    });
  });
  client.on("init", (url) => {
    this.emit("DebugLog", {
      type: "common",
      text: `douyin ${this.channelId} danma init ${url}`,
    });
  });
  client.on("open", () => {
    this.appendTimeline({ text: `弹幕连接已建立` });
    this.emit("DebugLog", {
      type: "common",
      text: `douyin ${this.channelId} danma open`,
    });
  });
  client.on("close", () => {
    this.emit("DebugLog", {
      type: "common",
      text: `douyin danma close`,
    });
  });

  // client.on("open", () => {
  //   console.log("open");
  // });
  // client.on("close", () => {
  //   console.log("close");
  // });
  // client.on("error", (err) => {
  //   console.log("error", err);
  // });
  // client.on("heartbeat", () => {
  //   // console.log("heartbeat");
  // });

  if (!this.disableProvideCommentsWhenRecording) {
    client.connect();
  }

  const downloaderArgs = downloader.getArguments();
  downloader.run();

  const cut = utils.singleton<RecordHandle["cut"]>(async () => {
    if (!this.recordHandle) return;
    downloader.cut();
  });

  const stop = singleton<RecordHandle["stop"]>(async (reason?: string) => {
    if (!this.recordHandle) return;
    this.emit("stateChange", { state: "stopping-record" });

    try {
      messages.dispose(true);
      client.close();
      await downloader.stop();
    } catch (err) {
      this.emit("DebugLog", {
        type: "common",
        text: `stop record error: ${String(err)}`,
      });
    }
    this.usedStream = undefined;
    this.usedSource = undefined;
    // 录制段结束，把本段实际时长累加进单场额度
    onSegmentEnd(this);
    this.emit("RecordStop", { recordHandle: this.recordHandle, reason });
    this.recordHandle = undefined;
    this.liveInfo = undefined;
    this.emit("stateChange", { state: "idle" });
    this.cache.set("qualityRetryLeft", this.qualityRetry);
  });

  this.recordHandle = {
    id: genRecordUUID(),
    stream: stream.name,
    source: stream.source,
    recorderType: downloader.type,
    url: stream.url,
    downloaderArgs,
    savePath: downloader.videoFilePath,
    stop,
    cut,
  };
  this.emit("RecordStart", this.recordHandle);

  // 记录本段起点，并按剩余额度装精确停止定时器
  onSegmentStart(this);

  return this.recordHandle;
};

export const provider: RecorderProvider<{}> = {
  id: "DouYin",
  name: "抖音",
  siteURL: "https://live.douyin.com/",

  matchURL(channelURL) {
    // 支持 v.douyin.com 和 live.douyin.com
    return /https?:\/\/(live|v|www)\.douyin\.com\//.test(channelURL);
  },

  async resolveChannelInfoFromURL(channelURL) {
    if (!this.matchURL(channelURL)) return null;

    let id: string;
    if (channelURL.includes("v.douyin.com")) {
      // 处理短链接
      try {
        id = await resolveShortURL(channelURL);
      } catch (err: any) {
        throw new Error(`解析抖音短链接失败: ${err?.message}`);
      }
    } else if (channelURL.includes("/user/")) {
      // 解析用户主页
      id = await parseUser(channelURL);
      if (!id) {
        throw new Error(`解析抖音用户主页失败`);
      }
    } else {
      // 处理常规直播链接
      id = path.basename(new URL(channelURL).pathname);
    }
    const info = await getInfo(id);

    return {
      id: info.roomId,
      title: info.title,
      owner: info.owner,
      avatar: info.avatar,
      uid: info.uid,
    };
  },

  createRecorder(opts) {
    return createRecorder({ providerId: provider.id, ...opts });
  },

  fromJSON(recorder) {
    return defaultFromJSON(this, recorder);
  },

  setFFMPEGOutputArgs(args) {
    ffmpegOutputOptions.splice(0, ffmpegOutputOptions.length, ...args);
  },
};
