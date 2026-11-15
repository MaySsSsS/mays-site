import { SocialApiError } from "./psn.js";

/**
 * NSO 客户端完整性校验（f 参数）与请求加解密。
 *
 * 2025 年 6 月起任天堂给 NSO App 的往来数据加了密：调 coral 之前要先把请求体
 * 交给 f-generation 服务加密，回来的响应也要先解密。这三件事（生成 f、加密请求、
 * 解密响应）都只能由跑着官方 App 原生代码的服务完成，社区标准实现是 nxapi 的
 * znca 服务，我们用它提供的公开实例。
 *
 * 该服务要求 OAuth 2 客户端认证：用 client_credentials 换一个 20 分钟有效的
 * Bearer 令牌（public 客户端，不需要客户端密钥），再带着它调用三个接口。
 */
export const ZNCA_DEFAULT_URL = "https://nxapi-znca-api.fancy.org.uk/api/znca";
export const ZNCA_AUTH_DEFAULT_URL = "https://nxapi-auth.fancy.org.uk";
/** 我们注册的 public 客户端（scopes: ca:gf ca:er ca:dr） */
export const ZNCA_DEFAULT_CLIENT_ID = "9VRDw-ME5hNrF8lkLJePVA";
const ZNCA_SCOPE = "ca:gf ca:er ca:dr";
const USER_AGENT = "mays-site/1.0 (+https://linkmays.com)";
/** 与我们声明的 NSO 客户端版本配对；nxapi 用它挑选后端 worker */
const ZNCA_VERSION = "3.6.0";
const ZNCA_PLATFORM = "Android";
/** nxapi 的接口兼容标记（NXAPI_ZNCA_API_COMPATIBILITY_VERSION） */
const ZNCA_CLIENT_VERSION = "d8fAZDPzwimzQ7c6";
/** 令牌提前一分钟续期，避免临界过期 */
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

export interface ZncaConfig {
  /** 覆盖默认服务地址（自建时用） */
  url?: string;
  /** nxapi-auth 地址，默认公共服 */
  authUrl?: string;
  /** OAuth 客户端 id，默认我们注册的那个 public 客户端 */
  clientId?: string;
  /** 直接给一个现成令牌时使用，跳过 client_credentials */
  apiKey?: string;
}

export interface ZncaF {
  f: string;
  timestamp: number;
  request_id: string;
}

interface CachedToken {
  clientId: string;
  token: string;
  expiresAt: number;
}

let tokenCache: CachedToken | null = null;

function apiBase(config: ZncaConfig): string {
  return (config.url ?? ZNCA_DEFAULT_URL).replace(/\/$/, "");
}

function authBase(config: ZncaConfig): string {
  return (config.authUrl ?? ZNCA_AUTH_DEFAULT_URL).replace(/\/$/, "");
}

/** 三个 znca 端点都要带这套版本头，否则会拿到 406 unsupported_version。 */
function zncaHeaders(authToken: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: `Bearer ${authToken}`,
    "User-Agent": USER_AGENT,
    "X-znca-Client-Version": ZNCA_CLIENT_VERSION,
    "X-znca-Platform": ZNCA_PLATFORM,
    "X-znca-Version": ZNCA_VERSION,
  };
}

function classify(status: number): "needs_relogin" | "retryable" | "fatal" {
  if (status === 401 || status === 403) return "needs_relogin";
  if (status === 429 || status >= 500) return "retryable";
  return "fatal";
}

/** 用 client_credentials 换访问令牌，进程内缓存到快过期为止。 */
async function accessToken(config: ZncaConfig): Promise<string> {
  if (config.apiKey) return config.apiKey;

  const clientId = config.clientId ?? ZNCA_DEFAULT_CLIENT_ID;
  if (tokenCache && tokenCache.clientId === clientId && tokenCache.expiresAt > Date.now() + TOKEN_REFRESH_MARGIN_MS) {
    return tokenCache.token;
  }

  const response = await fetch(`${authBase(config)}/api/oauth/token`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      scope: ZNCA_SCOPE,
    }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new SocialApiError(
      `nxapi-auth 换取访问令牌失败: HTTP ${response.status} ${body.slice(0, 200)}`,
      classify(response.status),
    );
  }

  const data = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new SocialApiError("nxapi-auth 没有返回 access_token", "fatal");

  const ttlMs = Math.max((data.expires_in ?? 1200) * 1000, 60_000);
  tokenCache = { clientId, token: data.access_token, expiresAt: Date.now() + ttlMs };
  return data.access_token;
}

