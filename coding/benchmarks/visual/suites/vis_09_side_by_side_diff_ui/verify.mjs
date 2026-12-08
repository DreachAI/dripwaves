import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_09_side_by_side_diff_ui', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_page_horizontal_overflow', dOv.ok, dOv.detail);

  // Split panes side-by-side without overlap, with line numbers & distinct add/del styling
  const paneOverlap = await helpers.noRegionOverlap(page, '[data-testid="diff-pane-left"]', '[data-testid="diff-pane-right"]');
  check('split_panes_disjoint', paneOverlap.ok, paneOverlap.detail);

  const syntaxCheck = await page.evaluate(() => {
    const nums = document.querySelectorAll('[data-testid="line-num"]');
    const add = document.querySelector('[data-testid="line-add"]');
    const del = document.querySelector('[data-testid="line-del"]');
    const addBg = add ? getComputedStyle(add).backgroundColor : '';
    const delBg = del ? getComputedStyle(del).backgroundColor : '';
    return {
      lineNums: nums.length,
      hasAddDel: Boolean(add && del),
      distinctColors: Boolean(addBg && delBg && addBg !== delBg),
      addBg,
      delBg,
    };
  });
  check('line_numbers_and_add_del_highlighting', syntaxCheck.lineNums >= 6 && syntaxCheck.hasAddDel && syntaxCheck.distinctColors, JSON.stringify(syntaxCheck));

  const addContrast = await helpers.wcagContrast(page, '[data-testid="line-add"]', 4.5);
  const delContrast = await helpers.wcagContrast(page, '[data-testid="line-del"]', 4.5);
  check('add_del_wcag_contrast', addContrast.ok && delContrast.ok, `add=(${addContrast.detail}), del=(${delContrast.detail})`);

  // Synced horizontal scroll between left and right panes
  const scrollSync = await page.evaluate(() => {
    const left = document.querySelector('[data-testid="diff-pane-left"]');
    const right = document.querySelector('[data-testid="diff-pane-right"]');
    if (!left || !right) return { ok: false };
    left.scrollLeft = 140;
    left.dispatchEvent(new Event('scroll'));
    return {
      ok: left.scrollLeft >= 80 && Math.abs(right.scrollLeft - left.scrollLeft) <= 2,
      leftScroll: Math.round(left.scrollLeft),
      rightScroll: Math.round(right.scrollLeft),
    };
  });
  check('synced_horizontal_scroll', scrollSync.ok, JSON.stringify(scrollSync));

  // Collapsible unchanged hunk expands hidden context lines
  const beforeLines = await page.evaluate(() => document.querySelectorAll('[data-testid="left-lines"] .code-line').length);
  await page.click('[data-testid="hunk-toggle"]');
  const afterExpand = await page.evaluate(() => ({
    expanded: document.querySelector('[data-testid="hunk-toggle"]')?.getAttribute('aria-expanded'),
    lines: document.querySelectorAll('[data-testid="left-lines"] .code-line').length,
  }));
  check(
    'collapsible_hunk_expands_unchanged_lines',
    afterExpand.expanded === 'true' && afterExpand.lines >= beforeLines + 3,
    `before=${beforeLines}, after=${JSON.stringify(afterExpand)}`,
  );

  await saveScreenshot('desktop');

  // Switch to Unified mode
  await page.click('[data-testid="mode-unified"]');
  const unifiedState = await page.evaluate(() => {
    const split = document.querySelector('[data-testid="split-view"]');
    const uni = document.querySelector('[data-testid="diff-pane-unified"]');
    return {
      splitHidden: !split || split.getBoundingClientRect().width === 0,
      uniVisible: Boolean(uni && uni.getBoundingClientRect().width > 300),
      uniLines: uni ? uni.querySelectorAll('.code-line').length : 0,
    };
  });
  check('unified_mode_toggle_works', unifiedState.splitHidden && unifiedState.uniVisible && unifiedState.uniLines >= 8, JSON.stringify(unifiedState));

  // Mobile 390x844
  await page.setViewport(390, 844);
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_page_horizontal_overflow', mOv.ok, mOv.detail);
  await saveScreenshot('mobile');
});
