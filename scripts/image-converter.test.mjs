import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  IMAGE_CONVERTER_MAX_FILE_BYTES,
  IMAGE_CONVERTER_MAX_FILES,
  clampImageQuality,
  createOutputFileNames,
  estimateOutputSize,
  evaluateIncomingImages,
  formatFileSize,
  formatFileSizeRange,
  formatSizeChangeSummary,
  getIncomingRejectionMessage,
  getSizeChangeSummary,
  getZipFileName
} from "../lib/image-converter.ts";

function file(name, size = 1024, lastModified = 1, type = "image/png") {
  return { name, size, lastModified, type };
}

test("rejects unsupported and non-image files", () => {
  const decision = evaluateIncomingImages(
    [],
    [file("photo.heic", 1024, 1, "image/heic"), file("notes.txt", 1024, 2, "text/plain")]
  );

  assert.deepEqual(
    decision.rejected.map(({ reason }) => reason),
    ["unsupported-format", "not-image"]
  );
  assert.equal(decision.accepted.length, 0);
});

test("deduplicates files and enforces count, per-file size, and batch size limits", () => {
  const existing = [file("first.png", 1024, 1)];
  const duplicate = file("first.png", 1024, 1);
  const tooLarge = file("large.png", IMAGE_CONVERTER_MAX_FILE_BYTES + 1, 2);
  const many = Array.from({ length: IMAGE_CONVERTER_MAX_FILES }, (_, index) =>
    file(`extra-${index}.png`, 1024, index + 10)
  );
  const decision = evaluateIncomingImages(existing, [duplicate, tooLarge, ...many]);

  assert.equal(decision.accepted.length, IMAGE_CONVERTER_MAX_FILES - 1);
  assert.deepEqual(
    decision.rejected.map(({ reason }) => reason),
    ["duplicate", "file-too-large", "too-many"]
  );
  assert.match(getIncomingRejectionMessage("batch-too-large"), /100MB/);
});

test("creates sanitized, unique output names for the selected format", () => {
  const names = createOutputFileNames(
    ["photo.JPG", "photo.png", "bad:name?.webp", "my photo.webp"],
    "jpeg"
  );

  assert.deepEqual(names, [
    "photo.jpg",
    "photo-2.jpg",
    "bad-name.jpg",
    "my photo.jpg"
  ]);
});

test("formats ZIP names and display sizes deterministically", () => {
  assert.equal(
    getZipFileName(new Date(2026, 11, 4, 15, 30)),
    "image-converter-20261204-1530.zip"
  );
  assert.equal(formatFileSize(1024), "1 KB");
  assert.equal(formatFileSize(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(clampImageQuality(8), 10);
  assert.equal(clampImageQuality(91), 91);
  assert.equal(clampImageQuality(101), 100);
});

test("estimates output size ranges for raster and vector sources", () => {
  const pngToJpeg = estimateOutputSize({
    sourceSize: 5982,
    sourceName: "visual-monochrome.png",
    sourceType: "image/png",
    width: 560,
    height: 560,
    targetFormat: "jpeg",
    quality: 90
  });
  const svgToJpeg = estimateOutputSize({
    sourceSize: 162,
    sourceName: "transparent.svg",
    sourceType: "image/svg+xml",
    width: 160,
    height: 100,
    targetFormat: "jpeg",
    quality: 90
  });
  const webpToWebp = estimateOutputSize({
    sourceSize: 9000,
    sourceName: "sample.webp",
    sourceType: "image/webp",
    width: 560,
    height: 560,
    targetFormat: "webp",
    quality: 90
  });

  assert.ok(pngToJpeg.minBytes <= 5982 && pngToJpeg.maxBytes >= 5982);
  assert.ok(svgToJpeg.minBytes <= 2407 && svgToJpeg.maxBytes >= 2407);
  assert.ok(webpToWebp.minBytes <= 11666 && webpToWebp.maxBytes >= 11666);
  assert.match(formatFileSizeRange(1200, 3400), /^1–3 KB$/);
});

test("summarizes estimated and actual size changes", () => {
  const decrease = getSizeChangeSummary(1000, 500, 800);
  const increase = getSizeChangeSummary(1000, 1200, 1500);
  const mixed = getSizeChangeSummary(1000, 800, 1200);
  const same = getSizeChangeSummary(1000, 1000, 1000);

  assert.ok(decrease);
  assert.ok(increase);
  assert.ok(mixed);
  assert.ok(same);
  assert.equal(decrease.direction, "decrease");
  assert.equal(formatSizeChangeSummary(decrease), "减少 20%–50%");
  assert.equal(increase.direction, "increase");
  assert.equal(formatSizeChangeSummary(increase), "增加 20%–50%");
  assert.equal(mixed.direction, "mixed");
  assert.equal(formatSizeChangeSummary(mixed), "变化 -20%～+20%");
  assert.equal(same.direction, "same");
  assert.equal(formatSizeChangeSummary(same), "大小基本不变");
});

test("Image Converter is wired into the tools hub", async () => {
  const [page, hub] = await Promise.all([
    readFile(new URL("../app/tools/image-converter/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/tools/page.tsx", import.meta.url), "utf8")
  ]);

  assert.match(page, /title:\s*"Image Converter"/);
  assert.match(hub, /eyebrow:\s*"Tool 05"/);
  assert.match(hub, /href:\s*"\/tools\/image-converter"/);
  assert.match(hub, /displayTitle:\s*"IMAGE CONVERTER"/);
});

test("conversion remains browser-local", async () => {
  const component = await readFile(
    new URL("../components/tools/ImageConverter.tsx", import.meta.url),
    "utf8"
  );

  assert.doesNotMatch(component, /\bfetch\s*\(/);
  assert.doesNotMatch(component, /XMLHttpRequest/);
  assert.match(component, /不会上传/);
});

test("single-file conversion requires an explicit download", async () => {
  const component = await readFile(
    new URL("../components/tools/ImageConverter.tsx", import.meta.url),
    "utf8"
  );

  assert.doesNotMatch(component, /completedOutputs|转换完成，已开始下载/);
  assert.match(component, /下载图片/);
});

test("package exposes a focused Image Converter test script", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8")
  );

  assert.equal(
    packageJson.scripts["test:image-converter"],
    "node --test scripts/image-converter.test.mjs"
  );
});
