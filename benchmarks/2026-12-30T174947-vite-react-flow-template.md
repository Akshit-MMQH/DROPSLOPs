# Cold and cached builds of vite-react-flow-template

2026-12-30, https://github.com/xyflow/vite-react-flow-template at `e3a1d0c`, 10 runs each, taking turns, after one warm-up.
Build containers had 2 CPUs and 3072 MB of memory.

| | Cold | Cached | Less time |
| --- | --- | --- | --- |
| Whole deployment, median | 27.9s | 11.9s | 58% |
| Whole deployment, p95 | 70.2s | 17.9s | 75% |
| Install stage, median | 21.5s | 5.6s | 74% |
| Install stage, p95 | 63.7s | 6.9s | 89% |

Cold builds include saving the cache, and cached builds include restoring it. Percentiles interpolate
between the closest runs, so with 10 runs the p95 mostly depends on the slowest one or two.

| Run | Cold total | Cached total | Cold install | Cached install |
| --- | --- | --- | --- | --- |
| 1 | 26.89s | 10.83s | 20.19s | 5.17s |
| 2 | 24.11s | 10.86s | 18.36s | 5.16s |
| 3 | 83.83s | 12.19s | 76.86s | 6.01s |
| 4 | 24.79s | 11.54s | 18.28s | 5.55s |
| 5 | 28.78s | 13.90s | 22.75s | 7.35s |
| 6 | 22.98s | 11.41s | 17.14s | 5.52s |
| 7 | 27.09s | 21.15s | 19.89s | 6.43s |
| 8 | 53.57s | 10.85s | 47.69s | 5.01s |
| 9 | 33.08s | 12.17s | 27.09s | 5.57s |
| 10 | 41.54s | 12.84s | 35.56s | 6.32s |
