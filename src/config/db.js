const mongoose = require('mongoose');
module.exports = async () => { mongoose.set('strictQuery', true); await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 }); console.log('MongoDB connected'); };
