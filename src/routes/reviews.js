const express = require('express');
const prisma = require('../lib/prisma');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

router.get('/reviews', async (req, res) => {
  try {
    const reviews = await prisma.review.findMany({
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { id: true, name: true } } },
      take: 20
    });

    const agg = await prisma.review.aggregate({
      _avg: { rating: true },
      _count: { rating: true }
    });

    res.json({
      reviews: reviews.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        user: r.user ? { id: r.user.id, name: r.user.name } : { name: 'Anonymous' }
      })),
      averageRating: agg._avg.rating ? Number(agg._avg.rating.toFixed(1)) : 0,
      totalReviews: agg._count.rating || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/reviews', authenticateToken, async (req, res) => {
  try {
    const { rating, comment } = req.body;
    const r = Number(rating);
    const c = (comment || '').trim();

    if (!Number.isInteger(r) || r < 1 || r > 5) {
      return res.status(400).json({ error: 'Rating harus antara 1 sampai 5' });
    }
    if (!c || c.length < 3 || c.length > 500) {
      return res.status(400).json({ error: 'Komentar wajib diisi (3-500 karakter)' });
    }

    const completed = await prisma.order.count({
      where: { userId: req.user.id, status: 'COMPLETED' }
    });
    if (completed === 0) {
      return res.status(403).json({ error: 'Review hanya untuk pembeli dengan pesanan COMPLETED' });
    }

    const review = await prisma.review.upsert({
      where: { userId: req.user.id },
      update: { rating: r, comment: c },
      create: { userId: req.user.id, rating: r, comment: c },
      include: { user: { select: { id: true, name: true } } }
    });

    res.status(201).json({
      id: review.id,
      rating: review.rating,
      comment: review.comment,
      createdAt: review.createdAt,
      user: review.user ? { id: review.user.id, name: review.user.name } : { name: 'Anonymous' }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
