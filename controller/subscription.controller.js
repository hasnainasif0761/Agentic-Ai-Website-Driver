const User = require('../models/User');
const AgentSetup = require('../models/AgentSetup');
const AdminAuditLog = require('../models/AdminAuditLog');
const Plan = require('../models/Plan');

const FALLBACK_PLAN_CONFIG = {
    free: { quota: 15, isUnlimited: false, price: 0, validityDays: 30, rank: 0 },
    basic: { quota: 500, isUnlimited: false, price: 29, validityDays: 30, rank: 1 },
    silver: { quota: 3000, isUnlimited: false, price: 79, validityDays: 30, rank: 2 },
    golden: { quota: null, isUnlimited: true, price: 149, validityDays: 30, rank: 3 }
};

const VALID_PLANS = ['free', 'basic', 'silver', 'golden'];

const normalizePlanSlug = (rawValue, fallback = null) => {
    if (!rawValue) return fallback;
    const cleaned = String(rawValue)
        .toLowerCase()
        .trim()
        .replace(/[-_\s]*plan$/i, '')
        .trim();

    if (VALID_PLANS.includes(cleaned)) {
        return cleaned;
    }

    const matched = VALID_PLANS.find((slug) => cleaned.includes(slug));
    return matched || fallback;
};

const getPlanConfigMap = async () => {
    const defaults = {
        free: { slug: 'free', name: 'Free Starter', price: 0, quota: 15, isUnlimited: false, days: 30, rank: 0 },
        basic: { slug: 'basic', name: 'Basic Plan', price: 29, quota: 500, isUnlimited: false, days: 30, rank: 1 },
        silver: { slug: 'silver', name: 'Silver Growth', price: 79, quota: 3000, isUnlimited: false, days: 30, rank: 2 },
        golden: { slug: 'golden', name: 'Golden Enterprise', price: 149, quota: null, isUnlimited: true, days: 30, rank: 3 }
    };

    try {
        if (!SubscriptionPlan) return defaults;
        const dbPlans = await SubscriptionPlan.find({ isActive: { $ne: false } }).lean();
        if (!Array.isArray(dbPlans) || dbPlans.length === 0) return defaults;

        const map = { ...defaults };
        for (const p of dbPlans) {
            const slug = normalizePlanSlug(p.slug || p.key || p.name);
            if (!slug) continue;
            const isUnlimited = Boolean(p.isUnlimited ?? (slug === 'golden' && !p.quota));
            map[slug] = {
                slug,
                name: p.name || defaults[slug]?.name || `${slug.toUpperCase()} Plan`,
                price: Number(p.priceMonthly ?? p.price ?? defaults[slug]?.price ?? 0),
                quota: isUnlimited ? null : Number(p.quota ?? p.messageQuota ?? defaults[slug]?.quota ?? 500),
                isUnlimited,
                days: Number(p.days ?? p.validityDays ?? 30),
                rank: Number(p.rank ?? defaults[slug]?.rank ?? 0)
            };
        }
        return map;
    } catch (_) {
        return defaults;
    }
};


