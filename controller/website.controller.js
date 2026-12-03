const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const User = require('../models/User');
const AgentSetup = require('../models/AgentSetup');
const Website = require('../models/Website');
const Plan = require('../models/Plan');
const {
    PLAN_WEBSITE_CONFIG,
    MAX_IMAGE_SIZE_BYTES,
    normalizePlan,
    validateImageFile
} = require('../config/websitePlans');

const resolveUserId = (req) => req.user?._id || req.user?.id || req.userId || null;

const ALLOWED_PUBLIC_IMAGE_EXTS = new Set([
    '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp'
]);

const RESERVED_SLUGS = new Set([
    'api', 'admin', 'dashboard', 'login', 'register', 'signup',
    'logout', 'auth', 'authentication', 'uploads', 'assets',
    'static', 'public', 'health', 'favicon.ico', 'widget.js', 'sites'
]);

const STATIC_WEBSITE_SYSTEM_PROMPT = `
You are an expert frontend landing-page designer and engineer.
Generate ONLY ONE single-page landing website as a complete, self-contained HTML5 document (with embedded <style> CSS and lightweight vanilla <script> for mobile menu / smooth anchor scrolling only).

STRICT RULES — YOU MUST FOLLOW ALL OF THESE:
1. Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>. Do NOT wrap in \`\`\`html or \`\`\` markdown fences, and do NOT include explanations outside the HTML.
2. Build a SINGLE LANDING PAGE ONLY — do NOT create multi-page navigation links to other HTML files or separate pages. All navbar links must be smooth anchor links (#hero, #services, #about, #footer) on the same landing page.
3. Every landing page MUST include these exact sections in order:
   - Navigation Bar (<header>/<nav>): Brand title/logo, same-page anchor links, and mobile toggle.
   - Hero Section (<section id="hero">): Uses the first provided image URL as a background image (background-image: url('...'); background-size: cover; background-position: center;) with a semi-transparent gradient overlay so text has high contrast, clear headline, subheadline, and primary CTA button.
   - Services / Features Section (<section id="services">): Clean responsive grid of cards showcasing services/features and any database/catalog items.
   - About / Why Choose Us Section (<section id="about">): Business overview, trust highlights, and remaining provided images cleanly styled with object-fit: cover.
   - Footer Section (<footer id="footer">): Brand summary, anchor links, contact details, and copyright.
4. PREVENT LAYOUT BREAKS:
   - Always set *, *::before, *::after { box-sizing: border-box; } and html, body { margin: 0; padding: 0; width: 100%; max-width: 100%; overflow-x: hidden; }.
   - Never use rigid cramped heights that clip text or overflow; use flexible padding and min-height.
   - Ensure all images and containers stay within 100% width and never cause horizontal scroll.
5. Respect the Tenant Prompt carefully (colors, tone, business details, and database/catalog data) while keeping everything inside this single landing page.
`.trim();

