data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  dashboard_name = "${var.project_name}-${var.environment}-observability"
  region         = data.aws_region.current.region
  account_id     = data.aws_caller_identity.current.account_id
  api_service    = "${var.project_name}-api"
  worker_service = "${var.project_name}-worker"
  env_label      = var.environment
  api_labels     = "\"@resource.service.name\"=\"${local.api_service}\", \"@resource.deployment.environment\"=\"${local.env_label}\""
  worker_labels  = "\"@resource.service.name\"=\"${local.worker_service}\", \"@resource.deployment.environment\"=\"${local.env_label}\""

  default_plot_options = {
    legend = {
      position = "bottom"
      show     = true
    }
    xAxis = {
      type = "datetime"
    }
    yAxis = [
      {
        type = "linear"
      }
    ]
    style = {
      label = {
        position = "inside"
        show     = false
      }
      lineOptions = {
        filled  = false
        pattern = "solid"
        spline  = false
        stacked = false
        width   = 2
      }
    }
  }

  chart_specs = [
    # Section 1: API Golden Signals (RED)
    {
      x     = 0
      y     = 1
      title = "API Request Rate & Error Rate (4xx / 5xx)"
      queries = [
        { id = "total_rps", query = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))" },
        { id = "errors_4xx", query = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}, \"http.response.status_code\"=~\"4..\"}[5m])))" },
        { id = "errors_5xx", query = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}, \"http.response.status_code\"=~\"5..\"}[5m])))" },
      ]
    },
    {
      x     = 8
      y     = 1
      title = "API HTTP Latency Percentiles (p50 / p95 / p99, s)"
      queries = [
        { id = "http_p50", query = "histogram_quantile(0.50, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))" },
        { id = "http_p95", query = "histogram_quantile(0.95, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))" },
        { id = "http_p99", query = "histogram_quantile(0.99, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))" },
      ]
    },
    {
      x     = 16
      y     = 1
      title = "Active SSE Connections & Upload Outcomes"
      queries = [
        { id = "sse_active", query = "sum({\"rag.sse.active_connections\", ${local.api_labels}}) by (stream_type)" },
        { id = "upload_batches", query = "sum(increase({\"rag.upload.batch_requests_total\", ${local.api_labels}}[5m])) by (outcome)" },
        { id = "orphans_cleaned", query = "sum(increase({\"rag.upload.orphans_cleaned_total\", ${local.api_labels}}[5m])) by (reason)" },
      ]
    },

    # Section 2: RAG & LLM Quality
    {
      x     = 0
      y     = 8
      title = "LLM Time To First Token (TTFT) & Stream Duration (ms)"
      queries = [
        { id = "ttft_p50", query = "histogram_quantile(0.50, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))" },
        { id = "ttft_p95", query = "histogram_quantile(0.95, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))" },
        { id = "ttft_p99", query = "histogram_quantile(0.99, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))" },
        { id = "stream_p95", query = "histogram_quantile(0.95, sum(rate({\"rag.llm.stream_duration_ms\", ${local.api_labels}}[5m])))" },
      ]
    },
    {
      x     = 8
      y     = 8
      title = "Citation Grounding: Verified vs Stripped Hallucinated"
      queries = [
        { id = "citations_verified", query = "sum(increase({\"rag.citations.verified_total\", ${local.api_labels}}[5m]))" },
        { id = "citations_stripped", query = "sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m]))" },
        { id = "hallucination_rate_pct", query = "100 * sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m])) / clamp_min(sum(increase({\"rag.citations.verified_total\", ${local.api_labels}}[5m])) + sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m])), 1)" },
      ]
    },
    {
      x     = 16
      y     = 8
      title = "Vector Search Latency (ms) & Avg Chunks Returned"
      queries = [
        { id = "vs_p50", query = "histogram_quantile(0.50, sum(rate({\"rag.query.vector_search.duration_ms\", ${local.api_labels}}[5m])))" },
        { id = "vs_p95", query = "histogram_quantile(0.95, sum(rate({\"rag.query.vector_search.duration_ms\", ${local.api_labels}}[5m])))" },
        { id = "embed_p95", query = "histogram_quantile(0.95, sum(rate({\"rag.query.embedding.duration_ms\", ${local.api_labels}}[5m])))" },
        { id = "chunks_avg", query = "histogram_avg(sum(rate({\"rag.query.vector_search.chunks_returned\", ${local.api_labels}}[5m])))" },
      ]
    },

    # Section 3: Ingestion & Worker Health
    {
      x     = 0
      y     = 15
      title = "Worker Stage Avg Duration (ms) & Job E2E p95"
      queries = [
        { id = "worker_stage_avg", query = "histogram_avg(sum(rate({\"rag.worker.stage.duration_ms\", ${local.worker_labels}}[5m])) by (stage))" },
        { id = "worker_job_p95", query = "histogram_quantile(0.95, sum(rate({\"rag.worker.job.duration_ms\", ${local.worker_labels}}[5m])))" },
      ]
    },
    {
      x     = 8
      y     = 15
      title = "SQS Messages Processed by Outcome & Checkpoint Resumes"
      queries = [
        { id = "sqs_processed", query = "sum(increase({\"rag.worker.sqs.messages_processed_total\", ${local.worker_labels}}[5m])) by (outcome)" },
        { id = "checkpoint_resumes", query = "sum(increase({\"rag.worker.checkpoint_resumes_total\", ${local.worker_labels}}[5m]))" },
      ]
    },
    {
      x     = 16
      y     = 15
      title = "Bedrock Throttle Retries & Document Throughput"
      queries = [
        { id = "bedrock_throttles", query = "sum(increase({\"rag.worker.bedrock.throttle_retries_total\", ${local.worker_labels}}[5m]))" },
        { id = "doc_pages_avg", query = "histogram_avg(sum(rate({\"rag.worker.document.pages_total\", ${local.worker_labels}}[5m])))" },
        { id = "doc_chunks_avg", query = "histogram_avg(sum(rate({\"rag.worker.document.chunks_total\", ${local.worker_labels}}[5m])))" },
      ]
    },
  ]

  chart_widgets = [
    for spec in local.chart_specs : {
      type   = "chart"
      x      = spec.x
      y      = spec.y
      width  = 8
      height = 6
      properties = {
        data = {
          queries = [
            for q in spec.queries : {
              id       = q.id
              type     = "cloudwatch-metrics"
              language = "PromQL"
              query    = q.query
              step     = 60
            }
          ]
        }
        plotOptions = local.default_plot_options
        region      = local.region
        title       = spec.title
        view        = "line"
      }
    }
  ]

  section_headers = [
    {
      type   = "text"
      x      = 0
      y      = 0
      width  = 24
      height = 1
      properties = {
        markdown = "## API Golden Signals (RED) & SSE Concurrency — `${local.api_service}` (`${local.env_label}`)"
      }
    },
    {
      type   = "text"
      x      = 0
      y      = 7
      width  = 24
      height = 1
      properties = {
        markdown = "## RAG & LLM Quality — Retrieval, Streaming Latency & Citation Grounding"
      }
    },
    {
      type   = "text"
      x      = 0
      y      = 14
      width  = 24
      height = 1
      properties = {
        markdown = "## Ingestion & Worker Health — `${local.worker_service}` (`${local.env_label}`)"
      }
    },
  ]
}

# =============================================================================
# Enable CloudWatch Logs Trace Segment Destination (required for OTLP traces)
# =============================================================================
data "aws_iam_policy_document" "xray_spans_log_access" {
  statement {
    sid    = "TransactionSearchXRayAccess"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["xray.amazonaws.com"]
    }

    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]

    resources = [
      "arn:aws:logs:${local.region}:${local.account_id}:log-group:aws/spans:*",
      "arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/application-signals/data:*",
    ]
  }
}

resource "aws_cloudwatch_log_resource_policy" "xray_spans_access" {
  policy_name     = "${var.project_name}-${var.environment}-xray-spans-access"
  policy_document = data.aws_iam_policy_document.xray_spans_log_access.json
}

resource "aws_xray_trace_segment_destination" "cloudwatch_logs" {
  destination = "CloudWatchLogs"

  depends_on = [aws_cloudwatch_log_resource_policy.xray_spans_access]
}

# =============================================================================
# CloudWatch Dashboard (PromQL charts for native CloudWatch OTLP Metrics)
# =============================================================================
resource "aws_cloudwatch_dashboard" "observability" {
  dashboard_name = local.dashboard_name
  dashboard_body = jsonencode({
    widgets = concat(local.section_headers, local.chart_widgets)
  })
}
