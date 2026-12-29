// server/index.js
const express = require('express');
const http = require('http');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const helmet = require('helmet');
const multer = require('multer');
const fs = require('fs');
const cron = require('node-cron');
require('dotenv').config();

// Socket.IO
const { initializeSocket } = require('./utils/socketService');

// Import routes
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const tripRoutes = require('./routes/trips');
const transportRoutes = require('./routes/transportation');
const lodgingRoutes = require('./routes/lodging');
const activityRoutes = require('./routes/activities');
const documentRoutes = require('./routes/documents');
const checklistRoutes = require('./routes/checklists');
const budgetRoutes = require('./routes/budgets');
const personalBudgetRoutes = require('./routes/personalBudgets');
const brainstormRoutes = require('./routes/brainstorm');
const oembedRoutes = require('./routes/oembed');
const apiKeyRoutes = require('./routes/apiKeys');

// Database initialization
const { initializeDatabase, db } = require('./db/database'); // Added db export

// Trip reminder emails (scheduled below)
const { sendTripReminders } = require('./utils/tripReminders');
const { formatEmailDate } = require('./utils/emailService');
const { getFallbackImageUrl } = require('./utils/ssrUtils');

// Escape values interpolated into server-rendered HTML meta tags.
// Without this a trip named `</title><script>...</script>` executes for anyone
// who opens the trip or its public share link.
const escapeHtml = (value) => String(value ?? '').replace(
  /[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
);

// Email Queue Service
const { initializeEmailQueue, startEmailQueueProcessor } = require('./utils/emailQueueService');

// Refuse to start without a real signing secret — tokens signed with a weak or
// default secret can be forged, which would let anyone impersonate any account.
const INSECURE_SECRETS = ['your-secret-key', 'your-session-secret', 'secret', 'changeme'];
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 ||
  INSECURE_SECRETS.includes(process.env.JWT_SECRET)) {
  console.error(
    '\nFATAL: JWT_SECRET must be set to a unique random value of at least 32 characters.\n' +
    'Generate one with:  openssl rand -hex 32\n'
  );
  process.exit(1);
}

// Initialize express app
const app = express();
const PORT = process.env.PORT || 5000;

// Reverse proxy support. Auth rate limits are keyed by client IP, so behind a
// proxy (nginx, Caddy, Cloudflare, a docker ingress) the real address only
// arrives in X-Forwarded-For. Enable this by setting TRUST_PROXY:
//   TRUST_PROXY=1            trust one proxy hop (typical)
//   TRUST_PROXY=loopback     trust local proxies
//   TRUST_PROXY=true         trust all hops (only behind a proxy you control)
// Leave it unset when the app is exposed directly — trusting a forwarded header
// that anyone can send would let a client spoof its IP and bypass the limits.
if (process.env.TRUST_PROXY) {
  const value = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(value) ? Number(value) : value === 'true' ? true : value);
  console.log(`Trusting proxy: ${value}`);
}

// Create uploads directory if it doesn't exist
const { UPLOADS_ROOT } = require('./utils/uploadPaths');
const uploadsDir = UPLOADS_ROOT;
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Ensure DB directory exists
const dbDir = path.join(__dirname, 'db', 'data');
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      "default-src": ["'self'"],
      // No 'unsafe-inline': the Vite build emits only external module scripts,
      // and Mapbox GL runs its workers from blob: (worker-src), not inline
      // scripts. Keeping script-src strict is the main XSS mitigation.
      "script-src": ["'self'"],
      "style-src": [
        "'self'",
        "'unsafe-inline'",
        "blob:",
        "https://fonts.googleapis.com", // Google Fonts
        "https://api.mapbox.com" // Mapbox GL CSS
      ],
      "img-src": [
        "'self'",
        "data:",
        "blob:",
        "https://images.unsplash.com",
        "https://*.tiles.mapbox.com", // Mapbox map tiles
        "https://api.mapbox.com", // Mapbox images/sprites
        process.env.FRONTEND_URL
      ],
      "connect-src": [
        "'self'",
        "https://api.mapbox.com", // Mapbox API (geocoding, styles, etc.)
        "https://events.mapbox.com" // Mapbox analytics (optional)
      ],
      "worker-src": ["'self'", "blob:"], // Web Workers for Mapbox GL
      "child-src": ["'self'", "blob:"], // For older browsers
      "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
    },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
}));
// Request logging: full access log in development, but in production only
// failed requests (4xx/5xx) — per-request logging is just noise in the
// Docker logs and errors still leave a trace.
if (process.env.NODE_ENV === 'production') {
  app.use(morgan('combined', { skip: (req, res) => res.statusCode < 400 }));
} else {
  app.use(morgan('dev'));
}

// CORS configuration — origins from CORS_ORIGINS env var (comma-separated)
const corsOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',').map(o => o.trim())
  : ['http://localhost:3000', 'capacitor://localhost', 'https://localhost'];

const corsOptions = {
  origin: corsOrigins,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
};

