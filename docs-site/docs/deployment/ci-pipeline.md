---
title: "Continuous Integration Pipeline"
description: "PR validation pipeline (pr-ci.yml): path-filtered unit tests, zero-dependency execution, commit status reporting, and gatekeeper enforcement."
---

# Continuous Integration Pipeline

> Automated pre-merge pull request validation pipeline (`.github/workflows/pr-ci.yml`) enforcing path-filtered, zero-dependency unit tests, linting, and build checks before code merges into the `dev` trunk.

---

## Architectural Purpose & Key Guarantees

### The Pre-Merge Quality Invariant
- **Zero External Service Dependencies**: All PR checks run in isolated GitHub Actions runners with no Postgres, LocalStack, or AWS CLI dependencies.
- **Path-Filtered Parallel Execution**: Only components with modified files (`apps/api/**`, `apps/frontend/**`, `apps/worker/**`) are tested, running in parallel. Non-application PRs (e.g., docs or infra-only changes) skip component test jobs and pass cleanly.
- **Concurrency Cancellation**: Runs are grouped by `pr-ci-${{ github.event.pull_request.number || github.ref }}` with `cancel-in-progress: true`, automatically cancelling superseded runs when new commits are pushed.
- **Single Gatekeeper Merge Gate**: The `detect-changes` job sets the `ci/pr-pipeline` commit status to `pending`, and the `always()` gatekeeper job (`pr-ci-status` / `PR CI Status`) aggregates all results, publishes Shields.io badges and a summary table to `$GITHUB_STEP_SUMMARY`, updates `ci/pr-pipeline` to `success` or `failure`, and exits non-zero if any triggered job failed or was cancelled.

---

## PR Validation Sequence Flow

The diagram below illustrates the actual execution lifecycle implemented in `.github/workflows/pr-ci.yml` when a pull request targeting `dev` is `opened`, `synchronize`d, `reopened`, or `ready_for_review`:

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer
    participant GH as GitHub Pull Request
    participant Detect as detect-changes
    participant Parallel as Component Jobs (Parallel)
    participant Gate as pr-ci-status (always)

    Dev->>GH: Open / Update Pull Request against dev
    GH->>Detect: Trigger pr-ci.yml (cancel-in-progress)
    Detect->>GH: Set commit status ci/pr-pipeline = pending
    Detect->>Detect: git diff origin/dev...HEAD (or ACT_CHANGED_FILES)

    par Path-Filtered Execution
        Detect-->>Parallel: apps/api/** -> test-api (Jest unit tests)
        Detect-->>Parallel: apps/frontend/** -> test-frontend (ESLint + Vitest + next build)
        Detect-->>Parallel: apps/worker/** -> test-worker (unittest unit suites)
    end

    Parallel-->>Gate: Component job results (success / failure / skipped)
    Detect-->>Gate: detect-changes result & head_sha
    Gate->>Gate: Generate Shields.io badges & $GITHUB_STEP_SUMMARY
    Gate->>GH: Update commit status ci/pr-pipeline (success / failure)

    alt Any Triggered Job Failed or Cancelled
        Gate-->>GH: Exit 1 (Block Merge)
    else All Triggered Jobs Passed or Skipped
        Gate-->>GH: Exit 0 (Clear Merge Gate)
    end
```

---

## Validation Matrix Across Components

The pipeline evaluates changed paths relative to `origin/${BASE_REF}...HEAD` (defaulting `BASE_REF` to `dev`) and runs only the matching component jobs:

| Component | Job ID | Path Filter | Runtime & Dependencies | Verification Steps |
| :--- | :--- | :--- | :--- | :--- |
| **API Service** | `test-api` | `apps/api/**` | Node.js `24` (`npm ci`, `npx prisma generate`) | `npm test` (`NODE_ENV=local jest`) |
| **Frontend Client** | `test-frontend` | `apps/frontend/**` | Node.js `24` (`npm ci`) | `npm run lint` (`eslint`) → `npm test` (`vitest run`) → `npm run build` (`next build`) |
| **Python Worker** | `test-worker` | `apps/worker/**` | Python `3.11` (`pip install -r requirements-local.txt`) | `python -m unittest` on `test_chunker.py`, `test_embeddings.py`, `test_extractor.py`, `test_settings.py`, `test_storage.py`, `test_worker.py` (`PYTHON_ENV=local`, `EMBEDDING_PROVIDER=local`) |

!!! note "Infrastructure & Helm Validation"
    Integration tests requiring Postgres or LocalStack are excluded from `pr-ci.yml` to keep PR feedback fast and dependency-free. Terraform (`terraform plan`) and Helm (`helm lint` and `helm template`) validations continue to execute within their dedicated CD workflows (`aws-deploy.yml`, `k8s-deploy.yml`, and `helm-cicd.yml`).

---

## Gatekeeper Status & Reporting

The `pr-ci-status` (`PR CI Status`) job runs with `if: always()` after `detect-changes`, `test-api`, `test-frontend`, and `test-worker`:

- **Pass Condition**: `detect-changes` succeeded **and** every component job result is either `success` or `skipped`.
- **Commit Status API**: Posts `state` (`pending` at start, `success` or `failure` at completion) to `repos/${{ github.repository }}/statuses/${head_sha}` under context `ci/pr-pipeline` (skipped automatically when running under `act`).
- **Step Summary**: Appends Shields.io status badges (Overall, API, Frontend, Worker), PR metadata, and a component breakdown table to `$GITHUB_STEP_SUMMARY`.

---

## Local Simulation with `act`

The workflow includes local `act` simulation targets in `.github/workflows/pr-ci/Taskfile.yaml` using event payloads under `.github/workflows/pr-ci/events/` and `ACT_CHANGED_FILES` overrides:

| Task | Description | Event Fixture |
| :--- | :--- | :--- |
| `list` | List all jobs in `pr-ci.yml` | — |
| `test-pr-api` | Simulate `detect-changes` for `apps/api/src/index.ts` | `events/pr-api.json` |
| `test-pr-frontend` | Simulate `detect-changes` for `apps/frontend/src/app/page.tsx` | `events/pr-frontend.json` |
| `test-pr-worker` | Simulate `detect-changes` for `apps/worker/main.py` | `events/pr-worker.json` |
| `test-pr-docs` | Simulate full workflow for docs-only PR (`docs/README.md`) | `events/pr-docs-only.json` |
