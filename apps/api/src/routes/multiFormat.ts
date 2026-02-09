import { Elysia, sse, t } from "elysia";
import { isImageFile, calculateCompressionRatio } from "shared-utils";
import { randomUUID } from "crypto";
import path from "path";
import { unlink, stat } from "fs/promises";
import { ensureDir } from "../utils";
import { isAnimatedImage } from "../utils/imageDetector";
import { processWithSharp } from "../utils/sharpProcessor";
import { processWithFFmpeg } from "../utils/ffmpegProcessor";

export type TargetFormat = "webp" | "avif" | "original";

export interface FormatResult {
  status: "pending" | "processing" | "completed" | "failed" | "skipped";
  downloadUrl?: string;
  convertedSize?: number;
  compressionRatio?: number;
  error?: string;
}

export interface MultiFormatConversionResult {
  taskId: string;
  fileName: string;
  originalSize: number;
  isAnimated: boolean;
  formats: Partial<Record<TargetFormat, FormatResult>>;
  overallStatus: "processing" | "completed" | "failed";
}

// 存储多格式任务进度
const multiFormatTaskProgress = new Map<string, MultiFormatConversionResult>();

export const multiFormatRoutes = new Elysia({ prefix: "/api" })
  .post(
    "/compress-multi",
    async ({ body, set }) => {
      const { file, key, formats } = body;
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

      // 验证格式
      let validFormats = formats.filter((f): f is TargetFormat =>
        ["webp", "avif", "original"].includes(f),
      );

      // 去重：如果原文件是 WebP 且同时选择了 webp 和 original，只保留 webp
      const originalExt = file.name.toLowerCase().split(".").pop();
      if (
        originalExt === "webp" &&
        validFormats.includes("webp") &&
        validFormats.includes("original")
      ) {
        validFormats = validFormats.filter((f) => f !== "original");
      }

      if (validFormats.length === 0) {
        set.status = 422;
        return {
          success: false,
          error: "请至少选择一个目标格式",
        };
      }

      // 检查文件是否已存在
      const outputDir = getOutputFolder(key);
      const existingFormats: string[] = [];

      for (const format of validFormats) {
        const outputName = getOutputName(file.name, format);
        const outputPath = path.join(outputDir, outputName);
        try {
          const existing = await stat(outputPath);
          if (existing) {
            existingFormats.push(outputName);
          }
        } catch (error) {
          // 文件不存在，继续
        }
      }

      if (existingFormats.length > 0) {
        return {
          success: false,
          error: `目录中已存在: ${existingFormats.join(", ")}, 请勿重复上传`,
        };
      }

      // 初始化任务
      const formatsInit: Partial<Record<TargetFormat, FormatResult>> = {};
      for (const format of validFormats) {
        formatsInit[format] = { status: "pending" };
      }

      multiFormatTaskProgress.set(taskId, {
        taskId,
        fileName: file.name,
        originalSize: file.size,
        isAnimated: false, // 稍后检测
        formats: formatsInit,
        overallStatus: "processing",
      });

      // 异步处理多格式转换
      processMultiFormat(taskId, file, key, validFormats);

      return { taskId };
    },
    {
      body: t.Object({
        file: t.File({
          format: "image/*",
        }),
        key: t.String(),
        formats: t.Array(t.String()),
      }),
    },
  )
  // SSE 进度推送接口
  .get("/progress-multi/:taskId", async function* ({ params }) {
    const { taskId } = params;

    while (true) {
      const progress = multiFormatTaskProgress.get(taskId);

      if (!progress) {
        yield sse({ event: "error", data: { message: "任务不存在" } });
        break;
      }

      yield sse({
        event: "progress",
        data: progress,
      });

      // 任务完成或失败时结束 SSE 流
      if (
        progress.overallStatus === "completed" ||
        progress.overallStatus === "failed"
      ) {
        setTimeout(
          () => {
            multiFormatTaskProgress.delete(taskId);
          },
          60 * 60 * 1000,
        );
        break;
      }

      await Bun.sleep(100);
    }
  })
  // 下载单个文件
  .get("/download/:key/:fileName", async ({ params, set }) => {
    const { key, fileName } = params;
    const filePath = `./output/${key}/${fileName}`;
    try {
      const file = Bun.file(filePath);

      if (!(await file.exists())) {
        set.status = 404;
        return { error: "file not found" };
      }

      return new Response(file, {
        headers: {
          "Content-Type": fileName.endsWith(".zip")
            ? "application/zip"
            : file.type || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Content-Length": file.size.toString(),
        },
      });
    } catch (error) {
      set.status = 404;
      return { error: "file not found" };
    }
  });

