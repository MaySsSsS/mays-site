import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const PLATFORM_PAGES = [
  "app/games/steam/page.tsx",
  "app/games/steam/library/page.tsx",
  "app/games/nintendoswitch/page.tsx",
  "app/games/playstation/page.tsx"
];

test("平台页只保留传送门与主站入口，不出现照片/工具页链接", () => {
  for (const page of PLATFORM_PAGES) {
    const source = read(page);
    assert.ok(!source.includes('"/photos"'), `${page} 不应链接 /photos`);
    assert.ok(!source.includes('"/tools"'), `${page} 不应链接 /tools`);
  }
});

test("平台外壳的账号入口指向 /games 与 /", () => {
  for (const shell of [
    "components/game/SteamShell.tsx",
    "components/game/NintendoShell.tsx",
    "components/game/PlayStationShell.tsx"
  ]) {
    assert.ok(read(shell).includes("PlatformAvatar"), `${shell} 需要渲染 PlatformAvatar`);
  }

  const avatar = read("components/game/PlatformAvatar.tsx");
  assert.ok(avatar.includes('href="/games"'), "账号菜单需要返回传送门入口");
  assert.ok(avatar.includes('href="/"'), "账号菜单需要返回主站入口");
});

test("传送门列出三个平台且 /game 路由已被移除", () => {
  const platforms = read("lib/platforms.ts");
  assert.ok(platforms.includes('href: "/games/steam"'));
  assert.ok(platforms.includes('href: "/games/nintendoswitch"'));
  assert.ok(platforms.includes('href: "/games/playstation"'));

  const portal = read("components/game/PlatformPortal.tsx");
  assert.ok(!portal.includes('href="/game"'), "旧的 /game 入口必须移除");
});

test("两个演示平台页改为读取 social-api 的真实快照", () => {
  for (const [file, platform] of [
    ["components/game/NintendoHome.tsx", '"nintendo"'],
    ["components/game/PlayStationHome.tsx", '"psn"']
  ]) {
    const source = read(file);
    assert.ok(source.includes("useSocialSnapshot"), `${file} 需要读取 social-api 快照`);
    assert.ok(source.includes(platform), `${file} 需要声明平台为 ${platform}`);
    assert.ok(!source.includes("demo-games"), `${file} 不应再引用演示数据`);
  }

  const client = read("lib/social-client.ts");
  assert.ok(client.includes("fetchSocialSnapshot"), "客户端需要调用快照接口");
  assert.ok(client.includes("cache"), "同一平台的快照请求需要去重");
});

test("主界面复刻不渲染说明性标题、统计与提示文案", () => {
  const banned = ["游戏墙", "游戏库", "演示数据", "未接入", "<h1", "<h2"];

  for (const file of ["components/game/NintendoHome.tsx", "components/game/PlayStationHome.tsx"]) {
    const source = read(file);

    for (const word of banned) {
      assert.ok(!source.includes(word), `${file} 不应出现「${word}」`);
    }
  }
});

