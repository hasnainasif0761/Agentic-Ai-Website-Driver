const User = require("../models/User");
const AgentSetup = require("../models/AgentSetup");
const Plan = require("../models/Plan");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const JWT_SECRET = process.env.JWT_SECRET;
const DAY_MS = 24 * 60 * 60 * 1000;

const FALLBACK_PLANS = {
    free: { slug: 'free', name: 'Free Trial', price: 0, messageQuota: 15, isUnlimited: false, validityDays: 30 },
    basic: { slug: 'basic', name: 'Basic Plan', price: 29, messageQuota: 500, isUnlimited: false, validityDays: 30 },
    silver: { slug: 'silver', name: 'Silver Plan', price: 79, messageQuota: 3000, isUnlimited: false, validityDays: 30 },
    golden: { slug: 'golden', name: 'Golden Plan', price: 149, messageQuota: null, isUnlimited: true, validityDays: 30 }
};

async function resolvePlanConfig(rawPlanSlug) {
    const slug = String(rawPlanSlug || 'free').toLowerCase().trim();
    const dbPlan = await Plan.findOne({ slug, isActive: true }).lean();

    if (dbPlan) {
        const rawPrice =
            dbPlan.price ?? dbPlan.monthlyPrice ?? dbPlan.amount ?? dbPlan.priceUsd;
        const parsedPrice = Number(rawPrice);
        const resolvedPrice = Number.isFinite(parsedPrice)
            ? parsedPrice
            : (FALLBACK_PLANS[slug]?.price ?? 0);

        const resolvedQuota =
            dbPlan.messageQuota ?? dbPlan.quota ?? dbPlan.limit ?? FALLBACK_PLANS[slug]?.messageQuota ?? 15;

        return {
            slug: dbPlan.slug || slug,
            name: dbPlan.name || FALLBACK_PLANS[slug]?.name || slug,
            price: resolvedPrice,
            isUnlimited: Boolean(dbPlan.isUnlimited ?? FALLBACK_PLANS[slug]?.isUnlimited),
            messageQuota: dbPlan.isUnlimited ? null : Math.max(0, Number(resolvedQuota) || 0),
            validityDays: Math.max(1, Number(dbPlan.validityDays) || FALLBACK_PLANS[slug]?.validityDays || 30)
        };
    }

    if (FALLBACK_PLANS[slug]) {
        return FALLBACK_PLANS[slug];
    }

    return FALLBACK_PLANS.free;
}

