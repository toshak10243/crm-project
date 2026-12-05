// App ki saari environment variables yahan se aati hain
// Direct process.env use karne ki jagah ye config use karo everywhere

export default () => {
  if (process.env.NODE_ENV === 'production') {
    for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'MASTER_DB_PASSWORD', 'FRONTEND_URL', 'INTEGRATION_ENCRYPTION_KEY']) {
      const value = process.env[key];
      if (!value || (key.includes('SECRET') && (value.length < 32 || value.includes('change-in-production')))) {
        throw new Error(`A secure ${key} is required in production`);
      }
    }
    if (process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) throw new Error('JWT secrets must differ');
    if (!process.env.FRONTEND_URL.startsWith('https://')) throw new Error('Production FRONTEND_URL must use HTTPS');
    if (!/^[a-f0-9]{64}$/i.test(process.env.INTEGRATION_ENCRYPTION_KEY)) throw new Error('Integration encryption key must be 32 bytes in hex');
  }
  return ({
  port: parseInt(process.env.PORT, 10) || 3001,

  masterDb: {
    host: process.env.MASTER_DB_HOST || 'localhost',
    port: parseInt(process.env.MASTER_DB_PORT, 10) || 5432,
    database: process.env.MASTER_DB_NAME || 'crm_master',
    user: process.env.MASTER_DB_USER || 'postgres',
    password: process.env.MASTER_DB_PASSWORD || 'password',
  },

  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    password: process.env.REDIS_PASSWORD || '',
  },

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || 'access-secret-change-in-production',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'refresh-secret-change-in-production',
    accessExpires: process.env.JWT_ACCESS_EXPIRES || '15m',
    refreshExpires: process.env.JWT_REFRESH_EXPIRES || '30d',
  },

  frontend: {
    url: process.env.FRONTEND_URL || 'http://localhost:5173',
  },

  smtp: {
    host: process.env.SMTP_HOST || process.env.MAIL_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || process.env.MAIL_PORT || '587', 10),
    user: process.env.SMTP_USER || process.env.MAIL_USER || '',
    pass: process.env.SMTP_PASS || process.env.MAIL_PASS || '',
  },

  upload: {
    dir: process.env.UPLOAD_DIR || './uploads',
    maxSize: parseInt(process.env.MAX_FILE_SIZE, 10) || 10485760,
  },

  superAdmin: {
    email: process.env.SUPER_ADMIN_EMAIL || 'superadmin@crm.com',
    password: process.env.SUPER_ADMIN_PASSWORD || '',
  },

  // Humari company details -- Invoice mein aayega
  company: {
    name: process.env.CRM_COMPANY_NAME || 'CRM System',
    email: process.env.CRM_COMPANY_EMAIL || 'info@crmsystem.com',
    phone: process.env.CRM_COMPANY_PHONE || '',
    address: process.env.CRM_COMPANY_ADDRESS || '',
    gst: process.env.CRM_COMPANY_GST || '',
    website: process.env.CRM_COMPANY_WEBSITE || '',
    logo: process.env.CRM_COMPANY_LOGO || 'uploads/logo.png',
  },
});
};
