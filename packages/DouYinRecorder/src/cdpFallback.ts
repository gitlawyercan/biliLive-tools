/**
 * 抖音浏览器 CDP 兜底通道（降级链最后一环）
 *
 * 当 Web API / SSR HTML / mobile 全部失败（典型是验证码页或风控阻断）时，
 * 若本机/容器存在 Chromium/Chrome/Edge，则以无头模式真实浏览器打开直播间页面，
 * 读取渲染后的 DOM HTML，再复用 SSR 解析逻辑提取房间信息。
 *
 * 默认开启（发现浏览器可执行文件才生效），设置 DOUYIN_CDP_FALLBACK=0 可关闭。
 * 依赖 Node 22+ 内置 WebSocket（reactor 已要求 Node 版本）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDouyinWebProfile } from "./douyin_headers.js";
import { parseRoomInfoFromHtml } from "./htmlParser.js";
import type { RoomInfo } from "./types.js";

export function isCdpFallbackEnabled(): boolean {
  if (process.env.DOUYIN_CDP_FALLBACK === "0") return false;
  return true;
}

/** 查找本机 Chromium 可执行文件 */
export function findBrowserExecutable(): string | null {
  const envPath = process.env.CHROMIUM_PATH || process.env.CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];
  if (process.platform === "win32") {
    const programFiles = process.env.PROGRAMFILES ?? "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA ?? "";
    candidates.push(
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      localAppData ? path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
      localAppData ? path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
  } else {
    candidates.push(
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
      "/snap/bin/chromium",
    );
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function rmDirSafe(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // ignore cleanup failure
  }
}

/**
 * 通过无头浏览器 CDP 打开页面并返回渲染后的 HTML
 */
export async function fetchHtmlViaCdp(url: string, timeoutMs = 25_000): Promise<string> {
  const executable = findBrowserExecutable();
  if (!executable) {
    throw new Error("CDP 兜底不可用：未找到 Chromium/Chrome/Edge（可设置 CHROMIUM_PATH）");
  }
  if (typeof (globalThis as any).WebSocket !== "function") {
    throw new Error("CDP 兜底不可用：当前 Node 版本缺少全局 WebSocket");
  }

  const profile = getDouyinWebProfile();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "douyin-cdp-"));
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-sync",
    "--metrics-recording-only",
    "--mute-audio",
    `--window-size=${profile.screenWidth},${profile.screenHeight}`,
    `--lang=${profile.language}`,
    `--user-agent=${profile.ua}`,
    "about:blank",
  ];
  if (process.platform === "linux") args.push("--no-sandbox");

  let child: ChildProcess | null = null;
  let ws: any = null;
  try {
    child = spawn(executable, args, { stdio: "ignore", windowsHide: true });

    // 等待 DevToolsActivePort 文件（第一行端口，第二行 ws 路径）
    const portFile = path.join(userDataDir, "DevToolsActivePort");
    let port = 0;
    let browserPath = "";
    const waitStart = Date.now();
    const portWaitMs = Math.min(15_000, Math.max(1000, timeoutMs));
    while (Date.now() - waitStart < portWaitMs) {
      if (fs.existsSync(portFile)) {
        const lines = fs
          .readFileSync(portFile, "utf8")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        if (lines.length >= 1 && Number(lines[0]) > 0) {
          port = Number(lines[0]);
          browserPath = lines[1] ?? "";
          break;
        }
      }
      await sleep(150);
    }
    if (!port) {
      throw new Error("CDP 兜底失败：等待浏览器调试端口超时");
    }

    const WebSocketCtor = (globalThis as any).WebSocket;
    const wsUrl = `ws://127.0.0.1:${port}${browserPath || "/devtools/browser"}`;
    ws = new WebSocketCtor(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const connectTimeoutMs = Math.min(8000, Math.max(1000, deadline - Date.now()));
      const timer = setTimeout(() => reject(new Error("CDP 连接超时")), connectTimeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket 连接失败"));
      };
    });

    let nextId = 1;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    let onLoadResolve: (() => void) | null = null;

    ws.onmessage = (event: any) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message ?? "CDP error"));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.method === "Page.loadEventFired" && onLoadResolve) {
        const fn = onLoadResolve;
        onLoadResolve = null;
        fn();
      }
    };

    const send = (method: string, params: Record<string, any> = {}, sessionId?: string) =>
      new Promise<any>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        const payload: any = { id, method, params };
        if (sessionId) payload.sessionId = sessionId;
        ws.send(JSON.stringify(payload));
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`CDP 命令超时: ${method}`));
          }
        }, 10_000);
      });

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });

    await send("Page.enable", {}, sessionId);
    await send("Network.enable", {}, sessionId).catch(() => undefined);
    const brands = [...profile.clientHints["sec-ch-ua"].matchAll(/"([^"]+)";v="([^"]+)"/g)].map(
      (match) => ({ brand: match[1], version: match[2] }),
    );
    await send(
      "Network.setUserAgentOverride",
      {
        userAgent: profile.ua,
        acceptLanguage: `${profile.language},zh;q=0.9`,
        platform: profile.browserPlatform,
        userAgentMetadata: {
          brands,
          fullVersionList: brands.map((item) => ({
            brand: item.brand,
            version: profile.browserVersion,
          })),
          platform: "Windows",
          platformVersion: "10.0.0",
          architecture: "x86",
          model: "",
          mobile: false,
        },
      },
      sessionId,
    ).catch(() => undefined);
    await send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: profile.screenWidth,
        height: profile.screenHeight,
        deviceScaleFactor: 1,
        mobile: false,
      },
      sessionId,
    ).catch(() => undefined);
    await send("Emulation.setTimezoneOverride", { timezoneId: profile.timezone }, sessionId).catch(
      () => undefined,
    );

    const loadWaitMs = Math.min(12_000, Math.max(1000, deadline - Date.now()));
    const loaded = new Promise<void>((resolve) => {
      onLoadResolve = resolve;
      setTimeout(resolve, loadWaitMs);
    });
    await send("Page.navigate", { url }, sessionId);
    await loaded;
    // 等前端水合/接口填充数据
    for (let i = 0; i < 20 && Date.now() < deadline; i++) {
      await sleep(500);
      try {
        const res = await send(
          "Runtime.evaluate",
          {
            expression:
              "(document.body && document.body.innerText ? document.body.innerText.length : 0)",
            returnByValue: true,
          },
          sessionId,
        );
        if ((res?.result?.value ?? 0) > 200) break;
      } catch {
        // ignore
      }
    }

    const evalRes = await send(
      "Runtime.evaluate",
      { expression: "document.documentElement.outerHTML", returnByValue: true },
      sessionId,
    );
    const html = evalRes?.result?.value;
    if (typeof html !== "string" || html.length === 0) {
      throw new Error("CDP 兜底失败：页面 HTML 为空");
    }
    await send("Target.closeTarget", { targetId }).catch(() => undefined);
    return html;
  } finally {
    try {
      ws?.close?.();
    } catch {
      // ignore
    }
    try {
      child?.kill("SIGKILL");
    } catch {
      // ignore
    }
    // 等待进程释放目录句柄后清理临时 profile
    await sleep(200);
    rmDirSafe(userDataDir);
  }
}

/** 用 CDP 打开直播间页并解析房间信息（作为降级链最后一环） */
export async function getRoomInfoViaCdp(
  webRoomId: string,
  options: { timeoutMs?: number } = {},
): Promise<RoomInfo> {
  const html = await fetchHtmlViaCdp(`https://live.douyin.com/${webRoomId}`, options.timeoutMs);
  return parseRoomInfoFromHtml(html);
}

/** CDP 兜底状态（诊断用） */
export function getCdpFallbackStatus() {
  const executable = findBrowserExecutable();
  return {
    enabled: isCdpFallbackEnabled(),
    executable: executable ?? null,
    available: isCdpFallbackEnabled() && !!executable,
    envKey: "CHROMIUM_PATH / DOUYIN_CDP_FALLBACK=0",
  };
}
