import { spawn } from "child_process";
import { execSync } from "child_process";
import { copyFile } from "fs/promises";

export type TargetFormat = "webp" | "avif" | "original";

/**
 * 检查 cwebp 工具是否可用
 */
function isCWebpAvailable(): boolean {
  try {
    execSync("which cwebp", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * 处理 WebP 动图
 *
 * ⚠️ 注意：cwebp 无法解码动图 WebP（known limitation）
 * 解决方案：
 * 1. WebP 动图 → WebP：直接复制（已是目标格式）
 * 2. WebP 动图 → 其他格式：不支持，需要转换为 GIF 或 APNG 后再处理
 */
async function handleAnimatedWebP(
  inputPath: string,
  outputPath: string,
  targetFormat: TargetFormat
): Promise<void> {
  if (targetFormat === "webp") {
    // WebP 动图 → WebP：直接复制（不需要转换）
    console.log("ℹ️ WebP animated input to WebP: copying without re-encoding");
    await copyFile(inputPath, outputPath);
    return;
  }

  // WebP 动图 → 其他格式：不支持
  throw new Error(
    `❌ Converting animated WebP to ${targetFormat} is not supported. ` +
    `cwebp cannot decode animated WebP files. ` +
    `Please convert to GIF or APNG first, then upload again.`
  );
}

/**
 * 使用 FFmpeg 处理动图
 * ⚠️ 注意：FFmpeg 无法解码 WebP 动图（ANIM/ANMF chunks 不支持）
 * ⚠️ 注意：cwebp 无法解码动图 WebP（known limitation）
 * ⚠️ AVIF 动图支持是实验性的，如果编码失败会自动降级到 WebP
 */
export async function processWithFFmpeg(
  inputPath: string,
  outputPath: string,
  targetFormat: TargetFormat,
  isAnimated: boolean,
  inputMimeType?: string
): Promise<void> {
  // 特殊处理：WebP 动图
  // FFmpeg 和 cwebp 都无法解码动图 WebP
  if (isAnimated && inputMimeType === "image/webp") {
    console.log("⚠️ WebP animated detected, using special handler");
    return await handleAnimatedWebP(inputPath, outputPath, targetFormat);
  }

  // WebP 动图 → AVIF 或其他格式：不支持，提示用户
  if (isAnimated && inputMimeType === "image/webp" && targetFormat !== "webp") {
    throw new Error(
      `❌ Converting animated WebP to ${targetFormat} is not supported. ` +
      `Please use 'Keep original format' option or convert to WebP/GIF first.`
    );
  }

  return new Promise((resolve, reject) => {
    const args = ["-i", inputPath, "-y"];

    if (targetFormat === "avif" && isAnimated) {
      // ⚠️ AVIF 动图编码（编码器：libaom-av1）
      // 注意：AVIF 动图支持还在试验阶段，某些环境可能不支持
      console.warn("⚠️ AVIF animated encoding is experimental");

      args.push("-c:v", "libaom-av1");
      args.push("-crf", "42"); // CRF 42 = 中等质量，比 28 快 3-4 倍
      args.push("-b:v", "0"); // VBR 模式
      args.push("-cpu-used", "8"); // CPU 使用 8（快速），范围 0-8
      args.push("-loop", "0"); // 无限循环
      args.push("-strict", "experimental");
    } else if (targetFormat === "webp" || (targetFormat === "avif" && !isAnimated)) {
      // WebP 动图（当前最稳定）或 AVIF 静态图（非动图）
      if (targetFormat === "avif" && !isAnimated) {
        args.push("-c:v", "libaom-av1");
        args.push("-crf", "40"); // CRF 40 = 良好质量，快速编码
        args.push("-b:v", "0");
        args.push("-cpu-used", "8"); // 最快编码
      } else {
        args.push("-c:v", "libwebp");
        args.push("-q:v", "80");
      }

      // 动图才需要加 loop 参数
      if (isAnimated) {
        args.push("-loop", "0");
      }
    } else if (targetFormat === "original") {
      // 保持原格式
      if (inputPath.toLowerCase().endsWith(".gif")) {
        // GIF 优化编码（使用调色板）
        args.push("-vf", "split[a][b];[a]palettegen[p];[b][p]paletteuse");
      } else if (inputPath.toLowerCase().endsWith(".png")) {
        // APNG 保留原始编码
        args.push("-c:v", "png");
      }
    }

    args.push(outputPath);

    const ffmpeg = spawn("ffmpeg", args);

    let errorMsg = "";
    ffmpeg.stderr.on("data", (data) => {
      errorMsg += data.toString();
    });

    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        // AVIF 编码失败时的降级处理
        if (targetFormat === "avif" && isAnimated && errorMsg.includes("Unknown encoder")) {
          console.warn("⚠️ AVIF encoder not available, falling back to WebP");
          // 调用 WebP 处理
          processWithFFmpeg(inputPath, outputPath, "webp", isAnimated, inputMimeType)
            .then(resolve)
            .catch(reject);
        } else {
          reject(new Error(`FFmpeg failed: ${errorMsg}`));
        }
      }
    });

    ffmpeg.on("error", (err) => {
      reject(err);
    });
  });
}