const getOutputFolder = (key: string) => {
  return `./output/${key}/`;
};

const getOutputName = (fileName: string, targetFormat: TargetFormat) => {
  const baseName = path.parse(fileName).name;

  if (targetFormat === "original") {
    return fileName;
  } else if (targetFormat === "avif") {
    return `${baseName}.avif`;
  } else {
    return `${baseName}.webp`;
  }
};

// 处理多格式转换
const processMultiFormat = async (
  taskId: string,
  file: File,
  key: string,
  formats: TargetFormat[],
) => {
  const outputDir = getOutputFolder(key);
  const inputPath = `./temp/${randomUUID()}_${file.name}`;

  await ensureDir(outputDir);

  try {
    // 保存上传的文件
    await Bun.write(inputPath, file);

    // 检测是否为动图
    const isAnimated = await isAnimatedImage(inputPath, file.type);

    // 更新任务信息
    const task = multiFormatTaskProgress.get(taskId);
    if (task) {
      task.isAnimated = isAnimated;
    }

    console.log(
      `[MultiFormat] Processing: ${file.name} → [${formats.join(", ")}] (Animated: ${isAnimated})`,
    );

    // 并行处理所有格式
    const formatPromises = formats.map(async (format) => {
      // 动图跳过 AVIF
      if (isAnimated && format === "avif") {
        updateFormatProgress(taskId, format, {
          status: "skipped",
          error: "动图不支持 AVIF 格式",
        });
        console.log(
          `[MultiFormat] Skipped AVIF for animated image: ${file.name}`,
        );
        return;
      }

      updateFormatProgress(taskId, format, { status: "processing" });

      const outputName = getOutputName(file.name, format);
      const outputPath = path.join(outputDir, outputName);

      try {
        // 路由处理
        if (isAnimated) {
          await processWithFFmpeg(
            inputPath,
            outputPath,
            format,
            true,
            file.type,
          );
        } else {
          await processWithSharp(inputPath, outputPath, format);
        }

        // 获取转换后文件大小
        const convertedStats = await stat(outputPath);
        const convertedSize = convertedStats.size;

        // 计算压缩比例
        const ratio = calculateCompressionRatio(convertedSize, file.size);

        updateFormatProgress(taskId, format, {
          status: "completed",
          downloadUrl: `/api/download/${key}/${path.basename(outputPath)}`,
          convertedSize,
          compressionRatio: ratio,
        });

        console.log(`✅ [${format}] ${file.name} → ${outputName} (${ratio}%)`);
      } catch (error) {
        console.error(`❌ [${format}] Conversion failed: ${file.name}`, error);
        updateFormatProgress(taskId, format, {
          status: "failed",
          error: error instanceof Error ? error.message : "转换失败",
        });
      }
    });

    await Promise.all(formatPromises);

    // 更新整体状态
    const finalTask = multiFormatTaskProgress.get(taskId);
    if (finalTask) {
      const allFormats = Object.values(finalTask.formats);
      const hasFailed = allFormats.some((f) => f?.status === "failed");
      const allCompleted = allFormats.every(
        (f) => f?.status === "completed" || f?.status === "skipped",
      );

      if (allCompleted) {
        finalTask.overallStatus = "completed";
      } else if (hasFailed) {
        finalTask.overallStatus = "failed";
      }
    }

    console.log(`✅ MultiFormat completed: ${file.name}`);
  } catch (error) {
    console.error(`❌ MultiFormat processing failed: ${file.name}`, error);
    const task = multiFormatTaskProgress.get(taskId);
    if (task) {
      task.overallStatus = "failed";
    }
  } finally {
    // 删除临时文件
    try {
      await unlink(inputPath);
    } catch {}
  }
};

const updateFormatProgress = (
  taskId: string,
  format: TargetFormat,
  partial: Partial<FormatResult>,
) => {
  const task = multiFormatTaskProgress.get(taskId);
  if (task && task.formats[format]) {
    task.formats[format] = { ...task.formats[format]!, ...partial };
  }
};
