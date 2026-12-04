"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import JSZip from "jszip";

import {
  IMAGE_CONVERTER_DEFAULT_QUALITY,
  IMAGE_CONVERTER_GUARANTEED_INPUTS,
  IMAGE_CONVERTER_INPUT_ACCEPT,
  IMAGE_CONVERTER_LIMITS_LABEL,
  IMAGE_CONVERTER_MAX_PIXELS,
  IMAGE_TARGET_FORMATS,
  clampImageQuality,
  createOutputFileNames,
  estimateOutputSize,
  evaluateIncomingImages,
  formatFileSize,
  formatFileSizeRange,
  formatMegapixels,
  formatSizeChangeSummary,
  getIncomingRejectionMessage,
  getSizeChangeSummary,
  getTargetFormat,
  getZipFileName,
  type ImageTargetFormat,
  type SizeChangeSummary
} from "@/lib/image-converter";
import styles from "@/styles/tools/image-converter.module.css";

type ItemStatus = "waiting" | "converting" | "done" | "failed";

type ImageItem = {
  id: string;
  file: File;
  previewUrl: string;
  width: number | null;
  height: number | null;
  status: ItemStatus;
  outputName: string | null;
  outputBlob: Blob | null;
  error: string | null;
};

type CompletedImageItem = ImageItem & {
  outputName: string;
  outputBlob: Blob;
};

type Rejection = {
  id: string;
  fileName: string;
  message: string;
};

type FormatCapabilities = Record<ImageTargetFormat, boolean>;

type ProgressState = {
  completed: number;
  total: number;
  currentName: string | null;
};

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
};

const STATUS_LABELS: Record<ItemStatus, string> = {
  waiting: "Waiting",
  converting: "Converting",
  done: "Done",
  failed: "Failed"
};

let clientIdSequence = 0;

function createClientId(prefix: string) {
  clientIdSequence += 1;
  return `${prefix}-${Date.now()}-${clientIdSequence}`;
}

function hasOutput(item: ImageItem): item is CompletedImageItem {
  return item.status === "done" && Boolean(item.outputName) && Boolean(item.outputBlob);
}

function resetItemResult(item: ImageItem): ImageItem {
  return {
    ...item,
    status: "waiting",
    outputName: null,
    outputBlob: null,
    error: null
  };
}

function getConversionErrorMessage(error: unknown) {
  if (error instanceof Error && /[\u3400-\u9fff]/.test(error.message)) {
    return error.message;
  }

  return "浏览器无法读取或编码这张图片。";
}

function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image"
      });

      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close()
      };
    } catch {
      // Fall through to an <img> element for formats such as SVG.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  const image = new Image();

  try {
    image.decoding = "async";

    if (typeof image.decode === "function") {
      image.src = objectUrl;
      await image.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("image-decode-failed"));
        image.src = objectUrl;
      });
    }
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new Error("浏览器无法读取这张图片，可能不支持该格式。");
  }

  return {
    source: image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    dispose: () => URL.revokeObjectURL(objectUrl)
  };
}

async function convertImage(
  file: File,
  targetFormat: ImageTargetFormat,
  quality: number
): Promise<{ blob: Blob; width: number; height: number }> {
  const format = getTargetFormat(targetFormat);
  const decoded = await decodeImage(file);

  try {
    if (!decoded.width || !decoded.height) {
      throw new Error("无法读取图片尺寸。");
    }

    const pixels = decoded.width * decoded.height;

    if (pixels > IMAGE_CONVERTER_MAX_PIXELS) {
      throw new Error(
        `图片为 ${formatMegapixels(pixels)}，超过 30MP 限制。`
      );
    }

    const canvas = document.createElement("canvas");
    canvas.width = decoded.width;
    canvas.height = decoded.height;

    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("浏览器无法创建图片画布。");
    }

    if (targetFormat === "jpeg") {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, decoded.width, decoded.height);
    }

    context.drawImage(decoded.source, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        resolve,
        format.mimeType,
        format.supportsQuality ? quality / 100 : undefined
      );
    });

    if (!blob) {
      throw new Error(`当前浏览器无法编码 ${format.label}。`);
    }

    if (blob.type !== format.mimeType) {
      throw new Error(`当前浏览器没有按要求输出 ${format.label}。`);
    }

    return {
      blob,
      width: decoded.width,
      height: decoded.height
    };
  } finally {
    decoded.dispose();
  }
}

