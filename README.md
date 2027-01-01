# biliLive-tools

![Downloads](https://img.shields.io/github/downloads/renmu123/biliLive-tools/total)

这是一个直播的一站式工具，支持弹幕转换与视频压制并上传至B站，支持斗鱼、虎牙、B站、抖音、快手、小红书、TikTok直播录制，支持[B站录播姬](https://github.com/BililiveRecorder)、[blrec](https://github.com/acgnhiki/blrec)、[DDTV](https://github.com/CHKZL/DDTV)、[oneliverec](https://www.oneliverec.cc/zh-cn/)的webhook。
如果你是录播man正在寻找xml弹幕转换、弹幕压制、webhook上传工具，如果你是切片man正在寻找下载录播视频工具，如果你厌倦了b站的多p上传，你可以来试试本软件。  
做这款工具的初衷是为了解决录播工具的碎片化，往往想完整处理一场带有弹幕的录播要使用多个软件的配合，一些工具只有CLI，加大了使用难度。  
软件的目标是开箱即用，体验优先，默认配置下满足大部分人使用需求，同时支持个性化需求来增加可用性。  
你可以在B站查看[系列教程](https://www.bilibili.com/video/BV1Hs421M755/)

# 功能介绍

- 支持斗鱼、虎牙、B站、抖音、快手、小红书、TikTok多平台直播录制，支持FFmpeg、mesio、录播姬多种录制引擎，支持弹幕录制及更多高级选项
- 支持录播姬、blrec、DDTV、onelivrec等多个平台的webhook自动化处理
- 支持录制文件自动压制弹幕、B站上传、同步至网盘
- 支持任意录制平台基于文件监听的自动化支持
- 支持基于Danmakufactory的现代化XML文件转ASS的GUI
- 支持利用弹幕及高能点进行视频粗剪
- 支持批量进行视频压制、转码、合并、FLV文件修复
- 支持自动下载搬运斗鱼、虎牙录播至B站
- 支持下载斗鱼、虎牙、B站、快手的直播录像
- 支持多种类型的通知
- 录播优化的视频切片，基于LLM的音乐翻唱分割以及歌词识别

**如果你使用了本软件，希望你在简介标注仓库地址或保留默认tag，本软件不存在任何数据追踪，我想大致知道使用使用人群及情况**

![preview](./docs/public/preview.png)

# 在线文档

文档地址：https://docs.irenmu.com

# 更新历史

[更新历史](https://github.com/renmu123/biliLive-tools/blob/master/CHANGELOG.md)

# DIY 更新日志

## 4.6.3（2027-01-01）修复单场录制时长上限到点停录后残留录制进程

- **原因**：4.6.1 把单场时长上限迁到通用层后，额度用尽时仅在检查入口做一次 10 分钟降频探测的闸门，探测到期仍会走完整的 `checkLiveStatusAndRecord`（取流 → 启动下载器 → 开录）；随后 `RecordStart` 事件的 `onSegmentStart` 发现额度为 0 立刻调用 `handle.stop()`，但此时 fluent-ffmpeg 尚未真正 spawn 进程，`kill` 静默失效，随后启动的 ffmpeg 成为无人管理的孤儿进程继续写盘（WebUI 显示空闲、后台一直录）。同时 `isExhausted` 只查内存状态，容器/进程重启后额度状态从内存丢失，已录满的场次会被放行开录后再立刻停掉，命中上述竞态。
- **额度探测只查状态**：`liveManager` 在额度用尽后的探测改为调用 `recorder.getLiveInfo()` 并 `syncSession`，不再进入开录流程；`getLiveInfo` 返回类型补上可选 `liveId`，换场后自动重置额度、下播则清空落盘记录。
- **冷启动恢复**：`isExhausted` 在内存无状态时回退读取落盘的 `quota-state.json`（校验 `liveId`，换场才视为新场），重启后已录满的场次不会重新开录。
- **停止竞态防护**：`FFmpegDownloader` 增加 `stopRequested` 标记，`run()` 前置拦截、并在 fluent-ffmpeg `start` 事件里补杀已请求停止的进程，彻底消除 stop 早于 spawn 导致的孤儿 ffmpeg。
- **记账保护**：`onSegmentStart` 在无句柄或停止调用异常时不再把超额时间记入额度。
- **相关文件**：`packages/liveManager/src/maxDuration.ts`、`packages/liveManager/src/manager.ts`、`packages/liveManager/src/recorder.ts`、`packages/liveManager/src/downloader/FFmpegDownloader.ts`。

## 4.6.2（2026-12-31）抖音团播账号轮询 + 斗鱼 Cookie 整点前自动更新

- **抖音团播账号轮询**：工具 → 抖音加固监控新增「团播账号轮询」卡片，可选择轮询使用的账号池 Cookie、设置轮询间隔（秒，最小 30，默认 300）并启停/立即轮询；轮询使用该账号登录 Cookie 调用抖音关注页「正在直播」列表（`webcast/feed/follow_top`），再按房间核对团播成员名单，识别出团播房间后把团播主号（`webRid`）、房间 id、标题与成员名单合并写入数据目录 `tuanboid.json`（保留历史 `firstSeenAt` / `lastSeenAt`）。
- **新增接口**：`GET /douyin/tuanbo-poll`（配置与运行状态）、`POST /douyin/tuanbo-poll`（保存配置）、`POST /douyin/tuanbo-poll/run`（立即执行一次）。
- **配置项**：`recorder.douyin.tuanboPollEnabled`、`tuanboPollCookie`（账号池账号 id 或备注名，留空取第一个启用账号）、`tuanboPollInterval`（秒）。
- **斗鱼 Cookie 自动更新**：每天每个整点前一分钟（HH:59:00，例如 19:59:00）自动强制刷新所有已保存斗鱼账号的 Cookie，单个账号失败不影响其他账号，并在下次整点前重试。
- **相关文件**：新增 `packages/DouYinRecorder/src/tuanboPoll.ts`、`packages/shared/src/recorder/tuanboPoll.ts`；修改 `packages/shared/src/recorder/douyu.ts`、`packages/shared/src/index.ts`、`packages/http/src/routes/douyin.ts`、前端 `DouyinGuard.vue` / `apis/douyin.ts`、配置默认值与类型。

## 4.6.1（2026-12-30）单场录制时长上限升级为全平台通用

- **统一实现**：将原 `DouYinRecorder` 专属的单场录制时长上限逻辑（`maxDuration.ts`）迁移到 `liveManager` 层，所有平台（B站、斗鱼、虎牙、抖音、快手、小红书、TikTok）统一生效。
- **Manager 统一挂载**：`liveManager` 在 `RecordStart` / `RecordStop` 事件中累计实际录制时长并按剩余额度准点停止；在自动检查（`checkOnce` 与 B 站批量查询）前按额度做闸门与 10 分钟降频探测；手动「开始录制」会重新授予完整额度。
- **配置字段**：新增通用字段 `maxRecordMinutes`（分钟，0 表示不限制）；兼容旧版 `douyinMaxRecordMinutes` / `douyinMaxRecordHours` 配置，老房间无需修改；持久化文件改为 `quota-state.json`，并兼容读取旧 `douyin-quota-state.json`。
- **界面**：添加直播间与批量添加中的「单场时长上限（分）」不再只对抖音显示，对所有平台开放。
- **修复**：`recordRetryImmediately` 在达到单场上限停止后不再立即重试；「达到单场录制时长上限」不再被判定为短录制而触发切换线路。

## 4.5.1-fix2（2026-12-29）修复视频合并目录选择与查看分组无反应

- **Docker/Web 目录选择**：文件浏览器在文件、目录、保存模式下点击文件夹统一进入目录，进入目标文件夹后点「选择文件夹」确认当前目录；目录弹窗支持 `defaultPath` 初始定位；独立弹窗挂载补充 Pinia，避免 Web 模式下主题 Store 缺少实例导致异常。
- **查看分组文件**：`VideoMerge.vue` 的「查看」按钮改为在 setup 顶层获取 `useDialog()` 后调用 `dialog.info(...)`，修复点击无反应；弹窗正常显示分组内文件名与录制时间。

## 4.5.1-fix1（2026-12-28）修复 B 站接口 412（request was banned）

- **原因**：B 站接口开始拦截过旧的浏览器 UA，`BilibiliRecorder` 原先使用 `Chrome/119.0.0.0`，导致 `room_init`、`getRoomBaseInfo` 等接口持续返回 HTTP 412（`code -412, request was banned`）。
- **修复**：将 `packages/BilibiliRecorder/src/bilibili_api.ts` 的 User-Agent 更新为 Windows Chrome 159，并统一补充 `Accept`、`Accept-Language`、`Referer: https://live.bilibili.com/`；`getBuvidConf()` 同步使用新 UA 与请求头。

## 4.5.0-fix3（2026-12-28）快手限流与滑块风控处理优化

- **请求过快（errorType 2 / HTTP 429）**：单独识别为限流并进入全局冷却（60 秒起步，连续触发翻倍至最长 10 分钟），不再立即重建会话重试；冷却期间所有房间快速失败、不发网络请求。
- **滑块验证（errorType 400002 / 页面滑块验证）**：单独识别为滑块风控并进入更长冷却（5 分钟起步，最长 30 分钟），不重试；提示可在浏览器打开 `live.kuaishou.com` 完成滑块验证或更换 Cookie。
- **全局请求节流**：快手页面请求全局串行，相邻请求间隔 2～3 秒随机抖动；默认检查间隔调整为 120 秒、默认单线程、房间间隔 3 秒；房间详情缓存延长至 8 秒。
- **用户 Cookie 兜底**：填写 Cookie 仍被滑块/风控拦截时，临时降级匿名会话尝试，并在 10 分钟内优先走匿名会话；匿名会话也可在成功请求后解除冷却。
- **请求头对齐真实浏览器**：`User-Agent`、`sec-ch-ua*` 更新为 Windows Chrome 159 画像，补充 `Cache-Control: max-age=0`、`Upgrade-Insecure-Requests: 1`，页面导航使用 `sec-fetch-site: none`。
- 设置页快手说明与错误提示同步更新，明确滑块验证处理方式。

## 4.5.0-fix2（2026-12-28）修复应用类型检查未使用变量告警

- 修复 `packages/KuaishouRecorder/src/stream.ts` 中 `parsedUrl` 变量只赋值未读取导致的 `TS6133` 编译错误（改为仅校验 URL 合法性）。

## 4.5.0-fix1（2026-12-28）修复快手录制器编译类型错误

- 修复 `packages/KuaishouRecorder/src/stream.ts` 匿名会话引导中 `task` 变量在自身初始化闭包内被引用导致的 `TS2454: Variable 'task' is used before being assigned` 编译错误，改为先创建任务对象再赋值 `promise`。

## 4.5.0（2026-12-28）新增快手直播录制支持（WebUI 添加直播间与录制配置）

- **新增录制器包**：新增 `packages/KuaishouRecorder`（provider id `Kuaishou`），参照 `wzgrx/pure_live` 的快手方案实现：解析 `live.kuaishou.com/u/{主播ID}` 页面 `window.__INITIAL_STATE__` 中的 `liveroom.playList`，支持 `live.kuaishou.com/u/...` 与 `v.kuaishou.com` 等分享链接提取主播 ID；标题缺失时使用分区名兜底。
- **匿名会话与清晰度**：默认自动建立匿名会话（Cookie 缓存 30 分钟，处理 `did/clientid/client_key/kpn`），支持 H264/HEVC 播放地址；按页面返回的清晰度从高到低生成可用流，可选画质 `highest/high/medium/low/lowest`；识别风控/验证码、房间不存在、未开播等状态并给出明确错误，对限流做缓存与退避。
- **录制请求头**：录制时自动向下载器附加快手所需的 `User-Agent / Origin / Referer / Cookie`，支持在配置中填写可选 Cookie 以应对验证码或风控。
- **录制配置**：全局配置新增「快手」栏目（画质、可选 Cookie、检查间隔、最大并发线程、等待时间）；「录制设置 → 直播录制」新增快手标签页。
- **添加直播间 WebUI**：平台下拉新增「快手」，支持标准链接 `https://live.kuaishou.com/u/主播ID` 解析；新增直播间表单支持画质与 Cookie 设置（可跟随全局）；批量添加中新增「快手专属」设置区；快手暂不支持弹幕录制。
- **其它**：直播间卡片支持快手房间链接跳转，类型定义补充 `KuaishouRecorderConfig`，相关测试 mock 同步补齐。

## 4.4.1（2026-12-27）文件浏览器支持一键全选当前文件夹视频并显示已选数量

- **一键全选**：文件浏览器弹窗（B站上传等选择视频文件场景）新增「全选当前文件夹视频」按钮，全部勾选后自动切换为「取消全选当前文件夹视频」。
- **已选数量**：工具栏实时显示 `已选 N 个视频`，随勾选、取消、切换文件夹自动更新。
- 仅勾选当前文件夹内符合视频扩展名的文件，不包含子文件夹。

## 4.4.0（2026-12-27）视频合并支持按目录扫描、前缀全量归组与最早文件日期命名

- **目录分组批量合并**：新增 `packages/shared/src/task/videoGroupScan.ts`，按 `.ts` / `.mp4` / `.flv` 递归扫描输入目录，识别录制文件名 `前缀_YYYY年M月D日H点m分s秒.ext`。
- **前缀全量归组**：同一前缀的所有分段无论间隔多少天都归为一组，不再按日期拆分；组内按文件名解析的录制时间升序排列。
- **最早文件日期命名**：组名和输出文件日期取组内最早文件的日期并去除前导零，例如 12月27日与12月28日的分段合并后命名为 `前缀_2026年12月27日.ts`。
- **成品隔离**：`前缀_合并.ext`、`前缀_YYYY年M月D日.ext` 单独显示为成品组不可勾选；修复原版成品文件可能混入普通分段组被重复拼接的问题。
- **合并规则**：多文件分组使用 ffmpeg concat + `-c copy` 无损合并为 `.ts`；单文件分组直接移动并按合并名重命名（保留原扩展名）；可选合并成功后源文件移入回收站；补充补前缀（`萌妹精选：前缀_日期.ts`）、重名自动追加 `(1)`、合并前编码/分辨率/采样率一致性检查。
- **页面与接口**：新增 `/task/scanVideoGroups`、`/task/mergeVideoGroups`；「视频合并」页恢复为目录分组模式，原按文件列表手动合并保留为「手动合并（按文件列表）」页面（`/videoMergeManual`）。
- 同步在 `VideoMergeOptions` 中增加可选 `name`，供分组任务自定义显示名称。

## 4.3.6（2026-12-26）批量添加直播间支持逐房间编辑备注与参数

- **逐行编辑**：批量添加直播间解析完成后，每个成功的直播间都可以单独勾选是否添加、修改备注名称，以及单独设置画质、自动录制、发送 webhook、单场时长上限（抖音）、接口、录制器类型、视频格式、分段、弹幕、通知等常用参数。
- **全部高级参数**：每行可展开「展开参数」，支持平台专属配置（B站账号/流格式/编码/自定义 Host；斗鱼账号/线路/编码；虎牙线路；抖音流格式/Cookie/Cookie 模式/双屏直播流/独立代理；小红书 Cookie；TikTok 流格式/编码/Cookie）以及保存封面、转 MP4、标题屏蔽词、展示权重、监控时间段、调试模式等。
- **跟随全局与独立覆盖**：未修改的参数继续跟随全局设置；手动修改过的字段会自动记入 `noGlobalFollowFields`，按该直播间的独立配置生效。
- **行内准确显示全局默认值**：弹窗初始化时把各「跟随全局」字段填充为当前全局生效值，避免误显示为组件默认值。
- **失败重试**：某个房间添加失败时保留失败行并显示原因，已成功添加的行自动移除，避免重复添加。
- 同步补齐后端 `add`/`update` 接口对 `cookiePool` 字段的白名单透传。

## 4.3.5-fix1（2026-12-25）抖音本场成员自动抓取（免浏览器）

- **自动抓取**：抖音直播间开始录制（`RecordStart`）时，自动使用账号池选中的 Cookie 调用直播页本场成员接口（`query_push_member_by_room` + `query_group_member_infos`），无需启动浏览器或单独导出 `douyin_session.json`。
- **成员整理**：按 `sec_uid` 合并去重，排除主播本人，缺失抖音号时调用 `profile/other` 解析（带 `uid` 前 15 位严格校验），解析失败或无抖音号的成员跳过并记录日志。
- **落盘 `member.json`**：保存在数据目录（Docker `/app/data`，exe 与 `appConfig.json` 同目录），数组格式：
  `{ "room": "直播间备注", "username": "成员用户名", "douyinId": "成员抖音号", "fetchedAt": "YYYY-MM-DD HH:mm:ss" }`
  每次抓取原地更新同一 `room + douyinId` 的用户名与抓取时间，新成员追加，其它直播间记录保留；解析失败会备份为 `.broken-*.bak` 后重建。
- **去重与限速**：同一场次（频道 + liveId）成功抓取后 30 分钟内不重复，失败 60 秒后可重试；多房间串行处理；接口间隔 350ms、资料解析间隔 300ms；所有请求复用统一请求器（节点限速、Cookie 池、SecSDK 签名与指纹头）。
- **调试接口**：`POST /douyin/room-members/grab`，body `{ roomId, roomName? }`，手动补抓一次并返回结果与文件路径。
- 可用环境变量 `DOUYIN_AUTO_GRAB_MEMBERS=0` 关闭自动抓取。

## 4.3.4-fix3（2026-12-23）Web 指纹风控进一步加固（对齐真实抓包与种子画像）

- **种子驱动的稳定画像**：借鉴 CloakBrowser Manager 的 `fingerprint_seed` 思路，新增 `DOUYIN_WEB_SEED`（10000–99999，默认 `62026`）确定性生成整套 Web 参数：Chrome 158 UA、`sec-ch-ua`（对齐真实顺序/品牌）、屏幕分辨率、CPU 核心数、设备内存、网络 downlink/RTT、时区与 Blink 版本；同一 profile 跨启动、跨请求保持稳定，不再每次请求随机变化。
- **`a_bogus` 窗口指纹稳定化**：由种子 + 屏幕分辨率确定性推导 `inner/outer/screen` 尺寸并写入 `a_bogus`，不再每次请求随机（原实现与 query 的 `screen_width/height` 不一致）。
- **对齐真实 live.douyin.com 抓包**：`/webcast/room/web/enter/` 增加 `app_name=douyin_web`、`os_name`、`os_version`、空 `enter_source/insert_task_id/live_reason` 等真实字段；移除直播页实际不发送的 `version_code/version_name/update_version_code/webcast_sdk_version` 与 `Room-Enter-User-Login-Ab`；保留 Cookie 存在时的 `msToken`/`verifyFp`。
- **指纹一致性自检**：环境变量手工覆盖造成 UA、`browser_version`、`sec-ch-ua`、平台相互矛盾时，在监控页展示告警。
- **CDP 兜底与账号池测活统一 profile**：CDP 兜底的窗口尺寸、语言、UA、时区、`userAgentMetadata` 全部使用当前指纹 profile；Cookie 池测活请求补齐 `sec-ch-ua*` 与 `Accept-Language`。
- **监控页**：展示指纹种子及来源、硬件/时区、系统内核与自检告警。

## 4.3.4-fix2（2026-12-23）修复账号池测活接口

- 测活默认接口改为 `https://live.douyin.com/webcast/user/me/?aid=6383`（原 `passport/web/account/info/` 返回“该应用无权限”，会误报“没有 user_id”）。
- 测活解析兼容 `data.id` / `data.user_id` / `user.uid` 等返回结构，并正确识别 `status_code=20003`（Cookie 失效/未登录）、`data.error_code` 错误；请求头 Origin/Referer 按目标域名自动匹配。

## 4.3.4-fix1（2026-12-23）抖音账号池、风控解耦、SSR 独立限频与 Web 参数对齐

- **多账号 Cookie 池增强**：新增「抖音加固风控 → 抖音账号池」可视化管理（备注名、Cookie、单独启用/停用、保存、重置冷却、立即测活）；按直播间号哈希均匀分配账号并固定房间绑定；账号级全局冷却（5→15→60 分钟）；新增 `/douyin/cookie-pool`（GET/POST）、`/cookie-pool/reset`、`/cookie-pool/probe`；可选定时测活（`DOUYIN_COOKIE_PROBE_INTERVAL_MS`）。
- **错误类型与端点解耦**：`classifyRiskDecision` 按凭据/签名/端点/通道/节点分层处置；`403-uifid` 冷却账号并短暂冷却端点、`403-signature/validate` 仅端点短冷却、`html-risk` 仅通道端点冷却、`403/444/429/验证码` 才触发节点熔断、`10011` 60 秒内 3 次升级节点冷却；同一错误对象多层上报自动去重，房间退避不再叠加节点/账号级错误。
- **直播页 SSR 独立通道**：`webHTML` 拆分为 `ssrRoom.ts` 独立请求与 `ssrGuard.ts` 限频（默认全局间隔 2 秒、单房间 10 分钟、并发 1、通道风控冷却 5→15→30 分钟），SSR 错误标记 `[SSR-CHANNEL]` 只冷却 SSR/webHTML 不熔断节点；新增验证码页/空壳 SPA 页识别。
- **Web 参数指纹对齐**：`webcast/room/web/enter` 使用同源 `DouyinWebProfile`（UA、Client Hints、`browser_*`、`version_code=170400`、`version_name=17.4.0`、`update_version_code=170400`、`webcast_sdk_version=2450`，支持环境变量覆盖），签名前一次性组装参数并在 Cookie 存在时附带 `msToken`/`verifyFp`。
- **界面合并**：菜单/页面统一为「抖音加固风控」，Cookie 池输入统一到抖音账号池卡片，集中展示账号池字段、SSR 通道状态/统计、Web 参数指纹与 SecSDK 自动签名状态。

## 4.3.2-fix1（2026-12-22）抖音取流一致性与降级链修复

- **修复“检查失败，It must be called getStream when living”误报**：`getStream` 统一走状态探测的接口降级链（`web → webHTML → mobile → userHTML → CDP`），并新增 `requireLiving` 交叉确认；单个接口返回 `living=false` 时不再直接判定未开播，避免状态探测经 `webHTML/mobile` 判在播、取流却用单一接口拿到未开播而报错。
- **录制决策使用实时探测结果**：自动检查调用 `getInfo` 时跳过 5 秒状态缓存（`rejectCache: true`），防止刚下播的房间因缓存仍被当作在播；状态展示与弹幕等其它场景继续使用 5 秒缓存。
- **下播/冷却优雅处理**：确认未开播不再记为检查失败、不触发房间冷却、不刷 `Manager error`；节点风控冷却期间自动检查静默跳过，录制中的房间不受影响。
- 其他：节点级熔断仅在验证码 / 444 / 403 / 429 等节点级风控响应时触发；`html-risk` 仅交给端点冷却与降级链处理；`10011` 需 60 秒内累计 3 次才升级为节点级熔断。

## 4.3.2（2026-12-22）抖音录制五级风控加固与监控看板

- **SecSDK URL 签名**：Web 详情接口支持 `uifid` / `timestamp` / `x-secsdk-web-signature`（`DOUYIN_SECSDK_SALT` 配置盐值，直播 `webcast` 接口继续使用 `a_bogus` 不叠加）。
- **节点级风控护栏**：全节点请求预算 ≤5 req/s、房间启动 ≤2 间/秒、节点熔断档位 2→4→8→16→30 分钟、同一冷却窗口并发事件合并、冷却 30 分钟无触发自动重置档位。
- **接口降级链与代理**：状态探测与取流支持 `web → webHTML → mobile → userHTML → CDP` 降级；状态结果 5 秒缓存；支持按房间独立代理与全局 `douyin.proxy`。
- **监控看板与调试接口**：新增 `GET /douyin/status`、`GET /douyin/metrics`、`POST /douyin/guard/reset`、`POST /douyin/secsdk/sign`，前端新增“抖音加固监控”页面，可查看每分钟请求数、熔断次数、风险类型/状态码统计与 SecSDK 签名调试。
- **Bug 修复**：重建负载均衡退避状态机，避免失败计数无上限累加导致 `RangeError` 与端点永久封禁；错误摘要与日志去除整页反爬 HTML 与 Cookie 明文。

## 4.3.1-fix1（2026-12-21）基于上游 4.3.0 融合定制功能

- 续传分P数显示：续传弹窗选择历史稿件后显示该稿件的分P数。
- 批次归档工具：扫描目录按文件名录制时间归档视频到“2026年10月7日第二批”等批次子目录，并同步历史记录路径。
- 录制文件自动批次归类：按批次边界（默认 06:00 / 17:00）自动将录制文件归入对应批次目录，支持 `{batch}` 等占位符。
- 抖音单场录播时长上限：按分钟设置单场录制时长上限，到达上限自动停止本场录制。

# 安装

客户端可直接在 [release](https://github.com/renmu123/biliLive-tools/releases) 或 [夸克网盘](https://pan.quark.cn/s/6da253a1ecb8) 中下载，更多内容见[文档](https://docs.irenmu.com/guide/installation.html)

# 交流地址

交流 QQ 群：872011161

# 开发

具体见内容 [文档](https://docs.irenmu.com/development/guide.html)

## 关于PR

提 PR 前，最好先提一个 issue，以防重复或者 PR 不被接收

## WebUI项目地址

为github actions自动编译

地址：https://github.com/renmu123/biliLive-webui

# 赞赏

如果本项目对你有帮助，请我喝瓶快乐水吧，有助于项目更好维护。  
爱发电：[https://afdian.com/a/renmu123](https://afdian.com/a/renmu123)  
你也可以给我的 B 站帐号 [充电](https://space.bilibili.com/10995238)

# License

GPLv3

# 参考资料 & 鸣谢

<ul>
  <li>
    <a href="https://github.com/hihkm/DanmakuFactory" class="external" target="_blank"
      >DanmakuFactory</a
    >
  </li>
  <li>
    <a href="https://github.com/biliup/biliup-rs" class="external" target="_blank"
      >biliup-rs</a
    >
  </li>
  <li>
    <a
      href="https://github.com/BililiveRecorder/BililiveRecorder"
      class="external"
      target="_blank"
      >BililiveRecorder</a
    >
  </li>
  <li>
    <a href="https://github.com/renmu123/biliAPI" class="external" target="_blank">biliAPI</a>
  </li>
  <li>
    <a href="https://github.com/WhiteMinds/LiveAutoRecord" class="external" target="_blank"
      >LiveAutoRecord</a
    >
  </li>
</ul>
