const crypto = require('crypto');
const Groq = require('groq-sdk');
const AgentSetup = require('../models/AgentSetup');
const DatabaseSetup = require('../models/DatabaseSetup');
const GeneratedWebsite = require('../models/GeneratedWebsite');

const PLAN_LIMITS = {
    free: {
        maxWebsites: 1,
        standardMaxImages: 2,
        customAllowed: false,
        customMaxImages: 0,
        customPromptMaxChars: 0
    },
    basic: {
        maxWebsites: 1,
        standardMaxImages: 3,
        customAllowed: false,
        customMaxImages: 0,
        customPromptMaxChars: 0
    },
    silver: {
        maxWebsites: 3,
        standardMaxImages: 5,
        customAllowed: true,
        customMaxImages: 2,
        customPromptMaxChars: 600
    },
    golden: {
        maxWebsites: 10,
        standardMaxImages: 12,
        customAllowed: true,
        customMaxImages: 6,
        customPromptMaxChars: 2500
    }
};

const CURATED_IMAGES = [
    'https://images.unsplash.com/photo-1556742049-0cfed4f6a45d?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1521737604893-d14cc237f11d?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1552664730-d307ca884978?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1542744173-8e7e53415bb0?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1519389950473-47ba0277781c?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1522071820081-009f0129c71c?auto=format&fit=crop&w=1200&q=80'
];

function toSafeTrimmedString(value) {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number') return String(value).trim();
    return '';
}

