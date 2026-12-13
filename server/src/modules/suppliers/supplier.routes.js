import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { NotFoundError } from '../../shared/errors/AppError.js';
import { recordAudit } from '../audit/audit.service.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import { Supplier } from './models/Supplier.js';

const supplierBodySchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    contactName: z.string().trim().max(120).optional().default(''),
    phone: z.string().trim().max(40).optional().default(''),
    email: z.union([z.string().trim().email().max(254), z.literal('')]).optional().default(''),
    address: z.string().trim().max(500).optional().default(''),
    notes: z.string().trim().max(1000).optional().default(''),
    isActive: z.boolean().optional()
  })
  .strict();

const listQuerySchema = z.object({ ...paginationShape, search: z.string().trim().max(100).optional() }).strict();

function serializeSupplier(supplier) {
  return {
    id: supplier._id.toString(),
    name: supplier.name,
    contactName: supplier.contactName || '',
    phone: supplier.phone || '',
    email: supplier.email || '',
    address: supplier.address || '',
    notes: supplier.notes || '',
    isActive: supplier.isActive
  };
}

function supplierSnapshot(supplier) {
  return {
    name: supplier.name,
    contactName: supplier.contactName || '',
    phone: supplier.phone || '',
    email: supplier.email || '',
    address: supplier.address || '',
    notes: supplier.notes || '',
    isActive: supplier.isActive
  };
}

export const supplierRouter = Router();
supplierRouter.use(authenticate, enforceBusinessAccess);

supplierRouter.get(
  '/',
  requirePermission('viewCatalog'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const { skip, limit } = paginationWindow(query);
    const filter = { businessId: req.auth.business._id };
    if (query.search) {
      filter.name = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }

    const [total, suppliers] = await Promise.all([
      Supplier.countDocuments(filter),
      Supplier.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean()
    ]);

    res.json({
      success: true,
      data: { suppliers: suppliers.map(serializeSupplier) },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

supplierRouter.post(
  '/',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const input = supplierBodySchema.parse(req.body);
    const supplier = await Supplier.create({ ...input, businessId: req.auth.business._id });
    await recordAudit({
      businessId: req.auth.business._id,
      actorUserId: req.auth.user._id,
      action: 'supplier.created',
      entityType: 'Supplier',
      entityId: supplier._id,
      summary: `Supplier ${supplier.name} created.`,
      after: supplierSnapshot(supplier)
    });
    res.status(201).json({
      success: true,
      data: { supplier: serializeSupplier(supplier) },
      meta: {}
    });
  })
);

supplierRouter.get(
  '/:supplierId',
  requirePermission('viewCatalog'),
  asyncHandler(async (req, res) => {
    const supplierId = objectIdSchema.parse(req.params.supplierId);
    const supplier = await Supplier.findOne({
      _id: supplierId,
      businessId: req.auth.business._id
    }).lean();
    if (!supplier) throw new NotFoundError('Supplier not found.');
    res.json({ success: true, data: { supplier: serializeSupplier(supplier) }, meta: {} });
  })
);

supplierRouter.patch(
  '/:supplierId',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const supplierId = objectIdSchema.parse(req.params.supplierId);
    const input = supplierBodySchema.partial().strict().parse(req.body);

    const supplier = await Supplier.findOne({
      _id: supplierId,
      businessId: req.auth.business._id
    });
    if (!supplier) throw new NotFoundError('Supplier not found.');

    const before = supplierSnapshot(supplier);

    for (const field of Object.keys(input)) {
      supplier[field] = input[field];
    }
    await supplier.save();
    await recordAudit({
      businessId: req.auth.business._id,
      actorUserId: req.auth.user._id,
      action: 'supplier.updated',
      entityType: 'Supplier',
      entityId: supplier._id,
      summary: `Supplier ${supplier.name} updated.`,
      before,
      after: supplierSnapshot(supplier)
    });
    res.json({ success: true, data: { supplier: serializeSupplier(supplier) }, meta: {} });
  })
);
