import { SocialApiError } from "./psn.js";
import type { SocialGame, SocialSnapshot } from "./types.js";
import {
  decryptCoralResponse,
  encryptCoralRequest,
  fetchZncaF,
  probeZnca,
  type ZncaConfig,
  type ZncaProbe,
} from "./znca.js";

const ACCOUNT_TOKEN_URL = "https://accounts.nintendo.com/connect/1.0.0/api/token";
const SESSION_TOKEN_URL = "https://accounts.nintendo.com/connect/1.0.0/api/session_token";
const ME_URL = "https://api.accounts.nintendo.com/2.0.0/users/me";
/** NSO 客户端（PlayLog 数据的持有者） */
const NSO_CLIENT_ID = "71b963c1b7b6d119";
/** 家长控制（znma）客户端：只用于兜底，现有 D1 里的 session_token 是它签发的 */
const ZNMA_CLIENT_ID = "54789befb391a838";
const ZNC_URL = "https://api-lp1.znc.srv.nintendo.net";
/**
 * My Nintendo / Nintendo Store App 客户端。
 * 只有它签发的令牌能读 Play Activity 全量历史（NSO 的 PlayLog 只保留最近 20 款）。
 */
export const STORE_CLIENT_ID = "5c38e31cd085304b";
const STORE_APP_URL = "https://app-api.znej.nintendo.com";
const STORE_DEFAULT_LOCALE = "en-GB";
const ZNCA_VERSION = "3.6.0";
const ZNCA_PLATFORM = "Android";
const ZNCA_PLATFORM_VERSION = "12";
const USER_AGENT = `com.nintendo.znca/${ZNCA_VERSION}(${ZNCA_PLATFORM}/${ZNCA_PLATFORM_VERSION})`;

async function fail(prefix: string, response: Response): Promise<never> {
  const body = await response.text().catch(() => "");
  const kind = response.status === 401 || response.status === 403
    ? "needs_relogin"
    : response.status === 429 || response.status >= 500
      ? "retryable"
      : body.toLowerCase().includes("invalid") ? "needs_relogin" : "fatal";
  throw new SocialApiError(`${prefix}: HTTP ${response.status} ${body.slice(0, 200)}`, kind);
}

export interface NintendoIdTokens {
  /** 哪个 client 换出的令牌：NSO 的 id_token 才能登 coral */
  clientId: string;
  accessToken: string;
  idToken: string;
}

/**
 * session token → 短效 access/id token（每次采集现取，不落库）。
 * 先按 NSO 客户端换（coral 只认 NSO 的 id_token），失败再退回 znma，
 * 这样历史上用家长控制登录留下的 session_token 也能继续用。
 */
export async function nintendoIdTokens(sessionToken: string): Promise<NintendoIdTokens> {
  let lastError: SocialApiError | null = null;
  for (const clientId of [NSO_CLIENT_ID, ZNMA_CLIENT_ID]) {
    const response = await fetch(ACCOUNT_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        session_token: sessionToken,
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer-session-token",
      }).toString(),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      lastError = new SocialApiError(
        `任天堂换取令牌失败（client ${clientId}）: HTTP ${response.status} ${body.slice(0, 200)}`,
        response.status === 401 ? "needs_relogin" : "retryable",
      );
      continue;
    }
    const data = (await response.json()) as { access_token?: string; id_token?: string };
    const idToken = data.id_token ?? data.access_token;
    if (!idToken) continue;
    return { clientId, accessToken: data.access_token ?? idToken, idToken };
  }
  throw lastError ?? new SocialApiError("任天堂没有返回令牌", "needs_relogin");
}

/**
 * 登录页拿到的 session_token_code + PKCE verifier → 长效 session_token（一次性，只做一次）。
 * 默认用 NSO 客户端，这样拿到的令牌可以直接登 coral。
 */
export async function nintendoExchangeSessionToken(
  sessionTokenCode: string,
  codeVerifier: string,
  clientId: string = NSO_CLIENT_ID,
): Promise<string> {
  const response = await fetch(SESSION_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      session_token_code: sessionTokenCode.trim(),
      session_token_code_verifier: codeVerifier.trim(),
    }).toString(),
  });
  if (!response.ok) await fail("任天堂换取 session token 失败", response);
  const data = (await response.json()) as { session_token?: string };
  if (!data.session_token) throw new SocialApiError("任天堂没有返回 session_token", "fatal");
  return data.session_token;
}