function escapeHtml(str = '') {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeHandle(raw = '') {
    let cleaned = String(raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);

    if (!cleaned || RESERVED_SLUGS.has(cleaned)) {
        cleaned = cleaned ? `${cleaned}-site` : 'user-site';
    }
    return cleaned;
}

// Single persistent root handle (<username>) per user
async function resolveTenantSlug(user, agent, userId) {
    const existingSite = await Website.findOne({ userId }).sort({ createdAt: 1 }).lean();
    if (existingSite?.slug) {
        return existingSite.slug;
    }

    const candidate =
        user?.username ||
        (user?.email ? String(user.email).split('@')[0] : '') ||
        agent?.businessName ||
        agent?.agentName ||
        user?.businessName ||
        user?.name ||
        `tenant-${String(userId).slice(-6)}`;

    let baseSlug = sanitizeHandle(candidate);
    const conflict = await Website.findOne({ slug: baseSlug, userId: { $ne: userId } }).lean();
    if (conflict) {
        baseSlug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
    }
    return baseSlug;
}

function buildLiveUrl(req, slug) {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const cleanSlug = String(slug || '').trim().toLowerCase();
    return `${baseUrl}/${cleanSlug}`;
}

async function resolvePlanConfigFromDB(planSlug, agent, user) {
    const normalizedSlug = normalizePlan(planSlug);
    const baseFallback = PLAN_WEBSITE_CONFIG[normalizedSlug] || PLAN_WEBSITE_CONFIG.basic;

    let planDoc = null;

    if (agent?.planId) {
        planDoc = await Plan.findById(agent.planId).lean().catch(() => null);
    }

    if (!planDoc && user?.planId) {
        planDoc = await Plan.findById(user.planId).lean().catch(() => null);
    }

    if (!planDoc) {
        planDoc = await Plan.findOne({
            slug: normalizedSlug,
            isActive: { $ne: false }
        })
            .lean()
            .catch(() => null);
    }

    if (!planDoc) {
        planDoc = await Plan.findOne({ slug: normalizedSlug }).lean().catch(() => null);
    }

    const resolvedSlug = normalizePlan(planDoc?.slug || normalizedSlug);
    const fallback = PLAN_WEBSITE_CONFIG[resolvedSlug] || baseFallback;

    const maxWebsites =
        typeof planDoc?.maxWebsites === 'number' && !Number.isNaN(planDoc.maxWebsites)
            ? planDoc.maxWebsites
            : fallback.maxWebsites;

    let maxPromptChars = fallback.maxPromptChars;
    if (resolvedSlug === 'basic') {
        maxPromptChars =
            typeof planDoc?.customPromptMaxChars === 'number' && planDoc.customPromptMaxChars > 0
                ? planDoc.customPromptMaxChars
                : 500;
    } else if (resolvedSlug === 'silver') {
        maxPromptChars =
            typeof planDoc?.customPromptMaxChars === 'number' && planDoc.customPromptMaxChars > 0
                ? planDoc.customPromptMaxChars
                : 1000;
    } else if (resolvedSlug === 'golden' || resolvedSlug === 'enterprise') {
        maxPromptChars =
            typeof planDoc?.customPromptMaxChars === 'number' && planDoc.customPromptMaxChars > 0
                ? planDoc.customPromptMaxChars
                : null;
    }

    const isAiTier =
        resolvedSlug === 'silver' || resolvedSlug === 'golden' || resolvedSlug === 'enterprise';
    const canGeneratePromptWithAI =
        isAiTier &&
        (typeof planDoc?.customAllowed === 'boolean' ? planDoc.customAllowed : true);

    let imageUploadEnabled = false;
    let minImages = 0;
    let maxImages = 0;

    if (resolvedSlug === 'basic' || resolvedSlug === 'free') {
        imageUploadEnabled = false;
        minImages = 0;
        maxImages = 0;
    } else if (resolvedSlug === 'silver') {
        imageUploadEnabled =
            typeof planDoc?.customAllowed === 'boolean' ? planDoc.customAllowed : true;
        minImages = 3;
        const dbSilverMax = Math.max(
            Number(planDoc?.customMaxImages) || 0,
            Number(planDoc?.standardMaxImages) || 0
        );
        maxImages = imageUploadEnabled ? Math.max(3, dbSilverMax || 3) : 0;
    } else {
        imageUploadEnabled =
            typeof planDoc?.customAllowed === 'boolean' ? planDoc.customAllowed : true;
        minImages = 0;
        const dbGoldenMax = Math.max(
            Number(planDoc?.customMaxImages) || 0,
            Number(planDoc?.standardMaxImages) || 0
        );
        maxImages = imageUploadEnabled
            ? dbGoldenMax > 0
                ? Math.min(10, dbGoldenMax)
                : 10
            : 0;
    }

    const canCreateWebsite = resolvedSlug !== 'free' && maxWebsites > 0;

    return {
        planSlug: resolvedSlug,
        planDoc,
        planConfig: {
            ...fallback,
            slug: resolvedSlug,
            label: planDoc?.name || fallback.label,
            canCreateWebsite,
            maxWebsites,
            maxPromptChars,
            canGeneratePromptWithAI,
            imageUploadEnabled,
            minImages,
            maxImages,
            messageQuota: planDoc?.messageQuota,
            isUnlimited: Boolean(planDoc?.isUnlimited),
            validityDays: planDoc?.validityDays
        }
    };
}

function sanitizeHtmlDocument(rawOutput = '', fallbackTitle = 'Landing Page') {
    let cleaned = String(rawOutput || '').trim();

    cleaned = cleaned
        .replace(/```(?:html)?\s*/gi, '')
        .replace(/```/g, '')
        .trim();

    const docStart = cleaned.search(/<!doctype html>|<html[\s>]/i);
    if (docStart >= 0) {
        cleaned = cleaned.slice(docStart).trim();
        const htmlEndMatch = cleaned.match(/<\/html>/i);
        if (htmlEndMatch) {
            cleaned = cleaned.slice(0, htmlEndMatch.index + htmlEndMatch[0].length).trim();
        } else {
            if (!/<\/body>/i.test(cleaned)) cleaned += '\n</body>';
            cleaned += '\n</html>';
        }
        if (!/^<!doctype html>/i.test(cleaned)) {
            cleaned = `<!DOCTYPE html>\n${cleaned}`;
        }
        return cleaned;
    }

    const hasHtmlElements = /<(?:header|nav|main|section|div|article|footer)[\s>]/i.test(cleaned);
    if (hasHtmlElements) {
        const hasBody = /<body[\s>]/i.test(cleaned);
        const bodyContent = hasBody
            ? cleaned.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '')
            : cleaned;

        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(fallbackTitle)}</title>
</head>
<body>
${bodyContent}
</body>
</html>`;
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(fallbackTitle)}</title>
</head>
<body>
  <main id="hero">
    <h1>${escapeHtml(fallbackTitle)}</h1>
    <p>${escapeHtml(cleaned)}</p>
  </main>
</body>
</html>`;
}

