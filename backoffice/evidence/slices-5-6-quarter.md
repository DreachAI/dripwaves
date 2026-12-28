# Slices 5–6: Back-office simulation and chaos campaign

- Simulation code: `53eedeafb69af045b80c8bd2de3e2df2d4acb1a9` in `DreachAI/dripwaves`.
- `drip-v2 origin/main` at campaign start: `7d3515aa1ae662568c85a8b3f267051fef4004ae`; selected through a private mirror. The source checkout was not changed.
- AWS Testbox ran the commands in the order below; the scale ladder is one phase with three commands.
- Evidence: [`slices-5-6-raw.tar.gz`](slices-5-6-raw.tar.gz) contains the command stdout, raw Testbox logs, JSON results, workload files, and all verified shrunken replays.
- **Vertex payroll tax, ADP filings, storage and notification delivery are mocked or not exercised; they are not proven.** A green test runner does not imply a reconciled simulation.

## Campaign verdicts

| Phase | Verdict | Exit | Wall s | Jobs | Unplanted findings | Ceiling only | Blocked acts | Plants killed | Local artifacts |
|---|---|---|---|---|---|---|---|---|---|
| 02-quarter | FAIL | 1 | 71 | 1 | 6 | 14 | 0 | — | `/tmp/opencode/backoffice.q38e2O` |

## Requested foreground quarter follow-up

This run preserves six findings on clean simulation commit `53eedeafb69af045b80c8bd2de3e2df2d4acb1a9`. The final code's independent source check and 25-act replay reproduce the redating refusal with unchanged hours and a recovery; the other five findings are fixture/model issues described in [foreground verification](slices-5-6-foreground.md). This run is not represented as a pass. It completed all 913 acts and checked I1–I13 with 14 ceiling-only notes and zero blocked acts.

## Mutation self-test

| Plant | Designated invariant | Control | Killed |
|---|---|---|---|

## Scale and resource ceilings

Client SQL counts include the harness probes and transaction wrapper. Operation telemetry counts SQL inside the product handler; its `over` bit is the product's advisory 50-statement threshold, not a hard limit. The p95s below use each run's observed calls (an initial press and a replay are different observations). `#double` measures the complete concurrent group. The RSS is the Vitest process high-water mark; container peak includes PostgreSQL, child processes and page cache.

| Phase | All client SQL | Node RSS MiB | Container peak MiB | Container max MiB | memory.events |
|---|---|---|---|---|---|

| Phase | Operation | Samples | p50 ms | p95 ms | SQL | p95 SQL | Product max SQL | Product over/total |
|---|---|---|---|---|---|---|---|---|

## Quarter, chaos, scale and ACH boundary findings

### quarter-1 — FAIL

42 workers, 3 legal employers, 7 clients, 2 vendors, 913 declared acts. Workweeks: 2026-10-04, 2026-10-11, 2026-10-18, 2026-10-25, 2026-11-01, 2026-11-08, 2026-11-15, 2026-11-22, 2026-11-29, 2026-12-06, 2026-12-13, 2026-12-20, 2026-12-27, 2027-01-03. Clock: shifted; 37 clock comparisons.

Comparisons: I1 ×892, I2 ×149, I3 ×104, I4 ×154, I5 ×577, I6 ×511, I7 ×6, I8 ×2183, I9 ×7, I10 ×345, I11 ×2, I12 ×1023, I13 ×9.
Ceiling-only (not findings): 14; raw exact expectations and deltas: `02-quarter/report.json`. Blocked acts: 0.

Observed ceiling range: +1¢ to +3¢.

