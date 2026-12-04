const router = require('express').Router();
const c = require('../controllers/usersController');
const { protect } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
router.use(protect);
router.get('/', c.search);
router.patch('/me', c.updateRules, validate, c.updateMe);
router.patch('/me/password', c.passwordRules, validate, c.changePassword);
module.exports = router;
