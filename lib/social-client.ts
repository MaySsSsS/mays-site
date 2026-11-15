"use client";

import { useEffect, useState } from "react";

import { fetchSocialSnapshot, type SocialPlatform, type SocialSnapshot } from "@/lib/social-api";

/**
 * 平台页运行期读取 social-api 快照。
 *
 * 为什么不走服务端：这些页面是纯静态产物，运行时回源会拖慢甚至挂住 Worker 渲染
 * （见 PROGRESS 里 1101 那次的结论），所以在客户端取数，页面本身保持静态。
 */
const cache = new Map<SocialPlatform, Promise<SocialSnapshot | null>>();
/** 国内网络对自定义域名的握手会偶发断连，退避重试三次再放弃 */
const RETRY_DELAYS_MS = [400, 900];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(platform: SocialPlatform): Promise<SocialSnapshot | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchSocialSnapshot(platform);
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

function load(platform: SocialPlatform): Promise<SocialSnapshot | null> {
  const cached = cache.get(platform);
  if (cached) return cached;

  const pending = fetchWithRetry(platform).catch((error: unknown) => {
    cache.delete(platform);
    throw error;
  });
  cache.set(platform, pending);
  return pending;
}

export interface SocialSnapshotState {
  snapshot: SocialSnapshot | null;
  loading: boolean;
  error: string | null;
}

export function useSocialSnapshot(platform: SocialPlatform): SocialSnapshotState {
  const [snapshot, setSnapshot] = useState<SocialSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    load(platform)
      .then((data) => {
        if (!alive) return;
        setSnapshot(data);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setError(reason instanceof Error ? reason.message : "读取游玩记录失败");
        setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [platform]);

  return { snapshot, loading, error };
}

/** 把分钟数写成中文时长：48 分钟 / 3.4 小时 / 320 小时 */
export function formatMinutes(minutes: number | null | undefined): string {
  const value = Math.max(0, Math.round(minutes ?? 0));
  if (value < 60) return `${value} 分钟`;

  const hours = value / 60;
  if (hours < 10) return `${hours.toFixed(1)} 小时`;
  return `${Math.round(hours)} 小时`;
}
/**
 * Nintendo 的封面原图是 1024px（单张 0.9 MB），列表里用缩略尺寸。
 * 图片服务的尺寸是 URL 后缀 `_1024` / `_512` / `_256` / `_128`。
 */
export function nintendoImage(url: string | null, size: 128 | 256 | 512 = 512): string | null {
  if (!url) return null;
  if (!url.includes("atum-img-lp1.cdn.nintendo.net")) return url;
  return url.replace(/_\d+$/, `_${size}`);
}
