const axios = require('axios');
const Plan = require('../models/Plan');

let geoip = null;
try {
    geoip = require('geoip-lite');
} catch (e) {
    geoip = null;
}

const COUNTRY_TO_CURRENCY = {
    AE: 'AED', // Dubai / UAE
    IN: 'INR', // India
    PK: 'PKR', // Pakistan
    SA: 'SAR', // Saudi Arabia
    GB: 'GBP', // United Kingdom
    US: 'USD', // United States
    DE: 'EUR',
    FR: 'EUR',
    IT: 'EUR',
    ES: 'EUR',
    NL: 'EUR'
};

const CURRENCY_LOCALES = {
    USD: 'en-US',
    AED: 'en-AE',
    INR: 'en-IN',
    PKR: 'en-PK',
    SAR: 'en-SA',
    GBP: 'en-GB',
    EUR: 'de-DE'
};

const FALLBACK_RATES_FROM_USD = {
    USD: 1,
    AED: 3.67,
    INR: 84.5,
    PKR: 278.5,
    SAR: 3.75,
    GBP: 0.79,
    EUR: 0.92
};

let cachedRates = {
    rates: { ...FALLBACK_RATES_FROM_USD },
    fetchedAt: 0
};
const RATE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

async function getUsdExchangeRates() {
    const now = Date.now();
    if (cachedRates.fetchedAt && now - cachedRates.fetchedAt < RATE_CACHE_TTL_MS) {
        return cachedRates.rates;
    }

    try {
        const res = await axios.get('https://open.er-api.com/v6/latest/USD', { timeout: 4000 });
        if (res.data && res.data.result === 'success' && res.data.rates) {
            cachedRates = {
                rates: { ...FALLBACK_RATES_FROM_USD, ...res.data.rates },
                fetchedAt: now
            };
        }
    } catch (err) {
        console.error('Exchange rate fetch failed, using cached/fallback rates:', err.message);
    }

    return cachedRates.rates;
}

function detectVisitorCountry(req) {
    const headerCountry =
        req.headers['cf-ipcountry'] ||
        req.headers['x-vercel-ip-country'] ||
        req.headers['x-country-code'];

    if (headerCountry && /^[A-Z]{2}$/i.test(String(headerCountry).trim())) {
        return String(headerCountry).trim().toUpperCase();
    }

    const forwarded = req.headers['x-forwarded-for'];
    const rawIp = forwarded ? forwarded.split(',')[0].trim() : req.socket?.remoteAddress || '';
    const cleanIp = rawIp.replace(/^::ffff:/, '');

    if (geoip && cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1') {
        const lookup = geoip.lookup(cleanIp);
        if (lookup && lookup.country) {
            return lookup.country.toUpperCase();
        }
    }

    return 'US';
}

function convertPlanPrice(planObj, targetCurrency, ratesFromUsd) {
    const baseAmount = Number(planObj.priceMonthly) || 0;
    const baseCurrency = String(planObj.currency || 'USD').toUpperCase();

    if (baseAmount === 0) {
        const locale = CURRENCY_LOCALES[targetCurrency] || 'en-US';
        return {
            displayCurrency: targetCurrency,
            displayPrice: 0,
            formattedPrice: new Intl.NumberFormat(locale, {
                style: 'currency',
                currency: targetCurrency,
                maximumFractionDigits: 0
            }).format(0)
        };
    }

    // Convert base currency -> USD -> targetCurrency
    const baseToUsdRate = baseCurrency === 'USD' ? 1 : 1 / (Number(ratesFromUsd[baseCurrency]) || 1);
    const usdAmount = baseAmount * baseToUsdRate;
    const targetRate = Number(ratesFromUsd[targetCurrency]) || 1;
    const roundedAmount = Math.round(usdAmount * targetRate);
    const locale = CURRENCY_LOCALES[targetCurrency] || 'en-US';

    return {
        displayCurrency: targetCurrency,
        displayPrice: roundedAmount,
        formattedPrice: new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: targetCurrency,
            maximumFractionDigits: 0
        }).format(roundedAmount)
    };
}