interface NintendoAccount {
  id?: string;
  nickname?: string;
  country?: string;
  language?: string;
}

async function fetchAccountUser(accessToken: string): Promise<NintendoAccount> {
  const response = await fetch(ME_URL, {
    headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": USER_AGENT },
  });
  if (!response.ok) await fail("任天堂读取账号失败", response);
  const me = (await response.json()) as NintendoAccount;
  if (!me.id) throw new SocialApiError("任天堂账号缺少 id", "fatal");
  return me;
}

interface CoralUser {
  id?: number;
  nsaId?: string;
  name?: string;
  imageUri?: string;
}

interface CoralResponse<T> {
  status?: number;
  result?: T;
}

/**
 * NSO 后端统一是 POST + {parameter} 包一层，成功要求 status === 0。
 * 2025 年 6 月起请求体必须先经 znca 服务加密、响应回来要先解密。
 */
async function coralPost<T>(
  config: ZncaConfig,
  path: string,
  parameter: unknown,
  accessToken: string | null,
): Promise<T> {
  const url = `${ZNC_URL}${path}`;
  const encrypted = await encryptCoralRequest(config, url, accessToken, JSON.stringify({ parameter }));

  const headers: Record<string, string> = {
    "X-Platform": ZNCA_PLATFORM,
    "X-ProductVersion": ZNCA_VERSION,
    "Content-Type": "application/octet-stream",
    Accept: "application/octet-stream,application/json",
    "Accept-Language": "en-GB",
    "User-Agent": USER_AGENT,
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: encrypted,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) await fail(`任天堂 ${path}`, response);

  const plaintext = await decryptCoralResponse(config, new Uint8Array(await response.arrayBuffer()));
  const data = JSON.parse(plaintext) as CoralResponse<T>;
  if (typeof data.status === "number" && data.status !== 0) {
    throw new SocialApiError(
      `任天堂 ${path} 返回 status ${data.status}`,
      data.status === 9403 || data.status === 9427 ? "fatal" : "retryable",
    );
  }
  if (!data.result) throw new SocialApiError(`任天堂 ${path} 没有返回结果`, "retryable");
  return data.result;
}

interface CoralCredential {
  webApiServerCredential?: { accessToken?: string; expiresIn?: number };
  user?: CoralUser;
}

export interface CoralSession {
  accessToken: string;
  user: CoralUser;
}

/** id_token + f → coral 会话（PlayLog 等接口的鉴权凭据）。 */
export async function coralLogin(
  idToken: string,
  zncaConfig: ZncaConfig,
  naId: string,
  language = "en-GB",
): Promise<CoralSession> {
  const f = await fetchZncaF(zncaConfig, idToken, naId);
  const credential = await coralPost<CoralCredential>(
    zncaConfig,
    "/v4/Account/Login",
    {
      naIdToken: idToken,
      language,
      timestamp: f.timestamp,
      requestId: f.request_id,
      f: f.f,
    },
    null,
  );
  const accessToken = credential.webApiServerCredential?.accessToken;
  if (!accessToken) throw new SocialApiError("任天堂登录没有返回 coral 令牌", "needs_relogin");
  return { accessToken, user: credential.user ?? {} };
}

interface PlayLogGame {
  name?: string;
  imageUri?: string;
  shopUri?: string;
  /** 累计游玩分钟数（官方 App 显示的小时数就是它取整） */
  totalPlayTime?: number;
  /** 首次游玩时间戳，0 表示没玩过 */
  firstPlayedAt?: number;
}

/** 原始 PlayLog：不做任何过滤，诊断「某款游戏为什么没出现」时用。 */
export async function playLogRaw(
  config: ZncaConfig,
  accessToken: string,
  nsaId: string,
): Promise<PlayLogGame[]> {
  return coralPost<PlayLogGame[]>(config, "/v4/User/PlayLog/Show", { nsaId }, accessToken);
}

