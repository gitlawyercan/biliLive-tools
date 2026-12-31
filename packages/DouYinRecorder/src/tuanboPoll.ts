/**
 * 抖音「关注直播」轮询：发现团播账号并保存到 tuanboid.json
 *
 * 原理（2026-12 实测）：
 *  - 账号关注了一批团播成员后，调用 `www.douyin.com/webcast/feed/follow_top/`
 *    （关注页「正在直播」列表，POST + 登录 Cookie）即可拿到当前正在直播的被关注账号；
 *  - 返回的每一条 item 里：`data.id_str` 为实际房间 id，`web_rid` 为房间入口
 *    （团播时即团播主号的直播间号），`data.owner` 为成员账号信息；
 *  - 团播发现：同一房间的多个成员会指向同一个 roomId；再用
 *    `group_live/query_group_member_infos` + `together_live/query_push_member_by_room`
 *    核对/补全成员名单，成员数 ≥ 2 判定为团播房间；
 *  - 结果写入数据目录（与 member.json 同目录）下的 tuanboid.json：
 *    { updatedAt, lastAccount?, accounts: [{ webRid, roomId, title, members, firstSeenAt, lastSeenAt }] }
 */
import fs from "node:fs/promises";
import path from "node:path";

import { getDouyinWebProfile } from "./douyin_headers.js";
import { douyinRequester, withProxy } from "./douyin_api.js";

export interface FollowLiveEntry {
  /** 房间内部 id（data.id_str） */
  roomId: string;
  /** 房间入口 web_rid（团播时即团播主号的直播间号） */
  webRid: string;
  title: string;
  nickname: string;
  douyinId: string;
  uid: string;
  secUid: string;
}

export interface TuanboRoomMember {
  nickname: string;
  douyinId: string;
  uid: string;
  secUid?: string;
}

