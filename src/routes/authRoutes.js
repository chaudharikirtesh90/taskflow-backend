const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { body } = require('express-validator');
const c = require('../controllers/authController');
const { validate } = require('../middleware/validate');
const { protect } = require('../middleware/auth');
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: process.env.NODE_ENV === 'test' ? 1000 : 10, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many authentication attempts; try again later' } });

router.post('/register', limiter, c.registerRules, validate, c.register);
router.post('/login', limiter, c.loginRules, validate, c.login);
router.post('/refresh', limiter, c.refresh);
router.post('/forgot-password', limiter, c.forgotRules, validate, c.forgotPassword);
router.post('/reset-password', limiter, c.resetRules, validate, c.resetPassword);
router.post('/logout', protect, c.logout);
router.get('/sessions', protect, c.sessions);
router.delete('/sessions', protect, body('sessionId').optional().isMongoId(), validate, c.revokeSession);
module.exports = router;
