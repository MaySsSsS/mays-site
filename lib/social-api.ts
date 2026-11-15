/** social-api Worker 的只读客户端：平台页读账号快照用。绑定走 scripts/link-account.mjs。 */

export const SOCIAL_API_URL =
  process.env.NEXT_PUBLIC_SOCIAL_API_URL ?? "https://social.linkmays.com";

/**
 * 自定义域名在国内网络下偶发 TLS 握手被掐断（ERR_CONNECTION_CLOSED），
 * workers.dev 域名作为兜底，两者都是同一个 Worker。
 */
const SOCIAL_API_FALLBACK_URL = "https://mays-social-api.mays.workers.dev";

function socialApiBases(): string[] {
  return [...new Set([SOCIAL_API_URL, SOCIAL_API_FALLBACK_URL].filter(Boolean))];
}

/** 依次尝试主域名与兜底域名，只把「网络层失败」当成换域名的理由。 */
async function fetchWithFallback(path: string): Promise<Response> {
  let lastError: unknown = null;
  for (const base of socialApiBases()) {
    try {
      return await fetch(`${base}${path}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("social-api 无法连接");
}

export type SocialPlatform = "psn" | "nintendo";

export type SocialPlatformState = "ok" | "needs_relogin" | "error" | "unlinked";

/** 单个游戏的奖杯进度（只有 PSN 提供） */
export interface SocialTrophy {
  earned: number;
  total: number;
  platinum: number;
  gold: number;
  silver: number;
  bronze: number;
  progress: number;
}

export interface SocialGame {
  id: string;
  name: string;
  imageUrl: string | null;
  bannerUrl: string | null;
  minutes: number;
  lastPlayedAt: string | null;
  trophy?: SocialTrophy | null;
}

export interface SocialProfile {
  name: string;
  avatarUrl: string | null;
}

export interface SocialSnapshot {
  platform: SocialPlatform;
  profile: SocialProfile | null;
  games: SocialGame[];
  totalMinutes: number;
  gameCount: number;
  generatedAt: string;
}

export interface SocialPlatformStatus {
  state: SocialPlatformState;
  lastSuccessAt: string | null;
  lastAttemptAt?: string | null;
  lastError?: string | null;
}

export interface SocialHealth {
  ok: boolean;
  platforms: Record<SocialPlatform, SocialPlatformStatus>;
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`social-api 返回了非 JSON 响应（HTTP ${response.status}）`);
  }
}

export async function fetchSocialHealth(): Promise<SocialHealth> {
  const response = await fetchWithFallback("/health");
  if (!response.ok) throw new Error(`读取状态失败：HTTP ${response.status}`);
  return readJson<SocialHealth>(response);
}

export async function fetchSocialSnapshot(platform: SocialPlatform): Promise<SocialSnapshot | null> {
  const response = await fetchWithFallback(`/api/snapshot/${platform}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读取快照失败：HTTP ${response.status}`);
  return readJson<SocialSnapshot>(response);
}
