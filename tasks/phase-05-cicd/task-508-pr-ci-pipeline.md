# Task 508: PR-Based CI Pipeline for `dev` Branch (`pr-ci.yml`)

## 1. Goal

Implement a Pull Request–gated Continuous Integration (CI) pipeline in `.github/workflows/pr-ci.yml` targeting the `dev` branch, paired with GitHub Branch Protection / Ruleset governance so developers cannot push directly to `dev` and can only merge PRs once all relevant unit tests pass.

This pipeline enforces:

1. **Immediate Execution on Conflict-Free PRs**: Triggers automatically on `pull_request` events (`opened`, `synchronize`, `reopened`, `ready_for_review`) targeting `dev`. GitHub Actions natively skips `pull_request` workflow runs when merge conflicts exist.
2. **Path-Based Selective Testing**: Inspects changed files between `origin/dev` and `HEAD` and triggers test jobs **only** for modified application components (`apps/api/**`, `apps/frontend/**`, `apps/worker/**`). Changes outside those directories (e.g., `docs/`, `tasks/`, `README.md`) skip test execution while still passing the required gatekeeper check.
3. **Parallel Cross-Component Execution**: Component jobs (`test-api`, `test-frontend`, `test-worker`) run in parallel when multiple components are modified in the same PR.
4. **Zero External Service Dependencies**: Runs fast, isolated unit tests (`jest`, `vitest`, `unittest`) with no Postgres, LocalStack, or AWS CLI dependencies.
5. **Explicit PR Commit Status Updates**: Updates the PR head commit status (`ci/pr-pipeline`) to `pending` at pipeline start and `success` or `failure` upon completion via the GitHub Commit Statuses API.
6. **Single Gatekeeper Check for Branch Protection**: A final `pr-ci-status` aggregator job (`if: always()`) acts as the sole required status check in `dev` branch protection, preventing PR merges if any triggered job fails or is cancelled, while allowing merges when non-code PRs skip component jobs.
7. **Status Badges & Rich `$GITHUB_STEP_SUMMARY`**: Generates `shields.io` status badges (for `Overall`, `API`, `Frontend`, and `Worker`) and a structured Markdown summary table in `$GITHUB_STEP_SUMMARY` detailing per-component outcomes and commit metadata.

---

## 2. Prerequisites & Architecture References

