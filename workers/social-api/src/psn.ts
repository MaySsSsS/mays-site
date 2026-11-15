import { classifyErrorBody, classifyHttpStatus, parseIsoDurationMinutes } from "./parse.js";
import type { PsnTokens, SocialGame, SocialSnapshot, SocialTrophy } from "./types.js";

const AUTH_BASE = "https://ca.account.sony.com/api/authz/v3/oauth";
const API_BASE = "https://m.np.playstation.com/api";
const CLIENT_ID = "09515159-7237-4370-9b40-3806e67c0891";
const OAUTH_BASIC = "MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A=";
const REDIRECT_URI = "com.scee.psxandroid.scecompcall://redirect";
const SCOPE = "psn:mobile.v2.core psn:clientapp";
const PAGE_SIZE = 200;

export class SocialApiError extends Error {
  readonly kind: "needs_relogin" | "retryable" | "fatal";

  constructor(message: string, kind: "needs_relogin" | "retryable" | "fatal") {
    super(message);
    this.name = "SocialApiError";
    this.kind = kind;
  }
}

async function fail(prefix: string, response: Response): Promise<never> {
  const body = await response.text().catch(() => "");
  const kind = classifyHttpStatus(response.status) === "needs_relogin"
    ? "needs_relogin"
    : classifyErrorBody(body);
  throw new SocialApiError(`${prefix}: HTTP ${response.status} ${body.slice(0, 200)}`, kind);
}

function tokensFromResponse(raw: Record<string, unknown>): PsnTokens {
  const now = Date.now();
  const accessTtl = Number(raw.expires_in ?? 3600);
  const refreshTtl = Number(raw.refresh_token_expires_in ?? 5184000);
  const accessToken = String(raw.access_token ?? "");
  const refreshToken = String(raw.refresh_token ?? "");
  if (!accessToken || !refreshToken) {
    throw new SocialApiError("PSN 没有返回 access_token/refresh_token", "fatal");
  }
  return {
    accessToken,
    refreshToken,
    accessTokenExpiresAt: new Date(now + accessTtl * 1000).toISOString(),
    refreshTokenExpiresAt: new Date(now + refreshTtl * 1000).toISOString(),
  };
}

/** 一次性登录：NPSSO → access code → access/refresh token。 */
export async function psnLoginWithNpsso(npsso: string): Promise<PsnTokens> {
  const query = new URLSearchParams({
    access_type: "offline",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
  });
  const authorize = await fetch(`${AUTH_BASE}/authorize?${query.toString()}`, {
    headers: { Cookie: `npsso=${npsso}` },
    redirect: "manual",
  });
  const location = authorize.headers.get("location") ?? "";
  const code = /[?&]code=([^&]+)/.exec(location)?.[1];
  if (!code) {
    throw new SocialApiError("NPSSO 无效或已过期（请重新登录 PlayStation 获取）", "needs_relogin");
  }

  const response = await fetch(`${AUTH_BASE}/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${OAUTH_BASIC}`,
    },
    body: new URLSearchParams({
      code,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
      token_format: "jwt",
    }).toString(),
  });
  if (!response.ok) await fail("PSN 换取令牌失败", response);
  return tokensFromResponse((await response.json()) as Record<string, unknown>);
}

/** 定时刷新：refresh token 会轮换，调用方必须把新值写回数据库。 */
export async function psnRefresh(refreshToken: string): Promise<PsnTokens> {
  const response = await fetch(`${AUTH_BASE}/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${OAUTH_BASIC}`,
    },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      grant_type: "refresh_token",
      token_format: "jwt",
      scope: SCOPE,
    }).toString(),
  });
  if (!response.ok) await fail("PSN 刷新令牌失败", response);
  return tokensFromResponse((await response.json()) as Record<string, unknown>);
}

async function psnGet(accessToken: string, path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });
  if (!response.ok) await fail(`PSN ${path}`, response);
  return (await response.json()) as Record<string, unknown>;
}

interface PsnTitle {
  titleId?: string;
  name?: string;
  localizedName?: string;
  imageUrl?: string;
  localizedImageUrl?: string;
  lastPlayedDateTime?: string;
  playDuration?: string;
  concept?: { media?: { images?: { url?: string; type?: string }[] } };
}

