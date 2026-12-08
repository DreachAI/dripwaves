import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_05_alerts_settings_panel', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOv.ok, dOv.detail);

  // Check accessible switches and clean initial dirty bar
  const initState = await page.evaluate(() => {
    const sw = [...document.querySelectorAll('[role="switch"]')];
    const dirty = document.querySelector('[data-testid="dirty-bar"]');
    const dirtyVisible = Boolean(dirty && dirty.getBoundingClientRect().height > 0);
    return {
      switchCount: sw.length,
      allFocusable: sw.every((el) => el.tabIndex >= 0),
      allHaveAriaChecked: sw.every((el) => el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-checked') === 'false'),
      dirtyHiddenInitially: !dirtyVisible,
    };
  });
  check('accessible_switches_present', initState.switchCount >= 3 && initState.allFocusable && initState.allHaveAriaChecked, JSON.stringify(initState));
  check('dirty_bar_hidden_when_clean', initState.dirtyHiddenInitially, `dirtyHiddenInitially=${initState.dirtyHiddenInitially}`);

  // Keyboard Space toggle on digest switch -> optimistic update + dirty bar appears
  const beforeDigest = await page.evaluate(() => document.querySelector('[data-testid="toggle-digest"]')?.getAttribute('aria-checked'));
  await page.focus('[data-testid="toggle-digest"]');
  await page.press('Space');
  const afterKeyToggle = await page.evaluate(() => {
    const checked = document.querySelector('[data-testid="toggle-digest"]')?.getAttribute('aria-checked');
    const dirty = document.querySelector('[data-testid="dirty-bar"]');
    const dirtyVisible = Boolean(dirty && dirty.getBoundingClientRect().height > 0);
    return { checked, dirtyVisible };
  });
  check(
    'keyboard_space_toggles_and_shows_dirty_bar',
    afterKeyToggle.checked !== beforeDigest && afterKeyToggle.dirtyVisible,
    `before=${beforeDigest}, after=${JSON.stringify(afterKeyToggle)}`,
  );

  // Discard reverts cleanly
  await page.click('[data-testid="discard-btn"]');
  const afterDiscard = await page.evaluate(() => {
    const checked = document.querySelector('[data-testid="toggle-digest"]')?.getAttribute('aria-checked');
    const dirty = document.querySelector('[data-testid="dirty-bar"]');
    return { checked, dirtyHidden: !dirty || dirty.getBoundingClientRect().height === 0 };
  });
  check('discard_reverts_state', afterDiscard.checked === beforeDigest && afterDiscard.dirtyHidden, JSON.stringify(afterDiscard));

  // Toggle + simulate stale conflict -> inline alert banner appears
  await page.click('[data-testid="toggle-replies"]');
  await page.click('[data-testid="simulate-conflict"]');
  await page.click('[data-testid="save-btn"]');
  const conflictVisible = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="conflict-banner"]');
    return Boolean(b && b.getAttribute('role') === 'alert' && b.getBoundingClientRect().height > 0);
  });
  check('stale_conflict_inline_banner_shown', conflictVisible, `conflictVisible=${conflictVisible}`);

  const bannerContrast = await helpers.wcagContrast(page, '[data-testid="conflict-banner"]', 4.5);
  check('conflict_banner_contrast', bannerContrast.ok, bannerContrast.detail);

  await saveScreenshot('desktop');

  // Force overwrite resolves conflict & clears dirty bar
  await page.click('[data-testid="conflict-force"]');
  const afterResolve = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="conflict-banner"]');
    const dirty = document.querySelector('[data-testid="dirty-bar"]');
    return {
      bannerHidden: !b || b.getBoundingClientRect().height === 0,
      dirtyHidden: !dirty || dirty.getBoundingClientRect().height === 0,
    };
  });
  check('conflict_resolution_clears_banner_and_dirty', afterResolve.bannerHidden && afterResolve.dirtyHidden, JSON.stringify(afterResolve));

  // Mobile 390x844
  await page.setViewport(390, 844);
  await page.click('[data-testid="toggle-sla"]');
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOv.ok, mOv.detail);
  const mRowOverlap = await helpers.noSiblingOverlap(page, '[data-testid="pref-row"]');
  check('mobile_no_row_overlap', mRowOverlap.ok, mRowOverlap.detail);
  await saveScreenshot('mobile');
});