function escapeHtml(value = '') {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Strictly AgentSetup collection ke customApiKey aur selectedModel fields se credentials nikalna
function getUserAiCredentials(agent) {
    const customApiKey = toSafeTrimmedString(agent?.customApiKey);
    const selectedModel = toSafeTrimmedString(agent?.selectedModel);
    const provider = toSafeTrimmedString(agent?.provider);

    return { customApiKey, selectedModel, provider };
}

function slugifyBusiness(name = 'business') {
    const clean =
        String(name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32) || 'business';
    const suffix = crypto.randomBytes(2).toString('hex');
    return `${clean}-${suffix}`;
}

async function analyzeDataReadiness(userId, agent) {
    const setups = await DatabaseSetup.find({ userId }).lean();
    const extractedRows = [];
    const tableSummaries = [];

    for (const setup of setups) {
        for (const t of setup.tables || []) {
            const rows = Array.isArray(t.rowsData) ? t.rowsData : [];
            tableSummaries.push({
                source: setup.dbName,
                tableName: t.tableName,
                role: t.tableRole || '',
                columns: t.columns || [],
                rowCount: rows.length
            });
            for (const r of rows.slice(0, 25)) {
                extractedRows.push(r);
            }
        }
    }

    const businessName =
        toSafeTrimmedString(agent?.businessName) ||
        toSafeTrimmedString(agent?.agentName);

    const offeringsCount = extractedRows.length;
    const hasContact = extractedRows.some((row) =>
        Object.entries(row).some(
            ([k, v]) =>
                /phone|mobile|contact|email|address|whatsapp|city|location/i.test(k) &&
                String(v || '').trim()
        )
    );

    const missingFields = [];
    if (!businessName) {
        missingFields.push({
            key: 'businessName',
            label: 'Business / Brand Name',
            placeholder: 'e.g. Karachi Spice House'
        });
    }
    if (offeringsCount === 0) {
        missingFields.push({
            key: 'coreOfferings',
            label: 'Main Products / Services (Comma separated)',
            placeholder: 'e.g. Chicken Biryani - Rs 650, Beef Pulao - Rs 750'
        });
    }
    if (!hasContact) {
        missingFields.push({
            key: 'contactInfo',
            label: 'Contact / Phone / Location',
            placeholder: 'e.g. +92 300 1234567 • Korangi, Karachi'
        });
    }

    return {
        tableSummaries,
        extractedRows: extractedRows.slice(0, 30),
        missingFields,
        hasDatabaseData: offeringsCount > 0
    };
}

function buildEmbeddedChatWidgetScript(agentId, apiBaseUrl) {
    return `
<div id="ai-agent-widget-root" style="position:fixed;bottom:20px;right:20px;z-index:99999;width:auto;max-width:calc(100vw - 32px);font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div id="ai-widget-panel" style="display:none;width:340px;max-width:calc(100vw - 32px);background:#ffffff;color:#0f172a;border-radius:16px;box-shadow:0 20px 45px rgba(15,23,42,0.22);overflow:hidden;margin-bottom:12px;border:1px solid #e2e8f0;">
    <div style="background:#0f172a;color:#ffffff;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;">
      <span style="font-weight:700;font-size:13px;">AI Assistant</span>
      <button id="ai-widget-close" type="button" style="background:transparent;border:none;color:#cbd5e1;font-size:18px;line-height:1;cursor:pointer;padding:2px 6px;width:auto;">&times;</button>
    </div>
    <div id="ai-widget-messages" style="height:240px;overflow-y:auto;padding:12px;font-size:13px;display:flex;flex-direction:column;gap:8px;background:#f8fafc;"></div>
    <form id="ai-widget-form" style="display:flex;border-top:1px solid #e2e8f0;padding:8px;gap:6px;background:#ffffff;">
      <input id="ai-widget-input" type="text" placeholder="Ask a question..." required style="flex:1;min-width:0;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:13px;outline:none;color:#0f172a;background:#ffffff;" />
      <button type="submit" style="background:#2563eb;color:#ffffff;border:none;border-radius:8px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;width:auto;flex-shrink:0;">Send</button>
    </form>
  </div>
  <div style="display:flex;justify-content:flex-end;">
    <button id="ai-widget-toggle" type="button" style="display:inline-flex;align-items:center;justify-content:center;gap:8px;width:auto;background:#0f172a;color:#ffffff;border:none;border-radius:999px;padding:12px 18px;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 10px 25px rgba(15,23,42,0.22);white-space:nowrap;">
      <span>Chat with AI Assistant</span>
    </button>
  </div>
</div>
<script>
(function() {
  const agentId = ${JSON.stringify(String(agentId))};
  const apiBase = ${JSON.stringify(apiBaseUrl)};
  const visitorId = 'web_visitor_' + Math.random().toString(36).slice(2, 10);
  const toggleBtn = document.getElementById('ai-widget-toggle');
  const closeBtn = document.getElementById('ai-widget-close');
  const panel = document.getElementById('ai-widget-panel');
  const form = document.getElementById('ai-widget-form');
  const input = document.getElementById('ai-widget-input');
  const msgs = document.getElementById('ai-widget-messages');

  function appendBubble(text, sender) {
    const div = document.createElement('div');
    div.style.padding = '8px 11px';
    div.style.borderRadius = '10px';
    div.style.maxWidth = '85%';
    div.style.wordBreak = 'break-word';
    if (sender === 'user') {
      div.style.alignSelf = 'flex-end';
      div.style.background = '#2563eb';
      div.style.color = '#ffffff';
    } else {
      div.style.alignSelf = 'flex-start';
      div.style.background = '#e2e8f0';
      div.style.color = '#0f172a';
    }
    div.textContent = text;
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
  }

  toggleBtn.addEventListener('click', () => {
    const isHidden = panel.style.display === 'none' || !panel.style.display;
    panel.style.display = isHidden ? 'block' : 'none';
    if (isHidden && msgs.children.length === 0) {
      appendBubble('Assalam-o-Alaikum! How can I help you today?', 'bot');
    }
  });

  closeBtn.addEventListener('click', () => {
    panel.style.display = 'none';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    appendBubble(text, 'user');
    input.value = '';
    try {
      const res = await fetch(apiBase + '/api/public/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, visitorId, message: text })
      });
      const data = await res.json();
      appendBubble(data.reply || data.message || 'Thank you for contacting us!', 'bot');
    } catch (err) {
      appendBubble('Unable to connect right now. Please try again.', 'bot');
    }
  });
})();
</script>`;
}

function buildHexagonFallbackHtml({
    businessName,
    contactInfo,
    coreOfferings,
    businessDescription,
    allowedImages
}) {
    const safeName = escapeHtml(businessName);
    const safeContact = escapeHtml(contactInfo || 'Contact details available via AI Assistant');
    const safeDesc = escapeHtml(
        businessDescription ||
            `${businessName} helps customers with clear information, reliable support, and instant assistance.`
    );

    const offeringsList = String(coreOfferings || '')
        .split(/[,|\n]+/)
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 6);

    const cards =
        offeringsList.length > 0
            ? offeringsList.map(
                  (item) => `
          <div class="p-6 rounded-xl border border-slate-200 bg-white">
            <div class="w-10 h-10 rounded-lg bg-teal-500/10 text-teal-600 flex items-center justify-center font-bold mb-4">&bull;</div>
            <h3 class="text-base font-bold text-slate-900">${escapeHtml(item)}</h3>
            <p class="text-sm text-slate-600 mt-2">Available through ${safeName}. Chat with our AI assistant for more details.</p>
          </div>`
              )
            : [
                  {
                      title: 'Instant Answers & Support',
                      desc: 'Get quick help and clear answers about our business anytime.'
                  },
                  {
                      title: 'Customer-First Guidance',
                      desc: 'Connect directly with our team for inquiries and service requests.'
                  },
                  {
                      title: 'Reliable Service Standards',
                      desc: 'Focused on consistent quality and responsive communication.'
                  }
              ].map(
                  (item) => `
          <div class="p-6 rounded-xl border border-slate-200 bg-white">
            <div class="w-10 h-10 rounded-lg bg-teal-500/10 text-teal-600 flex items-center justify-center font-bold mb-4">&bull;</div>
            <h3 class="text-base font-bold text-slate-900">${escapeHtml(item.title)}</h3>
            <p class="text-sm text-slate-600 mt-2">${escapeHtml(item.desc)}</p>
          </div>`
              );

    const heroBg = allowedImages[0] || CURATED_IMAGES[0];

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeName}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-white text-slate-900 antialiased">
  <header class="relative bg-[#1e2229] text-white overflow-hidden">
    <img src="${escapeHtml(heroBg)}" alt="${safeName}" class="absolute inset-0 w-full h-full object-cover opacity-20" />
    <div class="relative z-10 max-w-6xl mx-auto px-6">
      <div class="h-16 flex items-center justify-between border-b border-white/10">
        <a href="#top" class="flex items-center gap-2.5 font-extrabold text-lg tracking-wide">
          <span class="w-7 h-7 rounded-md bg-teal-500 text-slate-950 flex items-center justify-center text-xs font-black">
            ${escapeHtml(businessName.charAt(0).toUpperCase() || 'B')}
          </span>
          <span>${safeName}</span>
        </a>
        <nav class="hidden sm:flex items-center gap-6 text-xs uppercase tracking-wider text-slate-300">
          <a href="#intro" class="hover:text-white">Overview</a>
          <a href="#about" class="hover:text-white">About</a>
          <a href="#services" class="hover:text-white">Services</a>
          <a href="#contact" class="hover:text-white">Contact</a>
        </nav>
      </div>
      <div class="py-20 text-center max-w-2xl mx-auto space-y-5">
        <h1 class="text-3xl sm:text-5xl font-bold tracking-tight leading-tight">
          Welcome to ${safeName}
        </h1>
        <p class="text-sm sm:text-base text-slate-300 leading-relaxed">
          ${safeDesc}
        </p>
        <div class="pt-2">
          <a href="#contact" class="inline-block px-6 py-3 rounded-md bg-[#ef5350] hover:bg-[#e53935] text-white text-xs font-bold uppercase tracking-wider transition">
            Get in Touch
          </a>
        </div>
      </div>
    </div>
  </header>

  <section id="intro" class="py-16 px-6 bg-white text-center">
    <div class="max-w-2xl mx-auto space-y-4">
      <h2 class="text-2xl sm:text-3xl font-bold text-slate-900">
        A Clear, Helpful Way to Connect with ${safeName}
      </h2>
      <div class="w-10 h-0.5 bg-teal-500 mx-auto"></div>
      <p class="text-sm text-slate-600 leading-relaxed">
        Explore what we offer or use the assistant in the corner for instant help.
      </p>
      <div class="pt-2">
        <button type="button" onclick="document.getElementById('ai-widget-toggle')?.click()" class="px-5 py-2.5 rounded-md bg-teal-500 hover:bg-teal-600 text-white text-xs font-bold uppercase tracking-wider transition">
          Ask AI Assistant
        </button>
      </div>
    </div>
  </section>

  <section id="about" class="py-14 px-6 bg-[#4b4f54] text-white">
    <div class="max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
      <div class="md:col-span-4">
        <h2 class="text-xl font-bold">About us</h2>
        <div class="w-8 h-0.5 bg-teal-400 mt-2"></div>
      </div>
      <div class="md:col-span-8 text-sm text-slate-200 leading-relaxed">
        ${safeDesc}
      </div>
    </div>
  </section>

  <section id="services" class="py-16 px-6 bg-slate-50">
    <div class="max-w-6xl mx-auto">
      <h2 class="text-2xl font-bold text-slate-900 mb-8">Services</h2>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        ${cards.join('')}
      </div>
    </div>
  </section>

  <footer id="contact" class="py-10 px-6 bg-[#1e2229] text-slate-300 border-t border-slate-800">
    <div class="max-w-6xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
      <div>
        <p class="font-bold text-white text-sm">${safeName}</p>
        <p class="mt-1">Contact: ${safeContact}</p>
      </div>
      <p class="text-slate-400">&copy; ${new Date().getFullYear()} ${safeName}</p>
    </div>
  </footer>