async function detectFormatCapabilities(): Promise<FormatCapabilities> {
  const entries = await Promise.all(
    IMAGE_TARGET_FORMATS.map(async (format) => {
      const supported = await new Promise<boolean>((resolve) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;

        const context = canvas.getContext("2d");

        if (!context) {
          resolve(false);
          return;
        }

        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, 1, 1);

        try {
          canvas.toBlob(
            (blob) => resolve(Boolean(blob && blob.type === format.mimeType)),
            format.mimeType,
            0.9
          );
        } catch {
          resolve(false);
        }
      });

      return [format.value, supported] as const;
    })
  );

  return Object.fromEntries(entries) as FormatCapabilities;
}

function formatDuration(milliseconds: number) {
  const seconds = milliseconds / 1000;

  if (seconds < 1) {
    return "<1 秒";
  }

  return `${seconds.toFixed(1)} 秒`;
}

export function ImageConverter() {
  const inputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<ImageItem[]>([]);
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const cancelRequestedRef = useRef(false);

  const [items, setItems] = useState<ImageItem[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [targetFormat, setTargetFormat] = useState<ImageTargetFormat>("png");
  const [quality, setQuality] = useState(IMAGE_CONVERTER_DEFAULT_QUALITY);
  const [capabilities, setCapabilities] = useState<FormatCapabilities>({
    png: true,
    jpeg: true,
    webp: false
  });
  const [formatCapabilitiesReady, setFormatCapabilitiesReady] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isCheckingFiles, setIsCheckingFiles] = useState(false);
  const [checkingProgress, setCheckingProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isPackaging, setIsPackaging] = useState(false);
  const [progress, setProgress] = useState<ProgressState>({
    completed: 0,
    total: 0,
    currentName: null
  });
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [runWasCancelled, setRunWasCancelled] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      itemsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  useEffect(() => {
    let active = true;

    void detectFormatCapabilities().then((result) => {
      if (!active) {
        return;
      }

      setCapabilities(result);
      setFormatCapabilitiesReady(true);
      setTargetFormat((current) => {
        if (result[current]) {
          return current;
        }

        return (
          IMAGE_TARGET_FORMATS.find((format) => result[format.value])?.value ??
          "png"
        );
      });
    });

    return () => {
      active = false;
    };
  }, []);

  const targetOption = getTargetFormat(targetFormat);
  const totalBytes = items.reduce((total, item) => total + item.file.size, 0);
  const waitingCount = items.filter((item) => item.status === "waiting").length;
  const doneCount = items.filter(hasOutput).length;
  const failedCount = items.filter((item) => item.status === "failed").length;
  const isBusy = isCheckingFiles || isConverting;
  const controlsDisabled = isBusy || isPackaging;
  const canStart =
    items.length > 0 &&
    waitingCount > 0 &&
    !controlsDisabled &&
    formatCapabilitiesReady &&
    capabilities[targetFormat];
  const canRetry =
    failedCount > 0 &&
    !controlsDisabled &&
    formatCapabilitiesReady &&
    capabilities[targetFormat];
  const progressPercent =
    progress.total > 0 ? (progress.completed / progress.total) * 100 : 0;
  const actualOutputBytes = items.reduce(
    (total, item) => (hasOutput(item) ? total + item.outputBlob.size : total),
    0
  );
  const hasRemainingOutput = items.some(
    (item) => item.status === "waiting" || item.status === "converting"
  );
  const outputSizeEstimate = items.reduce(
    (range, item) => {
      if (hasOutput(item)) {
        range.minBytes += item.outputBlob.size;
        range.maxBytes += item.outputBlob.size;
        return range;
      }

      if (item.status === "failed") {
        return range;
      }

      const estimate = estimateOutputSize({
        sourceSize: item.file.size,
        sourceName: item.file.name,
        sourceType: item.file.type,
        width: item.width ?? 0,
        height: item.height ?? 0,
        targetFormat,
        quality
      });

      range.minBytes += estimate.minBytes;
      range.maxBytes += estimate.maxBytes;
      return range;
    },
    { minBytes: 0, maxBytes: 0 }
  );
  const hasFinalOutput = items.length > 0 && !hasRemainingOutput && !isConverting;
  let outputSizeTitle = "预计输出";
  let outputSizeValue = "添加图片后显示";
  let outputSizeHint = "选择图片和目标格式后可估算输出大小";

  if (items.length > 0) {
    outputSizeTitle = hasFinalOutput
      ? "实际输出"
      : doneCount > 0
        ? "当前预计输出"
        : "预计输出";
    outputSizeValue =
      hasFinalOutput && doneCount === 0
        ? "无成功输出"
        : hasFinalOutput
          ? formatFileSize(actualOutputBytes)
          : formatFileSizeRange(
              outputSizeEstimate.minBytes,
              outputSizeEstimate.maxBytes
            );
    outputSizeHint = hasFinalOutput
      ? `源文件 ${formatFileSize(totalBytes)} · 按当前转换结果统计`
      : `源文件 ${formatFileSize(totalBytes)} · 粗略估算，实际以转换结果为准`;
  } else if (isCheckingFiles) {
    outputSizeValue = "读取图片中…";
    outputSizeHint = "正在读取图片尺寸";
  }
  let sizeChangeSummary: SizeChangeSummary | null = null;

  if (
    items.length > 0 &&
    !isCheckingFiles &&
    !(hasFinalOutput && doneCount === 0)
  ) {
    if (hasFinalOutput) {
      sizeChangeSummary = getSizeChangeSummary(
        totalBytes,
        actualOutputBytes,
        actualOutputBytes
      );
    } else {
      const midpoint = Math.round(
        (outputSizeEstimate.minBytes + outputSizeEstimate.maxBytes) / 2
      );
      sizeChangeSummary = getSizeChangeSummary(totalBytes, midpoint, midpoint);
    }
  }
  const sizeChangeText = sizeChangeSummary
    ? hasFinalOutput
      ? `实际${formatSizeChangeSummary(sizeChangeSummary)}`
      : sizeChangeSummary.direction === "same"
        ? "预计大小基本不变"
        : `预计约${formatSizeChangeSummary(sizeChangeSummary)}`
    : null;
  const sizeChangeClass =
    sizeChangeSummary?.direction === "decrease"
      ? styles.sizeChangeDown
      : sizeChangeSummary?.direction === "increase"
        ? styles.sizeChangeUp
        : sizeChangeSummary?.direction === "same"
          ? styles.sizeChangeSame
          : styles.sizeChangeMixed;

  const statusText = (() => {
    if (isCheckingFiles) {
      const checkingCopy = checkingProgress
        ? ` (${checkingProgress.current}/${checkingProgress.total})`
        : "";
      return `正在检查图片尺寸${checkingCopy}...`;
    }

    if (isConverting) {
      if (isCancelling) {
        return `正在取消，当前图片完成后停止。已完成 ${progress.completed}/${progress.total}。`;
      }

      const currentCopy = progress.currentName
        ? ` 正在处理 ${progress.currentName}。`
        : "";
      return `正在转换，已完成 ${progress.completed}/${progress.total}。${currentCopy}`;
    }

    if (isPackaging) {
      return "正在生成 ZIP...";
    }

    if (elapsedMs !== null) {
      const resultCopy = runWasCancelled ? "转换已取消" : "上次转换完成";
      return `${resultCopy}：成功 ${doneCount} 张，失败 ${failedCount} 张，耗时 ${formatDuration(elapsedMs)}。`;
    }

    if (items.length === 0) {
      return "还没有图片。拖入或选择图片后开始。";
    }

    return "选择目标格式后点击“开始转换”。";
  })();

  function invalidateResults() {
    if (controlsDisabled) {
      return;
    }

    runIdRef.current += 1;
    setItems((current) => current.map(resetItemResult));
    setProgress({ completed: 0, total: 0, currentName: null });
    setElapsedMs(null);
    setRunWasCancelled(false);
    setDownloadNotice(null);
  }

  async function handleFiles(fileList: FileList | File[]) {
    if (controlsDisabled) {
      return;
    }

    const incoming = Array.from(fileList);

    if (incoming.length === 0) {
      return;
    }

    setIsCheckingFiles(true);
    setCheckingProgress({ current: 0, total: incoming.length });
    setDownloadNotice(null);

    try {
      const decision = evaluateIncomingImages(
        items.map((item) => item.file),
        incoming
      );
      const accepted: Array<{
        file: File;
        width: number;
        height: number;
      }> = [];
      const rejected: Rejection[] = decision.rejected.map(({ file, reason }) => ({
        id: createClientId("rejection"),
        fileName: file.name,
        message: getIncomingRejectionMessage(reason)
      }));

      for (let index = 0; index < decision.accepted.length; index += 1) {
        if (!mountedRef.current) {
          return;
        }

        const file = decision.accepted[index];
        setCheckingProgress({
          current: index + 1,
          total: decision.accepted.length
        });

        try {
          const decoded = await decodeImage(file);

          try {
            if (!decoded.width || !decoded.height) {
              throw new Error("无法读取图片尺寸。");
            }

            const pixels = decoded.width * decoded.height;

            if (pixels > IMAGE_CONVERTER_MAX_PIXELS) {
              rejected.push({
                id: createClientId("rejection"),
                fileName: file.name,
                message: `图片为 ${formatMegapixels(pixels)}，超过 30MP 限制。`
              });
              continue;
            }

            accepted.push({
              file,
              width: decoded.width,
              height: decoded.height
            });
          } finally {
            decoded.dispose();
          }
        } catch (error) {
          rejected.push({
            id: createClientId("rejection"),
            fileName: file.name,
            message: getConversionErrorMessage(error)
          });
        }
      }

      if (!mountedRef.current) {
        return;
      }

      if (rejected.length > 0) {
        setRejections((current) => [...current, ...rejected]);
      }

      if (accepted.length > 0) {
        const resetItems = items.map(resetItemResult);
        const addedItems = accepted.map(({ file, width, height }) => ({
          id: createClientId("image"),
          file,
          previewUrl: URL.createObjectURL(file),
          width,
          height,
          status: "waiting" as const,
          outputName: null,
          outputBlob: null,
          error: null
        }));

        setItems([...resetItems, ...addedItems]);
        setProgress({ completed: 0, total: 0, currentName: null });
        setElapsedMs(null);
        setRunWasCancelled(false);
      }
    } finally {
      if (mountedRef.current) {
        setIsCheckingFiles(false);
        setCheckingProgress(null);
      }

      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  function handleRemove(itemId: string) {
    if (controlsDisabled) {
      return;
    }

    const target = items.find((item) => item.id === itemId);

    if (!target) {
      return;
    }

    URL.revokeObjectURL(target.previewUrl);

    const remaining = items
      .filter((item) => item.id !== itemId)
      .map(resetItemResult);

    setItems(remaining);
    setProgress({ completed: 0, total: 0, currentName: null });
    setElapsedMs(null);
    setRunWasCancelled(false);
    setDownloadNotice(null);
  }

  function handleClearAll() {
    if (controlsDisabled || items.length === 0) {
      return;
    }

    runIdRef.current += 1;
    items.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setItems([]);
    setRejections([]);
    setProgress({ completed: 0, total: 0, currentName: null });
    setElapsedMs(null);
    setRunWasCancelled(false);
    setDownloadNotice(null);
    setIsDragging(false);

    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  function handleFormatChange(format: ImageTargetFormat) {
    if (controlsDisabled || !capabilities[format]) {
      return;
    }

    setTargetFormat(format);
    invalidateResults();
  }

  function handleQualityChange(nextQuality: number) {
    if (controlsDisabled) {
      return;
    }

    setQuality(clampImageQuality(nextQuality));
    invalidateResults();
  }

  async function runConversion(mode: "waiting" | "failed") {
    if (controlsDisabled) {
      return;
    }

    const runItems = items.filter(
      (item) => item.status === (mode === "waiting" ? "waiting" : "failed")
    );

    if (runItems.length === 0) {
      return;
    }

    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    cancelRequestedRef.current = false;
    setIsCancelling(false);
    setRunWasCancelled(false);
    setIsConverting(true);
    setElapsedMs(null);
    setDownloadNotice(null);
    setProgress({
      completed: 0,
      total: runItems.length,
      currentName: runItems[0]?.file.name ?? null
    });

    const outputNames = createOutputFileNames(
      items.map((item) => item.file.name),
      targetFormat
    );
    const outputNameById = new Map(
      items.map((item, index) => [item.id, outputNames[index]])
    );
    const startedAt = performance.now();
    let completed = 0;

    for (const item of runItems) {
      if (runIdRef.current !== runId || cancelRequestedRef.current) {
        break;
      }

      setItems((current) =>
        current.map((currentItem) =>
          currentItem.id === item.id
            ? {
                ...currentItem,
                status: "converting",
                outputName: null,
                outputBlob: null,
                error: null
              }
            : currentItem
        )
      );
      setProgress({
        completed,
        total: runItems.length,
        currentName: item.file.name
      });

      try {
        const result = await convertImage(item.file, targetFormat, quality);

        if (runIdRef.current !== runId) {
          break;
        }

        const outputName =
          outputNameById.get(item.id) ??
          createOutputFileNames([item.file.name], targetFormat)[0];

        setItems((current) =>
          current.map((currentItem) =>
            currentItem.id === item.id
              ? {
                  ...currentItem,
                  status: "done",
                  width: result.width,
                  height: result.height,
                  outputName,
                  outputBlob: result.blob,
                  error: null
                }
              : currentItem
          )
        );
      } catch (error) {
        if (runIdRef.current !== runId) {
          break;
        }

        setItems((current) =>
          current.map((currentItem) =>
            currentItem.id === item.id
              ? {
                  ...currentItem,
                  status: "failed",
                  outputName: null,
                  outputBlob: null,
                  error: getConversionErrorMessage(error)
                }
              : currentItem
          )
        );
      }

      completed += 1;
      setProgress({
        completed,
        total: runItems.length,
        currentName: null
      });
    }

    if (runIdRef.current !== runId) {
      return;
    }

    const wasCancelled =
      cancelRequestedRef.current && completed < runItems.length;

    setIsConverting(false);
    setIsCancelling(false);
    setProgress((current) => ({ ...current, currentName: null }));
    setElapsedMs(performance.now() - startedAt);
    setRunWasCancelled(wasCancelled);
  }

  function handleCancel() {
    if (!isConverting || isCancelling) {
      return;
    }

    cancelRequestedRef.current = true;
    setIsCancelling(true);
  }

  function handleDownloadSingle() {
    if (isConverting || isCheckingFiles || isPackaging) {
      return;
    }

    const item = items.find(hasOutput);

    if (!item) {
      return;
    }

    downloadBlob(item.outputName, item.outputBlob);
    setDownloadNotice("已开始下载图片。");
  }

  async function handleDownloadZip() {
    if (isPackaging || isConverting || isCheckingFiles) {
      return;
    }

    const successfulItems = items.filter(hasOutput);

    if (successfulItems.length === 0) {
      return;
    }

    setIsPackaging(true);
    setDownloadNotice("正在打包 ZIP...");

    try {
      const zip = new JSZip();

      successfulItems.forEach((item) => {
        zip.file(item.outputName, item.outputBlob);
      });

      const blob = await zip.generateAsync({
        type: "blob",
        compression: "STORE",
        mimeType: "application/zip"
      });

      downloadBlob(getZipFileName(new Date()), blob);
      setDownloadNotice(`已开始下载 ZIP，共 ${successfulItems.length} 张图片。`);
    } catch {
      setDownloadNotice("ZIP 打包失败，请重试。");
    } finally {
      setIsPackaging(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.backdrop} aria-hidden="true" />

      <section className={styles.shell}>
        <div className={styles.topline}>
          <Link href="/tools" className={styles.backLink}>
            Signal Lab
          </Link>
          <span className={styles.toolBadge}>Local Converter</span>
        </div>

        <header className={styles.header}>
          <p className={styles.kicker}>Image Converter</p>
          <h1 className={styles.title}>图片格式转换</h1>
          <p className={styles.description}>
            批量把 PNG、JPEG、WebP 等图片重新编码为目标格式。文件只在当前浏览器内处理，
            不会上传；转换完成后可按批下载 ZIP。
          </p>
        </header>

        <div className={styles.workspace}>
          <section className={styles.sourcePanel} aria-labelledby="source-title">
            <div className={styles.panelHeader}>
              <div>
                <p className={styles.panelLabel}>Source Images</p>
                <h2 id="source-title" className={styles.panelTitle}>
                  待转换图片
                </h2>
              </div>
              <button
                type="button"
                className={styles.resetButton}
                onClick={handleClearAll}
                disabled={controlsDisabled || items.length === 0}
              >
                清空列表
              </button>
            </div>

            <label
              className={`${styles.dropzone} ${
                items.length > 0 ? styles.dropzoneCompact : ""
              } ${isDragging ? styles.dropzoneActive : ""} ${
                controlsDisabled ? styles.dropzoneDisabled : ""
              }`}
              aria-disabled={controlsDisabled}
              onDragEnter={(event) => {
                event.preventDefault();
                if (!controlsDisabled) {
                  setIsDragging(true);
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                if (!controlsDisabled) {
                  setIsDragging(true);
                }
              }}
              onDragLeave={(event) => {
                event.preventDefault();
                setIsDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setIsDragging(false);

                if (!controlsDisabled) {
                  void handleFiles(event.dataTransfer.files);
                }
              }}
            >
              <input
                ref={inputRef}
                className={styles.fileInput}
                type="file"
                accept={IMAGE_CONVERTER_INPUT_ACCEPT}
                multiple
                disabled={controlsDisabled}
                onChange={(event) => {
                  if (event.currentTarget.files) {
                    void handleFiles(event.currentTarget.files);
                  }
                }}
              />
              <span className={styles.dropzoneTitle}>
                {isCheckingFiles ? "正在检查图片..." : "拖入图片，或点击选择"}
              </span>
              <span className={styles.dropzoneHint}>
                保证支持：{IMAGE_CONVERTER_GUARANTEED_INPUTS}；AVIF / SVG / BMP
                视浏览器能力而定
              </span>
              <span className={styles.dropzoneLimit}>
                {IMAGE_CONVERTER_LIMITS_LABEL}
              </span>
            </label>

            <p className={styles.privacyNote}>
              文件只在当前浏览器内处理，不会上传。
            </p>

            {rejections.length > 0 ? (
              <section className={styles.rejectionCard} aria-live="polite">
                <div className={styles.rejectionHeader}>
                  <span className={styles.rejectionTitle}>Rejected files</span>
                  <button
                    type="button"
                    className={styles.clearNoticeButton}
                    onClick={() => setRejections([])}
                    disabled={controlsDisabled}
                  >
                    清除提示
                  </button>
                </div>
                <ul className={styles.rejectionList}>
                  {rejections.map((rejection) => (
                    <li key={rejection.id}>
                      <strong>{rejection.fileName}</strong>
                      <span>{rejection.message}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {items.length > 0 ? (
              <div className={styles.fileList}>
                <div className={styles.listSummary}>
                  <span>{items.length} 张图片</span>
                  <span>{formatFileSize(totalBytes)}</span>
                </div>
                <ul className={styles.fileRows}>
                  {items.map((item) => {
                    const statusClass =
                      item.status === "waiting"
                        ? styles.statusWaiting
                        : item.status === "converting"
                          ? styles.statusConverting
                          : item.status === "done"
                            ? styles.statusDone
                            : styles.statusFailed;

                    return (
                      <li key={item.id} className={styles.fileRow}>
                        <img
                          className={styles.thumbnail}
                          src={item.previewUrl}
                          alt=""
                          draggable={false}
                        />
                        <div className={styles.fileMeta}>
                          <strong className={styles.fileName} title={item.file.name}>
                            {item.file.name}
                          </strong>
                          <span className={styles.fileDetails}>
                            {formatFileSize(item.file.size)}
                            {item.width && item.height
                              ? ` · ${item.width}×${item.height}`
                              : ""}
                          </span>
                          {item.status === "done" && item.outputName ? (
                            <span className={styles.outputName}>
                              输出：{item.outputName}
                            </span>
                          ) : null}
                          {item.status === "failed" && item.error ? (
                            <span className={styles.fileError}>{item.error}</span>
                          ) : null}
                        </div>
                        <span className={`${styles.statusBadge} ${statusClass}`}>
                          {STATUS_LABELS[item.status]}
                        </span>
                        <button
                          type="button"
                          className={styles.removeButton}
                          onClick={() => handleRemove(item.id)}
                          disabled={controlsDisabled}
                          aria-label={`移除 ${item.file.name}`}
                        >
                          移除
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className={styles.emptyList}>
                <strong>还没有图片</strong>
                <span>一次最多添加 20 张图片，支持批量转换和打包下载。</span>
              </div>
            )}
          </section>

          <aside className={styles.settingsPanel} aria-labelledby="settings-title">
            <div className={styles.panelHeader}>
              <div>
                <p className={styles.panelLabel}>Output Settings</p>
                <h2 id="settings-title" className={styles.panelTitle}>
                  转换设置
                </h2>
              </div>
              <span className={styles.formatBadge}>{targetOption.label}</span>
            </div>

            <fieldset
              className={styles.formatFieldset}
              disabled={controlsDisabled || !formatCapabilitiesReady}
            >
              <legend className={styles.fieldLabel}>目标格式</legend>
              <div className={styles.formatGrid}>
                {IMAGE_TARGET_FORMATS.map((format) => {
                  const supported = capabilities[format.value];
                  const checked = targetFormat === format.value;

                  return (
                    <label
                      key={format.value}
                      className={`${styles.formatOption} ${
                        checked ? styles.formatOptionActive : ""
                      } ${!supported ? styles.formatOptionDisabled : ""}`}
                    >
                      <input
                        className={styles.formatRadio}
                        type="radio"
                        name="target-format"
                        value={format.value}
                        checked={checked}
                        disabled={!supported}
                        onChange={() => handleFormatChange(format.value)}
                      />
                      <span className={styles.formatName}>{format.label}</span>
                      <span className={styles.formatHint}>
                        {supported ? format.hint : "当前浏览器不支持"}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {targetOption.supportsQuality ? (
              <label className={styles.qualityControl}>
                <span className={styles.fieldLabel}>
                  质量 <strong>{quality}%</strong>
                </span>
                <input
                  className={styles.range}
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={quality}
                  disabled={controlsDisabled}
                  onChange={(event) =>
                    handleQualityChange(Number(event.target.value))
                  }
                />
                <span className={styles.qualityHint}>
                  {targetFormat === "jpeg"
                    ? "JPEG 不支持透明，透明区域会铺白底。"
                    : "WebP 会保留透明区域。"}
                </span>
              </label>
            ) : (
              <p className={styles.qualityHint}>PNG 为无损输出，不使用质量参数。</p>
            )}

            <div className={styles.estimateCard}>
              <div className={styles.estimateHeader}>
                <span className={styles.estimateLabel}>{outputSizeTitle}</span>
                <div className={styles.estimateResult}>
                  <strong className={styles.estimateValue}>{outputSizeValue}</strong>
                  {sizeChangeText ? (
                    <span
                      className={`${styles.sizeChangeBadge} ${sizeChangeClass}`}
                    >
                      {sizeChangeText}
                    </span>
                  ) : null}
                </div>
              </div>
              <span className={styles.estimateHint}>{outputSizeHint}</span>
            </div>

            <div className={styles.actionStack}>
              {isConverting ? (
                <button
                  type="button"
                  className={styles.cancelAction}
                  onClick={handleCancel}
                  disabled={isCancelling}
                >
                  {isCancelling ? "正在停止..." : "取消转换"}
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.primaryAction}
                  onClick={() => void runConversion("waiting")}
                  disabled={!canStart}
                >
                  {doneCount > 0 && waitingCount > 0 ? "继续转换" : "开始转换"}
                </button>
              )}
              {!isConverting && failedCount > 0 ? (
                <button
                  type="button"
                  className={styles.secondaryAction}
                  onClick={() => void runConversion("failed")}
                  disabled={!canRetry}
                >
                  重试失败项
                </button>
              ) : null}
            </div>

            <p className={styles.actionNote}>
              只处理等待中的图片；已完成结果不会重跑。修改格式、质量或文件列表会清空旧结果。
            </p>

            <section className={styles.resultPanel} aria-labelledby="result-title">
              <div className={styles.resultHeader}>
                <div>
                  <p className={styles.panelLabel}>Run Status</p>
                  <h2 id="result-title" className={styles.panelTitle}>
                    转换结果
                  </h2>
                </div>
                {elapsedMs !== null && !isConverting ? (
                  <span className={styles.elapsedBadge}>
                    {formatDuration(elapsedMs)}
                  </span>
                ) : null}
              </div>

              <p className={styles.statusCard} role="status" aria-live="polite">
                {statusText}
              </p>

              {isConverting ? (
                <div className={styles.progressBlock}>
                  <div
                    className={styles.progressTrack}
                    role="progressbar"
                    aria-label="转换进度"
                    aria-valuemin={0}
                    aria-valuemax={progress.total}
                    aria-valuenow={progress.completed}
                  >
                    <span
                      className={styles.progressFill}
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                  <div className={styles.progressMeta}>
                    <span>
                      已完成 {progress.completed}/{progress.total}
                    </span>
                    {progress.currentName ? (
                      <span className={styles.progressCurrent}>
                        {progress.currentName}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className={styles.metricsGrid}>
                <div>
                  <strong>{doneCount}</strong>
                  <span>Done</span>
                </div>
                <div>
                  <strong>{failedCount}</strong>
                  <span>Failed</span>
                </div>
                <div>
                  <strong>{waitingCount}</strong>
                  <span>Waiting</span>
                </div>
              </div>

              {!isConverting && items.length === 1 && doneCount === 1 ? (
                <button
                  type="button"
                  className={styles.downloadAction}
                  onClick={handleDownloadSingle}
                  disabled={isPackaging}
                >
                  下载图片
                </button>
              ) : null}

              {!isConverting && items.length > 1 && doneCount > 0 ? (
                <button
                  type="button"
                  className={styles.downloadAction}
                  onClick={() => void handleDownloadZip()}
                  disabled={isPackaging}
                >
                  {isPackaging ? "正在打包..." : `下载 ZIP（${doneCount} 张）`}
                </button>
              ) : null}

              {downloadNotice ? (
                <p className={styles.downloadNotice} role="status" aria-live="polite">
                  {downloadNotice}
                </p>
              ) : null}
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}
