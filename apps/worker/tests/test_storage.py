import unittest
from unittest.mock import patch, MagicMock
from botocore.exceptions import ClientError

from app.services.storage_service import S3StorageProvider
from app.errors import PermanentFailure

class TestS3StorageProvider(unittest.TestCase):
    def setUp(self):
        self.mock_s3 = MagicMock()
        self.provider = S3StorageProvider(s3_client=self.mock_s3)
        self.s3_key = "sessions/sess-123/documents/doc-456/original"

    @patch('app.services.storage_service.settings')
    def test_download_file_success(self, mock_settings):
        mock_settings.S3_BUCKET_NAME = "test-bucket"
        self.provider.bucket = "test-bucket"
        
        # Mock head_object metadata response
        self.mock_s3.head_object.return_value = {
            "ContentLength": 100,
            "ContentType": "application/pdf"
        }
        
        with patch('app.services.storage_service.tempfile.NamedTemporaryFile') as mock_temp:
            mock_file = MagicMock()
            mock_temp.return_value = mock_file
            mock_file.name = "/tmp/test-file.pdf"
            
            path = self.provider.download_file(self.s3_key, 100, "application/pdf")
            
            self.assertEqual(path, "/tmp/test-file.pdf")
            self.mock_s3.head_object.assert_called_once_with("test-bucket", self.s3_key)
            self.mock_s3.download_fileobj.assert_called_once_with("test-bucket", self.s3_key, mock_file)
            mock_file.close.assert_called_once()

    def test_download_file_not_found(self):
        # Mock ClientError with 404 code
        error_response = {"Error": {"Code": "404", "Message": "Not Found"}}
        self.mock_s3.head_object.side_effect = ClientError(error_response, "head_object")
        
        with self.assertRaises(PermanentFailure) as context:
            self.provider.download_file(self.s3_key, 100, "application/pdf")
            
        self.assertEqual(context.exception.error_code, "file_not_found")

    def test_download_file_size_mismatch(self):
        self.mock_s3.head_object.return_value = {
            "ContentLength": 200,  # Mismatch (expected 100)
            "ContentType": "application/pdf"
        }
        
        with self.assertRaises(PermanentFailure) as context:
            self.provider.download_file(self.s3_key, 100, "application/pdf")
            
        self.assertEqual(context.exception.error_code, "size_mismatch")

    def test_download_file_mime_mismatch(self):
        self.mock_s3.head_object.return_value = {
            "ContentLength": 100,
            "ContentType": "image/png"  # Mismatch (expected application/pdf)
        }
        
        with self.assertRaises(PermanentFailure) as context:
            self.provider.download_file(self.s3_key, 100, "application/pdf")
            
        self.assertEqual(context.exception.error_code, "content_type_mismatch")

    def test_download_file_attaches_case_insensitive_trace_link(self):
        import os
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import SimpleSpanProcessor
        from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

        with patch.dict(os.environ, {"OTEL_SDK_DISABLED": "false"}):
            exporter = InMemorySpanExporter()
            provider = TracerProvider()
            provider.add_span_processor(SimpleSpanProcessor(exporter))
            tracer = provider.get_tracer("test.storage")

            trace_id_hex = "4bf92f3577b34da6a3ce929d0e0e4736"
            span_id_hex = "00f067aa0ba902b7"
            self.mock_s3.head_object.return_value = {
                "ContentLength": 100,
                "ContentType": "application/pdf",
                "Metadata": {"Traceparent": f"00-{trace_id_hex}-{span_id_hex}-01"},
            }

            with patch("app.services.storage_service.tempfile.NamedTemporaryFile") as mock_temp:
                mock_file = MagicMock()
                mock_temp.return_value = mock_file
                mock_file.name = "/tmp/test-file.pdf"

                with tracer.start_as_current_span("worker.process_job"):
                    self.provider.download_file(self.s3_key, 100, "application/pdf")

            spans = exporter.get_finished_spans()
            self.assertEqual(len(spans), 1)
            self.assertEqual(len(spans[0].links), 1)
            linked = spans[0].links[0].context
            self.assertEqual(format(linked.trace_id, "032x"), trace_id_hex)
            self.assertEqual(format(linked.span_id, "016x"), span_id_hex)

if __name__ == "__main__":
    unittest.main()
