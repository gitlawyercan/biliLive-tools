/**
 * 抖音直播「本场成员」免浏览器抓取
 *
 * 当抖音直播间开始录制时，自动调用直播页 Webcast 的两个成员接口，合并去重并解析成员抖音号，
 * 更新数据目录（与 appConfig.json 同目录，Docker 为 /app/data）下的 member.json。
 *
 * 实测依据（2026-12-25）：
 *  - 只需有效抖音登录 Cookie，无需启动浏览器；
 *  - 账号池 Cookie 可直接调用（与单账号 Cookie 行为一致）；
 *  - 主播本人会出现在 group 接口中，需要按 owner sec_uid 排除。
 *
 * member.json 为数组，每条记录：
 *   { room, username, douyinId, fetchedAt }
 * 同一直播间 + 同一抖音号的记录原地更新用户名与抓取时间，新成员追加，其余直播间不变。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { URLSearchParams } from "node:url";

import { getActiveCookie, type CookiePoolRecorder } from "./cookiePool.js";
import { getDouyinWebProfile } from "./douyin_headers.js";
import { douyinRequester, withProxy } from "./douyin_api.js";
import { getInfo } from "./stream.js";

export interface RoomMemberRecord {
  /** 团播直播间（以录制器备注 remarks 为准） */
  room: string;
  /** 成员用户名（昵称） */
  username: string;
  /** 成员抖音号 */
  douyinId: string;
  /** 抓取时间（本地时间 YYYY-MM-DD HH:mm:ss） */
  fetchedAt: string;
}

export interface RoomMemberInfo {
  secUid: string;
  uid: string;
  nickname: string;
  douyinId: string;
  score: number;
}

export interface RoomMemberGrabResult {
  room: string;
  webRoomId: string;
  live: boolean;
  roomId?: string;
  ownerSecUid?: string;
  members: RoomMemberInfo[];
  /** 解析不到抖音号而跳过的成员数 */
  skipped: number;
  saved: boolean;
  file: string;
  errors: string[];
}

export interface MemberGrabRecorder extends CookiePoolRecorder {
  remarks?: string;
  proxy?: string;
  cookieMode?: string;
  liveInfo?: {
    living?: boolean;
    owner?: string;
    title?: string;
    liveId?: string;
    uid?: string;
  };
}

export interface GrabRoomMembersOptions {
  /** 直播间 web_rid（如 94022696592） */
  roomWebId: string;
  /** 团播直播间备注名 */
  roomName?: string;
  /** 抖音登录 Cookie（来自账号池/单 Cookie 配置） */
  cookie: string;
  proxy?: string;
  /** 已知内部直播 ID（场次 room_id），传入可省去一次状态请求 */
  liveId?: string;
  /** 主播 sec_uid，用于排除主播本人 */
  ownerSecUid?: string;
  /** 覆盖 member.json 所在目录（默认与 appConfig.json 同目录） */
  dataDir?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MEMBER_REQUEST_GAP_MS = 350;
const PROFILE_REQUEST_GAP_MS = 300;
const AUTO_SUCCESS_DEDUPE_MS = 30 * 60 * 1000;
const AUTO_FAIL_RETRY_MS = 60 * 1000;

const profileCache = new Map<string, string>();
const autoAttempts = new Map<string, { at: number; ok: boolean }>();
const autoPending = new Set<string>();
let autoQueue: Promise<unknown> = Promise.resolve();

function keyOfUid(uid: unknown): string {
  return String(uid ?? "").slice(0, 15);
}

function formatLocalTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function summarizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return raw.replace(/cookie[^;,\n]*/gi, "cookie=***").slice(0, 180);
}

function asJson(data: unknown): any {
  if (typeof data === "string") {
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  }
  return data;
}

/** member.json 路径：Docker 为 /app/data/member.json，exe 为用户数据目录 */
export function getMemberFilePath(dataDir?: string): string {
  const dir =
    dataDir && dataDir.trim()
      ? dataDir.trim()
      : process.env.BILILIVE_CONFIG_DIR || path.join(process.cwd(), "data");
  return path.join(dir, "member.json");
}