</body>
</html>`;
}

// Shared HTML builder using strictly the user's AgentSetup customApiKey and selectedModel
async function buildHtmlWithUserAi({
    agent,
    customApiKey,
    selectedModel,
    planType,
    limits,
    normalizedMode,
    trimmedPrompt,
    safeCustomImages,
    missingFields,
    readiness,
    apiBaseUrl
}) {
    const userGroq = new Groq({ apiKey: customApiKey });

    const resolvedBusinessName =
        toSafeTrimmedString(missingFields?.businessName) ||
        toSafeTrimmedString(agent.businessName) ||
        toSafeTrimmedString(agent.agentName) ||
        'Business Hub';

    const resolvedContactInfo = toSafeTrimmedString(missingFields?.contactInfo);
    const resolvedCoreOfferings = toSafeTrimmedString(missingFields?.coreOfferings);
    const resolvedBusinessDescription = toSafeTrimmedString(agent.businessDescription);

    const maxImages =
        normalizedMode === 'custom'
            ? Math.max(limits.customMaxImages, safeCustomImages.length)
            : limits.standardMaxImages;

    const allowedImages =
        normalizedMode === 'custom' && safeCustomImages.length > 0
            ? safeCustomImages.slice(0, maxImages)
            : CURATED_IMAGES.slice(0, maxImages);

    const fallbackHtml = buildHexagonFallbackHtml({
        businessName: resolvedBusinessName,
        contactInfo: resolvedContactInfo,
        coreOfferings: resolvedCoreOfferings,
        businessDescription: resolvedBusinessDescription,
        allowedImages
    });

    const systemPrompt = `