/** 历史游玩记录：主机本地记录，覆盖所有玩过的游戏（不依赖家长控制）。 */
export async function playLogGames(
  config: ZncaConfig,
  accessToken: string,
  nsaId: string,
): Promise<SocialGame[]> {
  const games = await coralPost<PlayLogGame[]>(
    config,
    "/v4/User/PlayLog/Show",
    { nsaId },
    accessToken,
  );
  return games
    .filter((game) => game.name && (game.totalPlayTime ?? 0) > 0)
    .map((game) => ({
      id: game.shopUri ?? game.name ?? "",
      name: game.name ?? "",
      imageUrl: game.imageUri ?? null,
      bannerUrl: null,
      minutes: Math.round(game.totalPlayTime ?? 0),
      // PlayLog 只给首次游玩时间，没有「最近游玩」，排序交给前端按分钟数
      lastPlayedAt: null,
    }))
    .sort((a, b) => b.minutes - a.minutes);
}

interface StoreTitle {
  titleId?: string;
  titleName?: string;
  platform?: string;
  deviceType?: string;
  imageUrl?: string;
  firstPlayedAt?: string;
  lastPlayedAt?: string;
  totalPlayedDays?: number;
  totalPlayedMinutes?: number;
}

interface StorePlayHistory {
  playHistories?: StoreTitle[];
  recentPlayHistories?: unknown[];
  lastUpdatedAt?: string;
}

interface StoreTokens {
  clientId: string;
  accessToken: string;
  idToken: string;
}

/** session_token → Store 客户端（My Nintendo）的短效令牌。 */
export async function storeTokens(sessionToken: string): Promise<StoreTokens> {
  const response = await fetch(ACCOUNT_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: STORE_CLIENT_ID,
      session_token: sessionToken,
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer-session-token",
    }).toString(),
  });
  if (!response.ok) await fail("任天堂换取 Store 令牌失败", response);
  const data = (await response.json()) as { access_token?: string; id_token?: string };
  const accessToken = data.access_token ?? data.id_token;
  if (!accessToken) throw new SocialApiError("任天堂 Store 没有返回令牌", "retryable");
  return { clientId: STORE_CLIENT_ID, accessToken, idToken: data.id_token ?? accessToken };
}

