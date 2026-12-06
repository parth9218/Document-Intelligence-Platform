import os

ALLOWED_ENVIRONMENTS = ("local", "dev", "stg", "prod")

_raw_python_env = os.getenv("PYTHON_ENV") or "local"
if _raw_python_env not in ALLOWED_ENVIRONMENTS:
    raise ValueError(
        f"Invalid PYTHON_ENV: '{_raw_python_env}'. Accepted values are: {', '.join(ALLOWED_ENVIRONMENTS)}."
    )

# Load .env only when running locally (mirrors apps/api behavior)
if _raw_python_env == "local":
    from dotenv import load_dotenv
    _worker_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
    _dotenv_path = os.path.join(_worker_dir, ".env")
    if os.path.exists(_dotenv_path):
        load_dotenv(_dotenv_path)
    else:
        load_dotenv()  # No-op if no .env exists (e.g., CI/CD)


class Settings:
    # Runtime Environment (local, dev, stg, prod)
    PYTHON_ENV: str = _raw_python_env

    # Postgres Configuration
    DATABASE_URL: str = os.getenv("DATABASE_URL")
    DB_IAM_AUTH_ENABLED: bool = os.getenv("DB_IAM_AUTH_ENABLED", "false").lower() == "true"
    
    # Extract components if IAM auth is enabled and we need them dynamically
    DB_HOST: str = os.getenv("DB_HOST", "localhost")
    DB_PORT: int = int(os.getenv("DB_PORT", "5432"))
    DB_USER: str = os.getenv("DB_USER", "postgres")
    DB_NAME: str = os.getenv("DB_NAME", "postgres")
    DB_SSL: str = os.getenv("DB_SSL", "false")
    DB_SSL_ROOT_CERT: str = os.getenv("DB_SSL_ROOT_CERT", "/app/global-bundle.pem")
    
    # Construct DATABASE_URL if missing (e.g. in IAM Auth mode)
    if not DATABASE_URL:
        DATABASE_URL = f"postgresql://{DB_USER}@{DB_HOST}:{DB_PORT}/{DB_NAME}"

    # Strip query parameters like schema=public if present for SQLAlchemy
    if DATABASE_URL and "?" in DATABASE_URL:
        DATABASE_URL = DATABASE_URL.split("?")[0]

    # AWS SQS Configuration
    AWS_REGION: str = os.getenv("AWS_REGION")
    LOCALSTACK_URL: str = os.getenv("LOCALSTACK_URL")
    # AWS SQS Queue URLs
    QUEUE_URL: str = os.getenv("QUEUE_URL")
    DLQ_URL: str = os.getenv("DLQ_URL")
    
    # AWS S3 Configuration
    S3_BUCKET_NAME: str = os.getenv("S3_BUCKET")
    
    # AWS Credentials (optional, mock keys used for Localstack)
    AWS_ACCESS_KEY_ID: str = os.getenv("AWS_ACCESS_KEY_ID")
    AWS_SECRET_ACCESS_KEY: str = os.getenv("AWS_SECRET_ACCESS_KEY")

    # Embedding Provider Configuration ('local' for PYTHON_ENV=local, 'bedrock' for dev/stg/prod)
    _default_embedding_provider = "local" if _raw_python_env == "local" else "bedrock"
    EMBEDDING_PROVIDER: str = os.getenv("EMBEDDING_PROVIDER") or _default_embedding_provider
    _default_embedding_model = (
        "intfloat/e5-large-v2" if EMBEDDING_PROVIDER == "local" else "amazon.titan-embed-text-v2:0"
    )
    EMBEDDING_MODEL: str = os.getenv("EMBEDDING_MODEL") or _default_embedding_model
    EMBEDDING_DIMENSIONS: int = int(os.getenv("EMBEDDING_DIMENSIONS", "1024"))
    EMBEDDING_API_KEY: str = os.getenv("EMBEDDING_API_KEY", "")

    DEBUG_LOG: bool = os.getenv("DEBUG_LOG", "false").lower() == "true"

    # OpenTelemetry Configuration
    OTEL_SDK_DISABLED: bool = os.getenv("OTEL_SDK_DISABLED", "false").lower() == "true"
    OTEL_SERVICE_NAME: str = os.getenv("OTEL_SERVICE_NAME") or "docintel-worker"
    OTEL_EXPORTER_OTLP_ENDPOINT: str = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "")
    OTEL_EXPORTER_OTLP_PROTOCOL: str = os.getenv("OTEL_EXPORTER_OTLP_PROTOCOL") or "grpc"
    OTEL_RESOURCE_ATTRIBUTES: str = os.getenv("OTEL_RESOURCE_ATTRIBUTES", "")

settings = Settings()
