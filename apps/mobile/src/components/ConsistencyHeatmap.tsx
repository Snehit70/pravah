/**
 * ConsistencyHeatmap
 *
 * All-time "journey" view, laid out the way GitHub's contribution graph is:
 * one column per week, one row per weekday, oldest week left. Month labels ride
 * above the columns where each month starts; the grid scrolls horizontally and
 * opens parked on today.
 *
 * Why the rewrite: the old layout was one row per month with 31 fixed columns,
 * which forced every cell to be ~8px on a phone — too small to read, far too
 * small to hit, and a column position that meant nothing (day-of-month aligns
 * down the grid, but nobody asks "how did I do on the 14th of each month?").
 * Weeks-as-columns makes a row mean "every Tuesday", which is a question people
 * actually have, and letting the card scroll buys the cells enough size to be
 * both legible and tappable.
 *
 * Craft (docs/research/progress-page-dataviz.md §2):
 *  - Single validated ordinal ramp (theme.chart.heatmapRamp), quantized into
 *    discrete buckets at the quartiles of active days, so intensity reads as
 *    levels, not noise, and one outlier day can't wash the rest out.
 *  - Render-once: the cell array is memoized on [series]; we never animate
 *    individual cells. The whole surface fades in as one node.
 *  - Cheap to mount: a year of history is ~365 cells, so the grid draws one
 *    <Path> per ramp level (five nodes, not hundreds of <Rect>s) plus one
 *    selection ring, and a single Pressable maps the touch point back to a
 *    cell. Hundreds of per-cell press handlers made the tab lag on open.
 *  - Cells stop at today — a day that hasn't happened is not a day you missed,
 *    so the future is simply absent rather than drawn as an empty track.
 */

import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { haptic } from "../lib/haptic";
import { CalendarIcon, ClockIcon, StarIcon } from "./UiIcons";
import type { DayPoint } from "../lib/statsAggregators";
import { chart, colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** Rows GitHub labels — every other row, so the labels never collide. */
const LABELLED_ROWS = [1, 3, 5];

const CELL = 18;
const GAP = 4;
const PITCH = CELL + GAP;
const ROWS = 7;
const LABEL_W = 30;
const MIN_WEEKS = 14;
const MONTH_LABEL_H = 16;
const CELL_RADIUS = 4;

/** One rounded square as a closed sub-path, so many cells share one <Path>. */
function cellPath(x: number, y: number): string {
  const r = CELL_RADIUS;
  const s = CELL - 2 * r;
  return (
    `M${x + r} ${y}h${s}a${r} ${r} 0 0 1 ${r} ${r}v${s}a${r} ${r} 0 0 1 ${-r} ${r}` +
    `h${-s}a${r} ${r} 0 0 1 ${-r} ${-r}v${-s}a${r} ${r} 0 0 1 ${r} ${-r}z`
  );
}

/** "2026-07-03" → "Fri · Jul 3" (local, locale-stable). */
function formatDayLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const wd = WEEKDAY_LABELS[new Date(y, m - 1, d).getDay()];
  return `${wd} · ${MONTH_LABELS[m - 1]} ${d}`;
}

/** "2026-07-03" → "Jul 3". */
function formatShortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  if (!m || !d) return iso;
  return `${MONTH_LABELS[m - 1]} ${d}`;
}

type Props = {
  /** Contiguous, oldest→newest daily counts spanning the visible history. */
  series: DayPoint[];
  currentStreak: number;
  bestStreak: number;
};

type Cell = { x: number; y: number; date: string; count: number };
type FillLayer = { key: number; fill: string; d: string };
type MonthTick = { key: string; label: string; x: number };

/**
 * Ramp levels split at the quartiles of active days, so each shade covers
 * about a quarter of the days you showed up. Scaling by the busiest day let one
 * big cleanup day fade every normal day into the palest level.
 */
