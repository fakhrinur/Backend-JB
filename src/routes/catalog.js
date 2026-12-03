const express = require('express');
const prisma = require('../lib/prisma');
const { shapeCategory, shapeProduct } = require('../lib/shape');

const router = express.Router();

// FR-006, FR-007: katalog kategori + produk aktif
router.get('/categories', async (req, res) => {
  try {
    const categories = await prisma.category.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      include: { products: { where: { isActive: true }, orderBy: { price: 'asc' } } }
    });
    res.json(categories.map(shapeCategory));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// kompatibilitas frontend lama
router.get('/games', async (req, res) => {
  try {
    const categories = await prisma.category.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      include: { products: { where: { isActive: true }, orderBy: { price: 'asc' } } }
    });
    res.json(categories.map(shapeCategory));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-008: detail kategori/produk
router.get('/games/:slug', async (req, res) => {
  try {
    const category = await prisma.category.findUnique({
      where: { slug: req.params.slug },
      include: { products: { where: { isActive: true }, orderBy: { price: 'asc' } } }
    });
    if (!category || !category.isActive) return res.status(404).json({ error: 'Kategori tidak ditemukan' });
    res.json(shapeCategory(category));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/products/:id', async (req, res) => {
  try {
    const product = await prisma.product.findUnique({ where: { id: req.params.id }, include: { category: true } });
    if (!product || !product.isActive) return res.status(404).json({ error: 'Produk tidak ditemukan' });
    res.json({ ...shapeProduct(product), category: { id: product.category.id, name: product.category.name, slug: product.category.slug } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
