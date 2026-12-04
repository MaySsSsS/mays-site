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

export function getTargetFormat(value: ImageTargetFormat): ImageTargetFormatOption {
  return IMAGE_TARGET_FORMATS.find((format) => format.value === value) ?? IMAGE_TARGET_FORMATS[0];
}

export function getFileExtension(fileName: string) {
  const match = /\.([^.]+)$/.exec(fileName);
  return match?.[1]?.toLowerCase() ?? "";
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

export function formatFileSize(size: number) {
  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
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
