import { decryptJson, encryptJson } from "./crypto.js";
import {
  deleteCredential,
  readCredential,
  readSnapshot,
  writeCredential,
  writeSnapshot,
  writeStatus,
} from "./db.js";
import { SocialApiError, psnLoginWithNpsso, psnRefresh, psnSnapshot } from "./psn.js";
import { ensureSchema } from "./schema.js";
import { nintendoSnapshot } from "./nintendo.js";
import type { ZncaConfig } from "./znca.js";
import type { Env, Platform, PlatformState, PlatformStatus, PsnTokens } from "./types.js";

export const PLATFORMS: Platform[] = ["psn", "nintendo"];

/** znca 服务与 OAuth 客户端配置：默认用公共实例，自行部署时用环境变量覆盖。 */
export function zncaConfig(env: Env): ZncaConfig {
  return {
    url: env.ZNCA_API_URL,
    authUrl: env.ZNCA_AUTH_URL,
    clientId: env.ZNCA_AUTH_CLIENT_ID,
    apiKey: env.ZNCA_API_KEY,
  };
}

interface NintendoCredential {
  /** NSO 客户端的 session token（coral 登录、头像、PlayLog 兜底） */
  sessionToken?: string;
  /** Nintendo Store 客户端的 session token（Play Activity 全量历史） */
  storeSessionToken?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function encryptionKey(env: Env): string {
  if (!env.TOKEN_ENC_KEY) {
    throw new Error("缺少 TOKEN_ENC_KEY：32 字节随机值的 base64，用 wrangler secret put 设置");
  }
  return env.TOKEN_ENC_KEY;
}

async function savePsnTokens(env: Env, tokens: PsnTokens): Promise<void> {
  const payload = await encryptJson(encryptionKey(env), tokens);
  await writeCredential(env.SOCIAL_DB, "psn", payload.ciphertext, payload.iv);
}

async function recordStatus(
  env: Env,
  platform: Platform,
  state: PlatformState,
  lastError: string | null,
): Promise<PlatformStatus> {
  const previous = await readSnapshot(env.SOCIAL_DB, platform);
  const status: PlatformStatus = {
    platform,
    state,
    lastAttemptAt: nowIso(),
    lastSuccessAt: state === "ok" ? nowIso() : (previous?.generatedAt ?? null),
    lastError,
  };
  await writeStatus(env.SOCIAL_DB, status);
  return status;
}

/** 用 NPSSO 换一次 PSN 令牌并落库，同时立刻采集一次。 */
export async function linkPsn(env: Env, npsso: string): Promise<PlatformStatus> {
  const tokens = await psnLoginWithNpsso(npsso.trim());
  await savePsnTokens(env, tokens);
  return collect(env, "psn");
}

/**
 * 任天堂的 session_token 有效期很长，直接落库，access_token 每次现取。
 * 两种客户端分别签一种 token：NSO 的管头像/PlayLog，Store 的管全量历史。
 * 只传其中一个时，另一个沿用库里已有的值。
 */
export async function linkNintendo(
  env: Env,
  input: { sessionToken?: string; storeSessionToken?: string },
): Promise<PlatformStatus> {
  const existing = await readCredential(env.SOCIAL_DB, "nintendo");
  let stored: NintendoCredential = {};
  if (existing) {
    try {
      stored = await decryptJson<NintendoCredential>(encryptionKey(env), existing);
    } catch {
      stored = {};
    }
  }
  const credential: NintendoCredential = {
    sessionToken: input.sessionToken?.trim() || stored.sessionToken,
    storeSessionToken: input.storeSessionToken?.trim() || stored.storeSessionToken,
  };
  if (!credential.sessionToken && !credential.storeSessionToken) {
    throw new SocialApiError("任天堂缺少 session token", "needs_relogin");
  }
  const payload = await encryptJson(encryptionKey(env), credential);
  await writeCredential(env.SOCIAL_DB, "nintendo", payload.ciphertext, payload.iv);
  return collect(env, "nintendo");
}

export async function unlink(env: Env, platform: Platform): Promise<PlatformStatus> {
  await deleteCredential(env.SOCIAL_DB, platform);
  return recordStatus(env, platform, "unlinked", null);
}

/**
 * 采集一个平台。失败时**保留上一份快照**，只把状态标记成 needs_relogin / error：
 * 网络抖动或限流不该让页面变成空白。
 */
/** 诊断用：读出 PSN 凭据并刷新一次 access_token。 */
export async function psnAccessToken(env: Env): Promise<string> {
  const credential = await readCredential(env.SOCIAL_DB, "psn");
  if (!credential || !env.TOKEN_ENC_KEY) throw new SocialApiError("PSN 未绑定或缺少 TOKEN_ENC_KEY", "fatal");
  const stored = await decryptJson<{ refreshToken?: string }>(env.TOKEN_ENC_KEY, {
    ciphertext: credential.ciphertext,
    iv: credential.iv,
  });
  if (!stored?.refreshToken) throw new SocialApiError("PSN 凭据缺少 refresh_token", "fatal");
  const tokens = await psnRefresh(stored.refreshToken);
  return tokens.accessToken;
}

export async function collect(env: Env, platform: Platform): Promise<PlatformStatus> {
  await ensureSchema(env.SOCIAL_DB);
  const row = await readCredential(env.SOCIAL_DB, platform);
  if (!row) {
    return recordStatus(env, platform, "unlinked", null);
  }

  try {
    if (platform === "psn") {
      const stored = await decryptJson<PsnTokens>(encryptionKey(env), row);
      // 刷新令牌会轮换：每次采集都用 refresh_token 换一对新的并写回
      const tokens = await psnRefresh(stored.refreshToken);
      await savePsnTokens(env, tokens);
      const snapshot = await psnSnapshot(tokens.accessToken);
      await writeSnapshot(env.SOCIAL_DB, snapshot);
    } else {
      const stored = await decryptJson<NintendoCredential>(encryptionKey(env), row);
      const snapshot = await nintendoSnapshot(
        { nsoSessionToken: stored.sessionToken, storeSessionToken: stored.storeSessionToken },
        zncaConfig(env),
      );
      await writeSnapshot(env.SOCIAL_DB, snapshot);
    }
    return recordStatus(env, platform, "ok", null);
  } catch (error) {
    const kind = error instanceof SocialApiError ? error.kind : "retryable";
    const message = error instanceof Error ? error.message : String(error);
    const state: PlatformState = kind === "needs_relogin" ? "needs_relogin" : "error";
    return recordStatus(env, platform, state, message.slice(0, 300));
  }
}

export async function collectAll(env: Env): Promise<PlatformStatus[]> {
  const results: PlatformStatus[] = [];
  for (const platform of PLATFORMS) {
    results.push(await collect(env, platform));
  }
  return results;
}