app.use(cors(corsOptions));
// Preflight must use the same restrictive options — a bare cors() here would
// answer every preflight with Access-Control-Allow-Origin: *
app.options('*', cors(corsOptions));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static files - provide access to uploads directory
//
// Uploaded documents (tickets, passports, booking confirmations) must NOT be
// publicly readable: they are served only through /api/documents/:id/view|download,
// which enforces trip membership and the personal-document rule.
app.use('/uploads/documents', (req, res) => {
  res.status(403).json({ message: 'Documents must be accessed through the API' });
});

// Remaining uploads are user-visible images (avatars, covers, banners) rendered
// in <img> tags without auth headers. nosniff stops a mislabelled file from
// being interpreted as HTML/script on this origin.
app.use('/uploads', express.static(uploadsDir, {
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/transportation', transportRoutes);
app.use('/api/lodging', lodgingRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/checklists', checklistRoutes);
app.use('/api/budgets', budgetRoutes);
app.use('/api/personal-budgets', personalBudgetRoutes);
app.use('/api/brainstorm', brainstormRoutes);
app.use('/api/oembed', oembedRoutes);
app.use('/api/api-keys', apiKeyRoutes);

// Serve static files from the React app in production
if (process.env.NODE_ENV === 'production') {
  // Serve the static files from the React app
  const frontendBuildPath = path.join(__dirname, '../client/dist');

  // --- Link-preview meta tags ---
  // Only PUBLIC share links get server-rendered meta tags (below). A regular
  // /trips/:tripId URL is answered with the plain app shell: previews are
  // fetched by crawlers that hold no session, so rendering one here would
  // hand a private trip's name, dates, description and cover to anyone who
  // has (or guesses, or once had) its id.

  // SSR for public trip share links
  app.get('/trip/public/:token', async (req, res, next) => {
    try {
      const { token } = req.params;
      const trip = db.prepare('SELECT name, description, location, start_date, end_date, cover_image FROM trips WHERE public_share_token = ?').get(token);

      if (!trip) return next();

      const indexPath = path.join(frontendBuildPath, 'index.html');
      let htmlData = fs.readFileSync(indexPath, 'utf8');

      const pageTitle = trip.name;
      const tripDates = `${formatEmailDate(trip.start_date)} - ${formatEmailDate(trip.end_date)}`;
      const pageDescription = (trip.description || `A trip to ${trip.location || 'an amazing place'} from ${tripDates}.`).substring(0, 160);
      const protocol = req.get('x-forwarded-proto') || req.protocol;
      const host = req.get('host');
      const fullUrl = `${protocol}://${host}${req.originalUrl}`;

      let fullImageUrl = getFallbackImageUrl('trip');
      if (trip.cover_image) {
        fullImageUrl = trip.cover_image.startsWith('http')
          ? trip.cover_image
          : `${protocol}://${host}${trip.cover_image}`;
      }

      const oembedUrl = `${protocol}://${host}/api/oembed?url=${encodeURIComponent(fullUrl)}&format=json`;
      const metaTags = `
        <title>${escapeHtml(pageTitle)}</title>
        <meta name="description" content="${escapeHtml(pageDescription)}">
        <meta property="og:title" content="${escapeHtml(pageTitle)}">
        <meta property="og:description" content="${escapeHtml(pageDescription)}">
        <meta property="og:image" content="${escapeHtml(fullImageUrl)}">
        <meta property="og:url" content="${escapeHtml(fullUrl)}">
        <meta property="og:type" content="website">
        <meta name="twitter:card" content="summary_large_image">
        <link rel="alternate" type="application/json+oembed" href="${escapeHtml(oembedUrl)}" title="${escapeHtml(pageTitle)}" />
      `;

      htmlData = htmlData.replace('</head>', `${metaTags}</head>`);
      res.header('Content-Type', 'text/html').send(htmlData);
    } catch (err) {
      console.error('SSR Meta Tag Error (Public Trip):', err);
      next();
    }
  });

  app.use(express.static(path.join(__dirname, '../client/dist')));

  // A build file that does not exist is a 404, not the app shell. Answering
  // a stale client's request for an old /assets/*.js with index.html makes
  // the browser (and the service worker cache) treat HTML as a script.
  app.use('/assets', (req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // For any request that doesn't match the above routes, send the React app
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../client/dist/index.html'));
  });
} else {
  // Basic route for testing in development
  app.get('/', (req, res) => {
    res.send('Travel Companion API is running!');
  });
}

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// --- Trip Reminder Cron Job ---
// Every day at 08:00 UTC: email the members of trips that start tomorrow.
cron.schedule('0 8 * * *', () => {
  sendTripReminders().catch((error) => {
    console.error('Error running trip reminder job:', error);
  });
}, {
  timezone: 'UTC'
});


// Initialize database and start server
initializeDatabase()
  .then(() => {
    // Initialize email queue table
    initializeEmailQueue();

    // Start the email queue processor
    startEmailQueueProcessor();

    // Create HTTP server and attach Socket.IO
    const httpServer = http.createServer(app);
    initializeSocket(httpServer);

    // Listen on all network interfaces (0.0.0.0) instead of just localhost
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`Real-time collaboration enabled via Socket.IO`);
      console.log(`Access the app at http://localhost:${PORT} or http://<your-ip-address>:${PORT}`);
    });
  })
  .catch(err => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });