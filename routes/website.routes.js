const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const router = express.Router();

const websiteController = require('../controller/website.controller');
const { validateImageFile } = require('../config/websitePlans');

// Apne project ka auth middleware file path yahan set karein
const rawAuth = require('../middleware/authMiddleware');
const authMiddleware =
    typeof rawAuth === 'function'
        ? rawAuth
        : rawAuth?.authMiddleware || rawAuth?.protect || rawAuth?.verifyToken;

const uploadDir = path.join(process.cwd(), 'uploads', 'websites');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase() || '.img';
        const safeName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        cb(null, safeName);
    }
});

const upload = multer({
    storage,
    limits: { files: 20 },
    fileFilter: (_req, file, cb) => {
        const check = validateImageFile(file);
        if (!check.valid) {
            return cb(new Error(check.message));
        }
        cb(null, true);
    }
});

const handleWebsiteUpload = (req, res, next) => {
    upload.array('images', 20)(req, res, (err) => {
        if (!err) return next();

        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
                return res.status(400).json({
                    success: false,
                    message: 'Too many image files uploaded for your plan.'
                });
            }
            return res.status(400).json({
                success: false,
                message: err.message || 'Image upload error.'
            });
        }

        return res.status(400).json({
            success: false,
            message: err.message || 'Invalid image file.'
        });
    });
};

// Debug check: agar koi handler/middleware function nahi hai toh exact naam print karega
const handlersToCheck = {
    authMiddleware,
    getWebsiteBuilderContext: websiteController.getWebsiteBuilderContext,
    generatePromptWithAI: websiteController.generatePromptWithAI,
    createWebsite: websiteController.createWebsite
};

for (const [name, fn] of Object.entries(handlersToCheck)) {
    if (typeof fn !== 'function') {
        throw new TypeError(`Route handler/middleware "${name}" is not a function (got ${typeof fn}). Check import/export.`);
    }
}

router.get('/websites/context', authMiddleware, websiteController.getWebsiteBuilderContext);
router.post('/websites/generate-prompt', authMiddleware, websiteController.generatePromptWithAI);
router.post('/websites/create', authMiddleware, handleWebsiteUpload, websiteController.createWebsite);

// Optional routes sirf tab register karein jab controller mein functions maujood hon
if (typeof websiteController.listMyWebsites === 'function') {
    router.get('/websites', authMiddleware, websiteController.listMyWebsites);
}
if (typeof websiteController.deleteMyWebsite === 'function') {
    router.delete('/websites/:id', authMiddleware, websiteController.deleteMyWebsite);
}

module.exports = router;