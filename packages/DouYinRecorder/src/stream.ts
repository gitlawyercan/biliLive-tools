import { selectRandomAPI } from "./douyin_api.js";
import { getRoomInfoCached, getRoomInfoWithFallback } from "./roomInfoCache.js";

import type { Recorder } from "@bililive-tools/manager";
import type { APIType, RealAPIType } from "./types.js";

export async function getInfo(
  channelId: string,
  opts?: {
    auth?: string;
    api?: APIType;
    uid?: string | number;
    /** 按房间代理，如 http://127.0.0.1:7890 */
    proxy?: string;
    /** 跳过 5 秒状态缓存，强制实时探测（录制决策使用） */
    rejectCache?: boolean;
  },
): Promise<{
  living: boolean;
  // 是否为直播电台
  isLiveRadio: boolean;
  owner: string;
  title: string;
  roomId: string;
  avatar: string;
  cover: string;
  liveId: string;
  uid: string;
  api: RealAPIType;
  liveStartTime: Date;
  recordStartTime: Date;
  area: string;
}> {
  // 状态探测走 5 秒缓存 + 接口降级链（web → webHTML → mobile → userHTML → CDP），
  // balance 模式在降级链内部优先使用负载均衡器。
  const info = await getRoomInfoCached(channelId, {
    auth: opts?.auth,
    api: opts?.api,
    uid: opts?.uid,
    proxy: opts?.proxy,
    rejectCache: opts?.rejectCache,
  });
  const startTime = new Date();
  return {
    living: info.living,
    isLiveRadio: info.isLiveRadio ?? false,
    owner: info.owner,
    title: info.title,
    roomId: info.roomId,
    avatar: info.avatar,
    cover: info.cover,
    liveId: info.liveId,
    uid: info.uid,
    api: info.api,
    liveStartTime: startTime,
    recordStartTime: startTime,
    area: (info as any).area ?? "",
  };
}

const CDN_COOLDOWN_MS = 10 * 60e3;
const cdnCooldownUntil = new Map<string, number>();
const lastSelectedStream = new Map<string, { host: string; at: number }>();

