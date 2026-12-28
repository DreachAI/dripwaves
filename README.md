# dripwaves

`backoffice/run.sh` runs a make-believe staffing firm against real `drip-v2` code on the AWS testbox: hours, bills, paychecks, bank files, leave, fees, reports and who may press what. It compares every cent with a separate set of books (`backoffice/oracle.ts`, which imports nothing). Profiles: `quick`, `quarter`, `guards`, `chaos`, `scale`, and `--self-test`, which plants bugs and must catch each one. Expected cents: `backoffice/expected.md`. Results: `backoffice/evidence/`.
