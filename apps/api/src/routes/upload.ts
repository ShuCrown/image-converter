import { Elysia, sse, t } from "elysia";
import { isImageFile, calculateCompressionRatio } from "shared-utils";
import { randomUUID } from "crypto";
import path, { join } from "path";
import { unlink, stat } from "fs/promises";
import { readdirSync, statSync, readFileSync } from "fs";
import JSZip from "jszip";
import { ensureDir } from "../utils";
import { isAnimatedImage } from "../utils/imageDetector";
import { processWithSharp } from "../utils/sharpProcessor";
import { processWithFFmpeg } from "../utils/ffmpegProcessor";

export type TargetFormat = "webp" | "avif" | "original";

export interface ConversionResult {
  status: string;
  originalSize: number;
  convertedSize?: number;
  downloadUrl?: string;
  compressionRatio?: number;
  targetFormat?: TargetFormat;
}

// 存储任务进度
const taskProgress = new Map<string, ConversionResult>();

export const uploadRoutes = new Elysia({ prefix: "/api" })
  .post(
    "/compress",
    async ({ body, set }) => {
      const { file, key, retainFormatting, targetFormat } = body;
      const taskId = randomUUID();

      // 验证文件
      if (!isImageFile(file)) {
        set.status = 422;
        return {
          success: false,
          error: `上传文件 ${file.name} 非图片文件`,
        };
      }

      if (file.size > 10 * 1024 * 1024) {
        set.status = 422;
        return {
          success: false,
          error: `上传文件 ${file.name} 超过 10MB上限`,
        };
      }

      // 计算输出文件名
      let finalTargetFormat: TargetFormat = "webp";
      if (retainFormatting === "true") {
        finalTargetFormat = "original";
      } else if (targetFormat && ["webp", "avif"].includes(targetFormat)) {
        finalTargetFormat = targetFormat as TargetFormat;
      }

      const outputName = getOutputName(file.name, finalTargetFormat);
      const outputPath = path.join(getOutputFolder(key), outputName);

      try {
        const existing = await stat(outputPath);
        if (existing) {
          return {
            success: false,
            error: `目录中已存在${outputName},请勿重复上传`,
          };
        }
      } catch (error) {
        if (error?.code !== "ENOENT") {
          set.status = 500;
          return {
            success: false,
            error: `检查文件存在时出错`,
          };
        }
      }

      taskProgress.set(taskId, {
        originalSize: file.size,
        status: "processing",
        targetFormat: finalTargetFormat,
      });

      // 异步处理图片转换
      processImage(taskId, file, key, finalTargetFormat);

      return { taskId };
    },
    {
      body: t.Object({
        file: t.File({
          format: "image/*",
        }),
        key: t.String(),
        retainFormatting: t.String(),
        targetFormat: t.Optional(t.String()),
      }),
    },
  )
  // SSE 进度推送接口
  .get("/progress/:taskId", async function* ({ params }) {
    const { taskId } = params;

    while (true) {
      const progress = taskProgress.get(taskId);

      if (!progress) {
        yield sse({ event: "error", data: { message: "任务不存在" } });
        break;
      }

      yield sse({
        event: "progress",
        data: progress,
      });

      // 任务完成或失败时结束 SSE 流
      if (progress.status === "completed" || progress.status === "failed") {
        setTimeout(() => {
          taskProgress.delete(taskId);
        }, 10000);
        break;
      }

      await Bun.sleep(100); // 每 100ms 推送一次进度
    }
  })
  // 下载单个文件
  .get("/download/:key/:fileName", async ({ params, set }) => {
    const { key, fileName } = params;
    const filePath = `./output/${key}/${fileName}`;
    try {
      // 使用 Bun.file() 而不是 readFile
      const file = Bun.file(filePath);

      // 检查文件是否存在
      if (!(await file.exists())) {
        set.status = 404;
        return { error: "file not found" };
      }

      // Bun.file 可以直接传入 Response，会自动流式传输
      return new Response(file, {
        headers: {
          "Content-Type": fileName.endsWith(".zip")
            ? "application/zip"
            : file.type || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Content-Length": file.size.toString(), // 添加文件大小
        },
      });
    } catch (error) {
      set.status = 404;
      return { error: "file not found" };
    }
  })
  // 下载这个目录文件
  .get("/download/zip/:taskId", async ({ params, set }) => {
    const { taskId } = params;
    const directoryToZip = path.join("./output", taskId);
    try {
      const zip = new JSZip();

      // 递归添加目录中的所有文件
      const addFilesToZip = (currentPath: string, zipFolder: JSZip) => {
        const files = readdirSync(currentPath);

        files.forEach((file) => {
          const filePath = join(currentPath, file);
          const stats = statSync(filePath);

          if (stats.isDirectory()) {
            // 递归处理子目录
            const subFolder = zipFolder.folder(file);
            if (subFolder) {
              addFilesToZip(filePath, subFolder);
            }
          } else {
            // 添加文件到 zip
            const fileContent = readFileSync(filePath);
            zipFolder.file(file, fileContent);
          }
        });
      };

      // 开始添加文件
      addFilesToZip(directoryToZip, zip);

      // 生成 zip 文件的 buffer
      const zipBuffer = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 9 },
      });

      // 返回 zip 文件
      return new Response(zipBuffer, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="download.zip"',
        },
      });
    } catch (error) {
      return new Response(JSON.stringify({ error: "文件打包失败" }), {
        status: 500,
      });
    }
  });