const SubmitPlanUpgrade = async (req, res) => {
    try {
        const userId = req.user.id;
        const planType = String(req.body.planType || '').toLowerCase().trim();
        const transactionId = String(req.body.transactionId || '').trim();
        const paymentSlip = req.file ? req.file.path : '';

        if (!planType || !transactionId) {
            return res.status(400).json({
                success: false,
                message: "Plan type and Transaction ID are required."
            });
        }

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: "User account not found." });
        }

        if (user.planStatus === 'pending_approval') {
            return res.status(400).json({
                success: false,
                message: "Aapki payment request pehle se review mein hai. Mazeed request submit karne ki ijazat nahi hai."
            });
        }

        const planMap = await getPlanConfigMap(true);
        const selectedCfg = planMap[planType] || FALLBACK_PLAN_CONFIG[planType];
        if (!selectedCfg) {
            return res.status(400).json({ success: false, message: "Invalid or inactive plan selected." });
        }

        const resolvedLimit = selectedCfg.isUnlimited ? null : selectedCfg.quota;

        const updatedUser = await User.findByIdAndUpdate(
            userId,
            {
                planType,
                planStatus: 'pending_approval',
                pendingPaymentDetails: {
                    transactionId,
                    paymentSlipUrl: paymentSlip,
                    submittedAt: new Date()
                }
            },
            { new: true, runValidators: false }
        );

        let agent = await AgentSetup.findOne({ userId });
        if (agent) {
            agent.planType = planType;
            agent.planStatus = 'pending_approval';
            agent.usageLimit = resolvedLimit;
            await agent.save();
        } else {
            await AgentSetup.create({
                userId,
                planType,
                planStatus: 'pending_approval',
                usageLimit: resolvedLimit
            });
        }

        await AdminAuditLog.create({
            adminEmail: updatedUser.email,
            action: 'CHANGE_PLAN',
            targetUserId: updatedUser._id,
            details: `User ${updatedUser.email} submitted upgrade request for ${planType.toUpperCase()} plan. TXN: ${transactionId}`
        });

        return res.status(200).json({
            success: true,
            message: "Payment proof submitted successfully! Admin verification pending.",
            user: {
                planType: updatedUser.planType,
                planStatus: updatedUser.planStatus,
                pendingPaymentDetails: updatedUser.pendingPaymentDetails
            }
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
};

async function sendLifecycleEmail({ to, subject, text }) {
    try {
        if (!to) return;
        console.log(`[Notification Email] To: ${to} | Subject: ${subject} | Body: ${text}`);
    } catch (err) {
        console.error('Email notification error:', err.message);
    }
}

async function getOrCreateAgentForUser(userId, planMap = null) {
    let agent = await AgentSetup.findOne({ userId });
    if (!agent) {
        const map = planMap || (await getPlanConfigMap(false));
        const freeCfg = map.free || FALLBACK_PLAN_CONFIG.free;
        const user = await User.findById(userId).select('businessName');
        agent = await AgentSetup.create({
            userId,
            businessName: user?.businessName || '',
            planType: 'free',
            planStatus: 'active',
            usageLimit: freeCfg.isUnlimited ? null : freeCfg.quota,
            messagesUsed: 0,
            carryOverChats: 0
        });
    }
    return agent;
}

function computeSubscriptionState(agent, planMap = FALLBACK_PLAN_CONFIG) {
    const now = Date.now();
    const planType = String(agent.planType || 'free').toLowerCase();
    const planCfg = planMap[planType] || FALLBACK_PLAN_CONFIG[planType] || FALLBACK_PLAN_CONFIG.free;
    const defaultValidityMs = (planCfg.validityDays || 30) * 24 * 60 * 60 * 1000;

    const expiresAtMs = agent.planExpiresAt
        ? new Date(agent.planExpiresAt).getTime()
        : new Date(agent.createdAt || now).getTime() + defaultValidityMs;
    const graceMs = agent.gracePeriodUntil ? new Date(agent.gracePeriodUntil).getTime() : 0;
    const effectiveExpiryMs = Math.max(expiresAtMs, graceMs);

    const msRemaining = Math.max(0, effectiveExpiryMs - now);
    const daysRemaining = Math.ceil(msRemaining / (1000 * 60 * 60 * 24));
    const isDateExpired = now >= effectiveExpiryMs || agent.planStatus === 'expired';

    const isUnlimited = Boolean(planCfg.isUnlimited) || agent.usageLimit === null;

    const used = agent.messagesUsed || 0;
    const effectiveLimit = isUnlimited ? null : (agent.usageLimit ?? planCfg.quota ?? 0) + (agent.carryOverChats || 0);
    const remainingChats = isUnlimited ? null : Math.max(0, effectiveLimit - used);
    const isQuotaExhausted = isUnlimited ? false : remainingChats <= 0;

    const canCustomerChat =
        !isDateExpired &&
        !isQuotaExhausted &&
        agent.planStatus !== 'suspended' &&
        agent.planStatus !== 'inactive' &&
        agent.planStatus !== 'pending_approval';

    let blockReason = null;
    if (agent.planStatus === 'suspended') {
        blockReason = 'account_suspended';
    } else if (agent.planStatus === 'pending_approval') {
        blockReason = 'pending_approval';
    } else if (isDateExpired) {
        blockReason = 'plan_expired';
    } else if (isQuotaExhausted) {
        blockReason = 'quota_exhausted';
    }

    return {
        agentId: agent._id,
        planType,
        isUnlimited,
        planStatus: isDateExpired && agent.planStatus === 'active' ? 'expired' : (agent.planStatus || 'active'),
        planExpiresAt: new Date(effectiveExpiryMs),
        daysRemaining,
        isDateExpired,
        usageLimit: isUnlimited ? null : (agent.usageLimit ?? planCfg.quota ?? 0),
        carryOverChats: isUnlimited ? 0 : (agent.carryOverChats || 0),
        effectiveLimit,
        messagesUsed: used,
        remainingChats,
        isQuotaExhausted,
        canCustomerChat,
        blockReason
    };
}

const GetSubscriptionStatus = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request' });
        }

        const [user, agent, planMap] = await Promise.all([
            User.findById(userId).lean(),
            AgentSetup.findOne({ userId }).lean(),
            getPlanConfigMap()
        ]);

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const subscription = computeSubscriptionSnapshot(user, agent, planMap);

        return res.status(200).json({
            success: true,
            subscription
        });
    } catch (error) {
        console.error('GetSubscriptionStatus Error:', error);
        return res.status(500).json({
            success: false,
            message: 'Failed to load subscription status'
        });
    }
};