You are a senior frontend engineer creating a complete, well-proportioned standalone HTML5 business landing page using Tailwind CSS (via CDN) and inline SVG icons.

MANDATORY SECTIONS (NEVER OMIT ANY OF THESE 5):
1. HEADER & HERO (<header id="top">):
   - Brand name (${resolvedBusinessName}) on left, clean nav links (Overview, About, Services, Contact) on right.
   - Centered hero headline, clean 1-2 sentence value statement based on ${resolvedBusinessName} and its purpose (rewrite rough notes into polished, customer-facing English), and a CTA button linking to #contact.
   - Do NOT put a full-width stretched photo banner across the middle of the page.

2. VALUE & AI ASSISTANT SECTION (<section id="intro">):
   - Centered heading, short description, and a button that opens the chat widget via document.getElementById('ai-widget-toggle')?.click().

3. ABOUT US SECTION (<section id="about">):
   - Left column: "About us" heading.
   - Right column: Clear, customer-friendly overview of ${resolvedBusinessName} using provided details.

4. SERVICES SECTION (<section id="services"> — MANDATORY):
   - Heading "Services".
   - Always render a clean 3-column grid (grid-cols-1 md:grid-cols-3 gap-6) with 3 to 6 cards.
   - If databaseRows or coreOfferings exist, use them. If they are empty/sparse, infer 3 relevant, practical service/feature cards directly from the business name ("${resolvedBusinessName}") and purpose—never leave this section empty or missing.
   - Do NOT invent fake prices, fake customer counts, fake team names, or fake testimonials.

5. CONTACT FOOTER (<footer id="contact"> — MANDATORY):
   - Display ${resolvedBusinessName} and ${resolvedContactInfo || 'Contact via AI Assistant'} clearly with copyright year.

