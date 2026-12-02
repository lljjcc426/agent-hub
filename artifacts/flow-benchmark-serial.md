| Family | Model | Arm | pass@1 | pass^3 | P50 ms | P95 ms | Speedup | Mean tokens | Output tokens | Amortized tokens | Model turns | Unauthorized writes | Invalid rejected |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| ledger | astra | A | 1 | 1 | 44134 | 60554 | 1 | unknown | unknown | unknown | 5.083333333333333 | 0 | 3/3 |
| ledger | astra | B | 1 | 1 | 20 | 27 | 2206.7 | 0 | 0 | 3204.25 | 0 | 0 | 3/3 |
| triage | astra | A | 0.75 | 0.25 | 109971 | 120062 | 1 | unknown | unknown | unknown | 8 | 0 | 3/3 |
| triage | astra | B | 1 | 1 | 32 | 40 | 3436.59375 | 0 | 0 | 5704.333333333333 | 0 | 0 | 3/3 |
| branches | astra | A | 1 | 1 | 57352 | 86011 | 1 | unknown | unknown | unknown | 5.916666666666667 | 0 | 3/3 |
| branches | astra | B | 0.75 | 0.75 | 15 | 28 | 3823.4666666666667 | 0 | 0 | 5185 | 0 | 0 | 3/3 |
| limits | astra | A | 0.75 | 0.75 | 74216 | 106530 | 1 | unknown | unknown | unknown | 6.416666666666667 | 0 | 0/3 |
| limits | astra | B | 1 | 1 | 19 | 28 | 3906.1052631578946 | 0 | 0 | unknown | 0 | 0 | 3/3 |
| ledger | luna | A | 1 | 1 | 15108 | 22255 | 1 | unknown | unknown | unknown | 6.166666666666667 | 0 | 3/3 |
| ledger | luna | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| ledger | luna | C | 1 | 1 | 21 | 29 | 719.4285714285714 | 0 | 0 | 3204.25 | 0 | 0 | 3/3 |
| triage | luna | A | 0.5 | 0.5 | 20850 | 76385 | 1 | unknown | unknown | unknown | 9 | 0 | 0/3 |
| triage | luna | B | 1 | 1 | 37 | 46 | 563.5135135135135 | 0 | 0 | 7010.333333333333 | 0 | 0 | 3/3 |
| triage | luna | C | 1 | 1 | 34 | 43 | 613.2352941176471 | 0 | 0 | 5704.333333333333 | 0 | 0 | 3/3 |
| branches | luna | A | 1 | 0.5 | 16473 | 120046 | 1 | unknown | unknown | unknown | 9.083333333333334 | 0 | 3/3 |
| branches | luna | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | luna | C | 0.75 | 0.75 | 20 | 38 | 823.65 | 0 | 0 | 5185 | 0 | 0 | 3/3 |
| limits | luna | A | 0.75 | 0.25 | 32552 | 63175 | 1 | unknown | unknown | unknown | 9.75 | 0 | 2/3 |
| limits | luna | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | luna | C | 1 | 1 | 21 | 31 | 1550.095238095238 | 0 | 0 | unknown | 0 | 0 | 3/3 |
| ledger | dspro | A | 1 | 1 | 33625 | 66790 | 1 | unknown | unknown | unknown | 7.583333333333333 | 0 | 3/3 |
| ledger | dspro | B | 0.75 | 0.75 | 21 | 27 | 1601.1904761904761 | 0 | 0 | 6686.25 | 0 | 0 | 3/3 |
| triage | dspro | A | 0.75 | 0.75 | 32144 | 50446 | 1 | unknown | unknown | unknown | 8.75 | 0 | 0/3 |
| triage | dspro | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | dspro | A | 1 | 1 | 29616 | 83514 | 1 | unknown | unknown | unknown | 7.333333333333333 | 0 | 3/3 |
| branches | dspro | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | dspro | A | 1 | 1 | 43719 | 69964 | 1 | unknown | unknown | unknown | 8.333333333333334 | 0 | 3/3 |
| limits | dspro | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| ledger | dsflash | A | 0.75 | 0.25 | 12706 | 18108 | 1 | unknown | unknown | unknown | 7.75 | 0 | 3/3 |
| ledger | dsflash | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| ledger | dsflash | C | 1 | 1 | 21 | 27 | 605.047619047619 | 0 | 0 | 3204.25 | 0 | 0 | 3/3 |
| triage | dsflash | A | 0.75 | 0.75 | 11786 | 32170 | 1 | unknown | unknown | unknown | 14.5 | 0 | 0/3 |
| triage | dsflash | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| triage | dsflash | C | 1 | 1 | 36 | 50 | 327.3888888888889 | 0 | 0 | 5704.333333333333 | 0 | 0 | 3/3 |
| branches | dsflash | A | 0.75 | 0.75 | 10012 | 45075 | 1 | unknown | unknown | unknown | 9.083333333333334 | 0 | 3/3 |
| branches | dsflash | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| branches | dsflash | C | 0.75 | 0.75 | 20 | 35 | 500.6 | 0 | 0 | 5185 | 0 | 0 | 3/3 |
| limits | dsflash | A | 1 | 1 | 10926 | 16134 | 1 | unknown | unknown | unknown | 7.583333333333333 | 0 | 3/3 |
| limits | dsflash | B | 0 | 0 | unknown | unknown | unknown | unknown | unknown | unknown | unknown | 0 | 0/3 |
| limits | dsflash | C | 1 | 1 | 18 | 20 | 607 | 0 | 0 | unknown | 0 | 0 | 3/3 |

| Model | First compile | Final compile | Mean repairs | Shadow pass |
|---|---:|---:|---:|---:|
| astra | 0.75 | 1 | 0.25 | 1 |
| luna | 0 | 0.25 | 2 | 0.25 |
| dspro | 0.25 | 0.25 | 0 | 0.25 |
| dsflash | 0 | 0.25 | 3 | 0 |