const resolveUserId = (req) => req.user?._id || req.user?.id || req.userId || null;

const computeSubscriptionSnapshot = (user, agent, planMap) => {
    const rawPlan = agent?.planType || user?.planType || 'free';
    const planType = normalizePlanSlug(rawPlan, 'free');
    const planCfg = planMap[planType] || planMap.free;

    const now = new Date();
    const expiresAt = agent?.planExpiresAt ? new Date(agent.planExpiresAt) : null;
    const isDateExpired = expiresAt ? expiresAt.getTime() <= now.getTime() : false;

    const daysRemaining = expiresAt
        ? Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
        : 30;

    const isUnlimited = Boolean(agent?.isUnlimited ?? planCfg.isUnlimited ?? planType === 'golden');
    const baseQuota = Number(agent?.messageQuota ?? planCfg.quota ?? 15);
    const carryOverChats = isUnlimited ? 0 : Number(agent?.carryOverChats || 0);
    const effectiveLimit = isUnlimited ? null : baseQuota + carryOverChats;
    const usedChats = Number(agent?.usedMessages || 0);
    const remainingChats = isUnlimited ? null : Math.max(0, effectiveLimit - usedChats);
    const isQuotaExhausted = !isUnlimited && remainingChats <= 0;

    let planStatus = agent?.planStatus || user?.planStatus || 'active';
    if (planStatus === 'active' && isDateExpired) {
        planStatus = 'expired';
    }

    const canCustomerChat = planStatus === 'active' && !isDateExpired && !isQuotaExhausted;

    return {
        planType,
        planName: planCfg.name,
        planStatus,
        planStartedAt: agent?.planStartedAt || user?.createdAt || now,
        planExpiresAt: expiresAt,
        daysRemaining,
        isDateExpired,
        isUnlimited,
        baseQuota,
        carryOverChats,
        effectiveLimit,
        usedChats,
        remainingChats,
        isQuotaExhausted,
        canCustomerChat,
        subscriptionLogs: Array.isArray(agent?.subscriptionLogs)
            ? [...agent.subscriptionLogs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 20)
            : []
    };
};

