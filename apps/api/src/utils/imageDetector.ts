import { stat } from "fs/promises";
import { spawn } from "child_process";

/**
 * 检测文件是否为动图（GIF / APNG）
 */
export async function isAnimatedImage(
  filePath: string,
  mimeType: string,
): Promise<boolean> {
  // 快速路径：根据 MIME 类型判断
  if (mimeType === "image/gif") {
    return true;
  }

  // APNG 需要深层检测
  if (mimeType === "image/png" || filePath.toLowerCase().endsWith(".png")) {
    return await hasAPNGSignature(filePath);
  }
  // webp 动图检测
  if (mimeType === "image/webp" || filePath.toLowerCase().endsWith(".webp")) {
    return await hasWebPAnimation(filePath);
  }

  return false;
}

/**
 * 检查 PNG 是否为 APNG（包含 acTL chunk）
 */
async function hasAPNGSignature(filePath: string): Promise<boolean> {
  try {
    const buffer = Buffer.alloc(8192); // 读前 8KB
    const file = await Bun.file(filePath);
    const arrayBuffer = await file.slice(0, 8192).arrayBuffer();
    const bufferData = Buffer.from(arrayBuffer);

    // 查找 acTL chunk（APNG 标识）
    // acTL 的 ASCII 码为 0x6163544C
    const hasACTL = bufferData.includes(Buffer.from("acTL"));

    return hasACTL;
  } catch {
    return false; // 读取失败默认为静态图
  }
}

/**
 * 使用 FFprobe 检测帧数（备选方案）
 */
export async function detectFrameCount(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const ffprobe = spawn("ffprobe", [
      "-v",
      "error",
      "-count_frames",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "default=noprint_wrappers=1",
      filePath,
    ]);

    let frameCount = 1;
    ffprobe.stdout.on("data", (data) => {
      frameCount = +data.toString().trim().replace("nb_read_frames=", "");
    });

    ffprobe.on("close", (code) => {
      if (code === 0) {
        resolve(frameCount);
      } else {
        resolve(1); // 检测失败默认为 1 帧
      }
    });

    ffprobe.on("error", () => {
      resolve(1); // 进程错误默认为 1 帧
    });
  });
}

/**
 * 检测 WebP 是否为动图
 *
 * WebP 格式结构：
 * RIFF + size(4字节) + WEBP + chunks...
 *
 * 动图标志：
 * 1. VP8X chunk (如果存在) 的 flags 的第 1 位是 animation flag
 * 2. 或者直接查找 ANMF chunk（动画帧数据块）
 *
 * VP8X chunk 格式：
 * - chunk ID: "VP8X" (4字节)
 * - chunk size: (4字节, little-endian)
 * - flags: (1字节) bit1=animation, bit3=xmp, bit2=exif, bit4=alpha
 * - reserved: (3字节)
 * - width-1: (3字节)
 * - height-1: (3字节)
 */
async function hasWebPAnimation(filePath: string): Promise<boolean> {
  try {
    const file = Bun.file(filePath);
    const buffer = Buffer.from(await file.slice(0, 8192).arrayBuffer());

    // 检查 WebP 文件头：RIFF....WEBP
    if (buffer.length < 12) return false;
    if (!buffer.slice(0, 4).equals(Buffer.from("RIFF"))) return false;
    if (!buffer.slice(8, 12).equals(Buffer.from("WEBP"))) return false;

    const webpHeaderSize = 12; // RIFF(4) + size(4) + WEBP(4)

    // 遍历 WebP chunks
    let offset = webpHeaderSize;
    while (offset + 8 <= buffer.length) {
      const chunkType = buffer.slice(offset, offset + 4).toString("ascii");
      const chunkSize = buffer.readUInt32LE(offset + 4);

      // 检查 VP8X chunk（动画标志）
      if (chunkType === "VP8X") {
        // VP8X chunk 的 flags 在 offset + 8
        // bit 1 (0x02) 是 Animation 标志
        if (offset + 8 < buffer.length) {
          const flags = buffer[offset + 8];
          const hasAnimationFlag = (flags & 0x02) !== 0;
          if (hasAnimationFlag) {
            return true;
          }
        }
      }

      // 检查 ANMF chunk（动画帧数据，最直接的判断）
      if (chunkType === "ANMF") {
        return true;
      }

      // 移动到下一个 chunk
      // chunk size 需要向上取整到偶数字节对齐
      const paddedSize = (chunkSize + 1) & ~1;
      offset += 8 + paddedSize; // 8 = chunk header (4字节type + 4字节size)
    }

    return false;
  } catch (error) {
    console.warn(`Failed to detect WebP animation: ${error}`);
    return false;
  }
}

