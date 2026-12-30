# Cold and cached builds of vite-template-react

2026-12-30, https://github.com/safdarjamal/vite-template-react at `480dc91`, 10 runs each, taking turns, after one warm-up.
Build containers had 2 CPUs and 3072 MB of memory.

| | Cold | Cached | Less time |
| --- | --- | --- | --- |
| Whole deployment, median | 13.2s | 7.0s | 47% |
| Whole deployment, p95 | 26.7s | 7.9s | 70% |
| Install stage, median | 9.1s | 3.1s | 66% |
| Install stage, p95 | 22.3s | 3.4s | 85% |

Cold builds include saving the cache, and cached builds include restoring it. Percentiles interpolate
between the closest runs, so with 10 runs the p95 mostly depends on the slowest one or two.

| Run | Cold total | Cached total | Cold install | Cached install |
| --- | --- | --- | --- | --- |
| 1 | 17.86s | 7.02s | 13.11s | 3.07s |
| 2 | 10.53s | 6.80s | 6.62s | 3.04s |
| 3 | 10.65s | 6.57s | 6.74s | 2.88s |
| 4 | 10.88s | 7.02s | 7.12s | 3.20s |
| 5 | 11.83s | 7.38s | 7.47s | 3.08s |
| 6 | 31.96s | 8.02s | 27.45s | 3.56s |
| 7 | 12.17s | 7.04s | 8.22s | 3.15s |
| 8 | 14.18s | 6.80s | 10.37s | 2.97s |
| 9 | 14.51s | 7.72s | 9.91s | 3.17s |
| 10 | 20.23s | 7.62s | 15.91s | 3.29s |
