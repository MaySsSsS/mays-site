import type { Metadata } from "next";

import { ImageConverter } from "@/components/tools/ImageConverter";

export const metadata: Metadata = {
  title: "Image Converter",
  description: "在浏览器中批量转换 PNG、JPEG、WebP 图片，并打包下载 ZIP。"
};

export default function ImageConverterPage() {
  return <ImageConverter />;
}
