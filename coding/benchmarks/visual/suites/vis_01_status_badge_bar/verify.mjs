import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_01_status_badge_bar', async ({ page, url, check, saveScreenshot, helpers }) => {
  // Desktop 1440x900
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOverflow = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOverflow.ok, dOverflow.detail);

  const dOverlap = await helpers.noSiblingOverlap(page, '[data-testid="status-pill"]');
  check('desktop_no_pill_overlap', dOverlap.ok, dOverlap.detail);

  const alignment = await page.evaluate(() => {
    const pills = [...document.querySelectorAll('[data-testid="status-pill"]')];
    const deltas = [];
    for (const pill of pills) {
      const icon = pill.querySelector('[data-testid="pill-icon"]');
      const label = pill.querySelector('[data-testid="pill-label"]');
      if (!icon || !label) return { ok: false, detail: 'missing icon or label' };
      const ri = icon.getBoundingClientRect();
      const rl = label.getBoundingClientRect();
      const delta = Math.abs((ri.top + ri.height / 2) - (rl.top + rl.height / 2));
      deltas.push({ text: label.textContent?.trim(), delta: Number(delta.toFixed(2)) });
    }
    const maxDelta = Math.max(...deltas.map((d) => d.delta));
    return { ok: pills.length === 7 && maxDelta <= 2.5, maxDelta, count: pills.length };
  });
  check('icon_label_vertical_alignment', alignment.ok, `count=${alignment.count}, maxDelta=${alignment.maxDelta}px (<=2.5px)`);

  const contrast = await helpers.wcagContrast(page, '[data-testid="status-pill"]', 4.5);
  check('wcag_aa_contrast_pills', contrast.ok, contrast.detail);

  // Interactive filter click
  await page.click('[data-testid="status-pill"][data-stage="interview"]');
  const filterState = await page.evaluate(() => ({
    pressed: document.querySelector('[data-testid="status-pill"][data-stage="interview"]')?.getAttribute('aria-pressed'),
    prevPressed: document.querySelector('[data-testid="status-pill"][data-stage="sourced"]')?.getAttribute('aria-pressed'),
    label: document.querySelector('[data-testid="active-filter"]')?.textContent?.trim(),
  }));
  check(
    'interactive_filter_selection',
    filterState.pressed === 'true' && filterState.prevPressed === 'false' && filterState.label === 'Onsite Interview',
    JSON.stringify(filterState),
  );

  await saveScreenshot('desktop');

  // Mobile 390x844
  await page.setViewport(390, 844);
  const mOverflow = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOverflow.ok, mOverflow.detail);

  const mOverlap = await helpers.noSiblingOverlap(page, '[data-testid="status-pill"]');
  check('mobile_no_pill_overlap', mOverlap.ok, mOverlap.detail);

  const mobileWrap = await page.evaluate(() => {
    const pills = [...document.querySelectorAll('[data-testid="status-pill"]')];
    const rows = new Set(pills.map((p) => Math.round(p.getBoundingClientRect().top / 8)));
    const maxRight = Math.max(...pills.map((p) => p.getBoundingClientRect().right));
    return { rows: rows.size, maxRight: Number(maxRight.toFixed(1)), vw: window.innerWidth };
  });
  check('mobile_wraps_within_viewport', mobileWrap.rows >= 2 && mobileWrap.maxRight <= mobileWrap.vw + 1, JSON.stringify(mobileWrap));

  await saveScreenshot('mobile');
});