const sanitizeSlug = (raw = '') =>
    String(raw)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

const normalizeFeatures = (features) => {
    if (Array.isArray(features)) {
        return features.map((f) => String(f).trim()).filter(Boolean);
    }
    if (typeof features === 'string') {
        return features
            .split('\n')
            .map((f) => f.trim())
            .filter(Boolean);
    }
    return [];
};

// GET /api/admin/plans & GET /api/plans
exports.getAllPlans = async (req, res) => {
    try {
        const queryCurrency = req.query.currency ? String(req.query.currency).toUpperCase().trim() : null;
        const queryCountry = req.query.country ? String(req.query.country).toUpperCase().trim() : null;

        const detectedCountry = queryCountry || detectVisitorCountry(req);
        const mappedCurrency = COUNTRY_TO_CURRENCY[detectedCountry] || 'USD';
        const activeCurrency =
            queryCurrency && CURRENCY_LOCALES[queryCurrency] ? queryCurrency : mappedCurrency;

        const rates = await getUsdExchangeRates();
        const plans = await Plan.find().sort({ priceMonthly: 1, createdAt: 1 }).lean();

        const enrichedPlans = plans.map((p) => {
            const converted = convertPlanPrice(p, activeCurrency, rates);
            return {
                ...p,
                displayCurrency: converted.displayCurrency,
                displayPrice: converted.displayPrice,
                formattedPrice: converted.formattedPrice
            };
        });

        return res.status(200).json({
            success: true,
            detectedCountry,
            currency: activeCurrency,
            plans: enrichedPlans
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to fetch plans.', error: error.message });
    }
};

// POST /api/admin/plans
exports.createPlan = async (req, res) => {
    try {
        const name = String(req.body.name || '').trim();
        const slug = sanitizeSlug(req.body.slug || name);

        if (!name || !slug) {
            return res.status(400).json({ success: false, message: 'Plan name and valid slug are required.' });
        }

        const existing = await Plan.findOne({ slug });
        if (existing) {
            return res.status(409).json({ success: false, message: `Plan with slug "${slug}" already exists.` });
        }

        if (req.body.isPopular) {
            await Plan.updateMany({}, { $set: { isPopular: false } });
        }

        const isUnlimited = Boolean(req.body.isUnlimited);
        const messageQuota = isUnlimited ? 0 : Math.max(0, Number(req.body.messageQuota) || 0);

        const plan = await Plan.create({
            name,
            slug,
            priceMonthly: Math.max(0, Number(req.body.priceMonthly) || 0),
            currency: ['USD', 'PKR'].includes(req.body.currency) ? req.body.currency : 'USD',
            validityDays: Math.max(1, Number(req.body.validityDays) || 30),
            messageQuota,
            isUnlimited,
            maxWebsites: Math.max(1, Number(req.body.maxWebsites) || 1),
            standardMaxImages: Math.max(0, Number(req.body.standardMaxImages) || 0),
            customMaxImages: Math.max(0, Number(req.body.customMaxImages) || 0),
            customAllowed: Boolean(req.body.customAllowed),
            customPromptMaxChars: Math.max(0, Number(req.body.customPromptMaxChars) || 0),
            isPopular: Boolean(req.body.isPopular),
            isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : true,
            description: String(req.body.description || '').trim(),
            features: normalizeFeatures(req.body.features)
        });

        return res.status(201).json({ success: true, message: 'Plan created successfully.', plan });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to create plan.', error: error.message });
    }
};

// PUT /api/admin/plans/:id
exports.updatePlan = async (req, res) => {
    try {
        const plan = await Plan.findById(req.params.id);
        if (!plan) {
            return res.status(404).json({ success: false, message: 'Plan not found.' });
        }

        if (req.body.name !== undefined) {
            const trimmedName = String(req.body.name).trim();
            if (!trimmedName) {
                return res.status(400).json({ success: false, message: 'Plan name cannot be empty.' });
            }
            plan.name = trimmedName;
        }

        if (req.body.slug !== undefined) {
            const nextSlug = sanitizeSlug(req.body.slug);
            if (!nextSlug) {
                return res.status(400).json({ success: false, message: 'Invalid plan slug.' });
            }
            const conflict = await Plan.findOne({ slug: nextSlug, _id: { $ne: plan._id } });
            if (conflict) {
                return res.status(409).json({ success: false, message: `Slug "${nextSlug}" is already in use.` });
            }
            plan.slug = nextSlug;
        }

        if (req.body.priceMonthly !== undefined) plan.priceMonthly = Math.max(0, Number(req.body.priceMonthly) || 0);
        if (req.body.currency !== undefined && ['USD', 'PKR'].includes(req.body.currency)) {
            plan.currency = req.body.currency;
        }
        if (req.body.validityDays !== undefined) {
            plan.validityDays = Math.max(1, Number(req.body.validityDays) || 30);
        }
        if (req.body.isUnlimited !== undefined) {
            plan.isUnlimited = Boolean(req.body.isUnlimited);
        }
        if (req.body.messageQuota !== undefined) {
            plan.messageQuota = plan.isUnlimited ? 0 : Math.max(0, Number(req.body.messageQuota) || 0);
        }
        if (req.body.maxWebsites !== undefined) plan.maxWebsites = Math.max(1, Number(req.body.maxWebsites) || 1);
        if (req.body.standardMaxImages !== undefined) {
            plan.standardMaxImages = Math.max(0, Number(req.body.standardMaxImages) || 0);
        }
        if (req.body.customMaxImages !== undefined) {
            plan.customMaxImages = Math.max(0, Number(req.body.customMaxImages) || 0);
        }
        if (req.body.customAllowed !== undefined) plan.customAllowed = Boolean(req.body.customAllowed);
        if (req.body.customPromptMaxChars !== undefined) {
            plan.customPromptMaxChars = Math.max(0, Number(req.body.customPromptMaxChars) || 0);
        }
        if (req.body.isActive !== undefined) plan.isActive = Boolean(req.body.isActive);
        if (req.body.description !== undefined) plan.description = String(req.body.description).trim();
        if (req.body.features !== undefined) plan.features = normalizeFeatures(req.body.features);

        if (req.body.isPopular !== undefined) {
            const nextPopular = Boolean(req.body.isPopular);
            if (nextPopular) {
                await Plan.updateMany({ _id: { $ne: plan._id } }, {$set: { isPopular: false } });
            }
            plan.isPopular = nextPopular;
        }

        await plan.save();
        return res.status(200).json({ success: true, message: 'Plan updated successfully.', plan });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to update plan.', error: error.message });
    }
};

// PUT /api/admin/plans/:id/popular
exports.togglePopularPlan = async (req, res) => {
    try {
        const plan = await Plan.findById(req.params.id);
        if (!plan) {
            return res.status(404).json({ success: false, message: 'Plan not found.' });
        }

        const nextState = !plan.isPopular;
        if (nextState) {
            await Plan.updateMany({ _id: { $ne: plan._id } }, {$set: { isPopular: false } });
        }
        plan.isPopular = nextState;
        await plan.save();

        return res.status(200).json({ success: true, message: 'Popular flag updated.', plan });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to toggle popular flag.', error: error.message });
    }
};

// DELETE /api/admin/plans/:id
exports.deletePlan = async (req, res) => {
    try {
        const deleted = await Plan.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Plan not found.' });
        }
        return res.status(200).json({ success: true, message: 'Plan deleted successfully.' });
    } catch (error) {
        return res.status(500).json({ success: false, message: 'Failed to delete plan.', error: error.message });
    }
};