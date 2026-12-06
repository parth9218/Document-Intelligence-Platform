data "aws_region" "current" {}

locals {
  dashboard_name = "${var.project_name}-${var.environment}-observability"
  region         = data.aws_region.current.region
  ns             = var.metric_namespace
  api_service    = "${var.project_name}-api"
  worker_service = "${var.project_name}-worker"
}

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
          markdown = "## API Golden Signals (RED) & SSE Concurrency — `${local.api_service}` (`${var.environment}`)"
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "API Request Rate & Error Rate (4xx / 5xx)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\"', 'SampleCount', 60))"
                label      = "Total Requests"
                id         = "total_requests"
              }
            ],
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\" \"http.response.status_code\"=4*', 'SampleCount', 60))"
                label      = "4xx Errors"
                id         = "errors_4xx"
                color      = "#ff9900"
              }
            ],
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\" \"http.response.status_code\"=5*', 'SampleCount', 60))"
                label      = "5xx Errors"
                id         = "errors_5xx"
                color      = "#d13212"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 8
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "API HTTP Latency Percentiles (p50 / p95 / p99)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          yAxis = {
            left = {
              label = "ms"
            }
          }
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\"', 'p50', 60)"
                label      = "p50"
                id         = "http_p50"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\"', 'p95', 60)"
                label      = "p95"
                id         = "http_p95"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"http.server.request.duration\" \"service.name\"=\"${local.api_service}\"', 'p99', 60)"
                label      = "p99"
                id         = "http_p99"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 1
        width  = 8
        height = 6
        properties = {
          title   = "Active SSE Connections & Upload Outcomes"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.sse.active_connections\" \"service.name\"=\"${local.api_service}\"', 'Average', 60)"
                id         = "sse_active"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.upload.batch_requests_total\" \"service.name\"=\"${local.api_service}\"', 'Sum', 60)"
                id         = "upload_batches"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.upload.orphans_cleaned_total\" \"service.name\"=\"${local.api_service}\"', 'Sum', 60)"
                id         = "orphans_cleaned"
              }
            ]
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
        type   = "metric"
        x      = 0
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "LLM Time To First Token (TTFT) & Stream Duration (ms)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          yAxis = {
            left = {
              label = "ms"
            }
          }
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.llm.ttft_ms\" \"service.name\"=\"${local.api_service}\"', 'p50', 60)"
                label      = "TTFT p50"
                id         = "ttft_p50"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.llm.ttft_ms\" \"service.name\"=\"${local.api_service}\"', 'p95', 60)"
                label      = "TTFT p95"
                id         = "ttft_p95"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.llm.ttft_ms\" \"service.name\"=\"${local.api_service}\"', 'p99', 60)"
                label      = "TTFT p99"
                id         = "ttft_p99"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.llm.stream_duration_ms\" \"service.name\"=\"${local.api_service}\"', 'p95', 60)"
                label      = "Stream Duration p95"
                id         = "stream_p95"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 8
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "Citation Grounding: Verified vs Stripped Hallucinated"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"rag.citations.verified_total\" \"service.name\"=\"${local.api_service}\"', 'Sum', 60))"
                label      = "Verified Citations"
                id         = "citations_verified"
                color      = "#2ca02c"
              }
            ],
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"rag.citations.stripped_hallucinated_total\" \"service.name\"=\"${local.api_service}\"', 'Sum', 60))"
                label      = "Stripped Hallucinated"
                id         = "citations_stripped"
                color      = "#d13212"
              }
            ],
            [
              {
                expression = "IF(citations_verified + citations_stripped > 0, 100 * citations_stripped / (citations_verified + citations_stripped), 0)"
                label      = "Hallucination Rate (%)"
                id         = "hallucination_rate"
                yAxis      = "right"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 8
        width  = 8
        height = 6
        properties = {
          title   = "Vector Search Latency (ms) & Chunks Returned"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.query.vector_search.duration_ms\" \"service.name\"=\"${local.api_service}\"', 'p50', 60)"
                label      = "Vector Search p50 (ms)"
                id         = "vs_p50"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.query.vector_search.duration_ms\" \"service.name\"=\"${local.api_service}\"', 'p95', 60)"
                label      = "Vector Search p95 (ms)"
                id         = "vs_p95"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.query.embedding.duration_ms\" \"service.name\"=\"${local.api_service}\"', 'p95', 60)"
                label      = "Query Embed p95 (ms)"
                id         = "embed_p95"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.query.vector_search.chunks_returned\" \"service.name\"=\"${local.api_service}\"', 'Average', 60)"
                label      = "Avg Chunks Returned"
                id         = "chunks_avg"
                yAxis      = "right"
              }
            ]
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
          markdown = "## Ingestion & Worker Health — `${local.worker_service}` (`${var.environment}`)"
        }
      },
      {
        type   = "metric"
        x      = 0
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "Worker Stage Duration by Stage (ms)"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          yAxis = {
            left = {
              label = "ms"
            }
          }
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.worker.stage.duration_ms\" \"service.name\"=\"${local.worker_service}\"', 'Average', 60)"
                id         = "worker_stage_avg"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.worker.job.duration_ms\" \"service.name\"=\"${local.worker_service}\"', 'p95', 60)"
                label      = "Job E2E p95"
                id         = "worker_job_p95"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 8
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "SQS Messages Processed by Outcome & Checkpoint Resumes"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.worker.sqs.messages_processed_total\" \"service.name\"=\"${local.worker_service}\"', 'Sum', 60)"
                id         = "sqs_processed"
              }
            ],
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"rag.worker.checkpoint_resumes_total\" \"service.name\"=\"${local.worker_service}\"', 'Sum', 60))"
                label      = "Checkpoint Resumes"
                id         = "checkpoint_resumes"
                color      = "#ff9900"
              }
            ]
          ]
        }
      },
      {
        type   = "metric"
        x      = 16
        y      = 15
        width  = 8
        height = 6
        properties = {
          title   = "Bedrock Throttle Retries & Document Throughput"
          view    = "timeSeries"
          stacked = false
          region  = local.region
          period  = 60
          metrics = [
            [
              {
                expression = "SUM(SEARCH('{${local.ns}} MetricName=\"rag.worker.bedrock.throttle_retries_total\" \"service.name\"=\"${local.worker_service}\"', 'Sum', 60))"
                label      = "Bedrock Throttle Retries"
                id         = "bedrock_throttles"
                color      = "#d13212"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.worker.document.pages_total\" \"service.name\"=\"${local.worker_service}\"', 'Average', 60)"
                label      = "Avg Pages / Doc"
                id         = "doc_pages"
                yAxis      = "right"
              }
            ],
            [
              {
                expression = "SEARCH('{${local.ns}} MetricName=\"rag.worker.document.chunks_total\" \"service.name\"=\"${local.worker_service}\"', 'Average', 60)"
                label      = "Avg Chunks / Doc"
                id         = "doc_chunks"
                yAxis      = "right"
              }
            ]
          ]
        }
      }
    ]
  })
}