function rampThresholds(activeCounts: number[]): [number, number, number] {
  if (activeCounts.length === 0) return [1, 1, 1];
  const sorted = [...activeCounts].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.floor((sorted.length - 1) * q)];
  return [at(0.25), at(0.5), at(0.75)];
}

/** 0 → empty track (-1); otherwise ramp level 0..3 of increasing intensity. */
function rampBucket(count: number, [q1, q2, q3]: [number, number, number]): number {
  if (count <= 0) return -1;
  if (count <= q1) return 0;
  if (count <= q2) return 1;
  if (count <= q3) return 2;
  return 3;
}

export function ConsistencyHeatmap({ series, currentStreak, bestStreak }: Props) {
  const [selected, setSelected] = useState<{ date: string; count: number } | null>(null);
  const scrollRef = useRef<ScrollView>(null);

  const selectCell = (cell: { date: string; count: number }) => {
    haptic.selection();
    // Re-tapping the open day closes it back to the legend.
    setSelected((prev) =>
      prev?.date === cell.date ? null : { date: cell.date, count: cell.count },
    );
  };

  const { cells, cellAt, layers, months, gridW, activeDays, lastActive } = useMemo(() => {
    if (series.length === 0) {
      return {
        cells: [] as Cell[],
        cellAt: new Map<number, Cell>(),
        layers: [] as FillLayer[],
        months: [] as MonthTick[],
        gridW: 0,
        activeDays: 0,
        lastActive: null as string | null,
      };
    }

    const activeCounts: number[] = [];
    let last: string | null = null;
    for (const p of series) {
      if (p.count > 0) {
        activeCounts.push(p.count);
        last = p.date;
      }
    }
    const thresholds = rampThresholds(activeCounts);

    // Start at the first day with activity so a new user doesn't scroll through
    // a year of blanks, but never later than MIN_WEEKS ago so the grid always
    // has enough body to read as a calendar. The first column is partially
    // empty when that day isn't a Sunday, which is what GitHub does too.
    const firstActive = series.findIndex((p) => p.count > 0);
    const minStart = Math.max(0, series.length - MIN_WEEKS * 7);
    const startIdx = firstActive < 0 ? minStart : Math.min(firstActive, minStart);
    const visible = series.slice(startIdx);

    const [fy, fm, fd] = visible[0].date.split("-").map(Number);
    const firstDow = new Date(fy, fm - 1, fd).getDay();

    const cells: Cell[] = [];
    // Keyed by grid slot (col * 7 + row) so a touch point resolves in O(1).
    const cellAt = new Map<number, Cell>();
    // Index 0 is the empty track, 1..4 the ramp buckets.
    const paths: string[] = ["", "", "", "", ""];
    const months: MonthTick[] = [];
    let lastMonth = -1;

    visible.forEach((p, i) => {
      const slot = i + firstDow;
      const col = Math.floor(slot / 7);
      const row = slot % 7;
      const x = col * PITCH;
      const cell = { x, y: row * PITCH, date: p.date, count: p.count };
      cells.push(cell);
      cellAt.set(slot, cell);
      paths[rampBucket(p.count, thresholds) + 1] += cellPath(cell.x, cell.y);

      // Label a column the first time a new month appears in it.
      const month = Number(p.date.split("-")[1]);
      if (month !== lastMonth) {
        lastMonth = month;
        const alreadyOnColumn = months.length > 0 && months[months.length - 1].x === x;
        if (!alreadyOnColumn) {
          months.push({ key: p.date, label: MONTH_LABELS[month - 1], x });
        }
      }
    });

    const fills = [chart.heatmapEmpty, ...chart.heatmapRamp];
    const layers = paths
      .map((d, i) => ({ key: i, fill: fills[i], d }))
      .filter((layer) => layer.d.length > 0);

    const cols = Math.ceil((visible.length + firstDow) / 7);
    return {
      cells,
      cellAt,
      layers,
      months,
      gridW: cols * PITCH,
      activeDays: activeCounts.length,
      lastActive: last,
    };
  }, [series]);

  const selectAt = (locationX: number, locationY: number) => {
    // The hit area is the full pitch around each cell, so a fingertip landing
    // in the gap still counts: shift by half a gap before snapping to a slot.
    const col = Math.floor((locationX + GAP / 2) / PITCH);
    const row = Math.floor((locationY + GAP / 2) / PITCH);
    if (row < 0 || row >= ROWS || col < 0) return;
    const cell = cellAt.get(col * 7 + row);
    if (cell) selectCell(cell);
  };
  const selectedCell = selected ? cells.find((c) => c.date === selected.date) : undefined;

  const gridH = ROWS * PITCH;

  return (
    <View style={styles.card}>
      {cells.length === 0 ? (
        <Text style={styles.emptyText}>
          Your consistency calendar fills in as you complete tasks over the days ahead.
        </Text>
      ) : (
        <View>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`Consistency calendar. ${activeDays} active days, current streak ${currentStreak} days, best ${bestStreak} days.`}
            style={styles.gridRow}
          >
            {/* Fixed weekday gutter — stays put while the weeks scroll under it. */}
            <View style={[styles.gutter, { height: gridH, marginTop: MONTH_LABEL_H }]}>
              {LABELLED_ROWS.map((row) => (
                <Text key={row} style={[styles.gutterLabel, { top: row * PITCH + 3 }]}>
                  {WEEKDAY_LABELS[row]}
                </Text>
              ))}
            </View>

            <ScrollView
              ref={scrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              // Open parked on today; the newest week is the one you came for.
              onContentSizeChange={() =>
                scrollRef.current?.scrollToEnd({ animated: false })
              }
              contentContainerStyle={{ paddingRight: spacing.xs }}
            >
              <View>
                <View style={{ height: MONTH_LABEL_H, width: gridW }}>
                  {months.map((m) => (
                    <Text key={m.key} style={[styles.monthLabel, { left: m.x }]}>
                      {m.label}
                    </Text>
                  ))}
                </View>
                <Pressable
                  onPress={(event) =>
                    selectAt(event.nativeEvent.locationX, event.nativeEvent.locationY)
                  }
                  importantForAccessibility="no"
                  style={{ width: Math.max(1, gridW), height: gridH }}
                >
                  <Svg width={Math.max(1, gridW)} height={gridH} pointerEvents="none">
                    {layers.map((layer) => (
                      <Path key={layer.key} d={layer.d} fill={layer.fill} />
                    ))}
                    {selectedCell ? (
                      <Rect
                        x={selectedCell.x}
                        y={selectedCell.y}
                        width={CELL}
                        height={CELL}
                        rx={CELL_RADIUS}
                        fill="none"
                        stroke={colors.accent}
                        strokeWidth={2}
                      />
                    ) : null}
                  </Svg>
                </Pressable>
              </View>
            </ScrollView>
          </View>

          {selected ? (
            <Pressable
              onPress={() => setSelected(null)}
              accessibilityRole="button"
              accessibilityLabel={`${formatDayLabel(selected.date)}, ${selected.count} completed. Tap to dismiss.`}
              style={styles.detailRow}
            >
              <View style={[styles.detailDot, selected.count === 0 && styles.detailDotEmpty]} />
              <Text style={styles.detailDate}>{formatDayLabel(selected.date)}</Text>
              <Text style={styles.detailCount}>
                {selected.count === 0 ? "no completions" : `${selected.count} completed`}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.legendRow}>
              <Text style={styles.legendText}>Less</Text>
              <View style={[styles.legendCell, { backgroundColor: chart.heatmapEmpty }]} />
              {chart.heatmapRamp.map((c) => (
                <View key={c} style={[styles.legendCell, { backgroundColor: c }]} />
              ))}
              <Text style={styles.legendText}>More</Text>
            </View>
          )}
        </View>
      )}

      {/* Stats read as the summary of the calendar above them, not a scoreboard
          you're handed before you've seen the evidence. Active days leads: it's
          the figure that supports "every day you showed up". A zeroed streak
          becomes "last active", which states a fact instead of scolding. */}
      <View style={styles.statRow}>
        <JourneyStat
          label="Active days"
          value={String(activeDays)}
          icon={<CalendarIcon color={colors.accent} size={18} strokeWidth={1.75} />}
        />
        <View style={styles.statDivider} />
        <JourneyStat
          label="Best streak"
          value={`${bestStreak}d`}
          icon={<StarIcon color={colors.accent} size={18} strokeWidth={1.75} />}
        />
        <View style={styles.statDivider} />
        {currentStreak > 0 ? (
          <JourneyStat
            label="Current streak"
            value={`${currentStreak}d`}
            accent
            icon={<ClockIcon color={colors.accent} size={18} strokeWidth={1.75} />}
          />
        ) : (
          <JourneyStat
            label="Last active"
            value={lastActive ? formatShortDate(lastActive) : "—"}
            icon={<ClockIcon color={colors.textMuted} size={18} strokeWidth={1.75} />}
          />
        )}
      </View>
    </View>
  );
}