async function readMemberRecords(file: string): Promise<RoomMemberRecord[]> {
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("member.json 不是数组");
    return parsed.filter(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof item.room === "string" &&
        typeof item.douyinId === "string",
    ) as RoomMemberRecord[];
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    console.warn(`[DouYin][roomMembers] 读取 ${file} 失败，将备份后重建：${summarizeError(error)}`);
    try {
      await fs.rename(file, `${file}.broken-${Date.now()}.bak`);
    } catch {
      // ignore backup failure
    }
    return [];
  }
}

async function writeMemberRecords(file: string, records: RoomMemberRecord[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(records, null, 2)}\n`, "utf8");
}

/**
 * 写入/更新 member.json：
 * 同一 room + douyinId 原地更新 username 与 fetchedAt；新成员追加；其它直播间记录保留。
 */
export async function upsertMemberRecords(
  room: string,
  members: Array<{ username: string; douyinId: string }>,
  fetchedAt: string,
  file = getMemberFilePath(),
): Promise<RoomMemberRecord[]> {
  const records = await readMemberRecords(file);
  const next = records.slice();
  const indexByKey = new Map<string, number>();
  next.forEach((record, index) => {
    indexByKey.set(`${record.room}\u0000${record.douyinId}`, index);
  });

  for (const member of members) {
    const dyid = String(member.douyinId || "").trim();
    if (!dyid) continue;
    const username = String(member.username || "").trim() || dyid;
    const key = `${room}\u0000${dyid}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      next[existingIndex] = {
        ...next[existingIndex],
        room,
        username,
        douyinId: dyid,
        fetchedAt,
      };
    } else {
      indexByKey.set(key, next.length);
      next.push({ room, username, douyinId: dyid, fetchedAt });
    }
  }

  await writeMemberRecords(file, next);
  return next;
}

function buildLiveHeaders(cookie: string, referer: string): Record<string, string> {
  const profile = getDouyinWebProfile();
  return {
    cookie,
    "User-Agent": profile.ua,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": `${profile.language},zh;q=0.9`,
    Referer: referer,
    ...profile.clientHints,
  };
}

async function fetchMemberList(
  path: string,
  options: {
    cookie: string;
    webRoomId: string;
    roomId: string;
    proxy?: string;
  },
): Promise<any[]> {
  const params = new URLSearchParams({
    aid: "6383",
    app_name: "douyin_web",
    live_id: "1",
    device_platform: "web",
    language: getDouyinWebProfile().language,
    enter_from: "link_share",
    cookie_enabled: "true",
    room_id: options.roomId,
    scene: "1",
  });
  const url = `${path}?${params.toString()}`;
  const res = await douyinRequester.get(url, 
    withProxy(
      {
        timeout: 15_000,
        headers: buildLiveHeaders(options.cookie, `https://live.douyin.com/${options.webRoomId}`),
      },
      options.proxy,
    ),
  );
  return asJson(res.data);
}

async function fetchProfileDyid(
  member: { secUid: string; uid: string },
  options: { cookie: string; proxy?: string },
): Promise<string> {
  const params = new URLSearchParams({
    device_platform: "webapp",
    aid: "6383",
    channel: "channel_pc_web",
    sec_user_id: member.secUid,
    publish_video_strategy_type: "2",
    pc_client_type: "1",
    version_code: "170400",
    version_name: "17.4.0",
    cookie_enabled: "true",
    platform: "PC",
    downlink: "10",
  });
  const url = `https://www.douyin.com/aweme/v1/web/user/profile/other/?${params.toString()}`;
  const res = await douyinRequester.get(
    url,
    withProxy(
      {
        timeout: 15_000,
        headers: buildLiveHeaders(options.cookie, "https://www.douyin.com/"),
      },
      options.proxy,
    ),
  );
  const json = asJson(res.data);
  const user = json?.user;
  if (!user) return "";
  // 严格校验，避免解析到登录账号或错配他人
  if (user.sec_uid && user.sec_uid !== member.secUid) return "";
  if (user.uid != null && member.uid && keyOfUid(user.uid) !== keyOfUid(member.uid)) return "";
  const uniqueId = String(user.unique_id ?? "").trim();
  if (uniqueId) return uniqueId;
  const shortId = String(user.short_id ?? "").trim();
  return shortId && shortId !== "0" ? shortId : "";
}

