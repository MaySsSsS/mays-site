import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  IMAGE_CONVERTER_MAX_FILE_BYTES,
  IMAGE_CONVERTER_MAX_FILES,
  clampImageQuality,
  createOutputFileNames,
  evaluateIncomingImages,
  formatFileSize,
  getIncomingRejectionMessage,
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

test("package exposes a focused Image Converter test script", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8")
  );

  assert.equal(
    packageJson.scripts["test:image-converter"],
    "node --test scripts/image-converter.test.mjs"
  );
});
