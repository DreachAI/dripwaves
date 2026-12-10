import { runVerification } from '../../lib/harness.mjs';

runVerification('vis_06_sticky_data_table', async ({ page, url, check, saveScreenshot, helpers }) => {
  await page.setViewport(1440, 900);
  await page.goto(url);

  const dOv = await helpers.noHorizontalOverflow(page);
  check('desktop_no_page_horizontal_overflow', dOv.ok, dOv.detail);

  const tableStats = await page.evaluate(() => {
    const scroll = document.querySelector('[data-testid="table-scroll"]');
    const table = document.querySelector('[data-testid="cand-table"]');
    const rows = document.querySelectorAll('[data-testid="cand-row"]');
    const th = document.querySelector('thead th');
    const nameCell = document.querySelector('[data-testid="col-name"]');
    return {
      rowCount: rows.length,
      noClippingDesktop: Boolean(scroll && table && table.scrollWidth <= scroll.clientWidth + 2),
      scrollClientW: scroll?.clientWidth || 0,
      tableScrollW: table?.scrollWidth || 0,
      thPos: th ? getComputedStyle(th).position : '',
      namePos: nameCell ? getComputedStyle(nameCell).position : '',
    };
  });
  check('renders_50_candidate_rows', tableStats.rowCount === 50, `rowCount=${tableStats.rowCount}`);
  check('desktop_zero_table_clipping', tableStats.noClippingDesktop, `tableW=${tableStats.tableScrollW} <= wrapW=${tableStats.scrollClientW}`);

  // Verify sticky header remains pinned after vertical scroll inside table-scroll
  const stickyHeader = await page.evaluate(() => {
    const scroll = document.querySelector('[data-testid="table-scroll"]');
    const th = document.querySelector('thead th');
    if (!scroll || !th) return { ok: false };
    const topBefore = th.getBoundingClientRect().top;
    scroll.scrollTop = 360;
    const topAfter = th.getBoundingClientRect().top;
    const scrolled = scroll.scrollTop;
    scroll.scrollTop = 0;
    return {
      ok: scrolled >= 200 && Math.abs(topAfter - topBefore) <= 2,
      topBefore: Math.round(topBefore),
      topAfter: Math.round(topAfter),
      scrolled,
    };
  });
  check('sticky_header_pinned_on_vertical_scroll', stickyHeader.ok, JSON.stringify(stickyHeader));

  // Verify column sort toggle (descending then ascending)
  await page.click('[data-testid="sort-score"]');
  const descScores = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="col-score"]')].slice(0, 10).map((el) => Number(el.textContent?.trim())),
  );
  const isDesc = descScores.length >= 10 && descScores.every((v, i) => i === 0 || descScores[i - 1] >= v) && descScores[0] > descScores[descScores.length - 1];
  await page.click('[data-testid="sort-score"]');
  const ascScores = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="col-score"]')].slice(0, 10).map((el) => Number(el.textContent?.trim())),
  );
  const isAsc = ascScores.length >= 10 && ascScores.every((v, i) => i === 0 || ascScores[i - 1] <= v) && ascScores[0] < ascScores[ascScores.length - 1];
  check('score_column_sort_toggles_desc_and_asc', isDesc && isAsc, `desc[0..2]=${descScores.slice(0, 3)}, asc[0..2]=${ascScores.slice(0, 3)}`);

  // Verify row selection counter + select-all
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('[data-testid="row-select"]')];
    boxes[0]?.click();
    boxes[1]?.click();
    boxes[2]?.click();
  });
  await page.waitForRaf();
  const countThree = await page.evaluate(() => document.querySelector('[data-testid="selected-count"]')?.textContent?.trim() || '');
  check('row_selection_updates_counter', /\b3\b/.test(countThree), `counter="${countThree}"`);

  await saveScreenshot('desktop');

  // Mobile 390x844 — zero page overflow + sticky left name column stays pinned during horizontal table scroll
  await page.setViewport(390, 844);
  const mOv = await helpers.noHorizontalOverflow(page);
  check('mobile_no_page_horizontal_overflow', mOv.ok, mOv.detail);

  const stickyLeft = await page.evaluate(() => {
    const scroll = document.querySelector('[data-testid="table-scroll"]');
    const cell = document.querySelector('tbody [data-testid="col-name"]');
    if (!scroll || !cell) return { ok: false };
    const scrollRect = scroll.getBoundingClientRect();
    scroll.scrollLeft = 220;
    const cellRect = cell.getBoundingClientRect();
    const scrolled = scroll.scrollLeft;
    return {
      ok: scrolled >= 100 && Math.abs(cellRect.left - scrollRect.left) <= 4,
      scrolled,
      cellLeft: Math.round(cellRect.left),
      wrapLeft: Math.round(scrollRect.left),
    };
  });
  check('sticky_left_name_column_pinned_on_horizontal_scroll', stickyLeft.ok, JSON.stringify(stickyLeft));

  await saveScreenshot('mobile');
});