function isOwner(user: any, ownerSecUid?: string, ownerUid?: string): boolean {
  if (!user) return false;
  if (ownerSecUid && user.sec_uid && user.sec_uid === ownerSecUid) return true;
  const uid = String(user.id_str ?? user.uid ?? "");
  return Boolean(ownerUid && uid && keyOfUid(uid) === keyOfUid(ownerUid));
}

/**
 * 抓取单个直播间的本场成员并更新 member.json。
 */
export async function grabRoomMembers(
  options: GrabRoomMembersOptions,
): Promise<RoomMemberGrabResult> {
  const webRoomId = String(options.roomWebId || "").trim();
  if (!/^\d+$/.test(webRoomId)) {
    throw new Error("roomWebId 需为数字直播间号");
  }
  if (!options.cookie) {
    throw new Error("缺少抖音登录 Cookie，无法抓取本场成员");
  }
  const room = options.roomName?.trim() || webRoomId;
  const file = getMemberFilePath(options.dataDir);
  const errors: string[] = [];

  let roomId = options.liveId?.trim() || "";
  let ownerSecUid = options.ownerSecUid?.trim() || "";
  if (!roomId || !ownerSecUid) {
    const info = await getInfo(webRoomId, {
      auth: options.cookie,
      proxy: options.proxy,
      rejectCache: true,
    });
    if (!info.living) {
      return {
        room,
        webRoomId,
        live: false,
        members: [],
        skipped: 0,
        saved: false,
        file,
        errors,
      };
    }
    roomId = roomId || info.liveId;
    ownerSecUid = ownerSecUid || info.uid;
  }
  if (!roomId) throw new Error("未能获取直播间内部 room_id");

  let pushResp: any = null;
  let groupResp: any = null;

  try {
    pushResp = await fetchMemberList(
      "https://live.douyin.com/webcast/anchor/together_live/query_push_member_by_room/",
      {
        cookie: options.cookie,
        webRoomId,
        roomId,
        proxy: options.proxy,
      },
    );
    if (pushResp?.status_code && pushResp.status_code !== 0) {
      errors.push(`push status_code=${pushResp.status_code}`);
    }
  } catch (error) {
    errors.push(`push: ${summarizeError(error)}`);
  }

  await sleep(MEMBER_REQUEST_GAP_MS);

  try {
    groupResp = await fetchMemberList(
      "https://live.douyin.com/webcast/anchor/group_live/query_group_member_infos/",
      {
        cookie: options.cookie,
        webRoomId,
        roomId,
        proxy: options.proxy,
      },
    );
    if (groupResp?.status_code && groupResp.status_code !== 0) {
      errors.push(`group status_code=${groupResp.status_code}`);
    }
  } catch (error) {
    errors.push(`group: ${summarizeError(error)}`);
  }

  if (!pushResp && !groupResp) {
    throw new Error(`本场成员接口均失败：${errors.join("; ")}`);
  }

  const merged = new Map<string, { user: any; score: number }>();
  const groupList = Array.isArray(groupResp?.data?.members) ? groupResp.data.members : [];
  const pushList = Array.isArray(pushResp?.data?.member_list) ? pushResp.data.member_list : [];
  for (const item of groupList) {
    const user = item?.user;
    if (!user?.sec_uid) continue;
    merged.set(user.sec_uid, { user, score: Number(item?.score) || 0 });
  }
  for (const item of pushList) {
    const user = item?.user;
    if (!user?.sec_uid) continue;
    const existing = merged.get(user.sec_uid);
    merged.set(user.sec_uid, {
      user: { ...(existing?.user ?? {}), ...user },
      score: Number(item?.score) || existing?.score || 0,
    });
  }

  const members: RoomMemberInfo[] = [];
  let skipped = 0;
  for (const { user, score } of merged.values()) {
    if (isOwner(user, ownerSecUid)) continue;
    const secUid = String(user.sec_uid || "");
    const uid = String(user.id_str ?? user.uid ?? "");
    const nickname =
      String(user.nickname ?? user.unique_id ?? user.short_id ?? "").trim() || secUid;
    let douyinId = String(user.display_id ?? user.unique_id ?? "").trim();
    if (!douyinId && profileCache.has(secUid)) {
      douyinId = profileCache.get(secUid) || "";
    }
    if (!douyinId) {
      try {
        await sleep(PROFILE_REQUEST_GAP_MS);
        douyinId = await fetchProfileDyid(
          { secUid, uid },
          { cookie: options.cookie, proxy: options.proxy },
        );
        if (douyinId) profileCache.set(secUid, douyinId);
      } catch (error) {
        errors.push(`profile(${uid || secUid.slice(0, 8)}): ${summarizeError(error)}`);
      }
    }
    if (!douyinId) {
      skipped++;
      continue;
    }
    members.push({ secUid, uid, nickname, douyinId, score });
  }
  members.sort((a, b) => b.score - a.score);

  const fetchedAt = formatLocalTime(new Date());
  await upsertMemberRecords(
    room,
    members.map((member) => ({ username: member.nickname, douyinId: member.douyinId })),
    fetchedAt,
    file,
  );

  return {
    room,
    webRoomId,
    live: true,
    roomId,
    ownerSecUid,
    members,
    skipped,
    saved: true,
    file,
    errors,
  };
}