export interface TuanboRoomRecord {
  /** 团播主号直播间号 */
  webRid: string;
  roomId: string;
  title: string;
  members: TuanboRoomMember[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface TuanboFileData {
  updatedAt: string;
  lastAccount?: string;
  accounts: TuanboRoomRecord[];
}

export interface TuanboPollResult {
  at: string;
  file: string;
  account?: string;
  /** 关注直播列表条数 */
  followedLive: number;
  /** 本次核对的不同房间数 */
  roomsChecked: number;
  /** 本次发现的团播房间数 */
  tuanboFound: number;
  /** 本次新出现的团播房间数 */
  newFound: number;
  /** 核对失败的房间 id */
  failedRooms: string[];
  accounts: TuanboRoomRecord[];
}

const FOLLOW_TOP_URL = "https://www.douyin.com/webcast/feed/follow_top/";
const FOLLOW_TOP_BODY =
  "enter_source=homepage_pc_followtop&follow_session_id=0&need_map=1&need_pinned_info=0&source_key=web_homepage_follow_top";
const PUSH_MEMBER_URL =
  "https://live.douyin.com/webcast/anchor/together_live/query_push_member_by_room/";
const GROUP_MEMBER_URL =
  "https://live.douyin.com/webcast/anchor/group_live/query_group_member_infos/";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** tuanboid.json 路径：与 member.json 同目录（Docker 为 /app/data，exe 为用户数据目录） */
export function getTuanboFilePath(dataDir?: string): string {
  const dir =
    dataDir && dataDir.trim()
      ? dataDir.trim()
      : process.env.BILILIVE_CONFIG_DIR || path.join(process.cwd(), "data");
  return path.join(dir, "tuanboid.json");
}

function formatLocalTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function safeJson(data: unknown): any {
  if (typeof data === "string") {
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  }
  return data;
}

function buildHeaders(cookie: string, referer: string): Record<string, string> {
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

/** 拉取「关注页正在直播」列表（登录态 Cookie 必要） */
export async function fetchFollowLive(
  cookie: string,
  opts: { proxy?: string } = {},
): Promise<FollowLiveEntry[]> {
  const profile = getDouyinWebProfile();
  const params: Record<string, string> = {
    device_platform: "webapp",
    aid: "6383",
    channel: "channel_pc_web",
    pc_client_type: "1",
    pc_libra_divert: "Windows",
    update_version_code: profile.updateVersionCode,
    support_h265: "1",
    support_dash: "1",
    version_code: profile.versionCode,
    version_name: profile.versionName,
    cookie_enabled: "true",
    screen_width: String(profile.screenWidth),
    screen_height: String(profile.screenHeight),
    browser_language: profile.language,
    browser_platform: profile.browserPlatform,
    browser_name: profile.browserName,
    browser_version: profile.browserVersion,
    browser_online: String(profile.browserOnline),
    engine_name: profile.engineName,
    engine_version: profile.engineVersion,
    os_name: profile.osName,
    os_version: profile.osVersion,
    cpu_core_num: String(profile.cpuCoreNum),
    device_memory: String(profile.deviceMemory),
    platform: profile.platform,
    downlink: String(profile.downlink),
    effective_type: profile.effectiveType,
    round_trip_time: String(profile.roundTripTime),
  };
  const url = `${FOLLOW_TOP_URL}?${new URLSearchParams(params).toString()}`;
  const res = await douyinRequester.post(
    url,
    FOLLOW_TOP_BODY,
    withProxy(
      {
        timeout: 25_000,
        headers: {
          ...buildHeaders(cookie, "https://www.douyin.com/follow"),
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
      },
      opts.proxy,
    ),
  );
  const resp = safeJson(res.data);
  if (!resp || Number(resp.status_code) !== 0) {
    throw new Error(
      `抖音关注直播接口返回异常：status_code=${resp?.status_code ?? "unknown"} ${resp?.status_msg ?? ""}`.trim(),
    );
  }
  const list = Array.isArray(resp.data) ? resp.data : [];
  const entries: FollowLiveEntry[] = [];
  for (const item of list) {
    const room = item?.data ?? {};
    const owner = room?.owner ?? {};
    const roomId = String(room.id_str ?? "").trim();
    if (!roomId) continue;
    entries.push({
      roomId,
      webRid: String(item?.web_rid ?? owner?.web_rid ?? "").trim(),
      title: String(room.title ?? "").trim(),
      nickname: String(owner.nickname ?? "").trim(),
      douyinId: String(owner.display_id ?? owner.unique_id ?? "").trim(),
      uid: String(owner.id_str ?? owner.id ?? "").trim(),
      secUid: String(owner.sec_uid ?? "").trim(),
    });
  }
  return entries;
}

async function fetchMemberApi(
  pathname: string,
  options: { cookie: string; roomId: string; webRid?: string; proxy?: string },
): Promise<any[]> {
  const profile = getDouyinWebProfile();
  const params = new URLSearchParams({
    aid: "6383",
    app_name: "douyin_web",
    live_id: "1",
    device_platform: "web",
    language: profile.language,
    enter_from: "link_share",
    cookie_enabled: "true",
    room_id: options.roomId,
    scene: "1",
  });
  const url = `${pathname}?${params.toString()}`;
  const res = await douyinRequester.get(
    url,
    withProxy(
      {
        timeout: 15_000,
        headers: buildHeaders(
          options.cookie,
          `https://live.douyin.com/${options.webRid || options.roomId}`,
        ),
      },
      options.proxy,
    ),
  );
  const data = safeJson(res.data);
  if (Array.isArray(data?.data?.member_list)) return data.data.member_list;
  if (Array.isArray(data?.data?.members)) return data.data.members;
  return [];
}

/** 拉取某房间的团播成员（合并 push/group 两个接口并去重） */
async function fetchTuanboMembers(
  roomId: string,
  webRid: string,
  cookie: string,
  proxy?: string,
): Promise<TuanboRoomMember[]> {
  const merged = new Map<string, TuanboRoomMember>();

  const addList = (list: any[]) => {
    for (const item of list) {
      const user = item?.user ?? {};
      const uid = String(user.id_str ?? user.id ?? "").trim();
      const secUid = String(user.sec_uid ?? "").trim();
      const key = secUid || uid;
      if (!key) continue;
      const nickname = String(user.nickname ?? "").trim();
      const douyinId = String(user.display_id ?? user.unique_id ?? "").trim();
      const prev = merged.get(key);
      merged.set(key, {
        nickname: prev?.nickname || nickname,
        douyinId: prev?.douyinId || douyinId,
        uid: prev?.uid || uid,
        secUid: prev?.secUid || secUid || undefined,
      });
    }
  };

  let groupList: any[] = [];
  try {
    groupList = await fetchMemberApi(GROUP_MEMBER_URL, { cookie, roomId, webRid, proxy });
  } catch {
    groupList = [];
  }
  addList(groupList);
  await sleep(120);
  try {
    const pushList = await fetchMemberApi(PUSH_MEMBER_URL, { cookie, roomId, webRid, proxy });
    addList(pushList);
  } catch {
    // push 接口失败时仍保留 group 名单
  }
  return [...merged.values()];
}

async function readTuanboFile(file: string): Promise<TuanboFileData> {
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.accounts)) {
      return {
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        lastAccount: typeof parsed.lastAccount === "string" ? parsed.lastAccount : undefined,
        accounts: parsed.accounts.filter(
          (item: any) =>
            item && typeof item === "object" && typeof item.roomId === "string",
        ) as TuanboRoomRecord[],
      };
    }
  } catch (error: any) {
    if (error?.code !== "ENOENT") {
      try {
        await fs.rename(file, `${file}.broken-${Date.now()}.bak`);
      } catch {
        // ignore backup failure
      }
    }
  }
  return { updatedAt: "", accounts: [] };
}

async function writeTuanboFile(file: string, data: TuanboFileData): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

/**
 * 执行一次团播轮询：拉关注直播列表 → 核对每个房间的团播成员 → 合并写入 tuanboid.json
 */
export async function pollTuanboAccounts(opts: {
  cookie: string;
  proxy?: string;
  dataDir?: string;
  account?: string;
}): Promise<TuanboPollResult> {
  const { cookie, proxy, dataDir, account } = opts;
  const nowDate = new Date();
  const now = formatLocalTime(nowDate);
  const entries = await fetchFollowLive(cookie, { proxy });

  // 按房间聚合关注直播条目
  const roomMap = new Map<string, { webRid: string; title: string; items: FollowLiveEntry[] }>();
  for (const entry of entries) {
    const cur = roomMap.get(entry.roomId) ?? {
      webRid: entry.webRid,
      title: entry.title,
      items: [],
    };
    if (!cur.webRid && entry.webRid) cur.webRid = entry.webRid;
    if (!cur.title && entry.title) cur.title = entry.title;
    cur.items.push(entry);
    roomMap.set(entry.roomId, cur);
  }

  const detected: TuanboRoomRecord[] = [];
  const failedRooms: string[] = [];
  for (const [roomId, info] of roomMap) {
    let members: TuanboRoomMember[] = [];
    let isTuanbo = false;
    try {
      members = await fetchTuanboMembers(roomId, info.webRid, cookie, proxy);
      isTuanbo = members.length >= 2;
    } catch {
      failedRooms.push(roomId);
      // 接口失败时退化为「同房间出现多个已关注成员」的弱判断
      isTuanbo = info.items.length >= 2;
    }
    if (isTuanbo) {
      detected.push({
        webRid: info.webRid,
        roomId,
        title: info.title,
        members,
        firstSeenAt: now,
        lastSeenAt: now,
      });
    }
    await sleep(180);
  }

  const file = getTuanboFilePath(dataDir);
  const existing = await readTuanboFile(file);
  const existingByRoom = new Map(existing.accounts.map((item) => [item.roomId, item]));

  let newFound = 0;
  const nextAccounts: TuanboRoomRecord[] = [];
  const seen = new Set<string>();
  for (const record of detected) {
    const prev = existingByRoom.get(record.roomId);
    seen.add(record.roomId);
    if (prev) {
      nextAccounts.push({
        ...record,
        webRid: record.webRid || prev.webRid,
        title: record.title || prev.title,
        firstSeenAt: prev.firstSeenAt || record.firstSeenAt,
        lastSeenAt: now,
      });
    } else {
      newFound++;
      nextAccounts.push(record);
    }
  }
  // 以前发现过、本次不在播的团播房间保留历史记录（按 lastSeenAt 排序在后面）
  for (const prev of existing.accounts) {
    if (!seen.has(prev.roomId)) nextAccounts.push(prev);
  }
  nextAccounts.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));

  await writeTuanboFile(file, {
    updatedAt: now,
    ...(account ? { lastAccount: account } : {}),
    accounts: nextAccounts,
  });

  return {
    at: now,
    file,
    account,
    followedLive: entries.length,
    roomsChecked: roomMap.size,
    tuanboFound: detected.length,
    newFound,
    failedRooms,
    accounts: nextAccounts,
  };
}