function buildWidgetScriptTag(rawWidgetInput = '') {
    const input = String(rawWidgetInput || '').trim();
    if (!input) return '';

    const decoded = input
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
        .trim();

    const scriptTagMatch = decoded.match(/<script\b([^>]*)>([\s\S]*?)<\/script>/i);
    if (scriptTagMatch) {
        let attrs = (scriptTagMatch[1] || '').trim();
        const innerCode = scriptTagMatch[2] || '';

        if (/\bsrc\s*=/i.test(attrs) && !/\b(async|defer)\b/i.test(attrs)) {
            attrs = `${attrs} async`.trim();
        }

        return `<script${attrs ? ` ${attrs}` : ''}>${innerCode}</script>`;
    }

    const cleanUrl = decoded.replace(/^["']|["']$/g, '').trim();
    if (!cleanUrl) return '';

    return `<script src="${escapeHtml(cleanUrl)}" async></script>`;
}

function enforceLandingPageLayoutAndImages(html = '', images = [], widgetScriptUrl = '') {
    let updated = String(html || '');

    const guardStyle = `
<style id="saas-landing-guard">
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; max-width: 100%; overflow-x: hidden; }
  img, video, svg, canvas { max-width: 100%; height: auto; }
</style>`;

    if (!updated.includes('id="saas-landing-guard"')) {
        if (/<\/head>/i.test(updated)) {
            updated = updated.replace(/<\/head>/i, `${guardStyle}\n</head>`);
        } else {
            updated = `${guardStyle}\n${updated}`;
        }
    }

    if (Array.isArray(images) && images.length > 0) {
        const heroBgUrl = String(images[0].url || '').replace(/"/g, '&quot;');
        const heroBgRule = `
<style id="saas-hero-bg-fix">
  #hero, .hero, .hero-section, section[class*="hero"] {
    position: relative;
    background-image: linear-gradient(rgba(10, 15, 28, 0.65), rgba(10, 15, 28, 0.72)), url("${heroBgUrl}");
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
    min-height: 460px;
  }
  #hero > *, .hero > *, .hero-section > *, section[class*="hero"] > * {
    position: relative;
    z-index: 1;
  }
</style>`;
        if (!updated.includes('id="saas-hero-bg-fix"')) {
            if (/<\/head>/i.test(updated)) {
                updated = updated.replace(/<\/head>/i, `${heroBgRule}\n</head>`);
            } else {
                updated = `${heroBgRule}\n${updated}`;
            }
        }

        const missingImages = images.filter((img) => img?.url && !updated.includes(img.url));
        if (missingImages.length > 0) {
            const extraCards = missingImages
                .map(
                    (img, i) => `
      <div style="border-radius:12px;overflow:hidden;border:1px solid rgba(148,163,184,0.25);background:#0f172a;">
        <img src="${escapeHtml(img.url)}" alt="Showcase visual ${i + 1}" style="width:100%;height:220px;object-fit:cover;display:block;" />
      </div>`
                )
                .join('');

            const fallbackGallery = `
<section id="gallery-showcase" style="padding:48px 20px;max-width:1160px;margin:0 auto;">
  <h2 style="margin:0 0 20px 0;">Gallery</h2>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;">
    ${extraCards}
  </div>
</section>`;

            if (/<footer/i.test(updated)) {
                updated = updated.replace(/<footer/i, `${fallbackGallery}\n<footer`);
            } else if (/<\/body>/i.test(updated)) {
                updated = updated.replace(/<\/body>/i, `${fallbackGallery}\n</body>`);
            } else {
                updated += fallbackGallery;
            }
        }
    }

    const widgetTag = buildWidgetScriptTag(widgetScriptUrl);
    if (widgetTag && !updated.includes(widgetTag)) {
        const injectedBlock = `\n<!-- Agent Chatbot Widget -->\n${widgetTag}\n`;
        if (/<\/body>/i.test(updated)) {
            updated = updated.replace(/<\/body>/i, `${injectedBlock}</body>`);
        } else {
            updated += injectedBlock;
        }
    }

    return updated;
}

function getFolderImages(folderPath, publicBasePrefix, baseUrl, maxFiles = 10) {
    try {
        if (!fs.existsSync(folderPath)) return [];

        const entries = fs.readdirSync(folderPath, { withFileTypes: true });
        const files = entries
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .filter((fileName) => {
                const ext = path.extname(fileName).toLowerCase();
                return ALLOWED_PUBLIC_IMAGE_EXTS.has(ext);
            })
            .slice(0, maxFiles);

        return files.map((fileName) => {
            const fullPath = path.join(folderPath, fileName);
            const stat = fs.statSync(fullPath);
            const encodedName = encodeURIComponent(fileName);
            return {
                url: `${baseUrl}/${publicBasePrefix}/${encodedName}`,
                filename: fileName,
                sizeBytes: stat.size || 0,
                mimeType: ''
            };
        });
    } catch (err) {
        console.error('getFolderImages Error:', err);
        return [];
    }
}

function loadExistingWebsiteImages(baseUrl, maxFiles = 10) {
    const singularDir = path.join(process.cwd(), 'uploads', 'website');
    const singularImages = getFolderImages(singularDir, 'uploads/website', baseUrl, maxFiles);
    if (singularImages.length > 0) {
        return singularImages;
    }

    const pluralDir = path.join(process.cwd(), 'uploads', 'websites');
    return getFolderImages(pluralDir, 'uploads/websites', baseUrl, maxFiles);
}

function detectAiProvider(apiKey = '', model = '') {
    const key = String(apiKey || '').trim();
    const modelLower = String(model || '').trim().toLowerCase();

    if (
        key.startsWith('gsk_') ||
        modelLower.startsWith('llama') ||
        modelLower.startsWith('mixtral') ||
        modelLower.startsWith('qwen') ||
        modelLower.includes('groq')
    ) {
        return {
            provider: 'groq',
            url: 'https://api.groq.com/openai/v1/chat/completions'
        };
    }

    if (key.startsWith('AIza') || modelLower.startsWith('gemini')) {
        const cleanModel = encodeURIComponent(String(model || 'gemini-2.5-flash').trim());
        return {
            provider: 'gemini',
            url: `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent`
        };
    }

    if (process.env.TENANT_AI_BASE_URL) {
        return {
            provider: 'custom',
            url: `${process.env.TENANT_AI_BASE_URL.replace(/\/+$/, '')}/chat/completions`
        };
    }

    return {
        provider: 'openai',
        url: 'https://api.openai.com/v1/chat/completions'
    };
}

async function getTenantAgentAndConfig(userId) {
    const user = await User.findById(userId).lean();
    if (!user) return { error: { status: 404, message: 'Tenant account not found.' } };

    const agent = await AgentSetup.findOne({ userId: user._id }).lean();
    const rawPlanSlug = agent?.planType || user.planType || 'basic';
    const { planSlug, planDoc, planConfig } = await resolvePlanConfigFromDB(rawPlanSlug, agent, user);

    const apiKey = String(agent?.customApiKey || agent?.openaiApiKey || agent?.groqApiKey || '').trim();
    const model = String(agent?.selectedModel || agent?.aiModel || '').trim();
    const widgetScriptUrl = String(agent?.widgetScriptUrl || '').trim();

    const hasAgentCredentials = Boolean(apiKey && model);

    return {
        user,
        agent,
        planSlug,
        planDoc,
        planConfig,
        apiKey,
        model,
        widgetScriptUrl,
        hasAgentCredentials
    };
}

function extractDatabaseContext(agent) {
    if (!agent) return [];
    const snippets = [];

    const dbConfig = agent.databaseConfig || agent.dbConfig || agent.schemaConfig || {};
    if (Array.isArray(dbConfig.tables)) {
        for (const tbl of dbConfig.tables) {
            if (tbl.isSelected === false) continue;
            const cols =
                Array.isArray(tbl.selectedColumns) && tbl.selectedColumns.length
                    ? tbl.selectedColumns.join(', ')
                    : 'all fields';
            snippets.push(`Table "${tbl.name || tbl.tableName}" (columns: ${cols})`);
        }
    }

    if (Array.isArray(agent.sampleRecords) && agent.sampleRecords.length > 0) {
        snippets.push(`Records: ${JSON.stringify(agent.sampleRecords.slice(0, 15))}`);
    } else if (Array.isArray(agent.sheetsData) && agent.sheetsData.length > 0) {
        snippets.push(`Sheet Rows: ${JSON.stringify(agent.sheetsData.slice(0, 15))}`);
    }

    return snippets;
}

async function callTenantAI({ apiKey, model, systemPrompt, userPrompt, temperature = 0.7 }) {
    if (typeof fetch !== 'function') {
        throw new Error('Global fetch is unavailable in Node runtime.');
    }

    const cleanKey = String(apiKey || '').trim();
    const cleanModel = String(model || '').trim();
    const { provider, url } = detectAiProvider(cleanKey, cleanModel);

    if (provider === 'gemini') {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cleanKey
            },
            body: JSON.stringify({
                systemInstruction: {
                    parts: [{ text: systemPrompt }]
                },
                contents: [
                    {
                        role: 'user',
                        parts: [{ text: userPrompt }]
                    }
                ],
                generationConfig: {
                    temperature,
                    maxOutputTokens: 8192
                }
            })
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            throw new Error(`Gemini AI API error (${response.status}): ${errText.slice(0, 220)}`);
        }

        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p?.text || '').join('').trim();
        if (!text) {
            throw new Error('Empty response received from Gemini model.');
        }
        return text;
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanKey}`
        },
        body: JSON.stringify({
            model: cleanModel,
            temperature,
            max_tokens: 8192,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ]
        })
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`${provider.toUpperCase()} AI API error (${response.status}): ${errText.slice(0, 220)}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
        throw new Error(`Empty response received from ${provider} model.`);
    }
    return String(content).trim();
}

