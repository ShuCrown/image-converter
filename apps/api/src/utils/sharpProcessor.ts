import sharp from "sharp";

export type TargetFormat = "webp" | "avif" | "original";

/**
 * 使用 Sharp 处理静态图片
 */
export async function processWithSharp(
  inputPath: string,
  outputPath: string,
  targetFormat: TargetFormat
): Promise<void> {
  let pipeline = sharp(inputPath);

  if (targetFormat === "original") {
    // 保持原格式，仅压缩
    const metadata = await pipeline.metadata();

    switch (metadata.format) {
      case "jpeg":
        pipeline = pipeline.jpeg({ quality: 80, progressive: true });
        break;
      case "png":
        pipeline = pipeline.png({ compressionLevel: 9 });
        break;
      case "webp":
        pipeline = pipeline.webp({ quality: 80 });
        break;
      case "avif":
        pipeline = pipeline.avif({ quality: 65 });
        break;
      case "tiff":
        pipeline = pipeline.tiff({ compression: "deflate" });
        break;
      default:
        // BMP 等转换为 PNG（更好的压缩）
        pipeline = pipeline.png({ compressionLevel: 9 });
    }
  } else if (targetFormat === "avif") {
    // AVIF 质量值范围：0-63（与 WebP 的 0-100 不同）
    // quality: 50 = 较好质量 + 中等速度（推荐平衡）
    // quality: 60-63 = 高质量但极慢（非常卡）
    // 注意：AVIF 编码速度比 WebP 慢 3-5 倍
    pipeline = pipeline.avif({
      quality: 50,
      chromaSubsampling: "4:2:0"  // 降低色度采样，人眼不明显但加快速度 10-15%
    });
  } else {
    // WebP 默认
    pipeline = pipeline.webp({ quality: 80 });
  }

  await pipeline.toFile(outputPath);
}