function JourneyStat({
  label,
  value,
  accent,
  icon,
}: {
  label: string;
  value: string;
  accent?: boolean;
  icon?: ReactNode;
}) {
  return (
    <View style={styles.stat}>
      {icon ? <View style={styles.statIcon}>{icon}</View> : null}
      <View style={styles.statText}>
        <Text style={[styles.statValue, accent && { color: colors.accent }]}>{value}</Text>
        <Text style={styles.statLabel}>{label}</Text>
      </View>
    </View>
  );
}

const styles = createThemedStyles({
  card: {
    marginHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    paddingLeft: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgCard,
    gap: spacing.sm,
    overflow: "hidden",
  },
  gridRow: {
    flexDirection: "row",
  },
  gutter: {
    width: LABEL_W,
    position: "relative",
  },
  gutterLabel: {
    position: "absolute",
    left: 0,
    ...typography.micro,
    fontSize: 10,
    letterSpacing: 0.3,
    color: colors.textMuted,
  },
  monthLabel: {
    position: "absolute",
    top: 0,
    ...typography.micro,
    fontSize: 10,
    letterSpacing: 0.3,
    color: colors.textMuted,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingRight: spacing.lg,
    minHeight: 36,
  },
  detailDot: {
    width: 10,
    height: 10,
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  detailDotEmpty: {
    backgroundColor: chart.heatmapEmpty,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  detailDate: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontFamily: typography.title.fontFamily,
  },
  detailCount: {
    ...typography.bodyMd,
    color: colors.textMuted,
    marginLeft: "auto",
  },
  legendRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 3,
    paddingTop: spacing.xs,
    paddingRight: spacing.lg,
    minHeight: 36,
  },
  legendText: {
    ...typography.bodyMd,
    color: colors.textMuted,
    marginHorizontal: spacing.xs,
  },
  legendCell: {
    width: 12,
    height: 12,
    borderRadius: 3,
  },
  statRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: spacing.md,
    paddingRight: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
  },
  stat: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
  },
  statIcon: {
    opacity: 0.9,
  },
  statText: {
    alignItems: "flex-start",
    gap: 1,
  },
  statValue: {
    ...typography.title,
    color: colors.textPrimary,
  },
  statLabel: {
    ...typography.bodyMd,
    fontSize: 12,
    color: colors.textMuted,
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: "stretch",
    backgroundColor: colors.borderSubtle,
    marginVertical: spacing.xs,
  },
  emptyText: {
    ...typography.bodyMd,
    color: colors.textMuted,
    paddingVertical: spacing.md,
    paddingRight: spacing.lg,
  },
});