function toGame(title: PsnTitle): SocialGame | null {
  const id = title.titleId;
  if (!id) return null;
  const images = title.concept?.media?.images ?? [];
  const banner = images.find((image) => (image.type ?? "").includes("BANNER")) ?? images[0];
  return {
    id,
    name: title.localizedName || title.name || id,
    imageUrl: title.localizedImageUrl || title.imageUrl || null,
    bannerUrl: banner?.url ?? null,
    minutes: parseIsoDurationMinutes(title.playDuration),
    lastPlayedAt: title.lastPlayedDateTime ?? null,
  };
}

/** access_token 是 JWT，`account_id` 抽不到就拿不到个人资料（`/users/me/profiles` 会 400）。 */
function accountIdFromToken(accessToken: string): string | null {
  const segment = accessToken.split(".")[1];
  if (!segment) return null;
  try {
    const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    const payload = JSON.parse(atob(padded)) as { account_id?: unknown };
    return typeof payload.account_id === "string" || typeof payload.account_id === "number"
      ? String(payload.account_id)
      : null;
  } catch {
    return null;
  }
}

interface PsnProfile {
  onlineId?: string;
  personalDetail?: { profilePictures?: { size?: string; url?: string }[] };
}


/** 奖杯题名和游戏库名字有细微差异（引号、™、全角符号），统一后再匹配。 */
function normaliseTitleName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    .replace(/[\u2122\u00ae\u00a9]/g, "")
    .replace(/[\u3000]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function toTrophy(title: PsnTrophyTitle): SocialTrophy | null {
  const defined = title.definedTrophies ?? {};
  const earned = title.earnedTrophies ?? {};
  const total = (defined.bronze ?? 0) + (defined.silver ?? 0) + (defined.gold ?? 0) + (defined.platinum ?? 0);
  if (total === 0) return null;
  const earnedTotal = (earned.bronze ?? 0) + (earned.silver ?? 0) + (earned.gold ?? 0) + (earned.platinum ?? 0);
  return {
    earned: earnedTotal,
    total,
    platinum: earned.platinum ?? 0,
    gold: earned.gold ?? 0,
    silver: earned.silver ?? 0,
    bronze: earned.bronze ?? 0,
    progress: Math.round(title.progress ?? (earnedTotal / total) * 100),
  };
}

/** 拉取账号下所有游戏的奖杯汇总（分页），按归一化名字建索引。 */
export async function psnTrophyMap(accessToken: string): Promise<Map<string, SocialTrophy>> {
  const map = new Map<string, SocialTrophy>();
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const data = await psnGet(accessToken, `/trophy/v1/users/me/trophyTitles?limit=${PAGE_SIZE}&offset=${offset}`);
    const titles = (data.trophyTitles as PsnTrophyTitle[] | undefined) ?? [];
    for (const title of titles) {
      const name = title.trophyTitleName;
      const trophy = toTrophy(title);
      if (!name || !trophy) continue;
      map.set(normaliseTitleName(name), trophy);
    }
    const total = Number(data.totalItemCount ?? 0);
    offset += titles.length;
    if (titles.length === 0 || offset >= total) break;
  }
  return map;
}

/** 拉取个人资料 + 全部已玩游戏（含 playDuration 游玩时长）。 */
export async function psnSnapshot(accessToken: string): Promise<SocialSnapshot> {
  const accountId = accountIdFromToken(accessToken);
  const profile = accountId
    ? ((await psnGet(
        accessToken,
        `/userProfile/v1/internal/users/${accountId}/profiles`,
      ).catch(() => null)) as PsnProfile | null)
    : null;
  const pictures = profile?.personalDetail?.profilePictures ?? [];
  const avatar = pictures.find((picture) => picture.size === "l") ?? pictures[0];

  const games: SocialGame[] = [];
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const data = await psnGet(
      accessToken,
      `/gamelist/v2/users/me/titles?limit=${PAGE_SIZE}&offset=${offset}&categories=ps4_game,ps5_native_game,pspc_game`,
    );
    const titles = (data.titles as PsnTitle[] | undefined) ?? [];
    for (const title of titles) {
      const game = toGame(title);
      if (game) games.push(game);
    }
    const total = Number(data.totalItemCount ?? 0);
    offset += titles.length;
    if (titles.length === 0 || offset >= total) break;
  }

  // 奖杯匹配失败不影响主流程（PSN 偶尔 5xx）
  const trophies = await psnTrophyMap(accessToken).catch(() => new Map<string, SocialTrophy>());
  for (const game of games) {
    game.trophy = trophies.get(normaliseTitleName(game.name)) ?? null;
  }

  const sorted = games.sort((a, b) => b.minutes - a.minutes);
  return {
    platform: "psn",
    profile: profile
      ? {
          name: String(profile.onlineId ?? "PSN"),
          avatarUrl: avatar?.url ?? null,
        }
      : null,
    games: sorted,
    totalMinutes: sorted.reduce((total, game) => total + game.minutes, 0),
    gameCount: sorted.length,
    generatedAt: new Date().toISOString(),
  };
}


