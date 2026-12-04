const { validationResult } = require('express-validator');
exports.validate = (req, res, next) => { const errors = validationResult(req); if (!errors.isEmpty()) return res.status(422).json({ success: false, message: 'Validation failed', errors: errors.array().map(e => ({ field: e.path, message: e.msg })) }); next(); };
exports.objectId = name => (req, res, next) => require('mongoose').isValidObjectId(req.params[name]) ? next() : res.status(400).json({ success: false, message: `Invalid ${name}` });