/** 令牌被提前吊销时清缓存重试一次。 */
async function zncaPost<T>(config: ZncaConfig, path: string, body: unknown): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await accessToken(config);
    const response = await fetch(`${apiBase(config)}${path}`, {
      method: "POST",
      headers: zncaHeaders(token),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 401 && attempt === 0) {
      tokenCache = null;
      continue;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new SocialApiError(
        `znca 服务 ${path} 失败: HTTP ${response.status} ${text.slice(0, 200)}`,
        classify(response.status),
      );
    }
    return (await response.json()) as T;
  }
  throw new SocialApiError(`znca 服务 ${path} 鉴权失败`, "retryable");
}

function base64ToBytes(value: string): Uint8Array {
  if (typeof value !== "string") {
    throw new SocialApiError(
      `期望 base64 字符串，实际是 ${typeof value}：${JSON.stringify(value).slice(0, 80)}`,
      "fatal",
    );
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new SocialApiError(
      `base64 解码失败：长度 ${value.length}，片段 ${JSON.stringify(value.slice(0, 40))}`,
      "fatal",
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** 用 Nintendo Account 的 id_token 换一次性的 `f` 参数（约 15 分钟有效）。 */
export async function fetchZncaF(
  config: ZncaConfig,
  idToken: string,
  naId: string,
): Promise<ZncaF> {
  const data = await zncaPost<{ f?: string; timestamp?: number; request_id?: string }>(
    config,
    "/f",
    // hash_method "1" = Coral（Account/Login 那条链路）
    { hash_method: "1", token: idToken, na_id: naId },
  );
  if (!data.f || !data.timestamp || !data.request_id) {
    throw new SocialApiError("f 参数响应缺少 f/timestamp/request_id", "retryable");
  }
  return { f: data.f, timestamp: data.timestamp, request_id: data.request_id };
}

/**
 * 加密一个 coral 请求体。`url` 是 coral 端点的完整地址，`token` 是该请求会带的
 * Bearer 令牌（Account/Login 没有鉴权头，传 null）。
 */
export async function encryptCoralRequest(
  config: ZncaConfig,
  url: string,
  token: string | null,
  data: string,
): Promise<Uint8Array> {
  const result = await zncaPost<{ data?: string }>(config, "/encrypt-request", { url, token, data });
  if (!result.data) throw new SocialApiError("加密请求没有返回数据", "retryable");
  // 服务在请求未真正加密时会直接把明文回传，这里兼容两种情况
  if (result.data.trimStart().startsWith("{")) return new TextEncoder().encode(result.data);
  return base64ToBytes(result.data);
}

/** 解密一个 coral 响应体（二进制），返回明文 JSON 字符串。 */
export async function decryptCoralResponse(
  config: ZncaConfig,
  data: Uint8Array,
): Promise<string> {
  const result = await zncaPost<{ data?: string }>(config, "/decrypt-response", {
    data: bytesToBase64(data),
  });
  if (!result.data) throw new SocialApiError("解密响应没有返回数据", "retryable");
  // coral 有时直接回明文：此时服务把明文原样放在 data 里
  if (result.data.trimStart().startsWith("{")) return result.data;
  return new TextDecoder().decode(base64ToBytes(result.data));
}

export interface ZncaProbe {
  variant: string;
  status: number;
  body: string;
}

/**
 * 只读诊断：确认令牌能拿到、三个接口都通。不返回令牌本身，只返回状态码与响应片段。
 */
export async function probeZnca(config: ZncaConfig): Promise<ZncaProbe[]> {
  const results: ZncaProbe[] = [];
  const record = async (variant: string, run: () => Promise<{ status: number; body: string }>) => {
    try {
      results.push({ variant, ...(await run()) });
    } catch (error) {
      results.push({ variant, status: 0, body: error instanceof Error ? error.message : String(error) });
    }
  };

  await record("oauth token", async () => {
    try {
      await accessToken(config);
      return { status: 200, body: "已获取访问令牌" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.match(/HTTP (\d{3})/);
      return { status: status ? Number(status[1]) : 0, body: message.slice(0, 200) };
    }
  });

  await record("encrypt-request 空请求", async () => {
    const token = await accessToken(config);
    const response = await fetch(`${apiBase(config)}/encrypt-request`, {
      method: "POST",
      headers: zncaHeaders(token),
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: (await response.text()).slice(0, 200) };
  });

  await record("decrypt-response 空请求", async () => {
    const token = await accessToken(config);
    const response = await fetch(`${apiBase(config)}/decrypt-response`, {
      method: "POST",
      headers: zncaHeaders(token),
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: (await response.text()).slice(0, 200) };
  });

  return results;
}