const getWebsiteBuilderContext = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request.' });
        }

        const ctx = await getTenantAgentAndConfig(userId);
        if (ctx.error) {
            return res.status(ctx.error.status).json({ success: false, message: ctx.error.message });
        }

        const existingWebsites = await Website.find({ userId })
            .select('-htmlContent -revisions')
            .sort({ updatedAt: -1 })
            .lean();

        const websitesCreated = existingWebsites.length;
        const maxWebsites = Number(ctx.planConfig.maxWebsites ?? 0);
        const limitReached = maxWebsites > 0 ? websitesCreated >= maxWebsites : true;

        const targetSlug = await resolveTenantSlug(ctx.user, ctx.agent, userId);
        const targetLiveUrl = buildLiveUrl(req, targetSlug);

        return res.status(200).json({
            success: true,
            plan: {
                slug: ctx.planSlug,
                ...ctx.planConfig
            },
            agentSetup: {
                hasAgent: Boolean(ctx.agent),
                hasApiKey: Boolean(ctx.apiKey),
                hasModel: Boolean(ctx.model),
                model: ctx.model || null,
                hasWidgetScriptUrl: Boolean(ctx.widgetScriptUrl),
                widgetScriptUrl: ctx.widgetScriptUrl || null
            },
            handleInfo: {
                slug: targetSlug,
                liveUrl: targetLiveUrl,
                willOverwriteExisting: existingWebsites.length > 0
            },
            websites: existingWebsites.map((w) => ({
                ...w,
                liveUrl: w.isActiveLive ? buildLiveUrl(req, targetSlug) : ''
            })),
            usage: {
                websitesCreated,
                maxWebsites,
                remainingWebsites: Math.max(0, maxWebsites - websitesCreated),
                limitReached,
                requiresUpgrade: limitReached,
                maxImageSizeKb: Math.round(MAX_IMAGE_SIZE_BYTES / 1024)
            }
        });
    } catch (err) {
        console.error('getWebsiteBuilderContext Error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load website builder context.' });
    }
};

