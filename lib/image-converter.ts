export const IMAGE_CONVERTER_MAX_FILES = 20;
export const IMAGE_CONVERTER_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const IMAGE_CONVERTER_MAX_BATCH_BYTES = 100 * 1024 * 1024;
export const IMAGE_CONVERTER_MAX_PIXELS = 30_000_000;
export const IMAGE_CONVERTER_MIN_QUALITY = 10;
export const IMAGE_CONVERTER_MAX_QUALITY = 100;
export const IMAGE_CONVERTER_DEFAULT_QUALITY = 90;

export const IMAGE_CONVERTER_LIMITS_LABEL =
  "最多 20 张 · 单张 20MB · 总计 100MB · 单张 30MP";
export const IMAGE_CONVERTER_GUARANTEED_INPUTS = "PNG / JPEG / WebP / GIF 首帧";
export const IMAGE_CONVERTER_INPUT_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.gif,.avif,.svg,.bmp,image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,image/bmp";

export const IMAGE_TARGET_FORMATS = [
  {
    value: "png",
    label: "PNG",
    extension: "png",
    mimeType: "image/png",
    supportsQuality: false,
    hint: "无损 · 支持透明"
  },
  {
    value: "jpeg",
    label: "JPEG",
    extension: "jpg",
    mimeType: "image/jpeg",
    supportsQuality: true,
    hint: "体积更小 · 透明区域铺白"
  },
  {
    value: "webp",
    label: "WebP",
    extension: "webp",
    mimeType: "image/webp",
    supportsQuality: true,
    hint: "体积更小 · 支持透明"
  }
] as const;

export type ImageTargetFormat = (typeof IMAGE_TARGET_FORMATS)[number]["value"];
export type ImageTargetFormatOption = (typeof IMAGE_TARGET_FORMATS)[number];

export type ImageSourceKind = "png" | "jpeg" | "webp" | "gif" | "svg" | "other";

export type ImageOutputSizeEstimate = {
  minBytes: number;
  maxBytes: number;
};

export type SizeChangeDirection = "increase" | "decrease" | "mixed" | "same";

export type SizeChangeSummary = {
  minPercent: number;
  maxPercent: number;
  direction: SizeChangeDirection;
};

export type ImageFileLike = {
  name: string;
  size: number;
  lastModified: number;
  type?: string;
};

export type IncomingImageRejectionReason =
  | "duplicate"
  | "too-many"
  | "file-too-large"
  | "batch-too-large"
  | "unsupported-format"
  | "not-image";

export type IncomingImageRejection<T extends ImageFileLike> = {
  file: T;
  reason: IncomingImageRejectionReason;
};

export type IncomingImageDecision<T extends ImageFileLike> = {
  accepted: T[];
  rejected: IncomingImageRejection<T>[];
  batchBytes: number;
};

const SUPPORTED_INPUT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "svg",
  "bmp"
]);

const UNSUPPORTED_INPUT_EXTENSIONS = new Set(["heic", "heif", "tif", "tiff"]);
const UNSUPPORTED_INPUT_MIME_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/tiff"
]);

const SOURCE_SIZE_RATIOS: Record<
  ImageTargetFormat,
  Partial<Record<ImageSourceKind, readonly [number, number]>>
> = {
  png: {
    png: [0.8, 1.5],
    jpeg: [0.4, 6],
    webp: [0.5, 6]
  },
  jpeg: {
    png: [0.4, 2],
    jpeg: [0.6, 1.5],
    webp: [0.5, 1.8]
  },
  webp: {
    png: [0.3, 1.2],
    jpeg: [0.2, 1.1],
    webp: [0.7, 1.6]
  }
};

const PIXEL_BYTES_PER_PIXEL: Record<
  ImageTargetFormat,
  readonly [number, number]
> = {
  png: [0.02, 1.2],
  jpeg: [0.02, 0.6],
  webp: [0.015, 0.6]
};

export function getTargetFormat(value: ImageTargetFormat): ImageTargetFormatOption {
  return IMAGE_TARGET_FORMATS.find((format) => format.value === value) ?? IMAGE_TARGET_FORMATS[0];
}

export function getFileExtension(fileName: string) {
  const match = /\.([^.]+)$/.exec(fileName);
  return match?.[1]?.toLowerCase() ?? "";
}

