import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_10_workspace_shell_layout', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_horizontal_overflow', dOv.ok, dOv.detail);

  // Zero overlapping shell regions at 1440px
  const r1 = await helpers.noRegionOverlap(page, '[data-testid="sidebar"]', '[data-testid="breadcrumb-bar"]');
  const r2 = await helpers.noRegionOverlap(page, '[data-testid="sidebar"]', '[data-testid="list-pane"]');
  const r3 = await helpers.noRegionOverlap(page, '[data-testid="list-pane"]', '[data-testid="detail-pane"]');
  const r4 = await helpers.noRegionOverlap(page, '[data-testid="breadcrumb-bar"]', '[data-testid="detail-pane"]');
  check(
    'desktop_zero_overlapping_shell_regions',
    r1.ok && r2.ok && r3.ok && r4.ok,
    [r1.detail, r2.detail, r3.detail, r4.detail].join(' | '),
  );

  // Collapsible left sidebar shrinks cleanly and restores
  const widthExpanded = await page.evaluate(() => Math.round(document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width || 0));
  await page.click('[data-testid="sidebar-toggle"]');
  await page.waitFor(180);
  const widthCollapsed = await page.evaluate(() => Math.round(document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width || 0));
  check('sidebar_collapses_on_desktop', widthExpanded >= 180 && widthCollapsed > 0 && widthCollapsed < widthExpanded - 80, `expanded=${widthExpanded}px, collapsed=${widthCollapsed}px`);
  await page.click('[data-testid="sidebar-toggle"]');
  await page.waitFor(180);

  // Navigation updates breadcrumb (no dead nav buttons)
  await page.click('[data-testid="nav-item"][data-section="Candidates"]');
  const crumb = await page.evaluate(() => document.querySelector('[data-testid="breadcrumb-current"]')?.textContent?.trim());
  check('sidebar_nav_updates_breadcrumb', crumb === 'Candidates', `breadcrumb="${crumb}"`);

  // Selecting list item updates detail pane
  await page.click('[data-testid="list-item"]:nth-child(2)');
  const detailName = await page.evaluate(() => document.querySelector('[data-testid="detail-title"]')?.textContent?.trim());
  check('master_list_selects_detail_pane', detailName === 'Devon Brooks', `detailTitle="${detailName}"`);

  // Detail action buttons are live (zero dead buttons)
  const beforeStage = await page.evaluate(() => document.querySelector('[data-testid="detail-stage"]')?.textContent?.trim());
  await page.click('[data-testid="action-advance"]');
  const afterStage = await page.evaluate(() => document.querySelector('[data-testid="detail-stage"]')?.textContent?.trim());
  const notesBefore = await page.evaluate(() => document.querySelectorAll('[data-testid="note-item"]').length);
  await page.click('[data-testid="action-note"]');
  const notesAfter = await page.evaluate(() => document.querySelectorAll('[data-testid="note-item"]').length);
  check(
    'zero_dead_detail_action_buttons',
    Boolean(beforeStage && afterStage && beforeStage !== afterStage) && notesAfter === notesBefore + 1,
    `stage: ${beforeStage}->${afterStage}, notes: ${notesBefore}->${notesAfter}`,
  );

  await saveScreenshot('desktop');

  // Mobile 390x844 — drawer closed initially, stacks panes cleanly, drawer opens & closes on toggle/Escape
  await page.setViewport(390, 844);
  await page.waitFor(180);
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOv.ok, mOv.detail);

  const mPaneOverlap = await helpers.noRegionOverlap(page, '[data-testid="list-pane"]', '[data-testid="detail-pane"]');
  check('mobile_stacked_panes_no_overlap', mPaneOverlap.ok, mPaneOverlap.detail);

  const drawerClosedInit = await page.evaluate(() => {
    const sb = document.querySelector('[data-testid="sidebar"]');
    if (!sb) return false;
    const r = sb.getBoundingClientRect();
    return r.right <= 2 || getComputedStyle(sb).display === 'none';
  });
  check('mobile_drawer_hidden_initially', drawerClosedInit, `drawerClosedInit=${drawerClosedInit}`);

  await page.click('[data-testid="mobile-drawer-toggle"]');
  await page.waitFor(180);
  const drawerOpened = await page.evaluate(() => {
    const sb = document.querySelector('[data-testid="sidebar"]');
    if (!sb) return false;
    const r = sb.getBoundingClientRect();
    return r.left >= -2 && r.right > 180;
  });
  check('mobile_drawer_opens_on_toggle', drawerOpened, `drawerOpened=${drawerOpened}`);
  await saveScreenshot('mobile');

  await page.press('Escape');
  await page.waitFor(180);
  const drawerClosedEsc = await page.evaluate(() => {
    const sb = document.querySelector('[data-testid="sidebar"]');
    if (!sb) return false;
    return sb.getBoundingClientRect().right <= 2 || getComputedStyle(sb).display === 'none';
  });
  check('mobile_drawer_closes_on_escape', drawerClosedEsc, `drawerClosedEsc=${drawerClosedEsc}`);
});
