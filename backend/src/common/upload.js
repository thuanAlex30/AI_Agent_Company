const multer = require('multer');

// Upload CSV ≤2MB — dung cho bank statement import (02b)
const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files:1, fields:8, fieldSize:4096, parts:10 },
  fileFilter: (req, file, cb) => {
    const ok = /csv$/i.test(file.originalname) || file.mimetype.includes('csv') || file.mimetype.includes('text');
    if (!ok) return cb(new (require('./errors').AppError)('VALIDATION','Chi nhan file CSV',400));
    cb(null, true);
  },
});

module.exports = { uploadCsv };