const generatePromptWithAI = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request.' });
        }

        const ctx = await getTenantAgentAndConfig(userId);
        if (ctx.error) {
            return res.status(ctx.error.status).json({ success: false, message: ctx.error.message });
        }

        if (!ctx.planConfig.canGeneratePromptWithAI) {
            return res.status(403).json({
                success: false,
                message: 'AI prompt/content generation is available on Silver and Golden plans only.'
            });
        }

        if (!ctx.hasAgentCredentials) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_AGENT_CREDENTIALS',
                message:
                    'Aapki API key ya model configure nahi hai. Pehle AI Agent Generator se agent create karein (API key aur model set karein), phir prompt ya website generate karein.'
            });
        }

        const { businessName, industry, audience, goal, sections, tone } = req.body || {};
        if (!String(businessName || '').trim()) {
            return res.status(400).json({ success: false, message: 'Business name is required.' });
        }

        const helperSystemPrompt =
            'You are a conversion-focused landing-page strategist. Write a clear landing-page prompt covering navbar, hero with background visual, services, about, and footer on a single landing page.';
        const helperUserPrompt = [
            `Business Name: ${businessName}`,
            industry ? `Industry: ${industry}` : '',
            audience ? `Target Audience: ${audience}` : '',
            goal ? `Primary Goal: ${goal}` : '',
            sections ? `Sections & Details: ${sections}` : '',
            tone ? `Design Tone: ${tone}` : '',
            ctx.planConfig.maxPromptChars
                ? `Keep the prompt strictly under ${ctx.planConfig.maxPromptChars} characters.`
                : 'Write a detailed, well-structured landing-page prompt.'
        ]
            .filter(Boolean)
            .join('\n');

        let generatedPrompt = await callTenantAI({
            apiKey: ctx.apiKey,
            model: ctx.model,
            systemPrompt: helperSystemPrompt,
            userPrompt: helperUserPrompt
        });

        if (ctx.planConfig.maxPromptChars && generatedPrompt.length > ctx.planConfig.maxPromptChars) {
            generatedPrompt = generatedPrompt.slice(0, ctx.planConfig.maxPromptChars).trim();
        }

        return res.status(200).json({
            success: true,
            prompt: generatedPrompt
        });
    } catch (err) {
        console.error('generatePromptWithAI Error:', err);
        return res.status(500).json({
            success: false,
            message: err.message || 'Failed to generate prompt with AI.'
        });
    }
};

