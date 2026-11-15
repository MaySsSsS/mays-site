import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("social-api 用 D1 存加密凭证与快照", () => {
  const index = read("workers/social-api/src/index.ts");
  const schema = read("workers/social-api/schema.sql");
  const toml = read("workers/social-api/wrangler.toml");

  assert.ok(schema.includes("CREATE TABLE IF NOT EXISTS credentials"), "缺少 credentials 表");
  assert.ok(schema.includes("CREATE TABLE IF NOT EXISTS snapshots"), "缺少 snapshots 表");
  assert.match(schema, /ciphertext TEXT NOT NULL/);
  assert.ok(toml.includes('binding = "SOCIAL_DB"'), "wrangler.toml 缺少 D1 绑定");
  assert.match(index, /readSnapshot\(env\.SOCIAL_DB/, "快照要从 D1 读");
});

test("管理接口必须校验 ADMIN_TOKEN", () => {
  const index = read("workers/social-api/src/index.ts");
  assert.ok(index.includes("Bearer ${token}"), "缺少 Bearer 校验");
  const linkBlocks = index.split("isAdmin(env, request)").length - 1;
  assert.ok(linkBlocks >= 3, "写接口（link/collect/delete）都要鉴权");
});

test("凭证只以密文入库，使用 AES-GCM", () => {
  const crypto = read("workers/social-api/src/crypto.ts");
  const collect = read("workers/social-api/src/collect.ts");
  assert.ok(crypto.includes('"AES-GCM"'), "需要用 AES-GCM");
  assert.ok(crypto.includes("crypto.getRandomValues"), "每次加密要有随机 IV");
  assert.ok(collect.includes("encryptJson"), "入库前必须加密");
  assert.match(collect, /writeCredential\(env\.SOCIAL_DB, "nintendo", payload\.ciphertext/, "任天堂凭证入库必须用密文");
  assert.match(collect, /writeCredential\(env\.SOCIAL_DB, "psn", payload\.ciphertext/, "PSN 凭证入库必须用密文");
});

test("PSN 时长取自 playDuration，任天堂取自 NSO PlayLog", () => {
  const psn = read("workers/social-api/src/psn.ts");
  const nintendo = read("workers/social-api/src/nintendo.ts");
  const znca = read("workers/social-api/src/znca.ts");
  const parse = read("workers/social-api/src/parse.ts");
  assert.ok(psn.includes("gamelist/v2/users/me/titles"), "PSN 游戏列表端点");
  assert.ok(psn.includes("playDuration"), "PSN 用 playDuration 算时长");
  assert.ok(nintendo.includes("/v4/User/PlayLog/Show"), "任天堂历史数据保留 NSO PlayLog 作为兜底");
  assert.ok(nintendo.includes("app-api.znej.nintendo.com"), "全量历史走 Nintendo Store 的 Play Activity 接口");
  assert.ok(nintendo.includes("/api/v2.0/users/me/play_histories"), "Store 游玩记录端点");
  assert.ok(nintendo.includes("Gentry-Locale"), "Store 接口必须带 Gentry-Locale，缺了直接 400");
  assert.ok(nintendo.includes("5c38e31cd085304b"), "Store 客户端 id 与 NSO 不同");
  assert.ok(nintendo.includes("api-lp1.znc.srv.nintendo.net"), "任天堂后端是 coral（api-lp1.znc）");
  assert.ok(nintendo.includes("totalPlayTime"), "PlayLog 用 totalPlayTime 累计分钟");
  assert.ok(znca.includes("hash_method"), "登录 NSO 需要 f 参数（hash_method）");
  assert.ok(znca.includes("client_credentials"), "znca 服务要用 OAuth client_credentials 换令牌");
  assert.ok(znca.includes("api/oauth/token"), "令牌从 nxapi-auth 的 token 端点换");
  assert.ok(znca.includes("/encrypt-request"), "请求体要走 znca 加密接口");
  assert.ok(znca.includes("/decrypt-response"), "响应要走 znca 解密接口");
  assert.ok(nintendo.includes("encryptCoralRequest"), "coral 请求必须加密后再发");
  assert.ok(nintendo.includes("decryptCoralResponse"), "coral 响应必须解密后再解析");
  assert.ok(read("workers/social-api/src/collect.ts").includes("ZNCA_API_URL"), "znca 服务地址要可配置");
  assert.ok(!nintendo.includes("X-Moon"), "不能再用家长控制接口");
  assert.ok(!parse.includes("Moon"), "parse 里不要残留 moon 聚合");
});

test("采集失败保留旧快照，只改状态", () => {
  const collect = read("workers/social-api/src/collect.ts");
  assert.ok(collect.includes("needs_relogin"), "要区分 needs_relogin");
  assert.ok(collect.includes("retryable"), "网络/限流不该要求重新登录");
  assert.ok(!/catch[\s\S]{0,300}writeSnapshot\(env\.SOCIAL_DB, \{\s*\.\.\./.test(collect), "失败时不能写入空快照");
});

test("PSN 资料按 JWT 里的 account_id 取，不用 /users/me", () => {
  const psn = read("workers/social-api/src/psn.ts");
  assert.ok(psn.includes("account_id"), "从 access_token 里解 account_id");
  assert.ok(psn.includes("/userProfile/v1/internal/users/${accountId}/profiles"), "资料路径必须带 accountId");
  assert.ok(!psn.includes('internal/users/me/profiles"'), "不要再请求 /users/me/profiles（会 400）");
});

test("表结构自愈创建，不依赖外部迁移步骤", () => {
  const schema = read("workers/social-api/src/schema.ts");
  const index = read("workers/social-api/src/index.ts");
  assert.ok(schema.includes("CREATE TABLE IF NOT EXISTS snapshots"));
  assert.ok(schema.includes("ready = null"), "建表失败要能重试");
  assert.match(index, /await ensureSchema\(env\.SOCIAL_DB\)/, "请求入口要先建表");
});

test("定时采集已配置 cron", () => {
  const toml = read("workers/social-api/wrangler.toml");
  assert.match(toml, /\[triggers\][\s\S]*crons = \[/);
});

test("绑定走本地 CLI，站点里没有绑定页", () => {
  assert.equal(existsSync(new URL("../app/games/link", import.meta.url)), false, "不能有 /games/link 页面");
  const script = read("scripts/link-account.mjs");
  assert.ok(script.includes("session_token_code_challenge_method"), "任天堂要走 PKCE");
  assert.ok(script.includes('"S256"'), "PKCE 用 S256");
  assert.ok(script.includes("71b963c1b7b6d119"), "任天堂登录要用 NSO 客户端（coral/头像只认它）");
  assert.ok(script.includes("5c38e31cd085304b"), "全量历史要再登一次 Store 客户端");
  assert.ok(script.includes("storeSessionTokenCode"), "Store 客户端的回调要单独提交");
  assert.ok(script.includes("npf${clientId}://auth"), "回调 scheme 由客户端 id 决定（npf<client>://auth）");
  assert.ok(!script.includes("moonDailySummary"), "不要再要家长控制 scope");
  assert.match(script, /stateMatch\[1\] !== state/, "回调必须校验 state");
  assert.ok(script.includes("process.env.ADMIN_TOKEN"), "令牌只从环境变量读");
  assert.ok(!script.includes("ghp_"), "脚本里不能写死任何真实令牌");
  assert.ok(!read("lib/social-api.ts").includes("/api/link/"), "前端只保留只读接口");
});
