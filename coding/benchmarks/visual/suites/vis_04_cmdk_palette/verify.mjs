import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_04_cmdk_palette', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  // Open via Control+k shortcut
  const closedInitially = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="cmdk-dialog"]');
    if (!dlg) return false;
    const s = getComputedStyle(dlg);
    const r = dlg.getBoundingClientRect();
    return s.display === 'none' || r.width === 0 || r.height === 0;
  });
  check('closed_initially', closedInitially, `closedInitially=${closedInitially}`);

  await page.press('Control+k');
  const openState = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="cmdk-dialog"]');
    const input = document.querySelector('[data-testid="cmdk-input"]');
    const actions = document.querySelector('[data-testid="cmdk-group"][data-group="actions"]');
    const pages = document.querySelector('[data-testid="cmdk-group"][data-group="pages"]');
    const items = [...document.querySelectorAll('[data-testid="cmdk-item"]')];
    const selected = items.filter((el) => el.getAttribute('aria-selected') === 'true');
    const unselected = items.filter((el) => el.getAttribute('aria-selected') === 'false');
    const activeBg = selected[0] ? getComputedStyle(selected[0]).backgroundColor : '';
    const inactiveBg = unselected[0] ? getComputedStyle(unselected[0]).backgroundColor : '';
    return {
      visible: Boolean(dlg && dlg.getBoundingClientRect().width > 0),
      focused: document.activeElement === input,
      hasGroups: Boolean(actions && pages),
      itemCount: items.length,
      selectedCount: selected.length,
      distinctHighlight: Boolean(activeBg && inactiveBg && activeBg !== inactiveBg),
    };
  });
  check('opens_on_ctrl_k_with_focus', openState.visible && openState.focused, JSON.stringify(openState));
  check('grouped_actions_and_pages', openState.hasGroups && openState.itemCount >= 6, JSON.stringify({ hasGroups: openState.hasGroups, itemCount: openState.itemCount }));
  check('active_row_visual_highlight', openState.selectedCount === 1 && openState.distinctHighlight, JSON.stringify({ selectedCount: openState.selectedCount, distinctHighlight: openState.distinctHighlight }));

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOv.ok, dOv.detail);
  const dOverlap = await helpers.noSiblingOverlap(page, '[data-testid="cmdk-item"]');
  check('desktop_no_item_overlap', dOverlap.ok, dOverlap.detail);

  await saveScreenshot('desktop');

  // Keyboard navigation: ArrowDown -> ArrowDown -> ArrowUp -> Enter
  await page.press('ArrowDown');
  await page.press('ArrowDown');
  await page.press('ArrowUp');
  const navState = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[data-testid="cmdk-item"]')];
    const idx = items.findIndex((el) => el.getAttribute('aria-selected') === 'true');
    return { activeIndex: idx, activeText: items[idx]?.querySelector('.cmdk-item-title')?.textContent?.trim() || items[idx]?.textContent?.trim() || '' };
  });
  check('arrow_down_up_navigation', navState.activeIndex === 1, JSON.stringify(navState));

  await page.press('Enter');
  const afterEnter = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="cmdk-dialog"]');
    const r = dlg ? dlg.getBoundingClientRect() : { width: 0 };
    const last = document.querySelector('[data-testid="last-command"]')?.textContent?.trim();
    return { closed: r.width === 0, last };
  });
  check('enter_executes_and_closes', afterEnter.closed && afterEnter.last === navState.activeText, JSON.stringify(afterEnter));

  // Reopen, test fuzzy search + Escape close
  await page.click('[data-testid="cmdk-trigger"]');
  await page.fill('[data-testid="cmdk-input"]', 'pbrd'); // fuzzy subsequence for "Pipeline Board"
  const fuzzyRes = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[data-testid="cmdk-item"]')];
    return { count: items.length, texts: items.map((el) => el.textContent?.trim()) };
  });
  check('fuzzy_filter_matches_subsequence', fuzzyRes.count >= 1 && fuzzyRes.texts.some((t) => /Pipeline Board/i.test(t || '')), JSON.stringify(fuzzyRes));

  await page.fill('[data-testid="cmdk-input"]', 'zzqxnomatch');
  const emptyRes = await page.evaluate(() => Boolean(document.querySelector('[data-testid="cmdk-empty"]')));
  check('empty_query_state', emptyRes, `emptyState=${emptyRes}`);

  await page.press('Escape');
  const afterEsc = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="cmdk-dialog"]');
    return !dlg || dlg.getBoundingClientRect().width === 0;
  });
  check('escape_closes_palette', afterEsc, `closed=${afterEsc}`);

  // Mobile 390x844
  await page.setViewport(390, 844);
  await page.click('[data-testid="cmdk-trigger"]');
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOv.ok, mOv.detail);
  const mobileDialogFits = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="cmdk-dialog"]');
    if (!dlg) return { ok: false };
    const r = dlg.getBoundingClientRect();
    return { ok: r.left >= 0 && r.right <= window.innerWidth + 1 && r.width > 200, left: r.left, right: r.right, vw: window.innerWidth };
  });
  check('mobile_dialog_fits_viewport', mobileDialogFits.ok, JSON.stringify(mobileDialogFits));
  await saveScreenshot('mobile');
});
