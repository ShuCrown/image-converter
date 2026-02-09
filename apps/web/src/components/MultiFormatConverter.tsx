import React, { useState, type DragEvent, useMemo } from "react";
import {
  Card,
  Flex,
  Avatar,
  Progress,
  Callout,
  Separator,
  Inset,
  Button,
  ScrollArea,
  HoverCard,
  Checkbox,
} from "@radix-ui/themes";
import {
  Bug,
  FileDown,
  FileUp,
  FolderDown,
  Trash2,
  TriangleAlert,
  Info,
  Zap,
} from "lucide-react";
import { toast, Toaster } from "react-hot-toast";
import { formatFileSize, calculateCompressionRatio } from "shared-utils";

// 生成随机数
const key = Math.random().toString(36).substring(4);
type TaskStatus = "pending" | "processing" | "completed" | "failed" | "skipped";
type TargetFormat = "webp" | "avif" | "original";

interface FormatResult {
  status: TaskStatus;
  downloadUrl?: string;
  convertedSize?: number;
  compressionRatio?: number;
  error?: string;
}

interface MultiFormatTask {
  taskId: string;
  fileName: string;
  originalSize: number;
  previewUrl?: string;
  isAnimated: boolean;
  formats: Partial<Record<TargetFormat, FormatResult>>;
  overallStatus: "processing" | "completed" | "failed";
}

const handleDownload = async (url: string, fileName: string) => {
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
};