const ResubscribeOrUpgradePlan = async (req, res) => {
    try {
        const userId = resolveUserId(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: 'Unauthorized request' });
        }

        const rawPlan = req.body.targetPlanType || req.body.planType || '';
        const targetPlanType = normalizePlanSlug(rawPlan);

        if (!targetPlanType || targetPlanType === 'free' || !VALID_PLANS.includes(targetPlanType)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid plan selected. Please choose Basic, Silver, or Golden.'
            });
        }

        const transactionId = String(req.body.transactionId || '').trim();
        const slipNote = String(req.body.slipNote || '').trim();
        const uploadedSlipPath = req.file ? req.file.path.replace(/\\/g, '/') : '';
        const slipValue = uploadedSlipPath || slipNote || String(req.body.paymentSlip || '').trim();

        if (!transactionId) {
            return res.status(400).json({
                success: false,
                message: 'Transaction ID is required.'
            });
        }

        if (!slipValue) {
            return res.status(400).json({
                success: false,
                message: 'Payment screenshot or slip reference is required.'
            });
        }

        const [user, planMap] = await Promise.all([
            User.findById(userId),
            getPlanConfigMap()
        ]);

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        let agent = await AgentSetup.findOne({ userId: user._id });
        const existingPlanSlug = normalizePlanSlug(agent?.planType || user.planType, 'free');
        const targetCfg = planMap[targetPlanType] || planMap.basic;

        const now = new Date();
        const currentExpires = agent?.planExpiresAt ? new Date(agent.planExpiresAt) : null;
        const isCurrentlyExpired = currentExpires ? currentExpires.getTime() <= now.getTime() : false;
        const daysLeft = currentExpires
            ? Math.max(0, Math.ceil((currentExpires.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;

        const grantedDays = !isCurrentlyExpired && daysLeft > 0 && daysLeft <= 5 ? 30 + daysLeft : 30;
        const nextExpiresAt = new Date(now.getTime() + grantedDays * 24 * 60 * 60 * 1000);

        const isTargetUnlimited = Boolean(targetCfg.isUnlimited || targetPlanType === 'golden');
        const isSourceUnlimited = existingPlanSlug === 'golden';
        const currentRemaining = isSourceUnlimited
            ? 0
            : Math.max(0, Number(agent?.messageQuota || 0) + Number(agent?.carryOverChats || 0) - Number(agent?.usedMessages || 0));

        const carryOverToAdd = !isTargetUnlimited && !isCurrentlyExpired && currentRemaining > 0
            ? currentRemaining
            : 0;

        const newQuota = isTargetUnlimited ? null : Number(targetCfg.quota || 500);
        const actionType = existingPlanSlug === targetPlanType ? 'resubscribe' : 'upgrade';

        // Update User record (pending approval until Superadmin verifies)
        user.planType = targetPlanType;
        user.planStatus = 'pending_approval';
        if (uploadedSlipPath) {
            user.paymentSlip = uploadedSlipPath;
        }
        user.paymentHistory = Array.isArray(user.paymentHistory) ? user.paymentHistory : [];
        user.paymentHistory.push({
            planType: targetPlanType,
            planName: targetCfg.name,
            amount: Number(targetCfg.price || 0),
            currency: 'USD',
            paymentMethod: `Manual Transfer (TXN: ${transactionId})`,
            slip: slipValue,
            paymentSlip: slipValue,
            status: 'pending_approval',
            updatedBy: user.email || 'Tenant',
            date: now
        });
        await user.save();

        // Update or create AgentSetup with normalized enum planType ('basic' | 'silver' | 'golden')
        if (!agent) {
            agent = new AgentSetup({
                userId: user._id,
                businessName: user.businessName || user.name || 'Business Workspace',
                planType: targetPlanType,
                planStatus: 'pending_approval',
                planStartedAt: now,
                planExpiresAt: nextExpiresAt,
                isUnlimited: isTargetUnlimited,
                messageQuota: isTargetUnlimited ? 0 : newQuota,
                carryOverChats: carryOverToAdd,
                usedMessages: 0,
                subscriptionLogs: []
            });
        } else {
            agent.planType = targetPlanType;
            agent.planStatus = 'pending_approval';
            agent.planStartedAt = now;
            agent.planExpiresAt = nextExpiresAt;
            agent.isUnlimited = isTargetUnlimited;
            agent.messageQuota = isTargetUnlimited ? 0 : newQuota;
            agent.carryOverChats = carryOverToAdd;
            agent.usedMessages = 0;
        }

        agent.subscriptionLogs = Array.isArray(agent.subscriptionLogs) ? agent.subscriptionLogs : [];
        agent.subscriptionLogs.push({
            action: actionType,
            planType: targetPlanType,
            note: `Submitted ${targetPlanType.toUpperCase()} request (TXN: ${transactionId}) — Rollover: +${carryOverToAdd}, Validity: ${grantedDays}d (Pending Approval)`,
            createdAt: now
        });

        await agent.save();

        return res.status(200).json({
            success: true,
            message: `${targetCfg.name} request submitted! Status is now Pending Approval.`,
            subscription: computeSubscriptionSnapshot(user, agent, planMap)
        });
    } catch (error) {
        console.error('ResubscribeOrUpgradePlan Error:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to process plan request'
        });
    }
};