// LOGIN USER
const LoginUser = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ message: "Email and password are required" });
        }

        const user = await User.findOne({ email: email.toLowerCase().trim() });
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const agent = await AgentSetup.findOne({ userId: user._id });
        const currentPlanType = agent?.planType || 'free';
        const currentPlanStatus = agent?.planStatus || 'active';

        if (currentPlanStatus === 'suspended') {
            return res.status(403).json({
                success: false,
                message: "Aapka account suspend kar diya gaya hai. Mazeed maloomat ke liye administration se rabta karein."
            });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: "Invalid credentials" });
        }

        const clientIp =
            req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
            req.socket?.remoteAddress ||
            'Unknown IP';
        const userAgent = req.headers['user-agent'] || 'Unknown Browser';

        const updatedLoginEntry = {
            ip: clientIp,
            browser: userAgent,
            timestamp: new Date()
        };

        await User.findByIdAndUpdate(
            user._id,
            {
                $inc: { loginCount: 1 },
                $set: { lastLoginAt: new Date() },
                $push: {
                    loginHistory: {
                        $each: [updatedLoginEntry],
                        $position: 0,
                        $slice: 50
                    }
                }
            },
            { runValidators: false }
        );

        const token = jwt.sign(
            { id: user._id, email: user.email },
            JWT_SECRET,
            { expiresIn: "7d" }
        );

        return res.status(200).json({
            message: "Login successful",
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                businessName: user.businessName,
                planType: currentPlanType,
                planStatus: currentPlanStatus
            }
        });
    } catch (error) {
        console.error("Login Error:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};

// REGISTER USER (Dynamic Plan Resolution)
const RegisterUser = async (req, res) => {
    try {
        const { name,username, businessName, email, phone, city, country, planType, password } = req.body;

        if (!name || !username || !businessName || !email || !phone || !city || !country || !password) {
            return res.status(400).json({ message: "All required registration fields must be filled" });
        }

        const normalizedEmail = email.toLowerCase().trim();
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser) {
            return res.status(400).json({ message: "User with this email already exists" });
        }

        const normalizedUsername = username.toLowerCase().trim();
        const existingUserName = await User.findOne({ username: normalizedUsername });
        if (existingUserName) {
            return res.status(400).json({ message: "User with this Username already exists" });
        }

        let paymentSlipPath = '';
        if (req.file) {
            paymentSlipPath = req.file.path || req.file.filename || req.file.originalname;
        }

        const planConfig = await resolvePlanConfig(planType);
        const requestedSlug = String(planType || 'free').toLowerCase().trim();
        const isFreePlan =
            requestedSlug === 'free' ||
            (planConfig.slug === 'free' && Number(planConfig.price) === 0) ||
            Number(planConfig.price) === 0;

        const planStatus = isFreePlan ? 'active' : 'pending_approval';

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const newUser = new User({
            name: name.trim(),
            username: username.trim(),
            businessName: businessName.trim(),
            email: normalizedEmail,
            phone: phone.trim(),
            city: city.trim(),
            country: country.trim(),
            planType: planConfig.slug,
            planStatus,
            paymentSlip: paymentSlipPath,
            password: hashedPassword
        });

        await newUser.save();

        await newUser.save();

        const now = new Date();
        const planExpiresAt = new Date(now.getTime() + planConfig.validityDays * DAY_MS);
        const usageLimit = planConfig.isUnlimited ? null : planConfig.messageQuota;

        await AgentSetup.create({
            userId: newUser._id,
            businessName: businessName.trim(),
            planType: planConfig.slug,
            planStatus,
            planStartedAt: now,
            planExpiresAt,
            gracePeriodUntil: null,
            usageLimit,
            messagesUsed: 0,
            carryOverChats: 0
        });

        const token = jwt.sign(
            { id: newUser._id, email: newUser.email },
            JWT_SECRET,
            { expiresIn: "7d" }
        );

        return res.status(201).json({
            message: "User registered successfully",
            token,
            user: {
                id: newUser._id,
                name: newUser.name,
                email: newUser.email,
                businessName: newUser.businessName,
                planType: planConfig.slug,
                planStatus
            }
        });
    } catch (error) {
        console.error("Registration Error:", error);
        return res.status(500).json({ message: `Registration Failed: ${error.message}` });
    }
};

const updateUser = async (req, res) => {
    try {
        const { name, email, company, avatar } = req.body;
        const userId = req.user._id || req.user.id;

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (email && email.toLowerCase() !== user.email) {
            const emailExists = await User.findOne({ email: email.toLowerCase() });
            if (emailExists) {
                return res.status(400).json({ success: false, message: "Yeh email pehle se kisi aur account par registered hai." });
            }
            user.email = email.toLowerCase().trim();
        }

        if (name) user.name = name.trim();
        if (avatar) user.avatar = avatar;

        await user.save();

        if (company) {
            await AgentSetup.findOneAndUpdate(
                { userId },
                { $set: { businessName: company.trim() } }
            );
        }

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully!",
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                avatar: user.avatar
            }
        });
    } catch (err) {
        console.error("Update Profile Error:", err);
        return res.status(500).json({ success: false, message: "Server error while updating profile." });
    }
};

