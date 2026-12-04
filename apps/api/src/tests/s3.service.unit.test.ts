import { propagation } from '@opentelemetry/api';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { s3Service } from '../services/s3.service';

jest.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: jest.fn(),
}));

describe('S3Service Trace Propagation Unit Tests', () => {
  const s3Key = 'sessions/sess-1/documents/doc-1/file.pdf';
  const mimeType = 'application/pdf';

  beforeEach(() => {
    (createPresignedPost as jest.Mock).mockResolvedValue({
      url: 'https://s3.us-east-1.amazonaws.com/documents-bucket',
      fields: { key: s3Key, 'Content-Type': mimeType },
    });
  });

  it('includes x-amz-meta-traceparent in Fields and Conditions when an active span traceparent is present', async () => {
    const expectedTraceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    jest.spyOn(propagation, 'inject').mockImplementation((_ctx, carrier: unknown) => {
      (carrier as Record<string, string>).traceparent = expectedTraceparent;
    });

    await s3Service.generatePresignedPost(s3Key, mimeType);

    expect(createPresignedPost).toHaveBeenCalledTimes(1);
    const callArgs = (createPresignedPost as jest.Mock).mock.calls[0][1];
    expect(callArgs.Fields['x-amz-meta-traceparent']).toBe(expectedTraceparent);
    expect(callArgs.Conditions).toContainEqual(['eq', '$x-amz-meta-traceparent', expectedTraceparent]);
  });

  it('omits x-amz-meta-traceparent from Fields and Conditions when no active span exists', async () => {
    await s3Service.generatePresignedPost(s3Key, mimeType);

    expect(createPresignedPost).toHaveBeenCalledTimes(1);
    const callArgs = (createPresignedPost as jest.Mock).mock.calls[0][1];
    expect(callArgs.Fields['x-amz-meta-traceparent']).toBeUndefined();
    expect(callArgs.Conditions).not.toContainEqual(
      expect.arrayContaining(['$x-amz-meta-traceparent'])
    );
  });
});
