const prisma = require('./prisma');

const logAudit = async (txOrPrisma, { userId, action, entity, entityId, before, after, ipAddress }) => {
  const db = txOrPrisma || prisma;
  try {
    await db.auditLog.create({
      data: {
        userId: userId || null,
        action,
        entity,
        entityId: entityId || null,
        before: before ? JSON.parse(JSON.stringify(before, (k,v) => typeof v === 'bigint' ? v.toString() : v)) : null,
        after: after ? JSON.parse(JSON.stringify(after, (k,v) => typeof v === 'bigint' ? v.toString() : v)) : null,
        ipAddress: ipAddress || null
      }
    });
  } catch (err) {
    console.error('Audit log failed:', err.message);
  }
};

module.exports = { logAudit };
