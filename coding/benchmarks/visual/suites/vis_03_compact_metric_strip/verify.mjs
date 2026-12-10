import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_03_compact_metric_strip', async ({ page, url, check, saveScreenshot, helpers }) => {
  // Desktop 1440x900
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOv.ok, dOv.detail);

  const dOverlap = await helpers.noSiblingOverlap(page, '[data-testid="metric-card"]');
  check('desktop_no_card_overlap', dOverlap.ok, dOverlap.detail);

  const desktopLayout = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid="metric-card"]')];
    const rects = cards.map((c) => c.getBoundingClientRect());
    const tops = new Set(rects.map((r) => Math.round(r.top / 4)));
    const widths = rects.map((r) => r.width);
    const widthSpread = widths.length ? Math.max(...widths) - Math.min(...widths) : 999;
    const values = [...document.querySelectorAll('[data-testid="metric-value"]')];
    const tabularOk = values.length === 4 && values.every((el) => getComputedStyle(el).fontVariantNumeric.includes('tabular-nums'));
    return { count: cards.length, rows: tops.size, widthSpread: Number(widthSpread.toFixed(1)), tabularOk };
  });
  check(
    'desktop_single_row_four_equal_cards',
    desktopLayout.count === 4 && desktopLayout.rows === 1 && desktopLayout.widthSpread <= 3,
    JSON.stringify(desktopLayout),
  );
  check('tabular_nums_enabled', desktopLayout.tabularOk, `tabularOk=${desktopLayout.tabularOk}`);

  const deltaContrast = await helpers.wcagContrast(page, '[data-testid="metric-delta"]', 4.5);
  check('wcag_aa_contrast_delta_badges', deltaContrast.ok, deltaContrast.detail);

  await saveScreenshot('desktop');

  // Mobile 390x844 — must wrap cleanly into 2x2 grid
  await page.setViewport(390, 844);
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOv.ok, mOv.detail);

  const mOverlap = await helpers.noSiblingOverlap(page, '[data-testid="metric-card"]');
  check('mobile_no_card_overlap', mOverlap.ok, mOverlap.detail);

  const mobileGrid = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid="metric-card"]')];
    const rects = cards.map((c) => c.getBoundingClientRect());
    const rowBuckets = new Map();
    for (const r of rects) {
      const key = Math.round(r.top / 12);
      rowBuckets.set(key, (rowBuckets.get(key) || 0) + 1);
    }
    const perRow = [...rowBuckets.values()];
    const maxRight = Math.max(...rects.map((r) => r.right));
    return { rows: rowBuckets.size, perRow, maxRight: Number(maxRight.toFixed(1)), vw: window.innerWidth };
  });
  check(
    'mobile_2x2_grid_wrap',
    mobileGrid.rows === 2 && mobileGrid.perRow.every((n) => n === 2) && mobileGrid.maxRight <= mobileGrid.vw + 1,
    JSON.stringify(mobileGrid),
  );

  await saveScreenshot('mobile');
});