interface PsnTrophyTitle {
  npCommunicationId?: string;
  trophyTitleName?: string;
  trophyTitlePlatform?: string;
  trophyTitleIconUrl?: string;
  progress?: number;
  definedTrophies?: { bronze?: number; silver?: number; gold?: number; platinum?: number };
  earnedTrophies?: { bronze?: number; silver?: number; gold?: number; platinum?: number };
}

/** 诊断用：确认当前 access_token 能不能读到奖杯（含完成度与金银铜白数量）。 */
export async function psnTrophyProbe(accessToken: string): Promise<Record<string, unknown>> {
  const data = await psnGet(accessToken, "/trophy/v1/users/me/trophyTitles?limit=50");
  const titles = ((data.trophyTitles as PsnTrophyTitle[] | undefined) ?? []).map((title) => ({
    id: title.npCommunicationId ?? null,
    name: title.trophyTitleName ?? null,
    platform: title.trophyTitlePlatform ?? null,
    progress: title.progress ?? null,
    defined: title.definedTrophies ?? null,
    earned: title.earnedTrophies ?? null,
  }));
  const totalDefined = titles.reduce((sum, t) => sum + (t.defined?.bronze ?? 0) + (t.defined?.silver ?? 0) + (t.defined?.gold ?? 0) + (t.defined?.platinum ?? 0), 0);
  const totalEarned = titles.reduce((sum, t) => sum + (t.earned?.bronze ?? 0) + (t.earned?.silver ?? 0) + (t.earned?.gold ?? 0) + (t.earned?.platinum ?? 0), 0);
  return { count: titles.length, totalTitles: Number(data.totalItemCount ?? titles.length), totalDefined, totalEarned, titles, sample: titles.slice(0, 6) };
}

interface PsnTrophyDefinition {
  trophyId?: number;
  trophyType?: string;
  trophyName?: string;
  trophyDetail?: string;
  trophyHidden?: boolean;
  trophyEarnedRate?: string;
}

interface PsnTrophyEarned {
  trophyId?: number;
  trophyType?: string;
  earned?: boolean;
  earnedDateTime?: string;
}

/** 诊断用：看单个游戏的奖杯明细（定义 + 已获得 + 获得时间）。 */
export async function psnTrophyDetailProbe(
  accessToken: string,
  npCommunicationId: string,
): Promise<Record<string, unknown>> {
  const defined = await psnGet(
    accessToken,
    `/trophy/v1/npCommunicationIds/${npCommunicationId}/trophyGroups/all/trophies`,
  );
  const earned = await psnGet(
    accessToken,
    `/trophy/v1/users/me/npCommunicationIds/${npCommunicationId}/trophyGroups/all/trophies`,
  );
  const list = (defined.trophies as PsnTrophyDefinition[] | undefined) ?? [];
  const mine = ((earned.trophies as PsnTrophyEarned[] | undefined) ?? []).filter((item) => item.earned);
  return {
    npCommunicationId,
    definedCount: list.length,
    earnedCount: mine.length,
    definitions: list.slice(0, 5).map((item) => ({
      id: item.trophyId ?? null,
      type: item.trophyType ?? null,
      name: item.trophyName ?? null,
      detail: item.trophyDetail?.slice(0, 90) ?? null,
      earnedRate: item.trophyEarnedRate ?? null,
    })),
    earned: mine.slice(0, 5).map((item) => ({
      id: item.trophyId ?? null,
      type: item.trophyType ?? null,
      at: item.earnedDateTime ?? null,
    })),
  };
}