export async function getStream(
  opts: Pick<Recorder, "channelId" | "quality" | "streamPriorities" | "sourcePriorities"> & {
    rejectCache?: boolean;
    strictQuality?: boolean;
    auth?: string;
    formatPriorities?: Array<"flv" | "hls">;
    doubleScreen?: boolean;
    api?: APIType;
    uid?: string | number;
    /** 按房间代理，如 http://127.0.0.1:7890 */
    proxy?: string;
    // 是否为电台直播
    isLiveRadio?: boolean;
    /** 优先尝试用户格式优先级中的备用格式 */
    preferAlternativeStream?: boolean;
  },
) {
  let api = opts.api ?? "web";
  if (api === "userHTML" || api === "webHTML") {
    // userHTML 接口只能用于状态检测
    api = "web";
  } else if (api === "random") {
    api = selectRandomAPI(["userHTML", "webHTML"]);
  }
  if (opts.isLiveRadio) {
    // 直播电台可能需要特殊处理，优先使用 mobile 接口，某些直播间userHTML不会有数据,mobile可能更加合适
    api = "mobile";
    // 如果用户指定了userHTML接口，那么优先使用userHTML接口获取流信息
    if (opts.api === "userHTML") {
      api = "userHTML";
    }
  }
  // 取流也走统一降级链：避免状态探测通过 mobile/webHTML 判定在播，
  // 而取流只用单一接口（如 web 瞬时 10011 / 返回空）导致误判未开播。
  const info = await getRoomInfoWithFallback(opts.channelId, {
    doubleScreen: opts.doubleScreen ?? true,
    auth: opts.auth,
    api: api,
    uid: opts.uid,
    proxy: opts.proxy,
    requireLiving: true,
  });
  if (!info.living) {
    throw new Error("It must be called getStream when living");
  }

  const sources = info.sources[0];
  if (!sources) {
    throw new Error("未找到对应的流");
  }

  // 线路池：stream_data 中每个画质含 main（主线路）与 backup（备用 CDN），
  // 另外按格式优先级依次尝试 FLV/HLS。线路失败后进入短时冷却，下次重试换线。
  const formatPriorities = getFormatPriorities(
    opts.formatPriorities || ["flv", "hls"],
    opts.preferAlternativeStream,
  );

  // 查找指定质量的流
  let targetStream = sources.streams.find((s) => s.quality === opts.quality);
  let qualityName = targetStream?.name ?? "未知";

  if (!targetStream && opts.strictQuality) {
    throw new Error("Can not get expect quality because of strictQuality");
  }

  // 如果找不到指定质量的流，按照流顺序选择第一个可用的流
  if (!targetStream) {
    targetStream = sources.streams.find(
      (stream) => stream.flv || stream.hls || stream.backupFlv || stream.backupHls,
    );
    if (targetStream) {
      qualityName = targetStream.name;
    }
  }
  if (!targetStream) {
    throw new Error("未找到对应的流");
  }

  type Candidate = { url: string; lineName: "主线路" | "备用线路"; format: "flv" | "hls" };
  const candidates: Candidate[] = [];
  for (const format of formatPriorities) {
    const mainUrl = format === "flv" ? targetStream.flv : targetStream.hls;
    const backupUrl = format === "flv" ? targetStream.backupFlv : targetStream.backupHls;
    if (mainUrl) candidates.push({ url: mainUrl, lineName: "主线路", format });
    if (backupUrl && backupUrl !== mainUrl) {
      candidates.push({ url: backupUrl, lineName: "备用线路", format });
    }
  }
  if (candidates.length === 0) {
    throw new Error("未找到对应的流");
  }

  const getHost = (rawUrl: string): string => {
    try {
      return new URL(rawUrl).host;
    } catch {
      return rawUrl.slice(0, 60);
    }
  };
  const roomKey = `${opts.channelId}:${opts.quality}`;
  const last = lastSelectedStream.get(roomKey);
  // 短录制重试提示 preferAlternativeStream：把上次选中的 CDN 暂时拉黑，
  // 避免反复命中同一条失效/限速线路。
  if (opts.preferAlternativeStream && last && Date.now() - last.at < 15 * 60e3) {
    cdnCooldownUntil.set(last.host, Date.now() + CDN_COOLDOWN_MS);
  }
  const now = Date.now();
  const healthy = candidates.filter(
    (candidate) => (cdnCooldownUntil.get(getHost(candidate.url)) ?? 0) <= now,
  );
  const chosen =
    healthy[0] ??
    [...candidates].sort(
      (a, b) =>
        (cdnCooldownUntil.get(getHost(a.url)) ?? 0) -
        (cdnCooldownUntil.get(getHost(b.url)) ?? 0),
    )[0];
  lastSelectedStream.set(roomKey, { host: getHost(chosen.url), at: now });
  const url = chosen.url;

  let onlyAudio = false;
  try {
    const urlObj = new URL(url);
    if (urlObj.searchParams.get("only_audio") == "1") {
      onlyAudio = true;
    }
    // 记录 CDN 冷却状态（诊断用）：当前选中的主机若是冷却中兜底选中，不清除冷却
  } catch (error) {
    console.warn("解析流 URL 失败", error);
  }

  return {
    ...info,
    currentStream: {
      name: qualityName,
      source: chosen.lineName,
      url: url,
      onlyAudio,
    },
  };
}

export function getFormatPriorities(
  formatPriorities: Array<"flv" | "hls">,
  preferAlternativeStream = false,
): Array<"flv" | "hls"> {
  if (!preferAlternativeStream || formatPriorities.length < 2) {
    return [...formatPriorities];
  }

  return [formatPriorities[1], formatPriorities[0]];
}
