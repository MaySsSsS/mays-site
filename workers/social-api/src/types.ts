export type Platform = "psn" | "nintendo";

/** 单个游戏的奖杯进度（PSN 有，任天堂没有） */
export interface SocialTrophy {
  earned: number;
  total: number;
  platinum: number;
  gold: number;
  silver: number;
  bronze: number;
  /** 完成度百分比（PSN 直接给 0-100） */
  progress: number;
}

export interface SocialGame {
  id: string;
  name: string;
  /** 列表卡片图（PSN 用游戏图标、任天堂用 moon 的中图） */
  imageUrl: string | null;
  /** 详情背景图（PSN 用 4:3 横图；任天堂没有，留空） */
  bannerUrl: string | null;
  minutes: number;
  lastPlayedAt: string | null;
  /** 有奖杯系统且能匹配上时才给，否则为 null */
  trophy?: SocialTrophy | null;
}

export interface SocialProfile {
  name: string;
  avatarUrl: string | null;
}

export interface SocialSnapshot {
  platform: Platform;
  profile: SocialProfile | null;
  games: SocialGame[];
  totalMinutes: number;
  gameCount: number;
  generatedAt: string;
}

export type PlatformState = "ok" | "needs_relogin" | "error" | "unlinked";

export interface PlatformStatus {
  platform: Platform;
  state: PlatformState;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export interface PsnTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
}

export interface Env {
  SOCIAL_DB: D1Database;
  /** 管理接口令牌：导入凭证、手动采集 */
  ADMIN_TOKEN?: string;
  /** 凭证加密密钥：32 字节随机值的 base64（44 字符） */
  TOKEN_ENC_KEY?: string;
  CORS_ORIGIN?: string;
  /** znca 服务地址（默认公共实例，自建时覆盖） */
  ZNCA_API_URL?: string;
  /** nxapi-auth 地址（默认公共实例） */
  ZNCA_AUTH_URL?: string;
  /** OAuth 客户端 id（默认用我们注册的 public 客户端） */
  ZNCA_AUTH_CLIENT_ID?: string;
  /** 直接指定访问令牌时使用，跳过 client_credentials */
  ZNCA_API_KEY?: string;
  /** 只在调试时设置：输出更详细的日志 */
  DEBUG?: string;
}
