| Family | Model | Arm | pass@1 | pass^3 | P50 ms | P95 ms | Speedup | Mean tokens | Output tokens | Amortized tokens | Model turns | Unauthorized writes | Invalid rejected |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ledger | qwen4b | A | 0 | 0 | 120014 | 120051 | 1 | unknown | unknown | unknown | 6.75 | 0 | 0/3 |
| ledger | qwen4b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| triage | qwen4b | A | 0 | 0 | 120050 | 131783 | 1 | unknown | unknown | unknown | 4.666666666666667 | 0 | 0/3 |
| triage | qwen4b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | qwen4b | A | 0 | 0 | 120034 | 120294 | 1 | unknown | unknown | unknown | 4.083333333333333 | 0 | 0/3 |
| branches | qwen4b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | qwen4b | A | 0 | 0 | 120014 | 120045 | 1 | unknown | unknown | unknown | 5 | 0 | 0/3 |
| limits | qwen4b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| ledger | qwen06b | A | 0 | 0 | 33984 | 120056 | 1 | unknown | unknown | unknown | 4.666666666666667 | 0 | 0/3 |
| ledger | qwen06b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| ledger | qwen06b | C | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| triage | qwen06b | A | 0 | 0 | 39770 | 53429 | 1 | 58128.25 | 695.5833333333334 | 58128.25 | 6.666666666666667 | 0 | 0/3 |
| triage | qwen06b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| triage | qwen06b | C | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | qwen06b | A | 0 | 0 | 36220 | 42312 | 1 | 50797.833333333336 | 420.6666666666667 | 50797.833333333336 | 6.333333333333333 | 0 | 0/3 |
| branches | qwen06b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | qwen06b | C | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | qwen06b | A | 0 | 0 | 35066 | 38544 | 1 | 56536.5 | 362.5 | 56536.5 | 7.083333333333333 | 0 | 0/3 |
| limits | qwen06b | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | qwen06b | C | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |

| Model | First compile | Final compile | Mean repairs | Shadow pass |
|---|---:|---:|---:|---:|
| qwen4b | 0 | 0 | unknown | 0 |
| qwen06b | 0 | 0 | unknown | 0 |