/**
 * 录制开始时的自动抓取入口。
 *  - 同一场直播（webRoomId + liveId）成功抓取后 30 分钟内不重复；
 *  - 失败 60 秒后允许重试（应对录制重试）；
 *  - 多个直播间同时开播时串行执行，避免成员请求与资料解析突发。
 */
export function autoGrabRoomMembers(
  recorder: MemberGrabRecorder,
): Promise<RoomMemberGrabResult | null> {
  if (process.env.DOUYIN_AUTO_GRAB_MEMBERS === "0") return Promise.resolve(null);
  const webRoomId = String(recorder.channelId || "").trim();
  if (!webRoomId) return Promise.resolve(null);

  const liveId = recorder.liveInfo?.liveId ?? "";
  const key = `${webRoomId}:${liveId}`;
  const now = Date.now();
  const prev = autoAttempts.get(key);
  if (prev && now - prev.at < (prev.ok ? AUTO_SUCCESS_DEDUPE_MS : AUTO_FAIL_RETRY_MS)) {
    return Promise.resolve(null);
  }
  if (autoPending.has(key)) return Promise.resolve(null);
  autoPending.add(key);

  const run = async (): Promise<RoomMemberGrabResult | null> => {
    try {
      const cookie = getActiveCookie(recorder) || recorder.auth;
      if (!cookie) {
        console.warn(
          `[DouYin][roomMembers] ${webRoomId} 账号池无可用 Cookie，跳过本场成员抓取`,
        );
        autoAttempts.set(key, { at: Date.now(), ok: false });
        return null;
      }
      const result = await grabRoomMembers({
        roomWebId: webRoomId,
        roomName: recorder.remarks?.trim() || recorder.liveInfo?.owner || webRoomId,
        cookie,
        proxy: recorder.proxy,
        liveId: recorder.liveInfo?.liveId,
        ownerSecUid: recorder.liveInfo?.uid,
      });
      autoAttempts.set(key, { at: Date.now(), ok: result.live });
      return result;
    } catch (error) {
      autoAttempts.set(key, { at: Date.now(), ok: false });
      throw error;
    } finally {
      autoPending.delete(key);
    }
  };

  const task = autoQueue.then(run, run);
  autoQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