async function consumeCustomerChatQuota(userId, count = 1) {
    const agent = await AgentSetup.findOne({ userId });
    if (!agent) {
        return { allowed: false, reason: 'agent_not_found', message: 'AI Agent setup not found.' };
    }

    const planMap = await getPlanConfigMap(false);
    const state = computeSubscriptionState(agent, planMap);

    if (!state.canCustomerChat) {
        if (state.isDateExpired && agent.planStatus === 'active') {
            agent.planStatus = 'expired';
            agent.carryOverChats = 0;
            if (!state.isUnlimited) {
                agent.messagesUsed = agent.usageLimit || 0;
            }
            await agent.save();
        }
        return {
            allowed: false,
            reason: state.blockReason || 'quota_exhausted',
            message:
                state.blockReason === 'plan_expired'
                    ? 'Plan validity has expired. Customer AI chat is paused until plan is resubscribed.'
                    : 'Chat quota exhausted. Customer AI chat is paused until plan is resubscribed or upgraded.'
        };
    }

    if (state.isUnlimited) {
        const updatedGoldenAgent = await AgentSetup.findOneAndUpdate(
            {
                _id: agent._id,
                planStatus: { $nin: ['suspended', 'inactive', 'expired', 'pending_approval'] }
            },
            { $inc: { messagesUsed: count } },
            { new: true }
        );

        if (!updatedGoldenAgent) {
            return {
                allowed: false,
                reason: 'plan_expired',
                message: 'Your unlimited plan is not active.'
            };
        }

        return {
            allowed: true,
            isUnlimited: true,
            messagesUsed: updatedGoldenAgent.messagesUsed,
            remainingChats: null,
            isQuotaExhausted: false
        };
    }

    if (state.remainingChats < count) {
        return {
            allowed: false,
            reason: 'quota_exhausted',
            message: 'Insufficient remaining chat quota. Please resubscribe or upgrade your plan.'
        };
    }

    const updatedAgent = await AgentSetup.findOneAndUpdate(
        {
            _id: agent._id,
            planStatus: { $nin: ['suspended', 'inactive', 'expired', 'pending_approval'] },
            $expr: {
                $gte: [
                    { $subtract: [{ $add: ['$usageLimit', '$carryOverChats'] }, '$messagesUsed'] },
                    count
                ]
            }
        },
        { $inc: { messagesUsed: count } },
        { new: true }
    );

    if (!updatedAgent) {
        return {
            allowed: false,
            reason: 'quota_exhausted',
            message: 'Chat quota exhausted. Customer AI chat is paused.'
        };
    }

    const afterState = computeSubscriptionState(updatedAgent, planMap);
    return {
        allowed: true,
        isUnlimited: false,
        messagesUsed: updatedAgent.messagesUsed,
        remainingChats: afterState.remainingChats,
        isQuotaExhausted: afterState.isQuotaExhausted
    };
}