const handlePreDownload = async (downloadUrl: string) => {
  let fileName = downloadUrl.split("/").pop() || "";
  let response;
  const outputUrl = downloadUrl.replace("/api/download", "/output");
  try {
    response = await fetch(downloadUrl);
    if (!response.ok) {
      response = await fetch(outputUrl);
      if (!response.ok) {
        toast.error("下载失败，请重试");
        return;
      }
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    handleDownload(url, fileName);
  } catch (error) {
    const response = await fetch(outputUrl);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    handleDownload(url, fileName);
  }
};

type ButtonColor =
  | "mint"
  | "blue"
  | "indigo"
  | "cyan"
  | "red"
  | "gray"
  | "amber"
  | "violet";

const colors: Record<string, ButtonColor> = {
  jpeg: "mint",
  jpg: "mint",
  png: "blue",
  webp: "indigo",
  avif: "violet",
  gif: "cyan",
};

const getImageTypeAndColor = (downloadUrl: string) => {
  const ext = downloadUrl?.split(".").pop()?.toLowerCase() || "";
  return {
    color: colors[ext] ?? ("gray" as ButtonColor),
    ext,
  };
};

const formatLabels: Record<
  TargetFormat,
  { label: string; badge: string; color: string }
> = {
  webp: { label: "WebP", badge: "推荐", color: "text-green-600" },
  avif: { label: "AVIF", badge: "高压缩", color: "text-amber-600" },
  original: { label: "原格式", badge: "保持", color: "text-blue-600" },
};

export default function MultiFormatConverter() {
  const [tasks, setTasks] = useState<Record<string, MultiFormatTask>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedFormats, setSelectedFormats] = useState<TargetFormat[]>([
    "webp",
    "original",
  ]);
  const [errors, setErrors] = useState<string[]>([]);
  console.log(tasks);

  const totalCompressedData = useMemo(() => {
    const completeTasks = Object.values(tasks).filter(
      (item) => item.overallStatus === "completed",
    );

    let totalOriginalSize = 0;
    let totalConvertedSize = 0;

    completeTasks.forEach((task) => {
      totalOriginalSize += task.originalSize;
      Object.values(task.formats).forEach((format) => {
        if (format?.status === "completed" && format.convertedSize) {
          totalConvertedSize += format.convertedSize;
        }
      });
    });

    return {
      originalSize: formatFileSize(totalOriginalSize),
      convertedSize: formatFileSize(totalConvertedSize),
      compressionSize: formatFileSize(totalOriginalSize - totalConvertedSize),
      compressionRatio:
        totalOriginalSize > 0
          ? -calculateCompressionRatio(totalConvertedSize, totalOriginalSize)
          : 0,
    };
  }, [tasks]);

  // 处理文件选择
  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files || []);
    validateAndSetFiles(selectedFiles);
  };

  // 处理拖拽上传
  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFiles = Array.from(e.dataTransfer.files);
    validateAndSetFiles(droppedFiles);
  };

  // 验证文件
  const validateAndSetFiles = (newFiles: File[]) => {
    if (newFiles.length === 0) {
      toast.error("请选择至少一个图片文件");
      return;
    }
    const uploadFileNames = Object.values(tasks).map(
      (item) => item.fileName.split(".")[0],
    );
    const validFiles = newFiles
      .filter((file) => file.type.startsWith("image/"))
      .reduce((acc, file) => {
        const fileName = file.name.split(".")[0];
        if (!acc.some((f) => f.name.split(".")[0] === fileName)) {
          acc.push(file);
        } else {
          toast.error(`${file.name} 同名文件已存在`);
        }
        return acc;
      }, [] as File[])
      .filter((file) => {
        const fileName = file.name.split(".")[0];
        const existing = uploadFileNames.includes(fileName);
        if (existing) {
          toast.error(`${file.name} 文件已存在`);
        }
        return !existing;
      })
      .filter((file) => {
        const isValid = file.size <= 1024 * 1024 * 10;
        if (!isValid) {
          toast.error(`${file.name} 文件大小超过10MB`);
        }
        return isValid;
      });

    if (validFiles.length === 0) {
      return;
    }
    convertImages(validFiles);
  };

  // 创建或更新任务的辅助函数
  const upsertTask = (taskId: string, partial: Partial<MultiFormatTask>) => {
    setTasks((prev) => {
      const existing = prev[taskId] ?? {
        taskId,
        fileName: partial.fileName ?? "",
        originalSize: partial.originalSize ?? 0,
        isAnimated: false,
        formats: {},
        overallStatus: "processing",
      };
      const result = {
        ...prev,
        [taskId]: { ...existing, ...partial },
      };
      console.log("result:", result, existing, partial);
      return result;
    });
  };

  const handleDownloadZip = async (taskId: string) => {
    setLoading(true);
    const toastId = toast.loading("打包下载中...", { duration: 0 });
    try {
      const response = await fetch(`/api/download-multi/${taskId}`);

      if (!response.ok) throw new Error("下载失败");

      const filename =
        response.headers
          .get("Content-Disposition")
          ?.match(/filename="(.+)"/)?.[1] || "multi-format.zip";

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("下载成功");
    } catch (error) {
      console.error("下载失败:", error);
      toast.error("下载失败");
    } finally {
      setLoading(false);
      toast.remove(toastId);
    }
  };

  // 下载全部任务的所有格式
  const handleDownloadAll = async () => {
    const completedTasks = Object.values(tasks).filter(
      (task) => task.overallStatus === "completed",
    );

    if (completedTasks.length === 0) {
      toast.error("没有可下载的完成任务");
      return;
    }

    setLoading(true);
    const toastId = toast.loading("正在打包所有文件...", { duration: 0 });

    try {
      const JSZip = (await import("jszip")).default;
      const zip = new JSZip();

      for (const task of completedTasks) {
        const taskFolder = zip.folder(task.fileName.split(".")[0]);

        for (const [format, result] of Object.entries(task.formats)) {
          if (result?.status === "completed" && result.downloadUrl) {
            try {
              const response = await fetch(result.downloadUrl);
              if (response.ok) {
                const blob = await response.blob();
                const fileName =
                  result.downloadUrl.split("/").pop() || `${format}.bin`;
                taskFolder?.file(fileName, blob);
              }
            } catch (error) {
              console.error(`下载 ${format} 失败:`, error);
            }
          }
        }
      }

      const zipBlob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 9 },
      });

      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `all-conversions-${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);

      toast.success(`已打包 ${completedTasks.length} 个文件的所有格式`);
    } catch (error) {
      console.error("打包失败:", error);
      toast.error("打包下载失败");
    } finally {
      setLoading(false);
      toast.remove(toastId);
    }
  };

  // 批量转换
  const convertImages = async (files: File[]) => {
    const toastId = toast.loading("转换中...");
    for (const file of files) {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("key", key);
      selectedFormats.forEach((format) => {
        formData.append("formats", format);
      });

      try {
        const response = await fetch("/api/compress-multi", {
          method: "POST",
          body: formData,
        });
        const res = await response.json();
        const { taskId, error } = res;

        if (error) {
          throw new Error(error);
        }

        // 初始化格式状态
        const formatsInit: Partial<Record<TargetFormat, FormatResult>> = {};
        selectedFormats.forEach((format) => {
          formatsInit[format] = { status: "pending" };
        });

        // 创建任务占位（包含预览）
        upsertTask(taskId, {
          fileName: file.name,
          originalSize: file.size,
          previewUrl: URL.createObjectURL(file),
          formats: formatsInit,
          overallStatus: "processing",
        });

        // 监听进度更新
        const eventSource = new EventSource(`/api/progress-multi/${taskId}`);
        let isCompleted = false;

        eventSource.addEventListener("progress", (event) => {
          const data = event.data ? JSON.parse(event.data) : {};
          upsertTask(taskId, {
            ...data,
          });

          // 如果任务已完成或失败，主动关闭连接
          if (
            data.overallStatus === "completed" ||
            data.overallStatus === "failed"
          ) {
            isCompleted = true;
            setTimeout(() => {
              eventSource.close();
            }, 100);
          }
        });

        eventSource.addEventListener("error", () => {
          // 如果已完成，忽略 error 事件
          if (isCompleted) {
            return;
          }
          // 真正出错时才标记为失败
          upsertTask(taskId, {
            overallStatus: "failed",
          });
          eventSource.close();
        });
      } catch (error) {
        const errMsg =
          error instanceof Error ? error.message : "转换失败，请重试";
        setErrors((prev) => [...prev, errMsg]);
      } finally {
        toast.remove(toastId);
      }
    }
  };

  const handleFormatToggle = (format: TargetFormat) => {
    setSelectedFormats((prev) => {
      if (prev.includes(format)) {
        return prev.filter((f) => f !== format);
      }
      return [...prev, format];
    });
  };

  const getOverallProgress = (task: MultiFormatTask) => {
    const formatResults = Object.values(task.formats);
    if (formatResults.length === 0) return 0;

    const completed = formatResults.filter(
      (f) => f?.status === "completed" || f?.status === "skipped",
    ).length;
    return Math.round((completed / formatResults.length) * 100);
  };

  return (
    <div className="max-w-[700px] mx-auto p-4">
      <div
        className={`border border-dashed border-gray-400 rounded-sm my-2 p-4 h-40 transition-colors`}
        style={
          isDragging
            ? {
                borderColor: "#007bff",
                backgroundColor: "#f0f8ff",
              }
            : {}
        }
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          id="multi-file-input"
          type="file"
          multiple
          accept="image/*"
          onChange={handleFileSelect}
          className="hidden"
        />
        <label
          htmlFor="multi-file-input"
          className="h-full flex items-center justify-center flex-col gap-2 cursor-pointer"
        >
          <p className="text-xl font-semibold">点击选择图片或拖拽到此处</p>
          <p className="text-sm">支持 JPG, PNG, GIF, AVIF, WebP 等格式</p>
        </label>
      </div>

      {/* 格式选择器 */}
      <Card className="mb-4 p-4">
        <Flex direction="column" gap="3">
          <div className="font-semibold text-sm">选择输出格式（可多选）</div>

          <Flex gap="4" direction="column">
            {/* WebP 选项 */}
            <Flex gap="2" align="start">
              <Checkbox
                checked={selectedFormats.includes("webp")}
                onCheckedChange={() => handleFormatToggle("webp")}
              />
              <div className="flex-1">
                <div className="font-semibold text-sm flex items-center gap-2">
                  WebP
                  <span className="text-xs text-green-600 font-bold">推荐</span>
                </div>
                <p className="text-xs text-gray-600 mt-1">
                  快速编码、兼容性好（94%浏览器）、动图支持
                </p>
              </div>
            </Flex>

            {/* AVIF 选项 */}
            <Flex gap="2" align="start">
              <Checkbox
                checked={selectedFormats.includes("avif")}
                onCheckedChange={() => handleFormatToggle("avif")}
              />
              <div className="flex-1">
                <div className="font-semibold text-sm flex items-center gap-2">
                  AVIF
                  <span className="text-xs text-amber-600 font-bold">
                    高压缩
                  </span>
                  <span className="text-xs text-red-500">静图专用</span>
                </div>
                <p className="text-xs text-gray-600 mt-1">
                  压缩率高（小30%）、编码较慢、支持现代浏览器（87%）
                </p>
              </div>
            </Flex>

            {/* Original 选项 */}
            <Flex gap="2" align="start">
              <Checkbox
                checked={selectedFormats.includes("original")}
                onCheckedChange={() => handleFormatToggle("original")}
              />
              <div className="flex-1">
                <div className="font-semibold text-sm flex items-center gap-2">
                  保持原格式
                  <span className="text-xs text-blue-600 font-bold">
                    仅压缩
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1">
                  保持原有格式（JPG/PNG/GIF等），仅进行压缩优化
                </p>
              </div>
            </Flex>
          </Flex>

          {/* 提示 */}
          {selectedFormats.includes("avif") && (
            <Callout.Root color="amber" size="1" className="mt-2">
              <Callout.Icon>
                <Zap className="size-4" />
              </Callout.Icon>
              <Callout.Text className="text-xs">
                💡 动图上传时 AVIF 格式会自动跳过（动图不支持 AVIF）
              </Callout.Text>
            </Callout.Root>
          )}

          {selectedFormats.length === 0 && (
            <Callout.Root color="red" size="1">
              <Callout.Icon>
                <TriangleAlert className="size-4" />
              </Callout.Icon>
              <Callout.Text className="text-xs">
                请至少选择一个输出格式
              </Callout.Text>
            </Callout.Root>
          )}
        </Flex>
      </Card>

      {errors.length > 0 &&
        errors.map((error) => (
          <Callout.Root
            color="red"
            role="alert"
            className="my-1 w-full flex!"
            key={error}
            size="1"
          >
            <Callout.Icon>
              <TriangleAlert />
            </Callout.Icon>
            <div className="flex-1 flex justify-between">
              <Callout.Text>{error}</Callout.Text>
              <Trash2
                className="size-4 cursor-pointer"
                onClick={() => {
                  setErrors((prev) => prev.filter((item) => item !== error));
                }}
              />
            </div>
          </Callout.Root>
        ))}

      {Object.keys(tasks).length > 0 && (
        <Card className="w-full mt-2 pr-0!">
          <ScrollArea
            scrollbars="vertical"
            style={{ maxHeight: 500, paddingRight: 12 }}
          >
            {Object.values(tasks).map((task) => {
              const progress = getOverallProgress(task);
              const isCompleted = task.overallStatus === "completed";

              return (
                <Flex className="w-full" key={task.taskId} gap="2" mb="3">
                  <Avatar src={task.previewUrl} fallback={""} />
                  <Flex className="flex-1" direction="column">
                    <Flex justify="between" gap="2" align="start">
                      <div>
                        <div className="font-black text-sm">
                          {task.fileName}
                        </div>
                        <div className="text-xs text-gray-500">
                          {formatFileSize(task.originalSize)}
                          {task.isAnimated && (
                            <span className="ml-2 text-amber-600">动图</span>
                          )}
                        </div>
                      </div>
                    </Flex>
                    {/* 各格式状态 */}
                    <Flex gap="2" wrap="wrap" className="mt-2">
                      {Object.entries(task.formats).map(([format, result]) => {
                        const fmt = format as TargetFormat;
                        const { label, badge, color } = formatLabels[fmt];

                        if (result?.status === "skipped") {
                          return (
                            <div
                              key={format}
                              className="text-xs px-2 py-1 bg-gray-100 rounded text-gray-500"
                            >
                              {label}: 已跳过
                            </div>
                          );
                        }

                        if (result?.status === "failed") {
                          return (
                            <div
                              key={format}
                              className="text-xs px-2 py-1 bg-red-50 rounded text-red-600 flex items-center gap-1"
                            >
                              <Bug className="size-3" />
                              {label}: 失败
                            </div>
                          );
                        }

                        if (
                          result?.status === "completed" &&
                          result.downloadUrl
                        ) {
                          const { ext, color: btnColor } = getImageTypeAndColor(
                            result.downloadUrl,
                          );
                          return (
                            <Button
                              key={format}
                              size="1"
                              color={btnColor}
                              variant="soft"
                              className="cursor-pointer"
                              onClick={() =>
                                handlePreDownload(result.downloadUrl!)
                              }
                            >
                              {result.compressionRatio! > 0 ? (
                                <FileUp className="size-3" />
                              ) : (
                                <FileDown className="size-3" />
                              )}
                              <span className="text-xs">
                                {label} {result.compressionRatio}%
                              </span>
                            </Button>
                          );
                        }

                        return (
                          <div
                            key={format}
                            className="text-xs px-2 py-1 bg-blue-50 rounded text-blue-600"
                          >
                            {label}: 转换中...
                          </div>
                        );
                      })}
                    </Flex>

                    {/* 整体进度 */}
                    {task.overallStatus === "processing" && (
                      <Progress size="1" value={progress} className="mt-2" />
                    )}

                    <Separator my="2" size="4" />
                  </Flex>
                </Flex>
              );
            })}
          </ScrollArea>

          {/* 底部统计 */}
          {Object.values(tasks).filter(
            (item) => item.overallStatus === "completed",
          ).length > 0 && (
            <Inset clip="padding-box" side="bottom">
              <Flex
                justify="between"
                align="center"
                py="2"
                pl="4"
                pr="6"
                className="bg-gray-200"
              >
                <div className="font-bold text-sm flex items-center gap-2">
                  总体压缩:
                  <span className="text-lg">
                    {totalCompressedData?.compressionRatio}%
                  </span>
                  <HoverCard.Root>
                    <HoverCard.Trigger>
                      <Info className="size-4" />
                    </HoverCard.Trigger>
                    <HoverCard.Content maxWidth="300px">
                      <div className="font-bold text-sm">
                        原文件体积:
                        <span className="text-lg ml-1">
                          {totalCompressedData?.originalSize}
                        </span>
                      </div>
                      <div className="font-bold text-sm">
                        转换后总体积:
                        <span className="text-lg ml-1">
                          {totalCompressedData?.convertedSize}
                        </span>
                      </div>
                      <Separator my="2" size="4" />
                      <div className="font-bold text-sm">
                        累计减少:
                        <span className="text-lg ml-1">
                          {totalCompressedData?.compressionSize}
                        </span>
                      </div>
                    </HoverCard.Content>
                  </HoverCard.Root>
                </div>
                <Button
                  onClick={handleDownloadAll}
                  loading={loading}
                  color="blue"
                >
                  <FolderDown className="size-4" />
                  下载全部
                </Button>
              </Flex>
            </Inset>
          )}
        </Card>
      )}
      <Toaster />
    </div>
  );
}