const createWebsite = async (req, res) => {
    const uploadedFiles = Array.isArray(req.files) ? req.files : req.file ? [req.file] : [];

    const cleanupUploadedFiles = () => {
        for (const f of uploadedFiles) {
            if (f?.path && fs.existsSync(f.path)) {
                fs.unlink(f.path, () => {});
            }
        }
    };

    try {
        const userId = resolveUserId(req);
        if (!userId) {
            cleanupUploadedFiles();
            return res.status(401).json({ success: false, message: 'Unauthorized request.' });
        }

        const ctx = await getTenantAgentAndConfig(userId);
        if (ctx.error) {
            cleanupUploadedFiles();
            return res.status(ctx.error.status).json({ success: false, message: ctx.error.message });
        }

        if (!ctx.hasAgentCredentials) {
            cleanupUploadedFiles();
            return res.status(400).json({
                success: false,
                code: 'MISSING_AGENT_CREDENTIALS',
                message:
                    'Aapki API key ya model configure nahi hai. Pehle AI Agent Generator se agent create karein (API key aur model set karein), phir website create karein.'
            });
        }

        if (!ctx.planConfig.canCreateWebsite) {
            cleanupUploadedFiles();
            return res.status(403).json({
                success: false,
                message: 'Website creation requires an active paid plan.'
            });
        }

        const targetWebsiteId = String(req.body?.websiteId || '').trim();
        const siteToEdit = targetWebsiteId
            ? await Website.findOne({ _id: targetWebsiteId, userId })
            : null;

        const existingSites = await Website.find({ userId }).sort({ createdAt: 1 });
        const currentLiveSite =
            existingSites.find((s) => s.isActiveLive && s.status === 'published') ||
            existingSites[existingSites.length - 1] ||
            null;

        const websitesCreated = existingSites.length;
        const maxWebsites = Number(ctx.planConfig.maxWebsites ?? 0);

        const confirmOverwrite =
            req.body?.confirmOverwrite === true ||
            req.body?.confirmOverwrite === 'true' ||
            req.body?.overwrite === true ||
            req.body?.overwrite === 'true';

        const rootSlug = await resolveTenantSlug(ctx.user, ctx.agent, userId);
        const rootLiveUrl = buildLiveUrl(req, rootSlug);

        // If user is creating a new site while another site already owns the live URL,
        // require OK confirmation before transferring the live link to this new website
        if (!siteToEdit && currentLiveSite && !confirmOverwrite) {
            cleanupUploadedFiles();
            return res.status(409).json({
                success: false,
                code: 'OVERWRITE_CONFIRMATION_REQUIRED',
                requiresConfirmation: true,
                existingLiveUrl: rootLiveUrl,
                usage: {
                    websitesCreated,
                    maxWebsites
                },
                message: `Pehli website ka design mehfooz rahega, lekin live link (${rootLiveUrl}) is nayi website ko mil jayega. Kya aap OK kar ke aage barhna chahte hain?`
            });
        }

        const tenantPrompt = String(req.body?.prompt || '').trim();
        if (!tenantPrompt) {
            cleanupUploadedFiles();
            return res.status(400).json({ success: false, message: 'Please enter a website prompt.' });
        }

        if (ctx.planConfig.maxPromptChars && tenantPrompt.length > ctx.planConfig.maxPromptChars) {
            cleanupUploadedFiles();
            return res.status(400).json({
                success: false,
                message: `Prompt exceeds ${ctx.planConfig.label} plan limit of ${ctx.planConfig.maxPromptChars} characters.`
            });
        }

        if (!ctx.planConfig.imageUploadEnabled && uploadedFiles.length > 0) {
            cleanupUploadedFiles();
            return res.status(403).json({
                success: false,
                message: `Image upload is disabled on the ${ctx.planConfig.label} plan.`
            });
        }

        const existingSiteImages = siteToEdit?.images || [];
        if (ctx.planConfig.imageUploadEnabled) {
            const effectiveCount =
                uploadedFiles.length > 0 ? uploadedFiles.length : existingSiteImages.length;

            if (ctx.planConfig.minImages > 0 && effectiveCount < ctx.planConfig.minImages) {
                cleanupUploadedFiles();
                return res.status(400).json({
                    success: false,
                    message: `Please upload at least ${ctx.planConfig.minImages} images for the ${ctx.planConfig.label} plan.`
                });
            }
            if (ctx.planConfig.maxImages > 0 && uploadedFiles.length > ctx.planConfig.maxImages) {
                cleanupUploadedFiles();
                return res.status(400).json({
                    success: false,
                    message: `Maximum ${ctx.planConfig.maxImages} images allowed on the ${ctx.planConfig.label} plan.`
                });
            }
        }

        for (const file of uploadedFiles) {
            const check = validateImageFile(file, MAX_IMAGE_SIZE_BYTES);
            if (!check.valid) {
                cleanupUploadedFiles();
                return res.status(400).json({ success: false, message: check.message });
            }
        }

        const baseUrl = `${req.protocol}://${req.get('host')}`;

        const newlyUploadedImages = uploadedFiles.map((f) => {
            const normalizedPath = String(f.path || '').replace(/\\/g, '/');
            const uploadsMarker = '/uploads/';
            const markerIndex = normalizedPath.toLowerCase().lastIndexOf(uploadsMarker);

            const cleanRelPath =
                markerIndex >= 0
                    ? normalizedPath.slice(markerIndex + 1)
                    : path.posix.join('uploads', 'websites', f.filename || path.basename(normalizedPath));

            const encodedRelPath = cleanRelPath
                .split('/')
                .map((seg, idx) => (idx === 0 ? seg : encodeURIComponent(seg)))
                .join('/');

            return {
                url: `${baseUrl}/${encodedRelPath}`,
                filename: f.filename || f.originalname,
                sizeBytes: f.size || 0,
                mimeType: f.mimetype || ''
            };
        });

        const folderImages =
            ctx.planConfig.imageUploadEnabled && newlyUploadedImages.length === 0 && !siteToEdit
                ? loadExistingWebsiteImages(baseUrl, ctx.planConfig.maxImages || 10)
                : [];

        const savedImages =
            newlyUploadedImages.length > 0
                ? newlyUploadedImages
                : ctx.planConfig.imageUploadEnabled && siteToEdit?.images?.length
                ? siteToEdit.images.slice(0, ctx.planConfig.maxImages || 10)
                : folderImages;

        const dbSnippets = extractDatabaseContext(ctx.agent);
        const siteTitle =
            String(req.body?.title || '').trim() ||
            siteToEdit?.title ||
            ctx.agent?.businessName ||
            ctx.user.businessName ||
            'AI Landing Page';

        const aiUserMessage = [
            `Landing Page Title: ${siteTitle}`,
            `Plan Tier: ${ctx.planConfig.label}`,
            `\n--- TENANT PROMPT ---\n${tenantPrompt}`,
            savedImages.length
                ? `\n--- AVAILABLE IMAGES (Use #1 as Hero background image; use others in sections/cards) ---\n${savedImages
                      .map((img, i) => `${i + 1}. ${img.url}`)
                      .join('\n')}`
                : '\n--- AVAILABLE IMAGES ---\nNone provided.',
            dbSnippets.length
                ? `\n--- DATABASE / CATALOG CONTEXT ---\n${dbSnippets.join('\n')}`
                : '\n--- DATABASE / CATALOG CONTEXT ---\nNone provided.'
        ].join('\n');

        const rawAiHtml = await callTenantAI({
            apiKey: ctx.apiKey,
            model: ctx.model,
            systemPrompt: STATIC_WEBSITE_SYSTEM_PROMPT,
            userPrompt: aiUserMessage,
            temperature: 0.7
        });

        const cleanHtml = sanitizeHtmlDocument(rawAiHtml, siteTitle);
        const finalHtml = enforceLandingPageLayoutAndImages(
            cleanHtml,
            savedImages,
            ctx.widgetScriptUrl
        );

        let website;
        let transferredLiveLink = false;

        if (siteToEdit) {
            const prevRevisions = Array.isArray(siteToEdit.revisions) ? siteToEdit.revisions : [];
            const nextRevisions = [
                {
                    version: siteToEdit.version || 1,
                    title: siteToEdit.title,
                    prompt: siteToEdit.prompt,
                    htmlContent: siteToEdit.htmlContent,
                    savedAt: new Date()
                },
                ...prevRevisions
            ].slice(0, 5);

            // Detach live link from any other site of this user, keeping their designs intact
            await Website.updateMany(
                { userId, _id: { $ne: siteToEdit._id } },
                { $set: { isActiveLive: false, liveUrl: '' } }
            );

            siteToEdit.agentId = ctx.agent?._id || siteToEdit.agentId || null;
            siteToEdit.slug = rootSlug;
            siteToEdit.title = siteTitle;
            siteToEdit.planType = ctx.planSlug;
            siteToEdit.prompt = tenantPrompt;
            siteToEdit.images = savedImages;
            siteToEdit.widgetScriptUrl = ctx.widgetScriptUrl;
            siteToEdit.htmlContent = finalHtml;
            siteToEdit.liveUrl = rootLiveUrl;
            siteToEdit.isActiveLive = true;
            siteToEdit.status = 'published';
            siteToEdit.version = (siteToEdit.version || 1) + 1;
            siteToEdit.revisions = nextRevisions;

            website = await siteToEdit.save();
            transferredLiveLink = true;
        } else {
            // Keep all previous websites & their htmlContent designs safe in DB,
            // only move the active live link to this newly created website
            if (currentLiveSite) {
                transferredLiveLink = true;
                await Website.updateMany(
                    { userId },
                    { $set: { isActiveLive: false, liveUrl: '' } }
                );
            }

            const internalUniqueSlug = currentLiveSite
                ? `${rootSlug}-${crypto.randomBytes(3).toString('hex')}`
                : rootSlug;

            website = await Website.create({
                userId,
                agentId: ctx.agent?._id || null,
                slug: internalUniqueSlug,
                rootSlug,
                title: siteTitle,
                planType: ctx.planSlug,
                prompt: tenantPrompt,
                images: savedImages,
                widgetScriptUrl: ctx.widgetScriptUrl,
                htmlContent: finalHtml,
                liveUrl: rootLiveUrl,
                isActiveLive: true,
                status: 'published',
                version: 1,
                revisions: []
            });
        }

        return res.status(201).json({
            success: true,
            overwritten: transferredLiveLink,
            message: transferredLiveLink
                ? `Pehli website ka design mehfooz hai aur live link (${rootLiveUrl}) ab is nayi website ko mil gaya hai!`
                : `Website generated and live at ${rootLiveUrl}!`,
            website: {
                _id: website._id,
                title: website.title,
                slug: website.slug,
                liveUrl: rootLiveUrl,
                isActiveLive: true,
                planType: website.planType,
                version: website.version,
                overwritten: transferredLiveLink,
                imagesCount: website.images.length,
                hasWidget: Boolean(ctx.widgetScriptUrl),
                createdAt: website.createdAt,
                updatedAt: website.updatedAt
            }
        });
    } catch (err) {
        cleanupUploadedFiles();
        console.error('createWebsite Error:', err);
        return res.status(500).json({
            success: false,
            message: err.message || 'Failed to generate website.'
        });
    }
};

