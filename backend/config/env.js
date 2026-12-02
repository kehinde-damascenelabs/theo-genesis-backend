/**
 * Environment variable configuration and validation
 */
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { getAllowedOrigins } from './origins.js';

// Get the directory name for proper path resolution
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from .env file
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

// Required environment variables
const requiredEnvVars = [
  'API_KEYS',
  'OPENAI_API_KEY'
];

// Check for missing required environment variables
const missingEnvVars = requiredEnvVars.filter(
  (envVar) => !process.env[envVar]
);

if (missingEnvVars.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvVars.join(', ')}`
  );
}

// Environment configuration object
const config = {
  // Server configuration
  port: process.env.PORT || 3000,
  frontendPort: process.env.F_LOCAL_HOST_PORT || 3001,
  environment: process.env.NODE_ENV || 'development',
  
  // API configurations
  // Comma-separated list, split so the middleware can compare EXACTLY. (It used to
  // be the raw string, and String.includes() let any substring of it through.)
  apiKeys: process.env.API_KEYS.split(',').map((k) => k.trim()).filter(Boolean),
  openAIKey: process.env.OPENAI_API_KEY,
  weatherApiKey: process.env.WEATHER_API_KEY,
  
  // AWS Configuration
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    bucketName: process.env.AWS_S3_BUCKET_NAME || 'transcript-storage'
  },
  
  // CORS configuration. In production the browser origins allowed to call this API
  // come from CORS_ALLOWED_ORIGINS (comma-separated, e.g. your Vercel URL).
  corsOptions: {
    get allowedOrigins() {
      return getAllowedOrigins();
    }
  },

  // Rate limiting
  rateLimit: {
    windowMs: 60 * 1000, // 1 minute
    max: Number(process.env.RATE_LIMIT_MAX) || 120
  },
  
  // File paths
  paths: {
    credentials: path.resolve(__dirname, '..', 'credentials.json'),
    token: path.resolve(__dirname, '..', 'token.json')
  }
};

export default config;