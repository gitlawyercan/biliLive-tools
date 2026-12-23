/**
 * 抖音直播页 / 用户页 HTML 解析（SSR 降级与 CDP 兜底共用）
 * 从内嵌的 RSC/Next 数据中提取 roomInfo / streamData。
 */
import type { RoomInfo } from "./types.js";

export const QUALITY_LIST = [
  { key: "origin", desc: "原画" },
  { key: "uhd", desc: "蓝光" },
  { key: "hd", desc: "超清" },
  { key: "sd", desc: "高清" },
  { key: "ld", desc: "标清" },
  { key: "ao", desc: "音频流" },
  { key: "real_origin", desc: "真原画" },
];

export type LiveHtmlKind = "normal" | "captcha" | "empty-shell" | "invalid";

/** 粗分直播页类型，避免把验证码页/空壳 SPA 页当成“未开播” */
export function detectLiveHtmlKind(html: string): LiveHtmlKind {
  const text = String(html ?? "");
  if (!text.trim()) return "invalid";
  if (text.includes("roomStore") || text.includes("streamStore")) return "normal";
  if (/验证码|captcha|verify_center|secsdk-captcha|verify-bar/i.test(text)) {
    return "captcha";
  }
  if (
    text.includes("__pace_f") ||
    text.includes("__NEXT_DATA__") ||
    text.includes("RENDER_DATA") ||
    text.includes("<div id=\"root\"")
  ) {
    return "empty-shell";
  }
  return "invalid";
}

/** 解析 live.douyin.com/{roomId} 直播页 HTML（RSC 内嵌 state） */
export function parseRoomInfoFromHtml(html: string): RoomInfo {
  const kind = detectLiveHtmlKind(html);
  if (kind === "captcha") {
    throw new Error("直播页 SSR 命中验证码页面");
  }
  if (kind === "empty-shell") {
    throw new Error("直播页 SSR 页面为空壳（状态未知）");
  }
  if (kind === "invalid") {
    throw new Error("直播页 SSR 响应为空或无法识别");
  }
  const regex = /(\{\\"state\\":.*?)\]\\n"\]\)/;
  const match = html.match(regex);
  if (!match) {
    throw new Error("No match found in HTML");
  }
  let jsonStr = match[1];
  jsonStr = jsonStr.replace(/\\"/g, '"');
  jsonStr = jsonStr.replace(/\\"/g, '"');
  const data = JSON.parse(jsonStr);
  const roomInfo = data.state.roomStore.roomInfo;
  const streamData = data.state.streamStore.streamData;
  const isLiveRadio = roomInfo.enter_mode == 1;
  return {
    living: roomInfo?.room?.status === 2 || isLiveRadio,
    isLiveRadio: isLiveRadio,
    nickname: roomInfo?.anchor?.nickname ?? "",
    sec_uid: roomInfo?.anchor?.sec_uid ?? "",
    avatar: roomInfo?.anchor?.avatar_thumb?.url_list?.[0] ?? "",
    api: "webHTML",
    room: {
      title: roomInfo?.room?.title ?? "",
      cover: roomInfo?.room?.cover?.url_list?.[0] ?? "",
      id_str: roomInfo?.room?.id_str ?? "",
      stream_url: roomInfo?.room?.stream_url?.pull_datas
        ? {
            pull_datas: roomInfo?.room?.stream_url?.pull_datas,
            live_core_sdk_data: {
              pull_data: {
                options: { qualities: streamData.H264_streamData?.options?.qualities ?? [] },
                stream_data: streamData.H264_streamData?.stream ?? {},
              },
            },
          }
        : null,
    },
  };
}

/** 解析 www.douyin.com/user/{secUid} 用户页 HTML（RSC 内嵌 user.roomData） */
export function parseUserPageRoomInfo(html: string): RoomInfo {
  if (html.includes("验证码")) {
    throw new Error("需要验证码，请在浏览器中打开链接获取");
  }
  if (!html.includes("抖音号")) {
    throw new Error("userHTML页面没有正常加载" + String(html).slice(0, 200));
  }
  if (!html.includes("直播中")) {
    return {
      living: false,
      isLiveRadio: false,
      nickname: "",
      sec_uid: "",
      avatar: "",
      api: "userHTML",
      room: null,
    };
  }

  const userRegex = /(\{\\"user\\":.*?)\]\\n"\]\)/;
  const userMatch = html.match(userRegex);
  if (!userMatch) {
    throw new Error("No match found in HTML");
  }
  let userJsonStr = userMatch[1];
  userJsonStr = userJsonStr
    .replace(/\\"/g, '"')
    .replace(/\\"/g, '"')
    .replace(/"\$\w+"/g, "null");

  const userData = JSON.parse(userJsonStr);
  const roomData = userData?.user?.user?.roomData;
  const streamUrl = roomData?.stream_url;

  let liveCoreSdkData: any | string = null;
  if (streamUrl) {
    liveCoreSdkData = { live_core_sdk_data: streamUrl.live_core_sdk_data };
    if (liveCoreSdkData?.live_core_sdk_data?.pull_data) {
      const flvPullUrl = streamUrl.flv_pull_url;
      const streamData: Record<string, any> = {};
      for (const quality of [{ key: "or4", desc: "原画" }, ...QUALITY_LIST]) {
        const flvUrls = Object.values(flvPullUrl ?? {}) as string[];
        if (flvUrls.some((url) => url.includes(`${quality.key}`))) {
          const url = flvUrls.find((url) => url.includes(`${quality.key}`));
          const convertedQuality = quality.key === "or4" ? "origin" : quality.key;
          streamData[convertedQuality] = {
            main: {
              flv: url!,
              hls: "",
            },
          };
        }
      }
      liveCoreSdkData.live_core_sdk_data.pull_data.stream_data = streamData;
    } else {
      liveCoreSdkData = null;
    }
  }

  return {
    living: userData?.user?.user?.roomData?.status === 2,
    isLiveRadio: roomData?.live_type_audio ?? false,
    nickname: userData?.user?.user?.nickname ?? "",
    sec_uid: userData?.user?.user?.secUid ?? "",
    avatar: userData?.user?.user?.avatar ?? "",
    api: "userHTML",
    room: {
      title: "",
      cover: "",
      id_str: userData?.user?.user?.roomIdStr,
      stream_url: liveCoreSdkData,
    },
  };
}
