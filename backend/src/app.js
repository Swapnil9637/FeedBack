// ==========================================
// 1. OTel Trace & Metrics Initialization
// (Must be the very first thing to run!)
// ==========================================
process.env.OTEL_EXPORTER_OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'https://deployraai.onrender.com/api/observability/traces';
process.env.OTEL_SERVICE_NAME = 'FeedBack';

const { 
  initExpressObservability, 
  observabilityMiddleware, 
  errorObservabilityMiddleware 
} = require('@swapnil454/tracepilot/express');

initExpressObservability();

// ==========================================
// 2. Continuous Profiling (CPU & Memory)
// ==========================================
const { startNodeProfiling } = require('./tracepilot-node-profiler');
startNodeProfiling();

// ==========================================
// 3. Express App Setup
// ==========================================
const express = require('express');
const sequelize = require('./config/database');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const storeRoutes = require('./routes/stores');
const ratingRoutes = require('./routes/ratings');
const dashboardRouter = require('./routes/dashboard');
const { createFirewallMiddleware } = require("@swapnil454/tracepilot/firewall");

const app = express();
app.use(createFirewallMiddleware({
  projectId: "6aaaeb61b44c3e52e9fba443",
  policyRefreshMs: 15000,
  failOpen: true,
}));
const PORT = process.env.PORT || 8000;

// Apply the Request tracing middleware here!
app.use(observabilityMiddleware());

app.set('trust proxy', 1);
app.use(express.json());

const allowedOrigins = process.env.CLIENT_URL?.split(',').map(url => url.trim()) || [];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.warn(`CORS blocked: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'traceparent', 'tracestate'],
}));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

sequelize
  .authenticate()
  .then(() => {
    console.log('PostgreSQL connected');
    return sequelize.sync({ alter: true }); 
  })
  .then(() => console.log('Database synced successfully'))
  .catch((err) => {
    console.error('Database connection error:', err);
    process.exit(1);
  });

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/ratings', ratingRoutes);
app.use('/api', dashboardRouter);

app.get('/', (req, res) => {
  res.send('Rating App API is running');
});

// Apply the Error tracing middleware right before the generic error handler!
app.use(errorObservabilityMiddleware());

app.use((err, req, res, next) => {
  console.error(err.stack);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong!', message: err.message });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});