const changePassword = async (req, res) => {
    try {
        const { oldPassword, newPassword } = req.body;
        const userId = req.user._id || req.user.id;

        if (!oldPassword || !newPassword) {
            return res.status(400).json({ success: false, message: "Old aur New dono passwords zaroori hain." });
        }

        if (newPassword.length < 6) {
            return res.status(400).json({ success: false, message: "New password kam az kam 6 characters ka hona chahiye." });
        }

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        const isMatch = await bcrypt.compare(oldPassword, user.password);
        if (!isMatch) {
            return res.status(400).json({ success: false, message: "Aapka purana (current) password ghalat hai." });
        }

        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(newPassword, salt);
        await user.save();

        return res.status(200).json({
            success: true,
            message: "Password successfully change ho gaya hai!"
        });
    } catch (err) {
        console.error("Change Password Error:", err);
        return res.status(500).json({ success: false, message: "Server error while changing password." });
    }
};

const getPaymentHistory = async (req, res) => {
    try {
        const userId = req.user?._id || req.user?.id;
        if (!userId) {
            return res.status(401).json({ success: false, message: "Unauthorized request" });
        }

        const user = await User.findById(userId)
            .select('name email businessName planType planStatus paymentSlip paymentHistory createdAt')
            .lean();

        if (!user) {
            return res.status(404).json({ success: false, message: "Tenant not found" });
        }

        const agent = await AgentSetup.findOne({ userId: user._id })
            .select('planType planStatus planStartedAt planExpiresAt')
            .lean();

        let history = Array.isArray(user.paymentHistory) ? [...user.paymentHistory] : [];

        // Purane records ka fallback agar paymentHistory empty ho lekin slip ya paid plan ho
        if (history.length === 0 && (user.paymentSlip || (user.planType && user.planType !== 'free'))) {
            history.push({
                _id: `legacy_${user._id}`,
                planType: user.planType || agent?.planType || 'free',
                planName: `${String(user.planType || agent?.planType || 'free').toUpperCase()} Plan`,
                amount: 0,
                currency: 'USD',
                paymentMethod: user.paymentSlip ? 'JazzCash Manual' : 'Account Plan',
                slip: user.paymentSlip || '',
                paymentSlip: user.paymentSlip || '',
                status: user.planStatus === 'active' ? 'approved' : (user.planStatus || 'pending_approval'),
                updatedBy: 'System',
                date: user.createdAt || new Date()
            });
        }

        // Normalize fields taake frontend ko consistent structure mile
        const normalizedPayments = history
            .map((item) => {
                const planSlug = String(item.planType || user.planType || 'free').toLowerCase();
                const slipVal = item.slip || item.paymentSlip || '';
                const itemDate = item.date || item.submittedAt || item.createdAt || user.createdAt || new Date();

                return {
                    _id: item._id,
                    planType: planSlug,
                    planName: item.planName || `${planSlug.toUpperCase()} Plan`,
                    amount: Number(item.amount) || 0,
                    currency: item.currency || 'USD',
                    paymentMethod: item.paymentMethod || (slipVal ? 'JazzCash Manual' : 'Plan Activation'),
                    slip: slipVal,
                    paymentSlip: slipVal,
                    status: item.status || (user.planStatus === 'active' ? 'approved' : 'pending_approval'),
                    updatedBy: item.updatedBy || 'System',
                    date: itemDate
                };
            })
            .sort((a, b) => new Date(b.date) - new Date(a.date));

        return res.status(200).json({
            success: true,
            currentPlan: {
                planType: agent?.planType || user.planType || 'free',
                planStatus: agent?.planStatus || user.planStatus || 'active',
                planStartedAt: agent?.planStartedAt || null,
                planExpiresAt: agent?.planExpiresAt || null
            },
            payments: normalizedPayments
        });
    } catch (error) {
        console.error("Get Payment History Error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error while fetching payment history"
        });
    }
};

module.exports = { LoginUser, RegisterUser, updateUser, changePassword, getPaymentHistory };