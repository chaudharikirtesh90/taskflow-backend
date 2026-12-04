const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

exports.uploadDirectory = path.resolve(__dirname, '../../data/uploads');
fs.mkdirSync(exports.uploadDirectory, { recursive: true });
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, exports.uploadDirectory),
  filename: (_, __, cb) => cb(null, crypto.randomUUID() + '.upload'),
});
const allowMime = new Set(['image/png', 'image/jpeg', 'application/pdf', 'text/plain']);
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5, parts: 8 }, fileFilter: (_, file, cb) => cb(null, allowMime.has(file.mimetype)) });
exports.avatarUpload = upload.single('file');
exports.attachmentUpload = upload.single('file');
exports.allowedMime = allowMime;