const listMyWebsites = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request.' });
        }

        const user = await User.findById(userId).lean();
        const agent = await AgentSetup.findOne({ userId }).lean();
        const rootSlug = await resolveTenantSlug(user, agent, userId);
        const rootLiveUrl = buildLiveUrl(req, rootSlug);

        const websites = await Website.find({ userId })
            .select('-htmlContent -revisions')
            .sort({ updatedAt: -1 })
            .lean();

        return res.status(200).json({
            success: true,
            websites: websites.map((w) => ({
                ...w,
                liveUrl: w.isActiveLive ? rootLiveUrl : ''
            }))
        });
    } catch (err) {
        console.error('listMyWebsites Error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load websites.' });
    }
};

const deleteMyWebsite = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request.' });
        }

        const deleted = await Website.findOneAndDelete({ _id: req.params.id, userId });
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Website not found.' });
        }

        return res.status(200).json({
            success: true,
            message: 'Website deleted successfully.'
        });
    } catch (err) {
        console.error('deleteMyWebsite Error:', err);
        return res.status(500).json({ success: false, message: 'Failed to delete website.' });
    }
};

// Serves https://agentic-ai-website-driver.vercel.app/<username> for whichever site currently holds the active live link
const serveLiveWebsite = async (req, res) => {
    try {
        const rawParam = req.params.username || req.params.slug || '';
        const slug = decodeURIComponent(String(rawParam || ''))
            .trim()
            .toLowerCase();

        if (!slug || RESERVED_SLUGS.has(slug)) {
            return res.status(404).send('<h1>Website not found</h1>');
        }

        let site = await Website.findOne({
            isActiveLive: true,
            $or: [{ slug }, { rootSlug: slug }],
            status: 'published'
        }).lean();

        if (!site) {
            site = await Website.findOne({
                slug,
                $or: [{ status: 'published' }, { isPublished: true }]
            }).lean();
        }

        if (!site || !site.htmlContent) {
            return res.status(404).send('<h1>Website not found or unpublished</h1>');
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.status(200).send(site.htmlContent);
    } catch (err) {
        console.error('serveLiveWebsite Error:', err);
        return res.status(500).send('<h1>Error loading website</h1>');
    }
};

// Admin helpers
const adminGetAllGeneratedWebsites = async (req, res) => {
    try {
        const sites = await Website.find({
            planType: { $in: ['silver', 'golden', 'enterprise'] }
        })
            .populate('userId', 'name email username')
            .populate('agentId', 'agentName businessName planType selectedModel provider')
            .select('-htmlContent -revisions')
            .sort({ updatedAt: -1 })
            .lean();

        const formatted = sites.map((s) => {
            const resolvedPlan = String(s.planType || s.agentId?.planType || '').toLowerCase();
            const liveSlug = s.rootSlug || s.slug;
            return {
                ...s,
                planType: resolvedPlan,
                isPublished: s.status === 'published',
                liveUrl: s.isActiveLive ? buildLiveUrl(req, liveSlug) : ''
            };
        });

        const stats = {
            totalSites: formatted.length,
            publishedSites: formatted.filter((s) => s.status === 'published').length,
            silverCount: formatted.filter((s) => s.planType === 'silver').length,
            goldenCount: formatted.filter((s) => s.planType === 'golden').length
        };

        return res.status(200).json({
            success: true,
            stats,
            websites: formatted
        });
    } catch (err) {
        console.error('adminGetAllGeneratedWebsites Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

const adminToggleWebsiteStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { isPublished } = req.body || {};

        const site = await Website.findById(id).select('-htmlContent -revisions');
        if (!site) {
            return res.status(404).json({ success: false, message: 'Website not found.' });
        }

        const nextPublished =
            typeof isPublished === 'boolean' ? isPublished : site.status !== 'published';
        site.status = nextPublished ? 'published' : 'draft';
        await site.save();

        const obj = site.toObject();
        const liveSlug = obj.rootSlug || obj.slug;
        return res.status(200).json({
            success: true,
            website: {
                ...obj,
                isPublished: obj.status === 'published',
                liveUrl: obj.isActiveLive ? buildLiveUrl(req, liveSlug) : ''
            }
        });
    } catch (err) {
        console.error('adminToggleWebsiteStatus Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

const adminDeleteWebsite = async (req, res) => {
    try {
        const { id } = req.params;
        const deleted = await Website.findByIdAndDelete(id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Website not found.' });
        }

        return res.status(200).json({
            success: true,
            message: 'Website deleted successfully.'
        });
    } catch (err) {
        console.error('adminDeleteWebsite Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

module.exports = {
    getWebsiteBuilderContext,
    generatePromptWithAI,
    createWebsite,
    listMyWebsites,
    deleteMyWebsite,
    serveLiveWebsite,
    adminGetAllGeneratedWebsites,
    adminToggleWebsiteStatus,
    adminDeleteWebsite
};