import importlib
import logging
import os
import sys
import unittest
from unittest.mock import patch

# Ensure apps/worker is on sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app.config.settings as settings_module
import app.utils.logger as logger_module


class TestSettingsAndLogging(unittest.TestCase):
    def tearDown(self):
        # Restore default local settings after each test
        with patch.dict(os.environ, {"PYTHON_ENV": "local"}, clear=False):
            importlib.reload(settings_module)
            importlib.reload(logger_module)

    def test_defaults_to_local_when_unset(self):
        env_copy = os.environ.copy()
        env_copy.pop("PYTHON_ENV", None)
        with patch.dict(os.environ, env_copy, clear=True):
            reloaded = importlib.reload(settings_module)
            self.assertEqual(reloaded.settings.PYTHON_ENV, "local")

    def test_accepts_valid_environments(self):
        for env in ("local", "dev", "stg", "prod"):
            with self.subTest(env=env):
                with patch.dict(os.environ, {"PYTHON_ENV": env}, clear=False):
                    reloaded = importlib.reload(settings_module)
                    self.assertEqual(reloaded.settings.PYTHON_ENV, env)

    def test_rejects_invalid_environments(self):
        for env in ("development", "production", "staging", "test", "qa"):
            with self.subTest(env=env):
                with patch.dict(os.environ, {"PYTHON_ENV": env}, clear=False):
                    with self.assertRaises(ValueError) as ctx:
                        importlib.reload(settings_module)
                    self.assertIn(f"Invalid PYTHON_ENV: '{env}'", str(ctx.exception))

    def test_dotenv_loaded_only_in_local(self):
        with patch("dotenv.load_dotenv") as mock_load_dotenv:
            with patch("os.path.exists", return_value=True):
                with patch.dict(os.environ, {"PYTHON_ENV": "local"}, clear=False):
                    importlib.reload(settings_module)
                    mock_load_dotenv.assert_called_once()

        for cloud_env in ("dev", "stg", "prod"):
            with self.subTest(env=cloud_env):
                with patch("dotenv.load_dotenv") as mock_load_dotenv:
                    with patch.dict(os.environ, {"PYTHON_ENV": cloud_env}, clear=False):
                        importlib.reload(settings_module)
                        mock_load_dotenv.assert_not_called()

    def test_embedding_defaults_by_environment(self):
        env_local = {k: v for k, v in os.environ.items() if k not in ("EMBEDDING_PROVIDER", "EMBEDDING_MODEL")}
        env_local["PYTHON_ENV"] = "local"
        with patch.dict(os.environ, env_local, clear=True):
            with patch("dotenv.load_dotenv"):
                reloaded = importlib.reload(settings_module)
                self.assertEqual(reloaded.settings.EMBEDDING_PROVIDER, "local")
                self.assertEqual(reloaded.settings.EMBEDDING_MODEL, "intfloat/e5-large-v2")

        for cloud_env in ("dev", "stg", "prod"):
            with self.subTest(env=cloud_env):
                env_cloud = {k: v for k, v in os.environ.items() if k not in ("EMBEDDING_PROVIDER", "EMBEDDING_MODEL")}
                env_cloud["PYTHON_ENV"] = cloud_env
                with patch.dict(os.environ, env_cloud, clear=True):
                    reloaded = importlib.reload(settings_module)
                    self.assertEqual(reloaded.settings.EMBEDDING_PROVIDER, "bedrock")
                    self.assertEqual(reloaded.settings.EMBEDDING_MODEL, "amazon.titan-embed-text-v2:0")

    def test_logger_format_by_environment(self):
        with patch.dict(os.environ, {"PYTHON_ENV": "local"}, clear=False):
            importlib.reload(settings_module)
            importlib.reload(logger_module)
            logger_module.setup_logging()
            root_handlers = logging.getLogger().handlers
            self.assertEqual(len(root_handlers), 1)
            self.assertNotIsInstance(root_handlers[0].formatter, logger_module.JsonFormatter)

        for cloud_env in ("dev", "stg", "prod"):
            with self.subTest(env=cloud_env):
                with patch.dict(os.environ, {"PYTHON_ENV": cloud_env}, clear=False):
                    importlib.reload(settings_module)
                    importlib.reload(logger_module)
                    logger_module.setup_logging()
                    root_handlers = logging.getLogger().handlers
                    self.assertEqual(len(root_handlers), 1)
                    self.assertIsInstance(root_handlers[0].formatter, logger_module.JsonFormatter)


if __name__ == "__main__":
    unittest.main()
