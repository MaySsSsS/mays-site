"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

import { formatMinutes, useSocialSnapshot } from "@/lib/social-client";

import styles from "@/styles/game/playstationHome.module.css";


/**
 * PS5 主界面复刻：背景随选中游戏切换，顶部是游戏卡片行，底部是信息与统计。
 * 数据来自 social-api 的 PSN 快照（游玩时长与游戏信息）。
 */
export function PlayStationHome() {
  const { snapshot, loading, error } = useSocialSnapshot("psn");
  const [activeIndex, setActiveIndex] = useState(0);
  const railRef = useRef<HTMLDivElement | null>(null);

  const games = snapshot?.games ?? [];
  const total = games.length;
  const active = total > 0 ? games[Math.min(activeIndex, total - 1)] : null;

  useEffect(() => {
    if (total === 0) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") {
        setActiveIndex((index) => (index + 1) % total);
      }

      if (event.key === "ArrowLeft") {
        setActiveIndex((index) => (index - 1 + total) % total);
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [total]);

  // 选中项变化时把它滚到可视区中间：否则键盘切到后面的游戏时，
  // 图标和名称都在视口外，看起来像「没反应」。
  useEffect(() => {
    const rail = railRef.current;
    const card = rail?.children[activeIndex] as HTMLElement | undefined;
    if (!rail || !card) return;
    const left = card.offsetLeft - (rail.clientWidth - card.offsetWidth) / 2;
    rail.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [activeIndex, games.length]);

  const recent = games[0];

  return (
    <div className={styles.home}>
      <div className={styles.backdrops} aria-hidden="true">
        {games.map((game, index) => (
          <div
            key={game.id}
            className={index === activeIndex ? styles.backdropActive : styles.backdrop}
            style={{ backgroundImage: `url(${game.bannerUrl ?? game.imageUrl ?? ""})` }}
          />
        ))}
      </div>

      <div className={styles.shade} aria-hidden="true" />

      <div className={styles.content}>
        <div className={styles.rail} role="group" aria-label="游戏" ref={railRef}>
          {total > 0
            ? games.map((game, index) => {
                const selected = index === activeIndex;
                // 选中的图标放大后会向两侧各溢出半个身位：用位移让左右邻居各让开，避免互相遮挡
                const offset =
                  index < activeIndex
                    ? "calc(var(--tile-shift) * -1)"
                    : index > activeIndex
                      ? "var(--tile-shift)"
                      : "0px";

                return (
                  <button
                    key={game.id}
                    type="button"
                    className={`${styles.card} ${selected ? styles.cardActive : ""}`}
                    style={{ "--card-offset": offset } as CSSProperties}
                    onClick={() => setActiveIndex(index)}
                    aria-pressed={selected}
                    aria-label={game.name}
                  >
                    <span
                      className={styles.cardArt}
                      style={{ backgroundImage: `url(${game.imageUrl ?? game.bannerUrl ?? ""})` }}
                    />
                  </button>
                );
              })
            : Array.from({ length: loading ? 7 : 1 }, (_, index) => (
                <span key={index} className={styles.cardPlaceholder} aria-hidden="true" />
              ))}

          {active ? (
            <span
              className={`${styles.tileLabel} ${activeIndex >= total - 2 ? styles.tileLabelEnd : ""}`}
              style={
                // 默认落在放大图标右邻图标的下方；靠近末尾时右侧没有图标了，
                // 名称改为贴着放大图标的左边缘向左排（右对齐），不使用省略号。
                activeIndex >= total - 2
                  ? {
                      left: `calc(var(--rail-inset) + ${activeIndex} * (var(--tile) + var(--tile-gap)) - var(--tile-gap) - var(--tile-shift))`,
                      transform: "translateX(-100%)",
                    }
                  : {
                      left: `calc(var(--rail-inset) + ${activeIndex} * (var(--tile) + var(--tile-gap)) + var(--tile) + var(--tile-gap) + var(--tile-shift))`,
                    }
              }
            >
              {active.name}
              <span className={styles.tileMeta}>{formatMinutes(active.minutes)}</span>
            </span>
          ) : (
            <span className={styles.tileEmpty}>
              {loading ? "读取游玩记录…" : "还没有游玩记录"}
            </span>
          )}
        </div>

        <div className={styles.spacer} />

        <div className={styles.bottom}>
          <div className={styles.info}>
            {error ? <p className={styles.notice}>暂时读不到游玩记录：{error}</p> : null}
          </div>

          <div className={styles.side}>
            <section className={styles.panel} aria-label="游玩统计">
              <p className={styles.panelTitle}>游玩记录</p>
              <div className={styles.statsGrid}>
                <div className={styles.statCell}>
                  <span className={styles.statLabel}>总时长</span>
                  <span className={styles.statValue}>{loading ? "—" : formatMinutes(snapshot?.totalMinutes)}</span>
                </div>
                <div className={styles.statCell}>
                  <span className={styles.statLabel}>游戏数</span>
                  <span className={styles.statValue}>{loading ? "—" : (snapshot?.gameCount ?? 0)}</span>
                </div>
              </div>
              {active?.trophy ? (
                <div className={styles.trophy}>
                  <div className={styles.trophyHead}>
                    <span className={styles.trophyTitle}>獎盃</span>
                    <span className={styles.trophyValue}>
                      {active.trophy.earned}/{active.trophy.total}
                    </span>
                    <span className={styles.trophyPercent}>{active.trophy.progress}%</span>
                  </div>
                  <div className={styles.trophyBar}>
                    <span style={{ width: `${active.trophy.progress}%` }} />
                  </div>
                  <div className={styles.trophyCounts}>
                    <span className={styles.trophyCount}>
                      <span className={styles.trophyDot} style={{ background: "#c9d3e0" }} />
                      白金 {active.trophy.platinum}
                    </span>
                    <span className={styles.trophyCount}>
                      <span className={styles.trophyDot} style={{ background: "#ffcf5c" }} />
                      金 {active.trophy.gold}
                    </span>
                    <span className={styles.trophyCount}>
                      <span className={styles.trophyDot} style={{ background: "#cfd8e6" }} />
                      銀 {active.trophy.silver}
                    </span>
                    <span className={styles.trophyCount}>
                      <span className={styles.trophyDot} style={{ background: "#d98a54" }} />
                      銅 {active.trophy.bronze}
                    </span>
                  </div>
                </div>
              ) : null}

              {recent ? (
                <p className={styles.statFoot}>
                  最近游玩 <span>{recent.name}</span>
                </p>
              ) : null}
            </section>

            <div className={styles.dots} role="tablist" aria-label="切换游戏">
              {games.map((game, index) => (
                <button
                  key={game.id}
                  type="button"
                  role="tab"
                  aria-selected={index === activeIndex}
                  aria-label={game.name}
                  className={`${styles.dot} ${index === activeIndex ? styles.dotActive : ""}`}
                  onClick={() => setActiveIndex(index)}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}