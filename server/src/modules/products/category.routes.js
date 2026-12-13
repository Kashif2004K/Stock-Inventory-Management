import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
import { objectIdSchema } from '../../shared/validation/pagination.js';
import { recordAudit } from '../audit/audit.service.js';
import { Category } from './models/Category.js';
import { serializeCategory } from './product.service.js';

const categoryBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    parentCategoryId: objectIdSchema.nullable().optional().default(null),
    isActive: z.boolean().optional()
  })
  .strict();

function mapCategoryDuplicate(error) {
  if (error?.code === 11000) {
    return new ConflictError('A category with this name already exists.', 'CATEGORY_EXISTS', {
      field: 'name'
    });
  }
  return error;
}

function categorySnapshot(category) {
  return {
    name: category.name,
    parentCategoryId: category.parentCategoryId ? category.parentCategoryId.toString() : null,
    isActive: category.isActive
  };
}

export const categoryRouter = Router();
categoryRouter.use(authenticate, enforceBusinessAccess);

categoryRouter.get(
  '/',
  requirePermission('viewCatalog'),
  asyncHandler(async (req, res) => {
    const categories = await Category.find({ businessId: req.auth.business._id })
      .sort({ name: 1 })
      .lean();
    res.json({
      success: true,
      data: { categories: categories.map(serializeCategory) },
      meta: {}
    });
  })
);

categoryRouter.post(
  '/',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const input = categoryBodySchema.parse(req.body);
    if (input.parentCategoryId) {
      const parent = await Category.exists({
        _id: input.parentCategoryId,
        businessId: req.auth.business._id
      });
      if (!parent) throw new NotFoundError('Parent category not found in this business.');
    }

    const category = new Category({ ...input, businessId: req.auth.business._id });
    try {
      await category.save();
    } catch (error) {
      throw mapCategoryDuplicate(error);
    }
    await recordAudit({
      businessId: req.auth.business._id,
      actorUserId: req.auth.user._id,
      action: 'category.created',
      entityType: 'Category',
      entityId: category._id,
      summary: `Category ${category.name} created.`,
      after: categorySnapshot(category)
    });
    res.status(201).json({
      success: true,
      data: { category: serializeCategory(category) },
      meta: {}
    });
  })
);

categoryRouter.patch(
  '/:categoryId',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const categoryId = objectIdSchema.parse(req.params.categoryId);
    const input = categoryBodySchema.partial().strict().parse(req.body);

    const category = await Category.findOne({
      _id: categoryId,
      businessId: req.auth.business._id
    });
    if (!category) throw new NotFoundError('Category not found.');

    const before = categorySnapshot(category);

    if (input.parentCategoryId) {
      const parent = await Category.exists({
        _id: input.parentCategoryId,
        businessId: req.auth.business._id
      });
      if (!parent) throw new NotFoundError('Parent category not found in this business.');
    }
    for (const field of ['name', 'parentCategoryId', 'isActive']) {
      if (input[field] !== undefined) category[field] = input[field];
    }

    try {
      await category.save();
    } catch (error) {
      throw mapCategoryDuplicate(error);
    }
    await recordAudit({
      businessId: req.auth.business._id,
      actorUserId: req.auth.user._id,
      action: 'category.updated',
      entityType: 'Category',
      entityId: category._id,
      summary: `Category ${category.name} updated.`,
      before,
      after: categorySnapshot(category)
    });
    res.json({ success: true, data: { category: serializeCategory(category) }, meta: {} });
  })
);
