import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { getDbHealth } from './config/db.js';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createMutationRateLimit } from './middleware/authRateLimit.js';
import { ForbiddenError } from './shared/errors/AppError.js';
import { asyncHandler } from './shared/utils/asyncHandler.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { businessRouter } from './modules/businesses/business.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { storeRouter } from './modules/stores/store.routes.js';
import { productRouter } from './modules/products/product.routes.js';
import { categoryRouter } from './modules/products/category.routes.js';
import { supplierRouter } from './modules/suppliers/supplier.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { purchaseOrderRouter } from './modules/purchase-orders/purchase-order.routes.js';
import { adjustmentRouter } from './modules/adjustments/adjustment.routes.js';
import { stockCountRouter } from './modules/stock-counts/stock-count.routes.js';
import { transferRouter } from './modules/transfers/transfer.routes.js';
import { reportRouter } from './modules/reports/report.routes.js';
import { dashboardRouter } from './modules/reports/dashboard.routes.js';
import { auditRouter } from './modules/audit/audit.routes.js';

/**
 * Builds the Express application without side effects (no DB connect or listen).
 */
export function createApp({
  allowedOrigins = env.allowedOrigins,
  dbHealthCheck = getDbHealth
} = {}) {
  const app = express();

  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new ForbiddenError('Origin is not allowed by CORS policy.', 'CORS_FORBIDDEN'));
      },
      credentials: true
    })
  );
  app.use((req, _res, next) => {
    const origin = req.get('origin');
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (isMutation && origin && !allowedOrigins.includes(origin)) {
      return next(new ForbiddenError('Origin is not allowed by CORS policy.', 'CORS_FORBIDDEN'));
    }
    return next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(requestIdMiddleware);

  const healthHandler = asyncHandler(async (_req, res) => {
    const db = await dbHealthCheck();
    const healthy = db.connected && db.replicaSet;
    res.status(healthy ? 200 : 503).json({
      success: true,
      data: {
        status: healthy ? 'ok' : 'degraded',
        service: 'retail-inventory-api',
        db,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString()
      },
      meta: {}
    });
  });

  app.get('/health', healthHandler);

  const apiV1 = express.Router();
  apiV1.use(createMutationRateLimit());
  apiV1.get('/health', healthHandler);
  apiV1.use('/auth', authRouter);
  apiV1.use('/business', businessRouter);
  apiV1.use('/users', usersRouter);
  apiV1.use('/stores', storeRouter);
  apiV1.use('/products', productRouter);
  apiV1.use('/categories', categoryRouter);
  apiV1.use('/suppliers', supplierRouter);
  apiV1.use('/inventory', inventoryRouter);
  apiV1.use('/purchase-orders', purchaseOrderRouter);
  apiV1.use('/adjustments', adjustmentRouter);
  apiV1.use('/stock-counts', stockCountRouter);
  apiV1.use('/transfers', transferRouter);
  apiV1.use('/reports', reportRouter);
  apiV1.use('/dashboard', dashboardRouter);
  apiV1.use('/audit-logs', auditRouter);

  app.use('/api/v1', apiV1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
