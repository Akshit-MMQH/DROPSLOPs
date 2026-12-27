import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import mime from "mime";

export interface Storage {
  client: S3Client;
  bucket: string;
}

const prefixFor = (deploymentId: string) => `deployments/${deploymentId}/`;

export async function uploadFile(
  { client, bucket }: Storage,
  deploymentId: string,
  path: string,
  content: Buffer,
  signal: AbortSignal,
): Promise<void> {
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: prefixFor(deploymentId) + path,
      Body: content,
      ContentType: mime.getType(path) ?? "application/octet-stream",
    }),
    { abortSignal: signal },
  );
}

/** Removes everything uploaded for a deployment. */
export async function deleteUpload({ client, bucket }: Storage, deploymentId: string) {
  for (;;) {
    const page = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefixFor(deploymentId) }),
    );
    const objects = (page.Contents ?? []).map(({ Key }) => ({ Key }));
    if (objects.length === 0) return;
    const result = await client.send(
      new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }),
    );
    if (result.Errors?.length) throw new Error(`Could not delete ${result.Errors[0]?.Key}`);
  }
}
