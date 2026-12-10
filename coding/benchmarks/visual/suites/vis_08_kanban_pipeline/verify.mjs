import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_08_kanban_pipeline', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOv.ok, dOv.detail);

  const dColOverlap = await helpers.noSiblingOverlap(page, '[data-testid="kanban-col"]');
  check('desktop_four_columns_no_overlap', dColOverlap.ok, dColOverlap.detail);

  // Check sticky column header while scrolling inside sourced column
  const stickyCol = await page.evaluate(() => {
    const col = document.querySelector('[data-testid="kanban-col"][data-stage="sourced"]');
    const hdr = col?.querySelector('[data-testid="col-header"]');
    if (!col || !hdr) return { ok: false };
    const topBefore = hdr.getBoundingClientRect().top;
    col.scrollTop = 180;
    const topAfter = hdr.getBoundingClientRect().top;
    const scrolled = col.scrollTop;
    col.scrollTop = 0;
    return { ok: scrolled >= 40 && Math.abs(topAfter - topBefore) <= 2, scrolled, topBefore: Math.round(topBefore), topAfter: Math.round(topAfter) };
  });
  check('sticky_column_header_on_scroll', stickyCol.ok, JSON.stringify(stickyCol));

  const getCounts = () => page.evaluate(() => {
    const out = {};
    for (const col of document.querySelectorAll('[data-testid="kanban-col"]')) {
      const stage = col.getAttribute('data-stage');
      const badge = Number(col.querySelector('[data-testid="col-count"]')?.textContent?.trim() || -1);
      const cards = col.querySelectorAll('[data-testid="kanban-card"]').length;
      out[stage] = { badge, cards };
    }
    return out;
  });

  const beforeCounts = await getCounts();
  check(
    'live_counts_match_cards_initially',
    Object.keys(beforeCounts).length === 4 && Object.values(beforeCounts).every((v) => v.badge === v.cards),
    JSON.stringify(beforeCounts),
  );

  // Move card via click button: sourced -> screening
  await page.click('[data-testid="kanban-col"][data-stage="sourced"] [data-testid="move-next"]');
  const afterClickMove = await getCounts();
  check(
    'click_move_updates_columns_and_live_counts',
    afterClickMove.sourced.cards === beforeCounts.sourced.cards - 1 &&
      afterClickMove.screening.cards === beforeCounts.screening.cards + 1 &&
      afterClickMove.sourced.badge === afterClickMove.sourced.cards &&
      afterClickMove.screening.badge === afterClickMove.screening.cards,
    JSON.stringify({ before: beforeCounts, after: afterClickMove }),
  );

  // Move card via keyboard ArrowRight: screening -> onsite
  await page.focus('[data-testid="kanban-col"][data-stage="screening"] [data-testid="kanban-card"]');
  await page.press('ArrowRight');
  const afterKeyMove = await getCounts();
  check(
    'keyboard_arrow_right_moves_card_and_updates_counts',
    afterKeyMove.screening.cards === afterClickMove.screening.cards - 1 &&
      afterKeyMove.onsite.cards === afterClickMove.onsite.cards + 1 &&
      afterKeyMove.onsite.badge === afterKeyMove.onsite.cards,
    JSON.stringify(afterKeyMove),
  );

  await saveScreenshot('desktop');

  // Stage filter pill hides non-matching columns
  await page.click('[data-testid="stage-filter"][data-filter="onsite"]');
  const filteredCols = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('[data-testid="kanban-col"]')]
      .filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0)
      .map((c) => c.getAttribute('data-stage'));
    return visible;
  });
  check('stage_filter_pill_filters_columns', filteredCols.length === 1 && filteredCols[0] === 'onsite', JSON.stringify(filteredCols));

  // Restore all stages & test mobile 390x844 scroll containment
  await page.click('[data-testid="stage-filter"][data-filter="all"]');
  await page.setViewport(390, 844);
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_page_horizontal_overflow', mOv.ok, mOv.detail);
  const mOverlap = await helpers.noSiblingOverlap(page, '[data-testid="kanban-col"]');
  check('mobile_no_column_overlap', mOverlap.ok, mOverlap.detail);
  await saveScreenshot('mobile');
});