/**
 * 获取图片完整元数据
 */
export async function getImageMetadata(filePath: string): Promise<{
  format: string;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount: number;
  hasAlpha: boolean;
}> {
  const file = Bun.file(filePath);
  const buffer = Buffer.from(await file.slice(0, 8192).arrayBuffer());

  // 快速检测文件头确定格式
  const format = detectFormat(buffer);

  if (format === "unknown") {
    return {
      format: "unknown",
      isAnimated: false,
      frameCount: 1,
      hasAlpha: false,
    };
  }

  const result: {
    format: string;
    width?: number;
    height?: number;
    isAnimated: boolean;
    frameCount: number;
    hasAlpha: boolean;
  } = {
    format,
    isAnimated: false,
    frameCount: 1,
    hasAlpha: false,
  };

  switch (format) {
    case "png":
      // 检测 APNG
      result.isAnimated = await hasAPNGSignature(filePath);
      // PNG 宽高在 IHDR chunk 中
      if (buffer.length >= 24) {
        result.width = buffer.readUInt32BE(16);
        result.height = buffer.readUInt32BE(20);
      }
      result.hasAlpha = true; // PNG 都可能有透明度
      break;

    case "gif":
      // GIF 总是被当作动图处理（即使单帧也有延迟）
      result.isAnimated = true;
      result.frameCount = 1; // 简化检测
      // GIF 宽高在第 6-9 字节
      if (buffer.length >= 10) {
        result.width = buffer.readUInt16LE(6);
        result.height = buffer.readUInt16LE(8);
      }
      result.hasAlpha = false; // GIF 不支持 Alpha
      break;

    case "webp":
      // 检测 WebP 动图
      result.isAnimated = await hasWebPAnimation(filePath);
      // WebP 宽高在前 30 字节左右（RIFF + VP8X/VP8L）
      try {
        const fullBuffer = Buffer.from(await file.arrayBuffer());
        if (fullBuffer.length >= 30) {
          const vp8xOffset = fullBuffer.findIndex(
            (b, i) =>
              i > 8 && fullBuffer.slice(i, i + 4).toString("ascii") === "VP8X",
          );
          if (vp8xOffset > 0 && vp8xOffset + 14 < fullBuffer.length) {
            const flags = fullBuffer.readUInt32LE(vp8xOffset + 8);
            const width = (flags & 0x00ffffff) + 1;
            const height = ((flags >> 24) & 0xffffff) + 1;
            result.width = width;
            result.height = height;
          }
        }
      } catch {
        // 忽略宽高读取错误
      }
      result.hasAlpha = true; // WebP 支持 Alpha
      break;

    case "jpeg":
      // JPEG 静态图
      result.isAnimated = false;
      result.hasAlpha = false;
      break;

    default:
      // 其他格式默认静态
      result.isAnimated = false;
      result.hasAlpha = false;
  }

  return result;
}

/**
 * 根据文件头魔数检测图片格式
 */
function detectFormat(buffer: Buffer): string {
  if (buffer.length < 8) return "unknown";

  // PNG: 89 50 4E 47
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "png";
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  // GIF87a / GIF89a
  if (buffer.slice(0, 3).toString("ascii") === "GIF") {
    return "gif";
  }

  // RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer.length >= 12 &&
    buffer.slice(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }

  return "unknown";
}