const getOutputFolder = (key: string) => {
  return `./output/${key}/`;
};

const getOutputName = (fileName: string, targetFormat: TargetFormat) => {
  const baseName = path.parse(fileName).name;

  if (targetFormat === "original") {
    return fileName; // 保持原文件名
  } else if (targetFormat === "avif") {
    return `${baseName}.avif`;
  } else {
    // webp
    return `${baseName}.webp`;
  }
};

// 处理图片转换
const processImage = async (
  taskId: string,
  file: File,
  key: string,
  targetFormat: TargetFormat,
) => {
  const outputDir = getOutputFolder(key);

  const inputPath = `./temp/${randomUUID()}_${file.name}`;
  const outputPath = path.join(
    outputDir,
    getOutputName(file.name, targetFormat),
  );

  await ensureDir(outputDir);

  try {
    // 保存上传的文件
    await Bun.write(inputPath, file);

    // 检测是否为动图
    const isAnimated = await isAnimatedImage(inputPath, file.type);

    console.log(
      `[${isAnimated ? "FFmpeg" : "Sharp"}] Processing: ${file.name} → ${targetFormat}`,
    );

    updateProgress(taskId, {
      status: "processing",
      targetFormat,
    });

    // 路由处理
    if (isAnimated) {
      // 动图 → FFmpeg
      await processWithFFmpeg(inputPath, outputPath, targetFormat, true, file.type);
    } else {
      // 静态图 → Sharp
      await processWithSharp(inputPath, outputPath, targetFormat);
    }

    // 获取转换后文件大小
    const convertedStats = await stat(outputPath);
    const convertedSize = convertedStats.size;

    // 计算压缩比例
    const ratio = calculateCompressionRatio(convertedSize, file.size);

    updateProgress(taskId, {
      status: "completed",
      convertedSize,
      downloadUrl: `/api/download/${key}/${path.basename(outputPath)}`,
      compressionRatio: ratio,
    });

    console.log(
      `✅ Converted: ${file.name} → ${getOutputName(file.name, targetFormat)} (${ratio}%)`,
    );
  } catch (error) {
    console.error(`❌ Conversion failed: ${file.name}`, error);
    const progress = taskProgress.get(taskId);
    if (progress) {
      progress.status = "failed";
    }
  } finally {
    // 删除临时文件
    try {
      await unlink(inputPath);
    } catch {}
  }
};

const updateProgress = (taskId: string, partial: Partial<ConversionResult>) => {
  const current = taskProgress.get(taskId);
  if (current) {
    taskProgress.set(taskId, { ...current, ...partial });
  }
};
