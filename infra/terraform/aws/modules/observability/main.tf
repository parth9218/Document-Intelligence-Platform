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
    widgets = [
      # =======================================================================
      # Section 1: API Golden Signals (RED)
      # =======================================================================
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
        type   = "chart"
        x      = 0
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "API Request Rate & Error Rate (4xx / 5xx)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))"
              id        = "total_rps"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}, \"http.response.status_code\"=~\"4..\"}[5m])))"
              id        = "errors_4xx"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(histogram_count(rate({\"http.server.request.duration\", ${local.api_labels}, \"http.response.status_code\"=~\"5..\"}[5m])))"
              id        = "errors_5xx"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 8
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "API HTTP Latency Percentiles (p50 / p95 / p99, s)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "histogram_quantile(0.50, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))"
              id        = "http_p50"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))"
              id        = "http_p95"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.99, sum(rate({\"http.server.request.duration\", ${local.api_labels}}[5m])))"
              id        = "http_p99"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 16
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "Active SSE Connections & Upload Outcomes"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "sum({\"rag.sse.active_connections\", ${local.api_labels}}) by (stream_type)"
              id        = "sse_active"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(increase({\"rag.upload.batch_requests_total\", ${local.api_labels}}[5m])) by (outcome)"
              id        = "upload_batches"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(increase({\"rag.upload.orphans_cleaned_total\", ${local.api_labels}}[5m])) by (reason)"
              id        = "orphans_cleaned"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },

      # =======================================================================
      # Section 2: RAG & LLM Quality
      # =======================================================================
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
        type   = "chart"
        x      = 0
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "LLM Time To First Token (TTFT) & Stream Duration (ms)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "histogram_quantile(0.50, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))"
              id        = "ttft_p50"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))"
              id        = "ttft_p95"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.99, sum(rate({\"rag.llm.ttft_ms\", ${local.api_labels}}[5m])))"
              id        = "ttft_p99"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"rag.llm.stream_duration_ms\", ${local.api_labels}}[5m])))"
              id        = "stream_p95"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 8
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "Citation Grounding: Verified vs Stripped Hallucinated"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "sum(increase({\"rag.citations.verified_total\", ${local.api_labels}}[5m]))"
              id        = "citations_verified"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m]))"
              id        = "citations_stripped"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "100 * sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m])) / clamp_min(sum(increase({\"rag.citations.verified_total\", ${local.api_labels}}[5m])) + sum(increase({\"rag.citations.stripped_hallucinated_total\", ${local.api_labels}}[5m])), 1)"
              id        = "hallucination_rate_pct"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 16
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "Vector Search Latency (ms) & Avg Chunks Returned"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "histogram_quantile(0.50, sum(rate({\"rag.query.vector_search.duration_ms\", ${local.api_labels}}[5m])))"
              id        = "vs_p50"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"rag.query.vector_search.duration_ms\", ${local.api_labels}}[5m])))"
              id        = "vs_p95"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"rag.query.embedding.duration_ms\", ${local.api_labels}}[5m])))"
              id        = "embed_p95"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_avg(sum(rate({\"rag.query.vector_search.chunks_returned\", ${local.api_labels}}[5m])))"
              id        = "chunks_avg"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },

      # =======================================================================
      # Section 3: Ingestion & Worker Health
      # =======================================================================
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
      {
        type   = "chart"
        x      = 0
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "Worker Stage Avg Duration (ms) & Job E2E p95"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "histogram_avg(sum(rate({\"rag.worker.stage.duration_ms\", ${local.worker_labels}}[5m])) by (stage))"
              id        = "worker_stage_avg"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_quantile(0.95, sum(rate({\"rag.worker.job.duration_ms\", ${local.worker_labels}}[5m])))"
              id        = "worker_job_p95"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 8
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "SQS Messages Processed by Outcome & Checkpoint Resumes"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "sum(increase({\"rag.worker.sqs.messages_processed_total\", ${local.worker_labels}}[5m])) by (outcome)"
              id        = "sqs_processed"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "sum(increase({\"rag.worker.checkpoint_resumes_total\", ${local.worker_labels}}[5m]))"
              id        = "checkpoint_resumes"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      },
      {
        type   = "chart"
        x      = 16
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "Bedrock Throttle Retries & Document Throughput"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          queries = [
            {
              query     = "sum(increase({\"rag.worker.bedrock.throttle_retries_total\", ${local.worker_labels}}[5m]))"
              id        = "bedrock_throttles"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_avg(sum(rate({\"rag.worker.document.pages_total\", ${local.worker_labels}}[5m])))"
              id        = "doc_pages_avg"
              region    = local.region
              accountId = local.account_id
            },
            {
              query     = "histogram_avg(sum(rate({\"rag.worker.document.chunks_total\", ${local.worker_labels}}[5m])))"
              id        = "doc_chunks_avg"
              region    = local.region
              accountId = local.account_id
            }
          ]
        }
      }
    ]
  })
}
