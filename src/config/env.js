const required = ['MONGODB_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'];
const { isValidEmail } = require('../validators/commonValidators');

function loadEnv() {
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  if (!/^mongodb(?:\+srv)?:\/\//.test(process.env.MONGODB_URI)) throw new Error('MONGODB_URI must be a MongoDB connection string.');
  const placeholders = [
    'replace_with_a_random_secret_at_least_32_characters',
    'replace_with_another_random_secret_at_least_32_characters',
    'replace_with_your_mongodb_replica_set_uri',
    'changeme',
    'change_me'
  ];
  if (placeholders.includes(process.env.MONGODB_URI.toLowerCase()) || placeholders.includes(process.env.JWT_ACCESS_SECRET.toLowerCase()) || placeholders.includes(process.env.JWT_REFRESH_SECRET.toLowerCase())) {
    throw new Error('MONGODB_URI and JWT secrets must not use example or placeholder values.');
  }
  for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) if (process.env[key].length < 32) throw new Error(`${key} must be at least 32 characters.`);
  if (process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values.');
  if (process.env.JWT_ACCESS_EXPIRES_IN) console.warn('JWT_ACCESS_EXPIRES_IN is unsupported and ignored; configure access-token lifetime with ACCESS_TOKEN_MINUTES.');
  const port = Number(process.env.PORT || 5000), accessMinutes = Number(process.env.ACCESS_TOKEN_MINUTES || 15), refreshDays = Number(process.env.REFRESH_TOKEN_DAYS || 30), bcryptRounds = Number(process.env.BCRYPT_ROUNDS || 12), loginRateLimit = Number(process.env.LOGIN_RATE_LIMIT || 10), apiRateLimit = Number(process.env.API_RATE_LIMIT || 3000), rateMaxAgeHours = Number(process.env.EXCHANGE_RATE_MAX_AGE_HOURS || 24), trustProxyHops = Number(process.env.TRUST_PROXY_HOPS || (process.env.NODE_ENV === 'production' ? 1 : 0));
  if (![port, accessMinutes, refreshDays, bcryptRounds, loginRateLimit, apiRateLimit, rateMaxAgeHours, trustProxyHops].every(Number.isInteger) || port < 1 || port > 65535 || accessMinutes < 1 || accessMinutes > 1440 || refreshDays < 1 || refreshDays > 365 || bcryptRounds < 10 || bcryptRounds > 15 || loginRateLimit < 1 || loginRateLimit > 100 || apiRateLimit < 100 || apiRateLimit > 100000 || rateMaxAgeHours < 1 || rateMaxAgeHours > 720 || trustProxyHops < 0 || trustProxyHops > 5) throw new Error('Invalid numeric environment configuration.');
  const nodeEnv = process.env.NODE_ENV || 'development';
  if (!['development', 'test', 'production'].includes(nodeEnv)) throw new Error('NODE_ENV must be development, test, or production.');
  const realtimeValue = (process.env.REALTIME_ENABLED || 'true').toLowerCase();
  if (!['true', 'false'].includes(realtimeValue)) throw new Error('REALTIME_ENABLED must be true or false.');
  const configuredCorsOrigins = (process.env.CORS_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean);
  const corsOrigins = [...new Set([
    ...configuredCorsOrigins,
    ...(nodeEnv === 'production' ? ['https://jmma-mt-frontend.vercel.app'] : [])
  ])];
  for (const origin of corsOrigins) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error('CORS_ORIGINS must contain only exact HTTP(S) origins without paths.');
    }
    if (!['https:', 'http:'].includes(parsedOrigin.protocol) || parsedOrigin.origin !== origin) {
      throw new Error('CORS_ORIGINS must contain only exact HTTP(S) origins without paths.');
    }
    if (nodeEnv === 'production' && parsedOrigin.protocol !== 'https:') {
      throw new Error('CORS_ORIGINS must use HTTPS in production.');
    }
  }
  const passwordResetWebhookUrl = (process.env.PASSWORD_RESET_WEBHOOK_URL || '').trim();
  if (passwordResetWebhookUrl) {
    try {
      const url = new URL(passwordResetWebhookUrl);
      if (!['https:', 'http:'].includes(url.protocol) || (nodeEnv === 'production' && url.protocol !== 'https:')) {
        throw new Error();
      }
    } catch {
      throw new Error('PASSWORD_RESET_WEBHOOK_URL must be a valid HTTP(S) URL; production requires HTTPS.');
    }
  }
  const notificationWebhookUrl = (process.env.NOTIFICATION_WEBHOOK_URL || '').trim();
  if (notificationWebhookUrl) {
    try {
      const url = new URL(notificationWebhookUrl);
      if (!['https:', 'http:'].includes(url.protocol) || (nodeEnv === 'production' && url.protocol !== 'https:')) {
        throw new Error();
      }
    } catch {
      throw new Error('NOTIFICATION_WEBHOOK_URL must be a valid HTTP(S) URL; production requires HTTPS.');
    }
  }
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const passwordResetFromEmail = (process.env.PASSWORD_RESET_FROM_EMAIL || '').trim();
  const deliveryEncryptionSecret = (process.env.DELIVERY_ENCRYPTION_KEY || '').trim();
  const deliveryEncryptionPreviousSecrets = (process.env.DELIVERY_ENCRYPTION_PREVIOUS_KEYS || '')
    .split(';').map(secret => secret.trim()).filter(Boolean);
  if (deliveryEncryptionSecret && deliveryEncryptionSecret.length < 32) {
    throw new Error('DELIVERY_ENCRYPTION_KEY must be at least 32 characters.');
  }
  if (deliveryEncryptionSecret && [
    process.env.JWT_ACCESS_SECRET,
    process.env.JWT_REFRESH_SECRET
  ].includes(deliveryEncryptionSecret)) {
    throw new Error('DELIVERY_ENCRYPTION_KEY must be different from JWT secrets.');
  }
  if (deliveryEncryptionPreviousSecrets.some(secret => secret.length < 32)) {
    throw new Error('Each DELIVERY_ENCRYPTION_PREVIOUS_KEYS value must be at least 32 characters.');
  }
  const deliveryEncryptionKeys = [...new Set([
    deliveryEncryptionSecret || process.env.JWT_REFRESH_SECRET,
    ...deliveryEncryptionPreviousSecrets,
    process.env.JWT_REFRESH_SECRET
  ])];
  const hasResendDelivery = Boolean(resendApiKey && passwordResetFromEmail);
  if (hasResendDelivery && !isValidEmail(passwordResetFromEmail)) {
    throw new Error('PASSWORD_RESET_FROM_EMAIL must be a valid email address.');
  }
  return {
    port: Number(process.env.PORT || 5000),
    mongoUri: process.env.MONGODB_URI,
    accessSecret: process.env.JWT_ACCESS_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessMinutes,
    refreshDays,
    bcryptRounds,
    loginRateLimit,
    apiRateLimit,
    rateMaxAgeHours,
    trustProxyHops,
    realtimeEnabled: realtimeValue === 'true',
    passwordResetWebhookUrl: passwordResetWebhookUrl || null,
    notificationWebhookUrl: notificationWebhookUrl || null,
    resendApiKey: resendApiKey || null,
    passwordResetFromEmail: passwordResetFromEmail || null,
    deliveryEncryptionSecret: deliveryEncryptionSecret || process.env.JWT_REFRESH_SECRET,
    deliveryEncryptionKeys,
    corsOrigins,
    cloudinaryCloudName: (process.env.CLOUDINARY_CLOUD_NAME || '').trim() || null,
    cloudinaryApiKey: (process.env.CLOUDINARY_API_KEY || '').trim() || null,
    cloudinaryApiSecret: (process.env.CLOUDINARY_API_SECRET || '').trim() || null,
    cloudinaryVoiceFolder: (process.env.CLOUDINARY_VOICE_FOLDER || 'jt-transfer/voice').trim(),
    businessName: process.env.BUSINESS_NAME || 'JT Transfer',
    businessPhone: process.env.BUSINESS_PHONE || '',
    businessAddress: process.env.BUSINESS_ADDRESS || '',
    nodeEnv
  };
}

module.exports = { loadEnv };