| Invariant/check | Count | First act | Expected | Actual |
|---|---|---|---|---|
| I1 meal: unexpected refusal or crash (invalid_input) | 1 | 198 | `"expected operation to complete"` | `"backoffice.confirm_meal: expected confirmed, got {\"status\":\"refused\",\"reason\":\"invalid_input\",\"line\":\"meal: confirmedCompanyId: not a field\"}"` |
| I12 redate: unexpected refusal or crash (conflict) | 1 | 393 | `"expected operation to complete"` | `"backoffice.redate_paychecks: expected redated, got {\"status\":\"refused\",\"reason\":\"conflict\",\"line\":\"This week's hours have changed. Issue any new paychecks first, or discard these and issue the run again.\"}"` |
| I1 gross quote: worker-N | 1 | 395 | `"1400.00"` (exact 1400/1) | `"1392.00"` |
| I5 authorized payroll recovery: worker-N | 1 | 395 | `"0.00"` | `"8.00"` |
| I5 overpaid source week offers recovery, not a second paycheck | 2 | 462 | `[false, "28.00"]` | `[false, null]` |

## Epistemic coverage by live route

`PROVEN` is an independently checked output in these workloads, not whole-route or regulatory proof. `EXERCISED_ONLY` includes expected refusals, and asserts no broader correctness. `NOT_IMPLEMENTED` in this table means no implemented exercise proved it in the listed campaign. `FAIL` surfaces an observed comparison/refusal; see triage for attribution and cascades. Mutation jobs do not contribute to coverage.

