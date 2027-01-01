// import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import fs from "fs-extra";
import path from "node:path";
import download from "download";
import { SingleBar } from "cli-progress";
import JSZip from "jszip";

async function unzip(zipFile, destination) {
  const zip = new JSZip();
  const data = await zip.loadAsync(fs.readFileSync(zipFile));
  await Promise.all(
    Object.keys(data.files).map(async (filename) => {
      const file = data.files[filename];
      if (!file.dir) {
        const content = await file.async("nodebuffer");
        const filePath = path.join(destination, filename);
        fs.ensureDirSync(path.dirname(filePath));
        fs.writeFileSync(filePath, content);
        if (process.platform === "linux" || process.platform === "darwin") {
          fs.chmodSync(filePath, 0o755);
        }
      }
    }),
  );
  console.log("解压成功");
}

async function downloadFile(url, desc, options = {}) {
  const downloader = download(url, desc, options);
  const progressBar = new SingleBar({
    format: "下载进度 |{bar}| {percentage}% | ETA: {eta}s",
    barCompleteChar: "\u2588",
    barIncompleteChar: "\u2591",
    hideCursor: true,
  });
  progressBar.start(100, 0);

  downloader.on("downloadProgress", (progress) => {
    progressBar.update(progress.percent * 100);
  });
  downloader.on("error", (err) => {
    console.error(err);
  });
  downloader.on("end", () => {
    console.log("\n下载成功");
  });
  await downloader;
  progressBar.stop();
}

/**
 * 下载 mesio 工具
 */
async function downloadMesio() {
  // https://github.com/hua0512/rust-srec
  const version = "mesio-v0.9.0";
  const mesioAssets = {
    "win32-x64": "mesio-x86_64-pc-windows-msvc.exe",
    "darwin-arm64": "mesio-aarch64-apple-darwin",
    "darwin-x64": "mesio-x86_64-apple-darwin",
    "linux-arm64": "mesio-aarch64-unknown-linux-musl",
    "linux-x64": "mesio-x86_64-unknown-linux-musl",
  };
  const target = `${process.platform}-${process.arch}`;
  const assetName = mesioAssets[target];

  if (!assetName) {
    throw new Error(`mesio ${version} 暂不支持平台: ${target}`);
  }

  const mesioUrl = `https://github.com/hua0512/rust-srec/releases/download/${version}/${assetName}`;
  await downloadFile(mesioUrl, "packages/app/resources/bin", {
    filename: process.platform === "win32" ? "mesio.exe" : "mesio",
  });
  // 添加执行权限
  if (process.platform === "linux" || process.platform === "darwin") {
    fs.chmodSync("packages/app/resources/bin/mesio", 0o755);
  }
}

/**
 * 下载 audiowaveform 工具
 */
async function downloadAudioWaveform() {
  const version = "1.10.2";
  // https://github.com/bbc/audiowaveform
  const platforms = {
    win32: "win64",
    darwin: "macos",
    linux: "linux",
  };
  const archs = {
    x64: "amd64",
    arm64: "arm64",
  };
  const platform = platforms[process.platform] ?? process.platform;
  const arch = archs[process.arch] ?? process.arch;
  const baseUrl = `https://github.com/bbc/audiowaveform/releases/download/${version}`;
  let audioWaveformUrl = "";

  if (platform === "win64") {
    const filename = `audiowaveform-${version}-${platform}.zip`;
    audioWaveformUrl = `${baseUrl}/${filename}`;
    await downloadFile(audioWaveformUrl, ".");
    await unzip(filename, "packages/app/resources/bin");
  } else if (platform === "macos") {
    console.error("macOS 平台暂不支持 audiowaveform 下载，请手动安装");
    return;
  } else if (platform === "linux") {
    console.warn("下载的是debian12版本");
    const filename = `audiowaveform_${version}-1-12_${arch}`;
    audioWaveformUrl = `${baseUrl}/${filename}.deb`;
    await downloadFile(audioWaveformUrl, "packages/app/resources/bin", {
      filename: "audiowaveform.deb",
    });
    fs.chmodSync("packages/app/resources/bin/audiowaveform.deb", 0o755);
  }
}

