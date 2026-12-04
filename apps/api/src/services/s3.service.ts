import { S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost, PresignedPostOptions } from '@aws-sdk/s3-presigned-post';
import { context, propagation } from '@opentelemetry/api';
import { config } from '../config';

class S3Service {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor() {
    this.bucket = config.aws.s3Bucket;
    this.client = new S3Client({
      region: config.aws.region,
      endpoint: config.aws.endpointUrl,
      forcePathStyle: !!config.aws.endpointUrl
    });
  }

  /**
   * Generates a S3 presigned POST policy and fields for direct client multipart uploads.
   * Propagates the active W3C traceparent via S3 object metadata (x-amz-meta-traceparent)
   * when an active OpenTelemetry span is present.
   */
  public async generatePresignedPost(
    s3Key: string,
    mimeType: string,
    expiresInSeconds: number = config.limits.presignedPostExpiresSeconds
  ) {
    const conditions: NonNullable<PresignedPostOptions['Conditions']> = [
      ['content-length-range', config.limits.fileSizeMinBytes, config.limits.fileSizeMaxBytes],
      ['eq', '$Content-Type', mimeType],
    ];
    const fields: Record<string, string> = {
      'Content-Type': mimeType,
    };

    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    if (carrier.traceparent) {
      conditions.push(['eq', '$x-amz-meta-traceparent', carrier.traceparent]);
      fields['x-amz-meta-traceparent'] = carrier.traceparent;
    }

    return createPresignedPost(this.client, {
      Bucket: this.bucket,
      Key: s3Key,
      Conditions: conditions,
      Fields: fields,
      Expires: expiresInSeconds,
    });
  }

  public getBucketName(): string {
    return this.bucket;
  }
}

export const s3Service = new S3Service();
