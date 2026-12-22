/**
 * DetailPane scroll math + windowing helpers.
 *
 * Kept free of UI imports so the scrolling behaviour is unit-testable.
 * The inspector renders wrapped lines, windows them with these helpers, and
 * draws the thumb + "▲/▼" status from the returned metrics.
 */

export interface ScrollMetrics {
	totalLines: number;
	visibleRows: number;
	maxScroll: number;
	scrollTop: number;
	above: number;
	below: number;
	overflow: boolean;
}

export function clampScroll(
	scrollTop: number,
	totalLines: number,
	visibleRows: number,
): number {
	const rows = Math.max(1, Math.floor(visibleRows));
	const maxScroll = Math.max(0, totalLines - rows);
	if (!Number.isFinite(scrollTop)) return 0;
	return Math.max(0, Math.min(Math.floor(scrollTop), maxScroll));
}

export function scrollMetrics(
	scrollTop: number,
	totalLines: number,
	visibleRows: number,
): ScrollMetrics {
	const rows = Math.max(1, Math.floor(visibleRows));
	const total = Math.max(0, Math.floor(totalLines));
	const maxScroll = Math.max(0, total - rows);
	const top = clampScroll(scrollTop, total, rows);
	const overflow = total > rows;
	return {
		totalLines: total,
		visibleRows: rows,
		maxScroll,
		scrollTop: top,
		above: top,
		below: Math.max(0, total - (top + rows)),
		overflow,
	};
}

export function scrollWindow<T>(
	lines: T[],
	scrollTop: number,
	visibleRows: number,
): T[] {
	const rows = Math.max(1, Math.floor(visibleRows));
	const top = clampScroll(scrollTop, lines.length, rows);
	return lines.slice(top, top + rows);
}

/** One page step (leave one line of overlap for context). */
export function pageStep(visibleRows: number): number {
	return Math.max(1, Math.floor(visibleRows) - 1);
}

/**
 * Row index (0..visibleRows-1) of the scroll thumb within the visible window,
 * or undefined when content fits without scrolling.
 */
export function thumbRow(metrics: ScrollMetrics): number | undefined {
	if (!metrics.overflow) return undefined;
	const rows = Math.max(1, metrics.visibleRows);
	if (metrics.maxScroll === 0) return 0;
	const ratio = metrics.scrollTop / metrics.maxScroll;
	return Math.max(0, Math.min(rows - 1, Math.round(ratio * (rows - 1))));
}

/** Overflow status line, e.g. "▲ 2 above · ▼ 9 below". */
export function scrollStatusText(metrics: ScrollMetrics): string {
	if (!metrics.overflow) return "";
	return `▲ ${metrics.above} above · ▼ ${metrics.below} below`;
}
