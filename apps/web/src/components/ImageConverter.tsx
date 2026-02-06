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
  Switch,
  RadioGroup,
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
type TaskStatus = "compressing" | "completed" | "failed";
type TargetFormat = "webp" | "avif" | "original";

type CompressionTask = {
  taskId: string; // 由服务端返回的 id
  fileName: string;
  originalSize: number; // bytes
  previewUrl?: string; // URL.createObjectURL(file)
  status: TaskStatus;
  progress: number; // 0 - 100
  convertedSize?: number; // bytes
  compressionRatio: number; // 如 "45"
  downloadUrl: string;
  error?: string | null;
  targetFormat?: TargetFormat;
};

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
      console.log("outputUrl", outputUrl);

      response = await fetch(outputUrl);
      if (!response.ok) {
        toast.error("转换失败，请重试");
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

type ButtonColor = "mint" | "blue" | "indigo" | "cyan" | "red" | "gray" | "amber" | "violet";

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

export default function ImageConverter() {
  const [tasks, setTasks] = useState<Record<string, CompressionTask>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retainFormatting, setRetainFormatting] = useState(false);
  const [targetFormat, setTargetFormat] = useState<TargetFormat>("webp");

  const [errors, setErrors] = useState<string[]>([]);
  const totalCompressedData = useMemo(() => {
    const completeTasks = Object.values(tasks).filter(
      (item) => item.convertedSize
    );
    const originalSize = completeTasks.reduce((prev, cur) => {
      return prev + cur.originalSize;
    }, 0);
    const convertedSize = completeTasks.reduce((prev, cur) => {
      return prev + (cur.convertedSize || 0);
    }, 0);
    return {
      originalSize: formatFileSize(originalSize),
      convertedSize: formatFileSize(convertedSize),
      compressionSize: formatFileSize(originalSize - convertedSize),
      compressionRatio: -calculateCompressionRatio(convertedSize, originalSize),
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
      (item) => item.fileName.split(".")[0]
    );
    const validFiles = newFiles
      .filter((file) => file.type.startsWith("image/"))
      .reduce((acc, file) => {
        // 避免单次上传重名文件,同名格式不同也会过滤
        const fileName = file.name.split(".")[0];
        if (!acc.some((f) => f.name.split(".")[0] === fileName)) {
          acc.push(file);
        } else {
          toast.error(`${file.name} 同名文件已存在`);
        }
        return acc;
      }, [] as File[])
      // 避免上传重名文件,同名格式不同也会过滤
      .filter((file) => {
        const fileName = file.name.split(".")[0];
        const existing = uploadFileNames.includes(fileName);
        if (existing) {
          toast.error(`${file.name} 文件已存在`);
        }
        return !existing;
      })
      .filter((file) => {
        const isValid = file.size <= 1024 * 1024 * 10; // 10MB
        if (!isValid) {
          toast.error(`${file.name} 文件大小超过10MB`);
        }
        return isValid;
      });

    if (validFiles.length === 0) {
      return;
    }
    convertImages(validFiles, retainFormatting, targetFormat);
  };

  // create 或 更新任务的辅助函数
  const upsertTask = (taskId: string, partial: Partial<CompressionTask>) => {
    setTasks((prev) => {
      const existing = prev[taskId] ?? {
        taskId,
        fileName: partial.fileName ?? "",
        originalSize: partial.originalSize ?? 0,
        status: "compressing",
        progress: 0,
      };

      return {
        ...prev,
        [taskId]: { ...existing, ...partial },
      };
    });
  };

  const handleDownloadZip = async () => {
    setLoading(true);
    const toastId = toast.loading("压缩包下载中...", { duration: 0 });
    try {
      const response = await fetch(`/api/download/zip/${key}`);

      if (!response.ok) throw new Error("下载失败");

      // 获取文件名
      const filename =
        response.headers
          .get("Content-Disposition")
          ?.match(/filename="(.+)"/)?.[1] || "archive.zip";

      // 读取流
      const blob = await response.blob();

      // 创建下载
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();

      // 释放资源
      URL.revokeObjectURL(url);
      toast.success("下载成功");
    } catch (error) {
      console.error("下载失败:", error);
    } finally {
      setLoading(false);
      toast.remove(toastId);
    }
  };

  // 批量转换
  const convertImages = async (
    files: File[],
    retainFormatting: boolean,
    targetFormat: TargetFormat
  ) => {
    const toastId = toast.loading("转换中...");
    for (const file of files) {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("key", key);
      formData.append("retainFormatting", String(retainFormatting));
      if (!retainFormatting) {
        formData.append("targetFormat", targetFormat);
      }

      try {
        const response = await fetch("/api/compress", {
          method: "POST",
          body: formData,
        });
        const res = await response.json();
        const { taskId, error } = res;

        if (error) {
          throw new Error(error);
        }

        // 创建任务占位（包含预览）
        upsertTask(taskId, {
          fileName: file.name,
          originalSize: file.size,
          previewUrl: URL.createObjectURL(file),
          status: "compressing",
          progress: 0,
          error: null,
          targetFormat: retainFormatting ? "original" : targetFormat,
        });

        // 监听进度更新
        const eventSource = new EventSource(`/api/progress/${taskId}`);
        let percent = 0;
        eventSource.addEventListener("progress", (event) => {
          const data = event.data ? JSON.parse(event.data) : {};
          console.log("progress", percent);
          if (percent < 90) {
            percent = percent + 10;
          }
          // 更新进度与可能的中间 convertedSize
          upsertTask(taskId, {
            ...data,
            downloadUrl: data?.downloadUrl || "",
            progress: data?.downloadUrl ? 100 : percent,
          });
        });

        eventSource.addEventListener("error", () => {
          upsertTask(taskId, {
            error: "转换失败，请重试",
            progress: 0,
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

  const getFormatTitle = () => {
    if (retainFormatting) return "保持原格式";
    switch (targetFormat) {
      case "webp":
        return "转 WebP (快速、兼容性好)";
      case "avif":
        return "转 AVIF (高压缩、现代浏览器)";
      default:
        return "转 WebP";
    }
  };

  return (
    <div className="max-w-[700px] mx-auto p-8">
      <div className="text-2xl font-bold text-center">📦 图片批量转换工具</div>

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
          id="file-input"
          type="file"
          multiple
          accept="image/*"
          onChange={handleFileSelect}
          className="hidden"
        />
        <label
          htmlFor="file-input"
          className="h-full flex items-center justify-center flex-col gap-2 cursor-pointer"
        >
          <p className="text-xl font-semibold">点击选择图片或拖拽到此处</p>
          <p className="text-sm">支持 JPG, PNG, GIF, AVIF 等格式</p>
        </label>
      </div>

      {/* 格式支持信息 */}
      <Callout.Root color="blue" size="1" className="my-3">
        <Callout.Icon>
          <Info className="size-4" />
        </Callout.Icon>
        <Callout.Text className="text-xs">
          💡 <strong>WebP 动图提示：</strong> 仅支持转换为 WebP（推荐用 cwebp）。如需转 AVIF，建议上传 GIF 或 APNG
        </Callout.Text>
      </Callout.Root>

      {/* 格式选择器 */}
      <Card className="mb-4 p-4">
        <Flex direction="column" gap="3">
          <div className="font-semibold text-sm">转换格式</div>

          {/* 保持原格式开关 */}
          <Flex gap="2" align="center">
            <Switch
              size="1"
              checked={retainFormatting}
              onCheckedChange={setRetainFormatting}
            />
            <span className="text-sm">保持原有格式（仅压缩）</span>
          </Flex>

          {/* 格式选择 */}
          {!retainFormatting && (
            <>
              <RadioGroup.Root value={targetFormat} onValueChange={(value) => setTargetFormat(value as TargetFormat)}>
                <Flex gap="3" direction="column">
                  {/* WebP 选项 */}
                  <Flex gap="2" align="center">
                    <RadioGroup.Item value="webp" />
                    <label htmlFor="webp" className="flex-1 cursor-pointer">
                      <div className="font-semibold text-sm">
                        WebP
                        <span className="ml-2 text-xs text-green-600 font-bold">
                          推荐 ✅
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 mt-1">
                        快速编码（50-100ms）、兼容性好（94%浏览器）、动图支持 ✨
                      </p>
                    </label>
                  </Flex>

                  {/* AVIF 选项 */}
                  <Flex gap="2" align="center">
                    <RadioGroup.Item value="avif" />
                    <label htmlFor="avif" className="flex-1 cursor-pointer">
                      <div className="font-semibold text-sm">
                        AVIF
                        <span className="ml-2 text-xs text-amber-600 font-bold">
                          高压缩 ⭐
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 mt-1">
                        压缩率高（小30%）、编码较慢（1-3秒/张）、支持现代浏览器（87%）
                      </p>
                    </label>
                  </Flex>

                  {/* AVIF 风险提示 */}
                  {targetFormat === "avif" && (
                    <Callout.Root color="amber" size="1" className="mt-2">
                      <Callout.Icon>
                        <Zap className="size-4" />
                      </Callout.Icon>
                      <Callout.Text className="text-xs">
                        💡 AVIF 编码速度较慢（比 WebP 慢 3-5倍），大文件可能需要较长时间。如果等待过久，建议改用 WebP
                      </Callout.Text>
                    </Callout.Root>
                  )}
                </Flex>
              </RadioGroup.Root>
            </>
          )}
        </Flex>
      </Card>

      {/* 当前模式显示 */}
      <div className="text-center text-sm text-gray-600 mb-3">
        当前模式: <span className="font-semibold text-blue-600">{getFormatTitle()}</span>
      </div>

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
              const { ext, color } = getImageTypeAndColor(task.downloadUrl);
              return (
                <Flex className="w-full" key={task.taskId} gap="2">
                  <Avatar src={task.previewUrl} fallback={""} />
                  <Flex className="flex-1" direction="column">
                    <Flex justify={"between"} gap="2">
                      <div>
                        <div className="font-black text-sm">
                          {task.fileName}
                        </div>
                        <div className="text-xs">
                          {formatFileSize(task.originalSize)}
                        </div>
                      </div>
                      <div>
                        {task.downloadUrl ? (
                          <Flex gap="2" align={"center"}>
                            <div>
                              <div className="font-bold text-sm">
                                {task.compressionRatio}%
                              </div>
                              <div className="text-xs">
                                {formatFileSize(task.convertedSize || 0)}
                              </div>
                            </div>

                            <Button
                              color={task.compressionRatio > 0 ? "red" : color}
                              variant="soft"
                              onClick={() => {
                                handlePreDownload(task.downloadUrl);
                              }}
                              className="cursor-pointer "
                            >
                              {task.compressionRatio > 0 ? (
                                <FileUp className="size-4" />
                              ) : (
                                <FileDown className="size-4" />
                              )}
                              <span className="text-xs w-8">{ext}</span>
                            </Button>
                          </Flex>
                        ) : task.status !== "failed" ? (
                          "转换中..."
                        ) : (
                          <Button color="red" variant="soft">
                            <Bug className="size-4" />
                            <span className="text-xs"> 转换失败</span>
                          </Button>
                        )}
                      </div>
                    </Flex>
                    {!task.downloadUrl && task.status !== "failed" && (
                      <Progress
                        duration="10s"
                        size="1"
                        value={task.progress}
                        className="mt-1"
                      />
                    )}
                    <Separator my="2" size="4" />
                  </Flex>
                </Flex>
              );
            })}
          </ScrollArea>
          {Object.values(tasks).filter((item) => item.downloadUrl).length >
            0 && (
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
                  压缩比例:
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
                        压缩后文件体积:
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

                <Button onClick={handleDownloadZip} loading={loading}>
                  <FolderDown />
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