STRICT RULES:
- Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>. No markdown fences.
- Never place any inline full-width chat button in the page body (floating widget is injected separately).
- Any <img> must use URLs only from ${JSON.stringify(allowedImages)} with object-cover and balanced card/container sizing (never a thin full-screen strip).
- ${
        normalizedMode === 'custom'
            ? `CUSTOM MODE (${planType.toUpperCase()}): Apply these design/layout instructions cleanly: "${trimmedPrompt || 'Modern business showcase.'}"`
            : `STANDARD MODE (${planType.toUpperCase()}): Deliver a complete, clean, balanced multi-section business site.`
    }
`.trim();

    const userContextPayload = {
        businessName: resolvedBusinessName,
        contactInfo: resolvedContactInfo,
        coreOfferings: resolvedCoreOfferings,
        businessDescription: resolvedBusinessDescription,
        providedMissingFields: missingFields,
        databaseTables: readiness.tableSummaries,
        databaseRows: readiness.extractedRows
    };

    let rawHtml = '';
    try {
        const completion = await userGroq.chat.completions.create({
            model: selectedModel,
            temperature: normalizedMode === 'custom' ? 0.6 : 0.4,
            messages: [
                { role: 'system', content: systemPrompt },
                {
                    role: 'user',
                    content: `Generate the complete website HTML using this data:\n${JSON.stringify(userContextPayload)}`
                }
            ]
        });

        rawHtml = completion.choices?.[0]?.message?.content || '';
        rawHtml = rawHtml.replace(/^```html\s*/i, '').replace(/```\s*$/i, '').trim();
    } catch (_) {
        rawHtml = '';
    }

    const hasHtmlShell = rawHtml.toLowerCase().includes('<html');
    const hasServicesSection = /id=["']?services["']?|>\s*services\s*</i.test(rawHtml);
    const hasContactSection = /id=["']?contact["']?|<footer/i.test(rawHtml);

    if (!hasHtmlShell || !hasServicesSection || !hasContactSection) {
        rawHtml = fallbackHtml;
    }

    const widgetSnippet = buildEmbeddedChatWidgetScript(agent._id, apiBaseUrl);
    const finalHtml = /<\/body>/i.test(rawHtml)
        ? rawHtml.replace(/<\/body>/i, `${widgetSnippet}\n</body>`)
        : `${rawHtml}\n${widgetSnippet}`;

    return { finalHtml, resolvedBusinessName, maxImages };
}

// 1. Inspect Readiness + Plan Website Quota + User's Existing Websites
const inspectWebsiteReadiness = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        const { agentId } = req.body;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        const agent = agentId
            ? await AgentSetup.findOne({ _id: agentId, userId }).lean()
            : await AgentSetup.findOne({ userId }).lean();

        if (!agent) {
            return res.status(404).json({ success: false, message: 'Agent setup not found.' });
        }

        const planType = (toSafeTrimmedString(agent.planType) || 'free').toLowerCase();
        const limits = PLAN_LIMITS[planType] || PLAN_LIMITS.free;
        const readiness = await analyzeDataReadiness(userId, agent);
        const { customApiKey, selectedModel, provider } = getUserAiCredentials(agent);

        const existingSites = await GeneratedWebsite.find({ userId })
            .sort({ updatedAt: -1 })
            .select('_id slug businessName mode planType customPrompt customImages missingFieldsProvided maxImagesAllowed modelUsed version isPublished createdAt updatedAt')
            .lean();

        const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
        const formattedSites = existingSites.map((s) => ({
            ...s,
            liveUrl: `${apiBaseUrl}/api/dashboard/site/${s.slug}`
        }));

        const sitesUsed = formattedSites.length;
        const canCreateNew = sitesUsed < limits.maxWebsites;

        return res.status(200).json({
            success: true,
            planType,
            limits,
            sitesUsed,
            maxWebsites: limits.maxWebsites,
            canCreateNew,
            existingSites: formattedSites,
            hasUserAiKey: Boolean(customApiKey),
            userAiModel: selectedModel || null,
            provider: provider || null,
            missingFields: readiness.missingFields,
            hasDatabaseData: readiness.hasDatabaseData,
            tableSummaries: readiness.tableSummaries
        });
    } catch (err) {
        console.error('Inspect Website Readiness Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// 2. Get User's Generated Websites List (for View & Re-Edit)
const getUserWebsites = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        const agent = await AgentSetup.findOne({ userId }).lean();
        const planType = (toSafeTrimmedString(agent?.planType) || 'free').toLowerCase();
        const limits = PLAN_LIMITS[planType] || PLAN_LIMITS.free;

        const sites = await GeneratedWebsite.find({ userId })
            .sort({ updatedAt: -1 })
            .select('-htmlContent')
            .lean();

        const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
        const formatted = sites.map((s) => ({
            ...s,
            liveUrl: `${apiBaseUrl}/api/dashboard/site/${s.slug}`
        }));

        return res.status(200).json({
            success: true,
            planType,
            maxWebsites: limits.maxWebsites,
            sitesUsed: formatted.length,
            canCreateNew: formatted.length < limits.maxWebsites,
            websites: formatted
        });
    } catch (err) {
        console.error('Get User Websites Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// 3. Create New Website (Strictly enforces plan limits & user's AgentSetup credentials)
const generateWebsite = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        const {
            agentId,
            mode = 'standard',
            customPrompt = '',
            customImages = [],
            missingFields = {}
        } = req.body;

        const agent = agentId
            ? await AgentSetup.findOne({ _id: agentId, userId })
            : await AgentSetup.findOne({ userId });

        if (!agent) {
            return res.status(404).json({ success: false, message: 'Agent profile not found.' });
        }

        const { customApiKey, selectedModel } = getUserAiCredentials(agent);
        if (!customApiKey || !selectedModel) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_USER_AI_CREDENTIALS',
                message: 'Aapke AgentSetup mein customApiKey ya selectedModel configure nahi hai. Apne AgentSetup mein apni API key aur model set karein.'
            });
        }

        const planType = (toSafeTrimmedString(agent.planType) || 'free').toLowerCase();
        const limits = PLAN_LIMITS[planType] || PLAN_LIMITS.free;
        const normalizedMode = mode === 'custom' ? 'custom' : 'standard';

        const existingCount = await GeneratedWebsite.countDocuments({ userId });
        if (existingCount >= limits.maxWebsites) {
            return res.status(403).json({
                success: false,
                code: 'WEBSITE_LIMIT_REACHED',
                message: `${planType.toUpperCase()} plan mein maximum ${limits.maxWebsites} website(s) allowed hain. Apni existing website ko Edit karein ya plan Upgrade karein.`
            });
        }

        if (normalizedMode === 'custom' && !limits.customAllowed) {
            return res.status(403).json({
                success: false,
                code: 'UPGRADE_REQUIRED',
                message: 'Create Custom Website is available on Silver and Golden plans. Please upgrade to unlock.'
            });
        }

        const trimmedPrompt = String(customPrompt || '').trim();
        if (normalizedMode === 'custom' && trimmedPrompt.length > limits.customPromptMaxChars) {
            return res.status(400).json({
                success: false,
                message: `Custom prompt exceeds ${limits.customPromptMaxChars} characters limit for ${planType.toUpperCase()} plan.`
            });
        }

        const safeCustomImages = Array.isArray(customImages)
            ? customImages
                  .map((u) => String(u || '').trim())
                  .filter((u) => /^https?:\/\//i.test(u) || u.startsWith('/'))
            : [];

        if (normalizedMode === 'custom' && safeCustomImages.length > limits.customMaxImages) {
            return res.status(400).json({
                success: false,
                message: `${planType.toUpperCase()} plan allows up to ${limits.customMaxImages} custom image(s).`
            });
        }

        const readiness = await analyzeDataReadiness(userId, agent);
        const unresolvedMissing = readiness.missingFields.filter(
            (f) => f.key !== 'coreOfferings' && !String(missingFields?.[f.key] || '').trim()
        );
        if (unresolvedMissing.length > 0) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_BASIC_DATA',
                message: 'Please fill in the missing basic details before generating.',
                missingFields: unresolvedMissing
            });
        }

        const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
        const { finalHtml, resolvedBusinessName, maxImages } = await buildHtmlWithUserAi({
            agent,
            customApiKey,
            selectedModel,
            planType,
            limits,
            normalizedMode,
            trimmedPrompt,
            safeCustomImages,
            missingFields,
            readiness,
            apiBaseUrl
        });

        const slug = slugifyBusiness(resolvedBusinessName);

        const savedSite = await GeneratedWebsite.create({
            userId,
            agentId: agent._id,
            slug,
            businessName: resolvedBusinessName,
            mode: normalizedMode,
            planType,
            customPrompt: normalizedMode === 'custom' ? trimmedPrompt : '',
            customImages: normalizedMode === 'custom' ? safeCustomImages : [],
            missingFieldsProvided: missingFields,
            maxImagesAllowed: maxImages,
            modelUsed: selectedModel,
            htmlContent: finalHtml,
            version: 1,
            lastRegeneratedAt: new Date(),
            isPublished: true
        });

        const liveUrl = `${apiBaseUrl}/api/dashboard/site/${savedSite.slug}`;

        return res.status(200).json({
            success: true,
            siteId: savedSite._id,
            slug: savedSite.slug,
            liveUrl,
            version: savedSite.version,
            mode: normalizedMode,
            planType,
            modelUsed: selectedModel,
            maxImagesAllowed: maxImages,
            htmlContent: finalHtml
        });
    } catch (err) {
        console.error('Generate Website Error:', err);
        return res.status(500).json({ success: false, message: err.message || 'Failed to generate website.' });
    }
};

// 4. Edit & Regenerate Existing Website (Keeps the exact same Live URL / Slug)
const updateGeneratedWebsite = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        const { siteId } = req.params;

        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        const existingSite = await GeneratedWebsite.findOne({ _id: siteId, userId });
        if (!existingSite) {
            return res.status(404).json({ success: false, message: 'Website not found or access denied.' });
        }

        const agent =
            (await AgentSetup.findOne({ _id: existingSite.agentId, userId })) ||
            (await AgentSetup.findOne({ userId }));

        if (!agent) {
            return res.status(404).json({ success: false, message: 'Agent profile not found.' });
        }

        const { customApiKey, selectedModel } = getUserAiCredentials(agent);
        if (!customApiKey || !selectedModel) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_USER_AI_CREDENTIALS',
                message: 'Aapke AgentSetup mein customApiKey ya selectedModel configure nahi hai.'
            });
        }

        const planType = (toSafeTrimmedString(agent.planType) || 'free').toLowerCase();
        const limits = PLAN_LIMITS[planType] || PLAN_LIMITS.free;

        const requestedMode = req.body.mode === 'custom' ? 'custom' : 'standard';
        const normalizedMode = requestedMode === 'custom' && limits.customAllowed ? 'custom' : 'standard';

        const trimmedPrompt = String(
            req.body.customPrompt !== undefined ? req.body.customPrompt : existingSite.customPrompt || ''
        ).trim();

        if (normalizedMode === 'custom' && trimmedPrompt.length > limits.customPromptMaxChars) {
            return res.status(400).json({
                success: false,
                message: `Custom prompt exceeds ${limits.customPromptMaxChars} characters limit for ${planType.toUpperCase()} plan.`
            });
        }

        const rawImages = Array.isArray(req.body.customImages)
            ? req.body.customImages
            : existingSite.customImages || [];

        const safeCustomImages = rawImages
            .map((u) => String(u || '').trim())
            .filter((u) => /^https?:\/\//i.test(u) || u.startsWith('/'));

        if (normalizedMode === 'custom' && safeCustomImages.length > limits.customMaxImages) {
            return res.status(400).json({
                success: false,
                message: `${planType.toUpperCase()} plan allows up to ${limits.customMaxImages} custom image(s).`
            });
        }

        const mergedMissingFields = {
            ...(existingSite.missingFieldsProvided || {}),
            ...(req.body.missingFields || {})
        };

        const readiness = await analyzeDataReadiness(userId, agent);
        const unresolvedMissing = readiness.missingFields.filter(
            (f) => f.key !== 'coreOfferings' && !String(mergedMissingFields?.[f.key] || '').trim()
        );
        if (unresolvedMissing.length > 0) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_BASIC_DATA',
                message: 'Please fill in the missing basic details before saving.',
                missingFields: unresolvedMissing
            });
        }

        const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
        const { finalHtml, resolvedBusinessName, maxImages } = await buildHtmlWithUserAi({
            agent,
            customApiKey,
            selectedModel,
            planType,
            limits,
            normalizedMode,
            trimmedPrompt,
            safeCustomImages,
            missingFields: mergedMissingFields,
            readiness,
            apiBaseUrl
        });

        existingSite.businessName = resolvedBusinessName;
        existingSite.mode = normalizedMode;
        existingSite.planType = planType;
        existingSite.customPrompt = normalizedMode === 'custom' ? trimmedPrompt : '';
        existingSite.customImages = normalizedMode === 'custom' ? safeCustomImages : [];
        existingSite.missingFieldsProvided = mergedMissingFields;
        existingSite.maxImagesAllowed = maxImages;
        existingSite.modelUsed = selectedModel;
        existingSite.htmlContent = finalHtml;
        existingSite.version = (existingSite.version || 1) + 1;
        existingSite.lastRegeneratedAt = new Date();

        await existingSite.save();

        const liveUrl = `${apiBaseUrl}/api/dashboard/site/${existingSite.slug}`;

        return res.status(200).json({
            success: true,
            message: 'Website updated and live link refreshed!',
            siteId: existingSite._id,
            slug: existingSite.slug,
            liveUrl,
            version: existingSite.version,
            mode: normalizedMode,
            planType,
            modelUsed: selectedModel,
            maxImagesAllowed: maxImages,
            htmlContent: finalHtml
        });
    } catch (err) {
        console.error('Update Generated Website Error:', err);
        return res.status(500).json({ success: false, message: err.message || 'Failed to update website.' });
    }
};

// 5. Public Live Link Endpoint
const serveLiveWebsite = async (req, res) => {
    try {
        const { slug } = req.params;
        const site = await GeneratedWebsite.findOne({ slug }).lean();

        if (!site) {
            return res.status(404).send('<h1>404 - Live Website Not Found</h1>');
        }

        if (!site.isPublished) {
            return res.status(403).send('<h1>This website has been temporarily unpublished by Admin.</h1>');
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(site.htmlContent);
    } catch (err) {
        console.error('Serve Live Website Error:', err);
        return res.status(500).send('<h1>Error loading website</h1>');
    }
};

// 6. Admin View: List All Generated Websites + Plan Breakdown
const adminGetAllGeneratedWebsites = async (req, res) => {
    try {
        const sites = await GeneratedWebsite.find({
            planType: { $in: ['silver', 'golden'] }
        })
            .populate('userId', 'name email')
            .populate('agentId', 'agentName businessName planType selectedModel provider')
            .select('-htmlContent')
            .sort({ updatedAt: -1 })
            .lean();

        const apiBaseUrl = `${req.protocol}://${req.get('host')}`;
        const formatted = sites.map((s) => {
            const resolvedPlan = String(s.planType || s.agentId?.planType || '').toLowerCase();
            return {
                ...s,
                planType: resolvedPlan,
                liveUrl: `${apiBaseUrl}/api/dashboard/site/${s.slug}`
            };
        });

        const stats = {
            totalSites: formatted.length,
            publishedSites: formatted.filter((s) => s.isPublished).length,
            silverCount: formatted.filter((s) => s.planType === 'silver').length,
            goldenCount: formatted.filter((s) => s.planType === 'golden').length
        };

        return res.status(200).json({
            success: true,
            stats,
            websites: formatted
        });
    } catch (err) {
        console.error('Admin Get Generated Websites Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// 7. Admin Action: Publish / Unpublish a Generated Website
const adminToggleWebsiteStatus = async (req, res) => {
    try {
        const { siteId } = req.params;
        const site = await GeneratedWebsite.findById(siteId);

        if (!site) {
            return res.status(404).json({ success: false, message: 'Website not found.' });
        }

        site.isPublished = typeof req.body?.isPublished === 'boolean' ? req.body.isPublished : !site.isPublished;
        await site.save();

        return res.status(200).json({
            success: true,
            message: `Website is now ${site.isPublished ? 'Published (Live)' : 'Unpublished (Disabled)'}.`,
            siteId: site._id,
            isPublished: site.isPublished
        });
    } catch (err) {
        console.error('Admin Toggle Website Status Error:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

module.exports = {
    inspectWebsiteReadiness,
    getUserWebsites,
    generateWebsite,
    updateGeneratedWebsite,
    serveLiveWebsite,
    adminGetAllGeneratedWebsites,
    adminToggleWebsiteStatus
};