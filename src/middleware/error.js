exports.notFound = (req, res) => res.status(404).json({ success: false, message: 'Route not found' });
exports.errorHandler = (err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Malformed request body' });
  if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Request body too large' });
  if (err.type === 'encoding.unsupported') return res.status(415).json({ success: false, message: 'Compressed request bodies are not supported' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, message: 'Uploaded file exceeds the 5 MB limit' });
  if (err.name === 'MulterError') return res.status(400).json({ success: false, message: 'Invalid file upload request' });
  if (err.message === 'CORS origin denied') return res.status(403).json({ success: false, message: 'Origin not allowed' });
  if (err.name === 'CastError') return res.status(400).json({ success: false, message: 'Invalid resource identifier' });
  if (err.name === 'ValidationError') return res.status(422).json({ success: false, message: 'Validation failed' });
  if (err.code === 11000) return res.status(409).json({ success: false, message: 'Resource already exists' });
  console.error(`${req.method} ${req.originalUrl.split('?')[0]}: ${err.message}`); // never log bodies, headers or tokens
  res.status(500).json({ success: false, message: 'Internal server error' });
};
