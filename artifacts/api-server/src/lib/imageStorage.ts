import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";

// Product images live in Cloudflare R2, reached over its S3-compatible API.
// Keys and metadata match what the earlier Cloudflare Worker wrote, so images
// already in the bucket keep working.

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const IMAGE_KEY_PATTERN = /^uploads\/[0-9a-f-]{36}$/i;
const CACHE_CONTROL = "public, max-age=86400";

export class ImageStorageNotConfiguredError extends Error {
  constructor(missing: string[]) {
    super(`Image storage is not configured. Missing: ${missing.join(", ")}`);
    this.name = "ImageStorageNotConfiguredError";
  }
}

export type StoredImage = {
  contentType: string;
  size: number;
  etag?: string;
  published: boolean;
  storeSlug: string;
};

let client: S3Client | null = null;

function r2(): { client: S3Client; bucket: string } {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, R2_ENDPOINT } = process.env;
  const missing = [
    !R2_ENDPOINT && !R2_ACCOUNT_ID && "R2_ACCOUNT_ID",
    !R2_ACCESS_KEY_ID && "R2_ACCESS_KEY_ID",
    !R2_SECRET_ACCESS_KEY && "R2_SECRET_ACCESS_KEY",
    !R2_BUCKET_NAME && "R2_BUCKET_NAME",
  ].filter((name): name is string => Boolean(name));
  if (missing.length) throw new ImageStorageNotConfiguredError(missing);

  client ??= new S3Client({
    region: "auto",
    endpoint: R2_ENDPOINT || `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID!, secretAccessKey: R2_SECRET_ACCESS_KEY! },
    forcePathStyle: true,
    // R2 does not implement the SDK's optional default checksums.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return { client, bucket: R2_BUCKET_NAME! };
}

function defaultStoreSlug(): string {
  return process.env.DEFAULT_STORE_SLUG || "gadget-store";
}

export function isValidImage(bytes: Buffer, contentType: string): boolean {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return false;
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isWebp = bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  const isAvif = bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp" && /^(avif|avis)$/.test(bytes.toString("ascii", 8, 12));
  return (contentType === "image/jpeg" && isJpeg)
    || (contentType === "image/png" && isPng)
    || (contentType === "image/webp" && isWebp)
    || (contentType === "image/avif" && isAvif);
}

export async function putImage(key: string, bytes: Buffer, contentType: string, storeSlug: string): Promise<void> {
  const { client, bucket } = r2();
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: bytes,
    ContentType: contentType,
    CacheControl: CACHE_CONTROL,
    Metadata: { published: "false", storeslug: storeSlug },
  }));
}

/** Returns null when no object exists under the key. */
export async function getImageInfo(key: string): Promise<StoredImage | null> {
  const { client, bucket } = r2();
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      contentType: head.ContentType ?? "application/octet-stream",
      size: head.ContentLength ?? 0,
      etag: head.ETag,
      published: head.Metadata?.published === "true",
      storeSlug: head.Metadata?.storeslug ?? defaultStoreSlug(),
    };
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function openImage(key: string): Promise<Readable> {
  const { client, bucket } = r2();
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return object.Body as Readable;
}

export async function publishImage(key: string, info: StoredImage): Promise<void> {
  const { client, bucket } = r2();
  await client.send(new CopyObjectCommand({
    Bucket: bucket,
    Key: key,
    CopySource: `${bucket}/${key}`,
    MetadataDirective: "REPLACE",
    ContentType: info.contentType,
    CacheControl: CACHE_CONTROL,
    Metadata: { published: "true", storeslug: info.storeSlug },
  }));
}

export async function deleteImage(key: string): Promise<void> {
  const { client, bucket } = r2();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function listImages(storeSlug: string): Promise<Array<{ imageUrl: string; published: boolean; size: number }>> {
  const { client, bucket } = r2();
  const images: Array<{ imageUrl: string; published: boolean; size: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "uploads/", ContinuationToken: cursor }));
    const keys = (page.Contents ?? []).map((object) => object.Key ?? "").filter((key) => IMAGE_KEY_PATTERN.test(key));
    // Listing does not return custom metadata, so read it in small batches.
    for (let index = 0; index < keys.length; index += 20) {
      const batch = keys.slice(index, index + 20);
      const infos = await Promise.all(batch.map((key) => getImageInfo(key)));
      infos.forEach((info, position) => {
        if (!info || info.storeSlug !== storeSlug) return;
        const query = info.published ? "" : `?storeSlug=${encodeURIComponent(storeSlug)}`;
        images.push({
          imageUrl: `/api/storage/objects/${batch[position]}${query}`,
          published: info.published,
          size: info.size,
        });
      });
    }
    cursor = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (cursor);
  return images;
}
