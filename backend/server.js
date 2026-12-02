/**
 * Main server entry point
 */
import express from 'express';
import cors from 'cors';
import config from './config/env.js';
import logger from './utils/logger.js';

// Import routes
import openaiRoutes from './routes/openaiRoutes.js';
import calendarRoutes from './routes/calendarRoutes.js';
import weatherRoutes from './routes/weatherRoutes.js';
import audioRoutes from './routes/audioRoutes.js';

// Import middleware
import apiKeyMiddleware from './middleware/apiKey.js';
import errorHandler from './middleware/errorHandler.js';
import { requireAllowedOrigin } from './middleware/guards.js';
import rateLimiter from './middleware/rateLimit.js';

// Create Express application
const app = express();

// ============================================================================
// STEP 1: Set up Middleware
// ============================================================================

// Behind Railway's proxy, req.ip must come from X-Forwarded-For (one hop),
// otherwise every visitor shares the proxy's IP and the per-IP rate limits
// either lump all users together or can be spoofed.
app.set('trust proxy', 1);

// Only the audio-archive route legitimately receives large bodies (base64 audio).
app.use('/audio', express.json({ limit: '50mb' }));

// Everything else gets a small body limit.
app.use(express.json({ limit: '100kb' }));

// Apply CORS middleware globally with configured origins
app.use(
  cors({
    origin: (origin, callback) => {
      // If the request has no origin (e.g., a same-origin request) or if the origin is in the allowed list, allow the request
      if (!origin || config.corsOptions.allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        // If the origin is not allowed, return an error
        callback(Object.assign(new Error('Not allowed by CORS'), { statusCode: 403 }));
      }
    }
  })
);

// Apply rate limiting to all requests
app.use(rateLimiter);

// Request logging middleware
app.use((req, res, next) => {
  const start = Date.now();
  
  // When the response is finished, log the HTTP request
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.httpRequest(req, res, duration);
  });
  
  next();
});

// ============================================================================
// STEP 2: Define Routes
// ============================================================================

// In production, browser-facing API routes only accept the allowed frontend origin
app.use(['/getEKey', '/realtime', '/calendar', '/weather', '/audio'], requireAllowedOrigin);

// Mount all OpenAI routes
// This will make routes available at /session and /getEKey directly
app.use('/', openaiRoutes);

// Calendar routes
app.use('/calendar', calendarRoutes);

// Weather routes
app.use('/weather', weatherRoutes);

// Audio routes
app.use('/audio', audioRoutes);

// Handle 404 errors
app.use((req, res) => {
  logger.warn(`Route not found: ${req.method} ${req.url}`);
  res.status(404).json({ error: 'Not Found - The requested resource does not exist' });
});

// Error handling middleware (must be the last middleware)
app.use(errorHandler);

// ============================================================================
// STEP 3: Start the Server
// ============================================================================

app.listen(config.port, () => {
  logger.info(`Server running on port ${config.port}`);
});