* **Existing CI/CD Workflows**:
  * [api-worker-cicd.yml](file:///Users/parth/RAG/Document%20Intelligence%20Platform/.github/workflows/api-worker-cicd.yml) (pinned action SHAs, Node/Python conventions)
  * [frontend-deploy.yml](file:///Users/parth/RAG/Document%20Intelligence%20Platform/.github/workflows/frontend-deploy.yml)
  * [helm-cicd.yml](file:///Users/parth/RAG/Document%20Intelligence%20Platform/.github/workflows/helm-cicd.yml)
* **Component Unit Test Suites**:
  * [apps/api/package.json](file:///Users/parth/RAG/Document%20Intelligence%20Platform/apps/api/package.json) (`npm test`)
  * [apps/frontend/package.json](file:///Users/parth/RAG/Document%20Intelligence%20Platform/apps/frontend/package.json) (`npm run lint`, `npm test`, `npm run build`)
  * [apps/worker/requirements-local.txt](file:///Users/parth/RAG/Document%20Intelligence%20Platform/apps/worker/requirements-local.txt) and `apps/worker/tests/` (`unittest` unit test modules)
* **Pinned GitHub Action SHAs** (match existing workflows):
  * `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (`v7.0.1`)
  * `actions/setup-node@820762786026740c76f36085b0efc47a31fe5020` (`v7.0.0`)
  * `actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97` (`v7.0.0`)

---

## 3. Workflow Trigger & Concurrency Configuration

```yaml
name: PR CI Pipeline

on:
  pull_request:
    branches:
      - dev
    types:
      - opened
      - synchronize
      - reopened
      - ready_for_review

concurrency:
  group: pr-ci-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

permissions:
  contents: read
  pull-requests: write
  statuses: write
```

> **Note on Merge Conflicts**: GitHub Actions does not create a merge ref (`refs/pull/<number>/merge`) or trigger `pull_request` workflows when a PR has merge conflicts. Once conflicts are resolved and pushed, `synchronize` fires automatically.

---

## 4. Pipeline Architecture & Execution Flow

```mermaid
flowchart TD
    PR["PR Event (opened / synchronize / reopened)<br/>Target: dev (conflict-free)"] --> Detect["Job 1: detect-changes<br/>1. Set commit status 'ci/pr-pipeline' = pending<br/>2. git diff --name-only origin/dev...HEAD<br/>3. Output booleans: api, frontend, worker"]

    Detect -->|"api == 'true'"| TestAPI["Job 2a: test-api (Parallel)<br/>1. npm ci & prisma generate<br/>2. Unit: npm test (jest)"]

    Detect -->|"frontend == 'true'"| TestFE["Job 2b: test-frontend (Parallel)<br/>1. npm ci<br/>2. Lint: npm run lint<br/>3. Unit: npm test (vitest)<br/>4. Build: npm run build"]

    Detect -->|"worker == 'true'"| TestWK["Job 2c: test-worker (Parallel)<br/>1. pip install -r requirements-local.txt<br/>2. Unit: python -m unittest (non-integration)"]

    Detect -->|"None changed"| NoOp["No component jobs triggered"]

    TestAPI & TestFE & TestWK & NoOp --> Gate["Job 3: pr-ci-status (if: always())<br/>1. Evaluate job results (fail if any != success/skipped)<br/>2. Update PR commit status (success / failure)<br/>3. Generate Shields.io Badges<br/>4. Write Summary to GITHUB_STEP_SUMMARY<br/>5. Exit 1 on failure to block PR merge"]
```

---

## 5. Detailed Job Specifications

### 5.1 Job 1: `detect-changes`
* Sets `ci/pr-pipeline` commit status to `pending` on `${{ github.event.pull_request.head.sha }}` (skipped under `act`).
* Checks out with `fetch-depth: 0` and diffs `origin/${{ github.base_ref }}...HEAD` (or `ACT_CHANGED_FILES` under `act`) to output `api`, `frontend`, `worker`, `any_changed`, and `head_sha`.

### 5.2 Job 2a: `test-api`
* Runs when `needs.detect-changes.outputs.api == 'true'`.
* Zero external services. Runs `npm ci && npx prisma generate` and `npm test` in `apps/api`.

### 5.3 Job 2b: `test-frontend`
* Runs when `needs.detect-changes.outputs.frontend == 'true'`.
* Zero external services. Runs `npm ci`, `npm run lint`, `npm test`, and `npm run build` in `apps/frontend`.

### 5.4 Job 2c: `test-worker`
* Runs when `needs.detect-changes.outputs.worker == 'true'`.
* Zero external services. Installs `apps/worker/requirements-local.txt` and runs `python -m unittest` on `test_chunker.py`, `test_embeddings.py`, `test_extractor.py`, `test_settings.py`, `test_storage.py`, and `test_worker.py`.

### 5.5 Job 3: `pr-ci-status` (`PR CI Status`)
* Runs with `if: always()` after `detect-changes`, `test-api`, `test-frontend`, and `test-worker`.
* Evaluates job results (`success` / `skipped` allowed; `failure` / `cancelled` sets `OVERALL_STATE=failure`).
* Updates `ci/pr-pipeline` commit status (`success` / `failure`), generates Shields.io badges, writes the Markdown summary table to `$GITHUB_STEP_SUMMARY`, and exits `1` if `OVERALL_STATE != "success"`.

---

## 6. GitHub Repository Branch Protection / Ruleset Setup

1. Navigate to **Settings → Rules → Rulesets** (or **Branches → Branch protection rules**) for branch `dev`:
   * **Restrict deletions** & **Block force pushes**: Enabled.
   * **Require a pull request before merging**: Enabled (blocks direct developer pushes to `dev`).
   * **Require status checks to pass**: Enabled, requiring **`PR CI Status`** (and/or `ci/pr-pipeline`).
   * **Bypass list**: Add the repository's GitHub Actions / automation app if existing `[skip ci]` CD workflows (`api-worker-cicd.yml`, `helm-cicd.yml`) push `values.yaml` updates directly to `dev`.

---

## 7. Local Testing & Verification Strategy (`act`)

Local simulation fixtures under `.github/workflows/pr-ci/`:
* `events/pr-api.json`, `events/pr-frontend.json`, `events/pr-worker.json`, `events/pr-docs-only.json`
* `.github/workflows/pr-ci/Taskfile.yaml` (`list`, `test-pr-api`, `test-pr-frontend`, `test-pr-worker`, `test-pr-docs`)

---

## 8. Acceptance Criteria & Definition of Done

- [x] **Workflow File Created**: `.github/workflows/pr-ci.yml` created with all GitHub Actions pinned to full-length commit SHAs.
- [x] **Conflict-Free PR Trigger**: Triggers on `pull_request` targeting `dev` (`opened`, `synchronize`, `reopened`, `ready_for_review`).
- [x] **Path-Based Filtering**: Only changed components (`apps/api/**`, `apps/frontend/**`, `apps/worker/**`) run tests; unrelated path changes skip test jobs cleanly.
- [x] **Parallel Execution**: `test-api`, `test-frontend`, and `test-worker` run concurrently.
- [x] **Zero External Services**: Unit tests run completely isolated with no Postgres, LocalStack, or AWS CLI dependencies.
- [x] **PR Commit Status Updated**: `ci/pr-pipeline` commit status transitions `pending` → `success` / `failure` on the PR head SHA.
- [x] **Status Badges & Step Summary**: `$GITHUB_STEP_SUMMARY` renders Shields.io status badges and a complete Markdown results table.
- [x] **Single Gatekeeper Check**: `PR CI Status` (`pr-ci-status`) passes when triggered tests succeed (or all are skipped) and fails if any triggered job fails/cancels.
- [x] **Local `act` Fixtures**: `.github/workflows/pr-ci/Taskfile.yaml` and event JSONs created and verified.
- [x] **Branch Protection Documented**: `dev` branch protection ruleset documented (blocking direct pushes and requiring `PR CI Status`).
- [x] **State & Docs Updated**: `docs/progress/implementation-status.md`, `docs/context/current-state.md`, and `docs/context/completed-work.md` updated upon implementation.
