// Product SQL fragment and the two public shapes: one for the mobile app, one for the admin dashboard.
import { effectiveDiscount } from './pricing.js';

export const PRODUCT_COLS = `p.id, p.barcode, p.name, p.brand, p.description, p.ingredients, p.allergens, p.labels, p.unit,
  p.price, p.discount_percentage, p.image, p.stock, p.low_stock_threshold, p.available, p.rating, p.rating_count,
  p.nutrition, p.nutriscore, p.nova_group, p.source, p.created_at, p.updated_at,
  c.slug AS category_slug, c.name AS category_name, c.active AS category_active`;
export const PRODUCT_FROM = 'products p JOIN categories c ON c.id = p.category_id';

// Shape expected by Frontend/src/types Product
export function appProduct(r, offers = []) {
  return {
    id: r.id,
    name: r.name,
    brand: r.brand,
    category: r.category_slug,
    categoryName: r.category_name,
    description: r.description,
    ingredients: r.ingredients || [],
    price: Number(r.price),
    discountPercentage: effectiveDiscount(r, offers),
    image: r.image,
    barcode: r.barcode,
    available: !!r.available && r.stock > 0,
    rating: Number(r.rating) || undefined,
    ratingCount: r.rating_count || 0,
    unit: r.unit || undefined,
    stockQuantity: r.stock,
    allergens: r.allergens || [],
    labels: r.labels || [],
    nutrition: r.nutrition || {},
    nutriscore: r.nutriscore || undefined,
  };
}

// Shape expected by scartigo-admin/client (same field names as the original admin API)
export function adminProduct(r) {
  return {
    id: r.id, name: r.name, brand: r.brand, category: r.category_name, description: r.description,
    ingredients: r.ingredients || [], price: Number(r.price), discountPercentage: Number(r.discount_percentage),
    image: r.image, barcode: r.barcode, stock: r.stock, lowStockThreshold: r.low_stock_threshold, available: r.available,
    unit: r.unit, rating: Number(r.rating), ratingCount: r.rating_count, source: r.source,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
