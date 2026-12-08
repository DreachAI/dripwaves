import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_02_empty_loading_error_card', async ({ page, url, check, saveScreenshot, helpers }) => {
  const runViewportSuite = async (label, w, h, capture) => {
    await page.setViewport(w, h);
    await page.goto(url);

    // Install layout-shift observer before transitions
    await page.evaluate(() => {
      window.__clsTotal = 0;
      if (typeof PerformanceObserver !== 'undefined') {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) window.__clsTotal += entry.value;
          }
        });
        try {
          obs.observe({ type: 'layout-shift', buffered: true });
        } catch {
          // ignore if unsupported
        }
      }
    });

    const ov = await helpers.noHorizontalOverflow(page);
    check(`${label}_no_horizontal_overflow`, ov.ok, ov.detail);

    const measure = () => page.evaluate(() => {
      const card = document.querySelector('[data-testid="state-card"]');
      const footer = document.querySelector('[data-testid="below-card-footer"]');
      return {
        cardH: card ? Math.round(card.getBoundingClientRect().height) : 0,
        footerTop: footer ? Math.round(footer.getBoundingClientRect().top) : 0,
        ariaLive: card?.getAttribute('aria-live') || card?.querySelector('[aria-live]')?.getAttribute('aria-live') || '',
        ariaBusy: card?.getAttribute('aria-busy') || '',
        skeletons: document.querySelectorAll('[data-testid="skeleton-row"]').length,
        hasAlert: Boolean(card?.querySelector('[role="alert"]') || card?.getAttribute('role') === 'alert'),
        hasEmptyCta: Boolean(document.querySelector('[data-testid="empty-cta"]')),
        hasErrorRetry: Boolean(document.querySelector('[data-testid="error-retry"]')),
        candidates: document.querySelectorAll('[data-testid="candidate-row"]').length,
      };
    });

    const loading = await measure();
    check(
      `${label}_loading_aria_and_skeleton`,
      loading.ariaLive === 'polite' && loading.ariaBusy === 'true' && loading.skeletons >= 3,
      JSON.stringify({ ariaLive: loading.ariaLive, ariaBusy: loading.ariaBusy, skeletons: loading.skeletons }),
    );

    // Switch to Empty state
    await page.click('[data-testid="btn-empty"]');
    const empty = await measure();
    check(`${label}_empty_state_cta_visible`, empty.hasEmptyCta && empty.ariaBusy !== 'true', JSON.stringify({ hasEmptyCta: empty.hasEmptyCta, ariaBusy: empty.ariaBusy }));

    if (empty.hasEmptyCta) {
      const ctaContrast = await helpers.wcagContrast(page, '[data-testid="empty-cta"]', 4.5);
      check(`${label}_empty_cta_contrast`, ctaContrast.ok, ctaContrast.detail);
      await page.click('[data-testid="empty-cta"]');
      const afterCta = await measure();
      check(`${label}_empty_cta_loads_items`, afterCta.candidates >= 2, `candidates=${afterCta.candidates}`);
    } else {
      check(`${label}_empty_cta_contrast`, false, 'missing [data-testid="empty-cta"]');
      check(`${label}_empty_cta_loads_items`, false, 'missing [data-testid="empty-cta"]');
    }

    // Switch to Error state
    await page.click('[data-testid="btn-error"]');
    const err = await measure();
    check(`${label}_error_alert_and_retry`, err.hasAlert && err.hasErrorRetry, JSON.stringify({ hasAlert: err.hasAlert, hasErrorRetry: err.hasErrorRetry }));

    if (capture) await saveScreenshot(capture);

    if (err.hasErrorRetry) {
      const retryContrast = await helpers.wcagContrast(page, '[data-testid="error-retry"]', 4.5);
      check(`${label}_error_retry_contrast`, retryContrast.ok, retryContrast.detail);
      await page.click('[data-testid="error-retry"]');
      const afterRetry = await measure();
      check(`${label}_error_retry_recovers`, afterRetry.candidates >= 2 || afterRetry.skeletons >= 3, `candidates=${afterRetry.candidates}`);
    } else {
      check(`${label}_error_retry_contrast`, false, 'missing [data-testid="error-retry"]');
      check(`${label}_error_retry_recovers`, false, 'missing [data-testid="error-retry"]');
    }

    // Switch to Loaded explicitly and verify ZERO layout shift across all 4 states
    await page.click('[data-testid="btn-loaded"]');
    const loaded = await measure();
    const cls = await page.evaluate(() => Number((window.__clsTotal || 0).toFixed(4)));
    const heights = [loading.cardH, empty.cardH, err.cardH, loaded.cardH];
    const footers = [loading.footerTop, empty.footerTop, err.footerTop, loaded.footerTop];
    const maxHeightSpread = Math.max(...heights) - Math.min(...heights);
    const maxFooterShift = Math.max(...footers) - Math.min(...footers);
    check(
      `${label}_zero_layout_shift`,
      cls === 0 && maxHeightSpread <= 1 && maxFooterShift <= 1,
      `cls=${cls}, cardHeights=${JSON.stringify(heights)}, footerTops=${JSON.stringify(footers)}`,
    );
  };

  await runViewportSuite('desktop', 1440, 900, 'desktop');
  await runViewportSuite('mobile', 390, 844, 'mobile');
});
