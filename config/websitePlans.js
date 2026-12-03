const MAX_IMAGE_SIZE_BYTES = 60 * 1024; // 60 KB

const PLAN_WEBSITE_CONFIG = {
    free: {
        slug: 'free',
        label: 'Free',
        canCreateWebsite: false,
        maxWebsites: 0,
        maxPromptChars: 0,
        canGeneratePromptWithAI: false,
        imageUploadEnabled: false,
        minImages: 0,
        maxImages: 0
    },
    basic: {
        slug: 'basic',
        label: 'Basic',
        canCreateWebsite: true,
        maxWebsites: 1,
        maxPromptChars: 500,
        canGeneratePromptWithAI: false,
        imageUploadEnabled: false,
        minImages: 0,
        maxImages: 0
    },
    silver: {
        slug: 'silver',
        label: 'Silver',
        canCreateWebsite: true,
        maxWebsites: 3,
        maxPromptChars: 1000,
        canGeneratePromptWithAI: true,
        imageUploadEnabled: true,
        minImages: 3,
        maxImages: 3
    },
    golden: {
        slug: 'golden',
        label: 'Golden',
        canCreateWebsite: true,
        maxWebsites: 8,
        maxPromptChars: null,
        canGeneratePromptWithAI: true,
        imageUploadEnabled: true,
        minImages: 0,
        maxImages: 10
    },
    enterprise: {
        slug: 'enterprise',
        label: 'Enterprise',
        canCreateWebsite: true,
        maxWebsites: 50,
        maxPromptChars: null,
        canGeneratePromptWithAI: true,
        imageUploadEnabled: true,
        minImages: 0,
        maxImages: 10
    }
};

function normalizePlan(rawPlan = '') {
    const val = String(rawPlan || '').trim().toLowerCase();
    if (!val) return 'basic';
    if (val.includes('enter')) return 'enterprise';
    if (val.includes('gold')) return 'golden';
    if (val.includes('silv')) return 'silver';
    if (val.includes('bas')) return 'basic';
    if (val.includes('free')) return 'free';
    return PLAN_WEBSITE_CONFIG[val] ? val : 'basic';
}

function getExtension(filename = '') {
    const idx = String(filename).lastIndexOf('.');
    return idx >= 0 ? String(filename).slice(idx).toLowerCase() : '';
}

function validateImageFile(file, maxBytes = MAX_IMAGE_SIZE_BYTES) {
    if (!file) {
        return { valid: false, message: 'No image file provided.' };
    }

    const blockedExts = new Set([
        '.txt', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv',
        '.json', '.xml', '.html', '.htm', '.js', '.jsx', '.ts', '.tsx',
        '.css', '.exe', '.sh', '.bat', '.zip', '.rar', '.7z', '.mp4', '.mp3'
    ]);

    const allowedExts = new Set([
        '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp', '.tiff', '.tif', '.heic', '.heif'
    ]);

    const ext = getExtension(file.originalname || file.filename || '');
    const mime = String(file.mimetype || '').toLowerCase();

    if (blockedExts.has(ext) || mime === 'application/pdf' || mime.startsWith('text/')) {
        return {
            valid: false,
            message: `"${file.originalname || 'File'}" is not allowed. Upload image files only.`
        };
    }

    const isImage = (mime.startsWith('image/') && !mime.includes('svg')) || allowedExts.has(ext);
    if (!isImage) {
        return {
            valid: false,
            message: `"${file.originalname || 'File'}" is not a supported image format.`
        };
    }

    if (typeof file.size === 'number' && file.size > maxBytes) {
        return {
            valid: false,
            message: `Image exceeds max size of ${Math.round(maxBytes / 1024)} KB.`
        };
    }

    return { valid: true };
}

module.exports = {
    PLAN_WEBSITE_CONFIG,
    MAX_IMAGE_SIZE_BYTES,
    normalizePlan,
    validateImageFile
};