test("主界面保留游戏机本体结构：图标行与选中态", () => {
  const nintendo = read("components/game/NintendoHome.tsx");
  assert.ok(nintendo.includes("styles.dock"), "Switch 主界面需要底部系统图标栏");
  assert.ok(!nintendo.includes("keycap"), "Switch 主界面不要保留无法实现的键位提示");
  assert.ok(nintendo.includes("tileActive"), "Switch 主界面需要选中态");
  assert.ok(nintendo.includes("styles.info"), "Switch 主界面需要选中游戏的浮层信息");
  assert.ok(nintendo.includes("styles.tileName"), "选中游戏的名字要显示在图标上方");

  const nintendoCss = read("styles/game/nintendoHome.module.css");
  assert.ok(
    nintendoCss.includes(".tileActive::after"),
    "选中态要用图标之外的彩色描边（与底部工具栏一致）",
  );
  assert.ok(
    nintendoCss.includes("inset: -6px"),
    "描边要在图标边框之外，不能靠缩小图标腾位置",
  );
  assert.ok(
    /\.tileName\s*\{[^}]*bottom:\s*calc\(100%/.test(nintendoCss),
    "游戏名字要定位在图标正上方",
  );  assert.ok(
    /\.shelf\s*\{[^}]*--tile:/.test(nintendoCss),
    "图标行要定义共用尺寸变量，骨架与真实图标一致",
  );
  assert.ok(
    /\.emptySlot\s*\{[^}]*width:\s*var\(--tile\)/.test(nintendoCss),
    "骨架占位要和真实图标同尺寸",
  );


  const playstation = read("components/game/PlayStationHome.tsx");
  assert.ok(playstation.includes("styles.rail"), "PS5 主界面需要顶部游戏卡片行");
  assert.ok(playstation.includes("cardActive"), "PS5 主界面需要卡片选中态");
  assert.ok(playstation.includes("backdropActive"), "PS5 主界面需要背景联动");
  assert.ok(!playstation.includes("开始游玩"), "PS5 主界面不要保留无法实现的启动按钮");
  assert.ok(!playstation.includes("styles.more"), "PS5 主界面不要保留无法实现的更多按钮");

  const psCss = read("styles/game/playstationHome.module.css");
  assert.ok(!/text-overflow:\s*ellipsis/.test(psCss), "标题与时长不能被省略号截断");
  assert.ok(psCss.includes(".tileLabelEnd"), "末尾图标的名称要排在放大图标左侧");
  assert.ok(playstation.includes("active?.trophy"), "选中有奖杯的游戏时面板要展示奖杯进度");
  assert.ok(psCss.includes(".trophyBar"), "奖杯进度需要进度条");
  assert.ok(playstation.includes("白金") && playstation.includes("銅"), "奖杯要显示白金/金/銀/銅数量");
});
test("PSN 快照合并奖杯进度", () => {
  const psn = read("workers/social-api/src/psn.ts");
  assert.ok(psn.includes("psnTrophyMap"), "PSN 采集要拉取奖杯汇总");
  assert.ok(psn.includes("/trophy/v1/users/me/trophyTitles"), "奖杯来自 trophyTitles 接口");
  assert.ok(psn.includes("normaliseTitleName"), "奖杯题名与游戏名要做归一化匹配");
  const types = read("workers/social-api/src/types.ts");
  assert.ok(types.includes("SocialTrophy"), "快照类型要包含奖杯结构");
});

test("PS5 右侧面板展示真实游玩统计", () => {
  const home = read("components/game/PlayStationHome.tsx");

  assert.ok(home.includes("styles.side"), "右侧面板需要独立容器");
  assert.ok(home.includes("styles.statsGrid"), "右侧面板需要统计网格");

  for (const word of ["总时长", "游戏数", "最近游玩"]) {
    assert.ok(home.includes(word), `统计面板缺少「${word}」`);
  }
});

test("Steam 概览页使用个人资料页布局与 Steam 等级换算", () => {
  const profile = read("components/game/SteamProfile.tsx");
  const level = read("lib/steam-level.ts");

  assert.ok(profile.includes("styles.showcase"), "Steam 页需要展示柜");
  assert.ok(profile.includes("styles.rail"), "Steam 页需要右栏");
  assert.ok(profile.includes("calculateLevelFromXp"), "Steam 页需要等级换算");
  assert.ok(level.includes("getXpRequiredForLevel"), "等级换算需要沿用每 10 级一档的 Steam 规则");
  assert.ok(level.includes("XP_PER_GAME"), "等级 XP 需要按游戏数折算");
});

test("旧 /game 路由 301 到 /games/steam，不再 404", () => {
  const middleware = read("middleware.ts");

  assert.ok(middleware.includes("LEGACY_GAME_PREFIX"), "middleware 需要处理旧 /game 路径");
  assert.ok(middleware.includes("/games/steam"), "/game 应重定向到 Steam 概览页");
  assert.ok(middleware.includes("), 301)"), "旧链接应用永久重定向");
});
