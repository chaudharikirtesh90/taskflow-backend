const AuditLog = require('../models/AuditLog');
module.exports = (req, action, targetType, targetId, metadata = {}) => AuditLog.create({ organization: req.user?.organization || req.organization || null, actor: req.user?._id, action, targetType, targetId: targetId?.toString(), metadata, ip: req.ip }).catch(() => {});