| Route | Quarter |
|---|---|
| ats/claudeOperations/ats.columns | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.jobs | NOT_IMPLEMENTED |
| ats/claudeOperations/ats.move | NOT_IMPLEMENTED |
| ats/lanes/blob | NOT_IMPLEMENTED |
| ats/lanes/document | NOT_IMPLEMENTED |
| ats/lanes/twilio_verify | NOT_IMPLEMENTED |
| ats/links/ats.clock | NOT_IMPLEMENTED |
| ats/links/ats.clock_language | NOT_IMPLEMENTED |
| ats/links/ats.offer | NOT_IMPLEMENTED |
| ats/links/ats.offer_letter | NOT_IMPLEMENTED |
| ats/links/ats.portal | EXERCISED_ONLY |
| ats/links/ats.portal_approve | PROVEN |
| ats/links/ats.portal_approve_all | PROVEN |
| ats/links/ats.portal_order | NOT_IMPLEMENTED |
| ats/links/ats.portal_vendor | NOT_IMPLEMENTED |
| ats/links/ats.punch | EXERCISED_ONLY |
| ats/links/ats.rate | NOT_IMPLEMENTED |
| ats/links/ats.request_deletion | NOT_IMPLEMENTED |
| ats/links/ats.sign_eligibility | PROVEN |
| ats/links/ats.submittal | NOT_IMPLEMENTED |
| ats/links/ats.worker_credential | NOT_IMPLEMENTED |
| ats/operations/ats.aca_people | NOT_IMPLEMENTED |
| ats/operations/ats.add | NOT_IMPLEMENTED |
| ats/operations/ats.add_paper | NOT_IMPLEMENTED |
| ats/operations/ats.add_write_up | NOT_IMPLEMENTED |
| ats/operations/ats.advert_draft | NOT_IMPLEMENTED |
| ats/operations/ats.apply_call_stage | NOT_IMPLEMENTED |
| ats/operations/ats.approve_hours | PROVEN |
| ats/operations/ats.ask_interview_time | NOT_IMPLEMENTED |
| ats/operations/ats.backdoor_hires | NOT_IMPLEMENTED |
| ats/operations/ats.book_and_reply | NOT_IMPLEMENTED |
| ats/operations/ats.build_call_list | NOT_IMPLEMENTED |
| ats/operations/ats.call_list | NOT_IMPLEMENTED |
| ats/operations/ats.cards | NOT_IMPLEMENTED |
| ats/operations/ats.client_replies | NOT_IMPLEMENTED |
| ats/operations/ats.client_report | NOT_IMPLEMENTED |
| ats/operations/ats.close_board | NOT_IMPLEMENTED |
| ats/operations/ats.columns | NOT_IMPLEMENTED |
| ats/operations/ats.company_matches | NOT_IMPLEMENTED |
| ats/operations/ats.copy_recipients | NOT_IMPLEMENTED |
| ats/operations/ats.cv | NOT_IMPLEMENTED |
| ats/operations/ats.delete_note | NOT_IMPLEMENTED |
| ats/operations/ats.draft_advert | NOT_IMPLEMENTED |
| ats/operations/ats.draft_call_submittal | NOT_IMPLEMENTED |
| ats/operations/ats.draft_follow_up | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hotlist | NOT_IMPLEMENTED |
| ats/operations/ats.draft_hours_question | NOT_IMPLEMENTED |
| ats/operations/ats.draft_recipients | NOT_IMPLEMENTED |
| ats/operations/ats.draft_runner_up | NOT_IMPLEMENTED |
| ats/operations/ats.edit_card | NOT_IMPLEMENTED |
| ats/operations/ats.edit_job | PROVEN |
| ats/operations/ats.edit_jobs | NOT_IMPLEMENTED |
| ats/operations/ats.edit_recruiter_search | NOT_IMPLEMENTED |
| ats/operations/ats.edit_step_words | NOT_IMPLEMENTED |
| ats/operations/ats.eeo_report | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_jobs | NOT_IMPLEMENTED |
| ats/operations/ats.end_client_leads | NOT_IMPLEMENTED |
| ats/operations/ats.end_placement | NOT_IMPLEMENTED |
| ats/operations/ats.erase_person | NOT_IMPLEMENTED |
| ats/operations/ats.export_i9 | NOT_IMPLEMENTED |
| ats/operations/ats.fill | NOT_IMPLEMENTED |
| ats/operations/ats.find | NOT_IMPLEMENTED |
| ats/operations/ats.find_intent | NOT_IMPLEMENTED |
| ats/operations/ats.home_report | NOT_IMPLEMENTED |
| ats/operations/ats.hours | NOT_IMPLEMENTED |
| ats/operations/ats.idle_clients | NOT_IMPLEMENTED |
| ats/operations/ats.import_hours | PROVEN |
| ats/operations/ats.injury_claims | NOT_IMPLEMENTED |
| ats/operations/ats.job_from_call | NOT_IMPLEMENTED |
| ats/operations/ats.jobs | NOT_IMPLEMENTED |
| ats/operations/ats.mark_attendance | PROVEN |
| ats/operations/ats.mark_leads | NOT_IMPLEMENTED |
| ats/operations/ats.mark_submitted | NOT_IMPLEMENTED |
| ats/operations/ats.match | NOT_IMPLEMENTED |
| ats/operations/ats.match_run | NOT_IMPLEMENTED |
| ats/operations/ats.matches | NOT_IMPLEMENTED |
| ats/operations/ats.merge | NOT_IMPLEMENTED |
| ats/operations/ats.move | EXERCISED_ONLY |
| ats/operations/ats.new_hire | NOT_IMPLEMENTED |
| ats/operations/ats.newest | NOT_IMPLEMENTED |
| ats/operations/ats.offer_draft | NOT_IMPLEMENTED |
| ats/operations/ats.offer_shift | NOT_IMPLEMENTED |
| ats/operations/ats.open_lead_batch | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_preview | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_report | NOT_IMPLEMENTED |
| ats/operations/ats.pipeline_update | NOT_IMPLEMENTED |
| ats/operations/ats.pitch | NOT_IMPLEMENTED |
| ats/operations/ats.placement | EXERCISED_ONLY |
| ats/operations/ats.placement_report | NOT_IMPLEMENTED |
| ats/operations/ats.placements | NOT_IMPLEMENTED |
| ats/operations/ats.post | NOT_IMPLEMENTED |
| ats/operations/ats.preview_weeks | EXERCISED_ONLY |
| ats/operations/ats.publish | NOT_IMPLEMENTED |
| ats/operations/ats.publish_report_page | NOT_IMPLEMENTED |
| ats/operations/ats.record_claim | NOT_IMPLEMENTED |
| ats/operations/ats.record_hours | EXERCISED_ONLY |
| ats/operations/ats.record_leave | NOT_IMPLEMENTED |
| ats/operations/ats.release_hours_billing | NOT_IMPLEMENTED |
| ats/operations/ats.remind_approvers | NOT_IMPLEMENTED |
| ats/operations/ats.remind_worker | NOT_IMPLEMENTED |
| ats/operations/ats.remove | NOT_IMPLEMENTED |
| ats/operations/ats.remove_attendance | PROVEN |
| ats/operations/ats.report_page | NOT_IMPLEMENTED |
| ats/operations/ats.report_rows | NOT_IMPLEMENTED |
| ats/operations/ats.resend_booking | NOT_IMPLEMENTED |
| ats/operations/ats.schedule | NOT_IMPLEMENTED |
| ats/operations/ats.scorecard | NOT_IMPLEMENTED |
| ats/operations/ats.scorecards | NOT_IMPLEMENTED |
| ats/operations/ats.screen_answers | NOT_IMPLEMENTED |
| ats/operations/ats.screen_shortlist | NOT_IMPLEMENTED |
| ats/operations/ats.screens | NOT_IMPLEMENTED |
| ats/operations/ats.send_placement_text | PROVEN |
| ats/operations/ats.set_stages | NOT_IMPLEMENTED |
| ats/operations/ats.share_portal | EXERCISED_ONLY |
| ats/operations/ats.share_scorecard | NOT_IMPLEMENTED |
| ats/operations/ats.skip_waiting | NOT_IMPLEMENTED |
| ats/operations/ats.start_call_list | NOT_IMPLEMENTED |
| ats/operations/ats.start_screener | NOT_IMPLEMENTED |
| ats/operations/ats.submit | NOT_IMPLEMENTED |
| ats/operations/ats.submitted_cards | NOT_IMPLEMENTED |
| ats/operations/ats.tag | NOT_IMPLEMENTED |
| ats/operations/ats.team_report | NOT_IMPLEMENTED |
| ats/operations/ats.waiting | NOT_IMPLEMENTED |
| ats/operations/ats.workspace_report | NOT_IMPLEMENTED |
| ats/publics/ats.apply | NOT_IMPLEMENTED |
| ats/publics/ats.careers | NOT_IMPLEMENTED |
| ats/publics/ats.request_clock_code | NOT_IMPLEMENTED |
| ats/publics/ats.verify_clock_code | NOT_IMPLEMENTED |
| ats/publics/ats.worker_link | NOT_IMPLEMENTED |
| ats/routes/event.screen | NOT_IMPLEMENTED |
| ats/routes/run.clock_code | NOT_IMPLEMENTED |
| ats/routes/run.erase | NOT_IMPLEMENTED |
| ats/routes/run.export | NOT_IMPLEMENTED |
| ats/routes/run.match | NOT_IMPLEMENTED |
| ats/settles/ats.ask_interview_time | NOT_IMPLEMENTED |
| ats/settles/ats.company_matches | NOT_IMPLEMENTED |
| ats/settles/ats.cv | NOT_IMPLEMENTED |
| ats/settles/ats.find | NOT_IMPLEMENTED |
| ats/settles/ats.find_intent | NOT_IMPLEMENTED |
| ats/settles/ats.offer_draft | NOT_IMPLEMENTED |
| ats/settles/ats.submit | NOT_IMPLEMENTED |
| backoffice/lanes/ach | PROVEN |
| backoffice/lanes/invoice | NOT_IMPLEMENTED |
| backoffice/lanes/kanmon | NOT_IMPLEMENTED |
| backoffice/lanes/tax_ids | NOT_IMPLEMENTED |
| backoffice/lanes/vertex | MOCKED (not proven) |
| backoffice/links/backoffice.pay_stubs | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoice_pdf | NOT_IMPLEMENTED |
| backoffice/links/backoffice.portal_invoices | NOT_IMPLEMENTED |
| backoffice/links/backoffice.save_worker_payroll | PROVEN |
| backoffice/links/backoffice.worker_payroll | EXERCISED_ONLY |
| backoffice/links/backoffice.worker_w4 | NOT_IMPLEMENTED |
| backoffice/operations/ats.fees | NOT_IMPLEMENTED |
| backoffice/operations/ats.wc_hours | PROVEN |
| backoffice/operations/backoffice.adjust_sick_balance | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.commissions | EXERCISED_ONLY |
| backoffice/operations/backoffice.compare_payroll | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.compare_payroll_opening | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.confirm_meal | FAIL |
| backoffice/operations/backoffice.confirm_payroll_opening | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_payroll_opening | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.correct_wc | PROVEN |
| backoffice/operations/backoffice.discard_paycheck | PROVEN |
| backoffice/operations/backoffice.download_accounting | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.download_ach | EXERCISED_ONLY |
| backoffice/operations/backoffice.download_positive_pay | PROVEN |
| backoffice/operations/backoffice.draft_invoice | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.draft_statement | PROVEN |
| backoffice/operations/backoffice.draft_unemployment_response | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.edit_i9 | PROVEN |
| backoffice/operations/backoffice.edit_payroll | EXERCISED_ONLY |
| backoffice/operations/backoffice.export_accounting | PROVEN |
| backoffice/operations/backoffice.finance_invoices | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.give_back_deduction | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.hours | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.import_payroll_opening | PROVEN |
| backoffice/operations/backoffice.invoice | EXERCISED_ONLY |
| backoffice/operations/backoffice.invoice_aging | PROVEN |
| backoffice/operations/backoffice.invoice_pdf | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.invoices | PROVEN |
| backoffice/operations/backoffice.issue_invoice | PROVEN |
| backoffice/operations/backoffice.issue_paychecks | PROVEN |
| backoffice/operations/backoffice.issue_vendor_bills | EXERCISED_ONLY |
| backoffice/operations/backoffice.kanmon_connect | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.lock_paychecks | EXERCISED_ONLY |
| backoffice/operations/backoffice.mark_ach_sent | EXERCISED_ONLY |
| backoffice/operations/backoffice.mark_paycheck_paid_by_check | PROVEN |
| backoffice/operations/backoffice.pay_register | PROVEN |
| backoffice/operations/backoffice.pay_run | FAIL |
| backoffice/operations/backoffice.pay_vendor_bills | EXERCISED_ONLY |
| backoffice/operations/backoffice.payroll_clients | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.payroll_opening_correction | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.po_usage | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_invoice_credit | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_payment | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.preview_wc_correction | PROVEN |
| backoffice/operations/backoffice.redate_paychecks | FAIL |
| backoffice/operations/backoffice.release_opening_week | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.report | PROVEN |
| backoffice/operations/backoffice.resolve_overpayment | PROVEN |
| backoffice/operations/backoffice.retry_ach | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.reverse_payment | PROVEN |
| backoffice/operations/backoffice.review_pay_run_hours | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.review_payroll_opening | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.sales_tax | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.save_unemployment_claim | PROVEN |
| backoffice/operations/backoffice.sick_leave | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.statements | PROVEN |
| backoffice/operations/backoffice.tax_owed | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unbilled | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.undo_ach_sent | EXERCISED_ONLY |
| backoffice/operations/backoffice.unemployment_claim_list | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.unemployment_claims | PROVEN |
| backoffice/operations/backoffice.unemployment_notice | NOT_IMPLEMENTED |
| backoffice/operations/backoffice.vendor_bills | PROVEN |
| backoffice/operations/backoffice.void_ach | EXERCISED_ONLY |
| backoffice/operations/backoffice.void_paycheck | PROVEN |
| backoffice/routes/run.ach_prepare | PROVEN |
| backoffice/routes/run.pay_review | NOT_IMPLEMENTED |
| backoffice/routes/run.pay_tax | PROVEN |
| backoffice/routes/run.tax_match | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.compare_payroll | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.download_ach | EXERCISED_ONLY |
| backoffice/settles/backoffice.draft_invoice | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.draft_statement | PROVEN |
| backoffice/settles/backoffice.finance_invoices | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.import_payroll_opening | PROVEN |
| backoffice/settles/backoffice.invoice_pdf | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.kanmon_connect | NOT_IMPLEMENTED |
| backoffice/settles/backoffice.review_payroll_opening | NOT_IMPLEMENTED |
| backoffice/workerOnly/backoffice.match_tax_ids | NOT_IMPLEMENTED |
| provider/ADP filings | MOCKED (not proven) |