/** 读 Play Activity 全量历史；网关认不出 access_token 时会接受 id_token，故重试一次。 */
async function fetchStoreHistory(tokens: StoreTokens, locale: string): Promise<StorePlayHistory> {
  const attempt = async (bearer: string): Promise<StorePlayHistory> => {
    const response = await fetch(`${STORE_APP_URL}/api/v2.0/users/me/play_histories`, {
      headers: {
        Authorization: `Bearer ${bearer}`,
        // 缺这个头网关直接 400，且没有默认值
        "Gentry-Locale": locale,
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) await fail("任天堂读取 Store 游玩记录失败", response);
    return (await response.json()) as StorePlayHistory;
  };

  try {
    return await attempt(tokens.accessToken);
  } catch (error) {
    if (tokens.idToken === tokens.accessToken) throw error;
    return attempt(tokens.idToken);
  }
}

/**
 * 全量历史游玩记录（Nintendo Store App 的 Play Activity）。
 * 同一款游戏在多个平台出现时按标题合并分钟数：页面要的是「这款游戏一共玩了多久」。
 */
export async function storePlayHistories(
  sessionToken: string,
  locale: string = STORE_DEFAULT_LOCALE,
): Promise<StorePlayHistory> {
  const tokens = await storeTokens(sessionToken);
  return fetchStoreHistory(tokens, locale);
}

export async function storePlayGames(
  sessionToken: string,
  locale: string = STORE_DEFAULT_LOCALE,
): Promise<SocialGame[]> {
  const history = await storePlayHistories(sessionToken, locale);
  const merged = new Map<string, { title: StoreTitle; minutes: number; lastPlayedAt: string | null }>();

  for (const title of history.playHistories ?? []) {
    const name = title.titleName?.trim();
    const minutes = Math.round(title.totalPlayedMinutes ?? 0);
    if (!name || minutes <= 0) continue;
    const key = name.toLowerCase();
    const existing = merged.get(key);
    if (existing) {
      existing.minutes += minutes;
      if ((title.lastPlayedAt ?? "") > (existing.lastPlayedAt ?? "")) {
        existing.lastPlayedAt = title.lastPlayedAt ?? existing.lastPlayedAt;
      }
      continue;
    }
    merged.set(key, { title, minutes, lastPlayedAt: title.lastPlayedAt ?? null });
  }

  return [...merged.entries()]
    .map(([key, entry]) => ({
      id: entry.title.titleId ? `${entry.title.titleId}-${key}` : key,
      name: entry.title.titleName?.trim() ?? key,
      imageUrl: entry.title.imageUrl || null,
      bannerUrl: null,
      minutes: entry.minutes,
      lastPlayedAt: entry.lastPlayedAt,
    }))
    .sort((a, b) => b.minutes - a.minutes);
}

async function fetchCoralUser(config: ZncaConfig, accessToken: string): Promise<CoralUser | null> {
  try {
    const self = await coralPost<CoralUser>(config, "/v4/User/ShowSelf", {}, accessToken);
    if (!self.id) return self;
    return await coralPost<CoralUser>(config, "/v3/User/Show", { id: self.id }, accessToken);
  } catch {
    // 头像拿不到不影响时长数据，静默降级
    return null;
  }
}

/** 任天堂可能存在的两种 session token：客户端不同，能做的事也不同。 */
export interface NintendoSessions {
  /** NSO 客户端（71b963c1b7b6d119）签发：coral 登录、PlayLog 与头像用 */
  nsoSessionToken?: string;
  /** Nintendo Store 客户端（5c38e31cd085304b）签发：Play Activity 全量历史用 */
  storeSessionToken?: string;
}

export async function nintendoSnapshot(
  sessions: NintendoSessions,
  zncaConfig: ZncaConfig,
): Promise<SocialSnapshot> {
  if (!sessions.nsoSessionToken && !sessions.storeSessionToken) {
    throw new SocialApiError("任天堂还没绑定", "needs_relogin");
  }

  // 账号资料：两种客户端的 access_token 都能读 accounts /users/me
  const nsoTokens = sessions.nsoSessionToken
    ? await nintendoIdTokens(sessions.nsoSessionToken)
    : null;
  const accountTokens = nsoTokens ?? (await storeTokens(sessions.storeSessionToken!));
  const account = await fetchAccountUser(accountTokens.accessToken);
  const locale = account.language ?? STORE_DEFAULT_LOCALE;

  // coral 会话（登录取头像，也是 PlayLog 兜底的前提）。coral 只认 NSO 的 id_token。
  let coralSession: CoralSession | null = null;
  if (nsoTokens) {
    try {
      coralSession = await coralLogin(nsoTokens.idToken, zncaConfig, account.id ?? "", locale);
    } catch {
      coralSession = null;
    }
  }

  // 首选：Store App 的全量历史（含 Switch 1/2、3DS、Wii U）
  let games: SocialGame[] | null = null;
  if (sessions.storeSessionToken) {
    try {
      games = await storePlayGames(sessions.storeSessionToken, locale);
    } catch {
      games = null;
    }
  }

  // 兜底：NSO PlayLog（只保留最近 20 款）
  if ((!games || games.length === 0) && coralSession) {
    const nsaId = coralSession.user.nsaId;
    if (nsaId) {
      games = await playLogGames(zncaConfig, coralSession.accessToken, nsaId);
    }
  }

  if (!games) throw new SocialApiError("读不到任天堂游玩记录", "retryable");

  let coralUser: CoralUser | null = null;
  if (coralSession) {
    coralUser = await fetchCoralUser(zncaConfig, coralSession.accessToken);
  }

  const totalMinutes = games.reduce((sum, game) => sum + game.minutes, 0);

  return {
    platform: "nintendo",
    profile: {
      name: account.nickname ?? coralUser?.name ?? "Nintendo",
      avatarUrl: coralUser?.imageUri ?? null,
    },
    games,
    totalMinutes,
    gameCount: games.length,
    generatedAt: new Date().toISOString(),
  };
}

/** 只读诊断：绑定后如果快照是空的，用它看每一步到底返回了什么（不下发任何凭证）。 */
export interface NintendoDiagnostics {
  /** 哪个 client 换到了令牌：NSO 的才能登 coral */
  clientId: string;
  naId: string | null;
  nickname: string | null;
  coral: { ok: boolean; nsaId?: string; error?: string };
  playLog: { count: number; totalMinutes: number; sample: string[]; raw: string[] };
  /** Nintendo Store App 的全量 Play Activity（首选数据源） */
  store: {
    ok: boolean;
    count: number;
    totalMinutes: number;
    sample: string[];
    /** 原始条目（未合并）：name | platform | minutes，用来核对有没有重复计数 */
    raw: string[];
    error?: string;
  };
  /** id_token 的声明（不含令牌本身），用于确认换出来的令牌对不对 */
  idTokenClaims: { aud: string | null; iss: string | null; exp: number | null; sub: string | null };
  /** 把 f 服务的几种请求形态都打一遍的结果 */
  zncaProbes: ZncaProbe[];
}

/** 读 id_token 的 payload（base64url），只取非敏感的声明。 */
function readIdTokenClaims(idToken: string): NintendoDiagnostics["idTokenClaims"] {
  const empty = { aud: null, iss: null, exp: null, sub: null };
  const payload = idToken.split(".")[1];
  if (!payload) return empty;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4))) as {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      sub?: string;
    };
    return {
      aud: Array.isArray(json.aud) ? json.aud.join(" ") : json.aud ?? null,
      iss: json.iss ?? null,
      exp: json.exp ?? null,
      sub: json.sub ?? null,
    };
  } catch {
    return empty;
  }
}