export function getImageSourceKind(
  fileName: string,
  mimeType?: string
): ImageSourceKind {
  const extension = getFileExtension(fileName);
  const normalizedMimeType = (mimeType ?? "").toLowerCase();

  if (extension === "png" || normalizedMimeType === "image/png") {
    return "png";
  }

  if (
    extension === "jpg" ||
    extension === "jpeg" ||
    normalizedMimeType === "image/jpeg" ||
    normalizedMimeType === "image/jpg"
  ) {
    return "jpeg";
  }

  if (extension === "webp" || normalizedMimeType === "image/webp") {
    return "webp";
  }

  if (extension === "gif" || normalizedMimeType === "image/gif") {
    return "gif";
  }

  if (extension === "svg" || normalizedMimeType === "image/svg+xml") {
    return "svg";
  }

  return "other";
}

function getInputRejection(
  file: ImageFileLike
): "unsupported-format" | "not-image" | null {
  const extension = getFileExtension(file.name);
  const mimeType = (file.type ?? "").toLowerCase();

  if (
    UNSUPPORTED_INPUT_EXTENSIONS.has(extension) ||
    UNSUPPORTED_INPUT_MIME_TYPES.has(mimeType)
  ) {
    return "unsupported-format";
  }

  if (mimeType.startsWith("image/") || SUPPORTED_INPUT_EXTENSIONS.has(extension)) {
    return null;
  }

  return "not-image";
}

function getFileFingerprint(file: ImageFileLike) {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function evaluateIncomingImages<T extends ImageFileLike>(
  existing: readonly T[],
  incoming: readonly T[]
): IncomingImageDecision<T> {
  const accepted: T[] = [];
  const rejected: IncomingImageRejection<T>[] = [];
  const fingerprints = new Set(existing.map(getFileFingerprint));
  let batchBytes = existing.reduce((total, file) => total + file.size, 0);

  for (const file of incoming) {
    const inputRejection = getInputRejection(file);

    if (inputRejection) {
      rejected.push({ file, reason: inputRejection });
      continue;
    }

    if (fingerprints.has(getFileFingerprint(file))) {
      rejected.push({ file, reason: "duplicate" });
      continue;
    }

    if (existing.length + accepted.length >= IMAGE_CONVERTER_MAX_FILES) {
      rejected.push({ file, reason: "too-many" });
      continue;
    }

    if (file.size > IMAGE_CONVERTER_MAX_FILE_BYTES) {
      rejected.push({ file, reason: "file-too-large" });
      continue;
    }

    if (batchBytes + file.size > IMAGE_CONVERTER_MAX_BATCH_BYTES) {
      rejected.push({ file, reason: "batch-too-large" });
      continue;
    }

    fingerprints.add(getFileFingerprint(file));
    accepted.push(file);
    batchBytes += file.size;
  }

  return { accepted, rejected, batchBytes };
}

export function getIncomingRejectionMessage(reason: IncomingImageRejectionReason) {
  switch (reason) {
    case "duplicate":
      return "这张图片已经在列表中。";
    case "too-many":
      return `最多只能添加 ${IMAGE_CONVERTER_MAX_FILES} 张图片。`;
    case "file-too-large":
      return "单张图片不能超过 20MB。";
    case "batch-too-large":
      return "图片总大小不能超过 100MB。";
    case "unsupported-format":
      return "当前版本不支持 HEIC/HEIF 或 TIFF。";
    case "not-image":
      return "这不是可识别的图片文件。";
  }
}

export function sanitizeFileBaseName(fileName: string) {
  const withoutExtension = fileName.replace(/\.[^.]+$/, "");
  const sanitized = withoutExtension
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.-]+|[.-]+$/g, "");

  return sanitized || "image";
}

export function createOutputFileNames(
  sourceNames: readonly string[],
  targetFormat: ImageTargetFormat
) {
  const extension = getTargetFormat(targetFormat).extension;
  const usedNames = new Set<string>();

  return sourceNames.map((sourceName) => {
    const baseName = sanitizeFileBaseName(sourceName);
    let suffix = 1;
    let candidate = `${baseName}.${extension}`;

    while (usedNames.has(candidate.toLowerCase())) {
      suffix += 1;
      candidate = `${baseName}-${suffix}.${extension}`;
    }

    usedNames.add(candidate.toLowerCase());
    return candidate;
  });
}

export function getZipFileName(date: Date) {
  const datePart = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("");
  const timePart = [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0")
  ].join("");

  return `image-converter-${datePart}-${timePart}.zip`;
}

