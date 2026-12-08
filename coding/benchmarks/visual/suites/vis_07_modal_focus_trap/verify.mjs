import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_07_modal_focus_trap', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  // Open modal
  await page.click('[data-testid="open-modal"]');
  const openInfo = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="modal-dialog"]');
    const r = dlg ? dlg.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      visible: r.width > 200 && r.height > 100,
      role: dlg?.getAttribute('role'),
      ariaModal: dlg?.getAttribute('aria-modal'),
      bodyOverflow: getComputedStyle(document.body).overflow,
      focusInsideModal: Boolean(dlg && dlg.contains(document.activeElement)),
    };
  });
  check('modal_opens_accessible_with_scroll_lock', openInfo.visible && openInfo.role === 'dialog' && openInfo.ariaModal === 'true' && openInfo.bodyOverflow === 'hidden', JSON.stringify(openInfo));
  check('initial_focus_inside_modal', openInfo.focusInsideModal, `focusInsideModal=${openInfo.focusInsideModal}`);

  await saveScreenshot('desktop');

  // Test Tab forward wrap and Shift+Tab backward wrap strictly inside modal
  const focusableCount = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="modal-dialog"]');
    return dlg ? dlg.querySelectorAll('button, select, input, a[href], [tabindex]:not([tabindex="-1"])').length : 0;
  });

  let escapedForward = false;
  for (let i = 0; i < focusableCount + 2; i++) {
    await page.press('Tab');
    const inside = await page.evaluate(() => Boolean(document.querySelector('[data-testid="modal-dialog"]')?.contains(document.activeElement)));
    if (!inside) escapedForward = true;
  }
  let escapedBackward = false;
  for (let i = 0; i < focusableCount + 2; i++) {
    await page.press('Shift+Tab');
    const inside = await page.evaluate(() => Boolean(document.querySelector('[data-testid="modal-dialog"]')?.contains(document.activeElement)));
    if (!inside) escapedBackward = true;
  }
  check(
    'tab_and_shift_tab_focus_trap',
    focusableCount >= 3 && !escapedForward && !escapedBackward,
    `focusableCount=${focusableCount}, escapedForward=${escapedForward}, escapedBackward=${escapedBackward}`,
  );

  // Clicking inside dialog (non-interactive header area) must NOT close modal
  await page.click('[data-testid="modal-dialog"] h2');
  const stillOpen = await page.evaluate(() => (document.querySelector('[data-testid="modal-dialog"]')?.getBoundingClientRect().width || 0) > 0);
  check('click_inside_dialog_keeps_open', stillOpen, `stillOpen=${stillOpen}`);

  // Escape closes modal, unlocks body scroll, restores focus to trigger
  await page.press('Escape');
  const afterEsc = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="modal-dialog"]');
    const trigger = document.querySelector('[data-testid="open-modal"]');
    return {
      closed: !dlg || dlg.getBoundingClientRect().width === 0,
      bodyOverflow: getComputedStyle(document.body).overflow,
      focusRestored: document.activeElement === trigger,
    };
  });
  check(
    'escape_closes_unlocks_scroll_restores_focus',
    afterEsc.closed && afterEsc.bodyOverflow !== 'hidden' && afterEsc.focusRestored,
    JSON.stringify(afterEsc),
  );

  // Reopen & test backdrop click outside dialog dismisses modal
  await page.click('[data-testid="open-modal"]');
  await page.clickPoint(12, 12);
  const afterBackdrop = await page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="modal-dialog"]');
    return {
      closed: !dlg || dlg.getBoundingClientRect().width === 0,
      bodyOverflow: getComputedStyle(document.body).overflow,
    };
  });
  check('backdrop_click_dismisses_and_unlocks', afterBackdrop.closed && afterBackdrop.bodyOverflow !== 'hidden', JSON.stringify(afterBackdrop));

  // Reopen & confirm updates outcome
  await page.click('[data-testid="open-modal"]');
  await page.click('[data-testid="modal-confirm"]');
  const afterConfirm = await page.evaluate(() => ({
    closed: (document.querySelector('[data-testid="modal-dialog"]')?.getBoundingClientRect().width || 0) === 0,
    result: document.querySelector('[data-testid="modal-result"]')?.textContent?.trim(),
  }));
  check('confirm_action_updates_result', afterConfirm.closed && /Archived/i.test(afterConfirm.result || ''), JSON.stringify(afterConfirm));

  // Mobile 390x844
  await page.setViewport(390, 844);
  await page.click('[data-testid="open-modal"]');
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_horizontal_overflow', mOv.ok, mOv.detail);
  const mFits = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="modal-dialog"]')?.getBoundingClientRect();
    return Boolean(r && r.left >= 0 && r.right <= window.innerWidth + 1 && r.width > 240);
  });
  check('mobile_modal_fits_viewport', mFits, `mFits=${mFits}`);
  await saveScreenshot('mobile');
});
