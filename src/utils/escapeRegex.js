// Escape user input before using it in a RegExp for $regex search (no regex injection / ReDoS patterns).
module.exports = (str) => String(str).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
