# AGENTS.md

Project-level lesson log for 9Router. Append new pitfalls here after each
execution per the project's Persistent Memory Capture rule.

| Date | Error / Pitfall Encountered | Technical Root Cause | Prevention & Resolution Strategy |
| :--- | :--- | :--- | :--- |
| 2026-08-03 | `/api/headroom/proxy/dashboard` returns `403 {"error":"Local only: CLI token required"}` on localhost in Docker deployments | Docker port-forwarding makes every host request arrive from the container bridge gateway IP (private range); `isLocalRequest()` in `src/dashboardGuard.js` only accepts loopback peers, so genuine host browsers look remote | Added opt-in `DOCKER_LOCAL_TRUST=true` (treat RFC1918 peers as local) paired with loopback-only port binding (`127.0.0.1:20128:20128`) in `docker-compose.yml`; keep the env off by default, keep Origin/CSRF + auth checks intact, and document in `DOCKER.md` |