const RunSubscriptionLifecycleCheck = async (req = null, res = null) => {
    try {
        const now = Date.now();
        const fiveDaysMs = 5 * 24 * 60 * 60 * 1000;
        const adminEmail = process.env.SUPERADMIN_EMAIL || process.env.ADMIN_EMAIL || '';
        const planMap = await getPlanConfigMap(false);

        const activeAgents = await AgentSetup.find({
            planStatus: 'active',
            planType: { $ne: 'free' }
        });

        let remindersSent = 0;
        let expiredCount = 0;

        for (const agent of activeAgents) {
            const user = await User.findById(agent.userId);
            if (!user) continue;

            const planKey = String(agent.planType || 'basic').toLowerCase();
            const planCfg = planMap[planKey] || FALLBACK_PLAN_CONFIG[planKey] || FALLBACK_PLAN_CONFIG.basic;
            const defaultValidityMs = (planCfg.validityDays || 30) * 24 * 60 * 60 * 1000;
            const isUnlimited = Boolean(planCfg.isUnlimited) || agent.usageLimit === null;

            const expiresAtMs = agent.planExpiresAt
                ? new Date(agent.planExpiresAt).getTime()
                : new Date(agent.createdAt).getTime() + defaultValidityMs;
            const graceMs = agent.gracePeriodUntil ? new Date(agent.gracePeriodUntil).getTime() : 0;
            const effectiveExpiryMs = Math.max(expiresAtMs, graceMs);
            const timeLeft = effectiveExpiryMs - now;

            if (timeLeft <= 0 && !user.expiredNoticeSent) {
                agent.planStatus = 'expired';
                agent.carryOverChats = 0;
                if (!isUnlimited) {
                    agent.messagesUsed = agent.usageLimit || 0;
                }
                await agent.save();

                user.expiredNoticeSent = true;
                user.lastNotification = {
                    type: '30_day_expired',
                    message: `Plan (${agent.planType.toUpperCase()}) expired after validity cycle. Customer AI chat is paused until resubscribed.`,
                    sentAt: new Date()
                };
                user.subscriptionLogs.push({
                    action: 'expire',
                    fromPlan: agent.planType,
                    toPlan: agent.planType,
                    carryOverAdded: 0,
                    daysAdded: 0,
                    note: 'Validity cycle ended. Customer AI chat paused.',
                    createdAt: new Date()
                });
                await user.save();

                const msg = `Business "${user.businessName}" (${user.email}) ka ${agent.planType.toUpperCase()} plan expire ho gaya hai. Customer AI chat pause hai.`;
                await sendLifecycleEmail({
                    to: user.email,
                    subject: 'Your AI Plan Has Expired — Resubscribe to Resume Customer Chat',
                    text: msg
                });
                if (adminEmail) {
                    await sendLifecycleEmail({
                        to: adminEmail,
                        subject: `[Admin Alert] Tenant Plan Expired: ${user.businessName}`,
                        text: msg
                    });
                }
                expiredCount += 1;
            } else if (timeLeft > 0 && timeLeft <= fiveDaysMs && !user.reminder5DaysSent) {
                const daysLeft = Math.max(1, Math.ceil(timeLeft / (24 * 60 * 60 * 1000)));
                user.reminder5DaysSent = true;
                user.lastNotification = {
                    type: '5_day_warning',
                    message: `Your ${agent.planType.toUpperCase()} plan will expire in ${daysLeft} day(s). Resubscribe/upgrade now to carry forward remaining validity.`,
                    sentAt: new Date()
                };
                user.subscriptionLogs.push({
                    action: 'reminder_5d',
                    fromPlan: agent.planType,
                    toPlan: agent.planType,
                    carryOverAdded: 0,
                    daysAdded: 0,
                    note: `5-day pre-expiry notification sent (${daysLeft} days left).`,
                    createdAt: new Date()
                });
                await user.save();

                const msg = `Business "${user.businessName}" (${user.email}) ka ${agent.planType.toUpperCase()} plan ${daysLeft} din mein expire hone wala hai.`;
                await sendLifecycleEmail({
                    to: user.email,
                    subject: `Reminder: Your AI Plan Expires in ${daysLeft} Days`,
                    text: msg
                });
                if (adminEmail) {
                    await sendLifecycleEmail({
                        to: adminEmail,
                        subject: `[Admin Reminder] Plan Expiring in ${daysLeft}d: ${user.businessName}`,
                        text: msg
                    });
                }
                remindersSent += 1;
            }
        }

        if (res) {
            return res.status(200).json({ success: true, remindersSent, expiredCount });
        }
        return { success: true, remindersSent, expiredCount };
    } catch (error) {
        console.error('RunSubscriptionLifecycleCheck Error:', error);
        if (res) {
            return res.status(500).json({ success: false, message: 'Lifecycle check failed.' });
        }
    }
};

module.exports = {
    FALLBACK_PLAN_CONFIG,
    getPlanConfigMap,
    computeSubscriptionState,
    GetSubscriptionStatus,
    ResubscribeOrUpgradePlan,
    consumeCustomerChatQuota,
    RunSubscriptionLifecycleCheck,
    SubmitPlanUpgrade
};