# Visual / UI & Layout Benchmark Suite (`DRPTR-33`)

10 self-contained HTML + CSS + TypeScript-checked (`tsc --noEmit`) UI tasks (3 Easy, 4 Medium, 3 Hard) verified in a real headless browser across `1440×900` desktop and `390×844` mobile viewports, with real PNG screenshots saved to `<out_dir>/<task_id>_desktop_1440.png` and `<task_id>_mobile_390.png`.

## Tasks
- **Easy (3):** `vis_01_status_badge_bar`, `vis_02_empty_loading_error_card`, `vis_03_compact_metric_strip`
- **Medium (4):** `vis_04_cmdk_palette`, `vis_05_alerts_settings_panel`, `vis_06_sticky_data_table`, `vis_07_modal_focus_trap`
- **Hard (3):** `vis_08_kanban_pipeline`, `vis_09_side_by_side_diff_ui`, `vis_10_workspace_shell_layout`

## Usage
```bash
# Detect browser runtime (Playwright -> local Chrome CDP -> Daytona)
python3 coding/benchmarks/visual/runner.py --check-env

# Verify all 10 starters FAIL and all 10 golds PASS + capture 20 PNG screenshots
python3 coding/benchmarks/visual/runner.py --verify-all --out-dir /tmp/opencode/visual-bench-screenshots

# Grade a single candidate HTML submission
python3 coding/benchmarks/visual/runner.py --task vis_04_cmdk_palette --html path/to/candidate.html --out-dir /tmp/opencode/visual-eval
```
