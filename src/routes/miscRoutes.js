const router = require('express').Router();
const { body } = require('express-validator');
const m = require('../controllers/miscController');
const t = require('../controllers/taskController');
const { protect, adminOnly, requireRoles } = require('../middleware/auth');
const { validate, objectId } = require('../middleware/validate');

router.use(protect);
router.get('/dashboard', m.dashboard);
router.get('/approvals', requireRoles('ADMIN', 'MANAGER'), t.approvalQueue);
router.post('/approvals/:taskId/decision', requireRoles('ADMIN', 'MANAGER'), objectId('taskId'), [body('decision').isIn(['APPROVE', 'REJECT']), body('feedback').optional().isString().trim().isLength({ max: 1000 })], validate, t.decide);
router.get('/notifications', m.notifications);
router.patch('/notifications/read', body('notificationId').optional().isMongoId(), validate, m.markNotificationsRead);
router.get('/activity', m.activity);
router.patch('/admin/users/:userId', adminOnly, objectId('userId'), [body('role').optional().isIn(['ADMIN', 'MANAGER', 'EMPLOYEE']), body('isActive').optional().isBoolean({ strict: true }), body().custom((value) => value && (Object.hasOwn(value, 'role') || Object.hasOwn(value, 'isActive')))], validate, m.adminUpdateUser);
module.exports = router;