export async function nintendoDiagnostics(
  sessions: NintendoSessions,
  zncaConfig: ZncaConfig,
): Promise<NintendoDiagnostics> {
  const nsoTokens = sessions.nsoSessionToken
    ? await nintendoIdTokens(sessions.nsoSessionToken)
    : null;
  const tokens = nsoTokens ?? (await storeTokens(sessions.storeSessionToken!));
  const account = await fetchAccountUser(tokens.accessToken);
  const result: NintendoDiagnostics = {
    clientId: tokens.clientId,
    naId: account.id ?? null,
    nickname: account.nickname ?? null,
    coral: { ok: false },
    playLog: { count: 0, totalMinutes: 0, sample: [], raw: [] },
    store: { ok: false, count: 0, totalMinutes: 0, sample: [], raw: [] },
    idTokenClaims: readIdTokenClaims(tokens.idToken),
    zncaProbes: await probeZnca(zncaConfig),
  };

  try {
    if (!sessions.storeSessionToken) {
      throw new SocialApiError("没有 Store 客户端 token：全量历史读不到，只能给最近 20 款", "fatal");
    }
    const storeGames = await storePlayGames(sessions.storeSessionToken, account.language ?? STORE_DEFAULT_LOCALE);
    const history = await storePlayHistories(
      sessions.storeSessionToken,
      account.language ?? STORE_DEFAULT_LOCALE,
    );
    result.store = {
      ok: true,
      count: storeGames.length,
      totalMinutes: storeGames.reduce((sum, game) => sum + game.minutes, 0),
      sample: storeGames.slice(0, 5).map((game) => `${game.name} ${game.minutes}m`),
      raw: (history.playHistories ?? []).map(
        (t) => `${t.titleName ?? "(无标题)"} | ${t.platform ?? t.deviceType ?? "-"} | ${t.totalPlayedMinutes ?? 0}`,
      ),
    };
  } catch (error) {
    result.store = {
      ok: false,
      count: 0,
      totalMinutes: 0,
      sample: [],
      raw: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    if (!nsoTokens) throw new SocialApiError("没有 NSO 客户端 token，coral 无法登录", "fatal");
    const session = await coralLogin(
      nsoTokens.idToken,
      zncaConfig,
      account.id ?? "",
      account.language ?? "en-GB",
    );
    result.coral = { ok: true, nsaId: session.user.nsaId };
    if (session.user.nsaId) {
      const games = await playLogGames(zncaConfig, session.accessToken, session.user.nsaId);
      const raw = await playLogRaw(zncaConfig, session.accessToken, session.user.nsaId);
      result.playLog = {
        count: games.length,
        totalMinutes: games.reduce((sum, game) => sum + game.minutes, 0),
        sample: games.slice(0, 5).map((game) => `${game.name} ${game.minutes}m`),
        raw: raw.map(
          (game) =>
            `${game.name ?? "(无标题)"} | play=${game.totalPlayTime ?? 0} | first=${game.firstPlayedAt ?? 0}`,
        ),
      };
    }
  } catch (error) {
    result.coral = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  return result;
}

export const NINTENDO_CLIENT_IDS = { nso: NSO_CLIENT_ID, znma: ZNMA_CLIENT_ID } as const;