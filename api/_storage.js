const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function getStorageConfig() {
  const endpoint = (process.env.AWS_ENDPOINT_URL_S3 || '').trim().replace(/\/+$/, '');
  const accessKeyId = (process.env.AWS_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.AWS_SECRET_ACCESS_KEY || '').trim();
  const region = (process.env.AWS_REGION || 'us-east-2').trim();
  const bucket = (process.env.NEON_STORAGE_BUCKET || 'assets').trim();
  return { endpoint, accessKeyId, secretAccessKey, region, bucket };
}

function hasNeonStorage() {
  const c = getStorageConfig();
  return Boolean(c.endpoint && c.accessKeyId && c.secretAccessKey && c.bucket);
}

let cachedClient = null;
function getS3Client() {
  if (cachedClient) return cachedClient;
  const c = getStorageConfig();
  cachedClient = new S3Client({
    region: c.region,
    endpoint: c.endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: c.accessKeyId,
      secretAccessKey: c.secretAccessKey
    }
  });
  return cachedClient;
}

function buildAppMediaUrl(key) {
  return `/api/s3/${key}`;
}

async function uploadBufferToNeon(key, buffer, contentType) {
  const c = getStorageConfig();
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: c.bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType || 'application/octet-stream'
    })
  );
  return buildAppMediaUrl(key);
}

async function createPresignedUploadUrl(key, contentType) {
  const c = getStorageConfig();
  const cmd = new PutObjectCommand({
    Bucket: c.bucket,
    Key: key,
    ContentType: contentType || 'application/octet-stream'
  });
  const uploadUrl = await getSignedUrl(getS3Client(), cmd, { expiresIn: 600 });
  return {
    uploadUrl,
    publicUrl: buildAppMediaUrl(key),
    key
  };
}

async function createPresignedReadUrl(key) {
  const c = getStorageConfig();
  const cmd = new GetObjectCommand({
    Bucket: c.bucket,
    Key: key
  });
  return getSignedUrl(getS3Client(), cmd, { expiresIn: 3600 });
}

async function deleteObjectByUrl(url) {
  if (!url || !hasNeonStorage()) return;
  const c = getStorageConfig();
  let key = null;

  if (url.startsWith('/api/s3/')) {
    key = decodeURIComponent(url.slice('/api/s3/'.length));
  } else if (url.startsWith(`${c.endpoint}/${c.bucket}/`)) {
    key = decodeURIComponent(url.slice(`${c.endpoint}/${c.bucket}/`.length));
  }
  if (!key) return;

  try {
    await getS3Client().send(
      new DeleteObjectCommand({
        Bucket: c.bucket,
        Key: key
      })
    );
  } catch (err) {
    console.warn('[STORAGE DELETE WARN]', err.message);
  }
}

module.exports = {
  hasNeonStorage,
  uploadBufferToNeon,
  createPresignedUploadUrl,
  createPresignedReadUrl,
  deleteObjectByUrl
};
