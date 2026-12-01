const path = require('path');
const multer = require('multer');

function imageFilter(req, file, cb) {
  const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!allowed.includes(ext)) return cb(new Error('Only image files allowed'));
  cb(null, true);
}

const storage = multer.memoryStorage();

const productUpload = multer({
  storage,
  fileFilter: imageFilter,
  limits: { fileSize: 3 * 1024 * 1024 },
});

const logoUpload = multer({
  storage,
  fileFilter: imageFilter,
  limits: { fileSize: 3 * 1024 * 1024 },
});

module.exports = { productUpload, logoUpload };