/**
 * 从 fork 自有的 4.3.4-fix2 便携包中提取二进制依赖。
 *
 * 背景：上游 renmu123 已删库并清空 Release，原来的
 *  - renmu123/biliLive-tools 0.2.1 基础二进制包
 *  - renmu123/DanmakuFactory v2.1.2
 *  - renmu123/BililiveRecorder v3.4.0
 * 均已 404。fork 的 4.3.4-fix2 便携包内已包含
 * ffmpeg / mesio / BililiveRecorder / audiowaveform / DanmakuFactory / yamnet.onnx，
 * 与 CI（.github/workflows/release.yml）使用同一来源。
 */
const FORK_RELEASE_BASE =
  "https://github.com/gitlawyercan/biliLive-tools/releases/download/4.3.4-fix2";
const FORK_PORTABLE_ASSETS = {
  "win32-x64": "biliLive-tools-4.3.4-fix2-win-x64.zip",
  "linux-x64": "biliLive-tools-4.3.4-fix2-linux-x64.zip",
};

function walkFiles(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkFiles(full));
    } else {
      result.push(full);
    }
  }
  return result;
}

async function downloadBinaryDepsFromFork() {
  const target = `${process.platform}-${process.arch}`;
  const assetName = FORK_PORTABLE_ASSETS[target];
  if (!assetName) {
    console.warn(
      `fork 便携包暂不支持平台: ${target}（macOS 本地构建请手动准备 packages/app/resources/bin，或依赖 CI 构建）`,
    );
    return;
  }
  const url = `${FORK_RELEASE_BASE}/${assetName}`;
  console.log(`下载 ${url}`);
  await downloadFile(url, ".");

  const extractDir = path.resolve("bin-deps-extract");
  fs.removeSync(extractDir);
  fs.ensureDirSync(extractDir);
  if (process.platform === "win32") {
    execSync(
      `powershell -NoProfile -Command "$ProgressPreference='SilentlyContinue'; Expand-Archive -LiteralPath '${assetName}' -DestinationPath '${extractDir}' -Force"`,
      { stdio: "inherit" },
    );
  } else {
    execSync(`unzip -q "${assetName}" -d "${extractDir}"`, { stdio: "inherit" });
  }

  const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const ffmpegPath = walkFiles(extractDir).find((file) => path.basename(file) === ffmpegName);
  if (!ffmpegPath) {
    throw new Error("便携包中未找到 ffmpeg，无法提取二进制依赖");
  }
  const binSrc = path.dirname(ffmpegPath);
  const binDst = path.resolve("packages/app/resources/bin");
  fs.ensureDirSync(binDst);
  fs.copySync(binSrc, binDst);
  if (process.platform === "linux") {
    fs.readdirSync(binDst).forEach((name) => {
      const full = path.join(binDst, name);
      if (fs.statSync(full).isFile()) fs.chmodSync(full, 0o755);
    });
  }

  const modelPath = walkFiles(extractDir).find((file) => path.basename(file) === "yamnet.onnx");
  if (modelPath) {
    const modelDst = path.resolve("packages/app/resources/models");
    fs.ensureDirSync(modelDst);
    fs.copySync(modelPath, path.join(modelDst, "yamnet.onnx"));
    console.log("已提取 yamnet.onnx 到", modelDst);
  }

  fs.removeSync(extractDir);
  fs.removeSync(assetName);
  console.log("二进制依赖提取完成:", binDst);
}

async function downloadBin() {
  await downloadBinaryDepsFromFork();
  // mesio 用上游 rust-srec 的最新版覆盖便携包内自带版本（该上游仍可用）
  await downloadMesio();
  await downloadAudioWaveform();
}

downloadBin();
