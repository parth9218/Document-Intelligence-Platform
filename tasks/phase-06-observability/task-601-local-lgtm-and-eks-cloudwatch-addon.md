# Task 601: Local Grafana LGTM Setup & EKS CloudWatch Observability Add-on

## 1. Goal

Establish the telemetry collection backends and runtime environment plumbing across both local development and EKS environments:
1. Add `grafana/otel-lgtm` to `docker-compose.yml` for zero-cost, offline telemetry inspection (Grafana + Loki + Prometheus + Tempo).
2. Enable the `amazon-cloudwatch-observability` EKS Add-on and its EKS Pod Identity Association in Terraform (`infra/terraform/aws/modules/eks/`).
3. Wire standard `OTEL_*` environment variables into the `api` and `worker` Helm chart deployments (`infra/k8s/helm/api/` and `infra/k8s/helm/worker/`) and local `.env.example` files.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Sections 2, 3.2, and Phased Execution Plan (Phase A).

---

## 2. Scope of Modifications

* `docker-compose.yml`
* `infra/terraform/aws/modules/eks/main.tf`
* `infra/terraform/aws/modules/eks/iam.tf`
* `infra/k8s/helm/api/templates/deployment.yaml`
* `infra/k8s/helm/worker/templates/deployment.yaml`
* `.env.example`, `apps/api/.env.example`, `apps/worker/.env.example` (if present)

---

## 3. Implementation Details

### 3.1 Local Grafana LGTM (`docker-compose.yml`)
Add an `otel-lgtm` service using `grafana/otel-lgtm:latest` (container name `docintel-otel-lgtm`):
* Expose Grafana UI on `${GRAFANA_PORT:-3001}:3000` (avoiding conflict with `apps/frontend` or `apps/api` on port `3000`).
* Expose OTLP gRPC on `4317:4317` and OTLP HTTP on `4318:4318`.
* Add a healthcheck and persistent volume (`lgtm_data:/data`) so local traces/logs/metrics survive container restarts.

### 3.2 EKS Add-on & Pod Identity (`infra/terraform/aws/modules/eks/`)
1. **`infra/terraform/aws/modules/eks/main.tf`**:
   * Add `amazon-cloudwatch-observability` to `module.eks.addons` (alongside `eks-pod-identity-agent` and `aws-secrets-store-csi-driver-provider`).
2. **`infra/terraform/aws/modules/eks/iam.tf`**:
   * Create an IAM role `cloudwatch_agent_role` with trust policy for `pods.eks.amazonaws.com` (matching the existing `external_secrets_role` pattern in `iam.tf`).
   * Attach AWS managed policies:
     * `arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy`
     * `arn:aws:iam::aws:policy/AWSXrayWriteOnlyAccess`
   * Create `aws_eks_pod_identity_association` binding:
     * `namespace = "amazon-cloudwatch"`
     * `service_account = "cloudwatch-agent"`
     * `role_arn = aws_iam_role.cloudwatch_agent_role.arn`

### 3.3 Helm Chart `OTEL_*` Environment Variables
In both `infra/k8s/helm/api/templates/deployment.yaml` and `infra/k8s/helm/worker/templates/deployment.yaml`, inject the following environment variables into the container `env:` block:
* `OTEL_SERVICE_NAME`: `{{ .Values.projectName }}-{{ .Values.appName }}` (e.g., `docintel-api`, `docintel-worker`)
* `OTEL_EXPORTER_OTLP_ENDPOINT`: `http://cloudwatch-agent.amazon-cloudwatch:4317`
* `OTEL_EXPORTER_OTLP_PROTOCOL`: `grpc`
* `OTEL_RESOURCE_ATTRIBUTES`: `deployment.environment={{ .Values.environment }}`

> Allow overrides via `.Values.env` if needed, or place them before the `{{- range $key, $value := .Values.env }}` loop.

### 3.4 Local Environment Templates
Document `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317`, `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, and `OTEL_SDK_DISABLED=false` (with `OTEL_SDK_DISABLED=true` recommended for unit tests) in local `.env.example` templates.

---

## 4. Acceptance Criteria & Verification

* `docker compose config` validates cleanly with the new `otel-lgtm` service.
* `terraform fmt -check` and `terraform validate` succeed in `infra/terraform/aws`.
* `helm lint` and `helm template` succeed for both `infra/k8s/helm/api` and `infra/k8s/helm/worker`, rendering all four `OTEL_*` environment variables.