export function estimateOutputSize({
  sourceSize,
  sourceName,
  sourceType,
  width,
  height,
  targetFormat,
  quality
}: {
  sourceSize: number;
  sourceName: string;
  sourceType?: string;
  width: number;
  height: number;
  targetFormat: ImageTargetFormat;
  quality: number;
}): ImageOutputSizeEstimate {
  const normalizedSourceSize = Math.max(1, sourceSize);
  const pixels = Math.max(1, width * height);
  const sourceKind = getImageSourceKind(sourceName, sourceType);
  const qualityFactor =
    targetFormat === "png"
      ? 1
      : 0.45 + (clampImageQuality(quality) / 100) * 0.55;
  const ratios = SOURCE_SIZE_RATIOS[targetFormat][sourceKind];

  if (ratios) {
    return {
      minBytes: Math.max(1, Math.round(normalizedSourceSize * ratios[0] * qualityFactor)),
      maxBytes: Math.max(
        1,
        Math.round(normalizedSourceSize * ratios[1] * qualityFactor)
      )
    };
  }

  const bytesPerPixel = PIXEL_BYTES_PER_PIXEL[targetFormat];

  return {
    minBytes: Math.max(
      1,
      Math.round(pixels * bytesPerPixel[0] * qualityFactor)
    ),
    maxBytes: Math.max(
      1,
      Math.round(pixels * bytesPerPixel[1] * qualityFactor)
    )
  };
}

export function formatFileSize(size: number) {
  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatFileSizeRange(minBytes: number, maxBytes: number) {
  const minimum = Math.max(0, Math.round(minBytes));
  const maximum = Math.max(minimum, Math.round(maxBytes));

  if (maximum < 1024) {
    return minimum === maximum ? `${maximum} B` : `${minimum}–${maximum} B`;
  }

  if (maximum < 1024 * 1024) {
    const minimumKb = Math.max(1, Math.round(minimum / 1024));
    const maximumKb = Math.max(1, Math.round(maximum / 1024));
    return minimumKb === maximumKb
      ? `${maximumKb} KB`
      : `${minimumKb}–${maximumKb} KB`;
  }

  const minimumMb = (minimum / (1024 * 1024)).toFixed(1);
  const maximumMb = (maximum / (1024 * 1024)).toFixed(1);

  if (minimum >= 1024 * 1024) {
    return minimumMb === maximumMb
      ? `${maximumMb} MB`
      : `${minimumMb}–${maximumMb} MB`;
  }

  return `${formatFileSize(minimum)}–${formatFileSize(maximum)}`;
}

export function getSizeChangeSummary(
  sourceBytes: number,
  minOutputBytes: number,
  maxOutputBytes: number
): SizeChangeSummary | null {
  if (!Number.isFinite(sourceBytes) || sourceBytes <= 0) {
    return null;
  }

  const minPercent = Math.round(
    ((Math.max(0, minOutputBytes) - sourceBytes) / sourceBytes) * 100
  );
  const maxPercent = Math.round(
    ((Math.max(0, maxOutputBytes) - sourceBytes) / sourceBytes) * 100
  );

  if (minPercent === 0 && maxPercent === 0) {
    return { minPercent, maxPercent, direction: "same" };
  }

  if (minPercent < 0 && maxPercent < 0) {
    return { minPercent, maxPercent, direction: "decrease" };
  }

  if (minPercent > 0 && maxPercent > 0) {
    return { minPercent, maxPercent, direction: "increase" };
  }

  return { minPercent, maxPercent, direction: "mixed" };
}

export function formatSizeChangeSummary(summary: SizeChangeSummary) {
  if (summary.direction === "same") {
    return "大小基本不变";
  }

  if (summary.direction === "decrease") {
    const smaller = Math.abs(summary.maxPercent);
    const larger = Math.abs(summary.minPercent);
    return smaller === larger
      ? `减少 ${larger}%`
      : `减少 ${smaller}%–${larger}%`;
  }

  if (summary.direction === "increase") {
    return summary.minPercent === summary.maxPercent
      ? `增加 ${summary.maxPercent}%`
      : `增加 ${summary.minPercent}%–${summary.maxPercent}%`;
  }

  const formatSigned = (value: number) =>
    value > 0 ? `+${value}%` : `${value}%`;

  return `变化 ${formatSigned(summary.minPercent)}～${formatSigned(
    summary.maxPercent
  )}`;
}

export function formatMegapixels(pixels: number) {
  return `${(pixels / 1_000_000).toFixed(1)} MP`;
}

export function clampImageQuality(value: number) {
  return Math.min(
    IMAGE_CONVERTER_MAX_QUALITY,
    Math.max(IMAGE_CONVERTER_MIN_QUALITY, Math.round(value))
  );
}
